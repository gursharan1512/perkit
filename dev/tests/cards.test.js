const fs = require('fs');
const assert = require('assert');
const store = {};
global.chrome = { storage: { local: {
  get: async (k) => { const ks = typeof k === 'string' ? [k] : k; const r = {}; ks.forEach((x) => x in store && (r[x] = JSON.parse(JSON.stringify(store[x])))); return r; },
  set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))) } } };
global.PerkStore = { readOnly: false, ready: async () => {}, ymd: () => '2026-11-25', isLive: (o) => o.status === 'added' || o.status === 'available' };
const PerkCards = new Function(fs.readFileSync(process.argv[2], 'utf8') + '\nreturn PerkCards;')();
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// rules
ok(PerkCards.hasLongNumber('4111 1111 1111 1111'), 'spaced full number');
ok(PerkCards.hasLongNumber('4111-1111-1111'), 'dashed');
ok(PerkCards.hasLongNumber('123456'), '6 digits');
ok(!PerkCards.hasLongNumber('Sapphire 2024'), 'year ok');
ok(!PerkCards.hasLongNumber('Card 12 34'), 'short groups ok');
ok(PerkCards.validEnding('') && PerkCards.validEnding('1234') && PerkCards.validEnding('11001'), 'valid endings');
ok(!PerkCards.validEnding('123') && !PerkCards.validEnding('123456') && !PerkCards.validEnding('12a4'), 'bad endings');
ok(PerkCards.sameEnding('1001', '11001') && PerkCards.sameEnding('11001', '1001'), 'amex 4 vs 5');
ok(!PerkCards.sameEnding('1001', '11002') && !PerkCards.sameEnding('001', '11001'), 'mismatch / too short');
ok(PerkCards.kindOf('TOTAL CHECKING') === 'account' && PerkCards.kindOf('Freedom') === 'credit', 'kind');

// build
const base = {
  cards: {
    'amex-11001': { id: 'amex-11001', bank: 'amex', label: 'Platinum Card® …11001', product: 'Platinum Card®', last4: '11001', lastSeenAt: '2026-11-20' },
    'chase-3333': { id: 'chase-3333', bank: 'chase', label: 'Freedom Unlimited …3333', product: 'Freedom Unlimited', last4: '3333', lastSeenAt: '2026-11-25' },
    'chase-9999': { id: 'chase-9999', bank: 'chase', label: 'Old Card …9999', product: 'Old Card', last4: '9999', lastSeenAt: '2026-10-01' },
  },
  cardsCache: {
    amex: { cards: [{ label: 'Platinum Card® …11001', index: 0 }, { label: 'Blue Cash Everyday® …22004', index: 1 }] },
    chase: { cards: [{ label: 'TOTAL CHECKING …1111', index: 0 }, { label: 'Freedom Unlimited …3333', index: 1 }] },
  },
  manualCards: {
    'manual-a': { id: 'manual-a', bank: 'amex', product: 'My Plat', ending: '1001' }, // twin of amex-11001
    'manual-b': { id: 'manual-b', bank: 'citi', product: 'Double Cash', ending: null },
    'manual-c': { id: 'manual-c', bank: 'other', bankName: 'Local CU', product: 'Visa', ending: '1234' },
  },
  offers: { a: { cardId: 'amex-11001', status: 'added' }, b: { cardId: 'amex-11001', status: 'added' }, c: { cardId: 'chase-3333', status: 'available' } },
  cardSettings: { 'chase|1111': { hidden: true } },
  today: '2026-11-25', isLive: PerkStore.isLive,
};
const list = PerkCards.build(base);
const by = (p) => list.find((c) => c.product === p);
ok(list.length === 7, 'count ' + list.length + ' ' + list.map((c) => c.product));
ok(by('Platinum Card®').addedCount === 2 && by('Platinum Card®').linkedManualId === 'manual-a', 'plat merged w/ manual');
ok(!by('My Plat'), 'manual twin not shown');
ok(by('Blue Cash Everyday®').source === 'auto' && by('Blue Cash Everyday®').id.startsWith('seen:'), 'seen card');
ok(by('Old Card').active === false, 'closed card inactive');
ok(by('Freedom Unlimited').active === true, 'active');
ok(by('TOTAL CHECKING').kind === 'account' && by('TOTAL CHECKING').hidden, 'checking hidden + account');
ok(by('Double Cash').source === 'manual' && by('Double Cash').bankName === 'Citi', 'manual citi');
ok(by('Visa').bankName === 'Local CU', 'other bank name');
// seen key == identified key (hide survives first identify)
ok(PerkCards.keyOf({ source: 'auto', bank: 'amex', ending: '22004' }) === by('Blue Cash Everyday®').key, 'stable key');

(async () => {
  let r = await PerkCards.addManual({ bank: 'citi', product: 'Custom 4111111111111111', ending: '' });
  ok(!r.ok && /full card number/.test(r.error), 'refuse full number in name');
  r = await PerkCards.addManual({ bank: 'citi', product: 'Custom', ending: '123456' });
  ok(!r.ok, 'refuse 6-digit ending');
  r = await PerkCards.addManual({ bank: 'other', product: 'X', ending: '' });
  ok(!r.ok && /bank name/.test(r.error), 'other needs name');
  r = await PerkCards.addManual({ bank: 'nope', product: 'X' });
  ok(!r.ok, 'unknown bank');
  r = await PerkCards.addManual({ bank: 'citi', product: '  Double Cash ', ending: '1234' });
  ok(r.ok && store.manualCards[r.card.id].product === 'Double Cash' && r.card.id.startsWith('manual-'), 'saved');
  const removed = await PerkCards.removeManual(r.card.id);
  ok(!store.manualCards[r.card.id] && removed, 'removed');
  await PerkCards.restoreManual(removed);
  ok(store.manualCards[r.card.id], 'undo');
  await PerkCards.setHidden('x', true); ok(store.cardSettings.x.hidden, 'hide');
  await PerkCards.setHidden('x', false); ok(!store.cardSettings.x.hidden, 'unhide');
  PerkStore.readOnly = true;
  r = await PerkCards.addManual({ bank: 'citi', product: 'Y' }); ok(!r.ok, 'read-only blocks');
  console.log(`ALL CARD TESTS PASSED (${n})`);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
