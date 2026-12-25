package cloud.kovaihost.mtc;

import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerRespawnEvent;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Against spawn killing: other players cannot hurt a player for some time after a respawn or their first join. Hitting
 * someone ends your own protection at once. Optional: after a kill, the same killer cannot hurt the same player for some
 * time (unless that player hits first). Mobs, falls and lava still hurt. Set on the website (MC Server > Event).
 */
final class SpawnGuard implements Listener {
    private final MTCServerControl plugin;
    private final Map<UUID, Long> until = new ConcurrentHashMap<>();
    private final Map<String, Long> pair = new ConcurrentHashMap<>();   // "killer|victim" -> until
    private final Set<UUID> died = ConcurrentHashMap.newKeySet();
    private final Map<UUID, Long> told = new ConcurrentHashMap<>();
    volatile boolean on; volatile int respawn = 120, first = 300, same = 0;   // seconds

    SpawnGuard(MTCServerControl plugin) { this.plugin = plugin; }

    void apply(JsonObject c) {
        on = c != null && c.has("on") && c.get("on").getAsBoolean();
        if (!on) { until.clear(); pair.clear(); return; }
        respawn = sec(c, "respawn", 120); first = sec(c, "first", 300); same = sec(c, "same", 0);
    }
    private static int sec(JsonObject c, String k, int def) { return c.has(k) ? Math.max(0, Math.min(3600, c.get(k).getAsInt())) : def; }
    private static long left(Long t) { return t == null ? 0 : Math.max(0, (t - System.currentTimeMillis() + 999) / 1000); }
    private static String time(long s) { return s >= 60 ? s / 60 + ":" + (s % 60 < 10 ? "0" : "") + s % 60 : s + "s"; }
    private void protect(Player p, int seconds, String why) {
        if (!on || seconds <= 0) return;
        until.put(p.getUniqueId(), System.currentTimeMillis() + seconds * 1000L);
        p.sendMessage(MTCServerControl.P + ChatColor.GREEN + why + " Players cannot hurt you for " + time(seconds) + ". " + ChatColor.GRAY + "It ends if you hit someone.");
    }

    /** may the attacker hurt the victim? tells the attacker why not; an allowed attack ends the attacker's own protection */
    private boolean allowed(Player attacker, Player victim) {
        if (!on || attacker == null || attacker == victim) return true;
        UUID a = attacker.getUniqueId(), v = victim.getUniqueId();
        long l = left(until.get(v)); String why = "is protected";
        if (l <= 0) { l = left(pair.get(a + "|" + v)); why = "was just killed by you. You can hit them again"; }
        if (l > 0) {
            long now = System.currentTimeMillis(); Long last = told.get(a);
            if (last == null || now - last > 2000) { told.put(a, now); attacker.sendMessage(MTCServerControl.P + ChatColor.YELLOW + victim.getName() + " " + why + (why.startsWith("is") ? " for " : " in ") + time(l) + "."); }
            return false;
        }
        pair.remove(v + "|" + a);   // hitting your killer back opens the fight again
        if (left(until.remove(a)) > 0) attacker.sendMessage(MTCServerControl.P + ChatColor.RED + "You attacked, so your protection is over.");
        return true;
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onHit(EntityDamageByEntityEvent e) {
        if (e.getEntity() instanceof Player && !allowed(CombatLog.playerOf(e.getDamager()), (Player) e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onFire(EntityCombustByEntityEvent e) {   // flame arrows, fire aspect
        if (!on || !(e.getEntity() instanceof Player)) return;
        Player a = CombatLog.playerOf(e.getCombuster()), v = (Player) e.getEntity();
        if (a != null && a != v && (left(until.get(v.getUniqueId())) > 0 || left(pair.get(a.getUniqueId() + "|" + v.getUniqueId())) > 0)) e.setCancelled(true);
    }
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onSplash(PotionSplashEvent e) {   // poison, harming, weakness... thrown by a player (healing a protected friend still works)
        if (!on || e.getPotion() == null) return;
        Player a = CombatLog.playerOf(e.getPotion()); if (a == null || !harmful(e)) return;
        for (LivingEntity x : new ArrayList<>(e.getAffectedEntities())) if (x instanceof Player && !allowed(a, (Player) x)) e.setIntensity(x, 0);
    }
    private static boolean harmful(PotionSplashEvent e) {
        for (org.bukkit.potion.PotionEffect f : e.getPotion().getEffects()) {
            String n = f.getType().getName();
            if (n != null && Arrays.asList("POISON", "HARM", "INSTANT_DAMAGE", "WEAKNESS", "SLOW", "SLOWNESS", "WITHER", "BLINDNESS", "CONFUSION", "NAUSEA").contains(n.toUpperCase(Locale.ROOT))) return true;
        }
        return false;
    }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent e) {
        Player v = e.getEntity(), k = v.getKiller(); died.add(v.getUniqueId()); until.remove(v.getUniqueId());
        if (on && same > 0 && k != null && k != v) pair.put(k.getUniqueId() + "|" + v.getUniqueId(), System.currentTimeMillis() + same * 1000L);
    }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onRespawn(PlayerRespawnEvent e) { if (died.remove(e.getPlayer().getUniqueId())) protect(e.getPlayer(), respawn, "You respawned."); }   // not when coming back from the End
    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) { if (!e.getPlayer().hasPlayedBefore()) protect(e.getPlayer(), first, "Welcome!"); }

    /** every second: the time left on the action bar */
    void tick() {
        if (!on) return;
        long now = System.currentTimeMillis(); pair.values().removeIf(t -> t <= now);
        for (Iterator<Map.Entry<UUID, Long>> it = until.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<UUID, Long> e = it.next(); Player p = Bukkit.getPlayer(e.getKey()); long l = left(e.getValue());
            if (l <= 0) { it.remove(); if (p != null) { CombatLog.bar(p, ChatColor.YELLOW + "Your protection is over"); p.sendMessage(MTCServerControl.P + ChatColor.YELLOW + "Your protection is over. Players can hurt you now."); } continue; }
            if (p != null && !plugin.combat.inCombat(p)) CombatLog.bar(p, ChatColor.GREEN + "" + ChatColor.BOLD + "PROTECTED " + ChatColor.WHITE + time(l) + ChatColor.GRAY + " · ends if you attack");
        }
    }
}
