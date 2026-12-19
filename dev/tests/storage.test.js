const fs = require('fs');
const assert = require('assert');
function makeChrome(initial) {
  let data = structuredClone(initial);
  return { storage: { local: {
    async get(keys) { if (keys === null) return structuredClone(data); const ks = Array.isArray(keys) ? keys : [keys]; const o = {}; for (const k of ks) if (k in data) o[k] = structuredClone(data[k]); return o; },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
    async remove(k) { (Array.isArray(k) ? k : [k]).forEach((x) => delete data[x]); },
  } }, _data: () => data };
}
function load(chrome) {
  const src = fs.readFileSync(process.argv[2], 'utf8');
  return new Function('chrome', src + '\nreturn PerkStore;')(chrome);
}
(async () => {
  const today = new Date(); const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const plus = (n) => { const d = new Date(); d.setDate(d.getDate()+n); return ymd(d); };

  // 1) v2 -> v4 migration keeps data (and splits it per bank)
  const v2 = { schema: 2, offers: {
    'chase|Freedom Unlimited …3333|CDLX:1': { key:'chase|Freedom Unlimited …3333|CDLX:1', bank:'chase', card:'Freedom Unlimited …3333', id:'CDLX:1', merchant:'Turo', deal:'$30 cash back', added:true, expires: plus(5), expiringSoon:true, lastSeen: ymd(today), firstSeen: ymd(today) },
    'chase|Prime Visa …4242|FIGG:2': { key:'chase|Prime Visa …4242|FIGG:2', bank:'chase', card:'Prime Visa …4242', id:'FIGG:2', merchant:'HP.com', deal:'8% cash back', added:false, expires:null, lastSeen: ymd(today) },
  }};
  let c = makeChrome(v2); let S = load(c);
  const all = await S.getAll();
  assert.equal(Object.keys(all.offers).length, 2, 'migration kept both offers');
  assert.deepEqual(Object.keys(all.cards).sort(), ['chase-3333', 'chase-4242']);
  const turo = all.offers['chase|chase-3333|CDLX:1'];
  assert.equal(turo.status, 'added'); assert.equal(turo.expiry.date, plus(5)); assert.equal(turo.merchant, 'Turo');
  assert.equal(c._data().meta.schemaVersion, 4); assert.ok(c._data().backup_v2, 'backup kept'); assert.ok(!('schema' in c._data()));
  assert.ok(!('offers' in c._data()) && !('cards' in c._data()), 'old shared lists removed');
  assert.equal(Object.keys(c._data()['offers:chase']).length, 2); assert.equal(Object.keys(c._data()['cards:chase']).length, 2);
  // running migration again (second context) is a no-op
  S = load(c); await S.getAll(); assert.equal(Object.keys(c._data()['offers:chase']).length, 2);
  console.log('ok migration');

  // 2) card matching: same account, reissued with new last4 -> same card id
  const cardsMap = {};
  const id1 = S.matchOrCreateCard(cardsMap, { bank:'chase', label:'Prime Visa …4242', product:'Prime Visa', last4:'4242', accountKey:'aaa' });
  const id2 = S.matchOrCreateCard(cardsMap, { bank:'chase', label:'Prime Visa …1234', product:'Prime Visa', last4:'1234', accountKey:'aaa' });
  assert.equal(id1, id2); assert.equal(cardsMap[id1].last4, '1234'); assert.deepEqual(cardsMap[id1].aliases, ['Prime Visa …4242','Prime Visa …1234']);
  // migrated card without accountKey gets adopted when first seen with one
  const id3 = S.matchOrCreateCard(cardsMap, { bank:'chase', label:'Freedom …3333', product:'Freedom', last4:'3333' });
  const id4 = S.matchOrCreateCard(cardsMap, { bank:'chase', label:'Freedom …3333', product:'Freedom', last4:'3333', accountKey:'bbb' });
  assert.equal(id3, id4);
  // different account, same last4 (household) -> different card
  const id5 = S.matchOrCreateCard(cardsMap, { bank:'chase', label:'Freedom …3333', product:'Freedom', last4:'3333', accountKey:'ccc' });
  assert.notEqual(id5, id4);
  // same last4 at a different bank -> different card
  const id6 = S.matchOrCreateCard(cardsMap, { bank:'amex', label:'Gold …3333', product:'Gold', last4:'3333' });
  assert.notEqual(id6, id4);
  console.log('ok card matching', id1, id3, id5, id6);

  // 3) scans never delete; incomplete scan leaves unseen alone; complete scans mark missing then ended
  c = makeChrome({ meta:{schemaVersion:4} }); S = load(c);
  const rec = (id, status='available') => ({ key:`chase|chase-3333|${id}`, bank:'chase', cardId:'chase-3333', bankOfferId:id, merchant:id, deal:'5% cash back', status, expiry:{date:plus(10), source:'daysLeft', raw:'10d left', seenAt:ymd(today)}, expiringSoon:false, rawText:id });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('B','added'), rec('C')], complete:true });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A')], complete:false });
  let o = c._data()['offers:chase'];
  assert.equal(Object.keys(o).length, 3); assert.equal(o['chase|chase-3333|B'].status, 'added', 'incomplete scan left B alone');
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C')], complete:true });
  o = c._data()['offers:chase']; assert.equal(o['chase|chase-3333|B'].status, 'missing');
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C')], complete:true });
  o = c._data()['offers:chase']; assert.equal(o['chase|chase-3333|B'].status, 'ended'); assert.equal(o['chase|chase-3333|B'].endReason, 'gone');
  // comes back -> live again
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('B','added'), rec('C')], complete:true });
  o = c._data()['offers:chase']; assert.equal(o['chase|chase-3333|B'].status, 'added'); assert.equal(o['chase|chase-3333|B'].missCount, 0);
  // other card untouched by this card's scan
  await S.applyScan({ bank:'chase', cardId:'chase-4242', records:[{...rec('Z'), key:'chase|chase-4242|Z', cardId:'chase-4242'}], complete:true });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A')], complete:true });
  assert.equal(c._data()['offers:chase']['chase|chase-4242|Z'].status, 'available');
  // Amex-style full run that can't prove it saw every offer: "not added" offers unseen for a week end;
  // recently seen ones and added ones stay
  c = makeChrome({ meta:{schemaVersion:4}, 'offers:amex':{
    old:{ key:'old', bank:'amex', cardId:'p', status:'available', lastSeenAt: plus(-20) },
    recent:{ key:'recent', bank:'amex', cardId:'p', status:'available', lastSeenAt: plus(-3) },
    oldAdded:{ key:'oldAdded', bank:'amex', cardId:'p', status:'added', lastSeenAt: plus(-20), expiry:{date:plus(30), source:'exact'} },
    otherCard:{ key:'otherCard', bank:'amex', cardId:'q', status:'available', lastSeenAt: plus(-20) } } }); S = load(c);
  await S.applyScan({ bank:'amex', cardId:'p', records:[], complete:false });
  assert.equal(c._data()['offers:amex'].old.status, 'available', 'no staleBefore (silent save): left alone');
  await S.applyScan({ bank:'amex', cardId:'p', records:[], complete:false, staleBefore: plus(-7) });
  o = c._data()['offers:amex'];
  assert.equal(o.old.status, 'ended'); assert.equal(o.old.endReason, 'gone');
  assert.equal(o.recent.status, 'available'); assert.equal(o.oldAdded.status, 'added'); assert.equal(o.otherCard.status, 'available');
  console.log('ok scans never delete');

  // 4) saveAdded marks addedByPerkIt and survives later scans; fresh scan corrects a wrong "added"
  await S.saveAdded(rec('C'));
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C','added')], complete:false });
  o = c._data()['offers:chase']['chase|chase-3333|C']; assert.equal(o.status, 'added'); assert.equal(o.addedByPerkIt, true); assert.ok(o.addedAt);
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('C','available')], complete:false });
  assert.equal(c._data()['offers:chase']['chase|chase-3333|C'].status, 'available', 'fresh scan wins');
  console.log('ok saveAdded');

  // 5) exact expiry never replaced by estimate; expired -> ended (kept), isLive false
  c = makeChrome({ meta:{schemaVersion:4}, 'offers:chase':{ k:{ key:'k', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(3), source:'exact'} } } }); S = load(c);
  await S.applyScan({ bank:'chase', cardId:'x', records:[{ key:'k', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(9), source:'daysLeft'} }], complete:false });
  assert.equal(c._data()['offers:chase'].k.expiry.date, plus(3));
  c = makeChrome({ meta:{schemaVersion:4}, 'offers:chase':{ old:{ key:'old', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(-2), source:'daysLeft'} }, ancient:{ key:'ancient', bank:'chase', cardId:'x', status:'ended', endedAt: plus(-500) } } }); S = load(c);
  await S.applyScan({ bank:'chase', cardId:'y', records:[], complete:false });
  assert.equal(c._data()['offers:chase'].old.status, 'ended'); assert.equal(c._data()['offers:chase'].old.endReason, 'expired');
  assert.ok(!c._data()['offers:chase'].ancient, 'very old history dropped');
  assert.equal(S.isLive({ status:'added', expiry:{date:plus(-1)} }), false); assert.equal(S.isLive({ status:'added', expiry:{date:ymd(today)} }), true);
  console.log('ok expiry');

  // 6) newer schema -> read-only, nothing written
  c = makeChrome({ meta:{schemaVersion:9}, offers:{} }); S = load(c);
  await S.ready(); assert.equal(S.readOnly, true);
  await S.saveAdded({ key:'chase|x|q', bank:'chase' }); assert.ok(!c._data()['offers:chase']);
  console.log('ok newer schema is read-only');

  // 7) run locks: one run per bank, up to MAX_PARALLEL (2) banks at once
  c = makeChrome({}); S = load(c); await S.ready();
  assert.equal(await S.takeLock('chase', 't1'), true); assert.equal(await S.takeLock('chase', 't2'), 'busy'); assert.equal(await S.takeLock('chase', 't1'), true);
  assert.equal(await S.takeLock('amex', 'a1'), true, 'a second bank can run at the same time');
  assert.equal(await S.takeLock('citi', 'c1'), 'max', 'a third bank waits');
  await S.releaseLock('chase', 't1'); assert.equal(await S.takeLock('citi', 'c1'), true, 'room again');
  assert.equal(await S.takeLock('chase', 't2'), 'max');
  assert.deepEqual((await S.busyBanks()).sort(), ['amex', 'citi']);
  console.log('ok locks');

  // 8) fresh install -> schema 3, no backup
  c = makeChrome({}); S = load(c); await S.ready(); assert.ok(!c._data().meta || c._data().meta.schemaVersion === 4);
  console.log('ALL PASSED');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
