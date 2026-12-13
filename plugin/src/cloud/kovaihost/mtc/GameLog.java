package cloud.kovaihost.mtc;

import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.SignChangeEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.*;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

import java.util.*;

/**
 * The game log (like CoreProtect, but sent to the website and a Discord channel): joins, leaves, chat, commands,
 * chests and other containers (what was taken and put), drops, pickups, blocks broken and placed, lava / water,
 * fire, signs, game mode changes and deaths. Busy things (blocks, pickups) are added up every few seconds into one
 * line ("broke 34 Stone"). The website says which kinds to send (Admin > MC Server > Logs).
 */
final class GameLog implements Listener {
    private final MTCServerControl plugin;
    volatile Set<String> on = new HashSet<>();   // kinds the website wants
    private final Map<String, int[]> sums = new LinkedHashMap<>();   // "kind|player|thing" -> [count]
    private final Map<String, Location> sumAt = new HashMap<>();
    private final Map<UUID, Map<String, Integer>> opened = new HashMap<>();
    private static final Set<InventoryType> CONTAINERS = EnumSet.noneOf(InventoryType.class);
    static {
        for (String n : new String[]{"CHEST", "BARREL", "SHULKER_BOX", "HOPPER", "DISPENSER", "DROPPER", "FURNACE", "BLAST_FURNACE", "SMOKER", "BREWING", "ENDER_CHEST", "CRAFTER"})
            try { CONTAINERS.add(InventoryType.valueOf(n)); } catch (Exception ignored) {}
    }

    GameLog(MTCServerControl plugin) { this.plugin = plugin; }

