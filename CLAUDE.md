# MTC website: instructions for Claude

Read `AGENTS.md` and `SITE-GUIDE.md` before working. The same rules apply:

- `SITE-GUIDE.md` is the project's handoff guide. Update it (section + Change log line) in the same commit as every change.
- Never print or commit secrets; never post tests to the real Discord.
- Test on a local copy (port 4501), run `node --check` on changed JS, build the plugin with `plugin\build.bat` when Java
  changes, check `git diff --stat`, then commit and push to `main`.
