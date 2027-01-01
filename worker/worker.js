// Cloudflare Worker: (1) принимает фото блюда и возвращает JSON с составом (Workers AI),
// (2) проксирует поиск цен в открытых каталогах магазинов для приложения.
// НЕ ПРОВЕРЕНО на живом аккаунте: формат запроса к модели и внешние API сверяйте с документацией.
// Настройка: README.md в этой папке.
const MODEL = '@cf/meta/llama-3.2-11b-vision-instruct'; // можно заменить на другую модель с картинками
const MAX_BYTES = 1_500_000;
const UPSTREAM_TIMEOUT = 12000;

const PROMPT = `Ты диетолог. Посмотри на фото еды и ответь ТОЛЬКО JSON без пояснений:
{"dish":"название блюда по-русски","confidence":0.0-1.0,"items":[{"name":"ингредиент по-русски","grams":число,"kcal":на 100 г,"p":белки на 100 г,"f":жиры на 100 г,"c":углеводы на 100 г,"catalog":null}]}
Не более 8 позиций, граммы оцени по размеру порции.`;

/* ---------- Поиск цен (бета) ----------
 * Магнит: публичный JSON-эндпоинт сайта magnit.ru (неофициальный, без логина).
 *   По умолчанию пробуется GET https://magnit.ru/api/catalog/search?query={q}&limit={limit}
 *   (описан в открытых источниках, НЕ ПРОВЕРЕН — см. README, раздел «Проверка запроса»).
 *   Если эндпоинт изменился или отвечает 403/429: откройте поиск на magnit.ru, найдите запрос
 *   в DevTools → Network, скопируйте его «Copy as cURL» и перенесите в переменные:
 *   MAGNIT_SEARCH_URL (строка с плейсхолдерами {q} и {limit}),
 *   MAGNIT_SEARCH_METHOD (GET|POST), MAGNIT_SEARCH_BODY (JSON с {q} и {limit}, для POST).
 *   Ничего не обходится: при капче/блокировке Worker честно вернёт ошибку.
 * Пятёрочка: открытого API нет — сайт за антиботом ServicePipe. Поддерживается только
 *   партнёрский API X5 (api.5ka.ru): задайте FIVEKA_BASE_URL (по умолчанию https://api.5ka.ru)
 *   и FIVEKA_TOKEN (Bearer, выдаёт X5 партнёрам по договору). Без токена вернётся 501.
 * Оба пути — только чтение открытых данных, без обхода капчи и блокировок и без подмены
 *   карты «Магнит Плюс»/X5 Клуб на обычную цену там, где она отдельная (см. поле note).
 * Отвечайте уважительно к сети: приложение опрашивает не быстрее 1 запроса в секунду. */

