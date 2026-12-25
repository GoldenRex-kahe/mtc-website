// Possible account sharing: somebody else plays on a registered player's Minecraft account.
// The plugin reports each online player's address, client (Java) or device (Bedrock) and game language. Here they are compared
// with what that account used before. A changed address alone proves nothing (mobile data gets a new one all the time), so:
//  - same provider network (IPv4 /16, IPv6 /32): learned, no alert
//  - new network: "worth a look" alert, then learned
//  - new address that another player uses, or a new network together with another device: "likely" alert; NOT learned until
//    staff press IT'S FINE, so it alerts again at the next visit
// An address used by 4+ players (school, proxy, shared mobile address) is no evidence. Staff only; addresses are not sent to Discord.
const crypto = require('crypto');

module.exports = function install({ on, L, IPS, store, err, readBody, needAdmin, alertStaff, low, clean, who, clock = Date.now }) {
  const DAY = 864e5, S = () => { const s = L().share = L().share || {}; s.known = s.known || {}; s.alerts = s.alerts || []; if (s.on === undefined) s.on = true; return s; };
  const sess = new Map();   // name -> { key, first, last, done }
  const parts6 = ip => { const [a, b = ''] = ip.split('%')[0].split('::'), h = a ? a.split(':') : [], t = b ? b.split(':') : []; return ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h; };
  const v4 = ip => ip.replace(/^::ffff:(?=\d+\.)/i, '');
  const keyOf = ip => (ip = v4(ip), ip.includes(':') ? parts6(ip).slice(0, 4).map(x => parseInt(x || '0', 16).toString(16)).join(':') : ip);   // one home = one IPv4 address or one IPv6 /64
  const netOf = key => key.includes(':') ? key.split(':').slice(0, 2).join(':') : key.split('.').slice(0, 2).join('.');
  const cap = (o, n) => { const k = Object.keys(o); if (k.length > n) k.sort((a, b) => o[a] - o[b]).slice(0, k.length - n).forEach(x => delete o[x]); };

  function usersOf(key, me) {   // other players who use this address
    const t = clock(), names = new Set();
    for (const [n, k] of Object.entries(S().known)) if (n !== me && k.ips[key] && t - k.ips[key] < 30 * DAY) names.add(n);
    for (const [n, l] of Object.entries(IPS())) if (n !== me && !S().known[n] && l.some(ip => keyOf(ip) === key)) names.add(n);
    return [...names];
  }
  function learn(k, key, dev, lang) { const t = clock(); k.ips[key] = t; cap(k.ips, 12); if (dev) { k.devs[dev] = t; cap(k.devs, 6); } if (lang) { k.langs[lang] = t; cap(k.langs, 6); } if (k.bad) delete k.bad[key]; }

  function check(name, be, key, dev, lang, prev) {
    const n = low(name), s = S(), t = clock(), k = s.known[n];
    if (k.ips[key]) { learn(k, key, dev, lang); return; }
    const newNet = !Object.keys(k.ips).some(x => netOf(x) === netOf(key)), others = usersOf(key, n), why = []; let score = 0;
    if (others.length && others.length < 4) { score += 3; why.push('Same internet address as ' + others.join(', ')); }
    if (newNet) {
      score += 1; why.push('Internet connection never used by this account before');
      if (dev && Object.keys(k.devs).length && !k.devs[dev]) { score += be ? 2 : 1; why.push((be ? 'Different device: ' : 'Different Minecraft client: ') + dev + ' (before: ' + Object.keys(k.devs).join(', ') + ')'); }
      if (lang && Object.keys(k.langs).length && !k.langs[lang]) { score += 2; why.push('Different game language: ' + lang + ' (before: ' + Object.keys(k.langs).join(', ') + ')'); }
      if (prev && prev.key !== key && t - prev.last < 10 * 60e3) { score += 1; why.push('Was on another connection ' + Math.max(1, Math.round((t - prev.last) / 60e3)) + ' min ago'); }
    }
    const likely = score >= 3;
    if (!score) return learn(k, key, dev, lang);
    if (!likely) learn(k, key, dev, lang);
    k.bad = k.bad || {}; if (likely && t - (k.bad[key] || 0) < 6 * 3600e3) return;   // not again for every rejoin
    if (likely) { k.bad[key] = t; cap(k.bad, 12); }
    if (!s.on) return;
    s.alerts.unshift({ id: crypto.randomBytes(5).toString('hex'), at: new Date(t).toISOString(), name, likely, why, key, dev, lang }); s.alerts.splice(60);
    alertStaff('system', { title: `${likely ? '🚨 Possible account sharing' : '👀 New connection'}: ${name}`, color: likely ? 0xa63a2b : 0xF7931E, tab: 'server', noPing: !likely,
      text: why.map(w => '• ' + w).join('\n') + (likely ? '\n\nThis is a hint, not proof (a brother, a friend\'s Wi-Fi or mobile data can look the same). Ask the player in voice chat before you act.' : '\n\nOften normal: Wi-Fi to mobile data, or playing somewhere else.') });
  }

  // called with every report of the plugin, before the address is added to the list for IP bans
  function seen(players) {
    const t = clock(); let dirty = false;
    for (const p of players) {
      const ip = String(p.ip || '').slice(0, 45), n = low(p.n); if (!ip || !n || p.staff) continue;
      const key = keyOf(ip), s = S(); let x = sess.get(n);
      if (!Object.hasOwn(s.known, n)) { const k = s.known[n] = { ips: {}, devs: {}, langs: {} }; for (const old of IPS()[n] || []) k.ips[keyOf(old)] = t; if (!Object.keys(k.ips).length) k.ips[key] = t; dirty = true; }
      if (!x || x.key !== key || t - x.last > 60e3) { x = { key, first: t, last: t, done: false, prev: x }; if (x.prev) x.prev = { key: x.prev.key, last: x.prev.last }; sess.set(n, x); }
      x.last = t;
      if (!x.done && t - x.first >= 6e3) { x.done = true; dirty = true; check(clean(p.n).slice(0, 40), !!p.be, key, clean(p.dev).slice(0, 40).toLowerCase(), clean(p.lang).slice(0, 12).toLowerCase(), x.prev); }   // the client tells its name a moment after the join
    }
    return dirty;
  }

  on('PUT', '/api/admin/live/sharing', async req => { needAdmin(req); const b = await readBody(req); S().on = !!b.on; store.save(); return { ok: true, on: S().on }; });
  on('POST', '/api/admin/live/sharing/:id', async (req, res, p) => {   // fine = this connection belongs to the player; done = only remove the line
    const u = needAdmin(req), b = await readBody(req), s = S(), a = s.alerts.find(x => x.id === p.id); if (!a) throw err(404, 'That alert is gone.');
    if (b.fine && s.known[low(a.name)]) learn(s.known[low(a.name)], a.key, a.dev, a.lang);
    s.alerts = s.alerts.filter(x => b.fine ? !(low(x.name) === low(a.name) && x.key === a.key) : x.id !== a.id); store.save(); return { ok: true, by: who(u) };
  });
  return { seen, view: () => ({ on: S().on, alerts: S().alerts.map(({ key, ...a }) => a) }), clear: () => { const n = Object.keys(S().known).length; L().share = { on: S().on }; sess.clear(); return n; } };
};
