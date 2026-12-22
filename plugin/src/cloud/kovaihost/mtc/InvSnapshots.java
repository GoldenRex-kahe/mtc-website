package cloud.kovaihost.mtc;

import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Inventory snapshots, so an admin can give a player their things back after a death caused by lag, a bug or an admin mistake.
 * Saved on death (before the items drop), on leaving, and every few minutes while playing (only when something changed).
 * Kept in plugins/MTCServerControl/inventories/<uuid>/. Restored from the website (Admin > MC Server > Player inventories)
 * or with /mtcserver inv <player> [restore <n>]. A player who is offline gets it back when they join.
 */
final class InvSnapshots implements Listener {
    private static final DateTimeFormatter WHEN = DateTimeFormatter.ofPattern("d MMM, hh:mm a", Locale.ENGLISH).withZone(ZoneId.of("Asia/Kolkata"));
    private final MTCServerControl plugin;
    private final File dir;
    private final Map<UUID, Integer> lastHash = new HashMap<>();

    InvSnapshots(MTCServerControl plugin) { this.plugin = plugin; this.dir = new File(plugin.getDataFolder(), "inventories"); }

    /** delete every saved snapshot (website: CLEAR PLAYER DATA). Returns the player folders removed. */
    int clearAll() throws java.io.IOException {
        java.io.File[] ps = dir.listFiles(); int n = ps == null ? 0 : ps.length;
        DriveBackup.deleteTree(dir.toPath()); lastHash.clear(); return n;
    }
    private boolean on() { return plugin.getConfig().getBoolean("inventory.enabled", true); }
    private int keep() { return Math.max(5, plugin.getConfig().getInt("inventory.keep-per-player", 30)); }

    // ------------------------------------------------------------------ saving
    @EventHandler(priority = EventPriority.LOWEST)
    public void onDeath(PlayerDeathEvent e) { if (on()) save(e.getEntity(), "death", e.getDeathMessage(), deathInfo(e)); }

