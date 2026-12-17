// node dev/tests/sites.test.js src/sites.js   (made-up offers only)
const fs = require('fs'), assert = require('assert');
const S = new Function(fs.readFileSync(process.argv[2], 'utf8') + '\nreturn PerkSites;')();
const today = '2026-12-16';
const offer = (merchant, more = {}) => ({ merchant, status: 'added', expiry: { date: '2027-01-31' }, ...more });

// --- addresses ---
assert.equal(S.host('https://www.nike.com/t/shoe?x=1'), 'www.nike.com');
assert.equal(S.host('chrome://extensions'), null);
assert.equal(S.host('http://192.168.1.1/'), null);
assert.equal(S.host('http://localhost:3000/'), null);
assert.equal(S.base('shop.nike.com'), 'nike.com');
assert.equal(S.base('www.argos.co.uk'), 'argos.co.uk');
assert.equal(S.base('co.uk'), null);
assert.equal(S.base('nike.com.scam.io'), 'scam.io'); // a look-alike is its own site
assert.equal(S.label('t-mobile.com'), 'tmobile');

// --- websites written in text ---
assert.deepEqual(S.domainsIn('Shop at www.Nike.com/sale or Nike.com today.'), ['nike.com']);
assert.deepEqual(S.domainsIn('Questions? help@cardlytics.com or visit https://l.cardlytics.com/r?x'), []);
assert.deepEqual(S.domainsIn('e.g. the U.S. only'), []);
assert.equal(S.fromLink('https://l.cardlytics.com/r/abc'), null); // tracking link: never a store
assert.equal(S.fromLink('www.fredmeyer.com'), 'fredmeyer.com');
assert.equal(S.fromLink('https://shop.lululemon.com/c/x'), 'lululemon.com');
assert.equal(S.fromLink('javascript:alert(1)'), null);

// --- store name is a website ---
assert.equal(S.nameSite('HEYDUDE.com - Shoes, slip-ons'), 'heydude.com');
assert.equal(S.nameSite('Total Wireless.com - Smartphones'), 'totalwireless.com');
assert.equal(S.nameSite('drunkelephant.com'), 'drunkelephant.com');
assert.equal(S.nameSite('Hotels.com/amex (Prepaid Hotel Purchases)'), 'hotels.com');
assert.equal(S.nameSite('Nike'), null);
assert.equal(S.nameSite('Jos. A. Bank'), null);

// --- terms websites must look like the store ---
assert.ok(S.related('outback.com', 'Outback Steakhouse'));
assert.ok(S.related('drinkhint.com', 'Hint Water'));
assert.ok(S.related('mypiada.com', 'Piada'));
assert.ok(!S.related('billabong.com', 'Zenni Optical'));
assert.ok(!S.related('wireless.com', 'Total Wireless')); // only the first word counts
assert.ok(!S.related('grill.com', 'Santa Fe Mexican Grill'));

// --- where each offer's website comes from (trust order) ---
assert.deepEqual(S.siteOf(offer('Fred Meyer', { bankSite: 'www.fredmeyer.com' })), { site: 'fredmeyer.com', how: 'bank' });
assert.deepEqual(S.siteOf(offer('HEYDUDE.com - Shoes')), { site: 'heydude.com', how: 'name' });
assert.deepEqual(S.siteOf(offer('Outback Steakhouse')), { site: 'outback.com', how: 'list' });
assert.deepEqual(S.siteOf(offer('Massage Envy', { terms: { text: 'Valid at massageenvy.com and cardlytics.com' } })), { site: 'massageenvy.com', how: 'terms' });
assert.equal(S.siteOf(offer('Zenni Optical', { terms: { text: 'Also see billabong.com and dickies.com' } })), null);
assert.equal(S.siteOf(offer('Zenni Optical', { bankSite: 'https://l.cardlytics.com/x' })), null); // tracking link ignored
assert.equal(S.siteOf(offer('Nike')), null);

// --- matching a page ---
const offers = [
  offer('Nike', { bankSite: 'nike.com', deal: '10% back' }),
  offer('Nike', { status: 'available' }),
  offer('Nike Old', { bankSite: 'nike.com', expiry: { date: '2026-12-01' } }), // ended
  offer('Nike Store', { bankSite: 'nike.com', terms: { channel: 'in-store' } }), // in-store only
  offer('Adidas', { bankSite: 'adidas.com' }),
  offer('Gone', { bankSite: 'nike.com', status: 'ended' }),
];
let m = S.match('https://www.nike.com/t/shoe', offers, { today });
assert.equal(m.site, 'nike.com');
assert.equal(m.sure.length, 1); // the bank-linked Nike offer
assert.equal(m.possible.length, 1); // "Nike" with no website: possible only
m = S.match('https://nike.com.scam.io/', offers, { today });
assert.equal(m.sure.length + m.possible.length, 0);
assert.equal(S.match('https://www.chase.com/', offers, { today }), null);
assert.equal(S.match('chrome://newtab', offers, { today }), null);
// taught: you said "Adidas" is this site; hidden: you said a match is wrong
m = S.match('https://www.adidas-group.com/', offers, { today, taught: { 'adidas-group.com': ['adidas'] } });
assert.equal(m.sure.length, 1);
m = S.match('https://www.nike.com/', offers, { today, hidden: { 'nike.com': ['nike'] } });
assert.equal(m.sure.length + m.possible.length, 0);

