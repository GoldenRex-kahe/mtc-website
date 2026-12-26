# MTC Website: full guide (read this first)

The handoff document for **MC Thamizh Creators (MTC)**: the website, its Discord bot and its Minecraft plugin. Anyone
(a person, Claude, ChatGPT or any other assistant) taking over the work should read this file first; it explains what
exists, how it looks, where everything lives and the rules for changing it.

> **Keep this file up to date.** Every change to the site, the bot or the plugin updates the matching section here and
> adds a line to the **Change log** at the bottom, in the same commit. If this file and the code disagree, the code
> wins; fix this file.

Last updated: 2026-12-26 (plugin 1.9.2)

---

## 1. What it is

- **Live site:** https://mtc.kovaihost.cloud (Discord login, public pages, admin area at `/admin`).
- **Who it is for:** a Discord community of Tamil Minecraft YouTubers. Monthly Minecraft events, a creators directory,
  a showcase, leaderboards, polls and a staff dashboard that also runs the event's Minecraft server.
- **Three parts in one repository:**
  1. **Website + API** — Node.js, no npm dependencies (`server/`), pages in `test-site/`.
  2. **Discord bot** — inside the same Node process (`server/discord.js`, `server/gateway.js`): slash commands,
     announcements, DMs, chat bridge, alerts.
  3. **Minecraft plugin** — `plugin/` (Java, Paper/Spigot 1.18+), "MTCServerControl". It talks to the website.
- **Repository:** GitHub `GoldenRex-kahe/mtc-website` (private), branch `main`.

## 2. Deploying and running

- **Hosting:** Pterodactyl panel (Kovaihost), Node 25 egg. On every start the panel runs `git pull` (AUTO_UPDATE) and then
  `node server.js`. So: **commit and push to `main`, then restart the server in the panel**, then Ctrl+F5 in the browser.
- **Never edit code files in the panel's File Manager.** A changed tracked file makes `git pull` stop with "Your local
  changes would be overwritten", and the site silently keeps running the old code. Fix: delete the changed file in the
  File Manager and restart (Git restores it). Only `data/` and `.env` are meant to be edited on the server.
- **Plugin updates:** the plugin downloads a newer `MTCServerControl.jar` from the website by itself (since 1.6.0) into
  Bukkit's `plugins/update` folder; it is used after the next Minecraft restart. Build it with `plugin\build.bat`
  (on Windows: `cmd //c "plugin\build.bat"`), commit the jar, push, restart the website.
- **Run locally:** `node server.js` (or `start.bat`). Needs a `.env` (see §9). `MTC_NO_BOT=1` skips Discord,
  `MTC_NO_LIVE=1` skips the YouTube/live background checks. See `PTERODACTYL.md` for the panel setup.

## 3. Files and folders

