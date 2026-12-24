// Shared storage. Everything lives in chrome.storage.local on this computer.
// Used by the bank content scripts and by the popup.
//
// Layout (schema 4): one set of keys per bank, so two banks can run at the same time without
// ever writing the same data (each save rewrites a whole list).
//   meta              { schemaVersion, banks: [...] }
//   cards:<bank>      { [cardId]: Card }      one entry per card, with a permanent id
//   offers:<bank>     { [key]: Offer }        key = "<bank>|<cardId>|<bankOfferId>"
//   run:<bank>, lock:<bank>, status:<bank>    a run in progress, its lock, its last message
//   cardChoice, cardsCache, prefs, ...        (small UI state)
// Schema 3 kept everything in one `cards` and one `offers` (and one run/lock/status).
//
// Rules that keep data safe:
//   - Offers are never deleted because a scan didn't see them. They are marked
//     "missing", then "ended" after two complete scans miss them.
//   - Schema changes convert old data (see MIGRATIONS); they never wipe it.
//   - Raw text is kept so better parsing can be re-run later without a re-scan.

const PerkStore = {
  LATEST: 4,
  KNOWN_BANKS: ['chase', 'amex', 'citi', 'wellsfargo', 'capitalone'],
  MAX_PARALLEL: 2, // banks running at once (an 8 GB laptop is fine with two)
  SIGN_IN_WAIT_MS: 30 * 60 * 1000, // a signed-out run waits this long for you to sign in again
  key: {
    offers: (bank) => `offers:${bank}`,
    cards: (bank) => `cards:${bank}`,
    run: (bank) => `run:${bank}`,
    lock: (bank) => `lock:${bank}`,
    status: (bank) => `status:${bank || 'none'}`,
  },
  _banks: null,
  banks() {
    return this._banks || this.KNOWN_BANKS;
  },
  KEEP_ENDED_DAYS: 400, // history for "you saved $X"; older ended offers are dropped
  readOnly: false,

  // ---------- dates ----------

  ymd(date) {
    const d = date || new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  },

  daysFromToday(n) {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return this.ymd(d);
  },

  // ---------- migrations: convert, never wipe ----------

  _ready: null,
  ready() {
    // A failed first try is not remembered, so the next call tries again.
    return (this._ready ||= this._migrate().catch((e) => {
      this._ready = null;
      throw e;
    }));
  },

  async _migrate() {
    const all = await chrome.storage.local.get(null);
    const from = all.meta?.schemaVersion ?? all.schema ?? (all.offers ? 1 : this.LATEST);
    if (from > this.LATEST) {
      this.readOnly = true; // a newer PerkIt wrote this; don't touch it
      // Nothing PerkIt reads from the banks can be saved now: say so in the health log (src/log.js).
      if (typeof PerkLog !== 'undefined') PerkLog.daily(null, 'error', 'storage.readOnly', `saved by a newer PerkIt (data version ${from}); update PerkIt`);
      this._banks = [...new Set([...this.KNOWN_BANKS, ...(all.meta?.banks || [])])];
      return;
    }
    if (from === this.LATEST) {
      this._banks = [...new Set([...this.KNOWN_BANKS, ...(all.meta?.banks || [])])];
      if (!all.meta) await chrome.storage.local.set({ meta: { schemaVersion: this.LATEST, banks: [] } }); // fresh install
      return;
    }

    await chrome.storage.local.set({ [`backup_v${from}`]: { at: Date.now(), offers: all.offers || {}, cards: all.cards || {} } });
    let state = { cards: all.cards || {}, offers: all.offers || {} };
    for (let v = from + 1; v <= 3; v++) {
      if (this.MIGRATIONS[v]) state = this.MIGRATIONS[v](state);
    }
    // -> schema 4: split into one list per bank.
    const out = {};
    const banks = new Set(this.KNOWN_BANKS);
    // A card saved without its bank (older or hand-edited data): from its offers, else its id ("chase-4242").
    const bankOfCard = (c) =>
      c.bank ||
      Object.values(state.offers).find((o) => o?.cardId === c.id)?.bank ||
      (String(c.id || '').match(/^([a-z]+)-/) || [])[1];
    for (const c of Object.values(state.cards)) {
      const bank = c && bankOfCard(c);
      if (!bank) continue;
      banks.add(bank);
      (out[this.key.cards(bank)] ||= {})[c.id] = { ...c, bank };
    }
    for (const o of Object.values(state.offers)) {
      const bank = o?.bank || String(o?.key || '').split('|')[0];
      if (!bank) continue;
      banks.add(bank);
      (out[this.key.offers(bank)] ||= {})[o.key] = o;
    }
    // The last message, kept per bank. A run in progress is dropped below, so "running…" or
    // "waiting for you to sign in" would be untrue: say how to continue instead.
    if (all.status?.bank) {
      const st = all.status;
      out[this.key.status(st.bank)] =
        st.state === 'running' || st.state === 'waiting'
          ? { ...st, state: 'stopped', text: 'Your last run stopped when PerkIt updated. Press Add offers to continue; offers already added are skipped.' }
          : st;
    }
    const extra = [...banks].filter((b) => !this.KNOWN_BANKS.includes(b));
    // Another part of PerkIt (popup, a bank tab) may have converted already in the meantime:
    // then its result (and anything saved since) wins; don't write the old copy over it.
    const { meta: now } = await chrome.storage.local.get('meta');
    if ((now?.schemaVersion ?? 0) >= this.LATEST) {
      this._banks = [...new Set([...this.KNOWN_BANKS, ...(now.banks || [])])];
      return;
    }
    // Anything another part of PerkIt saved under the new keys in the meantime is newer: keep it.
    const meanwhile = await chrome.storage.local.get(Object.keys(out));
    for (const [k, v] of Object.entries(meanwhile)) {
      out[k] = k.startsWith('offers:') || k.startsWith('cards:') ? { ...out[k], ...v } : v;
    }
    await chrome.storage.local.set({ ...out, meta: { schemaVersion: this.LATEST, banks: extra } });
    // A run in progress when PerkIt updated can't continue (the page lost its code): drop it.
    await chrome.storage.local.remove(['schema', 'cards', 'offers', 'activeRun', 'runLock', 'status']);
    this._banks = [...banks];
  },

  // A bank not in KNOWN_BANKS (added later) is remembered in meta.banks the first time it saves.
  async _noteBank(bank) {
    if (this.banks().includes(bank)) return;
    this._banks = [...this.banks(), bank];
    const { meta = {} } = await chrome.storage.local.get('meta');
    await chrome.storage.local.set({ meta: { ...meta, banks: [...new Set([...(meta.banks || []), bank])] } });
  },
  bankOfKey: (key) => String(key || '').split('|')[0],

  MIGRATIONS: {
    // v1/v2 -> v3: cards get permanent ids; "added" becomes a status; expiry gets a source.
    3(state) {
      const cards = { ...state.cards };
      const offers = {};
      for (const o of Object.values(state.offers)) {
        if (o.v === 3) {
          offers[o.key] = o;
          continue;
        }
        const { product, last4 } = PerkStore.parseCardLabel(o.card || '');
        const cardId = PerkStore.matchOrCreateCard(cards, { bank: o.bank || 'chase', label: o.card, product, last4 });
        const rec = {
          v: 3,
          bank: o.bank || 'chase',
          cardId,
          bankOfferId: o.id,
          key: `${o.bank || 'chase'}|${cardId}|${o.id}`,
          merchant: o.merchant || '',
          deal: o.deal || '',
          status: o.added ? 'added' : 'available',
          addedByPerkIt: false,
          addedAt: null,
          firstSeenAt: o.firstSeen || o.lastSeen || PerkStore.ymd(),
          lastSeenAt: o.lastSeen || PerkStore.ymd(),
          missCount: 0,
          missingSince: null,
          endedAt: null,
          endReason: null,
          expiry: o.expires ? { date: o.expires, source: 'daysLeft', raw: null, seenAt: o.lastSeen || null } : null,
          expiringSoon: !!o.expiringSoon,
          rawText: null,
        };
        offers[rec.key] = rec;
      }
      return { cards, offers };
    },
  },

  // ---------- cards ----------

  // "Prime Visa …4242" -> { product: "Prime Visa", last4: "4242" }
  parseCardLabel(label) {
    const m = String(label).match(/^(.*?)\s*…\s*(\d{3,6})\s*$/);
    return m ? { product: m[1].trim(), last4: m[2] } : { product: String(label).trim(), last4: null };
  },

  slug: (s) => String(s || 'card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'card',

  // Find the card this info describes, or create it. Mutates `cards`, returns the card id.
  // Matching order: bank account key (stable even if the card is reissued) -> last 4 -> past labels.
  matchOrCreateCard(cards, info) {
    const list = Object.values(cards).filter((c) => c.bank === info.bank);
    let card =
      (info.accountKey && list.find((c) => c.accountKey === info.accountKey)) ||
      (info.last4 && list.find((c) => c.last4 === info.last4 && (!c.accountKey || !info.accountKey))) ||
      list.find((c) => (c.aliases || []).includes(info.label) && (!c.accountKey || !info.accountKey));

    const today = this.ymd();
    if (!card) {
      let id = `${info.bank}-${info.last4 || this.slug(info.product)}`;
      if (cards[id]) id += `-${this.slug(info.product)}`;
      for (let n = 2; cards[id]; n++) id = id.replace(/~\d+$/, '') + `~${n}`;
      card = { id, bank: info.bank, owner: 'me', firstSeenAt: today, aliases: [] };
      cards[id] = card;
    }
    card.label = info.label || card.label;
    card.product = info.product || card.product;
    card.last4 = info.last4 || card.last4 || null;
    if (info.accountKey) card.accountKey = info.accountKey;
    card.aliases ||= []; // older or hand-made entries may lack it
    if (info.label && !card.aliases.includes(info.label)) card.aliases.push(info.label);
    card.lastSeenAt = today;
    return card.id;
  },

  async resolveCard(info) {
    await this.ready();
    const k = this.key.cards(info.bank);
    const { [k]: cards = {} } = await chrome.storage.local.get(k);
    const id = this.matchOrCreateCard(cards, info);
    if (!this.readOnly) {
      await this._noteBank(info.bank);
      await chrome.storage.local.set({ [k]: cards });
    }
    return id;
  },

  // ---------- offers ----------

  // Every bank's cards and offers, merged (for the popup and anything that looks across banks).
  async getAll() {
    await this.ready();
    const keys = this.banks().flatMap((b) => [this.key.cards(b), this.key.offers(b)]);
    const data = await chrome.storage.local.get(keys);
    const cards = {};
    const offers = {};
    for (const b of this.banks()) {
      Object.assign(cards, data[this.key.cards(b)] || {});
      Object.assign(offers, data[this.key.offers(b)] || {});
    }
    return { cards, offers };
  },

  // Does a storage change touch offers / cards? (for live updates in the popup)
  changedOffers: (changes) => Object.keys(changes).some((k) => k.startsWith('offers:')),
  changedCards: (changes) => Object.keys(changes).some((k) => k.startsWith('cards:')),

  // Statuses of an offer that's still on: added to a card, not added yet, or (Capital One, see
  // src/banks/capitalone-data.js) 'link' = online, works through the bank's link each time;
  // 'instore' = activated on the bank's page.
  LIVE: ['added', 'available', 'link', 'instore'],

  // Is this offer usable right now? (shown in the popup)
  isLive(o, today = this.ymd()) {
    if (!this.LIVE.includes(o.status)) return false;
    return !(o.expiry?.date && o.expiry.date < today);
  },

  mergeExpiry(old, neu) {
    if (!neu) return old || null;
    if (old?.source === 'exact' && neu.source !== 'exact') return old; // never replace a real date with an estimate
    return neu;
  },

  // New facts win, but a known value is never replaced by "unknown" (e.g. the details
  // page's full terms text stays when Chase's list has no text for that offer).
  // `whole` (Wells Fargo: the deal's full text, read fresh every time) replaces the old terms entirely,
  // so a value read wrong before can go back to "none".
  mergeTerms(old, neu) {
    if (!neu) return old || undefined;
    if (neu.whole) {
      const { whole, ...rest } = neu;
      return rest;
    }
    if (!old) return neu;
    const out = { ...old };
    for (const [k, v] of Object.entries(neu)) if (v != null && v !== '') out[k] = v;
    return out;
  },

  // Combine what we knew with what a fresh look at the page says.
  mergeOffer(old, rec) {
    const today = this.ymd();
    return {
      ...(old || {}),
      ...rec,
      v: 3,
      firstSeenAt: old?.firstSeenAt || today,
      lastSeenAt: today,
      addedByPerkIt: !!(old?.addedByPerkIt || rec.addedByPerkIt),
      addedAt: old?.addedAt || rec.addedAt || null,
      expiry: this.mergeExpiry(old?.expiry, rec.expiry),
      terms: this.mergeTerms(old?.terms, rec.terms),
      missCount: 0,
      missingSince: null,
      endedAt: null,
      endReason: null,
    };
  },

  // Called right after PerkIt adds one offer.
  async saveAdded(rec) {
    await this.ready();
    if (this.readOnly) return;
    const k = this.key.offers(rec.bank || this.bankOfKey(rec.key));
    const { [k]: offers = {} } = await chrome.storage.local.get(k);
    offers[rec.key] = this.mergeOffer(offers[rec.key], {
      ...rec,
      status: 'added',
      addedByPerkIt: true,
      addedAt: new Date().toISOString(),
    });
    await chrome.storage.local.set({ [k]: offers });
  },

  // Facts from an offer's details page (min spend, cap, exact date). Scans never
  // overwrite these, because scan records don't carry `terms`.
  // The bank had no details for this offer today (Capital One): don't ask again for a while.
  async noteNoTerms(key) {
    await this.ready();
    if (this.readOnly) return false;
    const k = this.key.offers(this.bankOfKey(key));
    const { [k]: offers = {} } = await chrome.storage.local.get(k);
    if (!offers[key]) return false;
    offers[key].termsNone = this.ymd();
    await chrome.storage.local.set({ [k]: offers });
    return true;
  },

  async saveDetails(key, { terms, expiry }) {
    await this.ready();
    if (this.readOnly) return false;
    const k = this.key.offers(this.bankOfKey(key));
    const { [k]: offers = {} } = await chrome.storage.local.get(k);
    const o = offers[key];
    if (!o) return false;
    o.terms = { ...terms, at: new Date().toISOString() };
    delete o.termsNone; // it has details after all
    o.expiry = this.mergeExpiry(o.expiry, expiry);
    await chrome.storage.local.set({ [k]: offers });
    return true;
  },

  // Save a full look at one card's offers page.
  // complete = we know we saw every offer, so unseen ones can be marked missing.
  // staleBefore (a date; only from a run that loaded the whole page but can't prove it saw every
  // offer, e.g. Amex): "not added" offers it didn't see, last seen before that date, are ended.
  // Banks often take an offer off a card once it's added to another (Amex), and those would
  // otherwise stay "not added" forever. Added offers are left alone: they end at their end date.
  // Returns counts for the health log: { before (this card's live offers), missing, ended } (newly).
  async applyScan({ bank, cardId, records, complete, staleBefore }) {
    await this.ready();
    if (this.readOnly) return null;
    await this._noteBank(bank);
    const k = this.key.offers(bank);
    const { [k]: offers = {} } = await chrome.storage.local.get(k);
    const today = this.ymd();
    const seen = new Set();
    const mine = (o) => o.bank === bank && o.cardId === cardId;
    const stats = { before: Object.values(offers).filter((o) => mine(o) && o.status !== 'ended').length, missing: 0, ended: 0 };

    for (const rec of records) {
      seen.add(rec.key);
      offers[rec.key] = this.mergeOffer(offers[rec.key], rec);
    }

    if (complete) {
      for (const o of Object.values(offers)) {
        if (o.bank !== bank || o.cardId !== cardId || seen.has(o.key)) continue;
        if (o.status === 'ended') continue;
        o.missCount = (o.missCount || 0) + 1;
        o.missingSince ||= today;
        o.status = o.missCount >= 2 ? 'ended' : 'missing';
        stats[o.status]++;
        if (o.status === 'ended') {
          o.endedAt = today;
          o.endReason = 'gone'; // used, expired, or removed by the bank
        }
      }
    } else if (staleBefore) {
      for (const o of Object.values(offers)) {
        if (o.bank !== bank || o.cardId !== cardId || seen.has(o.key) || o.status !== 'available') continue;
        if (!o.lastSeenAt || o.lastSeenAt >= staleBefore) continue;
        stats.ended++;
        o.status = 'ended';
        o.endedAt = today;
        o.endReason = 'gone';
        o.missingSince ||= today;
      }
    }

    this.tidy(offers);
    await chrome.storage.local.set({ [k]: offers });
    return stats;
  },

  // Offers with no end date that are only ever seen, never confirmed gone (`ageOut`, Capital One):
  // ended once not seen for this many days.
  AGE_OUT_DAYS: 14,

  // Mark expired offers as ended; drop very old history.
  tidy(offers) {
    const today = this.ymd();
    const cutoff = this.daysFromToday(-this.KEEP_ENDED_DAYS);
    const notSeenSince = this.daysFromToday(-this.AGE_OUT_DAYS);
    for (const [key, o] of Object.entries(offers)) {
      if (o.ageOut && o.status !== 'ended' && o.lastSeenAt && o.lastSeenAt < notSeenSince) {
        o.status = 'ended';
        o.endedAt = today;
        o.endReason = 'notSeen'; // gone from the bank's list, or you haven't opened it lately
      }
      if (o.status !== 'ended' && o.expiry?.date && o.expiry.date < today) {
        o.status = 'ended';
        o.endedAt = today;
        o.endReason = 'expired';
      }
      if (o.status === 'ended' && o.endedAt && o.endedAt < cutoff) delete offers[key];
    }
    return offers;
  },

  // ---------- run status + locks (one run per bank, up to MAX_PARALLEL banks at once) ----------

  // extra: e.g. { added, problems } on a finished run (the reminder waits only after a clean run that added offers).
  async setStatus(state, text, bank = null, extra = null) {
    await chrome.storage.local.set({ [this.key.status(bank)]: { state, text, bank, at: Date.now(), ...(extra || {}) } });
  },

  async getStatus(bank) {
    const k = this.key.status(bank);
    const { [k]: status = null } = await chrome.storage.local.get(k);
    return status;
  },

  // A run in progress, saved so it can continue after the bank's site reloads the page.
  async getRun(bank) {
    const k = this.key.run(bank);
    const { [k]: run = null } = await chrome.storage.local.get(k);
    return run;
  },
  async setRun(run) {
    run.savedAt = Date.now(); // how recently the run made progress (see runner quietFor)
    await chrome.storage.local.set({ [this.key.run(run.bank)]: run });
  },
  async clearRun(bank, token) {
    const run = await this.getRun(bank);
    if (!token || run?.token === token) await chrome.storage.local.remove(this.key.run(bank));
  },

  LOCK_FRESH_MS: 3 * 60 * 1000,
  _fresh(lock) {
    return !!lock && Date.now() - lock.beat < this.LOCK_FRESH_MS;
  },

  // Banks with a run going right now (fresh lock), or waiting for you to sign in again
  // (it gave its lock up while waiting, but it will continue, so it keeps its place).
  async busyBanks() {
    const keys = this.banks().flatMap((b) => [this.key.lock(b), this.key.run(b)]);
    const data = await chrome.storage.local.get(keys);
    return this.banks().filter((b) => {
      const run = data[this.key.run(b)];
      const waiting = run?.signedOutAt && Date.now() - run.signedOutAt <= this.SIGN_IN_WAIT_MS;
      return this._fresh(data[this.key.lock(b)]) || !!waiting;
    });
  },

  // Returns true, or why not: 'busy' (this bank is already running) / 'max' (too many banks at once).
  async takeLock(bank, token) {
    const k = this.key.lock(bank);
    const { [k]: lock } = await chrome.storage.local.get(k);
    if (lock && lock.token !== token && this._fresh(lock)) return 'busy';
    const others = (await this.busyBanks()).filter((b) => b !== bank);
    if (others.length >= this.MAX_PARALLEL) return 'max';
    const since = lock?.token === token && lock.since ? lock.since : Date.now(); // when this run took its place
    await chrome.storage.local.set({ [k]: { token, beat: Date.now(), since } });
    // Two tabs can both see a free lock and both write it: wait a moment, then check who won.
    await new Promise((r) => setTimeout(r, 250));
    const { [k]: now } = await chrome.storage.local.get(k);
    if (now?.token !== token) return 'busy';
    // Two banks starting at the same moment can both pass the limit check: look again. Too many?
    // The banks that started last (then by name) back out, so every tab reaches the same answer.
    const busy = await this.busyBanks();
    if (busy.length > this.MAX_PARALLEL) {
      const data = await chrome.storage.local.get(busy.map((b) => this.key.lock(b)));
      const order = busy
        .map((b) => ({ b, since: data[this.key.lock(b)]?.since ?? 0 })) // waiting runs (no lock) come first
        .sort((x, y) => x.since - y.since || x.b.localeCompare(y.b));
      if (!order.slice(0, this.MAX_PARALLEL).some((x) => x.b === bank)) {
        await this.releaseLock(bank, token);
        return 'max';
      }
    }
    return true;
  },

  async beatLock(bank, token) {
    const k = this.key.lock(bank);
    const { [k]: lock } = await chrome.storage.local.get(k);
    if (lock?.token === token) await chrome.storage.local.set({ [k]: { ...lock, beat: Date.now() } });
  },

  async releaseLock(bank, token) {
    const k = this.key.lock(bank);
    const { [k]: lock } = await chrome.storage.local.get(k);
    if (lock?.token === token) await chrome.storage.local.remove(k);
  },

  // Is this bank's saved run really going (fresh lock with its token)?
  async runIsLive(bank) {
    const run = await this.getRun(bank);
    if (!run) return false;
    const { [this.key.lock(bank)]: lock } = await chrome.storage.local.get(this.key.lock(bank));
    return !!lock && lock.token === run.token && this._fresh(lock);
  },
};
