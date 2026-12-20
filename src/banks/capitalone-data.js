// Capital One Offers (capitaloneoffers.com): turning the page's own offer list into PerkIt offers.
// Pure functions, used by the page script (src/page/capitalone-listen.js), the content script
// (src/banks/capitalone.js) and the tests (dev/tests/c1data.test.js).
//
// Capital One works differently from the other banks:
//   - "Online" offers (offerSources "affiliate") are a shopping portal: nothing to add. They pay only
//     if you start from Capital One's link and buy in that same browser session. Saved as status 'link'.
//   - "In-store" offers (offerSources "cardLinked") are activated, at most 3 per card at a time, on
//     Capital One's page. Saved as status 'instore'. PerkIt never activates them.
//   - The list comes in pages and has no end dates, so a save is never "complete": offers not seen
//     for AGE_OUT_DAYS are ended instead (PerkStore.tidy, `ageOut`).
//
// One feed item (as Capital One sends it, Dec 2026):
//   { merchantTLD: "walmart.com", merchantDisplayName: "Walmart", type: "Standard", id: "<long, changes per visit>",
//     text: "Online" | "In-Store & Online" | "In-Store & In-App" | "At the Pump", buttonText: "2% back",
//     offerSources: ["affiliate"] | ["cardLinked"] | ["affiliate","cardLinked"] | ["affiliate","coupon"] }

const PerkC1Data = {
  AGE_OUT_DAYS: 14,

  str: (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : ''),

  // A store website as Capital One names it ("walmart.com"), or null.
  site(v) {
    const s = typeof v === 'string' ? v.trim().toLowerCase().replace(/^www\./, '') : '';
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 100 ? s : null;
  },

  // Only what PerkIt keeps from one feed item (nothing about you or your account; the item's
  // own id is dropped: it changes on every visit).
  slim(o) {
    if (!o || typeof o !== 'object') return null;
    const sources = Array.isArray(o.offerSources) ? o.offerSources.filter((x) => typeof x === 'string').slice(0, 6) : [];
    const out = {
      name: this.str(o.merchantDisplayName, 120),
      site: this.site(o.merchantTLD),
      where: this.str(o.text, 40),
      deal: this.str(o.buttonText, 80),
      online: sources.includes('affiliate'),
      inStore: sources.includes('cardLinked'),
    };
    // A reward has a number ("2% back"); "Shop Now" is a teaser for an offer not revealed yet: skipped.
    return out.name && /\d/.test(out.deal || '') && (out.online || out.inStore) ? out : null;
  },

  // The feed's reply -> slim offers (null if it isn't a feed reply).
  fromFeed(j) {
    if (!j || typeof j !== 'object' || !Array.isArray(j.data)) return null;
    return j.data.slice(0, 500).map((o) => this.slim(o)).filter(Boolean);
  },

  // A slim offer -> a PerkIt offer record (without bank/cardId/key: the content script adds those).
  // Online and in-store are two records when a store has both (they work differently).
  records(s) {
    const id = s.site || s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const base = {
      merchant: s.name,
      deal: s.deal,
      ...(s.site && { bankSite: s.site }),
      ageOut: true,
      rawText: [s.name, s.where, s.deal].filter(Boolean).join(' | '),
    };
    const out = [];
    if (s.online) out.push({ ...base, bankOfferId: `${id}|online`, status: 'link' });
    if (s.inStore) out.push({ ...base, bankOfferId: `${id}|instore`, status: 'instore', terms: { channel: 'in-store' } });
    return out;
  },

  // "Savor...1234" / "Savor …1234" (the card shown at the top of the page) -> "Savor …1234".
  cardLabel(text) {
    const m = String(text || '').trim().match(/^([A-Za-z][\w &'®+-]{1,40}?)\s*(?:\.{2,3}|…|•+)\s*(\d{4})$/);
    return m ? `${m[1].trim()} …${m[2]}` : null;
  },
};

if (typeof module !== 'undefined') module.exports = PerkC1Data;