```
server.js                 entry point (requires server/app.js)
server/
  app.js                  HTTP server, routing, pages, auth, events, registrations, creators, YouTube reading,
                          Minecraft detection (mcVerdict), clean URLs, loading screen injection, Discord commands
  env.js                  reads .env into cfg
  db.js                   JSON store (data/db.json) with save(), ids, backups
  discord.js / gateway.js Discord REST helpers / gateway (bot online, slash commands, buttons)
  community.js            polls, ideas, team finder, season leaderboard + badges, live-creator detection,
                          link previews (previewFor), stats dashboard
  creators.js             CREATOR LEADERBOARD: monthly season from YouTube uploads, Hall of Fame, ALL CREATORS overview
  teams.js                event teams (captain, vice, invite codes, requests, approval, edit deadline)
  plugin.js               website side of the Minecraft plugin (state, staff list, whitelist, tab list text, backups)
  sharing.js              possible account sharing alerts (new connection / device per player)
  live.js                 live server control: players, stats, game log, moderation, combat settings, admin players
  bridge.js               Discord <-> Minecraft chat bridge, death log, inventory snapshots
  theme.js                seasonal look (snow, Diwali lights...)
  botprofile.js           the bot's avatar / banner
  audit.js                activity log
  statuscard.js, mcping.js server status card / Minecraft ping
  youtube.js              creator channel extras (creators-extra.json)
  fonts/                  PressStart2P.ttf (for server-drawn images)
test-site/                everything the browser gets (served from here)
  index.html              home (hero, events timeline, team 3D skins, creators of the month, creators grid, showcase, about, partners)
  event.html              one event (?slug=)          leaderboard.html  EVENTS / CREATORS tabs, podiums with 3D skins
  creator.html            creator profile (?u=)       community.html    polls, ideas, team finder
  apply.html              apply to join MTC           account.html      the member's own account
  admin.html              staff dashboard             about.html        redirects to /#about
  scene.js                3D scenes on the home page
  assets/
    app.css nav.css       design system (see §5)       app.js   shared helpers (window.MTC: api, esc, head3d, skinUrl...)
    nav.js                top menu + footer            px.js    swaps emoji for pixel (Lucide-style) icons
    admin-extra.js        most admin panels (window.MTCX)  messages.js, forms.js, dtpick.js, md.js, archive.js
    promo.js              announcement popup           seasonal.js  snow / lights overlays
    loader.html           the loading screen (injected by the server into every page)
    badgeart.js           pixel badge renderer (browser + server) badges/  automatic badge SVGs
    logo.png favicon-*    brand                        fonts/   Noto Sans Tamil (woff2)
    bg/ scenes/ skins/ emotes/ partners/ icons/   pictures, 3D scene data, Minecraft skins, emote animations, partner logos, social icons
  logos/                  creator channel logos
plugin/                   Minecraft plugin source (src/cloud/kovaihost/mtc/*.java), resources/plugin.yml + config.yml, build.bat, MTCServerControl.jar
data/                     (not in Git) db.json, creatorboard.json, creators.json, uploads/, backups/, archive/, caches, logs
creators-extra.json       verified creator channels (logo, channel link, Minecraft name)
BLUEPRINT.md              the original plan from Nov 2026 (history only; this guide replaces it)
PTERODACTYL.md            panel setup notes
```

## 4. Pages and URLs

- **Clean addresses:** every page works without `.html`: `/leaderboard?tab=creators`, `/event?slug=chunk-bound`,
  `/creator?u=name`, `/community`, `/apply`, `/account`, `/admin`. Old `…/x.html` links get a 301 to the clean one
  (app.js, top of the request handler; `PAGES()` lists the pages from `test-site/*.html`). Always write clean links.
- **Link previews** (Discord, WhatsApp…): `previewFor()` in community.js builds title, text and picture per page
  (events with countdown/spots/prize, creators, both leaderboards with their top 3, community, apply, about, account).
  The creator leaderboard preview reads a cached board (`creatorBoard.latest()`).
- **Admin-only mode** (`settings.maintenance`): visitors see a "back soon" page; preview bots still get the tags.

### Admin dashboard (`/admin`)
Groups and tabs: **PEOPLE** Applications, Creators (channels to verify, ALL CREATORS: verified / not verified + activity
filters, verify by hand, on the site, hidden), Members · **EVENTS** Events, Registrations, Showcase, Season & badges
(points, seasons, creator leaderboard settings + progress bar, bonus points, badges) · **DISCORD & SERVER** Messages,
MC Server (Overview, Event, Moderation, Server & whitelist, Discord chat, Inventories, World backups, Players, Logs,
Console & restarts), Bot profile · **WEBSITE** Community, Popup & theme · **SYSTEM** Stats, Activity, Backups.

## 5. Look and feel (design system)

- **Style:** dark Minecraft pixel look. Chunky 3px black borders, square corners, flat blocky buttons, pixel icons,
  inset/raised "block" shadows. No rounded corners, no soft gradients on buttons.
- **Colours** (`:root` in `assets/app.css`):

