// PerkIt's health log: how runs went, kept ONLY on this computer (chrome.storage.local), so a
// problem PerkIt works around quietly (Fast mode falling back to clicking, a bank's page or data
// changing, a save that looks wrong) can be noticed and fixed. Never sent anywhere. You can see it
// in the popup (Health) and copy it into a bug report yourself.
//
// What goes in: short codes, counts and times. No store names, card names or digits, page text,
// tokens or addresses. Free text (an error message) is cut short and long numbers become "#".
//
//   health:<bank>  { runs: [last 10 runs], events: [last 100], counts: { code: n } }
//   health:app     the same, for things not tied to one bank (background, popup)
//   healthSeen     when you last opened Health in the popup (the warning dot is for newer warnings)
//
// One writer: pages and the popup send their log lines to PerkIt's background (src/background.js),
// which writes them one at a time, so two tabs (or a run and a reminder) never overwrite each
// other's lines. If the background can't be reached, the page writes itself.

const PerkLog = {
  MAX_EVENTS: 100,
  MAX_RUNS: 10,
  MAX_CODES: 200,
  key: (bank) => `health:${bank || 'app'}`,

  // Short, with no long numbers (card endings, account ids, offer ids) and no addresses.
  clean(s, n = 100) {
    return String(s ?? '')
      .replace(/https?:\/\/\S+/g, '<url>')
      .replace(/chrome-extension:\/\/[a-z]+/g, '')
      .replace(/\d{4,}/g, '#')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, n);
  },
  code: (c) => String(c || 'unknown').replace(/[^a-z0-9_.:-]/gi, '').slice(0, 40) || 'unknown',

  // Is this PerkIt's background (the one writer)?
  isBackground: () => typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope,

  // One change to one bank's log: { type: 'event', level, code, d?, daily?, at } | { type: 'count', code, n }
  // | { type: 'run', run }. Sent to the background, or written here if it can't be reached.
  async _send(bank, op) {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    if (!this.isBackground() && chrome.runtime?.sendMessage) {
      try {
        const r = await chrome.runtime.sendMessage({ cmd: 'perkitLog', bank: bank || null, op });
        if (r?.ok) return;
      } catch {}
    }
    return this.apply(bank, op);
  },

  // Write one change (the background does this for everyone; one write at a time here).
  _q: Promise.resolve(),
  apply(bank, op) {
    const p = this._q.then(async () => {
      if (bank != null && !/^[a-z]{2,20}$/.test(String(bank))) return;
      const k = this.key(bank);
      const { [k]: h = {} } = await chrome.storage.local.get(k);
      h.runs = Array.isArray(h.runs) ? h.runs : [];
      h.events = Array.isArray(h.events) ? h.events : [];
      h.counts = h.counts && typeof h.counts === 'object' ? h.counts : {};
      this._change(h, op);
      if (h.events.length > this.MAX_EVENTS) h.events = h.events.slice(-this.MAX_EVENTS);
      if (h.runs.length > this.MAX_RUNS) h.runs = h.runs.slice(-this.MAX_RUNS);
      const codes = Object.keys(h.counts);
      for (const c of codes.slice(0, Math.max(0, codes.length - this.MAX_CODES))) delete h.counts[c];
      await chrome.storage.local.set({ [k]: h });
    });
    this._q = p.catch(() => {});
    return this._q; // logging never breaks what called it
  },

  // The change itself, re-checked here (it may come from any page of PerkIt).
  _change(h, op) {
    const c = this.code(op?.code);
    const at = Number.isFinite(op?.at) ? op.at : Date.now();
    if (op?.type === 'count') {
      const n = Number.isFinite(op.n) ? Math.max(0, Math.min(op.n, 100000)) : 1;
      h.counts[c] = (h.counts[c] || 0) + n;
    } else if (op?.type === 'event') {
      const level = ['info', 'warn', 'error'].includes(op.level) ? op.level : 'info';
      h.counts[c] = (h.counts[c] || 0) + 1;
      if (op.daily && h.events.some((e) => e.code === c && at - e.at < this.DAY)) return;
      h.events.push({ at, level, code: c, ...(op.d != null && op.d !== '' && { d: this.clean(op.d) }) });
    } else if (op?.type === 'run' && op.run && typeof op.run === 'object') {
      h.runs.push({ ...this._runRecord(op.run), at });
    }
  },

  // level: 'info' | 'warn' (something PerkIt worked around) | 'error' (something failed)
  // daily: something that may repeat on every page load: counted each time, but listed at most once a day.
  DAY: 24 * 60 * 60 * 1000,
  event(bank, level, code, detail, daily = false) {
    const d = detail != null && detail !== '' ? this.clean(detail) : null; // cleaned before it leaves this page
    return this._send(bank, { type: 'event', level, code: this.code(code), ...(d && { d }), daily: !!daily, at: Date.now() });
  },
  daily(bank, level, code, detail) {
    return this.event(bank, level, code, detail, true);
  },
  info(bank, code, detail) {
    return this.event(bank, 'info', code, detail);
  },
  warn(bank, code, detail) {
    return this.event(bank, 'warn', code, detail);
  },
  error(bank, code, detail) {
    return this.event(bank, 'error', code, detail);
  },

  // A counter only (things that happen often and are fine, e.g. "read the bank's data").
  count(bank, code, n = 1) {
    return this._send(bank, { type: 'count', code: this.code(code), n });
  },

  // A code crash: the message and where (file:line), nothing else.
  crash(bank, where, err) {
    const msg = err?.message || String(err);
    const at = String(err?.stack || '')
      .split('\n')
      .slice(1, 3)
      .map((l) => (l.match(/\/((?:src|popup|welcome)\/[^\s)]+?:\d+)/) || [])[1])
      .filter(Boolean)
      .join(' < ');
    return this.error(bank, `crash.${where}`, `${msg}${at ? ` @ ${at}` : ''}`);
  },

  // One finished run: { mode, result, added, fast, click, fastTried, fastWhy, cards, ms, notes }
  run(bank, r) {
    return this._send(bank, { type: 'run', run: this._runRecord(r), at: Date.now() });
  },
  _runRecord(r) {
    const num = (v) => (Number.isFinite(v) ? v : 0);
    return {
      mode: r.mode === 'scan' ? 'scan' : 'add',
      result: this.code(r.result),
      added: num(r.added),
      fast: num(r.fast),
      click: num(r.click),
      fastTried: !!r.fastTried,
      ...(r.fastWhy && { fastWhy: this.clean(r.fastWhy, 60) }),
      ...(r.fastLeft && { fastLeft: this.clean(r.fastLeft, 60) }),
      ...(r.limit && { limit: num(r.limit) }),
      cards: num(r.cards),
      ms: num(r.ms),
      notes: num(r.notes),
    };
  },

  // ---------- reading (popup) ----------

  async readAll(banks) {
    const keys = [...banks.map((b) => this.key(b)), this.key(null), 'healthSeen'];
    const got = await chrome.storage.local.get(keys);
    const out = {};
    for (const b of [...banks, null]) {
      const h = got[this.key(b)];
      if (h) out[b || 'app'] = h;
    }
    return { health: out, seen: got.healthSeen || 0 };
  },

  // Fast mode's record on a bank: the last Fast mode run, and how many Fast mode runs in a row
  // (newest first) finished without falling back to clicking.
  fastRecord(h) {
    const runs = (h?.runs || []).filter((r) => r.fastTried && r.mode === 'add');
    const last = runs[runs.length - 1] || null;
    let streak = 0;
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i];
      if (r.fastWhy || r.result !== 'done') break;
      streak++;
    }
    return { last, streak, runs: runs.length };
  },

  // A run with nothing to look at: finished, no card notes, Fast mode (if on) didn't fall back.
  // (Fast mode leaving a few offers for clicking on purpose, e.g. one missing from Chase's data, is fine.)
  cleanRun: (r) => r.result === 'done' && !r.notes && !r.fastWhy,

  // Every warning and error, newest first, each marked `fixed` once that bank had a clean run after
  // it (for Fast mode problems: a clean Fast mode run). Not tied to a bank: fixed after 7 days.
  problems(health) {
    const out = [];
    for (const [bank, h] of Object.entries(health)) {
      const runs = h.runs || [];
      for (const e of h.events || []) {
        if (e.level === 'info') continue;
        const fixed =
          bank === 'app'
            ? Date.now() - e.at > 7 * this.DAY
            : runs.some((r) => r.at > e.at && this.cleanRun(r) && (e.code !== 'fast.fallback' || r.fastTried));
        out.push({ ...e, bank, fixed });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  },

  // Problems still open and newer than `since` (the dot on the popup's Activity button).
  newWarnings(health, since) {
    return this.problems(health).filter((e) => !e.fixed && e.at > since).length;
  },

  // Plain text for a bug report (codes, counts, times: nothing personal).
  report(health, version) {
    const t = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    const lines = [`PerkIt ${version} health report (${t(Date.now())} UTC)`];
    for (const [bank, h] of Object.entries(health)) {
      lines.push('', `## ${bank}`);
      for (const r of (h.runs || []).slice(-5)) {
        lines.push(
          `run ${t(r.at)} ${r.mode} ${r.result}: added ${r.added} (fast ${r.fast}, click ${r.click})` +
            `${r.fastTried ? ` fast mode${r.fastWhy ? ` fell back: ${r.fastWhy}` : ' ok'}${r.fastLeft ? `, left for clicking: ${r.fastLeft}` : ''}` : ''}` +
            `${r.limit ? ` limit ${r.limit}` : ''}, ${r.cards} card(s), ${Math.round(r.ms / 1000)}s${r.notes ? `, ${r.notes} note(s)` : ''}`
        );
      }
      const counts = Object.entries(h.counts || {}).sort((a, b) => b[1] - a[1]);
      if (counts.length) lines.push(`counts: ${counts.map(([c, n]) => `${c} ${n}`).join(', ')}`);
      for (const e of (h.events || []).filter((x) => x.level !== 'info').slice(-15)) lines.push(`${e.level} ${t(e.at)} ${e.code}${e.d ? `: ${e.d}` : ''}`);
    }
    return lines.join('\n');
  },
};
