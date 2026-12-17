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