| Variable | Value | Use |
|---|---|---|
| `--canvas` | `#150E08` | page background |
| `--surface` / `--surface2` / `--stone` | `#21160D` / `#2a1d12` / `#2E2118` | cards, inputs, panels |
| `--line` | `#3a2a1c` | dividers |
| `--ink` | `#F7EBD8` | main text |
| `--soft` | `#B3A18B` | secondary text |
| `--accent` | `#F7931E` (MTC orange) | buttons, highlights, points |
| `--accent-ink` | `#1A0F05` | text on orange |
| `--good` / `--bad` / `--warn` / `--info` | `#4c9a2a` / `#a63a2b` / `#c7922b` / `#3a78b8` | states |
| podium gold / silver / bronze | `#e0b528` / `#c9cdd2` / `#c07a3d` | 1st / 2nd / 3rd |
| Discord embeds | `0xF7931E` | bot cards |

- **Fonts:** `--display` = **Press Start 2P** (headings, buttons, numbers; Google Fonts), `--text` = **Archivo** 400/600/800
  (body; Google Fonts). Tamil text falls back to **Noto Sans Tamil** (`assets/fonts`, as "MTC Tamil" / "MTC Tamil Display").
  Headings are UPPERCASE in the pixel font.
- **Icons:** write emoji in the HTML/JS; `px.js` swaps them for pixel icons. An emoji with no mapping becomes a star, so
  add new ones to px.js (e.g. 👎 down, 🔀 spin, 🔓 key, 🚶 person, 🕑 clock, 📊 vote, 📌 note, 🛡 shield, 🌙 sleep, 📍 flag,
  🧊 gem, 🔇 ban, 🚩 flag, ⚡ zap, 🗡 sword…). Medal emoji all look alike after the swap: use coloured place numbers.
- **Minecraft skins:** `MTC.head3d(skin, size)` for 3D heads; full 3D bodies use **skinview3d 3.0.1** (CDN) on the home
  page (team, peeking characters, creators-of-the-month podium) and on the leaderboard podiums (#1 cheers under a crown,
  #2/#3 turned to the middle, idle breathing). Skins come from `/api/skin/<name>` (Java), `/api/skin-be/` (Bedrock),
  `/api/skin-off/` (offline); missing = Steve. Heads: `/api/head/`.
- **Loading screen:** `assets/loader.html`, added by the server right after `<body>` of every page: glowing floating
  logo with a shine, 12-block bar filling as fonts and pictures load, rising embers, rotating tips ("Loading chunks",
  "Placing blocks"…), fades out with a zoom/blur. Gone at most 4 s after the page is there (8 s in all), skipped on Back,
  calm with reduced motion. Keep it self-contained (inline CSS/JS).
- **Seasonal:** snow, Diwali lights etc. from Admin → Popup & theme (`theme.js`, `seasonal.js`); not on admin pages.
- **Responsive:** everything must work at 375 px wide (phones); check mobile after UI changes.

## 6. Writing style (all text on the site, in Discord and in the plugin)

- Plain, short, everyday English for Tamil teenagers; no jargon, no technical words in visitor-facing text.
- Say what something does, not how it works. Buttons in CAPS in the pixel font ("CHECK YOUTUBE NOW", "SAVE").
- Don't mention subscriber counts on the creator leaderboard ("counted from Minecraft uploads").
- Minecraft chat/tab text uses § colour codes: gold `§6` brand, yellow `§e` event, grey `§7` info, red `§c` ADMIN,
  aqua `§b` STAFF.

## 7. Features (what exists)

- **Events:** statuses soon/open/live/completed/unsuccessful/cancelled (optional automatic status per event: `autoStatus` +
  `openAt` soon->open, `start` ->live, `end` ->completed, checked every 20 s by `autoStatusTick` in app.js, forward only;
  `closeAt` stops registration by time without changing the status, exposed as `regClosed`), registration forms (custom questions;
  renaming a choice moves its saved answers), slots, prize, banner, rules, teams (solo / teams / both; captain picks
  vice; invite codes; join requests; optional admin approval; edit deadline; "[No Team]" tag), check-in, results,
  feedback, Discord announcements and reminders, auto-whitelist (Java + Bedrock), Google Sheets export.
- **Event leaderboard + seasons** (community.js): points for played / 1st / 2nd / 3rd / placed, bonus points, seasons,
  automatic badges (first event, regular, veteran, podium, winner, triple crown, season champion, reliable, verified
  creator, Creator of the month, showcase, idea maker) and custom pixel badges made in the badge maker.
- **Creator leaderboard** (creators.js): one season per calendar month (IST). Every verified creator's channel is read
  every hour (feed + channel pages); each upload is then checked on its own page for its **game** and **real date**
  (stream start time for lives). Only checked, dated, Minecraft uploads count. Points (admin can change): video 10,
  live 8, short 3, MTC showcase upload 15 (max 5/month); max 3 uploads counted per day. On the 1st: top 3 saved to the
  Hall of Fame, announced in Discord, winner gets the **Creator of the month** badge (moves to the next winner).
  Progress bar in Admin → Season & badges. Home page shows the top 3 on a 3D-skin podium.
- **Minecraft detection** (`mcVerdict` in app.js): 1) YouTube's game card under the video, 2) the title with the
  channel's own name removed, Minecraft-only words (SMP, bedwars, nether…; not "craft", "mods", "hardcore"), a long
  list of other games, 3) the video's tags. Never the description. Used for live detection and the creator board.
