// PerkIt: understands the offer list Citi's own page downloads (no extra requests are made).
//
// Loaded twice:
//   - in the page (src/page/citi-listen.js uses extract() to keep ONLY offer fields;
//     the same download also has card details, which are dropped right there)
//   - in PerkIt's content script (src/banks/citi.js uses fields() to fill in offer details)
//
// This list gives exact end dates, store names and online/in-store, but NOT the minimum spend:
// that is only in each offer's details pop-up ("Earn $5 Back on a purchase of $40 or more").
// What's on screen still decides which offers exist, which are added, and what gets clicked.
// If Citi changes this format, extract() returns nothing and PerkIt reads the screen as before.

var PerkCitiData = {
  // The request Citi's Merchant Offers page makes for the current card's offers.
  URL_RE: /\/merchantOffers\/retrieve(?:[?#]|$)/,
  MAX_OFFERS: 1000,

  str: (v, max) => (typeof v === 'string' ? v.slice(0, max) : null),

  // Citi response -> { offers: [{ id, status, merchant, end, channel, title }] }
  // Only these fields leave this function. Everything else in the response is ignored.
  extract(body) {
    const groups = Array.isArray(body?.merchantOffers) ? body.merchantOffers : [];
    const seen = new Map();
    for (const g of groups) {
      // The row an offer sits in ("Dining", "Shopping"); "Featured" and the like say nothing about the store.
      const row = this.str(g?.displayOffersCategory, 40);
      const cat = row && !/^(featured|new|all|recommended|expiring|popular|for you|top)/i.test(row) ? row : null;
      for (const o of Array.isArray(g?.offers) ? g.offers : []) {
        const id = this.str(o?.offerId, 120);
        if (id && seen.has(id)) {
          if (cat && !seen.get(id).cat) seen.get(id).cat = cat; // also in a real category row
          continue;
        }
        if (!id || seen.size >= this.MAX_OFFERS) continue;
        seen.set(id, {
          id,
          status: this.str(o.offerStatus, 30), // AVAILABLE | ENROLLED
          merchant: this.str(o.merchantName, 120),
          end: this.str(o.offerEndDate, 40), // "Nov 30, 2026"
          channel: this.str(o.redemptionType, 30), // Online | Instore | Online_instore
          title: this.str(o.offerTitle, 60), // "$10 Back", "4% Back"
          cat, // "Dining", or null
        });
      }
    }
    return seen.size ? { offers: [...seen.values()] } : null;
  },

  valid(o) {
    return (
      o && typeof o.id === 'string' && o.id.length <= 120 &&
      ['status', 'merchant', 'end', 'channel', 'title', 'cat'].every((k) => o[k] == null || (typeof o[k] === 'string' && o[k].length <= 120))
    );
  },

  // "Nov 30, 2026" -> "2026-11-30"
  endDate(s) {
    const m = String(s || '').match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})$/);
    if (!m) return null;
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].slice(0, 3).toLowerCase());
    if (month < 0) return null;
    return `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  },

  channelOf: (c) => ({ online: 'online', instore: 'in-store', online_instore: 'any' })[String(c || '').toLowerCase()] || null,

  // One offer from extract() -> the facts PerkIt saves. Terms keep only what this list knows
  // (PerkStore.mergeTerms never replaces a known min spend with an empty one).
  fields(o, today) {
    const date = this.endDate(o.end);
    return {
      expiry: date ? { date, source: 'exact', raw: o.end, seenAt: today } : null,
      channel: this.channelOf(o.channel),
      category: o.cat || null,
    };
  },

  // Text of an offer's details pop-up -> { terms, expiry }.
  // "Enrolled / Macy's / $5 Back / Expires Nov 30, 2026 / ... / Offer Details / Earn $5 Back on a
  //  purchase of $55 or more. ... Max award is a $5 statement credit. / Terms of Use / ..."
  details(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    const i = t.search(/Offer Details/i);
    if (i < 0) return null;
    const body = t.slice(i + 'Offer Details'.length).trim();
    const money = '\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)';
    const pick = (...res) => {
      for (const re of res) {
        const m = body.match(re);
        if (m) return parseFloat(m[1].replace(/,/g, ''));
      }
      return null;
    };
    const anyPurchase = /\bon any purchase\b/i.test(body.slice(0, 200));
    const minSpend = anyPurchase
      ? null
      : pick(
          new RegExp(`purchases?\\s+of\\s+${money}\\s+or\\s+more`, 'i'),
          new RegExp(`spend\\s+${money}\\s+or\\s+more`, 'i'),
          new RegExp(`minimum\\s+(?:spend|purchase)\\s+(?:amount\\s+)?(?:of\\s+)?${money}`, 'i') // "Minimum Spend of $150 required"
        );
    const maxReward = pick(
      // "Max award is a $5 statement credit", "Maximum Reward of $15" (not "maximum limit of $2000", a spend limit)
      new RegExp(`max(?:imum)?\\s+(?:award|reward|cash\\s?back)\\s+(?:is\\s+)?(?:a\\s+)?(?:of\\s+)?${money}`, 'i'),
      new RegExp(`up\\s+to\\s+(?:a\\s+total\\s+of\\s+)?${money}`, 'i'),
      new RegExp(`maximum\\s+(?:of\\s+)?${money}`, 'i')
    );
    const online = /\bOnline\b/.test(t.slice(0, i));
    const inStore = /\bIn-Store\b/i.test(t.slice(0, i));
    const exp = t.slice(0, i).match(/Expires\s+([A-Z][a-z]{2,8}\.?\s+\d{1,2},\s*\d{4})/);
    const date = exp && this.endDate(exp[1]);
    return {
      terms: {
        minSpend: minSpend > 0 ? minSpend : null,
        maxReward: maxReward > 0 ? maxReward : null,
        channel: online && inStore ? 'any' : online ? 'online' : inStore ? 'in-store' : null,
        place: null,
        text: body.slice(0, 1500),
        from: 'details',
      },
      expiry: date ? { date, source: 'exact', raw: exp[0], seenAt: null } : null,
    };
  },
};
