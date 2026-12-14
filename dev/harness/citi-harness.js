
window.PerkStore = { ymd: (d = new Date()) => d.toISOString().slice(0,10), daysFromToday: (n) => { const d = new Date(); d.setDate(d.getDate()+n); return d.toISOString().slice(0,10); } };
window.PerkRunner = { api: { sleep: (ms) => new Promise(r => setTimeout(r, ms)), waitFor: async (f, t = 10000) => { const e = Date.now() + t; while (Date.now() < e) { if (f()) return true; await new Promise(r => setTimeout(r, 250)); } return !!f(); } }, register(a) { window.__citi = a; } };
// PerkIt: Citi Merchant Offers adapter. Describes Citi's page; src/core/runner.js does the work.
// If Citi changes its page, the SELECTORS and TEXT blocks are what should need fixing.
//
// Citi's offers page (online.citi.com/US/nga/products-offers/merchantoffers) is one page:
// offers sit in category rows (Featured, Travel, Dining, Shopping...) and load as you scroll.
// The same offer can appear in two rows, so offers are told apart by the id in their button.
// Citi shows only "N days left", so expiry dates are estimates (like Chase's list).

(() => {
  const OFFERS_URL = 'https://online.citi.com/US/nga/products-offers/merchantoffers';

  const SELECTORS = {
    tile: 'app-shared-offer-tile', // one offer
    enrollButton: 'button[aria-label^="Enroll in Offer for"]', // "+" (not enrolled yet)
    enrolledMark: '[aria-label^="Enrolled in "]', // check mark (enrolled)
    cardPicker: '#card-selector-cds-dropdown', // "Citi Custom Cash® Card - 1234"
    cardOption: '[role="option"]', // a card in that menu (only while it's open)
  };

  const TEXT = {
    // Ids look like "<offer id>-<Category>-oneclick" (button) or "<offer id>-<Category>-offer-title".
    id: /^(.+?)-([A-Za-z]+)-(oneclick|offer-title)$/,
    deal: /back|%|\$\s?\d|points|miles/i,
    daysLeft: /(\d+)\s*d(?:ays?)?\s*left/i,
    expiringSoon: /expiring soon/i,
    noise: /^(new|expiring soon|offer for .*|for .*|\d+\s*d(?:ays?)?\s*left)$/i,
    signIn: /sign on|log ?in/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- page state ----------

  const signedOut = () =>
    /login|signon/i.test(location.pathname) || !!document.querySelector('input[type="password"]') || TEXT.signIn.test(document.title);
  const isOffersPage = () => /\/products-offers\/merchantoffers/i.test(location.pathname);

  // ---------- offer tiles ----------

  // Citi draws some tiles twice (one copy hidden for other screen sizes): use the visible ones.
  const shown = (el) => el.getClientRects().length > 0;

  function offerId(tile) {
    for (const el of tile.querySelectorAll('[id]')) {
      const m = el.id.match(TEXT.id);
      if (m) return m[1];
    }
    return null;
  }

  // Every offer once (the first visible copy).
  function allTiles() {
    const seen = new Set();
    return [...document.querySelectorAll(SELECTORS.tile)].filter((t) => {
      if (!shown(t)) return false;
      const id = offerId(t);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  const isAdded = (tile) => !!tile.querySelector(SELECTORS.enrolledMark);
  const canAdd = (tile) => !isAdded(tile) && !!tile.querySelector(SELECTORS.enrollButton);
  const lines = (tile) => tile.innerText.split('\n').map((s) => s.trim()).filter(Boolean);

  function readOffer(tile) {
    const ls = lines(tile);
    const deal = ls.find((l) => TEXT.deal.test(l) && !TEXT.noise.test(l)) || '';
    const merchant =
      ls.find((l) => !TEXT.noise.test(l) && l !== deal) ||
      (tile.querySelector(SELECTORS.enrollButton)?.getAttribute('aria-label') || '').replace(/^Enroll in Offer for\s*/i, '');
    const all = ls.join(' ');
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
      rawText: norm(all).slice(0, 300),
    };
  }

  // Category headings say how many offers each row has, e.g. "Dining (62)".
  // Scroll until no new offers appear for a few rounds.
  async function loadAll(ctx, card, api) {
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 60 && stable < 3; i++) {
      await api.checkpoint(ctx, card);
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(900);
      const n = allTiles().length;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    window.scrollTo(0, 0);
    return { complete: stable >= 3 };
  }

  // If Citi shows a pop-up after enrolling, close it so it isn't mistaken for a problem.
  async function closeSuccessPopup() {
    const d = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].find(
      (x) => x.innerText.trim() && /enrolled|success|added/i.test(x.innerText) && x.getClientRects().length
    );
    const close = d && [...d.querySelectorAll('button')].find((b) => /close|ok|got it|done/i.test(b.getAttribute('aria-label') || b.textContent));
    if (close) {
      close.click();
      await sleep(500);
    }
  }

  // Not seen yet on a real enroll: checked several ways (this tile, any copy of it, the button gone).
  async function addOne(tile) {
    const id = offerId(tile);
    const before = readOffer(tile);
    const btn = tile.querySelector(SELECTORS.enrollButton);
    if (!btn) return null;
    const addedNow = () =>
      (tile.isConnected && isAdded(tile)) ||
      [...document.querySelectorAll(SELECTORS.tile)].some((t) => offerId(t) === id && isAdded(t));
    btn.click();
    const ok = await waitFor(addedNow, 12000);
    await closeSuccessPopup();
    if (!ok) return null;
    const t = allTiles().find((x) => offerId(x) === id);
    return { ...(t ? readOffer(t) : before), status: 'added' };
  }

  // ---------- cards ----------

  // "Citi Custom Cash® Card - 1234" -> "Citi Custom Cash® Card …1234"
  const cardLabel = (text) =>
    norm(text)
      .replace(/\s*[-–]\s*(\d{3,6})\s*$/, ' …$1')
      .trim();

  const currentCard = () => {
    const el = document.querySelector(SELECTORS.cardPicker);
    return el ? cardLabel(el.getAttribute('aria-label') || el.innerText) : null;
  };

  const picker = () => document.querySelector(SELECTORS.cardPicker);
  const menuOpen = () => picker()?.getAttribute('aria-expanded') === 'true';
  const menuOptions = () => {
    const list = document.getElementById(picker()?.getAttribute('aria-controls') || '');
    return [...(list || document).querySelectorAll(SELECTORS.cardOption)];
  };

  async function openCardMenu() {
    if (!picker()) return false;
    if (!menuOpen()) picker().click();
    return waitFor(() => menuOptions().length > 0, 4000);
  }

  async function closeCardMenu() {
    if (!menuOpen()) return;
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    if (menuOpen()) picker()?.click();
    await sleep(300);
  }

  async function listCards() {
    if (!picker()) return [];
    if (!(await openCardMenu())) {
      const l = currentCard();
      return l ? [{ label: l, index: -1 }] : [];
    }
    const cards = menuOptions().map((o, index) => ({ label: cardLabel(o.innerText), index }));
    await closeCardMenu();
    return cards;
  }

  function onCard(card) {
    const shownCard = currentCard();
    return !(card.index >= 0 && shownCard && shownCard !== card.label);
  }

  // ---------- steps ----------

  async function step_open(ctx, card, api) {
    if (!signedOut() && !isOffersPage()) {
      location.href = OFFERS_URL;
      return 'navigating';
    }
    await api.checkpoint(ctx);
    await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    return true;
  }

  // Switch to the card and wait until ITS offers have been drawn (not the previous card's).
  // Untested with more than one Citi card (the account we built this on has one).
  async function step_select(ctx, card, api) {
    await api.checkpoint(ctx);
    if (card.index < 0 || currentCard() === card.label) return true;
    if (!(await openCardMenu())) return false;
    const option = menuOptions().find((o) => cardLabel(o.innerText) === card.label);
    if (!option) {
      await closeCardMenu();
      return false;
    }
    const oldIds = new Set(allTiles().map(offerId));
    option.click();
    if (!(await waitFor(() => currentCard() === card.label, 15000))) return false;
    // New offers drawn = some tile ids changed, then nothing new for 2 seconds.
    await waitFor(() => allTiles().some((t) => !oldIds.has(offerId(t))), 15000);
    let last = -1;
    await waitFor(() => {
      const n = allTiles().length;
      const same = n === last;
      last = n;
      return same && n > 0;
    }, 15000);
    await sleep(2000);
    return true;
  }

  // ---------- register ----------

  PerkRunner.register({
    bank: 'citi',
    name: 'Citi',
    signedOut,
    isOffersPage,
    ready: () => waitFor(() => allTiles().length > 0 || signedOut(), 20000),
    currentCard,
    listCards,
    onCard,
    cardIdentity: () => ({ accountId: null }),
    steps: () => ['open', 'select', 'identify', 'add', 'scan'],
    step_open,
    step_select,
    loadAll,
    offerElements: allTiles,
    offerId,
    readOffer,
    canAdd,
    addOne,
    noOffersNote: (card) => `Citi didn't show any offers for ${card.label}. If it should have some, refresh the Citi page and try again.`,
    cleanup: closeCardMenu,
  });
})();
