const sc0 = new URLSearchParams(location.search).get('s') || 'add';
const back = sc0 === 'back'; // 'back' = a running Amex run, then the Back button pressed
const sc = back ? 'run' : sc0;
const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const cards = {
  'amex-11001': { id: 'amex-11001', bank: 'amex', label: 'Platinum Card® …11001', product: 'Platinum Card®', last4: '11001' },
  'amex-22004': { id: 'amex-22004', bank: 'amex', label: 'Blue Cash Everyday® …22004', product: 'Blue Cash Everyday®', last4: '22004' },
  'chase-3333': { id: 'chase-3333', bank: 'chase', label: 'Freedom Unlimited …3333', product: 'Freedom Unlimited', last4: '3333' },
  'chase-5555': { id: 'chase-5555', bank: 'chase', label: 'Prime Visa …5555', product: 'Prime Visa', last4: '5555' },
  'capitalone-7777': { id: 'capitalone-7777', bank: 'capitalone', label: 'Savor …7777', product: 'Savor', last4: '7777' },
};
const off = (merchant, cardId, status, deal, minSpend, max, exp, est) => ({ merchant, cardId, status, deal, terms: { minSpend, maxReward: max }, expiry: { date: d(exp), source: est ? 'daysLeft' : 'exact' } });
const offers = {};
[
  off('Chewy', 'chase-3333', 'added', '$10 cash back', 50, null, 5, true),
  off('Chewy', 'amex-11001', 'added', 'Earn $8 back', 50, null, 20),
  off('Outback Steakhouse', 'amex-11001', 'added', 'Earn 15% back', null, 15, 36),
  off('Massage Envy', 'amex-11001', 'added', 'Earn 15% back', null, 30, 36),
  off('Nordstrom', 'amex-11001', 'added', 'Earn $50 back', 200, null, 60),
  off('Grubhub', 'amex-22004', 'added', 'Earn $6 back', 20, 12, 2),
  off('Panera Bread', 'amex-22004', 'available', 'Earn 10% back', null, 3, 12),
  off('Levi\'s', 'amex-11001', 'added', 'Earn $35 back', 175, null, 80),
  // "Offers for this site" scenes (?s=site|maybe|nosite)
  { ...off('Massage Envy', 'chase-3333', 'available', '$20 cash back', 100, null, 30), bankSite: 'www.massageenvy.com' },
  off('Nike', 'chase-3333', 'added', '10% cash back', null, 20, 25), // no website known: "maybe" on nike.com
  // the same offer on several cards: one row in My offers (3 cards: all shown; 4: two and "+2")
  off('Nordstrom', 'amex-22004', 'added', 'Earn $50 back', 200, null, 60),
  off('Nordstrom', 'chase-3333', 'added', 'Earn $50 back', 200, null, 60),
  off('Levi\'s', 'amex-22004', 'added', 'Earn $35 back', 175, null, 80),
  off('Levi\'s', 'chase-3333', 'added', 'Earn $35 back', 175, null, 80),
  off('Levi\'s', 'chase-5555', 'added', 'Earn $35 back', 175, null, 80),
  // Capital One (saved from its page): online 'link' and in-store 'instore'; in My offers when you search (?s=c1search)
  { merchant: 'Nordstrom Rack', bank: 'capitalone', cardId: 'capitalone-7777', status: 'link', deal: 'Up to 6% back', ageOut: true, lastSeenAt: d(0) },
  { merchant: 'Nordstrom Rack', bank: 'capitalone', cardId: 'capitalone-7777', status: 'instore', deal: '5% back', ageOut: true, lastSeenAt: d(0), terms: { channel: 'in-store' } },
].forEach((o, i) => (offers['k' + i] = { ...o, key: 'k' + i }));
offers.k3.bankSite = 'massageenvy.com';
// schema 4: one cards/offers list per bank
function split(cards, offers) {
  const out = {};
  for (const c of Object.values(cards)) (out[`cards:${c.bank}`] ||= {})[c.id] = c;
  if (sc !== 'empty') for (const [k, o] of Object.entries(offers)) (out[`offers:${o.bank || cards[o.cardId]?.bank}`] ||= {})[k] = o;
  return out;
}
const store = {
  meta: { schemaVersion: 4, banks: [] },
  ...split(cards, offers),
  ...(sc === 'run' ? { 'run:amex': { bank: 'amex', token: 't' }, 'lock:amex': { token: 't', beat: Date.now() } } : {}),
  cardChoice: { 'amex|Delta SkyMiles® Platinum Card …44444': false },
  cardsCache: { chase: { cards: [{ label: 'TOTAL CHECKING …4444', index: 0 }, { label: 'Prime Visa …5555', index: 1 }, { label: 'Freedom Unlimited …3333', index: 2 }] } },
  manualCards: { 'manual-x': { id: 'manual-x', bank: 'citi', product: 'Double Cash', ending: '7788' } },
  cardSettings: { 'chase|4444': { hidden: true } },
  ...(sc === 'boxclosed' ? { prefs: { siteBox: true } } : {}),
  ...(sc === 'boxoff' ? { prefs: { siteBox: true }, siteBoxOff: { 'massageenvy.com': true } } : {}),
  // Health log samples (s=health opens it; s=add shows the Fast mode line; s=fastfell a fallback).
  ...(['health', 'healthok', 'add', 'fastfell'].includes(sc) ? {
    prefs: { fast: { amex: true } },
    healthSeen: Date.now() - 3 * 86400000,
    'health:amex': { runs: [
      { at: Date.now() - 2 * 86400000, mode: 'add', result: 'done', added: 12, fast: 12, click: 0, fastTried: true, cards: 4, ms: 61000, notes: 0 },
      sc === 'fastfell'
        ? { at: Date.now() - 3600000, mode: 'add', result: 'done', added: 5, fast: 0, click: 5, fastTried: true, fastWhy: '3 adds failed 403', cards: 4, ms: 88000, notes: 0 }
        : { at: Date.now() - 3600000, mode: 'add', result: 'done', added: 5, fast: 5, click: 0, fastTried: true, cards: 4, ms: 41000, notes: 0 },
    ], events: [{ at: Date.now() - 86400000, level: 'warn', code: 'scan.odd', d: '40 offers, 0 no end date, 0 no deal, 14 missing, 0 ended, page, not complete' }],
      counts: { 'data.used': 7, 'data.miss.toAdd': 2, 'session.refresh': 3, 'fast.ok': 8 } },
    'health:wellsfargo': { runs: [{ at: Date.now() - 1800000, mode: 'add', result: 'done', added: 54, fast: 54, click: 0, fastTried: true, cards: 1, ms: 128000, notes: 0 }], events: [], counts: { 'data.used': 1, 'fast.ok': 1 } },
    'health:chase': { runs: [{ at: Date.now() - 5 * 3600000, mode: 'add', result: 'done', added: 31, fast: 0, click: 31, fastTried: false, cards: 3, ms: 140000, notes: sc === 'healthok' ? 0 : 1 }],
      events: sc === 'healthok' ? [] : [{ at: Date.now() - 5 * 3600000 - 1000, level: 'warn', code: 'card.note', d: "Couldn't read offer details on <card>; Chase's details page may have changed." }],
      counts: { 'data.used': 2, 'data.miss.noTotal': 1, 'session.stay': 1 } },
  } : {}),
  'status:amex': sc === 'run' ? { state: 'running', text: 'Platinum Card® …11001: adding offer 3 of 41…' } : sc === 'add' ? { state: 'done', text: 'Added 2 offers.', at: Date.now() - 60000 } : sc === 'addold' ? { state: 'done', text: 'Added 8 offers.', at: Date.now() - 20 * 3600 * 1000 } : null,
};
const amexCards = [
  { label: 'Platinum Card® …11001', index: 0, token: 'a' },
  { label: 'Blue Cash Everyday® …22004', index: 1, token: 'b' },
  { label: 'Hilton Honors Card …33000', index: 2, token: 'c' },
  { label: 'Delta SkyMiles® Platinum Card …44444', index: 3, token: 'd' },
];
const changeFns = [];
const clone = (x) => JSON.parse(JSON.stringify(x ?? null));
const sessionBox = sc === 'boxclosed' ? { 'massageenvy.com': 'closed' } : {};
window.chrome = {
  permissions: { contains: async () => sc === 'boxoff' || sc === 'boxclosed' || sc === 'c1', // c1 = Capital One allowed, c1off = not yet
    request: async () => true, remove: async () => true },
  runtime: { sendMessage: async () => {}, getManifest: () => ({ version: '0.6.0' }), getURL: (u) => u.includes('chase') ? 'https://secure.chase.com/favicon.ico' : 'https://www.americanexpress.com/favicon.ico' },
  storage: { session: { get: async () => clone({ boxSeen: sessionBox }), set: async (o) => Object.assign(sessionBox, clone(o.boxSeen)) }, local: {
    get: async (keys) => { const ks = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {}); const r = {}; ks.forEach((k) => k in store && (r[k] = clone(store[k]))); return r; },
    set: async (o) => { Object.assign(store, clone(o)); const ch = Object.fromEntries(Object.keys(o).map((k) => [k, { newValue: clone(o[k]) }])); changeFns.forEach((f) => f(ch, 'local')); }, remove: async () => {},
  }, onChanged: { addListener(f) { changeFns.push(f); } } },
  tabs: {
    query: async () => [{ id: 1, url: { empty: 'https://example.com', site: 'https://www.massageenvy.com/spa', boxoff: 'https://www.massageenvy.com/spa', boxclosed: 'https://www.massageenvy.com/spa', maybe: 'https://www.nike.com/t/x', maybetest: 'https://www.nike.com/t/x', c1: 'https://capitaloneoffers.com/feed', c1off: 'https://capitaloneoffers.com/feed' }[sc] || 'https://global.americanexpress.com/offers/eligible' }],
    sendMessage: async (_, m) => m.cmd === 'ping' ? { ok: true, bank: 'amex', onOffersPage: true, running: sc === 'run', version: '0.6.0' } : m.cmd === 'listCards' ? { ok: true, cards: amexCards } : { ok: true },
    create: async () => {},
  },
};

