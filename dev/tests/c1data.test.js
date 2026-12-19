// node dev/tests/c1data.test.js src/banks/capitalone-data.js src/offers.js src/sites.js   (made-up offers only)
const fs = require('fs');
const assert = require('assert');
const D = require(require('path').resolve(process.argv[2]));
eval(fs.readFileSync(process.argv[3], 'utf8') + '\nglobalThis.PerkOffers = PerkOffers;');
const O = globalThis.PerkOffers;
const Sites = require(require('path').resolve(process.argv[4]));
let n = 0;
const t = (name, fn) => {
  try {
    fn();
    n++;
  } catch (e) {
    console.error('FAILED:', name);
    throw e;
  }
};
// A made-up feed reply, shaped like Capital One's (with fields PerkIt must drop).
const item = (more = {}) => ({ merchantTLD: 'storeaaa.com', merchantDisplayName: 'Store A', type: 'Standard', id: 'X'.repeat(300), imageSrc: 'https://img/x.png', text: 'Online', buttonText: '2% back', offerSources: ['affiliate'], ...more });
const feed = { cursor: 'NEXT', accountName: 'SECRET', data: [
  item(),
  item({ merchantTLD: 'storebbb.com', merchantDisplayName: 'Store B', text: 'In-Store & Online', buttonText: 'Up to 21% back', offerSources: ['affiliate', 'cardLinked'] }),
  item({ merchantTLD: 'coffeeplace.com', merchantDisplayName: "Coffee's", text: 'In-Store & In-App', buttonText: 'Spend $5,\n earn $5', offerSources: ['cardLinked'] }),
  item({ merchantTLD: null, merchantDisplayName: 'Promo banner', buttonText: '', offerSources: [] }), // not an offer
  item({ merchantTLD: 'not a site', merchantDisplayName: 'Store C', offerSources: ['affiliate', 'coupon'] }),
] };

t('feed -> slim offers, only known fields', () => {
  const s = D.fromFeed(feed);
  assert.equal(s.length, 4);
  assert.deepEqual(Object.keys(s[0]).sort(), ['deal', 'inStore', 'name', 'online', 'site', 'where']);
  assert.ok(!JSON.stringify(s).includes('SECRET') && !JSON.stringify(s).includes('XXXX'), 'no account fields or offer ids');
  assert.equal(s[2].deal, 'Spend $5, earn $5');
  assert.equal(s[3].site, null, 'bad website dropped');
  assert.equal(D.fromFeed({ nope: 1 }), null);
});
t('records: online = link, in-store = instore, both = two records', () => {
  const [a, b, c] = D.fromFeed(feed).map((x) => D.records(x));
  assert.deepEqual(a.map((r) => [r.bankOfferId, r.status]), [['storeaaa.com|online', 'link']]);
  assert.deepEqual(b.map((r) => r.status), ['link', 'instore']);
  assert.equal(c[0].status, 'instore'); assert.equal(c[0].terms.channel, 'in-store');
  assert.ok(a[0].ageOut && a[0].bankSite === 'storeaaa.com');
});
t('"Up to" deals read as written', () => {
  assert.equal(O.describe({ deal: 'Up to 21% back' }), 'Up to 21% back');
  assert.equal(O.describe({ deal: '2% back' }), '2% back');
});
t('store site box: link offers count online, in-store ones do not', () => {
  const recs = D.fromFeed(feed).flatMap((x) => D.records(x)).map((r) => ({ ...r, key: 'k' + r.bankOfferId, bank: 'capitalone' }));
  const today = '2026-12-19';
  const m = Sites.match('https://www.storebbb.com/cart', recs, { today });
  assert.deepEqual(m.sure.map((o) => o.status), ['link']);
  assert.equal(Sites.match('https://coffeeplace.com/', recs, { today }).sure.length, 0);
});
t('card label from the page', () => {
  assert.equal(D.cardLabel('Savor...1234'), 'Savor …1234');
  assert.equal(D.cardLabel('Venture X …9876'), 'Venture X …9876');
  assert.equal(D.cardLabel('Earn 2% back'), null);
});
console.log(`ALL CAPITAL ONE DATA TESTS PASSED (${n})`);
