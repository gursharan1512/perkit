// PerkIt background: tells a bank page which browser tab it is in.
// A run belongs to one tab. The page's own storage can't be trusted for that: banks often clear
// it when they sign you out, and a sign-in page may be a different site. Chrome's tab id stays
// the same through reloads and sign-ins. Nothing else happens here (no network, no data).
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.cmd === 'whoami') reply({ tabId: sender.tab?.id ?? null });
});
