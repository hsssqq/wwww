#!/bin/bash
# Подготовка Android-проекта после `npx cap add android`: разрешения, иконка, версия.
set -ex
M=android/app/src/main
RUN="${1:-1}"

# Разрешения: камера (фото и штрихкоды), геолокация и точное время напоминаний
python3 - "$M/AndroidManifest.xml" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
add = '''    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.location" android:required="false" />
'''
for line in add.splitlines():
    entry = line.strip()
    if entry and entry not in s:
        s = s.replace('</manifest>', '    ' + entry + '\n</manifest>')
open(p, 'w', encoding='utf-8').write(s)
PY

# Иконка: квадратные PNG вместо адаптивной иконки шаблона
rm -rf "$M/res/mipmap-anydpi-v26"
resize() {  # resize <размер> <куда>; если инструмента нет, берём иконку как есть (Android масштабирует сам)
  if command -v magick >/dev/null 2>&1; then magick assets/icon-512.png -resize "${1}x${1}" "$2" && return 0; fi
  if command -v convert >/dev/null 2>&1; then convert assets/icon-512.png -resize "${1}x${1}" "$2" && return 0; fi
  python3 -c "import sys;from PIL import Image;Image.open('assets/icon-512.png').convert('RGBA').resize((int(sys.argv[1]),)*2,Image.LANCZOS).save(sys.argv[2])" "$1" "$2" 2>/dev/null && return 0
  cp assets/icon-512.png "$2"
}
for d in "mdpi:48" "hdpi:72" "xhdpi:96" "xxhdpi:144" "xxxhdpi:192"; do
  n="${d%%:*}"; sz="${d##*:}"
  resize "$sz" "$M/res/mipmap-$n/ic_launcher.png"
  cp "$M/res/mipmap-$n/ic_launcher.png" "$M/res/mipmap-$n/ic_launcher_round.png"
  rm -f "$M/res/mipmap-$n/ic_launcher_foreground.png"
done

# Версия: выставляется по номеру сборки, чтобы новый APK ставился поверх старого
if [[ ! "$RUN" =~ ^[1-9][0-9]*$ ]]; then
  echo "build number must be a positive integer: $RUN" >&2
  exit 1
fi
python3 - "$RUN" android/app/build.gradle <<'PY'
import re
import sys

run, path = sys.argv[1:]
with open(path, encoding='utf-8') as f:
    source = f.read()
source, code_count = re.subn(r'(?m)^([ \t]*versionCode[ \t]+)\d+[ \t]*$', lambda m: m.group(1) + run, source)
source, name_count = re.subn(r'(?m)^([ \t]*versionName[ \t]+)["\'][^"\']*["\'][ \t]*$', lambda m: m.group(1) + '"1.0.' + run + '"', source)
if not code_count or not name_count:
    raise SystemExit('could not update versionCode/versionName in ' + path)
with open(path, 'w', encoding='utf-8') as f:
    f.write(source)
PY
echo "prepared, build $RUN"
