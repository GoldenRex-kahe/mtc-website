// Creator leaderboard: a monthly season for MTC creators, counted automatically from YouTube.
// Points come from what they make (videos, live streams, shorts, and approved MTC showcase uploads), never from
// subscriber or view counts. A few uploads a day count at most, so spamming does not win. Every month starts fresh;
// at the start of a new month the winners of the last one are saved (hall of fame, a badge) and announced in Discord.
const fs = require('fs'), path = require('path');

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, discord, publicCreators, ytFromFeed, ytFromPage, ytVideoInfo, mcVerdict, logErr } = x;
  const FILE = path.join(cfg.DATA, 'creatorboard.json');
  let data = { items: {}, seasons: {}, lastMonth: '' };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
  let dirty = false;
  const save = () => { dirty = true; };
  setInterval(() => { if (!dirty) return; dirty = false; try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(data)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { logErr('creator board', e); } }, 30e3).unref();

  const DEF = { on: true, video: 10, stream: 8, short: 3, showcase: 15, dailyCap: 3, showcaseCap: 5, allGames: false, announce: true, channel: '' };
  const CFG = () => { const { mcOnly, ...s } = D().settings.creatorBoard || {}; void mcOnly; return { ...DEF, ...s }; };
  const IST = 'Asia/Kolkata';
  const monthOf = t => new Date(t).toLocaleDateString('en-CA', { timeZone: IST }).slice(0, 7);   // "2026-12"
  const dayOf = t => new Date(t).toLocaleDateString('en-CA', { timeZone: IST });
  const monthName = ym => new Date(ym + '-15T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const chanOf = c => (String((c.socials || {}).youtube || '').match(/\/channel\/(UC[\w-]{22})/) || [])[1] || '';

  async function creators() {
    const r = await discord.creatorMembers().catch(() => null);
    return r ? publicCreators(r.members).filter(c => chanOf(c)) : [];
  }

  // ---- watching each channel: new uploads with their date and kind
  async function scanOne(c) {
    const ch = chanOf(c); if (!ch) return 0;
    let feed = null; try { feed = await ytFromFeed(ch); } catch {}
    const streams = await ytFromPage(ch, 'streams').catch(() => []), streamIds = new Set(streams.filter(v => !v.upcoming).map(v => v.id));
    let list = feed || [];
    if (!feed) {   // the feed fails for some channels: the first page of each tab (dates are "2 days ago", shorts have none)
      const [videos, shorts] = await Promise.all([ytFromPage(ch, 'videos').catch(() => []), ytFromPage(ch, 'shorts').catch(() => [])]);
      list = [...videos, ...shorts];
    }
    const exact = new Set((feed || []).filter(v => v.published).map(v => v.id));   // the feed has real dates; the channel pages only "3 weeks ago" (Shorts: none)
    list = [...list, ...streams.filter(v => !v.upcoming && !list.some(y => y.id === v.id))];
    let added = 0;
    for (const v of list) {
      if (!/^[\w-]{11}$/.test(v.id || '') || v.upcoming) continue;
      const type = streamIds.has(v.id) || v.live ? 'stream' : v.short ? 'short' : 'video';
      const old = data.items[v.id];
      if (old) { if (old.type !== type && type === 'stream') { old.type = 'stream'; save(); } if (exact.has(v.id) && !old.dated && type !== 'stream') { old.at = new Date(v.published).toISOString(); old.dated = 1; save(); } continue; }
      data.items[v.id] = { c: c.id, type, at: v.published || new Date().toISOString(), title: String(v.title || '').slice(0, 140), mc: !!v.mc, seen: new Date().toISOString(), dated: exact.has(v.id) && type !== 'stream' ? 1 : 0 };
      added++; save();
    }
    return added;
  }
  // is it Minecraft, and when was it really uploaded? Each upload of this month and last month is looked at once on its own
  // page: YouTube's game card ("Minecraft", "Far Cry 5") decides the game, else the title, then the video's own tags (see
  // mcVerdict in app.js); the date is the stream's start time or the publish date (the channel lists only say "3 weeks
  // ago", and Shorts nothing, so an old Short seen for the first time today must not count for this month)
  const pending = () => { const now = monthOf(Date.now()), d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); const prev = monthOf(d);
    return Object.entries(data.items).filter(([, v]) => !(v.chk && v.dated) && [now, prev].includes(monthOf(v.at))); };
  async function checkOne(id, v, byId) {
    try {
      const info = await ytVideoInfo(id), c = byId.get(v.c) || {};
      v.game = String(info.game || '').slice(0, 60); v.mc = mcVerdict({ title: v.title, tags: info.tags, game: info.game, channel: c.name }); v.chk = 1;
      if (info.live && v.type === 'video') v.type = 'stream';
      if (info.published) { v.at = info.published; v.dated = 1; }
      save();
    } catch (e) { if (/ 404$/.test(e.message)) { v.chk = 1; v.dated = 1; v.mc = false; save(); } }   // deleted or private: does not count
  }
  async function checkGames(list) {   // 4 pages at a time
    const byId = new Map((list || []).map(c => [c.id, c])), todo = pending().filter(([, v]) => byId.has(v.c));
    Object.assign(progress, { phase: 'check', checked: 0, toCheck: todo.length });
    let i = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { while (i < todo.length) { const [id, v] = todo[i++]; await checkOne(id, v, byId); progress.checked++; await new Promise(r => setTimeout(r, 300)); } }));
  }
  // what the admin card shows while a check runs
  const progress = { phase: '', done: 0, total: 0, name: '', checked: 0, toCheck: 0, started: '' };
  let scanning = false, lastScan = '';
  async function scanAll() {
    if (scanning || !CFG().on) return; scanning = true;
    try {
      const list = await creators();
      Object.assign(progress, { phase: 'channels', done: 0, total: list.length, name: '', checked: 0, toCheck: 0, started: new Date().toISOString() });
      for (const c of list) { progress.name = c.name; await scanOne(c).catch(e => logErr('creator board ' + c.name, e)); progress.done++; await new Promise(r => setTimeout(r, 1500)); }
      await checkGames(list);
      lastScan = new Date().toISOString(); refreshLatest().catch(() => {});
    } finally { scanning = false; progress.phase = ''; }
    // keep the list small: nothing older than 13 months
    const cut = Date.now() - 400 * 864e5; for (const [k, v] of Object.entries(data.items)) if (new Date(v.at) < cut) delete data.items[k];
  }
  if (discord.ready() && !process.env.MTC_NO_LIVE) { setTimeout(() => scanAll().catch(() => {}), 60e3); setInterval(() => scanAll().catch(() => {}), 60 * 60e3).unref(); }

  // ---- the board of one month
  async function board(ym, list) {
    const c = CFG(), people = list || await creators(), byId = new Map(people.map(p => [p.id, p]));
    const rows = new Map(), get = id => { if (!rows.has(id)) { const p = byId.get(id) || {}; rows.set(id, { id, name: p.name || 'Creator', logo: p.logo || '', skin: p.skin || '', username: p.username || '', points: 0, videos: 0, streams: 0, shorts: 0, showcase: 0, latest: null }); } return rows.get(id); };
    const pts = { video: c.video, stream: c.stream, short: c.short };
    const perDay = new Map();   // creator|day -> uploads counted that day
    const items = Object.entries(data.items).filter(([, v]) => monthOf(v.at) === ym && byId.has(v.c) && v.dated && v.chk && (c.allGames || v.mc))
      .sort((a, b) => pts[b[1].type] - pts[a[1].type] || String(a[1].at).localeCompare(String(b[1].at)));   // the best kind first on a busy day
    for (const [id, v] of items) {
      const k = v.c + '|' + dayOf(v.at), n = perDay.get(k) || 0;
      const r = get(v.c); r[v.type + 's']++;
      if (!r.latest || v.at > r.latest.at) r.latest = { id, title: v.title, type: v.type, at: v.at };
      if (c.dailyCap && n >= c.dailyCap) continue;   // more than a few a day do not add points
      perDay.set(k, n + 1); r.points += pts[v.type] || 0;
    }
    // MTC event content: approved showcase uploads by the creator this month
    for (const m of D().media) { if (m.status !== 'approved' || !byId.has(m.userId) || monthOf(m.createdAt) !== ym) continue;
      const r = get(m.userId); if (r.showcase >= c.showcaseCap) continue; r.showcase++; r.points += c.showcase; }
    return [...rows.values()].filter(r => r.points || r.videos || r.streams || r.shorts).sort((a, b) => b.points - a.points || (b.videos + b.streams) - (a.videos + a.streams) || a.name.localeCompare(b.name))
      .map((r, i) => ({ ...r, rank: i + 1 }));
  }

  // ---- a new month: save the winners of the last one, give the badge, tell Discord
  async function rollover() {
    const cur = monthOf(Date.now());
    if (!data.lastMonth) { data.lastMonth = cur; save(); return; }
    if (data.lastMonth === cur) return;
    const last = data.lastMonth; data.lastMonth = cur; save();
    if (data.seasons[last]) return;
    const rows = await board(last); if (!rows.length) return;
    data.seasons[last] = { at: new Date().toISOString(), top: rows.slice(0, 10).map(r => ({ id: r.id, name: r.name, logo: r.logo, skin: r.skin, username: r.username, points: r.points, videos: r.videos, streams: r.streams, shorts: r.shorts, showcase: r.showcase })) };
    const wins = D().settings.creatorWins = D().settings.creatorWins || {}; wins[rows[0].id] = (wins[rows[0].id] || 0) + 1;
    D().settings.creatorChamp = { id: rows[0].id, month: last };   // the Creator of the month badge moves to the new winner
    store.save(); save();
    const c = CFG(), ch = c.channel || cfg.announceChannel;
    if (c.announce && ch && discord.ready()) {
      const medal = ['🥇', '🥈', '🥉'];
      discord.send(ch, { embeds: [{ title: `🎬 Creators of ${monthName(last)}`, color: 0xF7931E,
        description: `Thanks to every MTC creator who made something this month!\n\n${rows.slice(0, 3).map((r, i) => `${medal[i]} **${r.name}** · ${r.points} points\n${[[r.videos, 'video'], [r.streams, 'stream'], [r.shorts, 'short']].filter(x => x[0]).map(([n, w]) => n + ' ' + w + (n === 1 ? '' : 's')).concat(r.showcase ? [r.showcase + ' showcase'] : []).join(' · ')}`).join('\n\n')}\n\nA new month has started: every upload counts again from zero.`,
        footer: { text: 'Counted from Minecraft uploads · MTC Creator leaderboard' }, url: cfg.publicUrl + '/leaderboard?tab=creators' }], allowed_mentions: { parse: [] } }).catch(e => logErr('creator month announce', e));
    }
  }
  setInterval(() => rollover().catch(e => logErr('creator rollover', e)), 10 * 60e3).unref(); setTimeout(() => rollover().catch(() => {}), 20e3);

  // ---- this month's board, kept for link previews (they are built without waiting); refreshed by the page and every 10 minutes
  const latest = { name: '', rows: [], endsAt: '' };
  async function refreshLatest() { const ym = monthOf(Date.now()), rows = await board(ym); Object.assign(latest, { name: monthName(ym), rows: rows.slice(0, 10), hall: Object.entries(data.seasons).sort((a, b) => b[0].localeCompare(a[0]))[0] || null }); }
  setTimeout(() => refreshLatest().catch(() => {}), 15e3); setInterval(() => refreshLatest().catch(() => {}), 10 * 60e3).unref();
  // ---- public
  on('GET', '/api/creator-board', async (req, res, p, url) => {
    const cur = monthOf(Date.now()), q = String(url.searchParams.get('month') || ''), ym = /^\d{4}-\d\d$/.test(q) ? q : cur;
    const saved = data.seasons[ym];
    const rows = ym !== cur && saved ? saved.top.map((r, i) => ({ ...r, rank: i + 1 })) : (await board(ym)).slice(0, 100);
    if (ym === cur) Object.assign(latest, { name: monthName(ym), rows: rows.slice(0, 10) });
    const c = CFG();
    const end = new Date(new Date(cur + '-01T00:00:00+05:30').getTime()); end.setMonth(end.getMonth() + 1);
    return { month: ym, name: monthName(ym), current: ym === cur, endsAt: end.toISOString(), rows,
      points: { video: c.video, stream: c.stream, short: c.short, showcase: c.showcase, dailyCap: c.dailyCap, mcOnly: !c.allGames },
      hall: Object.entries(data.seasons).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24).map(([m, s]) => ({ month: m, name: monthName(m), winners: s.top.slice(0, 3) })),
      months: [cur, ...Object.keys(data.seasons).filter(m => m !== cur).sort().reverse()] };
  });
  // ---- admin
  on('GET', '/api/admin/creator-board', async req => { needAdmin(req); return { cfg: CFG(), items: Object.keys(data.items).length, waiting: pending().length, lastScan, scanning, progress: scanning ? progress : null }; });
  on('PUT', '/api/admin/creator-board', async req => {
    needAdmin(req); const b = await readBody(req), n = (v, lo, hi, d) => { const k = Math.round(+v); return isFinite(k) ? Math.max(lo, Math.min(hi, k)) : d; };
    D().settings.creatorBoard = { on: b.on !== false, video: n(b.video, 0, 100, 10), stream: n(b.stream, 0, 100, 8), short: n(b.short, 0, 100, 3), showcase: n(b.showcase, 0, 100, 15),
      dailyCap: n(b.dailyCap, 0, 20, 3), showcaseCap: n(b.showcaseCap, 0, 50, 5), allGames: !!b.allGames, announce: b.announce !== false, channel: /^\d{15,}$/.test(String(b.channel || '')) ? String(b.channel) : '' };
    store.save(); return { ok: true, cfg: CFG() };
  });
  // everyone with the Creator role: verified (channel on the site) or not, and how active each verified one is (their last upload)
  on('GET', '/api/admin/creators/overview', async req => {
    needAdmin(req);
    const r = await discord.creatorMembers().catch(() => ({ members: [] })), ver = publicCreators(r.members), vset = new Map(ver.map(c => [c.id, c]));
    const last = new Map(), count = new Map(), lastMc = new Map(), cut30 = Date.now() - 30 * 864e5;
    for (const [id, v] of Object.entries(data.items)) {
      if (!last.has(v.c) || v.at > last.get(v.c).at) last.set(v.c, { id, title: v.title, type: v.type, at: v.at, mc: !!v.mc });
      if (v.mc && (!lastMc.has(v.c) || v.at > lastMc.get(v.c).at)) lastMc.set(v.c, { id, title: v.title, type: v.type, at: v.at });
      if (new Date(v.at) > cut30) count.set(v.c, (count.get(v.c) || 0) + 1);
    }
    const pend = new Set((D().profiles || []).filter(p => p.status === 'pending').map(p => p.userId || p.id));
    const face = id => { const g = (discord.cachedMember && discord.cachedMember(id)) || {}; return g.avatar || ''; };
    return {
      verified: ver.map(c => ({ id: c.id, username: c.username, name: c.name, logo: c.logo, youtube: (c.socials || {}).youtube || '', mc: c.mc || '', last: last.get(c.id) || null, lastMc: lastMc.get(c.id) || null, month: count.get(c.id) || 0 })),
      unverified: r.members.filter(m => !vset.has(m.id)).map(m => ({ id: m.id, username: m.username, name: m.name, avatar: face(m.id), pending: pend.has(m.id) })).sort((a, b) => b.pending - a.pending || String(a.name).localeCompare(String(b.name))),
      lastScan, source: r.source || '' };
  });
  on('POST', '/api/admin/creator-board/scan', async req => { needAdmin(req); if (scanning) throw err(409, 'Already checking YouTube.'); scanAll().catch(() => {}); return { ok: true }; });
  return { latest: () => latest, monthName, NO_LOG: ['GET /api/creator-board'], _test: { data, board, rollover, scanOne, checkGames, scanAll, progress } };
};