window.addEventListener('load',()=>setTimeout(()=>{ if(back) document.getElementById('back').click(); if(sc==='list'){document.getElementById('tabList').click();} if(sc==='order'||sc==='kbd'){document.getElementById('editCards').click();} if(sc==='tapcard'){document.getElementById('tabCards').click(); setTimeout(()=>document.querySelector('.my-card')?.click(),300);} if(sc==='light') document.documentElement.style.colorScheme='light'; },600));
window.addEventListener('load',()=>setTimeout(async()=>{ if(sc!=='kbd') return;
  document.querySelectorAll('.handle')[0].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  await new Promise(r=>setTimeout(r,500));
  const names=[...document.querySelectorAll('.card-name')].map(e=>e.textContent);
  document.title='ORDER:'+names.join('|')+' SAVED:'+JSON.stringify(store.cardOrder);
},800));

window.addEventListener('load',()=>setTimeout(()=>{ if(sc==='health'||sc==='healthok') document.getElementById('healthBtn').click(); },900));
window.addEventListener('load',()=>setTimeout(()=>{ if(sc==='cards'||sc==='form'){document.getElementById('tabCards').click(); if(sc==='form') document.getElementById('addCardBtn').click();} },700));
window.addEventListener('load',()=>setTimeout(async()=>{ if(sc!=='flow') return;
  const $=(i)=>document.getElementById(i); const wait=(ms)=>new Promise(r=>setTimeout(r,ms)); const res=[];
  $('tabCards').click(); await wait(200); $('addCardBtn').click();
  $('mcBank').value='discover'; $('mcBank').onchange(); $('mcName').value='It Card'; $('mcEnding').value='4111111111';
  $('addCardForm').requestSubmit(); await wait(200); res.push('err:'+$('mcError').textContent);
  $('mcEnding').value='9876'; $('addCardForm').requestSubmit(); await wait(200);
  window.chrome.storage.local.get('x'); // noop
  // onChanged is stubbed, so re-render manually like the listener would
  await renderMyCards(); res.push('rows:'+[...document.querySelectorAll('.my-card .card-name')].map(e=>e.textContent).join('|'));
  res.push('formHidden:'+$('addCardForm').hidden);
  const btn=[...document.querySelectorAll('.row-action')].find(b=>/It Card/.test(b.getAttribute('aria-label'))); btn.click(); await wait(200); await renderMyCards();
  res.push('afterRemove:'+document.querySelectorAll('.my-card').length+' undo:'+!$('undoBar').hidden);
  $('undoBtn').click(); await wait(200); await renderMyCards(); res.push('afterUndo:'+document.querySelectorAll('.my-card').length);
  $('toggleHidden').click(); await wait(200); res.push('hiddenShown:'+[...document.querySelectorAll('.is-hidden .card-sub')].map(e=>e.textContent).join('|'));
  res.push('tiles:'+[...document.querySelectorAll('#openBanks .t')].map(e=>e.textContent).join('|'));
  document.title=res.join(' ;; ');
},800));

