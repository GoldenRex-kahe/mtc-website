# MTC Server Control (Minecraft plugin)

Opens and closes the event server on the website's schedule (each event's **daily server hours**, or the
OPEN NOW / CLOSE NOW buttons in **Admin > Events > Server control**).

- At closing time everyone except staff is kicked with a message and cannot join until the next opening.
- Staff can always join: `/op`, the `mtc.bypass` permission, or the LuckPerms groups admin, dev, founder, owner
  (LuckPerms gives group members `group.<name>`; edit `bypass-permissions` in config.yml for other groups).
- The server-list MOTD shows OPEN / CLOSED, the opening time and the day (Day 3 of 7).
- Before closing: chat warnings with a sound at 30, 15, 10, 5, 2 and 1 minutes, big titles in the last 5 minutes,
  a countdown boss bar for the last 10 minutes and a 10-to-1 seconds countdown. A title when it opens.
- Backups to Google Drive of the whole server (or worlds only), on a schedule set on the website and right after the server closes;
  the website lists them and restores one with one click, also on a brand-new server.

## Install
1. Download `MTCServerControl.jar` from Admin > Events > Server control and put it in `plugins/` (Paper, Purpur or Spigot 1.18+, Java 17+). Restart.
2. In `plugins/MTCServerControl/config.yml` paste the key from the same admin card into `key:`.
   Optionally set `event:` to the event slug (e.g. `hide-and-seek`); empty = the live event.
3. Run `mtcserver reload` in the console. The admin card shows PLUGIN CONNECTED.
4. Geyser (Bedrock): `passthrough-motd: true` in Geyser's config so Bedrock players see the same MOTD.

## Teams in the tab list and chat (1.2.0)

The event's teams come from the website (Admin > Registrations). The plugin:
- puts every player into their team when they join (matched by the Minecraft name on their website account;
  Bedrock players' `.` prefix from Floodgate is ignored),
- colours names and adds a `[Team]` prefix in the tab list, and a `[Team]` prefix in chat (`[Solo]` for players
  who play alone in a "Both" event),
- shows the event title and day at the top of the tab list, and players online at the bottom.

Teams are picked automatically when the event goes live (players without a team are added to teams with room,
or random teams are drawn), and admins can press AUTO-PICK TEAMS or change a player's team any time; the server
follows within one check (15 s). Turn parts off in `config.yml` under `teams:`. `/mtcserver status` shows the
team count.

## Google Drive backups (set up on the website)

Everything is set in the website's **Admin → Backups**, once. The website hands it to every server that has
the plugin and the website key, so a new server needs no sign-in.

1. In https://console.cloud.google.com/ make a project, turn on the **Google Drive API**, and set up the
   OAuth consent screen (External; add your Google account as a test user).
2. Credentials → Create credentials → **OAuth client ID** → type **TVs and Limited Input devices**. Download its JSON.
3. Admin → Backups → **Google app**: upload that JSON (or paste the client ID and secret) → SAVE.
4. **SIGN IN WITH GOOGLE**: open the link, type the code, allow. The plugin can only see the files it makes itself.
5. Pick or make the **folder**, set the **schedule** (whole server or worlds only, every N hours or fixed times), SAVE.

A whole-server backup has the worlds, plugins with their data, configs and the server jar; Paper's download caches
(`cache`, `libraries`, `versions`), logs and this plugin's own folder are left out (`backup.exclude` adds more).
Backups are named like `MTC Backup - Chunk & Bound Day 3 - 11 Dec 2026, 06.35 PM IST (after closing).zip`.

**Restore** (Admin → Backups → RESTORE): the server downloads the backup and restarts. While it starts, before the
worlds load, the plugin puts the files back (what was there goes to `plugins/MTCServerControl/restore/previous`).
A whole-server restore then stops the server once more without saving, so plugins load the restored files on the
next start: press START in the panel if it does not come back by itself. The server keeps its own port and IP.

**Lost the server?** Make a new one, add this plugin, set `site` and `key` in `config.yml`, `mtcserver reload`,
then press RESTORE on the website.

The old way still works: client ID/secret in `config.yml` and `mtcserver backup link` in the console.

## Build
`build.bat` (needs JDK 17+; compiles every file in `src`). `libs/` has the Spigot API and Gson, used only to compile.
