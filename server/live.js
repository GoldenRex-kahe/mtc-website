// Live server control through the MTC plugin (every 2 seconds):
//  - who is online (head, team, world, coordinates, health, ping) and the server's health (TPS, memory), with a lag alert
//  - buttons for the plugin: kick, freeze, teleport, game mode, message, event countdown / pause, game rules, time, weather,
//    world border, broadcasts, allowed console commands; any of them can also be scheduled
//  - bans and mutes kept on the website, reports from /report, x-ray hints, the live console, scheduled restarts
//  - stats for the live event (kills, deaths, playtime) and automatic check-in when a registered player joins
//  - plugin auto-update: the plugin downloads the newer jar from the website and uses it after the next restart
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, evById, evBy, mcOf, alertStaff, pluginAuth, pluginSeen, logErr, alertUser = () => {}, discord, dayHooks = {} } = x;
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
  const MODCFG = () => (L().modcfg = L().modcfg || { warnLimit: 3, warnBanMinutes: 1440, appeal: 'Ask an admin in the MTC Discord.' });
  const LOG = () => (L().modlog = L().modlog || []), WARNS = () => (L().warns = L().warns || []), IPS = () => (L().ips = L().ips || {});
  const logMod = e => { LOG().unshift({ id: crypto.randomBytes(5).toString('hex'), at: now(), ...e }); L().modlog = LOG().slice(0, 500); };
  const listsV = () => crypto.createHash('sha1').update(JSON.stringify([activeList(BANS()), activeList(MUTES()), MODCFG().appeal])).digest('hex').slice(0, 12);
  // the website account that uses this Minecraft name (for the Discord DM and "also block on the website")
  function userOfMc(name) { const n = low(name); for (const [uid, u] of Object.entries(D().users)) { const m = (mcOf(uid, u.username) || {}).mc || u.mc; if (m && low(m) === n) return uid; } return null; }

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

  // ------------------------------------------------------------------ game log: everything to a Discord channel (kept there for good), the recent part on the website
  const GL = () => (L().gamelog = L().gamelog || { channel: '', types: [] });
  // combat tag and anti-logout (the plugin does it; set on the website, Event tab)
  const COMBAT = () => (L().combat = L().combat || { on: false, seconds: 15, kill: true, mobs: false, cmds: ['spawn', 'home', 'homes', 'tpa', 'tpahere', 'tpaccept', 'warp', 'back', 'rtp', 'wild', 'tp', 'hub', 'lobby', 'ec', 'enderchest'] });
  on('PUT', '/api/admin/live/combat', async req => {
    needAdmin(req); const b = await readBody(req);
    L().combat = { on: !!b.on, seconds: Math.max(3, Math.min(120, Math.round(+b.seconds) || 15)), kill: b.kill !== false, mobs: !!b.mobs,
      cmds: [...new Set(String(b.cmds || '').split(/[\s,]+/).map(s => s.replace(/^\//, '').toLowerCase()).filter(s => /^[a-z0-9_:-]{1,32}$/.test(s)))].slice(0, 60) };
    store.save(); return { ok: true, combat: L().combat };
  });
  // protection against spawn killing (the plugin does it; times in seconds, 0 = off)
  const SPAWN = () => (L().spawn = L().spawn || { on: true, respawn: 120, first: 300, same: 0, alert: true });
  on('PUT', '/api/admin/live/spawn', async req => {
    needAdmin(req); const b = await readBody(req), sec = (v, d) => { const n = +v; return Number.isFinite(n) && v !== '' && v != null ? Math.max(0, Math.min(3600, Math.round(n))) : d; };
    L().spawn = { on: !!b.on, respawn: sec(b.respawn, 120), first: sec(b.first, 300), same: sec(b.same, 0), alert: b.alert !== false };
    store.save(); return { ok: true, spawn: L().spawn };
  });
  const kills = new Map();   // "killer|victim" -> times of the last kills
  function spawnKill(ev) {
    const k = clean(ev.killer).slice(0, 40), v = clean(ev.p).slice(0, 40), t = Date.now(); if (!SPAWN().alert || !k || !v || low(k) === low(v)) return;
    for (const [x, l] of kills) if (t - l[l.length - 1] > 600e3) kills.delete(x);
    const id = low(k) + '|' + low(v), l = (kills.get(id) || []).filter(x => t - x < 600e3); l.push(t); kills.set(id, l);
    if (l.length >= 3 && once('spawnkill:' + id, 1800e3)) alertStaff('system', { title: `🗡️ Possible spawn killing: ${k}`, text: `**${k}** killed **${v}** ${l.length} times in 10 minutes. Worth a look (normal in a duel or arena event).`, fields: [{ name: 'Where', value: ev.loc ? '`' + clean(ev.loc).slice(0, 80) + '`' : '' }], color: GOLD, tab: 'server' });
  }
  // a reminder in the game chat every hour while players are online (the first one 10 minutes after the first player joins)
  const TIP = () => (L().tip = L().tip || { on: true, every: 60, text: 'See something fishy? Use &e/report <player> <what happened>&f and the staff will check it.' });
  let tipNext = 0;
  function tipTick(t = Date.now()) {
    const c = TIP(); if (!c.on || t - live.at > 15e3 || !live.players.some(p => !p.staff)) { tipNext = 0; return; }
    if (!tipNext) tipNext = t + Math.min(10, c.every) * 60e3;
    if (t >= tipNext) { tipNext = t + c.every * 60e3; act('broadcast', { kind: 'chat', text: c.text, sub: '' }, 'automatic', 'Reminder: ' + c.text.replace(/&[0-9a-fk-or]/gi, '').slice(0, 40)); }
  }
  setInterval(() => { try { tipTick(); } catch (e) { logErr('reminder', e); } }, 20e3).unref();
  on('PUT', '/api/admin/live/tip', async req => {
    needAdmin(req); const b = await readBody(req), text = clean(b.text).slice(0, 200); if (b.on && !text) throw err(400, 'Type the reminder.');
    L().tip = { on: !!b.on, every: Math.max(5, Math.min(1440, Math.round(+b.every) || 60)), text: text || TIP().text }; tipNext = 0; store.save(); return { ok: true, tip: L().tip };
  });
  const sharing = require('./sharing')({ on, L, IPS, store, err, readBody, needAdmin, alertStaff, low, clean, who: u => who(u) });
  const LOG_KINDS = { join: 'Join / leave', chat: 'Chat', cmd: 'Commands', container: 'Chests & containers (taken / put)', drop: 'Drops', pickup: 'Pickups', break: 'Blocks broken', place: 'Blocks placed', bucket: 'Lava / water buckets', fire: 'Fire', sign: 'Signs', gamemode: 'Game mode', death: 'Deaths', pvp: 'PvP (who hit whom)', mob: 'Mob attacks on players', combatlog: 'Combat log outs' };
  const GFILE = path.join(cfg.DATA, 'gamelog.json');
  let glog = []; try { glog = JSON.parse(fs.readFileSync(GFILE, 'utf8')); } catch {}
  let glDirty = false, glOut = [];
  setInterval(() => { if (!glDirty) return; glDirty = false; try { fs.writeFileSync(GFILE + '.tmp', JSON.stringify(glog)); fs.renameSync(GFILE + '.tmp', GFILE); } catch (e) { logErr('game log', e); } }, 30e3).unref();
  function noteLog(ev) {
    const k = String(ev.k || ''); if (!LOG_KINDS[k]) return;
    const row = { at: new Date(+ev.at || Date.now()).toISOString(), k, p: clean(ev.p).slice(0, 40), m: clean(ev.m).slice(0, 400), loc: clean(ev.loc).slice(0, 60) };
    if (k === 'combatlog') alertStaff('system', { title: `⚔️ ${row.p} logged out in combat`, text: row.m, fields: [{ name: 'Where', value: row.loc ? '`' + row.loc + '`' : '' }], color: GOLD, tab: 'server', noPing: true });
    glog.push(row); if (glog.length > 3000) glog.splice(0, glog.length - 3000); glDirty = true;
    if (GL().channel) { glOut.push(row); if (glOut.length > 5000) glOut.splice(0, glOut.length - 5000); }
  }
  const TAG = { join: 'JOIN', chat: 'CHAT', cmd: 'CMD', container: 'CHEST', drop: 'DROP', pickup: 'PICKUP', break: 'BREAK', place: 'PLACE', bucket: 'BUCKET', fire: 'FIRE', sign: 'SIGN', gamemode: 'MODE', death: 'DEATH', pvp: 'PVP', mob: 'MOB', combatlog: 'COMBAT LOG' };
  const md = s => String(s).replace(/([*_~`|>\\])/g, '\\$1');
  let glBusy = false;
  async function glFlush() {   // every 5 seconds: one message with the new lines (Discord keeps them for good)
    if (glBusy || !glOut.length || !GL().channel || !discord) return; glBusy = true;
    try {
      const rows = glOut.splice(0, 60), parts = []; let cur = '';
      for (const r of rows) {
        const t = new Date(r.at).toLocaleTimeString('en-GB', { timeZone: IST, hour12: false });
        const line = `\`${t}\` **${TAG[r.k]}** ${md(r.p)} ${md(r.m)}${r.loc && !['chat', 'cmd', 'join'].includes(r.k) ? ` · \`${r.loc}\`` : ''}`.slice(0, 600);
        if ((cur + '\n' + line).length > 1900) { parts.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
      }
      if (cur) parts.push(cur);
      const g = GL();
      for (const content of parts) {
        if (g.webhook) { try { await discord.webhook(g.webhook.id, g.webhook.token, { content, username: 'MTC Game Log', avatar_url: cfg.publicUrl + '/assets/favicon-192.png', allowed_mentions: { parse: [] } }); continue; } catch (e) { if (e.status === 404 || e.status === 401) { delete g.webhook; store.save(); } else if (e.status === 429) { glOut.unshift(...rows); break; } else throw e; } }
        await discord.send(g.channel, { content, allowed_mentions: { parse: [] } });
      }
    } catch (e) { logErr('game log to Discord', e); } finally { glBusy = false; }
  }
  setInterval(() => glFlush().catch(() => {}), 5000).unref();
  on('GET', '/api/admin/live/logs', async (req, res, p, url) => {
    needAdmin(req); const q = low(url.searchParams.get('q') || ''), k = url.searchParams.get('k') || '';
    const rows = []; for (let i = glog.length - 1; i >= 0 && rows.length < 400; i--) { const r = glog[i]; if (k && r.k !== k) continue; if (q && !low(r.p).includes(q) && !String(r.m).toLowerCase().includes(q) && !String(r.loc).toLowerCase().includes(q)) continue; rows.push(r); }
    return { rows, kinds: LOG_KINDS, cfg: { channel: GL().channel, types: GL().types || [], webhook: !!GL().webhook }, total: glog.length };
  });
  on('PUT', '/api/admin/live/logcfg', async req => {
    needAdmin(req); const b = await readBody(req), g = GL();
    const ch = String(b.channel || '');
    if (ch && ch !== g.channel) { if (!(await discord.channels()).some(c => c.id === ch)) throw err(400, 'That channel is not in the server.'); delete g.webhook;
      try { const h = await discord.createWebhook(ch, 'MTC Game Log'); g.webhook = { id: h.id, token: h.token }; } catch { /* posts as the bot */ } }
    g.channel = ch; g.types = (Array.isArray(b.types) ? b.types : []).filter(t => LOG_KINDS[t]);
    store.save(); return { ok: true };
  });

  // ------------------------------------------------------------------ Minecraft statistics per player (their own game stats), and event points
  const SFILE = path.join(cfg.DATA, 'mcstats.json');
  let mcs = {}; try { mcs = JSON.parse(fs.readFileSync(SFILE, 'utf8')); } catch {}
  let msDirty = false;
  setInterval(() => { if (!msDirty) return; msDirty = false; try { fs.writeFileSync(SFILE + '.tmp', JSON.stringify(mcs)); fs.renameSync(SFILE + '.tmp', SFILE); } catch (e) { logErr('mc stats', e); } }, 60e3).unref();
  const DIST = s => ((+s.walk || 0) + (+s.sprint || 0) + (+s.swim || 0) + (+s.fly || 0) + (+s.boat || 0) + (+s.horse || 0)) / 100000;   // km
  function noteStats(list, e) {
    const m = e && e.status === 'live' ? regsByName(e) : null;
    for (const x of list) {
      const n = low(x.n); if (!n || !x.s || typeof x.s !== 'object') continue;
      const s = {}; for (const [k, v] of Object.entries(x.s)) if (typeof v === 'number' && isFinite(v)) s[k] = v;
      const prev = mcs[n] || { first: now() };
      const nums = o => { const r = {}; if (o && typeof o === 'object') for (const [k, v] of Object.entries(o).slice(0, 2000)) if (typeof v === 'number' && isFinite(v) && /^[a-z0-9_]{1,60}$/.test(k)) r[k] = v; return r; };
      const typed = x.typed && typeof x.typed === 'object' ? Object.fromEntries(['mined', 'used', 'crafted', 'broken', 'picked_up', 'dropped', 'killed', 'killed_by'].map(k => [k, nums(x.typed[k])])) : prev.typed;
      mcs[n] = { name: clean(x.n).slice(0, 40), uuid: String(x.u || '').slice(0, 40), be: !!x.be, at: now(), first: prev.first, s, all: x.all ? nums(x.all) : prev.all, typed };
      msDirty = true;
      const r = m && m.get(n); if (!r) continue;   // the live event: points are counted from when they first showed up in it
      const st = statOf(r); if (!st.base) st.base = s; st.now = s; dirty = true; if (dayHooks.stats) dayHooks.stats(e, r, s);
    }
  }
  const DEF_POINTS = { hour: 10, kill: 5, death: -2, mob: 1, adv: 3, diamond: 2, mined: 0, placed: 0, km: 1 };
  const pointsOf = e => ({ ...DEF_POINTS, ...(e.lbPoints || {}) });
  function eventScore(r, P) {
    const st = r.stats || {}, b = st.base || null, c = st.now || null;
    const d = k => b && c ? Math.max(0, (+c[k] || 0) - (+b[k] || 0)) : 0;
    const v = {
      hours: b ? d('play') / 72000 : (st.play || 0) / 3600, kills: b ? d('pkills') : st.kills || 0, deaths: b ? d('deaths') : st.deaths || 0,
      mobs: d('mobs'), adv: d('adv'), diamonds: d('diamonds'), mined: d('mined'), placed: d('placed'), km: b && c ? Math.max(0, DIST(c) - DIST(b)) : 0 };
    const parts = { play: v.hours * P.hour, kills: v.kills * P.kill, deaths: v.deaths * P.death, mobs: v.mobs * P.mob, adv: v.adv * P.adv, diamonds: v.diamonds * P.diamond, mined: v.mined * P.mined / 100, placed: v.placed * P.placed / 100, km: v.km * P.km };
    const points = Math.round(Object.values(parts).reduce((a, x) => a + x, 0));
    return { points, v, parts };
  }
  // admins only: one player's Minecraft statistics (everything Minecraft keeps) and the MTC events they played
  on('GET', '/api/admin/players/:name', async (req, res, p) => {
    needAdmin(req); const n = low(p.name); const x = mcs[n];
    const events = [];
    for (const r of D().registrations) { if (r.status !== 'approved') continue; const mc = (mcOf(r.userId, r.username) || {}).mc || r.mc; if (!mc || low(mc) !== n) continue;
      const e = evById(r.eventId); if (!e || e.status === 'draft') continue; const sc = r.stats ? eventScore(r, pointsOf(e)) : null;
      events.push({ title: e.title, slug: e.slug, status: e.status, team: r.team || '', points: sc ? sc.points : null, hours: sc ? Math.round(sc.v.hours * 10) / 10 : null, kills: sc ? sc.v.kills : null, start: e.start || '' }); }
    if (!x && !events.length) throw err(404, 'No Minecraft statistics for that player yet.');
    events.sort((a, b) => String(b.start).localeCompare(String(a.start)));
    return { all: x ? x.all || {} : {}, typed: x ? x.typed || null : null, name: x ? x.name : p.name, be: x ? x.be : false, uuid: x ? x.uuid : '', at: x ? x.at : '', first: x ? x.first : '', s: x ? x.s : null, dist: x ? Math.round(DIST(x.s) * 10) / 10 : 0, events,
      online: Date.now() - live.at < 15e3 && live.players.some(pl => low(pl.n) === n) };
  });
  on('GET', '/api/admin/players', async (req, res, p, url) => {
    needAdmin(req); const q = low(url.searchParams.get('q') || ''), on1 = new Set(Date.now() - live.at < 15e3 ? live.players.map(pl => low(pl.n)) : []);
    const list = Object.entries(mcs).filter(([k, x]) => !q || k.includes(q) || low(x.uuid).startsWith(q)).sort((a, b) => (+b[1].s.play || 0) - (+a[1].s.play || 0));
    return { total: Object.keys(mcs).length, players: list.slice(0, 300).map(([k, x]) => ({ name: x.name, be: x.be, uuid: x.uuid, play: Math.round((+x.s.play || 0) / 72000 * 10) / 10, deaths: +x.s.deaths || 0, kills: +x.s.pkills || 0, at: x.at, online: on1.has(k) })) };
  });

  // ------------------------------------------------------------------ the plugin's call
  on('POST', '/api/plugin/live', async req => {
    pluginAuth(req);
    const b = await readBody(req, 512 * 1024), t = Date.now(), e = liveEvent();
    const gap = live.at ? Math.min(30, (t - live.at) / 1000) : 0;
    if (Array.isArray(b.players)) {
      if (sharing.seen(b.players.slice(0, 300).filter(p => p && typeof p === 'object'))) dirty = true;
      for (const p of b.players.slice(0, 300)) { const ip = String(p.ip || '').slice(0, 45), k = low(p.n); if (!ip || !k) continue; const l = IPS()[k] = IPS()[k] || []; if (!l.includes(ip)) { l.unshift(ip); IPS()[k] = l.slice(0, 5); dirty = true; } }
      live.players = b.players.slice(0, 300).map(p => ({ n: clean(p.n).slice(0, 40), u: String(p.u || ''), be: !!p.be, team: clean(p.team).slice(0, 30), w: clean(p.w).slice(0, 40), x: Math.round(+p.x || 0), y: Math.round(+p.y || 0), z: Math.round(+p.z || 0),
        hp: Math.round(+p.hp || 0), food: Math.round(+p.food || 0), ping: +p.ping || 0, gm: clean(p.gm).slice(0, 12), frozen: !!p.frozen, muted: !!p.muted, rec: !!p.rec, staff: !!p.staff }));
      // playtime and automatic check-in for the live event
      if (e && e.status === 'live') {
        const m = regsByName(e), dk = dayKey(t);
        for (const p of live.players) { const r = m.get(low(p.n)); if (!r) continue;
          const s = statOf(r); s.play += gap; s.days[dk] = (s.days[dk] || 0) + gap; s.last = now(); if (dayHooks.play) dayHooks.play(e, r, gap);
          if (r.status === 'approved' && r.attended === undefined) { r.attended = true; r.attendedAuto = true; }
          dirty = true; }
      }
    }
    if (b.event && typeof b.event === 'object') live.phase = { phase: ['running', 'paused', 'waiting', 'countdown'].includes(b.event.phase) ? b.event.phase : 'running', text: clean(b.event.text).slice(0, 80), left: +b.event.left || 0, since: +b.event.since || 0 };
    if (b.perf && typeof b.perf === 'object') {
      live.perf = { tps: +b.perf.tps || 0, mspt: +b.perf.mspt || 0, ram: +b.perf.ram || 0, ramMax: +b.perf.ramMax || 0, ents: +b.perf.ents || 0, chunks: +b.perf.chunks || 0, online: live.players.length, v: clean(b.perf.v).slice(0, 20) };
      if (t - lastHist > 30e3) { lastHist = t; live.history.push({ t, tps: live.perf.tps, ram: live.perf.ram, ramMax: live.perf.ramMax, online: live.players.length }); if (live.history.length > 1440) live.history.splice(0, live.history.length - 1440); }
      // lag alert: TPS under 15 for 2 minutes
      if (live.perf.tps && live.perf.tps < 15) { if (!lagSince) lagSince = t; if (!lagAlerted && t - lagSince > 120e3) { lagAlerted = true;
        alertStaff('system', { title: '⚠️ The Minecraft server is lagging', text: `TPS **${live.perf.tps.toFixed(1)}** (20 is normal) for 2 minutes. ${live.players.length} players online, ${live.perf.ents} entities, memory ${Math.round(live.perf.ram)} / ${Math.round(live.perf.ramMax)} MB.`, color: RED, tab: 'live' }); } }
      else if (live.perf.tps >= 18) { if (lagAlerted) alertStaff('system', { title: '✅ The server is smooth again', text: `TPS ${live.perf.tps.toFixed(1)}.`, color: GREEN, tab: 'live', noPing: true }); lagSince = 0; lagAlerted = false; }
    }
    if (b.updateReady) live.updateReady = clean(b.updateReady).slice(0, 20);
    if (live.perf && live.updateReady && live.perf.v === live.updateReady) live.updateReady = '';   // the server runs it now
    if (Array.isArray(b.console)) { for (const l of b.console.slice(-300)) live.console.push(String(l).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 500)); if (live.console.length > 400) live.console.splice(0, live.console.length - 400); }
    if (Array.isArray(b.stats)) noteStats(b.stats.slice(0, 300), e);
    for (const a of Array.isArray(b.acks) ? b.acks.slice(0, 50) : []) { const i = queue.findIndex(q => q.id === a.id); if (i >= 0) { const [q] = queue.splice(i, 1); note(q, !!a.ok, a.msg); } }
    for (const ev of Array.isArray(b.events) ? b.events.slice(0, 500) : []) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.t === 'log') { noteLog(ev); continue; }
      if (ev.t === 'death') spawnKill(ev);
      if (ev.t === 'death' && e && e.status === 'live') {   // kills and deaths for the leaderboard
        const m = regsByName(e), v = m.get(low(ev.p)), k = ev.killer && m.get(low(ev.killer));
        if (v) { statOf(v).deaths++; dirty = true; } if (k && k !== v) { statOf(k).kills++; dirty = true; }
        if (dayHooks.death) dayHooks.death(e, ev, v, k);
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
    const out = { logTypes: GL().types || [], combat: COMBAT(), spawn: SPAWN(), ok: true, actions: queue.map(a => ({ id: a.id, type: a.type, args: a.args, by: a.by })), watchConsole: live.watchUntil > t,
      restarts: L().restarts || [], update: j.version ? { version: j.version, sha: j.sha } : null, spots: e ? e.spots || {} : {}, listsV: v };
    if (b.listsV !== v) out.lists = { appeal: MODCFG().appeal || '', bans: activeList(BANS()).map(x => ({ n: low(x.name), u: x.uuid || '', until: x.until || '', reason: x.reason || '', ips: x.ip ? x.ips || [] : [] })), mutes: activeList(MUTES()).map(x => ({ n: low(x.name), u: x.uuid || '', until: x.until || '', reason: x.reason || '' })) };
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
      perf: connected ? live.perf : null, phase: connected ? live.phase || null : null, history: live.history.slice(-720), console: url.searchParams.get('console') === '1' ? live.console.slice(-250) : undefined,
      pending: queue.map(a => ({ label: a.label, by: a.by, at: new Date(a.at).toISOString() })), results, schedule: SCHED().filter(s => !s.done).sort((a, b) => a.at.localeCompare(b.at)),
      combat: COMBAT(), spawn: SPAWN(), bans: activeList(BANS()), mutes: activeList(MUTES()), reports: (L().reports || []).filter(r => !r.done).slice(0, 30), restarts: L().restarts || [],
      event: e ? { id: e.id, title: e.title, status: e.status, spots: e.spots || {} } : null, plugin: { version: seen && seen.v || '', site: j.version, updateReady: live.updateReady },
      allowed: L().allowedHint || ['say', 'tp', 'give', 'time', 'weather', 'gamemode', 'effect', 'clear', 'kill', 'spawnpoint', 'xp', 'tellraw', 'title', 'difficulty', 'gamerule', 'worldborder', 'playsound'] };   // the plugin's default live.allowed-commands
  });
  // one button = one action for the plugin (now, or at a time)
  const ACTIONS = ['warn', 'kick', 'freeze', 'tpspawn', 'tpto', 'gm', 'msg', 'countdown', 'hold', 'pause', 'resume', 'rule', 'time', 'weather', 'border', 'broadcast', 'cmd', 'tpall', 'tpteams', 'unfreezeall', 'heal'];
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
  // ------------------------------------------------------------------ moderation: warn, mute, kick, ban (with IP block, website block, Discord DM), edit, history
  const IST_FMT = iso => new Date(iso).toLocaleString('en-IN', { timeZone: IST, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const okName = n => /^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(n);
  const online = () => Date.now() - live.at < 15e3;
  function punish(u, b) {
    const kind = ['warn', 'mute', 'kick', 'ban'].includes(b.kind) ? b.kind : 'ban', by = who(u);
    const name = clean(b.name).slice(0, 40); if (!okName(name)) throw err(400, 'That is not a Minecraft name.');
    const reason = clean(b.reason).slice(0, 200), mins = Math.max(0, Math.min(525600, Math.round(+b.minutes || 0)));
    const until = mins ? new Date(Date.now() + mins * 60e3).toISOString() : '', uid = userOfMc(name);
    let msg = '';
    if (kind === 'warn') {
      WARNS().unshift({ id: crypto.randomBytes(5).toString('hex'), name, reason, by, at: now() });
      const count = WARNS().filter(w => low(w.name) === low(name)).length, cfgm = MODCFG();
      if (online()) act('warn', { name, reason, count, limit: cfgm.warnLimit }, by, 'Warn ' + name);
      logMod({ kind: 'warn', name, reason, by, note: `warning ${count}${cfgm.warnLimit ? ' of ' + cfgm.warnLimit : ''}` });
      if (b.dm !== false && uid) alertUser(uid, 'member', { force: true, title: '⚠️ Warning from the MTC staff', color: 'no', text: `You were warned on the Minecraft server${reason ? ':\n**' + reason + '**' : '.'}\nThis is warning ${count}${cfgm.warnLimit ? ' of ' + cfgm.warnLimit + '. At ' + cfgm.warnLimit + ' you are banned for a while' : ''}.` });
      msg = `${name} warned (${count}${cfgm.warnLimit ? '/' + cfgm.warnLimit : ''}).`;
      if (cfgm.warnLimit && count >= cfgm.warnLimit && !activeList(BANS()).some(x => low(x.name) === low(name))) {
        punish({ name: 'Auto (warnings)' }, { kind: 'ban', name, minutes: cfgm.warnBanMinutes, reason: `Too many warnings (${count})${reason ? ': ' + reason : ''}`, ip: false, dm: b.dm });
        msg += ` That is ${count} warnings, so they are banned for ${cfgm.warnBanMinutes ? Math.round(cfgm.warnBanMinutes / 60) + ' h' : 'ever'}.`;
      }
      store.save(); return msg;
    }
    if (kind === 'kick') {
      if (!online()) throw err(409, 'The Minecraft server is not connected.');
      act('kick', { name, reason: reason ? '&cKicked by the staff: &f' + reason : '' }, by, 'Kick ' + name); logMod({ kind: 'kick', name, reason, by }); store.save(); return `Kicking ${name}.`;
    }
    const rec = { id: crypto.randomBytes(5).toString('hex'), name, uuid: String(b.uuid || ''), reason, until, by, at: now() };
    if (kind === 'ban') { rec.ip = !!b.ip; rec.ips = rec.ip ? (IPS()[low(name)] || []).slice() : []; if (b.web && uid) { const usr = D().users[uid] = D().users[uid] || {}; if (!usr.blocked) { usr.blocked = true; rec.webBlock = uid; } } }
    const l = kind === 'ban' ? BANS() : MUTES(); const i = l.findIndex(x => low(x.name) === low(name)); if (i >= 0) l.splice(i, 1); l.unshift(rec);
    logMod({ kind, name, reason, until, by, note: [rec.ip ? `IP blocked (${rec.ips.length})` : '', rec.webBlock ? 'blocked on the website' : ''].filter(Boolean).join(', ') });
    if (kind === 'ban' && online()) act('kick', { name, reason: `§cYou are banned${until ? ' until ' + IST_FMT(until) : ''}.${reason ? '\n§7Reason: §f' + reason : ''}` }, by, 'Ban ' + name);
    if (b.dm !== false && uid) alertUser(uid, 'member', { force: true, title: kind === 'ban' ? '⛔ You are banned from the MTC Minecraft server' : '🔇 You are muted on the MTC Minecraft server', color: 'no',
      text: `${until ? 'Until **' + IST_FMT(until) + '**' : '**No end date**'}${reason ? '\n**Reason:** ' + reason : ''}\n\n${MODCFG().appeal || ''}` });
    alertStaff('system', { title: `${kind === 'ban' ? '⛔ Banned' : '🔇 Muted'}: ${name}`, text: `By **${by}**${until ? ' until ' + IST_FMT(until) : ' (no end)'}${reason ? '\n**Reason:** ' + reason : ''}${rec.ip ? '\nIP blocked too' : ''}${rec.webBlock ? '\nBlocked on the website too' : ''}`, color: RED, tab: 'server', noPing: true });
    store.save(); return `${name} is ${kind === 'ban' ? 'banned' : 'muted'}${until ? ' until ' + IST_FMT(until) : ' with no end'}.`;
  }
  on('POST', '/api/admin/live/punish', async req => { const u = needAdmin(req); const b = await readBody(req); return { ok: true, msg: punish(u, b) }; });
  on('POST', '/api/admin/live/unpunish', async req => {
    const u = needAdmin(req), b = await readBody(req), kind = b.kind === 'mute' ? 'mute' : b.kind === 'warn' ? 'warn' : 'ban';
    if (kind === 'warn') { L().warns = WARNS().filter(w => w.id !== b.id); logMod({ kind: 'unwarn', name: clean(b.name), reason: clean(b.reason).slice(0, 200), by: who(u) }); store.save(); return { ok: true }; }
    const l = kind === 'mute' ? MUTES() : BANS(), i = l.findIndex(x => low(x.name) === low(b.name)); if (i < 0) throw err(404, 'Not on the list.');
    const [rec] = l.splice(i, 1);
    if (rec.webBlock && D().users[rec.webBlock]) D().users[rec.webBlock].blocked = false;
    logMod({ kind: 'un' + kind, name: rec.name, reason: clean(b.reason).slice(0, 200), by: who(u) });
    const uid = userOfMc(rec.name); if (uid && b.dm !== false) alertUser(uid, 'member', { force: true, title: kind === 'ban' ? '✅ Your Minecraft ban was lifted' : '✅ You can chat again on the Minecraft server', color: 'ok', text: 'The MTC staff removed it. Welcome back!' });
    store.save(); return { ok: true };
  });
  on('POST', '/api/admin/live/edit-punish', async req => {
    const u = needAdmin(req), b = await readBody(req), l = b.kind === 'mute' ? MUTES() : BANS(), rec = l.find(x => low(x.name) === low(b.name));
    if (!rec) throw err(404, 'Not on the list.');
    if (b.minutes !== undefined && b.minutes !== '') { const m = Math.max(0, Math.round(+b.minutes || 0)); rec.until = m ? new Date(Date.now() + m * 60e3).toISOString() : ''; }
    if (b.reason !== undefined) rec.reason = clean(b.reason).slice(0, 200);
    if (b.ip !== undefined && b.kind !== 'mute') { rec.ip = !!b.ip; rec.ips = rec.ip ? [...new Set([...(rec.ips || []), ...(IPS()[low(rec.name)] || [])])] : []; }
    logMod({ kind: 'edit ' + (b.kind === 'mute' ? 'mute' : 'ban'), name: rec.name, reason: rec.reason, until: rec.until, by: who(u) }); store.save(); return { ok: true };
  });
  // who can be warned / muted / banned: one line per person. The Minecraft name comes from the website account (the name in game
  // when they are online); players without an account come last.
  function people() {
    const m = new Map(), onl = new Map(online() ? live.players.map(p => [low(p.n), p.n]) : []);
    const add = (uid, un, name, mc, ed) => { const k = low(mc); if (!k || m.has(k)) return;
      const be = ed === 'bedrock' || (mcs[k] && mcs[k].be); m.set(k, { mc: onl.get(k) || (be ? '.' + String(mc).trim().replace(/^[.*]/, '').replace(/ /g, '_') : String(mc).trim()), acc: name || un || '', un: un || '', online: onl.has(k) }); };
    for (const [uid, u] of Object.entries(D().users)) { const c = mcOf(uid, u.username) || {}; add(uid, u.username, u.name, c.mc || u.mc, c.edition); }
    for (const r of D().registrations) { const c = mcOf(r.userId, r.username) || {}; add(r.userId, r.username, r.name, c.mc || r.mc, c.mc ? c.edition : r.mcEdition); }
    for (const [k, n] of [...onl, ...Object.keys(IPS()).map(k => [k, (mcs[k] && mcs[k].name) || k])]) if (!m.has(k)) m.set(k, { mc: n, acc: '', un: '', online: onl.has(k) });
    return [...m.values()].sort((a, b) => !a.acc - !b.acc || b.online - a.online || (a.acc || a.mc).localeCompare(b.acc || b.mc)).slice(0, 1000);
  }
  on('GET', '/api/admin/live/mod', async (req, res, p, url) => {
    needAdmin(req); const qn = low(url.searchParams.get('q') || '');
    const warnCount = {}; for (const w of WARNS()) warnCount[low(w.name)] = (warnCount[low(w.name)] || 0) + 1;
    const tl = x => ({ ...x, left: x.until ? Math.max(0, Math.round((new Date(x.until) - Date.now()) / 60e3)) : null, warns: warnCount[low(x.name)] || 0, ipCount: (x.ips || []).length });
    return { cfg: MODCFG(), sharing: sharing.view(), tip: TIP(), bans: activeList(BANS()).map(tl), mutes: activeList(MUTES()).map(tl), warns: WARNS().filter(w => !qn || low(w.name).includes(qn)).slice(0, 100),
      log: LOG().filter(x => !qn || low(x.name).includes(qn)).slice(0, qn ? 200 : 60), reports: (L().reports || []).filter(r => !r.done).slice(0, 30), people: people() };
  });
  on('PUT', '/api/admin/live/modcfg', async req => {
    needAdmin(req); const b = await readBody(req), c = MODCFG();
    c.warnLimit = Math.max(0, Math.min(20, Math.round(+b.warnLimit || 0))); c.warnBanMinutes = Math.max(0, Math.min(525600, Math.round(+b.warnBanMinutes || 0))); c.appeal = clean(b.appeal).slice(0, 200);
    store.save(); return { ok: true, cfg: c };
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
    const P = pointsOf(e), regs = D().registrations.filter(r => r.eventId === e.id && r.status === 'approved' && r.stats);
    const online = new Set(Date.now() - live.at < 15e3 ? live.players.map(x => low(x.n)) : []);
    const players = regs.map(r => { const name = (mcOf(r.userId, r.username) || {}).mc || r.mc || r.name, sc = eventScore(r, P);
      return { name, team: r.team || '', points: sc.points, kills: sc.v.kills, deaths: sc.v.deaths, mobs: sc.v.mobs, adv: sc.v.adv, diamonds: sc.v.diamonds, play: Math.round(sc.v.hours * 60), km: Math.round(sc.v.km * 10) / 10, online: online.has(low(name)) }; })
      .sort((a, b) => b.points - a.points || b.kills - a.kills || b.play - a.play);
    const tm = new Map(); for (const pl of players) if (pl.team) { const t = tm.get(pl.team) || { team: pl.team, points: 0, kills: 0, deaths: 0, play: 0, players: 0 }; t.points += pl.points; t.kills += pl.kills; t.deaths += pl.deaths; t.play += pl.play; t.players++; tm.set(pl.team, t); }
    return { players, teams: [...tm.values()].sort((a, b) => b.points - a.points), live: e.status === 'live', rules: P };
  });
  // admin: put the leaderboard into the event results
  on('POST', '/api/admin/events/:id/results-from-stats', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    const b = await readBody(req), by = ['play', 'kills'].includes(b.by) ? b.by : 'points', teams = !!b.teams;
    const regs = D().registrations.filter(r => r.eventId === e.id && r.status === 'approved' && r.stats);
    const P = pointsOf(e);
    let rows = regs.map(r => { const sc = eventScore(r, P); return { name: (mcOf(r.userId, r.username) || {}).mc || r.mc || r.name, team: r.team || '', points: sc.points, kills: sc.v.kills, play: Math.round(sc.v.hours * 60) }; });
    if (teams) { const tm = new Map(); for (const r of rows) if (r.team) { const t = tm.get(r.team) || { name: r.team, points: 0, kills: 0, play: 0 }; t.points += r.points; t.kills += r.kills; t.play += r.play; tm.set(r.team, t); } rows = [...tm.values()]; }
    rows.sort((a, b) => b[by] - a[by]);
    e.results = rows.slice(0, 10).map((r, i) => ({ place: i + 1, name: r.name, points: String(r[by]) }));   // shown as "N pts" on the event page
    store.save();
    return { ok: true, results: e.results };
  });
  // put the leaderboard back to what it was in one of the website's copies (daily, or made before a change). Points are "Minecraft
  // statistics now minus at the start", so the start is moved: the board shows the old numbers and keeps counting from there.
  const boardEvent = () => liveEvent() || D().events.filter(e => e.status !== 'draft' && D().registrations.some(r => r.eventId === e.id && r.stats)).sort((a, b) => String(b.start).localeCompare(String(a.start)))[0] || null;
  function boardCopy(name) {
    if (!/^db-[\w-]+\.json$/.test(name || '') || !store.listBackups().some(b => b.name === name)) throw err(404, 'That copy is gone. Pick another one.');
    let d; try { d = JSON.parse(fs.readFileSync(path.join(store.BACKUPS, name), 'utf8')); } catch { throw err(400, 'That copy could not be read. Pick another one.'); }
    const e = boardEvent(); if (!e) throw err(400, 'No event with a leaderboard.');
    const old = new Map((d.registrations || []).filter(r => r.eventId === e.id && r.stats).map(r => [r.id, r.stats]));
    if (!old.size) throw err(400, 'This copy has no points for ' + e.title + '. Pick another one.');
    return { e, old };
  }
  function boardRows(e, statsOf) {
    const P = pointsOf(e);
    return D().registrations.filter(r => r.eventId === e.id && r.status === 'approved').map(r => ({ r, stats: statsOf(r) })).filter(x => x.stats)
      .map(({ r, stats }) => { const s = eventScore({ stats }, P); return { id: r.id, name: (mcOf(r.userId, r.username) || {}).mc || r.mc || r.name, points: s.points, kills: s.v.kills, play: Math.round(s.v.hours * 60) }; }).sort((a, b) => b.points - a.points || b.kills - a.kills);
  }
  on('GET', '/api/admin/live/board', async (req, res, p, url) => {
    needAdmin(req); const e = boardEvent(), name = url.searchParams.get('copy');
    if (name) { const c = boardCopy(name), cur = new Map(boardRows(c.e, r => r.stats).map(x => [x.id, x.points])); const rows = boardRows(c.e, r => c.old.get(r.id));
      return { title: c.e.title, rows: rows.map(({ id, ...x }) => ({ ...x, was: cur.has(id) ? cur.get(id) : 0 })), zero: boardRows(c.e, r => r.stats).filter(x => !c.old.has(x.id)).map(x => x.name) }; }
    return { title: e ? e.title : '', copies: store.listBackups().slice(0, 60).map(b => { const m = b.name.match(/^db-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)(?:-(.*))?\.json$/); return m && { name: b.name, at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`, why: m[5] || '' }; }).filter(Boolean) };
  });
  on('POST', '/api/admin/live/board', async req => {
    needAdmin(req); const b = await readBody(req), { e, old } = boardCopy(b.copy);
    store.save(); const undo = store.backup('before-board'); let n = 0;
    for (const r of D().registrations) { if (r.eventId !== e.id || (!r.stats && !old.has(r.id))) continue;
      const cur = r.stats || {}, o = old.get(r.id), c = cur.now; n++;
      if (!c) { if (o) r.stats = JSON.parse(JSON.stringify(o)); else delete r.stats; continue; }   // never seen in game: nothing to move
      const base = {}; for (const k of new Set([...Object.keys(c), ...Object.keys((o && o.now) || {})])) base[k] = (+c[k] || 0) - (o && o.now && o.base ? Math.max(0, (+o.now[k] || 0) - (+o.base[k] || 0)) : 0);
      r.stats = { ...(o ? JSON.parse(JSON.stringify(o)) : { kills: 0, deaths: 0, play: 0, days: {} }), base, now: c };
    }
    store.save(); return { ok: true, title: e.title, players: n, undo };
  });
  // CLEAR PLAYER DATA (test data): what the website keeps about Minecraft players. Returns what was removed.
  function clearData(o) {
    const out = {};
    if (o.stats) { out.stats = Object.keys(mcs).length; for (const k of Object.keys(mcs)) delete mcs[k]; try { fs.writeFileSync(SFILE, '{}'); } catch {} }
    if (o.gamelog) { out.gamelog = glog.length; glog.length = 0; try { fs.writeFileSync(GFILE, '[]'); } catch {} }
    if (o.eventStats) { let n = 0; for (const r of D().registrations) if (r.stats) { delete r.stats; n++; } out.eventStats = n; }
    if (o.reports) { out.reports = (L().reports || []).length; L().reports = []; }
    if (o.moderation) { out.moderation = BANS().length + MUTES().length + WARNS().length + LOG().length + Object.keys(IPS()).length; L().bans = []; L().mutes = []; L().warns = []; L().modlog = []; L().ips = {}; out.moderation += sharing.clear(); }
    store.save(); return out;
  }
  return { clearData, NO_LOG: ['POST /api/plugin/live', 'GET /api/admin/live', 'GET /api/events/:slug/leaderboard', 'GET /api/admin/players', 'GET /api/admin/players/:name', 'GET /api/admin/live/logs'] };
};
