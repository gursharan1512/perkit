// Shared storage. Everything lives in chrome.storage.local on this computer.
// Used by the bank content scripts and by the popup.
//
// Layout (schema 3):
//   meta     { schemaVersion }
//   cards    { [cardId]: Card }      one entry per card, with a permanent id
//   offers   { [key]: Offer }        key = "<bank>|<cardId>|<bankOfferId>"
//   status, runLock, cardChoice, cardsCache   (small UI/run state)
//
// Rules that keep data safe:
//   - Offers are never deleted because a scan didn't see them. They are marked
//     "missing", then "ended" after two complete scans miss them.
//   - Schema changes convert old data (see MIGRATIONS); they never wipe it.
//   - Raw text is kept so better parsing can be re-run later without a re-scan.

const PerkStore = {
  LATEST: 3,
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
      return;
    }
    if (from === this.LATEST) {
      if (!all.meta) await chrome.storage.local.set({ meta: { schemaVersion: this.LATEST } }); // fresh install
      return;
    }

    await chrome.storage.local.set({ [`backup_v${from}`]: { at: Date.now(), offers: all.offers || {}, cards: all.cards || {} } });
    let state = { cards: all.cards || {}, offers: all.offers || {} };
    for (let v = from + 1; v <= this.LATEST; v++) {
      if (this.MIGRATIONS[v]) state = this.MIGRATIONS[v](state);
    }
    await chrome.storage.local.set({ cards: state.cards, offers: state.offers, meta: { schemaVersion: this.LATEST } });
    await chrome.storage.local.remove('schema');
  },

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
    const { cards = {} } = await chrome.storage.local.get('cards');
    const id = this.matchOrCreateCard(cards, info);
    if (!this.readOnly) await chrome.storage.local.set({ cards });
    return id;
  },

  // ---------- offers ----------

  async getAll() {
    await this.ready();
    const { cards = {}, offers = {} } = await chrome.storage.local.get(['cards', 'offers']);
    return { cards, offers };
  },

  // Is this offer usable right now? (shown in the popup)
  isLive(o, today = this.ymd()) {
    if (o.status !== 'added' && o.status !== 'available') return false;
    return !(o.expiry?.date && o.expiry.date < today);
  },

  mergeExpiry(old, neu) {
    if (!neu) return old || null;
    if (old?.source === 'exact' && neu.source !== 'exact') return old; // never replace a real date with an estimate
    return neu;
  },

  // New facts win, but a known value is never replaced by "unknown" (e.g. the details
  // page's full terms text stays when Chase's list has no text for that offer).
  mergeTerms(old, neu) {
    if (!neu) return old || undefined;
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
    const { offers = {} } = await chrome.storage.local.get('offers');
    offers[rec.key] = this.mergeOffer(offers[rec.key], {
      ...rec,
      status: 'added',
      addedByPerkIt: true,
      addedAt: new Date().toISOString(),
    });
    await chrome.storage.local.set({ offers });
  },

  // Facts from an offer's details page (min spend, cap, exact date). Scans never
  // overwrite these, because scan records don't carry `terms`.
  async saveDetails(key, { terms, expiry }) {
    await this.ready();
    if (this.readOnly) return false;
    const { offers = {} } = await chrome.storage.local.get('offers');
    const o = offers[key];
    if (!o) return false;
    o.terms = { ...terms, at: new Date().toISOString() };
    o.expiry = this.mergeExpiry(o.expiry, expiry);
    await chrome.storage.local.set({ offers });
    return true;
  },

  // Save a full look at one card's offers page.
  // complete = we know we saw every offer, so unseen ones can be marked missing.
  async applyScan({ bank, cardId, records, complete }) {
    await this.ready();
    if (this.readOnly) return;
    const { offers = {} } = await chrome.storage.local.get('offers');
    const today = this.ymd();
    const seen = new Set();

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
        if (o.status === 'ended') {
          o.endedAt = today;
          o.endReason = 'gone'; // used, expired, or removed by the bank
        }
      }
    }

    this.tidy(offers);
    await chrome.storage.local.set({ offers });
  },

  // Mark expired offers as ended; drop very old history.
  tidy(offers) {
    const today = this.ymd();
    const cutoff = this.daysFromToday(-this.KEEP_ENDED_DAYS);
    for (const [key, o] of Object.entries(offers)) {
      if (o.status !== 'ended' && o.expiry?.date && o.expiry.date < today) {
        o.status = 'ended';
        o.endedAt = today;
        o.endReason = 'expired';
      }
      if (o.status === 'ended' && o.endedAt && o.endedAt < cutoff) delete offers[key];
    }
    return offers;
  },

  // ---------- run status + one-run-at-a-time lock ----------

  async setStatus(state, text, bank = null) {
    await chrome.storage.local.set({ status: { state, text, bank, at: Date.now() } });
  },

  async getStatus() {
    const { status = null } = await chrome.storage.local.get('status');
    return status;
  },

  // A run in progress, saved so it can continue after the bank's site reloads the page.
  async getRun() {
    const { activeRun = null } = await chrome.storage.local.get('activeRun');
    return activeRun;
  },
  async setRun(run) {
    await chrome.storage.local.set({ activeRun: run });
  },
  async clearRun(token) {
    const run = await this.getRun();
    if (!token || run?.token === token) await chrome.storage.local.remove('activeRun');
  },

  LOCK_FRESH_MS: 3 * 60 * 1000,

  async takeLock(token) {
    const { runLock } = await chrome.storage.local.get('runLock');
    if (runLock && runLock.token !== token && Date.now() - runLock.beat < this.LOCK_FRESH_MS) return false;
    await chrome.storage.local.set({ runLock: { token, beat: Date.now() } });
    // Two tabs can both see a free lock and both write it: wait a moment, then check who won.
    await new Promise((r) => setTimeout(r, 250));
    const { runLock: now } = await chrome.storage.local.get('runLock');
    return now?.token === token;
  },

  async beatLock(token) {
    const { runLock } = await chrome.storage.local.get('runLock');
    if (runLock?.token === token) await chrome.storage.local.set({ runLock: { token, beat: Date.now() } });
  },

  async releaseLock(token) {
    const { runLock } = await chrome.storage.local.get('runLock');
    if (runLock?.token === token) await chrome.storage.local.remove('runLock');
  },
};