- **Live creators:** creators streaming Minecraft show on the home page (community.js `checkLive`).
- **Creators directory and profiles:** verified channels with logo, latest Minecraft videos/streams/shorts (exact dates
  for the latest 15 from the feed), badges, 3D skin. **Channel name and logo follow YouTube** (`refreshCreators` in
  youtube.js): checked 3 min after start and every 12 h, or now with Admin → Creators → ON THE SITE → ⟳ SYNC FROM
  YOUTUBE. A changed logo is saved as `logos/<key>.v<hash>.jpg` (git-ignored; never overwrite the old tracked logos,
  that breaks the panel's `git pull`). `logoSrc` in creators-extra.json remembers the YouTube picture URL.
- **Community:** polls (also voted in Discord), event ideas, team finder.
- **Auto off / on** (like Aternos): `plugin/launcher` (`MTCLauncher.jar`) runs in the panel in place of the server jar and asks
  `GET /api/plugin/power` (`server/power.js`) every 20 s. Default: on 15 min before an opening, off 60 min after closing, not when
  the next opening is under 2 h away, anyone is online or a backup runs. While off it shows the MOTD (Java and Geyser) and
  the site counts the server as offline without a "server is offline" alert. No answer from the website = Minecraft starts or stays on.
  Before it turns off (2 min after the last person left) the plugin makes a backup in the Drive subfolder "Before auto off (newest
  only)"; the previous one is deleted once the new one is uploaded. TURN MINECRAFT OFF NOW makes a normal backup instead. Two failed
  tries = off without it, with a staff alert.
  Settings: Admin → MC Server → Server & whitelist. Panel **Stop** ends the launcher too, so nothing starts by itself then.
- **Automatic messages and checks** (`server/autopilot.js`, card in Admin → MC Server → Server & whitelist, a switch for each):
  "server is starting" for players and a day recap picture (both only when a channel for players is picked there; default off),
  a DM 30 min before day 2 and later (needs daily hours; day 1 has the 1 h / 10 min reminders), staff messages when Minecraft
  starts / turns off, a staff alert when it is not ready 5 min before opening or stays down 4 min while open, a check about 1 h
  before every opening, and a weekly check of the newest backup (`server/backupcheck.js` reads parts of the zip in Drive: file
  list, every `level.dat`, 12 random files; it is not a full restore). Not while an event is open.
  Recap: collected in `settings.plugin.auto.recaps` from the plugin's live data (registered players only), posted 2 min after the
  daily hours end, or when an event without daily hours is completed. Needs 2+ players. SEE LAST RECAP shows it any time.
  Discord: `/server action:` Status / Start / Stop for admins (same rules as the buttons on the site).
