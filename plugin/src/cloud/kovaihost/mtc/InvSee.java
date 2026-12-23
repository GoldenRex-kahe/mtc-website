package cloud.kovaihost.mtc;

import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * /invsee, /endersee and /armorsee: admins look into a player's inventory, ender chest or armour: live when they are
 * online, from their saved file (OfflineInv) when they are offline.
 * Looking only, unless "edit" is added (inventory and ender chest). Main thread only.
 * (InventoryView is a class in old servers and an interface in new ones, so nothing here calls it.)
 */
final class InvSee implements Listener {
    private static final class Look {
        final UUID target; final boolean edit; final Inventory armor; final OfflineInv off; final Inventory view;   // off + view: an offline player
        Look(UUID target, boolean edit, Inventory armor, OfflineInv off, Inventory view) { this.target = target; this.edit = edit; this.armor = armor; this.off = off; this.view = view; }
    }
    private final Map<UUID, Look> looking = new HashMap<>();   // the admin -> what they have open
    private final Map<UUID, Long> joining = new java.util.concurrent.ConcurrentHashMap<>();   // logging in right now: their file must be left alone
    private final Map<String, UUID> known = new java.util.concurrent.ConcurrentHashMap<>();   // lower case name -> id of everyone who ever joined
    private final java.util.Set<String> names = new java.util.concurrent.ConcurrentSkipListSet<>(String.CASE_INSENSITIVE_ORDER);
    private final MTCServerControl plugin;
    InvSee(MTCServerControl plugin) { this.plugin = plugin; }

