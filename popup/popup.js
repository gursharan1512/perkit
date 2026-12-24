const $ = (id) => document.getElementById(id);
// A crash in the popup goes to the health log (this computer only; see src/log.js).
window.addEventListener('error', (e) => PerkLog.crash(null, 'popup', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => PerkLog.crash(null, 'popup', e.reason));
let tabId = null;
let bank = null; // PerkBanks entry for the current tab, or null
let ready = false;
let running = false;
let listView = false; // "All banks" opened from a bank's screen (Back button)
let viewing = null; // bank whose screen is shown: this tab's bank, or another bank's progress picked from "All banks"
let tabUrl = null; // the address of the tab PerkIt was opened on (only to find offers for that site)

// ---------- talking to the bank tab ----------

async function send(cmd, extra = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, { cmd, ...extra });
  } catch {
    return { ok: false, error: `Refresh the ${bank?.name || 'bank'} page, then try again.` };
  }
}

// A run moving between pages (Amex) has no page answering for a moment; it still counts as running.
const runInProgress = (bankId) => (bankId ? PerkStore.runIsLive(bankId) : Promise.resolve(false));

async function checkTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  tabUrl = tab?.url || null; // readable for the tab you opened PerkIt on (activeTab), never saved
  bank = PerkBanks.forUrl(tab?.url);
  viewing = bank?.id || null;
  $('c1Box').hidden = true;
  if (bank?.saveOnly) return showCapitalOne();
  let ping = bank ? await send('ping') : null;
  // The tab must be running this same PerkIt version (it keeps old code until refreshed).
  if (ping?.ok && ping.version !== chrome.runtime.getManifest().version) {
    ping = { ok: false, error: `PerkIt was updated. Refresh the ${bank.name} page, then open PerkIt again.` };
  }
  ready = !!(ping?.ok && ping.onOffersPage);
  running = !!ping?.running || (await runInProgress(viewing));

  $('cardsTitle').textContent = bank ? `Your ${bank.name} cards` : 'Your cards';
  $('buttons').hidden = !ready || running;
  $('connect').hidden = ready || running;
  $('fastRow').hidden = !bank?.fast;
  if (bank?.fast) $('fastMode').checked = !!fastPrefs[bank.id];
  showFastLast();
  if (bank) {
    $('orderHint').textContent = bank.orderHint;
    if (!editing) $('editCards').textContent = bank.orderHint ? 'Change order' : 'Edit';
  }
  if (!ready && !running) {
    $('hint').textContent = !bank
      ? 'Sign in to your bank, then open its offers page.'
      : ping?.ok
        ? `Sign in and go to the ${bank.name} offers page.`
        : ping?.error || `Refresh the ${bank.name} page, then open PerkIt again.`;
  }
  setRunning(running);
  $('back').hidden = !(ready || running);
}

// Capital One Offers: nothing to add; PerkIt saves what the page shows (if you allowed it there).
async function showCapitalOne() {
  ready = false;
  $('buttons').hidden = true;
  $('connect').hidden = true;
  $('statusBox').hidden = true;
  $('back').hidden = false;
  $('c1Box').hidden = false;
  const allowed = await chrome.permissions.contains(PerkBanks.C1);
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  $('c1Remind').textContent = prefs.siteBox
    ? "PerkIt reminds you on the store's site."
    : 'Turn on "Offers on store sites" below and PerkIt reminds you on the store\'s site.';
  $('c1Allow').hidden = allowed;
  const { cards, offers } = await PerkStore.getAll();
  const mine = Object.values(offers).filter((o) => o.bank === 'capitalone' && PerkStore.isLive(o));
  const online = mine.filter((o) => o.status === 'link').length;
  const inStore = mine.filter((o) => o.status === 'instore').length;
  const cardIds = [...new Set(mine.map((o) => o.cardId))];
  const cardName = cardIds.length === 1 ? PerkOffers.cardName(cards[cardIds[0]]?.product || 'card') : null;
  // Signed out, the offers site shows its login page: refreshing won't help, signing in will.
  const signedOut = /^https:\/\/capitaloneoffers\.com\/login\b/.test(tabUrl || '');
  $('c1InStoreText').textContent = `Activate up to 3 on ${signedOut ? 'the offers page' : 'this page'}, then pay with ${cardName || 'that card'}.`;
  // The count leads; under it, where they came from (or what to do first).
  $('c1Count').hidden = !allowed || !mine.length;
  $('c1Count').textContent = `${mine.length} ${mine.length === 1 ? 'offer' : 'offers'} saved`;
  $('c1Text').textContent = !allowed
    ? 'PerkIt can save the offers on this page, on this computer only, so they show up on store sites.'
    : mine.length
      ? `${online} online, ${inStore} in store${cardName ? `, from your ${cardName} card` : ''}.`
      : signedOut
        ? 'Sign in to Capital One and open your offers. PerkIt saves the offers it shows.'
        : 'Refresh this page and PerkIt saves the offers it shows.';
  // Terms of dollar offers: how many have theirs, and what PerkIt is doing about the rest.
  const { c1Terms: ts = {} } = await chrome.storage.local.get('c1Terms');
  const dollar = mine.filter((o) => o.bankSite && PerkC1Data.dollar(o.deal));
  const known = dollar.filter((o) => PerkC1Data.hasTerms(o, PerkStore.ymd())).length; // read by this version
  const none = dollar.filter((o) => PerkC1Data.noTerms(o, PerkStore.ymd())).length; // Capital One had none
  const today = ts.day === PerkStore.ymd();
  const fresh = ts.at && Date.now() - Date.parse(ts.at) < 2 * 60e3; // a reader that went quiet isn't "reading"
  const blocked = ts.blockedUntil > Date.now();
  const reading = !blocked && fresh && ['reading', 'stopping'].includes(ts.state) && known + none < dollar.length;
  const box = $('c1Terms');
  box.hidden = !allowed || !dollar.length;
  // The state goes in a pill next to the title (people skip small text); the bar shows only while reading.
  const ICON = {
    reading: '<circle cx="8" cy="8" r="4"/>',
    wait: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    stopped: '<rect x="4.5" y="4" width="2.4" height="8" rx=".8"/><rect x="9.1" y="4" width="2.4" height="8" rx=".8"/>',
    all: '<path d="M3.5 8.4 6.6 11.4 12.5 4.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    signin: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.4"/><path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  };
  const day = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? '' : new Date(ms).toLocaleDateString([], { weekday: 'short' }) + ' ');
  const time = (ms) => day(ms) + new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const n = dollar.length;
  const saved = `${known} of ${n} saved.${none ? ` Capital One has no terms for ${none}.` : ''}`;
  const few = 'Capital One allows only a few a day.';
  const [mode, pill, words] =
    known + none >= n
      ? ['all', none ? 'All read' : 'All saved', none ? saved : `All ${n} have their minimum spend and catches.`]
      : reading
        ? ts.state === 'stopping'
          ? ['reading', 'Stopping', saved]
          : ['reading', 'Reading', `${saved} Keep this tab open.`]
        : blocked
          ? ['wait', `Resumes ${time(ts.blockedUntil)}`, `${saved} ${few}`]
          : today && (ts.state === 'paused' || ts.state === 'stopping')
            ? ['stopped', 'Stopped', `${saved} More tomorrow.`]
            : today && (ts.used || 0) >= PerkC1Data.PER_DAY
              ? ['wait', 'Resumes tomorrow', `${saved} ${few}`]
              : signedOut
                ? ['signin', 'Sign in to read', `${saved} PerkIt reads the rest once your offers are open.`]
                : ['stopped', 'Refresh to read', saved];
  box.dataset.mode = mode;
  box.querySelector('.ico').innerHTML = ICON[mode];
  box.querySelector('.state-text').textContent = pill;
  box.querySelector('.words').textContent = words;
  const bar = box.querySelector('.bar');
  bar.hidden = mode !== 'reading';
  bar.setAttribute('aria-valuemax', String(n));
  bar.setAttribute('aria-valuenow', String(known));
  bar.firstElementChild.style.width = `${Math.round((known / Math.max(1, n)) * 100)}%`;
  $('c1Stop').hidden = !reading || ts.state === 'stopping';
  $('c1Stop').onclick = async () => {
    const { c1Terms: t = {} } = await chrome.storage.local.get('c1Terms');
    await chrome.storage.local.set({ c1Terms: { ...t, state: 'stopping', at: new Date().toISOString() } });
  };
  if (!showCapitalOne.watching) {
    // Update the line while the popup is open.
    showCapitalOne.watching = true;
    chrome.storage.onChanged.addListener((ch) => {
      if (!$('c1Box').hidden && (ch['offers:capitalone'] || ch.c1Terms)) {
        clearTimeout(showCapitalOne.t);
        showCapitalOne.t = setTimeout(() => showCapitalOne(), 300);
      }
    });
  }
  $('c1Allow').onclick = async () => {
    // Chrome's prompt must open straight from the click, so this comes first.
    const ok = await chrome.permissions.request(PerkBanks.C1).catch(() => false);
    if (ok) $('c1Text').textContent = 'Allowed. Refresh this page and PerkIt saves the offers it shows.';
    $('c1Allow').hidden = ok;
  };
}

