// Card colours (a small picture of each card), by card name, else by bank.
// Used by the popup and by the box on store sites (src/background.js).

var PerkArt = {
  ART: [
    [/platinum|delta/i, ['#e3e6ea', '#9aa3ad']],
    [/gold/i, ['#e9c46a', '#b8862f']],
    [/green/i, ['#5c9a78', '#2f5f46']],
    [/blue cash|blue business|\bblue\b/i, ['#3d8bef', '#1b4fa3']],
    [/hilton/i, ['#6b7f99', '#2e3b4e']],
    [/marriott|bonvoy/i, ['#55555c', '#1f1f23']],
    [/sapphire reserve/i, ['#2b3a5c', '#0c1424']],
    [/sapphire/i, ['#3a63b0', '#162a55']],
    [/freedom/i, ['#4a8ae0', '#1d4d9b']],
    [/prime|amazon/i, ['#37475a', '#131a22']],
    [/united/i, ['#2f5aa8', '#142a5c']],
    [/southwest/i, ['#3d5fd0', '#1e2f80']],
    [/\bink\b/i, ['#3b3f46', '#16181c']],
    [/custom cash/i, ['#5fb3d9', '#1f6f9b']],
    [/double cash/i, ['#4a4f57', '#1c1f24']],
    [/strata|premier|prestige/i, ['#2a3550', '#0f1626']],
    [/costco/i, ['#d9dde2', '#8a929c']],
    [/aadvantage/i, ['#8a97a8', '#3c4a5c']],
  ],
  BANK: { amex: ['#2e7fcf', '#134a85'], chase: ['#2a6fd1', '#0d3b7a'], citi: ['#1f6fb5', '#0b3d6e'], wellsfargo: ['#d71e28', '#8a1219'] },

  colors(name, bankId) {
    const hit = this.ART.find(([re]) => re.test(name || ''));
    return hit ? hit[1] : this.BANK[bankId] || ['#8a94a3', '#4b5563'];
  },
};

if (typeof module !== 'undefined') module.exports = PerkArt;
