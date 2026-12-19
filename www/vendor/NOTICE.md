# Vendored JavaScript

These browser builds are loaded locally so the Android APK can use native notifications and scan barcodes without a CDN:

- `capacitor.js` — `@capacitor/core` 6.2.1, MIT License.
- `local-notifications.js` — `@capacitor/local-notifications` 6.1.3, MIT License.
- `zxing.min.js` — `@zxing/library` 0.21.3, Apache License 2.0.

License texts are included beside these files as `LICENSE-capacitor-core.txt`, `LICENSE-local-notifications.txt`, and `LICENSE-zxing.txt`. Source-map comments were removed from the copied Capacitor scripts; ZXing is the published minified UMD build.