- **Possible account sharing** (`server/sharing.js`, card in MC Server → Moderation, on by default): every account's internet
  addresses, device / client and game language are remembered (`settings.plugin.live.share`). Same provider network = quiet; new
  network = soft staff alert, then learned; another player's address, or new network + other device / language = LIKELY alert
  with ping, again at each visit (6 h) until IT'S FINE is pressed. A hint, never an automatic punishment. An address used by 4+
  other players is ignored. Addresses are never shown in Discord or on the card. Bedrock device needs Floodgate on the same server.
- **Spawn kill protection** (`SpawnGuard.java`, card in MC Server → Event, on by default): nobody can hurt a player for 2 min after a
  respawn and 5 min after the first join; attacking ends it; optional same-killer cooldown. Mobs, falls, lava and end
  crystals still hurt. Staff alert when someone kills the same player 3 times in 10 min. Turn it off for duel / arena events.
- **Leaderboard: go back** (card in MC Server → Event): puts the event board back to one of the website's copies (`data/backups`; the
  daily one is made about 5:30 AM IST = the evening before), with a preview. Points are "statistics now minus at the start", so the
  start (`registration.stats.base`) is moved, never the statistics. Saves a `before-board` copy first (= undo).
- **Report reminder** (card in MC Server → Moderation): a chat line about `/report` every 60 min while players are online (first after 10).
- **Take action → Player:** one line per person, from the website accounts (`people()` in `live.js`); type the account name or the
  Minecraft name, the Minecraft name is filled in from the account. A name that fits two people must be picked. Players without an account come last.
- **Moderation and server control** (with the plugin): warn/mute/kick/ban, IP ban, website block, DMs, history, rules,
  live players, console, restarts, game log (like CoreProtect; to Discord for good, last 3000 on the site), PvP/mob log,
  combat tag + anti-logout, every Minecraft statistic per player (admins only, searchable), death inventories in detail
  with GIVE BACK, Discord chat bridge, death log channel, Drive whole-server backups with one-click restore (a world is the folder with
  `level.dat`; newer Paper keeps dimensions in `world/dimensions/minecraft/<name>`, counted as part of `world`).
- **Tab list (plugin):** framed header (MTC EVENTS, event, Day X of Y, OPEN until / CLOSED), footer (online, staff,
  ping, team or role, website), ADMIN / STAFF tags in tab and chat (per person: Auto / ADMIN / STAFF / No tag).
- **Alerts:** failures and successes to admins in Discord; staff list from Discord roles + extra names + LuckPerms groups.

## 8. Data

- **`data/db.json`** (JSON store, `D()` in code): `events registrations media profiles announcements users applications
  settings messages scheduled polls suggestions badgeAwards feedback modNotes`. `settings` holds alerts, maintenance,
  season, promo, plugin (key, staffExtra, staffGroups, staffTags), creatorBoard, creatorWins, creatorChamp, theme…
- **`data/creatorboard.json`:** creator leaderboard uploads (`items[videoId] = {c, type, at, title, mc, chk, dated, game}`),
  saved seasons (Hall of Fame), lastMonth.
- Other: `creators.json` (Discord creator members cache), `uploads/`, `backups/` (daily), `archive/`, caches, `activity.log`.
- Save with `store.save()` after changing `D()`.

## 9. Settings and secrets (`.env`, never commit)

`PORT HOST PUBLIC_URL SESSION_SECRET ADMIN_PASSWORD DISCORD_TOKEN DISCORD_CLIENT_ID DISCORD_CLIENT_SECRET DISCORD_GUILD_ID
DISCORD_CREATOR_ROLE_ID DISCORD_ANNOUNCE_CHANNEL_ID DISCORD_INVITE_URL DISCORD_INVITE_CHANNEL_ID ADMIN_DISCORD_IDS
ADMIN_ROLE_IDS REQUIRE_CREATOR_ROLE DATA_DIR BACKUP_KEEP ARCHIVE_UPLOADS`.
Never print or commit the bot token, `ADMIN_PASSWORD`, the session secret or Google client secrets (`client_secret*.json`
is git-ignored). Never post test messages to the real Discord.

