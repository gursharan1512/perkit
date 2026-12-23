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
//                                  'reloadNext' / 'reloadAgain': PerkIt reloads the page, then runs the
//                                  next step / this same step again
//   loadAll(ctx, card, api)         make every offer visible; returns {complete, loaded?} (loaded: list stopped growing)
//   newOnCards(cards, api)          optional: [{label, ids}] offers not added yet on other cards, asked
//                                   from the bank (Amex, Chase; only with Fast mode on), for the reminder
//   listFromData(ctx, card, api, run) optional: the card's whole list from the bank's own data (no scrolling), or null
//   liveData?                       the bank's data follows adds made by clicking (Wells Fargo), so the
//                                   save step may still use listFromData after clicks
//   offerElements()                 one element per offer
//   offerId(el), readOffer(el)      facts from one offer (no card/bank fields)
//   canAdd(el)                      not added yet, and has an add button
//   addOne(el, api)                 click add; resolve to the added offer's facts, or null
//   extraRecords?()                 offers shown elsewhere on the page (e.g. Amex "Added to Card")
//   sessionStayButton?()            the bank's own "Stay signed in" button, when its time-out warning shows
//   refreshEveryMs?                 a bank with no warning (Amex): reload the page this often during adds
//   newOfferCount?()                offers not added yet on the card shown, from the bank's own data
//                                   (else PerkIt counts the offers on screen that can be added)
//   dataMiss?()                     why listFromData last returned null (a short code, for the health log)
//
// The health log (src/log.js, this computer only) gets each run's result, how many offers Fast mode
// and clicking added, Fast mode falling back, the data path falling back to scrolling, odd saves,
// session events and crashes: the problems PerkIt otherwise works around without a word.

