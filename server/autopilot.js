// Things the site does by itself around an event day (Admin -> MC Server -> Server & whitelist -> AUTOMATIC MESSAGES & CHECKS):
//  - Discord: "the server is starting" for players, started / turned off for staff
//  - staff alert when Minecraft is not ready 5 minutes before an opening, or stops while the event is open
//  - a check about an hour before every opening (backups, disk, launcher, players without a name or team...)
//  - a DM to players 30 minutes before every later day of an event (day 1 has the 1 hour and 10 minute reminders)
//  - the day recap: a picture with the day's best moments, a few minutes after each day closes
//  - once a week: opens the newest backup and checks that it is not broken
const { checkZip } = require('./backupcheck');
const MIN = 60e3, DAY = 864e5, ENDED = ['completed', 'unsuccessful', 'cancelled'];
const RED = 0xa63a2b, GREEN = 0x4c9a2a, GOLD = 0xF2C230, ORANGE = 0xF7931E;

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, evById, sessionOf, teamsOf, mcOf, alertStaff, alertUser, linkRow, discord, plugin, liveHooks, card, headOfPlayer, playersOf, logErr } = x;
  const P = () => (D().settings.plugin = D().settings.plugin || {});
  const A = () => (P().auto = P().auto || {});
  const DEF = { channel: '', power: true, staffPower: true, start: true, check: true, remind: true, recap: true, backupTest: true };
  const C = () => ({ ...DEF, ...(A().cfg || {}) });
  const unix = t => Math.floor(new Date(t) / 1000), page = e => cfg.publicUrl + '/event?slug=' + encodeURIComponent(e.slug);
  const low = n => String(n || '').trim().replace(/^[.*]/, '').replace(/ /g, '_').toLowerCase();
  const evButton = e => linkRow([{ label: 'Event page', url: page(e), emoji: '🔗' }]);
  const seen = () => P().seen || null, seenNow = () => { const s = seen(); return !!s && Date.now() - new Date(s.at) < 90e3; };
  const say = (payload, files) => C().channel && discord.ready() ? discord.send(C().channel, { allowed_mentions: { parse: [] }, ...payload }, files) : Promise.resolve(null);

  // ------------------------------------------------------------------ Minecraft turned on / off (called by server/power.js)
  function onPower({ from, to, decision: d, backup }) {
    const c = C(), next = d.next ? plugin.power.openings()[0] : null;
    if (to === 'starting' || (to === 'on' && from === 'off')) {
      const soon = d.why === 'opening-soon' || d.why === 'open';
      if (c.staffPower) alertStaff('success', { title: '🟢 Minecraft is starting', text: soon && next ? `**${next.e.title}** opens <t:${unix(next.at)}:R>.` : soon ? 'The event is open.' : 'Someone started it by hand.', color: GREEN, tab: 'server', noPing: true });
      if (c.power && d.why === 'opening-soon' && next && A().saidStart !== next.e.id + next.at) {
        A().saidStart = next.e.id + next.at; store.save();
        say({ embeds: [{ title: '🟢 The server is starting', description: `**${next.e.title}** opens <t:${unix(next.at)}:t> (<t:${unix(next.at)}:R>).\nGet ready!`, color: GREEN, footer: { text: 'MC Thamizh Creators' } }], components: evButton(next.e) }).catch(e => logErr('server starting message', e));
      }
    } else if (to === 'off' && d.want === 'off' && c.staffPower) {
      alertStaff('success', { title: '🌙 Minecraft is off', text: `${backup ? 'The last changes are saved in Google Drive.' : 'The worlds are saved on the server.'}\n${d.next ? `Next opening: **${d.nextTitle}**, <t:${unix(d.next)}:F>. It turns on by itself <t:${unix(d.onAt)}:R>.` : 'No opening is planned.'}`, color: 0x5b6b8c, tab: 'server', noPing: true });
    }
  }

  // ------------------------------------------------------------------ is Minecraft really there when it is needed?
  const ready = () => seenNow() && (!plugin.power.connected() || (P().launcher || {}).mc === 'on');
  function watchStart(now) {
    const a = A(); if (!C().start || !seen()) return;
    const next = plugin.power.openings()[0], st = plugin.stateOf(plugin.power.event()), open = !!(st.managed && st.open), near = !open && next && next.at - now <= 5 * MIN && next.at > now;
    if (ready()) { delete a.downSince; if (a.notReady) { delete a.notReady; store.save(); alertStaff('success', { title: '✅ Minecraft is ready', text: 'The server is running and connected again.', color: GREEN, tab: 'server', noPing: true }); } return; }
    if (!open && !near) { delete a.downSince; if (a.notReady) { delete a.notReady; store.save(); } return; }
    if (P().restoring && now - new Date(P().restoring.at) < 15 * MIN) return;
    a.downSince = a.downSince || now;
    if (a.notReady || (open && now - a.downSince < 4 * MIN)) return;   // while open: give a restart 4 minutes
    if (open && !plugin.power.connected()) return;   // without the launcher the "server is offline" alert already covers this
    a.notReady = now; store.save();
    const mc = plugin.power.connected() ? { off: 'It is off.', starting: 'It is still starting.', stopping: 'It is stopping.', on: 'It is running, but the MTC plugin does not answer.' }[(P().launcher || {}).mc] : 'The launcher is not connected, so the website cannot start it.';
    alertStaff('system', { title: '🚨 Minecraft is not ready', text: `${open ? 'The event is **open** now' : `**${next.e.title}** opens <t:${unix(next.at)}:R>`}, but the server is not ready. ${mc}\nLook at the console in the panel and start it by hand if needed.`, color: RED, tab: 'server' });
  }

  // ------------------------------------------------------------------ the check before an opening
  function checkEvent(e) {
    const out = [], add = (ok, text) => out.push({ ok, text }), s = seen(), pow = plugin.power, regs = D().registrations.filter(r => r.eventId === e.id);
    for (const [k, v] of Object.entries(P().health || {})) if (v && v.title && k !== 'offline') add(false, v.title);
    if (!s) add(false, 'The MTC plugin has never connected.');
    else {
      if (pow.isOn()) add(pow.connected(), pow.connected() ? 'The launcher is connected, Minecraft starts by itself.' : 'Auto off / on is enabled but the launcher is not connected. Start the server in the panel.');
      else add(seenNow(), seenNow() ? 'The Minecraft server is on and connected.' : 'The Minecraft server is off, and auto off / on is disabled. Start it by hand.');
      const ok = (s.backup || {}).okAt || 0;
      if (plugin.driveLinked()) add(ok > new Date(s.at) - DAY, !ok ? 'There is no backup yet.' : ok > new Date(s.at) - DAY ? 'There is a backup from the last day the server was on.' : `The last backup is from ${new Date(ok).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}. The server was used after that.`);
      else add(false, 'Google Drive is not linked, so there are no backups.');
    }
    const t = teamsOf(e), pend = regs.filter(r => r.status === 'pending').length, appr = regs.filter(r => r.status === 'approved').length;
    add(appr > 0, appr ? `${appr} players are approved.` : 'No player is approved yet.');
    if (pend) add(false, `${pend} registration${pend === 1 ? ' is' : 's are'} still waiting for approval.`);
    if (t.noMc.length) add(false, `No Minecraft name: ${t.noMc.slice(0, 10).join(', ')}${t.noMc.length > 10 ? ` and ${t.noMc.length - 10} more` : ''}.`);
    if (t.play === 'teams' && t.solo.length) add(false, `No team: ${t.solo.slice(0, 10).join(', ')}${t.solo.length > 10 ? ` and ${t.solo.length - 10} more` : ''}. They are put into teams at the start.`);
    if (!e.serverJava && !e.serverBedrock && !e.serverInfo) add(false, 'The event has no server address.');
    if (e.status !== 'live' && !e.autoStatus) add(false, 'Automatic status is off for this event, so an admin has to set it to Live.');
    return out;
  }
  const md = s => String(s).replace(/([*_~`|>\\])/g, '\\$1');
  function watchCheck(now) {
    if (!C().check) return; const n = plugin.power.openings()[0]; if (!n) return;
    const left = n.at - now, key = n.e.id + n.at; if (left > 60 * MIN || left < 10 * MIN || A().checked === key) return;
    A().checked = key; store.save();
    const list = checkEvent(n.e), bad = list.filter(i => !i.ok);
    alertStaff(bad.length ? 'system' : 'success', { title: bad.length ? `📋 ${bad.length} thing${bad.length === 1 ? '' : 's'} to fix before ${n.e.title}` : `📋 Ready for ${n.e.title}`,
      text: `Opens <t:${unix(n.at)}:R>.\n\n${[...bad, ...list.filter(i => i.ok)].map(i => (i.ok ? '✅ ' : '⚠️ ') + md(i.text)).join('\n')}`, color: bad.length ? ORANGE : GREEN, tab: 'server', noPing: !bad.length });
  }

  // ------------------------------------------------------------------ "today's part starts in 30 minutes" (day 2 and later)
  function watchDays(now) {
    if (!C().remind) return;
    for (const e of D().events) {
      if (e.status !== 'live' || (e.serverControl || 'auto') !== 'auto') continue;
      const s = sessionOf(e, now); if (!s || s.open || s.over || s.day < 2) continue;
      const left = new Date(s.opensAt) - now, r = A().dayDm = A().dayDm || {};
      if (left > 30 * MIN || left < 5 * MIN || r[e.id] === s.opensAt) continue;
      r[e.id] = s.opensAt; store.save();
      const addr = [e.serverJava && 'Java: ' + e.serverJava, e.serverBedrock && 'Bedrock: ' + e.serverBedrock + (e.serverBedrockPort ? '  port ' + e.serverBedrockPort : '')].filter(Boolean).join('\n');
      for (const g of D().registrations) if (g.eventId === e.id && g.status === 'approved' && /^\d{15,}$/.test(g.userId))
        alertUser(g.userId, 'reminder', { title: `⏰ ${e.title}: day ${s.day} opens in 30 minutes`, color: 'new',
          text: `Day **${s.day}**${s.days ? ` of ${s.days}` : ''} opens <t:${unix(s.opensAt)}:t> and closes <t:${unix(s.closesAt)}:t>.${g.team ? `\nYour team: **${g.team}**` : ''}${addr ? '\n\n**Server**\n```\n' + addr + '\n```' : ''}`,
          buttons: [{ label: 'Event page', url: page(e), emoji: '🔗' }] });
    }
  }

  // ------------------------------------------------------------------ the day recap: collected while playing (server/live.js calls these)
  const RECS = () => (A().recaps = A().recaps || {});
  let dirty = false;
  function recOf(e) {   // the record of the day that is being played
    if (e.status !== 'live') return null;
    const s = sessionOf(e), r = RECS()[e.id];
    if (s && !s.open) return r && !r.posted ? r : null;   // opened by hand outside the hours: it still counts for that day
    const key = s ? s.opensAt : 'event'; if (r && r.key === key) return r;
    if (r && !r.posted) finish(e, r);
    return (RECS()[e.id] = { key, title: e.title, day: s ? s.day : 0, days: s ? s.days : 0, at: Date.now(), names: {}, play: {}, kills: {}, deaths: {}, streak: {}, times: {}, base: {}, now: {} });
  }
  const nameOf = r => String((mcOf(r.userId, r.username) || {}).mc || r.mc || r.username || '?').slice(0, 30);
  const who = (rec, r) => { const n = nameOf(r), k = low(n); rec.names[k] = n; dirty = true; return k; };
  liveHooks.play = (e, r, sec) => { const rec = recOf(e); if (rec) { const k = who(rec, r); rec.play[k] = (rec.play[k] || 0) + sec; } };
  liveHooks.stats = (e, r, s) => { const rec = recOf(e); if (!rec) return; const k = who(rec, r), v = { mobs: +s.mobs || 0, diamonds: +s.diamonds || 0, mined: +s.mined || 0,
    km: ((+s.walk || 0) + (+s.sprint || 0) + (+s.swim || 0) + (+s.fly || 0) + (+s.boat || 0) + (+s.horse || 0)) / 100000 }; if (!rec.base[k]) rec.base[k] = v; rec.now[k] = v; };
  liveHooks.death = (e, ev, victim, killer) => {
    const rec = recOf(e); if (!rec) return; const now = Date.now(), v = victim && who(rec, victim), k = killer && killer !== victim && who(rec, killer);
    if (v) { rec.deaths[v] = (rec.deaths[v] || 0) + 1; rec.streak[v] = 0; delete rec.times[v]; }
    if (!k || !v) return;
    const weapon = String(ev.weapon || '').replace(/[^\w ]/g, '').slice(0, 24), foe = rec.names[v];
    rec.kills[k] = (rec.kills[k] || 0) + 1; if (!rec.first) rec.first = { k, foe, weapon };
    const n = rec.streak[k] = (rec.streak[k] || 0) + 1; if (n > (rec.best ? rec.best.n : 1)) rec.best = { k, n };
    const t = rec.times[k] = [...(rec.times[k] || []).filter(x => now - x < 15e3), now]; if (t.length > (rec.multi ? rec.multi.n : 1)) rec.multi = { k, n: t.length };
    const dist = Math.round(+ev.dist || 0); if (ev.shot && dist >= 10 && dist > (rec.shot ? rec.shot.n : 0)) rec.shot = { k, n: dist, foe, weapon };
    const hp = +ev.hp; if (hp > 0 && hp <= 8 && hp < (rec.clutch ? rec.clutch.n : 99)) rec.clutch = { k, n: hp, foe };
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const hours = s => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
  function moments(rec) {
    const top = o => Object.entries(o).filter(([k, n]) => n > 0 && rec.names[k]).sort((a, b) => b[1] - a[1])[0], diff = f => top(Object.fromEntries(Object.keys(rec.now).map(k => [k, rec.now[k][f] - rec.base[k][f]])));
    const out = [], add = (label, k, value, detail = '') => out.push({ label, k, name: rec.names[k], value, detail });
    let m;
    if ((m = top(rec.kills))) add('MOST KILLS', m[0], plural(m[1], 'kill'), plural(rec.deaths[m[0]] || 0, 'death'));
    if ((m = rec.best)) add('BEST STREAK', m.k, `${m.n} in a row`, 'without dying');
    if ((m = rec.multi) && m.n > 1) add('FASTEST KILLS', m.k, `${m.n} kills`, 'within 15 seconds');
    if ((m = rec.shot)) add('LONGEST SHOT', m.k, `${m.n} blocks`, 'hit ' + m.foe);
    if ((m = rec.clutch)) add('CLOSEST FIGHT', m.k, `${Math.max(.5, Math.round(m.n) / 2)} hearts left`, 'beat ' + m.foe);
    if ((m = rec.first)) add('FIRST KILL', m.k, 'beat ' + m.foe, m.weapon ? 'with ' + m.weapon : '');
    if ((m = diff('diamonds'))) add('DIAMOND FINDER', m[0], plural(m[1], 'diamond ore'));
    if ((m = diff('mobs')) && m[1] >= 5) add('MOB HUNTER', m[0], `${m[1]} mobs`);
    if ((m = diff('mined')) && m[1] >= 50) add('TOP MINER', m[0], `${m[1]} blocks`);
    if ((m = diff('km')) && m[1] >= .5) add('EXPLORER', m[0], `${m[1].toFixed(1)} km`, 'travelled');
    if ((m = top(rec.play)) && m[1] >= 300) add('MOST PLAYED', m[0], hours(m[1]));
    if ((m = top(rec.deaths)) && m[1] >= 3) add('NEVER GAVE UP', m[0], plural(m[1], 'death'), 'and still played on');
    return out.slice(0, 8);
  }
  const sum = o => Object.values(o).reduce((a, n) => a + n, 0);
  async function recapPicture(e, rec) {
    const list = moments(rec), faces = new Map(playersOf(e).map(p => [low(p.name), p])), heads = {};
    await Promise.all([...new Set(list.map(m => m.k))].map(async k => { heads[k] = await headOfPlayer(faces.get(k) || { name: rec.names[k], skin: '' }); }));
    return card.renderRecap({ title: rec.title, day: rec.day, days: rec.days, moments: list.map(m => ({ ...m, head: heads[m.k] })),
      totals: [['PLAYERS', String(Object.keys(rec.names).length)], ['KILLS', String(sum(rec.kills))], ['DEATHS', String(sum(rec.deaths))], ['PLAYED', Math.round(sum(rec.play) / 360) / 10 + ' H']] });
  }
  async function finish(e, rec) {
    if (rec.posted) return; rec.posted = Date.now(); rec.streak = {}; rec.times = {}; store.save();
    if (!C().recap || !C().channel || Object.keys(rec.names).length < 2 || !moments(rec).length) { rec.skipped = true; return; }
    try {
      const png = await recapPicture(e, rec), left = rec.day && rec.days ? rec.days - rec.day : 0, s = sessionOf(e);
      await say({ embeds: [{ author: { name: 'MTC EVENT · DAY RECAP', icon_url: cfg.publicUrl + '/assets/logo.png' }, title: `${e.title}${rec.day ? `: day ${rec.day}` : ''}`.slice(0, 256), url: page(e), color: GOLD,
        description: `${rec.day ? `Day **${rec.day}**${rec.days ? ` of ${rec.days}` : ''} is done.` : 'The event is done.'} Here are the best moments!${s && !s.over && !s.open && e.status === 'live' && (left || !rec.days) ? `\nNext day opens <t:${unix(s.opensAt)}:F>.` : ''}`,
        image: { url: 'attachment://recap.png' }, footer: { text: 'MC Thamizh Creators' } }], components: evButton(e) }, [{ name: 'recap.png', buf: png, type: 'image/png' }]);
    } catch (x) { rec.error = x.message; logErr('day recap', x); alertStaff('system', { title: '⚠️ The day recap was not posted', text: md(x.message), color: RED, tab: 'server' }); }
    store.save();
  }
  function watchRecaps(now) {
    for (const [id, rec] of Object.entries(RECS())) {
      const e = evById(id); if (!e) { delete RECS()[id]; store.save(); continue; }
      if (rec.posted) continue;
      const s = sessionOf(e, now), done = ENDED.includes(e.status) || (rec.key !== 'event' && (!s || s.opensAt !== rec.key || !s.open) && (e.serverControl || 'auto') !== 'open');
      if (!done) { delete rec.doneAt; continue; }
      rec.doneAt = rec.doneAt || now; if (now - rec.doneAt >= 2 * MIN) finish(e, rec);   // the last fights arrive a little later
    }
    if (dirty) { dirty = false; store.save(); }
  }

  // ------------------------------------------------------------------ the weekly backup check
  let testing = false;
  async function testBackup() {
    if (testing) throw err(409, 'A check is already running.');
    testing = true; const res = { at: Date.now(), name: '', ok: false, text: '' };
    try {
      const f = (await plugin.drive.list(true)).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0]; if (!f) throw new Error('there is no backup in Google Drive');
      res.name = f.name; res.id = f.id;
      const r = await checkZip((from, to) => plugin.drive.read(f.id, from, to), f.size);
      res.ok = true; res.text = `${r.files} files, worlds: ${r.worlds.slice(0, 6).join(', ')}. ${r.tested} files were unpacked and are fine.`;
    } catch (x) { res.text = x.message; } finally { testing = false; }
    const before = A().backupTest; A().backupTest = res; store.save();
    if (!res.ok) alertStaff('system', { title: '🚨 The newest backup did not pass its check', text: `${res.name ? '`' + res.name.replace(/`/g, "'") + '`\n' : ''}${md(res.text)}\nMake a new backup now and check that one.`, color: RED, tab: 'backups' });
    else if (!before || !before.ok || Date.now() - before.at > DAY) alertStaff('success', { title: '✅ The newest backup is fine', text: `\`${res.name.replace(/`/g, "'")}\`\n${md(res.text)}`, color: GREEN, tab: 'backups', noPing: true });
    return res;
  }
  function watchBackup(now) {
    if (!C().backupTest || testing || !plugin.driveLinked()) return;
    const b = A().backupTest, n = plugin.power.openings()[0], st = plugin.stateOf(plugin.power.event());
    if ((st.managed && st.open) || (n && n.at - now < 60 * MIN) || (b && now - b.at < 7 * DAY)) return;   // never during an event
    if (((seen() || {}).backup || {}).busy) return;
    testBackup().catch(e => logErr('backup check', e));
  }

  function tick(now = Date.now()) { for (const f of [watchStart, watchCheck, watchDays, watchRecaps, watchBackup]) try { f(now); } catch (e) { logErr('autopilot', e); } }
  setInterval(() => tick(), 30e3).unref();

  // ------------------------------------------------------------------ /server start | stop | status in Discord (admins only, checked by app.js)
  const WHY = { disabled: 'auto off / on is disabled', open: 'the event is open', 'opening-soon': 'the event opens soon', 'started-by-hand': 'started by hand', 'after-event': 'it turns off a while after closing', 'next-is-close': 'the next opening is close', 'plugin-silent': 'waiting for the plugin', 'players-online': 'waiting until everyone has left', 'just-left': 'everyone just left', 'backup-first': 'making a backup, then it turns off', backup: 'a backup is running' };
  function serverCommand(action) {
    if (action !== 'status') plugin.power.act(action);   // throws with the reason when it cannot
    const l = plugin.power.connected() ? P().launcher : null, d = plugin.power.view().decision, s = seen(), mc = l ? l.mc : seenNow() ? 'on' : 'off';
    const lines = [action === 'start' ? 'Minecraft starts within 20 seconds and stays on for at least 2 hours.' : action === 'stop' ? 'Minecraft turns off when nobody is online.' : '',
      `**Minecraft:** ${{ on: '🟢 on', off: '🔴 off', starting: '🟡 starting', stopping: '🟡 stopping' }[mc]}`, mc === 'on' && seenNow() ? `**Online:** ${s.players}/${s.max}${s.staffOnline ? ` + ${s.staffOnline} staff` : ''}` : '',
      l && d.want === 'on' && WHY[d.why] ? `**Why on:** ${WHY[d.why]}` : '', d.next ? `**Next opening:** ${d.nextTitle}, <t:${unix(d.next)}:F>` : '**Next opening:** none planned',
      s && s.backup && s.backup.okAt ? `**Last backup:** <t:${unix(s.backup.okAt)}:R>` : '', l ? '' : '*The launcher is not connected, so start and stop do not work.*'];
    return lines.filter(Boolean).join('\n');
  }

  // ------------------------------------------------------------------ admin
  const lastRecap = () => Object.entries(RECS()).filter(([id]) => evById(id)).sort((a, b) => b[1].at - a[1].at)[0];
  on('GET', '/api/admin/autopilot', async req => {
    needAdmin(req); const n = plugin.power.openings()[0], r = lastRecap();
    return { settings: C(), next: n ? { title: n.e.title, at: new Date(n.at).toISOString(), checks: checkEvent(n.e) } : null, backup: A().backupTest || null, testing,
      recap: r ? { title: r[1].title, day: r[1].day, posted: !!r[1].posted && !r[1].skipped && !r[1].error, moments: moments(r[1]).length } : null };
  });
  on('PUT', '/api/admin/autopilot', async req => {
    needAdmin(req); const b = await readBody(req), c = C();
    if (b.channel && b.channel !== c.channel && !(await discord.channels()).some(ch => ch.id === String(b.channel))) throw err(400, 'That channel is not in the server.');
    const next = { channel: String(b.channel || '') }; for (const k of Object.keys(DEF)) if (k !== 'channel') next[k] = b[k] === undefined ? c[k] : !!b[k];
    A().cfg = next; store.save(); return { ok: true, settings: C() };
  });
  on('POST', '/api/admin/autopilot/backup', async req => { needAdmin(req); if (!plugin.driveLinked()) throw err(400, 'Sign in to Google first (World backups).'); return { ok: true, result: await testBackup() }; });
  on('GET', '/api/admin/autopilot/recap.png', async (req, res) => {
    needAdmin(req); const r = lastRecap(); if (!r || !moments(r[1]).length) throw err(404, 'There are no moments yet. They are collected while players are on a live event.');
    const png = await recapPicture(evById(r[0]), r[1]); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); res.end(png);
  });
  return { onPower, tick, serverCommand, checkEvent, testBackup, clear: () => { const n = Object.keys(RECS()).length; A().recaps = {}; return n; }, NO_LOG: ['GET /api/admin/autopilot'] };
};