## 10. Code conventions

- Routes: `on(method, path, async (req, res, params, url) => …)`; `needAdmin(req)` / `needUser(req)`; `readBody(req)`;
  return an object for JSON; `err(status, message)` for errors (message is shown to the user). Writes need the
  `X-MTC: 1` header (the site's `api()` adds it).
- Modules are installed with a context object: `require('./x')({ on, D, store, cfg, … })`, return `NO_LOG` lists etc.
- Files use **CRLF** line endings on Windows; Git stores LF (`.gitattributes`). When editing with scripts, keep endings.
- No npm packages. Browser code is plain JS (no build step).
- Plugin ↔ website: GET `/api/plugin/state` every 15 s, POST `/api/plugin/live` every 2 s, POST `/api/plugin/events`,
  `/api/plugin/report`, Bearer key from `settings.plugin.key`.

## 11. How to test a change (no risk to the live site)

1. Copy `server/ test-site/ package.json creators-extra.json` and `data/db.json` into a temp folder.
2. `.env` there: `PORT=4501`, a test `ADMIN_PASSWORD`, test `SESSION_SECRET`, `PUBLIC_URL=http://localhost:4501`.
3. In the copy's db: maintenance off, `settings.staffLogin = { mode: 'open', key: 24 chars }` so the password login works.
4. `MTC_NO_BOT=1 MTC_NO_LIVE=1 node server/app.js`, log in with POST `/auth/admin`, check pages in a browser
   (desktop and 375 px), then stop the server and delete the copy.
5. `node --check` every changed JS file; build the plugin if Java changed.

## 12. Rules for whoever works on this next

1. **Update this guide** in the same commit as every change (section + change log line).
2. Look at `git diff --stat` before committing; files have rolled back silently before.
3. Commit to `main` with a clear message and push; tell the owner to restart the panel (and Minecraft for plugin changes).
4. Test on a copy first (§11). Never test against the real Discord channels.
5. Keep the pixel look, the plain writing style and mobile support.

---

## Change log (newest first)

- **2026-12-26** — Leaderboard: go back to an earlier copy, with preview and undo (`/api/admin/live/board`).
- **2026-12-25** — Moderation: the player box lists website accounts (no duplicate names) and fills in their Minecraft name.
- **2026-12-25** — Plugin 1.9.2: spawn kill protection (`SpawnGuard.java`), possible account sharing alerts (`server/sharing.js`),
  spawn kill alert and an hourly `/report` reminder in the game chat.
- **2026-12-24** — Automatic messages and checks (`server/autopilot.js`, `server/backupcheck.js`), day recap picture
  (`renderRecap` in `statuscard.js`) and `/server action:` for admins. Plugin 1.9.1 sends weapon, distance and health with each kill.
- **2026-12-24** — Plugin 1.9.0: a backup before every auto off, in its own Drive folder with only the newest kept. "Backups are
  overdue" no longer counts the time Minecraft was off (it fired when the server came back on in the morning).
- **2026-12-24** — Thank-you picture uses the same skins as the website (uploaded, Bedrock and offline too; those showed Steve)
  and full 16-letter names. Event page: with two teams where one is much smaller (17 hiders, 1 seeker) the boxes stack.
- **2026-12-23** — Auto off / on for the Minecraft server: new launcher `MTCLauncher.jar` 1.0.0 (`plugin/launcher`), `server/power.js`,
  AUTO OFF / ON card in Server control. Off by default. Plugin 1.8.9 sends the real number of people online (vanished admins too).
  `build.bat` builds both jars.
- **2026-12-23** — Plugin 1.8.8: `/invsee`, `/endersee` and `/armorsee` also work for offline players (Paper only), from their
  saved player file (`OfflineInv.java`, `Nbt.java`). With `edit`, only changed slots are written, when the view closes or the
  player starts to join; the file as it was before is kept in the plugin folder (`invsee-backup/<uuid>.dat`, last change only).
  Looking only if the player last played on another Minecraft version or an item cannot be read.
- **2026-12-23** — Plugin 1.8.7: in-game admin commands (`mtc.admin`, `InvSee.java`) for online players: `/invsee <player>`
  (alias `/insee`), `/endersee <player>` (`/ensee`, `/ecsee`) and `/armorsee <player>` (armour and hands). Looking only;
  add `edit` to change the inventory or ender chest. The view closes when the player leaves.
- **2026-12-23** — Chrome memory: the snow on the boxes (`seasonal.js`, winter / Christmas) was redrawn every second because
  countdown text changed. It is now redrawn only when boxes come, go or move. Server status timers (`event.html`) are
  stopped before new ones start, and a background tab does not check the server.
- **2026-12-23** — Server status address boxes (`.sv-ips`): an IP and its port share a row, a value over 26 characters gets
  its own row, and every row fills the width.
- **2026-12-23** — Plugin 1.8.6: a vanished admin's deaths, advancements (Paper) and combat log outs are not announced in
  game or in the Discord chat, and their chat goes to other admins only (marked "[VANISHED, admins only]"). The staff
  logs still record them.
- **2026-12-23** — Event page gaps: without a registration form the Registration message is a full-width bar and At a
  glance uses the whole width (`.ev-strip.stack`); a lone About / Notes card is full width with space before Server
  status; the player list fills the width in columns.
- **2026-12-23** — Plugin 1.8.5: vanish stays on after a rejoin or restart (`vanished.txt` in the plugin folder; dropped if
  the player is no longer an admin), with no join message in game or Discord. The vanished admin sees "YOU ARE VANISHED"
  above the hotbar; other admins see [VANISHED] next to the name in tab.
- **2026-12-23** — Plugin 1.8.4: vanished admins are left out of every public count (tab online / staff, server list,
  website + Discord status card) and of /report name suggestions; the tab updates at once. The vanished admin sees "You
  are vanished" in tab, other admins "N vanished". Discord chat gets the same leave / join as the players. The admin
  page's live player list still shows vanished admins.
- **2026-12-23** — Thank-you picture: heads are drawn in 3D turned like the website's 3D heads (mostly front, a little
  top and side, hat layer over the face, old 64x32 skins handled); `headOf` in statuscard.js.
