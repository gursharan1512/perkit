// node dev/tests/citidata.test.js src/banks/citi-data.js   (fake data only)
const fs = require('fs');
const assert = require('assert');
eval(fs.readFileSync(process.argv[2], 'utf8') + '\nglobalThis.PerkCitiData = PerkCitiData;');
const D = globalThis.PerkCitiData;
let n = 0;
const t = (name, fn) => { fn(); n++; };

const body = {
  cardArtDetails: [{ accountId: 'SECRET', displayProductName: 'Some Card - 0000' }],
  totalMerchantAwards: { awardAmount: '1' },
  merchantOffers: [
    { displayOffersCategory: 'Featured', offers: [
      { offerId: 'abc-1', offerStatus: 'ENROLLED', merchantName: 'StoreA', offerEndDate: 'Nov 30, 2026', redemptionType: 'Online_instore', offerTitle: '$10 Back', merchantImageURL: 'x' },
    ] },
    { displayOffersCategory: 'Shopping', offers: [
      { offerId: 'abc-1', offerStatus: 'ENROLLED', merchantName: 'StoreA', offerEndDate: 'Nov 30, 2026', redemptionType: 'Online_instore', offerTitle: '$10 Back' },
      { offerId: 'RKT-1', offerStatus: 'AVAILABLE', merchantName: 'shop.com', offerEndDate: 'Jan 5, 2027', redemptionType: 'Online', offerTitle: '4% Back' },
      { offerId: 'RN-2', offerStatus: 'AVAILABLE', merchantName: 'Diner', offerEndDate: 'bad', redemptionType: 'Instore', offerTitle: '5% Back' },
    ] },
  ],
};

t('extract keeps offer fields only, deduped', () => {
  const x = D.extract(body);
  assert.strictEqual(x.offers.length, 3);
  assert.ok(!JSON.stringify(x).includes('SECRET'));
  assert.deepStrictEqual(Object.keys(x.offers[0]).sort(), ['cat', 'channel', 'end', 'id', 'merchant', 'status', 'title']);
  assert.ok(x.offers.every(D.valid.bind(D)));
});
t('category from the row, not "Featured"', () => {
  const x = D.extract(body).offers;
  assert.deepStrictEqual(x.map((o) => o.cat), ['Shopping', 'Shopping', 'Shopping']);
});
t('extract on unknown format', () => { assert.strictEqual(D.extract({}), null); assert.strictEqual(D.extract(null), null); });
t('endDate', () => {
  assert.strictEqual(D.endDate('Nov 30, 2026'), '2026-11-30');
  assert.strictEqual(D.endDate('Jan 5, 2027'), '2027-01-05');
  assert.strictEqual(D.endDate('bad'), null);
});
t('fields', () => {
  const [a, b, c] = D.extract(body).offers.map((o) => D.fields(o, '2026-11-26'));
  assert.deepStrictEqual(a, { expiry: { date: '2026-11-30', source: 'exact', raw: 'Nov 30, 2026', seenAt: '2026-11-26' }, channel: 'any', category: 'Shopping' });
  assert.strictEqual(b.channel, 'online');
  assert.strictEqual(c.channel, 'in-store');
  assert.strictEqual(c.expiry, null);
});
t('details: min spend + max award + both channels', () => {
  const d = D.details("Enrolled\nStoreA\n$5 Back\nExpires Nov 30, 2026\nIn-Store\n&\nOnline\n\nSome Card - 0000\nOffer Details\n\nEarn $5 Back on a purchase of $55 or more.\n\nGreat store. Max award is a $5 statement credit.\n\nTerms of Use\n\nValid on a purchase of $55 or more.");
  assert.strictEqual(d.terms.minSpend, 55);
  assert.strictEqual(d.terms.maxReward, 5);
  assert.strictEqual(d.terms.channel, 'any');
  assert.strictEqual(d.terms.from, 'details');
  assert.strictEqual(d.expiry.date, '2026-11-30');
  assert.ok(!d.terms.text.includes('0000'));
});
t('details: online only, $1,000 min', () => {
  const d = D.details('Enrolled StoreB $50 Back Expires Dec 31, 2026 Online Offer Details Earn $50 Back on a purchase of $1,000 or more.');
  assert.strictEqual(d.terms.minSpend, 1000);
  assert.strictEqual(d.terms.channel, 'online');
});
t('details: any purchase = no min', () => {
  const d = D.details('Enrolled Lids 10% Back Expires Dec 31, 2026 In-Store Offer Details Earn 10% Back on any purchase. Terms of Use Offer applies to purchases of $5 or more.');
  assert.strictEqual(d.terms.minSpend, null);
  assert.strictEqual(d.terms.channel, 'in-store');
});
t('details: other wordings', () => {
  const a = D.details('Enrolled X 4% Back Expires Dec 31, 2026 Online Offer Details Earn 4% Back Terms of Use Maximum Reward of $15 per qualifying transaction.');
  assert.strictEqual(a.terms.maxReward, 15);
  const b = D.details('Enrolled X 4% Back Expires Dec 31, 2026 Online Offer Details Earn 4% Back Terms of Use Minimum Spend of $150 required.');
  assert.strictEqual(b.terms.minSpend, 150);
  const c = D.details('Enrolled X 5% Back Expires Dec 31, 2026 In-Store Offer Details Earned on qualifying dines up to the maximum limit of $2000.');
  assert.strictEqual(c.terms.maxReward, null);
  assert.strictEqual(c.terms.minSpend, null);
});
t('details: not a details pop-up', () => assert.strictEqual(D.details('Your session is about to expire'), null));
console.log(`ALL CITI DATA TESTS PASSED (${n})`);
