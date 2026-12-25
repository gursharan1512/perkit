# PerkIt developer tools

Not part of the extension (not listed in manifest.json). No real personal data here: test data is made up.

## Every test, one command (run before every hand-over)
```
node dev/tests/all.mjs            # unit + fake-page + end to end (about 4 minutes)
node dev/tests/all.mjs --quick    # unit + fake-page only (about 30 seconds)
node dev/tests/all.mjs --only=wellsfargo   # just the tests whose name has this text
```
Prints each test, every failure in full, and `ALL TESTS: N passed, M failed`. A new test page goes
in the PAGES list in all.mjs and must put `"ok": true|false` in its result (<title>), so nothing
is checked only by eye.

## End to end: `dev/tests/e2e/`
`node dev/tests/e2e/run.mjs [folder for screenshots]` (all.mjs runs it). The real extension in a
throwaway headless Chrome, on fake bank and store websites served at their real addresses
(`server.mjs` answers every host; pages in `pages/`; made-up data only).
- Part 1, as a new user, each bank's whole run: Chase from the popup with Fast mode, signed out
  partway and signing back in; Amex from its new-offers box; Citi with its add service down (PerkIt
  clicks instead); Wells Fargo from the popup. Each checks what the bank's server got (adds, clicks,
  bad requests), the run's message, what's saved, My offers, search, My cards and the Activity log.
- Part 2, made-up offers of every kind (added on one or two cards, not added, used, ended, no
  website, Capital One online and in-store): My offers (list, count, search by store, bank and card),
  My cards, the Add offers tiles, the popup on a bank page and on a store site, the icon on store
  sites, and the box on store pages (its text, read through DevTools). Screenshots for a look by eye.
A new bank or kind of offer: add a fake site to server.mjs/pages and its run to Part 1, its offers to
Part 2's made-up data, and checks for each place it should show.

## Unit tests (Node)
```
node dev/tests/storage.test.js src/storage.js
node dev/tests/offers.test.js src/offers.js
node dev/tests/cards.test.js src/cards.js
node dev/tests/chasedata.test.js src/banks/chase-data.js dev/tests/chasefix/svc/digital-customer-targeted-offers/v3/customer-offers
node dev/tests/citidata.test.js src/banks/citi-data.js
node dev/tests/wfdata.test.js src/banks/wellsfargo-data.js src/offers.js
node dev/tests/sites.test.js src/sites.js
node dev/tests/log.test.js src/log.js
node dev/tests/c1data.test.js src/banks/capitalone-data.js src/offers.js src/sites.js
```

## Browser tests (headless Chrome)
- `dev/tests/capitalone/index.html`: Capital One Offers on a fake page: the page's own feed (two pages) is saved as
  online ('link') and in-store ('instore') offers, card from the page's text, no account fields or offer ids kept,
  a junk event from another script ignored, and its self-check answers. Unit tests: `node dev/tests/c1data.test.js
  src/banks/capitalone-data.js src/offers.js src/sites.js`; storage age-out in storage.test.js. The box row for a
  Capital One link offer is in `dev/tests/sitebox/run.mjs` (first.png), which also checks the Capital One page scripts
  get registered when PerkIt may read capitaloneoffers.com. Popup preview: `?s=c1` (allowed), `?s=c1off` (not yet).
- **Self-check (read-only, also for real bank pages):** on a bank's offers page with PerkIt loaded, run
  `document.addEventListener('perkit:self-check-result', (e) => console.log(e.detail)); document.dispatchEvent(new CustomEvent('perkit:self-check'))`
  in the page. PerkIt answers with: the page (signed in, card), the bank's data against the screen, Fast mode as a
  dry run (every offer checked up to the add request; nothing is sent) and the reminder. Counts and short codes only.
  `?m=selfcheck` on the Wells Fargo, Chase, Citi and Amex fake pages tests it (no add requests, no clicks); Amex `selfchecksaved` = no card token in the address (as on the real page), taken from the saved card list.
- `dev/tests/chasefix/`: serve it (`python3 -m http.server 8765` inside that folder, after copying
  `src/banks/chase-data.js` and `src/page/chase-listen.js` next to index.html) and open index.html:
  checks the in-page Chase listener against a fake Chase response (page gets data untouched, no personal fields leak).