const PerkRunner = (() => {
  let adapter = null;
  let running = false;
  let starting = false; // between "run" and the run really starting (blocks a double-click)
  let stopRequested = false;
  let currentToken = null; // the run this tab is driving
  let currentRun = null;

  // Which browser tab this page is in, so only the tab that started a run ever continues it.
  // Chrome's tab id (from src/background.js) survives reloads, sign-out pages and sign-in; the
  // page's sessionStorage doesn't (banks clear it when they sign you out). sessionStorage is only
  // a fallback if the background can't answer.
  let TAB_ID = null;
  const tabIdReady = (async () => {
    try {
      const r = await chrome.runtime.sendMessage({ cmd: 'whoami' });
      if (r?.tabId != null) return (TAB_ID = `tab-${r.tabId}`);
    } catch {}
    try {
      let id = sessionStorage.getItem('perkit-tab');
      if (!id) sessionStorage.setItem('perkit-tab', (id = Math.random().toString(36).slice(2)));
      TAB_ID = id;
    } catch {}
    return TAB_ID;
  })();

  // Stop pressed in another tab (or the popup) removes this run's lock or replaces the run:
  // notice it here and stop at the next checkpoint.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !running || !currentToken) return;
    const lock = changes[PerkStore.key.lock(adapter.bank)];
    const run = changes[PerkStore.key.run(adapter.bank)];
    if ((lock && lock.newValue?.token !== currentToken) || (run && run.newValue && run.newValue.token !== currentToken)) {
      stopRequested = true;
    }
  });

  class Stop extends Error {}
  class PageProblem extends Error {}
  class SignedOut extends PageProblem {}

  // After a sign-out, a run waits this long for you to sign in again, then gives up.
  const SIGN_IN_WAIT_MS = PerkStore.SIGN_IN_WAIT_MS;

  const FAILS_BEFORE_SKIPPING_CARD = 3;
  const STALE_DAYS = 7; // a "not added" offer not seen in full runs for this long is gone (see applyScan)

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

  // Banks sign you out after some minutes without YOUR mouse/keyboard; PerkIt's work doesn't count.
  // During a run you started, answer the bank's own "Your session is about to end" warning the way
  // you would: press its "Stay signed in" / "Continue Session". Never when no run is going.
  let lastStay = 0;
  async function keepSignedIn() {
    if (!running || !adapter.sessionStayButton || Date.now() - lastStay < 5000) return;
    const button = adapter.sessionStayButton();
    if (!button) return;
    lastStay = Date.now();
    button.click();
    PerkLog.count(adapter.bank, 'session.stay');
    await sleep(1500);
  }

  async function checkpoint(ctx, card) {
    if (stopRequested) throw new Stop();
    await keepSignedIn();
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
      this.stopClosing?.(); // a previous "close in 5 s" doesn't apply to new text (e.g. the next run)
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
    closeSoon(ms) {
      const el = this.el;
      if (!el) return;
      let timer = null;
      const later = () => {
        clearTimeout(timer);
        timer = setTimeout(() => (el.matches(':hover') ? later() : el === this.el && this.hide()), ms);
      };
      const hold = () => clearTimeout(timer);
      el.addEventListener('mouseenter', hold);
      el.addEventListener('mouseleave', later);
      this.stopClosing = () => {
        clearTimeout(timer);
        el.removeEventListener('mouseenter', hold);
        el.removeEventListener('mouseleave', later);
        this.stopClosing = null;
      };
      later();
    },
    hide() {
      this.el?.remove();
      this.el = null;
    },
  };

  // autoClose: a run that finished with nothing to look at ("Added 8 offers.") closes its box by
  // itself after 5 s (kept while the mouse is on it). Problems and stops stay until you close them.
  async function report(state, text, autoClose = false, extra = null) {
    banner.update(text, state !== 'running');
    if (autoClose) banner.closeSoon(5000);
    await PerkStore.setStatus(state, text, adapter.bank, extra);
  }

  function requestStop() {
    stopRequested = true;
  }

  // Fast mode: ask the bank's page script (src/page/<bank>-listen.js) to do one thing.
  // Messages go as text events on this page only; resolves { ok, ... } or { ok: false } on time-out.
  let pageSeq = 0;
  function pageCall(event, cmd, payload = {}, timeout = 25000) {
    return new Promise((resolve) => {
      const id = `p${++pageSeq}`;
      const done = (r) => {
        document.removeEventListener(`${event}-result`, on);
        clearTimeout(timer);
        resolve(r);
      };
      const on = (e) => {
        try {
          const r = typeof e.detail === 'string' && e.detail.length < 5_000_000 ? JSON.parse(e.detail) : null;
          if (r?.id === id) done(r);
        } catch {}
      };
      const timer = setTimeout(() => done({ ok: false, error: 'timeout' }), timeout);
      document.addEventListener(`${event}-result`, on);
      document.dispatchEvent(new CustomEvent(event, { detail: JSON.stringify({ id, cmd, ...payload }) }));
    });
  }

  // Has this page been open long enough that the bank wants a refresh (adapter.refreshEveryMs)?
  const dueForRefresh = () => !!adapter.refreshEveryMs && Date.now() - performance.timeOrigin > adapter.refreshEveryMs;

  // Fast mode's last result on this bank, kept so it can be checked afterwards (just a word and
  // a time: no card or offer details). If it fell back to clicking, the progress box says so.
  async function fastNote(ctx, why) {
    const { fastLast = {} } = await chrome.storage.local.get('fastLast');
    fastLast[adapter.bank] = { why: String(why).slice(0, 160), at: Date.now() };
    await chrome.storage.local.set({ fastLast });
    if (/^ok/.test(why)) {
      // Fast mode worked, but left some offers for clicking on purpose (Chase: "ok 2; left 1 not in data"): keep why.
      const left = String(why).split('; left ')[1];
      if (left) {
        if (currentRun) currentRun.fastLeft = PerkLog.clean([currentRun.fastLeft, left].filter(Boolean).join(', '), 60);
        await PerkLog.info(adapter.bank, 'fast.left', left);
      }
      return PerkLog.count(adapter.bank, 'fast.ok');
    }
    if (currentRun) currentRun.fastWhy ||= PerkLog.clean(why, 60); // the first reason, for the finish message and the log
    await PerkLog.warn(adapter.bank, 'fast.fallback', why);
    await report('running', `${ctx.prefix}Fast mode didn't work here, so adding by clicking…`);
  }

  // "Read full terms": how many offers' terms were read, and a warning if some couldn't be.
  function logDetails(read, fails) {
    if (read) PerkLog.count(adapter.bank, 'details.read', read);
    if (fails) return PerkLog.warn(adapter.bank, 'details.fail', `${fails} of ${read + fails} not read`);
  }

  // Self-check: try each offer id with a dry add (fn(id) -> the page script's answer; nothing is sent).
  // Counts only, with why some wouldn't work ("bad id aa99", "click: not in list", …).
  async function dryEach(ids, fn) {
    const out = { offers: ids.length, wouldAdd: 0, wouldNot: {} };
    for (const id of ids.slice(0, 400)) {
      const r = await fn(id);
      if (r?.ok && r.dry) out.wouldAdd++;
      else {
        const why = PerkLog.clean(String(r?.missing ? `click: ${r.reason || ''}` : r?.error || (r?.ok ? 'sent?!' : `status ${r?.status ?? '?'}`))).slice(0, 60);
        out.wouldNot[why] = (out.wouldNot[why] || 0) + 1;
      }
    }
    return out;
  }

  const api = { sleep, waitFor, pause, humanPause, checkpoint, report, visible, pageCall, dueForRefresh, fastNote, logDetails, dryEach };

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
    if (run.fastDone === card.label) return; // Fast mode already added this card's offers
    // The bank's own data says every offer on this card is added (e.g. right after Fast mode):
    // nothing to click, so no scrolling through the page to find that out.
    const known = await adapter.listFromData?.(ctx, card, api, run);
    if (known && known.every((r) => r.status === 'added')) return;
    await report('running', `${ctx.prefix}Loading offers…`);
    await adapter.loadAll(ctx, card, api);

    const budget = run.budget ?? Infinity;
    const todo = Math.min(adapter.offerElements().filter(adapter.canAdd).length, budget);
    // Developer switch, not in the UI (for testing Fast mode without using up offers):
    // chrome.storage.local.set({ dev: { fastOnly: true } }). With it, a Fast mode run that would
    // click the rest stops instead, so the offers stay for the next try. Users never see it.
    if (run.fast && todo > 0) {
      const { dev = {}, fastLast = {} } = await chrome.storage.local.get(['dev', 'fastLast']);
      if (dev.fastOnly) {
        await PerkLog.warn(adapter.bank, 'fast.devStop', `${todo} left`);
        throw new PageProblem(`Developer test: Fast mode left ${todo} offers, so PerkIt stopped instead of clicking. Fast mode said: ${fastLast[adapter.bank]?.why || 'nothing'}`);
      }
    }
    const tried = new Set();
    let added = 0;
    let failsInRow = 0;

    while (added < todo && tried.size < budget) {
      // No time-out warning to answer (Amex): reload the page every few minutes during long adds.
      // A page load is ordinary bank activity; the run carries on with this same step after it.
      if (dueForRefresh()) {
        PerkLog.count(adapter.bank, 'session.refresh');
        return 'reload';
      }
      await checkpoint(ctx, card);
      const el = adapter.offerElements().find((e) => adapter.canAdd(e) && !tried.has(adapter.offerId(e)));
      if (!el) break;
      tried.add(adapter.offerId(el));
      const { merchant } = adapter.readOffer(el);
      await report('running', `${ctx.prefix}Adding ${added + 1} of ${todo}: ${merchant}`);

      el.scrollIntoView({ block: 'center' });
      await pause(ctx, card, pace('beforeClick'));
      await checkpoint(ctx, card);
      run.clickedHere = true; // the page changed under the bank's data: save the list from the page
      const rec = await adapter.addOne(el, api);

      if (rec) {
        added++;
        failsInRow = 0;
        await recordAdded(card, rec, run, 'click');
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
    // The bank's own data, if it has the whole list (Chase, Citi, Amex): no scrolling. Else scroll and read the page.
    const tryData = !!adapter.listFromData && (!run.clickedHere || adapter.liveData);
    const fromData = (tryData && (await adapter.listFromData(ctx, card, api, run))) || null;
    // Which way the list was read: the bank's data (quick), or scrolling the page, and why.
    if (adapter.listFromData) {
      PerkLog.count(adapter.bank, fromData ? 'data.used' : !tryData ? 'data.skip.clicked' : `data.miss.${adapter.dataMiss?.() || 'unknown'}`);
    }
    const load = fromData ? { complete: true } : await adapter.loadAll(ctx, card, api);
    if (!load.complete && !load.loaded) PerkLog.count(adapter.bank, 'load.incomplete'); // the page's list never settled
    await checkpoint(ctx, card);
    const records = (
      fromData || [...adapter.offerElements().map((e) => adapter.readOffer(e)), ...(adapter.extraRecords?.() || [])]
    ).map((r) => withCard(r, card));
    if (!records.length) {
      run.cardNote ||= adapter.noOffersNote?.(card) || `No offers found on ${card.label}.`;
      run.skipRest = true;
      return;
    }
    const saved = await PerkStore.applyScan({
      bank: adapter.bank,
      cardId: card.id,
      records,
      complete: !!load.complete,
      // The whole list loaded but can't be proven complete (Amex): "not added" offers unseen for a week are gone.
      ...(!load.complete && load.loaded && { staleBefore: PerkStore.daysFromToday(-STALE_DAYS) }),
    });
    await logScan(records, saved, load, !!fromData);
  }

  // Does this save look right? Offers with no end date or deal, or many offers going missing at
  // once (a page that didn't fully load, or a bank change PerkIt misreads), are worth a look.
  // Only offers not added yet are checked for a deal and an end date: some banks show added offers
  // with just a name (Amex's "Added to Card" strip).
  async function logScan(records, saved, load, fromData) {
    const n = records.length;
    const open = records.filter((r) => r.status !== 'added');
    const noExpiry = open.filter((r) => !r.expiry?.date).length;
    const noDeal = open.filter((r) => !r.deal).length;
    const gone = (saved?.missing || 0) + (saved?.ended || 0);
    const odd = (open.length >= 5 && noExpiry > open.length / 2) || noDeal > Math.max(2, open.length / 5) || gone > Math.max(5, (saved?.before || 0) * 0.3);
    const text = `${n} offers, ${noExpiry} no end date, ${noDeal} no deal, ${saved?.missing || 0} missing, ${saved?.ended || 0} ended, ${fromData ? 'from data' : load.complete ? 'page, complete' : 'page, not complete'}`;
    if (odd) await PerkLog.warn(adapter.bank, 'scan.odd', text);
    else await PerkLog.count(adapter.bank, 'scan.ok');
  }

  // One offer added (by a click, or by a bank's Fast mode). Counted and saved right away, so a
  // sign-out in the middle of a step doesn't lose it.
  // via: 'click' (the add step) or 'fast' (a bank's Fast mode step), kept on the offer and counted
  // per run, so Fast mode quietly falling back to clicking shows up.
  async function recordAdded(card, rec, run, via = 'fast') {
    run.addedHere = (run.addedHere || 0) + 1;
    run.totalAdded++;
    if (via === 'click') run.clickAdded = (run.clickAdded || 0) + 1;
    else run.fastAdded = (run.fastAdded || 0) + 1;
    if (run.budget != null) run.budget--;
    await PerkStore.saveAdded({ ...withCard(rec, card), addedVia: via });
    await PerkStore.setRun(run); // the counts survive Fast mode's page reload
  }
  api.recordAdded = (card, rec, run) => recordAdded(card, rec, run, 'fast'); // adapters add only in Fast mode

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
    await tabIdReady;
    const lock = await PerkStore.takeLock(adapter.bank, token);
    if (lock !== true) {
      const error =
        lock === 'max'
          ? `PerkIt is already running on ${PerkStore.MAX_PARALLEL} banks. Start ${adapter.name} when one of them finishes.`
          : `PerkIt is already running ${adapter.name} in another tab. Wait for it to finish, or press Stop there.`;
      return { ok: false, error };
    }
    const valid = (opts.cards || []).filter((c) => c && typeof c.label === 'string' && c.label && Number.isInteger(c.index));
    const run = {
      token,
      bank: adapter.bank,
      mode: opts.mode,
      details: !!opts.details,
      fast: !!opts.fast && !!adapter.step_fastAdd, // opt-in, only banks that have it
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
    await tabIdReady;
    const run = await PerkStore.getRun(adapter.bank);
    if (!run) return;
    const stale = !(await PerkStore.runIsLive(adapter.bank));
    // Another tab's run: leave it alone. Only tidy up once it has been quiet for 30 minutes
    // (its tab may be on the bank's sign-in page, which PerkIt doesn't run on).
    if (!TAB_ID || run.tabId !== TAB_ID) {
      if (stale && quietFor(run) > SIGN_IN_WAIT_MS) await dropRun(run);
      return;
    }
    if (run.signedOutAt) return continueAfterSignIn(run.token);
    if (stale) {
      // This tab's run was cut off: the page reloaded (often the bank signing you out), or it was
      // on its way to another page. Recent: carry on, or wait for you to sign in. Old: drop it.
      if (quietFor(run) > SIGN_IN_WAIT_MS) return dropRun(run);
      await adapter.ready?.(api);
      if (adapter.signedOut()) return waitForSignIn(run);
      if ((await PerkStore.takeLock(adapter.bank, run.token)) !== true) return waitForSignIn(run);
    } else await adapter.ready?.(api);
    await drive(run);
  }

  // How long a saved run has been quiet (no step saved, no heartbeat).
  const quietFor = (run) => Date.now() - (run.savedAt || run.startedAt || 0);

  async function dropRun(run) {
    await PerkStore.clearRun(adapter.bank, run.token);
    await logRun(run, 'cut-off');
    const status = await PerkStore.getStatus(adapter.bank);
    if (status?.state === 'running' || status?.state === 'waiting') {
      await PerkStore.setStatus('stopped', 'Your last run stopped before it finished. Press Add offers to continue; offers already added are skipped.', adapter.bank);
    }
  }

  // Keep the run and wait for you to sign in (continueAfterSignIn also waits for a free place).
  async function waitForSignIn(run) {
    run.signedOutAt = Date.now();
    run.step = 0;
    await PerkStore.setRun(run);
    await PerkStore.setStatus(
      'waiting',
      `${adapter.name} signed you out. Sign in again and PerkIt will continue where it stopped (added ${run.totalAdded} so far).`,
      adapter.bank
    );
    return continueAfterSignIn(run.token);
  }

  // Watch for you to sign back in (the page may or may not reload), then carry on with the
  // same card from its first step. Offers already added are skipped as usual.
  let watchingSignIn = false;
  async function continueAfterSignIn(token) {
    if (watchingSignIn) return;
    watchingSignIn = true;
    try {
      for (;;) {
        const run = await PerkStore.getRun(adapter.bank);
        if (!run || run.token !== token || !run.signedOutAt) return; // stopped, or replaced by a new run
        if (Date.now() - run.signedOutAt > SIGN_IN_WAIT_MS) {
          await PerkStore.clearRun(adapter.bank, token);
          await logRun(run, 'signin-timeout');
          await report('stopped', [`Stopped: you weren't signed back in to ${adapter.name} within 30 minutes. Added ${run.totalAdded}.`, ...run.lines].join('\n'));
          return;
        }
        if (!adapter.signedOut()) {
          await sleep(2000); // let the page settle after signing in
          if (adapter.signedOut()) continue;
          const lock = await PerkStore.takeLock(adapter.bank, token);
          if (lock !== true) {
            // Signed in, but no free place right now (another tab took this bank, or two other
            // banks are running): keep waiting and say why, instead of quietly giving up.
            if (lock === 'busy') return; // this bank is running in another tab: that run carries on
            // Signed in and waiting only for a free place: keep the 30-minute sign-in clock from
            // running out (refreshed once a minute), so the run doesn't give up while waiting.
            if (Date.now() - run.signedOutAt > 60 * 1000) {
              run.signedOutAt = Date.now();
              await PerkStore.setRun(run);
            }
            if (!run.toldFull) {
              run.toldFull = true;
              await PerkStore.setRun(run);
              await report('waiting', `Signed in. PerkIt is already running on ${PerkStore.MAX_PARALLEL} banks; ${adapter.name} continues when one of them finishes.`);
            }
            await sleep(5000);
            continue;
          }
          delete run.toldFull;
          delete run.signedOutAt;
          run.step = 0;
          await PerkStore.setRun(run);
          PerkLog.count(adapter.bank, 'run.resumed');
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
    const heartbeat = setInterval(() => PerkStore.beatLock(adapter.bank, run.token), 20000);
    let waitingForSignIn = false;
    await PerkStore.beatLock(adapter.bank, run.token);
    let navigating = false;
    let result = 'error';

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

          if (name === 'add') {
            if ((await stepAdd(ctx, card, run)) === 'reload') {
              await PerkStore.setRun(run); // same step: it continues after the reload
              navigating = true;
              await report('running', `${ctx.prefix}Refreshing the page so ${adapter.name} keeps you signed in…`);
              location.reload();
              return;
            }
          }
          else if (name === 'scan') await stepScan(ctx, card, run);
          else if (name === 'identify') await identify(ctx, card);
          else {
            const r = await adapter[`step_${name}`](ctx, card, api, run);
            if (r === 'reloadAgain' || r === 'reloadNext') {
              // Fast mode: reload the page (saved first), then run this same step again or the next one.
              if (r === 'reloadNext') run.step++;
              await PerkStore.setRun(run);
              navigating = true;
              location.reload();
              return;
            }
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
        const name = PerkOffers.cardName(PerkStore.parseCardLabel(card.label).product || card.label);
        if (run.cardNote) run.hadNote = true; // a problem worth showing even with one card
        if (run.cardNote) {
          run.notes = (run.notes || 0) + 1;
          PerkLog.warn(adapter.bank, 'card.note', noteCode(run.cardNote, run));
        }
        run.lines.push(run.cardNote || (run.mode === 'add' ? `${name}: added ${run.addedHere || 0}` : `${name}: list updated`));
        run.cardNote = run.addedHere = run.detailsRead = run.fastDone = run.fastOff = run.clickedHere = undefined;
        run.skipRest = false;

        if (run.budget != null && run.budget <= 0) {
          run.i = run.cards.length; // test limit reached
          break;
        }
        if (run.i < run.cards.length - 1) await cardPause(ctx);
      }

      const s = (x) => `${x} offer${x === 1 ? '' : 's'}`;
      // Fast mode: say whether it did the adding, so a quiet fall back to clicking gets noticed.
      const allFast = run.fast && run.fastAdded > 0 && !run.clickAdded && !run.fastWhy;
      const someFast = run.fast && run.fastAdded > 0 && run.clickAdded > 0 && !run.fastWhy; // a few left for clicking on purpose
      const head =
        run.mode === 'scan' ? 'Your list is up to date.'
        : `Added ${s(run.totalAdded)}${allFast ? ' with Fast mode' : someFast ? ` (${run.fastAdded} with Fast mode)` : ''}.`;
      const fastLine =
        run.mode === 'add' && run.fast && run.fastWhy
          ? run.clickAdded
            ? "Fast mode didn't work this time, so PerkIt added them by clicking."
            : "Fast mode didn't work this time."
          : null;
      // Saving is off (a newer PerkIt wrote the data): the adds happened at the bank, but say the list wasn't saved.
      const saveLine = PerkStore.readOnly ? "PerkIt couldn't save your list: a newer version of PerkIt saved your data. Update PerkIt." : null;
      const extra = [fastLine, saveLine].filter(Boolean);
      // One card: the head says it all. Several: one short line per card.
      result = 'done';
      await report('done', [head, ...extra, ...(run.cards.length > 1 || run.hadNote ? run.lines : [])].join('\n'), !run.hadNote && !extra.length, {
        added: run.totalAdded,
        problems: !!(run.hadNote || extra.length),
      });
    } catch (err) {
      result = err instanceof Stop ? 'stopped' : err instanceof SignedOut ? 'signed-out' : err instanceof PageProblem ? 'page-problem' : 'crash';
      // SignedOut is a kind of PageProblem: test it first.
      if (err instanceof SignedOut) PerkLog.info(adapter.bank, 'run.signedOut');
      else if (err instanceof PageProblem) PerkLog.warn(adapter.bank, 'run.pageProblem', noteCode(err.message, run));
      else if (!(err instanceof Stop)) PerkLog.crash(adapter.bank, 'run', err);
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
      if (!navigating && !waitingForSignIn) await logRun(run, result);
      if (!navigating) {
        await adapter.cleanup?.().catch(() => {});
        if (!waitingForSignIn) await PerkStore.clearRun(adapter.bank, run.token).catch(() => {});
        await PerkStore.releaseLock(adapter.bank, run.token).catch(() => {});
      }
      running = false;
      currentToken = null;
      currentRun = null;
      if (waitingForSignIn) continueAfterSignIn(run.token); // the page may not reload after signing in
    }
  }

  // A finished run, in the health log (counts only).
  function logRun(run, result) {
    return PerkLog.run(adapter.bank, {
      mode: run.mode,
      result,
      added: run.totalAdded,
      fast: run.fastAdded,
      click: run.clickAdded,
      fastTried: !!run.fast,
      fastWhy: run.fastWhy,
      fastLeft: run.fastLeft,
      limit: run.limit,
      cards: run.cards?.length,
      ms: Date.now() - (run.startedAt || Date.now()),
      notes: run.notes,
    });
  }

  // A card note or page problem as a short code for the log: the sentence without the run's card
  // names and without the quoted pop-up text.
  function noteCode(text, run) {
    let t = String(text).replace(/\("[^"]*"\)|"[^"]*"/g, '"…"');
    const names = (run?.cards || []).flatMap((c) => [c.label, PerkStore.parseCardLabel(c.label).product]).filter((x) => x && x.length > 2);
    for (const n of names.sort((a, b) => b.length - a.length)) t = t.split(n).join('<card>');
    return PerkLog.clean(t, 90);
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
  // Only reads the page (and, with Fast mode on, may ask the bank which offers your other cards
  // have: Amex). Nothing is added until you press a button. At most once a day per card; can be
  // turned off (here or in the popup).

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
  // This bank's run (other banks can run at the same time; they don't matter here).
  async function liveRun() {
    const run = await PerkStore.getRun(adapter.bank);
    if (!run) return null;
    if (run.signedOutAt) {
      if (Date.now() - run.signedOutAt <= SIGN_IN_WAIT_MS) return run;
    } else if (await PerkStore.runIsLive(adapter.bank)) return run;
    else if (quietFor(run) <= SIGN_IN_WAIT_MS) return run; // cut off recently: its tab may continue it
    await dropRun(run); // its last "Adding 34 of 80…" message is replaced too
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
  // Offers not added yet on your other ticked cards, asked once per card per page (adapter.newOnCards).
  const otherNew = new Map(); // card label -> Promise<ids[] | null>
  // Each result: { card, ids, known } (known = false: the bank couldn't be asked yet; asked again later).
  const otherFails = new Map(); // card label -> { n, at }: failed asks on this page
  async function newOnOtherCards(cards) {
    const due = (c) => {
      const f = otherFails.get(c.label);
      return !f || (f.n < 5 && Date.now() - f.at > 15000);
    };
    const todo = cards.filter((c) => !otherNew.has(c.label) && due(c));
    if (todo.length) {
      // A failure here means the reminder counts only this card (the adapter logs failed requests).
      const all = adapter.newOnCards(todo, api).catch((e) => (PerkLog.daily(adapter.bank, 'warn', 'reminder.others', e?.message), null));
      for (const c of todo) {
        const p = all.then((r) => r?.find((x) => x.label === c.label)?.ids || null);
        otherNew.set(c.label, p);
        p.then((ids) => {
          if (ids != null || otherNew.get(c.label) !== p) return;
          otherNew.delete(c.label); // couldn't ask (e.g. the page wasn't ready): try again later
          otherFails.set(c.label, { n: (otherFails.get(c.label)?.n || 0) + 1, at: Date.now() });
        });
      }
    }
    return Promise.all(
      cards.map(async (c) => {
        const ids = otherNew.has(c.label) ? await otherNew.get(c.label) : null;
        return { card: c, ids: ids || [], known: ids != null };
      })
    );
  }

  async function maybeRemind() {
    if (running || starting || reminder.el) return false;
    if (adapter.signedOut() || !adapter.isOffersPage() || pageProblem()) return false;
    const { prefs = {}, reminderDismissed = {} } = await chrome.storage.local.get(['prefs', 'reminderDismissed']);
    const status = await PerkStore.getStatus(adapter.bank);
    if (prefs.reminders === false || (await liveRun())) return false;
    // Just FINISHED here: banks (Amex) often show a few new offers right after adding; don't nag.
    // A run you stopped, one that hit a problem, or one that added nothing doesn't count: offers may still be waiting.
    // (Statuses from before 0.27.6 have no counts: go by their first line, "Added 3 offers." vs "Added 0 offers.")
    const cleanAdd = status?.added == null ? /^Added [1-9]\d* offers?( with Fast mode)?\.$/.test(String(status?.text || '').split('\n')[0]) && !/\n/.test(status?.text || '') : status.added > 0 && !status.problems;
    if (status?.state === 'done' && cleanAdd && status.at && Date.now() - status.at < 15 * 60 * 1000) return false;

    const label = adapter.currentCard();
    const settled = label && label === lastLabel; // same card name on two checks in a row
    lastLabel = label;
    const n = countNew();
    if (!settled) return false;
    const key = `${adapter.bank}|${label}`;
    const today = PerkStore.ymd();
    if (reminderDismissed[key] === today) return false;

    const mine = await chosenCards();
    const others = mine.filter((c) => c.label !== label);
    const strip = ({ on, ...c }) => c;
    const thisCard = strip(mine.find((c) => c.label === label) || { label, index: -1 });
    const ticked = others.filter((c) => c.on).map(strip);
    // Card name without the digits ("Freedom Unlimited"), unless you have two cards with that name.
    const nameOf = (l) => {
      const product = PerkStore.parseCardLabel(l).product || l;
      const twin = mine.some((c) => c.label !== l && PerkStore.parseCardLabel(c.label).product === product);
      return PerkOffers.cardName(twin ? l : product);
    };
    // Your other ticked cards' offers not added yet (Amex, with Fast mode on). The same offer on
    // two cards counts once: adding it to one usually takes it off the other.
    let withNew = [];
    let more = 0;
    let pending = false; // some other cards couldn't be asked yet
    const show = () => {
      showReminder({
        key,
        today,
        label: nameOf(label),
        n,
        more,
        moreNames: withNew.map((c) => nameOf(c.label)),
        all: n === 0 ? withNew : ticked.length ? [thisCard, ...ticked] : null,
        thisCard,
      });
      reminder.card = label;
      reminder.more = more;
      reminder.othersOnly = n === 0;
      reminder.pending = pending;
    };
    const took = (res) => {
      const found = res.filter((x) => x.ids.length);
      const before = `${more}|${withNew.map((c) => c.label)}`;
      withNew = found.map((x) => x.card);
      more = new Set(found.flatMap((x) => x.ids)).size;
      pending = res.some((x) => !x.known);
      return before !== `${more}|${withNew.map((c) => c.label)}`; // changed
    };
    const asksOthers = !!(adapter.newOnCards && prefs.fast?.[adapter.bank] && ticked.length);
    // Ask about your other cards (again) and update the box shown for this card if their count changed.
    const update = (res) => {
      const changed = took(res);
      if (!reminder.el || reminder.card !== label || running || starting || adapter.currentCard() !== label) return;
      if (changed) {
        reminder.hide();
        show();
      } else reminder.pending = pending;
    };
    if (asksOthers) {
      const asking = newOnOtherCards(ticked);
      if (n > 0) {
        // This card has offers to add: show the box now, and add your other cards' counts when the
        // bank answers (asking about each card can take several seconds).
        pending = true;
        show();
        reminder.askOthers = () => newOnOtherCards(ticked).then(update);
        asking.then(update).catch(() => {});
        return true;
      }
      const res = await asking;
      if (running || starting || reminder.el || adapter.currentCard() !== label) return false;
      took(res);
    }
    if (n === 0 && more === 0) return false;
    show();
    reminder.askOthers = asksOthers ? () => newOnOtherCards(ticked).then(update) : null;
    return true;
  }

  function showReminder({ key, today, label, n, more = 0, moreNames = [], all, thisCard }) {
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
      `<div data-t style="color:${t.fg};white-space:pre-line"></div>` +
      '<div>' + (n === 0 ? btn('all', true) : all ? btn('all', true) + btn('one') : btn('one', true)) + '</div>' +
      `<button data-a="off" style="display:block;margin-top:10px;padding:0;border:0;background:none;color:${t.muted};text-decoration:underline;cursor:pointer;font:12px/1.3 ${FONT}">Turn off these reminders</button>`;
    const offers = (k) => `${k} offer${k === 1 ? '' : 's'}`;
    const names = moreNames.length <= 2 ? moreNames.join(' and ') : `${moreNames.slice(0, -1).join(', ')} and ${moreNames.at(-1)}`;
    reminder.setCount = (count) =>
      (el.querySelector('[data-t]').textContent =
        count && more
          ? `${offers(count)} not added yet on ${label}.\n${more} more on your other card${moreNames.length === 1 ? '' : 's'}.`
          : count
            ? `${offers(count)} not added yet on ${label}.`
            : `${offers(more)} not added yet on ${names}.`);
    reminder.setCount(n);
    const set = (a, text) => el.querySelector(`[data-a="${a}"]`) && (el.querySelector(`[data-a="${a}"]`).textContent = text);
    set('all', n === 0 ? 'Add them' : 'Add for all cards'); // n = 0: the other cards with offers; else every ticked card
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
      // Same Fast mode setting as the popup's "Add offers" (set per bank in the popup).
      const { prefs = {} } = await chrome.storage.local.get('prefs');
      const fast = !!prefs.fast?.[adapter.bank];
      const r = await start({ mode: 'add', cards, details: true, fast }).catch((e) => ({ ok: false, error: e.message }));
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
        if (reminder.el) {
          // A box is shown: you switched cards (look again, for the new card), or other cards' counts
          // are still unknown (ask again, at most every 15 s).
          if (adapter.currentCard() !== reminder.card) {
            reminder.hide();
            fastUntil = Date.now() + 20000;
          } else if (reminder.pending && reminder.askOthers && Date.now() - (reminder.askedAt || 0) > 15000) {
            reminder.askedAt = Date.now();
            reminder.askOthers().catch(() => {});
          }
        } else if (onOffers && (await maybeRemind())) {
          reminder.askedAt = Date.now();
          await keepCountFresh();
          continue;
        }
      } catch (e) {
        PerkLog.daily(adapter.bank, 'warn', 'reminder.fail', e?.message);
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
      if (reminder.othersOnly) {
        // Shown before this card's offers were drawn? Once they are, show the full box instead.
        if (countNew() > 0) {
          reminder.hide();
          if (!(await maybeRemind())) return;
        }
        continue;
      }
      const n = countNew();
      if (n === 0) {
        if (!reminder.more) return reminder.hide(); // nothing left to add
        continue;
      }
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
        if (await liveRun()) continue; // this bank's run (in another tab) is saving it already
        await sleep(1500); // let late details (bank data) arrive
        if (running || starting || adapter.currentCard() !== label) continue;
        if (await silentSave(label)) PerkLog.count(adapter.bank, 'silentSave.ok');
        saved = label;
      } catch (e) {
        // Reading failed (page changed?): try again on the next look. Logged (listed once a day).
        PerkLog.daily(adapter.bank, 'warn', 'silentSave.fail', e?.message);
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
          PerkStore.getRun(adapter.bank).then(
            (r) => r && Promise.all([PerkStore.clearRun(adapter.bank, r.token), PerkStore.releaseLock(adapter.bank, r.token)])
          );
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
          (cards) => {
            // On the offers page with no cards found: the bank's card menu may have changed.
            if (!cards?.length && adapter.isOffersPage() && !adapter.signedOut()) PerkLog.daily(adapter.bank, 'warn', 'cards.none');
            reply({ ok: true, cards });
          },
          (e) => {
            PerkLog.daily(adapter.bank, 'warn', 'cards.fail', e?.message);
            reply({ ok: false, error: "Couldn't read your cards." });
          }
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

  // ---------- self-check (read-only) ----------
  // What a run relies on, checked without adding anything: the page, the bank's data against the
  // screen, Fast mode as a dry run (every offer checked up to the add request; nothing is sent) and
  // the reminder. Asked for with a "perkit:self-check" page event; the answer ("perkit:self-check-result")
  // has counts and short codes only, card digits masked. For testing PerkIt on real bank pages.
  const pageSeen = new Set(); // page-script health codes seen on this page
  let lastCheck = 0;
  async function selfCheck() {
    const out = { bank: adapter.bank, version: chrome.runtime.getManifest().version, running, starting };
    const part = async (name, f) => {
      try {
        out[name] = await f();
      } catch (e) {
        out[name] = { crash: PerkLog.clean(e?.message || String(e)).slice(0, 120) };
      }
    };
    const label = adapter.currentCard?.() || null;
    await part('page', () => ({
      signedOut: adapter.signedOut(),
      offersPage: adapter.isOffersPage(),
      card: label && PerkLog.clean(label),
      newOnScreen: adapter.newOfferCount?.() ?? null,
      pageScriptProblems: [...pageSeen],
    }));
    if (running || starting || out.page.signedOut || !out.page.offersPage) return out;
    const cards = await chosenCards();
    const card = cards.find((c) => c.label === label);
    out.page.cardKnown = !!card;
    out.page.cards = cards.length;
    out.page.cardsTicked = cards.filter((c) => c.on).length;
    const quiet = { ...api, checkpoint: async () => {}, report: async () => {} };
    await part('data', async () => {
      if (!adapter.listFromData) return null;
      const list = await adapter.listFromData({ prefix: '' }, card || { label, index: -1 }, quiet, { mode: 'check', fast: true, lines: [] });
      const els = adapter.offerElements();
      const screen = els.map((e) => adapter.readOffer(e));
      const ids = new Set((list || []).map((r) => r.bankOfferId));
      const open = (list || []).filter((r) => r.status !== 'added');
      return {
        offers: list ? list.length : null,
        miss: list ? null : adapter.dataMiss?.() || 'unknown',
        open: open.length,
        openNoDeal: open.filter((r) => !r.deal).length,
        openNoEnd: open.filter((r) => !r.expiry?.date).length,
        onScreen: els.length,
        onScreenToAdd: els.filter((e) => adapter.canAdd(e)).length,
        onScreenNotInData: list ? screen.filter((r) => r?.bankOfferId && !ids.has(r.bankOfferId)).length : null,
        onScreenNoName: screen.filter((r) => !r?.merchant).length,
      };
    });
    await part('fast', async () => (adapter.fastDry ? adapter.fastDry(quiet, card || { label, index: -1 }) : null));
    out.reminder = {
      shown: !!reminder.el,
      card: reminder.card ? PerkLog.clean(reminder.card) : null,
      text: reminder.el ? PerkLog.clean(reminder.el.innerText.replace(/\s+/g, ' ').trim(), 200) : null,
      otherCardsPending: !!reminder.pending,
    };
    return out;
  }

  return {
    api,
    register(a) {
      adapter = a;
      listen();
      // The bank page script (src/page/*-listen.js) saw data it can't read: a short code, logged
      // once per page (and listed once a day).
      document.addEventListener('perkit:page-health', (e) => {
        const code = typeof e.detail === 'string' ? e.detail : '';
        // Only the codes PerkIt's page scripts send (any script on the page can send this event).
        if (!['parse', 'unknown', 'noStore'].includes(code) || pageSeen.has(code)) return;
        pageSeen.add(code);
        PerkLog.daily(a.bank, 'warn', `page.${code}`);
      });
      document.dispatchEvent(new CustomEvent('perkit:page-health-request'));
      document.addEventListener('perkit:self-check', () => {
        if (Date.now() - lastCheck < 10000) return; // at most every 10 s (any script on the page can ask)
        lastCheck = Date.now();
        selfCheck()
          .catch((e) => ({ crash: PerkLog.clean(e?.message || String(e)).slice(0, 120) }))
          .then((r) => document.dispatchEvent(new CustomEvent('perkit:self-check-result', { detail: JSON.stringify(r) })));
      });
      // These keep going on their own; a crash in one is logged (src/log.js), not shown.
      const logged = (where) => (e) => PerkLog.crash(a.bank, where, e);
      resume()
        .catch(logged('resume'))
        .then(() => {
          if (running) return;
          watchForNewOffers().catch(logged('reminder'));
          watchAndSave().catch(logged('silentSave'));
        })
        .catch(logged('start'));
    },
  };
})();
