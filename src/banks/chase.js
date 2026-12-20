// PerkIt: Chase Offers adapter. Describes Chase's page; src/core/runner.js does the work.
// If Chase changes its page, the SELECTORS and TEXT blocks are what should need fixing.
//
// Chase is a single-page app: switching cards and opening offer details never
// reloads the page. Only Fast mode reloads it (after its adds, to see Chase's real list).

(() => {
  const SELECTORS = {
    tile: '[data-testid="commerce-tile"]', // one offer
    grid: '[data-testid="grid-items-container"]', // the "all offers" grid
    addButton: '[data-testid="commerce-tile-button"]', // "+" (not added yet)
    addedIcon: '[data-testid="commerce-tile-icon"]', // checkmark (added)
    cardPicker: '[data-testid="select-credit-card-account"]', // "Choose account" menu
    cardOption: '[role="option"]', // a card in that menu (only while it's open)
    signIn: 'iframe#logonbox, input[type="password"]', // sign-in box (the address can still say merchantOffers)
    walletItem: '[data-testid="added-offer-list-item-container"]', // Offers wallet row (added offers)
    detailLimits: '[data-testid="limitations"]',
    detailWhere: '[data-testid="offer-restriction-text-container"]',
    detailExpires: '[data-testid="offer-expiration-token-illustration"]',
    detailText: '[data-testid="offer-detail-text-and-disclaimer-link-container-id"]',
  };

  const TEXT = {
    added: /success added/i,
    addOffer: /add offer/i,
    daysLeft: /(\d+)\s*(?:d|days?)\s*left/i,
    expiringSoon: /expiring soon/i,
    deal: /cash back|%|\$\s?\d|points|miles/i,
    noise: /^(new|expiring soon|success|added|success added|add offer)$|\d+\s*(?:d|days?)\s*left/i,
    position: /^\s*\d+\s+of\s+(\d+)/i, // "12 of 161 ..." on grid tiles
    notEligible: /not eligible/i,
    signInTitle: /sign in/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- page state ----------

  const signedOut = () => !!document.querySelector(SELECTORS.signIn) || TEXT.signInTitle.test(document.title);
  const isOffersPage = () => location.hash.includes('merchantOffers') || !!document.querySelector(SELECTORS.tile);
  const route = () => (location.hash.match(/merchantOffers\/([^?/]+)/) || [])[1] || '';
  const accountIdFromUrl = () => new URLSearchParams(location.hash.split('?')[1] || '').get('accountId');

  async function goTo(name, isReady) {
    if (route() !== name) {
      location.hash = /merchantOffers\//.test(location.hash)
        ? location.hash.replace(/merchantOffers\/[^?]*/, `merchantOffers/${name}`)
        : `#/dashboard/merchantOffers/${name}`; // e.g. the account home page after signing in again
    }
    return waitFor(() => route() === name && isReady(), 15000);
  }

  // ---------- Chase's own offer data (from src/page/chase-listen.js) ----------
  // Adds exact dates, reward, min spend and cap. Only used for the card on screen
  // (each download says which card it's for), and only to fill in details.

  const pageData = new Map(); // account -> Map(offer id -> offer)
  const fullList = new Set(); // accounts whose latest download was the whole list
  document.addEventListener('perkit:chase-data', (e) => {
    try {
      if (typeof e.detail !== 'string' || e.detail.length > 2_000_000) return;
      const d = JSON.parse(e.detail);
      if (typeof d?.account !== 'string' || !/^\d{1,20}$/.test(d.account) || !Array.isArray(d.offers)) return;
      const offers = d.offers.slice(0, PerkChaseData.MAX_OFFERS).filter((o) => PerkChaseData.valid(o));
      // The whole list (as many offers as Chase says the card has): replaces what we had, so an
      // offer that left Chase's list leaves ours. A SHORT list (about 10, after each add) is merged.
      const whole = typeof d.total === 'number' && d.total > 0 && offers.length >= d.total;
      const known = whole ? new Map() : pageData.get(d.account) || new Map();
      for (const o of offers) known.set(o.id, o);
      pageData.set(d.account, known);
      if (whole) fullList.add(d.account);
      if (whole) rememberAccount(d.account);
    } catch {}
  });

  // Which Chase account id each of your cards has (card name -> id), saved on your computer when a
  // card's list is shown, so the new-offer reminder can ask Chase about your other cards.
  async function rememberAccount(account) {
    await sleep(300); // after this script has finished loading (currentCard is defined below)
    const ok = await waitFor(() => accountIdFromUrl() === account && !!currentCard(), 5000);
    const label = ok && currentCard();
    if (!label || accountIdFromUrl() !== account) return;
    const { accountIds = {} } = await chrome.storage.local.get('accountIds');
    const mine = accountIds.chase || {};
    if (mine[label] === account) return;
    const next = Object.fromEntries([...Object.entries(mine).filter(([l, a]) => l !== label && a !== account), [label, account]].slice(-20));
    await chrome.storage.local.set({ accountIds: { ...accountIds, chase: next } });
  }
  document.dispatchEvent(new CustomEvent('perkit:chase-data-request')); // anything seen before PerkIt started

  const dataFor = (id) => {
    const account = accountIdFromUrl();
    return (account && pageData.get(account)?.get(id)) || null;
  };

  // ---------- offer tiles ----------

  const label = (tile) => tile.getAttribute('aria-label') || '';
  // Carousels repeat some offers; the id after "carousel_N_" is the real one.
  const offerId = (tile) => (tile.id || '').replace(/^carousel_\d+_/, '') || label(tile).replace(TEXT.position, '').trim();

  // Every offer once, preferring the copy in the main grid.
  function allTiles() {
    const grid = document.querySelector(SELECTORS.grid);
    const gridTiles = grid ? [...grid.querySelectorAll(SELECTORS.tile)] : [];
    const seen = new Set();
    return [...gridTiles, ...document.querySelectorAll(SELECTORS.tile)].filter((t) => {
      const id = offerId(t);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  // How many offers Chase says the card has ("12 of 161" -> 161).
  function expectedTotal() {
    const grid = document.querySelector(SELECTORS.grid);
    if (!grid) return null;
    let max = null;
    for (const t of grid.querySelectorAll(SELECTORS.tile)) {
      const m = label(t).match(TEXT.position);
      if (m) max = Math.max(max || 0, parseInt(m[1], 10));
    }
    return max;
  }

  const findTile = (id) => allTiles().find((t) => offerId(t) === id);
  const isAdded = (tile) => !!tile.querySelector(SELECTORS.addedIcon) || TEXT.added.test(label(tile));
  const canAdd = (tile) =>
    !isAdded(tile) && (!!tile.querySelector(SELECTORS.addButton) || TEXT.addOffer.test(label(tile)));

  function readOffer(tile) {
    const rec = readOfferFromScreen(tile);
    const data = dataFor(rec.bankOfferId);
    if (!data) return rec;
    const f = PerkChaseData.fields(data, PerkStore.ymd());
    // Chase's own store name beats reading it off the screen (a few tiles put the reward first,
    // e.g. "$100 cash back" / "SmileSet", which swapped store and reward).
    if (data.merchant && norm(data.merchant) !== norm(rec.merchant)) {
      if (norm(rec.deal) === norm(data.merchant)) rec.deal = rec.merchant;
      rec.merchant = data.merchant;
    }
    if (f.reward) rec.reward = f.reward;
    if (f.expiry) rec.expiry = f.expiry;
    if (f.site) rec.bankSite = f.site; // the store's website, for "Offers for this site"
    if (f.category) rec.bankCategory = f.category; // Chase's own category ("FOOD")
    rec.terms = f.terms;
    return rec;
  }

  function readOfferFromScreen(tile) {
    const texts = [...tile.querySelectorAll('span, p, div')]
      .filter((e) => e.children.length === 0)
      .map((e) => e.textContent.trim())
      .filter(Boolean);
    const clean = texts.filter((t) => !TEXT.noise.test(t));
    const dealIdx = clean.findIndex((t) => TEXT.deal.test(t));
    const deal = dealIdx >= 0 ? clean[dealIdx] : '';
    let merchant = dealIdx > 0 ? clean[dealIdx - 1] : clean.find((t) => t !== deal) || '';
    if (!merchant) merchant = label(tile).replace(TEXT.position, '').split(/\s+\d|\s+\$/)[0].trim();
    const all = texts.join(' ') + ' ' + label(tile);
    const days = all.match(TEXT.daysLeft);
    return {
      bankOfferId: offerId(tile),
      merchant,
      deal,
      status: isAdded(tile) ? 'added' : 'available',
      expiry: days
        ? { date: PerkStore.daysFromToday(parseInt(days[1], 10)), source: 'daysLeft', raw: days[0], seenAt: PerkStore.ymd() }
        : null,
      expiringSoon: TEXT.expiringSoon.test(all),
      rawText: label(tile).replace(TEXT.position, '').trim().slice(0, 300),
    };
  }

  // The card's whole offer list from Chase's own data, without scrolling the page: only when Chase
  // sent the whole list for the card on screen and it has every offer the page counts ("1 of 161").
  // Otherwise null, and the runner scrolls and reads the page as before.
  const dealText = (o) => {
    const n = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
    if (!(o.amount > 0)) return null;
    return o.type === 'PERCENTAGE' ? `${n(o.amount)}% cash back` : o.type === 'DOLLAR' ? `$${n(o.amount)} cash back` : null;
  };
  // Why listFromData last gave up (a short code for the health log, src/log.js).
  let lastMiss = null;
  const miss = (why) => ((lastMiss = why), null);

  async function listFromData(ctx, card, api) {
    lastMiss = null;
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    await api.checkpoint(ctx, card);
    const account = accountIdFromUrl();
    const list = account && fullList.has(account) ? pageData.get(account) : null;
    const expected = expectedTotal();
    if (!list) return miss(!account ? 'noAccount' : 'noData');
    if (!expected) return miss('noTotal'); // the page's "N offers" count wasn't found
    if (list.size < expected) return miss('short');
    const today = PerkStore.ymd();
    const records = [];
    for (const o of list.values()) {
      const status = { ACTIVATED: 'added', NEW: 'available', SERVED: 'available' }[o.status];
      if (!o.merchant || !status) return miss('status'); // not what we expect: read the page instead
      const f = PerkChaseData.fields(o, today);
      const deal = dealText(o);
      records.push({
        bankOfferId: o.id,
        merchant: o.merchant,
        ...(deal && { deal }),
        status,
        ...(f.reward && { reward: f.reward }),
        ...(f.expiry && { expiry: f.expiry }),
        ...(f.site && { bankSite: f.site }),
        ...(f.category && { bankCategory: f.category }),
        terms: f.terms,
      });
    }
    return records;
  }

  // Scroll until every offer is on the page. complete = we saw as many as Chase says.
  async function loadAll(ctx, card, api) {
    // Chase can take a while to draw the offers (or redraw them after a card switch).
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40 && stable < 3; i++) {
      await api.checkpoint(ctx, card);
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(800);
      const n = allTiles().length;
      const expected = expectedTotal();
      if (expected && n >= expected) break;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    window.scrollTo(0, 0);
    const expected = expectedTotal();
    return { complete: !!expected && allTiles().length >= expected };
  }

  // After an add, Chase may jump to that offer's details page ("offer-activated/<id>") and
  // moves added offers to the END of the list. So "did it work?" is checked several ways:
  // the details page for this offer opened, any copy of the tile shows added, or Chase's own
  // data (downloaded again after each add) says ACTIVATED. Then we go back to the list.
  async function addOne(tile, api) {
    const id = offerId(tile);
    const before = readOffer(tile);
    const wasActive = dataFor(id)?.status === 'ACTIVATED';
    const onItsPage = () => route() === 'offer-activated' && decodeURIComponent(location.hash).includes(`/offer-activated/${id}`);
    const addedNow = () =>
      onItsPage() ||
      (tile.isConnected && isAdded(tile)) ||
      allTiles().some((t) => offerId(t) === id && isAdded(t)) ||
      (!wasActive && dataFor(id)?.status === 'ACTIVATED');

    tile.click();
    let ok = await waitFor(addedNow, 12000);
    if (route() !== 'offer-hub') await backToList();
    if (!ok) ok = addedNow() || (await lookAtEnd(addedNow)); // it may have moved below what's drawn
    if (!ok) return null;
    const t = findTile(id);
    return { ...(t && t.isConnected ? readOffer(t) : before), status: 'added' };
  }

  // Back from an offer's details page to the offers list.
  async function backToList() {
    history.back();
    if (await waitFor(() => route() === 'offer-hub' && allTiles().length > 0, 8000)) return;
    await goTo('offer-hub', () => allTiles().length > 0);
  }

  // Scroll to the end of the list (where added offers go) and look again, then scroll back.
  async function lookAtEnd(check) {
    const y = window.scrollY;
    let ok = false;
    for (let i = 0; i < 4 && !ok; i++) {
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(900);
      ok = check();
    }
    window.scrollTo(0, y);
    return ok;
  }

  // ---------- the "Choose account" menu ----------

  // "Prime Visa (...4242)" -> "Prime Visa …4242"
  const cardLabel = (text) =>
    norm(text)
      .replace(/choose account/i, '')
      .replace(/\s*\(\s*\.{2,}\s*(\d+)\s*\)/, ' …$1')
      .trim();

  const currentCard = () => {
    const el = document.querySelector(SELECTORS.cardPicker);
    return el ? cardLabel(el.textContent) : null;
  };

  const menuOpen = () => document.querySelector(SELECTORS.cardPicker)?.getAttribute('aria-expanded') === 'true';
  const menuOptions = () => [...document.querySelectorAll(SELECTORS.cardOption)];

  async function openCardMenu() {
    const picker = document.querySelector(SELECTORS.cardPicker);
    if (!picker) return false;
    if (!menuOpen()) picker.click();
    return waitFor(() => menuOptions().length > 0, 4000);
  }

  async function closeCardMenu() {
    if (!menuOpen()) return;
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(300);
    if (menuOpen()) document.querySelector(SELECTORS.cardPicker)?.click();
    await sleep(300);
  }

  async function listCards() {
    if (route() !== 'offer-hub') await goTo('offer-hub', () => !!document.querySelector(SELECTORS.cardPicker));
    if (!document.querySelector(SELECTORS.cardPicker)) return [];
    if (!(await openCardMenu())) {
      const l = currentCard();
      return l ? [{ label: l, index: -1 }] : [];
    }
    const cards = menuOptions().map((o, index) => ({ label: cardLabel(o.textContent), index }));
    await closeCardMenu();
    return cards;
  }

  function onCard(card) {
    const shown = currentCard(); // null on pages without the menu (e.g. an offer's details)
    if (card.index >= 0 && shown && shown !== card.label) return false;
    if (card.accountId && accountIdFromUrl() && accountIdFromUrl() !== card.accountId) return false;
    return true;
  }

  // Notices when Chase redraws the offer tiles (so we know a card switch has finished).
  function watchTiles() {
    let changed = false;
    let lastAt = Date.now();
    const touches = (n) => n.nodeType === 1 && (n.matches?.(SELECTORS.tile) || n.querySelector?.(SELECTORS.tile));
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        const inTile = m.target.nodeType === 1 && m.target.closest?.(`${SELECTORS.tile}, ${SELECTORS.grid}`);
        if (inTile || [...m.addedNodes, ...m.removedNodes].some(touches)) {
          changed = true;
          lastAt = Date.now();
          return;
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'data-testid'] });
    return { changed: () => changed, quietFor: () => Date.now() - lastAt, stop: () => obs.disconnect() };
  }

  // ---------- steps ----------

  async function step_hub(ctx, card, api) {
    await goTo('offer-hub', () => allTiles().length > 0);
    await api.checkpoint(ctx);
  }

  // Switch to the card and wait until ITS offers have loaded (not the previous card's).
  async function step_select(ctx, card, api) {
    await api.checkpoint(ctx);
    if (card.index < 0) return true; // no menu: use whatever card is showing
    if (!(await openCardMenu())) return false;
    const options = menuOptions();
    const option =
      (options[card.index] && cardLabel(options[card.index].textContent) === card.label && options[card.index]) ||
      options.find((o) => cardLabel(o.textContent) === card.label);
    if (!option) {
      await closeCardMenu();
      return false;
    }
    if (option.getAttribute('aria-selected') === 'true') {
      await closeCardMenu();
      card.accountId = accountIdFromUrl();
      return true;
    }
    const oldAccount = accountIdFromUrl();
    const watcher = watchTiles();
    try {
      option.click();
      if (!(await waitFor(() => accountIdFromUrl() !== oldAccount && currentCard() === card.label, 15000))) return false;
      await waitFor(() => watcher.changed(), 15000);
      await waitFor(() => watcher.quietFor() > 2000 && allTiles().length > 0, 20000);
      card.accountId = accountIdFromUrl();
      return true;
    } finally {
      watcher.stop();
    }
  }

  // Offer details (min spend, cap, exact date). Only added offers have a details page we can
  // open without adding them, so they're read from the Offers wallet. Already-read ones are skipped.
  const walletItems = () => [...document.querySelectorAll(SELECTORS.walletItem)];
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rowMatches = (row, o) =>
    o.merchant &&
    o.deal &&
    norm(row).includes(norm(o.merchant)) &&
    new RegExp(`(^|\\s)${escapeRe(norm(o.deal))}(\\s|$)`).test(norm(row)); // "$5" must not match "$15"
  const sectionText = (sel) => {
    const el = document.querySelector(sel);
    return el ? norm((el.closest('div') || el).innerText) : '';
  };

  function readDetailsPage() {
    const expiresText = norm(document.querySelector(SELECTORS.detailExpires)?.parentElement?.parentElement?.innerText);
    const m = expiresText.match(/expires on\s+([A-Za-z]+ \d{1,2}, \d{4})/i);
    const d = m ? new Date(m[1]) : null;
    const text = norm(document.querySelector(SELECTORS.detailText)?.innerText);
    return {
      bankOfferId: decodeURIComponent((location.hash.split('offer-activated/')[1] || '').split('?')[0]),
      terms: {
        ...PerkOffers.parseTerms({ limitations: sectionText(SELECTORS.detailLimits), restriction: sectionText(SELECTORS.detailWhere), description: text }),
        text: text.slice(0, 1500),
      },
      expiry: d && !isNaN(d) ? { date: PerkStore.ymd(d), source: 'exact', raw: m[0], seenAt: PerkStore.ymd() } : null,
    };
  }

  async function step_details(ctx, card, api, run) {
    if (!run.details) return;
    // Chase's own data already gave every added offer its details: no need to open each one.
    const added = allTiles().filter(isAdded);
    if (added.length && added.every((t) => dataFor(offerId(t)))) {
      run.detailsRead = added.length;
      return;
    }
    await api.report('running', `${ctx.prefix}Opening added offers to read details…`);
    if (!(await goTo('offer-wallet', () => walletItems().length > 0))) return; // nothing added
    const walletHash = location.hash;

    let last = -1;
    for (let i = 0; i < 20 && walletItems().length !== last; i++) {
      last = walletItems().length;
      window.scrollTo(0, document.body.scrollHeight);
      await api.pause(ctx, card, 800);
    }
    window.scrollTo(0, 0);

    const { offers } = await PerkStore.getAll();
    const mine = Object.values(offers).filter((o) => o.bank === 'chase' && o.cardId === card.id);
    const rowLabel = (el) => el.getAttribute('aria-label') || el.innerText || '';
    const needs = (row) => !mine.some((o) => o.terms?.at && rowMatches(row, o));
    const todo = walletItems().filter((el) => needs(rowLabel(el))).length;

    let read = 0;
    let fails = 0;
    for (let i = 0; i < walletItems().length; i++) {
      await api.checkpoint(ctx, card);
      const row = walletItems()[i];
      if (!row || !needs(rowLabel(row))) continue;
      const name = norm(rowLabel(row)).replace(TEXT.position, '').split(/\s+(?:Use |\$|\d)/)[0];
      await api.report('running', `${ctx.prefix}Reading details ${read + fails + 1} of ${todo}: ${name}`);

      row.scrollIntoView({ block: 'center' });
      await api.pause(ctx, card, 300 + Math.random() * 400);
      row.click(); // opens details of an offer that's already added
      const opened = await waitFor(() => route() === 'offer-activated' && !!document.querySelector(SELECTORS.detailExpires), 10000);
      if (opened) {
        await api.checkpoint(ctx, card);
        const det = readDetailsPage();
        (det.bankOfferId && (await api.saveDetails(card, det.bankOfferId, det))) ? read++ : fails++;
        history.back();
      } else fails++;

      if (!(await waitFor(() => location.hash === walletHash && walletItems().length > 0, 10000))) {
        await goTo('offer-wallet', () => walletItems().length > 0);
      }
      if (fails >= 3 && read === 0) {
        run.cardNote = `Couldn't read offer details on ${card.label}; Chase's details page may have changed.`;
        break;
      }
      await api.humanPause(ctx, card);
    }
    run.detailsRead = read;
    api.logDetails(read, fails); // health log: some offers' terms couldn't be read
  }

  // ---------- session time-out ----------
  // Chase warns ~1 minute before signing you out: "Your session is about to end … Stay signed in".
  // The box is a design-system element (<mds-dialog-modal>) with its buttons inside shadow DOM.
  function sessionStayButton() {
    const modal = [...document.querySelectorAll('mds-dialog-modal')].find(
      (m) => m.getClientRects().length && /inactive for a while|session is about to end/i.test(m.textContent || '')
    );
    if (!modal) return null;
    const find = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (/^mds-button$/i.test(el.tagName) && /stay signed in/i.test(el.getAttribute('text') || el.textContent || '')) {
          return el.shadowRoot?.querySelector('button') || el;
        }
        const inner = el.shadowRoot && find(el.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return find(modal.shadowRoot || modal) || find(modal);
  }

  // ---------- Fast mode (opt-in) ----------
  // Chase has no separate "add" request: its "+" button sends a "click" event to Chase, and that
  // adds the offer. src/page/chase-listen.js sends the same event, one offer at a time, 1.2-2.2 s
  // apart. Chase's answer says nothing, so the page then reloads and only offers Chase's own list
  // shows as added are counted (step_fastCheck). Anything not added is clicked by the add step.

  const FAST = 'perkit:chase-fast';

  // For the new-offer reminder (Fast mode on): your other cards' offers not added yet, from Chase's
  // own offers service, asked the same way the page asks for the card on screen (read-only, one
  // request per card). Only cards whose account id PerkIt has seen. [{label, ids}] or null.
  async function newOnCards(cards, api) {
    const { accountIds = {} } = await chrome.storage.local.get('accountIds');
    const known = accountIds.chase || {};
    const shown = accountIdFromUrl();
    const want = cards.map((c) => ({ label: c.label, account: known[c.label] })).filter((c) => c.account && c.account !== shown);
    if (!want.length) return null;
    let ready = false;
    for (let i = 0; i < 10 && !ready; i++) {
      ready = (await api.pageCall(FAST, 'listReady', {}, 3000)).ok;
      if (!ready) await sleep(1000);
    }
    if (!ready) return null;
    const r = await api.pageCall(FAST, 'others', { accounts: want.map((c) => c.account) }, 30000);
    if (!r?.ok || !Array.isArray(r.cards)) {
      PerkLog.daily('chase', 'warn', 'reminder.others', `asking about other cards failed ${r?.status || r?.error || ''}`); // health log
      return null;
    }
    return want
      .map((c) => {
        const hit = r.cards.find((x) => x.account === c.account);
        // Prefixed by account: Chase offers are per card, so the same store on two cards counts twice.
        return hit && Array.isArray(hit.ids) ? { label: c.label, ids: hit.ids.map((id) => `${c.account}|${id}`) } : null;
      })
      .filter(Boolean);
  }

  // Self-check (dry run): would Fast mode work on the card shown? Checks every offer up to the add
  // request, sends nothing. Only if the page script says it knows "dry" (else it might really send).
  async function fastDry(api) {
    const account = accountIdFromUrl();
    if (!account) return { why: 'no account in address' };
    const r = await api.pageCall(FAST, 'ready', { account }, 5000);
    if (!r.canDry) return { why: 'page script without dry run' };
    const data = pageData.get(account) || new Map();
    const todo = [...data.values()].filter((o) => o.status && o.status !== 'ACTIVATED');
    const res = await api.dryEach(todo.map((o) => o.id), (offerId) => api.pageCall(FAST, 'add', { account, offerId, dry: true }));
    const notInData = allTiles().filter((t) => canAdd(t) && !data.get(offerId(t))).length; // these get clicked
    return { ready: r.ok, ...res, ...(notInData && { onScreenNotInData: notInData }) };
  }

  async function step_fastAdd(ctx, card, api, run) {
    if (run.mode !== 'add' || !run.fast || run.fastOff === card.label) return;
    const account = accountIdFromUrl();
    if (!account || !(await api.pageCall(FAST, 'ready', { account }, 5000)).ok) {
      run.fastOff = card.label; // no tokens yet, or Chase's page changed: click instead
      await api.fastNote(ctx, !account ? 'no account in address' : 'page not ready');
      return;
    }
    const data = pageData.get(account) || new Map();
    const todo = [...data.values()].filter((o) => o.status && o.status !== 'ACTIVATED');
    // Why an offer on screen is left for clicking (counts only, saved in fastLast to help fix Fast mode).
    const skip = {};
    const skipped = (why) => (skip[why] = (skip[why] || 0) + 1);
    for (const t of allTiles()) {
      if (!canAdd(t)) continue;
      const o = data.get(offerId(t));
      if (!o) skipped('not in data');
      else if (!o.status) skipped('no status');
      else if (o.status === 'ACTIVATED') skipped('data says added');
    }
    const budget = run.budget ?? Infinity;
    const total = Math.min(todo.length, budget);
    // Saved as it goes, so offers sent before a sign-out are still checked afterwards.
    if (run.fastSent?.card !== card.label) run.fastSent = { card: card.label, account, ids: [], skip };
    const sent = run.fastSent.ids;
    let failsInRow = 0;
    for (const o of todo) {
      if (sent.length >= budget) break;
      await api.checkpoint(ctx, card);
      await api.report('running', `${ctx.prefix}Fast mode: adding ${sent.length + 1} of ${total}: ${o.merchant || 'offer'}`);
      const r = await api.pageCall(FAST, 'add', { account, offerId: o.id });
      if (r.ok) {
        failsInRow = 0;
        sent.push(o.id);
        await PerkStore.setRun(run);
      } else if (r.missing) {
        skipped(String(r.reason || 'no tokens').slice(0, 20));
      } else if (++failsInRow >= 3) {
        run.fastOff = card.label;
        await api.fastNote(ctx, `3 adds failed ${r.status || r.error || ''}`);
        break;
      }
      if (!r.missing) await api.pause(ctx, card, 1200 + Math.random() * 1000);
    }
    run.fastSent.skip = skip;
    if (!sent.length) {
      run.fastSent = undefined;
      if (run.fastOff !== card.label) await api.fastNote(ctx, `ok 0${skipText(skip)}`); // keep a failure note
      return;
    }
    await api.report('running', `${ctx.prefix}Checking which offers Chase added…`);
    return 'reloadNext';
  }

  // After the reload: count (and save) only the offers Chase's fresh list shows as added.
  async function step_fastCheck(ctx, card, api, run) {
    const sent = run.fastSent;
    if (!sent || sent.card !== card.label) return;
    // Signed out on the reload (Chase does that): the run keeps fastSent and checks these after you sign in.
    await api.checkpoint(ctx, card);
    const list = () => pageData.get(sent.account);
    await waitFor(() => sent.ids.every((id) => list()?.has(id)), 20000);
    let ok = 0;
    const ids = [...sent.ids];
    for (const id of ids) {
      sent.ids = sent.ids.filter((x) => x !== id); // crossed off before it's counted (recordAdded saves the run): never counted twice
      const o = list()?.get(id);
      if (o?.status !== 'ACTIVATED') continue;
      const f = PerkChaseData.fields(o, PerkStore.ymd());
      const t = findTile(id);
      const base = t ? readOffer(t) : { bankOfferId: id, merchant: o.merchant || '', deal: '' };
      await api.recordAdded(card, { ...base, bankOfferId: id, merchant: o.merchant || base.merchant, status: 'added', ...(f.reward && { reward: f.reward }), ...(f.expiry && { expiry: f.expiry }), ...(f.site && { bankSite: f.site }), ...(f.category && { bankCategory: f.category }), terms: f.terms }, run);
      ok++;
    }
    run.fastSent = undefined;
    if (ok < ids.length) run.fastOff = card.label; // Chase didn't take some: the add step clicks them
    await api.fastNote(ctx, (ok < ids.length ? `Chase took ${ok} of ${ids.length}` : `ok ${ok}`) + skipText(sent.skip));
  }

  // { 'not in data': 1 } -> "; left 1 not in data"
  const skipText = (skip) => {
    const parts = Object.entries(skip || {}).map(([why, n]) => `${n} ${why}`);
    return parts.length ? `; left ${parts.join(', ')}` : '';
  };

  // ---------- register ----------

  PerkRunner.register({
    bank: 'chase',
    name: 'Chase',
    signedOut,
    isOffersPage,
    ready: () => waitFor(() => allTiles().length > 0 || signedOut(), 20000),
    currentCard,
    listCards,
    onCard,
    cardIdentity: (card) => ({ accountId: card.accountId || accountIdFromUrl() }),
    steps: () => ['hub', 'select', 'identify', 'fastAdd', 'fastCheck', 'add', 'scan', 'details', 'hub'],
    step_hub,
    step_fastAdd,
    step_fastCheck,
    step_select,
    step_details,
    loadAll,
    listFromData,
    fastDry,
    dataMiss: () => lastMiss,
    newOnCards,
    offerElements: allTiles,
    offerId,
    readOffer,
    canAdd,
    addOne,
    // From Chase's own list for the card shown (not added = not ACTIVATED).
    newOfferCount: () => {
      const list = pageData.get(accountIdFromUrl());
      return list ? [...list.values()].filter((o) => o.status && o.status !== 'ACTIVATED').length : null;
    },
    noOffersNote: (card) =>
      TEXT.notEligible.test(document.body.innerText) ? `${card.label} isn't eligible for Chase Offers.` : `Chase didn't show any offers for ${card.label}. If it should have some, refresh the Chase page and try again.`,
    sessionStayButton,
    cleanup: closeCardMenu,
  });
})();