// Banks with a run going (or waiting for you to sign in), from saved state: any tab.
async function runningBanks() {
  const out = [];
  for (const id of PerkStore.banks()) {
    const run = await PerkStore.getRun(id);
    if (!run) continue;
    if (run.signedOutAt) out.push({ id, waiting: true });
    else if (await PerkStore.runIsLive(id)) out.push({ id, waiting: false });
  }
  return out;
}
const bankName = (id) => PerkBanks[id]?.name || id;
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// Back button: show all banks, without stopping anything.
async function showBankList() {
  listView = true;
  $('back').hidden = true;
  $('c1Box').hidden = true;
  $('buttons').hidden = true;
  $('statusBox').hidden = true;
  $('connect').hidden = false;
  const rb = await runningBanks();
  const run = rb.filter((r) => !r.waiting).map((r) => bankName(r.id));
  const wait = rb.filter((r) => r.waiting).map((r) => bankName(r.id));
  const parts = [];
  if (run.length) parts.push(`${andList(run)} ${run.length > 1 ? 'are' : 'is'} running.`);
  if (wait.length) parts.push(`${andList(wait)} ${wait.length > 1 ? 'are' : 'is'} waiting for you to sign in.`);
  // Waiting runs keep their place, exactly like the limit in PerkStore.takeLock.
  $('hint').textContent = rb.length
    ? `${parts.join(' ')} Tap a bank to see progress. ` +
      (rb.length >= PerkStore.MAX_PARALLEL
        ? `PerkIt runs up to ${PerkStore.MAX_PARALLEL} banks at once.`
        : 'You can start another bank at the same time.')
    : bank
      ? `Open another bank, or tap ${bank.name} to go back.`
      : 'Open another bank.';
  await renderBankTiles();
}

// Is this bank's last message still worth showing? A finished run's "Added 8 offers." for
// 15 minutes, a stop or error for 6 hours; a run that's going (or waiting for sign-in) always.
function fresh(status) {
  if (!status?.text) return false;
  if (status.state === 'running' || status.state === 'waiting') return true;
  const age = Date.now() - (status.at || 0);
  return age < (status.state === 'done' ? 15 * 60 * 1000 : 6 * 3600 * 1000);
}

// Back to the bank's own screen (cards, or the run's progress).
async function showBankView() {
  listView = false;
  await checkTab();
  const status = await PerkStore.getStatus(viewing);
  if (running || status?.state === 'waiting' || (ready && fresh(status))) showStatus(status);
}

// Another bank's run (in another tab), picked from "All banks": its progress and Stop, here.
async function showOtherProgress(id) {
  listView = false;
  viewing = id;
  $('connect').hidden = true;
  $('buttons').hidden = true;
  $('back').hidden = false;
  const run = await PerkStore.getRun(id);
  running = !!run && (!!run.signedOutAt || (await PerkStore.runIsLive(id)));
  setRunning(running);
  let status = await PerkStore.getStatus(id);
  // The run ended in the meantime: its last "Adding…" message is out of date.
  if (!running && (!status || status.state === 'running')) {
    status = { state: 'stopped', text: `${bankName(id)} isn't running any more. Open its offers page to continue.` };
  }
  showStatus(status || { state: 'running', text: `${bankName(id)}: working…` });
}

function setRunning(isRunning) {
  running = isRunning;
  const noCards = cardBoxes().length === 0 && !cardsUnavailable;
  const noneTicked = cardBoxes().length > 0 && !cardBoxes().some((b) => b.checked);
  ['addAll'].forEach((id) => ($(id).disabled = isRunning || noCards || noneTicked));
  $('editCards').disabled = isRunning;
  $('fastMode').disabled = isRunning;
  $('cards').querySelectorAll('input, button').forEach((i) => (i.disabled = isRunning));
  $('stop').hidden = !isRunning;
  if (isRunning && !listView) {
    $('buttons').hidden = true;
    if ($('statusBox').hidden) showStatus({ state: 'running', text: 'Working…' });
  }
}

// ---------- tabs ----------

const TABS = [
  ['add', 'tabAdd', 'panelAdd'],
  ['list', 'tabList', 'panelList'],
  ['cards', 'tabCards', 'panelCards'],
];
function setTab(name, focus = false) {
  for (const [n, tab, panel] of TABS) {
    const on = n === name;
    $(tab).setAttribute('aria-selected', on);
    $(tab).tabIndex = on ? 0 : -1;
    $(panel).hidden = !on;
    if (on && focus) $(tab).focus();
  }
  if (name === 'cards') renderMyCards();
}
TABS.forEach(([n, tab], i) => {
  $(tab).onclick = () => {
    setTab(n);
    if (n === 'list') $('search').focus(); // ready to type (arrow keys keep focus on the tabs)
  };
  // Arrow keys move between tabs (Home/End jump to the ends).
  $(tab).onkeydown = (e) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    setTab(TABS[(to + TABS.length) % TABS.length][0], true);
  };
});

// ---------- card art (generic colours by card name; no bank artwork) ----------

function paint(el, name, bankId) {
  const [c1, c2] = PerkArt.colors(name, bankId);
  el.style.setProperty('--c1', c1);
  el.style.setProperty('--c2', c2);
}

// ---------- "open your bank" tiles ----------

