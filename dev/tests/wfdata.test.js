// node dev/tests/wfdata.test.js src/banks/wellsfargo-data.js src/offers.js   (made-up deals only)
const fs = require('fs');
const assert = require('assert');
const D = require(require('path').resolve(process.argv[2]));
eval(fs.readFileSync(process.argv[3], 'utf8') + '\nglobalThis.PerkOffers = PerkOffers;');
const O = globalThis.PerkOffers;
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

// A made-up deal as the page keeps it (plus fields PerkIt must drop).
const raw = (more = {}) => ({
  customer: { name: 'Jane Doe', id: 'CUST-123' },
  vendor: { id: 'v' },
  merchantOfferId: 'AB12CD34EF',
  merchantName: 'Sample Store',
  dealAmount: '10',
  amountType: '%',
  endDate: '01/31/27',
  expirationDate: '01/31/27',
  categoryName: 'FOOD_DRINK',
  status: 'AVAILABLE',
  isActivated: false,
  multiCardFlag: false,
  cards: [],
  activationCard: { accountNumLast4: '9999', productName: 'Some Card' },
  checkSum: 'secret-ish',
  longDescription: 'Earn 10% cash back on your Sample Store purchase, with a $7.00 cash back maximum. <b>Offer valid online only.</b><br/><br/>Sample Store sells things online and in stores.<br><br>Offer valid online only at US website samplestore.com',
  ...more,
});

t('slim keeps only deal fields', () => {
  const s = D.slim(raw());
  assert.deepStrictEqual(Object.keys(s).sort(), ['activated', 'amount', 'amountType', 'cards', 'category', 'end', 'id', 'merchant', 'multi', 'status', 'text'].sort());
  const str = JSON.stringify(s);
  for (const bad of ['Jane', 'CUST-123', '9999', 'secret-ish', 'Some Card']) assert(!str.includes(bad), bad);
  assert.strictEqual(s.id, 'AB12CD34EF');
  assert.strictEqual(s.cards, 0);
  assert(D.valid(s));
  assert(!/<|&/.test(s.text), 'plain text');
});

t('slim: activated list, or isActivated', () => {
  assert.strictEqual(D.slim(raw(), true).activated, true);
  assert.strictEqual(D.slim(raw({ isActivated: true })).activated, true);
  assert.strictEqual(D.slim(raw()).activated, false);
  assert.strictEqual(D.slim({ merchantName: 'x' }), null); // no id
  assert.strictEqual(D.slim(null), null);
});

t('one click activates only with no card to pick', () => {
  const s = (more) => D.slim(raw(more));
  assert(D.oneClick(s({ cards: [] })));
  assert(D.oneClick(s({ cards: [{}] })));
  assert(!D.oneClick(s({ cards: [{}], multiCardFlag: true })));
  assert(!D.oneClick(s({ cards: [{}, {}] })));
  assert(D.oneClick(s({ cards: [], multiCardFlag: true }))); // Wells Fargo's own rule: activates for all
});

t('end dates', () => {
  assert.strictEqual(D.endDate('12/31/26'), '2026-12-31');
  assert.strictEqual(D.endDate('1/2/27'), '2027-01-02');
  assert.strictEqual(D.endDate('01/31/2027'), '2027-01-31');
  assert.strictEqual(D.endDate('13/01/26'), null);
  assert.strictEqual(D.endDate('Dec 31, 2026'), null);
});

t('deal text and reward', () => {
  assert.strictEqual(D.dealText({ amount: '20', amountType: '$' }), '$20 cash back');
  assert.strictEqual(D.dealText({ amount: '2.5', amountType: '%' }), '2.5% cash back');
  assert.strictEqual(D.dealText({ amount: 'x', amountType: '%' }), '');
  assert.deepStrictEqual(O.parseReward('$20 cash back'), { kind: 'fixed', value: 20 });
  assert.deepStrictEqual(O.parseReward('10% cash back'), { kind: 'percent', value: 10 });
});

t('terms: max, min spend, where', () => {
  const T = (s) => D.terms(s);
  assert.deepStrictEqual(T('Earn 10% cash back on your X purchase, with a $7.00 cash back maximum. Offer valid in-store only.'), { minSpend: null, maxReward: 7, channel: 'in-store' });
  assert.deepStrictEqual(T('Earn 2% cash back on all of your X purchases, until a $3.00 cash back maximum is reached, when you spend $20 or more. Offer valid online only at US website x.com'), { minSpend: 20, maxReward: 3, channel: 'online' });
  assert.deepStrictEqual(T('Earn $15 cash back on your X purchase, when you spend $49 or more prior to offer expiration.'), { minSpend: 49, maxReward: null, channel: null });
  assert.deepStrictEqual(T('Earn 2% cash back on your X purchase, with a $2.00 cash back maximum. Offer only valid on purchases made at the pump.'), { minSpend: null, maxReward: 2, channel: 'in-store' });
  assert.strictEqual(T('Offer valid in-store in the US and online at US website x.com').channel, 'any');
  assert.strictEqual(T('Offer valid in-restaurant and for food purchases made online at US website x.com and through the merchant mobile app').channel, 'any');
  assert.strictEqual(T('Offer valid for food purchases made online at US website x.com and through the merchant mobile app').channel, 'online');
  // The store's own blurb ("shop online or in stores") is not a rule.
  assert.strictEqual(T('Earn 3% cash back. Shop online or in stores for great prices.').channel, null);
  assert.strictEqual(T('Earn $100 cash back on your X purchase, when you spend $1,000 or more.').minSpend, 1000);
  assert.strictEqual(T('with an $88.00 cash back maximum').maxReward, 88);
});

t('terms: the store blurb is not a rule', () => {
  const text = D.plain('Earn 10% cash back on your X purchase, with a $9.00 cash back maximum.<br/><br/>Free pickup when you spend $35 or more, online or in-store.<br><br>Offer valid in-store in the US only.');
  assert.deepStrictEqual(D.terms(text), { minSpend: null, maxReward: 9, channel: 'in-store' });
  assert.strictEqual(D.terms(D.plain('Earn $15 cash back on your X purchase, when you spend $49 or more.<br><br>Blurb.')).minSpend, 49);
});

t('fields: what PerkIt saves', () => {
  const f = D.fields(D.slim(raw()), '2026-12-17');
  assert.strictEqual(f.deal, '10% cash back');
  assert.deepStrictEqual(f.expiry, { date: '2027-01-31', source: 'exact', raw: '01/31/27', seenAt: '2026-12-17' });
  assert.strictEqual(f.category, 'FOOD_DRINK');
  assert.strictEqual(f.terms.maxReward, 7);
  assert.strictEqual(f.terms.channel, 'online');
  assert.strictEqual(f.terms.from, 'details');
  assert(/samplestore\.com/.test(f.terms.text)); // the store's website, for PerkSites (checked against the name there)
  assert.strictEqual(O.category({ merchant: 'Sample Store', bankCategory: f.category }), 'dining');
  assert.strictEqual(O.valueAt({ deal: f.deal, terms: f.terms }, 100), 7); // 10% of $100, capped at $7
});

console.log(`ALL WELLS FARGO DATA TESTS PASSED (${n})`);
