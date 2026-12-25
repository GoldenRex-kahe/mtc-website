package cloud.kovaihost.mtc;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.*;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.projectiles.ProjectileSource;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/**
 * PvP and mob attacks for the game log (added up every 5 seconds: "hit Steve 6 times, 9 hearts"), and the combat
 * tag with anti-logout: a player who hits or is hit by a player is "in combat" for a few seconds (a countdown on the
 * action bar), some commands are blocked, and logging out while in combat kills them where they stand (their items
 * drop) and tells everyone. Set on the website (Admin > MC Server > Event > Combat).
 */
final class CombatLog implements Listener {
    private final MTCServerControl plugin;
    private final Map<UUID, Long> tagged = new ConcurrentHashMap<>();
    private final Map<UUID, String> lastFoe = new ConcurrentHashMap<>();
    private final Set<UUID> kicked = ConcurrentHashMap.newKeySet();
    private final Map<String, double[]> hits = new LinkedHashMap<>();   // "pvp|attacker|victim" or "mob|mob|victim" -> [hits, damage]
    private final Map<String, Location> hitAt = new HashMap<>();
    // settings from the website
    volatile boolean on; volatile int seconds = 15; volatile boolean kill = true, mobsTag = false; volatile Set<String> blocked = new HashSet<>();

    CombatLog(MTCServerControl plugin) { this.plugin = plugin; }

    void apply(JsonObject c) {
        if (c == null) { on = false; return; }
        on = c.has("on") && c.get("on").getAsBoolean();
        seconds = c.has("seconds") ? Math.max(3, Math.min(120, c.get("seconds").getAsInt())) : 15;
        kill = !c.has("kill") || c.get("kill").getAsBoolean();
        mobsTag = c.has("mobs") && c.get("mobs").getAsBoolean();
        Set<String> b = new HashSet<>(); JsonElement e = c.get("cmds");
        if (e != null && e.isJsonArray()) for (JsonElement x : e.getAsJsonArray()) b.add(x.getAsString().toLowerCase(Locale.ROOT).replaceFirst("^/", ""));
        blocked = b;
        if (!on) tagged.clear();
    }
    boolean inCombat(Player p) { Long t = tagged.get(p.getUniqueId()); return t != null && t > System.currentTimeMillis(); }

