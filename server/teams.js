// Teams for events where players make their own teams ("Teams" with "players make their own teams", or "Both").
// A team has a captain (who made it), an optional vice-captain, a secret invite code / link, and join requests.
// Nobody gets into a team by typing its name any more: they need the code, or the captain (or vice) accepts their request.
// Admins can turn on approval of new teams per event, choose until when teams can be changed, and edit everything.
// The team name stays on each registration (r.team), so the plugin, the player list and results keep working.
const crypto = require('crypto');

module.exports = function install(x) {
  const { on, D, store, err, readBody, needUser, needAdmin, evBy, evById, playOf, alertUser, alertStaff, discord, cfg, mcOf } = x;
  const T = () => (D().teams = D().teams || []);
  const now = () => new Date().toISOString();
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f§]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

  const usesTeams = e => { const p = playOf(e); return p === 'both' || (p === 'teams' && (e.teamForm || 'choose') === 'choose'); };
  const size = e => Math.max(2, e.teamSize || 2);
  const active = r => r.status === 'pending' || r.status === 'approved';
  const regsOf = e => D().registrations.filter(r => r.eventId === e.id && active(r));
  const membersOf = t => D().registrations.filter(r => r.eventId === t.eventId && r.teamId === t.id && active(r));
  const teamsOfEvent = e => T().filter(t => t.eventId === e.id);
  const teamById = id => T().find(t => t.id === id);
  const regOf = (e, uid) => D().registrations.find(r => r.eventId === e.id && r.userId === uid && active(r));
  const nameOf = r => (r && (mcOf(r.userId, r.username).mc || r.mc || r.name || r.username)) || '?';
  // team changes close this long before the start (admin picks it per event; 0 = at the start)
  const editUntil = e => e.start ? new Date(new Date(e.start).getTime() - (+e.teamEditHours || 0) * 3600e3).toISOString() : null;
  const editOpen = e => ['open', 'soon'].includes(e.status) && (!e.start || Date.now() < new Date(editUntil(e)).getTime());
  const evLink = e => ({ label: 'Event page', url: cfg.publicUrl + '/event.html?slug=' + encodeURIComponent(e.slug), emoji: '🔗' });

  // ---- names: unique per event, not too similar to another, no bad words
  const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's' };
  const keyOf = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[0134578@$]/g, c => LEET[c] || c).replace(/[^a-z0-9஀-௿]/g, '').replace(/(.)\1{2,}/g, '$1$1');
  const BAD = ['fuck', 'fuk', 'fck', 'phuck', 'fvck', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy', 'cunt', 'nigg', 'fag', 'slut', 'whore', 'rape', 'porn', 'sex', 'nazi', 'hitler',
    'otha', 'oombu', 'punda', 'thevdiya', 'thevidiya', 'sunni', 'koothi', 'baadu', 'loosu', 'madarchod', 'bhenchod', 'chutiya', 'gandu', 'randi'];
  function checkName(e, name, exceptId) {
    const n = str(name, 24);
    if (n.length < 2) throw err(400, 'Give the team a name (2 to 24 letters).');
    const k = keyOf(n); if (!k) throw err(400, 'Use some letters or numbers in the team name.');
    if (BAD.some(b => k.includes(b))) throw err(400, 'Pick another team name.');
    const same = teamsOfEvent(e).find(t => t.id !== exceptId && t.status !== 'rejected' && keyOf(t.name) === k);
    if (same) throw err(409, `That name is taken (or too close to "${same.name}"). Pick another one, or ask that team for their invite code.`);
    return n;
  }
  const newCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 6; i++) s += A[crypto.randomInt(A.length)]; return s.slice(0, 3) + '-' + s.slice(3); };
  const codeKey = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  function setTeam(r, t) { r.teamId = t ? t.id : ''; r.team = t ? t.name : ''; r.updatedAt = now(); }
  function makeTeam(e, name, captainId, by) {
    const t = { id: store.id(), eventId: e.id, name, captain: captainId || '', vice: '', code: newCode(), locked: false,
      status: e.teamApproval && !by ? 'pending' : 'approved', requests: [], createdAt: now(), ...(by === 'admin' ? { byAdmin: true } : {}) };
    T().push(t);
    if (t.status === 'pending') alertStaff('registration', { title: `👥 New team to approve: ${name}`, text: `A team was made for **${e.title}** and waits for an admin.`, tab: 'regs' });
    return t;
  }
  // older registrations only had a team name: give them a real team (the first one to register is the captain)
  function syncLegacy(e) {
    if (!usesTeams(e)) return;
    let changed = false;
    for (const r of regsOf(e).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
      const t = r.teamId && teamById(r.teamId);
      if (t && t.eventId === e.id && t.status !== 'rejected') { if (r.team !== t.name) { r.team = t.name; changed = true; } continue; }
      const name = str(r.team, 24);
      if (!name) { if (r.teamId) { r.teamId = ''; changed = true; } continue; }
      let found = teamsOfEvent(e).find(x => x.status !== 'rejected' && keyOf(x.name) === keyOf(name));
      if (!found) { found = makeTeam(e, name, r.userId, 'legacy'); found.status = 'approved'; }
      setTeam(r, found); changed = true;
    }
    // a team with nobody left goes away; a captain who left hands over to the vice, else the oldest member
    for (const t of teamsOfEvent(e)) {
      const m = membersOf(t);
      if (!m.length) { if (!t.byAdmin) { T().splice(T().indexOf(t), 1); changed = true; } else if (t.captain || t.vice) { t.captain = ''; t.vice = ''; changed = true; } continue; }   // a team an admin made stays, even empty
      if (!m.some(r => r.userId === t.captain)) { const nv = m.find(r => r.userId === t.vice) || m.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0]; t.captain = nv.userId; if (t.vice === t.captain) t.vice = ''; changed = true; }
      if (t.vice && !m.some(r => r.userId === t.vice)) { t.vice = ''; changed = true; }
    }
    if (changed) store.save();
  }
  // the plugin only uses teams that are approved
  const teamOk = r => { if (!r.teamId) return true; const t = teamById(r.teamId); return !t || t.status === 'approved'; };

  // ---- what a player sees
  function pubTeam(e, t, uid, adm) {
    const m = membersOf(t), lead = uid && (t.captain === uid || t.vice === uid);
    return { id: t.id, name: t.name, status: t.status, locked: !!t.locked, size: size(e), count: m.length, full: m.length >= size(e),
      members: m.map(r => ({ userId: r.userId, name: nameOf(r), role: r.userId === t.captain ? 'captain' : r.userId === t.vice ? 'vice' : 'member', confirmed: r.status === 'approved' }))
        .sort((a, b) => ({ captain: 0, vice: 1, member: 2 })[a.role] - ({ captain: 0, vice: 1, member: 2 })[b.role]),
      ...(lead || adm ? { code: t.code, requests: (t.requests || []).map(q => ({ userId: q.userId, name: q.name, at: q.at })) } : {}),
      requested: !!(uid && (t.requests || []).some(q => q.userId === uid)) };
  }
  function teamsView(e, u) {
    syncLegacy(e);
    const uid = u && u.uid, me = uid && regOf(e, uid), mine = me && me.teamId && teamById(me.teamId);
    return { uses: usesTeams(e), size: size(e), editOpen: editOpen(e), editUntil: editUntil(e), approval: !!e.teamApproval, requests: e.teamRequests !== false, play: playOf(e),
      teams: teamsOfEvent(e).filter(t => t.status === 'approved' || (mine && t.id === mine.id)).map(t => pubTeam(e, t, uid, false)),
      mine: me ? { registered: true, teamId: mine ? mine.id : '', role: mine ? (mine.captain === uid ? 'captain' : mine.vice === uid ? 'vice' : 'member') : '',
        requestTo: (teamsOfEvent(e).find(t => (t.requests || []).some(q => q.userId === uid)) || {}).id || '' } : null };
  }

  // ---- join requests: a DM to the captain and the vice with Accept / Decline buttons
  function askLeaders(e, t, r) {
    for (const lead of [t.captain, t.vice].filter(Boolean)) {
      if (!/^\d{15,}$/.test(lead) || !discord.ready()) continue;
      discord.dmSend(lead, { embeds: [{ title: `🙋 ${nameOf(r)} wants to join ${t.name}`, description: `For **${e.title}**. Your team has ${membersOf(t).length} of ${size(e)} players.`, color: 0xF7931E }],
        components: [{ type: 1, components: [
          { type: 2, style: 3, label: 'Accept', emoji: { name: '✅' }, custom_id: `team:a:${t.id}:${r.userId}` },
          { type: 2, style: 4, label: 'Decline', emoji: { name: '✖️' }, custom_id: `team:d:${t.id}:${r.userId}` },
          { type: 2, style: 5, label: 'Team page', url: cfg.publicUrl + '/event.html?slug=' + encodeURIComponent(e.slug) + '#team' }] }], allowed_mentions: { parse: [] } }).catch(() => {});
    }
  }
  function decide(e, t, userId, yes, byAdmin) {
    const q = (t.requests || []).find(x => x.userId === userId); if (!q) throw err(404, 'That request is not there any more.');
    const r = regOf(e, userId);
    t.requests = t.requests.filter(x => x.userId !== userId);
    if (!yes) { store.save(); alertUser(userId, 'registration', { title: `Team request not accepted: ${t.name}`, color: 'no', text: `**${t.name}** did not accept your request for **${e.title}**. You can ask another team, make your own, or play solo.`, buttons: [evLink(e)] }); return `Declined ${q.name}.`; }
    if (!r) { store.save(); throw err(409, `${q.name} is not registered any more.`); }
    if (r.teamId) { store.save(); throw err(409, `${q.name} is already in a team.`); }
    if (!byAdmin && membersOf(t).length >= size(e)) throw err(409, 'Your team is full.');
    setTeam(r, t); for (const o of teamsOfEvent(e)) o.requests = (o.requests || []).filter(x => x.userId !== userId);
    store.save();
    alertUser(userId, 'registration', { title: `✅ You're in team ${t.name}`, color: 'ok', text: `Your request was accepted. You play in **${t.name}** in **${e.title}**.`, buttons: [evLink(e)] });
    return `${q.name} is in ${t.name} now.`;
  }
  async function onButton(it) {
    const [, act, tid, uid] = String(it.data.custom_id).split(':'), who = (it.user || (it.member && it.member.user) || {}).id;
    const reply = (text) => fetch(`https://discord.com/api/v10/interactions/${it.id}/${it.token}/callback`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 7, data: { content: text, components: [], allowed_mentions: { parse: [] } } }) }).catch(() => {});
    const t = teamById(tid), e = t && evById(t.eventId);
    if (!t || !e) return reply('That team is gone.');
    if (who !== t.captain && who !== t.vice) return reply('Only the captain or vice-captain can answer this.');
    if (!editOpen(e)) return reply('Team changes are closed for this event.');
    try { return reply((act === 'a' ? '✅ ' : '✖️ ') + decide(e, t, uid, act === 'a')); } catch (x) { return reply('⚠️ ' + x.message); }
  }

  // ---- registering: play solo, make a team, join with a code, or ask a team
  function onRegister(e, r, u, b) {
    if (!usesTeams(e)) return '';
    syncLegacy(e);
    let mode = b.teamMode;
    if (!mode) mode = b.code ? 'code' : b.team ? 'create' : 'solo';   // an old page
    if (mode === 'solo') { if (playOf(e) === 'teams' && !b.allowNoTeam) return ''; return ''; }
    if (!editOpen(e)) throw err(400, 'Team changes are closed for this event. Register solo, an admin can put you in a team.');
    if (mode === 'create') { const t = makeTeam(e, checkName(e, b.teamName || b.team), u.uid); setTeam(r, t); return t.status === 'pending' ? 'team-pending' : 'team-made'; }
    if (mode === 'code') {
      const t = teamsOfEvent(e).find(x => x.status !== 'rejected' && codeKey(x.code) === codeKey(b.code));
      if (!t) throw err(404, 'No team has that invite code. Check it with your captain.');
      if (t.locked) throw err(409, `${t.name} is locked by its captain.`);
      if (membersOf(t).length >= size(e)) throw err(409, `${t.name} is full (${size(e)} players).`);
      setTeam(r, t); alertUser(t.captain, 'registration', { title: `👥 ${u.name} joined ${t.name}`, text: `**${u.name}** joined your team for **${e.title}** with the invite code.`, buttons: [evLink(e)] });
      return 'joined';
    }
    if (mode === 'request') {
      if (e.teamRequests === false) throw err(400, 'This event does not take join requests: ask a captain for their invite code.');
      const t = teamById(b.teamId); if (!t || t.eventId !== e.id || t.status !== 'approved') throw err(404, 'Pick a team.');
      if (t.locked || membersOf(t).length >= size(e)) throw err(409, `${t.name} is not taking players.`);
      r.teamId = ''; r.team = '';
      t.requests = (t.requests || []).filter(q => q.userId !== u.uid).concat({ userId: u.uid, name: nameOf(r), at: now() });
      setTimeout(() => askLeaders(e, t, r), 0);
      return 'requested';
    }
    return '';
  }
  // withdrawing or being removed: hand the captaincy over, drop empty teams and old requests
  function onLeave(e) { for (const t of teamsOfEvent(e)) t.requests = (t.requests || []).filter(q => regOf(e, q.userId)); syncLegacy(e); }

  on('GET', '/api/events/:slug/teams', async (req, res, p) => {
    const e = evBy(p.slug); if (!e || e.status === 'draft') throw err(404, 'Event not found.');
    let u = null; try { u = needUser(req); } catch {}
    return teamsView(e, u);
  });
  // the team buttons on the event page
  on('POST', '/api/events/:slug/team', async (req, res, p) => {
    const u = needUser(req), e = evBy(p.slug); if (!e || e.status === 'draft') throw err(404, 'Event not found.');
    if (!usesTeams(e)) throw err(400, 'Teams are made by the admins for this event.');
    syncLegacy(e);
    const b = await readBody(req), me = regOf(e, u.uid); if (!me) throw err(400, 'Register for the event first.');
    const t = me.teamId && teamById(me.teamId), lead = t && (t.captain === u.uid || t.vice === u.uid), cap = t && t.captain === u.uid;
    const target = b.userId && D().registrations.find(r => r.eventId === e.id && r.userId === String(b.userId) && active(r));
    const open = editOpen(e) || u.adm;
    let msg = 'Done.';
    switch (b.action) {
      case 'cancel': for (const o of teamsOfEvent(e)) o.requests = (o.requests || []).filter(q => q.userId !== u.uid); msg = 'Request cancelled.'; break;
      case 'create': case 'join': case 'request': {
        if (t) throw err(409, 'Leave your team first.');
        if (!open) throw err(400, 'Team changes are closed for this event.');
        const res2 = onRegister(e, me, u, { teamMode: b.action === 'join' ? 'code' : b.action, teamName: b.name, code: b.code, teamId: b.teamId });
        msg = { 'team-made': 'Team made. Share the invite code with your teammates.', 'team-pending': 'Team made. An admin will approve it soon.', joined: 'You joined the team.', requested: 'Request sent to the captain.' }[res2] || 'Done.';
        break;
      }
      case 'leave': if (!t) throw err(400, 'You are not in a team.'); if (!open) throw err(400, 'Team changes are closed for this event.'); setTeam(me, null); msg = 'You left the team.'; break;
      default: {
        if (!t) throw err(400, 'You are not in a team.');
        if (!lead) throw err(403, 'Only the captain or vice-captain can do that.');
        if (!open) throw err(400, `Team changes closed${editUntil(e) ? ' on ' + new Date(editUntil(e)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}.`);
        if (b.action === 'rename') { t.name = checkName(e, b.name, t.id); membersOf(t).forEach(r => { r.team = t.name; }); msg = 'Team renamed.'; }
        else if (b.action === 'code') { t.code = newCode(); msg = 'New invite code made. The old one stops working.'; }
        else if (b.action === 'lock') { t.locked = true; msg = 'Team locked: nobody can join with the code.'; }
        else if (b.action === 'unlock') { t.locked = false; msg = 'Team unlocked.'; }
        else if (b.action === 'accept' || b.action === 'decline') msg = decide(e, t, String(b.userId), b.action === 'accept');
        else if (b.action === 'kick') {
          if (!target || target.teamId !== t.id) throw err(404, 'That player is not in your team.');
          if (target.userId === t.captain || (target.userId === t.vice && !cap)) throw err(403, 'You cannot remove them.');
          setTeam(target, null); alertUser(target.userId, 'registration', { title: `You were removed from ${t.name}`, color: 'no', text: `The captain removed you from **${t.name}** in **${e.title}**. You are still registered: join or make another team, or play solo.`, buttons: [evLink(e)] });
          msg = 'Removed from the team.';
        } else if (b.action === 'vice') {
          if (!cap) throw err(403, 'Only the captain picks the vice-captain.');
          if (b.userId && (!target || target.teamId !== t.id || target.userId === t.captain)) throw err(404, 'Pick a player in your team.');
          t.vice = b.userId ? target.userId : ''; msg = t.vice ? `${nameOf(target)} is the vice-captain now.` : 'No vice-captain now.';
          if (t.vice) alertUser(t.vice, 'registration', { title: `⭐ You are vice-captain of ${t.name}`, text: `You can accept players, remove members, rename and lock the team for **${e.title}**.`, buttons: [evLink(e)] });
        } else if (b.action === 'captain') {
          if (!cap) throw err(403, 'Only the captain can hand over the captaincy.');
          if (!target || target.teamId !== t.id || target.userId === t.captain) throw err(404, 'Pick a player in your team.');
          if (t.vice === target.userId) t.vice = u.uid; t.captain = target.userId; msg = `${nameOf(target)} is the captain now.`;
          alertUser(t.captain, 'registration', { title: `👑 You are captain of ${t.name}`, text: `The captaincy of **${t.name}** in **${e.title}** was handed to you.`, buttons: [evLink(e)] });
        } else if (b.action === 'disband') {
          if (!cap) throw err(403, 'Only the captain can break up the team.');
          for (const r of membersOf(t)) { setTeam(r, null); if (r.userId !== u.uid) alertUser(r.userId, 'registration', { title: `${t.name} was broken up`, color: 'no', text: `The captain broke up **${t.name}** in **${e.title}**. You are still registered.`, buttons: [evLink(e)] }); }
          msg = 'Team broken up.';
        } else throw err(400, 'Unknown action.');
      }
    }
    syncLegacy(e); store.save();
    return { ok: true, msg, ...teamsView(e, u) };
  });

  // ---- admin: see and change everything
  on('GET', '/api/admin/events/:id/teams', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    syncLegacy(e);
    const regs = regsOf(e);
    return { uses: usesTeams(e), size: size(e), editOpen: editOpen(e), editUntil: editUntil(e), approval: !!e.teamApproval,
      teams: teamsOfEvent(e).map(t => ({ ...pubTeam(e, t, null, true), captain: t.captain, vice: t.vice, members: membersOf(t).map(r => ({ regId: r.id, userId: r.userId, name: nameOf(r), status: r.status, role: r.userId === t.captain ? 'captain' : r.userId === t.vice ? 'vice' : 'member' })) })),
      noTeam: regs.filter(r => !r.teamId).map(r => ({ regId: r.id, userId: r.userId, name: nameOf(r), status: r.status })) };
  });
  on('POST', '/api/admin/events/:id/teams', async (req, res, p) => {
    needAdmin(req); const e = evById(p.id); if (!e) throw err(404, 'Event not found.');
    syncLegacy(e);
    const b = await readBody(req), t = b.teamId ? teamById(b.teamId) : null;
    if (b.teamId && (!t || t.eventId !== e.id)) throw err(404, 'Team not found.');
    const reg = b.regId && D().registrations.find(r => r.id === b.regId && r.eventId === e.id);
    const inTeam = uid => t && membersOf(t).find(r => r.userId === uid);
    let msg = 'Saved.';
    switch (b.action) {
      case 'create': { const nt = makeTeam(e, checkName(e, b.name), '', 'admin'); if (reg) { setTeam(reg, nt); nt.captain = reg.userId; } msg = `Team ${nt.name} made.`; break; }
      case 'rename': t.name = checkName(e, b.name, t.id); membersOf(t).forEach(r => { r.team = t.name; }); msg = 'Renamed.'; break;
      case 'approve': t.status = 'approved'; msg = 'Team approved.'; alertUser(t.captain, 'registration', { title: `✅ Team approved: ${t.name}`, color: 'ok', text: `Your team **${t.name}** for **${e.title}** was approved.`, buttons: [evLink(e)] }); break;
      case 'reject': for (const r of membersOf(t)) setTeam(r, null); t.status = 'rejected'; msg = 'Team rejected; its players have no team now.';
        alertUser(t.captain, 'registration', { title: `Team not approved: ${t.name}`, color: 'no', text: `Your team **${t.name}** for **${e.title}** was not approved${b.reason ? `.\n\n**Reason:** ${str(b.reason, 200)}` : '.'} You are still registered.`, buttons: [evLink(e)] });
        T().splice(T().indexOf(t), 1); break;
      case 'delete': for (const r of membersOf(t)) setTeam(r, null); T().splice(T().indexOf(t), 1); msg = 'Team deleted; its players have no team now.'; break;
      case 'lock': t.locked = true; break;
      case 'unlock': t.locked = false; break;
      case 'code': t.code = newCode(); msg = 'New invite code: ' + t.code; break;
      case 'captain': if (!inTeam(String(b.userId))) throw err(404, 'Pick a player in the team.'); if (t.vice === String(b.userId)) t.vice = ''; t.captain = String(b.userId); break;
      case 'vice': if (b.userId && !inTeam(String(b.userId))) throw err(404, 'Pick a player in the team.'); t.vice = b.userId && String(b.userId) !== t.captain ? String(b.userId) : ''; break;
      case 'move': {   // a player into a team (or out of every team), even if full or locked
        if (!reg) throw err(404, 'Registration not found.');
        const to = b.toTeam ? teamById(b.toTeam) : null; if (b.toTeam && (!to || to.eventId !== e.id)) throw err(404, 'Team not found.');
        setTeam(reg, to); for (const o of teamsOfEvent(e)) o.requests = (o.requests || []).filter(q => q.userId !== reg.userId);
        if (to && !to.captain) to.captain = reg.userId;
        if (to) alertUser(reg.userId, 'registration', { title: `Your team for ${e.title}`, text: `An admin put you in team **${to.name}**.`, buttons: [evLink(e)] });
        msg = to ? `Moved to ${to.name}.` : 'Removed from the team.'; break;
      }
      case 'accept': case 'decline': msg = decide(e, t, String(b.userId), b.action === 'accept', true); break;
      default: throw err(400, 'Unknown action.');
    }
    syncLegacy(e); store.save();
    return { ok: true, msg };
  });
  // the admin typed a team name on a registration: use that team, or make it (approved)
  function adminSetTeamName(e, r, name) {
    if (!usesTeams(e)) { r.team = str(name, 40); return; }
    syncLegacy(e);
    const n = str(name, 24); if (!n) { setTeam(r, null); return; }
    let t = teamsOfEvent(e).find(x => x.status !== 'rejected' && keyOf(x.name) === keyOf(n));
    if (!t) { t = makeTeam(e, n, r.userId, 'admin'); }
    setTeam(r, t); syncLegacy(e);
  }

  return { usesTeams, onRegister, onLeave, onButton, syncLegacy, teamOk, adminSetTeamName, editOpen, editUntil };
};
