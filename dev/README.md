# PerkIt developer tools

Not part of the extension (not listed in manifest.json). No real personal data here: test data is made up.

## Unit tests (Node)
```
node dev/tests/storage.test.js src/storage.js
node dev/tests/offers.test.js src/offers.js
node dev/tests/cards.test.js src/cards.js
node dev/tests/chasedata.test.js src/banks/chase-data.js dev/tests/chasefix/svc/digital-customer-targeted-offers/v3/customer-offers
node dev/tests/citidata.test.js src/banks/citi-data.js
```

## Browser tests (headless Chrome)
- `dev/tests/chasefix/`: serve it (`python3 -m http.server 8765` inside that folder, after copying
  `src/banks/chase-data.js` and `src/page/chase-listen.js` next to index.html) and open index.html:
  checks the in-page Chase listener against a fake Chase response (page gets data untouched, no personal fields leak).
- `dev/tests/tabs/index.html`: runs the real runner and checks several-tab safety: another tab's run
  is left alone, a double-click starts one run, and Stop from another tab stops it. Open it like signin below.
- `dev/tests/reminder/index.html?m=on|later|off|grow|stale|live`: the new-offer reminder box (counts, "Add for all", "Not now", turned off).
- `dev/tests/silent/index.html?m=save|busy`: the silent save on an offers page (saves the card shown, again after a card switch; no clicks/scrolls; never marks offers gone; skips while another run is going).
- `dev/tests/signin/index.html`: runs the real runner with a fake bank that signs out after 3 adds;
  checks the run waits and continues after "signing in". Open with
  `--allow-file-access-from-files --virtual-time-budget=60000 --dump-dom`; result is in <title>.

## Read PerkIt's saved data (macOS, Chrome Default profile)
`python3 -I dev/readdb.py "<Chrome>/Default/Local Extension Settings/<extension id>"` builds a `DB` dict
(reads .ldb tables with snappy + .log). Use it via exec() in a small script; mask card digits in output.

## Adapter harnesses
`dev/harness/*.js`: paste into a signed-in bank offers page (read-only) to test an adapter's reading
functions without the extension (stubs PerkRunner/PerkStore). Never call addOne from a harness.

## Popup preview
`dev/preview/stub.js`: fake chrome.* API + sample data. Build an index.html from popup/popup.html with
stub.js loaded first and screenshot with headless Chrome (`?s=add|list|empty|run|back|order|cards|tapcard|form`).

## Quick check on a real bank
Option/Alt-click **Add offers** in the popup to add just 2 offers (the old "Test: add 2").
Shift-click **Add offers** to update the list of every ticked card without adding (the old "Update my list").
