# PerkIt

**Adds all your card offers for you, and keeps track of them. Free, open source, and your offers never leave your computer.**

Banks give you "card-linked offers" (for example *$10 back on $50 at a store*), but you have to click **Add** on each one, on each card, and they expire. PerkIt does the clicking for you at a human pace and keeps one searchable list of what you've added, with exact expiry dates and minimum spend.

| Bank | Add offers | Exact expiry | Min spend / max reward |
| --- | --- | --- | --- |
| Chase | ✅ | ✅ | ✅ |
| American Express | ✅ | ✅ | ✅ |
| Citi | ✅ | ✅ | ✅ |
| Wells Fargo (Deals) | ✅ | ✅ | ✅ |
| Capital One (Offers) | Saved only ¹ | — | — |

¹ Capital One's offers work differently: online offers pay only if you start from Capital One's link and buy in that tab, and in-store offers are activated on Capital One's page, 3 at a time. So there's nothing for PerkIt to add. If you allow it on capitaloneoffers.com, PerkIt saves the offers that page shows and reads the terms of dollar offers, a few seconds apart (minimum spend, new customers only), and the box on store sites reminds you to start from Capital One (offers not seen for 14 days are dropped, since Capital One's list has no end dates).

More banks are planned (Bank of America, U.S. Bank). Help is welcome: see [Adding a bank](#adding-a-bank).

## Why PerkIt

- **Private.** PerkIt runs inside your own signed-in browser tab. It never asks for or sees your password, has no server, no account, no analytics, and talks to no one but your bank. See [PRIVACY.md](PRIVACY.md).
- **Fast mode (optional; Chase, Amex, Citi and Wells Fargo).** Adds each offer in about 1–2 seconds by sending the same request the bank's own "+" button (on Wells Fargo, a click on the deal) sends, one at a time. Falls back to clicking if anything looks wrong. Your list is saved from the bank's own data where it has the whole list (no scrolling). When a run ends, PerkIt says whether Fast mode did the adding, and the popup shows the last Fast mode result under the switch.
- **Activity (in the popup's header).** First the answer: "All good", or how many things to look at. Then one line per bank (its last run, and whether Fast mode did the adding), each problem with what to do about it, and "Fixed since" once a later run went well. A dot shows when there's something new to look at. Technical counts are under "Show details". Counts and short codes only, kept on your computer; "Copy report" is for a bug report you choose to send.
- **Free and open.** No subscription, no paywall. Read every line of code.
- **Gentle.** Adds offers one at a time with short random pauses, like a person clicking.
- **Keeps working.** You can switch to other tabs while it runs, and run two banks at the same time. During a run it answers the bank's own "Your session is about to end" warning (Chase, Citi, Wells Fargo) or refreshes the page every few minutes (Amex), and if the bank still signs you out, it waits and continues after you sign in again.

## Install

From the Chrome Web Store: *coming soon*.

From source (developer mode):

1. Download this repository (Code → Download ZIP) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `PerkIt` folder.
4. Pin PerkIt from the puzzle-piece menu.

Works in Chrome and other Chromium browsers (Edge, Brave), version 111 or newer.

## Use

1. Click the PerkIt icon and choose your bank. Sign in on the bank's page.
2. On the bank's offers page, open PerkIt and tick the cards you want.
   - Amex usually lets an offer go on only one card: drag cards to set which gets first pick.
   - Wells Fargo Deals belong to you, not to one card (they work with your eligible Wells Fargo cards), so PerkIt shows them as one "Wells Fargo card".
3. Choose:
   - **Add offers**: adds every offer not yet added, then saves the list with each offer's terms (minimum spend, cap, exact expiry).

   You don't need to press anything to keep your list current: whenever you open a bank's offers page, PerkIt quietly saves the offers of the card shown (it only reads what the page already loaded: no clicks, no scrolling, nothing shown).

   The first run on a bank can take a few minutes while PerkIt reads the terms of offers you added before. Later runs only read new ones.
4. A small box on the bank page shows progress. Press **Stop** anytime.

**New-offer reminder:** when you open a bank's offers page and some offers on that card aren't added yet, a small box says how many, with **Add for all cards** / **Just this card**. Close it with × to hide it for that card until tomorrow. Turn it off in the box or at the bottom of the popup.

**Offers for this site:** on a store's website, PerkIt's icon shows a small green number (how many offers you have there; "+" means 10 or more). PerkIt never sees your browsing: Chrome draws the number itself. If the box on store sites (below) is off, clicking the icon shows that store's offers above the usual popup: which card to use, the deal, minimum spend and expiry (offers not added yet too, so you can add them first). PerkIt knows a store's website from the bank's own link, a store name like "HEYDUDE.com", or the offer's terms. If PerkIt isn't sure (an offer with the same name as the site, but no known website), it says "Maybe" (in the box on store sites; in the popup if the box is off): answer **Yes** and it's remembered as that store's site, or **No** and it won't show there again.

**Offers on store sites (optional):** turn it on from the welcome page that opens after you install PerkIt, or in the popup, and PerkIt shows a small box on a store's page when you have an offer there, like shopping extensions do: which card to use, the deal and expiry. **Hide for now** folds it into a small "2 offers here" tab (click to open it again; it also folds by itself after 30 seconds); × (on the box or the tab) closes it on that store until Chrome restarts (the PerkIt popup on that site has **Show it again**); **Don't show on this site** turns it off there for good (the PerkIt popup on that site has **Show it again**). **Mark used** (in the box or in My offers) hides an offer you've already used on the card you pick (Undo right after); "Show" next to "used offers hidden" in My offers brings it back. Chrome asks for "all sites" access when you turn it on; PerkIt only compares the site name with your offers on your computer and never reads pages or saves your browsing.

**My offers** lists everything you've added across banks and cards: search by store; soonest expiry first.
**My cards** lists your cards. You can also add a card by hand (name and last 4 digits only).

PerkIt stops on its own, without guessing, if the bank shows a message it doesn't recognize or the card on the page changes.

## Your data

- Saved only in your browser (`chrome.storage.local`). Removing the extension deletes it.
- PerkIt stores card names and the last 4–5 digits the bank shows (e.g. "Freedom Unlimited …4242"), never full card numbers.
- Offers that disappear from the bank are marked "missing", then "ended". They are never wiped just because a page loaded slowly.

## If it stops working

Banks change their pages. If PerkIt finds no offers or can't add them, please [open an issue](../../issues) with the bank name and what PerkIt said (please remove any card digits). Each bank's page details live in one file, `src/banks/<bank>.js`, in the `SELECTORS` and `TEXT` blocks at the top.

## Adding a bank

1. Copy `src/banks/citi.js` (the simplest adapter) to `src/banks/<bank>.js` and describe the bank's page: how to find offers, the Add button, the "added" mark, and the card picker. `src/core/runner.js` does the rest (pacing, progress, stop, sign-out, saving).
2. Add an entry in `src/banks/index.js` and a `content_scripts` entry in `manifest.json`.
3. Test with **Save list only** and **Test: add 2** first.

Developer notes and tests: [dev/README.md](dev/README.md).

## Disclaimer

PerkIt is an independent project and is not affiliated with, endorsed by, or sponsored by JPMorgan Chase, American Express, Citi, Wells Fargo, or any other bank. Automated clicking may go against a bank's online terms, and a bank could limit your access. PerkIt only adds offers to the cards you choose, at a human pace, and never tries to get around an offer's rules, but use it at your own risk.

## License

[MIT](LICENSE)
