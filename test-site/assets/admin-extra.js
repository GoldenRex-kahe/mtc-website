/* Admin: community (polls, ideas, feedback, team finder), season & badges, stats, member notes,
   whitelist export, check-in and event templates. Used by admin.html. */
(function () {
  'use strict';
  const { esc, api, toast, day } = MTC;
  const $ = s => document.querySelector(s);
  const fmt = iso => iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const local = iso => { if (!iso) return ''; const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
  const dateOnly = iso => iso ? String(iso).slice(0, 10) : '';
  const face = (src, name) => src ? `<img src="${esc(src)}" alt="" loading="lazy" style="width:32px;height:32px;border:2px solid #000;flex:none">` : `<b class="badge" style="width:32px;height:32px;display:grid;place-items:center;flex:none">${esc([...(name || '?')][0])}</b>`;
  let members = null;
  const loadMembers = () => members ? Promise.resolve(members) : api('/api/admin/members').then(d => (members = d.members)).catch(() => (members = []));
  // a text box that suggests Discord members; returns the picked member (or the typed name)
  function memberField(id, label, opt = {}) {
    setTimeout(() => loadMembers().then(ms => { const dl = document.getElementById(id + '_l'); if (dl) dl.innerHTML = ms.map(m => `<option value="${esc(m.name)} (@${esc(m.username)})"></option>`).join(''); }), 0);
    return `<div${opt.full ? ' class="full"' : ''}><label for="${id}">${label}</label><input type="text" id="${id}" list="${id}_l" autocomplete="off" placeholder="Type a name or @username"><datalist id="${id}_l"></datalist></div>`;
  }
  const readMember = id => { const v = (document.getElementById(id) || {}).value || '', m = /\(@([^)]+)\)\s*$/.exec(v); const found = members && members.find(x => m ? x.username === m[1] : x.name === v.trim() || x.username === v.trim().replace(/^@/, '')); return { member: found || null, text: v.replace(/\s*\(@[^)]+\)\s*$/, '').trim() }; };
  const subTabs = (box, tabs, cur, go) => { box.innerHTML = `<div class="row" role="tablist" style="gap:6px;margin-bottom:16px">${tabs.map(([k, l, n]) => `<button type="button" class="btn ${k === cur ? '' : 'grey'} sm" data-st="${k}" aria-selected="${k === cur}">${l}${n ? ` <span class="count">${n}</span>` : ''}</button>`).join('')}</div><div id="stPane"></div>`;
    box.querySelectorAll('[data-st]').forEach(b => b.onclick = () => go(b.dataset.st)); return box.querySelector('#stPane'); };

  /* ======================================================================= COMMUNITY */
  let commTab = sessionStorage.getItem('mtcComm') || 'polls';
  async function community(pane) {
    const sug = await api('/api/admin/suggestions').catch(() => ({ suggestions: [] }));
    const fresh = sug.suggestions.filter(s => s.status === 'new' && !s.hidden).length;
    const go = k => { commTab = k; sessionStorage.setItem('mtcComm', k); community(pane); };
    const p = subTabs(pane, [['polls', '🗳️ POLLS'], ['ideas', '💡 EVENT IDEAS', fresh], ['feedback', '⭐ FEEDBACK'], ['lfg', '🤝 TEAM FINDER']], commTab, go);
    ({ polls, ideas: () => ideas(p, sug), feedback, lfg }[commTab] || polls)(p);
  }
  // turn a written announcement into a poll. Works with text copied from Discord (**bold**, ### headings, > quotes, :one:):
  // first line = question; text before the first option = description; an option starts on a line beginning with
  // "Option"/"Choice" (an emoji in front is fine), a number emoji (1️⃣) or "1." / "1)"; the lines under it are its details;
  // a line starting with 🗳️, "Vote", "Your vote" or "The final" after the options, and everything after it, is the closing text.
  // If no such lines are found, each paragraph after the description is an option (its first line is the name).
  function parsePollText(t) {
    const KEYCAP = /^(\d{1,2})\s*️?⃣/u;
    const OUTRO = /^(🗳|vote\b|your vote|the final|please vote|cast your)/i;
    const CODES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, keycap_ten: 10 };
    const plain = l => l.replace(/:(one|two|three|four|five|six|seven|eight|nine|keycap_ten):/g, (m, w) => CODES[w] + '️⃣')
      .replace(/^[>\s]+/, '').replace(/^#{1,6}\s+/, '').replace(/\*\*|__|~~|`/g, '').replace(/^\*(?!\s)|(?<!\s)\*$/g, '').trim();
    const noLead = l => l.replace(/^[^\p{L}\p{N}]+/u, '');   // "📌 Option 1" -> "Option 1"
    const optWord = l => /^(option|choice)\b/i.test(l) && !/^(options?|choices?)\s*:?$/i.test(l) && !/^options?\s+(for|to|is|are)\b/i.test(l);
    const isOpt = l => optWord(l) || optWord(noLead(l)) || KEYCAP.test(l) || /^\d{1,2}\s*[.)]\s+\S/.test(l);
    const optName = l => l.replace(/^(option|choice)\s*/i, '').replace(KEYCAP, '').replace(/^\d{1,2}\s*[.):]?\s*/, '').replace(/^[A-Za-z]\s*[.):]\s+/, '').replace(/^[—–:\-.)\s]+/, '').trim();
    const bullet = x => x.replace(/^[*•\-–]\s*/, '• ');
    const lines = String(t || '').replace(/\r/g, '').split('\n'), out = { question: '', note: [], options: [], outro: [] };
    let cur = null, inOutro = false;
    for (const raw of lines) {
      const l = plain(raw);
      if (!out.question) { if (l) out.question = l; continue; }
      if (!inOutro && l && isOpt(l)) { const n = optWord(l) || KEYCAP.test(l) || /^\d/.test(l) ? l : noLead(l); cur = { text: optName(n) || n, details: [] }; out.options.push(cur); continue; }
      if (cur && OUTRO.test(l)) inOutro = true;
      if (inOutro) { out.outro.push(l); continue; }
      if (cur) { if (l) cur.details.push(bullet(l)); } else out.note.push(l);
    }
    if (out.options.length < 2) {
      const blocks = out.note.join('\n').split(/\n\s*\n/).map(b => b.split('\n').map(x => x.trim()).filter(Boolean)).filter(b => b.length);
      if (blocks.length >= 3) {
        const last = blocks[blocks.length - 1], hasOutro = OUTRO.test(last[0]);
        out.note = blocks[0]; out.outro = hasOutro ? last : [];
        out.options = blocks.slice(1, hasOutro ? -1 : undefined).map(b => ({ text: b[0], details: b.slice(1).map(bullet) }));
      }
    }
    return { question: out.question, note: out.note.join('\n').replace(/\n{3,}/g, '\n\n').trim(), outro: out.outro.join('\n').trim(),
      options: out.options.map(o => ({ text: o.text.slice(0, 80), details: o.details.join('\n') })) };
  }
  async function polls(p) {
    const d = await api('/api/admin/polls');
    const evs = (await api('/api/events').catch(() => ({ events: [] }))).events || [];
    let editId = null;   // the poll being edited (null = making a new one)
    const optRow = (o = {}) => `<div class="popt-ed" data-oid="${esc(o.id || '')}" style="border:2px solid #000;background:#140d07;padding:10px;margin-bottom:8px">
        <div class="row" style="gap:8px"><input type="text" class="po-t" maxlength="80" placeholder="Option, e.g. Option 1 — 8 Days" value="${esc(o.text || '')}" style="flex:1"><button type="button" class="btn red sm po-x" aria-label="Remove option">✕</button></div>
        <textarea class="po-d" rows="3" maxlength="700" placeholder="Details (optional), one per line, e.g.&#10;📅 22–30 December&#10;⏰ 3 PM – 9 PM (6 hours/day)" style="margin-top:6px">${esc(o.details || '')}</textarea></div>`;
    p.innerHTML = `<div class="card accent" id="pform"><h2 id="pformh">NEW POLL</h2><p class="msg info small" id="pedit" hidden></p><p class="soft small">Members vote on the website (Community page) or with buttons on the Discord post. It is one vote per member wherever they vote, and they can change it until the poll closes.</p>
      <details style="margin:8px 0 12px"><summary><b>📋 FILL FROM TEXT</b> <span class="soft small">paste an announcement and it is split into question, description, options and details</span></summary>
        <textarea id="pfill" rows="7" placeholder="📢 Event Schedule Poll&#10;We have 2 possible schedules...&#10;Option 1️⃣ — 8 Days&#10;* 📅 22–30 December&#10;...&#10;🗳️ Vote for the schedule you prefer!" style="margin-top:8px"></textarea>
        <button class="btn grey sm" id="pfillgo" type="button" style="margin-top:6px">FILL THE FORM</button></details>
      <div class="fields"><div class="full"><label for="pq">Question / title</label><input type="text" id="pq" maxlength="200" placeholder="📢 Event Schedule Poll"></div>
        <div class="full"><label for="pn">Description <span class="soft">(optional, shown above the options)</span></label><textarea id="pn" rows="3" maxlength="1500" placeholder="We have 2 possible schedules for the upcoming event! Vote for the one you prefer."></textarea></div></div>
      <label>Options <span class="soft">(2 to 12; details are optional)</span></label><div id="popts">${optRow()}${optRow()}</div>
      <button class="btn grey sm" id="paddopt" type="button">+ ADD OPTION</button>
      <div class="fields" style="margin-top:12px"><div class="full"><label for="pout">Closing text <span class="soft">(optional, shown under the options)</span></label><textarea id="pout" rows="2" maxlength="400" placeholder="🗳️ The final schedule is decided by the majority vote. Your vote matters!"></textarea></div>
        <div><label for="ps">Voting opens <span class="soft">(optional; empty = right away)</span></label><input type="datetime-local" id="ps"></div>
        <div><label for="pe">Closes <span class="soft">(optional)</span></label><input type="datetime-local" id="pe"></div>
        <div><label for="pev">Linked event <span class="soft">(its home page card gets a vote button)</span></label><select id="pev"><option value="">None</option>${evs.map(e => `<option value="${esc(e.id)}">${esc(e.title)}${e.status ? ' (' + esc(e.status) + ')' : ''}</option>`).join('')}</select></div>
        <div><label for="pwho">Who can vote</label><select id="pwho"><option value="members">Everyone in the MTC Discord</option><option value="creators">Creators only (Creator role)</option><option value="event">Approved players of an event</option></select></div>
        <div id="pwhoev" hidden><label for="pwhoe">Event</label><select id="pwhoe">${evs.map(e => `<option value="${esc(e.id)}">${esc(e.title)}${e.status ? ' (' + esc(e.status) + ')' : ''}</option>`).join('') || '<option value="">No events yet</option>'}</select></div>
        <div><label for="pr">Show results</label><select id="pr"><option value="always">Always (live bars on Discord too)</option><option value="voted" selected>After they vote</option><option value="closed">Only when the poll closes</option></select></div></div>
      <label class="check"><input type="checkbox" id="pm"> Members can pick more than one option</label>
      <details style="margin-top:10px"${''}><summary><b>🏁 RESULT MESSAGE</b> <span class="soft small">posted to Discord with the results when the poll ends</span></summary>
        <textarea id="pres" rows="4" maxlength="1500" style="margin-top:8px" placeholder="🎉 The votes are in! **{poll_win}** wins with {poll_win_votes} votes ({poll_win_percent}).&#10;{event} will be played on this schedule. See you there!"></textarea>
        <p class="soft small" style="margin:6px 0">Placeholders: ${['{poll_win}', '{poll_win_votes}', '{poll_win_percent}', '{poll_total}', '{poll_results}', '{poll_question}', '{event}', '{poll_link}'].map(t => `<code class="ph" style="cursor:pointer" title="Add to the message">${t}</code>`).join(' ')}<br>
          {poll_win} = the winning option (or "A and B (tie)"), {poll_total} = how many voted, {poll_results} = every option with its votes. Empty = the results card only.</p>
        <div class="fields"><div><label for="prch">Post the result in</label><select id="prch"><option value="">The channel the poll was posted in</option></select></div></div>
        <label class="check"><input type="checkbox" id="pauto" checked> Post the result by itself when the poll reaches its closing time</label></details>
      <div class="row" style="margin-top:12px"><button class="btn" id="padd" type="button">START POLL</button><button class="btn ghost" id="pcancel" type="button" hidden>CANCEL EDITING</button></div></div>
      <div class="list">${d.polls.map(q => { const max = Math.max(1, ...q.options.map(o => o.votes || 0));
        return `<div class="card" data-poll="${q.id}" style="margin-bottom:14px"><div class="row"><h3 style="margin:0;flex:1">${esc(q.question)}</h3><span class="badge ${q.open ? 'live' : q.soon ? 'pending' : 'withdrawn'}">${q.open ? 'OPEN' : q.soon ? 'NOT OPEN YET' : 'CLOSED'}</span></div>
          ${q.eventTitle ? `<p class="small" style="margin:4px 0">🔗 Linked to <b>${esc(q.eventTitle)}</b>: its home page card shows a vote button while this poll is open</p>` : ''}
          ${q.whoText ? `<p class="small" style="margin:4px 0">${esc(q.whoText)}</p>` : ''}<p class="soft small">${q.soon ? '⏳ voting opens ' + esc(fmt(q.startsAt)) + ' · ' : ''}${q.voters} voter${q.voters === 1 ? '' : 's'}${q.endsAt ? ' · closes ' + esc(fmt(q.endsAt)) : ''}${q.multi ? ' · multiple choice' : ''}${q.posts.length ? ' · on Discord: ' + q.posts.map(ps => `<a href="${esc(ps.link)}" target="_blank" rel="noopener">#${esc(ps.channel || 'post')}</a>`).join(', ') : ''}${q.autoPost ? ` · <b>posts to #${esc(q.autoPost.channel)} by itself when voting opens</b> <button type="button" class="btn ghost sm" data-unsched>CANCEL</button>` : ''}${q.resultPost ? ` · 🏁 result posted in <a href="${esc(q.resultPost.link)}" target="_blank" rel="noopener">#${esc(q.resultPost.channel)}</a>` : q.resultError ? ` · <span style="color:#ffb4a0">⚠️ result not posted: ${esc(q.resultError)}</span>` : (q.open || q.soon) && q.endsAt && q.autoAnnounce ? ' · 🏁 result posts by itself at the closing time' : ''}</p>
          ${q.options.map(o => `<div class="pbar" title="${esc(o.text)}: ${o.votes} vote${o.votes === 1 ? '' : 's'}"><span>${esc(o.text)}</span><i style="width:${Math.round((o.votes || 0) / max * 100)}%"></i><b>${o.votes || 0}</b></div>`).join('')}
          <div class="row" style="margin-top:12px">${q.soon ? '<button class="btn green sm" data-open>OPEN VOTING NOW</button>' : ''}<button class="btn grey sm" data-pc="${q.closed ? 0 : 1}">${q.closed ? 'REOPEN' : 'CLOSE NOW'}</button><button class="btn sm" data-pedit>✎ EDIT</button><button class="btn grey sm" data-pvoters>👥 VOTERS (${q.voters})</button>${q.open ? '<button class="btn grey sm" data-prem title="DM the members who have not voted yet">🔔 REMIND</button>' : ''}<button class="btn sm" data-pann title="${q.open || q.soon ? 'End the poll now and post the result with your message' : 'Post the result with your message'}">${q.open || q.soon ? '🏁 END &amp; ANNOUNCE' : '📣 ANNOUNCE RESULT'}</button><button class="btn grey sm" data-pd>POST TO DISCORD</button><a class="btn grey sm" href="/community#poll-${q.id}" target="_blank" rel="noopener">VIEW</a><button class="btn red sm" data-px style="margin-left:auto">DELETE</button></div><div class="pdc"></div></div>`; }).join('') || '<p class="soft">No polls yet.</p>'}</div>`;
    const bindRows = () => p.querySelectorAll('.po-x').forEach(b => b.onclick = () => { if (p.querySelectorAll('.popt-ed').length > 2) b.closest('.popt-ed').remove(); else toast('A poll needs at least 2 options.', true); });
    bindRows();
    $('#paddopt').onclick = () => { if (p.querySelectorAll('.popt-ed').length >= 12) return toast('12 options at most.', true); $('#popts').insertAdjacentHTML('beforeend', optRow()); bindRows(); };
    $('#pfillgo').onclick = () => {
      const f = parsePollText($('#pfill').value); if (!f.question) return toast('Paste the announcement first.', true);
      if (f.options.length < 2) return toast(`Found ${f.options.length} option${f.options.length === 1 ? '' : 's'}. Put each option on its own line starting with "Option" or 1️⃣ 2️⃣, or leave an empty line between options. You can also type them in the boxes below.`, true);
      $('#pq').value = f.question; $('#pn').value = f.note; $('#pout').value = f.outro;
      $('#popts').innerHTML = f.options.slice(0, 12).map(optRow).join(''); bindRows();
      toast(`Filled: ${f.options.length} options. Check it, then press START POLL.`); };
    // ISO time -> the value a datetime-local box wants (in the admin's own time zone)
    const localVal = iso => iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : '';
    function startEdit(q) {
      editId = q.id;
      $('#pq').value = q.question; $('#pn').value = q.note || ''; $('#pout').value = q.outro || '';
      $('#ps').value = q.soon ? localVal(q.startsAt) : ''; $('#pe').value = localVal(q.endsAt); $('#pr').value = q.results || 'voted'; $('#pm').checked = !!q.multi;
      $('#pev').value = q.eventId || '';
      $('#pres').value = q.resultMsg || ''; $('#pauto').checked = q.autoAnnounce !== false; chReady.then(() => { $('#prch').value = q.resultChannelId || ''; });
      if (q.resultMsg) $('#pres').closest('details').open = true;
      $('#pwho').value = q.who || 'members'; if (q.whoEvent) $('#pwhoe').value = q.whoEvent; $('#pwhoev').hidden = $('#pwho').value !== 'event';
      $('#popts').innerHTML = q.options.map(optRow).join(''); bindRows();
      $('#pformh').textContent = 'EDIT POLL'; $('#padd').textContent = 'SAVE CHANGES'; $('#pcancel').hidden = false;
      const e = $('#pedit'); e.hidden = false;
      e.innerHTML = `Editing <b>${esc(q.question)}</b>. Votes stay with their options, even if you rename them; removing an option removes its votes.${q.posts.length ? (q.posts.some(ps => ps.native) ? ' <b>It is posted on Discord as a Discord poll:</b> Discord does not allow changing its question or options after posting, so those stay as they were there (the text above the poll, with the details, does update). To change options on Discord, delete the post there and post the poll again.' : ' The Discord post updates by itself a few seconds after you save.') : ''}`;
      $('#pform').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    $('#pcancel').onclick = () => polls(p);
    // result channel list, and click-to-add placeholders
    const chReady = api('/api/admin/discord/meta').then(m => { $('#prch').insertAdjacentHTML('beforeend', m.channels.map(c => `<option value="${c.id}">${c.news ? '📢' : '#'} ${esc(c.name)}</option>`).join('')); return m; }).catch(() => null);
    p.querySelectorAll('#pform .ph').forEach(c => c.onclick = () => { const t = $('#pres'), s = t.selectionStart ?? t.value.length; t.value = t.value.slice(0, s) + c.textContent + t.value.slice(t.selectionEnd ?? s); t.focus(); });
    $('#pwho').onchange = () => { $('#pwhoev').hidden = $('#pwho').value !== 'event'; };
    $('#padd').onclick = async () => {
      const options = [...p.querySelectorAll('.popt-ed')].map(r => ({ id: r.dataset.oid || undefined, text: r.querySelector('.po-t').value.trim(), details: r.querySelector('.po-d').value.trim() })).filter(o => o.text);
      const body = { question: $('#pq').value, note: $('#pn').value, outro: $('#pout').value, options, startsAt: $('#ps').value ? new Date($('#ps').value).toISOString() : '', endsAt: $('#pe').value ? new Date($('#pe').value).toISOString() : '', results: $('#pr').value, multi: $('#pm').checked, who: $('#pwho').value, whoEvent: $('#pwhoe').value, eventId: $('#pev').value,
        resultMsg: $('#pres').value, resultChannelId: $('#prch').value, autoAnnounce: $('#pauto').checked };
      if (editId) {
        const was = d.polls.find(x => x.id === editId), gone = was ? was.options.filter(o => !options.some(n => n.id === o.id) && o.votes) : [];
        if (gone.length && !confirm(`Removing ${gone.map(o => '"' + o.text + '"').join(', ')} also removes ${gone.reduce((a, o) => a + o.votes, 0)} vote(s). Save anyway?`)) return;
        try { await api('/api/admin/polls/' + editId, { method: 'PUT', body }); toast('Poll saved.' + (was && was.posts.length ? ' The Discord post updates in a few seconds.' : '')); polls(p); } catch (x) { toast(x.message, true); }
        return;
      }
      try { await api('/api/admin/polls', { method: 'POST', body });
        toast($('#ps').value ? 'Poll saved. Voting opens at the time you set. Press POST TO DISCORD to post it now or when it opens.' : 'Poll started. Press POST TO DISCORD to put it in Discord too.'); polls(p); }
      catch (x) { toast(x.message, true); } };
    p.querySelectorAll('[data-poll]').forEach(card => {
      const id = card.dataset.poll;
      card.querySelector('[data-pc]').onclick = e => api('/api/admin/polls/' + id, { method: 'PUT', body: { closed: e.target.dataset.pc === '1' } }).then(() => { toast('Saved. The Discord post updates in a few seconds.'); polls(p); }).catch(x => toast(x.message, true));
      const q = d.polls.find(x => x.id === id);
      card.querySelector('[data-pedit]').onclick = () => startEdit(q);
      const rm = card.querySelector('[data-prem]'); if (rm) rm.onclick = () => { const box = card.querySelector('.pdc'); if (box.dataset.v === 'r') { box.innerHTML = ''; box.dataset.v = ''; return; } box.dataset.v = 'r'; remindBox(box, 'poll', id); };
      // END & ANNOUNCE: our message (placeholders filled in, live preview), where, and who to ping
      card.querySelector('[data-pann]').onclick = async () => {
        const box = card.querySelector('.pdc'); if (box.dataset.v === 'a') { box.innerHTML = ''; box.dataset.v = ''; return; }
        let meta; try { meta = await api('/api/admin/discord/meta'); } catch (x) { return toast(x.message, true); }
        const def = q.resultChannelId || '', firstPost = (q.posts[0] || {}).channel;
        box.dataset.v = 'a';
        box.innerHTML = `<div style="margin-top:12px;border:2px solid #000;background:#140d07;padding:12px">
          <label>Message <span class="soft">(optional; placeholders like {poll_win} are filled in)</span></label>
          <textarea class="an-msg" rows="4" maxlength="1500" placeholder="🎉 The votes are in! **{poll_win}** wins with {poll_win_votes} votes.">${esc(q.resultMsg || '')}</textarea>
          <p class="soft small" style="margin:4px 0 8px">${['{poll_win}', '{poll_win_votes}', '{poll_win_percent}', '{poll_total}', '{poll_results}', '{poll_question}', '{event}', '{poll_link}'].map(t => `<code class="an-ph" style="cursor:pointer">${t}</code>`).join(' ')}</p>
          <div class="soft small" style="margin-bottom:4px">Preview</div><div class="an-prev" style="white-space:pre-wrap;background:#0d0804;border:2px solid #000;padding:8px 10px;min-height:38px;font-size:14px"></div>
          <div class="row" style="gap:8px;margin-top:10px"><select class="an-ch" style="max-width:300px">${!def && firstPost ? `<option value="">#${esc(firstPost)} (where the poll was posted)</option>` : ''}${meta.channels.map(c => `<option value="${c.id}"${c.id === def ? ' selected' : ''}>${c.news ? '📢' : '#'} ${esc(c.name)}</option>`).join('')}</select>
            <label class="check" style="margin:0"><input type="checkbox" class="an-ping"> @everyone</label>${meta.roles.slice(0, 12).map(r => `<label class="check" style="margin:0"><input type="checkbox" class="an-role" value="${r.id}"> @${esc(r.name)}</label>`).join('')}</div>
          <label class="check" style="margin-top:8px"><input type="checkbox" class="an-save" checked> Save this message to the poll</label>
          <div class="row" style="margin-top:10px"><button class="btn sm" type="button" data-ango>${q.open || q.soon ? '🏁 END POLL AND POST RESULT' : '📣 POST RESULT'}</button></div></div>`;
        const ta = box.querySelector('.an-msg'), prev = box.querySelector('.an-prev');
        let t = 0; const show = () => { clearTimeout(t); t = setTimeout(() => api('/api/admin/polls/' + id + '/result-preview', { method: 'POST', body: { message: ta.value } })
          .then(r => { prev.textContent = r.text || '(no message: only the results card is posted)'; }).catch(() => {}), 250); };
        ta.oninput = show; show();
        box.querySelectorAll('.an-ph').forEach(c => c.onclick = () => { const s = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, s) + c.textContent + ta.value.slice(ta.selectionEnd ?? s); ta.focus(); show(); });
        box.querySelector('[data-ango]').onclick = () => {
          if ((q.open || q.soon) && !confirm('End this poll now and post the result? Voting stops on the website and in Discord.')) return;
          api('/api/admin/polls/' + id + '/announce', { method: 'POST', body: { message: ta.value, save: box.querySelector('.an-save').checked, channelId: box.querySelector('.an-ch').value,
            ping: box.querySelector('.an-ping').checked, roles: [...box.querySelectorAll('.an-role:checked')].map(c => c.value) } })
            .then(r => { toast('Result posted to Discord.'); polls(p); if (r.link) window.open(r.link, '_blank', 'noopener'); }).catch(x => toast(x.message, true));
        };
      };
      // who voted for each option, newest first, and where they voted
      card.querySelector('[data-pvoters]').onclick = async () => {
        const box = card.querySelector('.pdc'); if (box.dataset.v === '1') { box.innerHTML = ''; box.dataset.v = ''; return; }
        let r; try { r = await api('/api/admin/polls/' + id + '/voters'); } catch (x) { return toast(x.message, true); }
        const SRC = { website: '🌐 website', 'discord poll': '📊 Discord poll', 'discord buttons': '🔘 Discord buttons' };
        box.dataset.v = '1';
        box.innerHTML = `<div style="margin-top:12px;display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px">${r.options.map(o => `<div style="border:2px solid #000;background:#140d07;padding:10px">
            <b>${esc(o.text)}</b> <span class="soft small">· ${o.voters.length} vote${o.voters.length === 1 ? '' : 's'}</span>
            ${o.voters.length ? `<div style="display:grid;gap:6px;margin-top:8px;max-height:320px;overflow:auto">${o.voters.map(v => `<div class="row" style="gap:8px;flex-wrap:nowrap;align-items:center">${v.avatar ? `<img src="${esc(v.avatar)}" alt="" style="width:26px;height:26px;border:2px solid #000">` : '<span style="width:26px;height:26px;border:2px solid #000;display:inline-block"></span>'}
              <span style="min-width:0;flex:1"><b style="font-size:13px">${esc(v.name)}</b>${v.username ? ` <span class="soft small">@${esc(v.username)}</span>` : ''}<br><span class="soft small">${esc(SRC[v.src] || 'earlier vote')}${v.at ? ' · ' + esc(fmt(v.at)) : ''}</span></span></div>`).join('')}</div>` : '<p class="soft small" style="margin:6px 0 0">No votes yet.</p>'}</div>`).join('')}</div>
          ${r.notCounted.length ? `<div style="margin-top:10px;border:2px solid #000;background:#2a1410;padding:10px"><b>🚫 Not counted (${r.notCounted.length})</b> <span class="soft small">tapped the Discord poll but are not allowed by the rule${r.rule ? ': ' + esc(r.rule) : ''}</span>
            <div style="display:grid;gap:4px;margin-top:6px">${r.notCounted.map(v => `<span class="small">${esc(v.name)}${v.username ? ` <span class="soft">@${esc(v.username)}</span>` : ''} · picked ${esc(v.picked)}${v.at ? ' · ' + esc(fmt(v.at)) : ''}</span>`).join('')}</div></div>` : ''}
          <p class="soft small" style="margin:8px 0 0">${r.total} member${r.total === 1 ? '' : 's'} voted${r.rule ? ' (' + esc(r.rule) + ')' : ''}. Open this again to refresh.</p>`;
      };
      const op = card.querySelector('[data-open]'); if (op) op.onclick = () => { if (confirm('Open voting now (before the planned time)?')) api('/api/admin/polls/' + id, { method: 'PUT', body: { openNow: true } }).then(() => { toast('Voting is open. The Discord post updates in a few seconds.'); polls(p); }).catch(x => toast(x.message, true)); };
      const un = card.querySelector('[data-unsched]'); if (un) un.onclick = () => api('/api/admin/polls/' + id + '/discord', { method: 'POST', body: { when: 'cancel' } }).then(() => { toast('The scheduled Discord post is cancelled.'); polls(p); }).catch(x => toast(x.message, true));
      card.querySelector('[data-px]').onclick = () => { if (confirm('Delete this poll and its votes?')) api('/api/admin/polls/' + id, { method: 'DELETE' }).then(() => polls(p)).catch(x => toast(x.message, true)); };
      card.querySelector('[data-pd]').onclick = async () => {
        const box = card.querySelector('.pdc'); if (box.innerHTML && !box.dataset.v) { box.innerHTML = ''; return; } box.dataset.v = '';
        let meta; try { meta = await api('/api/admin/discord/meta'); } catch (x) { return toast(x.message, true); }
        const tooMany = q.options.length > 10, ruled = q.who && q.who !== 'members', btnFirst = tooMany || ruled;
        box.innerHTML = `<div style="margin-top:12px">
          <label>Style</label><div class="row" style="gap:14px;margin:4px 0 10px">
            <label class="check" style="margin:0"><input type="radio" name="pst-${id}" class="pstyle" value="native"${tooMany ? ' disabled' : btnFirst ? '' : ' checked'}> <b>Discord poll</b> <span class="soft small">(Discord's own poll: each member sees their vote ticked and the bars)</span></label>
            <label class="check" style="margin:0"><input type="radio" name="pst-${id}" class="pstyle" value="buttons"${btnFirst ? ' checked' : ''}> <b>Buttons</b> <span class="soft small">(can be edited later, details under each option)</span></label></div>
          <div class="row" style="gap:8px"><select class="pch" style="max-width:300px">${meta.channels.map(c => `<option value="${c.id}"${c.id === meta.defaultChannel ? ' selected' : ''}>${c.news ? '📢' : '#'} ${esc(c.name)}</option>`).join('')}</select>${q.soon ? `<select class="pwhen" style="max-width:280px"><option value="open">Post when voting opens (${esc(fmt(q.startsAt))})</option><option value="now">Post now (buttons style only: locked until it opens)</option></select>` : ''}<button class="btn sm" type="button" data-go>POST</button></div>
          <div class="row" style="gap:6px;margin-top:8px"><label class="check" style="margin:0"><input type="checkbox" class="pping"> @everyone</label>${meta.roles.slice(0, 20).map(r => `<label class="check" style="margin:0"><input type="checkbox" class="prole" value="${r.id}"> @${esc(r.name)}</label>`).join('')}</div>
          <p class="soft small pnote" style="margin:6px 0 0"></p></div>`;
        const note = () => { const s = (box.querySelector('.pstyle:checked') || {}).value;
          box.querySelector('.pnote').textContent = s === 'native'
            ? `${ruled ? `⚠️ ${q.whoText} A Discord poll cannot stop other people from tapping it: their votes are not counted here (you see them under VOTERS), but Discord's own bars include them. The Buttons style blocks them instead. ` : ''}Discord shows it as a real poll: members tap an answer, see their own vote ticked and the result bars. The details of each option go in the message text above it. Votes count on the website too. Discord does not allow changing a poll's options after posting (the text above still updates). ${q.endsAt ? 'It ends when this poll closes.' : 'With no closing time it runs for 7 days on Discord.'}${q.soon ? ' It is posted when voting opens.' : ''}`
            : (ruled ? `${q.whoText} Anyone else who taps a button is told they cannot vote. ` : '') + 'A message with a vote button for each option. Each voter gets a private reply with their choice in green. It updates itself as votes come in and can be edited later; when the poll closes, the buttons lock and the result shows.'; };
        box.querySelectorAll('.pstyle').forEach(r => r.onchange = note); note();
        box.querySelector('[data-go]').onclick = () => api('/api/admin/polls/' + id + '/discord', { method: 'POST', body: { channelId: box.querySelector('.pch').value, style: (box.querySelector('.pstyle:checked') || {}).value || 'native', when: (box.querySelector('.pwhen') || {}).value || 'now', ping: box.querySelector('.pping').checked, roles: [...box.querySelectorAll('.prole:checked')].map(c => c.value) } })
          .then(r => { toast(r.scheduled ? 'Scheduled: it posts to Discord by itself when voting opens.' : 'Posted to Discord.'); polls(p); if (r.link) window.open(r.link, '_blank', 'noopener'); }).catch(x => toast(x.message, true));
      };
    });
  }
  function ideas(p, d) {
    const st = d.statuses || {};
    p.innerHTML = d.suggestions.length ? `<p class="soft small">Ideas members and creators posted on the Community page. Changing the status DMs the person who suggested it.</p><div class="list">${d.suggestions.map(s => `<div class="item" data-sug="${s.id}" style="align-items:flex-start${s.hidden ? ';opacity:.55' : ''}">${face(s.by.avatar, s.by.name)}
      <div class="grow"><b>${esc(s.title)}</b> <span class="badge ${s.status === 'done' ? 'approved' : s.status === 'declined' ? 'rejected' : s.status === 'planned' ? 'live' : 'pending'}">${esc(st[s.status] || s.status)}</span>${s.hidden ? ' <span class="badge withdrawn">HIDDEN</span>' : ''}<br>
        <span class="soft small">by ${esc(s.by.name)} · ${esc(day(s.createdAt))} · 👍 ${s.votes} 👎 ${s.down} (score ${s.score > 0 ? '+' : ''}${s.score}) · ${esc(s.type)}${s.teamSize > 1 ? ' · teams of ' + s.teamSize : ''}${s.editedAt ? ' · edited' : ''}${s.discord ? ` · <a href="${esc(s.discord)}" target="_blank" rel="noopener">on Discord</a>` : ''}</span>
        <div class="md small" style="margin:6px 0">${MTCmd.md(s.text)}</div>
        ${s.voters && (s.voters.up.length || s.voters.down.length) ? `<p class="small" style="margin:0 0 6px">👍 ${esc(s.voters.up.map(v => v.name).join(', ') || 'nobody')}<br>👎 ${esc(s.voters.down.map(v => v.name).join(', ') || 'nobody')}</p>` : ''}
        <div class="row" style="gap:6px"><select class="sst" style="max-width:220px">${Object.entries(st).map(([k, l]) => `<option value="${k}"${k === s.status ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
          <input type="text" class="srp" maxlength="500" value="${esc(s.reply)}" placeholder="Reply shown under the idea (optional)" style="flex:1;min-width:180px">
          <button class="btn sm" data-ss type="button">SAVE</button><button class="btn grey sm" data-sed type="button">✎ EDIT IDEA</button><button class="btn grey sm" data-sh type="button">${s.hidden ? 'SHOW' : 'HIDE'}</button></div>
        <form class="sug-edit" hidden style="margin-top:10px;border:2px solid #000;background:#140d07;padding:10px"><div class="fields"><div class="full"><label>Title</label><input type="text" class="e_t" maxlength="80" required value="${esc(s.title)}"></div>
          <div><label>Game type</label><select class="e_ty">${['survival', 'minigame', 'build', 'pvp', 'other'].map(k => `<option value="${k}"${k === s.type ? ' selected' : ''}>${k}</option>`).join('')}</select></div>
          <div><label>Team size</label><input type="number" class="e_ts" min="1" max="20" value="${s.teamSize || 1}"></div>
          <div class="full"><label>How does it work?</label><textarea class="e_x" rows="4" maxlength="1500" required>${esc(s.text)}</textarea></div></div>
          <div class="row" style="gap:6px;margin-top:8px"><button class="btn sm" type="submit">SAVE IDEA</button><button class="btn ghost sm" type="button" data-secancel>CANCEL</button><span class="soft small">${s.discord ? 'The Discord post updates too.' : ''}</span></div></form></div></div>`).join('')}</div>` : '<p class="soft">No ideas yet. Members post them on the Community page.</p>';
    // the Discord channel for ideas: picking one posts every idea there (with 👍 / 👎), and new ideas from then on
    p.insertAdjacentHTML('afterbegin', `<div class="card accent" style="margin-bottom:14px"><b>💡 IDEAS IN DISCORD</b>
      <p class="soft small" style="margin:4px 0 8px">Each idea is posted in this channel with 👍 and 👎. The bot removes any other emoji, Discord votes count on the website (one vote per member), and edits update the post.</p>
      <div class="row" style="gap:8px"><select id="ideaCh" style="max-width:300px"><option value="">Off (website only)</option></select><button class="btn sm" type="button" id="ideaChGo">SAVE</button>
      <span class="soft small">${d.channel ? `Now: #${esc(d.channel.name)}` : 'Not posting to Discord yet'}</span></div></div>`);
    api('/api/admin/discord/meta').then(m => { const sel = p.querySelector('#ideaCh');
      sel.insertAdjacentHTML('beforeend', m.channels.map(c => `<option value="${c.id}"${d.channel && d.channel.id === c.id ? ' selected' : ''}>${c.news ? '📢' : '#'} ${esc(c.name)}</option>`).join('')); }).catch(() => {});
    p.querySelector('#ideaChGo').onclick = () => { const v = p.querySelector('#ideaCh').value;
      if (v && !confirm('Post every idea that is not in Discord yet to this channel now? New ideas are posted there from now on.')) return;
      const b = p.querySelector('#ideaChGo'); b.disabled = true; b.textContent = 'POSTING…';
      api('/api/admin/ideas-channel', { method: 'PUT', body: { channelId: v } }).then(r => { toast(v ? `Saved. ${r.posted} idea${r.posted === 1 ? '' : 's'} posted to Discord.` : 'Ideas are no longer posted to Discord.'); community(p.parentNode); })
        .catch(x => { toast(x.message, true); b.disabled = false; b.textContent = 'SAVE'; }); };
    p.querySelectorAll('[data-sug]').forEach(row => {
      const id = row.dataset.sug, s = d.suggestions.find(x => x.id === id);
      row.querySelector('[data-ss]').onclick = () => api('/api/admin/suggestions/' + id, { method: 'PUT', body: { status: row.querySelector('.sst').value, reply: row.querySelector('.srp').value } }).then(() => { toast('Saved.'); community(p.parentNode); }).catch(x => toast(x.message, true));
      const f = row.querySelector('.sug-edit');
      row.querySelector('[data-sed]').onclick = () => { f.hidden = !f.hidden; if (!f.hidden) f.querySelector('.e_t').focus(); };
      f.querySelector('[data-secancel]').onclick = () => { f.hidden = true; };
      f.onsubmit = ev => { ev.preventDefault(); api('/api/suggestions/' + id, { method: 'PUT', body: { title: f.querySelector('.e_t').value, type: f.querySelector('.e_ty').value, teamSize: f.querySelector('.e_ts').value, text: f.querySelector('.e_x').value } })
        .then(() => { toast('Idea saved.' + (s.discord ? ' The Discord post updates in a few seconds.' : '')); community(p.parentNode); }).catch(x => toast(x.message, true)); };
      row.querySelector('[data-sh]').onclick = () => api('/api/admin/suggestions/' + id, { method: 'PUT', body: { hidden: !s.hidden } }).then(() => community(p.parentNode)).catch(x => toast(x.message, true));
    });
  }
  async function feedback(p) {
    const d = await api('/api/admin/feedback');
    const stars = n => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
    p.innerHTML = d.events.length ? d.events.map(e => `<div class="card" style="margin-bottom:14px"><div class="row"><h3 style="margin:0;flex:1">${esc(e.title)}</h3>
        ${e.count ? `<b style="color:var(--accent);font-size:20px" title="${e.avg} out of 5">${stars(e.avg)} ${e.avg}</b>` : ''}</div>
      <p class="soft small">${e.count} of ${e.players} players rated it${e.count ? ` · ${e.again} want it again` : ''}${e.asked ? ' · asked ' + esc(day(e.asked)) : ''}</p>
      <button class="btn grey sm" data-ask="${e.id}" type="button">DM PLAYERS: "RATE THIS EVENT"</button>
      ${e.items.length ? `<div class="list" style="margin-top:12px">${e.items.map(f => `<div class="item" style="align-items:flex-start">${face(f.avatar, f.name)}<div class="grow"><b>${esc(f.name)}</b> <span style="color:var(--accent)">${stars(f.stars)}</span>${f.again ? ' <span class="badge approved">WANTS IT AGAIN</span>' : ''}<br><span class="small">${esc(f.text || '(no comment)')}</span><br><span class="soft small">${esc(day(f.at))}</span></div></div>`).join('')}</div>` : ''}</div>`).join('')
      : '<p class="soft">Feedback opens when an event is marked Completed.</p>';
    p.querySelectorAll('[data-ask]').forEach(b => b.onclick = () => { if (confirm('DM every player who has not rated this event yet?')) api('/api/admin/events/' + b.dataset.ask + '/ask-feedback', { method: 'POST' }).then(r => { toast(`Asked ${r.sent} player${r.sent === 1 ? '' : 's'}.`); feedback(p); }).catch(x => toast(x.message, true)); });
  }
  async function lfg(p) {
    const d = await api('/api/lfg');
    p.innerHTML = d.events.length ? d.events.map(e => `<div class="card" style="margin-bottom:14px"><h3 style="margin-top:0">${esc(e.title)} <span class="soft small">teams of ${e.teamSize}</span></h3>
      ${e.posts.length ? `<div class="list">${e.posts.map(l => `<div class="item">${face(l.avatar, l.name)}<div class="grow"><b>${esc(l.kind === 'team' ? l.team + ' needs ' + l.need : l.name + ' is looking for a team')}</b><br><span class="soft small">${esc(l.name)} · ${esc(l.note)}</span></div><button class="btn red sm" data-lx="${l.id}" type="button">REMOVE</button></div>`).join('')}</div>` : '<p class="soft small">No posts yet.</p>'}</div>`).join('')
      : '<p class="soft">The team finder shows for team events (team size 2 or more) that are Coming soon or Registration open.</p>';
    p.querySelectorAll('[data-lx]').forEach(b => b.onclick = () => { if (confirm('Remove this post?')) api('/api/lfg/' + b.dataset.lx, { method: 'DELETE' }).then(() => lfg(p)).catch(x => toast(x.message, true)); });
  }

  /* ======================================================================= ALL CREATORS: verified / not verified, how active */
  async function creatorOverview(box) {
    const d = await api('/api/admin/creators/overview'), DAY = 864e5;
    const ago = t => { const n = Math.floor((Date.now() - new Date(t)) / DAY); return n < 1 ? 'today' : n === 1 ? 'yesterday' : n < 60 ? n + ' days ago' : Math.floor(n / 30) + ' months ago'; };
    const F = [['all', 'All'], ['1', 'Active · 1 month'], ['2', '2 months'], ['3', '3 months'], ['6', '6 months'], ['idle', 'Not active 3+ months']];
    let tab = 'verified', f = 'all', q = '', mcOnly = false;
    const lastOf = c => mcOnly ? c.lastMc : c.last;
    const inF = c => { const l = lastOf(c), age = l ? (Date.now() - new Date(l.at)) / DAY : Infinity;
      return f === 'all' || (f === 'idle' ? age > 90 : age <= +f * 30.5); };
    const count = k => d.verified.filter(c => { const sv = f; f = k; const ok = inF(c); f = sv; return ok; }).length;
    function draw() {
      const vis = (tab === 'verified' ? d.verified.filter(inF) : d.unverified).filter(c => !q || (c.name + ' ' + c.username).toLowerCase().includes(q))
        .sort(tab === 'verified' ? (a, b) => String((lastOf(b) || {}).at || '').localeCompare(String((lastOf(a) || {}).at || '')) : () => 0);
      box.innerHTML = `<div class="row" style="align-items:center;gap:8px;margin-bottom:6px"><h2 style="margin:0;flex:1">ALL CREATORS</h2>
          <input type="search" id="co_q" placeholder="Search" value="${esc(q)}" style="max-width:200px"></div>
        <p class="soft small" style="margin:0 0 12px">Everyone with the Creator role in Discord. <b>Verified</b> = their YouTube channel is checked and on the Creators page. Activity comes from the uploads the creator leaderboard has seen${d.lastScan ? ` (last YouTube check ${esc(new Date(d.lastScan).toLocaleString())})` : ''}.</p>
        <div class="row" style="gap:6px;margin-bottom:10px"><button class="btn sm ${tab === 'verified' ? '' : 'grey'}" data-cot="verified">✅ VERIFIED (${d.verified.length})</button><button class="btn sm ${tab === 'unverified' ? '' : 'grey'}" data-cot="unverified">⏳ NOT VERIFIED (${d.unverified.length})</button></div>
        ${tab === 'verified' ? `<div class="row" style="gap:6px;margin-bottom:10px;align-items:center">${F.map(([k, l]) => `<button class="btn sm ${f === k ? '' : 'ghost'}" data-cof="${k}">${l} <span class="soft">${count(k)}</span></button>`).join('')}
          <label class="row" style="gap:6px;margin-left:auto"><input type="checkbox" id="co_mc"${mcOnly ? ' checked' : ''}> Minecraft uploads only</label></div>` : ''}
        <div class="list">${vis.length ? vis.map(c => tab === 'verified' ? (() => { const l = lastOf(c), age = l ? (Date.now() - new Date(l.at)) / DAY : Infinity;
            const dot = age <= 30 ? '#4c9a2a' : age <= 90 ? '#c2a12b' : '#d0503c';
            return `<div class="item"><img src="${esc(c.logo)}" alt="" style="width:40px;height:40px;border:2px solid #000" referrerpolicy="no-referrer"><div class="grow"><b>${esc(c.name)}</b> <span class="soft small">@${esc(c.username)}${c.mc ? ' · ⛏ ' + esc(c.mc) : ''}</span><br>
              <span class="small"><i style="display:inline-block;width:9px;height:9px;background:${dot};border:2px solid #000;margin-right:6px;vertical-align:-1px"></i>${l ? `Last upload <b>${esc(ago(l.at))}</b>: <a href="https://youtu.be/${esc(l.id)}" target="_blank" rel="noopener">${esc(l.title)}</a>` : '<span class="soft">No uploads seen yet</span>'}</span>
              ${c.month ? `<span class="soft small"> · ${c.month} upload${c.month === 1 ? '' : 's'} in 30 days</span>` : ''}</div>
              <a class="btn grey sm" href="/creator?u=${encodeURIComponent(c.username)}" target="_blank" rel="noopener">PROFILE</a>${c.youtube ? `<a class="btn grey sm" href="${esc(c.youtube)}" target="_blank" rel="noopener">YOUTUBE</a>` : ''}</div>`; })()
          : `<div class="item">${c.avatar ? `<img src="${esc(c.avatar)}" alt="" style="width:40px;height:40px;border:2px solid #000">` : `<b style="width:40px;height:40px;border:2px solid #000;display:grid;place-items:center;background:#2a1d12">${esc([...(c.name || '?')][0])}</b>`}
              <div class="grow"><b>${esc(c.name)}</b> <span class="soft small">@${esc(c.username)}</span><br><span class="small ${c.pending ? '' : 'soft'}">${c.pending ? '📨 Sent their channel: waiting for you in <b>Channels to verify</b> above' : 'Has not sent a channel yet (Account page on the website, or verify by hand below)'}</span></div></div>`).join('')
          : `<p class="soft">${tab === 'verified' ? 'No creators match this filter.' : 'Every creator is verified.'}</p>`}</div>`;
      box.querySelectorAll('[data-cot]').forEach(b => b.onclick = () => { tab = b.dataset.cot; draw(); });
      box.querySelectorAll('[data-cof]').forEach(b => b.onclick = () => { f = b.dataset.cof; draw(); });
      const mc = box.querySelector('#co_mc'); if (mc) mc.onchange = () => { mcOnly = mc.checked; draw(); };
      const qi = box.querySelector('#co_q'); qi.oninput = () => { q = qi.value.trim().toLowerCase(); const pos = qi.selectionStart; draw(); const n = box.querySelector('#co_q'); n.focus(); n.setSelectionRange(pos, pos); };
    }
    draw();
  }

  /* ======================================================================= CREATOR LEADERBOARD (monthly, from YouTube uploads) */
  async function creatorBoardCard(box) {
    const [a, lb] = await Promise.all([api('/api/admin/creator-board'), api('/api/creator-board')]), c = a.cfg;
    const num = (k, l, max) => `<div><label for="cb_${k}">${l}</label><input type="number" id="cb_${k}" min="0" max="${max}" value="${c[k]}"></div>`;
    box.innerHTML = `<div class="row"><h2 style="margin:0;flex:1">CREATOR LEADERBOARD</h2><a class="btn grey sm" href="/leaderboard?tab=creators" target="_blank" rel="noopener">OPEN</a></div>
      <p class="soft small">A monthly season for verified MTC creators, counted by itself from their YouTube channel every hour. Points come from <b>what they upload</b>. On the 1st of every month the top 3 are announced in Discord, saved in the Hall of Fame and the board starts from zero.</p>
      <label class="row" style="gap:8px;margin:8px 0"><input type="checkbox" id="cb_on"${c.on ? ' checked' : ''}> Count uploads (turn off to pause the board)</label>
      <div class="fields">${num('video', '🎬 Points per video', 100)}${num('stream', '🔴 Points per live stream', 100)}${num('short', '⚡ Points per short', 100)}${num('showcase', '📸 Points per MTC showcase upload', 100)}
        ${num('dailyCap', 'Uploads counted per day (0 = no limit)', 20)}${num('showcaseCap', 'Showcase uploads counted per month', 50)}
        <div><label for="cb_ch">Announce the winners in</label><select id="cb_ch"><option value="">The announcements channel</option></select></div></div>
      <label class="row" style="gap:8px;margin:10px 0 0"><input type="checkbox" id="cb_all"${c.allGames ? ' checked' : ''}> Count every game, not only Minecraft <span class="soft small">(off = Minecraft only, checked with YouTube's game tag on each video)</span></label>
      <label class="row" style="gap:8px;margin:6px 0 0"><input type="checkbox" id="cb_ann"${c.announce ? ' checked' : ''}> Announce the winners in Discord every month</label>
      <div class="row" style="margin-top:12px"><span class="grow"></span><button class="btn grey sm" id="cb_scan" type="button">CHECK YOUTUBE NOW</button><button class="btn sm" id="cb_save" type="button">SAVE</button></div>
      <div id="cb_status" style="margin-top:10px"></div>
      <h3 style="margin-top:16px">${esc(lb.name).toUpperCase()}</h3>
      ${lb.rows.length ? `<ol class="lbmini">${lb.rows.slice(0, 10).map(r => `<li><b>#${r.rank}</b> ${esc(r.name)} <span class="soft small">${r.videos} videos · ${r.streams} streams · ${r.shorts} shorts</span><span class="pts">${r.points}</span></li>`).join('')}</ol>` : '<p class="soft small">No uploads counted yet this month.</p>'}`;
    cbStatus(box, a);
    api('/api/admin/discord/meta').then(m => { const sel = box.querySelector('#cb_ch'); (m.channels || []).forEach(ch => sel.insertAdjacentHTML('beforeend', `<option value="${ch.id}"${ch.id === c.channel ? ' selected' : ''}># ${esc(ch.name)}</option>`)); }).catch(() => {});
    box.querySelector('#cb_save').onclick = () => api('/api/admin/creator-board', { method: 'PUT', body: { on: box.querySelector('#cb_on').checked, allGames: box.querySelector('#cb_all').checked, announce: box.querySelector('#cb_ann').checked, channel: box.querySelector('#cb_ch').value,
      ...Object.fromEntries(['video', 'stream', 'short', 'showcase', 'dailyCap', 'showcaseCap'].map(k => [k, +box.querySelector('#cb_' + k).value])) } }).then(() => { toast('Saved.'); creatorBoardCard(box); }).catch(x => toast(x.message, true));
    box.querySelector('#cb_scan').onclick = () => api('/api/admin/creator-board/scan', { method: 'POST' }).then(() => { toast('Checking every creator\'s channel.'); setTimeout(() => api('/api/admin/creator-board').then(s => cbStatus(box, s)), 800); }).catch(x => toast(x.message, true));
  }
  // the check's progress: first every channel is read, then each new upload's own page (its game and real date)
  function cbStatus(box, a) {
    const el = box.querySelector('#cb_status'); if (!el || !document.body.contains(el)) return;
    const p = a.progress, info = `${a.items} uploads seen${a.waiting ? ` · <b>${a.waiting}</b> waiting for their date and game` : ''}${a.lastScan ? ' · last checked ' + esc(new Date(a.lastScan).toLocaleString()) : ''}`;
    if (!a.scanning || !p) { el.innerHTML = `<p class="soft small" style="margin:0">${info}</p>`; box.querySelector('#cb_scan').disabled = false; return; }
    const ch = p.phase === 'channels', pc = ch ? (p.total ? p.done / p.total * 40 : 0) : 40 + (p.toCheck ? p.checked / p.toCheck * 60 : 60);
    el.innerHTML = `<div style="height:16px;background:#0d0804;border:3px solid #000;position:relative"><i style="position:absolute;inset:0 auto 0 0;width:${Math.min(100, pc).toFixed(1)}%;background:var(--accent);transition:width .6s"></i></div>
      <p class="small" style="margin:6px 0 0"><b>${Math.floor(pc)}%</b> · ${ch ? `Reading channels: <b>${p.done}</b> of ${p.total}${p.name ? ` (${esc(p.name)})` : ''}` : `Checking uploads (game and real date): <b>${p.checked}</b> of ${p.toCheck}`}</p>`;
    box.querySelector('#cb_scan').disabled = true;
    clearTimeout(cbStatus.t); cbStatus.t = setTimeout(() => api('/api/admin/creator-board').then(s => cbStatus(box, s)).catch(() => {}), 2000);
  }

  /* ======================================================================= SEASON & BADGES */
  async function season(pane) {
    const [s, b, lb] = await Promise.all([api('/api/admin/season'), api('/api/admin/badges'), api('/api/leaderboard')]);
    const P = s.points;
    pane.innerHTML = `<div class="grid2" style="align-items:start">
      <div class="card accent"><h2>POINTS</h2><p class="soft small">Counted from <b>Completed</b> events: every confirmed player who was not a no-show gets <b>Played</b>, and a place in the results adds its bonus on top (winner = Played + 1st place). A team result gives the points to everyone in that team.</p>
        <div class="fields">${[['played', 'Played an event'], ['first', '🥇 1st place bonus'], ['second', '🥈 2nd place bonus'], ['third', '🥉 3rd place bonus'], ['placed', 'Other placed bonus']].map(([k, l]) => `<div><label for="pt_${k}">${l}</label><input type="number" id="pt_${k}" min="0" max="1000" value="${P[k]}"></div>`).join('')}</div>
        <h3 style="margin-top:20px">SEASONS</h3><p class="soft small">Events count in the season their date falls in. With no seasons, the leaderboard is all time.</p>
        <div id="seasons">${s.seasons.map(x => seasonRow(x)).join('')}</div>
        <div class="row" style="margin-top:10px"><button class="btn grey sm" id="sAdd" type="button">+ ADD SEASON</button><button class="btn sm" id="sSave" type="button" style="margin-left:auto">SAVE POINTS & SEASONS</button></div></div>
      <div class="card"><div class="row"><h2 style="margin:0;flex:1">LEADERBOARD</h2><a class="btn grey sm" href="/leaderboard" target="_blank" rel="noopener">OPEN</a></div>
        <p class="soft small">${lb.season ? esc(lb.season.name) : 'All time'}</p>
        ${lb.rows.length ? `<ol class="lbmini">${lb.rows.slice(0, 10).map(r => `<li><b>#${r.rank}</b> ${esc(r.name)} <span class="soft small">${r.events} event${r.events === 1 ? '' : 's'} · ${r.wins} win${r.wins === 1 ? '' : 's'}</span><span class="pts">${r.points}</span></li>`).join('')}</ol>` : '<p class="soft">No completed events in this season yet.</p>'}</div></div>
      <div class="card" id="cbCard"><div class="row"><h2 style="margin:0;flex:1">CREATOR LEADERBOARD</h2><a class="btn grey sm" href="/leaderboard?tab=creators" target="_blank" rel="noopener">OPEN</a></div><p class="soft">Loading...</p></div>
      <div class="card"><h2>BONUS POINTS</h2><p class="soft small">Extra points (or a minus number to take points away), for example for helping run an event.</p>
        <div class="fields">${memberField('bm', 'Member <span class="soft">(or type any player name)</span>')}<div><label for="bp">Points</label><input type="number" id="bp" min="-1000" max="1000" value="5"></div>
          <div><label for="bs">Season</label><select id="bs"><option value="">Current season</option>${s.seasons.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></div><div><label for="br">Reason</label><input type="text" id="br" maxlength="120"></div></div>
        <div style="margin-top:12px"><button class="btn sm" id="bAdd" type="button">GIVE POINTS</button></div>
        ${s.bonus.length ? `<div class="list" style="margin-top:14px">${s.bonus.map(x => `<div class="item"><div class="grow"><b>${x.points > 0 ? '+' : ''}${x.points}</b> to <b>${esc(x.name)}</b> <span class="soft small">${esc(x.reason)} · ${esc(day(x.at))} · by ${esc(x.by)}</span></div><button class="btn grey sm" data-bx="${x.id}" type="button">REMOVE</button></div>`).join('')}</div>` : ''}</div>
      <div class="card"><h2>BADGES</h2>
        <p class="soft small">Every badge uses the same MTC medal: pick a rim, a colour and draw the icon (10 × 10 pixels), or start from one of the ready-made icons. You can still upload your own picture instead.</p>
        <div id="bmBox"></div>
        <h3>AUTOMATIC BADGES</h3><p class="soft small">Members earn these by themselves.</p>
        <div class="bart">${b.auto.map(a => `<div class="bart-i" data-art="${a.key}" style="--bc:${a.color}"><span class="bart-p">${MTC.badgeIcon(a)}</span><b>${esc(a.name)}</b><span class="soft small">${esc(a.desc)}</span>
          <div class="row" style="gap:4px;justify-content:center"><button class="btn sm" data-artedit type="button">DESIGN</button>${a.custom ? '<button class="btn ghost sm" data-artreset type="button">RESET</button>' : ''}</div></div>`).join('')}</div>
        <div class="row" style="margin-top:22px"><h3 style="margin:0;flex:1">CUSTOM BADGES</h3><button class="btn sm" id="nbNew" type="button">+ NEW BADGE</button></div>
        <p class="soft small">Make your own and give them to members, for example "Event host", "Best build", "Bug hunter".</p>
        <div class="bart">${b.badges.map(x => `<div class="bart-i" data-bdg="${x.id}" style="--bc:${esc(x.color)}"><span class="bart-p">${MTC.badgeIcon(x)}</span><b>${esc(x.name)}</b><span class="soft small">${esc(x.desc)}</span>
          <div class="row" style="gap:4px;justify-content:center"><button class="btn sm" data-bedit type="button">EDIT</button><button class="btn red sm" data-bdx type="button">DELETE</button></div></div>`).join('') || '<p class="soft small">No custom badges yet.</p>'}</div>
        ${b.badges.length ? `<h3 style="margin-top:22px">GIVE A BADGE</h3><div class="fields"><div><label for="ab">Badge</label><select id="ab">${b.badges.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></div>${memberField('am', 'Member')}<div class="full"><label for="ar">Reason <span class="soft">(optional, shown on the badge)</span></label><input type="text" id="ar" maxlength="120"></div></div>
          <div style="margin-top:12px"><button class="btn sm" id="abGo" type="button">GIVE BADGE</button> <span class="soft small">They get a DM (if badge DMs are on in Messages → Alerts).</span></div>` : ''}
        ${b.awards.length ? `<div class="list" style="margin-top:14px">${b.awards.map(a => { const x = b.badges.find(q => q.id === a.badgeId) || {}; return `<div class="item">${face(a.avatar, a.who)}<div class="grow">${x.name ? MTC.badgeRow([x]) : '<span class="soft">Deleted badge</span>'} → <b>${esc(a.who)}</b><br><span class="soft small">${esc(a.reason)} · ${esc(day(a.at))} · by ${esc(a.by)}</span></div><button class="btn grey sm" data-awx="${a.id}" type="button">TAKE BACK</button></div>`; }).join('')}</div>` : ''}</div>`;
    const reload = () => season(pane);
    creatorBoardCard($('#cbCard'));
    $('#sAdd').onclick = () => { $('#seasons').insertAdjacentHTML('beforeend', seasonRow({ id: '', name: 'Season ' + ($('#seasons').children.length + 1), start: new Date().toISOString(), end: '' })); };
    $('#seasons').onclick = e => { const x = e.target.closest('[data-sx]'); if (x) x.closest('.srow').remove(); };
    $('#sSave').onclick = () => api('/api/admin/season', { method: 'PUT', body: { points: Object.fromEntries(['first', 'second', 'third', 'placed', 'played'].map(k => [k, +$('#pt_' + k).value])),
      seasons: [...document.querySelectorAll('.srow')].map(r => ({ id: r.dataset.id, name: r.querySelector('.sn').value, start: r.querySelector('.ss').value, end: r.querySelector('.se').value })) } }).then(() => { toast('Saved.'); reload(); }).catch(x => toast(x.message, true));
    $('#bAdd').onclick = () => { const m = readMember('bm'); api('/api/admin/season/bonus', { method: 'POST', body: { userId: m.member ? m.member.id : '', name: m.member ? '' : m.text, points: +$('#bp').value, reason: $('#br').value, seasonId: $('#bs').value } }).then(() => { toast('Points given.'); reload(); }).catch(x => toast(x.message, true)); };
    pane.querySelectorAll('[data-bx]').forEach(x => x.onclick = () => api('/api/admin/season/bonus/' + x.dataset.bx, { method: 'DELETE' }).then(reload).catch(e => toast(e.message, true)));
    const A = window.MTCBadgeArt, box = $('#bmBox');
    const open = opt => { badgeMaker(box, { ...opt, onDone: () => { box.innerHTML = ''; reload(); } }); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    $('#nbNew').onclick = () => open({ title: 'NEW BADGE', custom: true, design: A.clean(A.PRESETS.winner), name: '', desc: '',
      save: (body) => api('/api/admin/badges', { method: 'POST', body }) });
    pane.querySelectorAll('[data-art]').forEach(c => {
      const a = b.auto.find(x => x.key === c.dataset.art);
      c.querySelector('[data-artedit]').onclick = () => open({ title: 'DESIGN: ' + a.name.toUpperCase(), design: a.pixel, color: a.color, save: body => api('/api/admin/badge-art/' + a.key, { method: 'PUT', body }) });
      const r = c.querySelector('[data-artreset]'); if (r) r.onclick = () => api('/api/admin/badge-art/' + a.key, { method: 'PUT', body: { image: '' } }).then(() => { toast('Back to the MTC pixel art.'); reload(); }).catch(x => toast(x.message, true));
    });
    pane.querySelectorAll('[data-bdg]').forEach(c => {
      const x = b.badges.find(q => q.id === c.dataset.bdg);
      c.querySelector('[data-bedit]').onclick = () => open({ title: 'EDIT BADGE', custom: true, design: x.pixel || A.clean(A.PRESETS.winner), name: x.name, desc: x.desc, picture: x.pixel ? '' : x.image,
        save: body => api('/api/admin/badges/' + x.id, { method: 'PUT', body }) });
      c.querySelector('[data-bdx]').onclick = () => { if (confirm('Delete this badge? Everyone who has it loses it.')) api('/api/admin/badges/' + x.id, { method: 'DELETE' }).then(reload).catch(e => toast(e.message, true)); };
    });
    if ($('#abGo')) $('#abGo').onclick = () => { const m = readMember('am'); if (!m.member) return toast('Pick a member from the list.', true); api('/api/admin/badges/' + $('#ab').value + '/award', { method: 'POST', body: { userId: m.member.id, reason: $('#ar').value } }).then(() => { toast('Badge given.'); reload(); }).catch(x => toast(x.message, true)); };
    pane.querySelectorAll('[data-awx]').forEach(x => x.onclick = () => { if (confirm('Take this badge back?')) api('/api/admin/badge-awards/' + x.dataset.awx, { method: 'DELETE' }).then(reload).catch(e => toast(e.message, true)); });
  }
  /* ======================================================================= PIXEL BADGE MAKER
     Same medal for every badge: rim metal + background colour + a 10x10 icon you draw (or start from a ready-made one). */
  function badgeMaker(box, o) {
    const A = window.MTCBadgeArt, d = A.clean(o.design), grid = d.map.map(r => [...r]);
    let ink = 'Y', painting = false, picture = null, mirror = false;
    const keys = Object.keys(A.PAL);
    box.innerHTML = `<div class="card accent bm"><div class="row"><h3 style="margin:0;flex:1">${esc(o.title)}</h3><button class="btn ghost sm" data-bmx type="button">CLOSE</button></div>
      ${o.custom ? `<div class="fields" style="margin-bottom:14px"><div><label for="bm_n">Badge name</label><input type="text" id="bm_n" maxlength="30" value="${esc(o.name || '')}" placeholder="e.g. Event host"></div><div><label for="bm_d">What it is for</label><input type="text" id="bm_d" maxlength="120" value="${esc(o.desc || '')}" placeholder="Shown when people hover the badge"></div></div>` : ''}
      <div class="bm-wrap">
        <div class="bm-side">
          <div class="bm-prev"><span class="bm-big"></span><div class="bm-mini"><span class="bm-s"></span><span class="bm-s2"></span><small class="soft">how it looks on profiles</small></div></div>
          <label>Rim</label><div class="bm-metals" role="radiogroup" aria-label="Rim">${Object.entries(A.METAL).map(([k, c]) => `<button type="button" role="radio" data-metal="${k}" aria-checked="${k === d.metal}" title="${esc(A.METAL_NAMES[k])}" style="--m1:${c[0]};--m2:${c[1]};--m3:${c[2]}"><span class="sr">${esc(A.METAL_NAMES[k])}</span></button>`).join('')}</div>
          <label for="bm_f">Background colour</label><input type="color" id="bm_f" value="${d.face}">
          <label for="bm_p">Start from an icon</label><select id="bm_p"><option value="">Pick one...</option>${Object.entries(A.PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.name)}</option>`).join('')}</select>
        </div>
        <div class="bm-draw">
          <div class="bm-pal" role="radiogroup" aria-label="Colour">${keys.map(k => `<button type="button" role="radio" data-ink="${k}" aria-checked="${k === ink}" style="background:${A.PAL[k]}" title="${k}"><span class="sr">${k}</span></button>`).join('')}<button type="button" role="radio" data-ink="." aria-checked="false" class="bm-erase" title="Eraser">✕</button></div>
          <div class="bm-grid" aria-label="Draw the icon">${grid.map((r, y) => r.map((ch, x) => `<i data-x="${x}" data-y="${y}"></i>`).join('')).join('')}</div>
          <div class="row" style="gap:10px;margin-top:8px"><label class="check" style="margin:0"><input type="checkbox" id="bm_m"> Mirror (draws both sides)</label><button class="btn ghost sm" id="bm_c" type="button">CLEAR</button></div>
        </div>
      </div>
      <div class="row" style="margin-top:16px"><button class="btn" id="bm_save" type="button">SAVE BADGE</button>
        <label class="btn grey sm" style="cursor:pointer">OR UPLOAD A PICTURE<input type="file" id="bm_up" accept="image/png,image/webp,image/gif,image/jpeg" hidden></label><span class="soft small" id="bm_upn">${o.picture ? 'This badge uses an uploaded picture. Saving uses the pixel design instead.' : ''}</span></div></div>`;
    const root = box.querySelector('.bm');
    const cells = [...root.querySelectorAll('.bm-grid i')];
    const design = () => ({ metal: d.metal, face: d.face, map: grid.map(r => r.join('')) });
    const paint = () => {
      cells.forEach(c => { const ch = grid[c.dataset.y][c.dataset.x]; c.style.background = ch === '.' ? '' : A.PAL[ch]; c.classList.toggle('on', ch !== '.'); });
      root.querySelector('.bm-grid').style.setProperty('--face', d.face);
      const svg = A.svg(design());   // built by our own renderer from letters and colours only
      root.querySelector('.bm-big').innerHTML = svg; root.querySelector('.bm-s').innerHTML = svg; root.querySelector('.bm-s2').innerHTML = svg;
    };
    const set = (x, y) => { grid[y][x] = ink; if (mirror) grid[y][9 - x] = ink; paint(); };
    const grd = root.querySelector('.bm-grid');
    grd.addEventListener('pointerdown', e => { const c = e.target.closest('i'); if (!c) return; e.preventDefault(); painting = true; grd.setPointerCapture(e.pointerId); set(+c.dataset.x, +c.dataset.y); });
    grd.addEventListener('pointermove', e => { if (!painting) return; const c = document.elementFromPoint(e.clientX, e.clientY); if (c && c.parentNode === grd) { const x = +c.dataset.x, y = +c.dataset.y; if (grid[y][x] !== ink) set(x, y); } });
    grd.addEventListener('pointerup', () => { painting = false; }); grd.addEventListener('pointercancel', () => { painting = false; });
    root.querySelectorAll('[data-ink]').forEach(bt => bt.onclick = () => { ink = bt.dataset.ink; root.querySelectorAll('[data-ink]').forEach(z => z.setAttribute('aria-checked', z === bt)); });
    root.querySelectorAll('[data-metal]').forEach(bt => bt.onclick = () => { d.metal = bt.dataset.metal; root.querySelectorAll('[data-metal]').forEach(z => z.setAttribute('aria-checked', z === bt)); paint(); });
    root.querySelector('#bm_f').oninput = e => { d.face = e.target.value; paint(); };
    root.querySelector('#bm_m').onchange = e => { mirror = e.target.checked; };
    root.querySelector('#bm_c').onclick = () => { grid.forEach(r => r.fill('.')); paint(); };
    root.querySelector('#bm_p').onchange = e => { const p = A.PRESETS[e.target.value]; if (!p) return; const c = A.clean(p); c.map.forEach((r, y) => { grid[y] = [...r]; }); d.metal = c.metal; d.face = c.face;
      root.querySelector('#bm_f').value = d.face; root.querySelectorAll('[data-metal]').forEach(z => z.setAttribute('aria-checked', z.dataset.metal === d.metal)); paint(); e.target.value = ''; };
    root.querySelector('#bm_up').onchange = e => { picture = e.target.files[0] || null; root.querySelector('#bm_upn').textContent = picture ? picture.name + ' will be used instead of the pixel design. Press SAVE BADGE.' : ''; };
    root.querySelector('[data-bmx]').onclick = () => { box.innerHTML = ''; };
    root.querySelector('#bm_save').onclick = async () => {
      try {
        const body = {};
        if (o.custom) { body.name = root.querySelector('#bm_n').value.trim(); body.desc = root.querySelector('#bm_d').value; if (!body.name) throw new Error('Give the badge a name.'); body.color = d.face; }
        if (picture) body.image = await readPic(picture); else body.pixel = design();
        await o.save(body); toast('Badge saved.'); o.onDone();
      } catch (x) { toast(x.message, true); }
    };
    paint();
  }
  // badge pictures keep their see-through background: small files go up as they are, big ones are shrunk to 256 px
  const readPic = file => !file ? Promise.resolve(undefined) : file.size < 900e3 && /^image\/(png|webp|gif)$/.test(file.type)
    ? new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error('That picture could not be read.')); fr.readAsDataURL(file); })
    : MTC.imageToDataUrl(file, 256);
  const seasonRow = x => `<div class="srow row" data-id="${esc(x.id)}" style="gap:6px;margin-bottom:6px"><input type="text" class="sn" value="${esc(x.name)}" maxlength="40" aria-label="Season name" style="flex:1;min-width:120px"><input type="date" class="ss" value="${dateOnly(x.start)}" aria-label="Start"><input type="date" class="se" value="${dateOnly(x.end)}" aria-label="End"><button class="btn grey sm" data-sx type="button" aria-label="Remove season">✕</button></div>`;

  /* ======================================================================= STATS */
  async function stats(pane) {
    pane.innerHTML = '<p class="soft">Counting...</p>';
    let s; try { s = await api('/api/admin/stats'); } catch (x) { pane.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
    const T = s.totals, pct = v => v == null ? '–' : v + '%';
    const tiles = [['Members in Discord', T.members], ['Verified creators', T.creators], ['Logged in to the site', T.logins], ['Events run', T.completed], ['Coming up', T.upcoming], ['Sign-ups', T.registrations],
      ['Approval rate', pct(T.approvalRate)], ['No-show rate', pct(T.noShowRate)], ['Players per event', T.avgPlayers], ['Showcase items', T.media], ['Event ideas', T.suggestions], ['Poll votes', T.pollVotes]];
    const bars = (rows, label, key) => { const max = Math.max(1, ...rows.map(r => r[key])); return `<div class="sbars" role="img" aria-label="${esc(label)}">${rows.map(r => `<div class="sb" title="${esc(r.label)}: ${r[key]}"><b>${r[key] || ''}</b><i style="height:${Math.max(r[key] ? 3 : 0, Math.round(r[key] / max * 85))}%"></i><span>${esc(r.short)}</span></div>`).join('')}</div>`; };
    const mon = m => new Date(m + '-01').toLocaleDateString([], { month: 'short' });
    pane.innerHTML = `<div class="stiles">${tiles.map(([l, v]) => `<div class="stile"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>
      <div class="grid2" style="align-items:start">
        <div class="card"><h3 style="margin-top:0">NEW DISCORD MEMBERS PER MONTH</h3>${bars(s.growth.joins.map(g => ({ label: g.month, short: mon(g.month), n: g.n })), 'New members per month', 'n')}</div>
        <div class="card"><h3 style="margin-top:0">EVENT SIGN-UPS PER MONTH</h3>${bars(s.growth.signups.map(g => ({ label: g.month, short: mon(g.month), n: g.n })), 'Sign-ups per month', 'n')}</div></div>
      <div class="card"><h3 style="margin-top:0">EVENTS</h3><div class="tablewrap"><table><thead><tr><th>EVENT</th><th>SIGN-UPS</th><th>CONFIRMED</th><th>REJECTED</th><th>WITHDREW</th><th>CHECKED IN</th><th>NO-SHOWS</th><th>RATING</th></tr></thead><tbody>
        ${s.perEvent.map(e => `<tr><td><a href="/event?slug=${encodeURIComponent(e.slug)}" target="_blank" rel="noopener">${esc(e.title)}</a> <span class="soft small">${esc(e.status)}</span></td><td>${e.signups}${e.slots ? ' / ' + e.slots : ''}</td><td>${e.approved}</td><td>${e.rejected}</td><td>${e.withdrawn}</td><td>${e.attended}</td><td>${e.noShows}</td><td>${e.ratings ? '★ ' + e.rating + ` (${e.ratings})` : '–'}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><h3 style="margin-top:0">MOST ACTIVE PLAYERS</h3>${s.top.length ? `<ol class="lbmini">${s.top.map(t => `<li>${face(t.avatar, t.name)} ${esc(t.name)}<span class="pts">${t.events} event${t.events === 1 ? '' : 's'}</span></li>`).join('')}</ol>` : '<p class="soft">No completed events yet.</p>'}</div>
      <p class="soft small">Updated ${esc(fmt(s.at))}. <button class="btn ghost sm" id="stRe" type="button">REFRESH</button></p>`;
    $('#stRe').onclick = () => stats(pane);
  }

  /* ======================================================================= MEMBER NOTES (warnings, bans, no-shows, history) */
  async function notes(box, id, name) {
    box.innerHTML = '<div class="card accent"><p class="soft">Loading...</p></div>'; box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    let d; try { d = await api('/api/admin/members/' + id + '/notes'); } catch (x) { box.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
    const K = { note: ['🗒️', 'NOTE', 'pending'], warning: ['⚠️', 'WARNING', 'pending'], ban: ['⛔', 'BAN', 'rejected'], unban: ['✅', 'UNBAN', 'approved'] };
    box.innerHTML = `<div class="card accent"><div class="row"><h2 style="margin:0;flex:1">NOTES: ${esc(name)}</h2><button class="btn ghost sm" id="nClose" type="button">CLOSE</button></div>
      <p>${d.blocked ? `<span class="badge rejected">BLOCKED${d.blockedUntil ? ' UNTIL ' + esc(new Date(d.blockedUntil).toLocaleDateString()) : ''}</span> ` : ''}<span class="badge ${d.noShows ? 'rejected' : 'approved'}">${d.noShows} NO-SHOW${d.noShows === 1 ? '' : 'S'}</span>
        <span class="badge pending">${d.notes.filter(n => n.kind === 'warning').length} WARNINGS</span></p>
      <div class="fields"><div><label for="nk">Type</label><select id="nk"><option value="note">🗒️ Note (only admins see it)</option><option value="warning">⚠️ Warning</option><option value="ban">⛔ Block from events</option>${d.blocked ? '<option value="unban">✅ Unblock</option>' : ''}</select></div>
        <div id="nuW" hidden><label for="nu">Blocked until <span class="soft">(empty = until unblocked)</span></label><input type="date" id="nu"></div>
        <div class="full"><label for="nt">What happened</label><textarea id="nt" rows="2" maxlength="500"></textarea></div></div>
      <label class="check"><input type="checkbox" id="nd"> DM them about this (warnings, blocks and unblocks)</label>
      <div style="margin-top:10px"><button class="btn sm" id="nAdd" type="button">SAVE</button></div>
      ${d.notes.length ? `<div class="list" style="margin-top:16px">${d.notes.map(n => `<div class="item"><div class="grow"><span class="badge ${K[n.kind][2]}">${K[n.kind][0]} ${K[n.kind][1]}</span> ${esc(n.text)}${n.until ? ` <span class="soft small">(until ${esc(new Date(n.until).toLocaleDateString())})</span>` : ''}<br><span class="soft small">${esc(fmt(n.at))} · by ${esc(n.by)}</span></div><button class="btn grey sm" data-nx="${n.id}" type="button" aria-label="Delete note">✕</button></div>`).join('')}</div>` : ''}
      ${d.history.length ? `<h3 style="margin-top:18px">EVENTS</h3><div class="list">${d.history.map(h => `<div class="item"><div class="grow">${esc(h.event)} <span class="badge ${h.status}">${esc(h.status.toUpperCase())}</span> ${h.attended === true ? '<span class="badge approved">CHECKED IN</span>' : h.attended === false ? '<span class="badge rejected">NO-SHOW</span>' : ''}</div><span class="soft small">${esc(day(h.at))}</span></div>`).join('')}</div>` : ''}</div>`;
    $('#nClose').onclick = () => { box.innerHTML = ''; };
    $('#nk').onchange = () => { $('#nuW').hidden = $('#nk').value !== 'ban'; $('#nd').checked = $('#nk').value !== 'note'; };
    $('#nAdd').onclick = () => api('/api/admin/members/' + id + '/notes', { method: 'POST', body: { kind: $('#nk').value, text: $('#nt').value, until: $('#nu').value ? new Date($('#nu').value + 'T23:59').toISOString() : '', dm: $('#nd').checked } })
      .then(() => { toast('Saved.'); notes(box, id, name); }).catch(x => toast(x.message, true));
    box.querySelectorAll('[data-nx]').forEach(b => b.onclick = () => { if (confirm('Delete this note?')) api('/api/admin/mod-notes/' + b.dataset.nx, { method: 'DELETE' }).then(() => notes(box, id, name)).catch(x => toast(x.message, true)); });
  }
  const modSummary = () => api('/api/admin/mod-summary').then(d => d.summary).catch(() => ({}));

  /* ======================================================================= WHITELIST EXPORT */
  async function whitelist(box, ev) {
    if (box.innerHTML) { box.innerHTML = ''; return; }
    const teams = [...new Set((ev.teams || []).filter(Boolean))];
    box.innerHTML = `<div class="card accent" style="margin-bottom:14px"><div class="row"><h2 style="margin:0;flex:1">WHITELIST: ${esc(ev.title)}</h2><button class="btn ghost sm" data-wx type="button">CLOSE</button></div>
      <p class="soft small">Every <b>confirmed</b> player's Minecraft name. Paste the commands in the server console, or put <code>whitelist.json</code> in the server folder and run <code>whitelist reload</code>. Bedrock players (through Geyser + Floodgate) use <code>fwhitelist</code>.</p>
      <div class="row" style="gap:12px"><label class="check" style="margin:0"><input type="radio" name="wm" value="online" checked> Online-mode server (premium)</label><label class="check" style="margin:0"><input type="radio" name="wm" value="offline"> Offline-mode server (cracked allowed)</label>
        <label style="margin:0">Floodgate prefix <input type="text" id="wpre" value="." maxlength="3" style="width:56px"></label>${teams.length ? `<select id="wteam" style="max-width:200px"><option value="">All teams</option>${teams.map(t => `<option>${esc(t)}</option>`).join('')}</select>` : ''}
        <button class="btn sm" data-wgo type="button">MAKE LIST</button></div><div class="wout"></div></div>`;
    box.querySelector('[data-wx]').onclick = () => { box.innerHTML = ''; };
    box.querySelector('[data-wgo]').onclick = async () => {
      const out = box.querySelector('.wout'); out.innerHTML = '<p class="soft">Looking up UUIDs...</p>';
      const mode = box.querySelector('input[name=wm]:checked').value, team = (box.querySelector('#wteam') || {}).value || '';
      let d; try { d = await api(`/api/admin/events/${ev.id}/whitelist?mode=${mode}&prefix=${encodeURIComponent(box.querySelector('#wpre').value)}&team=${encodeURIComponent(team)}`); } catch (x) { out.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
      out.innerHTML = `<div class="tablewrap" style="margin-top:12px"><table><thead><tr><th>PLAYER</th><th>NAME IN GAME</th><th>EDITION</th><th>UUID</th></tr></thead><tbody>${d.players.map(p => `<tr><td>${esc(p.who)}${p.team ? ` <span class="soft small">${esc(p.team)}</span>` : ''}</td><td><b>${esc(p.listName)}</b></td><td>${MTC.edTag(p.edition) || 'Java'}</td><td class="small">${p.uuid ? `<code>${esc(p.uuid)}</code>${p.note ? `<br><span class="soft">${esc(p.note)}</span>` : ''}` : `<span class="soft">${esc(p.note)}</span>${p.edition === 'bedrock' ? `<div class="row" style="gap:4px;margin-top:4px"><input type="text" class="wx" data-tag="${esc(p.name)}" placeholder="XUID, e.g. 2535435356389627" style="max-width:220px"><button class="btn sm" data-wxs type="button">SAVE</button></div>` : ''}`}</td></tr>`).join('')}</tbody></table></div>
        ${d.missing.length ? `<p class="msg info small">No Minecraft name yet: ${d.missing.map(esc).join(', ')}</p>` : ''}
        <div class="grid2" style="margin-top:12px"><div><label>Console commands</label><textarea rows="8" readonly class="wcmd">${esc(d.commands)}</textarea><button class="btn grey sm" data-cp=".wcmd" type="button" style="margin-top:6px">COPY</button></div>
          <div><label>whitelist.json <span class="soft">(Java and Bedrock players)</span></label><textarea rows="8" readonly class="wjson">${esc(d.json)}</textarea><div class="row" style="margin-top:6px"><button class="btn grey sm" data-cp=".wjson" type="button">COPY</button><button class="btn grey sm" data-dl type="button">DOWNLOAD whitelist.json</button></div></div></div>`;
      out.querySelectorAll('[data-wxs]').forEach(b => b.onclick = () => { const i = b.parentNode.querySelector('.wx');
        api('/api/admin/xuid', { method: 'PUT', body: { gamertag: i.dataset.tag, xuid: i.value } }).then(() => { toast('Saved. Making the list again...'); box.querySelector('[data-wgo]').click(); }).catch(x => toast(x.message, true)); });
      out.querySelectorAll('[data-cp]').forEach(b => b.onclick = () => { const t = out.querySelector(b.dataset.cp); navigator.clipboard.writeText(t.value).then(() => toast('Copied.'), () => { t.select(); toast('Press Ctrl+C to copy.'); }); });
      out.querySelector('[data-dl]').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([d.json], { type: 'application/json' })); a.download = 'whitelist.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
    };
  }

  /* ======================================================================= CHECK-IN (attendance) */
  const checkCell = r => r.status !== 'approved' ? '<span class="soft small">–</span>' : `<div class="chk" data-reg="${r.id}" role="group" aria-label="Check-in for ${esc(r.name)}">
      <button type="button" class="btn sm ${r.attended === true ? 'green' : 'grey'}" data-att="1" title="Was there">✓</button><button type="button" class="btn sm ${r.attended === false ? 'red' : 'grey'}" data-att="0" title="No-show">✗</button></div>`;
  function bindCheck(root, regs) {
    root.querySelectorAll('.chk').forEach(g => g.onclick = async e => {
      const b = e.target.closest('[data-att]'); if (!b) return; const r = regs.find(x => x.id === g.dataset.reg); const want = b.dataset.att === '1';
      const val = r.attended === want ? null : want;
      try { await api('/api/admin/registrations/' + r.id + '/attended', { method: 'PUT', body: { attended: val } }); r.attended = val; g.outerHTML = checkCell(r); bindCheck(root, regs); } catch (x) { toast(x.message, true); }
    });
  }

  /* ======================================================================= TEMPLATES & DUPLICATE */
  async function templateBar(box, onCreated) {
    let t; try { t = await api('/api/admin/event-templates'); } catch { return; }
    if (!t.templates.length) { box.innerHTML = '<span class="soft small">Tip: open an event and press SAVE AS TEMPLATE to reuse its setup.</span>'; return; }
    box.innerHTML = `<select id="tplSel" style="max-width:260px" aria-label="Template">${t.templates.map(x => `<option value="${x.id}">📋 ${esc(x.name)}</option>`).join('')}</select><button class="btn grey sm" id="tplUse" type="button">NEW FROM TEMPLATE</button><button class="btn ghost sm" id="tplDel" type="button" title="Delete this template">✕</button>`;
    $('#tplUse').onclick = async () => { const title = prompt('Title for the new event:', $('#tplSel').selectedOptions[0].textContent.replace('📋 ', '')); if (title === null) return;
      try { const r = await api('/api/admin/event-templates/' + $('#tplSel').value + '/use', { method: 'POST', body: { title } }); toast('Draft created from the template.'); onCreated(r.event); } catch (x) { toast(x.message, true); } };
    $('#tplDel').onclick = () => { if (confirm('Delete this template?')) api('/api/admin/event-templates/' + $('#tplSel').value, { method: 'DELETE' }).then(() => templateBar(box, onCreated)).catch(x => toast(x.message, true)); };
  }
  const duplicate = id => api('/api/admin/events/' + id + '/duplicate', { method: 'POST' });
  const saveTemplate = (id, title) => { const name = prompt('Template name:', title); if (!name) return; api('/api/admin/event-templates', { method: 'POST', body: { eventId: id, name } }).then(() => toast('Template saved. Use it from the Events list.')).catch(x => toast(x.message, true)); };

  /* ======================================================================= POP-UP VIDEO (trailer / announcement, bottom right of the site) */
  async function promoCard(box) {
    let d; try { d = await api('/api/admin/promo'); } catch { return; }
    const p = d.promo || { on: false, label: 'TRAILER', pages: 'all', linkLabel: 'Learn more' };
    const vid = p.videoId || '';
    box.innerHTML = `<div class="card ${p.on ? 'accent' : ''}" style="margin-top:22px"><div class="row"><h2 style="margin:0;flex:1">POP-UP VIDEO</h2><span class="badge ${d.active ? 'live' : 'withdrawn'}">${d.active ? 'SHOWING ON THE SITE' : 'OFF'}</span></div>
      <p class="soft small">A small video in the bottom-right corner of the website, for a trailer or an announcement. It plays <b>muted</b> (browsers only autoplay muted video); visitors can turn the sound on, make it bigger, shrink it or close it. Someone who closes it does not see it again until you change the video.</p>
      <div class="fields">
        <div class="full"><label for="pv_v">YouTube video link</label><input type="url" id="pv_v" value="${esc(p.video || '')}" placeholder="https://www.youtube.com/watch?v=... or a Shorts / youtu.be link"></div>
        <div><label for="pv_l">Label</label><input type="text" id="pv_l" list="pv_ll" maxlength="24" value="${esc(p.label || 'TRAILER')}"><datalist id="pv_ll"><option>TRAILER</option><option>ANNOUNCEMENT</option><option>NEW EVENT</option><option>LIVE NOW</option><option>HIGHLIGHTS</option></datalist></div>
        <div><label for="pv_t">Title <span class="soft">(optional)</span></label><input type="text" id="pv_t" maxlength="80" value="${esc(p.title || '')}" placeholder="e.g. MTC November 2k26 trailer"></div>
        <div><label for="pv_k">Button link <span class="soft">(optional)</span></label><input type="text" id="pv_k" maxlength="300" value="${esc(p.link || '')}" placeholder="/event?slug=... or https://"></div>
        <div><label for="pv_kl">Button text</label><input type="text" id="pv_kl" maxlength="24" value="${esc(p.linkLabel || 'Learn more')}"></div>
        <div><label for="pv_p">Show on</label><select id="pv_p"><option value="all"${p.pages !== 'home' ? ' selected' : ''}>Every page</option><option value="home"${p.pages === 'home' ? ' selected' : ''}>Home page only</option></select></div>
        <div><label for="pv_u">Stop showing after <span class="soft">(optional)</span></label><input type="datetime-local" id="pv_u" value="${p.until ? local(p.until) : ''}"></div>
      </div>
      ${vid ? `<div style="margin-top:12px;max-width:360px;aspect-ratio:16/9;border:3px solid #000"><iframe src="https://www.youtube-nocookie.com/embed/${esc(vid)}?mute=1&rel=0" title="Preview" style="width:100%;height:100%;border:0" allowfullscreen></iframe></div>` : ''}
      <div class="row" style="margin-top:14px"><label class="check" style="margin:0"><input type="checkbox" id="pv_on"${p.on ? ' checked' : ''}> Show it on the website</label>
        <button class="btn" id="pv_save" type="button">SAVE</button>${p.videoId ? '<button class="btn grey sm" id="pv_again" type="button" title="People who closed it will see it again">SHOW AGAIN TO EVERYONE</button>' : ''}</div></div>`;
    const body = extra => ({ on: $('#pv_on').checked, video: $('#pv_v').value.trim(), label: $('#pv_l').value.trim().toUpperCase(), title: $('#pv_t').value, link: $('#pv_k').value.trim(), linkLabel: $('#pv_kl').value, pages: $('#pv_p').value, until: $('#pv_u').value ? new Date($('#pv_u').value).toISOString() : '', ...extra });
    $('#pv_save').onclick = () => api('/api/admin/promo', { method: 'PUT', body: body() }).then(r => { toast(r.active ? 'Saved. The video is showing on the website.' : 'Saved. The pop-up video is off.'); promoCard(box); }).catch(x => toast(x.message, true));
    if ($('#pv_again')) $('#pv_again').onclick = () => api('/api/admin/promo', { method: 'PUT', body: body({ resetSeen: true }) }).then(() => { toast('Everyone will see it again, including people who closed it.'); promoCard(box); }).catch(x => toast(x.message, true));
  }

  /* ---- server control: the Minecraft plugin that opens / closes the event server ---- */
  const MC_COL = { 0: '#000', 1: '#00a', 2: '#0a0', 3: '#0aa', 4: '#a00', 5: '#a0a', 6: '#fa0', 7: '#aaa', 8: '#555', 9: '#55f', a: '#5f5', b: '#5ff', c: '#f55', d: '#f5f', e: '#ff5', f: '#fff' };
  const mcHtml = t => { let col = '#aaa', b = false, out = '';
    for (const part of String(t || '').split(/(§[0-9a-fk-or])/i)) {
      const m = /^§([0-9a-fk-or])$/i.exec(part);
      if (m) { const c = m[1].toLowerCase(); if (MC_COL[c]) { col = MC_COL[c]; b = false; } else if (c === 'l') b = true; else if (c === 'r') { col = '#aaa'; b = false; } continue; }
      out += part.split('\n').map(x => `<span style="color:${col}${b ? ';font-weight:700' : ''}">${esc(x)}</span>`).join('<br>');
    }
    return out; };
  // AUTOMATIC MESSAGES & CHECKS (server/autopilot.js)
  async function autoCard(box) {
    let a, meta; try { [a, meta] = await Promise.all([api('/api/admin/autopilot'), api('/api/admin/discord/meta').catch(() => ({ channels: [] }))]); } catch (x) { box.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
    const known = !a.settings.channel || meta.channels.some(c => c.id === a.settings.channel), bad = a.next ? a.next.checks.filter(c => !c.ok).length : 0, q = s => box.querySelector(s);
    box.innerHTML = `<div class="card" style="background:#0d0804;margin:12px 0"><b>AUTOMATIC MESSAGES & CHECKS</b>
      <label for="ap_ch" style="margin-top:10px">Discord channel for players</label>
      <select id="ap_ch"><option value="">Off: post nothing for players</option>${known ? '' : `<option value="${esc(a.settings.channel)}" selected>The saved channel</option>`}${meta.channels.map(c => `<option value="${c.id}"${c.id === a.settings.channel ? ' selected' : ''}>${c.news ? '📢' : '#'} ${esc(c.name)}</option>`).join('')}</select>
      <div style="display:grid;gap:6px;margin-top:10px">
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_power"${a.settings.power ? ' checked' : ''}> Tell players when the server is starting</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_recap"${a.settings.recap ? ' checked' : ''}> Post a recap picture with the best moments after each day</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_remind"${a.settings.remind ? ' checked' : ''}> DM players 30 minutes before each later day of an event</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_staffPower"${a.settings.staffPower ? ' checked' : ''}> Tell staff when Minecraft starts and turns off</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_start"${a.settings.start ? ' checked' : ''}> Alert staff if Minecraft is not ready 5 minutes before opening, or stops during the event</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_check"${a.settings.check ? ' checked' : ''}> Check everything about an hour before opening and tell staff</label>
        <label class="check" style="margin:0"><input type="checkbox" style="flex:none" id="ap_backupTest"${a.settings.backupTest ? ' checked' : ''}> Check once a week that the newest backup is not broken</label>
      </div>
      <div class="row" style="gap:6px;margin-top:10px"><button class="btn sm" type="button" id="ap_save">SAVE</button><button class="btn grey sm" type="button" id="ap_bk"${a.testing ? ' disabled' : ''}>CHECK BACKUP NOW</button>${a.recap && a.recap.moments ? '<a class="btn grey sm" href="/api/admin/autopilot/recap.png" target="_blank" rel="noopener">SEE LAST RECAP</a>' : ''}</div>
      ${a.backup ? `<p class="small" style="margin:10px 0 0;overflow-wrap:anywhere">${a.backup.ok ? '✅' : '⚠️'} Backup checked ${esc(fmt(new Date(a.backup.at).toISOString()))}: ${esc(a.backup.text)}</p>` : ''}
      ${a.next ? `<details style="margin-top:10px"${bad ? ' open' : ''}><summary class="small"><b>READY FOR ${esc(a.next.title)}?</b> ${bad ? bad + ' to fix' : 'All good'}</summary><div class="small" style="margin-top:6px;line-height:1.8">${[...a.next.checks].sort((x, y) => x.ok - y.ok).map(c => `<div>${c.ok ? '✅' : '⚠️'} ${esc(c.text)}</div>`).join('')}</div></details>` : ''}</div>`;
    q('#ap_save').onclick = () => api('/api/admin/autopilot', { method: 'PUT', body: { channel: q('#ap_ch').value, ...Object.fromEntries(['power', 'recap', 'remind', 'staffPower', 'start', 'check', 'backupTest'].map(k => [k, q('#ap_' + k).checked])) } }).then(() => { toast('Saved.'); autoCard(box); }).catch(x => toast(x.message, true));
    q('#ap_bk').onclick = e => { e.target.disabled = true; e.target.textContent = 'CHECKING...'; api('/api/admin/autopilot/backup', { method: 'POST', body: {} }).then(r => { toast(r.result.ok ? 'The newest backup is fine.' : 'The check failed: ' + r.result.text, !r.result.ok); autoCard(box); }).catch(x => { toast(x.message, true); autoCard(box); }); };
  }
  async function serverControl(box) {
  if (!document.getElementById('scCss')) document.head.insertAdjacentHTML('beforeend', `<style id="scCss">
    .sc-setup summary{cursor:pointer;padding:6px 0;font-family:var(--display);font-size:12px;letter-spacing:.04em}
    .sc-steps{display:grid;gap:10px;margin-top:10px}
    .sc-step{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:14px;align-items:start;padding:14px 16px;background:#0d0804;border:3px solid #000;box-shadow:inset 0 -3px 0 #2a1d12}
    .sc-step>b{display:grid;place-items:center;width:34px;height:34px;background:var(--accent,#f7931e);color:#000;font:13px var(--display);border:2px solid #000}
    .sc-step h4{margin:2px 0 4px;font:11px/1.6 var(--display);letter-spacing:.04em}
    .sc-step p{margin:0;font-size:14px;line-height:1.6;color:var(--soft);overflow-wrap:anywhere}
    .sc-step code{background:#1f150c;padding:1px 6px;border:1px solid #3a2a1a;color:var(--ink)}
    .sc-step>.btn{align-self:center;white-space:nowrap}
    .sc-key{display:flex;gap:6px;margin-top:10px;max-width:520px}.sc-key input{flex:1;min-width:0;font-family:monospace}
    .sc-link{background:none;border:0;padding:0;margin-top:8px;color:var(--soft);font-size:13px;text-decoration:underline;cursor:pointer}.sc-link:hover{color:#ff9a8a}
    @media(max-width:640px){.sc-step{grid-template-columns:34px minmax(0,1fr)}.sc-step>.btn,.sc-step>.badge{grid-column:2;justify-self:start}}
  </style>`);
    let d; try { d = await api('/api/admin/plugin'); } catch { return; }
    const st = d.state || {}, seen = d.seen, ago = seen ? Math.round((Date.now() - new Date(seen.at)) / 1000) : null;
    const WHY = { 'inside-hours': 'Inside the daily server hours', live: 'The event is live (no daily hours set)', 'outside-hours': 'Outside the daily server hours', 'all-days-done': 'All play days are done', ended: 'The event has ended', 'not-live': 'The event is not live yet', 'forced-open': 'Opened by an admin (OPEN NOW)', 'forced-closed': 'Closed by an admin (CLOSE NOW)' };
    const evs = d.events.filter(e => ['live', 'open', 'soon'].includes(e.status) || e.control !== 'auto');
    box.innerHTML = `<div class="card ${d.connected ? 'accent' : ''}" style="margin-top:22px">
      <div class="row"><h2 style="margin:0;flex:1">SERVER CONTROL</h2><span class="badge ${d.connected ? 'live' : 'withdrawn'}">${d.connected ? 'PLUGIN CONNECTED' : seen ? 'PLUGIN OFFLINE' : 'PLUGIN NOT SET UP'}</span></div>
      <p class="soft small">The <b>MTC Server Control</b> plugin on the Minecraft server opens and closes it by itself, using each event's <b>daily server hours</b>. At closing time it kicks players with a message and keeps them out until the next opening. <b>Staff can always join</b> (LuckPerms groups admin, dev, founder, owner, or the <code>mtc.bypass</code> permission). The server-list MOTD changes too.</p>
      ${seen ? `<p class="small">Last check-in: <b>${ago < 90 ? ago + ' seconds ago' : esc(fmt(seen.at))}</b> · ${seen.players}/${seen.max} players${seen.mc ? ' · ' + esc(seen.mc) : ''}${seen.slug ? ' · event <code>' + esc(seen.slug) + '</code>' : ''}</p>` : ''}
      ${seen && seen.backup && seen.backup.mode ? (() => { const b = seen.backup, sz = n => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
        return `<p class="small">Google Drive backups: ${b.mode === 'off' ? '<b>off</b> <span class="soft">(backup.enabled in the plugin config)</span>' : b.mode === 'unlinked' ? '<b>not linked</b> <span class="soft">(sign in to Google in Admin → Backups)</span>' : '<b>on</b>'}${b.busy ? ' · <b>backing up now…</b>' : ''}${b.okAt ? ` · last good backup <b>${esc(fmt(new Date(b.okAt).toISOString()))}</b> (${sz(b.size)})` : ''}${b.error ? ` · <span class="err">last try failed: ${esc(b.error)}</span>` : ''}</p>`; })() : ''}
      <div class="card" style="background:#0d0804;margin:12px 0"><b>👑 STAFF WHO CAN ALWAYS JOIN</b>
        <p class="soft small" style="margin:6px 0">Staff can join while the server is closed, skip the whitelist and are never kicked at closing time. Op players count too.</p>
        <p class="small" style="margin:8px 0 4px"><b>From Discord</b> <span class="soft">(admin roles and the staff role, by the Minecraft name on their website account)</span></p>
        <p class="small" style="margin:0">${d.staff.auto.length ? d.staff.auto.map(s => `<span class="badge" style="margin:2px">${esc(s.name)} <span class="soft">(${esc(s.who)})</span></span>`).join('') : '<span class="soft">Nobody yet. Staff need their Minecraft name on their website account (Account page).</span>'}</p>
        <div class="grid2" style="margin-top:10px"><div><label for="st_extra">Also these Minecraft names <span class="soft">(one per line)</span></label><textarea id="st_extra" rows="3" style="min-height:70px">${esc(d.staff.extra.join('\n'))}</textarea></div>
          <div><label for="st_groups">LuckPerms groups that are staff</label><input type="text" id="st_groups" value="${esc((d.staff.groups || []).join(', '))}" placeholder="admin, dev, founder, owner (from config.yml)"><p class="soft small" style="margin:4px 0 0">Empty = the plugin's config.yml list. Or give someone <code>mtc.bypass</code>.</p></div></div>
        <p class="small" style="margin:14px 0 4px"><b>Tag in tab and chat</b> <span class="soft">(Auto = ADMIN for ops and website admins, STAFF for the rest; pick No tag to hide it for that person)</span></p>
        <div id="st_tags" class="list">${(() => { const T = d.staff.tags || {}, seen = new Set(), rows = [];
          const add = (n, who) => { const k = n.toLowerCase(); if (!n || seen.has(k)) return; seen.add(k); rows.push([n, who]); };
          d.staff.auto.forEach(s => add(s.name, s.who + (s.admin ? ' · website admin' : ''))); d.staff.extra.forEach(n => add(n, 'extra name')); Object.keys(T).forEach(n => add(n, 'op or other'));
          return rows.map(([n, who]) => `<div class="item" style="padding:6px 10px"><div class="grow"><b>${esc(n)}</b> <span class="soft small">${esc(who)}</span></div><select data-tag="${esc(n)}" style="max-width:150px">${[['', 'Auto'], ['admin', 'ADMIN'], ['staff', 'STAFF'], ['none', 'No tag']].map(([v, l]) => `<option value="${v}"${(T[n] || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>`).join(''); })()}</div>
        <div class="row" style="gap:6px;margin-top:6px"><input type="text" id="st_tagname" placeholder="Another player (for example an op)" maxlength="20" style="max-width:260px"><button class="btn grey sm" id="st_tagadd" type="button">+ ADD</button></div>
        <button class="btn sm" id="st_save" type="button" style="margin-top:10px">SAVE STAFF</button> <span class="soft small">Tags need plugin 1.7.5.</span></div>
      ${d.whitelist ? `<div class="card" style="background:#0d0804;margin:12px 0"><div class="row" style="align-items:center"><b style="flex:1">🔒 AUTO-WHITELIST · ${esc(d.whitelist.title)}</b><span class="badge ${d.whitelist.on ? 'live' : 'withdrawn'}">${d.whitelist.on ? 'ON · ' + d.whitelist.count + ' PLAYERS' : 'OFF'}</span></div>
        <p class="soft small" style="margin:6px 0">Only players registered for this event can join (Java and Bedrock, matched by their Minecraft name), plus staff. Players taken off the list are kicked.</p>
        <div class="row" style="gap:6px">${[['', 'OFF'], ['approved', 'CONFIRMED ONLY'], ['all', 'EVERYONE REGISTERED']].map(([k, l]) => `<button class="btn sm ${d.whitelist.mode === k ? '' : 'grey'}" data-wlm="${k}">${l}</button>`).join('')}</div>
        ${d.denied && d.denied.length ? `<p class="small" style="margin:12px 0 4px"><b>Tried to join but not on the list</b> <span class="soft">(a Bedrock player whose name is different on the website shows up here: press ALLOW)</span></p>
          ${d.denied.map(x => `<div class="row" style="gap:6px;align-items:center;padding:4px 0;border-top:1px solid #2a1d12"><span style="flex:1"><b>${esc(x.name)}</b> <span class="soft small">${x.bedrock ? 'Bedrock' : 'Java'} · ${esc(fmt(x.at))}${x.count > 1 ? ' · ' + x.count + ' tries' : ''}</span></span>
            <button class="btn green sm" data-wla="${esc(x.name)}">ALLOW</button><button class="btn grey sm" data-wld="${esc(x.name)}">HIDE</button></div>`).join('')}` : ''}
        ${d.whitelist.extra.length ? `<p class="small soft" style="margin:10px 0 0">Also allowed: ${d.whitelist.extra.map(n => `<span class="badge" style="margin:2px">${esc(n)} <button class="wb-link" data-wlr="${esc(n)}" title="Remove" style="color:inherit">✕</button></span>`).join('')}</p>` : ''}
        <p class="soft small" style="margin:8px 0 0">Needs plugin 1.5.0. Add more names in the event's settings (Also allow).</p></div>` : ''}
      ${st.managed ? `<div class="card" style="background:#0d0804;margin:12px 0">
        <div class="row"><b style="flex:1">${esc(st.event.title)}</b><span class="badge ${st.open ? 'live' : 'rejected'}">${st.open ? 'OPEN' : 'CLOSED'}</span></div>
        <p class="soft small" style="margin:6px 0">${esc(WHY[st.why] || st.why)}${st.hours ? ' · daily hours ' + esc(st.hours) : ''}</p>
        <div class="small soft" style="margin-top:8px">Server list (MOTD) right now:</div>
        <div style="font-family:var(--display);font-size:11px;line-height:1.9;background:#000;border:2px solid #333;padding:10px 12px;margin-top:4px">${mcHtml(st.motd)}</div>
        ${st.open ? '' : `<details style="margin-top:8px"><summary class="small">Message players see when they are kicked or try to join</summary><div style="font-family:var(--display);font-size:10px;line-height:1.9;background:#000;border:2px solid #333;padding:10px 12px;margin-top:6px;text-align:center">${mcHtml(st.kick)}</div></details>`}
      </div>` : '<p class="msg info">No live or upcoming event, so the plugin leaves the server open.</p>'}
      ${(() => { const w = d.power; if (!w) return ''; const q = w.decision, l = w.launcher, mc = w.connected ? l.mc : '';
        const at = t => esc(fmt(t)), WY = { disabled: 'Auto off / on is turned off, so Minecraft stays on.', open: 'On: the event is open.', 'opening-soon': 'On: the event opens soon.', 'started-by-hand': 'On: started by hand' + (q.until ? ' (stays on until at least ' + at(q.until) + ')' : '') + '.', 'after-event': 'On: turns off at ' + (q.offAt ? at(q.offAt) : '') + ' if nobody is online.', 'next-is-close': 'On: the next opening is less than 2 hours away.', 'plugin-silent': 'On: waiting for the plugin to connect before it can turn off.', 'players-online': 'On: waiting until everyone, staff too, has left.', backup: 'On: waiting for a backup to finish.', 'just-left': 'On: everyone has left, waiting 2 minutes in case someone rejoins.', 'backup-first': 'On: making a backup, then it turns off.', off: mc === 'off' ? 'Off.' : 'Turning off.' };
        return `<div class="card" style="background:#0d0804;margin:12px 0"><div class="row" style="align-items:center"><b style="flex:1">AUTO OFF / ON</b><span class="badge ${mc === 'on' ? 'live' : mc ? '' : 'withdrawn'}">${mc ? 'MINECRAFT ' + ({ on: 'ON', off: 'OFF', starting: 'STARTING', stopping: 'STOPPING' })[mc] : 'LAUNCHER NOT CONNECTED'}</span></div>
          <p class="soft small" style="margin:6px 0">Turns Minecraft off after an event and on again before the next one. While it is off, the server list still shows a message.</p>
          ${w.connected ? `<p class="small"><b>${WY[q.why] || esc(q.why)}</b>${q.next && w.on ? ` Next opening: <b>${at(q.next)}</b> (${esc(q.nextTitle)}), Minecraft starts at ${at(q.onAt)}.` : w.on && !q.open ? ' No next opening is planned.' : ''}</p>` : ''}
          <div class="grid2"><div><label for="pw_before">Turn on this many minutes before opening</label><input type="number" id="pw_before" min="5" max="180" value="${w.before}"></div>
            <div><label for="pw_after">Turn off this many minutes after closing</label><input type="number" id="pw_after" min="5" max="1440" value="${w.after}"></div></div>
          <label class="check" style="margin-top:10px"><input type="checkbox" id="pw_backup"${w.backup ? ' checked' : ''}> Make a backup before turning off, after everyone has left</label>
          <p class="soft small" style="margin:2px 0 0">After an event it goes to its own Drive folder and replaces the one before it. Your normal backups are not touched.${w.drive ? '' : ' <b>Sign in to Google first</b> (World backups).'}</p>
          <div class="row" style="gap:6px;margin-top:10px"><button class="btn sm" type="button" id="pw_save">SAVE</button><button class="btn sm ${w.on ? 'grey' : 'green'}" type="button" id="pw_on">${w.on ? 'DISABLE' : 'ENABLE'}</button>
            ${w.on && w.connected ? mc === 'off' ? '<button class="btn green sm" type="button" data-pw="start">START NOW</button>' : '<button class="btn grey sm" type="button" data-pw="stop">TURN MINECRAFT OFF NOW</button>' : ''}</div>
          ${w.on && w.connected && mc === 'off' ? `<div class="small soft" style="margin-top:10px">Server list (MOTD) while off:</div><div style="font-family:var(--display);font-size:11px;line-height:1.9;background:#000;border:2px solid #333;padding:10px 12px;margin-top:4px">${mcHtml(w.motd)}</div>` : ''}
          <details style="margin-top:10px"${w.connected ? '' : ' open'}><summary class="small"><b>SET UP THE LAUNCHER</b></summary><ol class="small" style="margin:8px 0 0;padding-left:20px;line-height:1.7">
            <li>${w.jar ? '<a href="/api/admin/plugin/launcher">Download MTCLauncher.jar</a>' : 'The launcher file is missing on the website server.'} and put it in the main folder of the Minecraft server, next to the server jar.</li>
            <li>In the panel's <b>Startup</b> tab, change <b>Server Jar File</b> to <code>MTCLauncher.jar</code>. If you cannot change it: rename the server jar to <code>paper.jar</code> and the launcher to the old name of the server jar.</li>
            <li>Restart the server in the panel. This card shows the launcher within a minute.</li>
            <li>Then press <b>ENABLE</b>.</li></ol>
            <p class="soft small" style="margin:6px 0 0">Stop in the panel turns everything off, also the message and the auto start. Leave it running.</p></details></div>`; })()}
      <div id="ap_box"></div>
      ${evs.length ? `<label>Open or close by hand</label><div class="list">${evs.map(e => `<div class="item"><div class="grow"><b>${esc(e.title)}</b> <span class="soft small">${esc(e.status)}${e.hours ? ' · ' + esc(e.hours) : ' · no daily hours'}</span></div>
        <div class="row" style="gap:6px">${[['auto', 'AUTO'], ['open', 'OPEN NOW'], ['closed', 'CLOSE NOW']].map(([v, l]) => `<button class="btn sm ${e.control === v ? '' : 'grey'}" type="button" data-sc="${esc(e.id)}" data-v="${v}">${l}</button>`).join('')}</div></div>`).join('')}</div>
        <p class="soft small">AUTO follows the daily hours (and keeps the server closed while the event is not Live). OPEN NOW and CLOSE NOW stay until you press AUTO again.</p>` : ''}
      <details class="sc-setup" style="margin-top:14px"${seen ? '' : ' open'}><summary><b>SET UP THE PLUGIN</b></summary>
        <div class="sc-steps">
          <div class="sc-step"><b>1</b><div><h4>Install the plugin</h4><p>Put the jar in the Minecraft server's <code>plugins</code> folder (Paper, Purpur or Spigot 1.18+), then restart the server.</p></div>
            ${d.jar ? '<a class="btn sm" href="/api/admin/plugin/jar">DOWNLOAD .JAR</a>' : '<span class="badge rejected">FILE MISSING</span>'}</div>
          <div class="sc-step"><b>2</b><div><h4>Paste the key</h4><p>Open <code>plugins/MTCServerControl/config.yml</code> and paste this into <code>key:</code>. Keep it secret.</p>
            <div class="sc-key"><input type="password" id="sc_key" readonly value="${esc(d.key)}" aria-label="Plugin key"><button class="btn grey sm" type="button" id="sc_show">SHOW</button><button class="btn sm" type="button" id="sc_copy">COPY</button></div>
            <button class="sc-link" type="button" id="sc_new">Make a new key</button></div></div>
          <div class="sc-step"><b>3</b><div><h4>Pick the event <span class="soft small">(optional)</span></h4><p>Set <code>event:</code> to the event's slug, e.g. <code>hide-and-seek</code>. Leave it empty to follow the live event.</p></div></div>
          <div class="sc-step"><b>4</b><div><h4>Connect</h4><p>Run <code>mtcserver reload</code> in the server console. This card turns to <b>PLUGIN CONNECTED</b> in a few seconds.</p></div></div>
          <div class="sc-step"><b>5</b><div><h4>Bedrock players</h4><p>In Geyser's <code>config.yml</code> set <code>passthrough-motd: true</code> so Bedrock shows the same MOTD.</p></div></div>
        </div></details>
    </div>`;
    $('#st_tagadd').onclick = () => { const n = $('#st_tagname').value.trim(); if (!/^[.*]?[A-Za-z0-9_ ]{2,20}$/.test(n)) return toast('Type a Minecraft name.', true);
      $('#st_tags').insertAdjacentHTML('beforeend', `<div class="item" style="padding:6px 10px"><div class="grow"><b>${esc(n)}</b> <span class="soft small">new</span></div><select data-tag="${esc(n)}" style="max-width:150px"><option value="">Auto</option><option value="admin">ADMIN</option><option value="staff">STAFF</option><option value="none" selected>No tag</option></select></div>`); $('#st_tagname').value = ''; };
    $('#st_save').onclick = () => api('/api/admin/plugin/staff', { method: 'PUT', body: { extra: $('#st_extra').value, groups: $('#st_groups').value,
      tags: Object.fromEntries([...document.querySelectorAll('[data-tag]')].filter(s => s.value).map(s => [s.dataset.tag, s.value])) } }).then(() => { toast('Staff saved. The server uses it within 15 seconds.'); serverControl(box); }).catch(x => toast(x.message, true));
    const wlGo = body => api('/api/admin/events/' + d.whitelist.eventId + '/whitelist', { method: 'POST', body }).then(() => serverControl(box)).catch(x => toast(x.message, true));
    box.querySelectorAll('[data-wlm]').forEach(b => b.onclick = () => wlGo({ mode: b.dataset.wlm }).then(() => toast(b.dataset.wlm ? 'Auto-whitelist on. The server uses it within 15 seconds.' : 'Auto-whitelist off.')));
    box.querySelectorAll('[data-wla]').forEach(b => b.onclick = () => wlGo({ add: b.dataset.wla }).then(() => toast(b.dataset.wla + ' can join now (within 15 seconds).')));
    box.querySelectorAll('[data-wld]').forEach(b => b.onclick = () => wlGo({ dismiss: b.dataset.wld }));
    box.querySelectorAll('[data-wlr]').forEach(b => b.onclick = () => { if (confirm('Remove ' + b.dataset.wlr + ' from the extra names?')) wlGo({ remove: b.dataset.wlr }); });
    box.querySelectorAll('[data-sc]').forEach(b => b.onclick = () => {
      if (b.dataset.v === 'closed' && !confirm('Close the server now? Everyone except staff is kicked within a few seconds.')) return;
      api('/api/admin/events/' + b.dataset.sc + '/server-control', { method: 'PUT', body: { control: b.dataset.v } })
        .then(r => { toast(b.dataset.v === 'auto' ? 'Back to the daily hours.' : r.state.open ? 'Server opened.' : 'Server closed. Players are kicked within a few seconds.'); serverControl(box); }).catch(x => toast(x.message, true));
    });
    autoCard($('#ap_box'));
    if (d.power) {
      const times = () => ({ before: +$('#pw_before').value, after: +$('#pw_after').value, backup: $('#pw_backup').checked }), pw = (method, body, msg) => api('/api/admin/plugin/power', { method, body }).then(() => { toast(msg); serverControl(box); }).catch(x => toast(x.message, true));
      $('#pw_save').onclick = () => pw('PUT', times(), 'Saved.');
      $('#pw_on').onclick = () => pw('PUT', { ...times(), on: !d.power.on }, d.power.on ? 'Auto off / on is off. Minecraft stays on.' : 'Auto off / on is on.');
      box.querySelectorAll('[data-pw]').forEach(b => b.onclick = () => { if (b.dataset.pw === 'stop' && !confirm('Turn Minecraft off now? It waits until nobody is online, and starts again before the next opening.')) return;
        pw('POST', { action: b.dataset.pw }, b.dataset.pw === 'start' ? 'Minecraft starts within 20 seconds and stays on for at least 2 hours.' : 'Minecraft turns off when nobody is online.'); });
    }
    const k = $('#sc_key');
    $('#sc_show').onclick = e => { k.type = k.type === 'password' ? 'text' : 'password'; e.target.textContent = k.type === 'password' ? 'SHOW' : 'HIDE'; };
    $('#sc_copy').onclick = () => navigator.clipboard.writeText(k.value).then(() => toast('Key copied.'), () => toast('Copy failed. Press SHOW and copy it by hand.', true));
    $('#sc_new').onclick = () => { if (!confirm('Make a new key? The plugin stops working until you paste the new key into its config.')) return;
      api('/api/admin/plugin/new-key', { method: 'POST' }).then(() => { toast('New key made. Paste it into the plugin config.'); serverControl(box); }).catch(x => toast(x.message, true)); };
    clearTimeout(box._t); box._t = setTimeout(() => { if (!document.body.contains(box)) return; if (box.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return void (box._t = setTimeout(() => document.body.contains(box) && serverControl(box), 30000)); serverControl(box); }, 30000);
  }

  /* ---- the bot's own Discord avatar and banner ---- */
  async function botProfile(box) {
    let d; try { d = (await api('/api/admin/bot-profile')).bot; } catch (x) { box.innerHTML = `<div class="card" style="margin-top:22px"><h2 style="margin-top:0">BOT PROFILE</h2><p class="msg err">${esc(x.message)}</p></div>`; return; }
    let evs = []; try { evs = ((await api('/api/events')).events || []).filter(e => e.banner); } catch {}
    const pend = { avatar: undefined, banner: undefined };   // undefined = no change, null = remove, string = new picture
    let bannerY = 50, bannerSrc = null, avatarSrc = null;
    if (!document.getElementById('bpCss')) document.head.insertAdjacentHTML('beforeend', `<style id="bpCss">
      .bp-wrap{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:22px;align-items:start}
      .bp-prof{background:#111214;border:3px solid #000;border-radius:10px;overflow:hidden;box-shadow:0 10px 30px #0008}
      .bp-ban{aspect-ratio:17/6;background:#5865f2 center/cover no-repeat}
      .bp-av{width:92px;height:92px;border-radius:50%;border:7px solid #111214;margin:-48px 0 0 14px;background:#2b2d31 center/cover;position:relative}
      .bp-meta{padding:6px 16px 16px}.bp-meta b{display:block;font:700 19px/1.3 Archivo,sans-serif;color:#f2f3f5}
      .bp-meta span{font-size:13px;color:#b5bac1}.bp-meta em{font-style:normal;font-size:10px;font-weight:700;background:#5865f2;color:#fff;border-radius:4px;padding:1px 5px;margin-left:6px;vertical-align:2px}
      .bp-new{outline:3px dashed var(--accent);outline-offset:3px}
      .bp-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0 14px}
      @media(max-width:760px){.bp-wrap{grid-template-columns:1fr}}</style>`);
    const draw = () => {
      const ban = pend.banner === undefined ? d.banner : pend.banner, av = pend.avatar === undefined ? d.avatar : pend.avatar;
      $('#bpBan').style.backgroundImage = ban ? `url('${ban}')` : ''; $('#bpBan').style.backgroundColor = ban ? '' : (d.accent || '#5865f2');
      $('#bpBan').classList.toggle('bp-new', pend.banner !== undefined); $('#bpAv').style.backgroundImage = av ? `url('${av}')` : ''; $('#bpAv').classList.toggle('bp-new', pend.avatar !== undefined);
      const changes = Object.keys(pend).filter(k => pend[k] !== undefined);
      $('#bpSave').disabled = !changes.length; $('#bpSave').textContent = changes.length ? 'SAVE ' + changes.map(k => k.toUpperCase()).join(' + ') : 'NOTHING TO SAVE';
      $('#bpUndo').hidden = !changes.length; $('#bpY').closest('label').hidden = !bannerSrc;
    };
    // fit a picture into a box (cover), like Discord shows it; GIFs keep their animation and are sent as they are
    const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That picture could not be opened.')); i.src = src; });
    const crop = async (src, W, H, y = 50) => { const i = await loadImg(src), c = document.createElement('canvas'); c.width = W; c.height = H;
      const k = Math.max(W / i.width, H / i.height), w = i.width * k, h = i.height * k; c.getContext('2d').drawImage(i, (W - w) / 2, (H - h) * (y / 100), w, h);
      const png = c.toDataURL('image/png'); return png.length < 7.5e6 ? png : c.toDataURL('image/jpeg', .9); };
    const readFile = f => new Promise((ok, no) => { if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return no(new Error('Pick a PNG, JPG, WEBP or GIF picture.'));
      if (f.size > 10 * 1024 * 1024) return no(new Error('That picture is over 10 MB.')); const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
    const setBanner = async () => { pend.banner = /^data:image\/gif/.test(bannerSrc) ? bannerSrc : await crop(bannerSrc, 1360, 480, bannerY); draw(); };

    box.innerHTML = `<div class="card" style="margin-top:22px"><div class="row"><h2 style="margin:0;flex:1">BOT PROFILE</h2><span class="badge live">${esc(d.name)}</span></div>
      <p class="soft small">The picture and banner of the MTC bot in Discord. New pictures are cropped to Discord's shapes (avatar 1024×1024, banner 680×240 at 17:6). Animated GIFs are kept as they are. <b>Discord lets a bot change these only a few times an hour.</b></p>
      <div class="bp-wrap">
        <div><div class="bp-prof"><div class="bp-ban" id="bpBan"></div><div class="bp-av" id="bpAv"></div><div class="bp-meta"><b>${esc(d.name)}<em>APP</em></b><span>${esc(d.username)}</span></div></div>
          <p class="soft small" style="margin-top:8px">Preview. Dashed outline = not saved yet.</p></div>
        <div>
          <label>Avatar</label><div class="bp-row"><label class="btn grey sm" style="margin:0">CHOOSE PICTURE<input type="file" id="bpAvF" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label></div>
          <label>Banner</label><div class="bp-row"><label class="btn grey sm" style="margin:0">CHOOSE PICTURE<input type="file" id="bpBanF" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>
            ${evs.length ? `<select id="bpEv" style="width:auto;max-width:260px"><option value="">…or use an event banner</option>${evs.map(e => `<option value="${esc(e.banner)}">${esc(e.title)}</option>`).join('')}</select>` : ''}
            ${d.banner ? '<button class="btn ghost sm" type="button" id="bpBanX">REMOVE BANNER</button>' : ''}</div>
          <label hidden>Banner position (up / down) <input type="range" id="bpY" min="0" max="100" value="50"></label>
          <div class="row" style="gap:8px;margin-top:10px"><button class="btn" type="button" id="bpSave" disabled>NOTHING TO SAVE</button><button class="btn ghost sm" type="button" id="bpUndo" hidden>UNDO</button></div>
        </div>
      </div></div>`;
    draw();
    const fail = x => toast(x.message || String(x), true);
    $('#bpAvF').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try { avatarSrc = await readFile(f); pend.avatar = /^data:image\/gif/.test(avatarSrc) ? avatarSrc : await crop(avatarSrc, 1024, 1024); draw(); } catch (x) { fail(x); } };
    $('#bpBanF').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try { bannerSrc = await readFile(f); bannerY = 50; $('#bpY').value = 50; await setBanner(); } catch (x) { fail(x); } };
    if ($('#bpEv')) $('#bpEv').onchange = async e => { if (!e.target.value) return;
      try { const blob = await (await fetch(e.target.value)).blob(); bannerSrc = await readFile(new File([blob], 'b', { type: blob.type })); bannerY = 50; $('#bpY').value = 50; await setBanner(); } catch (x) { fail(x); } };
    $('#bpY').oninput = () => { bannerY = +$('#bpY').value; clearTimeout(botProfile.t); botProfile.t = setTimeout(() => setBanner().catch(fail), 60); };
    if ($('#bpBanX')) $('#bpBanX').onclick = () => { bannerSrc = null; pend.banner = null; draw(); };
    $('#bpUndo').onclick = () => { pend.avatar = undefined; pend.banner = undefined; bannerSrc = avatarSrc = null; if ($('#bpEv')) $('#bpEv').value = ''; draw(); };
    $('#bpSave').onclick = async () => {
      const body = {}; for (const k of ['avatar', 'banner']) if (pend[k] !== undefined) body[k] = pend[k];
      if (!confirm(`Change the bot's ${Object.keys(body).join(' and ')} in Discord now?`)) return;
      $('#bpSave').disabled = true; $('#bpSave').textContent = 'SAVING...';
      try { await api('/api/admin/bot-profile', { method: 'PUT', body }); toast('Saved. Discord can take a minute to show it everywhere.'); botProfile(box); }
      catch (x) { fail(x); draw(); }
    };
  }

  /* ---- seasonal theme: snow, Diwali lights, Pongal petals... ---- */
  async function seasonCard(box) {
    let d; try { d = await api('/api/admin/theme'); } catch { return; }
    const DESC = { winter: 'Falling snow, a snowy edge on the menu', christmas: 'Snow and blinking lights', newyear: 'Fireworks, confetti and lights', pongal: 'Marigold petals and a warm sun',
      diwali: 'Rising sparks, fireworks and diya lamps', halloween: 'Bats and embers', monsoon: 'Rain' };
    const COL = { winter: '#9fd3ff', christmas: '#30d158', newyear: '#ffd60a', pongal: '#ff9f1c', diwali: '#ffb627', halloween: '#9d4edd', monsoon: '#64a8ff' };
    const tile = (k, name, sub, col) => `<button type="button" class="th-tile${d.mode === k ? ' on' : ''}" data-th="${k}" style="--c:${col}"><b>${esc(name)}</b><small>${esc(sub)}</small>${k !== 'auto' && k !== 'off' ? `<a href="/?season=${k}" target="_blank" rel="noopener" data-prev>PREVIEW</a>` : ''}</button>`;
    if (!document.getElementById('thCss')) document.head.insertAdjacentHTML('beforeend', `<style id="thCss">
      .th-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;margin-top:12px}
      .th-tile{position:relative;text-align:left;display:grid;gap:4px;padding:12px 12px 12px 16px;background:#0d0804;border:3px solid #000;color:var(--ink);cursor:pointer;box-shadow:inset 4px 0 0 var(--c)}
      .th-tile b{font:10px/1.5 var(--display);letter-spacing:.04em}.th-tile small{font-size:13px;color:var(--soft);line-height:1.4}
      .th-tile.on{outline:3px solid var(--accent);outline-offset:-3px;background:#1d130a}.th-tile.on b::after{content:" ✓";color:var(--accent)}
      .th-tile a{justify-self:start;margin-top:4px;font:7px var(--display);color:var(--soft);text-decoration:underline}.th-tile a:hover{color:var(--accent)}</style>`);
    const autoName = d.auto ? d.themes[d.auto] : 'nothing';
    box.innerHTML = `<div class="card" style="margin-top:22px"><div class="row"><h2 style="margin:0;flex:1">SEASONAL THEME</h2><span class="badge ${d.active ? 'live' : 'withdrawn'}">${d.active ? 'SHOWING: ' + esc(d.themes[d.active].toUpperCase()) : 'OFF'}</span></div>
      <p class="soft small">Pixel effects over the whole website for the time of year. They never block clicks, pause when the tab is hidden, and visitors can turn them off with a small button. People who ask their device for less motion get the decorations without moving parts.</p>
      <div class="th-grid">
        ${tile('auto', 'AUTO (BY DATE)', `Today: ${autoName}. New Year, Pongal, Diwali, Christmas, Halloween, then Winter (Dec–Feb) or Monsoon (mid Oct–Nov).`, '#f7931e')}
        ${Object.entries(d.themes).map(([k, n]) => tile(k, n.toUpperCase(), DESC[k] || '', COL[k] || '#888')).join('')}
        ${tile('off', 'OFF', 'No seasonal effects', '#555')}
      </div></div>`;
    box.querySelectorAll('[data-th]').forEach(b => b.onclick = e => {
      if (e.target.closest('[data-prev]')) return;   // the preview link opens the home page with that season
      api('/api/admin/theme', { method: 'PUT', body: { mode: b.dataset.th } }).then(r => { toast(r.active ? `Showing ${d.themes[r.active]} on the website.` : 'Seasonal effects are off.'); seasonCard(box); }).catch(x => toast(x.message, true));
    });
  }

  /* ---- REMIND: DM the members who have not voted (poll) or not registered (event). Optional message with placeholders. */
  async function remindBox(box, kind, id) {
    let meta = null; try { meta = await api('/api/admin/discord/meta'); } catch (x) { return toast(x.message, true); }
    const isPoll = kind === 'poll';
    const PH = isPoll ? ['{name}', '{mention}', '{poll_question}', '{closes}', '{poll_link}'] : ['{name}', '{mention}', '{event}', '{starts}', '{slots_left}', '{event_link}'];
    box.innerHTML = `<div style="margin-top:12px;border:2px solid #000;background:#140d07;padding:12px">
      <b>🔔 ${isPoll ? 'Remind members who have not voted yet' : 'Remind members who have not registered yet'}</b>
      <p class="soft small" style="margin:4px 0 10px">Each one gets a Discord DM with a ${isPoll ? '"Vote now"' : '"Register"'} button.${isPoll ? ' Only members allowed to vote (the poll\'s "who can vote" rule) are counted.' : ''}</p>
      ${isPoll ? '' : `<label>Who should register</label><div class="row" style="gap:8px"><select class="rm-aud" style="max-width:260px"><option value="creators">Members with the Creator role</option><option value="members">Everyone in the MTC Discord</option><option value="role">Members with a role…</option></select>
        <select class="rm-role" style="max-width:220px" hidden>${meta.roles.map(r => `<option value="${r.id}">@${esc(r.name)}</option>`).join('')}</select></div>`}
      <label style="margin-top:8px">Message <span class="soft">(optional: empty = a ready-made reminder)</span></label>
      <textarea class="rm-msg" rows="3" maxlength="1500" placeholder="${isPoll ? 'Hi {name}! We still need your vote on {poll_question}. Voting closes {closes}.' : 'Hi {name}! Registration for {event} is open ({slots_left} slots left). See you there!'}"></textarea>
      <p class="soft small" style="margin:4px 0">${PH.map(t => `<code class="rm-ph" style="cursor:pointer">${t}</code>`).join(' ')}</p>
      <label class="check"><input type="checkbox" class="rm-skip" checked> Skip members already reminded in the last 12 hours</label>
      <div class="rm-prev soft small" style="margin-top:8px">Counting…</div>
      <div class="row" style="margin-top:10px"><button class="btn sm" type="button" data-rmgo disabled>🔔 SEND REMINDERS</button></div><div class="rm-job"></div></div>`;
    const $q = s => box.querySelector(s), ta = $q('.rm-msg');
    const body = () => ({ kind, id, message: ta.value, skipRecent: $q('.rm-skip').checked, ...(isPoll ? {} : { audience: $q('.rm-aud').value, roleId: $q('.rm-role').value }) });
    let t = 0, count = 0;
    const show = () => { clearTimeout(t); t = setTimeout(() => api('/api/admin/remind/preview', { method: 'POST', body: body() }).then(r => {
      count = r.count; $q('[data-rmgo]').disabled = !r.count;
      $q('.rm-prev').innerHTML = r.count ? `<b style="color:var(--ink)">${r.count}</b> member${r.count === 1 ? '' : 's'} will get it${r.skipped ? ` (${r.skipped} skipped: reminded recently)` : ''}: ${esc(r.sample.join(', '))}${r.count > r.sample.length ? '…' : ''}
        <div style="white-space:pre-wrap;background:#0d0804;border:2px solid #000;padding:8px 10px;margin-top:6px;color:var(--ink)">${esc(r.text)}</div>`
        : `Nobody to remind: ${r.skipped ? 'everyone left was reminded in the last 12 hours' : isPoll ? 'everyone allowed to vote has voted' : 'everyone has registered'}.`;
    }).catch(x => { $q('.rm-prev').textContent = x.message; $q('[data-rmgo]').disabled = true; }), 300); };
    ta.oninput = show; $q('.rm-skip').onchange = show;
    if (!isPoll) { $q('.rm-aud').onchange = () => { $q('.rm-role').hidden = $q('.rm-aud').value !== 'role'; show(); }; $q('.rm-role').onchange = show; }
    box.querySelectorAll('.rm-ph').forEach(c => c.onclick = () => { const s = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, s) + c.textContent + ta.value.slice(ta.selectionEnd ?? s); ta.focus(); show(); });
    show();
    $q('[data-rmgo]').onclick = async () => {
      if (!confirm(`Send a reminder DM to ${count} member${count === 1 ? '' : 's'}? It takes about ${Math.ceil(count * 1.1 / 60)} min.`)) return;
      const btn = $q('[data-rmgo]'); btn.disabled = true;
      let r; try { r = await api('/api/admin/remind', { method: 'POST', body: body() }); } catch (x) { btn.disabled = false; return toast(x.message, true); }
      toast('Sending reminders…');
      const jb = $q('.rm-job'), tick = async () => {
        let j; try { j = (await api('/api/admin/messages/jobs/' + r.job.id)).job; } catch { jb.innerHTML = '<p class="msg ok small" style="margin-top:8px">Reminders sent.</p>'; return; }
        jb.innerHTML = `<p class="small" style="margin-top:8px">${j.done ? '✅ Done:' : '⏳ Sending:'} ${j.sent} of ${j.total} sent${j.failed ? `, ${j.failed} could not be delivered (DMs closed)` : ''}.</p>`;
        if (!j.done) setTimeout(tick, 2000); else show();
      }; tick();
    };
  }

  function wbCss() {
    if (!document.getElementById('wb-css')) document.head.insertAdjacentHTML('beforeend', `<style id="wb-css">
      .lv-root{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:18px}.lv-root>*{grid-column:1/-1;min-width:0}.lv-root>.lv-half{grid-column:auto}@media(max-width:1050px){.lv-root>.lv-half{grid-column:1/-1}}
      .wb-step{display:grid;grid-template-columns:30px minmax(0,1fr);gap:12px;padding:12px 14px;background:#0d0804;border:3px solid #000;margin-top:10px}
      .wb-step>b{display:grid;place-items:center;width:30px;height:30px;background:var(--accent,#f7931e);color:#000;font:12px var(--display);border:2px solid #000}
      .wb-step.ok>b{background:#3c8527;color:#fff}.wb-step h4{margin:4px 0 6px;font:11px/1.6 var(--display)}
      .wb-step p{margin:4px 0;font-size:14px;color:var(--soft);overflow-wrap:anywhere}
      .wb-code{font:22px var(--display);letter-spacing:.12em;background:#000;border:3px solid var(--accent,#f7931e);padding:10px 14px;display:inline-block;margin:6px 0}
      .wb-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;padding:12px 14px;background:#0d0804;border:3px solid #000;margin-top:8px}
      .wb-item .chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.wb-item .chips span{font-size:12px;background:#1f150c;border:1px solid #3a2a1a;padding:1px 7px}
      .wb-item .acts{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
      .wb-link{background:none;border:0;padding:0;color:var(--accent,#f7931e);text-decoration:underline;cursor:pointer;font:inherit}
      @media(max-width:640px){.wb-item{grid-template-columns:1fr}.wb-item .acts{justify-content:flex-start}}
    </style>`);
  }
  /* ---- Minecraft world backups on Google Drive: Google app, sign-in, folder, schedule, list, restore ---- */
  async function worldBackups(box) {
    wbCss();
    let d; try { d = await api('/api/admin/drive'); } catch (x) { box.innerHTML = `<div class="card"><h2>MINECRAFT SERVER BACKUPS</h2><p class="msg err">${esc(x.message)}</p></div>`; return; }
    const sz = n => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB';
    const pl = d.plugin, bk = (pl.seen && pl.seen.backup) || {}, set = d.settings;
    const appOk = d.app.clientId && d.app.hasSecret, editApp = box._editApp || !appOk;
    const busy = bk.busy || d.pending.length || d.restoring || d.signin;
    const step = (n, ok, title, body) => `<div class="wb-step${ok ? ' ok' : ''}"><b>${ok ? '✓' : n}</b><div><h4>${title}</h4>${body}</div></div>`;
    const appBody = editApp ? `<p>In <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud → Credentials</a> make an <b>OAuth client ID</b> of type <b>TVs and Limited Input devices</b>, and turn on the <b>Google Drive API</b>. Then upload its JSON file, or paste the ID and secret.</p>
        <div class="row" style="margin-top:8px"><label class="btn grey sm" style="margin:0;cursor:pointer">UPLOAD THE CLIENT JSON FILE<input type="file" id="wb_json" accept=".json,application/json" hidden></label></div>
        <div class="grid2" style="margin-top:8px"><div><label for="wb_id">Client ID</label><input type="text" id="wb_id" value="${esc(d.app.clientId)}" placeholder="....apps.googleusercontent.com" autocomplete="off"></div>
        <div><label for="wb_secret">Client secret</label><input type="password" id="wb_secret" placeholder="${d.app.hasSecret ? 'Saved (type to change)' : 'GOCSPX-...'}" autocomplete="new-password"></div></div>
        <div class="row" style="margin-top:8px"><button class="btn sm" id="wb_saveapp">SAVE</button>${appOk ? '<button class="btn grey sm" id="wb_cancelapp">CANCEL</button>' : ''}</div>`
      : `<p>Client <code>…${esc(d.app.clientId.slice(-38))}</code> · secret saved. <button class="wb-link" id="wb_editapp" style="margin:0">Change</button></p>`;
    const signBody = !appOk ? '<p>Save the Google app first.</p>'
      : d.signin ? `<p>Open <a href="${esc(d.signin.url)}" target="_blank" rel="noopener"><b>${esc(d.signin.url.replace(/^https?:\/\//, ''))}</b></a> and type this code, then allow access:</p><div class="wb-code">${esc(d.signin.code)}</div>
          ${d.signin.error ? `<p class="err">${esc(d.signin.error)}</p>` : '<p class="small">This page updates by itself when you are done.</p>'}`
      : d.linked ? `<p>Signed in${d.linkedBy ? ' (on ' + esc(d.linkedBy) + (d.linkedAt ? ', ' + esc(fmt(d.linkedAt)) : '') + ')' : ''}. The plugin can only see the files it makes itself, nothing else in the Drive. <button class="wb-link" id="wb_signout" style="margin:0">Sign out</button></p>`
      : '<p>Sign in with the Google account whose Drive should keep the backups.</p><button class="btn sm" id="wb_signin">SIGN IN WITH GOOGLE</button>';
    const folderBody = !d.linked ? '<p>Sign in first.</p>' : `<p>Backups go to <b>📁 ${esc(d.folder ? d.folder.name : 'MTC Backups')}</b> in the Drive. <button class="wb-link" id="wb_folder" style="margin:0">Change folder</button></p><div id="wb_folders"></div>`;
    const t = set || { enabled: bk.mode === 'on', what: 'server', mode: 'every', everyHours: 6, times: [], afterClose: true, keep: 10 };
    const schedBody = `<label class="check"><input type="checkbox" id="wb_on"${t.enabled ? ' checked' : ''}> Take backups</label>
      <div class="row" style="gap:16px;margin-top:6px;align-items:center"><span>Back up:</span><label class="check" style="margin:0"><input type="radio" name="wb_what" value="server"${t.what !== 'worlds' ? ' checked' : ''}> The whole server <span class="soft small">(worlds, plugins and their data, configs)</span></label>
        <label class="check" style="margin:0"><input type="radio" name="wb_what" value="worlds"${t.what === 'worlds' ? ' checked' : ''}> Worlds only</label></div>
      <div class="row" style="gap:16px;margin-top:6px;align-items:center"><label class="check" style="margin:0"><input type="radio" name="wb_mode" value="every"${t.mode !== 'times' ? ' checked' : ''}> Every</label>
        <input type="number" id="wb_every" min="0" max="168" step="0.5" value="${t.everyHours || 6}" style="width:80px" aria-label="Hours between backups"> hours</div>
      <div class="row" style="gap:16px;margin-top:6px;align-items:center"><label class="check" style="margin:0"><input type="radio" name="wb_mode" value="times"${t.mode === 'times' ? ' checked' : ''}> Every day at</label>
        <input type="text" id="wb_times" value="${esc((t.times || []).join(', '))}" placeholder="06:00, 18:00" style="max-width:220px" aria-label="Times of day"> <span class="soft small">24-hour, India time</span></div>
      <label class="check" style="margin-top:6px"><input type="checkbox" id="wb_after"${t.afterClose ? ' checked' : ''}> Also 1 minute after the server closes for the day</label>
      <div class="row" style="align-items:center;margin-top:6px">Keep the newest <input type="number" id="wb_keep" min="1" max="100" value="${t.keep || 10}" style="width:80px" aria-label="Backups to keep"> backups <span class="soft small">(older ones are deleted)</span></div>
      <div class="row" style="margin-top:8px"><button class="btn sm" id="wb_savesched">SAVE SCHEDULE</button>${set ? '' : '<span class="soft small">Not saved yet: the plugin uses its config.yml until you save.</span>'}</div>`;
    const fileCard = f => `<div class="wb-item"><div><b style="overflow-wrap:anywhere">${esc(f.name.replace(/\.zip$/i, ''))}</b>
        <div class="chips"><span>${f.kind === 'server' ? '📁 Whole server' : '🌍 Worlds only'}</span>${f.event ? `<span>🎮 ${esc(f.event)}${+f.day ? ' · Day ' + esc(f.day) : ''}</span>` : ''}${f.reason ? `<span>${/close/.test(f.reason) ? '⏰' : /^by /.test(f.reason) ? '👤' : '⏰'} ${esc(f.reason)}</span>` : ''}<span>${esc(fmt(f.at))}</span><span>${sz(f.size)}</span>${f.worlds ? `<span>🌍 ${esc(f.worlds)}</span>` : ''}</div></div>
      <div class="acts"><button class="btn sm" data-wbr="${esc(f.id)}" data-n="${esc(f.name)}">RESTORE</button><a class="btn grey sm" href="/api/admin/drive/backups/${encodeURIComponent(f.id)}/download">DOWNLOAD</a>
        <a class="btn grey sm" href="https://drive.google.com/file/d/${encodeURIComponent(f.id)}/view" target="_blank" rel="noopener">DRIVE</a><button class="btn red sm" data-wbd="${esc(f.id)}" data-n="${esc(f.name)}">DELETE</button></div></div>`;
    const status = [
      ...(d.problems || []).map(p => `<p class="msg err">⚠️ <b>${esc(p.title)}</b> <span class="small">(since ${esc(fmt(p.at))})</span></p>`),
      d.restoring ? `<p class="msg info">✅ Restoring <b>${esc(d.restoring.name)}</b>: the server downloaded it and is restarting. <b>If the server stays off, press START in Pterodactyl.</b> The files are put back while it starts.${/whole server/i.test(d.restoring.msg || '') ? ' A whole-server restore stops the server once more right after (so plugins load the restored files): press START again if needed.' : ''}</p>` : '',
      d.lastRestore ? `<p class="msg ${d.lastRestore.ok ? 'ok' : 'err'}">${d.lastRestore.ok ? '✅ Restored' : '❌ Restore failed for'} <b>${esc(d.lastRestore.name)}</b> (${esc(fmt(d.lastRestore.at))})${d.lastRestore.ok ? (d.lastRestore.server ? ': whole server, ' + d.lastRestore.files + ' files' : d.lastRestore.worlds ? ': ' + esc(d.lastRestore.worlds) : '') + '. What was there before is kept in <code>plugins/MTCServerControl/restore/previous</code>.' : ': ' + esc(d.lastRestore.error) + '. The old worlds were put back.'}</p>` : '',
      bk.busy ? `<p class="msg info">⏳ The server is busy: <b>${esc(bk.progress || 'working')}</b>…</p>` : '',
      ...d.pending.map(c => `<p class="msg info">⌛ ${c.type === 'restore' ? 'Restore of <b>' + esc(c.name) + '</b>' : 'Backup now'} is waiting for the server to pick it up (${esc(fmt(c.at))}).</p>`),
      bk.error ? `<p class="msg err">Last backup failed: ${esc(bk.error)}</p>` : ''].join('');
    box.innerHTML = `<div class="card ${d.linked ? 'accent' : ''}"><div class="row"><h2 style="margin:0;flex:1">MINECRAFT SERVER BACKUPS</h2>
        <span class="badge ${pl.connected ? 'live' : 'withdrawn'}">${pl.connected ? 'SERVER CONNECTED' + (pl.seen.v ? ' · ' + esc(pl.seen.v) : '') : 'SERVER OFFLINE'}</span></div>
      <p class="soft small">Saved to Google Drive by the MTC plugin. Set everything here once: every server with the plugin and the website key gets it automatically, so a new server needs no sign-in.</p>
      ${step(1, appOk && !editApp, 'GOOGLE APP', appBody)}${step(2, d.linked, 'GOOGLE SIGN-IN', signBody)}${step(3, d.linked && d.folder, 'FOLDER', folderBody)}${step(4, set && set.enabled, 'SCHEDULE', schedBody)}
      <h3 style="margin-top:22px">SNAPSHOTS</h3>${status}
      <div class="row"><button class="btn" id="wb_now"${d.linked ? '' : ' disabled'}>BACKUP NOW</button>${bk.okAt ? `<span class="soft small">Last good backup ${esc(fmt(new Date(bk.okAt).toISOString()))} (${sz(bk.size)})</span>` : ''}</div>
      ${d.listError ? `<p class="msg err">${esc(d.listError)}</p>` : ''}
      ${d.files.some(f => f.beforeOff) ? `<p class="small" style="margin:0 0 6px"><b>Before auto off</b> <span class="soft">(newest only)</span></p>${d.files.filter(f => f.beforeOff).map(fileCard).join('')}<p class="small" style="margin:14px 0 6px"><b>Normal backups</b></p>` : ''}${d.files.some(f => !f.beforeOff) ? d.files.filter(f => !f.beforeOff).map(fileCard).join('') : `<p class="soft">${d.linked ? 'No backups in this folder yet.' : 'Sign in to Google to see the backups.'}</p>`}
      ${d.log.length ? `<details style="margin-top:12px"><summary class="small">Recent button results</summary>${d.log.slice(0, 8).map(l => `<p class="small ${l.ok ? '' : 'err'}">${l.ok ? '✓' : '✗'} ${esc(fmt(l.done))} · ${l.type === 'restore' ? 'Restore ' + esc(l.name) : 'Backup now'} (by ${esc(l.by)}): ${esc(l.msg)}</p>`).join('')}</details>` : ''}
      <details style="margin-top:12px"><summary><b>LOST THE SERVER? RESTORE ON A NEW ONE</b></summary><div class="sc-steps">
        <div class="wb-step"><b>1</b><div><p>Make a new Minecraft server (same Paper version or newer) and put <b>MTCServerControl 1.3.0+</b> in its <code>plugins</code> folder. <a href="/api/admin/plugin/jar">Download the .jar</a></p></div></div>
        <div class="wb-step"><b>2</b><div><p>Start it once, then in <code>plugins/MTCServerControl/config.yml</code> set <code>site</code> and paste the <b>key</b> from Events → Server control. Run <code>mtcserver reload</code>.</p></div></div>
        <div class="wb-step"><b>3</b><div><p>This card shows <b>SERVER CONNECTED</b>. Press <b>RESTORE</b> on a snapshot. The server downloads it and restarts; if it stays off, press <b>START</b> in Pterodactyl.</p></div></div>
      </div><p class="soft small">A whole-server backup has the worlds, plugins with their data, configs and the server jar (not Paper's download caches or logs). The new server keeps its own port and IP from the panel. The plugin keeps the new server's key and its own newer jar.</p></details></div>`;

    const again = (ms) => { clearTimeout(box._t); box._t = setTimeout(() => { if (document.body.contains(box) && (busy || !box.contains(document.activeElement))) worldBackups(box); }, ms); };
    const run = (p, ok) => p.then(r => { if (ok) toast(typeof ok === 'function' ? ok(r) : ok); worldBackups(box); }).catch(x => toast(x.message, true));
    const q = s => box.querySelector(s);
    if (q('#wb_editapp')) q('#wb_editapp').onclick = () => { box._editApp = true; worldBackups(box); };
    if (q('#wb_cancelapp')) q('#wb_cancelapp').onclick = () => { box._editApp = false; worldBackups(box); };
    if (q('#wb_json')) q('#wb_json').onchange = e => { const f = e.target.files[0]; if (!f) return; f.text().then(txt => {
      let j; try { j = JSON.parse(txt); } catch { return toast('That file is not JSON.', true); }
      const c = j.installed || j.web || j; if (!c.client_id) return toast('No client_id in that file.', true);
      q('#wb_id').value = c.client_id; q('#wb_secret').value = c.client_secret || ''; toast('Read the file. Press SAVE.'); }); };
    if (q('#wb_saveapp')) q('#wb_saveapp').onclick = () => { box._editApp = false; run(api('/api/admin/drive/app', { method: 'PUT', body: { clientId: q('#wb_id').value, clientSecret: q('#wb_secret').value } }), 'Google app saved.'); };
    if (q('#wb_signin')) q('#wb_signin').onclick = () => run(api('/api/admin/drive/signin', { method: 'POST' }));
    if (q('#wb_signout')) q('#wb_signout').onclick = () => { if (confirm('Sign out of Google? Backups stop until someone signs in again. The backups already in Drive stay there.')) run(api('/api/admin/drive/signout', { method: 'POST' }), 'Signed out.'); };
    if (q('#wb_folder')) q('#wb_folder').onclick = () => { const fb = q('#wb_folders'); fb.innerHTML = '<p class="soft small">Loading folders…</p>';
      api('/api/admin/drive/folders').then(r => {
        fb.innerHTML = `${r.folders.length ? `<div class="list">${r.folders.map(f => `<div class="item"><span class="grow">📁 ${esc(f.name)} <span class="soft small">${esc(fmt(f.at))}</span></span>${f.id === r.current ? '<span class="badge live">IN USE</span>' : `<button class="btn grey sm" data-wbf="${esc(f.id)}">USE</button>`}</div>`).join('')}</div>` : ''}
          <p class="soft small">Google only lets the plugin see folders it made itself, so these are the folders made from here or by the plugin. To use a new one:</p>
          <div class="row"><input type="text" id="wb_newf" placeholder="New folder name, e.g. MTC Season 2" maxlength="100" style="max-width:280px"><button class="btn sm" id="wb_mkf">MAKE AND USE</button></div>`;
        fb.querySelectorAll('[data-wbf]').forEach(b => b.onclick = () => run(api('/api/admin/drive/folder', { method: 'POST', body: { id: b.dataset.wbf } }), 'Folder changed. New backups go there.'));
        q('#wb_mkf').onclick = () => run(api('/api/admin/drive/folder', { method: 'POST', body: { name: q('#wb_newf').value } }), r2 => `Made 📁 ${r2.folder.name}. New backups go there.`);
      }).catch(x => { fb.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; }); };
    q('#wb_savesched').onclick = () => run(api('/api/admin/drive/settings', { method: 'PUT', body: { enabled: q('#wb_on').checked, what: (box.querySelector('[name=wb_what]:checked') || {}).value, mode: (box.querySelector('[name=wb_mode]:checked') || {}).value, everyHours: q('#wb_every').value, times: q('#wb_times').value, afterClose: q('#wb_after').checked, keep: q('#wb_keep').value } }), 'Schedule saved. The server uses it within 15 seconds.');
    q('#wb_now').onclick = () => run(api('/api/admin/drive/command', { method: 'POST', body: { type: 'backup' } }), 'Asked the server for a backup. It starts within 15 seconds.');
    box.querySelectorAll('[data-wbr]').forEach(b => b.onclick = () => {
      const t2 = prompt(`Restore "${b.dataset.n}"?\n\nThe Minecraft server kicks everyone, downloads this backup and restarts with it (a whole-server backup also puts back plugins and configs, then restarts once more). What is there now is kept in plugins/MTCServerControl/restore/previous until the next restore.\n\nType RESTORE to go on.`);
      if (t2 && t2.trim().toUpperCase() === 'RESTORE') run(api('/api/admin/drive/command', { method: 'POST', body: { type: 'restore', fileId: b.dataset.wbr, name: b.dataset.n } }), 'Restore sent. The server picks it up within 15 seconds.');
    });
    box.querySelectorAll('[data-wbd]').forEach(b => b.onclick = () => { if (confirm(`Delete "${b.dataset.n}" from Google Drive? It goes to the Drive bin.`)) run(api('/api/admin/drive/backups/' + encodeURIComponent(b.dataset.wbd), { method: 'DELETE' }), 'Deleted.'); });
    again(busy ? 5000 : 30000);
  }


  /* ---- Discord <-> Minecraft chat bridge (like DiscordSRV) ---- */
  async function chatBridge(box) {
    let d, meta; try { [d, meta] = await Promise.all([api('/api/admin/bridge'), api('/api/admin/discord/meta').catch(() => ({ channels: [] }))]); }
    catch (x) { box.innerHTML = `<div class="card" style="margin-top:22px"><h2>DISCORD CHAT</h2><p class="msg err">${esc(x.message)}</p></div>`; return; }
    let cat = null, opts = '<option value="">Pick a channel</option>';
    for (const c of meta.channels || []) { if (c.category !== cat) { if (cat !== null) opts += '</optgroup>'; cat = c.category; opts += `<optgroup label="${esc(cat || 'No category')}">`; }
      opts += `<option value="${c.id}"${c.id === d.channel ? ' selected' : ''}>${c.news ? '📢' : '#'} ${esc(c.name)}</option>`; }
    if (cat !== null) opts += '</optgroup>';
    const ck = (id, on, label) => `<label class="check"><input type="checkbox" id="${id}"${on ? ' checked' : ''}> ${label}</label>`;
    wbCss();
    box.innerHTML = `${d.webhookError ? `<p class="msg info small">${esc(d.webhookError)}</p>` : ''}
      ${d.noContent ? '<p class="msg err small">Discord does not give the bot the text of messages, so Discord → Minecraft cannot work. In the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord Developer Portal</a> → your bot → <b>Bot</b>, turn on <b>Message Content Intent</b>, then restart the website.</p>' : ''}
      <div class="lv-root" style="margin-top:4px">
      <div class="card lv-half ${d.enabled ? 'accent' : ''}"><div class="row"><h2 style="margin:0;flex:1">CHAT BRIDGE</h2><span class="badge ${d.enabled ? 'live' : 'withdrawn'}">${d.enabled ? 'ON' : 'OFF'}</span></div>
        <p class="soft small">Like DiscordSRV: Minecraft chat shows up in a Discord channel (as each player, with their head), and messages there show up in the game.</p>
        ${ck('br_on', d.enabled, '<b>Turn the chat bridge on</b>')}
        <label for="br_ch">Channel</label><select id="br_ch">${opts}</select>
        <p class="small" style="margin:14px 0 2px"><b>Also post</b></p>
        ${ck('br_tomc', d.toMc, 'Discord messages go to the Minecraft chat')}
        ${ck('br_jl', d.joinLeave, 'Players joining and leaving')}
        ${ck('br_dt', d.deaths, 'Deaths and advancements (short line)')}
        ${ck('br_ss', d.startStop, 'Server online / stopped / went offline')}
        ${d.channel ? `<p class="soft small" style="margin:10px 0 0">${d.webhook ? '✓ Posts as each player (webhook)' : 'Posts as the bot (give it Manage Webhooks to post as each player)'}</p>` : ''}</div>
      <div class="card lv-half"><h2>☠ DEATH LOG <span class="soft small" style="font-family:inherit">staff only</span></h2>
        <p class="soft small">Every death in full for the staff: coordinates, dimension, killer and weapon, items dropped, XP, a teleport command and a Give items back button. Works even with the chat bridge off. Use a private staff channel.</p>
        <label for="br_dl">Channel</label><select id="br_dl">${opts.replace('Pick a channel', 'Off').replace(/ selected/g, '').replace(`value="${d.deathChannel}"`, `value="${d.deathChannel}" selected`)}</select></div>
      </div>
      <div class="row" style="margin-top:4px"><button class="btn" id="br_save">SAVE</button><button class="btn grey" id="br_test"${d.channel ? '' : ' disabled'}>SEND A TEST TO THE CHAT CHANNEL</button><span class="soft small">Needs plugin 1.4.0 or newer.</span></div>`;
    const q = s => box.querySelector(s);
    q('#br_save').onclick = () => api('/api/admin/bridge', { method: 'PUT', body: { enabled: q('#br_on').checked, channel: q('#br_ch').value, toMc: q('#br_tomc').checked, joinLeave: q('#br_jl').checked, deaths: q('#br_dt').checked, startStop: q('#br_ss').checked, deathChannel: q('#br_dl').value } })
      .then(r => { toast(r.enabled ? 'Saved. The server picks it up within 15 seconds.' : 'Saved (off).'); chatBridge(box); }).catch(x => toast(x.message, true));
    q('#br_test').onclick = () => api('/api/admin/bridge/test', { method: 'POST' }).then(() => toast('Test sent to Discord.')).catch(x => toast(x.message, true));
  }

  /* ---- player inventory snapshots: give things back after a death caused by lag, a bug or an admin mistake ---- */
  async function inventories(box, query) {
    wbCss();
    const qv = query !== undefined ? query : (box._q || ''); box._q = qv;
    let d; try { d = await api('/api/admin/inventories?q=' + encodeURIComponent(qv)); } catch (x) { box.innerHTML = `<div class="card" style="margin-top:22px"><h2>PLAYER INVENTORIES</h2><p class="msg err">${esc(x.message)}</p></div>`; return; }
    const tag = r => r === 'death' ? '<span class="badge rejected">☠ DEATH</span>' : r === 'quit' ? '<span class="badge">LEFT</span>' : r === 'before-restore' ? '<span class="badge pending">BEFORE RESTORE</span>' : '<span class="badge withdrawn">AUTO</span>';
    const W = v => String(v || '').toLowerCase().replace(/^minecraft:/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const DIMS = { NORMAL: 'Overworld', NETHER: 'Nether', THE_END: 'The End' };
    const lagBadge = d => d && d.lag === 'bad' ? '<span class="badge rejected" title="TPS under 15, MSPT over 60 or ping over 400 when they died">⚠ LAG DEATH?</span>' : d && d.lag === 'some' ? '<span class="badge pending">SOME LAG</span>' : '';
    const gauge = (label, v, unit, good, ok, max) => { if (v === undefined) return '';
      const c = good(v) ? '#4c9a2a' : ok(v) ? '#c7922b' : '#a63a2b', pct = Math.max(4, Math.min(100, Math.round(v / max * 100)));
      return `<div style="min-width:120px;flex:1"><div class="small soft">${label}</div><div style="font:12px 'Press Start 2P',monospace;color:${c};margin:4px 0">${v}${unit}</div><div style="height:6px;background:#000;border:1px solid #000"><div style="height:100%;width:${pct}%;background:${c}"></div></div></div>`; };
    const deathBox = d => { if (!d) return '';
      const rows = [
        d.cause && ['💥 Cause', W(d.cause)],
        d.killer && ['⚔️ Killed by', esc(d.killer) + (d.killerType && W(d.killerType) !== d.killer ? ` (${d.killerType === 'PLAYER' ? 'player' : esc(W(d.killerType))})` : '') + (d.weapon ? ' with <b>' + esc(d.weapon) + '</b>' : '')],
        d.dim && ['🌍 Dimension', (DIMS[d.dim] || esc(W(d.dim))) + (d.biome ? ' · ' + esc(W(d.biome)) : '')],
        d.keepInv !== undefined && ['🎒 Items', d.keepInv ? 'kept (keepInventory)' : 'dropped'],
        d.droppedXp !== undefined && ['✨ XP dropped', d.droppedXp],
        d.online !== undefined && ['👥 Players online', d.online],
      ].filter(Boolean);
      const health = [gauge('TPS (1 min)', d.tps1, '', v => v >= 18.5, v => v >= 15, 20), gauge('MSPT', d.mspt, ' ms', v => v <= 45, v => v <= 60, 100), gauge('Their ping', d.ping, ' ms', v => v <= 200, v => v <= 400, 600),
        d.memMax ? gauge('RAM used', Math.round(d.memUsed / d.memMax * 100), '%', v => v <= 80, v => v <= 92, 100) : ''].join('');
      return `<div style="margin-top:8px;padding:10px;border:2px solid #000;background:rgba(0,0,0,.25)">
        ${rows.length ? `<div class="small" style="display:grid;grid-template-columns:max-content 1fr;gap:3px 12px">${rows.map(r => `<span class="soft">${r[0]}</span><span>${r[1]}</span>`).join('')}</div>` : ''}
        ${health ? `<p class="small" style="margin:10px 0 6px"><b>🖥 Server health when they died</b>${d.tps5 !== undefined ? ` <span class="soft">· TPS 5 min ${d.tps5} · 15 min ${d.tps15}${d.chunks ? ' · ' + d.chunks + ' chunks loaded' : ''}${d.memMax ? ` · RAM ${d.memUsed}/${d.memMax} MB` : ''}</span>` : ''}</p>
          <div class="row" style="gap:14px;flex-wrap:wrap">${health}</div>
          <p class="small" style="margin:8px 0 0">${d.lag === 'bad' ? '⚠️ <b>The server or their connection was lagging. This death may be lag: consider GIVE BACK.</b>' : d.lag === 'some' ? 'Some lag at the time.' : 'No lag at the time.'}</p>`
          : '<p class="soft small" style="margin:8px 0 0">No server health saved (plugin older than 1.7.8).</p>'}</div>`; };
    const snap = (p, s) => `<div class="wb-item"><div><div class="row" style="gap:8px;align-items:center">${tag(s.reason)}${lagBadge(s.death)}<b>${esc(fmt(s.at))}</b><span class="soft small">${s.items} items · level ${s.xp}</span></div>
        ${s.msg ? `<p class="small" style="margin:6px 0 0">☠ ${esc(s.msg)}</p>` : ''}${deathBox(s.death)}<p class="soft small" style="margin:4px 0 0">${esc(s.summary || 'Empty')}</p>${s.detail ? `<details style="margin-top:6px"><summary class="small">Full list</summary><div class="small" style="margin-top:4px">${s.detail.armor.length ? `<b>Armor</b><br>${s.detail.armor.map(esc).join('<br>')}<br>` : ''}${s.detail.main || s.detail.off ? `<b>Holding</b><br>${[s.detail.main && 'Main hand: ' + esc(s.detail.main), s.detail.off && 'Off hand: ' + esc(s.detail.off)].filter(Boolean).join('<br>')}<br>` : ''}${s.detail.items.length ? `<b>Items</b><br>${s.detail.items.map(esc).join('<br>')}` : ''}</div></details>` : ''}${s.loc ? `<p class="soft small" style="margin:2px 0 0">🌍 ${esc(s.loc)}</p>` : ''}</div>
      <div class="acts"><button class="btn sm" data-inv="${esc(p.uuid)}" data-id="${esc(s.id)}" data-n="${esc(p.name)}" data-w="${esc(fmt(s.at))}">GIVE BACK</button></div></div>`;
    box.innerHTML = `<div class="card" style="margin-top:22px"><h2>PLAYER INVENTORIES</h2>
      <p class="soft small">The plugin saves each player's inventory when they die (before the items drop), when they leave, and every few minutes while they play. If someone loses their things because of lag, a bug or an admin mistake, give a snapshot back. What they have at that moment is saved first as "before restore". Offline players get it when they join.</p>
      <div class="row"><input type="search" id="inv_q" placeholder="Minecraft name" value="${esc(qv)}" style="max-width:260px"><button class="btn grey sm" id="inv_go">SEARCH</button><span class="soft small">${d.total} players saved</span></div>
      ${d.players.length ? d.players.map(p => `<details style="margin-top:10px"${qv ? ' open' : ''}><summary><b>${esc(p.name)}</b> <span class="soft small">${p.snaps.length} snapshots · last ${esc(fmt(p.snaps[0] && p.snaps[0].at))}${p.snaps.some(s => s.reason === 'death') ? ' · ☠ ' + p.snaps.filter(s => s.reason === 'death').length + ' deaths' : ''}${p.snaps.some(s => s.death && s.death.lag === 'bad') ? ` · <span style="color:#e0614f">⚠ ${p.snaps.filter(s => s.death && s.death.lag === 'bad').length} possible lag</span>` : ''}</span></summary>${p.snaps.map(s => snap(p, s)).join('')}</details>`).join('')
        : `<p class="soft">${qv ? 'Nobody with that name.' : 'Nothing saved yet. Snapshots appear once players play on a server with plugin 1.4.0.'}</p>`}</div>`;
    const q = s => box.querySelector(s);
    q('#inv_go').onclick = () => inventories(box, q('#inv_q').value.trim());
    q('#inv_q').onkeydown = e => { if (e.key === 'Enter') inventories(box, q('#inv_q').value.trim()); };
    box.querySelectorAll('[data-inv]').forEach(b => b.onclick = () => {
      if (!confirm(`Give ${b.dataset.n} their inventory from ${b.dataset.w}?\n\nTheir inventory and XP level are replaced (what they have now is saved first as "before restore"). If they are offline, they get it when they join.`)) return;
      api('/api/admin/inventories/restore', { method: 'POST', body: { uuid: b.dataset.inv, id: b.dataset.id } }).then(() => toast('Sent. The server does it within 15 seconds; the result shows in the staff channel.')).catch(x => toast(x.message, true));
    });
  }


  /* ---- admin: every team of an event (players' teams): approve, rename, captain / vice, move players, codes, lock ---- */
  async function teamsAdmin(box, evId, refresh) {
    let d; try { d = await api('/api/admin/events/' + evId + '/teams'); } catch (x) { box.innerHTML = ''; return; }
    if (!d.uses) { box.innerHTML = ''; return; }
    const go = (body, ask) => { if (ask && !confirm(ask)) return; api('/api/admin/events/' + evId + '/teams', { method: 'POST', body }).then(r => { toast(r.msg || 'Saved.'); refresh ? refresh() : teamsAdmin(box, evId); }).catch(x => toast(x.message, true)); };
    const teamOpts = cur => `<option value="">No team</option>${d.teams.map(t => `<option value="${esc(t.id)}"${t.id === cur ? ' selected' : ''}>${esc(t.name)} (${t.count}/${t.size})</option>`).join('')}`;
    const pend = d.teams.filter(t => t.status === 'pending').length;
    box.innerHTML = `<details class="card" id="ta_det" style="margin:14px 0"${pend || window._taOpen ? ' open' : ''}><summary><b>👥 TEAMS (${d.teams.length})</b>${pend ? ` <span class="badge pending">${pend} TO APPROVE</span>` : ''}
        <span class="soft small"> · teams of ${d.size} · changes ${d.editOpen ? 'open until' : 'closed since'} ${d.editUntil ? esc(fmt(d.editUntil)) : 'the start'}${d.approval ? ' · admins approve new teams' : ''}</span></summary>
      <div class="row" style="margin:10px 0"><input type="text" id="ta_new" maxlength="24" placeholder="New team name" style="max-width:240px"><button class="btn sm" id="ta_make">MAKE TEAM</button></div>
      ${d.teams.map(t => `<div class="wb-item" style="grid-template-columns:1fr"><div>
          <div class="row" style="gap:8px;align-items:center"><b style="font-size:16px">${esc(t.name)}</b>${t.status === 'pending' ? '<span class="badge pending">WAITING</span>' : ''}${t.locked ? '<span class="badge withdrawn">🔒 LOCKED</span>' : ''}
            <span class="soft small">${t.count}/${t.size} · code <code>${esc(t.code)}</code></span></div>
          <div class="row" style="gap:6px;margin-top:8px">${t.status === 'pending' ? `<button class="btn green sm" data-ta="approve" data-t="${esc(t.id)}">APPROVE</button><button class="btn red sm" data-ta="reject" data-t="${esc(t.id)}" data-n="${esc(t.name)}">REJECT</button>` : ''}
            <button class="btn grey sm" data-ta="rename" data-t="${esc(t.id)}" data-n="${esc(t.name)}">RENAME</button><button class="btn grey sm" data-ta="${t.locked ? 'unlock' : 'lock'}" data-t="${esc(t.id)}">${t.locked ? 'UNLOCK' : 'LOCK'}</button>
            <button class="btn grey sm" data-ta="code" data-t="${esc(t.id)}">NEW CODE</button><button class="btn red sm" data-ta="delete" data-t="${esc(t.id)}" data-n="${esc(t.name)}">DELETE</button></div>
          <div style="margin-top:8px">${t.members.map(m => `<div class="row" style="gap:6px;align-items:center;padding:4px 0;border-top:1px solid #2a1d12;flex-wrap:wrap">
              <span style="flex:1;min-width:140px">${esc(m.name)} ${m.role === 'captain' ? '<span class="badge approved">👑 CAPTAIN</span>' : m.role === 'vice' ? '<span class="badge pending">⭐ VICE</span>' : ''} ${m.status === 'pending' ? '<span class="soft small">(not confirmed)</span>' : ''}</span>
              ${m.role !== 'captain' ? `<button class="btn grey sm" data-ta="captain" data-t="${esc(t.id)}" data-u="${esc(m.userId)}">CAPTAIN</button>` : ''}
              ${m.role === 'vice' ? `<button class="btn grey sm" data-ta="vice" data-t="${esc(t.id)}" data-u="">NOT VICE</button>` : m.role !== 'captain' ? `<button class="btn grey sm" data-ta="vice" data-t="${esc(t.id)}" data-u="${esc(m.userId)}">VICE</button>` : ''}
              <select data-move="${esc(m.regId)}" aria-label="Move ${esc(m.name)}" style="max-width:200px">${teamOpts(t.id)}</select></div>`).join('')}</div>
          ${(t.requests || []).length ? `<div style="margin-top:8px"><b class="small">🙋 Requests</b>${t.requests.map(q => `<div class="row" style="gap:6px;align-items:center"><span style="flex:1">${esc(q.name)}</span><button class="btn green sm" data-ta="accept" data-t="${esc(t.id)}" data-u="${esc(q.userId)}">ACCEPT</button><button class="btn red sm" data-ta="decline" data-t="${esc(t.id)}" data-u="${esc(q.userId)}">DECLINE</button></div>`).join('')}</div>` : ''}
        </div></div>`).join('') || '<p class="soft">No teams yet.</p>'}
      ${d.noTeam.length ? `<h4 style="margin:14px 0 6px">WITHOUT A TEAM (${d.noTeam.length})</h4>${d.noTeam.map(r => `<div class="row" style="gap:6px;align-items:center;padding:4px 0"><span style="flex:1">${esc(r.name)} ${r.status === 'pending' ? '<span class="soft small">(not confirmed)</span>' : ''}</span><select data-move="${esc(r.regId)}" style="max-width:200px">${teamOpts('')}</select></div>`).join('')}` : ''}
      <p class="soft small" style="margin-top:10px">Admins can do anything here at any time, also after team changes close, and can move players into full or locked teams.</p></details>`;
    wbCss();
    const q = s => box.querySelector(s);
    q('#ta_det').ontoggle = () => { window._taOpen = q('#ta_det').open; };
    q('#ta_make').onclick = () => go({ action: 'create', name: q('#ta_new').value });
    box.querySelectorAll('[data-ta]').forEach(b => b.onclick = () => {
      const a = b.dataset.ta, body = { action: a, teamId: b.dataset.t, userId: b.dataset.u };
      if (a === 'rename') { const n = prompt('New team name', b.dataset.n); if (n) go({ ...body, name: n }); return; }
      if (a === 'reject') { const why = prompt(`Reject team "${b.dataset.n}"? Its players stay registered without a team. Reason for the captain (optional):`); if (why !== null) go({ ...body, reason: why }); return; }
      go(body, a === 'delete' ? `Delete team "${b.dataset.n}"? Its players stay registered without a team.` : '');
    });
    box.querySelectorAll('[data-move]').forEach(s => s.onchange = () => go({ action: 'move', regId: s.dataset.move, toTeam: s.value }));
  }


  /* ---- answers of a form, like Google Forms "Responses": filters, % per choice, sheet download, live Google Sheet ---- */
  async function answersPanel(box, o) {
    // o = { key, title, fields, rows: [{ name, status, answers, ... }], filters: [[id, label, fn]], extra: [[column, fn]], file }
    const f0 = box._f && o.filters.some(f => f[0] === box._f) ? box._f : o.filters[0][0];
    box._f = f0;
    const rows = o.rows.filter((o.filters.find(f => f[0] === f0) || o.filters[0])[2]);
    let sh = {}; try { sh = await api('/api/admin/sheets'); } catch {}
    const mine = (sh.sheets || {})[o.key];
    box.innerHTML = `<details class="card" id="an_det" style="margin:14px 0"${window['_an_' + o.key] ? ' open' : ''}><summary><b>${esc(o.title)}</b> <span class="soft small">${o.rows.length} ${o.rows.length === 1 ? 'person' : 'people'}${o.fields.length ? ` · ${o.fields.length} question${o.fields.length === 1 ? '' : 's'}` : ''}</span></summary>
      <div class="row" style="margin:10px 0;gap:6px">${o.filters.map(([id, label, fn]) => `<button class="btn sm ${id === f0 ? '' : 'grey'}" data-anf="${id}">${esc(label)} (${o.rows.filter(fn).length})</button>`).join('')}
        <span style="flex:1"></span><button class="btn grey sm" id="an_csv">DOWNLOAD SHEET (EXCEL)</button>
        ${mine ? `<a class="btn sm" href="${esc(mine.url)}" target="_blank" rel="noopener">OPEN GOOGLE SHEET</a>` : `<button class="btn sm" id="an_gs"${sh.drive ? '' : ' disabled title="Sign in to Google first: Admin → Backups"'}>MAKE A LIVE GOOGLE SHEET</button>`}</div>
      ${mine ? `<p class="soft small" style="margin:0 0 8px">The Google Sheet updates by itself a few minutes after any change${mine.at ? ' (last ' + esc(fmt(mine.at)) + ')' : ''}.${mine.error ? ` <span class="err">Last update failed: ${esc(mine.error)}</span>` : ''} <button class="wb-link" id="an_sync">Update now</button> · <button class="wb-link" id="an_unlink">Stop updating</button></p>` : sh.drive ? '' : '<p class="soft small" style="margin:0 0 8px">To keep a live Google Sheet, sign in to Google in Admin → Backups first.</p>'}
      ${MTCForms.summary(o.fields, rows)}</details>`;
    wbCss();
    const q = s => box.querySelector(s);
    q('#an_det').ontoggle = () => { window['_an_' + o.key] = q('#an_det').open; };
    box.querySelectorAll('[data-anf]').forEach(b => b.onclick = () => { box._f = b.dataset.anf; answersPanel(box, o); });
    q('#an_csv').onclick = () => MTCForms.sheet(o.file, o.fields, rows, o.extra);
    const gs = q('#an_gs'); if (gs) gs.onclick = () => { gs.disabled = true; api('/api/admin/sheets/' + encodeURIComponent(o.key), { method: 'POST' }).then(r => { toast('Google Sheet made. It updates by itself.'); window.open(r.url, '_blank', 'noopener'); answersPanel(box, o); }).catch(x => { toast(x.message, true); gs.disabled = false; }); };
    const sy = q('#an_sync'); if (sy) sy.onclick = () => api('/api/admin/sheets/' + encodeURIComponent(o.key), { method: 'POST' }).then(() => { toast('Google Sheet updated.'); answersPanel(box, o); }).catch(x => toast(x.message, true));
    const ul = q('#an_unlink'); if (ul) ul.onclick = () => { if (confirm('Stop updating this Google Sheet? The sheet stays in your Drive.')) api('/api/admin/sheets/' + encodeURIComponent(o.key), { method: 'DELETE' }).then(() => answersPanel(box, o)).catch(x => toast(x.message, true)); };
  }


  /* ---- LIVE: the Minecraft server right now (players, moderation, event controls, game settings, health, console) ---- */
  async function liveControl(box, view = 'overview') {
    wbCss();
    if (!document.getElementById('lv-css')) document.head.insertAdjacentHTML('beforeend', `<style id="lv-css">
      .lv-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}@media(min-width:1180px){.lv-grid{grid-template-columns:repeat(6,minmax(0,1fr))}}@media(max-width:520px){.lv-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
      .lv-rules{display:grid;grid-template-columns:minmax(130px,200px) 1fr;gap:10px 14px;align-items:center}.lv-seg{display:flex;flex-wrap:wrap;gap:6px}
      .lv-form{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.lv-form label{margin:0;font-size:13px}.lv-form input,.lv-form select{margin-top:4px;width:100%}@media(max-width:700px){.lv-form{grid-template-columns:1fr 1fr}.lv-form label[style]{grid-column:1/-1!important}}
      .lv-when{border-color:var(--accent,#f7931e)}
      .lv-root{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:18px}.lv-root>*{grid-column:1/-1;min-width:0}.lv-root>.lv-half{grid-column:auto}@media(max-width:1050px){.lv-root>.lv-half{grid-column:1/-1}}
      .lv-half .lv-form{grid-template-columns:repeat(2,minmax(0,1fr))}.lv-half .lv-form label[style]{grid-column:1/-1!important}
      .lv-charts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}@media(max-width:900px){.lv-charts{grid-template-columns:1fr}}
      .lv-chart{background:#0d0804;border:3px solid #000;padding:8px 10px}.lv-ch{display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap}
      .lv-svg{display:block;width:100%;height:90px;margin:6px 0 2px}.lv-empty{height:90px;display:grid;place-items:center;text-align:center}.lv-stat{background:#0d0804;border:3px solid #000;padding:10px 12px}.lv-stat b{display:block;font:16px/1.4 var(--display);white-space:nowrap}.lv-stat b small{font-size:10px;color:var(--soft)}.lv-stat span{font-size:12px;color:var(--soft)}
      .lv-btns{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}.lv-pl{display:grid;grid-template-columns:40px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 0;border-top:1px solid #2a1d12}
      .lv-pl img{width:40px;height:40px;border:2px solid #000;image-rendering:pixelated}.lv-pl .acts{display:flex;gap:6px;align-items:center;justify-content:flex-end}.lv-pl .acts select{max-width:170px;padding:6px 8px}.lv-pl .acts .btn{padding:6px 10px;font-size:9px;white-space:nowrap;flex:none}
      .lv-con{background:#000;border:2px solid #333;height:320px;overflow:auto;font:12px/1.5 ui-monospace,Consolas,monospace;padding:8px;white-space:pre-wrap;color:#cfc}
      .lv-tag{font-size:11px;padding:1px 6px;border:1px solid #3a2a1a;background:#1f150c;margin-left:4px;white-space:nowrap}.lv-tag.ice{color:#8fd3ff;border-color:#2c5a73}.lv-tag.mute{color:#ffb14a}.lv-tag.rec{color:#ff6b5a;border-color:#7a2a22}.lv-tag.off{color:var(--soft)}
      @media(max-width:640px){.lv-pl{grid-template-columns:40px minmax(0,1fr)}.lv-pl .acts{grid-column:1/-1;justify-content:flex-start}.lv-stat b{white-space:normal}.lv-stat b small{display:block}}
      .lv-pl>div{min-width:0;overflow-wrap:anywhere}
      .md-sug{border:3px solid #000;border-top:0;background:#0d0804;max-height:290px;overflow:auto}.md-sug[hidden]{display:none}
      .md-sug button{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline;width:100%;padding:10px 12px;border:0;border-top:1px solid #2a1d12;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;overflow-wrap:anywhere}
      .md-sug button:hover,.md-sug button.on{background:#2a1d12}.md-sug i{font-style:normal;color:#7fdc6c}
    </style>`);
    const tl = iso => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    box.innerHTML = `<div class="card accent"><div class="row"><h2 style="margin:0;flex:1">LIVE SERVER</h2><span class="badge" id="lv_badge">…</span></div>
        <p class="soft small" id="lv_ver"></p><div class="lv-grid" id="lv_health"></div><div id="lv_chart" class="lv-charts"></div></div>
      <div class="card"><div class="row"><h2 style="margin:0;flex:1">PLAYERS ONLINE</h2><span class="soft small" id="lv_count"></span></div><div id="lv_players"></div>
        <div class="lv-btns" style="margin-top:10px"><button class="btn grey sm" data-all="tpspawn">ALL TO SPAWN</button><button class="btn grey sm" data-all="heal">HEAL ALL</button><button class="btn grey sm" data-all="gm:SURVIVAL">ALL SURVIVAL</button><button class="btn grey sm" data-all="unfreezeall">UNFREEZE ALL</button></div></div>
      <div class="card lv-when"><div class="row" style="align-items:center;gap:14px"><h2 style="margin:0">WHEN</h2>
          <label class="check" style="margin:0"><input type="radio" name="lv_when" value="now" checked> Right now</label>
          <label class="check" style="margin:0"><input type="radio" name="lv_when" value="at" id="lv_later"> At a time:</label>
          <input type="datetime-local" id="lv_at" aria-label="When" style="flex:1 1 420px;max-width:560px;min-width:280px"></div>
        <p class="soft small" style="margin:6px 0 0">Every button on this page (countdown, game rules, border, broadcasts...) happens right now, or at the time you pick here.</p>
        <div id="lv_sched" style="margin-top:8px"></div></div>
      <div class="card"><h2>EVENT CONTROLS</h2><p class="soft small" id="lv_ev"></p><div id="lv_phase"></div>
        <div class="row" style="align-items:center;gap:8px"><input type="number" id="lv_cd" value="10" min="3" max="60" style="width:80px" aria-label="Seconds"> seconds <input type="text" id="lv_cdt" placeholder="The event starts in" maxlength="60" style="max-width:260px"><button class="btn green" data-do="countdown">START COUNTDOWN</button></div>
        <p class="soft small">Everyone (not staff) is frozen during the countdown, then GO! To start the event: press HOLD FOR START while players gather (everyone, also players who join later, waits frozen), then START COUNTDOWN.</p>
        <div class="lv-btns"><button class="btn grey sm" data-do="hold" title="Freeze everyone (not staff), also players who join, until you start the countdown">⏳ HOLD FOR START</button><button class="btn sm" data-do="pause">PAUSE EVENT</button><button class="btn green sm" data-do="resume">RESUME</button><button class="btn grey sm" data-do="tpall">TELEPORT ALL TO "all" SPOT</button><button class="btn grey sm" data-do="tpteams">TELEPORT EACH TEAM TO ITS SPOT</button></div>
        <div id="lv_spots"></div></div>
      <div class="card lv-half"><h2>GAME RULES</h2><div class="lv-rules">
          <b>PvP</b><div class="lv-seg"><button class="btn green sm" data-rule="pvp:true">ON</button><button class="btn grey sm" data-rule="pvp:false">OFF</button></div>
          <b>Keep inventory</b><div class="lv-seg"><button class="btn green sm" data-rule="keepInventory:true">ON</button><button class="btn grey sm" data-rule="keepInventory:false">OFF</button></div>
          <b>Day / night cycle</b><div class="lv-seg"><button class="btn green sm" data-rule="doDaylightCycle:true">ON</button><button class="btn grey sm" data-rule="doDaylightCycle:false">OFF</button></div>
          <b>Weather cycle</b><div class="lv-seg"><button class="btn green sm" data-rule="doWeatherCycle:true">ON</button><button class="btn grey sm" data-rule="doWeatherCycle:false">OFF</button></div>
          <b>Mob griefing</b><div class="lv-seg"><button class="btn green sm" data-rule="mobGriefing:true">ON</button><button class="btn grey sm" data-rule="mobGriefing:false">OFF</button></div>
          <b>Time</b><div class="lv-seg">${['day', 'noon', 'night', 'midnight'].map(t => `<button class="btn grey sm" data-time="${t}">${t.toUpperCase()}</button>`).join('')}</div>
          <b>Weather</b><div class="lv-seg">${['clear', 'rain', 'thunder'].map(t => `<button class="btn grey sm" data-weather="${t}">${t.toUpperCase()}</button>`).join('')}</div>
        </div></div>
      <div class="card lv-half"><h2>WORLD BORDER</h2>
        <div class="lv-form"><label>Size (blocks)<input type="number" id="lv_bs" value="1000" min="1"></label><label>Shrink over (minutes, 0 = now)<input type="number" id="lv_bt" value="0" min="0"></label>
          <label>Centre X <span class="soft">(optional)</span><input type="number" id="lv_bx"></label><label>Centre Z <span class="soft">(optional)</span><input type="number" id="lv_bz"></label></div>
        <button class="btn sm" data-do="border" style="margin-top:8px">SET BORDER</button>
        <h2 style="margin-top:22px">BROADCAST</h2>
        <div class="lv-form"><label>Where<select id="lv_bk"><option value="chat">Chat</option><option value="title">Big title</option><option value="actionbar">Action bar</option></select></label>
          <label style="grid-column:span 2">Message <span class="soft">(&amp;c &amp;e &amp;l colours work)</span><input type="text" id="lv_btx" maxlength="200"></label><label>Small line <span class="soft">(titles)</span><input type="text" id="lv_bsub" maxlength="100"></label></div>
        <button class="btn sm" data-do="broadcast" style="margin-top:8px">SEND</button></div>
      <div class="card"><div class="row"><h2 style="margin:0;flex:1">COMBAT LOG &amp; ANTI-LOGOUT</h2><span class="badge" id="cb_badge">…</span></div>
        <p class="soft small">Hitting or being hit by a player puts both "in combat" for some seconds (a countdown on screen). Logging out in combat is caught; kicks by the staff and server restarts do not count. Fights and log outs can also go in the game log (LOGS tab: PvP, mob attacks, combat log outs). Needs plugin 1.7.1.</p>
        <label class="check"><input type="checkbox" id="cb_on"> <b>Turn it on</b></label>
        <div class="lv-form" style="margin-top:6px"><label>Seconds in combat<input type="number" id="cb_sec" min="3" max="120"></label>
          <label style="grid-column:span 3">If they log out in combat<select id="cb_kill"><option value="1">They die where they stood (their items drop) and everyone is told</option><option value="0">Only tell everyone and log it</option></select></label></div>
        <label class="check" style="margin-top:8px"><input type="checkbox" id="cb_mobs"> Mob hits also put a player in combat</label>
        <label for="cb_cmds" style="margin-top:8px">Commands blocked while in combat <span class="soft">(staff can still use them)</span></label><input type="text" id="cb_cmds" placeholder="spawn, home, tpa, warp, back">
        <button class="btn sm" id="cb_save" style="margin-top:10px">SAVE COMBAT</button></div>
      <div class="card"><div class="row"><h2 style="margin:0;flex:1">SPAWN KILL PROTECTION</h2><span class="badge" id="sg_badge">…</span></div>
        <p class="soft small">Players cannot hurt a protected player. The time left shows on their screen, and it ends at once if they hit someone. Mobs, falls and lava still hurt. Turn it off for duel or arena events. Needs plugin 1.9.2.</p>
        <label class="check"><input type="checkbox" id="sg_on"> <b>Turn it on</b></label>
        <div class="lv-form" style="margin-top:6px"><label>After a respawn (minutes)<input type="number" id="sg_re" min="0" max="60" step="0.5"></label><label>New player, first join (minutes)<input type="number" id="sg_new" min="0" max="60" step="0.5"></label>
          <label style="grid-column:span 2">Same killer cannot hurt the same player again for (minutes, 0 = off)<input type="number" id="sg_same" min="0" max="60" step="0.5"></label></div>
        <label class="check" style="margin-top:8px"><input type="checkbox" id="sg_alert"> Tell staff when someone kills the same player 3 times in 10 minutes</label>
        <button class="btn sm" id="sg_save" style="margin-top:10px">SAVE PROTECTION</button></div>
      <div class="card"><h2>LEADERBOARD: GO BACK</h2><p class="soft small">Put the event's leaderboard back to how it was in one of the website's copies. The daily copy is made around 5:30 AM, so it holds the final board of the evening before. Only the board changes: the world, inventories and Minecraft statistics stay. A copy is saved first, so you can undo it here.</p>
        <label for="bk_sel">Copy</label><select id="bk_sel"><option value="">Pick a copy…</option></select><div id="bk_prev" style="margin-top:10px"></div>
        <button class="btn sm" id="bk_go" style="margin-top:10px" disabled>PUT THIS BOARD BACK</button></div>
      <div class="lv-mod">
      <div class="card accent"><h2>TAKE ACTION</h2>
        <div class="lv-form"><label style="grid-column:span 2">Player<input type="text" id="md_name" maxlength="40" placeholder="Type a website account or Minecraft name" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="md_sug"><div id="md_sug" class="md-sug" role="listbox" hidden></div><span class="soft small" id="md_who"></span></label>
          <label style="grid-column:span 2">What<div class="lv-seg" id="md_kind">${['warn', 'mute', 'kick', 'ban'].map(k => `<button type="button" class="btn sm ${k === 'warn' ? '' : 'grey'}" data-mk="${k}">${k.toUpperCase()}</button>`).join('')}</div></label></div>
        <div id="md_durbox" hidden><p class="small" style="margin:12px 0 4px"><b>How long</b></p><div class="lv-seg"><button type="button" class="btn grey sm" data-md="15">15 MIN</button><button type="button" class="btn grey sm" data-md="60">1 HOUR</button><button type="button" class="btn grey sm" data-md="1440">1 DAY</button><button type="button" class="btn grey sm" data-md="10080">7 DAYS</button><button type="button" class="btn grey sm" data-md="43200">30 DAYS</button><button type="button" class="btn grey sm" data-md="0">FOR EVER</button><input type="number" id="md_min" min="0" placeholder="or minutes" style="width:130px"></div></div>
        <p class="small" style="margin:12px 0 4px"><b>Why</b> <span class="soft">(the player sees it)</span></p><div class="lv-seg"><button type="button" class="btn grey sm" data-mw="Griefing">GRIEFING</button><button type="button" class="btn grey sm" data-mw="Cheating / x-ray">CHEATING / X-RAY</button><button type="button" class="btn grey sm" data-mw="Hacked client">HACKED CLIENT</button><button type="button" class="btn grey sm" data-mw="Toxic chat">TOXIC CHAT</button><button type="button" class="btn grey sm" data-mw="Spam">SPAM</button><button type="button" class="btn grey sm" data-mw="Stealing">STEALING</button><button type="button" class="btn grey sm" data-mw="Breaking event rules">BREAKING EVENT RULES</button></div>
        <input type="text" id="md_reason" maxlength="200" placeholder="Reason" style="margin-top:6px">
        <div id="md_banopts" hidden style="margin-top:8px"><label class="check" style="margin:0"><input type="checkbox" id="md_ip" checked> Also block their connection (IP), so alt accounts cannot join</label>
          <label class="check" style="margin:0"><input type="checkbox" id="md_web"> Also block them on the website (no events, no uploads)</label></div>
        <label class="check" style="margin:6px 0 0"><input type="checkbox" id="md_dm" checked> Tell them in a Discord DM (if their Minecraft name is on a website account)</label>
        <div class="row" style="margin-top:12px;align-items:center"><button class="btn" id="md_go">WARN</button><span class="soft small" id="md_hint"></span></div></div>
      <div class="card"><h2>REPORTS</h2><div id="md_reports"></div></div>
      <div class="card"><h2>POSSIBLE ACCOUNT SHARING</h2><p class="soft small">Staff get a Discord alert when an account is used from a new internet connection. LIKELY means another player uses the same connection, or the device or language changed too. It is a hint, not proof: ask the player in voice chat first.</p>
        <label class="check"><input type="checkbox" id="sh_on"> <b>Alert staff</b></label><div id="sh_list"></div></div>
      <div class="card"><h2>REPORT REMINDER</h2><p class="soft small">Sent in the game chat again and again while players are online. &amp;c &amp;e &amp;l colours work.</p>
        <label class="check"><input type="checkbox" id="tp_on"> <b>Turn it on</b></label>
        <div class="lv-form" style="margin-top:6px"><label>Every (minutes)<input type="number" id="tp_ev" min="5" max="1440"></label><label style="grid-column:span 3">Message<input type="text" id="tp_tx" maxlength="200"></label></div>
        <button class="btn sm" id="tp_save" style="margin-top:10px">SAVE REMINDER</button></div>
      <div class="card"><h2>BANNED & MUTED NOW</h2><div id="md_active"></div></div>
      <div class="card"><div class="row" style="align-items:center"><h2 style="margin:0;flex:1">HISTORY</h2><input type="search" id="md_q" placeholder="Search a name" style="max-width:220px"></div><div id="md_log" style="margin-top:8px"></div>
        <h3 style="margin-top:18px">RULES</h3>
        <div class="lv-form"><label>Warnings before a ban <span class="soft">(0 = off)</span><input type="number" id="md_wl" min="0" max="20"></label><label>That ban lasts <span class="soft">(minutes, 0 = for ever)</span><input type="number" id="md_wb" min="0"></label>
          <label style="grid-column:span 2">How to appeal <span class="soft">(shown to banned players)</span><input type="text" id="md_ap" maxlength="200"></label></div>
        <button class="btn grey sm" id="md_cfg" style="margin-top:8px">SAVE RULES</button></div>
      </div>
      <div class="card"><h2>RESTARTS</h2><p class="soft small">The plugin warns players (10, 5, 2, 1 minutes, then a countdown), saves and stops the server at these times (India time). In <b>Pterodactyl → Schedules</b>, add a schedule with a <b>Power: Start</b> task 2 minutes after each time, so the server comes back.</p>
        <div class="row" style="gap:8px"><input type="text" id="lv_rs" placeholder="05:00, 17:00" style="max-width:220px"><button class="btn sm" id="lv_rsave">SAVE</button></div></div>
      <details class="card" id="lv_cbox"><summary><b>CONSOLE</b> <span class="soft small">(live, read-only; allowed commands below)</span></summary><div class="lv-con" id="lv_con"></div>
        <div class="row" style="gap:6px;margin-top:8px"><input type="text" id="lv_cmd" placeholder="say Hello, time set day, give Steve diamond 1 ..." style="flex:1"><button class="btn sm" id="lv_run">RUN</button></div><p class="soft small" id="lv_allowed"></p></details>
      <div class="card"><h2>RECENT</h2><div id="lv_results"></div></div>`;
    const q = s => box.querySelector(s);
    let d = null;
    const go = (type, args, label) => {
      const later = q('#lv_later').checked && q('#lv_at').value;
      if (q('#lv_later').checked && !q('#lv_at').value) { toast('Pick the time in WHEN first.', true); return Promise.resolve(); }
      return api('/api/admin/live/action', { method: 'POST', body: { type, args, label, at: later ? new Date(q('#lv_at').value).toISOString() : undefined } })
        .then(r => { toast(r.scheduled ? 'Scheduled for ' + tl(r.scheduled.at) + '.' : 'Sent. The server does it in a moment.'); refresh(); }).catch(x => toast(x.message, true));
    };
    // a small chart with its numbers (now / lowest / highest); an empty state until there are a few points
    const chart = (vals, label, color, fmt, maxHint) => {
      const nowV = vals.length ? vals[vals.length - 1] : null;
      if (vals.length < 3) return `<div class="lv-chart"><div class="lv-ch"><b>${label}</b><span class="soft small">${nowV != null ? 'now ' + fmt(nowV) : ''}</span></div><div class="lv-empty soft small">Collecting data… a point every 30 seconds</div></div>`;
      const lo = Math.min(...vals), hi = Math.max(...vals), top = Math.max(hi, maxHint || 0, lo + 1), bot = Math.max(0, Math.min(lo, top - 1) - (top - lo) * 0.15);
      const w = 600, h = 90, pad = 8, y = v => (h - pad - (v - bot) / (top - bot || 1) * (h - pad * 2)).toFixed(1), x = i2 => (i2 / (vals.length - 1) * w).toFixed(1);
      const line = vals.map((v, i2) => `${x(i2)},${y(v)}`).join(' ');
      return `<div class="lv-chart"><div class="lv-ch"><b>${label}</b><span class="soft small">now <b style="color:${color}">${fmt(nowV)}</b> · lowest ${fmt(lo)} · highest ${fmt(hi)}</span></div>
        <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="lv-svg"><line x1="0" x2="${w}" y1="${y(top)}" y2="${y(top)}" stroke="#2a1d12" stroke-dasharray="4 4"/><polygon fill="${color}" fill-opacity=".12" points="0,${h} ${line} ${w},${h}"/><polyline fill="none" stroke="${color}" stroke-width="2.5" vector-effect="non-scaling-stroke" points="${line}"/></svg>
        <div class="lv-ch soft small"><span>${vals.length > 2 ? Math.round(vals.length / 2) + ' min ago' : ''}</span><span>now</span></div></div>`;
    };
    async function refresh() {
      if (!document.body.contains(box)) return;
      try { d = await api('/api/admin/live' + (view === 'console' ? '?console=1' : '')); } catch (x) { q('#lv_badge').textContent = 'ERROR'; return; }
      q('#lv_badge').className = 'badge ' + (d.connected ? 'live' : 'withdrawn'); q('#lv_badge').textContent = d.connected ? 'CONNECTED' : 'OFFLINE';
      if (d.combat) { fillCombat(d.combat); if (!q('#cb_badge').matches('.live,.withdrawn') || !cbFilled) {} q('#cb_badge').className = 'badge ' + (d.combat.on ? 'live' : 'withdrawn'); q('#cb_badge').textContent = d.combat.on ? 'ON' : 'OFF'; }
      if (d.spawn) fillGuard(d.spawn);
      const mini = q('#lv_mini'); if (mini) mini.innerHTML = d.connected ? `<span style="color:#7fdc6c">●</span> Server connected · ${d.players.length} online${d.perf && d.perf.tps ? ' · TPS ' + d.perf.tps : ''}` : '<span class="err">● The Minecraft server is offline or needs plugin 1.6.0</span>';
      q('#lv_ver').innerHTML = `Plugin <b>${esc(d.plugin.version || '?')}</b> on the server · newest <b>${esc(d.plugin.site)}</b>${d.plugin.updateReady && d.plugin.updateReady !== d.plugin.version ? ` · <span style="color:#9fe39f">${esc(d.plugin.updateReady)} downloaded, used after the next restart</span>` : d.plugin.version && d.plugin.version !== d.plugin.site ? ' · the server downloads the update by itself (plugin 1.6.0+)' : ''}${d.connected ? '' : ' · <span class="err">the server is offline or has an older plugin (needs 1.6.0)</span>'}`;
      const p = d.perf || {}, tpsC = !p.tps ? '' : p.tps >= 18 ? '#9fe39f' : p.tps >= 15 ? '#ffd27a' : '#ff9a8a';
      q('#lv_health').innerHTML = d.perf ? `<div class="lv-stat"><b style="color:${tpsC}">${p.tps || '?'}</b><span>TPS (20 is perfect)</span></div><div class="lv-stat"><b>${p.mspt || '?'}</b><span>ms per tick</span></div>
        <div class="lv-stat"><b>${(p.ram / 1024).toFixed(1)} GB</b><span>memory of ${(p.ramMax / 1024).toFixed(1)} GB</span></div><div class="lv-stat"><b>${d.players.length}</b><span>players</span></div><div class="lv-stat"><b>${p.ents}</b><span>entities</span></div><div class="lv-stat"><b>${p.chunks}</b><span>loaded chunks</span></div>` : '<p class="soft">No data yet.</p>';
      q('#lv_chart').innerHTML = chart(d.history.map(h => h.tps), 'TPS', '#9fe39f', v => (+v).toFixed(1), 20) + chart(d.history.map(h => h.online), 'Players online', '#f7931e', v => String(v), 5) + chart(d.history.map(h => h.ramMax ? h.ram / 1024 : 0), 'Memory', '#8fd3ff', v => (+v).toFixed(1) + ' GB', 0);
      q('#lv_count').textContent = d.players.length + ' online';
      const plHtml = d.players.length ? d.players.map(pl => `<div class="lv-pl"><img src="/api/head/${encodeURIComponent(pl.n)}.png?u=${encodeURIComponent(pl.u)}" alt="">
          <div><b>${esc(pl.n)}</b><span class="lv-tag">${pl.be ? 'Bedrock' : 'Java'}</span>${pl.team ? `<span class="lv-tag">${esc(pl.team)}</span>` : ''}${pl.staff ? '<span class="lv-tag">staff</span>' : ''}${pl.registered ? '' : '<span class="lv-tag off" title="Not registered for the live event">not registered</span>'}${pl.frozen ? '<span class="lv-tag ice">FROZEN</span>' : ''}${pl.muted ? '<span class="lv-tag mute">MUTED</span>' : ''}${pl.rec ? '<span class="lv-tag rec">● REC</span>' : ''}
            <div class="soft small">${esc(pl.w)} · ${pl.x} ${pl.y} ${pl.z} · health ${pl.hp} · food ${pl.food} · ${pl.ping} ms · ${esc(pl.gm.toLowerCase())}</div></div>
          <div class="acts"><button class="btn grey sm" data-pa="${pl.frozen ? 'unfreeze' : 'freeze'}" data-n="${esc(pl.n)}">${pl.frozen ? 'UNFREEZE' : 'FREEZE'}</button>
            <select data-pact data-n="${esc(pl.n)}" data-u="${esc(pl.u)}" aria-label="More for ${esc(pl.n)}"><option value="">More…</option><option value="msg">Send a message</option><option value="tpspawn">Send to spawn</option>
              <option value="${pl.gm === 'SPECTATOR' ? 'survival' : 'spectator'}">${pl.gm === 'SPECTATOR' ? 'Back to survival' : 'Spectator mode'}</option><option value="warn">Warn</option><option value="kick">Kick</option><option value="${pl.muted ? 'unmute' : 'mute'}">${pl.muted ? 'Unmute' : 'Mute'}</option><option value="ban">Ban</option></select></div></div>`).join('') : '<p class="soft">Nobody online.</p>';
      { const pb = q('#lv_players'); if (pb._html !== plHtml && !pb.contains(document.activeElement)) { pb.innerHTML = plHtml; pb._html = plHtml; } }
      const sp = d.event ? Object.entries(d.event.spots || {}) : [];
      { const ph = d.phase, ago = t => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min ago'; };
        const P = !d.connected ? ['#555555', '⚫', 'SERVER NOT CONNECTED', 'The controls work once the Minecraft server is running with the plugin.']
          : !ph ? ['#555555', '⚫', 'STATE UNKNOWN', 'Update the plugin to 1.8.0 to see the event state here.']
          : ph.phase === 'paused' ? ['#c7922b', '⏸', 'EVENT PAUSED', 'Everyone (not staff) is frozen, also players who join. Press RESUME to go on.' + (ph.since ? ' Paused ' + ago(ph.since) + '.' : '')]
          : ph.phase === 'waiting' ? ['#3a78b8', '⏳', 'WAITING FOR THE START', 'Everyone (not staff) waits frozen, also players who join. Press START COUNTDOWN to begin.' + (ph.since ? ' Held since ' + ago(ph.since) + '.' : '')]
          : ph.phase === 'countdown' ? ['#F7931E', '⏱', 'COUNTDOWN: ' + ph.left + 's', 'Everyone is frozen until GO.']
          : ['#4c9a2a', '▶', 'EVENT RUNNING', 'Players can move.'];
        const html = `<div style="display:flex;gap:12px;align-items:center;margin:4px 0 14px;padding:12px 14px;border:3px solid #000;background:${P[0]}22;box-shadow:inset 4px 0 0 ${P[0]}"><span style="font-size:22px">${P[1]}</span><div><div style="font:12px 'Press Start 2P',monospace;color:${P[0] === '#555555' ? '#B3A18B' : P[0]}">${P[2]}</div><div class="small soft" style="margin-top:4px">${esc(P[3])}${ph && ph.text && ph.phase !== 'running' ? ' · “' + esc(ph.text) + '”' : ''}</div></div></div>`;
        const pe = q('#lv_phase'); if (pe._h !== html) { pe.innerHTML = html; pe._h = html; }
        box.querySelectorAll('[data-do=pause],[data-do=hold]').forEach(b => b.disabled = !!ph && ph.phase === b.dataset.do.replace('hold', 'waiting').replace('pause', 'paused'));
        const rb = box.querySelector('[data-do=resume]'); if (rb) rb.disabled = !!ph && ph.phase === 'running'; }
      q('#lv_ev').innerHTML = d.event ? `Event: <b>${esc(d.event.title)}</b> (${esc(d.event.status)})` : 'No live event.';
      q('#lv_spots').innerHTML = `<p class="small"><b>Teleport spots</b> <span class="soft">— stand on a spot in game and type <code>/mtcserver spot all</code> or <code>/mtcserver spot &lt;team name&gt;</code></span></p>${sp.map(([k, v]) => `<div class="row" style="gap:6px;align-items:center"><span style="flex:1"><b>${esc(k)}</b> <span class="soft small">${esc(v)}</span></span><button class="btn grey sm" data-spdel="${esc(k)}">REMOVE</button></div>`).join('') || '<p class="soft small">None yet.</p>'}`;
      q('#lv_sched').innerHTML = d.schedule.length ? '<b class="small">Scheduled</b>' + d.schedule.map(s => `<div class="row" style="gap:6px;align-items:center;padding:4px 0"><span style="flex:1"><b>${esc(tl(s.at))}</b> · ${esc(s.label)} <span class="soft small">by ${esc(s.by)}</span></span><button class="btn grey sm" data-scdel="${esc(s.id)}">CANCEL</button></div>`).join('') : '<p class="soft small">Nothing scheduled.</p>';
      if (document.activeElement !== q('#lv_rs')) q('#lv_rs').value = (d.restarts || []).join(', ');
      q('#lv_allowed').textContent = 'Allowed: ' + d.allowed.join(', ') + ' (change live.allowed-commands in the plugin config.yml).';
      if (d.console) { const c = q('#lv_con'), atEnd = c.scrollTop + c.clientHeight >= c.scrollHeight - 20; c.textContent = d.console.join('\n'); if (atEnd) c.scrollTop = c.scrollHeight; }
      q('#lv_results').innerHTML = [...d.pending.map(a => `<p class="small soft">⏳ ${esc(a.label)} (by ${esc(a.by)})…</p>`), ...d.results.slice(0, 10).map(r => `<p class="small ${r.ok ? '' : 'err'}">${r.ok ? '✓' : '✗'} ${esc(tl(r.at))} · ${esc(r.label)} (by ${esc(r.by)}): ${esc(r.msg)}</p>`)].join('') || '<p class="soft small">Nothing yet.</p>';
    }
    const playerAct = (pa, n, u) => {
        if (pa === 'msg') { const t = prompt('Message to ' + n); if (t) go('msg', { name: n, text: t }, 'Message ' + n); return; }
      if (pa === 'freeze' || pa === 'unfreeze') return go('freeze', { name: n, on: pa === 'freeze' }, (pa === 'freeze' ? 'Freeze ' : 'Unfreeze ') + n);
      if (pa === 'tpspawn') return go('tpspawn', { name: n }, n + ' to spawn');
      if (pa === 'spectator' || pa === 'survival') return go('gm', { name: n, mode: pa.toUpperCase() }, n + ' ' + pa);
      if (pa === 'kick') { const r = prompt('Kick ' + n + '? Reason (optional):'); if (r !== null) go('kick', { name: n, reason: r ? '&cKicked by the staff: &f' + r : '' }, 'Kick ' + n); return; }
      if (pa === 'warn') { const r = prompt('Warn ' + n + '. Reason (they see it):'); if (r !== null) api('/api/admin/live/punish', { method: 'POST', body: { kind: 'warn', name: n, reason: r } }).then(x => { toast(x.msg); refresh(); }).catch(x => toast(x.message, true)); return; }
      if (pa === 'mute' || pa === 'ban') { const m = prompt(`${pa === 'ban' ? 'Ban' : 'Mute'} ${n} for how many minutes?\n60 = 1 hour, 1440 = 1 day, 10080 = 7 days, 0 = for ever`, pa === 'ban' ? '1440' : '30'); if (m === null) return; const r = prompt('Reason (they see it):') || '';
        api('/api/admin/live/punish', { method: 'POST', body: { kind: pa, name: n, uuid: u || '', minutes: +m || 0, reason: r, ip: pa === 'ban' } }).then(x => { toast(x.msg); refresh(); }).catch(x => toast(x.message, true)); return; }
      
      if (pa === 'unmute') return api('/api/admin/live/unpunish', { method: 'POST', body: { kind: 'mute', name: n } }).then(() => { toast(n + ' can chat again.'); refresh(); }).catch(x => toast(x.message, true));
    };
    box.onchange = ev => { const s = ev.target.closest('select[data-pact]'); if (!s || !s.value) return; const v = s.value; s.value = ''; playerAct(v, s.dataset.n, s.dataset.u); };
    box.onclick = ev => {
      const b = ev.target.closest('button'); if (!b || !box.contains(b)) return;
      const ds = b.dataset;
      if (ds.all) { const [t, m] = ds.all.split(':'); if (t === 'unfreezeall') return go('unfreezeall', {}, 'Unfreeze everyone'); return go(t, { name: '*', mode: m }, { tpspawn: 'Everyone to spawn', heal: 'Heal everyone', gm: 'Everyone survival' }[t]); }
      if (ds.do === 'countdown') return go('countdown', { seconds: +q('#lv_cd').value || 10, title: q('#lv_cdt').value }, 'Countdown ' + (+q('#lv_cd').value || 10) + 's');
      if (ds.do === 'hold') return go('hold', {}, 'Hold for the start');
      if (ds.do === 'pause') return go('pause', {}, 'Pause the event');
      if (ds.do === 'resume') return go('resume', {}, 'Resume the event');
      if (ds.do === 'tpall') { if (confirm('Teleport every player (not staff) to the "all" spot?')) go('tpall', {}, 'Teleport all to the spot'); return; }
      if (ds.do === 'tpteams') { if (confirm('Teleport each team to its spot (others to the "all" spot)?')) go('tpteams', {}, 'Teleport teams to their spots'); return; }
      if (ds.do === 'border') return go('border', { size: +q('#lv_bs').value, seconds: Math.round((+q('#lv_bt').value || 0) * 60), x: q('#lv_bx').value, z: q('#lv_bz').value }, 'World border ' + q('#lv_bs').value);
      if (ds.do === 'broadcast') { if (!q('#lv_btx').value.trim()) return toast('Type a message.', true); return go('broadcast', { kind: q('#lv_bk').value, text: q('#lv_btx').value, sub: q('#lv_bsub').value }, 'Broadcast: ' + q('#lv_btx').value.slice(0, 40)); }
      if (ds.rule) { const [r, v] = ds.rule.split(':'); return go('rule', { rule: r, value: v }, `${r} ${v === 'true' ? 'on' : 'off'}`); }
      if (ds.time) return go('time', { value: ds.time }, 'Time: ' + ds.time);
      if (ds.weather) return go('weather', { value: ds.weather }, 'Weather: ' + ds.weather);
      if (ds.pa) return playerAct(ds.pa, ds.n, ds.u);
      if (ds.rdone) return api('/api/admin/live/report-done', { method: 'POST', body: { id: ds.rdone } }).then(refresh);
      if (ds.scdel) return api('/api/admin/live/schedule/' + ds.scdel, { method: 'DELETE' }).then(() => { toast('Cancelled.'); refresh(); });
      if (ds.spdel) { if (confirm('Remove the spot "' + ds.spdel + '"?')) api('/api/admin/live/spot/' + encodeURIComponent(ds.spdel), { method: 'DELETE' }).then(refresh); return; }
      if (b.id === 'lv_rsave') return api('/api/admin/live/restarts', { method: 'PUT', body: { times: q('#lv_rs').value } }).then(r => { toast(r.restarts.length ? 'Restarts at ' + r.restarts.join(', ') + ' (India time).' : 'No scheduled restarts.'); refresh(); }).catch(x => toast(x.message, true));
      if (b.id === 'lv_run') { const c = q('#lv_cmd').value.trim(); if (!c) return; go('cmd', { command: c }, '/' + c.replace(/^\//, '')).then(() => { q('#lv_cmd').value = ''; }); }
    };
    q('#lv_cmd').onkeydown = e => { if (e.key === 'Enter') q('#lv_run').click(); };
    q('#lv_at').addEventListener('change', () => { if (q('#lv_at').value) q('#lv_later').checked = true; });
    // each sub-tab shows its own cards: health + players / event + world / moderation / restarts + console; RECENT on all
    box.classList.add('lv-root');
    const VIEW = ['overview', 'overview', 'event', 'event', 'event', 'event', 'event', 'event', 'event', 'moderation', 'console', 'console', '*'];
    [...box.children].forEach((c, i) => { c.hidden = !(VIEW[i] === '*' || VIEW[i] === view); });
    q('#lv_cbox').open = view === 'console';
    if (view !== 'overview') box.insertAdjacentHTML('afterbegin', '<p class="soft small" id="lv_mini" style="margin:0 0 10px"></p>');
    // ---------------- combat card (event tab)
    let cbFilled = false;
    const fillCombat = c => { if (!c || cbFilled) return; cbFilled = true; q('#cb_on').checked = c.on; q('#cb_sec').value = c.seconds; q('#cb_kill').value = c.kill ? '1' : '0'; q('#cb_mobs').checked = c.mobs; q('#cb_cmds').value = (c.cmds || []).join(', '); };
    q('#cb_save').onclick = () => api('/api/admin/live/combat', { method: 'PUT', body: { on: q('#cb_on').checked, seconds: q('#cb_sec').value, kill: q('#cb_kill').value === '1', mobs: q('#cb_mobs').checked, cmds: q('#cb_cmds').value } })
      .then(r => { toast(r.combat.on ? 'Combat log on. The server uses it within a few seconds.' : 'Combat log off.'); q('#cb_badge').className = 'badge ' + (r.combat.on ? 'live' : 'withdrawn'); q('#cb_badge').textContent = r.combat.on ? 'ON' : 'OFF'; }).catch(x => toast(x.message, true));
    // ---------------- spawn kill protection (event tab)
    let sgFilled = false;
    const sgBadge = on => { q('#sg_badge').className = 'badge ' + (on ? 'live' : 'withdrawn'); q('#sg_badge').textContent = on ? 'ON' : 'OFF'; };
    const fillGuard = c => { sgBadge(c.on); if (sgFilled) return; sgFilled = true; q('#sg_on').checked = c.on; q('#sg_re').value = c.respawn / 60; q('#sg_new').value = c.first / 60; q('#sg_same').value = c.same / 60; q('#sg_alert').checked = c.alert; };
    q('#sg_save').onclick = () => api('/api/admin/live/spawn', { method: 'PUT', body: { on: q('#sg_on').checked, respawn: q('#sg_re').value * 60, first: q('#sg_new').value * 60, same: q('#sg_same').value * 60, alert: q('#sg_alert').checked } })
      .then(r => { sgFilled = false; fillGuard(r.spawn); toast('Saved. The server uses it within a few seconds.'); }).catch(x => toast(x.message, true));
    // ---------------- leaderboard: go back to an earlier copy (event tab)
    const bkLabel = c => { const t = new Date(c.at), day = x => x.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }), at = t.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      const h = +t.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit' });
      return (c.why === 'before-board' ? 'UNDO: before the last change' : c.why === 'daily' && h < 9 ? 'End of ' + day(new Date(t - 864e5)) : c.why === 'daily' ? 'Daily copy' : 'Copy (' + (c.why.replace(/-/g, ' ') || 'manual') + ')') + ' · saved ' + at; };
    const loadCopies = () => api('/api/admin/live/board').then(r => { q('#bk_sel').innerHTML = '<option value="">Pick a copy…</option>' + r.copies.map(c => `<option value="${esc(c.name)}">${esc(bkLabel(c))}</option>`).join(''); q('#bk_prev').innerHTML = ''; q('#bk_go').disabled = true; }).catch(x => toast(x.message, true));
    if (view === 'event') loadCopies();
    q('#bk_sel').onchange = async () => { const v = q('#bk_sel').value; q('#bk_go').disabled = true; q('#bk_prev').innerHTML = ''; if (!v) return;
      let r; try { r = await api('/api/admin/live/board?copy=' + encodeURIComponent(v)); } catch (x) { if (q('#bk_sel').value === v) q('#bk_prev').innerHTML = `<p class="soft small">${esc(x.message)}</p>`; return; }
      if (q('#bk_sel').value !== v) return;
      q('#bk_prev').innerHTML = `<p class="small" style="margin:0 0 6px"><b>${esc(r.title)}</b> would look like this:</p><div style="overflow-x:auto;max-height:340px"><table><thead><tr><th>#</th><th>Player</th><th>Points</th><th>Now</th><th>Kills</th><th>Played</th></tr></thead><tbody>${r.rows.map((x, i) => `<tr><td>${i + 1}</td><td><b>${esc(x.name)}</b></td><td><b>${x.points}</b></td><td class="soft">${x.was}</td><td>${x.kills}</td><td>${Math.floor(x.play / 60)}h ${x.play % 60}m</td></tr>`).join('')}</tbody></table></div>${r.zero.length ? `<p class="soft small" style="margin:8px 0 0">Not in this copy, so they go to 0: ${r.zero.map(esc).join(', ')}</p>` : ''}`;
      q('#bk_go').disabled = false; };
    q('#bk_go').onclick = () => { const s = q('#bk_sel'); if (!s.value || !confirm('Put the leaderboard back to "' + s.selectedOptions[0].textContent + '"? Points earned after it are removed. You can undo it here.')) return;
      q('#bk_go').disabled = true; api('/api/admin/live/board', { method: 'POST', body: { copy: s.value } }).then(r => { toast('Done. The leaderboard is back to that copy and counts on from there.'); loadCopies(); }).catch(x => { q('#bk_go').disabled = false; toast(x.message, true); }); };
    // ---------------- moderation tab
    let mk = 'warn';
    const fmtLeft = m => m == null ? 'for ever' : m < 60 ? m + ' min left' : m < 2880 ? Math.round(m / 60) + ' h left' : Math.round(m / 1440) + ' days left';
    const setKind = k => { mk = k; box.querySelectorAll('[data-mk]').forEach(b => b.classList.toggle('grey', b.dataset.mk !== k));
      q('#md_durbox').hidden = !(k === 'mute' || k === 'ban'); q('#md_banopts').hidden = k !== 'ban';
      const go = q('#md_go'); go.textContent = k.toUpperCase(); go.className = 'btn ' + (k === 'ban' ? 'red' : k === 'warn' ? '' : 'grey');
      q('#md_hint').textContent = k === 'warn' ? 'A big WARNING title in game and a note in their history.' : k === 'kick' ? 'They can join again straight away.' : k === 'mute' ? 'They cannot chat in game.' : 'They are kicked and cannot join until it ends.'; };
    // the player box: website accounts, one line per person; picking one fills in their Minecraft name
    let people = [];
    const mcKey = n => String(n || '').trim().replace(/^[.*]/, '').replace(/ /g, '_').toLowerCase();
    const matches = v => { v = String(v || '').trim(); const k = mcKey(v), l = v.toLowerCase(); if (!k) return []; const hit = people.find(p => p.mc === v); if (hit) return [hit];   // picked from the list
      return people.filter(p => mcKey(p.mc) === k || (p.acc && (p.acc.toLowerCase() === l || p.un.toLowerCase() === l))); };
    const personOf = v => { const m = matches(v); return m.length === 1 ? m[0] : null; };   // a name that fits two people is never guessed
    const showWho = () => { const v = q('#md_name').value.trim(), p = personOf(v); q('#md_who').textContent = !v ? '' : !p ? (q('#md_sug').hidden && !matches(v).length ? 'Not in the list. The name is used as you typed it.' : 'Pick the player from the list.') : p.acc ? `${p.acc}${p.un && p.un !== p.acc ? ' (@' + p.un + ')' : ''} · Minecraft: ${p.mc}${p.online ? ' · online' : ''}` : 'No website account · Minecraft: ' + p.mc; };
    const sug = open => { const el = q('#md_sug'), v = q('#md_name').value.trim().toLowerCase(), l = open ? people.filter(p => !v ? p.acc : [p.acc, p.un, p.mc].some(x => x.toLowerCase().includes(v))).slice(0, 30) : [];
      el.innerHTML = l.map(p => `<button type="button" role="option" tabindex="-1" data-pick="${esc(p.mc)}"><b>${esc(p.acc || p.mc)}</b><span class="soft small">${p.acc ? esc(p.mc) : 'no website account'}</span>${p.online ? '<i class="small">● online</i>' : ''}</button>`).join('');
      el.hidden = !l.length; q('#md_name').setAttribute('aria-expanded', String(!!l.length)); };
    const pick = mc => { q('#md_name').value = mc; sug(false); showWho(); };
    async function loadMod() {
      if (view !== 'moderation') return;
      let m; try { m = await api('/api/admin/live/mod?q=' + encodeURIComponent(q('#md_q').value || '')); } catch (x) { return toast(x.message, true); }
      people = m.people || []; showWho();
      if (!q('#md_wl').matches(':focus')) { q('#md_wl').value = m.cfg.warnLimit; q('#md_wb').value = m.cfg.warnBanMinutes; q('#md_ap').value = m.cfg.appeal || ''; }
      q('#md_reports').innerHTML = m.reports.length ? m.reports.map(r => `<div class="wb-item"><div><b>${esc(r.from)}</b> reported <b>${esc(r.target)}</b><p class="small" style="margin:4px 0 0">${esc(r.reason || '(no reason)')}</p><p class="soft small" style="margin:2px 0 0">${esc(tl(r.at))}${r.loc ? ' · ' + esc(r.loc) : ''}</p></div>
          <div class="acts"><button class="btn sm" data-fill="${esc(r.target)}" data-why="${esc(r.reason)}">ACT ON ${esc(r.target).toUpperCase()}</button><button class="btn grey sm" data-rdone="${esc(r.id)}">DONE</button></div></div>`).join('') : '<p class="soft small">No open reports. Players report with <code>/report &lt;player&gt; &lt;what happened&gt;</code>.</p>';
      if (m.tip && !q('#tp_tx').dataset.ok) { q('#tp_tx').dataset.ok = 1; q('#tp_on').checked = m.tip.on; q('#tp_ev').value = m.tip.every; q('#tp_tx').value = m.tip.text; }
      if (m.sharing) { q('#sh_on').checked = m.sharing.on;
        q('#sh_list').innerHTML = m.sharing.alerts.length ? m.sharing.alerts.map(a => `<div class="wb-item"><div><span class="lv-tag ${a.likely ? 'rec' : 'mute'}" style="margin:0 6px 0 0">${a.likely ? 'LIKELY' : 'NEW CONNECTION'}</span><b>${esc(a.name)}</b><p class="small" style="margin:4px 0 0">${a.why.map(esc).join('<br>')}</p><p class="soft small" style="margin:2px 0 0">${esc(tl(a.at))}</p></div>
          <div class="acts"><button class="btn grey sm" data-shfine="${esc(a.id)}">${a.likely ? "IT'S FINE" : 'REMOVE'}</button>${a.likely ? `<button class="btn sm" data-fill="${esc(a.name)}" data-why="Account sharing">ACT ON ${esc(a.name).toUpperCase()}</button>` : ''}</div></div>`).join('') : '<p class="soft small">Nothing yet.</p>'; }
      const act = [...m.bans.map(b => ['ban', b]), ...m.mutes.map(b => ['mute', b])];
      q('#md_active').innerHTML = act.length ? act.map(([k, b]) => `<div class="wb-item"><div><span class="lv-tag ${k === 'ban' ? 'rec' : 'mute'}" style="margin:0 6px 0 0">${k.toUpperCase()}</span><b>${esc(b.name)}</b> <span class="soft small">${esc(fmtLeft(b.left))}</span>
          <p class="small" style="margin:4px 0 0">${esc(b.reason || 'No reason')}</p><p class="soft small" style="margin:2px 0 0">by ${esc(b.by)} · ${esc(tl(b.at))}${b.ip ? ' · IP blocked (' + b.ipCount + ')' : ''}${b.webBlock ? ' · blocked on the website' : ''}${b.warns ? ' · ' + b.warns + ' warning' + (b.warns > 1 ? 's' : '') : ''}</p></div>
          <div class="acts"><button class="btn grey sm" data-edit="${k}" data-n="${esc(b.name)}" data-r="${esc(b.reason || '')}">EDIT</button><button class="btn sm" data-unp="${k}" data-n="${esc(b.name)}">UN${k.toUpperCase()}</button></div></div>`).join('') : '<p class="soft small">Nobody is banned or muted.</p>';
      const icon = { warn: 'WARN', mute: 'MUTE', ban: 'BAN', kick: 'KICK', unban: 'UNBAN', unmute: 'UNMUTE', unwarn: 'WARNING REMOVED' };
      q('#md_log').innerHTML = m.log.length ? m.log.map(x => `<div class="row" style="gap:8px;align-items:center;padding:6px 0;border-top:1px solid #2a1d12"><span class="lv-tag ${/^un/.test(x.kind) ? '' : x.kind === 'ban' ? 'rec' : x.kind === 'warn' ? 'mute' : ''}" style="margin:0;min-width:64px;text-align:center">${esc(icon[x.kind] || x.kind.toUpperCase())}</span>
          <span style="flex:1"><b>${esc(x.name)}</b> ${x.reason ? '· ' + esc(x.reason) : ''} <span class="soft small">by ${esc(x.by)} · ${esc(tl(x.at))}${x.until ? ' · until ' + esc(tl(x.until)) : ''}${x.note ? ' · ' + esc(x.note) : ''}</span></span>
          ${x.kind === 'warn' ? `<button class="btn grey sm" data-unwarn="${esc((m.warns.find(w => w.name === x.name && Math.abs(new Date(w.at) - new Date(x.at)) < 5000) || {}).id || '')}" data-n="${esc(x.name)}" title="Remove this warning">REMOVE</button>` : ''}</div>`).join('') : '<p class="soft small">Nothing yet.</p>';
    }
    if (view === 'moderation') {
      setKind('warn');
      q('#tp_save').onclick = () => api('/api/admin/live/tip', { method: 'PUT', body: { on: q('#tp_on').checked, every: q('#tp_ev').value, text: q('#tp_tx').value } }).then(r => { q('#tp_ev').value = r.tip.every; toast(r.tip.on ? 'Reminder on: every ' + r.tip.every + ' minutes.' : 'Reminder off.'); }).catch(x => toast(x.message, true));
      q('#sh_on').onchange = () => api('/api/admin/live/sharing', { method: 'PUT', body: { on: q('#sh_on').checked } }).then(r => toast(r.on ? 'Alerts on.' : 'Alerts off.')).catch(x => toast(x.message, true));
      q('#sh_list').onclick = ev => { const b = ev.target.closest('[data-shfine]'); if (b) api('/api/admin/live/sharing/' + b.dataset.shfine, { method: 'POST', body: { fine: true } }).then(() => { toast('Removed. This connection is now known for the player.'); loadMod(); }).catch(x => toast(x.message, true)); };
      box.querySelectorAll('[data-mk]').forEach(b => b.onclick = () => setKind(b.dataset.mk));
      box.querySelectorAll('[data-md]').forEach(b => b.onclick = () => { q('#md_min').value = b.dataset.md; box.querySelectorAll('[data-md]').forEach(x => x.classList.toggle('grey', x !== b)); });
      box.querySelectorAll('[data-mw]').forEach(b => b.onclick = () => { q('#md_reason').value = b.dataset.mw; });
      q('#md_name').onfocus = () => sug(true);
      q('#md_name').oninput = () => { sug(true); showWho(); };
      q('#md_name').onblur = () => setTimeout(() => { sug(false); showWho(); }, 150);
      q('#md_sug').onmousedown = ev => { ev.preventDefault(); const b = ev.target.closest('[data-pick]'); if (b) pick(b.dataset.pick); };   // before the blur; also stops the label from focusing the box again
      q('#md_sug').onclick = ev => ev.preventDefault();
      q('#md_name').onkeydown = ev => { const l = [...q('#md_sug').children], i = l.findIndex(x => x.classList.contains('on'));
        if (ev.key === 'Escape') return sug(false);
        if (ev.key === 'Enter' && i >= 0) { ev.preventDefault(); return pick(l[i].dataset.pick); }
        if (!['ArrowDown', 'ArrowUp'].includes(ev.key) || !l.length) return; ev.preventDefault();
        const n = (i + (ev.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + l.length) % l.length; l.forEach((x, j) => x.classList.toggle('on', j === n)); l[n].scrollIntoView({ block: 'nearest' }); };
      q('#md_go').onclick = () => {
        if (matches(q('#md_name').value).length > 1) { q('#md_name').focus(); return toast('Two players fit that name. Pick one from the list.', true); }
        const hit = personOf(q('#md_name').value), name = hit ? hit.mc : q('#md_name').value.trim(); if (!name) return toast('Pick a player.', true);
        if ((mk === 'ban' || mk === 'mute') && q('#md_min').value === '') return toast('Pick how long.', true);
        if (mk === 'ban' && !confirm(`Ban ${name}${+q('#md_min').value ? ' for ' + q('#md_min').value + ' minutes' : ' for ever'}?`)) return;
        api('/api/admin/live/punish', { method: 'POST', body: { kind: mk, name, minutes: +q('#md_min').value || 0, reason: q('#md_reason').value, ip: q('#md_ip').checked, web: q('#md_web').checked, dm: q('#md_dm').checked } })
          .then(x => { toast(x.msg); q('#md_name').value = ''; q('#md_reason').value = ''; loadMod(); refresh(); }).catch(x => toast(x.message, true));
      };
      q('#md_q').oninput = () => { clearTimeout(q('#md_q')._t); q('#md_q')._t = setTimeout(loadMod, 300); };
      q('#md_cfg').onclick = () => api('/api/admin/live/modcfg', { method: 'PUT', body: { warnLimit: q('#md_wl').value, warnBanMinutes: q('#md_wb').value, appeal: q('#md_ap').value } }).then(() => toast('Rules saved.')).catch(x => toast(x.message, true));
      box.addEventListener('click', ev => {
        const b = ev.target.closest('button'); if (!b) return; const ds = b.dataset;
        if (ds.fill) { q('#md_name').value = ds.fill; showWho(); q('#md_reason').value = ds.why || ''; q('#md_name').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        if (ds.edit) { const mm = prompt(`New length for ${ds.n}, in minutes from now (0 = for ever, empty = keep):`, ''); if (mm === null) return; const r = prompt('Reason:', ds.r); if (r === null) return;
          api('/api/admin/live/edit-punish', { method: 'POST', body: { kind: ds.edit, name: ds.n, minutes: mm, reason: r } }).then(() => { toast('Changed.'); loadMod(); }).catch(x => toast(x.message, true)); }
        if (ds.unp) { const r = prompt(`Un${ds.unp} ${ds.n}? Why (for the history, optional):`, ''); if (r === null) return;
          api('/api/admin/live/unpunish', { method: 'POST', body: { kind: ds.unp, name: ds.n, reason: r } }).then(() => { toast('Removed.'); loadMod(); refresh(); }).catch(x => toast(x.message, true)); }
        if (ds.unwarn !== undefined && ds.unwarn) { if (confirm('Remove this warning from ' + ds.n + '?')) api('/api/admin/live/unpunish', { method: 'POST', body: { kind: 'warn', id: ds.unwarn, name: ds.n } }).then(() => { toast('Warning removed.'); loadMod(); }); }
        if (ds.rdone) setTimeout(loadMod, 400);
      });
      loadMod(); box._mod = setInterval(() => { if (!document.body.contains(box)) return clearInterval(box._mod); if (!box.contains(document.activeElement)) loadMod(); }, 15000);
    }
    await refresh();
    clearInterval(box._lv); box._lv = setInterval(() => { if (!document.body.contains(box)) return clearInterval(box._lv); refresh(); }, 3000);
  }


  /* ---- MC SERVER: one tab, sub-tabs for everything about the Minecraft server ---- */
  const MC_TABS = [['overview', 'OVERVIEW'], ['event', 'EVENT'], ['moderation', 'MODERATION'], ['setup', 'SERVER & WHITELIST'], ['chat', 'DISCORD CHAT'], ['inv', 'INVENTORIES'], ['backups', 'WORLD BACKUPS'], ['players', 'PLAYERS'], ['logs', 'LOGS'], ['console', 'CONSOLE & RESTARTS']];
  function mcServer(box, start) {
    if (!document.getElementById('mc-css')) document.head.insertAdjacentHTML('beforeend', `<style id="mc-css">
      .mc-sub{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;margin:0 0 18px;padding:10px;background:#120c07;border:3px solid #000}
      .mc-sub .btn{min-width:0;white-space:normal;line-height:1.4}
      @media(max-width:640px){.mc-sub{display:grid;grid-template-columns:1fr 1fr}.mc-sub .btn{font-size:9px;padding:8px 6px}}
    </style>`);
    let cur = start; if (!cur) { try { cur = sessionStorage.getItem('mtcMcTab'); } catch {} }
    if (!MC_TABS.some(t => t[0] === cur)) cur = 'overview';
    box.innerHTML = `<div class="mc-sub" role="tablist" aria-label="Minecraft server">${MC_TABS.map(([k, l]) => `<button type="button" class="btn sm" role="tab" data-mc="${k}">${l}</button>`).join('')}</div><div id="mcView"></div>`;
    const show = k => {
      cur = k; try { sessionStorage.setItem('mtcMcTab', k); } catch {}
      box.querySelectorAll('[data-mc]').forEach(b => { const on = b.dataset.mc === k; b.classList.toggle('grey', !on); b.setAttribute('aria-selected', on); });
      const old = box.querySelector('#mcView'), v = document.createElement('div'); v.id = 'mcView'; old.replaceWith(v);   // the old view's timers stop by themselves
      if (['overview', 'event', 'moderation', 'console'].includes(k)) return liveControl(v, k);
      if (k === 'setup') return serverControl(v);
      if (k === 'chat') return chatBridge(v);
      if (k === 'inv') return inventories(v);
      if (k === 'backups') return worldBackups(v);
      if (k === 'logs') return gameLogs(v);
      if (k === 'players') return playerStats(v);
    };
    box.querySelectorAll('[data-mc]').forEach(b => b.onclick = () => show(b.dataset.mc));
    show(cur);
  }


  /* ---- LOGS: the game log (chests, drops, pickups, blocks, chat, commands...) to Discord, and the recent part here ---- */
  async function gameLogs(box) {
    wbCss();
    let meta = { channels: [] }; try { meta = await api('/api/admin/discord/meta'); } catch {}
    let d; try { d = await api('/api/admin/live/logs'); } catch (x) { box.innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
    let cat = null, opts = '<option value="">Off (website only)</option>';
    for (const c of meta.channels || []) { if (c.category !== cat) { if (cat !== null) opts += '</optgroup>'; cat = c.category; opts += `<optgroup label="${esc(cat || 'No category')}">`; } opts += `<option value="${c.id}"${c.id === d.cfg.channel ? ' selected' : ''}>#${esc(c.name)}</option>`; }
    if (cat !== null) opts += '</optgroup>';
    const TAGC = { join: '', chat: '', cmd: 'mute', container: 'ice', drop: '', pickup: '', break: 'off', place: 'off', bucket: 'rec', fire: 'rec', sign: '', gamemode: 'mute', death: 'rec' };
    box.innerHTML = `<div class="card"><div class="row"><h2 style="margin:0;flex:1">GAME LOG</h2><span class="badge ${d.cfg.types.length ? 'live' : 'withdrawn'}">${d.cfg.types.length ? d.cfg.types.length + ' KINDS ON' : 'OFF'}</span></div>
        <p class="soft small">Like CoreProtect: what players do on the Minecraft server. Everything goes to a <b>Discord channel</b> (kept there for good, use a private staff channel); this page keeps only the recent part. Busy things like blocks and pickups are added up every few seconds ("broke 34 Stone"). Needs plugin 1.7.0.</p>
        <div class="lv-root"><div class="lv-half"><label for="gl_ch">Discord channel</label><select id="gl_ch">${opts}</select>${d.cfg.channel ? `<p class="soft small" style="margin:6px 0 0">${d.cfg.webhook ? '✓ Posts as "MTC Game Log" (webhook)' : 'Posts as the bot'}</p>` : ''}</div>
          <div class="lv-half"><label>What to log</label><div class="gl-kinds">${Object.entries(d.kinds).map(([k, l]) => `<label class="check" style="margin:0"><input type="checkbox" data-glk="${k}"${d.cfg.types.includes(k) ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</div>
            <div class="row" style="margin-top:6px"><button class="wb-link" id="gl_all" type="button">all</button><button class="wb-link" id="gl_none" type="button">none</button></div></div></div>
        <button class="btn" id="gl_save" style="margin-top:10px">SAVE</button></div>
      <div class="card"><div class="row" style="align-items:center;gap:8px"><h2 style="margin:0;flex:1">RECENT</h2><select id="gl_k" style="max-width:220px"><option value="">Everything</option>${Object.entries(d.kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
          <input type="search" id="gl_q" placeholder="Player, item, place…" style="max-width:240px"></div>
        <p class="soft small" id="gl_n" style="margin:6px 0"></p><div id="gl_rows" class="gl-rows"></div></div>`;
    if (!document.getElementById('gl-css')) document.head.insertAdjacentHTML('beforeend', `<style id="gl-css">.gl-kinds{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 14px}@media(max-width:640px){.gl-kinds{grid-template-columns:1fr}}
      .gl-rows{max-height:620px;overflow:auto;border:3px solid #000;background:#0d0804}.gl-row{display:grid;grid-template-columns:70px 74px minmax(0,140px) minmax(0,1fr);gap:8px;padding:5px 10px;border-bottom:1px solid #2a1d12;font-size:13px;align-items:baseline}
      .gl-row .t{font-family:ui-monospace,Consolas,monospace;color:var(--soft)}.gl-row .w{overflow-wrap:anywhere}.gl-row .l{display:block;color:var(--soft);font-size:12px}
      @media(max-width:640px){.gl-row{grid-template-columns:60px minmax(0,1fr)}.gl-row .k{grid-column:2}.gl-row .p{grid-column:1/-1}}</style>`);
    const q = s => box.querySelector(s);
    q('#gl_all').onclick = () => box.querySelectorAll('[data-glk]').forEach(c => { c.checked = true; });
    q('#gl_none').onclick = () => box.querySelectorAll('[data-glk]').forEach(c => { c.checked = false; });
    q('#gl_save').onclick = () => api('/api/admin/live/logcfg', { method: 'PUT', body: { channel: q('#gl_ch').value, types: [...box.querySelectorAll('[data-glk]:checked')].map(c => c.dataset.glk) } })
      .then(() => { toast('Saved. The server starts logging within a few seconds.'); gameLogs(box); }).catch(x => toast(x.message, true));
    async function rows() {
      if (!document.body.contains(box)) return clearInterval(box._gl);
      let r; try { r = await api('/api/admin/live/logs?k=' + encodeURIComponent(q('#gl_k').value) + '&q=' + encodeURIComponent(q('#gl_q').value)); } catch { return; }
      q('#gl_n').textContent = `${r.rows.length} shown · ${r.total} kept on the website (the newest 3000)`;
      const html = r.rows.length ? r.rows.map(x => `<div class="gl-row"><span class="t">${esc(new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</span><span class="k"><span class="lv-tag ${TAGC[x.k] || ''}" style="margin:0">${esc(x.k.toUpperCase())}</span></span><b class="p">${esc(x.p)}</b><span class="w">${esc(x.m)}${x.loc ? `<span class="l">${esc(x.loc)}</span>` : ''}</span></div>`).join('') : '<p class="soft small" style="padding:10px">Nothing yet.</p>';
      const box2 = q('#gl_rows'); if (box2._h !== html) { box2.innerHTML = html; box2._h = html; }
    }
    q('#gl_k').onchange = rows; q('#gl_q').oninput = () => { clearTimeout(q('#gl_q')._t); q('#gl_q')._t = setTimeout(rows, 250); };
    rows(); clearInterval(box._gl); box._gl = setInterval(rows, 5000);
  }


  /* ---- PLAYERS (admins only): every player's Minecraft statistics, with search ---- */
  const TPS = 20;
  const statName = k => k.replace(/_one_cm$/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  function statValue(k, v) {
    if (/_one_cm$/.test(k)) return (v / 100000).toFixed(2) + ' km';
    if (/(^play_one_minute|^total_world_time|^time_since|^sneak_time)/.test(k)) { const h = v / TPS / 3600; return h >= 1 ? h.toFixed(1) + ' h' : Math.round(h * 60) + ' min'; }
    if (/^damage/.test(k)) return (v / 20).toFixed(1) + ' hearts';
    return (+v).toLocaleString('en-IN');
  }
  async function playerStats(box, name) {
    wbCss();
    if (!document.getElementById('ps-css')) document.head.insertAdjacentHTML('beforeend', `<style id="ps-css">
      .ps-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.ps-s{background:#0d0804;border:3px solid #000;padding:10px 12px}.ps-s b{display:block;font:15px/1.4 var(--display);color:var(--accent);margin-top:4px}.ps-s span{color:var(--soft);font-size:12px}
      .ps-tbl{max-height:420px;overflow:auto;border:3px solid #000;background:#0d0804}.ps-tbl .r{display:flex;justify-content:space-between;gap:10px;padding:5px 10px;border-bottom:1px solid #2a1d12;font-size:13px}.ps-tbl .r b{white-space:nowrap}
      .ps-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.ps-top{display:flex;gap:14px;align-items:center}.ps-top img{width:64px;height:64px;border:3px solid #000;image-rendering:pixelated}</style>`);
    if (!name) {   // the list
      box.innerHTML = `<div class="card"><div class="row" style="align-items:center;gap:8px"><h2 style="margin:0;flex:1">PLAYERS</h2><input type="search" id="ps_q" placeholder="Search a Minecraft name" style="max-width:280px" value="${esc(box._q || '')}"></div>
        <p class="soft small">Everyone who played on the server, with Minecraft's own statistics (admins only). Click a player for everything.</p><div id="ps_list"><p class="soft">Loading…</p></div></div>
        <div class="card"><h2>🧹 CLEAR PLAYER DATA</h2>
          <p class="soft small">Wipes saved Minecraft player data, for example after testing with bots. Website accounts, registrations, events and teams stay. This cannot be undone (the daily website backup still has the old data for a while).</p>
          <div class="small" style="display:grid;gap:6px;margin:10px 0">
            <label><input type="checkbox" id="cl_stats" checked> Players list and statistics (this page)</label>
            <label><input type="checkbox" id="cl_inv" checked> Player inventories and deaths (snapshots on the website)</label>
            <label><input type="checkbox" id="cl_gl" checked> Game log</label>
            <label><input type="checkbox" id="cl_ev" checked> Event leaderboard points from the server (kills, deaths, play time per registration)</label>
            <label><input type="checkbox" id="cl_rep" checked> Player reports (/report)</label>
            <label><input type="checkbox" id="cl_srv" checked> On the Minecraft server too: Minecraft's own statistics and the plugin's inventory snapshots (needs plugin 1.7.9, the server must be running)</label>
            <label><input type="checkbox" id="cl_mod"> Moderation history: bans, mutes, warnings, IP bans (off by default)</label>
          </div>
          <div class="row"><input type="text" id="cl_conf" placeholder="Type CLEAR" autocomplete="off" style="max-width:180px"><button class="btn red" id="cl_go">CLEAR PLAYER DATA</button></div></div>`;
      const cq = s => box.querySelector(s);
      cq('#cl_go').onclick = async () => {
        if (cq('#cl_conf').value.trim() !== 'CLEAR') return toast('Type CLEAR in the box first.', true);
        if (!confirm('Delete the ticked player data now? This cannot be undone.')) return;
        const body = { confirm: 'CLEAR', stats: cq('#cl_stats').checked, inventories: cq('#cl_inv').checked, gamelog: cq('#cl_gl').checked, eventStats: cq('#cl_ev').checked, reports: cq('#cl_rep').checked, server: cq('#cl_srv').checked, moderation: cq('#cl_mod').checked };
        cq('#cl_go').disabled = true;
        try { const r = await api('/api/admin/players/clear', { method: 'POST', body }); const c = r.cleared || {};
          const parts = [c.stats !== undefined && c.stats + ' players', c.inventories !== undefined && c.inventories + ' inventories', c.gamelog !== undefined && c.gamelog + ' log lines', c.eventStats !== undefined && c.eventStats + ' event stats', c.reports !== undefined && c.reports + ' reports', c.moderation !== undefined && c.moderation + ' moderation entries'].filter(Boolean);
          toast('Cleared ' + parts.join(', ') + (c.server ? '. The Minecraft server clears its side within 15 seconds; the result shows in the staff channel.' : '.'));
          cq('#cl_conf').value = ''; draw();
        } catch (x) { toast(x.message, true); }
        cq('#cl_go').disabled = false;
      };
      const q = box.querySelector('#ps_q');
      const draw = async () => { box._q = q.value; let d; try { d = await api('/api/admin/players?q=' + encodeURIComponent(q.value.trim())); } catch (x) { box.querySelector('#ps_list').innerHTML = `<p class="msg err">${esc(x.message)}</p>`; return; }
        box.querySelector('#ps_list').innerHTML = d.players.length ? `<p class="soft small">${d.players.length} of ${d.total}</p><div class="tablewrap"><table><thead><tr><th>PLAYER</th><th class="num">PLAYED</th><th class="num hide-s">KILLS</th><th class="num hide-s">DEATHS</th><th class="hide-s">LAST SEEN</th></tr></thead><tbody>${d.players.map(p => `<tr><td><a href="#" data-pl="${esc(p.name)}"><b>${esc(p.name)}</b></a> <span class="lv-tag">${p.be ? 'Bedrock' : 'Java'}</span>${p.online ? ' <span style="color:#7fdc6c">●</span>' : ''}</td><td class="num">${p.play} h</td><td class="num hide-s">${p.kills}</td><td class="num hide-s">${p.deaths}</td><td class="hide-s small soft">${esc(new Date(p.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="soft">Nobody found. Stats appear after a player plays on a server with plugin 1.7.0+.</p>';
        box.querySelectorAll('[data-pl]').forEach(a => a.onclick = ev => { ev.preventDefault(); playerStats(box, a.dataset.pl); }); };
      q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(draw, 250); };
      return draw();
    }
    let d; try { d = await api('/api/admin/players/' + encodeURIComponent(name)); } catch (x) { box.innerHTML = `<p class="msg err">${esc(x.message)}</p><button class="btn grey sm" id="ps_back">BACK</button>`; box.querySelector('#ps_back').onclick = () => playerStats(box); return; }
    const s = d.s || {}, n = v => (+v || 0).toLocaleString('en-IN'), h = t => statValue('play_one_minute', +t || 0);
    const cards = [['Time played', h(s.play)], ['Deaths', n(s.deaths)], ['Players killed', n(s.pkills)], ['Mobs killed', n(s.mobs)], ['Blocks mined', n(s.mined)], ['Blocks placed', n(s.placed)], ['Diamond ore', n(s.diamonds)], ['Ancient debris', n(s.debris)], ['Advancements', n(s.adv)], ['Distance', d.dist + ' km']];
    const allRows = Object.entries(d.all || {}).map(([k, v]) => [statName(k), statValue(k, v), k]).sort((a, b) => a[0].localeCompare(b[0]));
    const TY = [['mined', 'Blocks mined'], ['used', 'Used / placed'], ['crafted', 'Crafted'], ['broken', 'Tools worn out'], ['picked_up', 'Picked up'], ['dropped', 'Dropped'], ['killed', 'Mobs killed'], ['killed_by', 'Killed by']];
    box.innerHTML = `<div class="card"><div class="row" style="align-items:center"><div class="ps-top" style="flex:1"><img src="/api/head/${encodeURIComponent(d.name)}.png${d.uuid ? '?u=' + encodeURIComponent(d.uuid) : ''}" alt=""><div><h2 style="margin:0">${esc(d.name)}</h2><p class="soft small" style="margin:4px 0 0">${d.be ? 'Bedrock' : 'Java'}${d.online ? ' · <span style="color:#7fdc6c">● online now</span>' : d.at ? ' · last seen ' + esc(new Date(d.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : ''}${d.uuid ? ' · <code>' + esc(d.uuid) + '</code>' : ''}</p></div></div><button class="btn grey sm" id="ps_back">← ALL PLAYERS</button></div>
        ${d.s ? `<div class="ps-grid" style="margin-top:12px">${cards.map(([l, v]) => `<div class="ps-s"><span>${esc(l)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '<p class="soft">No statistics yet.</p>'}</div>
      <div class="card"><div class="row" style="align-items:center;gap:8px"><h2 style="margin:0;flex:1">EVERY STATISTIC</h2><input type="search" id="ps_f" placeholder="Search: diamond, zombie, jump, elytra…" style="max-width:320px"></div>
        <p class="soft small">Everything Minecraft counts for this player. Per block, item and mob lists update every 5 minutes while they play.</p>
        <div class="ps-cols" style="margin-top:10px"><div><h3>GENERAL (${allRows.length})</h3><div class="ps-tbl" data-sec="all">${allRows.map(([l, v, k]) => `<div class="r" data-k="${esc((l + ' ' + k).toLowerCase())}"><span>${esc(l)}</span><b>${esc(v)}</b></div>`).join('') || '<p class="soft small" style="padding:8px">Nothing yet.</p>'}</div></div>
          ${TY.map(([k, l]) => { const rows = Object.entries((d.typed || {})[k] || {}).sort((a, b) => b[1] - a[1]); return `<div><h3>${l.toUpperCase()} (${rows.length})</h3><div class="ps-tbl">${rows.map(([m, v]) => `<div class="r" data-k="${esc((statName(m) + ' ' + m).toLowerCase())}"><span>${esc(statName(m))}</span><b>${n(v)}</b></div>`).join('') || `<p class="soft small" style="padding:8px">${d.typed ? 'Nothing.' : 'Comes within 5 minutes of playing (plugin 1.7.3).'}</p>`}</div></div>`; }).join('')}</div></div>
      ${d.events.length ? `<div class="card"><h2>MTC EVENTS</h2><div class="tablewrap"><table><thead><tr><th>EVENT</th><th>TEAM</th><th class="num">POINTS</th><th class="num hide-s">PLAYED</th><th class="num hide-s">KILLS</th></tr></thead><tbody>${d.events.map(e => `<tr><td><a href="/event?slug=${encodeURIComponent(e.slug)}" target="_blank">${esc(e.title)}</a></td><td>${esc(e.team || '–')}</td><td class="num">${e.points == null ? '–' : e.points}</td><td class="num hide-s">${e.hours == null ? '–' : e.hours + ' h'}</td><td class="num hide-s">${e.kills == null ? '–' : e.kills}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
    box.querySelector('#ps_back').onclick = () => playerStats(box);
    const f = box.querySelector('#ps_f');
    f.oninput = () => { const t = f.value.trim().toLowerCase(); box.querySelectorAll('.ps-tbl .r').forEach(r => { r.hidden = !!t && !r.dataset.k.includes(t); });
      box.querySelectorAll('.ps-cols > div').forEach(sec => { sec.hidden = !!t && !sec.querySelector('.r:not([hidden])'); }); };   // while searching, only sections with a match
  }

  window.MTCX = { creatorOverview, playerStats, gameLogs, mcServer, liveControl, answersPanel, teamsAdmin, chatBridge, inventories, worldBackups, remindBox, seasonCard, botProfile, serverControl, promoCard, community, season, stats, notes, modSummary, whitelist, checkCell, bindCheck, templateBar, duplicate, saveTemplate };
})();
