// Shared offer logic: turning bank text into facts, and facts back into words.
// Used by the bank content scripts (parsing) and the popup (display, comparing).
//
// Rule: we SAVE facts (reward, min spend, cap, dates) and BUILD sentences only
// when showing them. Change describe() to change how every offer reads.

const PerkOffers = {
  num: (s) => parseFloat(String(s).replace(/,/g, '')),

  // "$10 cash back" -> {kind:"fixed", value:10}; "15% back" -> {kind:"percent", value:15}
  parseReward(text) {
    const t = String(text || '');
    let m;
    // Amex style: "Spend $300 or more, earn $75 back" / "earn 5,000 Membership Rewards points"
    if ((m = t.match(/earn\s+(\d+(?:\.\d+)?)\s*%/i))) return { kind: 'percent', value: this.num(m[1]) };
    if ((m = t.match(/earn\s+\$\s?(\d[\d,]*(?:\.\d+)?)/i))) return { kind: 'fixed', value: this.num(m[1]) };
    if ((m = t.match(/earn\s+(\d[\d,]*)\s+(?:membership rewards®?\s+|bonus\s+)?(points|miles)\b/i)))
      return { kind: m[2].toLowerCase(), value: this.num(m[1]) };
    if (/points? per (eligible )?dollar/i.test(t)) return null; // "+5 points per dollar": no fixed value
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*%/))) return { kind: 'percent', value: this.num(m[1]) };
    // "$10 back" / "$10 cash back" / "$10 statement credit" first; then the first amount that isn't
    // a minimum spend ("Spend $50 or more, get $10 back" is $10, not $50).
    if ((m = t.match(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(?:cash\s*)?(?:back|statement credit|credit|off)\b/i)))
      return { kind: 'fixed', value: this.num(m[1]) };
    for (const d of t.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)) {
      const before = t.slice(Math.max(0, d.index - 25), d.index);
      const after = t.slice(d.index + d[0].length, d.index + d[0].length + 12);
      if (/(spend|purchases?\s+of|minimum(?:\s+\w+)?(?:\s+of)?)\s*$/i.test(before) || /^\s*(or more|\+)/i.test(after)) continue;
      return { kind: 'fixed', value: this.num(d[1]) };
    }
    if ((m = t.match(/(\d[\d,]*)\s*(points|miles)/i))) return { kind: m[2].toLowerCase(), value: this.num(m[1]) };
    return null;
  },

  // Facts from an offer's details: minimum spend, cap, where it can be used.
  parseTerms({ limitations = '', restriction = '', description = '' }) {
    const text = `${limitations} ${description}`;
    const money = '\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)';
    const pick = (...res) => {
      for (const re of res) {
        const m = text.match(re);
        if (m) return this.num(m[1]);
      }
      return null;
    };
    const minSpend = pick(
      new RegExp(`spend\\s+${money}\\s+or\\s+more`, 'i'),
      new RegExp(`(?:minimum|min\\.?)\\s+(?:purchase|spend)\\s+(?:of\\s+)?${money}`, 'i'),
      new RegExp(`purchases?\\s+of\\s+${money}\\s+or\\s+more`, 'i')
    );
    const maxReward = pick(
      new RegExp(`up\\s+to\\s+(?:a\\s+total\\s+of\\s+)?${money}`, 'i'),
      new RegExp(`\\(total\\s+of\\s+${money}\\)`, 'i'),
      new RegExp(`${money}\\s+cash\\s+back\\s+maximum`, 'i'),
      new RegExp(`maximum\\s+(?:of\\s+)?${money}`, 'i')
    );
    let channel = null;
    let place = null;
    if (/online only/i.test(restriction)) channel = 'online';
    else if (/use only at\s+(.+)/i.test(restriction)) {
      channel = 'in-store';
      place = restriction.match(/use only at\s+(.+)/i)[1].trim();
    } else if (/gas pump/i.test(restriction)) channel = 'in-store';
    else if (/in-store or online/i.test(description)) channel = 'any';
    return { minSpend, maxReward, channel, place };
  },

  // "HP.com - Tech for Work, Home & Gaming" -> "hp"; "Chewy.com" -> "chewy".
  // Used to put the same store from different cards/banks side by side.
  // A card name for people to read: banks sometimes send it all in capitals ("TOTAL CHECKING"):
  // then "Total Checking" (short words that look like initials, like "IHG", stay as they are).
  // Names with any lowercase letter are left alone. Display only: never used to match cards.
  cardName(name) {
    const s = String(name ?? '');
    if (!/[A-Z]{2}/.test(s) || /[a-z]/.test(s)) return s;
    const SMALL = new Set(['ONE', 'THE', 'AND', 'FOR', 'OF', 'TO', 'BY', 'CARD', 'PAY']);
    return s.replace(/[A-Z][A-Z']*/g, (w) => (w.length <= 3 && !SMALL.has(w) ? w : w[0] + w.slice(1).toLowerCase()));
  },

  // PerkIt's offer categories (not shown yet; kept so offers can be filtered by kind later).
  // From the bank's own category, saved with each offer as `bankCategory` ("FOOD", "Dining", "SHOPPING"):
  // Chase offerCategoryName, Amex applicableCategories[].optionType, Citi's category row.
  // A few store words win (pet stores are "Shopping" or "Home" at the banks), and fill in when the
  // bank sent none. Unknown = 'other'.
  CATEGORIES: ['dining', 'groceries', 'shopping', 'travel', 'gas', 'home', 'health', 'entertainment', 'services', 'pets', 'other'],
  category(o) {
    const name = String(o?.merchant || '');
    const petWords = /\bpets?\b|petco|petsmart|chewy|farmer'?s dog|\bbarkbox\b|\bvet(erinary)?\b|dogs?\b|\bcats?\b/i.test(name);
    const b = String(o?.bankCategory || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    const BANK = [
      [/\bpets?\b/, 'pets'], // Chase sends PET
      [/\b(food|dining|restaurants?)\b/, 'dining'],
      [/\bgrocer(y|ies)\b/, 'groceries'],
      [/\b(shopping|retail|merchandise)\b/, 'shopping'],
      [/\b(travel|hotels?|airlines?)\b/, 'travel'],
      [/\b(gas|auto|fuel)\b/, 'gas'],
      [/\bhome\b/, 'home'],
      [/\b(health|wellness|beauty|fitness)\b/, 'health'],
      [/\b(entertainment|streaming|music|movies?)\b/, 'entertainment'],
      [/\bservices?\b/, 'services'],
    ];
    const fromBank = b ? BANK.find(([re]) => re.test(b))?.[1] || 'other' : null;
    // Pet stores are "Shopping" or "Home" at the banks: their name wins, except over food ("Hot Dog …").
    if (petWords && fromBank !== 'dining' && fromBank !== 'groceries') return 'pets';
    // Gas and coffee chains the banks file elsewhere (Citi: Shell under Travel, BP and Starbucks
    // under "LifeStyleOffers"): the store's name wins.
    const GAS = /^(shell|bp|exxon|exxonmobil|mobil|chevron|texaco|sunoco|speedway|circle k|arco|valero|citgo|phillips 66|conoco|76|wawa|sheetz|quiktrip|racetrac|casey'?s)\b/i;
    const COFFEE = /^(starbucks|dunkin'?|peet'?s|tim hortons|dutch bros|caribou coffee|philz)\b/i;
    if (GAS.test(name.trim())) return 'gas';
    if (COFFEE.test(name.trim())) return 'dining';
    // A bank's catch-all group ("Other", "LifeStyleOffers") says little: try the store's name first.
    if (fromBank && fromBank !== 'other') return fromBank;
    const WORDS = [
      [/restaurant|pizza|grill|burger|cafe|coffee|bakery|kitchen|taco|sushi|steakhouse|bbq|doordash|grubhub|uber ?eats/i, 'dining'],
      [/hotel|resort|\binn\b|airlines?|airways|cruise|vacation|expedia|hilton|marriott|hyatt|rental car|hertz|avis/i, 'travel'],
      [/\bgas\b|fuel|shell|chevron|exxon|\bbp\b|car wash|auto/i, 'gas'],
      [/grocery|market|foods\b|kroger|safeway|whole foods|instacart/i, 'groceries'],
      [/spotify|netflix|hulu|disney\+|youtube|paramount|peacock|theat(er|re)|cinema|tickets?/i, 'entertainment'],
    ];
    for (const [re, c] of WORDS) if (re.test(name)) return c;
    return fromBank || 'other';
  },

  merchantKey(name) {
    return String(name || '')
      .toLowerCase()
      .split(/\s+[-–|]\s+/)[0]
      .replace(/^www\./, '')
      .replace(/\.(com|net|org|co|us)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
  },

  reward: (o) => o.reward || PerkOffers.parseReward(o.deal),

  // Dollars this offer is worth on an order of `spend` dollars (null = can't tell).
  valueAt(o, spend) {
    const r = this.reward(o);
    if (!r) return null;
    const min = o.terms?.minSpend || 0;
    if (spend < min) return 0;
    if (r.kind === 'fixed') return r.value;
    if (r.kind === 'percent') return Math.min((spend * r.value) / 100, o.terms?.maxReward ?? Infinity);
    return null; // points/miles: value depends on the program
  },

  money: (n) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`),

  // How one offer reads. "$10 back on $50+", "15% back up to $25", "5% back up to $100 on $20+"
  describe(o) {
    // "Up to 15% back": the most, not the rate (plus a minimum, if the terms name one).
    // One reward tier ("Purchases $200 and up: $50 back") says it exactly: "$50 back on $200+".
    const tiers = o.terms?.tiers;
    if (tiers?.length === 1) return `${tiers[0].reward} on ${this.money(tiers[0].min)}+`;
    if (/^up to\b/i.test(o.deal || '')) return o.deal + (o.terms?.minSpend ? ` on ${this.money(o.terms.minSpend)}+` : '');
    const r = this.reward(o);
    if (!r) return o.deal || '';
    const t = o.terms || {};
    let s =
      r.kind === 'fixed'
        ? `${this.money(r.value)} back`
        : r.kind === 'percent'
          ? `${r.value}% back`
          : `${r.value.toLocaleString()} ${r.kind}`;
    if (r.kind === 'percent' && t.maxReward) s += ` up to ${this.money(t.maxReward)}`;
    if (t.minSpend) s += ` on ${this.money(t.minSpend)}+`;
    return s;
  },
};
