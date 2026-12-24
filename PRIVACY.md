# PerkIt privacy policy

*Last updated: December 19, 2026*

**Short version: your data stays on your computer. PerkIt has no server and sends nothing to anyone but your bank.**

## What PerkIt reads

Only on the bank pages it supports (Chase, American Express, Citi, Wells Fargo, and Capital One Offers if you allow it), and only while you use them:

- The offers shown to you: store, reward, expiry, minimum spend, and whether each offer is added.
- The card names and last 4–5 digits the bank shows next to them (for example "Freedom Unlimited …4242").
- On Chase, Amex and Citi, the offer list the bank's own page already downloads. PerkIt keeps only the offer fields (including the store's own website, such as "nike.com", and the bank's category for the offer, such as "Dining") and drops everything else in that download (such as account details) right away.
- On Capital One Offers (capitaloneoffers.com), only if you allow PerkIt there: the offer list the page already downloads. PerkIt keeps only each offer's store name, store website, reward text and whether it's online or in-store, and drops everything else (such as account details and the offers' own ids) right away. Then, to learn each offer's terms (minimum spend, new customers only, end date), it asks capitaloneoffers.com for that offer's details, the same request the page makes when you open an offer: only for offers with a dollar reward (such as "$30 back") that have no terms yet (or terms over 30 days old), one every 4–5 seconds, at most 50 a day, and none after Capital One says to wait. If Capital One refuses, it stops at once and waits as long as Capital One says. The popup has a Stop button. It keeps only the minimum, end date, the new-customers flag and the short exclusions text. It never opens "Shop now" and changes no links, so it doesn't affect how Capital One tracks your purchases.
- On Wells Fargo, the deal list the Deals page already keeps in its memory. PerkIt keeps only the deal fields (store, reward, end date, category and the deal's own text) and drops everything else there (such as your name and card details) right away. It makes no requests of its own to Wells Fargo.

**Offers for the site you're on.** When you click the PerkIt icon on a store's website, PerkIt reads that one tab's address (Chrome's "activeTab": only after your click, only that tab) to show your offers for that store. The address is used right there and never saved or sent. To light up its icon on stores you have offers for, PerkIt gives Chrome the list of those stores' websites, and Chrome itself checks the pages you open; PerkIt is not told which sites you visit. If you tell PerkIt "this store is this site" or "not this store", that choice is saved on your computer. Offers you mark "Mark used" are remembered on your computer too, until they end. Store websites from Amex's offer lists are also kept on your computer (store name and website only).

**Offers on store sites (optional, off until you turn it on).** If you turn on "Offers on store sites", Chrome asks you to let PerkIt "read and change your data on all websites". PerkIt uses it only like this: when a page finishes loading, it compares the page's site name (for example "nike.com") with your saved offers, on your computer. If you have an offer for that store, it shows a small box on the page; on every other site it does nothing. It never reads the page's content, and never saves or sends the sites you visit. It remembers, only until Chrome closes, which offer sites already showed the box (so it shows only a small tab after that), and keeps the sites where you chose "Don't show on this site" (undo from the PerkIt popup on that site). Turning the option off removes the permission.

PerkIt never reads or stores your password, full card numbers, balances, transactions, or statements.

## Where it is stored

In your browser's local extension storage (`chrome.storage.local`), on your computer only. If you add a card by hand, PerkIt saves only its name and last digits. For Chase it also saves the internal account number Chase's offers page uses for each card (shown in the page's address, not your card number), so the reminder can ask about your other cards.

**Health log.** PerkIt also keeps a small record of how its runs went (the popup's "Activity"): when each run ended and how, how many offers it added with Fast mode or by clicking, and short codes for anything it had to work around (for example "Fast mode fell back to clicking", "saved the list by scrolling: count not found"). It holds counts, times and short codes only: no store names, card names or digits, amounts, page text or web addresses. It stays on your computer like everything else. "Copy report" copies it to your clipboard so you can paste it into a bug report if you choose; PerkIt never sends it. "Clear activity" deletes it.

## What PerkIt sends

Nothing to anyone but your bank. PerkIt has no server, no account, no analytics, no ads, and no tracking. Your data is never sold, shared, or uploaded.

To add offers, PerkIt (in **Fast mode**, always on for the banks that have it) sends your bank the same "add this offer" (and, on Citi, "show offer details") requests the bank's own page sends when you press its "+" button, from that page, one at a time; if that doesn't work, it clicks the bank's own buttons on the page instead. On Amex it also reads the card's offer lists the way Amex's own Offers and "Added to Card" pages do, so it can save your list without scrolling, and, when you open Amex's offers page with new-offer reminders on, which of your other cards have offers not added yet (one read-only request per card). On Wells Fargo it is the "activate" request a click on a deal sends (with the page's own token), and the Deals page is reloaded once afterwards. On Chase that request is the "click" event Chase's page sends to Chase's own recommendation service (reco.chase.com); and, when you open Chase's offers page with new-offer reminders on, PerkIt asks Chase for your other cards' offer lists the same way the page asks for the card on screen (one read-only request per card), to tell you which have offers not added yet. These go only to your bank, using your existing sign-in; the bank's security headers and offer tokens it reuses are kept only in that open page and are never saved.

Bank logos in the popup come from your browser's own icon cache (Chrome's favicon service), not from PerkIt.

## Permissions and why

- **storage / unlimitedStorage**: save your offers and cards on your computer.
- **Access to chase.com, americanexpress.com, online.citi.com, and web.secure / connect.secure.wellsfargo.com**: read and add offers on those pages (on Wells Fargo's account summary, only to go on to the Deals page through its own "More Deals" button). Without the optional permission below, PerkIt runs on no other sites.
- **favicon**: show bank and store logos from Chrome's icon cache.
- **activeTab**: when you click the PerkIt icon, read that tab's address to show offers for that store. No access to any other tab or site, and none until you click.
- **declarativeContent**: light up PerkIt's icon on store websites you have offers for. Chrome does the matching; PerkIt doesn't see your browsing.
- **alarms**: once a day, just after midnight, update the icon numbers so offers that ended yesterday stop counting.
- **scripting**: draw the small offers box on a store's page (only with the optional permission below, only on stores you have an offer for).
- **Optional: access to all sites** (only if you turn on "Offers on store sites"; asked by Chrome at that moment, removed when you turn it off): see which site a tab is on, to show the box there.

## Deleting your data

Remove the extension from `chrome://extensions`: Chrome deletes all of PerkIt's stored data.

## Changes

Any change to this policy will be posted in this file, in PerkIt's public source code.

## Contact

Open an issue on PerkIt's GitHub repository.
