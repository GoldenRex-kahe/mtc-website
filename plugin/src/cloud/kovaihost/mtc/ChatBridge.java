package cloud.kovaihost.mtc;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Minecraft <-> Discord through the MTC website (like DiscordSRV): chat, joins, leaves, deaths and server start/stop
 * go up every second; Discord messages from the bridge channel come back in the same answer and are shown in chat.
 * Turned on and set up on the website (Admin > MC Server > Discord chat).
 */
final class ChatBridge implements Listener {
    private final MTCServerControl plugin;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final ConcurrentLinkedQueue<JsonObject> queue = new ConcurrentLinkedQueue<>();
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean enabled, toMc;
    private volatile long after = 0;           // the last Discord message shown
    private volatile boolean startSent;

    ChatBridge(MTCServerControl plugin) { this.plugin = plugin; }

    /** settings from the website's state answer */
    void apply(JsonObject j) {
        JsonElement b = j.get("bridge");
        JsonObject o = b != null && b.isJsonObject() ? b.getAsJsonObject() : new JsonObject();
        enabled = o.has("enabled") && o.get("enabled").getAsBoolean();
        toMc = o.has("toMc") && o.get("toMc").getAsBoolean();
        if (enabled && !startSent) { startSent = true; JsonObject e = ev("start", null); e.addProperty("m", Bukkit.getName() + " " + Bukkit.getBukkitVersion().replaceAll("-R.*", "")); queue.add(e); }
    }

    private static JsonObject ev(String t, Player p) {
        JsonObject e = new JsonObject(); e.addProperty("t", t);
        if (p != null) { e.addProperty("p", p.getName()); e.addProperty("uuid", p.getUniqueId().toString()); }
        return e;
    }
    /** also used for inventory snapshots, which go up even when the chat bridge is off */
    void send(JsonObject e) { queue.add(e); while (queue.size() > 500) queue.poll(); }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncPlayerChatEvent e) { if (enabled && !plugin.isVanished(e.getPlayer())) { JsonObject o = ev("chat", e.getPlayer()); o.addProperty("m", e.getMessage()); send(o); } }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) { if (enabled && !plugin.isVanished(e.getPlayer())) send(ev("join", e.getPlayer())); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) { if (enabled && !plugin.isVanished(e.getPlayer())) send(ev("leave", e.getPlayer())); }   // vanished: the leave was already sent
    /** /vanish: Discord sees the same leave (or join) as the players */
    void fakePresence(Player p, boolean joined) { if (enabled) send(ev(joined ? "join" : "leave", p)); }
    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent e) {
        if (!enabled || plugin.isVanished(e.getEntity())) return;
        JsonObject o = ev("death", e.getEntity()); String m = e.getDeathMessage(); if (m != null) o.addProperty("m", ChatColor.stripColor(m)); send(o);
    }

    /** every second, off the main thread: send what happened, show what came from Discord */
    void tick() {
        if (queue.isEmpty() && !(enabled && toMc)) return;
        if (!busy.compareAndSet(false, true)) return;
        try {
            JsonArray events = new JsonArray(); JsonObject e;
            while (events.size() < 200 && (e = queue.poll()) != null) events.add(e);
            JsonObject body = new JsonObject(); body.add("events", events); body.addProperty("after", after);
            JsonObject r = post(body, 8);
            if (r == null) { for (JsonElement x : events) queue.add(x.getAsJsonObject()); return; }   // keep them for the next try
            if (r.has("seq")) { long s = r.get("seq").getAsLong(); if (after == 0) { after = s; return; } }   // first answer: start from now
            if (!r.has("discord") || !r.get("discord").isJsonArray()) return;
            for (JsonElement m : r.getAsJsonArray("discord")) {
                JsonObject d = m.getAsJsonObject(); long s = d.get("seq").getAsLong(); if (s <= after) continue; after = s;
                String name = str(d, "name"), text = str(d, "text"); int files = d.has("files") ? d.get("files").getAsInt() : 0;
                String line = ChatColor.BLUE + "" + ChatColor.BOLD + "Discord " + ChatColor.DARK_GRAY + "» " + ChatColor.AQUA + name + ChatColor.DARK_GRAY + ": " + ChatColor.WHITE + text
                        + (files > 0 ? ChatColor.GRAY + (text.isEmpty() ? "" : " ") + "[" + files + " file" + (files == 1 ? "" : "s") + "]" : "");
                Bukkit.getScheduler().runTask(plugin, () -> { for (Player p : Bukkit.getOnlinePlayers()) p.sendMessage(line); Bukkit.getConsoleSender().sendMessage(line); });
            }
        } finally { busy.set(false); }
    }

    /** the server is stopping: say so (waits up to 3 seconds) */
    void stopping() {
        if (!enabled) return;
        JsonObject body = new JsonObject(); JsonArray events = new JsonArray(); JsonObject e;
        while ((e = queue.poll()) != null) events.add(e);
        events.add(ev("stop", null)); body.add("events", events); body.addProperty("after", 0);
        post(body, 3);
    }

    private JsonObject post(JsonObject body, int seconds) {
        String key = plugin.getConfig().getString("key", "").trim(); if (key.isEmpty()) return null;
        try {
            HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create(plugin.siteUrl() + "/api/plugin/events")).timeout(Duration.ofSeconds(seconds))
                    .header("Authorization", "Bearer " + key).header("Content-Type", "application/json").header("X-MTC", "1")
                    .POST(HttpRequest.BodyPublishers.ofString(body.toString())).build(), HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() != 200) return null;
            return JsonParser.parseString(r.body()).getAsJsonObject();
        } catch (Exception ex) { return null; }
    }
    private static String str(JsonObject o, String k) { JsonElement e = o.get(k); return e == null || e.isJsonNull() ? "" : e.getAsString().replace("§", ""); }
}
