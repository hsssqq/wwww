#!/bin/bash
# Создаёт релизный ключ подписи для RuStore / Google Play.
# Файл signing/release.keystore — СЕКРЕТНЫЙ: он в .gitignore, никуда не коммитьте и не отправляйте.
# Без него обновления в магазинах не собрать (подпись должна совпадать между релизами).
set -e
cd "$(dirname "$0")/.."
KS=signing/release.keystore
if [ -f "$KS" ]; then echo "$KS уже существует, не перезаписываю. Удалите вручную, если нужен новый."; exit 1; fi
alias="${1:-ration}"
read -rsp "Пароль keystore: " P1; echo
read -rsp "Повторите пароль: " P2; echo
[ "$P1" = "$P2" ] || { echo "Пароли не совпали"; exit 1; }
[ ${#P1} -ge 6 ] || { echo "Минимум 6 символов"; exit 1; }
keytool -genkeypair -v -keystore "$KS" -alias "$alias" -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$P1" -keypass "$P1" -dname "CN=Ration Release, OU=Personal, O=Personal, C=RU"
echo
echo "Готово: $KS"
echo "Дальше положите четыре секрета в GitHub (Settings → Secrets and variables → Actions) или командой:"
echo "  base64 -i $KS | gh secret set RELEASE_KEYSTORE_BASE64"
echo "  gh secret set RELEASE_STORE_PASSWORD   # затем вставьте пароль"
echo "  gh secret set RELEASE_KEY_ALIAS        # $alias"
echo "  gh secret set RELEASE_KEY_PASSWORD     # тот же пароль"
echo "И сразу сделайте две резервные копии $KS в надёжное место. Потеряете ключ — обновления в сторах станут невозможны."