const faviconFor = (url) => chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=64`);

// Banks you have cards with come first.
async function renderBankTiles() {
  const mine = new Set((await PerkCards.list()).filter((c) => !c.hidden).map((c) => c.bank));
  const rbs = await runningBanks();
  const banks = Object.values(PerkBanks).filter((b) => typeof b === 'object');
  banks.sort((a, b) => mine.has(b.id) - mine.has(a.id));
  $('openBanks').replaceChildren(
  ...banks
    .map((b) => {
      const btn = document.createElement('button');
      btn.className = 'bank-tile';
      btn.title = `Opens ${b.name} offers in a new tab`;
      btn.setAttribute('aria-label', `${b.saveOnly ? 'Save' : 'Add'} ${b.name} offers (opens a new tab)`);
      btn.innerHTML = '<span class="bank-logo"><img alt="" /></span><span class="t"></span>';
      // The bank's own site icon, from Chrome's icon cache (PerkIt ships no bank logos).
      const img = btn.querySelector('img');
      img.src = faviconFor(b.offersUrl);
      btn.querySelector('.t').textContent = b.name;
      const rb = rbs.find((r) => r.id === b.id);
      const busy = !!rb;
      if (busy) {
        btn.classList.add('is-running');
        btn.querySelector('.t').append(
          Object.assign(document.createElement('span'), { className: 'state', textContent: rb.waiting ? 'Sign in' : 'Running' })
        );
        btn.title = `See ${b.name} progress`;
        btn.setAttribute('aria-label', `${b.name}: ${rb.waiting ? 'waiting for sign-in' : 'running'}. See progress`);
      } else if (listView && b.id === bank?.id) {
        btn.title = `Back to ${b.name}`;
        btn.setAttribute('aria-label', `Back to ${b.name}`);
      }
      btn.onclick = async () => {
        // The running bank, or the bank of this tab: show its screen here (progress or cards).
        if (busy && b.id !== bank?.id) return showOtherProgress(b.id);
        if (busy || (listView && b.id === bank?.id)) return showBankView();
        // Some banks (Citi) forget where you were going after sign-in; the bank's script uses this to finish the trip.
        // Capital One: PerkIt may read its offers page only once you allow it (Chrome asks once; this must come first).
        if (b.saveOnly) await chrome.permissions.request(PerkBanks.C1).catch(() => false);
        await chrome.storage.local.set({ openIntent: { bank: b.id, at: Date.now() } });
        await chrome.tabs.create({ url: b.offersUrl });
        window.close();
      };
      return btn;
    }),
  Object.assign(document.createElement('div'), {
    className: 'bank-tile soon',
    innerHTML: '<span class="bank-logo dots" aria-hidden="true">•••</span><span class="t">More soon</span>',
  })
  );
}

// ---------- card checklist (remembered per bank, so opening the popup doesn't touch the page) ----------
// Order matters for Amex: cards run top to bottom, so the top card gets first pick of shared offers.

let cardsUnavailable = false; // true = no card menu on the page; use the card showing
let shownCards = [];

const cardBoxes = () => [...$('cards').querySelectorAll('input[type=checkbox]')];
const choiceKey = (label) => `${bank.id}|${label}`;

async function getCardPrefs() {
  const { cardChoice = {}, cardOrder = {} } = await chrome.storage.local.get(['cardChoice', 'cardOrder']);
  return { cardChoice, order: cardOrder[bank.id] || [] };
}

const GRIP =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.3"/><circle cx="10.5" cy="3.5" r="1.3"/><circle cx="5.5" cy="8" r="1.3"/><circle cx="10.5" cy="8" r="1.3"/><circle cx="5.5" cy="12.5" r="1.3"/><circle cx="10.5" cy="12.5" r="1.3"/></svg>';

async function renderCards(cards) {
  const { cardChoice, order } = await getCardPrefs();
  const pos = (c) => (order.includes(c.label) ? order.indexOf(c.label) : 1000 + c.index);
  cards = [...cards].sort((a, b) => pos(a) - pos(b));
  shownCards = cards;
  // Edit mode: card order (Amex: the top card gets first pick) and "read cards again".
  const ordered = editing && !!bank.orderHint && cards.length > 1;
  $('orderHint').hidden = !ordered;
  $('refreshCards').hidden = !editing;

  const ul = $('cards');
  cardsUnavailable = !cards.length;
  if (!cards.length) {
    ul.innerHTML = '<li class="muted pad">No card menu found. PerkIt will use the card showing on the page.</li>';
  } else {
    ul.replaceChildren(
      ...cards.map((card, i) => {
        const { product, last4 } = PerkStore.parseCardLabel(card.label);
        const li = document.createElement('li');
        li.innerHTML =
          '<label class="card-row">' +
          (ordered ? '<span class="rank"></span>' : '') +
          '<span class="art"></span>' +
          '<span class="card-text"><span class="card-name"></span><span class="card-sub digits"></span></span>' +
          '<input type="checkbox" /><span class="check" aria-hidden="true"></span>' +
          (ordered ? `<button class="handle" type="button">${GRIP}</button>` : '') +
          '</label>';
        const row = li.firstChild;
        paint(row.querySelector('.art'), product, bank.id);
        row.querySelector('.card-name').textContent = PerkOffers.cardName(product);
        row.querySelector('.digits').textContent = last4 ? `•••• ${last4}` : '';

        const box = row.querySelector('input');
        box.value = card.label;
        box.dataset.card = JSON.stringify(card);
        const saved = cardChoice[choiceKey(card.label)] ?? cardChoice[card.label]; // older versions keyed by label
        box.checked = saved !== false; // ticked unless you unticked it before
        row.classList.toggle('on', box.checked);
        box.onchange = () => {
          row.classList.toggle('on', box.checked);
          saveCardChoice();
        };

        if (ordered) {
          row.querySelector('.rank').textContent = i + 1;
          setupReorder(li, row, row.querySelector('.handle'), i);
        }
        return li;
      })
    );
  }
  syncAllBox();
  setRunning(running);
}

// Drag the grip to reorder; or focus it and use ↑/↓.
let dragFrom = null;
function setupReorder(li, row, handle, i) {
  handle.setAttribute('aria-label', `Move ${shownCards[i].label}. Use up and down arrow keys.`);
  handle.title = 'Drag to reorder';
  handle.onclick = (e) => e.preventDefault(); // don't toggle the checkbox
  handle.onkeydown = (e) => {
    const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    moveCard(i, i + dir, true);
  };
  handle.onmousedown = () => (li.draggable = true);
  li.ondragstart = (e) => {
    dragFrom = i;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  };
  li.ondragend = () => {
    li.draggable = false;
    row.classList.remove('dragging');
    clearDropMarks();
  };
  li.ondragover = (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    clearDropMarks();
    const after = e.offsetY > li.offsetHeight / 2 || (e.clientY - li.getBoundingClientRect().top) > li.offsetHeight / 2;
    row.classList.add(after ? 'drop-after' : 'drop-before');
  };
  li.ondrop = (e) => {
    e.preventDefault();
    const after = e.clientY - li.getBoundingClientRect().top > li.offsetHeight / 2;
    const from = dragFrom;
    dragFrom = null;
    clearDropMarks();
    let to = i + (after ? 1 : 0);
    if (from < to) to--;
    moveCard(from, to);
  };
}
const clearDropMarks = () =>
  $('cards').querySelectorAll('.drop-before, .drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));

async function moveCard(from, to, refocus = false) {
  if (from == null || to < 0 || to >= shownCards.length || from === to) return;
  const next = [...shownCards];
  const [c] = next.splice(from, 1);
  next.splice(to, 0, c);
  const { cardOrder = {} } = await chrome.storage.local.get('cardOrder');
  cardOrder[bank.id] = next.map((x) => x.label);
  await chrome.storage.local.set({ cardOrder });
  await renderCards(next);
  if (refocus) $('cards').querySelectorAll('.handle')[to]?.focus();
}

// A saved card list is only trusted if every entry looks right ({label, index}).
const validCards = (cards) =>
  Array.isArray(cards) &&
  cards.length > 0 &&
  cards.every((c) => c && typeof c.label === 'string' && c.label && Number.isInteger(c.index));

async function cachedCards() {
  const { cardsCache = {} } = await chrome.storage.local.get('cardsCache');
  return cardsCache[bank.id]?.cards;
}

async function refreshCards() {
  $('cards').innerHTML = '<li class="muted pad">Reading your cards…</li>';
  setRunning(running);
  const r = await send('listCards');
  if (!r?.ok) {
    const li = document.createElement('li');
    li.className = 'muted pad';
    li.textContent = r?.error || "Couldn't read your cards.";
    $('cards').replaceChildren(li);
    return;
  }
  const cards = validCards(r.cards) ? r.cards : [];
  if (cards.length) {
    const { cardsCache = {} } = await chrome.storage.local.get('cardsCache');
    const fresh = cardsCache && !cardsCache.cards ? cardsCache : {}; // drop the old one-bank format
    fresh[bank.id] = { cards, at: Date.now() };
    await chrome.storage.local.set({ cardsCache: fresh });
  }
  await renderCards(cards);
}

async function loadCards() {
  const cards = await cachedCards();
  if (validCards(cards)) await renderCards(cards);
  else await refreshCards(); // first time, or an old/broken saved list
}

// Ticked cards, top to bottom.
const selectedCards = () =>
  cardBoxes()
    .filter((b) => b.checked)
    .map((b) => JSON.parse(b.dataset.card));

function syncAllBox() {
  const n = cardBoxes().filter((b) => b.checked).length;
  $('addAll').textContent = n > 1 ? `Add offers to ${n} cards` : 'Add all offers';
  setRunning(running);
}

async function saveCardChoice() {
  const { cardChoice = {} } = await chrome.storage.local.get('cardChoice');
  cardBoxes().forEach((b) => (cardChoice[choiceKey(b.value)] = b.checked));
  await chrome.storage.local.set({ cardChoice });
  syncAllBox();
}

// "Edit" shows the extras: card order (Amex) and reading the cards again. "Done" hides them.
let editing = false;
$('editCards').onclick = () => {
  editing = !editing;
  $('editCards').textContent = editing ? 'Done' : bank?.orderHint ? 'Change order' : 'Edit';
  $('editCards').setAttribute('aria-pressed', editing);
  renderCards(shownCards);
};

$('refreshCards').onclick = () => {
  if (ready && !running) refreshCards();
};

// ---------- buttons ----------

async function start(mode, limit) {
  const cards = selectedCards();
  if (cardBoxes().length && !cards.length) {
    showStatus({ state: 'error', text: 'Tick at least one card.' });
    return;
  }
  setRunning(true); // before asking, so a double-click can't send a second "run"
  // Terms (min spend, caps) are always read: free on Chase, one-time on Citi, one page per card on Amex.
  const fast = !!bank?.fast && $('fastMode').checked;
  const r = await send('run', { mode, cards, limit, details: true, fast });
  if (!r?.ok) {
    setRunning(false);
    showStatus({ state: 'error', text: r?.error || 'Could not start.' });
  }
}


// Hidden extras (for developers): Option/Alt-click adds just 2 offers (a quick check after a bank
// changes its page); Shift-click updates the list of every ticked card without adding anything.
// Everyday list updates happen silently when you visit an offers page (src/core/runner.js).
$('addAll').onclick = (e) => (e.altKey ? start('add', 2) : e.shiftKey ? start('scan') : start('add'));
$('stop').onclick = async () => {
  const id = viewing;
  // This tab's run: ask the page. Another bank's run (or no page answered, e.g. between Amex
  // pages): remove its saved run and lock; the tab running it notices and stops.
  const r = id === bank?.id ? await send('stop') : null;
  if (!r?.ok) {
    const run = await PerkStore.getRun(id);
    if (run) await Promise.all([PerkStore.clearRun(id, run.token), PerkStore.releaseLock(id, run.token)]);
    await PerkStore.setStatus('stopped', 'Stopped.', id);
  }
};

// ---------- status ----------

function showStatus(status) {
  if (!status?.text) return;
  if (listView) {
    if (status.state !== 'running' && running) running = false;
    renderBankTiles(); // "Running" label comes and goes
    return;
  }
  const box = $('statusBox');
  box.hidden = false;
  box.className = `callout ${{ error: 'error', done: 'done', running: 'running', waiting: 'waiting' }[status.state] || ''}`;
  $('status').textContent = status.text;
  if (status.state !== 'running' && running) {
    setRunning(false);
    const mine = viewing === bank?.id; // the buttons belong to this tab's bank
    $('buttons').hidden = !(ready && mine);
    $('back').hidden = !(ready || !mine);
    if (ready) loadCards(); // refresh the "N added" counts
  }
  // Waiting for you to sign in again: the run can still be stopped.
  if (status.state === 'waiting') $('stop').hidden = false;
}

// ---------- my offers ----------

function expiryText(o) {
  const date = o.expiry?.date;
  if (!date) return o.expiringSoon ? { day: 'Soon', left: '', soon: true } : { day: '', left: '', soon: false };
  const days = Math.round((new Date(date + 'T00:00') - new Date(PerkStore.ymd() + 'T00:00')) / 86400000);
  const shown = new Date(date + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  // A date the bank only hinted at ("Ends soon") is a guess: say so in plain words.
  const approx = o.expiry.source === 'exact' ? '' : 'about ';
  if (days <= 0) return { day: 'Today', left: 'last day', soon: true };
  return { day: approx + shown, left: days === 1 ? '1 day left' : `${days} days`, soon: days <= 7 };
}

// Soonest expiry first, then A–Z.
const byExpiry = (a, b) =>
  (a.expiry?.date || '9999').localeCompare(b.expiry?.date || '9999') || a.merchant.localeCompare(b.merchant);

// A steady colour per store (used for bank letter logos in My cards).
const hue = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);

// One offer: store, deal, which card(s), when it ends. Used by My offers and the site box.
// `also` = the same offer on your other cards (My offers shows it once, with every card).
// mark: 'used' adds "Mark used", 'unused' adds "Bring back" (My offers only).
function offerItem(o, cards, also = [], mark = null) {
  // Card name without digits ("Freedom Unlimited"); search still matches the full name.
  const full = cards[o.cardId]?.label || o.cardId;
  const card = cards[o.cardId];
  const li = document.createElement('li');
  li.className = 'offer';
  li.innerHTML =
    '<span class="grow"><span class="offer-top"><span class="merchant"></span></span>' +
    '<span class="deal"></span><span class="card-chip"><span class="mini-art"></span><span class="cn"></span></span></span>' +
    '<span class="side"><span class="exp"></span></span>';
  li.querySelector('.merchant').textContent = o.merchant;
  li.querySelector('.deal').textContent = PerkOffers.describe(o) + (o.terms?.catch ? ` · ${o.terms.catch}` : '');
  if (o.terms?.exclusions) li.querySelector('.deal').title = o.terms.exclusions;
  paint(li.querySelector('.mini-art'), card?.product || card?.label, card?.bank);
  li.querySelector('.cn').textContent = PerkOffers.cardName(card?.product || PerkStore.parseCardLabel(full).product || full);
  // Capital One: nothing to add. A tag says which kind, one line says how to use it.
  if (o.status === 'link' || o.status === 'instore') {
    const online = o.status === 'link';
    li.querySelector('.offer-top').append(Object.assign(document.createElement('span'), { className: 'tag not', textContent: online ? 'Online' : 'In store' }));
    const cardName = li.querySelector('.cn').textContent;
    li.querySelector('.grow').append(Object.assign(document.createElement('span'), { className: 'how-line',
      textContent: online ? "Start at Capital One's link, then buy in that tab." : `Activate it on Capital One, then pay with ${cardName}.` }));
  }
  if (also.length) {
    // Two cards, then "+N" (click for the rest): each offer stays one line of cards.
    const row = document.createElement('span');
    row.className = 'card-chips';
    li.querySelector('.card-chip').replaceWith(row);
    const chip = (x) => {
      const c = cards[x.cardId];
      const el = document.createElement('span');
      el.className = 'card-chip';
      el.innerHTML = '<span class="mini-art"></span><span class="cn"></span>';
      paint(el.querySelector('.mini-art'), c?.product || c?.label, c?.bank);
      const lab = c?.label || x.cardId;
      el.querySelector('.cn').textContent = PerkOffers.cardName(c?.product || PerkStore.parseCardLabel(lab).product || lab);
      return el;
    };
    const all = [o, ...also];
    const few = all.length <= 3;
    row.append(...(few ? all : all.slice(0, 2)).map(chip));
    if (!few) {
      row.classList.add('one-line');
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'more-cards';
      more.textContent = `+${all.length - 2}`;
      const names = all.slice(2).map((x) => chip(x).textContent);
      more.title = `Also on ${names.join(', ')}`;
      more.setAttribute('aria-label', `Show ${all.length - 2} more cards`);
      more.onclick = () => {
        row.classList.remove('one-line');
        more.replaceWith(...all.slice(2).map(chip));
      };
      row.append(more);
    }
  }

  // "Jan 3", or "Dec 16 · 3 days" when it ends within a week.
  const exp = expiryText(o);
  const expEl = li.querySelector('.exp');
  expEl.textContent = exp.soon && exp.left ? `${exp.day} · ${exp.left}` : exp.day;
  if (exp.soon) expEl.classList.add('soon');
  if (mark && typeof o.key === 'string') li.querySelector('.offer-top').append(usedButton(li, [o, ...also], cards, mark)); // on the store's line
  return li;
}

// ---------- "Used it" ----------
// Most offers work once: after you use one, hide it on that card (the bank may list it a while longer).
// Saved as usedOffers = { offer key: end date }; forgotten once the offer ends.
const nameOf = (x, cards) => {
  const c = cards[x.cardId];
  const lab = c?.label || x.cardId;
  return PerkOffers.cardName(c?.product || PerkStore.parseCardLabel(lab).product || lab);
};
async function setUsed(list, on, cards, undo = true) {
  const { usedOffers = {} } = await chrome.storage.local.get('usedOffers');
  for (const x of list) {
    if (on) usedOffers[x.key] = x.expiry?.date || '';
    else delete usedOffers[x.key];
  }
  await chrome.storage.local.set({ usedOffers });
  if (!undo) return;
  const names = list.map((x) => nameOf(x, cards)).join(', ');
  showUndo(on ? `Marked as used on ${names}.` : `Back in My offers on ${names}.`, () => setUsed(list, !on, cards, false));
}
const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function usedButton(li, all, cards, mark) {
  if (mark === 'unused') {
    const b = rowButton('Bring back', () => setUsed(all, false, cards));
    b.className = 'used-btn plain';
    b.setAttribute('aria-label', `Bring back ${all[0].merchant}: show it in My offers again`);
    return b;
  }
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'used-btn';
  b.innerHTML = CHECK_SVG;
  b.append('Mark used');
  b.title = all.length === 1 ? `Already used it? Hide it on ${nameOf(all[0], cards)}` : 'Already used it? Pick the card';
  b.onclick = (ev) => {
    if (all.length === 1) return setUsed(all, true, cards);
    // Several cards: the row's cards become tick boxes.
    if (li.querySelector('.used-ask')) return;
    const picked = new Set();
    const ask = document.createElement('div');
    ask.className = 'used-ask';
    const q = document.createElement('p');
    q.className = 'used-q';
    q.textContent = 'Which card did you use?';
    const row = document.createElement('div');
    row.className = 'card-chips';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'used-ok';
    const label = () => {
      ok.disabled = !picked.size;
      ok.textContent = picked.size ? `Mark used on ${picked.size === 1 ? '1 card' : `${picked.size} cards`}` : 'Mark used';
    };
    for (const x of all) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'card-chip tick';
      t.setAttribute('role', 'checkbox');
      t.setAttribute('aria-checked', 'false');
      t.innerHTML = `<span class="box">${CHECK_SVG}</span><span class="mini-art"></span><span class="cn"></span>`;
      const c = cards[x.cardId];
      paint(t.querySelector('.mini-art'), c?.product || c?.label, c?.bank);
      t.querySelector('.cn').textContent = nameOf(x, cards);
      t.onclick = () => {
        picked.has(x) ? picked.delete(x) : picked.add(x);
        t.classList.toggle('on', picked.has(x));
        t.setAttribute('aria-checked', picked.has(x));
        label();
      };
      row.append(t);
    }
    ok.onclick = () => setUsed(all.filter((x) => picked.has(x)), true, cards);
    const cancel = Object.assign(rowButton('Cancel', () => {
      ask.remove();
      chips.hidden = false;
      b.hidden = false;
    }), { className: 'link used-cancel' });
    const acts = document.createElement('div');
    acts.className = 'used-acts';
    acts.append(ok, cancel);
    label();
    ask.append(q, row, acts);
    const chips = li.querySelector('.card-chips, .card-chip');
    chips.hidden = true;
    b.hidden = true;
    li.querySelector('.grow').append(ask);
    if (ev.detail === 0) row.querySelector('button').focus(); // keyboard: move into the cards
  };
  return b;
}
let showUsed = false;

const rowButton = (text, onclick) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'link row-link';
  b.textContent = text;
  b.onclick = onclick;
  return b;
};

// [[offer, same offer on another card, …], …]
function groupOffers(offers) {
  const by = new Map();
  for (const o of offers) {
    // Capital One's online and in-store offer for one store are two rows (used differently).
    const how = o.status === 'link' || o.status === 'instore' ? o.status : '';
    const k = [o.merchantKey || PerkOffers.merchantKey(o.merchant), PerkOffers.describe(o), o.expiry?.date || '', how].join('|');
    if (!by.has(k)) by.set(k, []);
    const g = by.get(k);
    if (!g.some((x) => x.cardId === o.cardId)) g.push(o);
  }
  return [...by.values()];
}

async function renderList() {
  const { cards, offers } = await PerkStore.getAll();
  const today = PerkStore.ymd();
  const q = $('search').value.trim().toLowerCase();

  const fullName = (o) => cards[o.cardId]?.label || o.cardId;
  const live = Object.values(offers).filter((o) => PerkStore.isLive(o, today));
  const { usedOffers: used = {} } = await chrome.storage.local.get('usedOffers');
  const addedLive = live.filter((o) => o.status === 'added'); // My offers lists added offers only
  const isUsed = (o) => typeof o.key === 'string' && Object.hasOwn(used, o.key); // value '' = no end date
  const usedList = addedLive.filter(isUsed);
  // The same offer on several cards (same store, deal and end date) is one row with every card.
  const groups = groupOffers(addedLive.filter((o) => !isUsed(o)));
  const hit = (g) => !q || g.some((o) => [o.merchant, o.deal, PerkOffers.describe(o), fullName(o), bankName(o.bank || cards[o.cardId]?.bank)].join(' ').toLowerCase().includes(q));
  const list = groups.filter(hit).sort((a, b) => byExpiry(a[0], b[0]));
  const usedGroups = showUsed ? groupOffers(usedList).filter(hit).sort((a, b) => byExpiry(a[0], b[0])) : [];
  // Capital One offers (saved from its page, nothing to add): many, so they show when you search.
  const c1Live = live.filter((o) => o.status === 'link' || o.status === 'instore');
  const c1Groups = q ? groupOffers(c1Live).filter(hit) : [];
  $('c1Line').hidden = !!q || !c1Live.length;
  const nC1 = groupOffers(c1Live).length;
  $('c1Line').textContent = `${nC1} Capital One ${nC1 === 1 ? 'offer' : 'offers'} saved. Search to see them.`;

  $('list').replaceChildren(
    ...list.map(([o, ...also]) => offerItem(o, cards, also, 'used')),
    ...c1Groups.map(([o, ...also]) => offerItem(o, cards, also)),
    ...usedGroups.map(([o, ...also]) => {
      const li = offerItem(o, cards, also, 'unused');
      li.classList.add('used');
      return li;
    })
  );
  $('usedLine').hidden = !usedList.length;
  const nUsed = groupOffers(usedList).length;
  $('usedText').textContent = `${nUsed} used ${nUsed === 1 ? 'offer' : 'offers'}${showUsed ? ' shown below, greyed.' : ' hidden.'}`;
  $('usedToggle').textContent = showUsed ? 'Hide them' : 'Show';
  const added = groups.map((g) => g[0]); // offers, not cards
  $('count').textContent = added.length || '';
  renderSummary(added);
  $('empty').hidden = list.length + usedGroups.length + c1Groups.length > 0;
  $('empty').querySelector('p').textContent = q ? 'Nothing matches your search.' : 'No offers here yet.';
  return live.length;
}

// ---------- offers for the site you're on ----------
// Only for the tab you opened PerkIt on. The address is used right here and never saved.
// Your corrections ("this store is this site", "not this store") are saved on this computer.

async function siteTeach() {
  const { siteTeach: t = {} } = await chrome.storage.local.get('siteTeach');
  return { taught: t.taught || {}, hidden: t.hidden || {} };
}
async function saveSiteTeach(change) {
  const t = await siteTeach();
  change(t);
  for (const map of [t.taught, t.hidden]) for (const k of Object.keys(map)) if (!map[k]?.length) delete map[k];
  await chrome.storage.local.set({ siteTeach: t });
}
// "This store is this site" (and no longer hidden there)
const teach = (site, key) =>
  saveSiteTeach((t) => {
    t.taught[site] = [...new Set([...(t.taught[site] || []), key])];
    t.hidden[site] = (t.hidden[site] || []).filter((x) => x !== key);
  });

const askRow = (...buttons) => {
  const div = document.createElement('div');
  div.className = 'ask-row';
  div.append(...buttons);
  return div;
};
async function renderSite() {
  $('siteBox').hidden = true;
  $('boxOff').hidden = true;
  if (!tabUrl || bank) return; // bank pages have their own screen
  // You closed the box here (×: until Chrome restarts) or chose "Don't show on this site":
  // say so, with a way back.
  const here = PerkSites.host(tabUrl) && PerkSites.base(PerkSites.host(tabUrl));
  const { siteBoxOff = {} } = await chrome.storage.local.get('siteBoxOff');
  const { boxSeen = {} } = (await chrome.storage.session?.get('boxSeen').catch(() => null)) || {};
  const off = here && siteBoxOff[here];
  const closed = here && boxSeen[here] === 'closed';
  if (off || closed) {
    $('boxOffText').textContent = off ? `The offers box is off on ${here}.` : `The offers box is closed on ${here}.`;
    $('boxOn').onclick = async () => {
      const { siteBoxOff: offNow = {} } = await chrome.storage.local.get('siteBoxOff');
      delete offNow[here];
      await chrome.storage.local.set({ siteBoxOff: offNow });
      const { boxSeen: seen = {} } = (await chrome.storage.session?.get('boxSeen').catch(() => null)) || {};
      if (seen[here] === 'closed') await chrome.storage.session.set({ boxSeen: { ...seen, [here]: 'seen' } });
      // Show the box on the page right away (no reload needed), and get the popup out of its way.
      await chrome.runtime.sendMessage({ cmd: 'showSiteBox', tabId }).catch(() => {});
      renderSite();
      window.close();
    };
    $('boxOff').hidden = !autoOn;
  }
  const { cards, offers } = await PerkStore.getAll();
  const { bankSites } = await chrome.storage.local.get('bankSites');
  const { usedOffers } = await chrome.storage.local.get('usedOffers');
  const all = PerkSites.withBankSites(PerkSites.withoutUsed(Object.values(offers), usedOffers), bankSites);
  const m = PerkSites.match(tabUrl, all, { today: PerkStore.ymd(), ...(await siteTeach()) });
  // With the box on store sites turned on, the page already shows its offers (and asks about
  // "Maybe" ones): the popup stays normal. Off: the popup shows them, with "Turn on".
  if (!m || autoOn || (!m.sure.length && !m.possible.length)) return;

  // Added offers first (ready to use), then the best deal on a $100 order.
  const best = (a, b) =>
    (a.status === 'added' ? 0 : 1) - (b.status === 'added' ? 0 : 1) ||
    (PerkOffers.valueAt(b, 100) ?? 0) - (PerkOffers.valueAt(a, 100) ?? 0);
  const notThis = (k) => async () => {
    await saveSiteTeach((t) => {
      t.hidden[m.site] = [...new Set([...(t.hidden[m.site] || []), k])];
      if (t.taught[m.site]) t.taught[m.site] = t.taught[m.site].filter((x) => x !== k);
    });
    renderSite();
  };
  // One "Not this store" for the whole list when it's all one store; else one per store.
  const sureKeys = [...new Set(m.sure.map((o) => PerkSites.key(o.merchant)))];
  const linked = new Set(sureKeys.length === 1 ? sureKeys : []);
  $('siteWrong').hidden = sureKeys.length !== 1;
  if (sureKeys.length === 1) $('siteWrong').onclick = notThis(sureKeys[0]);
  const row = (o, sure) => {
    const li = offerItem(o, cards);
    if (o.status !== 'added' && o.status !== 'link') {
      li.classList.add('not-added');
      li.querySelector('.deal').textContent += ` · not added yet: add it on ${PerkBanks[o.bank || cards[o.cardId]?.bank]?.name || 'your bank'} first`;
    }
    const k = PerkSites.key(o.merchant);
    if (sure && linked.has(k)) return li;
    if (sure) linked.add(k);
    li.querySelector('.grow').append(
      sure
        ? rowButton('Not this store', notThis(k))
        : askRow(
            rowButton(`Yes, it's this store`, async () => {
              await teach(m.site, k);
              renderSite();
            }),
            rowButton('No', async () => {
              await saveSiteTeach((t) => {
                t.hidden[m.site] = [...new Set([...(t.hidden[m.site] || []), k])];
              });
              renderSite();
            })
          )
    );
    return li;
  };

  if (m.sure.length) {
    $('siteTitle').textContent = `Offers for ${m.site}`;
    $('siteList').replaceChildren(...m.sure.sort(best).map((o) => row(o, true)));
    $('siteNote').hidden = true;
  } else if (m.possible.length) {
    $('siteTitle').textContent = `Maybe for ${m.site}`;
    $('siteList').replaceChildren(...m.possible.sort(best).map((o) => row(o, false)));
    $('siteNote').textContent = "Same name as this site, but PerkIt isn't sure it's the same store.";
    $('siteNote').hidden = false;
  }
  $('siteIcon').src = faviconFor(`https://${m.site}/`);
  $('siteBox').hidden = false;
  $('autoAsk').hidden = autoOn || !m.sure.length;
}

