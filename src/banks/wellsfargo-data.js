// PerkIt: understands the deal list Wells Fargo's own Deals page keeps (no extra requests are made).
//
// Loaded twice:
//   - in the page (src/page/wellsfargo-listen.js uses slim() to keep ONLY deal fields; the page's
//     data also has customer details, which are dropped right there)
//   - in PerkIt's content script (src/banks/wellsfargo.js uses fields() to build what's saved)
//
// Wells Fargo Deals belong to you, not to one card: one list for all your eligible cards.
// Each deal's text has the facts PerkIt needs ("Earn 10% cash back on your Target purchase, with a
// $7.00 cash back maximum. Offer valid in-store only."). If the format changes, PerkIt reads the screen.

var PerkWFData = {
  MAX_DEALS: 1000,

  str: (v, max) => (typeof v === 'string' ? v.slice(0, max) : null),

  // HTML text -> plain text ("<b>Offer valid…</b><br/>" -> "Offer valid… ").
  plain(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&(rsquo|lsquo|#39|apos);/g, "'")
      .replace(/&(rdquo|ldquo|quot);/g, '"')
      .replace(/&[a-z]+;|&#\d+;/gi, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*/g, '\n')
      .trim();
  },

  // One deal from the page's data -> only the deal fields PerkIt uses. `activated` = in the page's
  // activated list. Card details (last 4 digits) are reduced to a count.
  slim(d, activated = false) {
    if (!d || typeof d !== 'object') return null;
    const id = this.str(d.merchantOfferId, 60);
    if (!id) return null;
    return {
      id,
      merchant: this.str(d.merchantName, 120),
      amount: this.str(String(d.dealAmount ?? ''), 20),
      amountType: this.str(d.amountType, 4), // "$" or "%"
      end: this.str(d.endDate || d.expirationDate, 20), // "12/31/26"
      category: this.str(d.categoryName, 40), // "SHOPPING", "FOOD_DRINK"
      status: this.str(d.status, 30), // "AVAILABLE"
      activated: !!activated || d.isActivated === true,
      cards: Array.isArray(d.cards) ? Math.min(d.cards.length, 99) : 0, // eligible cards to pick from (0 = no picking)
      multi: d.multiCardFlag === true,
      text: this.plain(this.str(d.longDescription, 6000)).slice(0, 1500),
    };
  },

  valid(o) {
    return (
      !!o && typeof o.id === 'string' && o.id.length <= 60 &&
      ['merchant', 'amount', 'amountType', 'end', 'category', 'status', 'text'].every((k) => o[k] == null || (typeof o[k] === 'string' && o[k].length <= 1500)) &&
      typeof o.activated === 'boolean' && typeof o.multi === 'boolean' && Number.isInteger(o.cards)
    );
  },

  // Clicking a deal activates it right away when there's no card to pick (Wells Fargo's own rule:
  // no eligible-card list, or one card and not a multi-card deal). Otherwise a card picker opens.
  oneClick: (o) => o.cards === 0 || (o.cards === 1 && !o.multi),

  // "12/31/26" -> "2026-12-31"
  endDate(s) {
    const m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
    if (!m) return null;
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const mo = +m[1];
    const d = +m[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  },

  // "$" 20 -> "$20 cash back"; "%" 5 -> "5% cash back" (as on the tile)
  dealText(o) {
    const n = String(o.amount || '').trim();
    if (!/^\d+(\.\d+)?$/.test(n)) return '';
    return o.amountType === '$' ? `$${n} cash back` : o.amountType === '%' ? `${n}% cash back` : '';
  },

  // The deal's text -> { minSpend, maxReward, channel }.
  //   "… with a $7.00 cash back maximum." / "… until a $3.00 cash back maximum is reached"
  //   "… when you spend $20 or more"
  //   "Offer valid online only" / "Offer valid in-store only" / "Offer only valid on purchases made at the pump"
  //   "Offer valid in-store in the US and online at US website kohls.com" (both)
  // Where it can be used comes only from the "Offer valid …" sentences (the store's own blurb often
  // says "shop online or in stores", which isn't a rule).
  terms(text) {
    // Only the deal's own sentences: the first paragraph ("Earn 10% … with a $9.00 cash back
    // maximum.") and "Offer valid …" ones. The store's blurb in between can name other amounts
    // ("free pickup when you spend $35 or more"), which aren't the deal's rules.
    const paras = String(text || '').split(/\n+/);
    const own = [paras[0] || '', ...paras.slice(1).filter((p) => /^\s*(earn|offer|valid|must|minimum|maximum)\b/i.test(p))];
    const t = own.join(' ').replace(/\s+/g, ' ');
    const money = '\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)';
    const pick = (re) => {
      const m = t.match(re);
      const v = m ? parseFloat(m[1].replace(/,/g, '')) : null;
      return v > 0 ? v : null;
    };
    const minSpend = pick(new RegExp(`(?:when you spend|purchases? of)\\s+${money}\\s+or more`, 'i'));
    const maxReward = pick(new RegExp(`${money}\\s+cash\\s?back\\s+maximum`, 'i'));
    const rules = (t.match(/offer (?:only )?valid[^.]*/gi) || []).join(' ');
    let channel = null;
    if (/\bonline only\b/i.test(rules)) channel = 'online';
    else if (/\bin-?store only\b|\bat the pump\b/i.test(rules)) channel = 'in-store';
    else {
      const online = /\bonline\b|\bmobile app\b/i.test(rules);
      const store = /\bin-?store\b|\bin-restaurant\b|\bin stores?\b|\bat participating locations\b/i.test(rules);
      channel = online && store ? 'any' : online ? 'online' : store ? 'in-store' : null;
    }
    return { minSpend, maxReward, channel };
  },

  // One deal from slim() -> the facts PerkIt saves. The terms are the deal's full text, so they
  // count as read ("Read full terms" has nothing left to open).
  fields(o, today) {
    const date = this.endDate(o.end);
    const t = this.terms(o.text);
    return {
      deal: this.dealText(o),
      expiry: date ? { date, source: 'exact', raw: o.end, seenAt: today } : null,
      category: o.category || null,
      // The whole text every time: replaces what was saved before (PerkStore.mergeTerms).
      terms: o.text ? { ...t, place: null, text: o.text, from: 'details', whole: true } : t.channel ? { channel: t.channel } : null,
    };
  },
};

if (typeof module !== 'undefined') module.exports = PerkWFData;
