// PerkIt: Wells Fargo Deals adapter. Describes Wells Fargo's page; src/core/runner.js does the work.
// If Wells Fargo changes its page, the SELECTORS and TEXT blocks are what should need fixing.
//
// The Deals page (web.secure.wellsfargo.com/auth/deals-portal) shows every deal at once (no
// scrolling) with tabs Available / Activated / Earned. Deals belong to you, not to one card, so
// PerkIt treats them as one "Wells Fargo card".
//
// CAREFUL: clicking a deal tile ACTIVATES it right away (there's no separate "+" button). So a
// tile is only ever clicked by the add step, and only when Wells Fargo's own data says one click
// activates it (no card to pick). Reading never clicks a tile.

(() => {
  // Never open the Deals page by its address: without the hand-over from the account summary's
  // "More Deals" button, Wells Fargo signs you out completely. PerkIt goes through that button.
  const SUMMARY_URL = 'https://connect.secure.wellsfargo.com/accounts/start';
  const CARD = 'Wells Fargo card'; // one list for all your eligible Wells Fargo cards

  const SELECTORS = {
    tile: '[data-testid="deal-tile"]', // one deal; id "available-deal-tile-<id>", data-id "<id>"
    tab: (name) => `a[data-testid="${name}"]`, // "Available" / "Activated" / "Earned"
    timeout: '#timeout-popup', // "your session is about to end" warning
    stay: '#timeout-popup-btn', // its "Continue" button
    cookies: '#onetrust-consent-sdk', // cookie banner (not a problem for a run)
    summaryDeal: '[data-testid="cardlytic-deal"]', // a deal tile on the account summary: clicking it ACTIVATES it
  };

  const TEXT = {
    showing: /Showing\s+(\d+)\s+deals?/i, // "Showing 62 deals" (the Available tab)
    // Tile label: "Chevron , 2% cash back on Chevron , Expires 12/31/26 , Activate Chevron deal. Opens a dialog."
    label: /^(.+?)\s*,\s*(.+?)\s+on\s+.+?,\s*(.+?)\s*,/,
    expires: /Expires\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i,
    daysLeft: /(\d+)\s+days?\s+left/i,
    activateLabel: /,\s*Activate\s+.+\bdeal\b/i,
    close: /^(close|done|ok|okay|got it|no thanks|dismiss)$/i,
    // The account summary's link to the Deals page: "More Deals (9+) navigate to the Explore Latest Deals page"
    toDeals: /explore latest deals|more deals|view all deals|see all deals/i,
  };

  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- Wells Fargo's own deal list (read by src/page/wellsfargo-listen.js) ----------

  const data = new Map(); // deal id -> deal (PerkWFData.slim)
  let dataInfo = null; // { available, tab, at }
  document.addEventListener('perkit:wf-data', (e) => {
    try {
      if (typeof e.detail !== 'string' || e.detail.length > 3_000_000) return;
      const d = JSON.parse(e.detail);
      if (!Array.isArray(d?.deals)) return;
      data.clear();
      for (const o of d.deals.slice(0, PerkWFData.MAX_DEALS)) if (PerkWFData.valid(o)) data.set(o.id, o);
      const int = (v) => (Number.isInteger(v) ? v : null);
      dataInfo = { available: int(d.available), open: int(d.open), tab: typeof d.tab === 'string' ? d.tab : null, at: Date.now() };
    } catch {}
  });
  const askForData = () => document.dispatchEvent(new CustomEvent('perkit:wf-data-request'));
  askForData(); // anything seen before PerkIt started

  // ---------- page state ----------

  // Signed out: a sign-on page, or Wells Fargo's "Thanks for visiting … we signed you off" page (/auth/logout).
  const signedOut = () =>
    /\/(login|signon|logon|logout)\b/i.test(location.pathname) ||
    !!document.querySelector('input[type="password"]') ||
    /sign on|log ?in/i.test(document.title);
  const isOffersPage = () => /\/deals-portal\b/i.test(location.pathname);

  // ---------- deal tiles ----------

  const shown = (el) => el.getClientRects().length > 0;
  const allTiles = () => [...document.querySelectorAll(SELECTORS.tile)].filter(shown);
  function offerId(tile) {
    const id = tile.getAttribute('data-id') || String(tile.id || '').replace(/^[a-z]+-deal-tile-/i, '');
    return id && id.length <= 60 ? id : null;
  }
  const onAvailableTab = (tile) => /^available-deal-tile-/i.test(tile.id || '') || (!tile.id && TEXT.activateLabel.test(tile.getAttribute('aria-label') || ''));

  // Added = Wells Fargo's data says activated; without data, a tile on the Activated tab.
  function isAdded(tile) {
    const o = data.get(offerId(tile));
    if (o) return o.activated;
    return /^activated-deal-tile-/i.test(tile.id || '');
  }

  // Only with Wells Fargo's data saying one click activates it (no card picker), on the Available tab.
  function canAdd(tile) {
    const o = data.get(offerId(tile));
    return !!o && !o.activated && PerkWFData.oneClick(o) && onAvailableTab(tile);
  }

  function readOffer(tile) {
    const id = offerId(tile);
    const o = data.get(id);
    if (o) return record(o);
    // No data: what the tile's label says.
    const label = norm(tile.getAttribute('aria-label'));
    const m = label.match(TEXT.label);
    const exp = label.match(TEXT.expires);
    const days = label.match(TEXT.daysLeft);
    const date = exp && PerkWFData.endDate(exp[1]);
    return {
      bankOfferId: id,
      merchant: m ? m[1] : norm(tile.querySelector('img')?.alt) || 'Deal',
      deal: m ? m[2] : '',
      status: isAdded(tile) ? 'added' : 'available',
      expiry: date
        ? { date, source: 'exact', raw: exp[0], seenAt: PerkStore.ymd() }
        : days
          ? { date: PerkStore.daysFromToday(parseInt(days[1], 10)), source: 'daysLeft', raw: days[0], seenAt: PerkStore.ymd() }
          : null,
      rawText: label.slice(0, 300),
    };
  }

  // One deal from Wells Fargo's data -> what PerkIt saves.
  function record(o) {
    const f = PerkWFData.fields(o, PerkStore.ymd());
    return {
      bankOfferId: o.id,
      merchant: o.merchant || 'Deal',
      ...(f.deal && { deal: f.deal }),
      status: o.activated ? 'added' : 'available',
      ...(f.expiry && { expiry: f.expiry }),
      ...(f.category && { bankCategory: f.category }),
      ...(f.terms && { terms: f.terms }),
    };
  }

  // "Showing 62 deals" on the Available tab, or null.
  const showingCount = () => {
    const m = (document.getElementById('root') || document.body).innerText.match(TEXT.showing);
    return m ? parseInt(m[1], 10) : null;
  };

  async function waitForData(ms = 10000) {
    if (!data.size) {
      askForData();
      await waitFor(() => data.size > 0, ms);
    }
    return data.size > 0;
  }

  // The whole list from Wells Fargo's own data: every available and activated deal, without
  // clicking anything. Only when it agrees with the page ("Showing N deals", every tile on screen
  // is in it); otherwise null and PerkIt reads the screen.
  // Why listFromData last gave up (a short code for the health log, src/log.js).
  let lastMiss = null;
  const miss = (why) => ((lastMiss = why), null);

  async function listFromData(ctx, card, api) {
    lastMiss = null;
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    if (!(await waitForData())) return miss('noData');
    await api.checkpoint(ctx, card);
    await sleep(300); // a just-activated deal: let the page's list catch up
    const deals = [...data.values()];
    if (!deals.length || deals.some((o) => !o.merchant)) return miss('noName');
    if (!allTiles().every((t) => data.has(offerId(t)))) return miss('tiles'); // the page shows deals the data doesn't have
    const avail = deals.filter((o) => !o.activated).length;
    const showing = dataInfo?.tab === 'available' ? showingCount() : null;
    // "Showing N deals" counts deals not activated yet (on some pages, all of them): anything else = filtered, or out of step.
    if (showing != null && showing !== dataInfo?.open && showing !== dataInfo?.available) return miss('showing');
    if (dataInfo?.available != null && avail > dataInfo.available) return miss('count');
    return deals.map(record);
  }

  // Every deal is drawn at once: just wait for the tiles. "Complete" only from the data (above).
  async function loadAll(ctx, card, api) {
    if (!allTiles().length) await waitFor(() => allTiles().length > 0 || signedOut(), 20000);
    await api.checkpoint(ctx, card);
    return { complete: false };
  }

  // ---------- pop-ups ----------

  const dialogs = () =>
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]')].filter(
      (d) => shown(d) && !d.closest('[data-perkit]') && !d.closest(SELECTORS.cookies) && !d.closest(SELECTORS.timeout)
    );
  // A deal's own pop-up (opened by clicking it: "activated", details). Expected during adds.
  const isDealDialog = (d) => !!d.closest('[id^="dealDetailsmodal"]') || /cash back/i.test(d.innerText || '');

  // Close a deal pop-up with its own close button (never any other button in it).
  async function closeDealDialogs() {
    for (const d of dialogs().filter(isDealDialog)) {
      const close =
        d.querySelector('button[aria-label^="Close" i], [data-testid*="close" i]') ||
        [...d.querySelectorAll('button')].find((b) => TEXT.close.test(norm(b.getAttribute('aria-label') || b.textContent)));
      if (close) close.click();
      else d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await waitFor(() => !d.isConnected || !shown(d), 3000);
    }
  }

  // ---------- adding ----------

  // One click on the tile activates the deal (Wells Fargo's own flow). Done = its data says so.
  async function addOne(tile) {
    await closeDealDialogs(); // a late one from the last deal
    const id = offerId(tile);
    const before = data.get(id);
    if (!before || before.activated || !PerkWFData.oneClick(before)) return null;
    tile.click();
    const ok = await waitFor(() => data.get(id)?.activated === true, 12000);
    // Wells Fargo shows no pop-up after activating today; a short look closes one if it ever does.
    await waitFor(() => dialogs().some(isDealDialog), 400);
    await closeDealDialogs();
    if (!ok) return null;
    return { ...record(data.get(id)), status: 'added' };
  }

  // ---------- steps ----------

  // Open the Deals page (Available tab). Clicking a tab only switches the list shown.
  async function step_open(ctx, card, api, run) {
    if (!signedOut() && !isOffersPage()) {
      // E.g. back on the account summary after signing in again during a run.
      if (await goToDeals()) return 'navigating';
      run.cardNote = `Couldn't find the way to Wells Fargo's Deals page. Open it from your account summary ("More Deals") and run PerkIt again.`;
      run.skipRest = true;
      return true;
    }
    await api.checkpoint(ctx);
    await waitFor(() => allTiles().length > 0 || showingCount() === 0 || signedOut(), 20000);
    const tab = document.querySelector(SELECTORS.tab('Available'));
    if (tab && allTiles().some((t) => !onAvailableTab(t))) {
      tab.click();
      await waitFor(() => allTiles().every(onAvailableTab), 8000);
      await sleep(800);
    }
    if (!(await waitForData()) && allTiles().length) {
      // Deals on screen but no data: adding needs it (it says which deals one click activates).
      run.cardNote = `Couldn't read Wells Fargo's deal list, so nothing was added. Refresh the Wells Fargo page and try again.`;
      run.skipRest = true;
    }
    return true;
  }

  // ---------- Fast mode (opt-in) ----------
  // Sends Wells Fargo the same "activate" request a click on a deal sends (src/page/wellsfargo-listen.js
  // does the sending, with the page's own headers and token), one deal at a time, then reloads the
  // page so the list shown (and saved) is Wells Fargo's real one. 3 failures in a row: back to clicking.

  // Self-check (dry run): would Fast mode work on the card shown? Checks every offer up to the add
  // request, sends nothing. Only if the page script says it knows "dry" (else it might really send).
  async function fastDry(api) {
    await waitForData();
    const r = await api.pageCall('perkit:wf-fast', 'ready', {}, 5000);
    if (!r.canDry) return { why: 'page script without dry run' };
    const todo = [...data.values()].filter((o) => !o.activated && PerkWFData.oneClick(o));
    return { ready: r.ok, ...(await api.dryEach(todo.map((o) => o.id), (offerId) => api.pageCall('perkit:wf-fast', 'activate', { offerId, dry: true }))) };
  }

  async function step_fastAdd(ctx, card, api, run) {
    if (run.mode !== 'add' || !run.fast || run.fastOff === card.label) return;
    await waitForData();
    if (!(await api.pageCall('perkit:wf-fast', 'ready', {}, 5000)).ok) {
      run.fastOff = card.label; // the page isn't ready, or it changed: click instead
      await api.fastNote(ctx, 'page not ready');
      return;
    }
    const todo = [...data.values()].filter((o) => !o.activated && PerkWFData.oneClick(o));
    const budget = run.budget ?? Infinity;
    const n = Math.min(todo.length, budget);
    let added = 0;
    let failsInRow = 0;
    for (const o of todo) {
      if (added >= budget) break;
      await api.checkpoint(ctx, card);
      await api.report('running', `${ctx.prefix}Fast mode: adding ${added + 1} of ${n}: ${o.merchant || 'deal'}`);
      const r = await api.pageCall('perkit:wf-fast', 'activate', { offerId: o.id });
      if (r.ok) {
        failsInRow = 0;
        added++;
        await api.recordAdded(card, { ...record(o), status: 'added' }, run);
      } else if (r.error !== 'not addable' && ++failsInRow >= 3) {
        run.fastOff = card.label; // something's off: the normal add step clicks the rest
        await api.fastNote(ctx, `3 adds failed ${String(r.status || r.error || '').slice(0, 20)}`);
        break;
      }
      await api.pause(ctx, card, 500 + Math.random() * 500);
    }
    if (run.fastOff !== card.label) {
      run.fastDone = card.label; // the click step skips this card
      await api.fastNote(ctx, `ok ${added} of ${n}`);
    }
    if (added) {
      // The page doesn't know about these adds until it reloads; then the save step reads the real list.
      // (A reload is fine; only opening the Deals page fresh by its address signs you out.)
      location.reload();
      return 'navigating';
    }
  }

  // ---------- getting to the Deals page ----------

  // The account summary's own button to the Deals page (it hands your sign-in over to the Deals
  // site). Never a deal tile (those activate), never anything that says Activate.
  function dealsLink() {
    return (
      [...document.querySelectorAll('a, button')].find((el) => {
        if (el.closest(SELECTORS.summaryDeal) || el.matches(SELECTORS.summaryDeal)) return false;
        const text = norm(`${el.textContent} ${el.getAttribute('aria-label') || ''}`);
        return TEXT.toDeals.test(text) && !/\bactivate\b|cash back/i.test(text) && shown(el);
      }) || null
    );
  }

  // On the account summary: press "More Deals" (waits up to 20 s for it to appear). Elsewhere: go to
  // the account summary first (the run or open-intent continues there). True = on the way.
  async function goToDeals() {
    if (!/\/accounts\//i.test(location.pathname)) {
      location.href = SUMMARY_URL;
      return true;
    }
    await waitFor(() => !!dealsLink() || signedOut(), 20000);
    const link = !signedOut() && dealsLink();
    if (!link) return false;
    link.click();
    return true;
  }

  // ---------- cards ----------

  const currentCard = () => (isOffersPage() && !signedOut() ? CARD : null);
  const listCards = async () => [{ label: CARD, index: -1 }];

  // ---------- after sign-in ----------
  // Wells Fargo's sign-in lands on the account summary. If you opened Wells Fargo from PerkIt in
  // the last 15 minutes, go on to the Deals page once you're signed in.
  // Opened while signed out, Wells Fargo shows "Thanks for visiting … we signed you off" (/auth/logout),
  // which has no sign-on box: go once to its home page, which has one.
  const INTENT_MS = 15 * 60 * 1000;
  const HOME = 'https://www.wellsfargo.com/';
  (async () => {
    for (let i = 0; i < 60; i++) {
      const { openIntent } = await chrome.storage.local.get('openIntent');
      if (!openIntent || openIntent.bank !== 'wellsfargo' || Date.now() - openIntent.at > INTENT_MS) return;
      if (isOffersPage()) return chrome.storage.local.remove('openIntent');
      if (/\/auth\/logout\b/i.test(location.pathname) && !openIntent.toSignOn) {
        await chrome.storage.local.set({ openIntent: { ...openIntent, toSignOn: true } });
        location.href = HOME;
        return;
      }
      if (!signedOut() && document.readyState === 'complete' && /\/accounts\//i.test(location.pathname)) {
        await chrome.storage.local.remove('openIntent');
        await goToDeals();
        return;
      }
      await sleep(2000);
    }
  })().catch(() => {});

  // ---------- session time-out ----------
  // Wells Fargo warns ~2 minutes before: a pop-up with "Continue" (#timeout-popup-btn).
  const sessionStayButton = () => {
    const box = document.querySelector(SELECTORS.timeout);
    const btn = box && shown(box) ? box.querySelector(SELECTORS.stay) || document.querySelector(SELECTORS.stay) : null;
    return btn && shown(btn) ? btn : null;
  };

  // ---------- register ----------

  PerkRunner.register({
    bank: 'wellsfargo',
    name: 'Wells Fargo',
    signedOut,
    isOffersPage,
    ready: () => waitFor(() => allTiles().length > 0 || signedOut() || !isOffersPage(), 20000),
    currentCard,
    listCards,
    onCard: () => true,
    cardIdentity: () => ({ accountId: null }),
    steps: () => ['open', 'identify', 'fastAdd', 'add', 'scan'],
    step_open,
    step_fastAdd,
    loadAll,
    listFromData,
    fastDry,
    dataMiss: () => lastMiss,
    offerElements: allTiles,
    // Deals in Wells Fargo's data that aren't on screen (e.g. activated ones, while the Available tab shows).
    extraRecords: () => {
      const onScreen = new Set(allTiles().map(offerId));
      return [...data.values()].filter((o) => !onScreen.has(o.id)).map(record);
    },
    liveData: true, // the page's list updates after each activation: the save step can use it after clicks
    offerId,
    readOffer,
    canAdd,
    addOne,
    // From Wells Fargo's own list: deals one click activates.
    newOfferCount: () => (data.size ? [...data.values()].filter((o) => !o.activated && PerkWFData.oneClick(o)).length : null),
    noOffersNote: () => `Wells Fargo didn't show any deals. If it should, refresh the Wells Fargo page and try again.`,
    // A deal's own pop-up after a click, and the cookie banner, aren't problems.
    ignoreDialog: (d) => isDealDialog(d) || !!d.closest(SELECTORS.cookies),
    sessionStayButton,
    // One click activates and the page confirms in under a second, so ~2 s per deal in all
    // (Chase/Amex keep the default 1-3 s pause; Citi is similar to this).
    pace: { between: [600, 1200], beforeClick: [150, 300] },
    cleanup: closeDealDialogs,
  });
})();
