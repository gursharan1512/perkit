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
    expires: /^expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i,
    addedCount: /Added to Card \((\d+)\)/,
    addError: /error|try again|unable to|went wrong|couldn.t/i, // an add that failed
    signIn: /log ?in/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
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
  function rowOf(link) {
    let r = link;
    while (r.parentElement && r.parentElement.querySelectorAll(SELECTORS.detailsLink).length === 1) r = r.parentElement;
    return r;
  }

  const rows = () =>
    [...document.querySelectorAll(SELECTORS.detailsLink)].filter((l) => !l.closest(SELECTORS.addedStrip)).map(rowOf);

  const lines = (el) =>
    el.innerText
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !TEXT.noise.test(s));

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

  function readOffer(row) {
    const ls = lines(row);
    const merchant = ls[0] || '';
    const expLine = ls.find((l) => TEXT.expires.test(l));
    const deal = ls.find((l, i) => i > 0 && l !== expLine) || '';
    const expiry = parseExpiry(expLine);
    return {
      bankOfferId: makeId(merchant, expiry),
      merchant,
      deal,
      status: row.querySelector(SELECTORS.addButton) ? 'available' : 'added',
      expiry,
      terms: { ...PerkOffers.parseTerms({ description: deal }), text: deal, at: new Date().toISOString() },
      rawText: ls.join(' | ').slice(0, 300),
    };
  }

  const offerId = (row) => readOffer(row).bankOfferId;
  const canAdd = (row) => !!row.querySelector(SELECTORS.addButton);

  // Offers in the "Added to Card" strip: store and date only.
  function extraRecords() {
    if (!onEligible()) return [];
    return [...document.querySelectorAll(SELECTORS.addedTile)].map((tile) => {
      const ls = lines(tile);
      const expiry = parseExpiry(ls.find((l) => TEXT.expires.test(l)));
      return { bankOfferId: makeId(ls[0], expiry), merchant: ls[0] || '', status: 'added', expiry };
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
    return { complete: stable >= 3 && (count == null ? strip === 0 : strip === count) };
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
  async function step_enrolled(ctx, card, api) {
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
    steps: (run) => ['open', 'identify', 'add', 'scan', ...(run.details ? ['enrolled', 'readEnrolled'] : [])],
    step_open,
    step_enrolled,
    step_readEnrolled,
    loadAll,
    offerElements: () => (onEligible() ? rows() : []),
    offerId,
    readOffer,
    canAdd,
    addOne,
    extraRecords,
    noOffersNote: (card) => `No offers found on ${card.label}.`,
    cleanup: closeMenu,
  });
})();
