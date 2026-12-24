#!/bin/sh
# The Chrome Web Store upload: only what the extension runs (no dev/, store/, tests or git).
# Run from the PerkIt folder: sh dev/store/zip.sh  ->  store/perkit-<version>.zip
set -e
V=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
OUT="store/perkit-$V.zip"
rm -f "$OUT"
zip -qr "$OUT" manifest.json LICENSE icons/*.png popup src welcome -x '*.DS_Store'
echo "$OUT"
