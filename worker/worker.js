// Cloudflare Worker: принимает фото блюда от приложения и возвращает JSON с составом.
// НЕ ПРОВЕРЕНО на живом аккаунте: формат запроса к модели сверьте с документацией Workers AI.
// Настройка: README.md в этой папке.
const MODEL = '@cf/meta/llama-3.2-11b-vision-instruct'; // можно заменить на другую модель с картинками
const MAX_BYTES = 1_500_000;

const PROMPT = `Ты диетолог. Посмотри на фото еды и ответь ТОЛЬКО JSON без пояснений:
{"dish":"название блюда по-русски","confidence":0.0-1.0,"items":[{"name":"ингредиент по-русски","grams":число,"kcal":на 100 г,"p":белки на 100 г,"f":жиры на 100 г,"c":углеводы на 100 г,"catalog":null}]}
Не более 8 позиций, граммы оцени по размеру порции.`;

export default {
  async fetch(req, env) {
    const cors = {
      'access-control-allow-origin': env.ALLOW_ORIGIN || '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, 'content-type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return reply({ error: 'method' }, 405);
    if (env.SECRET && req.headers.get('authorization') !== 'Bearer ' + env.SECRET) return reply({ error: 'auth' }, 401);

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