    static Player playerOf(Entity e) {
        if (e instanceof AreaEffectCloud && ((AreaEffectCloud) e).getSource() instanceof Player) return (Player) ((AreaEffectCloud) e).getSource();
        if (e instanceof Player) return (Player) e;
        if (e instanceof Projectile) { ProjectileSource s = ((Projectile) e).getShooter(); if (s instanceof Player) return (Player) s; }
        if (e instanceof Tameable && ((Tameable) e).getOwner() instanceof Player) return (Player) ((Tameable) e).getOwner();
        if (e instanceof TNTPrimed && ((TNTPrimed) e).getSource() instanceof Player) return (Player) ((TNTPrimed) e).getSource();
        return null;
    }
    private static Entity mobOf(Entity e) {
        if (e instanceof Projectile && ((Projectile) e).getShooter() instanceof Entity) return (Entity) ((Projectile) e).getShooter();
        return e;
    }
    private boolean counts(Player p) { return p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE; }
    private void tag(Player p, String foe) {
        if (!on || !counts(p)) return;
        boolean was = inCombat(p);
        tagged.put(p.getUniqueId(), System.currentTimeMillis() + seconds * 1000L); lastFoe.put(p.getUniqueId(), foe);
        if (!was) p.sendMessage(MTCServerControl.P + ChatColor.RED + "You are in combat for " + seconds + " seconds. " + ChatColor.GRAY + "Do not log out" + (kill ? " or you die and drop your items." : "."));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onHit(EntityDamageByEntityEvent e) {
        if (!(e.getEntity() instanceof LivingEntity)) return;
        Player attacker = playerOf(e.getDamager()), victim = e.getEntity() instanceof Player ? (Player) e.getEntity() : null;
        double dmg = e.getFinalDamage();
        if (attacker != null && victim != null && attacker != victim) {   // PvP
            tag(attacker, victim.getName()); tag(victim, attacker.getName());
            if (plugin.gamelog.on.contains("pvp")) add("pvp|" + attacker.getName() + "|" + victim.getName(), dmg, victim.getLocation());
        } else if (attacker == null && victim != null) {   // a mob hit a player
            Entity mob = mobOf(e.getDamager()); if (mob instanceof Player) return;
            String name = mob.getCustomName() != null ? ChatColor.stripColor(mob.getCustomName()) : pretty(mob.getType().name());
            if (mobsTag) tag(victim, name);
            if (plugin.gamelog.on.contains("mob")) add("mob|" + name + "|" + victim.getName(), dmg, victim.getLocation());
        }
    }
    private void add(String key, double dmg, Location l) { synchronized (hits) { double[] h = hits.computeIfAbsent(key, k -> new double[2]); h[0]++; h[1] += dmg; hitAt.putIfAbsent(key, l); } }
    /** every 5 seconds (with the game log) */
    void flush() {
        Map<String, double[]> m; Map<String, Location> at;
        synchronized (hits) { if (hits.isEmpty()) return; m = new LinkedHashMap<>(hits); at = new HashMap<>(hitAt); hits.clear(); hitAt.clear(); }
        for (Map.Entry<String, double[]> e : m.entrySet()) {
            String[] k = e.getKey().split("\\|", 3); int n = (int) e.getValue()[0]; double hearts = Math.round(e.getValue()[1] / 2 * 10) / 10.0;
            String text = k[0].equals("pvp") ? "hit " + k[2] + " " + n + (n == 1 ? " time" : " times") + " (" + hearts + " hearts)"
                    : k[1] + " hit " + k[2] + " " + n + (n == 1 ? " time" : " times") + " (" + hearts + " hearts)";
            Location l = at.get(e.getKey());
            JsonObject o = new JsonObject(); o.addProperty("t", "log"); o.addProperty("k", k[0]); o.addProperty("p", k[0].equals("pvp") ? k[1] : k[2]); o.addProperty("m", k[0].equals("pvp") ? text : text.replaceFirst(" hit " + java.util.regex.Pattern.quote(k[2]), " hit them"));
            o.addProperty("loc", l == null || l.getWorld() == null ? "" : l.getWorld().getName() + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ()); o.addProperty("at", System.currentTimeMillis());
            plugin.live.event(o);
        }
    }
    /** every second: the countdown on the action bar */
    void tick() {
        if (!on || tagged.isEmpty()) return;
        long now = System.currentTimeMillis();
        for (Iterator<Map.Entry<UUID, Long>> it = tagged.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<UUID, Long> e = it.next(); Player p = Bukkit.getPlayer(e.getKey());
            if (p == null) { it.remove(); continue; }
            long left = (e.getValue() - now + 999) / 1000;
            if (left <= 0) { it.remove(); bar(p, ChatColor.GREEN + "You are out of combat"); continue; }
            bar(p, ChatColor.RED + "" + ChatColor.BOLD + "IN COMBAT " + ChatColor.WHITE + left + "s" + ChatColor.GRAY + " · do not log out");
        }
    }
    private static String pretty(String s) { StringBuilder b = new StringBuilder(); for (String w : s.toLowerCase(Locale.ROOT).split("_")) { if (w.isEmpty()) continue; if (b.length() > 0) b.append(' '); b.append(Character.toUpperCase(w.charAt(0))).append(w.substring(1)); } return b.toString(); }
    static void bar(Player p, String text) { try { p.getClass().getMethod("sendActionBar", String.class).invoke(p, text); } catch (Throwable t) { /* older servers: no action bar */ } }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onCommand(PlayerCommandPreprocessEvent e) {
        if (!on || !inCombat(e.getPlayer()) || plugin.bypass(e.getPlayer())) return;
        String c = e.getMessage().substring(1).split(" ")[0].toLowerCase(Locale.ROOT); if (c.contains(":")) c = c.substring(c.indexOf(':') + 1);
        if (blocked.contains(c)) { e.setCancelled(true); e.getPlayer().sendMessage(MTCServerControl.P + ChatColor.RED + "You cannot use /" + c + " while in combat."); }
    }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent e) { tagged.remove(e.getEntity().getUniqueId()); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onKick(PlayerKickEvent e) { kicked.add(e.getPlayer().getUniqueId()); }   // a kick by the staff or the plugin is not a combat log out
    @EventHandler(priority = EventPriority.LOWEST)
    public void onQuit(PlayerQuitEvent e) {
        Player p = e.getPlayer(); UUID u = p.getUniqueId();
        boolean wasKicked = kicked.remove(u), was = inCombat(p); tagged.remove(u);
        if (!on || !was || wasKicked || plugin.stopping) return;
        String foe = lastFoe.getOrDefault(u, "someone"); Location l = p.getLocation();
        if (kill) { try { p.setHealth(0); } catch (Throwable ignored) {} }   // dies where they stand: the items drop for the other player
        if (!plugin.isVanished(p)) Bukkit.broadcastMessage(MTCServerControl.P + ChatColor.RED + p.getName() + " logged out in combat" + ChatColor.GRAY + " (fighting " + foe + ")" + (kill ? " and died." : "."));
        JsonObject o = new JsonObject(); o.addProperty("t", "log"); o.addProperty("k", "combatlog"); o.addProperty("p", p.getName());
        o.addProperty("m", "logged out in combat (fighting " + foe + ")" + (kill ? ", killed, items dropped" : ""));
        o.addProperty("loc", l.getWorld() == null ? "" : l.getWorld().getName() + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ()); o.addProperty("at", System.currentTimeMillis());
        plugin.live.event(o);
    }
}
