// The MTC Server Control plugin (Minecraft server side) asks this website every few seconds:
// "is the server open right now?" The answer comes from the event's daily server hours, or from the
// OPEN NOW / CLOSE NOW buttons in admin. The plugin then kicks players at closing time, blocks them until
// the next opening (staff can always join), and shows the matching MOTD in the server list.
const crypto = require('crypto');
const fs = require('fs'), path = require('path');

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, evById, evBy, sessionOf, teamsOf, drawTeams, alertStaff = () => {}, mcOf = () => ({}) } = x;
  const S = () => D().settings;
  const hooks = { extra: () => ({}), offline: () => {}, denied: () => {}, autoStaff: () => [] };   // filled in by the chat bridge (server/bridge.js)
  const P = () => (S().plugin = S().plugin || {});
  const JAR = path.join(__dirname, '..', 'plugin', 'MTCServerControl.jar');
  if (!P().key) { P().key = crypto.randomBytes(24).toString('base64url'); store.save(); }

  const IST = 'Asia/Kolkata';
  const time = iso => new Date(iso).toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit' }).toUpperCase();
  const dayKey = t => new Date(t).toLocaleDateString('en-CA', { timeZone: IST });
  const whenDay = iso => dayKey(iso) === dayKey(Date.now()) ? 'today' : dayKey(iso) === dayKey(Date.now() + 864e5) ? 'tomorrow'
    : 'on ' + new Date(iso).toLocaleDateString('en-IN', { timeZone: IST, weekday: 'long', day: 'numeric', month: 'short' });
  const hm = s => { const [h, m] = s.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const clean = s => String(s || '').replace(/§/g, '').normalize('NFKC');

  // which event the server belongs to: the one named in the plugin config, else the live one, else the next one
  function pickEvent(slug) {
    if (slug) return evBy(slug) || null;
    const evs = D().events.filter(e => e.status !== 'draft');
    return evs.find(e => e.status === 'live')
      || evs.filter(e => ['open', 'soon'].includes(e.status)).sort((a, b) => new Date(a.start || 8e15) - new Date(b.start || 8e15))[0] || null;
  }

  // the answer for the plugin. Texts use Minecraft § colour codes.
  function stateOf(e) {
    if (!e) return { managed: false, open: true };
    const title = clean(e.title).slice(0, 40), ctl = e.serverControl || 'auto';
    const ss = e.status === 'live' ? sessionOf(e) : null;
    const dayTxt = ss ? `Day ${ss.day}${ss.days ? ' of ' + ss.days : ''}` : '';
    let open, why;
    if (ctl === 'open') { open = true; why = 'forced-open'; }
    else if (ctl === 'closed') { open = false; why = 'forced-closed'; }
    else if (e.status !== 'live') { open = false; why = ['completed', 'unsuccessful', 'cancelled'].includes(e.status) ? 'ended' : 'not-live'; }
    else if (ss && !ss.open) { open = false; why = ss.over ? 'all-days-done' : 'outside-hours'; }
    else { open = true; why = ss ? 'inside-hours' : 'live'; }

    const L1 = `§6§lMTC §8» §e${title}`;
    let motd, kick, deny;
    if (open) {
      motd = `${L1}\n§a§lOPEN NOW${ss ? ` §8| §f${dayTxt} §8| §7until §f${time(ss.closesAt)}` : ' §8| §7Join and have fun!'}`;
    } else {
      let line, msg;
      if (why === 'outside-hours') {
        line = `§c§lCLOSED §8| §7Opens §f${whenDay(ss.opensAt)} ${time(ss.opensAt)} §8| §e${dayTxt}`;
        msg = `§7The server is closed right now.\n\n§fIt opens §e${whenDay(ss.opensAt)} at ${time(ss.opensAt)}§f for §e${dayTxt}§f.\n§7Daily hours: §f${hm(ss.from)} - ${hm(ss.to)}\n\n§aPlease be ready on time!`;
      } else if (why === 'all-days-done' || why === 'ended') {
        line = '§7§lEVENT FINISHED §8| §7Thanks for playing!';
        msg = `§7${title} has finished.\n\n§fThank you for playing! §7Results and videos are on the website.`;
      } else if (why === 'not-live') {
        line = e.start ? `§6§lSOON §8| §7Opens when the event starts §8| §f${new Date(e.start).toLocaleDateString('en-IN', { timeZone: IST, day: 'numeric', month: 'short' })}` : '§6§lSOON §8| §7Opens when the event starts';
        msg = `§7The server opens when §e${title}§7 starts.\n\n§fWatch the MTC Discord for the announcement.`;
      } else {
        line = '§c§lCLOSED §8| §7Back soon';
        msg = '§7The server is closed by the MTC staff for now.\n\n§fWatch the MTC Discord for updates.';
      }
      motd = `${L1}\n${line}`;
      kick = `§6§lMTC EVENTS\n\n§c§lSERVER CLOSED\n\n${msg}\n\n§8${(cfg.publicUrl || '').replace(/^https?:\/\//, '')}`;
      deny = kick;
    }
    // teams (picked on the website) and the tab list header: the plugin colours names, adds [Team] prefixes in tab and chat
    if (e.status === 'live' && !e.teamsDrawnAt) drawTeams(e);   // the event started: players without a team get one
    const tm = teamsOf(e), site = (cfg.publicUrl || '').replace(/^https?:\/\//, '');
    // the tab list: a framed header with the event and its day / hours, a footer with who is online, staff, your ping, your team.
    // {online} {staff} {ping} {team} are filled in by the plugin for each player (a line with an empty {team} is left out)
    const bar = '§8§m                                                ';
    const state = !ss ? (e.status === 'live' ? '§aLive now' : '§7' + String(e.status || '').replace(/^\w/, c => c.toUpperCase()))
      : `§7Day §f§l${ss.day}${ss.days ? '§r§7 of §f' + ss.days : ''}§r  §8|  ${open ? `§a§lOPEN${ctl === 'auto' && ss.closesAt ? '§r §7until §f' + time(ss.closesAt) : ''}` : '§c§lCLOSED'}`;
    const invite = String(cfg.inviteUrl || '').replace(/^https?:\/\//, '');
    const tab = { header: `${bar}\n\n§6§l✦  M T C   E V E N T S  ✦\n§e§l${title}\n${state}\n\n${bar}`,
      footer: `${bar}\n\n§a● §f§l{online}§r §7online   §c● §f§l{staff}§r §7staff   §b● §7ping §f{ping}ms\n{team}\n\n§6§l${site}${invite ? '  §8|  §9' + invite : ''}\n${bar}` };
    return { managed: true, open, why, control: ctl, event: { slug: e.slug, title: e.title, status: e.status }, tab,
      teams: { play: tm.play, list: tm.list.map(t => ({ id: t.id, name: clean(t.name), color: t.color, players: t.players })), solo: tm.solo, soloLabel: clean(tm.soloLabel) },
      day: ss ? ss.day : null, days: ss ? ss.days : null, opensAt: ss ? ss.opensAt : null, closesAt: ss && open && ctl === 'auto' ? ss.closesAt : null,
      hours: ss ? `${hm(ss.from)} - ${hm(ss.to)}` : '', motd, kick: kick || '', deny: deny || '',
      closedForStaff: '§eThe server is now closed for players. §7You are staff, so you can stay.', now: new Date().toISOString() };
  }

  // ---- auto-whitelist: only players registered on the website can join (Java and Bedrock), checked by the plugin itself,
  // so Bedrock players (Geyser / Floodgate) need no UUID lookups and no /fwhitelist
  const wlName = (n, bedrock) => { let s = String(n || '').trim().replace(/^[.*]/, ''); if (bedrock) s = s.replace(/ /g, '_'); return s.toLowerCase(); };
  function whitelistOf(e) {
    if (!e || !e.autoWhitelist) return null;
    const regs = D().registrations.filter(r => r.eventId === e.id && (r.status === 'approved' || (e.autoWhitelist === 'all' && r.status === 'pending')));
    const players = [];
    for (const r of regs) {
      const m = mcOf(r.userId, r.username) || {}, name = m.mc || r.mc, ed = m.mc ? m.edition : r.mcEdition;
      if (!name) continue;
      const bedrock = ed === 'bedrock';
      players.push({ n: wlName(name, bedrock), ed: bedrock ? 'bedrock' : ed === 'java' ? 'java' : 'any' });
    }
    for (const n of e.wlExtra || []) players.push({ n: wlName(n, /^[.*]/.test(n) || / /.test(n)), ed: 'any' });
    players.sort((a, b) => (a.ed + a.n).localeCompare(b.ed + b.n));
    const v = crypto.createHash('sha1').update(JSON.stringify(players) + (e.title || '')).digest('hex').slice(0, 12);
    return { on: true, v, players, msg: `§6§lMTC EVENTS\n\n§cYou are not on the list for §e${clean(e.title).slice(0, 40)}§c.\n\n§fRegister on the website, or ask an admin.\n§7Your name: §f{name}\n\n§8${(cfg.publicUrl || '').replace(/^https?:\/\//, '')}` };
  }
  const DEN = () => (P().denied = P().denied || []);
  function noteDenied(e) {   // the plugin turned someone away: show it to the admins with an ALLOW button
    const name = clean(e.p).slice(0, 40); if (!name) return;
    const l = DEN(), old = l.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (old) { old.at = new Date().toISOString(); old.count = (old.count || 1) + 1; old.uuid = String(e.uuid || old.uuid || ''); }
    else l.unshift({ name, uuid: String(e.uuid || ''), bedrock: !!e.bedrock, at: new Date().toISOString(), count: 1, slug: String(e.slug || '') });
    l.sort((a, b) => b.at.localeCompare(a.at)); P().denied = l.slice(0, 30);
  }
  hooks.denied = noteDenied;

  // ---- the plugin's question (needs the plugin key)
  function pluginAuth(req) {
    const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')), want = Buffer.from(P().key);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw err(401, 'Wrong plugin key. Copy it from Admin > Events > Server control.');
  }
  on('GET', '/api/plugin/state', async (req, res, p, url) => {
    pluginAuth(req);
    const q = k => url.searchParams.get(k) || '';
    if (!P().onSince || !P().seen || Date.now() - new Date(P().seen.at) > 4 * 60e3) P().onSince = Date.now();   // Minecraft came (back) on
    P().seen = { at: new Date().toISOString(), players: +q('players') || 0, max: +q('max') || 0, mc: q('mc').slice(0, 60), v: q('v').slice(0, 20), slug: q('event').slice(0, 80), staffOnline: +q('staff') || 0, ...(q('all') ? { all: +q('all') || 0 } : {}),
      backup: { mode: q('bk').slice(0, 10), okAt: +q('bkok') || 0, size: +q('bksize') || 0, error: q('bkerr').slice(0, 200), busy: q('bkbusy') === '1', progress: q('bkprog').slice(0, 80), linked: q('bklinked') === '1', offId: q('offid').slice(0, 40), offOk: q('offok') === '1', name: q('bkname').slice(0, 200) }, disk: +q('disk') || 0 };
    expireCmds(); onCheckIn(P().seen);
    // backups: the schedule, the Drive sign-in + folder, and buttons pressed on the website
    const ev0 = pickEvent(q('event')), wl = whitelistOf(ev0);
    // staff who can always join (closed server, whitelist): Discord admins / staff role by their website Minecraft name, extra names, LuckPerms groups
    const staff = { names: [...new Set([...hooks.autoStaff().map(s => s.name), ...(P().staffExtra || [])].map(n => wlName(n, /^[.*]/.test(n) || / /.test(n))).filter(Boolean))], admins: [...new Set(hooks.autoStaff().filter(s => s.admin).map(s => wlName(s.name, /^[.*]/.test(s.name) || / /.test(s.name))))], groups: P().staffGroups || null,
      tags: Object.fromEntries(Object.entries(P().staffTags || {}).map(([n, t]) => [wlName(n, /^[.*]/.test(n) || / /.test(n)), t]).filter(([n]) => n)) };   // per person: admin / staff / none
    const whitelist = wl ? { on: true, v: wl.v, msg: wl.msg, ...(q('wlv') === wl.v ? {} : { players: wl.players }) } : { on: false };
    // server slots = players registered for the event (not rejected / cancelled) + extra names + staff; 0 = leave the server's own setting
    const slots = ev0 ? D().registrations.filter(r => r.eventId === ev0.id && !['rejected', 'cancelled', 'withdrawn', 'removed'].includes(r.status)).length + (ev0.wlExtra || []).length + staff.names.length : 0;
    return { ...stateOf(ev0), whitelist, staff, slots, ...hooks.extra(), backup: backupCfg() || undefined, drive: driveForPlugin(), commands: CMDS().map(c => ({ id: c.id, type: c.type, fileId: c.fileId, folder: c.folder, uuid: c.uuid, snap: c.snap, name: c.name, by: c.by })) };
  });

  // auto off after an event, auto on before the next one (needs the launcher in the panel)
  const power = require('./power')({ on, D, P, store, cfg, err, readBody, needAdmin, evBy, sessionOf, pluginAuth, pickEvent, stateOf, alertStaff, whenDay, time, clean, backupBeforeOff, driveLinked: () => !!DR().refreshToken, hooks });

  // ---- admin
  on('GET', '/api/admin/plugin', async (req, res, p, url) => {
    needAdmin(req);
    const seen = P().seen || null, slug = seen && seen.slug, e = pickEvent(slug);
    const wl = whitelistOf(e);
    return { staff: { auto: hooks.autoStaff(), extra: P().staffExtra || [], groups: P().staffGroups || null, tags: P().staffTags || {} }, whitelist: e ? { eventId: e.id, title: e.title, on: !!e.autoWhitelist, mode: e.autoWhitelist || '', count: wl ? wl.players.length : 0, extra: e.wlExtra || [] } : null, denied: DEN().slice(0, 15),
      power: power.view(), key: P().key, seen, connected: !!(seen && Date.now() - new Date(seen.at) < 90e3), jar: fs.existsSync(JAR),
      state: stateOf(e), events: D().events.filter(x => x.status !== 'draft').map(x => ({ id: x.id, title: x.title, status: x.status, control: x.serverControl || 'auto', hours: x.hoursFrom && x.hoursTo ? `${hm(x.hoursFrom)} - ${hm(x.hoursTo)}` : '' })) };
  });
  on('PUT', '/api/admin/events/:id/server-control', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    const b = await readBody(req); if (!['auto', 'open', 'closed'].includes(b.control)) throw err(400, 'Pick auto, open or closed.');
    e.serverControl = b.control; store.save(); return { ok: true, state: stateOf(e) };
  });
  // ALLOW on a turned-away player, or edit the extra names; also turn auto-whitelist on/off from the card
  on('POST', '/api/admin/events/:id/whitelist', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    const b = await readBody(req);
    if (b.mode !== undefined) e.autoWhitelist = ['approved', 'all'].includes(b.mode) ? b.mode : '';
    if (b.add) { const n = clean(b.add).slice(0, 40); if (!/^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(n)) throw err(400, 'That is not a Minecraft name.'); e.wlExtra = [...new Set([...(e.wlExtra || []), n])].slice(0, 300); P().denied = DEN().filter(x => x.name.toLowerCase() !== n.toLowerCase()); }
    if (b.remove) e.wlExtra = (e.wlExtra || []).filter(x => x !== b.remove);
    if (b.dismiss) P().denied = DEN().filter(x => x.name !== b.dismiss);
    store.save(); return { ok: true };
  });
  on('PUT', '/api/admin/plugin/staff', async req => {
    needAdmin(req); const b = await readBody(req);
    P().staffExtra = [...new Set(String(b.extra || '').split(/[\n,]+/).map(s => clean(s).trim()).filter(s => /^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(s)))].slice(0, 100);
    const g = String(b.groups || '').split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(s => /^[a-z0-9_-]{1,36}$/.test(s));
    P().staffGroups = g.length ? [...new Set(g)].slice(0, 30) : null;
    if (b.tags && typeof b.tags === 'object') P().staffTags = Object.fromEntries(Object.entries(b.tags).map(([n, t]) => [clean(n).trim(), t]).filter(([n, t]) => /^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(n) && ['admin', 'staff', 'none'].includes(t)).slice(0, 200));
    store.save(); return { ok: true };
  });
  on('POST', '/api/admin/plugin/new-key', async req => {
    needAdmin(req); P().key = crypto.randomBytes(24).toString('base64url'); store.save(); return { ok: true, key: P().key };
  });
  on('GET', '/api/admin/plugin/jar', async (req, res) => {
    needAdmin(req); if (!fs.existsSync(JAR)) throw err(404, 'The plugin file is missing on the website server.');
    res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Disposition': 'attachment; filename="MTCServerControl.jar"', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(JAR));
  });

  // ======================================================================== Minecraft world backups (Google Drive)
  // The website keeps the Google app (client id + secret), the Drive sign-in and the folder, and hands them to the
  // plugin with every answer, so any server with the plugin key can back up and restore. The website also reads
  // the backup list straight from Drive, so the list is there even when the Minecraft server is gone.
  const DR = () => (P().drive = P().drive || {});
  const GOOG = 'https://www.googleapis.com/drive/v3';
  let gAccess = null, gUntil = 0, signin = null, listCache = null;
  const gFetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(o.timeout || 20000) });
  async function form(url, body) {
    const r = await gFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
    return r.json().catch(() => ({}));
  }
  async function gToken() {
    const d = DR(); if (!d.refreshToken) throw err(400, 'Sign in to Google first (Admin > Backups).');
    if (gAccess && Date.now() < gUntil) return gAccess;
    const t = await form('https://oauth2.googleapis.com/token', { client_id: d.clientId, client_secret: d.clientSecret, refresh_token: d.refreshToken, grant_type: 'refresh_token' });
    if (!t.access_token) {
      if (t.error) problem('drive', 'Google Drive sign-in stopped working', `Google refused the saved sign-in (${t.error}). **Backups and restores cannot work** until someone signs in again in Admin → Backups.`);
      throw err(400, `Google refused the saved sign-in (${t.error || 'no answer'}). Sign in to Google again.`);
    }
    fixed('drive', 'Google Drive sign-in works again');
    gAccess = t.access_token; gUntil = Date.now() + ((t.expires_in || 3600) - 60) * 1000; return gAccess;
  }
  async function gApi(pathq, o = {}) {
    const r = await gFetch(GOOG + pathq, { ...o, headers: { Authorization: 'Bearer ' + await gToken(), ...(o.headers || {}) } });
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw err(r.status === 404 ? 404 : 502, 'Google Drive: ' + ((j.error && j.error.message) || r.status));
    return j;
  }
  const driveForPlugin = () => { const d = DR(); return d.refreshToken ? { refreshToken: d.refreshToken, folderId: d.folderId || '', clientId: d.clientId, clientSecret: d.clientSecret } : undefined; };
  const okId = id => /^[A-Za-z0-9_-]{10,200}$/.test(String(id || ''));
  async function ensureFolder() {
    const d = DR(); if (d.folderId) return d.folderId;
    const f = await gApi('/files?fields=id,name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: d.folderName || 'MTC Backups', mimeType: 'application/vnd.google-apps.folder' }) });
    d.folderId = f.id; d.folderName = f.name; store.save(); return f.id;
  }
  async function listBackups(force) {
    const d = DR(); if (!d.refreshToken || !d.folderId) return [];
    if (!force && listCache && listCache.folder === d.folderId && Date.now() - listCache.at < 30e3) return listCache.files;
    const inAuto = d.offFolderId && d.offParent === d.folderId;
    const q = encodeURIComponent(`(${inAuto ? `'${d.offFolderId}' in parents or ` : ''}'${d.folderId}' in parents) and trashed=false`);
    const j = await gApi(`/files?q=${q}&orderBy=createdTime%20desc&pageSize=200&fields=${encodeURIComponent('files(id,name,size,createdTime,mimeType,appProperties,parents)')}`);
    const files = (j.files || []).filter(f => /\.zip$/i.test(f.name) || f.mimeType === 'application/zip').map(f => ({ id: f.id, name: f.name, size: +f.size || 0, at: f.createdTime, ...(f.appProperties || {}), ...(inAuto && (f.parents || []).includes(d.offFolderId) ? { beforeOff: true } : {}) }));
    listCache = { folder: d.folderId, at: Date.now(), files }; return files;
  }

  // the backup just before Minecraft is turned off. auto = after an event: it goes to its own folder inside the backup folder,
  // where the plugin keeps only the newest one. Turned off by hand: a normal backup in the normal folder.
  const OFF_FOLDER = 'Before auto off (newest only)';
  async function backupBeforeOff(auto) {
    if (!auto) return addCommand({ type: 'offbackup', folder: '', by: 'Turn off now' }).id;
    const d = DR(), parent = await ensureFolder(); let ok = false;
    if (d.offFolderId && d.offParent === parent) { try { const f = await gApi(`/files/${d.offFolderId}?fields=id,trashed`); ok = !f.trashed; } catch (x) { if (x.status !== 404) throw x; } }
    if (!ok) { const f = await gApi('/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: OFF_FOLDER, parents: [parent], mimeType: 'application/vnd.google-apps.folder' }) }); d.offFolderId = f.id; d.offParent = parent; listCache = null; store.save(); }
    return addCommand({ type: 'offbackup', folder: d.offFolderId, by: 'Auto off' }).id;
  }

  // ---- problem alerts to the staff channel (Discord), each once until it is fixed; a green note when it is fixed
  const RED = 0xa63a2b, GREEN = 0x4c9a2a;
  const H = () => (P().health = P().health || {});
  const ago = t => { const m = Math.round((Date.now() - new Date(t)) / 60e3); return m < 60 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
  const gb = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round(n / 1048576) + ' MB';
  function problem(key, title, text, fields = []) {
    const h = H(); if (h[key]) return; h[key] = { at: new Date().toISOString(), title, text }; store.save();
    alertStaff('system', { title: '⚠️ ' + title, text, fields, color: RED, tab: 'backups' });
  }
  function fixed(key, title, text = '') {
    const h = H(); if (!h[key]) return; const since = h[key].at; delete h[key]; store.save();
    alertStaff('system', { title: '✅ ' + title, text: (text ? text + '\n' : '') + `It was a problem for ${ago(since)}.`, color: GREEN, tab: 'backups', noPing: true });
  }
  const live = s => !!(s && Date.now() - new Date(s.at) < 4 * 60e3);
  // on every check-in of the plugin
  function onCheckIn(s) {
    const h = H(), b = s.backup || {};
    fixed('offline', 'Minecraft server is back online', `The MTC plugin checked in again (${s.players}/${s.max} players).`);
    if (b.error && b.error !== h.lastBkErr) { h.lastBkErr = b.error; problem('backup', 'A backup failed', '`' + b.error.replace(/`/g, "'").slice(0, 900) + '`', [{ name: 'Last good backup', value: b.okAt ? new Date(b.okAt).toLocaleString('en-IN', { timeZone: IST }) + ` (${ago(b.okAt)} ago)` : 'never' }]); }
    if (b.okAt && b.okAt > (h.lastOkAt || 0)) {
      const first = !h.lastOkAt; h.lastOkAt = b.okAt; delete h.lastBkErr;
      if (!first) {
        fixed('backup', 'Backups work again', `A backup was saved (${gb(b.size)}).`); fixed('overdue', 'Backups are on time again');
        alertStaff('success', { title: '💾 Backup saved', text: b.name ? '`' + b.name.replace(/`/g, "'") + '`' : 'A backup was saved to Google Drive.', color: GREEN, tab: 'backups', noPing: true,
          fields: [{ name: 'Size', value: gb(b.size), inline: true }, { name: 'Free disk', value: s.disk ? gb(s.disk) : '', inline: true }] });
      }
    }
    if (s.disk > 0) {
      const need = (b.size || 0) * 1.5 + 1073741824;   // one zip of the server plus room to breathe
      if (s.disk < need) problem('disk', 'The Minecraft server is low on disk space', `Only **${gb(s.disk)}** free. A backup needs about ${gb(need)} while it is made, and the server needs room to save the world.`);
      else if (s.disk > need * 1.2) fixed('disk', 'Disk space is fine again', `${gb(s.disk)} free.`);
    }
  }
  // every minute: things that are noticed by something NOT happening
  setInterval(() => {
    try {
      const s = P().seen, h = H();
      if (s && !live(s) && !power.standby() && !(P().restoring && Date.now() - new Date(P().restoring.at) < 15 * 60e3)) {
        if (!H().offline) { try { hooks.offline(s); } catch {} }
        problem('offline', 'Minecraft server is offline', `The MTC plugin has not checked in since **${new Date(s.at).toLocaleString('en-IN', { timeZone: IST })}**. The server may be stopped, crashed or out of memory, or it cannot reach the website.`, [{ name: 'Players then', value: `${s.players}/${s.max}` }]);
      }
      const c = backupCfg(), b = (s && s.backup) || {};
      if (c && c.enabled && live(s) && b.linked && b.okAt) {
        const every = c.mode === 'times' ? 24 : c.everyHours;
        // the time Minecraft was off does not count: no backup can be made then
        if (every > 0 && Date.now() - Math.max(b.okAt, P().onSince || Date.now()) > (every * 2 + 0.5) * 3600e3)
          problem('overdue', 'Backups are overdue', `The schedule is ${c.mode === 'times' ? 'every day at ' + c.times.join(', ') : 'every ' + every + ' h'}, but the last good backup was **${ago(b.okAt)} ago**.`);
      }
      if (DR().refreshToken && (!h.driveCheckAt || Date.now() - h.driveCheckAt > 3600e3)) { h.driveCheckAt = Date.now(); gToken().catch(() => {}); }
    } catch (e) { /* never let the watcher crash the site */ }
  }, 60e3).unref();

  // ---- buttons for the plugin (backup now, restore). Each runs once; the plugin answers with an ack.
  const CMDS = () => (P().cmds = P().cmds || []), LOG = () => (P().cmdLog = P().cmdLog || []);
  const logCmd = (c, ok, msg) => {
    LOG().unshift({ ...c, done: new Date().toISOString(), ok, msg: String(msg || '').slice(0, 300) }); P().cmdLog = LOG().slice(0, 20);
    if (c.type === 'invrestore') alertStaff(ok ? 'success' : 'system', { title: ok ? '🎒 Inventory restored' : '❌ Inventory restore failed', text: `**${c.name}** (by ${c.by}): ${msg}`, color: ok ? GREEN : RED, tab: 'server', noPing: ok });
  };
  function expireCmds() {
    const keep = [];
    for (const c of CMDS()) {
      if (Date.now() - new Date(c.at) > 10 * 60e3) {
        logCmd(c, false, 'The Minecraft server did not pick this up within 10 minutes (offline, or an old plugin).');
        alertStaff('system', { title: `⚠️ ${c.type === 'restore' ? 'Restore' : 'Backup now'} was not done`, text: `**${c.by}** pressed ${c.type === 'restore' ? 'RESTORE for **' + c.name + '**' : 'BACKUP NOW'} but the Minecraft server did not pick it up within 10 minutes (offline, or an old plugin).`, color: RED, tab: 'backups' });
      } else keep.push(c);
    }
    if (keep.length !== CMDS().length) { P().cmds = keep; store.save(); }
  }
  const backupCfg = () => P().backupCfg || null;

  // plugin: report back (button results, the restore result, its own Drive sign-in for upgrades from 1.2)
  on('POST', '/api/plugin/report', async req => {
    pluginAuth(req);
    const b = await readBody(req, 512 * 1024);
    for (const a of Array.isArray(b.acks) ? b.acks.slice(0, 20) : []) {
      const i = CMDS().findIndex(c => c.id === a.id); if (i < 0) continue;
      const [c] = CMDS().splice(i, 1); logCmd(c, !!a.ok, a.msg);
      if (c.type === 'restore' && a.ok) P().restoring = { name: c.name, at: new Date().toISOString(), by: c.by, msg: String(a.msg || '').slice(0, 300) };
    }
    if (b.restore && typeof b.restore === 'object') {
      P().lastRestore = { name: String(b.restore.name || '').slice(0, 200), ok: !!b.restore.ok, error: String(b.restore.error || '').slice(0, 300), worlds: String(b.restore.worlds || '').slice(0, 200), server: !!b.restore.server, files: +b.restore.files || 0, at: new Date(+b.restore.at || Date.now()).toISOString() };
      delete P().restoring;
      const lr = P().lastRestore;
      alertStaff(lr.ok ? 'success' : 'system', lr.ok ? { title: '♻️ Restore finished', text: `**${lr.name}** is back on the Minecraft server${lr.server ? ` (whole server, ${lr.files} files)` : lr.worlds ? ` (${lr.worlds})` : ''}.`, color: GREEN, tab: 'backups', noPing: true }
        : { title: '❌ Restore failed', text: `**${lr.name}** could not be put back: ${lr.error}\nThe server's old files were put back, nothing was lost.`, color: RED, tab: 'backups' });
    }
    // a plugin that signed in by itself (console) gives its sign-in to the website, if the website has none yet
    if (b.drive && typeof b.drive === 'object' && b.drive.refreshToken && !DR().refreshToken) {
      Object.assign(DR(), { refreshToken: String(b.drive.refreshToken), folderId: String(b.drive.folderId || ''), clientId: String(b.drive.clientId || ''), clientSecret: String(b.drive.clientSecret || ''), by: 'the plugin', at: new Date().toISOString() });
      gAccess = null;
    }
    if (Array.isArray(b.backups)) { P().pluginList = b.backups.slice(0, 200).map(f => ({ id: String(f.id), name: String(f.name).slice(0, 200), size: +f.size || 0, at: f.createdTime, ...(f.appProperties || {}) })); listCache = null; }
    store.save(); return { ok: true };
  });

  // ---- admin: everything on one card
  on('GET', '/api/admin/drive', async req => {
    needAdmin(req); expireCmds();
    const d = DR(), seen = P().seen || null, connected = !!(seen && Date.now() - new Date(seen.at) < 90e3);
    let files = [], listError = '';
    if (d.refreshToken) { try { await ensureFolder(); files = await listBackups(); } catch (x) { listError = x.message; files = P().pluginList || []; } }
    return { app: { clientId: d.clientId || '', hasSecret: !!d.clientSecret }, linked: !!d.refreshToken, email: d.email || '', linkedBy: d.by || '', linkedAt: d.at || '',
      folder: d.folderId ? { id: d.folderId, name: d.folderName || 'MTC Backups' } : null,
      signin: signin && Date.now() < signin.until ? { url: signin.url, code: signin.code, until: new Date(signin.until).toISOString(), error: signin.error || '' } : null,
      settings: backupCfg(), plugin: { connected, seen: seen ? { at: seen.at, v: seen.v, backup: seen.backup } : null },
      problems: Object.entries(H()).filter(([k, v]) => v && v.title).map(([k, v]) => ({ key: k, ...v })), files, listError, pending: CMDS(), log: LOG(), restoring: P().restoring || null, lastRestore: P().lastRestore || null };
  });
  // the Google app: client id + secret (from Google Cloud, OAuth client of type "TVs and Limited Input devices")
  on('PUT', '/api/admin/drive/app', async req => {
    needAdmin(req); const b = await readBody(req), d = DR();
    const id = String(b.clientId || '').trim(), secret = String(b.clientSecret || '').trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw err(400, 'That does not look like a Google client ID (it ends with .apps.googleusercontent.com).');
    if (!secret && !d.clientSecret) throw err(400, 'Paste the client secret too.');
    if (id !== d.clientId) { delete d.refreshToken; delete d.email; gAccess = null; }   // a sign-in belongs to one Google app
    d.clientId = id; if (secret) d.clientSecret = secret; store.save(); return { ok: true };
  });
  // sign in to Google on the website: Google shows a code to type at google.com/device
  on('POST', '/api/admin/drive/signin', async req => {
    needAdmin(req); const d = DR();
    if (!d.clientId || !d.clientSecret) throw err(400, 'Save the Google client ID and secret first.');
    const r = await form('https://oauth2.googleapis.com/device/code', { client_id: d.clientId, scope: 'https://www.googleapis.com/auth/drive.file' });
    if (!r.device_code) throw err(400, 'Google said: ' + (r.error_description || r.error || 'no code') + (r.error === 'invalid_client' ? '. Check the client ID and secret, and that the client type is "TVs and Limited Input devices".' : ''));
    const s = signin = { url: r.verification_url || 'https://www.google.com/device', code: r.user_code, until: Date.now() + (r.expires_in || 1800) * 1000, every: Math.max(5, r.interval || 5) };
    (async function wait() {
      while (signin === s && Date.now() < s.until) {
        await new Promise(ok => setTimeout(ok, s.every * 1000));
        if (signin !== s) return;
        let t; try { t = await form('https://oauth2.googleapis.com/token', { client_id: d.clientId, client_secret: d.clientSecret, device_code: r.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }); } catch { continue; }
        if (t.refresh_token) {
          const same = d.refreshToken && d.folderId;   // keep the folder if it is still reachable with the new sign-in
          d.refreshToken = t.refresh_token; d.by = 'the website'; d.at = new Date().toISOString(); gAccess = t.access_token; gUntil = Date.now() + ((t.expires_in || 3600) - 60) * 1000;
          if (same) { try { await gApi(`/files/${d.folderId}?fields=id`); } catch { delete d.folderId; } }
          signin = null; listCache = null; fixed('drive', 'Google Drive signed in again'); store.save(); return;
        }
        if (t.error === 'slow_down') s.every += 5; else if (t.error !== 'authorization_pending') { s.error = t.error_description || t.error || 'sign-in failed'; return; }
      }
    })().catch(() => {});
    return { ok: true, url: s.url, code: s.code };
  });
  on('POST', '/api/admin/drive/signout', async req => {
    needAdmin(req); const d = DR(); delete d.refreshToken; delete d.email; gAccess = null; signin = null; listCache = null; store.save(); return { ok: true };
  });
  // folders: with the safe drive.file permission Google only shows folders made by this app
  on('GET', '/api/admin/drive/folders', async req => {
    needAdmin(req);
    const q = encodeURIComponent("mimeType='application/vnd.google-apps.folder' and trashed=false");
    const j = await gApi(`/files?q=${q}&orderBy=createdTime%20desc&pageSize=100&fields=${encodeURIComponent('files(id,name,createdTime)')}`);
    return { folders: (j.files || []).map(f => ({ id: f.id, name: f.name, at: f.createdTime })), current: DR().folderId || '' };
  });
  on('POST', '/api/admin/drive/folder', async req => {
    needAdmin(req); const b = await readBody(req), d = DR();
    if (b.id) { if (!okId(b.id)) throw err(400, 'Bad folder.'); const f = await gApi(`/files/${b.id}?fields=id,name,mimeType,trashed`); if (f.mimeType !== 'application/vnd.google-apps.folder' || f.trashed) throw err(400, 'That is not a folder.'); d.folderId = f.id; d.folderName = f.name; }
    else {
      const name = String(b.name || '').trim().slice(0, 100); if (!name) throw err(400, 'Type a folder name.');
      const f = await gApi('/files?fields=id,name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }) });
      d.folderId = f.id; d.folderName = f.name;
    }
    listCache = null; store.save(); return { ok: true, folder: { id: d.folderId, name: d.folderName } };
  });
  // schedule (the plugin uses these instead of its config.yml)
  on('PUT', '/api/admin/drive/settings', async req => {
    needAdmin(req); const b = await readBody(req);
    const times = [...new Set((Array.isArray(b.times) ? b.times : String(b.times || '').split(/[\s,]+/)).map(t => String(t).trim()).filter(Boolean).map(t => {
      const m = /^(\d{1,2})[:.](\d{2})$/.exec(t); if (!m || +m[1] > 23 || +m[2] > 59) throw err(400, `"${t}" is not a time. Use 24-hour times like 06:00 or 18:30.`);
      return m[1].padStart(2, '0') + ':' + m[2]; }))].sort().slice(0, 12);
    const mode = b.mode === 'times' ? 'times' : 'every';
    if (mode === 'times' && !times.length) throw err(400, 'Add at least one time of day.');
    const every = Math.max(0, Math.min(168, +b.everyHours || 0));
    P().backupCfg = { enabled: !!b.enabled, what: b.what === 'worlds' ? 'worlds' : 'server', mode, everyHours: mode === 'every' ? every : 0, times: mode === 'times' ? times : [], afterClose: !!b.afterClose, keep: Math.max(1, Math.min(100, Math.round(+b.keep) || 10)) };
    store.save(); return { ok: true, settings: P().backupCfg };
  });
  on('POST', '/api/admin/drive/command', async req => {
    const u = needAdmin(req); const b = await readBody(req); expireCmds();
    if (!['backup', 'restore'].includes(b.type)) throw err(400, 'Unknown button.');
    if (!DR().refreshToken) throw err(400, 'Sign in to Google first.');
    const seen = P().seen; if (!(seen && Date.now() - new Date(seen.at) < 90e3)) throw err(409, 'The Minecraft server is not connected. Start it with the MTC plugin and the website key, then try again.');
    if (b.type === 'restore') {
      if (!okId(b.fileId)) throw err(400, 'Pick a backup.');
      if (!/^1\.([3-9]|\d\d)/.test(String(seen.v || ''))) throw err(409, `The server has plugin ${seen.v || '?'}; restore needs 1.3.0 or newer. Download the new .jar from Server control.`);
      if (CMDS().some(c => c.type === 'restore')) throw err(409, 'A restore is already waiting for the server.');
    }
    if (CMDS().some(c => c.type === b.type && c.type === 'backup')) throw err(409, 'A backup is already waiting for the server.');
    const c = { id: crypto.randomBytes(8).toString('hex'), type: b.type, fileId: b.type === 'restore' ? b.fileId : undefined, name: String(b.name || '').slice(0, 200), by: String((u && (u.name || u.un)) || 'admin').replace(/§/g, '').slice(0, 40), at: new Date().toISOString() };
    CMDS().push(c); store.save(); return { ok: true, command: c };
  });
  on('DELETE', '/api/admin/drive/backups/:id', async (req, res, p) => {
    needAdmin(req); if (!okId(p.id)) throw err(400, 'Bad backup.');
    const files = await listBackups(true); if (!files.some(f => f.id === p.id)) throw err(404, 'That backup is not in the backup folder.');
    await gApi('/files/' + p.id + '?fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); listCache = null;   // to the Drive bin, not gone for good return { ok: true };
  });
  // download a backup to your computer (streams from Drive through the website)
  on('GET', '/api/admin/drive/backups/:id/download', async (req, res, p) => {
    needAdmin(req); if (!okId(p.id)) throw err(400, 'Bad backup.');
    const f = (await listBackups()).find(x => x.id === p.id); if (!f) throw err(404, 'That backup is not in the backup folder.');
    const r = await fetch(`${GOOG}/files/${p.id}?alt=media`, { headers: { Authorization: 'Bearer ' + await gToken() } });
    if (!r.ok) throw err(502, 'Google Drive refused the download (' + r.status + ').');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${f.name.replace(/[^\w .,()&-]/g, '_')}"`, ...(f.size ? { 'Content-Length': f.size } : {}), 'Cache-Control': 'no-store' });
    const { Readable } = require('stream'); Readable.fromWeb(r.body).pipe(res);
  });

  // a Google Sheet from a CSV (Drive converts it); with fileId the same sheet is overwritten. Uses the website's Google sign-in.
  async function sheetUpload(name, csv, fileId) {
    const tok = await gToken();
    if (fileId) {
      const r = await gFetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,webViewLink`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'text/csv; charset=UTF-8' }, body: csv, timeout: 30000 });
      if (r.ok) return r.json();
      if (r.status !== 404) { const j = await r.json().catch(() => ({})); throw err(502, 'Google Sheets: ' + ((j.error && j.error.message) || r.status)); }
    }
    const b = 'mtc' + crypto.randomBytes(8).toString('hex');
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, mimeType: 'application/vnd.google-apps.spreadsheet' })}\r\n--${b}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${csv}\r\n--${b}--`;
    const r = await gFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'multipart/related; boundary=' + b }, body, timeout: 30000 });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw err(502, 'Google Sheets: ' + ((j.error && j.error.message) || r.status));
    return j;
  }
  // a button for the plugin from another part of the site (inventory restore)
  function addCommand(c) {
    expireCmds(); const cmd = { id: crypto.randomBytes(8).toString('hex'), at: new Date().toISOString(), ...c };
    CMDS().push(cmd); store.save(); return cmd;
  }
  // some bytes of a file in Drive (the weekly backup check)
  async function readDrive(id, from, to) {
    if (!okId(id)) throw err(400, 'Bad backup.'); if (to <= from) return Buffer.alloc(0);
    const r = await gFetch(`${GOOG}/files/${id}?alt=media`, { headers: { Authorization: 'Bearer ' + await gToken(), Range: `bytes=${from}-${to - 1}` }, timeout: 120e3 });
    if (r.status !== 206) { if (r.body) await r.body.cancel().catch(() => {}); throw new Error('Google Drive refused to read it (' + r.status + ')'); }
    return Buffer.from(await r.arrayBuffer());
  }
  return { power, drive: { list: listBackups, read: readDrive }, sheetUpload, driveLinked: () => !!DR().refreshToken, stateOf, pluginAuth, addCommand, hooks, pluginSeen: () => P().seen || null, standby: () => power.standby(), standbySlug: () => power.slugOf(), NO_LOG: ['GET /api/plugin/state', 'POST /api/plugin/report', 'GET /api/admin/drive'] };
};