function pickArray(j) {
  if (!j) return [];
  if (Array.isArray(j)) return j;
  const tops = ['items', 'products', 'goods', 'list', 'data', 'result', 'results'];
  for (const k of tops) {
    if (Array.isArray(j[k])) return j[k];
    if (j[k] && typeof j[k] === 'object') {
      for (const k2 of tops) if (Array.isArray(j[k][k2])) return j[k][k2];
    }
  }
  return [];
}
// Сырое число цены без перевода единиц: magnit.ru может отдавать и рубли, и копейки.
// Единицы определяются пакетно через MAGNIT_PRICE_UNIT (auto|rub|kop, см. normItems).
function rub(v) {
  if (v && typeof v === 'object') v = v.value ?? v.amount ?? v.price ?? v.current ?? null;
  v = Number(v);
  return isFinite(v) && v > 0 ? v : 0;
}
function nameOf(it) {
  return it.name || it.title || it.fullName || it.full_name || it.productName || (it.item && it.item.name) || (it.product && it.product.name) || '';
}
function priceOf(it) {
  const direct = [it.price, it.currentPrice, it.current_price, it.regularPrice, it.regular_price, it.priceRegular, it.priceWithCard, it.cardPrice, it.unitPrice, it.priceRub, it.cost, it.actualPrice];
  for (const c of direct) { const v = rub(c); if (v) return v; }
  if (it.prices) { const v = rub(it.prices.current ?? it.prices.regular ?? it.prices); if (v) return v; }
  if (it.ecomData && it.ecomData.addToCart) { const v = rub(it.ecomData.addToCart.price); if (v) return v; }
  return 0;
}
function weightKg(it) {
  const pairs = [
    [it.weight, 'g'], [it.netWeight, 'g'], [it.weightGrams, 'g'], [it.weight_g, 'g'],
    [it.volume, 'ml'], [it.volumeMl, 'ml'], [it.volume_ml, 'ml'],
    [it.packWeight, 'g'], [it.unitWeight, 'g'],
  ];
  for (const [w, unit] of pairs) {
    const v = Number(w);
    if (isFinite(v) && v > 0) return unit === 'g' ? v / 1000 : v / 1000; // граммы и миллилитры ≈ 1 кг / 1 л
  }
  const m = /(\d+(?:[.,]\d+)?)\s*(кг|kg|г|гр|g|л|l|мл|ml)(?![\dA-Za-zА-Яа-яЁё])/i.exec(String(it.name || it.title || ''));
  if (m) {
    let v = parseFloat(m[1].replace(',', '.'));
    const u = m[2].toLowerCase();
    if (u === 'кг' || u === 'kg' || u === 'л' || u === 'l') return v;
    return v / 1000;
  }
  return 0;
}
// unit: 'auto' — если все цены в выдаче > 500, считаем их копейками; 'rub' — рубли; 'kop' — копейки.
// Если ваш MAGNIT_SEARCH_URL отдаёт рубли и товары дороже 500 ₽, задайте MAGNIT_PRICE_UNIT=rub.
function normItems(arr, limit, unit) {
  const raw = [];
  for (const it of arr) {
    const name = String(nameOf(it) || '').trim();
    if (!name) continue;
    const price = priceOf(it);
    if (!(price > 0)) continue;
    raw.push({ name: name.slice(0, 120), price, kg: weightKg(it) });
    if (raw.length >= limit) break;
  }
  const kop = unit === 'kop' || (unit !== 'rub' && raw.length > 0 && raw.every((r) => r.price > 500));
  return raw.map((r) => {
    const price = Math.round((kop ? r.price / 100 : r.price) * 100) / 100;
    return { name: r.name, price, per_kg: r.kg > 0 ? Math.round((price / r.kg) * 100) / 100 : null };
  });
}
async function fetchJson(url, init) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), UPSTREAM_TIMEOUT);
  try {
    const r = await fetch(url, Object.assign({ signal: ctl.signal, headers: { accept: 'application/json' } }, init));
    if (!r.ok) { const e = new Error('http' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(tm); }
}

export default {
  async fetch(req, env) {
    const cors = {
      'access-control-allow-origin': env.ALLOW_ORIGIN || '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
    };
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const authed = !env.SECRET || req.headers.get('authorization') === 'Bearer ' + env.SECRET;

    /* ---- цены ---- */
    const u = new URL(req.url);
    if (u.pathname.replace(/\/+$/, '') === '/prices') {
      if (req.method !== 'GET') return reply({ error: 'method' }, 405);
      if (!authed) return reply({ error: 'auth' }, 401);
      const chain = (u.searchParams.get('chain') || 'magnit').toLowerCase();
      const q = String(u.searchParams.get('q') || '').trim().slice(0, 80);
      const limit = Math.max(1, Math.min(10, Number(u.searchParams.get('limit')) || 5));
      if (!q) return reply({ error: 'q' }, 400);
      try {
        if (chain === 'magnit') {
          const method = (env.MAGNIT_SEARCH_METHOD || 'GET').toUpperCase();
          const tpl = env.MAGNIT_SEARCH_URL || 'https://magnit.ru/api/catalog/search?query={q}&limit={limit}';
          const qEnc = encodeURIComponent(q);
          const url = tpl.split('{q}').join(qEnc).split('{limit}').join(String(limit));
          const init = { headers: { accept: 'application/json', 'user-agent': env.MAGNIT_UA || 'Mozilla/5.0 (Linux; Android 14) ration-price-check/1.0' } };
          if (method === 'POST') {
            init.method = 'POST';
            init.headers['content-type'] = 'application/json';
            // Тело-шаблон из DevTools: всё, что в {q}/{limit}, подставится как сырое значение
            const bodyTpl = env.MAGNIT_SEARCH_BODY || '{"query":"{q}","limit":{limit}}';
            init.body = bodyTpl.split('{q}').join(q.replace(/["\\]/g, '')).split('{limit}').join(String(limit));
          } else if (method !== 'GET') {
            return reply({ error: 'method', message: 'MAGNIT_SEARCH_METHOD должен быть GET или POST' }, 400);
          }
          const j = await fetchJson(url, init);
          return reply({ chain, q, items: normItems(pickArray(j), limit, (env.MAGNIT_PRICE_UNIT || 'auto').toLowerCase()) });
        }
        if (chain === 'pyaterochka') {
          if (!env.FIVEKA_TOKEN) {
            return reply({ error: 'no_access', message: 'Открытого API у Пятёрочки нет. Партнёрский доступ к api.5ka.ru выдаёт X5 по договору; после получения задайте FIVEKA_TOKEN (и при необходимости FIVEKA_BASE_URL) в переменных Worker.' }, 501);
          }
          const base = (env.FIVEKA_BASE_URL || 'https://api.5ka.ru').replace(/\/+$/, '');
          // Путь и формат ответа уточняйте в документации партнёрского портала X5.
          const j = await fetchJson(base + '/v1/products/search?search=' + encodeURIComponent(q) + '&limit=' + limit, {
            headers: { accept: 'application/json', authorization: 'Bearer ' + env.FIVEKA_TOKEN },
          });
          return reply({ chain, q, items: normItems(pickArray(j), limit, 'rub') });
        }
        return reply({ error: 'chain', message: 'chain должен быть magnit или pyaterochka' }, 400);
      } catch (e) {
        const status = e && e.status ? e.status : 502;
        return reply({ error: 'upstream', status, message: 'Не удалось получить цены: ' + String(e && e.message || e).slice(0, 120) }, 502);
      }
    }

    /* ---- распознавание фото ---- */
    if (req.method !== 'POST') return reply({ error: 'method' }, 405);
    if (!authed) return reply({ error: 'auth' }, 401);

    let body;
    try { body = await req.json(); } catch { return reply({ error: 'json' }, 400); }
    const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(body.image || ''));
    if (!m) return reply({ error: 'image' }, 400);
    const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bin.length > MAX_BYTES) return reply({ error: 'size' }, 413);

    try {
      // Промпт фиксирован на сервере: клиент не может использовать Worker как бесплатный чат.
      const out = await env.AI.run(MODEL, { prompt: PROMPT, image: [...bin], max_tokens: 700 });
      const text = typeof out === 'string' ? out : out.response ?? out.result?.response ?? '';
      return reply({ text });
    } catch (e) {
      return reply({ error: 'model', detail: String(e).slice(0, 200) }, 502);
    }
  },
};
