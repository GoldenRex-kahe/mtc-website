// Minecraft <-> Discord, like DiscordSRV, through the MTC plugin:
//  - Minecraft chat goes to a Discord channel, posted as the player (their name and head) through a webhook
//  - Discord messages in that channel go to the Minecraft chat
//  - server online / stopped / went offline, players joining, leaving and dying
// and the players' inventory snapshots (saved by the plugin on death, on leaving and every few minutes),
// which an admin can put back from the website after a death caused by a server or admin problem.
const fs = require('fs'), path = require('path');

module.exports = function install(x) {
  const { on, D, store, cfg, err, readBody, needAdmin, discord, pluginAuth, addCommand, pluginSeen, hooks, logErr, gatewayState } = x;
  const P = () => (D().settings.plugin = D().settings.plugin || {});
  const BR = () => (P().bridge = P().bridge || {});
  const GREEN = 0x4c9a2a, RED = 0xa63a2b, GREY = 0x555555, GOLD = 0xF7931E;
  const clean = s => String(s || '').replace(/§./g, '').replace(/[\u0000-\u001f]/g, ' ').trim();
  // the player's head from the website (their profile skin, Java or Bedrock skin, else their website picture)
  const head = (name, uuid) => `${cfg.publicUrl}/api/head/${encodeURIComponent(name || 'Steve')}.png${uuid ? '?u=' + encodeURIComponent(uuid) : ''}`;
  const SERVER_NAME = 'MTC Minecraft', LOGO = () => cfg.publicUrl + '/assets/favicon-192.png';

  // ------------------------------------------------------------------ Minecraft -> Discord
  const out = []; let pumping = false;
  async function post(payload, asName, avatar) {
    const b = BR(); if (!b.channel) return;
    const body = { ...payload, allowed_mentions: { parse: [] } };   // nobody gets pinged from the Minecraft chat (@everyone stays plain text)
    if (b.webhook) {
      try { await discord.webhook(b.webhook.id, b.webhook.token, { ...body, username: (asName || SERVER_NAME).slice(0, 80), avatar_url: avatar || LOGO() }); return; }
      catch (e) { if (e.status === 404 || e.status === 401) { delete b.webhook; b.webhookError = 'The webhook was deleted in Discord; using bot messages. Save the bridge again to make a new one.'; store.save(); } else throw e; }
    }
    if (asName && body.content) body.content = `**${asName.replace(/[*_~`|]/g, '')}** » ${body.content}`;   // without a webhook: the bot posts it
    await discord.send(b.channel, body);
  }
  function enqueue(payload, asName, avatar) { out.push([payload, asName, avatar]); if (out.length > 300) out.splice(0, out.length - 300); pump(); }
  async function pump() {
    if (pumping) return; pumping = true;
    try {
      while (out.length) {
        const j = out[0];
        try { await post(...j); out.shift(); }
        catch (e) { if (e.status === 429) { await new Promise(r => setTimeout(r, 2000)); continue; } out.shift(); logErr('chat bridge', e); }
        await new Promise(r => setTimeout(r, 250));   // stay under Discord's webhook rate limit
      }
    } finally { pumping = false; }
  }
  const serverLine = (text, color, extra = {}) => enqueue({ embeds: [{ description: text, color, ...extra }] });
  const playerLine = (text, color, p, uuid) => enqueue({ embeds: [{ author: { name: text.slice(0, 250), icon_url: head(p, uuid) }, color }] });

  // ------------------------------------------------------------------ Discord -> Minecraft
  const inbox = []; let seq = Date.now() * 1000;
  function onMessage(d) {
    const b = BR();
    if (!b.enabled || !b.toMc || d.channel_id !== b.channel || !d.author || d.author.bot || d.webhook_id) return;
    let text = String(d.content || '');
    const files = (d.attachments || []).length, stickers = (d.sticker_items || []).length;
    if (!text && !files && !stickers) { if (!b.noContent) { b.noContent = true; store.save(); } return; }   // Message Content Intent is off
    if (b.noContent) { b.noContent = false; store.save(); }
    for (const m of d.mentions || []) text = text.split(`<@${m.id}>`).join('@' + (m.global_name || m.username)).split(`<@!${m.id}>`).join('@' + (m.global_name || m.username));
    text = text.replace(/<#(\d+)>/g, '#channel').replace(/<@&(\d+)>/g, '@role').replace(/<a?:(\w+):\d+>/g, ':$1:').replace(/\s+/g, ' ').trim();
    const name = (d.member && d.member.nick) || d.author.global_name || d.author.username;
    inbox.push({ seq: ++seq, name: clean(name).slice(0, 32), text: clean(text).slice(0, 256), files: files + stickers, reply: !!d.referenced_message });
    if (inbox.length > 100) inbox.splice(0, inbox.length - 100);
  }

  // ------------------------------------------------------------------ inventory snapshots (list kept in its own file, not in the main data)
  const INV_FILE = path.join(cfg.DATA, 'inventories.json');
  let inv = null;
  const invData = () => { if (!inv) { try { inv = JSON.parse(fs.readFileSync(INV_FILE, 'utf8')); } catch { inv = {}; } } return inv; };
  let invTimer = null;
  const saveInv = () => { clearTimeout(invTimer); invTimer = setTimeout(() => { try { fs.writeFileSync(INV_FILE + '.tmp', JSON.stringify(invData())); fs.renameSync(INV_FILE + '.tmp', INV_FILE); } catch (e) { logErr('inventories', e); } }, 2000); };
  // the full inventory of a death (armor, holding, every item with enchantments / durability / shulker contents)
  const detailOf = e => { const x = e && e.detail; if (!x || typeof x !== 'object') return null;
    const arr = v => (Array.isArray(v) ? v : []).slice(0, 60).map(s => clean(s).slice(0, 300)).filter(Boolean);
    return { armor: arr(x.armor).slice(0, 4), main: clean(x.main).slice(0, 300), off: clean(x.off).slice(0, 300), items: arr(x.items) }; };
  // everything the plugin told about a death (for the admin page): cause, killer, where, and the server health then
  function deathOf(e) {
    const num = k => (e[k] === undefined || e[k] === null || e[k] === '' || isNaN(+e[k]) ? undefined : +e[k]);
    const txt = (k, n = 60) => (e[k] ? clean(e[k]).slice(0, n) : undefined);
    const d = { cause: txt('cause', 40), killer: txt('killer'), killerType: txt('killerType', 40), weapon: txt('weapon', 120), dim: txt('dim', 20), biome: txt('biome', 40),
      keepInv: e.keepInv === undefined ? undefined : !!e.keepInv, droppedXp: num('droppedXp'), online: num('online'),
      tps1: num('tps1'), tps5: num('tps5'), tps15: num('tps15'), mspt: num('mspt'), ping: num('ping'), memUsed: num('memUsed'), memMax: num('memMax'), chunks: num('chunks') };
    for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k];
    const l = lagOf(e); if (l.any) d.lag = l.bad ? 'bad' : l.warn ? 'some' : 'none';
    return d;
  }
  function noteSnapshot(e) {
    const uuid = String(e.uuid || '').toLowerCase(); if (!/^[0-9a-f-]{32,36}$/.test(uuid)) return;
    const all = invData(), p = all[uuid] = all[uuid] || { name: '', snaps: [] };
    p.name = clean(e.p).slice(0, 32) || p.name; p.at = new Date().toISOString();
    if (p.snaps.some(s => s.id === e.id)) return;
    p.snaps.unshift({ id: String(e.id).slice(0, 60), reason: String(e.reason || '').slice(0, 20), at: new Date(+e.at || Date.now()).toISOString(), items: +e.items || 0,
      summary: clean(e.summary).slice(0, 300), loc: clean(e.loc).slice(0, 80), msg: clean(e.msg).slice(0, 200), xp: +e.xp || 0 ,
      ...(e.reason === 'death' ? { death: deathOf(e) } : {}), ...(detailOf(e) ? { detail: detailOf(e) } : {}) });
    p.snaps = p.snaps.slice(0, 25);
    if (e.reason === 'death') deathLog(e, p.name);
    const names = Object.keys(all); if (names.length > 500) { names.sort((a, b) => String(all[a].at).localeCompare(String(all[b].at))); for (const k of names.slice(0, names.length - 500)) delete all[k]; }
    saveInv();
  }

  // ------------------------------------------------------------------ death log: a separate staff channel with the full details of every death
  const DIM = { NORMAL: ['Overworld', 'minecraft:overworld'], NETHER: ['Nether', 'minecraft:the_nether'], THE_END: ['The End', 'minecraft:the_end'] };
  const words = s => String(s || '').toLowerCase().replace(/^minecraft:/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  function invFields(e) {
    const det = detailOf(e), head = e.keepInv ? 'kept (keepInventory)' : 'dropped';
    if (!det) return [{ name: `🎒 Items ${head} (${+e.items || 0})`, value: clean(e.summary).slice(0, 1000) || 'Nothing', inline: false }];
    const out = [];
    if (det.armor.length) out.push({ name: '🛡 Armor', value: det.armor.map(a => '• ' + a).join('\n').slice(0, 1024), inline: false });
    if (det.main || det.off) out.push({ name: '✋ Holding', value: [det.main && 'Main hand: ' + det.main, det.off && 'Off hand: ' + det.off].filter(Boolean).join('\n').slice(0, 1024), inline: false });
    // every item, split over a few fields (Discord allows 1024 characters each)
    let cur = '', n = 0; const parts = [];
    for (const it of det.items) { const l = '• ' + it; if ((cur + '\n' + l).length > 1000) { parts.push(cur); cur = l; } else cur = cur ? cur + '\n' + l : l; n++; }
    if (cur) parts.push(cur);
    parts.slice(0, 3).forEach((v, i) => out.push({ name: i ? '🎒 Items (more)' : `🎒 Items ${head} (${+e.items || 0} in ${det.items.length} stacks)`, value: v, inline: false }));
    if (parts.length > 3) out.push({ name: '…', value: 'More items: see the full list in Admin → MC Server → Inventories.', inline: false });
    if (!det.items.length && !det.armor.length) out.push({ name: `🎒 Items ${head}`, value: 'Nothing', inline: false });
    return out;
  }
  // server health when they died: low TPS / high MSPT / high ping means the death may be the server's fault
  function lagOf(e) {
    const n = v => (v === undefined || v === null || v === '' ? null : +v);
    const tps = n(e.tps1), mspt = n(e.mspt), ping = n(e.ping);
    const bad = (tps !== null && tps < 15) || (mspt !== null && mspt > 60) || (ping !== null && ping > 400);
    const warn = !bad && ((tps !== null && tps < 18.5) || (mspt !== null && mspt > 45) || (ping !== null && ping > 200));
    return { tps, mspt, ping, bad, warn, any: tps !== null || mspt !== null || ping !== null };
  }
  function lagField(e) {
    const l = lagOf(e); if (!l.any) return null;
    const dot = (v, good, ok) => (v === null ? '' : good(v) ? '🟢' : ok(v) ? '🟡' : '🔴');
    const lines = [
      l.tps !== null && `${dot(l.tps, v => v >= 18.5, v => v >= 15)} **TPS** ${l.tps}${e.tps5 !== undefined ? ` · 5m ${e.tps5} · 15m ${e.tps15}` : ''}`,
      l.mspt !== null && `${dot(l.mspt, v => v <= 45, v => v <= 60)} **MSPT** ${l.mspt} ms`,
      l.ping !== null && `${dot(l.ping, v => v <= 200, v => v <= 400)} **Ping** ${l.ping} ms`,
      e.memMax ? `💾 RAM ${e.memUsed}/${e.memMax} MB${e.chunks ? ` · ${e.chunks} chunks loaded` : ''}` : '',
      l.bad ? '⚠️ **Server or connection was lagging: this death may be lag.**' : l.warn ? 'Some lag at the time.' : 'No lag at the time.',
    ].filter(Boolean);
    return { name: '🖥 Server health', value: lines.join('\n').slice(0, 1024), inline: false };
  }
  function deathLog(e, name) {
    const ch = BR().deathChannel; if (!ch) return;
    const [x, y, z] = String(e.loc || '').split(' ').slice(1), world = String(e.loc || '').split(' ')[0] || '';
    const dim = DIM[e.dim] || [words(e.dim) || world, 'minecraft:overworld'];
    const killer = e.killer ? `**${clean(e.killer)}**${e.killerType && e.killerType !== 'PLAYER' && words(e.killerType) !== clean(e.killer) ? ` (${words(e.killerType)})` : e.killerType === 'PLAYER' ? ' (player)' : ''}${e.weapon ? ` with **${clean(e.weapon)}**` : ''}` : '';
    const at = Math.round((+e.at || Date.now()) / 1000);
    const fields = [
      { name: '📍 Where', value: x !== undefined ? `\`${x} ${y} ${z}\` in **${dim[0]}**${e.biome ? ' · ' + words(e.biome) : ''}${world ? ` · world \`${clean(world)}\`` : ''}` : 'Unknown', inline: false },
      killer ? { name: '⚔️ Killed by', value: killer, inline: true } : null,
      e.cause ? { name: '💥 Cause', value: words(e.cause), inline: true } : null,
      { name: '🕒 When', value: `<t:${at}:F> (<t:${at}:R>)`, inline: true },
      ...invFields(e),
      { name: '✨ XP', value: `Level ${+e.xp || 0}${e.droppedXp ? ` · ${e.droppedXp} XP dropped` : ''}`, inline: true },
      e.online ? { name: '👥 Online', value: String(e.online), inline: true } : null,
      lagField(e),
      x !== undefined ? { name: '🧭 Teleport there', value: `\`/execute in ${dim[1]} run tp @s ${x} ${y} ${z}\``, inline: false } : null,
    ].filter(Boolean);
    const lag = lagOf(e);
    const embed = { author: { name: `☠ ${clean(name)} died${lag.bad ? ' · ⚠️ possible lag death' : ''}`, icon_url: head(name, e.uuid) }, description: clean(e.msg) ? `*${clean(e.msg)}*` : '', color: 0x8b1a1a, fields,
      thumbnail: { url: head(name, e.uuid) }, footer: { text: `Snapshot ${String(e.id).slice(0, 40)} · Give the items back in Admin → MC Server → Player inventories` }, timestamp: new Date(at * 1000).toISOString() };
    discord.send(ch, { embeds: [embed], allowed_mentions: { parse: [] },
      components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Give items back', emoji: { name: '🎒' }, url: cfg.publicUrl + '/admin#server' }] }] })
      .catch(x2 => logErr('death log', x2));
  }

  // ------------------------------------------------------------------ the plugin: events up, Discord messages down (every second while the bridge is on)
  on('POST', '/api/plugin/events', async req => {
    pluginAuth(req);
    const body = await readBody(req, 256 * 1024), b = BR();
    for (const e of Array.isArray(body.events) ? body.events.slice(0, 200) : []) {
      if (!e || typeof e !== 'object') continue;
      if (e.t === 'inv') { noteSnapshot(e); continue; }
      if (e.t === 'denied') { try { hooks.denied(e); } catch {} continue; }
      if (!b.enabled || !b.channel) continue;
      const p = clean(e.p).slice(0, 32);
      if (e.t === 'chat') { const m = clean(e.m).slice(0, 1900); if (m) enqueue({ content: m }, p, head(p, e.uuid)); }
      else if (e.t === 'join' && b.joinLeave) playerLine(`${p} joined the server`, GREEN, p, e.uuid);
      else if (e.t === 'leave' && b.joinLeave) playerLine(`${p} left the server`, RED, p, e.uuid);
      else if (e.t === 'death' && b.deaths) playerLine('☠ ' + (clean(e.m) || p + ' died'), GREY, p, e.uuid);
      else if (e.t === 'advancement' && b.deaths) playerLine(`🏆 ${p} made the advancement [${clean(e.m)}]`, GOLD, p, e.uuid);
      else if (e.t === 'start') { P().bridgeDown = null; if (b.startStop) serverLine(`🟢 **The Minecraft server is online**${e.m ? ' · ' + clean(e.m) : ''}`, GREEN); }
      else if (e.t === 'stop') { P().bridgeDown = 'stopped'; if (b.startStop) serverLine('🔴 **The Minecraft server stopped**', RED); }
    }
    store.save();
    const after = +body.after || 0;
    return { ok: true, seq, discord: after > 0 && b.enabled && b.toMc ? inbox.filter(m => m.seq > after) : [] };
  });
  // the website noticed the plugin stopped checking in without a clean stop: a crash or the machine went down
  hooks.offline = () => {
    const b = BR();
    if (b.enabled && b.channel && b.startStop && P().bridgeDown !== 'stopped') serverLine('🔴 **The Minecraft server went offline** (it did not stop normally)', RED);
    P().bridgeDown = P().bridgeDown || 'offline';
  };
  // what the plugin needs to know (sent with every state answer)
  hooks.extra = () => { const b = BR(); return { bridge: { enabled: !!(b.enabled && b.channel), toMc: !!b.toMc, deaths: !!b.deaths } }; };

  // ------------------------------------------------------------------ admin
  const view = () => { const b = BR(); return { deathChannel: b.deathChannel || '', enabled: !!b.enabled, channel: b.channel || '', toMc: !!b.toMc, joinLeave: !!b.joinLeave, deaths: !!b.deaths, startStop: !!b.startStop,
    webhook: !!b.webhook, webhookError: b.webhookError || '', noContent: !!b.noContent || !(gatewayState() || {}).contentIntent && !!(gatewayState() || {}).online }; };
  on('GET', '/api/admin/bridge', async req => { needAdmin(req); return view(); });
  on('PUT', '/api/admin/bridge', async req => {
    needAdmin(req); const body = await readBody(req), b = BR();
    const ch = String(body.channel || '');
    if (ch && ch !== b.channel) {
      if (!(await discord.channels()).some(c => c.id === ch)) throw err(400, 'That channel is not in the server.');
      delete b.webhook;
    }
    const dch = String(body.deathChannel || '');
    if (dch && dch !== b.deathChannel && !(await discord.channels()).some(c => c.id === dch)) throw err(400, 'The death log channel is not in the server.');
    b.deathChannel = dch;
    Object.assign(b, { enabled: !!body.enabled && !!ch, channel: ch, toMc: !!body.toMc, joinLeave: !!body.joinLeave, deaths: !!body.deaths, startStop: !!body.startStop });
    if (b.channel && !b.webhook) {
      try { const h = await discord.createWebhook(b.channel, SERVER_NAME); b.webhook = { id: h.id, token: h.token }; b.webhookError = ''; }
      catch (e) { b.webhookError = 'Could not make a webhook (the bot needs the Manage Webhooks permission in that channel), so chat is posted by the bot instead of as each player. ' + e.message; }
    }
    store.save(); return view();
  });
  on('POST', '/api/admin/bridge/test', async req => {
    needAdmin(req); const b = BR(); if (!b.channel) throw err(400, 'Pick a channel and save first.');
    await post({ embeds: [{ description: '✅ The Minecraft chat bridge works. Chat from the server shows up here.', color: GREEN }] });
    return { ok: true };
  });
  on('GET', '/api/admin/inventories', async (req, res, p, url) => {
    needAdmin(req); const q = String(url.searchParams.get('q') || '').toLowerCase().trim(), all = invData();
    const list = Object.entries(all).map(([uuid, v]) => ({ uuid, name: v.name, at: v.at, snaps: v.snaps }))
      .filter(v => !q || v.name.toLowerCase().includes(q) || v.uuid.startsWith(q)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, q ? 30 : 12);
    return { players: list, total: Object.keys(all).length };
  });
  on('POST', '/api/admin/inventories/restore', async req => {
    const u = needAdmin(req); const b = await readBody(req);
    const uuid = String(b.uuid || '').toLowerCase(), pl = invData()[uuid], s = pl && pl.snaps.find(x => x.id === b.id);
    if (!s) throw err(404, 'That snapshot is not in the list.');
    const seen = pluginSeen();
    if (!(seen && Date.now() - new Date(seen.at) < 90e3)) throw err(409, 'The Minecraft server is not connected.');
    if (!/^1\.([4-9]|\d\d)/.test(String(seen.v || ''))) throw err(409, `The server has plugin ${seen.v || '?'}; inventory restore needs 1.4.0 or newer.`);
    const c = addCommand({ type: 'invrestore', uuid, snap: s.id, name: `${pl.name}'s inventory from ${new Date(s.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, by: String((u && (u.name || u.un)) || 'admin').replace(/§/g, '').slice(0, 40) });
    return { ok: true, command: c };
  });
  function clearInventories() { const n = Object.keys(invData()).length; inv = {}; try { fs.writeFileSync(INV_FILE, '{}'); } catch {} return n; }
  return { onMessage, clearInventories, NO_LOG: ['POST /api/plugin/events', 'GET /api/admin/bridge', 'GET /api/admin/inventories'] };
};
