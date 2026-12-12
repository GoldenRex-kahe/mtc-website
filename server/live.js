// Live server control through the MTC plugin (every 2 seconds):
//  - who is online (head, team, world, coordinates, health, ping) and the server's health (TPS, memory), with a lag alert
//  - buttons for the plugin: kick, freeze, teleport, game mode, message, event countdown / pause, game rules, time, weather,
//    world border, broadcasts, allowed console commands; any of them can also be scheduled
//  - bans and mutes kept on the website, reports from /report, x-ray hints, the live console, scheduled restarts
//  - stats for the live event (kills, deaths, playtime) and automatic check-in when a registered player joins
//  - plugin auto-update: the plugin downloads the newer jar from the website and uses it after the next restart
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, evById, evBy, mcOf, alertStaff, pluginAuth, pluginSeen, logErr } = x;
  const P = () => (D().settings.plugin = D().settings.plugin || {});
  const L = () => (P().live = P().live || {});
  const now = () => new Date().toISOString();
  const clean = s => String(s == null ? '' : s).replace(/§./g, '').replace(/[\u0000-\u001f]/g, ' ').trim();
  const RED = 0xa63a2b, GREEN = 0x4c9a2a, GOLD = 0xF7931E;
  const IST = 'Asia/Kolkata';
  const dayKey = t => new Date(t).toLocaleDateString('en-CA', { timeZone: IST });
  const low = n => String(n || '').trim().replace(/^[.*]/, '').replace(/ /g, '_').toLowerCase();

  // ------------------------------------------------------------------ what the plugin last told us (memory only)
  const live = { at: 0, players: [], perf: null, history: [], console: [], watchUntil: 0, updateReady: '' };
  let lastHist = 0;

  // ------------------------------------------------------------------ actions for the plugin (delivered until it answers)
  const queue = []; const results = [];
  function act(type, args = {}, by = 'admin', label = '') {
    const a = { id: crypto.randomBytes(6).toString('hex'), type, args, by, label: label || type, at: Date.now() };
    queue.push(a); return a;
  }
  function expire() {
    for (let i = queue.length - 1; i >= 0; i--) if (Date.now() - queue[i].at > 2 * 60e3) { const [a] = queue.splice(i, 1); note(a, false, 'The Minecraft server did not answer (offline?).'); }
  }
  function note(a, ok, msg) { results.unshift({ id: a.id, label: a.label, by: a.by, ok, msg: clean(msg).slice(0, 300), at: now() }); results.splice(30); }

  // ------------------------------------------------------------------ bans, mutes (website lists, sent to the plugin when they change)
  const BANS = () => (L().bans = L().bans || []), MUTES = () => (L().mutes = L().mutes || []);
  const activeList = l => l.filter(b => !b.until || new Date(b.until) > Date.now());
  const listsV = () => crypto.createHash('sha1').update(JSON.stringify([activeList(BANS()), activeList(MUTES())])).digest('hex').slice(0, 12);

  // ------------------------------------------------------------------ schedules (any action at a time)
  const SCHED = () => (L().schedule = L().schedule || []);
  setInterval(() => {
    try {
      let changed = false;
      for (const s of SCHED()) if (!s.done && new Date(s.at) <= Date.now()) { s.done = now(); act(s.action.type, s.action.args, (s.by || 'admin') + ' (scheduled)', s.label); changed = true; }
      const keep = SCHED().filter(s => !s.done || Date.now() - new Date(s.done) < 7 * 864e5); if (keep.length !== SCHED().length) { L().schedule = keep; changed = true; }
      if (changed) store.save();
      expire();
    } catch (e) { logErr('live schedule', e); }
  }, 15e3).unref();

  // ------------------------------------------------------------------ the live event: names -> registrations (stats, check-in)
  function liveEvent() { const seen = pluginSeen(); return (seen && seen.slug && evBy(seen.slug)) || D().events.find(e => e.status === 'live') || null; }
  function regsByName(e) {
    const m = new Map(); if (!e) return m;
    for (const r of D().registrations) if (r.eventId === e.id && (r.status === 'approved' || r.status === 'pending')) { const n = low((mcOf(r.userId, r.username) || {}).mc || r.mc); if (n) m.set(n, r); }
    return m;
  }
  let dirty = false; setInterval(() => { if (dirty) { dirty = false; store.save(); } }, 30e3).unref();
  const statOf = r => (r.stats = r.stats || { kills: 0, deaths: 0, play: 0, days: {} });

  // ------------------------------------------------------------------ alerts kept quiet: once per thing
  const quiet = new Map(); const once = (k, ms) => { const t = quiet.get(k) || 0; if (Date.now() - t < ms) return false; quiet.set(k, Date.now()); return true; };
  let lagSince = 0, lagAlerted = false;

  // ------------------------------------------------------------------ plugin update: the jar the website has
  const JAR = path.join(__dirname, '..', 'plugin', 'MTCServerControl.jar'), YML = path.join(__dirname, '..', 'plugin', 'resources', 'plugin.yml');
  let jarInfo = { version: '', sha: '', mtime: 0 };
  function jarNow() {
    try { const st = fs.statSync(JAR); if (st.mtimeMs !== jarInfo.mtime) {
      const v = (fs.readFileSync(YML, 'utf8').match(/^version:\s*([\w.-]+)/m) || [])[1] || '';
      jarInfo = { version: v, sha: crypto.createHash('sha256').update(fs.readFileSync(JAR)).digest('hex'), mtime: st.mtimeMs }; } } catch {}
    return jarInfo;
  }

  // ------------------------------------------------------------------ the plugin's call
  on('POST', '/api/plugin/live', async req => {
    pluginAuth(req);
    const b = await readBody(req, 512 * 1024), t = Date.now(), e = liveEvent();
    const gap = live.at ? Math.min(30, (t - live.at) / 1000) : 0;
    if (Array.isArray(b.players)) {
      live.players = b.players.slice(0, 300).map(p => ({ n: clean(p.n).slice(0, 40), u: String(p.u || ''), be: !!p.be, team: clean(p.team).slice(0, 30), w: clean(p.w).slice(0, 40), x: Math.round(+p.x || 0), y: Math.round(+p.y || 0), z: Math.round(+p.z || 0),
        hp: Math.round(+p.hp || 0), food: Math.round(+p.food || 0), ping: +p.ping || 0, gm: clean(p.gm).slice(0, 12), frozen: !!p.frozen, muted: !!p.muted, rec: !!p.rec, staff: !!p.staff }));
      // playtime and automatic check-in for the live event
      if (e && e.status === 'live') {
        const m = regsByName(e), dk = dayKey(t);
        for (const p of live.players) { const r = m.get(low(p.n)); if (!r) continue;
          const s = statOf(r); s.play += gap; s.days[dk] = (s.days[dk] || 0) + gap; s.last = now();
          if (r.status === 'approved' && r.attended === undefined) { r.attended = true; r.attendedAuto = true; }
          dirty = true; }
      }
    }
    if (b.perf && typeof b.perf === 'object') {
      live.perf = { tps: +b.perf.tps || 0, mspt: +b.perf.mspt || 0, ram: +b.perf.ram || 0, ramMax: +b.perf.ramMax || 0, ents: +b.perf.ents || 0, chunks: +b.perf.chunks || 0, online: live.players.length, v: clean(b.perf.v).slice(0, 20) };
      if (t - lastHist > 30e3) { lastHist = t; live.history.push({ t, tps: live.perf.tps, ram: live.perf.ram, ramMax: live.perf.ramMax, online: live.players.length }); if (live.history.length > 1440) live.history.splice(0, live.history.length - 1440); }
      // lag alert: TPS under 15 for 2 minutes
      if (live.perf.tps && live.perf.tps < 15) { if (!lagSince) lagSince = t; if (!lagAlerted && t - lagSince > 120e3) { lagAlerted = true;
        alertStaff('system', { title: '⚠️ The Minecraft server is lagging', text: `TPS **${live.perf.tps.toFixed(1)}** (20 is normal) for 2 minutes. ${live.players.length} players online, ${live.perf.ents} entities, memory ${Math.round(live.perf.ram)} / ${Math.round(live.perf.ramMax)} MB.`, color: RED, tab: 'live' }); } }
      else if (live.perf.tps >= 18) { if (lagAlerted) alertStaff('system', { title: '✅ The server is smooth again', text: `TPS ${live.perf.tps.toFixed(1)}.`, color: GREEN, tab: 'live', noPing: true }); lagSince = 0; lagAlerted = false; }
    }
    if (b.updateReady) live.updateReady = clean(b.updateReady).slice(0, 20);
    if (Array.isArray(b.console)) { for (const l of b.console.slice(-300)) live.console.push(String(l).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 500)); if (live.console.length > 400) live.console.splice(0, live.console.length - 400); }
    for (const a of Array.isArray(b.acks) ? b.acks.slice(0, 50) : []) { const i = queue.findIndex(q => q.id === a.id); if (i >= 0) { const [q] = queue.splice(i, 1); note(q, !!a.ok, a.msg); } }
    for (const ev of Array.isArray(b.events) ? b.events.slice(0, 100) : []) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.t === 'death' && e && e.status === 'live') {   // kills and deaths for the leaderboard
        const m = regsByName(e), v = m.get(low(ev.p)), k = ev.killer && m.get(low(ev.killer));
        if (v) { statOf(v).deaths++; dirty = true; } if (k && k !== v) { statOf(k).kills++; dirty = true; }
      } else if (ev.t === 'report') {
        const rep = { id: crypto.randomBytes(5).toString('hex'), from: clean(ev.p).slice(0, 40), target: clean(ev.target).slice(0, 40), reason: clean(ev.reason).slice(0, 300), loc: clean(ev.loc).slice(0, 80), at: now() };
        const l = L().reports = L().reports || []; l.unshift(rep); l.splice(100); store.save();
        alertStaff('reports', { title: `🚩 Report: ${rep.target}`, text: `**${rep.from}** reported **${rep.target}**: ${rep.reason || '(no reason)'}`, fields: [{ name: 'Where', value: rep.loc ? '`' + rep.loc + '`' : '' }], color: GOLD, tab: 'live' });
      } else if (ev.t === 'xray') {
        const p = clean(ev.p).slice(0, 40);
        if (once('xray:' + p.toLowerCase(), 3600e3)) alertStaff('system', { title: `⛏️ Possible x-ray: ${p}`, text: `**${p}** mined **${+ev.count || 0} ${clean(ev.ore).toLowerCase().replace(/_/g, ' ')}** in ${+ev.minutes || 10} minutes. Worth a look (spectate them).`, fields: [{ name: 'Where', value: ev.loc ? '`' + clean(ev.loc) + '`' : '' }], color: GOLD, tab: 'live' });
      } else if (ev.t === 'spot' && e) {   // /mtcserver spot <name>: a teleport spot for the event
        const name = clean(ev.name).slice(0, 30) || 'all'; e.spots = e.spots || {}; e.spots[name] = clean(ev.loc).slice(0, 80); store.save();
      }
    }
    live.at = t; expire();
    const v = listsV(), j = jarNow();
    const out = { ok: true, actions: queue.map(a => ({ id: a.id, type: a.type, args: a.args, by: a.by })), watchConsole: live.watchUntil > t,
      restarts: L().restarts || [], update: j.version ? { version: j.version, sha: j.sha } : null, spots: e ? e.spots || {} : {}, listsV: v };
    if (b.listsV !== v) out.lists = { bans: activeList(BANS()).map(x => ({ n: low(x.name), u: x.uuid || '', until: x.until || '', reason: x.reason || '' })), mutes: activeList(MUTES()).map(x => ({ n: low(x.name), u: x.uuid || '', until: x.until || '', reason: x.reason || '' })) };
    return out;
  });
  // the jar, for the plugin's auto-update
  on('GET', '/api/plugin/jar-file', async (req, res) => {
    pluginAuth(req); if (!fs.existsSync(JAR)) throw err(404, 'No plugin file on the website.');
    res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(JAR));
  });

  // ------------------------------------------------------------------ admin
  const who = u => String((u && (u.name || u.un)) || 'admin').replace(/§/g, '').slice(0, 40);
  on('GET', '/api/admin/live', async (req, res, p, url) => {
    needAdmin(req); expire();
    if (url.searchParams.get('console') === '1') live.watchUntil = Date.now() + 20e3;
    const e = liveEvent(), connected = Date.now() - live.at < 15e3, j = jarNow(), seen = pluginSeen();
    const m = regsByName(e);
    return { connected, at: live.at ? new Date(live.at).toISOString() : '', players: connected ? live.players.map(pl => { const r = m.get(low(pl.n)); return { ...pl, registered: !!r, regTeam: r ? r.team || '' : '' }; }) : [],
      perf: connected ? live.perf : null, history: live.history.slice(-720), console: url.searchParams.get('console') === '1' ? live.console.slice(-250) : undefined,
      pending: queue.map(a => ({ label: a.label, by: a.by, at: new Date(a.at).toISOString() })), results, schedule: SCHED().filter(s => !s.done).sort((a, b) => a.at.localeCompare(b.at)),
      bans: activeList(BANS()), mutes: activeList(MUTES()), reports: (L().reports || []).filter(r => !r.done).slice(0, 30), restarts: L().restarts || [],
      event: e ? { id: e.id, title: e.title, status: e.status, spots: e.spots || {} } : null, plugin: { version: seen && seen.v || '', site: j.version, updateReady: live.updateReady },
      allowed: L().allowedHint || ['say', 'tp', 'give', 'time', 'weather', 'gamemode', 'effect', 'clear', 'kill', 'spawnpoint', 'xp', 'tellraw', 'title', 'difficulty', 'gamerule', 'worldborder', 'playsound'] };   // the plugin's default live.allowed-commands
  });
  // one button = one action for the plugin (now, or at a time)
  const ACTIONS = ['kick', 'freeze', 'tpspawn', 'tpto', 'gm', 'msg', 'countdown', 'pause', 'resume', 'rule', 'time', 'weather', 'border', 'broadcast', 'cmd', 'tpall', 'tpteams', 'unfreezeall', 'heal'];
  on('POST', '/api/admin/live/action', async req => {
    const u = needAdmin(req), b = await readBody(req);
    if (!ACTIONS.includes(b.type)) throw err(400, 'Unknown action.');
    const args = b.args && typeof b.args === 'object' ? JSON.parse(JSON.stringify(b.args)) : {};
    if (b.type === 'cmd') { args.command = String(args.command || '').replace(/^\//, '').trim().slice(0, 300); if (!args.command) throw err(400, 'Type a command.'); }
    if (['tpall', 'tpteams'].includes(b.type)) { const e = liveEvent(); args.spots = (e && e.spots) || {}; if (!Object.keys(args.spots).length) throw err(400, 'No teleport spots yet: stand on a spot in game and run /mtcserver spot all (or spot <team name>).'); }
    const label = String(b.label || b.type).slice(0, 120);
    if (b.at) {
      const at = new Date(b.at); if (!(at > Date.now())) throw err(400, 'Pick a time in the future.');
      const s = { id: crypto.randomBytes(6).toString('hex'), at: at.toISOString(), action: { type: b.type, args }, label, by: who(u) }; SCHED().push(s); store.save();
      return { ok: true, scheduled: s };
    }
    if (!(Date.now() - live.at < 15e3)) throw err(409, 'The Minecraft server is not connected (plugin 1.6.0 needed).');
    const a = act(b.type, args, who(u), label); return { ok: true, id: a.id };
  });
  on('DELETE', '/api/admin/live/schedule/:id', async (req, res, p) => { needAdmin(req); L().schedule = SCHED().filter(s => s.id !== p.id); store.save(); return { ok: true }; });
  // bans and mutes (minutes 0 = for ever); a ban also kicks them now
  on('POST', '/api/admin/live/punish', async req => {
    const u = needAdmin(req), b = await readBody(req), kind = b.kind === 'mute' ? 'mute' : 'ban';
    const name = clean(b.name).slice(0, 40); if (!/^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(name)) throw err(400, 'That is not a Minecraft name.');
    const mins = Math.max(0, Math.min(525600, Math.round(+b.minutes || 0)));
    const rec = { name, uuid: String(b.uuid || ''), reason: clean(b.reason).slice(0, 200), until: mins ? new Date(Date.now() + mins * 60e3).toISOString() : '', by: who(u), at: now() };
    const l = kind === 'ban' ? BANS() : MUTES(); const i = l.findIndex(x => low(x.name) === low(name)); if (i >= 0) l.splice(i, 1); l.unshift(rec);
    store.save();
    if (kind === 'ban' && Date.now() - live.at < 15e3) act('kick', { name, reason: `§cYou are banned${rec.until ? ' until ' + new Date(rec.until).toLocaleString('en-IN', { timeZone: IST, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}.${rec.reason ? '\n§7Reason: §f' + rec.reason : ''}` }, who(u), 'Ban ' + name);
    alertStaff('system', { title: `${kind === 'ban' ? '⛔ Banned' : '🔇 Muted'}: ${name}`, text: `By **${rec.by}**${rec.until ? ' until ' + new Date(rec.until).toLocaleString('en-IN', { timeZone: IST }) : ' (no end)'}${rec.reason ? '\n**Reason:** ' + rec.reason : ''}`, color: RED, tab: 'live', noPing: true });
    return { ok: true };
  });
  on('POST', '/api/admin/live/unpunish', async req => {
    needAdmin(req); const b = await readBody(req), l = b.kind === 'mute' ? MUTES() : BANS();
    const i = l.findIndex(x => low(x.name) === low(b.name)); if (i >= 0) l.splice(i, 1); store.save(); return { ok: true };
  });
  on('POST', '/api/admin/live/report-done', async req => { needAdmin(req); const b = await readBody(req); const r = (L().reports || []).find(x => x.id === b.id); if (r) { r.done = now(); store.save(); } return { ok: true }; });
  on('PUT', '/api/admin/live/restarts', async req => {
    needAdmin(req); const b = await readBody(req);
    const times = [...new Set(String(b.times || '').split(/[\s,]+/).filter(Boolean).map(t => { const m = /^(\d{1,2})[:.](\d{2})$/.exec(t); if (!m || +m[1] > 23 || +m[2] > 59) throw err(400, `"${t}" is not a time (use 24-hour like 05:00).`); return m[1].padStart(2, '0') + ':' + m[2]; }))].sort().slice(0, 6);
    L().restarts = times; store.save(); return { ok: true, restarts: times };
  });
  on('DELETE', '/api/admin/live/spot/:name', async (req, res, p) => { needAdmin(req); const e = liveEvent(); if (e && e.spots) { delete e.spots[p.name]; store.save(); } return { ok: true }; });

  // ------------------------------------------------------------------ the event page: live leaderboard
  on('GET', '/api/events/:slug/leaderboard', async (req, res, p) => {
    const e = evBy(p.slug); if (!e || e.status === 'draft') throw err(404, 'Event not found.');
    const regs = D().registrations.filter(r => r.eventId === e.id && r.status === 'approved' && r.stats);
    const players = regs.map(r => ({ name: (mcOf(r.userId, r.username) || {}).mc || r.mc || r.name, team: r.team || '', kills: r.stats.kills || 0, deaths: r.stats.deaths || 0, play: Math.round((r.stats.play || 0) / 60) }))
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.play - a.play);
    const tm = new Map(); for (const pl of players) if (pl.team) { const t = tm.get(pl.team) || { team: pl.team, kills: 0, deaths: 0, play: 0, players: 0 }; t.kills += pl.kills; t.deaths += pl.deaths; t.play += pl.play; t.players++; tm.set(pl.team, t); }
    const online = new Set(Date.now() - live.at < 15e3 ? live.players.map(x => low(x.n)) : []);
    return { players: players.map(pl => ({ ...pl, online: online.has(low(pl.name)) })), teams: [...tm.values()].sort((a, b) => b.kills - a.kills || b.play - a.play), live: e.status === 'live' };
  });
  // admin: put the leaderboard into the event results
  on('POST', '/api/admin/events/:id/results-from-stats', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    const b = await readBody(req), by = b.by === 'play' ? 'play' : 'kills', teams = !!b.teams;
    const regs = D().registrations.filter(r => r.eventId === e.id && r.status === 'approved' && r.stats);
    let rows = regs.map(r => ({ name: (mcOf(r.userId, r.username) || {}).mc || r.mc || r.name, team: r.team || '', kills: r.stats.kills || 0, play: Math.round((r.stats.play || 0) / 60) }));
    if (teams) { const tm = new Map(); for (const r of rows) if (r.team) { const t = tm.get(r.team) || { name: r.team, kills: 0, play: 0 }; t.kills += r.kills; t.play += r.play; tm.set(r.team, t); } rows = [...tm.values()]; }
    rows.sort((a, b) => b[by] - a[by]);
    e.results = rows.slice(0, 10).map((r, i) => ({ place: i + 1, name: r.name, points: String(by === 'kills' ? r.kills : r.play) }));   // shown as "N pts" on the event page store.save();
    return { ok: true, results: e.results };
  });
  return { NO_LOG: ['POST /api/plugin/live', 'GET /api/admin/live', 'GET /api/events/:slug/leaderboard'] };
};