    private boolean want(String k) { return on.contains(k); }
    private static String where(Location l) { return l == null || l.getWorld() == null ? "" : l.getWorld().getName() + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ(); }
    static String nice(Material m) { String[] w = m.name().toLowerCase(Locale.ROOT).split("_"); StringBuilder b = new StringBuilder(); for (String x : w) { if (b.length() > 0) b.append(' '); b.append(Character.toUpperCase(x.charAt(0))).append(x.substring(1)); } return b.toString(); }
    private void line(String kind, Player p, String text, Location l) {
        JsonObject o = new JsonObject(); o.addProperty("t", "log"); o.addProperty("k", kind); o.addProperty("p", p == null ? "" : p.getName());
        o.addProperty("m", text); o.addProperty("loc", where(l)); o.addProperty("at", System.currentTimeMillis()); plugin.live.event(o);
    }
    private void add(String kind, Player p, String thing, int n, Location l) {
        String k = kind + "|" + p.getName() + "|" + thing;
        synchronized (sums) { sums.computeIfAbsent(k, x -> new int[1])[0] += n; sumAt.putIfAbsent(k, l); }
    }
    /** every 5 seconds: the added-up lines */
    void flush() {
        Map<String, int[]> s; Map<String, Location> at;
        synchronized (sums) { if (sums.isEmpty()) return; s = new LinkedHashMap<>(sums); at = new HashMap<>(sumAt); sums.clear(); sumAt.clear(); }
        Map<String, List<String>> byWho = new LinkedHashMap<>(); Map<String, Location> loc = new HashMap<>();
        for (Map.Entry<String, int[]> e : s.entrySet()) {
            String[] k = e.getKey().split("\\|", 3); String key = k[0] + "|" + k[1];
            byWho.computeIfAbsent(key, x -> new ArrayList<>()).add(e.getValue()[0] + " " + k[2]); loc.putIfAbsent(key, at.get(e.getKey()));
        }
        for (Map.Entry<String, List<String>> e : byWho.entrySet()) {
            String[] k = e.getKey().split("\\|", 2); Player p = Bukkit.getPlayerExact(k[1]);
            String verb = k[0].equals("break") ? "broke" : k[0].equals("place") ? "placed" : "picked up";
            JsonObject o = new JsonObject(); o.addProperty("t", "log"); o.addProperty("k", k[0]); o.addProperty("p", k[1]);
            o.addProperty("m", verb + " " + String.join(", ", e.getValue())); o.addProperty("loc", where(loc.get(e.getKey()))); o.addProperty("at", System.currentTimeMillis());
            plugin.live.event(o);
            if (p == null) continue;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) { if (want("join")) line("join", e.getPlayer(), "joined" + (e.getPlayer().getAddress() != null ? "" : ""), e.getPlayer().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) { opened.remove(e.getPlayer().getUniqueId()); if (want("join")) line("join", e.getPlayer(), "left", e.getPlayer().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncPlayerChatEvent e) { if (want("chat")) line("chat", e.getPlayer(), e.getMessage(), null); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onCommand(PlayerCommandPreprocessEvent e) {
        if (!want("cmd")) return;
        String m = e.getMessage(), first = m.split(" ")[0].toLowerCase(Locale.ROOT);
        if (first.matches("/(login|l|register|reg|changepassword|changepass|cp|unregister|premium|2fa|totp|email)")) m = first + " ***";   // never log passwords
        line("cmd", e.getPlayer(), m, e.getPlayer().getLocation());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDrop(PlayerDropItemEvent e) {
        if (!want("drop")) return; ItemStack it = e.getItemDrop().getItemStack();
        line("drop", e.getPlayer(), "dropped " + it.getAmount() + " " + name(it), e.getPlayer().getLocation());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPickup(EntityPickupItemEvent e) {
        if (!want("pickup") || !(e.getEntity() instanceof Player)) return; Item i = e.getItem();
        add("pickup", (Player) e.getEntity(), name(i.getItemStack()), i.getItemStack().getAmount(), i.getLocation());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) { if (want("break")) add("break", e.getPlayer(), nice(e.getBlock().getType()), 1, e.getBlock().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        if (!want("place")) return; Material m = e.getBlock().getType();
        if (m == Material.TNT || m.name().endsWith("LAVA") || m == Material.FIRE) line("place", e.getPlayer(), "placed " + nice(m), e.getBlock().getLocation());   // risky blocks one by one
        else add("place", e.getPlayer(), nice(m), 1, e.getBlock().getLocation());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBucket(PlayerBucketEmptyEvent e) { if (want("bucket")) line("bucket", e.getPlayer(), "emptied a " + nice(e.getBucket()), e.getBlockClicked().getRelative(e.getBlockFace()).getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onFill(PlayerBucketFillEvent e) { if (want("bucket")) line("bucket", e.getPlayer(), "filled a bucket (" + nice(e.getBlockClicked().getType()) + ")", e.getBlockClicked().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onIgnite(BlockIgniteEvent e) { if (want("fire") && e.getPlayer() != null) line("fire", e.getPlayer(), "lit a fire (" + e.getCause().name().toLowerCase(Locale.ROOT).replace('_', ' ') + ")", e.getBlock().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onSign(SignChangeEvent e) {
        if (!want("sign")) return; StringBuilder b = new StringBuilder();
        for (String l : e.getLines()) if (l != null && !l.isEmpty()) { if (b.length() > 0) b.append(" | "); b.append(ChatColor.stripColor(l)); }
        if (b.length() > 0) line("sign", e.getPlayer(), "wrote a sign: " + b, e.getBlock().getLocation());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGamemode(PlayerGameModeChangeEvent e) { if (want("gamemode")) line("gamemode", e.getPlayer(), "game mode " + e.getNewGameMode().name().toLowerCase(Locale.ROOT), e.getPlayer().getLocation()); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent e) {
        if (!want("death")) return; String m = e.getDeathMessage();
        line("death", e.getEntity(), m == null ? "died" : ChatColor.stripColor(m).replaceFirst("^" + java.util.regex.Pattern.quote(e.getEntity().getName()) + " ", "") + " (lost " + e.getDrops().size() + " stacks)", e.getEntity().getLocation());
    }

    // ------------------------------------------------------------------ containers: what was taken and put (compared when the container closes)
    private static Map<String, Integer> count(Inventory inv) {
        Map<String, Integer> m = new HashMap<>();
        for (ItemStack it : inv.getContents()) if (it != null && it.getType() != Material.AIR) m.merge(name(it), it.getAmount(), Integer::sum);
        return m;
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onOpen(InventoryOpenEvent e) {
        if (!want("container") || !(e.getPlayer() instanceof Player) || !CONTAINERS.contains(e.getInventory().getType())) return;
        opened.put(e.getPlayer().getUniqueId(), count(e.getInventory()));
    }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onClose(InventoryCloseEvent e) {
        if (!(e.getPlayer() instanceof Player)) return;
        Map<String, Integer> before = opened.remove(e.getPlayer().getUniqueId()); if (before == null) return;
        Map<String, Integer> after = count(e.getInventory());
        List<String> took = new ArrayList<>(), put = new ArrayList<>();
        Set<String> all = new TreeSet<>(before.keySet()); all.addAll(after.keySet());
        for (String k : all) { int d = after.getOrDefault(k, 0) - before.getOrDefault(k, 0); if (d < 0) took.add(-d + " " + k); else if (d > 0) put.add(d + " " + k); }
        if (took.isEmpty() && put.isEmpty()) return;
        String what = e.getInventory().getType().name().toLowerCase(Locale.ROOT).replace('_', ' ');
        line("container", (Player) e.getPlayer(), (took.isEmpty() ? "" : "took " + String.join(", ", took)) + (took.isEmpty() || put.isEmpty() ? "" : "; ") + (put.isEmpty() ? "" : "put " + String.join(", ", put)) + " (" + what + ")", e.getInventory().getLocation());
    }
    private static String name(ItemStack it) {
        if (it.getItemMeta() != null && it.getItemMeta().hasDisplayName()) return ChatColor.stripColor(it.getItemMeta().getDisplayName()) + " (" + nice(it.getType()) + ")";
        return nice(it.getType()) + (it.getEnchantments().isEmpty() ? "" : " (enchanted)");
    }
    @SuppressWarnings("unused") private static String blockName(Block b) { return nice(b.getType()); }
}
