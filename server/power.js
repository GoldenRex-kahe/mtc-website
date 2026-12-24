// Auto off / auto on for the Minecraft server (like Aternos). The MTC launcher (plugin/launcher) runs in the panel in
// place of the server jar. Every 20 s it asks this file "should Minecraft be on?", starts or stops it, and while it is
// off it answers the server list itself with the MOTD from here.
const fs = require('fs'), path = require('path');
const MIN = 60e3, ENDED = ['completed', 'unsuccessful', 'cancelled'];

module.exports = function install(x) {
  const { on, D, P, store, cfg, err, readBody, needAdmin, evBy, sessionOf, pluginAuth, pickEvent, stateOf, alertStaff = () => {}, whenDay, time, clean, backupBeforeOff = async () => '', driveLinked = () => false, hooks = {} } = x;
  const JAR = path.join(__dirname, '..', 'plugin', 'MTCLauncher.jar');
  const C = () => (P().power = P().power || { on: false, before: 15, after: 60, gap: 120 });
  // the launcher's last check-in: { at, mc: off | starting | on | stopping }
  const launcher = () => { const l = P().launcher; return l && Date.now() - new Date(l.at) < 3 * MIN ? l : null; };
  const standby = () => { const l = launcher(); return !!l && l.mc !== 'on'; };

  /** the times Minecraft is needed: [{ e, at, until }], soonest first. "until" is only for events an admin has to set to Live. */
  function openings(slug, now = Date.now()) {
    const out = [];
    for (const e of slug ? [evBy(slug)].filter(Boolean) : D().events) {
      if (e.status === 'draft' || ENDED.includes(e.status) || (e.serverControl || 'auto') !== 'auto') continue;
      if (e.status === 'live') { const s = sessionOf(e, now); if (s && !s.open && !s.over) out.push({ e, at: +new Date(s.opensAt), until: Infinity }); continue; }
      let at = e.start ? +new Date(e.start) : NaN; if (isNaN(at)) continue;
      const s = sessionOf(e, at); if (s && s.over) continue; if (s && !s.open) at = +new Date(s.opensAt);
      if (now < at + 180 * MIN) out.push({ e, at, until: at + 180 * MIN });   // start time passed but not Live yet: wait up to 3 h for the admin
    }
    return out.sort((a, b) => a.at - b.at);
  }

  function decide(slug, now = Date.now()) {
    const c = C(), ev = pickEvent(slug), st = stateOf(ev), next = openings(slug, now)[0] || null, l = launcher(), off = !!l && l.mc === 'off';
    const open = !!(st.managed && st.open);
    const r = (want, why, more) => ({ want, why, open, next: next ? new Date(next.at).toISOString() : null, onAt: next ? new Date(next.at - c.before * MIN).toISOString() : null, nextTitle: next ? next.e.title : '', ...more });
    if (open) { if (!c.lastOpen || now - c.lastOpen > MIN) { c.lastOpen = now; store.save(); } if (c.offNow) { delete c.offNow; store.save(); } }
    if (!c.on) return r('on', 'disabled');
    if (open) return r('on', 'open');
    if (next && now >= next.at - c.before * MIN) { if (c.offNow) { delete c.offNow; store.save(); } return r('on', 'opening-soon'); }
    if (!c.offNow) {
      if (c.keepUntil > now) return r('on', 'started-by-hand', { until: new Date(c.keepUntil).toISOString() });
      const offAt = Math.max((c.lastOpen || 0) + c.after * MIN, (c.since || 0) + 10 * MIN);
      if (now < offAt && !off) return r('on', 'after-event', { offAt: new Date(offAt).toISOString() });
      if (next && next.at - now < c.gap * MIN && !off) return r('on', 'next-is-close');
    }
    if (off) return r('off', 'off');
    // Minecraft is running and may go off: only when the plugin says that nobody is on and no backup is being made
    const s = P().seen;
    if (!s || now - new Date(s.at) > 90e3) return r('on', 'plugin-silent');
    if (people(s) > 0) return r('on', 'players-online');
    if (!c.emptyAt || now - c.emptyAt < 2 * MIN) return r('on', 'just-left');   // someone may only be rejoining
    if (s.backup && s.backup.busy) return r('on', 'backup');
    if (P().restoring && now - new Date(P().restoring.at) < 15 * MIN) return r('on', 'backup');
    // everyone has left: first a backup with today's last changes, then off
    if (wantsBackup(s)) {
      const k = c.bk; if (!k) return r('on', 'backup-first');
      if (!k.ok && !k.gaveUp) return r('on', 'backup-first');
    }
    return r('off', 'off');
  }
  const people = s => (s.all == null ? s.players + s.staffOnline : s.all);
  const wantsBackup = s => { const v = String(s.v || '').split('.').map(Number); return C().backup !== false && driveLinked() && (v[0] > 1 || v[1] >= 9); };
  /** on every check-in of the launcher: asks for the backup before turning off, and follows it. Two tries, then off anyway (the worlds are saved on the server too). */
  function followBackup(d, now = Date.now()) {
    const c = C(), s = P().seen;
    if (!['backup-first', 'backup', 'plugin-silent', 'off'].includes(d.why)) { if (c.bk) { delete c.bk; store.save(); } return; }   // someone is back or an event is near: make a new one later
    if (d.why !== 'backup-first') return;
    let k = c.bk;
    if (k && k.id && s.backup.offId === k.id) { if (s.backup.offOk) k.ok = true; else k.failed = true; }
    else if (k && !k.busy && now - k.at > 11 * MIN) k.failed = true;   // never picked up
    if (k && k.ok) return store.save();
    if (k && k.failed && k.tries >= 2) { k.gaveUp = true; store.save(); return alertStaff('system', { title: '⚠️ Turned off without a new backup', text: 'The backup before auto off failed twice, so Minecraft is turned off without it. The worlds are saved on the server as always.', color: 0xa63a2b, tab: 'backups' }); }
    if (k && !k.failed) return;
    k = c.bk = { at: now, tries: k ? k.tries + 1 : 1, busy: true }; store.save();
    backupBeforeOff(!c.offNow).then(id => { k.id = id; }, () => { k.failed = true; }).finally(() => { k.busy = false; store.save(); });
  }

  function texts(slug, d) {
    const ev = pickEvent(slug), title = clean(d.nextTitle || (ev && ev.title) || '').slice(0, 40), site = (cfg.publicUrl || '').replace(/^https?:\/\//, '');
    const L1 = title ? `§6§lMTC §8» §e${title}` : '§6§lMTC EVENTS', head = '§6§lMTC EVENTS\n\n', foot = `\n\n§8${site}`;
    const at = d.next && +new Date(d.next) > Date.now() ? `§f${whenDay(d.next)} ${time(d.next)}` : '';
    return {
      motd: `${L1}\n${at ? `§c§lSERVER OFF §8| §7Opens ${at}` : '§c§lSERVER OFF §8| §7See you at the next event!'}`,
      kick: `${head}§c§lSERVER OFF\n\n${at ? `§7The server is resting until the event.\n\n§fIt opens §e${whenDay(d.next)} at ${time(d.next)}§f.\n§aPlease be ready on time!` : '§7There is no event right now.\n\n§fWatch the MTC Discord for the next one.'}${foot}`,
      startMotd: `${L1}\n§e§lSTARTING... §8| §7Ready in a minute or two`,
      startKick: `${head}§e§lTHE SERVER IS STARTING\n\n§7Try again in a minute or two.${foot}`,
    };
  }

  const MC = ['off', 'starting', 'on', 'stopping'];
  on('GET', '/api/plugin/power', async (req, res, p, url) => {
    pluginAuth(req);
    const q = k => url.searchParams.get(k) || '', slug = q('event').slice(0, 80), c = C();
    const from = P().launcher && P().launcher.mc;
    P().launcher = { at: new Date().toISOString(), mc: MC.includes(q('mc')) ? q('mc') : 'off', v: q('v').slice(0, 20), slug };
    if (q('manual') === '1') { c.keepUntil = Date.now() + 120 * MIN; delete c.offNow; store.save(); }   // "start" typed in the panel console
    const s = P().seen, n = s ? people(s) : 0;
    if (!['on', 'stopping'].includes(P().launcher.mc) || n > 0) c.emptyAt = 0; else if (!c.emptyAt) c.emptyAt = Date.now();
    let d = decide(slug); followBackup(d);
    const to = P().launcher.mc; if (from && from !== to && hooks.power) try { hooks.power({ from, to, decision: decide(slug), backup: !!(c.bk && c.bk.ok) }); } catch (e) { console.error('power message', e); }
    if (P().launcher.mc === 'off' && c.bk) { delete c.bk; store.save(); }
    d = decide(slug);
    return { want: d.want, why: d.why, onAt: d.want === 'off' && d.onAt ? +new Date(d.onAt) : 0, ...texts(slug, d) };
  });

  const view = () => {
    const l = P().launcher || null, slug = (l && l.slug) || (P().seen && P().seen.slug) || '', c = C(), d = decide(slug);
    return { on: !!c.on, backup: c.backup !== false, drive: driveLinked(), before: c.before, after: c.after, gap: c.gap, jar: fs.existsSync(JAR), launcher: l, connected: !!launcher(), decision: d, motd: texts(slug, d).motd };
  };
  on('PUT', '/api/admin/plugin/power', async req => {
    needAdmin(req); const b = await readBody(req), c = C();
    const num = (v, lo, hi, name) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw err(400, `${name} must be a whole number from ${lo} to ${hi}.`); return n; };
    const next = { before: b.before === undefined ? c.before : num(b.before, 5, 180, 'Minutes before opening'), after: b.after === undefined ? c.after : num(b.after, 5, 1440, 'Minutes after closing') };
    Object.assign(c, next);
    if (b.backup !== undefined) c.backup = !!b.backup;
    if (b.on !== undefined) { if (b.on && !c.on) c.since = Date.now(); c.on = !!b.on; delete c.offNow; }
    store.save(); return { ok: true, power: view() };
  });
  function act(action) {   // START NOW / TURN OFF NOW, also from /server in Discord
    const c = C(); if (!['start', 'stop'].includes(action)) throw err(400, 'Pick start or stop.');
    if (!launcher()) throw err(409, 'The launcher is not connected.');
    if (!c.on) throw err(409, 'Turn auto off / on first.');
    if (action === 'start') { c.keepUntil = Date.now() + 120 * MIN; delete c.offNow; }
    else {
      const d = view().decision;
      if (d.why === 'open' || d.why === 'opening-soon') throw err(409, 'The server is open or opens soon. Press CLOSE NOW on the event first.');
      c.offNow = true; delete c.keepUntil;
    }
    store.save();
  }
  on('POST', '/api/admin/plugin/power', async req => { needAdmin(req); act((await readBody(req)).action); return { ok: true, power: view() }; });
  on('GET', '/api/admin/plugin/launcher', async (req, res) => {
    needAdmin(req); if (!fs.existsSync(JAR)) throw err(404, 'The launcher file is missing on the website server.');
    res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Disposition': 'attachment; filename="MTCLauncher.jar"', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(JAR));
  });
  const slugOf = () => (P().launcher && P().launcher.slug) || '';
  return { view, standby, decide, followBackup, slugOf, act, isOn: () => !!C().on, connected: () => !!launcher(), openings: () => openings(slugOf() || (P().seen && P().seen.slug) || ''), event: () => pickEvent(slugOf() || (P().seen && P().seen.slug) || '') };
};