// ---------- the box on store sites (opt-in) ----------
// Needs Chrome's "all sites" permission, asked only when you turn this on (removed when you turn it off).
const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };
let autoOn = false;
function showAutoPref(on) {
  autoOn = on;
  $('autoBox').setAttribute('aria-checked', on);
  if (on) $('autoAsk').hidden = true;
}
async function setAuto(on) {
  // Chrome's prompt must open straight from your click, so this is the first thing that runs.
  // (If Chrome closes this window while it asks, PerkIt's background turns the option on when you allow.)
  if (on && !(await chrome.permissions.request(ALL_SITES))) return;
  $('permNote').hidden = true;
  if (!on) {
    await chrome.permissions.remove(ALL_SITES).catch(() => false);
    // Make sure Chrome really took the access back; if not, say so and how.
    if (await chrome.permissions.contains(ALL_SITES).catch(() => false)) $('permNote').hidden = false;
  }
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...prefs, siteBox: on } });
  showAutoPref(on);
  renderSite();
}
$('autoBox').onclick = () => setAuto(!autoOn);
$('autoOn').onclick = () => setAuto(true);

// "7 added · 2 expire this week" (counts only; dollar values stay hidden for now)
function renderSummary(added) {
  $('summary').hidden = !added.length;
  if (!added.length) return;
  const soon = added.filter((o) => expiryText(o).soon).length;
  $('summary').textContent = `${added.length} added · ${soon ? `${soon} expire${soon === 1 ? 's' : ''} this week` : 'nothing expires this week'}`;
  $('summary').classList.toggle('warn', soon > 0);
}

