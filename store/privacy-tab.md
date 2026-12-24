# Chrome Web Store "Privacy practices" tab (answers)

The Web Store asks this even though PerkIt keeps everything on your computer: its rules say
extensions must disclose how they handle user data "even when data is processed or stored locally"
(developer.chrome.com/docs/webstore/program-policies/user-data-faq).

## Single purpose
PerkIt helps you use your credit cards' card-linked offers: it adds the offers on your bank's offers page for you, keeps one list of them, and shows which card has an offer when you're on a store's website.

## Permission justifications

**storage**: Saves your offers, card names and settings in Chrome on your computer. Nothing is sent anywhere.

**unlimitedStorage**: A list of offers across several cards and banks, kept with their terms and end dates, can grow past Chrome's default storage size. It all stays on your computer.

**favicon**: Shows each store's and bank's small website icon next to its offers, from Chrome's own icon cache. No requests are made to the store.

**activeTab**: When you click the PerkIt icon on a store's website, PerkIt reads that one tab's address to show your offers for that store. Only after your click, only that tab, and the address isn't saved.

**declarativeContent**: Lights up PerkIt's icon on store websites you have offers for. PerkIt gives Chrome the list of those stores' websites and Chrome does the matching, so PerkIt doesn't learn which sites you visit.

**scripting**: Starts PerkIt's scripts on capitaloneoffers.com only after you allow that site, and shows PerkIt's offers box on store websites only if you turn on "Offers on store sites".

**alarms**: Once a day, just after midnight, updates the icon numbers so offers that ended yesterday stop counting.

**Host permissions (chase.com, global.americanexpress.com, online.citi.com, web.secure.wellsfargo.com, connect.secure.wellsfargo.com)**: PerkIt reads the offers on your bank's own offers page, and adds them when you press Add offers. It only works in the tab you're signed in to and never sees your password.

**Optional host permissions (all sites)**: Asked for only if you turn on "Offers on store sites" (the box showing which card has an offer on a store's website), or when you allow Capital One Offers. Turning the setting off gives the access back.

## Are you using remote code?
No. All of PerkIt's code is in the package; it loads no scripts from anywhere.

## Data usage: what PerkIt handles (tick these)
- [x] **Financial and payment information**: card names and the last 4–5 digits the bank shows (for example "Freedom …1234"), and the offers on them (store, reward, minimum spend, end date). No full card numbers, balances or transactions.
- [x] **Website content**: the offer lists on your bank's offers page.

Leave unticked: Personally identifiable information, Health information, Authentication information (PerkIt never sees passwords), Personal communications, Location, Web history (the current tab's address is used once and not saved), User activity.

## Certifications (tick all three)
- [x] I do not sell or transfer user data to third parties, apart from the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Privacy policy URL
The repository is private, so PRIVACY.md has no public address yet. On submission day, make the
repository public and use:
https://github.com/gursharan1512/perkit/blob/main/PRIVACY.md
