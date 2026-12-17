# PerkIt privacy policy

*Last updated: December 14, 2026*

**Short version: your data stays on your computer. PerkIt has no server and sends nothing to anyone but your bank.**

## What PerkIt reads

Only on the bank pages it supports (Chase, American Express, Citi), and only while you use them:

- The offers shown to you: store, reward, expiry, minimum spend, and whether each offer is added.
- The card names and last 4–5 digits the bank shows next to them (for example "Freedom Unlimited …4242").
- On Chase and Citi, the offer list the bank's own page already downloads. PerkIt keeps only the offer fields and drops everything else in that download (such as account details) right away.

PerkIt never reads or stores your password, full card numbers, balances, transactions, or statements.

## Where it is stored

In your browser's local extension storage (`chrome.storage.local`), on your computer only. If you add a card by hand, PerkIt saves only its name and last digits.

## What PerkIt sends

Nothing to anyone but your bank. PerkIt has no server, no account, no analytics, no ads, and no tracking. Your data is never sold, shared, or uploaded.

Normally PerkIt only clicks the bank's own buttons on the bank's page. If you turn on **Fast mode** (optional, for banks that offer it), PerkIt sends your bank the same "add this offer" (and, on Citi, "show offer details") requests the bank's own page sends when you press its "+" button, from that page, one at a time. On Chase that request is the "click" event Chase's page sends to Chase's own recommendation service (reco.chase.com). These go only to your bank, using your existing sign-in; the bank's security headers and offer tokens it reuses are kept only in that open page and are never saved.

Bank logos in the popup come from your browser's own icon cache (Chrome's favicon service), not from PerkIt.

## Permissions and why

- **storage / unlimitedStorage**: save your offers and cards on your computer.
- **Access to chase.com, americanexpress.com and online.citi.com**: read and add offers on those pages. PerkIt runs on no other sites.
- **favicon**: show bank logos from Chrome's icon cache.

## Deleting your data

Remove the extension from `chrome://extensions`: Chrome deletes all of PerkIt's stored data.

## Changes

Any change to this policy will be posted in this file, in PerkIt's public source code.

## Contact

Open an issue on PerkIt's GitHub repository.
