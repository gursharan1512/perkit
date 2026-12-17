// PerkIt: understands the offer list Chase's own page downloads (no extra requests are made).
//
// Loaded twice:
//   - in the page (src/page/chase-listen.js uses extract() to keep ONLY offer fields;
//     the same download also has account details, which are dropped right there)
//   - in PerkIt's content script (src/banks/chase.js uses fields() to fill in offer details)
//
// This data only ADDS details (exact date, reward, min spend, cap). What's on screen still
// decides which offers exist, which are added, and what gets clicked.
// If Chase changes this format, extract() returns nothing and PerkIt reads the screen as before.

var PerkChaseData = {
  // The request Chase's offers hub makes for the current card's offers.
  URL_RE: /\/digital-customer-targeted-offers\/v\d+\/customer-offers(?:[?#]|$)/,
  MAX_OFFERS: 1000,

  str: (v, max) => (typeof v === 'string' ? v.slice(0, max) : null),
  num(v) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? parseFloat(v) : NaN;
    return Number.isFinite(n) && n >= 0 && n < 1e6 ? n : null;
  },

  // Chase response -> [{ account, total, offers: [{ id, status, merchant, end, type, amount, max, min, terms, places, site }] }]
  // Only these fields leave this function. Everything else in the response is ignored.
  extract(body) {
    const out = [];
    const groups = Array.isArray(body?.customerOffers) ? body.customerOffers : [];
    for (const g of groups) {
      const account = g?.digitalAccountIdentifier;
      if (!(typeof account === 'number' || typeof account === 'string') || !/^\d{1,20}$/.test(String(account))) continue;
      const offers = [];
      for (const o of Array.isArray(g.offers) ? g.offers.slice(0, this.MAX_OFFERS) : []) {
        const id = this.str(o?.offerIdentifier, 120);
        if (!id) continue;
        const opt = Array.isArray(o.offerDetails?.offerOptions) ? o.offerDetails.offerOptions[0] : null;
        const places = Array.isArray(o.offerDisplayDetails?.locationRestrictions)
          ? o.offerDisplayDetails.locationRestrictions.map((l) => this.str(l?.locationName, 80)).filter(Boolean).slice(0, 10)
          : [];
        offers.push({
          id,
          status: this.str(o.offerStatusName, 30),
          merchant: this.str(o.merchantDetails?.merchantName, 120),
          end: this.str(o.offerDetails?.offerEndTimestamp, 40),
          type: this.str(opt?.offerRewardTypeCode, 30),
          amount: this.num(opt?.offerAmount),
          max: this.num(opt?.maximumRewardOfferAmount),
          min: this.num(opt?.minimumSpendingAmount),
          terms: this.str(o.offerDisplayDetails?.termsAndConditionsText, 1500),
          places,
          site: this.site(o.offerDisplayDetails?.links),
          cat: Array.isArray(o.offerCategories) ? this.str(o.offerCategories[0]?.offerCategoryName, 40) : null, // "FOOD"
        });
      }
      out.push({ account: String(account), total: this.num(g.totalAvailableOfferCount), offers });
    }
    return out;
  },

  // The store's own website from the offer's links ("fredmeyer.com"), or null.
  // Many "Shop now" links go through a tracking site (l.cardlytics.com): never used, never opened.
  site(links) {
    // Not the store: the bank, and ad / tracking / short-link hosts. Where PerkIt's full list is
    // loaded (src/sites.js, on the Chase page), that decides; this short list covers the page listener.
    const SKIP =
      /(^|\.)(cardlytics\.com|chase\.com|jpmorgan\.com|jpmorganchase\.com|doubleclick\.net|googleadservices\.com|linksynergy\.com|awin1\.com|anrdoezrs\.net|dpbolvw\.net|jdoqocy\.com|kqzyfj\.com|tkqlhce\.com|emjcd\.com|sjv\.io|pxf\.io|impact\.com|shareasale\.com|rakuten\.com|bit\.ly|tinyurl\.com|ow\.ly|t\.co|lnkd\.in)$/;
    const isStore = (h) => (typeof PerkSites !== 'undefined' ? !!PerkSites.fromLink(h) : !SKIP.test(h));
    // Every link Chase gives, in order: the first that is a store's own site wins.
    for (const v of [links?.displayLink?.linkText, links?.displayLink?.linkUrlText, links?.callToActionLink?.linkUrlText]) {
      if (typeof v !== 'string') continue;
      const m = v.slice(0, 300).match(/(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,24})(?![a-z0-9-])/i);
      const h = m && m[1].toLowerCase().replace(/^www\./, '');
      if (h && h.length <= 100 && !SKIP.test(h) && isStore(h)) return h;
    }
    return null;
  },

  // Is this a well-formed offer from extract()? (Checked again on PerkIt's side.)
  valid(o) {
    return (
      o && typeof o.id === 'string' && o.id.length <= 120 &&
      (o.end == null || typeof o.end === 'string') &&
      (o.site == null || (typeof o.site === 'string' && /^[a-z0-9.-]{3,100}$/.test(o.site))) &&
      (o.cat == null || (typeof o.cat === 'string' && o.cat.length <= 40)) &&
      ['amount', 'max', 'min'].every((k) => o[k] == null || (typeof o[k] === 'number' && o[k] >= 0 && o[k] < 1e6))
    );
  },

  // Chase ends offers at 11:59 pm Eastern ("2026-12-28T04:59:59Z" -> "2026-12-27").
  endDate(ts) {
    const d = new Date(ts);
    if (!ts || isNaN(d)) return null;
    try {
      return d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // YYYY-MM-DD
    } catch {
      return d.toISOString().slice(0, 10);
    }
  },

  // One offer from extract() -> the facts PerkIt saves.
  fields(o, today) {
    const date = this.endDate(o.end);
    const reward =
      o.amount > 0 && o.type === 'PERCENTAGE' ? { kind: 'percent', value: o.amount }
      : o.amount > 0 && o.type === 'DOLLAR' ? { kind: 'fixed', value: o.amount }
      : null;
    const text = o.terms || '';
    const channel = /online only|only online|online purchases only/i.test(text)
      ? 'online'
      : /in[- ]store only|only in[- ]store/i.test(text)
        ? 'in-store'
        : null;
    return {
      reward,
      site: o.site || null,
      category: o.cat || null,
      expiry: date ? { date, source: 'exact', raw: o.end, seenAt: today } : null,
      terms: {
        minSpend: o.min > 0 ? o.min : null,
        maxReward: o.max > 0 ? o.max : null,
        channel,
        place: o.places?.length ? o.places.join(', ') : null,
        ...(text ? { text } : {}),
        from: 'page-data',
        at: new Date().toISOString(),
      },
    };
  },
};
