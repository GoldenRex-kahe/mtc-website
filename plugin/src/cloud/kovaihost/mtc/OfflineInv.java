package cloud.kovaihost.mtc;

import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.UUID;

/**
 * The saved player file of someone who is offline: their inventory, ender chest and armour.
 * Items are turned into ItemStacks with Paper's own serializeAsBytes / deserializeBytes, so every item keeps all its data.
 * Saving rewrites only the slots that were changed; everything else in the file stays exactly as it was.
 */
final class OfflineInv {
    final UUID id; final String name; private final File file; private final Map<String, Object> root; private final int version; private final long stamp, size;
    private String key; private ItemStack[] before; boolean unreadable;   // unreadable: some item could not be shown, so changing is not allowed

    private OfflineInv(UUID id, String name, File file) throws IOException {
        this.id = id; this.name = name; this.file = file; stamp = file.lastModified(); size = file.length();
        root = Nbt.read(Files.readAllBytes(file.toPath())); version = Nbt.num(root.get("DataVersion"), 0);
    }
    static boolean supported() { try { ItemStack.class.getMethod("deserializeBytes", byte[].class); ItemStack.class.getMethod("serializeAsBytes"); return true; } catch (Throwable t) { return false; } }
    /** null = this player has no saved file here (never joined) */
    static OfflineInv load(UUID id, String name) throws IOException {
        File best = null;   // "playerdata" in the main world; newer Minecraft versions use "players/data"
        for (World w : Bukkit.getWorlds()) {
            File d = w.getWorldFolder();
            for (int up = 0; up < 5 && d != null; up++, d = d.getAbsoluteFile().getParentFile())
                for (String sub : new String[]{"playerdata", "players/data"}) {
                    File f = new File(new File(d, sub), id + ".dat");
                    if (f.isFile() && f.length() > 0 && (best == null || f.lastModified() > best.lastModified())) best = f;
                }
        }
        return best == null ? null : new OfflineInv(id, name, best);
    }

    @SuppressWarnings("unchecked")
    private ItemStack item(Object o) {
        if (!(o instanceof Map)) return null;
        try {
            Map<String, Object> m = new Nbt.Compound(); m.putAll((Map<String, Object>) o); m.remove("Slot"); m.put("DataVersion", version);
            return (ItemStack) ItemStack.class.getMethod("deserializeBytes", byte[].class).invoke(null, (Object) Nbt.write(m));
        } catch (Throwable t) { unreadable = true; return InvSee.sign(Material.BARRIER, "This item could not be read"); }
    }
    @SuppressWarnings("unchecked")
    private static Map<String, Object> tag(ItemStack x) throws Exception { return Nbt.read((byte[]) ItemStack.class.getMethod("serializeAsBytes").invoke(x)); }
    @SuppressWarnings("unchecked")
    private ItemStack at(String list, int slot) {
        if (root.get(list) instanceof Nbt.NList) for (Object o : (Nbt.NList) root.get(list)) if (o instanceof Map && (byte) Nbt.num(((Map<String, Object>) o).get("Slot"), -1) == (byte) slot) return item(o);
        return null;
    }

    Inventory open(boolean ender) {
        key = ender ? "EnderItems" : "Inventory"; int n = ender ? 27 : 36;
        Inventory v = Bukkit.createInventory(null, n, name + (ender ? ": ender chest" : ": inventory") + " (offline)");
        before = new ItemStack[n];
        for (int i = 0; i < n; i++) { ItemStack x = at(key, i); if (x != null && x.getType() != Material.AIR) { v.setItem(i, x); before[i] = x.clone(); } }
        return v;
    }
    /** helmet, chestplate, leggings, boots, main hand, off hand */
    @SuppressWarnings("unchecked")
    ItemStack[] worn() {
        int hand = Nbt.num(root.get("SelectedItemSlot"), 0);
        ItemStack[] w = { at("Inventory", 103), at("Inventory", 102), at("Inventory", 101), at("Inventory", 100), at("Inventory", hand), at("Inventory", -106) };
        if (root.get("equipment") instanceof Map) {   // Minecraft 1.21.5 and newer
            Map<String, Object> q = (Map<String, Object>) root.get("equipment"); String[] k = {"head", "chest", "legs", "feet", null, "offhand"};
            for (int i = 0; i < k.length; i++) if (k[i] != null && w[i] == null) w[i] = item(q.get(k[i]));
        }
        return w;
    }
    /** a file from an older Minecraft version is only updated when the player joins: new items must not be mixed into it */
    boolean sameVersion() { try { return Nbt.num(tag(new ItemStack(Material.STONE)).get("DataVersion"), -1) == version; } catch (Throwable t) { return false; } }

    /** writes the changed slots; returns how many. Throws when the file was changed by someone else meanwhile. */
    @SuppressWarnings("unchecked")
    int save(Inventory now, File backupDir) throws Exception {
        Nbt.NList old = root.get(key) instanceof Nbt.NList ? (Nbt.NList) root.get(key) : new Nbt.NList((byte) 10), out = new Nbt.NList((byte) 10);
        boolean[] changed = new boolean[before.length]; int n = 0;
        for (int i = 0; i < before.length; i++) {
            ItemStack x = now.getItem(i); if (x != null && x.getType() == Material.AIR) x = null;
            if (x == null ? before[i] != null : !x.equals(before[i])) { changed[i] = true; n++; }
        }
        if (n == 0) return 0;
        if (file.lastModified() != stamp || file.length() != size) throw new IOException("their saved file changed meanwhile");
        for (Object o : old) { int s = (byte) Nbt.num(((Map<String, Object>) o).get("Slot"), -1); if (s < 0 || s >= changed.length || !changed[s]) out.add(o); }
        for (int i = 0; i < changed.length; i++) {
            ItemStack x = now.getItem(i); if (!changed[i] || x == null || x.getType() == Material.AIR) continue;
            Map<String, Object> m = new Nbt.Compound(); m.put("Slot", (byte) i); m.putAll(tag(x)); m.remove("DataVersion"); m.put("Slot", (byte) i); out.add(m);
        }
        backupDir.mkdirs(); Files.copy(file.toPath(), new File(backupDir, id + ".dat").toPath(), StandardCopyOption.REPLACE_EXISTING);   // the file as it was before the last change
        root.put(key, out); Nbt.save(file, root);
        return n;
    }
}