    private void know(String n, UUID id) { if (n != null && !n.isEmpty()) { known.put(n.toLowerCase(Locale.ROOT), id); names.add(n); } }
    /** read the names of everyone who ever joined (off the main thread: it opens every player file) */
    void start() {
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
            try { for (org.bukkit.OfflinePlayer o : Bukkit.getOfflinePlayers()) { String n = o.getName(); if (n != null && !known.containsKey(n.toLowerCase(Locale.ROOT))) know(n, o.getUniqueId()); } }
            catch (Throwable t) { plugin.getLogger().warning("Could not read the names of offline players: " + t); }
        });
    }
    java.util.Collection<String> names() { return names; }

    void open(CommandSender s, String cmd, String[] args) {
        if (!(s instanceof Player)) { s.sendMessage("Players only."); return; }
        Player admin = (Player) s;
        boolean armor = cmd.equals("armorsee"), ender = cmd.equals("endersee");
        boolean edit = !armor && args.length > 1 && args[args.length - 1].equalsIgnoreCase("edit");
        String name = String.join(" ", edit ? Arrays.copyOf(args, args.length - 1) : args).trim();   // Bedrock names can have spaces
        if (name.isEmpty()) { s.sendMessage(MTCServerControl.P + ChatColor.GRAY + "Use /" + cmd + " <player>" + (armor ? "" : " [edit]")); return; }
        Player t = Bukkit.getPlayerExact(name);
        if (t == null) { offline(admin, name, armor, ender, edit); return; }
        if (t == admin && !ender) { s.sendMessage(MTCServerControl.P + ChatColor.GRAY + "That is you. Press E."); return; }
        Inventory a = null;
        if (armor) { a = Bukkit.createInventory(null, 9, "Armour: " + t.getName()); fill(a, worn(t)); admin.openInventory(a); }
        else admin.openInventory(ender ? t.getEnderChest() : t.getInventory());
        looking.put(admin.getUniqueId(), new Look(t.getUniqueId(), edit, a, null, null));   // after opening: opening closes the one before
        s.sendMessage(MTCServerControl.P + ChatColor.WHITE + t.getName() + ChatColor.GRAY + (ender ? "'s ender chest" : armor ? "'s armour and hands" : "'s inventory")
                + (edit ? ChatColor.RED + " (you can change it)" : ChatColor.GRAY + " (looking only)"));
    }

    private void offline(Player admin, String name, boolean armor, boolean ender, boolean edit) {
        String P = MTCServerControl.P; UUID id = known.get(name.toLowerCase(Locale.ROOT));
        if (id == null) { admin.sendMessage(P + ChatColor.RED + "No player called " + name + " has joined this server."); return; }
        if (!OfflineInv.supported()) { admin.sendMessage(P + ChatColor.RED + name + " is offline, and looking at offline players needs a Paper server."); return; }
        Long j = joining.get(id); if (j != null && System.currentTimeMillis() - j < 30_000) { admin.sendMessage(P + ChatColor.YELLOW + name + " is joining right now. Try again in a moment."); return; }
        if (edit) for (Look l : looking.values()) if (l.off != null && l.edit && l.target.equals(id)) { admin.sendMessage(P + ChatColor.RED + "Someone is already changing the items of " + name + "."); return; }
        try {
            OfflineInv o = OfflineInv.load(id, name);
            if (o == null) { admin.sendMessage(P + ChatColor.RED + "There is no saved file for " + name + " on this server."); return; }
            Inventory v;
            if (armor) { v = Bukkit.createInventory(null, 9, "Armour: " + name + " (offline)"); fill(v, o.worn()); } else v = o.open(ender);
            if (edit && o.unreadable) { edit = false; admin.sendMessage(P + ChatColor.YELLOW + "One item could not be read, so you can only look."); }
            if (edit && !o.sameVersion()) { edit = false; admin.sendMessage(P + ChatColor.YELLOW + name + " last played on another Minecraft version, so you can only look until they join again."); }
            admin.openInventory(v);
            looking.put(admin.getUniqueId(), new Look(id, edit, null, o, v));
            admin.sendMessage(P + ChatColor.WHITE + name + ChatColor.GRAY + " is offline: " + (ender ? "ender chest" : armor ? "armour and hands" : "inventory") + " from when they left"
                    + (edit ? ChatColor.RED + " (you can change it; saved when you close it)" : ChatColor.GRAY + " (looking only)"));
        } catch (Exception ex) { plugin.getLogger().warning("Could not read the saved file of " + name + ": " + ex); admin.sendMessage(P + ChatColor.RED + "Could not read the saved file of " + name + ". See the console."); }
    }
    /** the view was closed: an offline player's changes are written to their file */
    private void finish(UUID adminId) {
        Look l = looking.remove(adminId); if (l == null || l.off == null || !l.edit) return;
        Player admin = Bukkit.getPlayer(adminId); String msg;
        try {
            if (Bukkit.getPlayer(l.target) != null) throw new java.io.IOException("they joined meanwhile");
            int n = l.off.save(l.view, new java.io.File(plugin.getDataFolder(), "invsee-backup"));
            if (n == 0) return;
            msg = ChatColor.GREEN + "Saved " + n + " changed slot" + (n == 1 ? "" : "s") + " for " + l.off.name + ".";
            plugin.getLogger().info((admin == null ? adminId.toString() : admin.getName()) + " changed " + n + " slot(s) of " + l.off.name + " (offline).");
        } catch (Exception ex) {
            msg = ChatColor.RED + "NOT saved for " + l.off.name + ": " + ex.getMessage() + ". Their items are as they were before.";
            plugin.getLogger().warning("Offline items of " + l.off.name + " were not saved: " + ex);
        }
        if (admin != null) admin.sendMessage(MTCServerControl.P + msg);
    }
    private void closeAll(UUID target, String why) {
        for (Map.Entry<UUID, Look> x : new ArrayList<>(looking.entrySet())) {
            if (target != null && !x.getValue().target.equals(target)) continue;
            Player admin = Bukkit.getPlayer(x.getKey()); finish(x.getKey());
            if (admin != null) { admin.closeInventory(); if (why != null) admin.sendMessage(MTCServerControl.P + ChatColor.GRAY + why); }
        }
    }
    /** the server stops: plugins get no close events any more */
    void stop() { closeAll(null, null); }
    /** they are logging in: save and close first, because the server reads their file right after this */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onPreLogin(org.bukkit.event.player.AsyncPlayerPreLoginEvent e) {
        if (e.getLoginResult() != org.bukkit.event.player.AsyncPlayerPreLoginEvent.Result.ALLOWED) return;
        UUID id = e.getUniqueId(); joining.put(id, System.currentTimeMillis());
        try { Bukkit.getScheduler().callSyncMethod(plugin, () -> { closeAll(id, e.getName() + " is joining, so the view was closed."); return null; }).get(10, java.util.concurrent.TimeUnit.SECONDS); }
        catch (Exception ex) { plugin.getLogger().warning("Could not close the item view of " + e.getName() + " in time: " + ex); }
    }
    @EventHandler
    public void onJoin(org.bukkit.event.player.PlayerJoinEvent e) { joining.remove(e.getPlayer().getUniqueId()); know(e.getPlayer().getName(), e.getPlayer().getUniqueId()); }

    private static ItemStack[] worn(Player t) { PlayerInventory i = t.getInventory(); return new ItemStack[]{ i.getHelmet(), i.getChestplate(), i.getLeggings(), i.getBoots(), i.getItemInMainHand(), i.getItemInOffHand() }; }
    /** helmet, chestplate, leggings, boots, a gap, main hand, off hand */
    private static void fill(Inventory a, ItemStack[] w) {
        ItemStack[] want = { w[0], w[1], w[2], w[3], null, w[4], w[5], null, null };
        String[] what = { "No helmet", "No chestplate", "No leggings", "No boots", null, "Main hand is empty", "Off hand is empty", null, null };
        for (int n = 0; n < 9; n++) {
            ItemStack x = want[n];
            if (x == null || x.getType() == Material.AIR) x = what[n] == null ? null : empty(what[n]); else x = x.clone();
            ItemStack now = a.getItem(n);
            if (x == null ? now != null : !x.equals(now)) a.setItem(n, x);
        }
    }
    private static ItemStack empty(String text) { return sign(Material.GRAY_STAINED_GLASS_PANE, text); }
    static ItemStack sign(Material mat, String text) {
        ItemStack x = new ItemStack(mat); ItemMeta m = x.getItemMeta();
        if (m != null) { m.setDisplayName(ChatColor.GRAY + text); x.setItemMeta(m); }
        return x;
    }
    /** every second: the armour view shows what they wear now (the other two are live by themselves) */
    void tick() {
        for (Look l : looking.values()) if (l.armor != null) { Player t = Bukkit.getPlayer(l.target); if (t != null) fill(l.armor, worn(t)); }
    }

    private boolean locked(UUID admin) { Look l = looking.get(admin); return l != null && !l.edit; }
    @EventHandler(priority = EventPriority.LOWEST)
    public void onClick(InventoryClickEvent e) { if (locked(e.getWhoClicked().getUniqueId())) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.LOWEST)
    public void onDrag(InventoryDragEvent e) { if (locked(e.getWhoClicked().getUniqueId())) e.setCancelled(true); }
    @EventHandler
    public void onClose(InventoryCloseEvent e) { finish(e.getPlayer().getUniqueId()); }
    /** the player leaves: close it, so nothing is put into or taken from an inventory that is already saved */
    @EventHandler(priority = EventPriority.LOWEST)
    public void onQuit(PlayerQuitEvent e) {
        UUID id = e.getPlayer().getUniqueId(); finish(id);
        closeAll(id, e.getPlayer().getName() + " left, so the view was closed. Use the command again to see their saved items.");
    }

    static boolean is(String cmd) { String c = cmd.toLowerCase(Locale.ROOT); return c.equals("invsee") || c.equals("endersee") || c.equals("armorsee"); }
}
