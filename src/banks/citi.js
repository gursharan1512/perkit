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
    deal: /^\$?\s?\d[\d.,]*\s*%?\s*(back|cash back|points|miles|x points)\b/i, // "$5 Back", "2.5% Back" (not "currentbackyard.com")
    forStore: /^for\s+(.+)$/i, // the line "for <store>" under each offer
    daysLeft: /(\d+)\s*d(?:ays?)?\s*left/i,
    expiringSoon: /expiring soon/i,
    noise: /^(new|expiring soon|offer for .*|for .*|\d+\s*d(?:ays?)?\s*left)$/i,
    signIn: /sign on|log ?in/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- Citi's own offer list (read by src/page/citi-listen.js) ----------
  // Adds exact end dates, store names and online/in-store. Only used to fill in details.

  const pageData = new Map(); // offer id -> offer
  document.addEventListener('perkit:citi-data', (e) => {
    try {
      if (typeof e.detail !== 'string' || e.detail.length > 2_000_000) return;
      const d = JSON.parse(e.detail);
      if (!Array.isArray(d?.offers)) return;
      for (const o of d.offers.slice(0, PerkCitiData.MAX_OFFERS)) if (PerkCitiData.valid(o)) pageData.set(o.id, o);
    } catch {}
  });
  document.dispatchEvent(new CustomEvent('perkit:citi-data-request')); // anything seen before PerkIt started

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
    const rec = readOfferFromScreen(tile);
    const data = pageData.get(rec.bankOfferId);
    if (!data) return rec;
    const f = PerkCitiData.fields(data, PerkStore.ymd());
    if (data.merchant) rec.merchant = data.merchant;
    if (f.expiry) rec.expiry = f.expiry;
    if (f.category) rec.bankCategory = f.category; // Citi's category row ("Dining")
    // Only what the list knows; the min spend comes from the details pop-up (kept when merged).
    // No `from` here, so a saved "from: details" (and its min spend) is never overwritten by a scan.
    if (f.channel) rec.terms = { channel: f.channel };
    return rec;
  }

  function readOfferFromScreen(tile) {
    const ls = lines(tile);
    const deal = ls.find((l) => TEXT.deal.test(l)) || '';
    const forLine = ls.map((l) => l.match(TEXT.forStore)).find(Boolean);
    const merchant =
      forLine?.[1] ||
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

  // The card's whole offer list from Citi's own download (made once when the page loads, and again
  // for each card picked), without scrolling. Only when that list has every offer the page already
  // shows, and only known statuses; otherwise null, and the runner scrolls and reads the page.
  // Why listFromData last gave up (a short code for the health log, src/log.js).
  let lastMiss = null;
  const miss = (why) => ((lastMiss = why), null);

  async function listFromData(ctx, card, api) {
    lastMiss = null;
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    if (!pageData.size) await waitFor(() => pageData.size > 0, 8000);
    await api.checkpoint(ctx, card);
    if (!pageData.size || (card.index >= 0 && currentCard() !== card.label)) return miss('otherCard'); // data for another card
    if (!allTiles().every((t) => pageData.has(offerId(t)))) return miss('tiles'); // the page shows offers the data doesn't have
    const today = PerkStore.ymd();
    const records = [];
    for (const o of pageData.values()) {
      const status = { ENROLLED: 'added', AVAILABLE: 'available' }[o.status];
      if (!status || !o.merchant) return miss('status'); // not what we expect: read the page instead
      const f = PerkCitiData.fields(o, today);
      records.push({
        bankOfferId: o.id,
        merchant: o.merchant,
        ...(o.title && { deal: o.title }), // "$10 Back", as on the tile
        status,
        ...(f.expiry && { expiry: f.expiry }),
        ...(f.category && { bankCategory: f.category }),
        // Only what the list knows: no `from`, so the min spend read from the details is kept.
        ...(f.channel && { terms: { channel: f.channel } }),
      });
    }
    return records;
  }

  // Scroll until no new offers appear for a few rounds.
  // "Complete" (so offers not seen can be marked missing) only when every offer in Citi's own
  // list for this card is on screen. Without that list, never claim complete.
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
    const onScreen = new Set(allTiles().map(offerId));
    const complete = stable >= 3 && pageData.size > 0 && [...pageData.keys()].every((id) => onScreen.has(id));
    return { complete };
  }

  // After an enroll (and when an offer is opened) Citi shows a pop-up:
  // "Enrolled / <store> / $5 Back / Expires Nov 30, 2026 / ... / Offer Details / Earn $5 Back on a
  // purchase of $40 or more ..." It can appear a few seconds late. It also lists OTHER offers with
  // their own Enroll buttons: PerkIt only ever reads it and presses its Close button.
  const offerPopup = (enrolledOnly) =>
    [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].find(
      (x) => x.getClientRects().length && (enrolledOnly ? /^\s*Enrolled\b/ : /Offer Details/).test(x.innerText || '')
    );

  // Reads the pop-up (min spend, cap, exact expiry) and closes it. Returns { terms, expiry } or null.
  async function readAndClosePopup(wait = 0, enrolledOnly = true) {
    if (wait) await waitFor(() => !!offerPopup(enrolledOnly), wait);
    const d = offerPopup(enrolledOnly);
    if (!d) return null;
    const det = PerkCitiData.details(d.innerText);
    if (det?.expiry) det.expiry.seenAt = PerkStore.ymd();
    const close =
      d.querySelector('button[aria-label^="Close"]') ||
      [...d.querySelectorAll('button')].find((b) => /^(close|ok|got it|done)$/i.test((b.getAttribute('aria-label') || b.textContent).trim()));
    if (close) {
      close.click();
      await waitFor(() => !offerPopup(enrolledOnly), 3000);
    }
    return det;
  }

  // Checked several ways (this tile, any copy of it).
  async function addOne(tile) {
    await readAndClosePopup(); // a late one from the last offer
    const id = offerId(tile);
    const before = readOffer(tile);
    const btn = tile.querySelector(SELECTORS.enrollButton);
    if (!btn) return null;
    // Citi's "Enrolled <store>" pop-up also counts: sometimes the tile is redrawn or moved and
    // the check mark can't be found, though the enroll worked.
    const popupSaysAdded = () => {
      const d = offerPopup(true);
      return !!d && !!before.merchant && norm(d.innerText).toLowerCase().includes(norm(before.merchant).toLowerCase());
    };
    const addedNow = () =>
      (tile.isConnected && isAdded(tile)) ||
      [...document.querySelectorAll(SELECTORS.tile)].some((t) => offerId(t) === id && isAdded(t)) ||
      popupSaysAdded();
    btn.click();
    const ok = await waitFor(addedNow, 12000);
    const det = await readAndClosePopup(3000);
    if (!ok) return null;
    const t = allTiles().find((x) => offerId(x) === id);
    const offer = { ...(t ? readOffer(t) : before), status: 'added' };
    if (det?.expiry) offer.expiry = det.expiry;
    if (det?.terms) offer.terms = { ...det.terms, at: new Date().toISOString() };
    return offer;
  }

  // "Read full terms": open each added offer that has no min spend saved yet, read its pop-up,
  // close it. Opening an offer only shows its details (the "+" button is never pressed here).
  async function step_details(ctx, card, api, run) {
    if (!run.details) return;
    const { offers } = await PerkStore.getAll();
    // Offers read before: re-read their saved text (catches wordings a newer PerkIt understands).
    for (const o of Object.values(offers)) {
      if (o.bank !== 'citi' || o.cardId !== card.id || !o.terms?.text) continue;
      const again = PerkCitiData.details(`Offer Details ${o.terms.text}`)?.terms;
      if (again && (again.minSpend !== o.terms.minSpend || again.maxReward !== o.terms.maxReward)) {
        await api.saveDetails(card, o.bankOfferId, { terms: { ...o.terms, minSpend: again.minSpend, maxReward: again.maxReward }, expiry: null });
      }
    }
    const done = new Set(
      Object.values(offers)
        .filter((o) => o.bank === 'citi' && o.cardId === card.id && o.terms?.text)
        .map((o) => o.bankOfferId)
    );
    // Added offers without terms yet: from Citi's own list too, since Citi draws offers only as you
    // scroll (the list may have been saved without scrolling), plus any added on screen just now.
    const added = new Set([
      ...[...pageData.values()].filter((o) => o.status === 'ENROLLED').map((o) => o.id),
      ...allTiles().filter(isAdded).map(offerId),
    ]);
    let ids = [...added].filter((id) => id && !done.has(id));
    const nameOf = (id) => pageData.get(id)?.merchant || 'offer';
    // Fast mode: ask Citi for the terms directly (the same request its details pop-up makes),
    // no pop-ups. Anything this can't read is opened the normal way below.
    let fastRead = 0;
    if (run.fast && run.fastOff !== card.label && ids.length && (await fastCall('ready', { card: card.label }, 5000)).ok) {
      const left = [];
      let failsInRow = 0;
      for (const [i, id] of ids.entries()) {
        if (failsInRow >= 3) {
          left.push(id); // something's off: pop-ups for the rest
          continue;
        }
        await api.checkpoint(ctx, card);
        await api.report('running', `${ctx.prefix}Fast mode: reading details ${i + 1} of ${ids.length}: ${nameOf(id)}`);
        const r = await fastCall('details', { offerId: id, card: card.label });
        const det = r.ok ? PerkCitiData.details(r.text) : null;
        if (det?.expiry) det.expiry.seenAt = PerkStore.ymd();
        if (det?.terms && (await api.saveDetails(card, id, det))) {
          fastRead++;
          failsInRow = 0;
        } else {
          left.push(id);
          failsInRow++;
        }
        await api.pause(ctx, card, 400 + Math.random() * 400);
      }
      ids = left;
    }
    // Pop-ups need the offers on screen: scroll to draw them all if some aren't yet.
    const want = new Set(ids);
    if (ids.length && allTiles().filter((t) => want.has(offerId(t))).length < ids.length) await loadAll(ctx, card, api);
    const todo = allTiles().filter((t) => want.has(offerId(t)));
    let read = 0;
    let fails = 0;
    for (const tile of todo) {
      await api.checkpoint(ctx, card);
      const id = offerId(tile);
      const open = tile.querySelector('[id$="-offer-title"]'); // the offer's name (never the "+" button)
      if (!open || !tile.isConnected) continue;
      await api.report('running', `${ctx.prefix}Reading details ${read + fails + 1} of ${todo.length}: ${readOfferFromScreen(tile).merchant}`);
      tile.scrollIntoView({ block: 'center' });
      await api.pause(ctx, card, 200 + Math.random() * 300);
      open.click();
      const det = await readAndClosePopup(8000, false);
      (det?.terms && (await api.saveDetails(card, id, det))) ? read++ : fails++;
      if (fails >= 3 && read === 0) {
        run.cardNote = `Couldn't read offer details on ${card.label}; Citi's pop-up may have changed.`;
        break;
      }
      await api.humanPause(ctx, card);
    }
    run.detailsRead = read + fastRead;
    api.logDetails(read, fails); // health log: some offers' terms couldn't be read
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
    // Citi's list is per card: drop the previous card's so it's never saved under this one.
    // If Citi downloads the new card's list, the listener fills this again.
    pageData.clear();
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

  // ---------- after sign-in ----------

  // Citi's sign-in drops the link you came from and lands on the dashboard (or a promo page).
  // If you opened Citi from PerkIt in the last 15 minutes, go on to the offers page once you're signed in.
  const INTENT_MS = 15 * 60 * 1000;
  (async () => {
    for (let i = 0; i < 30; i++) {
      const { openIntent } = await chrome.storage.local.get('openIntent');
      if (!openIntent || openIntent.bank !== 'citi' || Date.now() - openIntent.at > INTENT_MS) return;
      if (isOffersPage()) return chrome.storage.local.remove('openIntent');
      if (!signedOut() && document.readyState === 'complete' && location.pathname.length > 4) {
        await chrome.storage.local.remove('openIntent');
        location.href = OFFERS_URL;
        return;
      }
      await sleep(2000);
    }
  })().catch(() => {});

  // ---------- session time-out ----------
  // Citi warns ~30 seconds before: "Session Time-Out … [Continue Session] [End]".
  const sessionWarning = () =>
    [...document.querySelectorAll('[role="dialog"]')].find((d) => d.getClientRects().length && /Session Time-?Out/i.test(d.innerText || ''));
  const sessionStayButton = () =>
    [...(sessionWarning()?.querySelectorAll('button') || [])].find((b) => /^continue session$/i.test((b.textContent || '').trim())) || null;

  // ---------- Fast mode (opt-in) ----------
  // Sends Citi the same "enroll" request its "+" button sends (src/page/citi-listen.js does the
  // sending, with Citi's own headers), one offer at a time, 1.2-2.2 s apart, then reloads the
  // page so the list shown (and saved) is Citi's real one. 3 failures in a row: back to clicking.

  let fastSeq = 0;
  function fastCall(cmd, payload = {}, timeout = 25000) {
    return new Promise((resolve) => {
      const id = `f${++fastSeq}`;
      const done = (r) => {
        document.removeEventListener('perkit:citi-fast-result', on);
        clearTimeout(timer);
        resolve(r);
      };
      const on = (e) => {
        try {
          const r = JSON.parse(e.detail);
          if (r?.id === id) done(r);
        } catch {}
      };
      const timer = setTimeout(() => done({ ok: false, error: 'timeout' }), timeout);
      document.addEventListener('perkit:citi-fast-result', on);
      document.dispatchEvent(new CustomEvent('perkit:citi-fast', { detail: JSON.stringify({ id, cmd, ...payload }) }));
    });
  }

  // Self-check (dry run): would Fast mode work on the card shown? Checks every offer up to the add
  // request, sends nothing. Only if the page script says it knows "dry" (else it might really send).
  async function fastDry(api) {
    const label = currentCard();
    const r = await fastCall('ready', { card: label }, 5000);
    if (!r.canDry) return { why: 'page script without dry run' };
    const todo = [...pageData.values()].filter((o) => o.status === 'AVAILABLE');
    return { ready: r.ok, ...(await api.dryEach(todo.map((o) => o.id), (offerId) => fastCall('enroll', { offerId, card: label, dry: true }))) };
  }

  async function step_fastAdd(ctx, card, api, run) {
    if (run.mode !== 'add' || !run.fast || run.fastOff === card.label) return;
    if (!(await fastCall('ready', { card: card.label }, 5000)).ok) {
      run.fastOff = card.label; // Citi's page hasn't made its first request yet, or it changed: click instead
      await api.fastNote(ctx, 'page not ready');
      return;
    }
    const todo = [...pageData.values()].filter((o) => o.status === 'AVAILABLE');
    const budget = run.budget ?? Infinity;
    let added = 0;
    let failsInRow = 0;
    let lastErr = '';
    for (const o of todo) {
      if (added >= budget) break;
      await api.checkpoint(ctx, card);
      await api.report('running', `${ctx.prefix}Fast mode: adding ${added + 1} of ${Math.min(todo.length, budget)}: ${o.merchant || 'offer'}`);
      const r = await fastCall('enroll', { offerId: o.id, card: card.label });
      if (!r.ok) {
        lastErr = String(r.status || r.error || '').slice(0, 20);
        if (++failsInRow >= 3) {
          run.fastOff = card.label; // something's off: the normal add step clicks the rest
          await api.fastNote(ctx, `3 adds failed ${lastErr}`);
          break;
        }
      } else {
        failsInRow = 0;
        added++;
        const f = PerkCitiData.fields(o, PerkStore.ymd());
        const rec = { bankOfferId: o.id, merchant: o.merchant || '', deal: o.title || '', status: 'added', expiry: f.expiry, ...(f.category && { bankCategory: f.category }) };
        const det = await fastCall('details', { offerId: o.id, card: card.label });
        const d = det.ok && PerkCitiData.details(det.text);
        rec.terms = d?.terms ? { ...d.terms, at: new Date().toISOString() } : f.channel ? { channel: f.channel } : undefined;
        await api.recordAdded(card, rec, run);
      }
      await api.pause(ctx, card, 1200 + Math.random() * 1000);
    }
    if (run.fastOff !== card.label) {
      run.fastDone = card.label; // the click step skips this card
      await api.fastNote(ctx, `ok ${added} of ${Math.min(todo.length, budget)}`);
    }
    if (added) {
      // Citi's page doesn't know about these adds until it reloads; then the scan saves the real list.
      location.reload();
      return 'navigating';
    }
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
    steps: () => ['open', 'select', 'identify', 'fastAdd', 'add', 'scan', 'details'],
    step_open,
    step_select,
    step_details,
    step_fastAdd,
    loadAll,
    listFromData,
    fastDry,
    dataMiss: () => lastMiss,
    offerElements: allTiles,
    offerId,
    readOffer,
    canAdd,
    addOne,
    // From Citi's own list for the card shown.
    newOfferCount: () => (pageData.size ? [...pageData.values()].filter((o) => o.status === 'AVAILABLE').length : null),
    noOffersNote: (card) => `Citi didn't show any offers for ${card.label}. If it should have some, refresh the Citi page and try again.`,
    // Citi already takes ~2-3 s per enroll (save + "Enrolled" pop-up), so a shorter pause still
    // gives ~4 s per offer. Chase/Amex keep the default 1-3 s.
    pace: { between: [500, 1500], beforeClick: [200, 400] },
    // Citi's "Enrolled" pop-up is expected, not a problem (it is closed after each add).
    ignoreDialog: (d) => /^\s*Enrolled\b|Offer Details/.test(d.innerText || ''),
    sessionStayButton,
    cleanup: closeCardMenu,
  });
})();
