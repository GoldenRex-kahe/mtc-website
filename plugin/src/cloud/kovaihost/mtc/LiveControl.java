package cloud.kovaihost.mtc;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.*;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.*;

import java.io.File;
import java.io.RandomAccessFile;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Live control from the website (Admin > LIVE), every 2 seconds: sends who is online and the server's health,
 * runs the admins' buttons (kick, freeze, teleport, countdown, pause, game rules, world border, broadcasts,
 * allowed console commands), enforces website bans and mutes, sends kills / deaths, reports, x-ray hints and the
 * console when an admin watches it, warns and stops the server at the scheduled restart times, and downloads a
 * newer version of this plugin from the website (used after the next restart).
 */
final class LiveControl implements Listener {
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private final MTCServerControl plugin;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NORMAL).build();
    private final AtomicBoolean busy = new AtomicBoolean();
    private final ConcurrentLinkedQueue<JsonObject> acks = new ConcurrentLinkedQueue<>(), events = new ConcurrentLinkedQueue<>();
    private final Set<String> done = Collections.synchronizedSet(new LinkedHashSet<>());
    final Set<UUID> frozen = ConcurrentHashMap.newKeySet(), rec = ConcurrentHashMap.newKeySet();
    volatile boolean frozenAll;
    private final Set<UUID> noPush = ConcurrentHashMap.newKeySet();   // players we made non-collidable while frozen
    // the event's phase, shown on the website: running, paused, waiting (held for the start) or countdown (cdLeft seconds)
    volatile String phase = "running", phaseText = ""; volatile int cdLeft; volatile long phaseSince = System.currentTimeMillis();
    private org.bukkit.scheduler.BukkitTask cdTask;
    private File phaseFile() { return new File(plugin.getDataFolder(), "event-phase.txt"); }
    void setPhase(String ph, String text) {
        phase = ph; phaseText = text == null ? "" : text; phaseSince = System.currentTimeMillis();
        try { if ("paused".equals(ph) || "waiting".equals(ph)) Files.write(phaseFile().toPath(), (ph + "\n" + phaseText).getBytes(StandardCharsets.UTF_8)); else Files.deleteIfExists(phaseFile().toPath()); } catch (Exception ignored) {}
    }
    /** after a restart: a paused / held event stays frozen */
    void loadPhase() {
        try { if (!phaseFile().exists()) return; List<String> l = Files.readAllLines(phaseFile().toPath(), StandardCharsets.UTF_8);
            if (l.isEmpty()) return; phase = l.get(0).trim(); phaseText = l.size() > 1 ? l.get(1) : ""; frozenAll = true;
            plugin.getLogger().info("The event is still " + ("waiting".equals(phase) ? "held for the start" : "paused") + " (from before the restart): players stay frozen.");
        } catch (Exception ignored) {}
    }
    private JsonObject phaseJson() { JsonObject o = new JsonObject(); o.addProperty("phase", phase); o.addProperty("text", ChatColor.stripColor(color(phaseText))); o.addProperty("left", cdLeft); o.addProperty("since", phaseSince); return o; }
    /** someone joins while the event is paused, held or counting down: tell them why they cannot move */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoinPhase(PlayerJoinEvent e) {
        if (!frozenAll || plugin.bypass(e.getPlayer())) return;
        Player p = e.getPlayer();
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!p.isOnline() || !frozenAll) return;
            String head = "paused".equals(phase) ? ChatColor.GOLD + "" + ChatColor.BOLD + "PAUSED" : "waiting".equals(phase) ? ChatColor.YELLOW + "" + ChatColor.BOLD + "GET READY" : ChatColor.GOLD + "" + ChatColor.BOLD + "STARTING";
            String sub = !phaseText.isEmpty() ? color(phaseText) : "paused".equals(phase) ? "The staff paused the event" : "waiting".equals(phase) ? "The event starts soon. Wait for the countdown" : "Countdown running";
            p.sendTitle(head, ChatColor.GRAY + ChatColor.stripColor(sub), 5, 80, 10);
            p.sendMessage(MTCServerControl.P + ChatColor.GOLD + ("paused".equals(phase) ? "The event is paused. " : "waiting".equals(phase) ? "The event has not started yet. " : "The countdown is running. ") + ChatColor.GRAY + "You can move when it goes on.");
        }, 40L);
    }
    private volatile Map<String, String[]> bans = new HashMap<>(), mutes = new HashMap<>(), ipBans = new HashMap<>();   // name / uuid / ip -> [until, reason]
    private volatile String appeal = "Ask an admin in the MTC Discord.";
    private volatile String listsV = "", updateDone = "";
    private volatile boolean watchConsole, wasWatching;
    private long consolePos = -1;
    private volatile List<String> restarts = new ArrayList<>();
    private int ticks;
    private final Map<UUID, Deque<Long>> mined = new HashMap<>();
    private final Map<UUID, Long> reportAt = new HashMap<>();

    LiveControl(MTCServerControl plugin) { this.plugin = plugin; }

    // ------------------------------------------------------------------ every 2 seconds (main thread: read the world, then send off-thread)
    void tick() {
        ticks++;
        // frozen players (paused / held / countdown / one by one) do not push each other: no collision, so no entity cramming
        for (Player p : Bukkit.getOnlinePlayers()) { boolean f = isFrozen(p); try { if (f && p.isCollidable()) { p.setCollidable(false); noPush.add(p.getUniqueId()); } else if (!f && noPush.remove(p.getUniqueId())) p.setCollidable(true); } catch (Throwable ignored) {} }
        JsonObject body = new JsonObject();
        if (ticks % 2 == 0) body.add("players", players());
        body.add("event", phaseJson());
        if (ticks % 5 == 1) body.add("perf", perf());
        if (ticks % 30 == 3) body.add("stats", stats(ticks % 150 == 3));   // Minecraft statistics of everyone online, every minute (per block / item / mob every 5 minutes)
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> send(body));
    }
    /** Bedrock: the device from Floodgate (Android, iOS, Windows...); Java: the client's name (Paper: vanilla, fabric, lunarclient...). Null when unknown. */
    private String device(Player p) {
        try {
            if (!plugin.isBedrock(p)) { Object b = p.getClass().getMethod("getClientBrandName").invoke(p); return b == null ? null : b.toString(); }
            org.bukkit.plugin.Plugin fg = Bukkit.getPluginManager().getPlugin("floodgate"); if (fg == null) return null;
            ClassLoader cl = fg.getClass().getClassLoader(); Class<?> api = cl.loadClass("org.geysermc.floodgate.api.FloodgateApi");
            Object fp = api.getMethod("getPlayer", UUID.class).invoke(api.getMethod("getInstance").invoke(null), p.getUniqueId()); if (fp == null) return null;
            Object os = cl.loadClass("org.geysermc.floodgate.api.player.FloodgatePlayer").getMethod("getDeviceOs").invoke(fp); return os == null ? null : os.toString();
        } catch (Throwable t) { return null; }
    }
    private JsonArray players() {
        JsonArray a = new JsonArray();
        for (Player p : Bukkit.getOnlinePlayers()) {
            JsonObject o = new JsonObject(); Location l = p.getLocation();
            o.addProperty("n", p.getName()); o.addProperty("u", p.getUniqueId().toString()); o.addProperty("be", plugin.isBedrock(p));
            o.addProperty("team", plugin.teamNameOf(p)); o.addProperty("w", l.getWorld() == null ? "" : l.getWorld().getName());
            o.addProperty("x", l.getBlockX()); o.addProperty("y", l.getBlockY()); o.addProperty("z", l.getBlockZ());
            o.addProperty("hp", p.getHealth()); o.addProperty("food", p.getFoodLevel());
            try { o.addProperty("ping", p.getPing()); } catch (Throwable ignored) {}
            o.addProperty("gm", p.getGameMode().name()); o.addProperty("frozen", isFrozen(p)); o.addProperty("muted", muted(p) != null);
            o.addProperty("rec", rec.contains(p.getUniqueId())); o.addProperty("staff", plugin.bypass(p));
            try { if (p.getAddress() != null) o.addProperty("ip", p.getAddress().getAddress().getHostAddress()); } catch (Throwable ignored) {}   // for IP bans (alt accounts); admins only
            try { o.addProperty("lang", p.getLocale()); } catch (Throwable ignored) {}   // language and client / device: hints for account sharing
            String dev = device(p); if (dev != null) o.addProperty("dev", dev);
            a.add(o);
        }
        return a;
    }
    private JsonObject perf() {
        JsonObject o = new JsonObject(); Runtime rt = Runtime.getRuntime();
        try { double[] t = (double[]) Bukkit.getServer().getClass().getMethod("getTPS").invoke(Bukkit.getServer()); o.addProperty("tps", Math.min(20, Math.round(t[0] * 10) / 10.0)); } catch (Throwable ignored) {}
        try { o.addProperty("mspt", Math.round((double) Bukkit.getServer().getClass().getMethod("getAverageTickTime").invoke(Bukkit.getServer()) * 10) / 10.0); } catch (Throwable ignored) {}
        o.addProperty("ram", (rt.totalMemory() - rt.freeMemory()) / 1048576); o.addProperty("ramMax", rt.maxMemory() / 1048576);
        int ents = 0, chunks = 0; for (World w : Bukkit.getWorlds()) { ents += w.getEntities().size(); chunks += w.getLoadedChunks().length; }
        o.addProperty("ents", ents); o.addProperty("chunks", chunks); o.addProperty("v", plugin.getDescription().getVersion());
        return o;
    }
    private void send(JsonObject body) {
        if (!busy.compareAndSet(false, true)) return;
        try {
            String key = plugin.getConfig().getString("key", "").trim(); if (key.isEmpty()) return;
            JsonArray ak = new JsonArray(), ev = new JsonArray(); JsonObject x;
            while ((x = acks.poll()) != null) ak.add(x);
            while (ev.size() < 400 && (x = events.poll()) != null) ev.add(x);
            body.add("acks", ak); body.add("events", ev); body.addProperty("listsV", listsV);
            if (!updateDone.isEmpty()) body.addProperty("updateReady", updateDone);
            if (watchConsole) { JsonArray c = consoleLines(); if (c.size() > 0) body.add("console", c); }
            HttpResponse<String> r;
            try {
                r = http.send(HttpRequest.newBuilder(URI.create(plugin.siteUrl() + "/api/plugin/live")).timeout(Duration.ofSeconds(8))
                        .header("Authorization", "Bearer " + key).header("Content-Type", "application/json").header("X-MTC", "1")
                        .POST(HttpRequest.BodyPublishers.ofString(body.toString())).build(), HttpResponse.BodyHandlers.ofString());
            } catch (Exception ex) { for (JsonElement a : ak) acks.add(a.getAsJsonObject()); for (JsonElement a : ev) events.add(a.getAsJsonObject()); return; }
            if (r.statusCode() != 200) { for (JsonElement a : ak) acks.add(a.getAsJsonObject()); return; }
            JsonObject j = JsonParser.parseString(r.body()).getAsJsonObject();
            watchConsole = j.has("watchConsole") && j.get("watchConsole").getAsBoolean();
            plugin.combat.apply(j.has("combat") && j.get("combat").isJsonObject() ? j.getAsJsonObject("combat") : null);
            plugin.guard.apply(j.has("spawn") && j.get("spawn").isJsonObject() ? j.getAsJsonObject("spawn") : null);
            if (j.has("logTypes") && j.get("logTypes").isJsonArray()) { Set<String> lt = new HashSet<>(); for (JsonElement t : j.getAsJsonArray("logTypes")) lt.add(t.getAsString()); plugin.gamelog.on = lt; }
            if (j.has("lists") && j.get("lists").isJsonObject()) { JsonObject l = j.getAsJsonObject("lists"); bans = readList(l.getAsJsonArray("bans")); mutes = readList(l.getAsJsonArray("mutes")); ipBans = readIps(l.getAsJsonArray("bans")); if (!str(l, "appeal").isEmpty()) appeal = str(l, "appeal"); listsV = str(j, "listsV"); }
            if (j.has("restarts") && j.get("restarts").isJsonArray()) { List<String> rs = new ArrayList<>(); for (JsonElement e : j.getAsJsonArray("restarts")) rs.add(e.getAsString()); restarts = rs; }
            if (j.has("update") && j.get("update").isJsonObject()) maybeUpdate(j.getAsJsonObject("update"), key);
            if (j.has("actions") && j.get("actions").isJsonArray()) for (JsonElement e : j.getAsJsonArray("actions")) {
                JsonObject a = e.getAsJsonObject(); String id = str(a, "id");
                if (id.isEmpty() || !done.add(id)) continue;
                synchronized (done) { while (done.size() > 300) { Iterator<String> it = done.iterator(); it.next(); it.remove(); } }
                Bukkit.getScheduler().runTask(plugin, () -> run(a));
            }
        } catch (Exception ignored) {
        } finally { busy.set(false); }
    }
    private static Map<String, String[]> readList(JsonArray a) {
        Map<String, String[]> m = new HashMap<>(); if (a == null) return m;
        for (JsonElement e : a) { JsonObject o = e.getAsJsonObject(); String[] v = { str(o, "until"), str(o, "reason") };
            if (!str(o, "n").isEmpty()) m.put(str(o, "n"), v); if (!str(o, "u").isEmpty()) m.put(str(o, "u").toLowerCase(Locale.ROOT), v); }
        return m;
    }
    private static Map<String, String[]> readIps(JsonArray a) {
        Map<String, String[]> m = new HashMap<>(); if (a == null) return m;
        for (JsonElement e : a) { JsonObject o = e.getAsJsonObject(); if (!o.has("ips") || !o.get("ips").isJsonArray()) continue;
            String[] v = { str(o, "until"), str(o, "reason") }; for (JsonElement ip : o.getAsJsonArray("ips")) m.put(ip.getAsString(), v); }
        return m;
    }
    void event(JsonObject e) { events.add(e); while (events.size() > 5000) events.poll(); }

    // ------------------------------------------------------------------ Minecraft statistics (the player's own game stats, for the website)
    private static final String[][] STATS = { {"play", "PLAY_ONE_MINUTE"}, {"deaths", "DEATHS"}, {"pkills", "PLAYER_KILLS"}, {"mobs", "MOB_KILLS"}, {"jumps", "JUMP"},
        {"walk", "WALK_ONE_CM"}, {"sprint", "SPRINT_ONE_CM"}, {"swim", "SWIM_ONE_CM"}, {"fly", "AVIATE_ONE_CM"}, {"boat", "BOAT_ONE_CM"}, {"horse", "HORSE_ONE_CM"},
        {"dmgDealt", "DAMAGE_DEALT"}, {"dmgTaken", "DAMAGE_TAKEN"}, {"fish", "FISH_CAUGHT"}, {"bred", "ANIMALS_BRED"}, {"trades", "TRADED_WITH_VILLAGER"},
        {"chests", "OPEN_CHEST"}, {"sleep", "SLEEP_IN_BED"}, {"enchant", "ITEM_ENCHANTED"}, {"raids", "RAID_WIN"}, {"sinceDeath", "TIME_SINCE_DEATH"} };
    private static List<Material> BLOCKS, BLOCK_ITEMS;
    private JsonArray stats(boolean typed) {
        if (BLOCKS == null) { BLOCKS = new ArrayList<>(); BLOCK_ITEMS = new ArrayList<>();
            for (Material m : Material.values()) { if (m.name().startsWith("LEGACY_") || !m.isBlock()) continue; BLOCKS.add(m); if (m.isItem()) BLOCK_ITEMS.add(m); } }
        JsonArray a = new JsonArray();
        for (Player p : Bukkit.getOnlinePlayers()) {
            JsonObject s = new JsonObject();
            for (String[] st : STATS) try { s.addProperty(st[0], p.getStatistic(Statistic.valueOf(st[1]))); } catch (Throwable ignored) {}
            long mined = 0, placed = 0, dia = 0, debris = 0;
            for (Material m : BLOCKS) try { int v = p.getStatistic(Statistic.MINE_BLOCK, m); mined += v; if (m.name().endsWith("DIAMOND_ORE")) dia += v; if (m.name().equals("ANCIENT_DEBRIS")) debris += v; } catch (Throwable ignored) {}
            for (Material m : BLOCK_ITEMS) try { placed += p.getStatistic(Statistic.USE_ITEM, m); } catch (Throwable ignored) {}
            s.addProperty("mined", mined); s.addProperty("placed", placed); s.addProperty("diamonds", dia); s.addProperty("debris", debris);
            int adv = 0; try { for (Iterator<org.bukkit.advancement.Advancement> it = Bukkit.advancementIterator(); it.hasNext(); ) { org.bukkit.advancement.Advancement ad = it.next();
                if (ad.getKey().getKey().startsWith("recipes/")) continue; if (p.getAdvancementProgress(ad).isDone()) adv++; } } catch (Throwable ignored) {}
            s.addProperty("adv", adv);
            // every statistic Minecraft keeps (the ones without a block / item / mob), by their own names
            JsonObject all = new JsonObject();
            for (Statistic st : Statistic.values()) if (st.getType() == Statistic.Type.UNTYPED) try { int v = p.getStatistic(st); if (v != 0) all.addProperty(st.name().toLowerCase(Locale.ROOT), v); } catch (Throwable ignored) {}
            JsonObject o = new JsonObject(); o.add("all", all);
            if (typed) {   // per block / item / mob (only what is not zero)
                JsonObject ty = new JsonObject();
                String[][] mats = { {"mined", "MINE_BLOCK"}, {"used", "USE_ITEM"}, {"crafted", "CRAFT_ITEM"}, {"broken", "BREAK_ITEM"}, {"picked_up", "PICKUP"}, {"dropped", "DROP"} };
                for (String[] mt : mats) { JsonObject m = new JsonObject(); Statistic st; try { st = Statistic.valueOf(mt[1]); } catch (Throwable t) { continue; }
                    for (Material mm : Material.values()) { if (mm.name().startsWith("LEGACY_")) continue; if (st == Statistic.MINE_BLOCK ? !mm.isBlock() : !mm.isItem()) continue;
                        try { int v = p.getStatistic(st, mm); if (v != 0) m.addProperty(mm.name().toLowerCase(Locale.ROOT), v); } catch (Throwable ignored) {} }
                    ty.add(mt[0], m); }
                String[][] ents = { {"killed", "KILL_ENTITY"}, {"killed_by", "ENTITY_KILLED_BY"} };
                for (String[] et : ents) { JsonObject m = new JsonObject(); Statistic st; try { st = Statistic.valueOf(et[1]); } catch (Throwable t) { continue; }
                    for (org.bukkit.entity.EntityType tp : org.bukkit.entity.EntityType.values()) { if (!tp.isAlive()) continue; try { int v = p.getStatistic(st, tp); if (v != 0) m.addProperty(tp.name().toLowerCase(Locale.ROOT), v); } catch (Throwable ignored) {} }
                    ty.add(et[0], m); }
                o.add("typed", ty);
            }
            o.addProperty("n", p.getName()); o.addProperty("u", p.getUniqueId().toString()); o.addProperty("be", plugin.isBedrock(p)); o.add("s", s);
            a.add(o);
        }
        return a;
    }
    private void ack(String id, boolean ok, String msg) { JsonObject a = new JsonObject(); a.addProperty("id", id); a.addProperty("ok", ok); a.addProperty("msg", msg); acks.add(a); }

    // ------------------------------------------------------------------ the admins' buttons (main thread)
    private void run(JsonObject a) {
        String id = str(a, "id"), type = str(a, "type"), by = str(a, "by");
        JsonObject g = a.has("args") && a.get("args").isJsonObject() ? a.getAsJsonObject("args") : new JsonObject();
        try {
            String msg;
            switch (type) {
                case "warn": { Player p = need(g); String why = str(g, "reason"); int n = g.has("count") ? g.get("count").getAsInt() : 1, lim = g.has("limit") ? g.get("limit").getAsInt() : 0;
                    p.sendTitle(ChatColor.RED + "" + ChatColor.BOLD + "WARNING", ChatColor.YELLOW + (why.isEmpty() ? "From the MTC staff" : why), 10, 80, 20); ding(p, 0.5f);
                    p.sendMessage(MTCServerControl.P + ChatColor.RED + "You were warned by the staff" + (why.isEmpty() ? "." : ": " + ChatColor.WHITE + why) + ChatColor.GRAY + " (" + n + (lim > 0 ? " of " + lim + "; at " + lim + " you are banned for a while" : "") + ")");
                    msg = "Warned " + p.getName() + "."; break; }
                case "kick": { Player p = need(g); p.kickPlayer(color(str(g, "reason").isEmpty() ? "&cYou were kicked by the staff." : str(g, "reason"))); msg = "Kicked " + p.getName() + "."; break; }
                case "freeze": { Player p = need(g); boolean on = !g.has("on") || g.get("on").getAsBoolean(); if (on) frozen.add(p.getUniqueId()); else frozen.remove(p.getUniqueId());
                    p.sendTitle(on ? ChatColor.AQUA + "" + ChatColor.BOLD + "FROZEN" : ChatColor.GREEN + "" + ChatColor.BOLD + "YOU CAN MOVE", on ? ChatColor.GRAY + "Wait for the staff" : "", 5, 50, 10); msg = (on ? "Froze " : "Unfroze ") + p.getName() + "."; break; }
                case "unfreezeall": frozen.clear(); frozenAll = false; if (cdTask != null) cdTask.cancel(); setPhase("running", ""); msg = "Everyone can move."; break;
                case "tpspawn": { int n = 0; for (Player p : targets(g)) { World w = Bukkit.getWorlds().get(0); p.teleport(w.getSpawnLocation()); n++; } msg = "Sent " + n + " to spawn."; break; }
                case "tpto": { Player p = need(g); Location l = loc(str(g, "loc")); if (l == null) throw new Exception("bad place"); p.teleport(l); msg = "Teleported " + p.getName() + "."; break; }
                case "gm": { GameMode m = GameMode.valueOf(str(g, "mode").toUpperCase(Locale.ROOT)); int n = 0; for (Player p : targets(g)) { p.setGameMode(m); n++; } msg = n + " player(s) to " + m.name().toLowerCase(Locale.ROOT) + "."; break; }
                case "heal": { int n = 0; for (Player p : targets(g)) { try { p.setHealth(Objects.requireNonNull(p.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH)).getValue()); } catch (Throwable t) { p.setHealth(20); } p.setFoodLevel(20); p.setFireTicks(0); n++; } msg = "Healed " + n + "."; break; }
                case "msg": { Player p = need(g); p.sendMessage(MTCServerControl.P + ChatColor.YELLOW + "Staff (" + by.replaceAll(" \\(scheduled\\)", "") + "): " + ChatColor.WHITE + color(str(g, "text"))); msg = "Sent."; break; }
                case "countdown": countdown(Math.max(3, Math.min(60, g.has("seconds") ? g.get("seconds").getAsInt() : 10)), str(g, "title")); msg = "Countdown started."; break;
                case "hold": frozenAll = true; if (cdTask != null) cdTask.cancel(); setPhase("waiting", str(g, "text")); for (Player p : Bukkit.getOnlinePlayers()) if (!plugin.bypass(p)) { p.sendTitle(ChatColor.YELLOW + "" + ChatColor.BOLD + "GET READY", ChatColor.GRAY + (str(g, "text").isEmpty() ? "The event starts soon" : ChatColor.stripColor(color(str(g, "text")))), 5, 80, 10); ding(p, 1f); }
                    Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.YELLOW + "The event starts soon. " + ChatColor.GRAY + "Everyone waits here until the countdown."); msg = "Held: everyone (not staff, also new players) is frozen until the countdown."; break;
                case "pause": frozenAll = true; if (cdTask != null) cdTask.cancel(); setPhase("paused", str(g, "text")); for (Player p : Bukkit.getOnlinePlayers()) { p.sendTitle(ChatColor.GOLD + "" + ChatColor.BOLD + "PAUSED", ChatColor.GRAY + (str(g, "text").isEmpty() ? "The staff paused the event" : color(str(g, "text"))), 5, 80, 10); ding(p, 0.8f); }
                    Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.GOLD + "The event is paused. " + ChatColor.GRAY + "Nobody can move until it goes on."); msg = "Paused: everyone (not staff) is frozen."; break;
                case "resume": frozenAll = false; if (cdTask != null) cdTask.cancel(); setPhase("running", ""); for (Player p : Bukkit.getOnlinePlayers()) { p.sendTitle(ChatColor.GREEN + "" + ChatColor.BOLD + "GO!", "", 0, 30, 10); ding(p, 1.6f); }
                    Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.GREEN + "The event goes on!"); msg = "Resumed."; break;
                case "rule": msg = rule(str(g, "rule"), str(g, "value")); break;
                case "time": { String v = str(g, "value"); long t = v.equals("day") ? 1000 : v.equals("noon") ? 6000 : v.equals("night") ? 13000 : v.equals("midnight") ? 18000 : Long.parseLong(v);
                    for (World w : Bukkit.getWorlds()) if (w.getEnvironment() == World.Environment.NORMAL) w.setTime(t); msg = "Time set to " + v + "."; break; }
                case "weather": { String v = str(g, "value"); for (World w : Bukkit.getWorlds()) if (w.getEnvironment() == World.Environment.NORMAL) {
                    w.setStorm(!v.equals("clear")); w.setThundering(v.equals("thunder")); if (v.equals("clear")) w.setClearWeatherDuration(20 * 60 * 20); } msg = "Weather: " + v + "."; break; }
                case "border": { World w = Bukkit.getWorlds().get(0); WorldBorder b = w.getWorldBorder();
                    if (g.has("x") && g.has("z") && !str(g, "x").isEmpty()) b.setCenter(g.get("x").getAsDouble(), g.get("z").getAsDouble());
                    double size = g.get("size").getAsDouble(); long secs = g.has("seconds") ? g.get("seconds").getAsLong() : 0;
                    if (secs > 0) b.setSize(size, secs); else b.setSize(size);
                    Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.RED + "World border " + (secs > 0 ? "shrinking to " + (int) size + " blocks over " + (secs / 60) + " min!" : "is now " + (int) size + " blocks."));
                    msg = "Border " + (int) size + (secs > 0 ? " over " + secs + "s" : "") + "."; break; }
                case "broadcast": broadcast(str(g, "kind"), color(str(g, "text")), color(str(g, "sub"))); msg = "Sent to " + Bukkit.getOnlinePlayers().size() + " players."; break;
                case "cmd": msg = command(str(g, "command"), by); break;
                case "tpall": case "tpteams": msg = teleportSpots(g.getAsJsonObject("spots"), type.equals("tpteams")); break;
                default: throw new Exception("this plugin version does not know \"" + type + "\" (update the plugin)");
            }
            ack(id, true, msg);
        } catch (Exception ex) { ack(id, false, ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage()); }
    }
    private Player find(String name) { String n = plugin.norm(name).replace(' ', '_'); for (Player p : Bukkit.getOnlinePlayers()) if (plugin.norm(p.getName()).replace(' ', '_').equals(n)) return p; return null; }
    private Player need(JsonObject g) throws Exception { Player p = find(str(g, "name")); if (p == null) throw new Exception(str(g, "name") + " is not online"); return p; }
    /** name "*" = every player who is not staff */
    private List<Player> targets(JsonObject g) throws Exception {
        if ("*".equals(str(g, "name"))) { List<Player> l = new ArrayList<>(); for (Player p : Bukkit.getOnlinePlayers()) if (!plugin.bypass(p)) l.add(p); return l; }
        return Collections.singletonList(need(g));
    }
    private static Location loc(String s) {
        String[] a = s.trim().split("\\s+"); if (a.length < 4) return null; World w = Bukkit.getWorld(a[0]); if (w == null) return null;
        try { Location l = new Location(w, Double.parseDouble(a[1]), Double.parseDouble(a[2]), Double.parseDouble(a[3])); if (a.length >= 6) { l.setYaw(Float.parseFloat(a[4])); l.setPitch(Float.parseFloat(a[5])); } return l; } catch (Exception e) { return null; }
    }
    private String teleportSpots(JsonObject spots, boolean byTeam) throws Exception {
        if (spots == null) throw new Exception("no spots");
        Location all = spots.has("all") ? loc(spots.get("all").getAsString()) : null; int n = 0, missing = 0;
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (plugin.bypass(p)) continue;
            Location l = all; String team = plugin.teamNameOf(p);
            if (byTeam && !team.isEmpty() && spots.has(team)) l = loc(spots.get(team).getAsString());
            if (l == null) { missing++; continue; }
            p.teleport(l); n++;
        }
        return "Teleported " + n + " players" + (missing > 0 ? " (" + missing + " had no spot)" : "") + ".";
    }
    private String rule(String rule, String value) throws Exception {
        boolean on = value.equalsIgnoreCase("true") || value.equalsIgnoreCase("on");
        if (rule.equalsIgnoreCase("pvp")) { for (World w : Bukkit.getWorlds()) w.setPVP(on); Bukkit.broadcastMessage(MTCServerControl.P + (on ? ChatColor.RED + "PvP is ON!" : ChatColor.GREEN + "PvP is off.")); return "PvP " + (on ? "on" : "off") + "."; }
        @SuppressWarnings("unchecked") GameRule<Object> gr = (GameRule<Object>) GameRule.getByName(rule);
        if (gr == null) throw new Exception("unknown game rule " + rule);
        Object v = Boolean.class.equals((Class<?>) gr.getType()) ? (Object) on : (Object) Integer.parseInt(value);
        for (World w : Bukkit.getWorlds()) w.setGameRule(gr, v);
        return rule + " = " + v + ".";
    }
    private String command(String cmd, String by) throws Exception {
        String first = cmd.trim().split("\\s+")[0].toLowerCase(Locale.ROOT).replaceFirst("^minecraft:", "");
        List<String> allowed = plugin.getConfig().getStringList("live.allowed-commands");
        if (!allowed.contains(first)) throw new Exception("/" + first + " is not in live.allowed-commands in the plugin config.yml");
        plugin.getLogger().info("Website command by " + by + ": /" + cmd);
        boolean ok = Bukkit.dispatchCommand(Bukkit.getConsoleSender(), cmd);
        return ok ? "Ran /" + cmd : "The server did not know /" + cmd;
    }
    private void broadcast(String kind, String text, String sub) {
        if ("title".equals(kind)) { for (Player p : Bukkit.getOnlinePlayers()) { p.sendTitle(text, sub, 10, 80, 20); ding(p, 1.2f); } return; }
        if ("actionbar".equals(kind)) {
            for (Player p : Bukkit.getOnlinePlayers()) { try { p.getClass().getMethod("sendActionBar", String.class).invoke(p, text); } catch (Throwable t) { p.sendMessage(text); } }
            return;
        }
        Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.WHITE + text);
        for (Player p : Bukkit.getOnlinePlayers()) ding(p, 1.2f);
    }
    private void countdown(int secs, String title) {
        frozenAll = true; if (cdTask != null) cdTask.cancel(); setPhase("countdown", title); cdLeft = secs;
        String t = title.isEmpty() ? "The event starts in" : color(title);
        org.bukkit.scheduler.BukkitRunnable r = new org.bukkit.scheduler.BukkitRunnable() {
            int left = secs;
            @Override public void run() {
                if (left <= 0) {
                    frozenAll = false; frozen.clear(); cdLeft = 0; setPhase("running", "");
                    for (Player p : Bukkit.getOnlinePlayers()) { p.sendTitle(ChatColor.GREEN + "" + ChatColor.BOLD + "GO!", ChatColor.YELLOW + "Good luck!", 0, 40, 10); ding(p, 2f); }
                    Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.GREEN + "" + ChatColor.BOLD + "GO!"); cancel(); return;
                }
                for (Player p : Bukkit.getOnlinePlayers()) { p.sendTitle((left <= 3 ? ChatColor.RED : ChatColor.GOLD) + "" + ChatColor.BOLD + left, ChatColor.GRAY + ChatColor.stripColor(t), 0, 22, 2); ding(p, 0.6f + (secs - left) * 0.08f); }
                left--; cdLeft = left;
            }
        }; cdTask = r.runTaskTimer(plugin, 0L, 20L);
    }
    private static void ding(Player p, float pitch) { try { p.playSound(p.getLocation(), Sound.valueOf("BLOCK_NOTE_BLOCK_PLING"), 1f, pitch); } catch (Throwable ignored) {} }
    private static String color(String s) { return ChatColor.translateAlternateColorCodes('&', s == null ? "" : s); }

    // ------------------------------------------------------------------ freeze, bans, mutes
    boolean isFrozen(Player p) { return frozen.contains(p.getUniqueId()) || (frozenAll && !plugin.bypass(p)); }
    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onFrozenDamage(org.bukkit.event.entity.EntityDamageEvent e) {
        if (!(e.getEntity() instanceof Player)) return;
        Player p = (Player) e.getEntity();
        if (!isFrozen(p)) return;
        try { if (p.isCollidable()) { p.setCollidable(false); noPush.add(p.getUniqueId()); } } catch (Throwable ignored) {}
        e.setCancelled(true);   // a frozen player cannot dodge: no cramming, suffocation, fall, mob or player damage until they can move
    }
    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onMove(PlayerMoveEvent e) {
        if (!isFrozen(e.getPlayer()) || e.getTo() == null) return;
        Location f = e.getFrom(), t = e.getTo();
        if (f.getX() != t.getX() || f.getY() < t.getY() || f.getZ() != t.getZ()) { Location back = f.clone(); back.setYaw(t.getYaw()); back.setPitch(t.getPitch()); e.setTo(back); }
    }
    private String[] entry(Map<String, String[]> m, String name, UUID u) {
        String[] v = m.get(plugin.norm(name).replace(' ', '_')); if (v == null && u != null) v = m.get(u.toString().toLowerCase(Locale.ROOT));
        if (v == null) return null;
        if (!v[0].isEmpty()) { try { if (java.time.Instant.parse(v[0]).isBefore(java.time.Instant.now())) return null; } catch (Exception ignored) {} }
        return v;
    }
    String[] muted(Player p) { return entry(mutes, p.getName(), p.getUniqueId()); }
    private static String until(String iso) { if (iso.isEmpty()) return "for ever"; try { return "until " + java.time.format.DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH).withZone(IST).format(java.time.Instant.parse(iso)); } catch (Exception e) { return ""; } }
    @EventHandler(priority = EventPriority.HIGHEST)
    public void onPreLogin(AsyncPlayerPreLoginEvent e) {
        String[] b = entry(bans, e.getName(), e.getUniqueId());
        boolean byIp = false;
        if (b == null && e.getAddress() != null) { String[] v = ipBans.get(e.getAddress().getHostAddress()); if (v != null && (v[0].isEmpty() || java.time.Instant.parse(v[0]).isAfter(java.time.Instant.now()))) { b = v; byIp = true; } }
        if (b != null) {
            e.disallow(AsyncPlayerPreLoginEvent.Result.KICK_BANNED, "§6§lMTC EVENTS\n\n§cYou are banned " + until(b[0]) + "." + (b[1].isEmpty() ? "" : "\n§7Reason: §f" + b[1]) + "\n\n§7" + appeal);
            if (byIp) plugin.getLogger().info(e.getName() + " was turned away: same connection as a banned player.");
        }
    }
    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onChat(AsyncPlayerChatEvent e) {
        String[] m = muted(e.getPlayer()); if (m == null) return;
        e.setCancelled(true); e.getPlayer().sendMessage(MTCServerControl.P + ChatColor.RED + "You are muted " + until(m[0]) + "." + (m[1].isEmpty() ? "" : ChatColor.GRAY + " Reason: " + m[1]));
    }

    // ------------------------------------------------------------------ stats, x-ray, reports, recording, spots
    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent e) {
        JsonObject o = new JsonObject(); o.addProperty("t", "death"); o.addProperty("p", e.getEntity().getName());
        Player k = e.getEntity().getKiller(); if (k != null) {   // details for the day recap (best moments)
            o.addProperty("killer", k.getName()); o.addProperty("hp", Math.round(k.getHealth() * 10) / 10.0);
            org.bukkit.Material hand = k.getInventory().getItemInMainHand().getType(); o.addProperty("weapon", hand.isAir() ? "bare hands" : GameLog.nice(hand));
            boolean shot = e.getEntity().getLastDamageCause() instanceof org.bukkit.event.entity.EntityDamageByEntityEvent
                    && ((org.bukkit.event.entity.EntityDamageByEntityEvent) e.getEntity().getLastDamageCause()).getDamager() instanceof org.bukkit.entity.Projectile;
            if (shot && k.getWorld().equals(e.getEntity().getWorld())) { o.addProperty("shot", true); o.addProperty("dist", Math.round(k.getLocation().distance(e.getEntity().getLocation()))); }
        }
        event(o);
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        String t = e.getBlock().getType().name(); boolean dia = t.endsWith("DIAMOND_ORE"), deb = t.equals("ANCIENT_DEBRIS");
        if (!dia && !deb || plugin.bypass(e.getPlayer())) return;
        int limit = plugin.getConfig().getInt(deb ? "live.xray-debris" : "live.xray-diamonds", deb ? 10 : 24), mins = 10;
        Deque<Long> d = mined.computeIfAbsent(e.getPlayer().getUniqueId(), k -> new ArrayDeque<>()); long now = System.currentTimeMillis();
        d.addLast(now); while (!d.isEmpty() && now - d.peekFirst() > mins * 60_000L) d.pollFirst();
        if (d.size() >= limit) { Location l = e.getBlock().getLocation();
            JsonObject o = new JsonObject(); o.addProperty("t", "xray"); o.addProperty("p", e.getPlayer().getName()); o.addProperty("count", d.size()); o.addProperty("ore", deb ? "ancient debris" : "diamond ore");
            o.addProperty("minutes", mins); o.addProperty("loc", (l.getWorld() == null ? "" : l.getWorld().getName()) + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ()); event(o); d.clear(); }
    }
    @EventHandler public void onQuit(PlayerQuitEvent e) { rec.remove(e.getPlayer().getUniqueId()); mined.remove(e.getPlayer().getUniqueId()); }

    /** /report <player> <reason> */
    void report(CommandSender s, String[] a) {
        if (!(s instanceof Player)) { s.sendMessage("Players only."); return; }
        Player p = (Player) s;
        if (a.length < 2) { p.sendMessage(MTCServerControl.P + ChatColor.GRAY + "/report <player> <what happened>"); return; }
        if (a[0].equalsIgnoreCase(p.getName())) { p.sendMessage(MTCServerControl.P + ChatColor.RED + "You cannot report yourself."); return; }
        long last = reportAt.getOrDefault(p.getUniqueId(), 0L); if (System.currentTimeMillis() - last < 60_000) { p.sendMessage(MTCServerControl.P + ChatColor.RED + "Wait a minute before the next report."); return; }
        reportAt.put(p.getUniqueId(), System.currentTimeMillis());
        Location l = p.getLocation();
        JsonObject o = new JsonObject(); o.addProperty("t", "report"); o.addProperty("p", p.getName()); o.addProperty("target", a[0]); o.addProperty("reason", String.join(" ", Arrays.copyOfRange(a, 1, a.length)));
        o.addProperty("loc", (l.getWorld() == null ? "" : l.getWorld().getName()) + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ()); event(o);
        p.sendMessage(MTCServerControl.P + ChatColor.GREEN + "Thanks, the staff were told about " + a[0] + ".");
        for (Player st : Bukkit.getOnlinePlayers()) if (plugin.bypass(st)) st.sendMessage(MTCServerControl.P + ChatColor.GOLD + "Report: " + ChatColor.WHITE + p.getName() + " → " + a[0] + ChatColor.GRAY + ": " + o.get("reason").getAsString());
    }
    /** /rec: recording mode, a red mark next to their name in tab */
    void recording(CommandSender s) {
        if (!(s instanceof Player)) { s.sendMessage("Players only."); return; }
        Player p = (Player) s; boolean on = rec.add(p.getUniqueId()); if (!on) rec.remove(p.getUniqueId());
        p.setPlayerListName(on ? p.getName() + ChatColor.RED + " ● REC" : null);
        p.sendMessage(MTCServerControl.P + (on ? ChatColor.RED + "Recording mode on: " + ChatColor.GRAY + "everyone sees ● REC next to your name in tab." : ChatColor.GRAY + "Recording mode off."));
    }
    /** /mtcserver spot <all|team name>: a teleport spot for the event */
    void spot(CommandSender s, String[] a) {
        if (!(s instanceof Player)) { s.sendMessage("Stand on the spot in game."); return; }
        Player p = (Player) s; String name = a.length > 1 ? String.join(" ", Arrays.copyOfRange(a, 1, a.length)) : "all"; Location l = p.getLocation();
        JsonObject o = new JsonObject(); o.addProperty("t", "spot"); o.addProperty("name", name);
        o.addProperty("loc", Objects.requireNonNull(l.getWorld()).getName() + " " + Math.round(l.getX() * 10) / 10.0 + " " + Math.round(l.getY() * 10) / 10.0 + " " + Math.round(l.getZ() * 10) / 10.0 + " " + Math.round(l.getYaw()) + " " + Math.round(l.getPitch()));
        event(o); p.sendMessage(MTCServerControl.P + ChatColor.GREEN + "Saved the teleport spot \"" + name + "\" on the website.");
    }

    // ------------------------------------------------------------------ the console, when an admin watches it on the website
    private JsonArray consoleLines() {
        JsonArray out = new JsonArray();
        File f = new File(DriveBackup.serverRoot().toFile(), "logs/latest.log"); if (!f.exists()) return out;
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            long len = r.length();
            if (!wasWatching || consolePos < 0 || len < consolePos) consolePos = Math.max(0, len - 16_000);
            wasWatching = true;
            long n = Math.min(65_536, len - consolePos); if (n <= 0) return out;
            byte[] b = new byte[(int) n]; r.seek(consolePos); r.readFully(b); consolePos += n;
            String[] lines = new String(b, StandardCharsets.UTF_8).split("\\r?\\n");
            for (int i = 0; i < lines.length; i++) if (!lines[i].isEmpty()) out.add(lines[i]);
        } catch (Exception ignored) {}
        return out;
    }
    void stopWatchingIfIdle() { if (!watchConsole) wasWatching = false; }

    // ------------------------------------------------------------------ scheduled restarts (every second): warnings, then stop (the panel starts it again)
    private String lastRestart = "";
    void restartTick() {
        stopWatchingIfIdle();
        if (restarts.isEmpty()) return;
        ZonedDateTime n = ZonedDateTime.now(IST);
        for (String t : restarts) {
            LocalTime lt; try { lt = LocalTime.parse(t); } catch (Exception e) { continue; }
            ZonedDateTime at = n.with(lt).withSecond(0).withNano(0); long left = Duration.between(n, at).getSeconds();
            String key = LocalDate.now(IST) + " " + t;
            if (left < -60 || left > 600 || key.equals(lastRestart) || key.equals(readDone())) continue;
            if (left == 600 || left == 300 || left == 120 || left == 60) Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.YELLOW + "The server restarts in " + ChatColor.WHITE + (left / 60) + " minute" + (left == 60 ? "" : "s") + ChatColor.YELLOW + ".");
            if (left <= 10 && left >= 1) for (Player p : Bukkit.getOnlinePlayers()) p.sendTitle(ChatColor.RED + "" + left, ChatColor.GRAY + "Server restarting", 0, 22, 2);
            if (left <= 0) {
                lastRestart = key; writeDone(key);
                plugin.getLogger().info("Scheduled restart (" + t + " IST): saving and stopping. The panel starts the server again.");
                for (World w : Bukkit.getWorlds()) w.save();
                for (Player p : new ArrayList<>(Bukkit.getOnlinePlayers())) p.kickPlayer("§6§lMTC EVENTS\n\n§eThe server is restarting.\n§7Back in a minute!");
                Bukkit.getScheduler().runTaskLater(plugin, () -> { try { Bukkit.spigot().restart(); } catch (Throwable x) { Bukkit.shutdown(); } }, 20L);
                return;
            }
        }
    }
    private File doneFile() { return new File(plugin.getDataFolder(), "last-restart.txt"); }
    private String readDone() { try { return new String(Files.readAllBytes(doneFile().toPath()), StandardCharsets.UTF_8).trim(); } catch (Exception e) { return ""; } }
    private void writeDone(String k) { try { Files.write(doneFile().toPath(), k.getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) {} }

    // ------------------------------------------------------------------ auto-update: a newer jar from the website, used after the next restart
    private volatile boolean updating;
    private void maybeUpdate(JsonObject u, String key) {
        String v = str(u, "version"), sha = str(u, "sha");
        if (v.isEmpty() || updating || v.equals(updateDone) || newer(v, plugin.getDescription().getVersion()) <= 0) return;
        if (!plugin.getConfig().getBoolean("auto-update", true)) return;
        updating = true;
        try {
            HttpResponse<byte[]> r = http.send(HttpRequest.newBuilder(URI.create(plugin.siteUrl() + "/api/plugin/jar-file")).timeout(Duration.ofSeconds(60)).header("Authorization", "Bearer " + key).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
            if (r.statusCode() != 200) return;
            byte[] jar = r.body(); StringBuilder h = new StringBuilder(); for (byte b : MessageDigest.getInstance("SHA-256").digest(jar)) h.append(String.format("%02x", b));
            if (!h.toString().equalsIgnoreCase(sha)) { plugin.getLogger().warning("Auto-update: the downloaded file did not match, not used."); return; }
            File dir = Bukkit.getUpdateFolderFile(); dir.mkdirs();
            Files.write(new File(dir, plugin.jarFile().getName()).toPath(), jar);
            updateDone = v;
            plugin.getLogger().info("Auto-update: MTCServerControl " + v + " downloaded. It is used after the next restart.");
        } catch (Exception ex) { plugin.getLogger().warning("Auto-update failed: " + ex.getMessage());
        } finally { updating = false; }
    }
    /** >0 when a is newer than b ("1.10.0" vs "1.9.2") */
    static int newer(String a, String b) {
        String[] x = a.split("[.-]"), y = b.split("[.-]");
        for (int i = 0; i < Math.max(x.length, y.length); i++) { int p = i < x.length ? num(x[i]) : 0, q = i < y.length ? num(y[i]) : 0; if (p != q) return Integer.compare(p, q); }
        return 0;
    }
    private static int num(String s) { try { return Integer.parseInt(s.replaceAll("\\D", "")); } catch (Exception e) { return 0; } }
    private static String str(JsonObject o, String k) { JsonElement e = o == null ? null : o.get(k); return e == null || e.isJsonNull() ? "" : e.getAsString(); }
}
