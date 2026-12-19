// PerkIt: the cards you own ("My cards").
//
// Three sources, merged only when shown (nothing here writes the `cards` table):
//   - `cards:<bank>` cards a run has identified on a bank page (written only by src/core/runner.js)
//   - `cardsCache`  cards read from a bank's card menu by the popup (may not have been run yet)
//   - `manualCards` cards the user typed in (written only by the popup)
// Plus `cardSettings` = { <card key>: { hidden: true } }.
//
// Never stores a full card number: only a card name and the last 4–5 digits.
// PerkCards.list() is the one place other features (e.g. "which card to use here") should read cards from.

const PerkCards = {
  // Banks a user can pick when adding a card by hand. ids match src/banks/index.js where PerkIt supports the bank.
  BANKS: [
    { id: 'amex', name: 'American Express' },
    { id: 'bofa', name: 'Bank of America' },
    { id: 'capitalone', name: 'Capital One' },
    { id: 'chase', name: 'Chase' },
    { id: 'citi', name: 'Citi' },
    { id: 'discover', name: 'Discover' },
    { id: 'usbank', name: 'U.S. Bank' },
    { id: 'wellsfargo', name: 'Wells Fargo' },
    { id: 'other', name: 'Other' },
  ],

  bankName(id, fallback) {
    if (id === 'other') return fallback || 'Other';
    return this.BANKS.find((b) => b.id === id)?.name || fallback || id;
  },

  // ---------- rules ----------

  // A run of 6+ digits (spaces/dashes/dots between digits ignored) looks like a full card number.
  hasLongNumber: (s) => /\d{6,}/.test(String(s || '').replace(/(\d)[\s.-]+(?=\d)/g, '$1')),

  // Last digits: empty, or exactly 4–5 digits.
  validEnding: (s) => s === '' || /^\d{4,5}$/.test(s),

  // Amex shows 5 digits, the physical card 4: "1001" and "11001" are the same card.
  sameEnding(a, b) {
    if (!a || !b) return false;
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    return s.length >= 4 && l.endsWith(s);
  },

  // "TOTAL CHECKING" is a bank account, not a card: listed, but not suggested later.
  kindOf: (name) => (/checking|savings|money market/i.test(name || '') ? 'account' : /debit/i.test(name || '') ? 'debit' : 'credit'),

  // Stable key for hiding a card (survives a card first seen in the menu, then identified by a run).
  keyOf: (c) => (c.source === 'manual' ? c.id : `${c.bank}|${c.ending || String(c.product || '').toLowerCase()}`),

  // ---------- merged list (pure; easy to test) ----------

  build({ cards = {}, cardsCache = {}, manualCards = {}, cardSettings = {}, offers = {}, today, isLive }) {
    const added = {};
    const saved = {}; // Capital One: offers saved from its page (nothing is added there)
    for (const o of Object.values(offers)) {
      if (isLive && !isLive(o, today)) continue;
      if (o.status === 'added') added[o.cardId] = (added[o.cardId] || 0) + 1;
      if (o.status === 'link' || o.status === 'instore') saved[o.cardId] = (saved[o.cardId] || 0) + 1;
    }
    const menu = (bank) => (cardsCache && !cardsCache.cards && cardsCache[bank]?.cards) || null;
    const parse = (label) => {
      const m = String(label || '').match(/^(.*?)\s*…\s*(\d{3,6})\s*$/);
      return m ? { product: m[1].trim(), ending: m[2] } : { product: String(label || '').trim(), ending: null };
    };
    const matches = (a, b) =>
      a.bank === b.bank && (a.ending && b.ending ? this.sameEnding(a.ending, b.ending) : a.product.toLowerCase() === b.product.toLowerCase());

    const out = [];
    // 1. Cards a run identified.
    for (const c of Object.values(cards)) {
      if (!c || !c.bank) continue;
      const p = parse(c.label);
      const card = {
        id: c.id,
        source: 'auto',
        bank: c.bank,
        product: c.product || p.product,
        ending: c.last4 || p.ending,
        lastSeenAt: c.lastSeenAt || null,
        addedCount: added[c.id] || 0,
        savedCount: saved[c.id] || 0,
      };
      const list = menu(c.bank);
      // Gone from the bank's card menu (closed or removed): keep it, but mark it.
      card.active = !list || list.some((m) => matches({ bank: c.bank, ...parse(m.label) }, card));
      out.push(card);
    }
    // 2. Cards seen in a card menu but not identified by a run yet.
    for (const [bank, entry] of Object.entries(cardsCache && !cardsCache.cards ? cardsCache : {})) {
      for (const m of entry?.cards || []) {
        const p = parse(m.label);
        if (!p.product) continue;
        const card = { bank, ...p };
        if (out.some((o) => matches(o, card))) continue;
        out.push({ id: `seen:${bank}:${p.ending || p.product}`, source: 'auto', ...card, active: true, lastSeenAt: null, addedCount: 0 });
      }
    }
    // 3. Cards the user added. One that matches a card PerkIt found is shown as that card.
    for (const m of Object.values(manualCards || {})) {
      if (!m || !m.id) continue;
      const card = { id: m.id, source: 'manual', bank: m.bank, product: m.product, ending: m.ending || null };
      const twin = m.ending && m.bank !== 'other' && out.find((o) => o.source === 'auto' && matches(o, card));
      if (twin) {
        twin.linkedManualId = m.id;
        continue;
      }
      out.push({ ...card, bankName: m.bankName || null, active: true, lastSeenAt: null, addedCount: 0 });
    }

    return out.map((c) => {
      const full = { ...c, bankName: this.bankName(c.bank, c.bankName), kind: this.kindOf(c.product) };
      full.key = this.keyOf(full);
      const manualKey = c.linkedManualId;
      full.hidden = !!(cardSettings[full.key]?.hidden || (manualKey && cardSettings[manualKey]?.hidden));
      return full;
    });
  },

  // ---------- storage ----------

  async list() {
    await PerkStore.ready();
    const { cards, offers } = await PerkStore.getAll(); // every bank's cards and offers, merged
    const data = await chrome.storage.local.get(['cardsCache', 'manualCards', 'cardSettings']);
    return this.build({ ...data, cards, offers, today: PerkStore.ymd(), isLive: (o, t) => PerkStore.isLive(o, t) });
  },

  // Returns { ok, error?, card? }.
  async addManual({ bank, bankName = '', product, ending = '' }) {
    product = String(product || '').trim();
    bankName = String(bankName || '').trim();
    ending = String(ending || '').replace(/\s/g, '');
    if (!this.BANKS.some((b) => b.id === bank)) return { ok: false, error: 'Pick a bank.' };
    if (bank === 'other' && !bankName) return { ok: false, error: 'Type the bank name.' };
    if (!product) return { ok: false, error: 'Type the card name.' };
    if ([product, bankName, ending].some(this.hasLongNumber)) {
      return { ok: false, error: 'Only the last 4 digits, never the full card number.' };
    }
    if (!this.validEnding(ending)) return { ok: false, error: 'Last digits must be 4 or 5 numbers.' };
    if (product.length > 60 || bankName.length > 40) return { ok: false, error: 'That name is too long.' };

    await PerkStore.ready();
    if (PerkStore.readOnly) return { ok: false, error: 'PerkIt needs an update before it can save.' };
    const card = {
      id: `manual-${Math.random().toString(36).slice(2, 10)}`,
      bank,
      bankName: bank === 'other' ? bankName : null,
      product,
      ending: ending || null,
      addedAt: new Date().toISOString(),
    };
    const { manualCards = {} } = await chrome.storage.local.get('manualCards');
    manualCards[card.id] = card;
    await chrome.storage.local.set({ manualCards });
    return { ok: true, card };
  },

  // Returns the removed card, so it can be put back (Undo).
  async removeManual(id) {
    if (PerkStore.readOnly) return null;
    const { manualCards = {} } = await chrome.storage.local.get('manualCards');
    const card = manualCards[id] || null;
    delete manualCards[id];
    await chrome.storage.local.set({ manualCards });
    return card;
  },

  async restoreManual(card) {
    if (!card?.id || PerkStore.readOnly) return;
    const { manualCards = {} } = await chrome.storage.local.get('manualCards');
    manualCards[card.id] = card;
    await chrome.storage.local.set({ manualCards });
  },

  // Hidden = not listed in My cards and not suggested later. It still gets offers and shows in My offers.
  async setHidden(key, hidden) {
    if (PerkStore.readOnly) return;
    const { cardSettings = {} } = await chrome.storage.local.get('cardSettings');
    if (hidden) cardSettings[key] = { ...cardSettings[key], hidden: true };
    else if (cardSettings[key]) delete cardSettings[key].hidden;
    await chrome.storage.local.set({ cardSettings });
  },
};
