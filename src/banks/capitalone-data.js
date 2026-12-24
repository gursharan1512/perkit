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
    const id = this.key(s);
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

  // A dollar reward ("$30 back", "Up to $50 back", "Spend $5, earn $5"): the offers whose terms
  // PerkIt reads (Capital One allows only a few detail requests a day).
  // Most offer details PerkIt asks Capital One for in a day (the content script and the popup use it).
  // Its firewall blocked a browser for a day after ~58 quick requests in about 30 minutes; PerkIt waits
  // 4–5 s between requests and stops at the first refusal.
  PER_DAY: 50,
  // How PerkIt reads terms. Raised when it learns to read more (2: "between $X and $Y" tiers): terms
  // saved by an older version are read again.
  TERMS_V: 2,
  NONE_DAYS: 7, // an offer Capital One had no details for: asked again after this many days
  TERMS_DAYS: 30, // read an offer's terms again after this long
  // Terms read by this version, not too old: nothing to ask.
  hasTerms(o, today) {
    const at = o?.terms?.at;
    return !!at && o.terms.v === this.TERMS_V && (Date.parse(today) - Date.parse(at.slice(0, 10))) / 864e5 < this.TERMS_DAYS;
  },
  // Capital One had no details for it lately (so it isn't asked, and isn't counted as missing).
  // Saving terms clears termsNone (PerkStore.saveDetails), so an older copy of the terms doesn't hide it.
  noTerms(o, today) {
    if (this.hasTerms(o, today) || !/^\d{4}-\d{2}-\d{2}$/.test(o?.termsNone || '')) return false;
    return (Date.parse(today) - Date.parse(o.termsNone)) / 864e5 < this.NONE_DAYS;
  },
  dollar: (deal) => /\$\s?\d/.test(String(deal || '')),

  // The id PerkIt uses for a store (the same in records() and the details reader).
  key: (s) => s.site || String(s.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'),

  // One offer's details, as the page gets them when you open an offer (Dec 2026):
  //   { success, offer: { merchantTLD, merchantDisplayName, rewardDisplayText,
  //     termsAndConditions: [{ title, markdownTextSections: [text] }], disclaimer,
  //     affiliate: { callouts: [{ type: 'exclusion' | 'redirect_info' | 'usage_info', markdownText }] } } }
  // -> only the facts PerkIt keeps: { key, catch, exclusions, newOnly, minSpend, endDate }, or null.
  details(j, today = null) {
    const o = j && typeof j === 'object' ? j.offer : null;
    if (!o || typeof o !== 'object') return null;
    const site = this.site(o.merchantTLD);
    const name = this.str(o.merchantDisplayName, 120);
    if (!site && !name) return null;
    const md = (t) => this.str(String(t || '').replace(/\*\*|__|\[([^\]]*)\]\([^)]*\)/g, (m, x) => x || ''), 2000);
    const parts = [o.affiliate, o.cardLinked].filter((x) => x && typeof x === 'object');
    const callouts = parts.flatMap((x) => (Array.isArray(x.callouts) ? x.callouts : []));
    // Reward tiers: { name: "Purchases $200 and up", displayAmount: "$50 back" } -> { min: 200, reward: "$50 back" };
    // "Purchases between $120 and $200" -> min 120. "Purchases less than $120" / "$0 back" are not tiers.
    const tiers = parts
      .flatMap((x) => (Array.isArray(x.categories) ? x.categories : []))
      .map((c) => {
        const name = this.str(c?.name, 80);
        const m = name.match(/\$\s?([\d,]+(?:\.\d{2})?)\s*(?:and up|or more|\+)/i) || name.match(/\bbetween \$\s?([\d,]+(?:\.\d{2})?)\s*(?:and\b|to\b|-|–)/i);
        const reward = this.str(c?.displayAmount, 40);
        return m && /[1-9]/.test(reward) ? { min: Number(m[1].replace(/,/g, '')), reward } : null;
      })
      .filter((t) => t && t.min > 0 && t.min < 100000)
      .sort((a, b) => a.min - b.min)
      .slice(0, 5);
    // "**Use by** Tuesday, December 29th" (no year: the next such date from today).
    const useBy = callouts.filter((c) => c?.type === 'duration').map((c) => md(c.markdownText)).join(' ').match(/([A-Z][a-z]{2,8})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?/);
    const excl = callouts.filter((c) => c?.type === 'exclusion').map((c) => md(c.markdownText).replace(/^review exclusions:\s*/i, '')).join(' ');
    const terms = (Array.isArray(o.termsAndConditions) ? o.termsAndConditions : []).flatMap((t) => (Array.isArray(t?.markdownTextSections) ? t.markdownTextSections : [])).map(md);
    const all = [excl, ...terms, md(o.disclaimer)].join(' ');
    // New customers only: in the exclusions, or said plainly in the terms. Not "your first purchase
    // with the enrolled card" (card-linked offers say that for everyone).
    const NEW = /\bnew (customers?|members?|subscribers?)\b|\bfirst[- ]time (customers?|buyers?|shoppers?)\b|\bfirst (paid )?subscription\b/i;
    const newOnly = NEW.test(excl) || /\b(only|exclusively) (eligible |available |valid )?(for|to) new (customers?|members?|subscribers?)\b|\bnew (customers?|members?|subscribers?) only\b/i.test(all);
    const money = (x) => Number(String(x).replace(/,/g, ''));
    const min =
      all.match(/minimum (?:purchase|spend|order|transaction)(?: amount)?(?: of)?\s*\$\s?([\d,]+(?:\.\d{2})?)/i) ||
      all.match(/(?:spend|purchase|order) of \$\s?([\d,]+(?:\.\d{2})?) or more/i) ||
      all.match(/\$\s?([\d,]+(?:\.\d{2})?) or more/i);
    const end0 = all.match(/(?:expires?|ends?|valid (?:through|until)|available (?:through|until))\s*(?:on\s*)?(\d{1,2}\/\d{1,2}\/\d{2,4}|[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4})/);
    const t0 = today || new Date().toISOString().slice(0, 10);
    let endDate = end0 ? this.ymd(end0[1]) : null;
    if (!endDate && useBy) {
      const y = Number(t0.slice(0, 4));
      endDate = this.ymd(`${useBy[1].slice(0, 3)} ${useBy[2]}, ${useBy[3] || y}`);
      if (endDate && !useBy[3] && endDate < t0) endDate = this.ymd(`${useBy[1].slice(0, 3)} ${useBy[2]}, ${y + 1}`);
    }
    return {
      key: this.key({ site, name }),
      catch: newOnly ? 'New customers only' : null,
      ...(excl && { exclusions: excl.slice(0, 300) }),
      newOnly,
      minSpend: tiers.length ? tiers[0].min : min && money(min[1]) > 0 && money(min[1]) < 100000 ? money(min[1]) : null,
      ...(tiers.length && { tiers }),
      endDate: endDate && (!today || endDate >= today) ? endDate : null,
    };
  },

  // "1/31/27", "12/31/2026", "Jan 31, 2027" -> "2027-01-31" (or null).
  ymd(t) {
    const pad = (n) => String(n).padStart(2, '0');
    let m = String(t).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) {
      const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      return Number(m[1]) <= 12 && Number(m[2]) <= 31 ? `${y}-${pad(m[1])}-${pad(m[2])}` : null;
    }
    m = String(t).match(/^([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}),? (\d{4})$/);
    const mo = m && ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1]);
    return m && mo >= 0 ? `${m[3]}-${pad(mo + 1)}-${pad(m[2])}` : null;
  },

  // Turn read details into what saveDetails keeps on an offer (channel kept for in-store offers).
  saved(d, inStore) {
    const terms = { v: this.TERMS_V, ...(inStore && { channel: 'in-store' }), ...(d.minSpend && { minSpend: d.minSpend }), ...(d.tiers?.length && { tiers: d.tiers }), ...(d.catch && { catch: d.catch }), ...(d.exclusions && { exclusions: d.exclusions }), newOnly: !!d.newOnly };
    return { terms, expiry: d.endDate ? { date: d.endDate, source: 'exact' } : undefined };
  },

  // "Savor...1234" / "Savor …1234" (the card shown at the top of the page) -> "Savor …1234".
  cardLabel(text) {
    const m = String(text || '').trim().match(/^([A-Za-z][\w &'®+-]{1,40}?)\s*(?:\.{2,3}|…|•+)\s*(\d{4})$/);
    return m ? `${m[1].trim()} …${m[2]}` : null;
  },
};

if (typeof module !== 'undefined') module.exports = PerkC1Data;
