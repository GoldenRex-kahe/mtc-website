# Instructions for AI assistants (ChatGPT, Codex, Claude and others)

This is the MC Thamizh Creators (MTC) website, Discord bot and Minecraft plugin.

1. **Read `SITE-GUIDE.md` first.** It describes everything: deploying, files, design system (colours, fonts, icons),
   writing style, features, data, settings, testing and conventions.
2. **Update `SITE-GUIDE.md` with every change** you make (the matching section plus a line in its Change log), in the
   same commit.
3. Never print, commit or send secrets (`.env`, the Discord bot token, `ADMIN_PASSWORD`, `client_secret*.json`).
   Never post test messages to the real Discord server.
4. Test on a local copy (SITE-GUIDE.md §11) before committing. Check `git diff --stat` before every commit.
5. Deploy = commit and push to `main`, then the owner restarts the server in the Pterodactyl panel. Never tell the
   owner to edit code files in the panel's File Manager (it blocks the next `git pull`).
6. Keep the Minecraft pixel look, plain short English, and phone support (375 px).