    /** for the website's death log: what killed them, with what, where */
    /** server health at the moment of a death, so staff can tell a lag death: TPS (1/5/15 min), MSPT, the player's ping, memory, chunks */
    static void lagInfo(JsonObject o, Player p) {
        try { double[] t = (double[]) Bukkit.class.getMethod("getTPS").invoke(null);   // Paper
            if (t != null && t.length >= 3) { o.addProperty("tps1", Math.min(20, Math.round(t[0] * 10) / 10.0)); o.addProperty("tps5", Math.min(20, Math.round(t[1] * 10) / 10.0)); o.addProperty("tps15", Math.min(20, Math.round(t[2] * 10) / 10.0)); }
        } catch (Throwable ignored) {}
        try { double ms = (double) Bukkit.class.getMethod("getAverageTickTime").invoke(null); o.addProperty("mspt", Math.round(ms * 10) / 10.0); } catch (Throwable ignored) {}   // Paper
        try { o.addProperty("ping", p.getPing()); } catch (Throwable ignored) {}
        Runtime r = Runtime.getRuntime(); long used = (r.totalMemory() - r.freeMemory()) >> 20;
        o.addProperty("memUsed", used); o.addProperty("memMax", r.maxMemory() >> 20);
        try { int ch = 0; for (org.bukkit.World w : Bukkit.getWorlds()) ch += w.getLoadedChunks().length; o.addProperty("chunks", ch); } catch (Throwable ignored) {}
    }
    private static JsonObject deathInfo(PlayerDeathEvent e) {
        JsonObject o = new JsonObject(); Player p = e.getEntity();
        try {
            org.bukkit.event.entity.EntityDamageEvent last = p.getLastDamageCause();
            if (last != null) o.addProperty("cause", last.getCause().name());
            org.bukkit.entity.Entity killer = p.getKiller();
            if (killer == null && last instanceof org.bukkit.event.entity.EntityDamageByEntityEvent) {
                killer = ((org.bukkit.event.entity.EntityDamageByEntityEvent) last).getDamager();
                if (killer instanceof org.bukkit.entity.Projectile && ((org.bukkit.entity.Projectile) killer).getShooter() instanceof org.bukkit.entity.Entity)
                    killer = (org.bukkit.entity.Entity) ((org.bukkit.entity.Projectile) killer).getShooter();
            }
            if (killer != null) {
                o.addProperty("killer", ChatColor.stripColor(killer.getName())); o.addProperty("killerType", killer.getType().name());
                if (killer instanceof org.bukkit.entity.LivingEntity && ((org.bukkit.entity.LivingEntity) killer).getEquipment() != null) {
                    ItemStack w = ((org.bukkit.entity.LivingEntity) killer).getEquipment().getItemInMainHand();
                    if (w != null && w.getType() != Material.AIR) o.addProperty("weapon", w.getItemMeta() != null && w.getItemMeta().hasDisplayName() ? ChatColor.stripColor(w.getItemMeta().getDisplayName()) : nice(w.getType()));
                }
            }
            Location l = p.getLocation();
            if (l.getWorld() != null) { o.addProperty("dim", l.getWorld().getEnvironment().name()); try { o.addProperty("biome", l.getBlock().getBiome().toString()); } catch (Throwable ignored) {} }
            o.addProperty("keepInv", e.getKeepInventory()); o.addProperty("drops", e.getDrops().size()); o.addProperty("droppedXp", e.getDroppedExp());
            o.addProperty("online", Bukkit.getOnlinePlayers().size());
            lagInfo(o, p);
        } catch (Throwable ignored) { /* details are extra: never break the snapshot */ }
        return o;
    }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) { if (on()) save(e.getPlayer(), "quit", null); lastHash.remove(e.getPlayer().getUniqueId()); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) {
        Player p = e.getPlayer(); File pending = new File(new File(dir, p.getUniqueId().toString()), "pending.yml");
        if (!pending.exists()) return;
        Bukkit.getScheduler().runTaskLater(plugin, () -> {   // a moment after joining, so other plugins are done with the player
            if (!p.isOnline()) return;
            try { YamlConfiguration y = YamlConfiguration.loadConfiguration(pending); save(p, "before-restore", null); put(p, y); pending.delete();
                p.sendMessage(MTCServerControl.P + ChatColor.GREEN + "Your inventory from " + ChatColor.WHITE + y.getString("when", "before") + ChatColor.GREEN + " was given back by the MTC staff.");
                plugin.getLogger().info("Gave " + p.getName() + " their saved inventory (" + y.getString("when", "") + ").");
            } catch (Exception ex) { plugin.getLogger().warning("Could not restore the inventory of " + p.getName() + ": " + ex.getMessage()); }
        }, 40L);
    }
    /** every few minutes: a snapshot of each online player whose inventory changed */
    void autoSave() {
        if (!on()) return;
        for (Player p : Bukkit.getOnlinePlayers()) {
            int h = Arrays.hashCode(p.getInventory().getContents()) * 31 + p.getLevel();
            Integer old = lastHash.put(p.getUniqueId(), h);
            if (old != null && old == h) continue;
            if (isEmpty(p.getInventory().getContents())) continue;
            save(p, "auto", null);
        }
    }

    void save(Player p, String reason, String deathMsg) { save(p, reason, deathMsg, null); }
    void save(Player p, String reason, String deathMsg, JsonObject extra) {
        try {
            ItemStack[] items = p.getInventory().getContents();
            long at = System.currentTimeMillis();
            String id = at + "-" + reason;
            File pd = new File(dir, p.getUniqueId().toString()); pd.mkdirs();
            YamlConfiguration y = new YamlConfiguration();
            y.set("name", p.getName()); y.set("uuid", p.getUniqueId().toString()); y.set("reason", reason); y.set("at", at); y.set("when", WHEN.format(Instant.ofEpochMilli(at)));
            y.set("contents", Arrays.asList(items)); y.set("level", p.getLevel()); y.set("exp", (double) p.getExp());
            Location l = p.getLocation(); String loc = l.getWorld() == null ? "" : l.getWorld().getName() + " " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ();
            y.set("location", loc); if (deathMsg != null) y.set("death", ChatColor.stripColor(deathMsg));
            y.save(new File(pd, id + ".yml"));
            prune(pd);
            JsonObject e = new JsonObject(); e.addProperty("t", "inv"); e.addProperty("uuid", p.getUniqueId().toString()); e.addProperty("p", p.getName());
            e.addProperty("id", id); e.addProperty("reason", reason); e.addProperty("at", at); e.addProperty("items", count(items)); e.addProperty("summary", summary(items));
            e.addProperty("loc", loc); e.addProperty("xp", p.getLevel()); if (deathMsg != null) e.addProperty("msg", ChatColor.stripColor(deathMsg));
            if (extra != null) for (Map.Entry<String, com.google.gson.JsonElement> x : extra.entrySet()) e.add(x.getKey(), x.getValue());
            if ("death".equals(reason)) e.add("detail", detail(p));   // the full list for the death log
            plugin.bridge.send(e);
        } catch (Exception ex) { plugin.getLogger().warning("Could not save the inventory of " + p.getName() + ": " + ex.getMessage()); }
    }
    private void prune(File pd) {
        File[] fs = pd.listFiles((d, n) -> n.endsWith(".yml") && !n.equals("pending.yml"));
        if (fs == null || fs.length <= keep()) return;
        Arrays.sort(fs, Comparator.comparing(File::getName).reversed());   // newest first (the name starts with the time)
        for (int i = keep(); i < fs.length; i++) fs[i].delete();
    }

    // ------------------------------------------------------------------ restoring
    private void put(Player p, YamlConfiguration y) {
        List<?> list = y.getList("contents", Collections.emptyList());
        ItemStack[] items = new ItemStack[p.getInventory().getContents().length];
        for (int i = 0; i < items.length && i < list.size(); i++) items[i] = list.get(i) instanceof ItemStack ? (ItemStack) list.get(i) : null;
        p.getInventory().setContents(items);
        p.setLevel(y.getInt("level", p.getLevel())); p.setExp((float) Math.max(0, Math.min(0.999, y.getDouble("exp", p.getExp()))));
        p.updateInventory();
    }
    /** from the website (main thread); returns the answer for the website */
    String restore(String uuid, String id) throws Exception {
        if (!uuid.matches("[0-9a-fA-F-]{32,36}") || !id.matches("\\d{10,16}-[a-z-]{2,20}")) throw new Exception("bad snapshot");
        File pd = new File(dir, uuid.toLowerCase(Locale.ROOT)), f = new File(pd, id + ".yml");
        if (!f.exists()) throw new Exception("that snapshot is not on the server any more");
        YamlConfiguration y = YamlConfiguration.loadConfiguration(f);
        Player p = Bukkit.getPlayer(UUID.fromString(uuid));
        if (p != null && p.isOnline()) {
            save(p, "before-restore", null); put(p, y);
            p.sendMessage(MTCServerControl.P + ChatColor.GREEN + "Your inventory from " + ChatColor.WHITE + y.getString("when", "before") + ChatColor.GREEN + " was given back by the MTC staff.");
            return "Given back now (" + y.getString("name", "") + " is online). What they had a moment ago is saved as \"before restore\".";
        }
        Files.copy(f.toPath(), new File(pd, "pending.yml").toPath(), StandardCopyOption.REPLACE_EXISTING);
        return y.getString("name", "The player") + " is offline: they get it back when they join.";
    }

    // ------------------------------------------------------------------ /mtcserver inv <player> [restore <n>]
    void command(CommandSender s, String[] a) {
        if (a.length < 2) { s.sendMessage(MTCServerControl.P + ChatColor.GRAY + "/mtcserver inv <player> [restore <number>]"); return; }
        @SuppressWarnings("deprecation") org.bukkit.OfflinePlayer op = Bukkit.getOfflinePlayer(a[1]);
        File pd = new File(dir, op.getUniqueId().toString());
        File[] fs = pd.listFiles((d, n) -> n.endsWith(".yml") && !n.equals("pending.yml"));
        if (fs == null || fs.length == 0) { s.sendMessage(MTCServerControl.P + ChatColor.RED + "No saved inventories for " + a[1] + "."); return; }
        Arrays.sort(fs, Comparator.comparing(File::getName).reversed());
        if (a.length >= 4 && a[2].equalsIgnoreCase("restore")) {
            int n; try { n = Integer.parseInt(a[3]); } catch (Exception e) { n = -1; }
            if (n < 1 || n > fs.length) { s.sendMessage(MTCServerControl.P + ChatColor.RED + "Pick a number from the list."); return; }
            try { s.sendMessage(MTCServerControl.P + ChatColor.GREEN + restore(op.getUniqueId().toString(), fs[n - 1].getName().replace(".yml", ""))); }
            catch (Exception e) { s.sendMessage(MTCServerControl.P + ChatColor.RED + e.getMessage()); }
            return;
        }
        s.sendMessage(MTCServerControl.P + ChatColor.WHITE + "Saved inventories of " + ChatColor.YELLOW + a[1] + ChatColor.GRAY + " (newest first):");
        for (int i = 0; i < Math.min(10, fs.length); i++) {
            YamlConfiguration y = YamlConfiguration.loadConfiguration(fs[i]); List<?> l = y.getList("contents", Collections.emptyList());
            ItemStack[] it = l.stream().map(o -> o instanceof ItemStack ? (ItemStack) o : null).toArray(ItemStack[]::new);
            String r = y.getString("reason", ""); String tag = r.equals("death") ? ChatColor.RED + "death" : r.equals("quit") ? ChatColor.GOLD + "left" : r.equals("before-restore") ? ChatColor.AQUA + "before restore" : ChatColor.GRAY + "auto";
            s.sendMessage(ChatColor.YELLOW + " " + (i + 1) + ". " + ChatColor.WHITE + y.getString("when", "") + " " + tag + ChatColor.GRAY + " · " + count(it) + " items · " + summary(it));
        }
        s.sendMessage(ChatColor.GRAY + " Give one back: " + ChatColor.WHITE + "/mtcserver inv " + a[1] + " restore <number>");
    }

    // ------------------------------------------------------------------ helpers
    private static boolean isEmpty(ItemStack[] items) { for (ItemStack i : items) if (i != null && i.getType() != Material.AIR) return false; return true; }
    private static int count(ItemStack[] items) { int n = 0; for (ItemStack i : items) if (i != null && i.getType() != Material.AIR) n += i.getAmount(); return n; }
    /** "Diamond Sword, 32 Diamond, Elytra, ..." (the most valuable-looking first) */
    // ------------------------------------------------------------------ the full inventory, item by item (for deaths)
    private static final String[] ROMAN = { "", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X" };
    static String describe(ItemStack it) {
        StringBuilder b = new StringBuilder(nice(it.getType()));
        org.bukkit.inventory.meta.ItemMeta m = it.getItemMeta();
        if (m != null && m.hasDisplayName()) b.append(" \u201C").append(ChatColor.stripColor(m.getDisplayName())).append("\u201D");
        Map<org.bukkit.enchantments.Enchantment, Integer> en = new LinkedHashMap<>(it.getEnchantments());
        if (m instanceof org.bukkit.inventory.meta.EnchantmentStorageMeta) en.putAll(((org.bukkit.inventory.meta.EnchantmentStorageMeta) m).getStoredEnchants());
        if (!en.isEmpty()) { List<String> l = new ArrayList<>(); for (Map.Entry<org.bukkit.enchantments.Enchantment, Integer> x : en.entrySet()) { String n = x.getKey().getKey().getKey(); l.add(niceWords(n) + (x.getKey().getMaxLevel() > 1 || x.getValue() > 1 ? " " + (x.getValue() <= 10 ? ROMAN[x.getValue()] : String.valueOf(x.getValue())) : "")); } b.append(" [").append(String.join(", ", l)).append("]"); }
        int max = it.getType().getMaxDurability();
        if (max > 0 && m instanceof org.bukkit.inventory.meta.Damageable) b.append(" (").append(Math.max(0, 100 - ((org.bukkit.inventory.meta.Damageable) m).getDamage() * 100 / max)).append("%)");
        if (m instanceof org.bukkit.inventory.meta.BlockStateMeta && ((org.bukkit.inventory.meta.BlockStateMeta) m).getBlockState() instanceof org.bukkit.block.ShulkerBox) {
            ItemStack[] in = ((org.bukkit.block.ShulkerBox) ((org.bukkit.inventory.meta.BlockStateMeta) m).getBlockState()).getInventory().getContents();
            int n = count(in); b.append(n == 0 ? " {empty}" : " {" + n + " items: " + summary(in) + "}");
        }
        return b.toString();
    }
    private static String niceWords(String s) { StringBuilder b = new StringBuilder(); for (String w : s.split("_")) { if (w.isEmpty()) continue; if (b.length() > 0) b.append(' '); b.append(Character.toUpperCase(w.charAt(0))).append(w.substring(1)); } return b.toString(); }
    static com.google.gson.JsonObject detail(Player p) {
        org.bukkit.inventory.PlayerInventory inv = p.getInventory();
        com.google.gson.JsonObject o = new com.google.gson.JsonObject();
        com.google.gson.JsonArray armor = new com.google.gson.JsonArray(); ItemStack[] ar = inv.getArmorContents();
        for (int i = ar.length - 1; i >= 0; i--) if (ar[i] != null && ar[i].getType() != Material.AIR) armor.add(describe(ar[i]));   // helmet first
        o.add("armor", armor);
        ItemStack main = inv.getItemInMainHand(), off = inv.getItemInOffHand();
        o.addProperty("main", main == null || main.getType() == Material.AIR ? "" : (main.getAmount() > 1 ? main.getAmount() + " " : "") + describe(main));
        o.addProperty("off", off == null || off.getType() == Material.AIR ? "" : (off.getAmount() > 1 ? off.getAmount() + " " : "") + describe(off));
        Map<String, Integer> g = new LinkedHashMap<>(); Map<String, Integer> rk = new HashMap<>();
        for (ItemStack it : inv.getStorageContents()) if (it != null && it.getType() != Material.AIR) { String d = describe(it); g.merge(d, it.getAmount(), Integer::sum); rk.putIfAbsent(d, rank(nice(it.getType())) * 10 + (it.getEnchantments().isEmpty() ? 0 : 5)); }
        List<String> keys = new ArrayList<>(g.keySet()); keys.sort((a, b) -> Integer.compare(rk.get(b), rk.get(a)));
        com.google.gson.JsonArray items = new com.google.gson.JsonArray(); for (String k : keys) items.add((g.get(k) > 1 ? g.get(k) + " " : "") + k);
        o.add("items", items);
        o.addProperty("level", p.getLevel());
        return o;
    }
    static String summary(ItemStack[] items) {
        Map<String, Integer> m = new LinkedHashMap<>();
        for (ItemStack i : items) if (i != null && i.getType() != Material.AIR) m.merge(nice(i.getType()), i.getAmount(), Integer::sum);
        List<Map.Entry<String, Integer>> l = new ArrayList<>(m.entrySet());
        l.sort((x, y) -> Integer.compare(rank(y.getKey()), rank(x.getKey())));
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, Integer> e : l) { if (sb.length() > 200) { sb.append(", ..."); break; } if (sb.length() > 0) sb.append(", "); sb.append(e.getValue() > 1 ? e.getValue() + " " : "").append(e.getKey()); }
        return sb.toString();
    }
    private static int rank(String n) { String s = n.toLowerCase(Locale.ROOT); return s.contains("netherite") ? 6 : s.contains("elytra") || s.contains("totem") ? 5 : s.contains("diamond") ? 4 : s.contains("shulker") ? 4 : s.contains("enchanted") || s.contains("golden apple") ? 3 : s.contains("iron") || s.contains("gold") ? 2 : 0; }
    private static String nice(Material m) { String[] w = m.name().toLowerCase(Locale.ROOT).split("_"); StringBuilder b = new StringBuilder(); for (String x : w) { if (b.length() > 0) b.append(' '); b.append(Character.toUpperCase(x.charAt(0))).append(x.substring(1)); } return b.toString(); }
}
