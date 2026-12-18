// PerkIt: Amex Offers adapter. Describes Amex's page; src/core/runner.js does the work.
// If Amex changes its page, the SELECTORS and TEXT blocks are what should need fixing.
//
// Unlike Chase, moving between Amex pages reloads the page. Steps that move
// return 'navigating', and the runner continues on the next page.
// Each card has its own address: /offers/eligible?opaqueAccountId=<token>.
//
// Amex usually lets an offer go on only ONE of your cards, so the card order the
// user sets in the popup decides which card gets shared offers first.

(() => {
  const ORIGIN = 'https://global.americanexpress.com';

  const SELECTORS = {
    addButton: '[data-testid="merchantOfferListAddButton"]', // "+" on an offer row
    detailsLink: '[data-testid="merchantOfferDetailsLink"]', // "View Details" (one per offer row)
    addedStrip: '[data-testid="scroll-container"]', // "Added to Card (N)" strip at the top
    addedTile: '[data-testid^="added-offer-tile-"]', // one offer in that strip
    cardMenu: '[data-testid="simple_switcher_combobox"]',
    cardOption: '[data-testid^="simple_switcher_product_option_"]', // cards only (not "Overview")
  };

  const TEXT = {
    noise: /^(new|terms apply|view details|learn more|scroll (left|right)|view all( offers)?)$/i,
    // Section headings a row can include when it's the only offer under one ("Recommended Offers")
    heading: /^(recommended offers|all offers|featured offers|offers for you|added to card( \(\d+\))?)$/i,
    expires: /^expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i,
    addedCount: /Added to Card \((\d+)\)/,
    addError: /error|try again|unable to|went wrong|couldn.t/i, // an add that failed
    signIn: /log ?in/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  // Amex sends store names as HTML (e.g. "Barnes &amp; Noble"): its text, as the page shows it.
  const plain = (html) => norm(new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent);
  const page = () => location.pathname.replace(/\/+$/, '');
  const onEligible = () => page() === '/offers' || page() === '/offers/eligible';
  const onEnrolled = () => page() === '/offers/enrolled';
  const tokenFromUrl = () => new URLSearchParams(location.search).get('opaqueAccountId');

  // ---------- page state ----------

  const signedOut = () =>
    /login/i.test(location.pathname) || !!document.querySelector('input[type="password"]') || TEXT.signIn.test(document.title);
  const isOffersPage = () => location.hostname === 'global.americanexpress.com' && page().startsWith('/offers');

  const addedCount = () => {
    const m = document.body.innerText.match(TEXT.addedCount);
    return m ? parseInt(m[1], 10) : null;
  };

  // ---------- offer rows ----------

  // The row around a "View Details" link: the biggest ancestor holding only that one link.
  // (Never so big that it takes in the card menu or the "Added to Card" strip: with only one
  // offer left, "one link" alone would climb to the whole page.)
  function rowOf(link) {
    let r = link;
    const tooBig = (el) => el === document.body || !!el.querySelector(`${SELECTORS.cardMenu}, ${SELECTORS.addedStrip}`);
    while (r.parentElement && !tooBig(r.parentElement) && r.parentElement.querySelectorAll(SELECTORS.detailsLink).length === 1) r = r.parentElement;
    return r;
  }

  const rows = () =>
    [...document.querySelectorAll(SELECTORS.detailsLink)].filter((l) => !l.closest(SELECTORS.addedStrip)).map(rowOf);

  const lines = (el) =>
    el.innerText
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !TEXT.noise.test(s) && !TEXT.heading.test(s));

  function parseExpiry(line) {
    const m = line && line.match(TEXT.expires);
    if (!m) return null;
    const year = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
    const d = new Date(year, parseInt(m[1], 10) - 1, parseInt(m[2], 10));
    return isNaN(d) ? null : { date: PerkStore.ymd(d), source: 'exact', raw: line, seenAt: PerkStore.ymd() };
  }

  // Amex shows no offer id on the page, so an offer is "store + expiry date".
  // (Rare: two offers from one store with the same date would be saved as one.)
  const makeId = (merchant, expiry) => `${PerkOffers.merchantKey(merchant)}|${expiry?.date || 'no-date'}`;

  // Store websites from Amex's own offer list (src/page/amex-listen.js), by store key.
  // Used for "Offers for this site"; an offer without one simply has no bankSite.
  const siteByStore = new Map();
  const catByStore = new Map(); // Amex's category ("DINING"), saved with the offer as bankCategory
  const okCat = (c) => typeof c === 'string' && /^[A-Za-z &/-]{2,40}$/.test(c);
  document.addEventListener('perkit:amex-sites', (e) => {
    try {
      if (typeof e.detail !== 'string' || e.detail.length > 1_000_000) return;
      for (const x of JSON.parse(e.detail).slice(0, 3000)) {
        if (typeof x?.title !== 'string') continue;
        const key = PerkOffers.merchantKey(plain(x.title));
        if (okCat(x.cat)) catByStore.set(key, x.cat);
        // "nike.com" (Amex's own link) or "?a.com b.com" (addresses named in the offer's text, only candidates)
        if (typeof x.site !== 'string' || !/^(?:[a-z0-9.-]{3,100}|\?[a-z0-9. -]{3,500})$/.test(x.site)) continue;
        siteByStore.set(key, x.site);
      }
      saveSites();
    } catch {}
  });
  // Also kept on their own (not inside the offers), so offers saved earlier get their website too,
  // e.g. the "View All" added-offers list, where PerkIt saves no offers. Only Amex tabs write this.
  async function saveSites() {
    try {
      const { bankSites = {} } = await chrome.storage.local.get('bankSites');
      const mine = { ...(bankSites.amex || {}) };
      let changed = false;
      for (const [k, s] of siteByStore) {
        if (mine[k] !== s) {
          delete mine[k]; // re-add at the end: newest last
          mine[k] = s;
          changed = true;
        }
      }
      if (!changed) return;
      const keys = Object.keys(mine);
      for (const k of keys.slice(0, Math.max(0, keys.length - 3000))) delete mine[k];
      await chrome.storage.local.set({ bankSites: { ...bankSites, amex: mine } });
    } catch {}
  }
  document.dispatchEvent(new CustomEvent('perkit:amex-sites-request')); // anything seen before PerkIt started
  const withSite = (rec) => {
    const key = PerkOffers.merchantKey(rec.merchant);
    const site = siteByStore.get(key);
    const cat = catByStore.get(key);
    return {
      ...rec,
      ...(site && !site.startsWith('?') && { bankSite: site }),
      ...(cat && { bankCategory: cat }),
    };
  };

  function readOffer(row) {
    const ls = lines(row);
    const merchant = ls[0] || '';
    const expLine = ls.find((l) => TEXT.expires.test(l));
    const deal = ls.find((l, i) => i > 0 && l !== expLine) || '';
    const expiry = parseExpiry(expLine);
    return withSite({
      bankOfferId: makeId(merchant, expiry),
      merchant,
      deal,
      status: row.querySelector(SELECTORS.addButton) ? 'available' : 'added',
      expiry,
      terms: { ...PerkOffers.parseTerms({ description: deal }), text: deal, at: new Date().toISOString() },
      rawText: ls.join(' | ').slice(0, 300),
    });
  }

  const offerId = (row) => readOffer(row).bankOfferId;
  const canAdd = (row) => !!row.querySelector(SELECTORS.addButton);

  // Offers in the "Added to Card" strip: store and date only.
  function extraRecords() {
    if (!onEligible()) return [];
    return [...document.querySelectorAll(SELECTORS.addedTile)].map((tile) => {
      const ls = lines(tile);
      const expiry = parseExpiry(ls.find((l) => TEXT.expires.test(l)));
      return withSite({ bankOfferId: makeId(ls[0], expiry), merchant: ls[0] || '', status: 'added', expiry });
    });
  }

  async function loadAll(ctx, card, api) {
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40 && stable < 3; i++) {
      await api.checkpoint(ctx, card);
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(800);
      const n = rows().length;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    window.scrollTo(0, 0);
    // Complete only if the "Added to Card" strip shows every added offer too.
    const strip = document.querySelectorAll(SELECTORS.addedTile).length;
    const count = addedCount();
    // loaded = the list stopped growing (every offer drawn), even if that can't be proven complete.
    return { complete: stable >= 3 && (count == null ? strip === 0 : strip === count), loaded: stable >= 3 };
  }

  // If Amex shows a "success" pop-up after adding, close it so it isn't mistaken for a problem.
  async function closeSuccessPopup() {
    const d = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].find(
      (x) => x.innerText.trim() && /added|enrolled|success/i.test(x.innerText) && x.getClientRects().length
    );
    // Whole label only: "ok" must not match "Book now" or "Look at offers".
    const close =
      d && [...d.querySelectorAll('button')].find((b) => /^(close|ok|got it|done)$/i.test((b.getAttribute('aria-label') || b.textContent).trim()));
    if (close) {
      close.click();
      await sleep(500);
    }
  }

  async function addOne(row) {
    const rec = readOffer(row);
    const btn = row.querySelector(SELECTORS.addButton);
    if (!btn) return null;
    // Proof of an add: the "Added to Card (N)" count goes up, or the store appears in that strip.
    // A + button or row that just disappears is NOT proof (Amex also redraws the list, or shows an error).
    const inStrip = () =>
      [...document.querySelectorAll(SELECTORS.addedTile)].some((t) => norm(lines(t)[0]) === norm(rec.merchant));
    const before = addedCount() ?? 0;
    const wasInStrip = inStrip(); // same store already added (another offer): only the count can prove it
    const proof = () => (addedCount() ?? 0) > before || (!wasInStrip && inStrip());
    btn.click();
    let ok = await waitFor(() => proof() || !btn.isConnected || !row.isConnected, 10000);
    if (ok && !proof()) {
      // The button went away without proof yet. Give Amex a moment, then look for the offer again:
      // back with a + button (list was redrawn) or showing an error = not added.
      await sleep(1500);
      const again = rows().find((r) => r !== row && norm(readOffer(r).merchant) === norm(rec.merchant) && readOffer(r).bankOfferId === rec.bankOfferId);
      const same = row.isConnected ? row : again;
      if (!proof() && same && (same.querySelector(SELECTORS.addButton) || TEXT.addError.test(same.innerText))) ok = false;
    }
    await closeSuccessPopup();
    return ok ? { ...rec, status: 'added' } : null;
  }

  // ---------- cards ----------

  // "Platinum Card® ••••99999" / "Platinum Card® ending in 99999." -> "Platinum Card® …99999"
  const cardLabel = (text) =>
    norm(text)
      .replace(/\s*•+\s*(\d+)\s*$/, ' …$1')
      .replace(/\s*ending in\s*(\d+)\.?\s*$/i, ' …$1')
      .trim();

  const currentCard = () => {
    const el = document.querySelector(SELECTORS.cardMenu);
    return el ? cardLabel(el.innerText) : null;
  };

  async function listCards() {
    const menu = document.querySelector(SELECTORS.cardMenu);
    if (!menu) {
      const l = currentCard();
      return l ? [{ label: l, index: -1, token: tokenFromUrl() }] : [];
    }
    if (menu.getAttribute('aria-expanded') !== 'true') menu.click();
    await waitFor(() => document.querySelectorAll(SELECTORS.cardOption).length > 0, 4000);
    const cards = [...document.querySelectorAll(SELECTORS.cardOption)].map((o, index) => ({
      label: cardLabel(o.getAttribute('aria-label') || o.innerText),
      index,
      token: (o.id || '').replace(/^combo-/, '') || null,
    }));
    await closeMenu();
    return cards;
  }

  async function closeMenu() {
    const menu = document.querySelector(SELECTORS.cardMenu);
    if (menu?.getAttribute('aria-expanded') !== 'true') return;
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    if (menu.getAttribute('aria-expanded') === 'true') menu.click();
  }

  function onCard(card) {
    const shown = currentCard();
    if (card.index >= 0 && shown && shown !== card.label) return false;
    const urlToken = tokenFromUrl();
    if (card.token && urlToken && urlToken !== card.token) return false;
    return true;
  }

  const ready = () =>
    waitFor(() => signedOut() || rows().length > 0 || addedCount() != null, 20000).then(() => sleep(1500));

  const urlFor = (path, card) => `${ORIGIN}${path}${card.token ? `?opaqueAccountId=${encodeURIComponent(card.token)}` : ''}`;

  // ---------- steps ----------

  // Open this card's offers page (a page load), unless we're already there.
  async function step_open(ctx, card, api) {
    if (!signedOut() && !isOffersPage()) {
      // e.g. the account home page Amex shows after signing in again
      location.href = urlFor('/offers/eligible', card);
      return 'navigating';
    }
    await api.checkpoint(ctx);
    const here = onEligible() && (!card.token || tokenFromUrl() === card.token || (!tokenFromUrl() && currentCard() === card.label));
    if (here) {
      await ready();
      return true;
    }
    await api.report('running', `${ctx.prefix}Opening this card's offers…`);
    location.href = urlFor('/offers/eligible', card);
    return 'navigating';
  }

  // Added offers with their full wording (the strip on the main page only has store + date).
  async function step_enrolled(ctx, card, api, run) {
    if (run?.listedFromData === card.label && !run.clickedHere) return; // terms came with Amex's list: no page to read
    await api.report('running', `${ctx.prefix}Opening added offers to read their terms…`);
    location.href = urlFor('/offers/enrolled', card);
    return 'navigating';
  }

  async function step_readEnrolled(ctx, card, api, run) {
    await ready();
    await api.checkpoint(ctx, card);
    if (!onEnrolled()) return;
    await loadAll(ctx, card, api);
    const list = rows().map((r) => ({ ...readOffer(r), status: 'added' }));
    await api.saveRecords(card, list);
    run.detailsRead = list.length;
  }

  // ---------- Fast mode (opt-in) ----------
  // src/page/amex-listen.js sends Amex the same "add" request its "+" button sends, one offer at
  // a time, 1.2-2.2 s apart. Amex answers each one with "SUCCESS" and the offer's details, so only
  // confirmed adds are counted. Then the page reloads, and the normal steps click anything left
  // and save Amex's real list. 3 failures in a row: back to clicking.

  const FAST = 'perkit:amex-fast';


  // Same id and fields as readOffer() gives for the same offer on the page.
  function fastRecord(o) {
    const merchant = plain(o.title);
    const deal = plain(o.short);
    const expiry = parseExpiry(norm(o.expires));
    const text = plain([o.short, o.long, o.terms].filter(Boolean).join(' ')).slice(0, 3000);
    return {
      bankOfferId: makeId(merchant, expiry),
      merchant,
      deal,
      status: 'added',
      expiry,
      terms: { ...PerkOffers.parseTerms({ description: text }), text, at: new Date().toISOString() },
      ...(typeof o.site === 'string' && /^[a-z0-9.-]{3,100}$/.test(o.site) && { bankSite: o.site }),
      ...(okCat(o.cat) && { bankCategory: o.cat }),
    };
  }

  // The card's whole list from Amex's offers service, without scrolling: every added offer (the
  // request the "Added to Card" View All page makes), when the offers-to-add request (Fast mode's)
  // says nothing is left. Read-only, and only with Fast mode on. Null if anything is off (a request
  // fails, offers are left to add, or the added list is shorter than Amex's "Added to Card (N)"):
  // then PerkIt scrolls the page.
  // Why listFromData last gave up (a short code for the health log, src/log.js).
  let lastMiss = null;
  const miss = (why) => ((lastMiss = why), null);

  async function listFromData(ctx, card, api, run) {
    lastMiss = null;
    if (run) delete run.listedFromData; // set again below only if this call gives the list
    if (!run?.fast) return miss('notFast');
    const token = card.token || tokenFromUrl();
    if (!token) return miss('noToken');
    const call = (cmd, timeout) => api.pageCall(FAST, cmd, { token }, timeout);
    let ready = false;
    for (let i = 0; i < 10 && !ready; i++) {
      await api.checkpoint(ctx, card);
      // Reading lists needs only the card's token (not the page's own first offers request).
      ready = (await api.pageCall(FAST, 'ready', { token, readOnly: true }, 3000)).ok;
      if (!ready) await sleep(1000);
    }
    if (!ready) return miss('notReady');
    const toAdd = await call('list');
    const added = await call('added');
    if (!toAdd?.ok || !Array.isArray(toAdd.offers) || !added?.ok || !Array.isArray(added.offers)) return miss('failed');
    if (added.total == null || added.offers.length < added.total) return miss('short');
    // The offers still to add come as one page with no total to check it against: only trust the
    // data when there's nothing left to add (the usual case after Fast mode); else read the page.
    if (toAdd.offers.length) return miss('toAdd');
    const records = added.offers.filter((o) => o.type === 'MERCHANT').map((o) => ({ ...fastRecord(o), status: 'added' }));
    if (records.some((r) => !r.merchant)) return miss('noName');
    run.listedFromData = card.label; // full terms included: "Read full terms" needn't open the added page
    return records;
  }

  // For the "new offers" reminder: offers not added yet on your other cards, from the same
  // read-only request Fast mode uses (one per card, a moment apart). Asked only while no run is
  // going and Fast mode is on. Each card's list is [{label, ids}]; a card that can't be read is left out.
  async function newOnCards(cards, api) {
    let ready = false;
    const token = cards.find((c) => typeof c.token === 'string')?.token;
    for (let i = 0; i < 10 && !ready; i++) {
      ready = (await api.pageCall(FAST, 'ready', { readOnly: true, token }, 3000)).ok;
      if (!ready) await sleep(1000);
    }
    if (!ready) return null;
    const out = [];
    for (const c of cards) {
      if (typeof c.token !== 'string') continue;
      const r = await api.pageCall(FAST, 'list', { token: c.token }, 10000);
      if (r?.ok && Array.isArray(r.offers)) out.push({ label: c.label, ids: r.offers.map((o) => fastRecord(o).bankOfferId) });
      else PerkLog.daily('amex', 'warn', 'reminder.others', `asking about another card failed ${r?.status || r?.error || ''}`); // health log
      await sleep(400 + Math.random() * 400);
    }
    return out;
  }

  // Self-check (dry run): would Fast mode work on the card shown? Checks every offer up to the add
  // request, sends nothing. Only if the page script says it knows "dry" (else it might really send).
  async function fastDry(api, card) {
    const token = card?.token || tokenFromUrl(); // as the run does
    if (!token) return { why: 'no card token' };
    const call = (cmd, payload = {}, t) => api.pageCall(FAST, cmd, { token, ...payload }, t);
    const r = await call('ready', {}, 3000);
    if (!r.canDry) return { why: 'page script without dry run' };
    const list = await call('list');
    if (!list?.ok || !Array.isArray(list.offers)) return { ready: r.ok, why: `list failed ${list?.status || list?.error || ''}` };
    return { ready: r.ok, ...(await api.dryEach(list.offers.map((o) => o.id), (offerId) => call('enroll', { offerId, dry: true }))) };
  }

  async function step_fastAdd(ctx, card, api, run) {
    if (run.mode !== 'add' || !run.fast || run.fastOff === card.label) return;
    const token = card.token || tokenFromUrl();
    const call = (cmd, payload = {}, timeout) => api.pageCall(FAST, cmd, { token, ...payload }, timeout);

    // The page script is ready once Amex's page has talked to its offers service.
    let ready = false;
    for (let i = 0; i < 10 && !ready; i++) {
      ready = (await call('ready', {}, 3000)).ok;
      if (!ready) await sleep(1000);
    }
    const list = ready ? await call('list') : null;
    if (!list?.ok || !Array.isArray(list.offers)) {
      run.fastOff = card.label; // Amex's page changed or isn't ready: click instead
      await api.fastNote(ctx, !token ? 'no card token' : !ready ? 'page not ready' : `list failed ${list?.status || ''}`);
      return;
    }

    // Offers already tried on this card (a refresh mid-way starts the step again).
    if (run.fastTried?.card !== card.label) run.fastTried = { card: card.label, ids: [] };
    const tried = run.fastTried.ids;
    const todo = list.offers.filter((o) => typeof o?.id === 'string' && !tried.includes(o.id));
    const budget = run.budget ?? Infinity;
    const total = Math.min(todo.length, budget);
    let added = 0;
    let failsInRow = 0;
    for (const o of todo) {
      if (added >= budget) break;
      // No time-out warning on Amex: refresh the page every few minutes, then carry on.
      if (api.dueForRefresh()) return 'reloadAgain';
      await api.checkpoint(ctx, card);
      await api.report('running', `${ctx.prefix}Fast mode: adding ${added + 1} of ${total}: ${plain(o.title) || 'offer'}`);
      tried.push(o.id);
      const r = await call('enroll', { offerId: o.id });
      if (r.ok) {
        failsInRow = 0;
        added++;
        await api.recordAdded(card, fastRecord(r.offer?.id === o.id ? r.offer : o), run);
      } else if (++failsInRow >= 3) {
        run.fastOff = card.label; // something's off: the normal add step clicks the rest
        await api.fastNote(ctx, `3 adds failed ${r.status || r.error || ''}`);
        break;
      }
      await api.pause(ctx, card, 1200 + Math.random() * 1000);
    }
    if (run.fastOff !== card.label) await api.fastNote(ctx, `ok ${added} of ${todo.length}`);
    // Amex's page doesn't show these adds until it reloads; then the add step clicks anything
    // left over and the scan saves Amex's real list.
    if (added) return 'reloadNext';
  }

  // ---------- register ----------

  PerkRunner.register({
    bank: 'amex',
    name: 'Amex',
    signedOut,
    isOffersPage,
    ready,
    currentCard,
    listCards,
    onCard,
    cardIdentity: (card) => ({ accountId: card.token || tokenFromUrl() }),
    steps: (run) => ['open', 'identify', 'fastAdd', 'add', 'scan', ...(run.details ? ['enrolled', 'readEnrolled'] : [])],
    step_open,
    step_fastAdd,
    step_enrolled,
    step_readEnrolled,
    loadAll,
    listFromData,
    fastDry,
    dataMiss: () => lastMiss,
    newOnCards,
    offerElements: () => (onEligible() ? rows() : []),
    offerId,
    readOffer,
    canAdd,
    addOne,
    extraRecords,
    noOffersNote: (card) => `No offers found on ${card.label}.`,
    // Amex signs you out after 5 minutes without your mouse/keyboard, with no warning to answer.
    refreshEveryMs: 4 * 60 * 1000,
    cleanup: closeMenu,
  });
})();
