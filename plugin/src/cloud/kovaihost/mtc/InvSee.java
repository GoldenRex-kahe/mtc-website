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
 * /invsee, /endersee and /armorsee: admins look into an online player's inventory, ender chest or armour, live.
 * Looking only, unless "edit" is added (inventory and ender chest). Main thread only.
 * (InventoryView is a class in old servers and an interface in new ones, so nothing here calls it.)
 */
final class InvSee implements Listener {
    private static final class Look {
        final UUID target; final boolean edit; final Inventory armor;
        Look(UUID target, boolean edit, Inventory armor) { this.target = target; this.edit = edit; this.armor = armor; }
    }
    private final Map<UUID, Look> looking = new HashMap<>();   // the admin -> what they have open

    void open(CommandSender s, String cmd, String[] args) {
        if (!(s instanceof Player)) { s.sendMessage("Players only."); return; }
        Player admin = (Player) s;
        boolean armor = cmd.equals("armorsee"), ender = cmd.equals("endersee");
        boolean edit = !armor && args.length > 1 && args[args.length - 1].equalsIgnoreCase("edit");
        String name = String.join(" ", edit ? Arrays.copyOf(args, args.length - 1) : args).trim();   // Bedrock names can have spaces
        if (name.isEmpty()) { s.sendMessage(MTCServerControl.P + ChatColor.GRAY + "Use /" + cmd + " <player>" + (armor ? "" : " [edit]")); return; }
        Player t = Bukkit.getPlayerExact(name);
        if (t == null) { s.sendMessage(MTCServerControl.P + ChatColor.RED + name + " is not online."); return; }
        if (t == admin && !ender) { s.sendMessage(MTCServerControl.P + ChatColor.GRAY + "That is you. Press E."); return; }
        Inventory a = null;
        if (armor) { a = Bukkit.createInventory(null, 9, "Armour: " + t.getName()); fill(a, t); admin.openInventory(a); }
        else admin.openInventory(ender ? t.getEnderChest() : t.getInventory());
        looking.put(admin.getUniqueId(), new Look(t.getUniqueId(), edit, a));   // after opening: opening closes the one before
        s.sendMessage(MTCServerControl.P + ChatColor.WHITE + t.getName() + ChatColor.GRAY + (ender ? "'s ender chest" : armor ? "'s armour and hands" : "'s inventory")
                + (edit ? ChatColor.RED + " (you can change it)" : ChatColor.GRAY + " (looking only)"));
    }

    /** helmet, chestplate, leggings, boots, a gap, main hand, off hand */
    private static void fill(Inventory a, Player t) {
        PlayerInventory i = t.getInventory();
        ItemStack[] want = { i.getHelmet(), i.getChestplate(), i.getLeggings(), i.getBoots(), null, i.getItemInMainHand(), i.getItemInOffHand(), null, null };
        String[] what = { "No helmet", "No chestplate", "No leggings", "No boots", null, "Main hand is empty", "Off hand is empty", null, null };
        for (int n = 0; n < 9; n++) {
            ItemStack x = want[n];
            if (x == null || x.getType() == Material.AIR) x = what[n] == null ? null : empty(what[n]); else x = x.clone();
            ItemStack now = a.getItem(n);
            if (x == null ? now != null : !x.equals(now)) a.setItem(n, x);
        }
    }
    private static ItemStack empty(String text) {
        ItemStack x = new ItemStack(Material.GRAY_STAINED_GLASS_PANE); ItemMeta m = x.getItemMeta();
        if (m != null) { m.setDisplayName(ChatColor.GRAY + text); x.setItemMeta(m); }
        return x;
    }
    /** every second: the armour view shows what they wear now (the other two are live by themselves) */
    void tick() {
        for (Look l : looking.values()) if (l.armor != null) { Player t = Bukkit.getPlayer(l.target); if (t != null) fill(l.armor, t); }
    }

    private boolean locked(UUID admin) { Look l = looking.get(admin); return l != null && !l.edit; }
    @EventHandler(priority = EventPriority.LOWEST)
    public void onClick(InventoryClickEvent e) { if (locked(e.getWhoClicked().getUniqueId())) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.LOWEST)
    public void onDrag(InventoryDragEvent e) { if (locked(e.getWhoClicked().getUniqueId())) e.setCancelled(true); }
    @EventHandler
    public void onClose(InventoryCloseEvent e) { looking.remove(e.getPlayer().getUniqueId()); }
    /** the player leaves: close it, so nothing is put into or taken from an inventory that is already saved */
    @EventHandler(priority = EventPriority.LOWEST)
    public void onQuit(PlayerQuitEvent e) {
        UUID id = e.getPlayer().getUniqueId(); looking.remove(id);
        for (Map.Entry<UUID, Look> x : new ArrayList<>(looking.entrySet())) {
            if (!x.getValue().target.equals(id)) continue;
            Player admin = Bukkit.getPlayer(x.getKey()); if (admin == null) { looking.remove(x.getKey()); continue; }
            admin.closeInventory(); admin.sendMessage(MTCServerControl.P + ChatColor.GRAY + e.getPlayer().getName() + " left, so the view was closed.");
        }
    }

    static boolean is(String cmd) { String c = cmd.toLowerCase(Locale.ROOT); return c.equals("invsee") || c.equals("endersee") || c.equals("armorsee"); }
}