$('search').oninput = renderList;

// New-offer reminders on bank pages (shown by src/core/runner.js). On unless turned off.
function showReminderPref(on) {
  $('reminders').setAttribute('aria-checked', on);
}
$('reminders').onclick = async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  const on = prefs.reminders === false; // flip
  await chrome.storage.local.set({ prefs: { ...prefs, reminders: on } });
  showReminderPref(on);
};

// Fast mode, per bank (off unless you turn it on).
let fastPrefs = {};
$('fastMode').onchange = async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  fastPrefs = { ...(prefs.fast || {}), [bank.id]: $('fastMode').checked };
  await chrome.storage.local.set({ prefs: { ...prefs, fast: fastPrefs } });
};

async function loadPrefs() {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  fastPrefs = prefs.fast || {};
  showReminderPref(prefs.reminders !== false);
  showAutoPref(prefs.siteBox === true && !!(await chrome.permissions?.contains(ALL_SITES).catch(() => false)));
}

// ---------- activity (src/log.js: how runs went, this computer only) ----------

// What each problem means, and what to do about it ({bank} = the bank's name).
const PROBLEMS = {
  'fast.fallback': ["Fast mode didn't work", 'PerkIt clicked instead, so your offers were still added. If it happens again, turn Fast mode off for {bank}.'],
  'scan.odd': ['A saved offer list looked wrong', 'Some offers may show the wrong status. Run PerkIt on {bank} again; if it repeats, send a report.'],
  'card.note': ['A card had a problem during a run', null], // the note itself says what happened
  'run.pageProblem': ['A run stopped because of something on the page', 'Run PerkIt again. Offers already added are skipped.'],
  'details.fail': ["Some offers' full terms couldn't be read", 'Run PerkIt again with "Read full terms" on to fill them in.'],
  'page.parse': ['{bank} changed its offer data', 'PerkIt read the page instead, so runs may be slower. Send a report so it can be fixed.'],
  'page.unknown': ['{bank} changed its offer data', 'PerkIt read the page instead, so runs may be slower. Send a report so it can be fixed.'],
  'page.noStore': ["{bank}'s Deals page changed", 'PerkIt read the page instead. Send a report so it can be fixed.'],
  'cards.none': ['No cards found on the offers page', "Refresh {bank}'s offers page, then open PerkIt again."],
  'cards.fail': ["Couldn't read your cards", "Refresh {bank}'s offers page, then open PerkIt again."],
  'reminder.others': ["The reminder couldn't check your other cards", 'Its count may be low. Nothing to do unless it keeps happening.'],
  'reminder.fail': ['The new-offer reminder hit a problem', 'Nothing to do unless it keeps happening.'],
  'silentSave.fail': ["The offers you looked at weren't saved", 'Your list may be a little behind. Running PerkIt updates it.'],
  'storage.readOnly': ["PerkIt can't save anything", 'A newer PerkIt saved your data. Update PerkIt (chrome://extensions, then Update).'],
  'icon.rules': ["The icon's store counts didn't update", 'Restart Chrome if the counts look wrong.'],
  'box.ref': ['A "Mark used" click on a store\'s site did nothing', 'Mark it used in the PerkIt popup instead (My offers).'],
};
const problemText = (e) => {
  const [what, todo] = PROBLEMS[e.code] || (e.code.startsWith('crash.') ? ['PerkIt hit an error', 'Part of its work stopped. If it happens again, send a report.'] : [e.code, null]);
  const name = e.bank === 'app' ? 'PerkIt' : bankName(e.bank);
  const note = e.code === 'card.note' && e.d ? e.d.replaceAll('<card>', 'a card') : null; // the log keeps no card names
  return { what: what.replaceAll('{bank}', name), todo: (todo || note || '').replaceAll('{bank}', name) };
};
// Why a list was saved by scrolling instead of from the bank's data (codes from each src/banks/*.js dataMiss).
const MISS_TEXT = { short: 'list incomplete', noTotal: 'count not found', noData: 'no data yet', noAccount: 'no account', status: 'unknown status', notFast: 'Fast mode off', noToken: 'no card token', notReady: 'page not ready', failed: 'request failed', toAdd: 'offers left to add', noName: 'names missing', tiles: 'page shows more', showing: 'counts differ', count: 'counts differ', otherCard: 'other card shown', unknown: 'unknown' };