- `dev/tests/tabs/index.html`: runs the real runner and checks several-tab safety: another tab's run
  is left alone, a double-click starts one run, and Stop from another tab stops it. Open it like signin below.
- `dev/tests/reminder/index.html?m=on|later|off|grow|stale|live|others|both|late|nofast|switch|retry|slowothers|afterfail|afterok|afterold`: the new-offer reminder box (counts, "Add for all", "Not now", turned off; `others`/`both`: offers on your other ticked cards as the bank reports them, Fast mode on; `late`: this card's offers drawn after the box: it switches to include them; `nofast`: not asked).
- `dev/tests/silent/index.html?m=save|busy`: the silent save on an offers page (saves the card shown, again after a card switch; no clicks/scrolls; never marks offers gone; skips while another run is going).
- `dev/tests/parallel/index.html?m=two|signout`: two fake banks (chase, amex iframes) run at the same time on one shared storage; every add of both must be saved, and a third bank must wait ("max"). `signout`: Chase is signed out mid-run and keeps its place (Citi waits), then continues after signing in.
- `dev/tests/cutoff/index.html?m=same|other`: a run cut off by the bank signing you out with a full reload (sessionStorage wiped): the same tab waits, continues after sign-in and finishes; another tab leaves it alone. Uses the tab id from src/background.js.
- `dev/tests/chasefast/index.html?m=others` (no run): the reminder asks Chase about another card with the page's own request headers and says "2 offers not added yet on Prime"; the shown card's account id is saved. `dev/tests/chasefast/index.html?m=ok|ignored|broken|skip#/dashboard/merchantOffers/offer-hub?accountId=111`: Chase Fast mode on a fake Chase page + servers: click events carry the offer's tokens, page reloads, only offers Chase's fresh list shows as added are counted; with nothing left to click, the page is never scrolled (`scrolls: 0`: the list is saved from Chase's data); `ignored` = Chase adds nothing (PerkIt clicks them), `broken` = errors (PerkIt clicks); `skip` = one offer has no token (PerkIt clicks it and saves why in `fastLast`).
- `dev/tests/amexfast/page.html?m=ok|broken`: Amex Fast mode on a fake Amex page + offers service (`ok` saves the list from the service: `scrolls: 0`), served at the real Amex address (all.mjs does this; or `dev/tests/amexfast/serve.py`, instructions inside).
- `dev/tests/citifast/products-offers/merchantoffers/index.html?m=ok|broken|details`: Citi Fast mode on a fake Citi page + server: enroll requests carry Citi's headers, terms read, page reloads, all saved; `broken` = server errors, falls back to clicking. The page draws offers as you scroll (2 at a time); `ok`/`details` expect `scrolls: 0` (the list is saved from Citi's download) and `details` reads terms for offers not drawn yet. `details` = "Read full terms" on: offers added before get their terms by Fast mode, no pop-ups.
- `dev/tests/wellsfargo/auth/deals-portal/index.html?m=ok|stay|timeout|nodata|remind|fail` (serve the repo root, `--virtual-time-budget=120000 --dump-dom`): a fake Wells Fargo Deals page (clicking a tile activates it, then a deal pop-up opens; Redux-style state in the React root). `ok` starts on the Activated tab and adds 3 (never the card-picker deal), closing each pop-up with its close button only; `stay` = activated deals stay in the list; `timeout` presses the session warning's Continue; `nodata` = state unreadable, nothing clicked; `remind` = reminder counts 3; `fail` = activations never happen, stops after 3 in a row; `badshape` = the page's state throws (Wells Fargo changed it): nothing clicked, `page.parse` logged; `fast` = Fast mode: 3 activate requests with the page's token and headers, no clicks, one reload, real list saved; `fastbroken` = service errors, clicks after 3; `fastlimit` = add 2. Also checks no personal fields are saved. `dev/tests/wellsfargo/accounts/start/index.html`: a fake account summary after signing in from PerkIt: PerkIt presses "More Deals" (never a deal tile, which would activate it).
- `dev/tests/session/finders.html`, `run.html`, `amex.html`: staying signed in during runs: the real Chase/Citi adapters find "Stay signed in"/"Continue Session"; it's pressed only during a run; Amex-style periodic reload continues the same run.
- Card colours (`src/cardart.js`): the small card pictures, shared by the popup and the box on store sites.
- Welcome page (`welcome/`): opened once by src/background.js on first install. Load PerkIt in a fresh test Chrome (see sitebox/run.mjs for how) to see it.
- `dev/tests/sitebox/run.mjs`: the box on store sites, end to end in a throwaway Chrome (instructions inside): full box on the first page of a store you have an offer for, small tab on the next page, nothing on other sites. "Hide for now" folds the box into the tab; × on the tab closes it until Chrome restarts.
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
`dev/preview/stub.js`: fake chrome.* API + sample data (`s=health` opens the Activity view with one open problem, `s=healthok` with none; `s=fastfell` shows a Fast mode fallback under the switch). Build an index.html from popup/popup.html with
stub.js loaded first and screenshot with headless Chrome (`?s=add|list|empty|run|back|order|cards|tapcard|form|site|maybe|maybetest|boxoff|boxclosed|add|addold`; site/maybe = PerkIt opened on a store's website with the box on store sites turned off).

## Quick check on a real bank
Option/Alt-click **Add offers** in the popup to add just 2 offers (the old "Test: add 2").
Shift-click **Add offers** to update the list of every ticked card without adding (the old "Update my list").

## Health log (src/log.js)
Every page that runs PerkIt sends its lines to the background (`perkitLog` message, one writer, so tabs never overwrite each other; a page writes itself only if the background can't answer), which keeps `health:<bank>` (and `health:app` for the background/popup) in storage:
the last 10 runs (result, added by Fast mode / by clicking, Fast mode's fallback reason), the last 100
warnings/events, and counters. Read it on a real profile with dev/readdb.py, or in the popup (Activity,
"Copy report"). A warning counts as fixed once that bank has a clean run after it (`PerkLog.problems`). Codes: `fast.fallback`, `fast.ok`, `data.used`, `data.miss.<why>` (each bank's dataMiss),
`data.skip.clicked`, `scan.ok`, `scan.odd`, `card.note`, `run.pageProblem`, `run.signedOut`, `run.resumed`,
`session.stay`, `session.refresh`, `crash.<where>`, `details.read`/`details.fail` (Read full terms),
`page.parse`/`page.unknown`/`page.noStore` (a bank page script saw data in a shape it doesn't know; sent as
the `perkit:page-health` event), `cards.none`/`cards.fail`, `reminder.others`/`reminder.fail`,
`silentSave.ok`/`silentSave.fail`, `load.incomplete`, `storage.readOnly`, `icon.rules`, `box.ref`.
Things that can repeat on every page load use `PerkLog.daily` (counted each time, listed once a day). Never put names, digits or page text in it: `PerkLog.clean`
masks long numbers and addresses, and card notes go through runner `noteCode` (card names → `<card>`).

## Testing Fast mode without using up offers

Hidden developer switch (nothing in the UI). In the extension's service worker console:

```js
chrome.storage.local.set({ dev: { fastOnly: true } })   // on
chrome.storage.local.remove('dev')                       // off
```

With it on, a Fast mode run that would click the rest (because Fast mode failed or skipped some)
stops instead and says why, so the offers stay for the next try. Before a run, the page's
self-check (`perkit:self-check`, see above) includes `fast`: each bank's dry run (`fastDry`), which
checks Fast mode is ready without adding anything.

## Chrome Web Store files

`node dev/store/shots.mjs` makes the store screenshots (1280×800, made-up data) into `store/screenshots/`. `sh dev/store/zip.sh` makes the upload zip (`store/perkit-<version>.zip`, extension files only). See `store/README.md`.

To test the store upload itself: `sh dev/store/zip.sh` (it fails if a file the pages or manifest name is missing), unzip it to a folder, then `PERKIT_EXT=<that folder> node dev/tests/e2e/run.mjs`.
