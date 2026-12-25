package cloud.kovaihost.mtc;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Sound;
import org.bukkit.boss.BarColor;
import org.bukkit.boss.BarStyle;
import org.bukkit.boss.BossBar;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerLoginEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.server.ServerListPingEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * MTC Server Control.
 * Asks the MTC website every few seconds whether the event server should be open (the event's daily
 * server hours, or the OPEN NOW / CLOSE NOW buttons in the website admin). When it closes, everyone
 * except staff is kicked with a message and kept out until the next opening; the server-list MOTD
 * follows the same state.
 */
public final class MTCServerControl extends JavaPlugin implements Listener, TabCompleter {

    static final String P = ChatColor.GOLD + "" + ChatColor.BOLD + "MTC " + ChatColor.DARK_GRAY + "» " + ChatColor.RESET;
    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("h:mm a").withZone(ZoneId.of("Asia/Kolkata"));

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8)).build();
    private final AtomicBoolean polling = new AtomicBoolean();
    private BukkitTask pollTask, tickTask, backupTask, bridgeTask, invTask, liveTask, restartTask;
    LiveControl live;
    GameLog gamelog;
    CombatLog combat;
    SpawnGuard guard;
    volatile boolean stopping;
    private BukkitTask logTask;
    DriveBackup backup;
    ChatBridge bridge;
    InvSnapshots inv;
    private BossBar bar;

    // the last answer from the website
    private volatile boolean known, managed, open = true;
    private volatile String motd, kick = "", deny = "", forStaff = "", why = "", eventTitle = "", hours = "";
    private volatile long closesAt, opensAt;
    private volatile int day;
    private volatile boolean listedOnce, sendingRestore, greeted;
    private int tabTicks;
    // auto-whitelist from the website (players registered for the event), Java and Bedrock, kept in whitelist-cache.json
    private volatile boolean wlOn;
    // staff from the website (Discord admins / staff role by their Minecraft name, extra names) and LuckPerms groups set there
    private volatile Set<String> staffNames = new HashSet<>(), adminNames = new HashSet<>();
    private volatile Map<String, String> tagOf = new HashMap<>();   // per person from the website: admin / staff / none
    // staff tags in tab and chat, listed first (team names sort the tab list: "!" comes before letters and numbers)
    private static final String ADMIN_TEAM = "mtc!admin", STAFF_TEAM = "mtc!staff";
    private static final String ADMIN_TAG = ChatColor.RED + "" + ChatColor.BOLD + "ADMIN " + ChatColor.RESET, STAFF_TAG = ChatColor.AQUA + "" + ChatColor.BOLD + "STAFF " + ChatColor.RESET;
    private volatile List<String> staffGroups = null;
    private volatile String wlVer = "", wlMsg = "";
    private volatile Set<String> wlJava = new HashSet<>(), wlBed = new HashSet<>(), wlAny = new HashSet<>();
    private volatile long lastOk;
    private volatile String lastError;
    private boolean warnedNoKey;

    // teams from the website: player name (lower case) -> scoreboard team id, and the chat prefix for that player
    private static final String TEAM_ID = "mtc";
    private final Map<String, String> teamNames = new ConcurrentHashMap<>();   // scoreboard team id -> website team name   // our scoreboard teams are called mtc0, mtc1, ... and mtcsolo
    private final Map<String, String> teamOf = new ConcurrentHashMap<>();
    private final Map<String, String> prefixOf = new ConcurrentHashMap<>();
    private volatile String tabHeader = "", tabFooter = "";

    // closing warnings already sent for the current closing time
    private final Set<Integer> warned = new HashSet<>();
    private long warnedFor, refreshedFor;
    private final Set<Integer> secWarned = new HashSet<>();

    @Override
    public void onEnable() {
        saveDefaultConfig();
        getConfig().options().copyDefaults(true); saveConfig();   // new settings (backup, boss bar) appear in an older config.yml
        backup = new DriveBackup(this);
        backup.applyPendingRestore();   // a restore asked for on the website: swap the worlds now, before Minecraft loads them (load: STARTUP)
        loadWhitelistCache();           // so the whitelist works from the first second, even before the website answers
        bridge = new ChatBridge(this); inv = new InvSnapshots(this); live = new LiveControl(this);
        getServer().getPluginManager().registerEvents(live, this); live.loadPhase(); loadVanished();
        gamelog = new GameLog(this); getServer().getPluginManager().registerEvents(gamelog, this);
        combat = new CombatLog(this); getServer().getPluginManager().registerEvents(combat, this);
        guard = new SpawnGuard(this); getServer().getPluginManager().registerEvents(guard, this);
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getPluginManager().registerEvents(bridge, this);
        getServer().getPluginManager().registerEvents(inv, this);
        getServer().getPluginManager().registerEvents(invSee, this); invSee.start();
        getServer().getPluginManager().registerEvents(new VanishQuiet(), this);   // last: the logs above still get the real death message
        for (String c : new String[]{"mtcserver", "report", "rec", "vanish", "invsee", "endersee", "armorsee"}) if (getCommand(c) != null) Objects.requireNonNull(getCommand(c)).setTabCompleter(this);
        start();
        banner();
    }

    @Override
    public void onDisable() {
        try { invSee.stop(); } catch (Throwable ignored) {}   // save what an admin is changing for an offline player
        stopping = true;   // players leaving because the server stops are not combat log outs
        if (pollTask != null) pollTask.cancel();
        if (tickTask != null) tickTask.cancel();
        if (backupTask != null) backupTask.cancel();
        if (invTask != null) invTask.cancel();
        if (liveTask != null) liveTask.cancel();
        if (restartTask != null) restartTask.cancel();
        if (bridgeTask != null) bridgeTask.cancel();
        try { bridge.stopping(); } catch (Throwable ignored) {}   // "server stopped" in Discord
        if (bar != null) bar.removeAll();
        applyTeams(null);   // take our team colours and prefixes away again
        for (Player p : Bukkit.getOnlinePlayers()) try { p.setPlayerListHeaderFooter("", ""); } catch (Throwable ignored) {}
    }

    String siteUrl() { return site(); }
    private String site() { return getConfig().getString("site", "https://mtc.kovaihost.cloud").replaceAll("/+$", ""); }
    private int pollSeconds() { return Math.max(5, getConfig().getInt("poll-seconds", 15)); }

    private void start() {
        if (pollTask != null) pollTask.cancel();
        if (tickTask != null) tickTask.cancel();
        warnedNoKey = false;
        pollTask = Bukkit.getScheduler().runTaskTimerAsynchronously(this, this::poll, 20L, pollSeconds() * 20L);
        tickTask = Bukkit.getScheduler().runTaskTimer(this, this::tick, 20L, 20L);
        if (backupTask != null) backupTask.cancel();
        backupTask = Bukkit.getScheduler().runTaskTimer(this, () -> backup.maybeRun(), 20L * 90, 20L * 60);   // timed backups, checked every minute
        if (bridgeTask != null) bridgeTask.cancel();
        bridgeTask = Bukkit.getScheduler().runTaskTimerAsynchronously(this, bridge::tick, 40L, 20L);   // Discord chat bridge, every second
        if (invTask != null) invTask.cancel();
        long every = 20L * 60 * Math.max(1, getConfig().getInt("inventory.auto-minutes", 5));
        invTask = Bukkit.getScheduler().runTaskTimer(this, inv::autoSave, every, every);   // inventory snapshots while playing
        if (liveTask != null) liveTask.cancel();
        liveTask = Bukkit.getScheduler().runTaskTimer(this, live::tick, 60L, 40L);   // live control on the website, every 2 seconds
        if (restartTask != null) restartTask.cancel();
        restartTask = Bukkit.getScheduler().runTaskTimer(this, () -> { live.restartTick(); vanishBar(); invSee.tick(); combat.tick(); guard.tick(); if (++tabTicks % 5 == 0) updateTab(); }, 20L, 20L);   // scheduled restarts, combat countdown
        if (logTask != null) logTask.cancel();
        logTask = Bukkit.getScheduler().runTaskTimer(this, () -> { gamelog.flush(); combat.flush(); }, 100L, 100L);   // game log: added-up lines every 5 seconds
    }

    // ------------------------------------------------------------------ talking to the website
    private void poll() {
        if (!polling.compareAndSet(false, true)) return;
        try {
            String key = getConfig().getString("key", "").trim();
            if (key.isEmpty()) {
                lastError = "No key in config.yml. Copy it from the website: Admin > Events > Server control.";
                if (!warnedNoKey) { getLogger().warning(lastError); warnedNoKey = true; }
                return;
            }
            String url = site() + "/api/plugin/state?event=" + enc(getConfig().getString("event", "").trim())
                    + "&players=" + visibleOnline() + "&max=" + Bukkit.getMaxPlayers() + "&staff=" + visibleStaff() + "&all=" + Bukkit.getOnlinePlayers().size()
                    + "&mc=" + enc(Bukkit.getName() + " " + Bukkit.getBukkitVersion()) + "&v=" + enc(getDescription().getVersion()) + backup.statusQuery() + "&wlv=" + enc(wlVer);
            HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(10))
                    .header("Authorization", "Bearer " + key).header("User-Agent", "MTCServerControl/" + getDescription().getVersion()).GET().build();
            HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
            JsonObject j = JsonParser.parseString(res.body()).getAsJsonObject();
            if (res.statusCode() != 200) {
                String msg = "Website said " + res.statusCode() + ": " + str(j, "error");
                if (!msg.equals(lastError)) getLogger().warning(msg);
                lastError = msg;
                return;
            }
            Bukkit.getScheduler().runTask(this, () -> apply(j));
        } catch (Exception ex) {
            String msg = "Cannot reach the website (" + ex.getClass().getSimpleName() + (ex.getMessage() != null ? ": " + ex.getMessage() : "") + "). Keeping the last state.";
            if (!msg.equals(lastError)) getLogger().warning(msg);
            lastError = msg;
        } finally {
            polling.set(false);
        }
    }

    private void apply(JsonObject j) {
        // the first answer after a start is not a change: no "now closed" backup or "now open" message for it
        boolean first = !known, wasOpen = first || !managed || open;
        managed = bool(j, "managed");
        open = !managed || bool(j, "open");
        motd = managed ? str(j, "motd") : null;
        kick = str(j, "kick"); deny = str(j, "deny"); forStaff = str(j, "closedForStaff");
        why = str(j, "why"); hours = str(j, "hours");
        JsonElement ev = j.get("event");
        eventTitle = ev != null && ev.isJsonObject() ? str(ev.getAsJsonObject(), "title") : "";
        closesAt = time(j, "closesAt"); opensAt = time(j, "opensAt");
        day = j.has("day") && !j.get("day").isJsonNull() ? j.get("day").getAsInt() : 0;
        known = true; lastOk = System.currentTimeMillis(); lastError = null;
        applyBackupFromWebsite(j);
        bridge.apply(j);
        applyWhitelist(j);
        applySlots(j);
        JsonElement stf = j.get("staff");
        if (stf != null && stf.isJsonObject()) {
            Set<String> ns = new HashSet<>(); JsonElement na = stf.getAsJsonObject().get("names");
            if (na != null && na.isJsonArray()) for (JsonElement n : na.getAsJsonArray()) ns.add(n.getAsString().toLowerCase(Locale.ROOT).replace(' ', '_'));
            staffNames = ns;
            Set<String> as = new HashSet<>(); JsonElement aa = stf.getAsJsonObject().get("admins");
            if (aa != null && aa.isJsonArray()) for (JsonElement n : aa.getAsJsonArray()) as.add(n.getAsString().toLowerCase(Locale.ROOT).replace(' ', '_'));
            adminNames = as;
            Map<String, String> tg = new HashMap<>(); JsonElement tt = stf.getAsJsonObject().get("tags");
            if (tt != null && tt.isJsonObject()) for (Map.Entry<String, JsonElement> en : tt.getAsJsonObject().entrySet()) tg.put(en.getKey().toLowerCase(Locale.ROOT).replace(' ', '_'), en.getValue().getAsString());
            tagOf = tg;
            JsonElement ga = stf.getAsJsonObject().get("groups"); List<String> gs = null;
            if (ga != null && ga.isJsonArray()) { gs = new ArrayList<>(); for (JsonElement g : ga.getAsJsonArray()) gs.add(g.getAsString()); }
            staffGroups = gs;
        }
        if (!greeted) { greeted = true; connectedLine(); }
        applyTeams(managed && j.has("teams") && j.get("teams").isJsonObject() ? j.getAsJsonObject("teams") : null);
        JsonElement tb = j.get("tab");
        tabHeader = managed && tb != null && tb.isJsonObject() ? str(tb.getAsJsonObject(), "header") : "";
        tabFooter = managed && tb != null && tb.isJsonObject() ? str(tb.getAsJsonObject(), "footer") : "";
        updateTab();

        if (managed && !open) {
            if (wasOpen && !first) {
                getLogger().info("The server is now CLOSED (" + why + "). Kicking everyone except staff.");
                hideBar();
                // a backup right after closing, when nobody is playing
                if (backup.enabled() && backup.linked() && backup.afterClose())
                    Bukkit.getScheduler().runTaskLater(this, () -> backup.run(Bukkit.getConsoleSender(), "after closing"), 20L * 60);
            }
            for (Player p : new ArrayList<>(Bukkit.getOnlinePlayers())) {
                if (bypass(p)) { if (wasOpen && !first) p.sendMessage(P + forStaff); }
                else p.kickPlayer(kick.isEmpty() ? "The server is closed." : kick);
            }
        } else if (!wasOpen && !first) {
            getLogger().info("The server is now OPEN (" + why + ").");
            Bukkit.broadcastMessage(P + ChatColor.GREEN + "The server is open for players now!" + (closesAt > 0 ? ChatColor.GRAY + " (until " + CLOCK.format(Instant.ofEpochMilli(closesAt)) + ")" : ""));
            for (Player p : Bukkit.getOnlinePlayers()) p.sendTitle(ChatColor.GREEN + "" + ChatColor.BOLD + "SERVER OPEN", ChatColor.YELLOW + eventTitle, 10, 60, 20);
        }
    }

    // ------------------------------------------------------------------ teams: colours and [Team] prefixes in the tab list and chat
    /** The name the website knows: lower case, without the Bedrock (Floodgate) prefix. */
    /** the website team a player is in ("" = none) */
    String teamNameOf(Player p) { String id = teamOf.get(norm(p.getName())); return id == null || id.equals(TEAM_ID + "solo") ? "" : teamNames.getOrDefault(id, ""); }
    java.io.File jarFile() { return getFile(); }
    String norm(String name) {
        String n = name == null ? "" : name.trim();
        String bp = getConfig().getString("teams.bedrock-prefix", ".");
        if (bp != null && !bp.isEmpty() && n.startsWith(bp)) n = n.substring(bp.length());
        return n.toLowerCase(Locale.ROOT);
    }
    private static ChatColor color(String c) { try { return ChatColor.valueOf(c); } catch (Exception e) { return ChatColor.WHITE; } }

    /** Make the scoreboard teams match the website (null = remove ours). Runs on the main thread. */
    private void applyTeams(JsonObject t) {
        Scoreboard sb = Bukkit.getScoreboardManager() == null ? null : Bukkit.getScoreboardManager().getMainScoreboard();
        if (sb == null) return;
        Map<String, String> want = new HashMap<>(), pre = new HashMap<>();
        Set<String> ids = new HashSet<>();
        if (t != null && getConfig().getBoolean("teams.enabled", true)) {
            String play = str(t, "play");
            JsonElement le = t.get("list");
            if (le != null && le.isJsonArray()) for (JsonElement x : le.getAsJsonArray()) {
                JsonObject o = x.getAsJsonObject();
                String id = str(o, "id"), name = str(o, "name");
                if (id.isEmpty() || !id.startsWith(TEAM_ID)) continue;
                teamNames.put(id, name);
                ChatColor cc = color(str(o, "color"));
                String prefix = cc + "[" + name + "] ";
                Team team = sb.getTeam(id); if (team == null) team = sb.registerNewTeam(id);
                team.setPrefix(prefix.length() > 64 ? prefix.substring(0, 63) + " " : prefix);
                try { team.setColor(cc); } catch (Throwable ignored) {}   // name colour in the tab list
                team.setAllowFriendlyFire(false); team.setCanSeeFriendlyInvisibles(true);
                ids.add(id);
                JsonElement pl = o.get("players");
                if (pl != null && pl.isJsonArray()) for (JsonElement n : pl.getAsJsonArray()) { want.put(norm(n.getAsString()), id); pre.put(norm(n.getAsString()), prefix); }
            }
            // events where players can also play alone: a grey tag the admin picks (default [No Team])
            JsonElement so = t.get("solo");
            if ("both".equals(play) && so != null && so.isJsonArray() && so.getAsJsonArray().size() > 0) {
                String id = TEAM_ID + "solo", prefix = ChatColor.GRAY + "[" + (t.has("soloLabel") && !t.get("soloLabel").getAsString().isEmpty() ? t.get("soloLabel").getAsString() : "No Team") + "] ";
                Team team = sb.getTeam(id); if (team == null) team = sb.registerNewTeam(id);
                team.setPrefix(prefix); try { team.setColor(ChatColor.GRAY); } catch (Throwable ignored) {}
                ids.add(id);
                for (JsonElement n : so.getAsJsonArray()) { want.put(norm(n.getAsString()), id); pre.put(norm(n.getAsString()), prefix); }
            }
        }
        // ADMIN / STAFF tags: always there (filled in placeInTeam)
        if (!stopping && getConfig().getBoolean("teams.staff-tag", true)) {
            for (String[] st : new String[][]{{ADMIN_TEAM, ADMIN_TAG, "RED"}, {STAFF_TEAM, STAFF_TAG, "AQUA"}}) {
                Team team = sb.getTeam(st[0]); if (team == null) team = sb.registerNewTeam(st[0]);
                team.setPrefix(st[1]); try { team.setColor(ChatColor.valueOf(st[2])); } catch (Throwable ignored) {}
                ids.add(st[0]);
            }
        }
        // our teams the website no longer has: remove them
        for (Team old : new ArrayList<>(sb.getTeams())) if (old.getName().startsWith(TEAM_ID) && !ids.contains(old.getName())) try { old.unregister(); } catch (Exception ignored) {}
        teamOf.clear(); teamOf.putAll(want);
        prefixOf.clear(); prefixOf.putAll(pre);
        for (Player p : Bukkit.getOnlinePlayers()) placeInTeam(p);
    }
    /** Put one player into their website team (and out of any other of ours). */
    private void placeInTeam(Player p) {
        Scoreboard sb = Bukkit.getScoreboardManager() == null ? null : Bukkit.getScoreboardManager().getMainScoreboard();
        if (sb == null) return;
        String id = staffTeam(p); if (id == null) id = teamOf.get(norm(p.getName()));
        for (Team team : sb.getTeams()) if (team.getName().startsWith(TEAM_ID) && !team.getName().equals(id) && team.hasEntry(p.getName())) team.removeEntry(p.getName());
        if (id != null) { Team team = sb.getTeam(id); if (team != null && !team.hasEntry(p.getName())) team.addEntry(p.getName()); }
    }
    /** staff get the ADMIN (op or a website admin) or STAFF tag instead of a team tag */
    private String staffTeam(Player p) {
        if (stopping || !getConfig().getBoolean("teams.staff-tag", true) || !bypass(p)) return null;
        String pick = tagOf.get(norm(p.getName()).replace(' ', '_'));
        if ("none".equals(pick)) return null;
        if ("admin".equals(pick)) return ADMIN_TEAM;
        if ("staff".equals(pick)) return STAFF_TEAM;
        return p.isOp() || adminNames.contains(norm(p.getName()).replace(' ', '_')) ? ADMIN_TEAM : STAFF_TEAM;
    }
    String chatTag(Player p) { String t = staffTeam(p); return t == null ? null : t.equals(ADMIN_TEAM) ? ADMIN_TAG : STAFF_TAG; }
    // ------------------------------------------------------------------ /vanish: staff hidden from players (and from the tab list)
    private final Set<UUID> vanished = ConcurrentHashMap.newKeySet();   // also read by the website check and the server list ping (other threads)
    boolean isVanished(Player p) { return vanished.contains(p.getUniqueId()); }
    /** players online without the vanished ones: every count that players can see uses this */
    int visibleOnline() { int n = 0; for (Player p : Bukkit.getOnlinePlayers()) if (!isVanished(p)) n++; return n; }
    int visibleStaff() { int n = 0; for (Player p : Bukkit.getOnlinePlayers()) if (!isVanished(p) && bypass(p)) n++; return n; }
    private final InvSee invSee = new InvSee(this);
    private java.io.File vanishFile() { return new java.io.File(getDataFolder(), "vanished.txt"); }
    /** vanish stays on after leaving, rejoining and server restarts, until /vanish is used again */
    private void saveVanished() {
        try {
            if (vanished.isEmpty()) { java.nio.file.Files.deleteIfExists(vanishFile().toPath()); return; }
            getDataFolder().mkdirs(); List<String> l = new ArrayList<>(); for (UUID u : vanished) l.add(u.toString());
            java.nio.file.Files.write(vanishFile().toPath(), l);
        } catch (Exception ex) { getLogger().warning("Could not save who is vanished: " + ex.getMessage()); }
    }
    private void loadVanished() {
        try { if (vanishFile().exists()) for (String l : java.nio.file.Files.readAllLines(vanishFile().toPath())) try { vanished.add(UUID.fromString(l.trim())); } catch (IllegalArgumentException ignored) {} }
        catch (Exception ex) { getLogger().warning("Could not read who is vanished: " + ex.getMessage()); }
    }
    /** what the vanished admin sees all the time (above the hotbar), and the mark other admins see in tab */
    private void vanishBar() { for (Player p : Bukkit.getOnlinePlayers()) if (isVanished(p)) CombatLog.bar(p, ChatColor.LIGHT_PURPLE + "" + ChatColor.BOLD + "YOU ARE VANISHED" + ChatColor.GRAY + "  /vanish to show yourself"); }
    private void vanishMark(Player p, boolean on) {
        String tag = chatTag(p);
        p.setPlayerListName(on ? (tag == null ? "" : tag) + ChatColor.GRAY + p.getName() + ChatColor.LIGHT_PURPLE + " [VANISHED]" : null);
    }
    /** a vanished admin comes back: no join message, still hidden */
    private void vanishedJoin(PlayerJoinEvent e) {
        Player p = e.getPlayer(); if (!isVanished(p)) return;
        if (!p.hasPermission("mtc.admin")) { vanished.remove(p.getUniqueId()); saveVanished(); return; }   // not an admin any more: join normally
        try { e.setJoinMessage(null); } catch (Throwable ignored) {}
        for (Player o : Bukkit.getOnlinePlayers()) if (o != p && !o.hasPermission("mtc.admin")) try { o.hidePlayer(this, p); } catch (Throwable ignored) {}
        vanishMark(p, true);
        p.sendMessage(P + ChatColor.LIGHT_PURPLE + "You are still vanished. " + ChatColor.GRAY + "Players did not see you join. Use /vanish to show yourself.");
    }
    /** nothing a vanished admin does is announced: no death or advancement message, and their chat goes to other admins only */
    private final class VanishQuiet implements org.bukkit.event.Listener {
        @EventHandler(priority = EventPriority.MONITOR)
        public void onDeath(org.bukkit.event.entity.PlayerDeathEvent e) { if (isVanished(e.getEntity())) e.setDeathMessage(null); }
        @EventHandler(priority = EventPriority.HIGHEST)
        public void onAdvancement(org.bukkit.event.player.PlayerAdvancementDoneEvent e) {
            if (!isVanished(e.getPlayer())) return;
            try {   // Paper: message(Component); null = no announcement
                for (java.lang.reflect.Method m : org.bukkit.event.player.PlayerAdvancementDoneEvent.class.getMethods())
                    if (m.getName().equals("message") && m.getParameterCount() == 1) { m.invoke(e, new Object[]{null}); return; }
            } catch (Throwable ex) { getLogger().warning("Could not hide the advancement of a vanished admin: " + ex); }
        }
        @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
        public void onChat(AsyncPlayerChatEvent e) {
            Player p = e.getPlayer(); if (!isVanished(p)) return;
            try { e.getRecipients().removeIf(o -> o != p && !o.hasPermission("mtc.admin")); }
            catch (Throwable ex) { e.setCancelled(true); p.sendMessage(P + ChatColor.RED + "Not sent: you are vanished."); return; }   // never leak it to players
            e.setFormat(ChatColor.LIGHT_PURPLE + "[VANISHED, admins only] " + ChatColor.RESET + e.getFormat());
        }
    }
    private void hideVanishedFrom(Player viewer) {
        if (viewer.hasPermission("mtc.admin")) return;
        for (Player v : Bukkit.getOnlinePlayers()) if (vanished.contains(v.getUniqueId())) try { viewer.hidePlayer(this, v); } catch (Throwable ignored) {}
    }
    private void vanish(CommandSender s) {
        if (!(s instanceof Player)) { s.sendMessage("Players only."); return; }
        Player p = (Player) s; boolean on = vanished.add(p.getUniqueId()); if (!on) vanished.remove(p.getUniqueId());
        saveVanished(); vanishMark(p, on); if (on) vanishBar(); else CombatLog.bar(p, "");
        for (Player o : Bukkit.getOnlinePlayers()) {
            if (o == p || o.hasPermission("mtc.admin")) continue;
            try { if (on) o.hidePlayer(this, p); else o.showPlayer(this, p); } catch (Throwable ignored) {}
            o.sendMessage(ChatColor.YELLOW + p.getName() + (on ? " left the game" : " joined the game"));   // fake message so nobody notices the vanish
        }
        bridge.fakePresence(p, !on);   // the Discord chat gets the same leave / join
        updateTab();
        p.sendMessage(P + (on ? ChatColor.GREEN + "Vanish on: " + ChatColor.GRAY + "players cannot see you or find you in tab, and they got a fake leave message. Other admins still can. It stays on when you rejoin." : ChatColor.GRAY + "Vanish off. Everyone can see you."));
    }
    /** The framed event header at the top of the tab list, and a footer with online / staff / your ping / your team. */
    private void updateTab() {
        boolean on = getConfig().getBoolean("teams.tab-header", true) && !tabHeader.isEmpty();
        int online = visibleOnline(), staff = visibleStaff(), hidden = Bukkit.getOnlinePlayers().size() - online;
        for (Player p : Bukkit.getOnlinePlayers()) try {
            if (!on) { p.setPlayerListHeaderFooter("", ""); continue; }
            String team = teamNameOf(p), tag = chatTag(p); int ping = 0; try { ping = p.getPing(); } catch (Throwable ignored) {}
            String who = tag != null ? ChatColor.stripColor(tag).trim() : team.isEmpty() ? "" : team;
            StringBuilder f = new StringBuilder();
            for (String line : tabFooter.split("\n", -1)) {
                if (line.contains("{team}") && who.isEmpty()) continue;   // no team: leave the line out
                if (f.length() > 0) f.append('\n');
                f.append(line.replace("{online}", String.valueOf(online)).replace("{staff}", String.valueOf(staff)).replace("{ping}", String.valueOf(ping)).replace("{team}", tag != null ? ChatColor.GRAY + "Role: " + tag.trim() : ChatColor.GRAY + "Team: " + ChatColor.WHITE + who).replace("{player}", p.getName()));
            }
            if (f.length() > 0) f.append('\n');
            f.append(ChatColor.GRAY + "India time: " + ChatColor.WHITE + CLOCK.format(Instant.now()));
            if (isVanished(p)) f.append('\n').append(ChatColor.LIGHT_PURPLE + "You are vanished");
            else if (hidden > 0 && p.hasPermission("mtc.admin")) f.append('\n').append(ChatColor.LIGHT_PURPLE + "" + hidden + " vanished");   // admins only
            p.setPlayerListHeaderFooter(tabHeader, f.toString());
        } catch (Throwable ignored) {}
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent e) { placeInTeam(e.getPlayer()); vanishedJoin(e); hideVanishedFrom(e.getPlayer()); Bukkit.getScheduler().runTask(this, this::updateTab); }
    @EventHandler
    public void onQuit(PlayerQuitEvent e) {
        UUID id = e.getPlayer().getUniqueId();
        if (vanished.contains(id)) try { e.setQuitMessage(null); } catch (Throwable ignored) {}   // they stay vanished for the next join
        Bukkit.getScheduler().runTask(this, this::updateTab);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onChat(AsyncPlayerChatEvent e) {
        if (!getConfig().getBoolean("teams.enabled", true) || !getConfig().getBoolean("teams.chat-prefix", true)) return;
        String tag = chatTag(e.getPlayer()), pre = tag != null ? tag : prefixOf.get(norm(e.getPlayer().getName()));
        if (pre == null) return;
        e.setFormat(pre.replace("%", "%%") + ChatColor.RESET + "%1$s" + ChatColor.DARK_GRAY + " » " + ChatColor.RESET + "%2$s");
    }

    // ------------------------------------------------------------------ the startup banner in the console
    private static final String G = "\u00a76", Y = "\u00a7e", W = "\u00a7f", D = "\u00a78", A = "\u00a77", OK = "\u00a7a", BAD = "\u00a7c", B = "\u00a7l", R = "\u00a7r";
    private void say(String s) { Bukkit.getConsoleSender().sendMessage(s); }
    private void row(String k, String v) { say("  " + D + "\u2502 " + A + String.format("%-9s", k) + R + v); }
    private void banner() {
        String key = getConfig().getString("key", "").trim(), ev = getConfig().getString("event", "").trim();
        say("");
        say(G + B + "   __  __ _____ ___ " + R + "  " + Y + B + "MC Thamizh Creators");
        say(G + B + "  |  \\/  |_   _/ __|" + R + "  " + W + "Server Control " + OK + "v" + getDescription().getVersion());
        say(G + B + "  | |\\/| | | || (__ " + R + "  " + A + "Event server, teams & backups");
        say(G + B + "  |_|  |_| |_| \\___|" + R + "  " + D + site().replaceFirst("^https?://", ""));
        say("  " + D + "\u250c" + "\u2500".repeat(52));
        row("Website", W + site() + D + " every " + pollSeconds() + "s");
        row("Key", key.isEmpty() ? BAD + "\u2718 missing " + A + "(Admin > Events > Server control)" : OK + "\u2714 set");
        row("Event", ev.isEmpty() ? W + "follows the live event" : Y + ev);
        row("Teams", getConfig().getBoolean("teams.enabled", true) ? OK + "\u2714 tab + chat prefixes" : A + "off");
        row("Whitelist", wlOn ? OK + "\u2714 from the website: " + wlCount() + " players (Java + Bedrock)" + (Bukkit.hasWhitelist() ? A + " · vanilla /whitelist is on too, that's fine" : "") : A + "off (turn on per event on the website)");
        row("Live", OK + "\u2714 players, moderation, event controls on the website" + (getConfig().getBoolean("auto-update", true) ? A + " \u00b7 auto-update on" : ""));
        row("Chat", A + "Discord bridge is set on the website");
        row("Inventory", getConfig().getBoolean("inventory.enabled", true) ? OK + "\u2714 snapshots on death, leave, every " + getConfig().getInt("inventory.auto-minutes", 5) + " min" : A + "off");
        row("Backups", backup.linked() ? OK + "\u2714 Google Drive linked" : A + "settings come from the website");
        JsonObject rr = backup.takeRestoreResult();
        if (rr != null) row("Restore", rr.has("ok") && rr.get("ok").getAsBoolean() ? OK + "\u2714 just restored " + W + str(rr, "name") : BAD + "\u2718 restore failed: " + str(rr, "error"));
        say("  " + D + "\u2514" + "\u2500".repeat(52));
        say(key.isEmpty() ? "  " + BAD + "Paste the key into config.yml, then run " + W + "mtcserver reload" : "  " + A + "Connecting to the website...");
        say("");
    }
    /** once, when the website first answers */
    private void connectedLine() {
        String state = !managed ? A + "no live event, server left open" : (open ? OK + B + "OPEN" : BAD + B + "CLOSED") + R + A + " \u00b7 " + Y + eventTitle + (hours.isEmpty() ? "" : A + " \u00b7 " + W + hours);
        say("  " + OK + "\u2714 " + W + "Connected to the MTC website " + D + "\u2502 " + state);
        say("  " + OK + "\u2714 " + W + "Backups " + D + "\u2502 " + (backup.enabled() && backup.linked() ? A + backup.scheduleText() : backup.linked() ? A + "linked, but turned off (Admin > Backups)" : A + "not set up (Admin > Backups)"));
    }

    // ------------------------------------------------------------------ backups: settings, Drive sign-in and buttons from the website
    String eventTitle() { return managed ? eventTitle : ""; }
    int eventDay() { return managed ? day : 0; }

    private void applyBackupFromWebsite(JsonObject j) {
        JsonElement bs = j.get("backup");
        backup.applyWeb(bs != null && bs.isJsonObject() ? bs.getAsJsonObject() : null);
        JsonElement dr = j.get("drive");
        if (dr != null && dr.isJsonObject()) backup.importLink(dr.getAsJsonObject());
        if (!listedOnce && backup.linked()) { listedOnce = true; backup.reportList(); }
        JsonObject rr = backup.takeRestoreResult();
        if (rr != null && !sendingRestore) {
            sendingRestore = true;
            Bukkit.getScheduler().runTaskAsynchronously(this, () -> { JsonObject r = new JsonObject(); r.add("restore", rr); if (report(r)) backup.restoreResultSent(); sendingRestore = false; });
        }
        JsonElement cm = j.get("commands");
        if (cm == null || !cm.isJsonArray()) return;
        for (JsonElement ce : cm.getAsJsonArray()) {
            if (!ce.isJsonObject()) continue;
            JsonObject c = ce.getAsJsonObject(); String id = str(c, "id"), type = str(c, "type"), by = str(c, "by");
            if (id.isEmpty() || backup.seenCommand(id)) continue;   // each button press runs once, also across restarts
            switch (type) {
                case "backup":
                    if (!backup.linked()) ack(id, false, "Google Drive is not linked on the server.");
                    else if (backup.busy()) ack(id, false, "Busy: " + backup.progress);
                    else { backup.run(Bukkit.getConsoleSender(), "by " + (by.isEmpty() ? "website" : by)); ack(id, true, "Backup started."); }
                    break;
                case "offbackup":   // Minecraft is about to be turned off by the website
                    if (!backup.linked()) ack(id, false, "Google Drive is not linked on the server.");
                    else if (backup.busy()) ack(id, false, "Busy: " + backup.progress);
                    else { backup.runBeforeOff(id, str(c, "folder")); ack(id, true, "Backup before turning off started."); }
                    break;
                case "restore": backup.restore(id, str(c, "fileId"), str(c, "name"), by); break;
                case "delete": backup.delete(id, str(c, "fileId")); break;
                case "list": backup.reportList(); ack(id, true, "Listed."); break;
                case "invrestore":
                    try { ack(id, true, inv.restore(str(c, "uuid"), str(c, "snap"))); } catch (Exception ex) { ack(id, false, ex.getMessage()); }
                    break;
                case "clearplayers": Bukkit.getScheduler().runTask(this, () -> clearPlayers(id, by)); break;
                default: ack(id, false, "Plugin " + getDescription().getVersion() + " does not know \"" + type + "\". Update the plugin.");
            }
        }
    }

    /** send something to the website (backup list, button results). Blocks: never call it on the main thread. */
    boolean report(JsonObject body) {
        if (Bukkit.isPrimaryThread()) { Bukkit.getScheduler().runTaskAsynchronously(this, () -> report(body)); return true; }
        String key = getConfig().getString("key", "").trim();
        if (key.isEmpty()) return false;
        try {
            HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create(site() + "/api/plugin/report")).timeout(Duration.ofSeconds(20))
                    .header("Authorization", "Bearer " + key).header("Content-Type", "application/json").header("X-MTC", "1")
                    .header("User-Agent", "MTCServerControl/" + getDescription().getVersion()).POST(HttpRequest.BodyPublishers.ofString(body.toString())).build(), HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() != 200) getLogger().warning("The website did not take the backup report: " + r.statusCode());
            return r.statusCode() == 200;
        } catch (Exception ex) { getLogger().warning("Could not send the backup report to the website: " + ex.getMessage()); return false; }
    }
    /** the result of a website button */
    /** CLEAR PLAYER DATA on the website (test data): Minecraft statistics of everyone + this plugin's inventory snapshots */
    private void clearPlayers(String id, String by) {
        int online = 0, files = 0;
        try {
            for (Player p : Bukkit.getOnlinePlayers()) { resetStats(p); online++; }
            java.util.Set<String> keep = new java.util.HashSet<>(); for (Player p : Bukkit.getOnlinePlayers()) keep.add(p.getUniqueId().toString());
            java.io.File wf = Bukkit.getWorlds().get(0).getWorldFolder();
            for (java.io.File base = wf; base != null; base = base.getParentFile()) {   // newer Paper: the level folder may be above the dimension folder
                for (String sub : new String[]{"stats", "players/stats"}) {
                    java.io.File[] fs = new java.io.File(base, sub).listFiles((d, n) -> n.endsWith(".json"));
                    if (fs != null) for (java.io.File f : fs) if (!keep.contains(f.getName().replace(".json", "")) && f.delete()) files++;
                }
                if (new java.io.File(base, "level.dat").exists()) break;
            }
            int snaps = inv.clearAll();
            String m = "Cleared: statistics of " + online + " online player(s) reset, " + files + " statistics file(s) deleted, " + snaps + " inventory snapshot folder(s) deleted.";
            getLogger().info(m + " (by " + by + ")"); Bukkit.getScheduler().runTaskAsynchronously(this, () -> ack(id, true, m));
        } catch (Exception ex) { String em = ex.getMessage(); Bukkit.getScheduler().runTaskAsynchronously(this, () -> ack(id, false, em)); }
    }
    private static void resetStats(Player p) {
        for (org.bukkit.Statistic st : org.bukkit.Statistic.values()) {
            try {
                switch (st.getType()) {
                    case UNTYPED: if (p.getStatistic(st) != 0) p.setStatistic(st, 0); break;
                    case BLOCK: case ITEM: for (org.bukkit.Material m : org.bukkit.Material.values()) { if (m.isLegacy() || (st.getType() == org.bukkit.Statistic.Type.BLOCK) != m.isBlock()) continue; try { if (p.getStatistic(st, m) != 0) p.setStatistic(st, m, 0); } catch (Throwable ignored) {} } break;
                    case ENTITY: for (org.bukkit.entity.EntityType t : org.bukkit.entity.EntityType.values()) { try { if (t.isAlive() && p.getStatistic(st, t) != 0) p.setStatistic(st, t, 0); } catch (Throwable ignored) {} } break;
                }
            } catch (Throwable ignored) {}
        }
    }
    void ack(String id, boolean ok, String msg) {
        JsonObject a = new JsonObject(); a.addProperty("id", id); a.addProperty("ok", ok); a.addProperty("msg", msg == null ? "" : msg);
        JsonArray arr = new JsonArray(); arr.add(a); JsonObject r = new JsonObject(); r.add("acks", arr);
        report(r);
    }

    // ------------------------------------------------------------------ every second: warnings before closing
    private void tick() {
        if (!known || !managed || !open || closesAt <= 0) { hideBar(); return; }
        long left = closesAt - System.currentTimeMillis();
        if (warnedFor != closesAt) { warned.clear(); secWarned.clear(); warnedFor = closesAt; }
        String at = CLOCK.format(Instant.ofEpochMilli(closesAt));
        // chat (+ a sound) at the set minutes; a big title in the last 5 minutes
        for (int m : getConfig().getIntegerList("warn-minutes")) {
            long ms = m * 60_000L;
            if (left <= ms && left > ms - 60_000L && warned.add(m)) {
                Bukkit.broadcastMessage(P + ChatColor.YELLOW + "The server closes in " + ChatColor.WHITE + ChatColor.BOLD + m + " minute" + (m == 1 ? "" : "s")
                        + ChatColor.YELLOW + " (at " + at + "). " + (m <= 5 ? ChatColor.RED + "Get to a safe spot!" : ChatColor.GRAY + "Plan your last moves."));
                for (Player p : Bukkit.getOnlinePlayers()) {
                    ding(p, m <= 1 ? 0.6f : 1.2f);
                    if (m <= 5) p.sendTitle(ChatColor.RED + "" + ChatColor.BOLD + "CLOSING IN " + m + " MIN", ChatColor.YELLOW + "Get to a safe spot", 10, 60, 20);
                }
            }
        }
        // the last 10 seconds, one by one
        int sec = (int) Math.ceil(left / 1000.0);
        if (sec >= 1 && sec <= 10 && secWarned.add(sec)) for (Player p : Bukkit.getOnlinePlayers()) {
            p.sendTitle(ChatColor.RED + "" + ChatColor.BOLD + sec, ChatColor.GRAY + "Server closing", 0, 22, 4); ding(p, 0.5f + (10 - sec) * 0.1f);
        }
        // boss bar countdown
        long barMs = getConfig().getLong("bossbar-minutes", 10) * 60_000L;
        if (barMs > 0 && left > 0 && left <= barMs) {
            if (bar == null) bar = Bukkit.createBossBar("", BarColor.RED, BarStyle.SEGMENTED_10);
            long s2 = left / 1000;
            bar.setTitle(ChatColor.RED + "" + ChatColor.BOLD + "SERVER CLOSES IN " + ChatColor.WHITE + String.format("%d:%02d", s2 / 60, s2 % 60) + ChatColor.GRAY + "  (" + at + ")");
            bar.setProgress(Math.max(0, Math.min(1, left / (double) barMs)));
            bar.setColor(left <= 60_000 ? BarColor.RED : BarColor.YELLOW);
            for (Player p : Bukkit.getOnlinePlayers()) if (!bar.getPlayers().contains(p)) bar.addPlayer(p);
            bar.setVisible(true);
        } else hideBar();
        // closing time: ask the website straight away instead of waiting for the next check
        if (left <= 0 && refreshedFor != closesAt) {
            refreshedFor = closesAt;
            Bukkit.getScheduler().runTaskLaterAsynchronously(this, this::poll, 30L);
        }
    }
    private void hideBar() { if (bar != null) { bar.setVisible(false); bar.removeAll(); } }
    private static Sound PLING;
    static { try { PLING = Sound.valueOf("BLOCK_NOTE_BLOCK_PLING"); } catch (Exception e) { PLING = null; } }
    private void ding(Player p, float pitch) { if (PLING != null && getConfig().getBoolean("warn-sound", true)) try { p.playSound(p.getLocation(), PLING, 1f, pitch); } catch (Exception ignored) {} }

    // ------------------------------------------------------------------ players
    boolean bypass(Player p) {
        if (getConfig().getBoolean("ops-bypass", true) && p.isOp()) return true;
        if (staffNames.contains(norm(p.getName()).replace(' ', '_'))) return true;   // on the website's staff list
        for (String perm : getConfig().getStringList("bypass-permissions")) if (p.hasPermission(perm)) return true;
        List<String> gs = staffGroups; if (gs != null) for (String g : gs) if (p.hasPermission("group." + g)) return true;   // LuckPerms groups set on the website
        return false;
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void onLogin(PlayerLoginEvent e) {
        Player p = e.getPlayer();
        // players on the website's list get in even if the vanilla /whitelist is on (Bedrock players are usually stuck there)
        if (e.getResult() == PlayerLoginEvent.Result.KICK_WHITELIST && wlOn && onList(p)) e.allow();
        if (e.getResult() != PlayerLoginEvent.Result.ALLOWED) return;
        if (known && managed && !open && !bypass(p)) {
            e.disallow(PlayerLoginEvent.Result.KICK_OTHER, deny.isEmpty() ? "The server is closed." : deny);
            getLogger().info(p.getName() + " tried to join while the server is closed. Not staff: not op, no mtc.bypass or staff LuckPerms group, not on the website's staff list (Admin > MC Server > Server & whitelist).");
            return;
        }
        if (wlOn && !bypass(p) && !onList(p)) {
            e.disallow(PlayerLoginEvent.Result.KICK_WHITELIST, (wlMsg.isEmpty() ? "You are not on the list for this event." : wlMsg).replace("{name}", p.getName()));
            getLogger().info(p.getName() + " is not on the website's list for this event, turned away.");
            JsonObject d = new JsonObject(); d.addProperty("t", "denied"); d.addProperty("p", p.getName()); d.addProperty("uuid", p.getUniqueId().toString()); d.addProperty("bedrock", isBedrock(p));
            bridge.send(d);   // the admins see it on the website with an ALLOW button
        }
    }

    // ------------------------------------------------------------------ auto-whitelist
    /** Bedrock players come through Geyser/Floodgate: their UUID starts with zeros, and their name usually with "." */
    boolean isBedrock(Player p) {
        String bp = getConfig().getString("teams.bedrock-prefix", ".");
        return p.getUniqueId().getMostSignificantBits() == 0L || (bp != null && !bp.isEmpty() && p.getName().startsWith(bp));
    }
    /** matched by name (no UUID lookups), so Java and Bedrock both work; spaces in gamertags become "_" like Floodgate does */
    boolean onList(Player p) {
        String n = norm(p.getName()).replace(' ', '_');
        return isBedrock(p) ? wlBed.contains(n) || wlAny.contains(n) : wlJava.contains(n) || wlAny.contains(n);
    }
    private void setList(JsonArray players) {
        Set<String> j = new HashSet<>(), b = new HashSet<>(), a = new HashSet<>();
        for (JsonElement x : players) {
            if (!x.isJsonObject()) continue;
            JsonObject o = x.getAsJsonObject(); String n = str(o, "n").toLowerCase(Locale.ROOT).replace(' ', '_'), ed = str(o, "ed");
            if (n.isEmpty()) continue;
            if ("java".equals(ed)) j.add(n); else if ("bedrock".equals(ed)) b.add(n); else a.add(n);
        }
        wlJava = j; wlBed = b; wlAny = a;
    }
    private int wlCount() { return wlJava.size() + wlBed.size() + wlAny.size(); }
    private void applyWhitelist(JsonObject j) {
        JsonElement w = j.get("whitelist");
        JsonObject o = w != null && w.isJsonObject() ? w.getAsJsonObject() : null;
        boolean on = o != null && bool(o, "on");
        if (!on) { if (wlOn) { getLogger().info("Auto-whitelist is off now (turned off on the website)."); wlOn = false; saveWhitelistCache(null); } return; }
        boolean changed = !wlOn;
        wlMsg = str(o, "msg");
        if (o.has("players") && o.get("players").isJsonArray()) { setList(o.getAsJsonArray("players")); wlVer = str(o, "v"); changed = true; saveWhitelistCache(o); }
        wlOn = true;
        if (!changed) return;
        getLogger().info("Auto-whitelist from the website: " + wlCount() + " players (" + wlJava.size() + " Java, " + wlBed.size() + " Bedrock, " + wlAny.size() + " either).");
        for (Player p : new ArrayList<>(Bukkit.getOnlinePlayers()))   // someone taken off the list (rejected, removed) leaves the server
            if (!bypass(p) && !onList(p)) p.kickPlayer((wlMsg.isEmpty() ? "You are not on the list for this event." : wlMsg).replace("{name}", p.getName()));
    }
    private java.io.File wlFile() { return new java.io.File(getDataFolder(), "whitelist-cache.json"); }
    private void saveWhitelistCache(JsonObject o) {
        try { if (o == null) { wlFile().delete(); return; } getDataFolder().mkdirs(); java.nio.file.Files.write(wlFile().toPath(), o.toString().getBytes(StandardCharsets.UTF_8)); }
        catch (Exception ex) { getLogger().warning("Could not save whitelist-cache.json: " + ex.getMessage()); }
    }
    private void loadWhitelistCache() {
        try {
            if (!wlFile().exists()) return;
            JsonObject o = JsonParser.parseString(new String(java.nio.file.Files.readAllBytes(wlFile().toPath()), StandardCharsets.UTF_8)).getAsJsonObject();
            if (!bool(o, "on") || !o.has("players")) return;
            setList(o.getAsJsonArray("players")); wlVer = str(o, "v"); wlMsg = str(o, "msg"); wlOn = true;
        } catch (Exception ex) { getLogger().warning("Could not read whitelist-cache.json: " + ex.getMessage()); }
    }

    /** server slots from the website: registered players + staff (config "auto-slots: false" turns it off) */
    private void applySlots(JsonObject j) {
        if (!getConfig().getBoolean("auto-slots", true) || !j.has("slots")) return;
        int n = j.get("slots").getAsInt(); if (n < 1) return;
        n = Math.max(n, Bukkit.getOnlinePlayers().size());
        if (n == Bukkit.getMaxPlayers()) return;
        final int slots = n;
        Bukkit.getScheduler().runTask(this, () -> { try { Bukkit.setMaxPlayers(slots); getLogger().info("Server slots set to " + slots + " (registered players + staff)."); } catch (Throwable t) { getLogger().warning("Could not set the server slots: " + t.getMessage()); } });
    }

    @EventHandler(priority = EventPriority.HIGH)
    public void onPing(ServerListPingEvent e) {
        if (known && managed && motd != null && !motd.isEmpty() && getConfig().getBoolean("change-motd", true)) e.setMotd(motd);
        if (!vanished.isEmpty()) try { e.getClass().getMethod("setNumPlayers", int.class).invoke(e, visibleOnline()); } catch (Throwable ignored) {}   // Paper
        if (getConfig().getBoolean("hide-player-names", true)) hideNames(e);
    }
    /** the server list's hover list shows MTC lines instead of who is online (Paper); on plain Spigot the names are just hidden */
    private void hideNames(ServerListPingEvent e) {
        int on = visibleOnline();
        String[] lines = { "§6§lMTC EVENTS", "§e" + on + " §7player" + (on == 1 ? "" : "s") + " in game", "§7mtc.kovaihost.cloud" };
        try {   // Paper 1.20.2+: getListedPlayers() of ListedPlayerInfo(name, uuid)
            @SuppressWarnings("unchecked") List<Object> list = (List<Object>) e.getClass().getMethod("getListedPlayers").invoke(e);
            Class<?> info = Class.forName("com.destroystokyo.paper.event.server.PaperServerListPingEvent$ListedPlayerInfo");
            java.lang.reflect.Constructor<?> mk = info.getConstructor(String.class, UUID.class);
            list.clear();
            for (String l : lines) list.add(mk.newInstance(l, new UUID(0, 0)));
            return;
        } catch (Throwable ignored) {}
        try { for (java.util.Iterator<Player> it = e.iterator(); it.hasNext(); ) { it.next(); it.remove(); } } catch (Throwable ignored) {}
    }

    // ------------------------------------------------------------------ /mtcserver
    @Override
    public boolean onCommand(CommandSender s, Command cmd, String label, String[] args) {
        if (cmd.getName().equalsIgnoreCase("report")) { live.report(s, args); return true; }
        if (cmd.getName().equalsIgnoreCase("vanish")) { vanish(s); return true; }
        if (InvSee.is(cmd.getName())) { invSee.open(s, cmd.getName().toLowerCase(Locale.ROOT), args); return true; }
        if (cmd.getName().equalsIgnoreCase("rec")) { live.recording(s); return true; }
        String sub = args.length > 0 ? args[0].toLowerCase(Locale.ROOT) : "status";
        switch (sub) {
            case "reload":
                reloadConfig(); start();
                Bukkit.getScheduler().runTaskAsynchronously(this, this::poll);
                s.sendMessage(P + ChatColor.GREEN + "Config reloaded. Checking the website now...");
                return true;
            case "refresh":
                Bukkit.getScheduler().runTaskAsynchronously(this, this::poll);
                s.sendMessage(P + ChatColor.GREEN + "Checking the website now...");
                return true;
            case "backup": {
                String b = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "status";
                if (b.equals("now")) backup.run(s, "by " + s.getName());
                else if (b.equals("link")) backup.link(s);
                else if (b.equals("unlink")) backup.unlink(s);
                else {
                    s.sendMessage(P + ChatColor.WHITE + "Google Drive backups: " + (backup.enabled() ? ChatColor.GREEN + "ON" : ChatColor.RED + "OFF (backup.enabled in config.yml)")
                            + ChatColor.GRAY + " · " + (backup.linked() ? ChatColor.GREEN + "linked" : ChatColor.RED + "not linked (/" + label + " backup link)"));
                    s.sendMessage(ChatColor.GRAY + " Schedule: " + backup.scheduleText() + ". Last: " + ChatColor.WHITE + backup.lastInfo());
                    if (backup.busy()) s.sendMessage(ChatColor.YELLOW + " Running now: " + backup.progress);
                }
                return true;
            }
            case "spot":
                live.spot(s, args);
                return true;
            case "inv":
                inv.command(s, args);
                return true;
            case "status":
                s.sendMessage(P + ChatColor.WHITE + "MTC Server Control " + getDescription().getVersion());
                s.sendMessage(ChatColor.GRAY + " Website: " + ChatColor.WHITE + site()
                        + (lastOk > 0 ? ChatColor.GRAY + " (last answer " + (System.currentTimeMillis() - lastOk) / 1000 + "s ago)" : ChatColor.RED + " (no answer yet)"));
                if (lastError != null) s.sendMessage(ChatColor.RED + " Problem: " + lastError);
                if (!known) return true;
                if (!managed) { s.sendMessage(ChatColor.GRAY + " No live or upcoming event: the server is left open."); return true; }
                s.sendMessage(ChatColor.GRAY + " Event: " + ChatColor.YELLOW + eventTitle + (hours.isEmpty() ? "" : ChatColor.GRAY + "  hours " + ChatColor.WHITE + hours));
                s.sendMessage(ChatColor.GRAY + " State: " + (open ? ChatColor.GREEN + "OPEN" : ChatColor.RED + "CLOSED") + ChatColor.GRAY + " (" + why + ")");
                s.sendMessage(ChatColor.GRAY + " Whitelist: " + (wlOn ? ChatColor.GREEN + "on, " + wlCount() + " players from the website" : ChatColor.WHITE + "off"));
                s.sendMessage(ChatColor.GRAY + " Teams: " + ChatColor.WHITE + new HashSet<>(teamOf.values()).size() + ChatColor.GRAY + " teams, "
                        + ChatColor.WHITE + teamOf.size() + ChatColor.GRAY + " players from the website" + (getConfig().getBoolean("teams.enabled", true) ? "" : ChatColor.RED + " (off in config.yml)"));
                if (open && closesAt > 0) s.sendMessage(ChatColor.GRAY + " Closes at " + ChatColor.WHITE + CLOCK.format(Instant.ofEpochMilli(closesAt)));
                if (!open && opensAt > 0) s.sendMessage(ChatColor.GRAY + " Opens at " + ChatColor.WHITE + CLOCK.format(Instant.ofEpochMilli(opensAt)));
                return true;
            default:
                s.sendMessage(P + ChatColor.GRAY + "/" + label + " <status|refresh|reload|backup [now|link|unlink]|inv <player>|spot <all|team>>");
                return true;
        }
    }

    @Override
    public List<String> onTabComplete(CommandSender s, Command cmd, String alias, String[] args) {
        List<String> out = new ArrayList<>(), opts = new ArrayList<>();
        String c = cmd.getName().toLowerCase(Locale.ROOT), last = args.length == 0 ? "" : args[args.length - 1].toLowerCase(Locale.ROOT);
        if (c.equals("report")) {   // /report <player> <what happened>: online players (not yourself), then nothing
            if (args.length == 1) for (Player p : Bukkit.getOnlinePlayers()) if (p != s && (!isVanished(p) || s.hasPermission("mtc.admin"))) opts.add(p.getName());
        } else if (InvSee.is(c)) {   // /invsee <player> [edit]
            if (args.length == 1) { for (Player p : Bukkit.getOnlinePlayers()) opts.add(p.getName()); if (!last.isEmpty()) for (String n : invSee.names()) if (!opts.contains(n)) opts.add(n); }   // offline names once a letter is typed
            else if (args.length == 2 && !c.equals("armorsee")) opts.add("edit");
        } else if (c.equals("rec") || c.equals("vanish")) {
            return out;
        } else if (args.length == 1) opts.addAll(Arrays.asList("status", "refresh", "reload", "backup", "inv", "spot"));
        else if (args.length == 2 && args[0].equalsIgnoreCase("backup")) opts.addAll(Arrays.asList("now", "link", "unlink", "status"));
        else if (args.length == 2 && args[0].equalsIgnoreCase("inv")) for (Player p : Bukkit.getOnlinePlayers()) opts.add(p.getName());
        else if (args.length == 3 && args[0].equalsIgnoreCase("inv")) opts.add("restore");
        else if (args.length == 2 && args[0].equalsIgnoreCase("spot")) { opts.add("all"); opts.addAll(new TreeSet<>(teamNames.values())); }
        for (String o : opts) if (o.toLowerCase(Locale.ROOT).startsWith(last)) out.add(o);
        return out;
    }

    // ------------------------------------------------------------------ small helpers
    private static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8); }
    private static String str(JsonObject j, String k) { JsonElement e = j.get(k); return e == null || e.isJsonNull() ? "" : e.getAsString(); }
    private static boolean bool(JsonObject j, String k) { JsonElement e = j.get(k); return e != null && !e.isJsonNull() && e.getAsBoolean(); }
    private static long time(JsonObject j, String k) {
        String v = str(j, k);
        try { return v.isEmpty() ? 0 : Instant.parse(v).toEpochMilli(); } catch (Exception e) { return 0; }
    }
}
