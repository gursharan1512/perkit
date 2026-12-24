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
const det = (excl, text, extra = {}) => ({ success: true, offer: { merchantTLD: 'storeaaa.com', merchantDisplayName: 'Store A', termsAndConditions: [{ title: 'x', markdownTextSections: [text] }], affiliate: { callouts: excl ? [{ type: 'exclusion', markdownText: `**Review exclusions:** ${excl}` }] : [] }, ...extra } });
t('terms: new customers only, minimum and end date', () => {
  const d = D.details(det('Only eligible for the first purchase to new customers. Not eligible for gift cards.', 'Purchase of $50 or more required. Offer ends 1/31/27.'));
  assert.equal(d.key, 'storeaaa.com');
  assert.equal(d.newOnly, true); assert.equal(d.catch, 'New customers only');
  assert.equal(d.minSpend, 50); assert.equal(d.endDate, '2027-01-31');
  assert.equal(d.exclusions, 'Only eligible for the first purchase to new customers. Not eligible for gift cards.');
});
t('terms: "your first purchase with the card" is not new customers only', () => {
  assert.equal(D.details(det('', 'Earn $10 back on your first purchase of $50 or more with your enrolled card.')).newOnly, false);
  assert.equal(D.details(det('', 'This offer is only available to new customers.')).newOnly, true);
  assert.equal(D.details(det('Not eligible for gift cards.', 'Valid for new customers only.')).newOnly, true);
});
t('terms: "first paid subscription" is new customers only', () => {
  assert.equal(D.details(det('Only eligible for first paid subscription. Use of other codes may invalidate it.', 'x')).newOnly, true);
});
t('terms: other wordings of a minimum', () => {
  assert.equal(D.details(det('', 'Minimum purchase of $1,250.00 required.')).minSpend, 1250);
  assert.equal(D.details(det('', 'Make a minimum spend $35 at the store.')).minSpend, 35);
  assert.equal(D.details(det('', 'Spend of $20 or more.')).minSpend, 20);
});
t('terms: none named stays unknown (not $0, not new-only)', () => {
  const d = D.details(det('Not eligible for gift cards.', 'To earn the rebate you must make an eligible purchase. Payouts within 45 days.'));
  assert.equal(d.minSpend, null); assert.equal(d.newOnly, false); assert.equal(d.endDate, null);
  assert.equal(d.catch, null);
});
t('terms: past end dates dropped, bad replies ignored', () => {
  assert.equal(D.details(det('', 'Offer ends Jan 5, 2026.'), '2026-12-21').endDate, null);
  assert.equal(D.details(det('', 'Offer ends Jan 5, 2027.'), '2026-12-21').endDate, '2027-01-05');
  assert.equal(D.details(null), null); assert.equal(D.details({ offer: {} }), null); assert.equal(D.details({ offer: 'x' }), null);
});
t('terms: only the offer facts are kept', () => {
  const d = D.details(det('', 'x', { id: 'SECRET', accountRef: 'SECRET' }));
  assert.ok(!/SECRET/.test(JSON.stringify(d)));
  const sv = D.saved({ minSpend: 25, newOnly: false, catch: null, endDate: '2027-01-05' }, true);
  assert.deepEqual(sv.terms, { v: D.TERMS_V, channel: 'in-store', minSpend: 25, newOnly: false });
  assert.deepEqual(sv.expiry, { date: '2027-01-05', source: 'exact' });
});
t('"Up to" deals show a known minimum', () => {
  assert.equal(O.describe({ deal: 'Up to 21% back', terms: { minSpend: 25 } }), 'Up to 21% back on $25+');
  assert.equal(O.describe({ deal: '$30 back', reward: { kind: 'fixed', value: 30 }, terms: { minSpend: 50 } }), '$30 back on $50+');
});
t('teasers ("Shop Now") are not offers', () => {
  assert.equal(D.slim({ merchantDisplayName: 'Teaser', merchantTLD: 'teaser.com', buttonText: 'Shop Now', offerSources: ['affiliate'] }), null);
});
t('terms: in-store reward tiers and "Use by" date (no year)', () => {
  const j = { success: true, offer: { merchantTLD: 'storeccc.com', merchantDisplayName: 'Store C', termsAndConditions: [{ title: 'x', markdownTextSections: ['Use the card you activated it on.'] }],
    cardLinked: { displayAmount: 'Up to $50 back', categories: [{ name: 'Purchases $200 and up', displayAmount: '$50 back' }], callouts: [{ type: 'duration', markdownText: '**Use by** Tuesday, December 29th' }] } } };
  const d = D.details(j, '2026-12-22');
  assert.equal(d.minSpend, 200); assert.deepEqual(d.tiers, [{ min: 200, reward: '$50 back' }]);
  assert.equal(d.endDate, '2026-12-29');
  assert.equal(D.details(j, '2026-12-30').endDate, '2027-12-29'); // a date already gone this year means next year
  assert.equal(O.describe({ deal: 'Up to $50 back', terms: D.saved(d, true).terms }), '$50 back on $200+');
  const two = { ...j, offer: { ...j.offer, cardLinked: { ...j.offer.cardLinked, categories: [{ name: 'Purchases $500 and up', displayAmount: '$100 back' }, { name: 'Purchases $200 and up', displayAmount: '$50 back' }] } } };
  const d2 = D.details(two, '2026-12-22');
  assert.equal(d2.minSpend, 200); assert.equal(d2.tiers.length, 2);
  assert.equal(O.describe({ deal: 'Up to $100 back', terms: { minSpend: 200, tiers: d2.tiers } }), 'Up to $100 back on $200+');
});
t('terms: "between $X and $Y" tier (Nordstrom), "$0 back" is not a tier', () => {
  const j = { success: true, offer: { merchantTLD: 'storeddd.com', merchantDisplayName: 'Store D', termsAndConditions: [],
    cardLinked: { displayAmount: 'Up to $50 back', categories: [{ name: 'Purchases $200 and up', displayAmount: '$50 back' }, { name: 'Purchases between $120 and $200', displayAmount: '$30 back' }, { name: 'Purchases less than $120', displayAmount: '$0 back' }], callouts: [] } } };
  const d = D.details(j, '2026-12-23');
  assert.deepEqual(d.tiers, [{ min: 120, reward: '$30 back' }, { min: 200, reward: '$50 back' }]);
  assert.equal(d.minSpend, 120);
  const s = D.saved(d, true).terms;
  assert.equal(s.v, D.TERMS_V);
  assert.equal(O.describe({ deal: 'Up to $50 back', terms: s }), 'Up to $50 back on $120+');
});
t('no terms from Capital One: skipped for a week, then asked again', () => {
  assert.equal(D.noTerms({ termsNone: '2026-12-23' }, '2026-12-23'), true);
  assert.equal(D.noTerms({ termsNone: '2026-12-23' }, '2026-12-29'), true);
  assert.equal(D.noTerms({ termsNone: '2026-12-23' }, '2026-12-30'), false);
  assert.equal(D.noTerms({ termsNone: '2026-12-23', terms: { v: D.TERMS_V, at: '2026-12-23T10:00:00Z' } }, '2026-12-23'), false); // has current terms after all
  assert.equal(D.noTerms({ termsNone: 'junk' }, '2026-12-23'), false);
  assert.equal(D.noTerms({}, '2026-12-23'), false);
});
t('terms read by this version, under 30 days old, count as saved', () => {
  const v = D.TERMS_V;
  assert.equal(D.hasTerms({ terms: { v, at: '2026-12-20T10:00:00Z' } }, '2026-12-24'), true);
  assert.equal(D.hasTerms({ terms: { at: '2026-12-20T10:00:00Z' } }, '2026-12-24'), false); // older version: read again
  assert.equal(D.hasTerms({ terms: { v, at: '2026-11-20T10:00:00Z' } }, '2026-12-24'), false); // over 30 days
  assert.equal(D.hasTerms({}, '2026-12-24'), false);
  // Old terms and no details today: skipped for a week (not asked on every visit).
  assert.equal(D.noTerms({ terms: { at: '2026-12-01T10:00:00Z' }, termsNone: '2026-12-24' }, '2026-12-24'), true);
});
t('terms: "between $120 - $200" and "between $120-$200" tiers', () => {
  for (const name of ['Purchases between $120 - $200', 'Purchases between $120-$200', 'Purchases between $120 to $200']) {
    const j = { success: true, offer: { merchantTLD: 'storeeee.com', merchantDisplayName: 'E', cardLinked: { categories: [{ name, displayAmount: '$30 back' }] } } };
    assert.deepEqual(D.details(j, '2026-12-24').tiers, [{ min: 120, reward: '$30 back' }], name);
  }
});
console.log(`ALL CAPITAL ONE DATA TESTS PASSED (${n})`);
