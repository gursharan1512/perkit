// node dev/tests/log.test.js src/log.js
const fs = require('fs');
const assert = require('assert');
let data = {};
const chrome = { storage: { local: {
  async get(keys) { const ks = Array.isArray(keys) ? keys : [keys]; const o = {}; for (const k of ks) if (k in data) o[k] = structuredClone(data[k]); return o; },
  async set(obj) { Object.assign(data, structuredClone(obj)); },
  async remove(k) { [].concat(k).forEach((x) => delete data[x]); },
} } };
const L = new Function('chrome', fs.readFileSync(process.argv[2], 'utf8') + '\nreturn PerkLog;')(chrome);

(async () => {
  // clean: long numbers, addresses and extension ids never go in; short and on one line
  assert.equal(L.clean('Card …12345 acct 99887766 at https://secure.chase.com/x?token=abc fine'), 'Card …# acct # at <url> fine');
  assert.equal(L.clean('a\n  b'), 'a b');
  assert.equal(L.clean('x'.repeat(300)).length, 100);
  assert.equal(L.code('fast.fallback'), 'fast.fallback');
  assert.equal(L.code('a b<c>'), 'abc');

  // events, counts, caps; banks kept apart; writes in a row don't lose each other
  await Promise.all([L.warn('chase', 'fast.fallback', '3 adds failed 500'), L.count('chase', 'data.used'), L.count('chase', 'data.used'), L.info('amex', 'run.signedOut')]);
  assert.equal(data['health:chase'].events.length, 1);
  assert.equal(data['health:chase'].counts['data.used'], 2);
  assert.equal(data['health:chase'].counts['fast.fallback'], 1);
  assert.equal(data['health:amex'].events[0].code, 'run.signedOut');
  for (let i = 0; i < 130; i++) L.info('citi', 'x', i);
  await L.info('citi', 'last');
  assert.equal(data['health:citi'].events.length, L.MAX_EVENTS);
  assert.equal(data['health:citi'].events.at(-1).code, 'last');

  // crash: message and file:line only
  const err = new Error('boom 123456');
  err.stack = 'Error: boom\n    at f (chrome-extension://abcdefghijklmnop/src/core/runner.js:120:5)\n    at g (chrome-extension://abcdefghijklmnop/src/banks/chase.js:40:2)';
  await L.crash('chase', 'run', err);
  const c = data['health:chase'].events.at(-1);
  assert.equal(c.code, 'crash.run');
  assert.equal(c.level, 'error');
  assert.equal(c.d, 'boom # @ src/core/runner.js:120 < src/banks/chase.js:40');

  // runs: last 10; Fast mode streak counts only clean Fast mode runs, newest first
  const run = (o) => L.run('wellsfargo', { mode: 'add', result: 'done', added: 3, fast: 3, click: 0, fastTried: true, cards: 1, ms: 9000, ...o });
  await run({ fastWhy: '3 adds failed 500', fast: 0, click: 3 });
  await run({});
  await run({ added: 0, fast: 0 });
  await run({ fastTried: false, fast: 0, click: 2 }); // Fast mode off: not counted either way
  let fr = L.fastRecord(data['health:wellsfargo']);
  assert.equal(fr.streak, 2);
  assert.equal(fr.runs, 3);
  assert.equal(fr.last.added, 0);
  await run({ click: 1, fastLeft: '1 not in data' }); // a few left for clicking on purpose: still a good run
  fr = L.fastRecord(data['health:wellsfargo']);
  assert.equal(fr.streak, 3);
  assert.equal(fr.last.fastLeft, '1 not in data');
  await run({ fastWhy: '3 adds failed 500', click: 3, fast: 0 }); // a real fall back breaks it
  assert.equal(L.fastRecord(data['health:wellsfargo']).streak, 0);
  for (let i = 0; i < 12; i++) await run({});
  assert.equal(data['health:wellsfargo'].runs.length, L.MAX_RUNS);
  assert.equal(L.fastRecord(data['health:wellsfargo']).streak, 10);

  // new warnings since a time (info doesn't count)
  const { health, seen } = await L.readAll(['chase', 'amex', 'citi', 'wellsfargo']);
  assert.equal(seen, 0);
  assert.equal(L.newWarnings(health, 0), 2); // chase fast.fallback + crash
  assert.equal(L.newWarnings(health, Date.now() + 1), 0);

  // report: codes and counts, nothing else
  const text = L.report(health, '9.9.9');
  assert.ok(text.startsWith('PerkIt 9.9.9 health report'));
  assert.ok(text.includes('## wellsfargo') && text.includes('fast 3, click 0') && text.includes('warn') && text.includes('fast.fallback'));
  assert.ok(!/\d{5,}/.test(text.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '')), 'no long numbers in the report');

  // problems: fixed once a later clean run happened on that bank
  {
    const now = Date.now();
    const hh = {
      amex: { runs: [{ at: now - 1000, result: 'done', notes: 0, fastTried: true, fast: 3, click: 0 }], events: [{ at: now - 5000, level: 'warn', code: 'scan.odd' }, { at: now - 500, level: 'warn', code: 'card.note' }] },
      citi: { runs: [{ at: now - 1000, result: 'done', notes: 0, fastTried: false, click: 3 }], events: [{ at: now - 5000, level: 'warn', code: 'fast.fallback' }] },
      app: { events: [{ at: now - 8 * L.DAY, level: 'error', code: 'crash.popup' }, { at: now - 1000, level: 'error', code: 'crash.popup' }] },
    };
    const p = L.problems(hh);
    const st = (bank, code) => p.filter((e) => e.bank === bank && e.code === code).map((e) => e.fixed);
    assert.deepEqual(st('amex', 'scan.odd'), [true]);
    assert.deepEqual(st('amex', 'card.note'), [false], 'newer than the clean run');
    assert.deepEqual(st('citi', 'fast.fallback'), [false], 'a run without Fast mode does not fix a Fast mode problem');
    assert.deepEqual(st('app', 'crash.popup'), [false, true]);
    assert.equal(L.newWarnings(hh, 0), 3);
  }

  // daily: counted every time, listed once a day
  await L.daily('amex', 'warn', 'page.parse', 'a'); await L.daily('amex', 'warn', 'page.parse', 'b');
  assert.equal(data['health:amex'].counts['page.parse'], 2);
  assert.equal(data['health:amex'].events.filter((e) => e.code === 'page.parse').length, 1);

  // Two pages writing at once through the background (the one writer): nothing lost
  {
    const shared = {};
    const store = { get: async (k) => (k in shared ? { [k]: structuredClone(shared[k]) } : {}), set: async (o) => { await new Promise((r) => setTimeout(r, 5)); Object.assign(shared, structuredClone(o)); } };
    const src = fs.readFileSync(process.argv[2], 'utf8') + '\nreturn PerkLog;';
    const bg = new Function('chrome', src)({ storage: { local: store } });
    const page = () => new Function('chrome', src)({ storage: { local: store }, runtime: { sendMessage: async (m) => (await bg.apply(m.bank, m.op), { ok: true }) } });
    const A = page(); const B = page();
    await Promise.all([A.run('chase', { mode: 'add', result: 'done', added: 2, fast: 2, fastTried: true }), B.count('chase', 'silentSave.ok'), A.warn('chase', 'fast.fallback', 'x'), B.count('chase', 'silentSave.ok')]);
    assert.equal(shared['health:chase'].runs.length, 1, 'run kept');
    assert.equal(shared['health:chase'].counts['silentSave.ok'], 2, 'both counts kept');
    assert.equal(shared['health:chase'].events.length, 1);
    // background unreachable: the page writes itself
    const C = new Function('chrome', src)({ storage: { local: store }, runtime: { sendMessage: async () => { throw new Error('no receiver'); } } });
    await C.count('chase', 'silentSave.ok');
    assert.equal(shared['health:chase'].counts['silentSave.ok'], 3);
    // a bad bank name is ignored
    await bg.apply('../x', { type: 'count', code: 'a' });
    assert.ok(!Object.keys(shared).some((k) => k.includes('..')));
  }

  // storage failing never throws into the caller
  const bad = new Function('chrome', fs.readFileSync(process.argv[2], 'utf8') + '\nreturn PerkLog;')({ storage: { local: { get: async () => { throw new Error('x'); }, set: async () => {} } } });
  await bad.warn('chase', 'x');
  console.log('log tests ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
