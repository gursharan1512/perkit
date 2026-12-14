// PerkIt run engine, shared by every bank.
//
// A bank file (src/banks/*.js) describes ONE bank's page and calls
// PerkRunner.register(adapter). The engine does the rest: the on-page progress
// box, Stop, working in background tabs, safety checks, adding offers slowly,
// saving, and continuing after the bank's site reloads the page.
//
// Adapter shape (see chase.js / amex.js for real examples):
//   bank, name                      ids for storage and messages
//   signedOut(), isOffersPage()     page state
//   ready()                         Promise: page has finished loading offers
//   currentCard(), listCards()      card menu: [{label, index, token?}]
//   onCard(card)                    is the page showing this card?
//   cardIdentity(card)              {product, last4, accountId} for a permanent card id
//   steps(run)                      names of steps per card, e.g. ['select','add','scan']
//   step_<name>(ctx, card, api)     custom steps; return 'navigating' if the page will reload
//   loadAll(ctx, card, api)         make every offer visible; returns {complete}
//   offerElements()                 one element per offer
//   offerId(el), readOffer(el)      facts from one offer (no card/bank fields)
//   canAdd(el)                      not added yet, and has an add button
//   addOne(el, api)                 click add; resolve to the added offer's facts, or null
//   extraRecords?()                 offers shown elsewhere on the page (e.g. Amex "Added to Card")
//   newOfferCount?()                offers not added yet on the card shown, from the bank's own data
//                                   (else PerkIt counts the offers on screen that can be added)