// 9) fresh install writes meta, so later loads never re-migrate
(async () => {
  await new Promise((r) => setTimeout(r, 50));
  const c = makeChrome({}); let S = load(c); await S.ready();
  assert.equal(c._data().meta.schemaVersion, 4);
  await c.storage.local.set({ 'cards:chase': { 'chase-1': { id: 'chase-1', bank: 'chase', aliases: [] } }, 'offers:chase': { k: { v: 3, key: 'k' } } });
  S = load(c); await S.ready();
  assert.ok(c._data()['cards:chase']['chase-1'], 'cards kept'); assert.ok(!c._data().backup_v1, 'no re-migration');
  console.log('ok fresh install meta');
})();
// 10) v3 -> v4: split per bank, keep each bank's last message, drop an old run in progress
(async () => {
  await new Promise((r) => setTimeout(r, 100));
  const c = makeChrome({ meta: { schemaVersion: 3 },
    cards: { 'chase-1111': { id: 'chase-1111', bank: 'chase', aliases: [] }, 'amex-22222': { id: 'amex-22222', bank: 'amex', aliases: [] } },
    offers: { 'chase|chase-1111|A': { v: 3, key: 'chase|chase-1111|A', bank: 'chase', status: 'added' }, 'amex|amex-22222|B': { v: 3, key: 'amex|amex-22222|B', bank: 'amex', status: 'available' } },
    status: { state: 'done', text: 'Added 3 offers.', bank: 'amex', at: 1 }, activeRun: { token: 'x', bank: 'amex' }, runLock: { token: 'x', beat: 1 } });
  const S = load(c); const all = await S.getAll(); const d = c._data();
  assert.equal(Object.keys(all.offers).length, 2); assert.equal(Object.keys(all.cards).length, 2);
  assert.ok(d['offers:chase']['chase|chase-1111|A'] && d['offers:amex']['amex|amex-22222|B'], 'split per bank');
  assert.ok(d['cards:chase']['chase-1111'] && d['cards:amex']['amex-22222']);
  assert.equal(d['status:amex'].text, 'Added 3 offers.');
  for (const k of ['offers', 'cards', 'status', 'activeRun', 'runLock']) assert.ok(!(k in d), `${k} removed`);
  assert.ok(d.backup_v3 && Object.keys(d.backup_v3.offers).length === 2, 'backup of the old lists');
  // each bank writes only its own list
  await S.saveAdded({ key: 'amex|amex-22222|B', bank: 'amex', status: 'added' });
  assert.equal(c._data()['offers:amex']['amex|amex-22222|B'].status, 'added');
  assert.equal(c._data()['offers:chase']['chase|chase-1111|A'].status, 'added');
  console.log('ok v3 -> v4 split');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
// 11) review fixes: waiting runs keep their place; simultaneous starts respect the limit;
//     migration rewrites a stale running/waiting message, keeps newer data, infers a card's bank
(async () => {
  await new Promise((r) => setTimeout(r, 200));
  const now = Date.now();
  // a) Chase waits for sign-in (no lock), Amex runs: a third bank must wait; Chase can still continue
  let c = makeChrome({ meta: { schemaVersion: 4, banks: [] }, 'run:chase': { token: 'c', bank: 'chase', signedOutAt: now }, 'lock:amex': { token: 'a', beat: now, since: now } });
  let S = load(c); await S.ready();
  assert.deepEqual((await S.busyBanks()).sort(), ['amex', 'chase'], 'a waiting run counts');
  assert.equal(await S.takeLock('citi', 'x'), 'max', 'third bank waits while one is signed out');
  assert.equal(await S.takeLock('chase', 'c'), true, 'the waiting bank gets its place back');
  // b) Chase running; Amex and Citi start at the same moment: only one of them may get in
  c = makeChrome({ meta: { schemaVersion: 4, banks: [] }, 'lock:chase': { token: 'c', beat: now, since: now - 60000 } });
  S = load(c); await S.ready();
  const [a, b] = await Promise.all([S.takeLock('amex', 'a1'), S.takeLock('citi', 'c1')]);
  assert.equal([a, b].filter((x) => x === true).length, 1, `exactly one starts (got ${a}, ${b})`);
  assert.equal((await S.busyBanks()).length, 2, 'never 3 at once');
  // c) migration: stale 'waiting' message rewritten; card without bank kept; newer data kept
  c = makeChrome({ meta: { schemaVersion: 3 },
    cards: { 'chase-4242': { id: 'chase-4242', aliases: [] } },
    offers: { 'chase|chase-4242|A': { v: 3, key: 'chase|chase-4242|A', bank: 'chase', cardId: 'chase-4242', status: 'available' } },
    status: { state: 'waiting', text: 'Chase signed you out. Sign in again and PerkIt will continue…', bank: 'chase', at: 1 },
    activeRun: { token: 'r', bank: 'chase', signedOutAt: 1 },
    'offers:chase': { 'chase|chase-4242|B': { v: 3, key: 'chase|chase-4242|B', bank: 'chase', status: 'added' } } });
  S = load(c); await S.ready(); const d = c._data();
  assert.equal(d['status:chase'].state, 'stopped'); assert.match(d['status:chase'].text, /Add offers to continue/);
  assert.ok(d['cards:chase']['chase-4242'] && d['cards:chase']['chase-4242'].bank === 'chase', 'card without bank kept');
  assert.ok(d['offers:chase']['chase|chase-4242|A'] && d['offers:chase']['chase|chase-4242|B'], 'old and newer offers both kept');
  console.log('ok review fixes');

  // Wells Fargo terms (whole) replace old ones, so a wrong min spend goes back to none.
  {
    const P = load(makeChrome({}));
    assert.deepEqual(P.mergeTerms({ minSpend: 35, maxReward: 9, text: 'x' }, { minSpend: null, maxReward: 9, text: 'x', whole: true }), { minSpend: null, maxReward: 9, text: 'x' });
    assert.deepEqual(P.mergeTerms({ minSpend: 35 }, { minSpend: null, maxReward: 9 }), { minSpend: 35, maxReward: 9 }); // others: unknown never replaces known
  }
  console.log('ok whole terms');

  // applyScan says what it changed (for the health log): this card's live offers before, newly missing / ended
  {
    const c3 = makeChrome({ meta: { schemaVersion: 4, banks: [] } }); const P = load(c3);
    const rec = (id) => ({ bank: 'citi', cardId: 'citi-1', key: `citi|citi-1|${id}`, bankOfferId: id, merchant: id, status: 'available' });
    let st = await P.applyScan({ bank: 'citi', cardId: 'citi-1', records: ['a', 'b', 'c'].map(rec), complete: true });
    assert.deepEqual(st, { before: 0, missing: 0, ended: 0 });
    st = await P.applyScan({ bank: 'citi', cardId: 'citi-1', records: ['a'].map(rec), complete: true });
    assert.deepEqual(st, { before: 3, missing: 2, ended: 0 });
    st = await P.applyScan({ bank: 'citi', cardId: 'citi-1', records: ['a'].map(rec), complete: true });
    assert.deepEqual(st, { before: 3, missing: 0, ended: 2 });
    await P.saveAdded({ ...rec('d'), addedVia: 'fast' });
    assert.equal(c3._data()['offers:citi']['citi|citi-1|d'].addedVia, 'fast');
    await P.applyScan({ bank: 'citi', cardId: 'citi-1', records: ['a', 'd'].map(rec), complete: false });
    assert.equal(c3._data()['offers:citi']['citi|citi-1|d'].addedVia, 'fast', 'a later save keeps how it was added');
  }
  console.log('ok scan stats');

  // Data from a newer PerkIt: read-only, and the health log says so
  {
    const calls = []; globalThis.PerkLog = { daily: (...a) => calls.push(a) };
    const c4 = makeChrome({ meta: { schemaVersion: 99, banks: [] } }); const P = load(c4);
    await P.ready();
    assert.equal(P.readOnly, true);
    assert.equal(calls[0][2], 'storage.readOnly');
    assert.equal(await P.applyScan({ bank: 'citi', cardId: 'c', records: [], complete: true }), null);
    delete globalThis.PerkLog;
  }
  console.log('ok read-only logged');

  // Capital One (ageOut, made-up offers): 'link' and 'instore' are live; a partial save never ends
  // anything; an offer not seen for 15 days is ended ('notSeen'), one seen 13 days ago stays.
  {
    const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const c5 = makeChrome({ meta: { schemaVersion: 4, banks: [] } }); const P = load(c5);
    const rec = (id, status) => ({ key: `capitalone|c1|${id}`, bank: 'capitalone', cardId: 'c1', bankOfferId: id, merchant: id, deal: '2% back', status, ageOut: true });
    await P.applyScan({ bank: 'capitalone', cardId: 'c1', records: [rec('a', 'link'), rec('b', 'instore'), rec('old', 'link'), rec('mid', 'link')], complete: false });
    assert.equal(P.isLive(rec('a', 'link')), true); assert.equal(P.isLive(rec('b', 'instore')), true);
    const d = c5._data()['offers:capitalone'];
    d['capitalone|c1|old'].lastSeenAt = plus(-15); d['capitalone|c1|mid'].lastSeenAt = plus(-13);
    await P.applyScan({ bank: 'capitalone', cardId: 'c1', records: [rec('a', 'link')], complete: false });
    const after = c5._data()['offers:capitalone'];
    assert.equal(after['capitalone|c1|b'].status, 'instore', 'not seen today, partial save: kept');
    assert.equal(after['capitalone|c1|mid'].status, 'link', 'seen 13 days ago: kept');
    assert.equal(after['capitalone|c1|old'].status, 'ended'); assert.equal(after['capitalone|c1|old'].endReason, 'notSeen');
    // Other banks' offers without an end date never age out
    const t = P.tidy({ x: { status: 'available', lastSeenAt: plus(-90) } });
    assert.equal(t.x.status, 'available');
  }
  console.log('ok capital one age-out');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
