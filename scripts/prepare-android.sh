#!/bin/bash
# Подготовка Android-проекта после `npx cap add android`: разрешения, иконка, версия.
set -e
M=android/app/src/main
RUN="${1:-1}"

# Разрешения: камера (фото блюда) и геолокация (определение города)
python3 - "$M/AndroidManifest.xml" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
add = '''    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.location" android:required="false" />
'''
if 'permission.CAMERA' not in s:
    s = s.replace('</manifest>', add + '</manifest>')
open(p, 'w', encoding='utf-8').write(s)
PY

# Иконка: квадратные PNG вместо адаптивной иконки шаблона
rm -rf "$M/res/mipmap-anydpi-v26"
for d in "mdpi:48" "hdpi:72" "xhdpi:96" "xxhdpi:144" "xxxhdpi:192"; do
  n="${d%%:*}"; sz="${d##*:}"
  convert assets/icon-512.png -resize "${sz}x${sz}" "$M/res/mipmap-$n/ic_launcher.png"
  cp "$M/res/mipmap-$n/ic_launcher.png" "$M/res/mipmap-$n/ic_launcher_round.png"
  rm -f "$M/res/mipmap-$n/ic_launcher_foreground.png"
done

# Версия: растёт с каждой сборкой, чтобы новый APK ставился поверх старого
sed -i "s/versionCode 1/versionCode $RUN/; s/versionName \"1.0\"/versionName \"1.0.$RUN\"/" android/app/build.gradle
echo "prepared, build $RUN"
