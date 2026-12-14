window.PerkStore={ymd(d){d=d||new Date();return d.toISOString().slice(0,10)},daysFromToday(n){const d=new Date();d.setDate(d.getDate()+n);return this.ymd(d)},setStatus(){}};

(() => {
  const BANK = 'chase';
  const SELECTORS = {
    tile: '[data-testid="commerce-tile"]', // one offer card
    grid: '[data-testid="grid-items-container"]', // the "all offers" grid
    addButton: '[data-testid="commerce-tile-button"]', // "+" icon (not added yet)
    addedIcon: '[data-testid="commerce-tile-icon"]', // checkmark (already added)
    cardPicker: '[data-testid="select-credit-card-account"]', // "Choose account" menu
    cardOption: '[role="option"]', // one card in that menu (only exists while it's open)
    dialog: '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]',
    alert: '[role="alert"], [aria-live="assertive"]',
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
  };
  const FAILS_BEFORE_SKIPPING_CARD = 3;
  const WAIT_FOR_ADDED_MS = 10000;
  let running = false;
  let stopRequested = false;
  let wake = null; // resolves a paused wait early (stop / tab visible again)
  class Stop extends Error {}
  class PageProblem extends Error {} // ends the whole run
  class CardProblem extends Error {} // ends the run too: something changed the card under us
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const onOffersPage = () =>
    location.hash.includes('merchantOffers') || !!document.querySelector('[data-testid="commerce-tile"]');
  async function waitFor(check, timeoutMs = 10000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (check()) return true;
      await sleep(250);
    }
    return !!check(); // one last look, in case the wait itself was delayed
  }
  const accountIdFromUrl = () => new URLSearchParams(location.hash.split('?')[1] || '').get('accountId');
  async function accountKey(id) {
    if (!id) return null;
    const bytes = new TextEncoder().encode(`perkit:${BANK}:${id}`);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const cardLabel = (text) =>
    text
      .replace(/\s+/g, ' ')
      .replace(/choose account/i, '')
      .replace(/\s*\(\s*\.{2,}\s*(\d+)\s*\)/, ' …$1')
      .trim();
  const currentCard = () => {
    const el = document.querySelector(SELECTORS.cardPicker);
    return el ? cardLabel(el.textContent) : null;
  };
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  function pageProblem() {
    if (!onOffersPage() || document.querySelector('input[type="password"]')) {
      return 'Chase signed you out or left the Offers page. Sign in, open Chase Offers, and run PerkIt again.';
    }
    const dialog = [...document.querySelectorAll(SELECTORS.dialog)].find((d) => visible(d) && !d.closest('[data-perkit]'));
    if (dialog) {
      return 'Chase is showing a message on the page. Close it (or sign in again), then run PerkIt again.';
    }
    return null;
  }
  async function pauseWhileHidden(ctx) {
    if (!document.hidden) return;
    await report('running', `${ctx.prefix}Paused. Switch back to this Chase tab to continue.`);
    while (document.hidden && !stopRequested) {
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 60000);
      });
    }
    wake = null;
    if (!stopRequested) await report('running', `${ctx.prefix}Continuing…`);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wake?.();
  });
  async function checkpoint(ctx, card) {
    await pauseWhileHidden(ctx);
    if (stopRequested) throw new Stop();
    const problem = pageProblem();
    if (problem) throw new PageProblem(problem);
    if (card && !onCard(card)) {
      throw new CardProblem(
        'The card on the Chase page changed during the run, so I stopped to avoid saving offers under the wrong card. Run PerkIt again.'
      );
    }
  }
  async function pause(ctx, card, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await sleep(Math.min(500, end - Date.now()));
      await checkpoint(ctx, card);
    }
  }
  const humanPause = (ctx, card) => pause(ctx, card, 1000 + Math.random() * 2000); // 1-3 s
  const cardPause = (ctx) => pause(ctx, null, 3000 + Math.random() * 3000); // 3-6 s
  const label = (tile) => tile.getAttribute('aria-label') || '';
  const offerId = (tile) => (tile.id || '').replace(/^carousel_\d+_/, '') || label(tile).replace(TEXT.position, '').trim();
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
  function readTile(tile) {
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
  const toRecord = (tile, card) => {
    const r = readTile(tile);
    return { ...r, bank: BANK, cardId: card.id, key: `${BANK}|${card.id}|${r.bankOfferId}` };
  };
  async function loadAllTiles(ctx, card) {
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40 && stable < 3; i++) {
      await checkpoint(ctx, card);
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(800);
      const n = allTiles().length;
      const expected = expectedTotal();
      if (expected && n >= expected) break;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    window.scrollTo(0, 0);
    const count = allTiles().length;
    const expected = expectedTotal();
    return { count, expected, complete: !!expected && count >= expected };
  }
  function watchTiles() {
    let changed = false;
    let lastAt = Date.now();
    const touchesTiles = (node) =>
      node.nodeType === 1 && (node.matches?.(SELECTORS.tile) || node.querySelector?.(SELECTORS.tile));
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        const inTile = m.target.nodeType === 1 && m.target.closest?.(`${SELECTORS.tile}, ${SELECTORS.grid}`);
        if (inTile || [...m.addedNodes, ...m.removedNodes].some(touchesTiles)) {
          changed = true;
          lastAt = Date.now();
          return;
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'data-testid'] });
    return { changed: () => changed, quietFor: () => Date.now() - lastAt, stop: () => obs.disconnect() };
  }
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
    if (!document.querySelector(SELECTORS.cardPicker)) return [];
    if (!(await openCardMenu())) {
      const label = currentCard();
      return label ? [{ label, index: -1 }] : [];
    }
    const cards = menuOptions().map((o, index) => ({ label: cardLabel(o.textContent), index }));
    await closeCardMenu();
    return cards;
  }
  function onCard(card) {
    if (card.index >= 0 && currentCard() !== card.label) return false; // index -1 = no menu on the page
    if (card.accountId && accountIdFromUrl() !== card.accountId) return false;
    return true;
  }
  async function selectCard(ctx, card) {
    await checkpoint(ctx);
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
      return true;
    }
    const oldAccount = accountIdFromUrl();
    const watcher = watchTiles();
    try {
      option.click();
      const switched = await waitFor(() => accountIdFromUrl() !== oldAccount && currentCard() === card.label, 15000);
      if (!switched) return false;
      await waitFor(() => watcher.changed() || stopRequested, 15000);
      await waitFor(() => (watcher.quietFor() > 2000 && allTiles().length > 0) || stopRequested, 20000);
      return true;
    } finally {
      watcher.stop();
    }
  }
  const banner = {
    el: null,
    show() {
      if (this.el) return;
      const el = document.createElement('div');
      el.setAttribute('data-perkit', '');
      el.setAttribute('role', 'status');
      el.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:min(360px,calc(100vw - 32px));' +
        'background:#0b3a6e;color:#fff;font:14px/1.4 -apple-system,system-ui,sans-serif;' +
        'padding:12px 14px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.3);white-space:pre-line;';
      el.innerHTML =
        '<div style="font-weight:600;margin-bottom:4px">PerkIt</div>' +
        '<div data-perkit-text>Starting…</div>' +
        '<button data-perkit-stop style="margin-top:8px;padding:4px 10px;border:0;border-radius:6px;cursor:pointer">Stop</button>';
      document.body.appendChild(el);
      this.el = el;
    },
    update(text, done = false) {
      this.show();
      this.el.querySelector('[data-perkit-text]').textContent = text;
      const btn = this.el.querySelector('[data-perkit-stop]');
      btn.textContent = done ? 'Close' : 'Stop';
      btn.onclick = done ? () => this.hide() : () => requestStop();
    },
    hide() {
      this.el?.remove();
      this.el = null;
    },
  };
  async function report(state, text) {
    banner.update(text, state !== 'running');
    await PerkStore.setStatus(state, text);
  }
  function requestStop() {
    stopRequested = true;
    wake?.();
  }
  async function scanCard(ctx, card) {
    const load = await loadAllTiles(ctx, card);
    await checkpoint(ctx, card);
    const records = allTiles().map((t) => toRecord(t, card));
    if (!records.length) {
      return TEXT.notEligible.test(document.body.innerText)
        ? `${card.label} isn't eligible for Chase Offers.`
        : `No offers found on ${card.label}.`;
    }
    await PerkStore.applyScan({ bank: BANK, cardId: card.id, records, complete: load.complete });
    return null;
  }
  async function addOnCard(ctx, card, budget) {
    await report('running', `${ctx.prefix}Loading offers…`);
    await loadAllTiles(ctx, card);
    const todo = Math.min(allTiles().filter(canAdd).length, budget);
    const tried = new Set();
    let added = 0;
    let failsInRow = 0;
    while (added < todo && tried.size < budget) {
      await checkpoint(ctx, card);
      const tile = allTiles().find((t) => canAdd(t) && !tried.has(offerId(t)));
      if (!tile) break;
      const id = offerId(tile);
      tried.add(id);
      const { merchant } = readTile(tile);
      await report('running', `${ctx.prefix}Adding ${added + 1} of ${todo}: ${merchant}`);
      tile.scrollIntoView({ block: 'center' });
      await pause(ctx, card, 300 + Math.random() * 500);
      await checkpoint(ctx, card);
      tile.click();
      const ok = await waitFor(() => {
        const t = findTile(id);
        return !!t && isAdded(t);
      }, WAIT_FOR_ADDED_MS);
      if (ok) {
        added++;
        failsInRow = 0;
        const t = findTile(id);
        if (t) await PerkStore.saveAdded(toRecord(t, card));
      } else {
        await checkpoint(ctx, card); // a sign-out or pop-up explains the failure better
        if (++failsInRow >= FAILS_BEFORE_SKIPPING_CARD) {
          const said = [...document.querySelectorAll(SELECTORS.alert)]
            .map((a) => a.textContent.trim())
            .filter(Boolean)[0];
          const note =
            `Skipped the rest of ${card.label}: ${FAILS_BEFORE_SKIPPING_CARD} offers in a row didn't add` +
            (said ? ` (Chase said: "${said.slice(0, 120)}")` : '') +
            '.';
          return { added, note };
        }
      }
      await humanPause(ctx, card);
    }
    return { added, note: null };
  }
  async function run({ mode, cards, limit }) {
    const token = Math.random().toString(36).slice(2);
    if (!(await PerkStore.takeLock(token))) {
      await report('error', 'PerkIt is already running in another Chase tab. Wait for it to finish, or press Stop there.');
      return;
    }
    running = true;
    stopRequested = false;
    const heartbeat = setInterval(() => PerkStore.beatLock(token), 20000);
    const lines = [];
    let totalAdded = 0;
    try {
      await PerkStore.ready();
      const list = cards && cards.length ? cards : [{ label: currentCard() || 'Chase card', index: -1 }];
      let budget = limit || Infinity;
      for (let i = 0; i < list.length; i++) {
        const card = { ...list[i] };
        const ctx = { prefix: list.length > 1 ? `Card ${i + 1} of ${list.length}: ${card.label}\n` : `${card.label}\n` };
        await report('running', `${ctx.prefix}Switching to this card…`);
        if (!(await selectCard(ctx, card))) {
          lines.push(`${card.label}: couldn't switch to it, skipped.`);
          continue;
        }
        await checkpoint(ctx);
        card.accountId = accountIdFromUrl();
        const { product, last4 } = PerkStore.parseCardLabel(card.label);
        card.id = await PerkStore.resolveCard({
          bank: BANK,
          label: card.label,
          product,
          last4,
          accountKey: await accountKey(card.accountId),
        });
        let addedHere = 0;
        let note = null;
        if (mode === 'add') {
          const r = await addOnCard(ctx, card, budget);
          addedHere = r.added;
          note = r.note;
          budget -= r.added;
          totalAdded += r.added;
        }
        await report('running', `${ctx.prefix}Saving offer list…`);
        const scanNote = await scanCard(ctx, card);
        lines.push(note || scanNote || (mode === 'add' ? `${card.label}: added ${addedHere}.` : `${card.label}: saved.`));
        if (budget <= 0) break; // test limit reached
        if (i < list.length - 1) await cardPause(ctx);
      }
      const head =
        mode === 'scan'
          ? 'Offer list saved.'
          : limit
            ? `Test done: added ${totalAdded} offer${totalAdded === 1 ? '' : 's'}.`
            : `Done! Added ${totalAdded} offer${totalAdded === 1 ? '' : 's'}.`;
      await report('done', [head, ...lines].join('\n'));
    } catch (err) {
      if (err instanceof Stop) {
        await report('stopped', [`Stopped. Added ${totalAdded} offer${totalAdded === 1 ? '' : 's'}.`, ...lines].join('\n'));
      } else if (err instanceof PageProblem || err instanceof CardProblem) {
        await report('error', [err.message, `Added ${totalAdded} before stopping.`, ...lines].join('\n'));
      } else {
        await report(
          'error',
          `Something unexpected went wrong, so I stopped. Refresh the Chase page and try again.\n(Details: ${err.message})`
        );
      }
    } finally {
      clearInterval(heartbeat);
      await closeCardMenu().catch(() => {});
      await PerkStore.releaseLock(token).catch(() => {});
      running = false;
    }
  }
  window.__pk={pageProblem,allTiles,expectedTotal,readTile,listCards,selectCard,loadAllTiles,currentCard,accountIdFromUrl,onCard,canAdd};})();