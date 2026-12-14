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

  // 1) v2 -> v3 migration keeps data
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
  assert.equal(c._data().meta.schemaVersion, 3); assert.ok(c._data().backup_v2, 'backup kept'); assert.ok(!('schema' in c._data()));
  // running migration again (second context) is a no-op
  S = load(c); await S.getAll(); assert.equal(Object.keys(c._data().offers).length, 2);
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
  c = makeChrome({ meta:{schemaVersion:3} }); S = load(c);
  const rec = (id, status='available') => ({ key:`chase|chase-3333|${id}`, bank:'chase', cardId:'chase-3333', bankOfferId:id, merchant:id, deal:'5% cash back', status, expiry:{date:plus(10), source:'daysLeft', raw:'10d left', seenAt:ymd(today)}, expiringSoon:false, rawText:id });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('B','added'), rec('C')], complete:true });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A')], complete:false });
  let o = c._data().offers;
  assert.equal(Object.keys(o).length, 3); assert.equal(o['chase|chase-3333|B'].status, 'added', 'incomplete scan left B alone');
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C')], complete:true });
  o = c._data().offers; assert.equal(o['chase|chase-3333|B'].status, 'missing');
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C')], complete:true });
  o = c._data().offers; assert.equal(o['chase|chase-3333|B'].status, 'ended'); assert.equal(o['chase|chase-3333|B'].endReason, 'gone');
  // comes back -> live again
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('B','added'), rec('C')], complete:true });
  o = c._data().offers; assert.equal(o['chase|chase-3333|B'].status, 'added'); assert.equal(o['chase|chase-3333|B'].missCount, 0);
  // other card untouched by this card's scan
  await S.applyScan({ bank:'chase', cardId:'chase-4242', records:[{...rec('Z'), key:'chase|chase-4242|Z', cardId:'chase-4242'}], complete:true });
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A')], complete:true });
  assert.equal(c._data().offers['chase|chase-4242|Z'].status, 'available');
  console.log('ok scans never delete');

  // 4) saveAdded marks addedByPerkIt and survives later scans; fresh scan corrects a wrong "added"
  await S.saveAdded(rec('C'));
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('A'), rec('C','added')], complete:false });
  o = c._data().offers['chase|chase-3333|C']; assert.equal(o.status, 'added'); assert.equal(o.addedByPerkIt, true); assert.ok(o.addedAt);
  await S.applyScan({ bank:'chase', cardId:'chase-3333', records:[rec('C','available')], complete:false });
  assert.equal(c._data().offers['chase|chase-3333|C'].status, 'available', 'fresh scan wins');
  console.log('ok saveAdded');

  // 5) exact expiry never replaced by estimate; expired -> ended (kept), isLive false
  c = makeChrome({ meta:{schemaVersion:3}, offers:{ k:{ key:'k', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(3), source:'exact'} } } }); S = load(c);
  await S.applyScan({ bank:'chase', cardId:'x', records:[{ key:'k', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(9), source:'daysLeft'} }], complete:false });
  assert.equal(c._data().offers.k.expiry.date, plus(3));
  c = makeChrome({ meta:{schemaVersion:3}, offers:{ old:{ key:'old', bank:'chase', cardId:'x', status:'added', expiry:{date:plus(-2), source:'daysLeft'} }, ancient:{ key:'ancient', bank:'chase', cardId:'x', status:'ended', endedAt: plus(-500) } } }); S = load(c);
  await S.applyScan({ bank:'chase', cardId:'y', records:[], complete:false });
  assert.equal(c._data().offers.old.status, 'ended'); assert.equal(c._data().offers.old.endReason, 'expired');
  assert.ok(!c._data().offers.ancient, 'very old history dropped');
  assert.equal(S.isLive({ status:'added', expiry:{date:plus(-1)} }), false); assert.equal(S.isLive({ status:'added', expiry:{date:ymd(today)} }), true);
  console.log('ok expiry');

  // 6) newer schema -> read-only, nothing written
  c = makeChrome({ meta:{schemaVersion:9}, offers:{} }); S = load(c);
  await S.ready(); assert.equal(S.readOnly, true);
  await S.saveAdded({ key:'q' }); assert.ok(!c._data().offers.q);
  console.log('ok newer schema is read-only');

  // 7) run lock
  c = makeChrome({}); S = load(c);
  assert.equal(await S.takeLock('t1'), true); assert.equal(await S.takeLock('t2'), false); assert.equal(await S.takeLock('t1'), true);
  await S.releaseLock('t1'); assert.equal(await S.takeLock('t2'), true);
  console.log('ok lock');

  // 8) fresh install -> schema 3, no backup
  c = makeChrome({}); S = load(c); await S.ready(); assert.ok(!c._data().meta || c._data().meta.schemaVersion === 3);
  console.log('ALL PASSED');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
// 9) fresh install writes meta, so later loads never re-migrate
(async () => {
  await new Promise((r) => setTimeout(r, 50));
  const c = makeChrome({}); let S = load(c); await S.ready();
  assert.equal(c._data().meta.schemaVersion, 3);
  await c.storage.local.set({ cards: { 'chase-1': { id: 'chase-1', bank: 'chase', aliases: [] } }, offers: { k: { v: 3, key: 'k' } } });
  S = load(c); await S.ready();
  assert.ok(c._data().cards['chase-1'], 'cards kept'); assert.ok(!c._data().backup_v1, 'no re-migration');
  console.log('ok fresh install meta');
})();