- **2026-12-23** — Event ended post now also sends a second "THANK YOU" embed with a picture of every participant's head
  and name (`statuscard.renderThanks`, `thanksCard` in app.js; not for unsuccessful/cancelled events). Event page: the
  Registration card no longer stretches to the height of At a glance while an event is live or coming soon.
- **2026-12-22** — Plugin 1.8.3: `/vanish` sends non-admins a fake "<name> left the game" (and "joined the game" when
  turned off); logging out while vanished shows no quit message.
- **2026-12-22** — Plugin 1.8.2: the tab list footer shows India time (updates every 5 s); new in-game `/vanish` (alias
  `/v`, permission mtc.admin) hides the admin from non-admin players and from their tab list, until toggled off or logout.
- **2026-12-22** — Events: optional automatic status by time (Admin > Events > Edit: "Change the status automatically by
  time", Registration opens, Registration closes). Coming soon -> Registration open at the open time, -> Live now at the
  start, -> Completed at the end; registration closes at the close time (event page shows REGISTRATION CLOSED, the
  register API and Discord /register refuse). Off by default; manual status changes still work.
- **2026-12-22** — Plugin 1.8.1: frozen players (paused / held / countdown / frozen one by one) are not collidable, so
  they do not push each other off a small map or take entity cramming damage, and take no damage at all while frozen.
  Collision comes back when they can move (only for players the plugin changed).

- **2026-12-22** — Plugin 1.8.0: event phase (running / paused / waiting / countdown + seconds left) sent with every
  live report and shown as a banner on Admin → MC Server → Event controls; buttons for the current phase are greyed.
  New HOLD FOR START (`hold`): everyone (not staff) frozen until START COUNTDOWN. Players who join while paused /
  held / counting down are frozen and told why. Paused / held survives a restart (`event-phase.txt`).

- **2026-12-22** — Admin → MC Server → Players: CLEAR PLAYER DATA (type CLEAR; ticks for players list/stats
  `mcstats.json`, inventories `inventories.json`, game log, event stats on registrations, reports, moderation [off by
  default], and the Minecraft server). Plugin 1.7.9 command `clearplayers`: resets online players' statistics, deletes
  `world/stats/*.json` of offline players and the plugin's `inventories/` snapshots. Accounts and registrations stay.

- **2026-12-22** — Admin → MC Server → Inventories: each death snapshot shows cause, killer and weapon, dimension and
  biome, items kept/dropped, XP dropped, players online, and server health (TPS 1/5/15, MSPT, ping, RAM, chunks) with
  coloured bars; a LAG DEATH? badge and a "possible lag" count per player. Stored as `death` on the snapshot (bridge.js).

- **2026-12-22** — Plugin 1.7.8: every death records server health (TPS 1/5/15 min, MSPT, the player's ping, RAM,
  loaded chunks). The Discord death log shows a "Server health" field and marks "possible lag death" when TPS < 15,
  MSPT > 60 or ping > 400 (yellow from TPS < 18.5, MSPT > 45, ping > 200). Saved on the inventory snapshot too.

- **2026-12-21** — Plugin 1.7.7: server slots follow the website (`slots` in `/api/plugin/state` = registrations not
  rejected/cancelled + extra names + staff; config `auto-slots: false` to turn off). The server list hover shows
  MTC EVENTS / N players in game / site instead of player names (Paper; plain Spigot just hides them;
  config `hide-player-names: false`).

- **2026-12-21** — Discord server-status card: online / players now come from the MTC plugin check-in (the website's own
  ping can fail on the same host), the ping only adds MOTD and icon. The card is checked and updated every 2 min from
  posting until the event ends (before, only while LIVE, so an open event always showed "Cannot reach").

- **2026-12-20** — Java skins: saved copy kept 1 h (was 6 h), browsers 10 min, and cleared when a member saves their
  Minecraft name (account page or creator edit), so a changed skin shows at once (`forgetSkin` in app.js).

- **2026-12-20** — Plugin 1.7.6: restore no longer fails with "not a world (no level.dat)" on newer Paper, where
  dimensions live in `world/dimensions/minecraft/...`; old backups restore, new ones list the real `world` folder.

- **2026-12-19** — Creator channel names and logos now refresh from YouTube by themselves (every 12 h) and with a new
  SYNC FROM YOUTUBE button; before, they were saved once at verification and never updated (e.g. BUILDERBASE's new logo).

- **2026-12-15** — Premium loading screen on every page (`assets/loader.html`). Admin → Creators: ALL CREATORS card
  (verified / not verified, activity filters 1/2/3/6 months, inactive 3+ months, Minecraft-only switch). This guide,
  `AGENTS.md` and `CLAUDE.md` added.
- **2026-12-14** — Creator board: only uploads with a checked real date and game count; check reads 4 upload pages at a
  time; progress bar. Real upload dates from each video's page (stream start for lives); creator profiles show exact
  dates for the latest uploads. "Not subscribers" wording removed. Clean URLs without `.html` (+301 redirects) and
  better link previews for every page. Leaderboard podiums with 3D skins.
- **2026-12-13** — Home page Creators of the month podium. Hall of Fame with gold/silver/bronze numbers. Renamed form
  choices keep their answers (choices up to 150 chars). Accurate Minecraft detection (game card, title without channel
  name, tags). Creator of the month badge moves to the newest winner. Staff tag per person (plugin 1.7.5).
  Creator leaderboard (monthly season). Tab list redesign with ADMIN / STAFF tags (plugin 1.7.4).
- **Earlier (plugin 1.6–1.7.3)** — detailed death inventories, admin-only full player statistics, combat log and
  anti-logout, game log, statistics and points, live server control and moderation, Discord chat bridge, Drive backups,
  teams, auto-whitelist, form answer summaries, alerts.