// ?s=maybetest: "Yes, it's this store" on a Maybe match -> PerkIt remembers it; then "Not this store" hides it
window.addEventListener('load',()=>setTimeout(async()=>{ if(sc!=='maybetest') return;
  const $=(i)=>document.getElementById(i); const wait=(ms)=>new Promise(r=>setTimeout(r,ms)); const res=[];
  res.push('title:'+$('siteTitle').textContent+' tabs:'+!document.querySelector('.tabs').hidden);
  document.querySelector('#siteList .row-link').click(); await wait(400);
  res.push('buttons:'+[...document.querySelectorAll('#siteList .row-link')].map(b=>b.textContent).join('+'));
  res.push('after yes:'+$('siteTitle').textContent+' auto ask:'+!$('autoAsk').hidden+' saved:'+JSON.stringify(store.siteTeach));
  $('siteWrong').click(); await wait(400);
  res.push('after not:'+(!$('siteBox').hidden)+' saved:'+JSON.stringify(store.siteTeach));
  document.title=res.join(' ;; ');
},800));

// ?s=boxoff: "Don't show on this site" was chosen on massageenvy.com: the popup offers "Show it again"
window.addEventListener('load',()=>setTimeout(async()=>{ if(sc!=='boxoff') return;
  const $=(i)=>document.getElementById(i); const res=['shown:'+!$('boxOff').hidden+' '+$('boxOffText').textContent];
  $('boxOn').click(); await new Promise(r=>setTimeout(r,400));
  res.push('after:'+!$('boxOff').hidden+' saved:'+JSON.stringify(store.siteBoxOff)); document.title=res.join(' ;; ');
},800));

// ?s=boxclosed: the box was closed with × on massageenvy.com: the popup offers "Show it again"
window.addEventListener('load',()=>setTimeout(async()=>{ if(sc!=='boxclosed') return;
  const $=(i)=>document.getElementById(i); const res=['shown:'+!$('boxOff').hidden+' '+$('boxOffText').textContent];
  $('boxOn').click(); await new Promise(r=>setTimeout(r,400));
  res.push('session after:'+JSON.stringify(sessionBox)); document.title=res.join(' ;; ');
},800));

// ?s=c1search: My offers, searching "nordstrom": Capital One's online and in-store rows after the added ones
window.addEventListener('load',()=>setTimeout(()=>{ if(sc!=='c1search') return;
  document.getElementById('tabList').click(); const s=document.getElementById('search'); s.value='nordstrom'; s.dispatchEvent(new Event('input'));
},600));