// --- sites that light up the icon: sure matches only ---
assert.deepEqual(S.allSites(offers, { today }), ['adidas.com', 'nike.com']);
assert.deepEqual(S.allSites([offer('Nike')], { today }), []); // a guess never lights the icon
assert.deepEqual(S.allSites([offer('Adidas')], { today, taught: { 'adidas.com': ['adidas'] } }), ['adidas.com']);

// --- store websites Amex sent apart from the offers (bankSites) ---
const saved = [offer('Meowtel - In-home cat sitting', { bank: 'amex', merchantKey: 'meowtel' }), offer('NoSite', { bank: 'amex', merchantKey: 'nosite' })];
const filled = S.withBankSites(saved, { amex: { meowtel: 'meowtel.com' }, chase: { nosite: 'x.com' } });
assert.equal(filled[0].bankSite, 'meowtel.com');
assert.equal(filled[1].bankSite, undefined); // another bank's list doesn't count
assert.equal(saved[0].bankSite, undefined); // the saved offers aren't changed
assert.equal(S.withBankSites([offer('A', { bank: 'amex', merchantKey: 'a', bankSite: 'own.com' })], { amex: { a: 'other.com' } })[0].bankSite, 'own.com');
assert.equal(S.withBankSites(saved, undefined), saved);
// "?…" = addresses named in the offer's text: only one that fits the store's name
const t1 = S.withBankSites([offer('Aldo', { bank: 'amex', merchantKey: 'aldo' }), offer('Miraval Resorts', { bank: 'amex', merchantKey: 'miravalresorts' })],
  { amex: { aldo: '?exploretock.com www.aldoshoes.com', miravalresorts: '?hyatt.com' } });
assert.deepEqual(t1.map((o) => o.bankSite), ['aldoshoes.com', undefined]);
// a link read on one card counts for the same store on the bank's other cards (not another bank's)
const twoCards = S.withBankSites([
  offer('Nike', { bank: 'chase', merchantKey: 'nike', cardId: 'c1', bankSite: 'nike.com' }),
  offer('Nike', { bank: 'chase', merchantKey: 'nike', cardId: 'c2' }),
  offer('Nike', { bank: 'citi', merchantKey: 'nike', cardId: 'c3' }),
]);
assert.deepEqual(twoCards.map((o) => o.bankSite), ['nike.com', 'nike.com', undefined]);
assert.equal(S.match('https://meowtel.com/book', filled, { today }).sure.length, 1);

// --- the box on a store's page: store -> offer -> cards ---
assert.equal(S.storeName('YouTube Premium: 50% off your plan'), 'YouTube Premium');
assert.equal(S.storeName('Nordstrom - Special Amex Offer'), 'Nordstrom');
assert.equal(S.storeName('7-Eleven'), '7-Eleven');
assert.equal(S.storeName('HEYDUDE.com'), 'HEYDUDE.com');
const g = S.group([
  { merchant: 'YouTube TV', deal: '$20 back', expires: 'Dec 29', card: 'Freedom Unlimited', added: true, bank: 'Chase' },
  { merchant: 'YouTube TV', deal: '$20 back', expires: 'Dec 29', card: 'Gold Card', added: false, bank: 'Amex' },
  { merchant: 'YouTube TV', deal: '$20 back', expires: 'Dec 29', card: 'Prime Visa', added: true, bank: 'Chase' },
  { merchant: 'YouTube TV', deal: '$20 back', expires: 'Dec 29', card: 'Prime Visa', added: true, bank: 'Chase' }, // same card twice
  { merchant: 'YouTube Premium: 50% off', deal: '50% back', expires: 'Dec 31', card: 'Prime Visa', added: true, bank: 'Chase' },
  { merchant: 'YouTube TV', deal: '$5 back', expires: 'Jan 9', card: 'Prime Visa', added: true, bank: 'Chase' }, // another offer, same store
]);
assert.deepEqual(g.map((st) => st.name), ['YouTube TV', 'YouTube Premium']);
assert.equal(g[0].offers.length, 2);
assert.deepEqual(g[0].offers[0].cards.map((c) => c.name), ['Freedom Unlimited', 'Prime Visa', 'Gold Card']); // added first, no repeats

// --- "Mark used": a mark is saved with the end date, or '' when the offer has none; both hide it ---
const used = { a: '2027-01-31', b: '' };
assert.deepEqual(S.withoutUsed([{ key: 'a' }, { key: 'b' }, { key: 'c' }, { merchant: 'no key' }], used).map((o) => o.key || 'none'), ['c', 'none']);
assert.equal(S.withoutUsed([{ key: 'a' }], null).length, 1);

console.log('sites ok');