// "today", "yesterday", or "Dec 10"
function dayText(ms) {
  const d = new Date(ms);
  const days = Math.round((new Date(PerkStore.ymd() + 'T00:00') - new Date(PerkStore.ymd(d) + 'T00:00')) / 86400000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

async function readHealth() {
  return PerkLog.readAll(PerkStore.banks());
}

// Under the Fast mode switch: what Fast mode did on this bank's last Fast mode run.
async function showFastLast() {
  const el = $('fastLast');
  if (!bank?.fast) return (el.hidden = true);
  const { health } = await readHealth();
  const { last, streak } = PerkLog.fastRecord(health[bank.id]);
  if (!last) return (el.hidden = true);
  const fellBack = !!last.fastWhy;
  const when = `Last run ${dayText(last.at)}`;
  const good = streak > 1 ? ` ${streak} good runs in a row.` : '';
  el.textContent = fellBack
    ? `${when}: Fast mode didn't work, so PerkIt clicked (${last.fastWhy}).`
    : last.click
      ? `${when}: Fast mode added ${last.fast}, PerkIt clicked ${last.click}${last.fastLeft ? ` (${last.fastLeft})` : ''}.${good}`
      : last.added
        ? `${when}: Fast mode added ${last.added}.${good}`
        : `${when}: nothing new to add.${good}`;
  el.classList.toggle('warn', fellBack);
  el.hidden = false;
}

async function showHealthDot() {
  const { health, seen } = await readHealth();
  $('healthDot').hidden = !PerkLog.newWarnings(health, seen);
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// One bank: name, its state (only a problem is coloured), and what its last run did.
function bankRow(id, h, open) {
  const li = el('li');
  const line = el('div', 'bank-line');
  line.append(el('strong', '', bankName(id)));
  const mine = open.filter((e) => e.bank === id).length;
  line.append(el('span', `bank-state${mine ? ' warn' : ''}`, mine ? `${mine} to look at` : 'All good'));
  li.append(line);
  const r = (h.runs || []).at(-1);
  if (r) {
    const sub = el('div', 'bank-sub');
    const fell = r.fastTried && !!r.fastWhy;
    // Fast mode may leave a few offers for clicking on purpose (e.g. one missing from Chase's data): not a problem.
    const how = !r.fastTried || fell ? '' : r.click ? ` (${r.fast} with Fast mode, ${r.click} by clicking)` : ' with Fast mode';
    const did =
      r.mode === 'scan' ? 'list updated'
      : r.result === 'done' ? (r.added ? `added ${r.added}${how}` : 'nothing new to add')
      : `${{ stopped: 'stopped by you', 'signed-out': 'signed out', 'page-problem': 'stopped on a page problem', crash: 'stopped by an error', 'cut-off': 'cut off', 'signin-timeout': 'not signed back in' }[r.result] || r.result}${r.added ? ` after adding ${r.added}` : ''}`;
    sub.append(`${cap(dayText(r.at))}: ${did}`);
    if (fell) {
      sub.append('. ');
      sub.append(el('span', 'warn', 'Fast mode fell back to clicking'));
    }
    sub.append('.');
    const { streak } = PerkLog.fastRecord(h);
    if (!fell && streak > 1) sub.append(` Fast mode worked the last ${streak} runs.`);
    li.append(sub);
  }
  return li;
}

function problemItem(e) {
  const li = el('li');
  const { what, todo } = problemText(e);
  li.append(el('div', 'what', what));
  if (!e.fixed && todo) li.append(el('div', 'todo', todo));
  li.append(el('div', 'when', `${e.bank === 'app' ? 'PerkIt' : bankName(e.bank)}, ${dayText(e.at)} ${new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`));
  return li;
}

// The technical lines (for a report or for curiosity): behind "Show details".
function techFor(id, h) {
  const box = el('div');
  box.append(el('h4', '', id === 'app' ? 'PerkIt' : bankName(id)));
  const c = h.counts || {};
  const p = (t) => box.append(el('p', '', t));
  const used = c['data.used'] || 0;
  const miss = Object.entries(c).filter(([k]) => k.startsWith('data.miss.'));
  if (used || miss.length) {
    const n = miss.reduce((s, [, v]) => s + v, 0);
    p(`Lists saved from ${bankName(id)}'s data ${used}×${n ? `, by scrolling ${n}× (${miss.map(([k, v]) => `${MISS_TEXT[k.slice(10)] || k.slice(10)} ${v}`).join(', ')})` : ''}.`);
  }
  const sess = [['session.stay', 'pressed "Stay signed in"'], ['session.refresh', 'refreshed the page'], ['run.signedOut', 'signed out during a run'], ['run.resumed', 'continued after sign-in']]
    .filter(([k]) => c[k])
    .map(([k, t]) => `${t} ${c[k]}×`);
  if (sess.length) p(`Sessions: ${sess.join(', ')}.`);
  for (const r of (h.runs || []).slice(-3).reverse()) {
    p(`Run ${dayText(r.at)}: ${r.result}, added ${r.added} (Fast mode ${r.fast}, clicking ${r.click})${r.fastWhy ? `, fell back: ${r.fastWhy}` : ''}${r.fastLeft ? `, left for clicking: ${r.fastLeft}` : ''}, ${Math.round(r.ms / 1000)} s.`);
  }
  for (const e of (h.events || []).filter((x) => x.level !== 'info' && x.d).slice(-3).reverse()) p(`${e.code}: ${e.d}`);
  if (box.children.length === 1) p('Nothing recorded.');
  return box;
}

async function openHealth() {
  const { health } = await readHealth();
  const all = PerkLog.problems(health);
  const open = all.filter((e) => !e.fixed);
  const fixed = all.filter((e) => e.fixed).slice(0, 5);
  const ids = Object.keys(health).filter((id) => id !== 'app');
  const runs = Object.values(health).flatMap((h) => h.runs || []);

  // The answer first.
  const v = $('healthVerdict');
  v.className = `verdict${open.length ? ' warn' : runs.length ? '' : ' none'}`;
  $('verdictTitle').textContent = open.length ? `${open.length} thing${open.length > 1 ? 's' : ''} to look at` : runs.length ? 'All good' : 'Nothing yet';
  $('verdictSub').textContent = open.length
    ? "Here's what happened, and what to do."
    : runs.length
      ? `No problems in your last ${runs.length} run${runs.length > 1 ? 's' : ''}.`
      : 'Each run you start shows up here.';

  $('healthBanks').replaceChildren(...ids.map((id) => bankRow(id, health[id], open)));
  $('healthOpen').replaceChildren(...open.slice(0, 8).map(problemItem));
  $('healthOpenBox').hidden = !open.length;
  $('healthFixed').replaceChildren(...fixed.map(problemItem));
  $('healthFixedBox').hidden = !fixed.length;
  $('healthTech').replaceChildren(...Object.entries(health).map(([id, h]) => techFor(id, h)));
  $('healthDetails').hidden = !Object.keys(health).length;
  $('healthCopied').hidden = true;
  if (!$('healthView').open) $('healthView').showModal();
  await chrome.storage.local.set({ healthSeen: Date.now() });
  $('healthDot').hidden = true;
}
$('healthBtn').onclick = openHealth;
$('healthClose').onclick = () => $('healthView').close();
$('healthCopy').onclick = async () => {
  const { health } = await readHealth();
  await navigator.clipboard.writeText(PerkLog.report(health, chrome.runtime.getManifest().version));
  $('healthCopied').hidden = false;
};
// Clear, with Undo (the activity is kept in memory until the dialog closes).
let clearedHealth = null;
$('healthClear').onclick = async () => {
  const keys = [...PerkStore.banks().map((b) => PerkLog.key(b)), PerkLog.key(null)];
  if (clearedHealth) {
    await chrome.storage.local.set(clearedHealth);
    clearedHealth = null;
    $('healthClear').textContent = 'Clear activity';
  } else {
    clearedHealth = await chrome.storage.local.get(keys);
    await chrome.storage.local.remove(keys);
    $('healthClear').textContent = 'Cleared. Undo';
  }
  await openHealth();
  showFastLast();
};
$('healthView').addEventListener('close', () => {
  clearedHealth = null;
  $('healthClear').textContent = 'Clear activity';
});

// ---------- my cards ----------

let showHidden = false;
$('usedToggle').onclick = () => {
  showUsed = !showUsed;
  renderList();
};
// Forget "Used it" marks once their offer has ended or is gone.
(async () => {
  const { usedOffers } = await chrome.storage.local.get('usedOffers');
  if (!usedOffers || !Object.keys(usedOffers).length) return;
  const { offers } = await PerkStore.getAll();
  const today = PerkStore.ymd();
  const keep = Object.fromEntries(Object.entries(usedOffers).filter(([k, d]) => offers[k] && !(d && d < today)));
  if (Object.keys(keep).length !== Object.keys(usedOffers).length) await chrome.storage.local.set({ usedOffers: keep });
})();
let undoTimer = null;

function letterLogo(name) {
  const el = document.createElement('span');
  el.className = 'bank-letter';
  el.style.setProperty('--h', hue(name));
  el.textContent = (name.match(/[a-z]/i)?.[0] || '?').toUpperCase();
  return el;
}

function bankLogo(bankId, name) {
  const supported = PerkBanks[bankId];
  if (!supported || typeof supported !== 'object') return letterLogo(name);
  const img = document.createElement('img');
  img.className = 'bank-icon';
  img.alt = '';
  img.src = faviconFor(supported.offersUrl);
  return img;
}

const notSeenText = (c) =>
  c.lastSeenAt
    ? `Not seen since ${new Date(c.lastSeenAt + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
    : 'Not seen lately';

async function renderMyCards() {
  const all = await PerkCards.list();
  const hiddenCount = all.filter((c) => c.hidden).length;
  const shown = all.filter((c) => showHidden || !c.hidden);

  // Group by bank, banks A–Z; cards before accounts, then by name.
  const groups = {};
  for (const c of shown) (groups[c.bankName] ||= []).push(c);
  const order = { credit: 0, debit: 1, account: 2 };

  $('myCards').replaceChildren(
    ...Object.keys(groups)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => {
        const group = document.createElement('div');
        group.className = 'bank-group';
        const head = document.createElement('div');
        head.className = 'bank-head';
        head.append(bankLogo(groups[name][0].bank, name), Object.assign(document.createElement('span'), { textContent: name }));
        const ul = document.createElement('ul');
        ul.className = 'my-card-list';
        const cards = groups[name].sort((a, b) => order[a.kind] - order[b.kind] || a.product.localeCompare(b.product));
        ul.append(...cards.map(myCardRow));
        group.append(head, ul);
        return group;
      })
  );
  $('cardsEmpty').hidden = shown.length > 0;
  $('toggleHidden').hidden = hiddenCount === 0;
  $('toggleHidden').textContent = showHidden ? 'Hide hidden cards' : `Show hidden (${hiddenCount})`;
}

function myCardRow(c) {
  const li = document.createElement('li');
  li.className = 'my-card' + (c.hidden ? ' is-hidden' : '') + (c.active ? '' : ' inactive');
  li.innerHTML =
    '<span class="art"></span><span class="card-text"><span class="card-top"><span class="card-name"></span></span>' +
    '<span class="card-sub"></span></span><button class="row-action"></button>';
  paint(li.querySelector('.art'), c.product, c.bank);
  li.querySelector('.card-name').textContent = PerkOffers.cardName(c.product);
  if (c.source === 'manual') {
    li.querySelector('.card-top').append(Object.assign(document.createElement('span'), { className: 'tag not', textContent: 'Manual' }));
  }
  const sub = [];
  if (c.ending) sub.push(`${c.kind === 'account' ? 'Account ' : ''}•••• ${c.ending}`);
  else if (c.kind === 'account') sub.push('Account');
  if (!c.active) sub.push(notSeenText(c));
  else if (c.addedCount) sub.push(`${c.addedCount} offer${c.addedCount === 1 ? '' : 's'} added`);
  else if (c.savedCount) sub.push(`${c.savedCount} offer${c.savedCount === 1 ? '' : 's'} saved`);
  if (c.hidden) sub.push('Hidden');
  li.querySelector('.card-sub').textContent = sub.join(' · ');

  // Tap a card to show its action (Hide / Remove / Show); tap again to close.
  li.tabIndex = 0;
  li.setAttribute('aria-expanded', 'false');
  const toggle = () => {
    const open = !li.classList.contains('open');
    li.parentElement?.querySelectorAll('.my-card.open').forEach((x) => x !== li && (x.classList.remove('open'), x.setAttribute('aria-expanded', 'false')));
    li.classList.toggle('open', open);
    li.setAttribute('aria-expanded', open);
  };
  li.addEventListener('click', (e) => !e.target.closest('.row-action') && toggle());
  li.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && e.target === li && (e.preventDefault(), toggle()));

  const btn = li.querySelector('.row-action');
  if (c.hidden) {
    btn.textContent = 'Show';
    btn.onclick = () => PerkCards.setHidden(c.key, false);
  } else if (c.source === 'manual') {
    btn.textContent = 'Remove';
    btn.onclick = async () => {
      const removed = await PerkCards.removeManual(c.id);
      if (removed) showUndo(`Removed ${c.product}.`, () => PerkCards.restoreManual(removed));
    };
  } else {
    btn.textContent = 'Hide';
    btn.title = 'Stops listing this card. It still gets offers.';
    btn.onclick = () => {
      PerkCards.setHidden(c.key, true);
      showUndo(`Hid ${c.product}. It still gets offers.`, () => PerkCards.setHidden(c.key, false));
    };
  }
  btn.setAttribute('aria-label', `${btn.textContent} ${c.product}${c.ending ? ` ending ${c.ending}` : ''}`);
  return li;
}

function showUndo(text, undo) {
  clearTimeout(undoTimer);
  $('undoText').textContent = text;
  $('undoBar').hidden = false;
  $('undoBtn').onclick = async () => {
    $('undoBar').hidden = true;
    await undo();
  };
  // 10 seconds, and never while the mouse is on it or Undo has keyboard focus.
  const bar = $('undoBar');
  const later = () => {
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => (bar.matches(':hover') || bar.contains(document.activeElement) ? later() : (bar.hidden = true)), 10000);
  };
  bar.onmouseenter = bar.onfocusin = () => clearTimeout(undoTimer);
  bar.onmouseleave = bar.onfocusout = later;
  later();
}

$('toggleHidden').onclick = () => {
  showHidden = !showHidden;
  renderMyCards();
};

// "Add a card" form
$('mcBank').replaceChildren(
  Object.assign(document.createElement('option'), { value: '', textContent: 'Choose a bank' }),
  ...PerkCards.BANKS.map((b) => Object.assign(document.createElement('option'), { value: b.id, textContent: b.name }))
);
$('mcBank').onchange = () => ($('mcOtherWrap').hidden = $('mcBank').value !== 'other');
$('mcEnding').oninput = () => ($('mcEnding').value = $('mcEnding').value.replace(/\D/g, '').slice(0, 5));

function openCardForm(open) {
  $('addCardForm').hidden = !open;
  $('addCardBtn').setAttribute('aria-expanded', open);
  $('mcError').hidden = true;
  if (open) $('mcBank').focus();
  else $('addCardForm').reset(), ($('mcOtherWrap').hidden = true);
}
$('addCardBtn').onclick = () => openCardForm($('addCardForm').hidden);
$('mcCancel').onclick = () => openCardForm(false);
$('addCardForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await PerkCards.addManual({
    bank: $('mcBank').value,
    bankName: $('mcOther').value,
    product: $('mcName').value,
    ending: $('mcEnding').value,
  });
  if (!r.ok) {
    $('mcError').textContent = r.error;
    $('mcError').hidden = false;
    return;
  }
  openCardForm(false);
  $('addCardBtn').focus();
};

// Live updates while a bank tab is working.
chrome.storage.onChanged.addListener((changes) => {
  const st = changes[PerkStore.key.status(viewing)];
  if (st) showStatus(st.newValue);
  else if (!$('connect').hidden && Object.keys(changes).some((k) => /^(status|lock|run):/.test(k))) renderBankTiles();
  if (Object.keys(changes).some((k) => k.startsWith('health:'))) {
    showHealthDot();
    showFastLast();
  }
  const offersOrCards = PerkStore.changedOffers(changes) || PerkStore.changedCards(changes);
  if (offersOrCards || changes.usedOffers) renderList();
  if (offersOrCards || changes.siteTeach || changes.bankSites || changes.siteBoxOff || changes.usedOffers) renderSite();
  if (offersOrCards || changes.cardsCache || changes.manualCards || changes.cardSettings) {
    if (!$('panelCards').hidden) renderMyCards();
    if (!$('connect').hidden) renderBankTiles();
  }
});

(async () => {
  await PerkStore.ready();
  $('readOnlyNote').hidden = !PerkStore.readOnly; // saving is off: say so, or runs would look fine and save nothing
  await loadPrefs();
  await checkTab();
  const status = viewing ? await PerkStore.getStatus(viewing) : null;
  // A "running" status left over from a run whose tab was closed or refreshed mid-way.
  // Recent: say what to do. Older than 6 hours: not worth showing.
  if (status?.state === 'running' && !running) {
    const name = PerkBanks[status.bank]?.name || 'PerkIt';
    if (Date.now() - (status.at || 0) > 6 * 3600 * 1000) status.text = '';
    else {
      status.state = 'stopped';
      status.text = `Your last ${name} run stopped before it finished. Press Add offers to continue; offers already added are skipped.`;
    }
  }
  // This bank's last message (each bank keeps its own), on its own page, while it's recent.
  if (running || status?.state === 'waiting' || (ready && fresh(status))) showStatus(status);
  await renderList();
  await renderSite();
  setTab('add');
  renderBankTiles();
  showHealthDot();
  if (ready && !running) loadCards();
})();

$('back').onclick = () => showBankList();
