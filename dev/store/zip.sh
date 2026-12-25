#!/bin/sh
# The Chrome Web Store upload: only what the extension runs (no dev/, store/, tests or git).
# Run from the PerkIt folder: sh dev/store/zip.sh  ->  store/perkit-<version>.zip
set -e
V=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
OUT="store/perkit-$V.zip"
rm -f "$OUT"
zip -qr "$OUT" manifest.json LICENSE icons/*.png icons/*.svg popup src welcome -x '*.DS_Store'
# Every file the extension's pages and manifest name must be in the zip (the popup logo was missing once).
python3 -I - "$OUT" <<'PY'
import json, re, sys, zipfile, posixpath
z = zipfile.ZipFile(sys.argv[1]); names = set(z.namelist()); need = set()
def walk(x):
    if isinstance(x, dict): [walk(v) for v in x.values()]
    elif isinstance(x, list): [walk(v) for v in x]
    elif isinstance(x, str) and re.search(r'\.(js|css|html|png|svg)$', x): need.add(x)
walk(json.loads(z.read('manifest.json')))
for n in names:
    if n.endswith(('.html', '.js')):
        t = z.read(n).decode()
        for r in re.findall(r'(?:src|href)="([^":#?]+\.(?:js|css|png|svg))"', t): need.add(posixpath.normpath(posixpath.join(posixpath.dirname(n), r)))
        for r in re.findall(r"['\"]/?((?:src|popup|welcome|icons)/[\w./-]+\.(?:js|css|png|svg|html))['\"]", t): need.add(r)
miss = sorted(r for r in need if r not in names)
if miss: sys.exit('missing from the zip: ' + ', '.join(miss))
PY
echo "$OUT"