const PerkRunner = (() => {
  let adapter = null;
  let running = false;
  let starting = false; // between "run" and the run really starting (blocks a double-click)
  let stopRequested = false;
  let currentToken = null; // the run this tab is driving
  let currentRun = null;

  // Which browser tab this page is in. Survives reloads and sign-in redirects in the same tab
  // (sessionStorage is per tab), so only the tab that started a run ever continues it.
  const TAB_ID = (() => {
    try {
      let id = sessionStorage.getItem('perkit-tab');
      if (!id) sessionStorage.setItem('perkit-tab', (id = Math.random().toString(36).slice(2)));
      return id;
    } catch {
      return null;
    }
  })();

  // Stop pressed in another tab (or the popup) removes this run's lock or replaces the run:
  // notice it here and stop at the next checkpoint.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !running || !currentToken) return;
    const lock = changes.runLock;
    const run = changes.activeRun;
    if ((lock && lock.newValue?.token !== currentToken) || (run && run.newValue && run.newValue.token !== currentToken)) {
      stopRequested = true;
    }
  });

  class Stop extends Error {}
  class PageProblem extends Error {}
  class SignedOut extends PageProblem {}

  // After a sign-out, a run waits this long for you to sign in again, then gives up.
  const SIGN_IN_WAIT_MS = 30 * 60 * 1000;

  const FAILS_BEFORE_SKIPPING_CARD = 3;

  // ---------- helpers ----------

  // Works in a background tab too. Chrome slows chains of timers in a tab you're not looking at
  // to once a MINUTE after 5 minutes; starting each wait from a message (not from a timer)
  // keeps it at normal speed. Tested: 2 s waits stayed ~2-3 s after 8 minutes in the background.
  const sleep = (ms) =>
    new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        setTimeout(resolve, ms);
      };
      channel.port2.postMessage(0);
    });

  async function waitFor(check, timeoutMs = 10000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (check()) return true;
      await sleep(250);
    }
    return !!check(); // one last look, in case the wait itself was delayed
  }

  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };

  // A real pop-up: visible AND has something in it (Amex keeps an empty hidden "dialog").
  const DIALOG = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
  const openDialog = () =>
    [...document.querySelectorAll(DIALOG)].find(
      (d) => visible(d) && !d.closest('[data-perkit]') && d.innerText.trim().length > 0 && !adapter.ignoreDialog?.(d)
    );

  function pageProblem() {
    if (adapter.signedOut()) return `${adapter.name} signed you out. Sign in, open your offers page, and run PerkIt again.`;
    if (!adapter.isOffersPage()) return `The ${adapter.name} tab left the offers page. Open it and run PerkIt again.`;
    const d = openDialog();
    if (d) {
      // Quote the start of the message so we can tell which pop-up it was (stays on this computer).
      const said = d.innerText.replace(/\s+/g, ' ').trim().slice(0, 80);
      return `${adapter.name} is showing a message on the page ("${said}"). Close it (or sign in again), then run PerkIt again.`;
    }
    return null;
  }

  async function checkpoint(ctx, card) {
    if (stopRequested) throw new Stop();
    if (adapter.signedOut()) throw new SignedOut('signed out');
    const problem = pageProblem();
    if (problem) throw new PageProblem(problem);
    if (card && !adapter.onCard(card)) {
      throw new PageProblem(
        `The card on the ${adapter.name} page changed during the run, so I stopped to avoid saving offers under the wrong card. Run PerkIt again.`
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
  // Wait between adds, in ms [min, max]. A bank adapter can set its own `pace` (Citi is faster).
  const PACE = { between: [1000, 3000], beforeClick: [300, 800] };
  const pace = (kind) => {
    const [lo, hi] = adapter?.pace?.[kind] || PACE[kind];
    return lo + Math.random() * (hi - lo);
  };
  const humanPause = (ctx, card) => pause(ctx, card, pace('between')); // Chase/Amex 1-3 s
  const cardPause = (ctx) => pause(ctx, null, 3000 + Math.random() * 3000); // 3-6 s

  // ---------- look of the boxes PerkIt shows on the bank page ----------
  // Same colours as the popup (popup/popup.css), light or dark like your system.

  function look() {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    return dark
      ? { surface: '#1b1d21', line: '#2a2d33', fg: '#f3f4f6', muted: '#9ca3af', accent: '#2fbfae', accentFg: '#04231f', soft: '#2a2d33', danger: '#ff7b6e', dangerSoft: '#3a1714', shadow: '0 10px 30px rgba(0,0,0,.45)' }
      : { surface: '#ffffff', line: '#e5e7eb', fg: '#14161a', muted: '#6b7280', accent: '#0b7a72', accentFg: '#ffffff', soft: '#f1f2f4', danger: '#c0392b', dangerSoft: '#fdecea', shadow: '0 10px 30px rgba(16,24,40,.18)' };
  }
  const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif";
  const boxCss = (t) =>
    'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:min(340px,calc(100vw - 32px));box-sizing:border-box;' +
    `background:${t.surface};color:${t.fg};border:1px solid ${t.line};border-radius:12px;box-shadow:${t.shadow};` +
    `font:14px/1.45 ${FONT};padding:12px 40px 12px 14px;text-align:left;`;
  const btnCss = (t, kind) =>
    `display:inline-block;margin:10px 6px 0 0;padding:7px 12px;border:0;border-radius:8px;cursor:pointer;font:600 13px/1.2 ${FONT};` +
    ({ primary: `background:${t.accent};color:${t.accentFg};`, stop: `background:${t.dangerSoft};color:${t.danger};`, secondary: `background:${t.soft};color:${t.fg};` }[kind]);
  const xCss = (t) =>
    `position:absolute;top:8px;right:8px;width:26px;height:26px;padding:0;border:0;border-radius:8px;background:none;color:${t.muted};font:20px/1 ${FONT};cursor:pointer;`;
  // PerkIt's logo (icons/icon32.png) built in, not loaded from the extension: loading an extension
  // file would let the bank's page detect that PerkIt is installed.
  const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAFO0lEQVR4nJxXW2wUVRj+zszs7HS7W7YthUUCkgYjQQEjhOClPggmYAxEY0BEEyWQSCAoJPIgPCCKYjBiIl6jCYZgIpr4QCSSPogYBBWMiahBBGy59b673cvszJw543+m0LJ0O3v5mtOdOZf//+e/H23zjk+9rw4dR8GyUQvUuiaoobox11koAi0SL7k2NdEA9ZrZst0sWKgFTDWgGQ2BewS3oer1YIoyai2dtaDk8gXUAo+pUCONXrl9isLAcwPwPFF6HTXA8xhC9S2uwoh6RQcc8HwSnhgthIZqoRnQw42CVKpWdY5bsAe7yF8MchydNKNAuLxyAVStDkY07tkuk6hJc1JfHieT03Cvz5UVYOniBzFuHHkx8QzrIRbWNQyNEPSQOjToPaSp6B3I4OLlPhz+4U/kzcqiirXMXjWmI0mbHfxwM9oW3INqYDsc3x37Cxt3HpQOE7g3UJXSw3a+sw/VQg9pWLpwNvbvfq7kuiCheCEDO9NVJgrIUa71JGHbDmpB29zpeGHlQyOMyekcigZn8BqEPUjacYNNIBHRGVYuuw/Tb5+MPCUsmbQKclDmNC36JVtb9MxdFzNntGLj2uW+Bm4gm7fQtmIXerqvkgAWbo3bsgJINMcUdF7qJAKlk0l9NAZN05FM9uGO1qni2wO7lfi4eri0XwgPq7e8z0+ePlvS4ctGwSNtc/DGyysD93x04Aj/7MvvtVijgYuXepX/Oq9i2pTE8PqM1ts0EqDk2UAf0Cm0Nq1eHKihM2c7IZn7xFQVRn0cR3/6vWjPhKax60WgBoSdx6NPvcQKtqAkwvyC0hiP4eAnr6FlfBzpTB6bduwrOqOoIUxKjC+aywcUu0ABuBKGyXUKG4uGwP33zsTmdcsRqdMxkEzjxa17kMoUFzOZkObPudOPHM5l9Hg4/ccF+RCqWgCJNc8s9ebNamXTJjfBtkyoqoITv/yK7bs+BteaKEdHi/Zv27AM6VQ/BtND7w4XOPHbPyHUogGP/rqudLApi2bBpWIimUv0J7P2iicf0w0jhkRiAqVlBQal44nNMRjhYpJfHDpZkrbg3Mv1XWCBApDVceToKTTE6rDqiYXD8wvm3qWjAnxz+Cjaj50Z9Z3csZDr/ZcJ+qiyJggZYRxq/5nsbuDxJQ+gEphmAW+/9znOdfYha4ehhUfMVMglYQ50yELjv5cVIKyFsGf7Gmzc9gGpN4wlD8/z54+fOuvbV6ZTQUXLpTTL6Pnc+Q5xuP1HJRpvopbLRSTePEwr298BO9sHKufDc2UFkE1Pc2MD9uxYhw2v7EU0aqBt/t149c13yS/cEUENA0YkSsQ1hbN6DKQthGMj4ZjtPQ/HTBcxr0yA671HoqURe3eux/qte8nhQmLixElKf1bmKIX2CL/q5qkMC9fxmXg0r+uRIeY9xLyQLkm/vAAQPsFc3qQiw/D6lmex7a39imVzz+WcjRaYXT83lEAzxJyPwVxCcV235IKsbvlUN7p6+nHp8hWvu7sbqVSafILh+RWLyP48sCGVXXDy6t9WEHMJTXGzECzmN4k+Y7tACScH184Nb3Ich91sO7VMP+qRPVwrC/oXRhlo2UyalJWmXK9RZHDcWrClIm91nHzBRBBzbmfB3MouO74PMP/gaOY31vZ/3Q7HKgiSw1dTyhSSesmvk5pjvPKbFjMmt5VtSFy6XoVVIVS6iQi6lDgonQil2v22uwpUdC9Qqdsh/Sg8QFSX/KZa5r4Afsx6ZZUwJuRZ4ZjE3KzpvLL26SWoFYLqvWum6OqXRy1ITBiP/wEAAP//bAgcRQAAAAZJREFUAwBvRTzseTkUvAAAAABJRU5ErkJggg==';
  const titleHtml = (t) =>
    `<div style="display:flex;align-items:center;gap:7px;margin-bottom:4px;font-weight:700;color:${t.fg}">` +
    `<img src="${LOGO}" alt="" width="18" height="18" style="display:block;width:18px;height:18px;border-radius:4px">PerkIt</div>`;

  // ---------- on-page progress box ----------

  const banner = {
    el: null,
    dismissed: false, // × pressed: stay hidden for the rest of this run (the run keeps going)
    show() {
      if (this.el || this.dismissed) return;
      const el = document.createElement('div');
      el.setAttribute('data-perkit', '');
      el.setAttribute('role', 'status');
      const t = look();
      // Fixed width so the box doesn't jump as store names change length.
      el.style.cssText = boxCss(t) + 'width:min(320px,calc(100vw - 32px));';
      el.innerHTML =
        `<button data-perkit-x aria-label="Close (PerkIt keeps running)" title="Close (PerkIt keeps running)" style="${xCss(t)}">×</button>` +
        titleHtml(t) +
        `<div data-perkit-text style="color:${t.fg}">Starting…</div>` +
        `<button data-perkit-stop style="${btnCss(t, 'stop')}">Stop</button>`;
      this.t = t;
      el.querySelector('[data-perkit-x]').onclick = () => {
        this.dismissed = true;
        this.hide();
        // Remember it with the run, so it stays closed after page reloads and sign-in.
        if (currentRun) {
          currentRun.boxClosed = true;
          PerkStore.setRun(currentRun).catch(() => {});
        }
      };
      document.body.appendChild(el);
      this.el = el;
    },
    update(text, done = false) {
      this.show();
      if (!this.el) return; // closed with ×
      // While running: each line stays one line ("Card 1 of 4: Platinum Card®" / "Adding 3 of 41: Store"),
      // long names end in "…", and there's always room for 2 lines: the box keeps the same size.
      // Finished or stopped: the message can wrap, since it no longer changes.
      const box = this.el.querySelector('[data-perkit-text]');
      const lines = String(text).split('\n');
      box.replaceChildren(
        ...lines.map((line) => {
          const d = document.createElement('div');
          d.textContent = line || '\u00a0';
          d.style.cssText = done ? 'white-space:normal;overflow-wrap:anywhere;' : 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
          return d;
        })
      );
      box.style.minHeight = done ? '' : '2.9em'; // two lines at 1.45 line height
      const btn = this.el.querySelector('[data-perkit-stop]');
      btn.textContent = done ? 'Close' : 'Stop';
      btn.style.cssText = btnCss(this.t, done ? 'secondary' : 'stop');
      btn.onclick = done ? () => this.hide() : () => requestStop();
    },
    hide() {
      this.el?.remove();
      this.el = null;
    },
  };

  async function report(state, text) {
    banner.update(text, state !== 'running');
    await PerkStore.setStatus(state, text, adapter.bank);
  }

  function requestStop() {
    stopRequested = true;
  }

  const api = { sleep, waitFor, pause, humanPause, checkpoint, report, visible };

  // ---------- built-in steps ----------

  const withCard = (rec, card) => ({
    ...rec,
    merchantKey: rec.merchantKey || PerkOffers.merchantKey(rec.merchant),
    reward: rec.reward || (rec.deal ? PerkOffers.parseReward(rec.deal) : undefined),
    bank: adapter.bank,
    cardId: card.id,
    key: `${adapter.bank}|${card.id}|${rec.bankOfferId}`,
  });

  async function stepAdd(ctx, card, run) {
    if (run.mode !== 'add') return;
    await report('running', `${ctx.prefix}Loading offers…`);
    await adapter.loadAll(ctx, card, api);

    const budget = run.budget ?? Infinity;
    const todo = Math.min(adapter.offerElements().filter(adapter.canAdd).length, budget);
    const tried = new Set();
    let added = 0;
    let failsInRow = 0;

    while (added < todo && tried.size < budget) {
      await checkpoint(ctx, card);
      const el = adapter.offerElements().find((e) => adapter.canAdd(e) && !tried.has(adapter.offerId(e)));
      if (!el) break;
      tried.add(adapter.offerId(el));
      const { merchant } = adapter.readOffer(el);
      await report('running', `${ctx.prefix}Adding ${added + 1} of ${todo}: ${merchant}`);

      el.scrollIntoView({ block: 'center' });
      await pause(ctx, card, pace('beforeClick'));
      await checkpoint(ctx, card);
      const rec = await adapter.addOne(el, api);

      if (rec) {
        added++;
        failsInRow = 0;
        // Counted right away, so a sign-out in the middle of this step doesn't lose them.
        run.addedHere = (run.addedHere || 0) + 1;
        run.totalAdded++;
        if (run.budget != null) run.budget--;
        await PerkStore.saveAdded(withCard(rec, card));
      } else {
        await checkpoint(ctx, card); // a sign-out or pop-up explains a failure better
        if (++failsInRow >= FAILS_BEFORE_SKIPPING_CARD) {
          run.cardNote = `Skipped the rest of ${card.label}: ${FAILS_BEFORE_SKIPPING_CARD} offers in a row didn't add.`;
          break;
        }
      }
      await humanPause(ctx, card);
    }
  }

  async function stepScan(ctx, card, run) {
    await report('running', `${ctx.prefix}Saving offer list…`);
    const load = await adapter.loadAll(ctx, card, api);
    await checkpoint(ctx, card);
    const records = [...adapter.offerElements().map((e) => adapter.readOffer(e)), ...(adapter.extraRecords?.() || [])].map(
      (r) => withCard(r, card)
    );
    if (!records.length) {
      run.cardNote ||= adapter.noOffersNote?.(card) || `No offers found on ${card.label}.`;
      run.skipRest = true;
      return;
    }
    await PerkStore.applyScan({ bank: adapter.bank, cardId: card.id, records, complete: !!load.complete });
  }

  // Records the adapter read itself (e.g. a details page); merged without marking anything missing.
  async function saveRecords(card, list) {
    if (!list.length) return;
    await PerkStore.applyScan({ bank: adapter.bank, cardId: card.id, records: list.map((r) => withCard(r, card)), complete: false });
  }
  api.saveRecords = saveRecords;
  api.saveDetails = (card, bankOfferId, det) => PerkStore.saveDetails(`${adapter.bank}|${card.id}|${bankOfferId}`, det);

  // ---------- running (and resuming) ----------

  // Returns { ok } or { ok: false, error } for the popup. The error is NOT written to the shared
  // status, so a popup watching a real run elsewhere doesn't think that run ended.
  async function start(opts) {
    const token = Math.random().toString(36).slice(2);
    if (!(await PerkStore.takeLock(token))) {
      return { ok: false, error: 'PerkIt is already running in another tab. Wait for it to finish, or press Stop there.' };
    }
    const valid = (opts.cards || []).filter((c) => c && typeof c.label === 'string' && c.label && Number.isInteger(c.index));
    const run = {
      token,
      bank: adapter.bank,
      mode: opts.mode,
      details: !!opts.details,
      limit: opts.limit || null,
      budget: opts.limit || null, // null = no limit
      cards: valid.length ? valid : [{ label: adapter.currentCard() || `${adapter.name} card`, index: -1 }],
      tabId: TAB_ID,
      i: 0,
      step: 0,
      totalAdded: 0,
      lines: [],
      startedAt: Date.now(),
    };
    await PerkStore.setRun(run);
    drive(run); // runs on; the popup gets its answer now
    return { ok: true };
  }

  // Called on every page load: continue a run the bank's site interrupted with a reload,
  // or one that's waiting for you to sign in again.
  async function resume() {
    const run = await PerkStore.getRun();
    if (!run || run.bank !== adapter.bank) return;
    const { runLock } = await chrome.storage.local.get('runLock');
    const stale = !runLock || runLock.token !== run.token || Date.now() - runLock.beat > PerkStore.LOCK_FRESH_MS;
    // Another tab's run: leave it alone (only tidy up if that tab is clearly gone).
    if (!TAB_ID || run.tabId !== TAB_ID) {
      const gaveUp = run.signedOutAt && Date.now() - run.signedOutAt > SIGN_IN_WAIT_MS;
      if ((stale && !run.signedOutAt) || gaveUp) await PerkStore.clearRun(run.token);
      return;
    }
    if (run.signedOutAt) return continueAfterSignIn(run.token);
    if (stale) {
      await PerkStore.clearRun(run.token); // stale: something went wrong
      return;
    }
    await adapter.ready?.(api);
    await drive(run);
  }

  // Watch for you to sign back in (the page may or may not reload), then carry on with the
  // same card from its first step. Offers already added are skipped as usual.
  let watchingSignIn = false;
  async function continueAfterSignIn(token) {
    if (watchingSignIn) return;
    watchingSignIn = true;
    try {
      for (;;) {
        const run = await PerkStore.getRun();
        if (!run || run.token !== token || !run.signedOutAt) return; // stopped, or replaced by a new run
        if (Date.now() - run.signedOutAt > SIGN_IN_WAIT_MS) {
          await PerkStore.clearRun(token);
          await report('stopped', [`Stopped: you weren't signed back in to ${adapter.name} within 30 minutes. Added ${run.totalAdded}.`, ...run.lines].join('\n'));
          return;
        }
        if (!adapter.signedOut()) {
          await sleep(2000); // let the page settle after signing in
          if (adapter.signedOut()) continue;
          if (!(await PerkStore.takeLock(token))) return; // another run is going
          delete run.signedOutAt;
          run.step = 0;
          await PerkStore.setRun(run);
          await report('running', 'Signed in again. Continuing…');
          await adapter.ready?.(api);
          await drive(run);
          return;
        }
        await sleep(3000);
      }
    } finally {
      watchingSignIn = false;
    }
  }

  async function drive(run) {
    reminder.hide();
    banner.dismissed = !!run.boxClosed;
    currentRun = run;
    running = true;
    starting = false;
    stopRequested = false;
    currentToken = run.token;
    const heartbeat = setInterval(() => PerkStore.beatLock(run.token), 20000);
    let waitingForSignIn = false;
    await PerkStore.beatLock(run.token);
    let navigating = false;

    try {
      await PerkStore.ready();
      for (; run.i < run.cards.length; run.i++, run.step = 0) {
        const card = run.cards[run.i];
        const n = run.cards.length;
        const ctx = { prefix: n > 1 ? `Card ${run.i + 1} of ${n}: ${card.label}\n` : `${card.label}\n` };
        const steps = adapter.steps(run);

        for (; run.step < steps.length; run.step++) {
          if (run.skipRest) break;
          const name = steps[run.step];
          await PerkStore.setRun(run); // so a reload continues from here

          if (name === 'add') await stepAdd(ctx, card, run);
          else if (name === 'scan') await stepScan(ctx, card, run);
          else if (name === 'identify') await identify(ctx, card);
          else {
            const r = await adapter[`step_${name}`](ctx, card, api, run);
            if (r === 'navigating') {
              run.step++;
              await PerkStore.setRun(run);
              navigating = true;
              return; // the page reloads; resume() picks up on the next page
            }
            if (r === false) {
              run.cardNote = `${card.label}: couldn't switch to it, skipped.`;
              run.skipRest = true;
            }
          }
        }

        // Short and plain: "Platinum Card®: added 2". (Details read, digits etc. aren't shown.)
        const name = PerkStore.parseCardLabel(card.label).product || card.label;
        if (run.cardNote) run.hadNote = true; // a problem worth showing even with one card
        run.lines.push(run.cardNote || (run.mode === 'add' ? `${name}: added ${run.addedHere || 0}` : `${name}: list updated`));
        run.cardNote = run.addedHere = run.detailsRead = undefined;
        run.skipRest = false;

        if (run.budget != null && run.budget <= 0) {
          run.i = run.cards.length; // test limit reached
          break;
        }
        if (run.i < run.cards.length - 1) await cardPause(ctx);
      }

      const s = (x) => `${x} offer${x === 1 ? '' : 's'}`;
      const head = run.mode === 'scan' ? 'Your list is up to date.' : `Added ${s(run.totalAdded)}.`;
      // One card: the head says it all. Several: one short line per card.
      await report('done', [head, ...(run.cards.length > 1 || run.hadNote ? run.lines : [])].join('\n'));
    } catch (err) {
      if (err instanceof Stop) {
        await report('stopped', [`Stopped. Added ${run.totalAdded}.`, ...run.lines].join('\n'));
      } else if (err instanceof SignedOut) {
        // Keep the run: it continues on this card once you sign in again.
        run.signedOutAt = Date.now();
        run.step = 0;
        await PerkStore.setRun(run);
        waitingForSignIn = true;
        await report(
          'waiting',
          `${adapter.name} signed you out. Sign in again and PerkIt will continue where it stopped (added ${run.totalAdded} so far).`
        );
      } else if (err instanceof PageProblem) {
        await report('error', [err.message, `Added ${run.totalAdded} before stopping.`, ...run.lines].join('\n'));
      } else {
        await report('error', `Something unexpected went wrong, so I stopped. Refresh the page and try again.\n(Details: ${err.message})`);
      }
    } finally {
      clearInterval(heartbeat);
      if (!navigating) {
        await adapter.cleanup?.().catch(() => {});
        if (!waitingForSignIn) await PerkStore.clearRun(run.token).catch(() => {});
        await PerkStore.releaseLock(run.token).catch(() => {});
      }
      running = false;
      currentToken = null;
      currentRun = null;
      if (waitingForSignIn) continueAfterSignIn(run.token); // the page may not reload after signing in
    }
  }

  // Give the card a permanent id (needs the page to be on that card).
  async function identify(ctx, card) {
    await checkpoint(ctx, card);
    const info = adapter.cardIdentity(card);
    const { product, last4 } = PerkStore.parseCardLabel(card.label);
    card.accountId = info.accountId || card.accountId;
    card.id = await PerkStore.resolveCard({
      bank: adapter.bank,
      label: card.label,
      product,
      last4,
      accountKey: await accountKey(card.accountId),
    });
  }

  async function accountKey(id) {
    if (!id) return null;
    const bytes = new TextEncoder().encode(`perkit:${adapter.bank}:${id}`);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- "new offers" reminder ----------
  // On a bank's offers page, when nothing is running: a small box says how many offers on the card
  // shown aren't added yet, with "Add for all cards" (the ones ticked in PerkIt) or "Just this card".
  // Only reads the page. Nothing is added until you press a button. At most once a day per card;
  // can be turned off (here or in the popup).

  const reminder = {
    el: null,
    hide() {
      this.el?.remove();
      this.el = null;
    },
  };

  // Your cards for this bank, in your order; `on` = ticked in the popup (unticked ones aren't added).
  async function chosenCards() {
    const { cardsCache = {}, cardChoice = {}, cardOrder = {} } = await chrome.storage.local.get(['cardsCache', 'cardChoice', 'cardOrder']);
    const list = (cardsCache && !cardsCache.cards && cardsCache[adapter.bank]?.cards) || [];
    const ok = list.filter((c) => c && typeof c.label === 'string' && Number.isInteger(c.index));
    const order = cardOrder[adapter.bank] || [];
    const pos = (c) => (order.includes(c.label) ? order.indexOf(c.label) : 1000 + c.index);
    return ok
      .map((c) => ({ ...c, on: cardChoice[`${adapter.bank}|${c.label}`] !== false }))
      .sort((a, b) => pos(a) - pos(b));
  }

  // The saved run, if it's really still going (or waiting for sign-in). A run whose tab was closed
  // mid-way leaves its state behind: clear it, so it doesn't block reminders (or the popup) forever.
  async function liveRun() {
    const run = await PerkStore.getRun();
    if (!run) return null;
    if (run.signedOutAt) {
      if (Date.now() - run.signedOutAt <= SIGN_IN_WAIT_MS) return run;
    } else {
      const { runLock } = await chrome.storage.local.get('runLock');
      if (runLock && runLock.token === run.token && Date.now() - runLock.beat <= PerkStore.LOCK_FRESH_MS) return run;
    }
    await PerkStore.clearRun(run.token);
    // Its last "Adding 34 of 80…" message would otherwise look like a run that's still going.
    const status = await PerkStore.getStatus();
    if (status?.state === 'running' && status.bank === run.bank) {
      await PerkStore.setStatus('stopped', 'Your last run stopped before it finished. Press Add offers to continue; offers already added are skipped.', run.bank);
    }
    return null;
  }

  function countNew() {
    const fromData = adapter.newOfferCount?.();
    const onScreen = adapter.offerElements().filter(adapter.canAdd).length;
    return Math.max(fromData ?? 0, onScreen);
  }

  // reminderDismissed = { "<bank>|<card>": "YYYY-MM-DD" }: "Not now" pressed that day. (Renamed from
  // reminderSeen in 0.14.3, which was also set when a run started, so those old marks are ignored.)
  let lastLabel = null;
  async function maybeRemind() {
    if (running || starting || reminder.el) return false;
    if (adapter.signedOut() || !adapter.isOffersPage() || pageProblem()) return false;
    const { prefs = {}, reminderDismissed = {}, status } = await chrome.storage.local.get(['prefs', 'reminderDismissed', 'status']);
    if (prefs.reminders === false || (await liveRun())) return false;
    // Just FINISHED here: banks (Amex) often show a few new offers right after adding; don't nag.
    // A run you stopped (or that hit a problem) doesn't count: you may want to continue it.
    if (status?.bank === adapter.bank && status.state === 'done' && status.at && Date.now() - status.at < 15 * 60 * 1000) return false;

    const label = adapter.currentCard();
    const settled = label && label === lastLabel; // same card name on two checks in a row
    lastLabel = label;
    const n = countNew();
    if (!settled || n === 0) return false;
    const key = `${adapter.bank}|${label}`;
    const today = PerkStore.ymd();
    if (reminderDismissed[key] === today) return false;

    const mine = await chosenCards();
    const others = mine.filter((c) => c.label !== label);
    const strip = ({ on, ...c }) => c;
    const thisCard = strip(mine.find((c) => c.label === label) || { label, index: -1 });
    const ticked = others.filter((c) => c.on).map(strip);
    // Card name without the digits ("Freedom Unlimited"), unless you have two cards with that name.
    const product = PerkStore.parseCardLabel(label).product || label;
    const twin = mine.some((c) => c.label !== label && PerkStore.parseCardLabel(c.label).product === product);
    showReminder({ key, today, label: twin ? label : product, n, all: ticked.length ? [thisCard, ...ticked] : null, thisCard });
    reminder.card = label;
    return true;
  }

  function showReminder({ key, today, label, n, all, thisCard }) {
    const el = document.createElement('div');
    el.setAttribute('data-perkit', '');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'PerkIt');
    const t = look();
    el.style.cssText = boxCss(t);
    const btn = (a, primary) => `<button data-a="${a}" style="${btnCss(t, primary ? 'primary' : 'secondary')}"></button>`;
    el.innerHTML =
      `<button data-a="later" aria-label="Close (hide until tomorrow)" title="Hide until tomorrow" style="${xCss(t)}">×</button>` +
      titleHtml(t) +
      `<div data-t style="color:${t.fg}"></div>` +
      '<div>' + (all ? btn('all', true) + btn('one') : btn('one', true)) + '</div>' +
      `<button data-a="off" style="display:block;margin-top:10px;padding:0;border:0;background:none;color:${t.muted};text-decoration:underline;cursor:pointer;font:12px/1.3 ${FONT}">Turn off these reminders</button>`;
    reminder.setCount = (count) =>
      (el.querySelector('[data-t]').textContent = `${count} offer${count === 1 ? '' : 's'} not added yet on ${label}.`);
    reminder.setCount(n);
    const set = (a, text) => el.querySelector(`[data-a="${a}"]`) && (el.querySelector(`[data-a="${a}"]`).textContent = text);
    set('all', 'Add for all cards'); // every card ticked in PerkIt for this bank
    set('one', all ? 'Just this card' : 'Add them');

    const remember = async () => {
      const { reminderDismissed = {} } = await chrome.storage.local.get('reminderDismissed');
      for (const k of Object.keys(reminderDismissed)) if (reminderDismissed[k] !== today) delete reminderDismissed[k]; // keep it small
      reminderDismissed[key] = today;
      await chrome.storage.local.set({ reminderDismissed });
    };
    // Starting a run doesn't count as "reminded": if you stop it, the box can come back next time.
    const go = async (cards) => {
      reminder.hide();
      starting = true;
      const r = await start({ mode: 'add', cards, details: true }).catch((e) => ({ ok: false, error: e.message }));
      if (!r.ok) {
        starting = false;
        banner.update(r.error || 'Could not start.', true);
      }
    };
    el.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'all') go(all);
      else if (a === 'one') go([thisCard]);
      else if (a === 'later') {
        reminder.hide();
        await remember();
      } else if (a === 'off') {
        reminder.hide();
        const { prefs = {} } = await chrome.storage.local.get('prefs');
        await chrome.storage.local.set({ prefs: { ...prefs, reminders: false } });
      }
    });
    document.body.appendChild(el);
    reminder.el = el;
  }

  // Check soon after the offers appear: every second for the first 20 s, then every 4 s for a
  // couple of minutes (single-page sites can reach the offers page later). Once shown, keep the
  // number up to date for 20 s while the page finishes loading (Amex counts what's on screen).
  async function watchForNewOffers() {
    await adapter.ready?.(api);
    await sleep(300);
    let fastUntil = Date.now() + 20000;
    let wasOnOffers = false;
    const stopAt = Date.now() + 30 * 60 * 1000; // a page left open: stop looking after 30 minutes
    while (Date.now() < stopAt) {
      if (running) return;
      // Just signed in / just reached the offers page: check quickly again.
      const onOffers = !adapter.signedOut() && adapter.isOffersPage();
      if (onOffers && !wasOnOffers) fastUntil = Date.now() + 20000;
      wasOnOffers = onOffers;
      try {
        if (onOffers && (await maybeRemind())) return keepCountFresh();
      } catch {
        return;
      }
      // Card name seen once: look again quickly to confirm it (it must be the same twice in a row).
      await sleep(lastLabel && !reminder.el ? 300 : Date.now() < fastUntil ? 1000 : 4000);
    }
  }

  async function keepCountFresh() {
    for (let i = 0; i < 20 && reminder.el; i++) {
      await sleep(1000);
      if (!reminder.el || running) return;
      if (adapter.currentCard() !== reminder.card) return reminder.hide(); // you switched cards
      const n = countNew();
      if (n === 0) return reminder.hide(); // nothing left to add
      reminder.setCount(n);
    }
  }

  // ---------- silent save ----------
  // On a bank's offers page, quietly save the offers of the card on screen so "My offers" stays
  // up to date even on days you don't run PerkIt. Reads only what the page already loaded:
  // no clicks, no scrolling, nothing shown, no requests of its own. Never marks offers as gone
  // (it sees one card, maybe not every offer); only a full run does that.

  async function silentSave(label) {
    const card = { label, index: -1 };
    const info = adapter.cardIdentity(card);
    const { product, last4 } = PerkStore.parseCardLabel(label);
    card.id = await PerkStore.resolveCard({
      bank: adapter.bank,
      label,
      product,
      last4,
      accountKey: await accountKey(info.accountId),
    });
    const records = [...adapter.offerElements().map((e) => adapter.readOffer(e)), ...(adapter.extraRecords?.() || [])]
      .filter((r) => r && r.bankOfferId)
      .map((r) => withCard(r, card));
    if (records.length) await PerkStore.applyScan({ bank: adapter.bank, cardId: card.id, records, complete: false });
    return records.length;
  }

  // Save once per card shown (again if you switch cards). Waits until the card name is the same on
  // two looks in a row and offers are on the page; skips while any run is going (it saves itself).
  async function watchAndSave() {
    await adapter.ready?.(api);
    let saved = null;
    let seen = null;
    const stopAt = Date.now() + 30 * 60 * 1000;
    for (let i = 0; Date.now() < stopAt; i++) {
      await sleep(i < 20 ? 1000 : 4000);
      if (running || starting) continue;
      try {
        if (adapter.signedOut() || !adapter.isOffersPage()) continue;
        const label = adapter.currentCard();
        const settled = label && label === seen;
        seen = label;
        if (!settled || label === saved) continue;
        if (!adapter.offerElements().length && !(adapter.extraRecords?.() || []).length) continue;
        if (await liveRun()) continue; // another tab's run is saving; don't write at the same time
        await sleep(1500); // let late details (bank data) arrive
        if (running || starting || adapter.currentCard() !== label) continue;
        await silentSave(label);
        saved = label;
      } catch {
        // Reading failed (page changed?): try again on the next look.
      }
    }
  }

  // ---------- messages from the popup ----------

  function listen() {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg.cmd === 'ping') {
        reply({
          ok: true,
          bank: adapter.bank,
          onOffersPage: !adapter.signedOut() && adapter.isOffersPage(),
          running,
          version: chrome.runtime.getManifest().version,
        });
        return;
      }
      if (msg.cmd === 'stop') {
        requestStop();
        // Also stop a run that's between pages (no page is running it right now).
        if (!running) {
          PerkStore.getRun().then((r) => r && Promise.all([PerkStore.clearRun(r.token), PerkStore.releaseLock(r.token)]));
          report('stopped', 'Stopped.').catch(() => {});
        }
        reply({ ok: true });
        return;
      }
      if (running || starting) {
        reply({ ok: false, error: 'Already running.' });
        return;
      }
      const problem = pageProblem();
      if (problem) {
        reply({ ok: false, error: problem });
        return;
      }
      if (msg.cmd === 'listCards') {
        adapter.listCards(api).then(
          (cards) => reply({ ok: true, cards }),
          () => reply({ ok: false, error: "Couldn't read your cards." })
        );
        return true; // reply comes later
      }
      if (msg.cmd === 'run') {
        starting = true; // set before any await, so a double-click can't start two runs
        start(msg)
          .then((r) => {
            if (!r.ok) starting = false;
            reply(r);
          })
          .catch((e) => {
            starting = false;
            reply({ ok: false, error: `Could not start (${e.message}).` });
          });
        return true; // reply comes later
      }
    });
  }

  return {
    api,
    register(a) {
      adapter = a;
      listen();
      resume()
        .catch(() => {})
        .then(() => {
          if (running) return;
          watchForNewOffers().catch(() => {});
          watchAndSave().catch(() => {});
        })
        .catch(() => {});
    },
  };
})();
