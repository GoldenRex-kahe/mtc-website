package cloud.kovaihost.mtc;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;

import java.io.*;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.Duration;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * World backups to Google Drive, and restoring them.
 * Sign-in uses Google's "TV and limited input" flow: /mtcserver backup link shows a short code to type at google.com/device.
 * The plugin only asks for the drive.file permission, so it can see and change only the files it creates itself
 * (its "MTC Backups" folder) and nothing else in the Drive.
 * The website shows the list of backups, sets the schedule, and can ask for a backup, a delete or a restore.
 * The Drive sign-in is also kept on the website, so a brand-new server with only the website key can restore.
 */
final class DriveBackup {
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd_HH-mm").withZone(IST);
    private static final DateTimeFormatter NICE = DateTimeFormatter.ofPattern("d MMM yyyy, hh.mm a", Locale.ENGLISH).withZone(IST);
    private static final int CHUNK = 16 * 256 * 1024;   // 4 MB pieces (Google wants multiples of 256 KB)

    private final MTCServerControl plugin;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).followRedirects(HttpClient.Redirect.NEVER).build();
    private final HttpClient dl = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).followRedirects(HttpClient.Redirect.NORMAL).build();
    private final File stateFile, restoreDir;
    private final AtomicBoolean running = new AtomicBoolean();
    private JsonObject state = new JsonObject();   // refresh_token, folderId, client id/secret (from the website), last backup info
    private String access; private long accessUntil;
    private volatile JsonObject web;               // backup settings from the website (null = use config.yml)
    volatile String progress = "";

    DriveBackup(MTCServerControl plugin) {
        this.plugin = plugin;
        this.stateFile = new File(plugin.getDataFolder(), "google-drive.json");
        this.restoreDir = new File(plugin.getDataFolder(), "restore");
        try { if (stateFile.exists()) state = JsonParser.parseString(new String(Files.readAllBytes(stateFile.toPath()), StandardCharsets.UTF_8)).getAsJsonObject(); }
        catch (Exception e) { plugin.getLogger().warning("Could not read google-drive.json: " + e.getMessage()); }
    }

    // ------------------------------------------------------------------ settings (the website's, else config.yml)
    private ConfigurationSection cfg() { ConfigurationSection c = plugin.getConfig().getConfigurationSection("backup"); return c != null ? c : plugin.getConfig().createSection("backup"); }
    void applyWeb(JsonObject b) { web = b; }
    private JsonElement w(String k) { JsonObject o = web; return o != null && o.has(k) && !o.get(k).isJsonNull() ? o.get(k) : null; }
    boolean fromWebsite() { return web != null; }
    boolean enabled() { JsonElement e = w("enabled"); return e != null ? e.getAsBoolean() : cfg().getBoolean("enabled", false); }
    double everyHours() { JsonElement e = w("everyHours"); return e != null ? e.getAsDouble() : cfg().getDouble("every-hours", 6); }
    boolean afterClose() { JsonElement e = w("afterClose"); return e != null ? e.getAsBoolean() : cfg().getBoolean("after-close", true); }
    /** "server" = the whole server folder (default), "worlds" = only the worlds */
    String what() { JsonElement e = w("what"); String v = e != null ? e.getAsString() : cfg().getString("what", "server"); return "worlds".equalsIgnoreCase(v) ? "worlds" : "server"; }
    int keep() { JsonElement e = w("keep"); return Math.max(1, e != null ? e.getAsInt() : cfg().getInt("keep", 10)); }
    List<String> times() {
        JsonElement e = w("times");
        if (e == null) return cfg().getStringList("times");
        List<String> out = new ArrayList<>(); if (e.isJsonArray()) for (JsonElement t : e.getAsJsonArray()) out.add(t.getAsString()); return out;
    }
    String scheduleText() {
        List<String> t = times();
        String when = !t.isEmpty() ? "every day at " + String.join(", ", t) + " IST" : everyHours() > 0 ? "every " + fmtNum(everyHours()) + " h" : "only by hand";
        return ("worlds".equals(what()) ? "worlds only, " : "whole server, ") + when + (afterClose() ? ", and after the server closes" : "") + ", keeps " + keep() + (fromWebsite() ? " (set on the website)" : " (config.yml)");
    }

    // the Google app set on the website wins; config.yml is the fallback
    private String clientId() { String c = s(state, "clientId"); return !c.isEmpty() ? c : cfg().getString("google.client-id", "").trim(); }
    private String clientSecret() { String c = s(state, "clientSecret"); return !c.isEmpty() ? c : cfg().getString("google.client-secret", "").trim(); }

    boolean linked() { return state.has("refresh_token"); }
    boolean busy() { return running.get(); }
    long lastAt() { return state.has("lastAt") ? state.get("lastAt").getAsLong() : 0; }
    String lastInfo() {
        if (!state.has("lastAt")) return "never";
        String err = s(state, "lastError");
        return STAMP.format(java.time.Instant.ofEpochMilli(lastAt())) + (err.isEmpty() ? " OK, " + human(state.has("lastSize") ? state.get("lastSize").getAsLong() : 0) : " FAILED: " + err);
    }
    /** for the website's admin card */
    String statusQuery() {
        StringBuilder q = new StringBuilder("&bk=" + (enabled() ? (linked() ? "on" : "unlinked") : "off") + "&bklinked=" + (linked() ? 1 : 0));
        if (state.has("lastOkAt")) q.append("&bkok=").append(state.get("lastOkAt").getAsLong()).append("&bksize=").append(state.has("lastSize") ? state.get("lastSize").getAsLong() : 0);
        String err = s(state, "lastError"); if (!err.isEmpty()) q.append("&bkerr=").append(enc(err.length() > 190 ? err.substring(0, 190) : err));
        if (busy()) q.append("&bkbusy=1&bkprog=").append(enc(progress));
        if (state.has("lastName")) q.append("&bkname=").append(enc(s(state, "lastName")));
        if (state.has("offId")) q.append("&offid=").append(enc(s(state, "offId"))).append("&offok=").append(state.get("offOk").getAsBoolean() ? 1 : 0);
        try { q.append("&disk=").append(serverRoot().toFile().getUsableSpace()); } catch (Exception ignored) {}   // free disk space, for the website's low-disk alert
        return q.toString();
    }

    private synchronized void save() {
        try { plugin.getDataFolder().mkdirs(); Files.write(stateFile.toPath(), state.toString().getBytes(StandardCharsets.UTF_8)); }
        catch (Exception e) { plugin.getLogger().warning("Could not save google-drive.json: " + e.getMessage()); }
    }

    // ------------------------------------------------------------------ the Drive sign-in, shared with the website
    /** what the website keeps, so a new server can use the same Drive (null = not linked) */
    JsonObject linkInfo() {
        if (!linked()) return null;
        JsonObject o = new JsonObject();
        o.addProperty("refreshToken", s(state, "refresh_token")); o.addProperty("folderId", s(state, "folderId"));
        o.addProperty("clientId", clientId()); o.addProperty("clientSecret", clientSecret());
        return o;
    }
    /** the Drive sign-in, Google app and folder set on the website (Admin > Backups); a new server gets them this way */
    void importLink(JsonObject o) {
        if (o == null || s(o, "refreshToken").isEmpty()) return;
        if (s(o, "refreshToken").equals(s(state, "refresh_token")) && s(o, "folderId").equals(s(state, "folderId"))
                && s(o, "clientId").equals(s(state, "clientId")) && s(o, "clientSecret").equals(s(state, "clientSecret"))) return;
        boolean first = !linked();
        state.addProperty("refresh_token", s(o, "refreshToken"));
        if (!s(o, "folderId").isEmpty()) state.addProperty("folderId", s(o, "folderId")); else state.remove("folderId");
        state.addProperty("clientId", s(o, "clientId")); state.addProperty("clientSecret", s(o, "clientSecret"));
        access = null; save();
        plugin.getLogger().info(first ? "Google Drive sign-in taken from the website: this server can back up and restore the MTC backups."
                : "Google Drive settings changed on the website (sign-in or folder): using them now.");
    }

    // ------------------------------------------------------------------ sign-in (device flow)
    void link(CommandSender who) {
        String id = clientId(), secret = clientSecret();
        if (id.isEmpty() || secret.isEmpty()) { tell(who, "§cFirst put backup.google.client-id and client-secret in config.yml (see the README), then /mtcserver reload."); return; }
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
            try {
                JsonObject d = postForm("https://oauth2.googleapis.com/device/code", "client_id=" + enc(id) + "&scope=" + enc("https://www.googleapis.com/auth/drive.file"));
                if (!d.has("device_code")) { tell(who, "§cGoogle said: " + d); return; }
                String url = d.has("verification_url") ? d.get("verification_url").getAsString() : "https://www.google.com/device";
                tell(who, "§eOpen §f" + url + " §eand type the code §f§l" + d.get("user_code").getAsString() + "§e, then allow access. Waiting...");
                long until = System.currentTimeMillis() + d.get("expires_in").getAsLong() * 1000; int every = Math.max(5, d.has("interval") ? d.get("interval").getAsInt() : 5);
                while (System.currentTimeMillis() < until) {
                    Thread.sleep(every * 1000L);
                    JsonObject t = postForm("https://oauth2.googleapis.com/token", "client_id=" + enc(id) + "&client_secret=" + enc(secret) + "&device_code=" + enc(d.get("device_code").getAsString())
                            + "&grant_type=" + enc("urn:ietf:params:oauth:grant-type:device_code"));
                    if (t.has("refresh_token")) {
                        state.addProperty("refresh_token", t.get("refresh_token").getAsString()); state.remove("folderId"); save();
                        access = t.get("access_token").getAsString(); accessUntil = System.currentTimeMillis() + (t.get("expires_in").getAsLong() - 60) * 1000;
                        tell(who, "§aGoogle Drive is linked. Backups go to the folder \"" + folderName() + "\". Try /mtcserver backup now");
                        reportList();
                        return;
                    }
                    String e = t.has("error") ? t.get("error").getAsString() : "";
                    if (e.equals("slow_down")) every += 5; else if (!e.equals("authorization_pending")) { tell(who, "§cGoogle sign-in failed: " + e); return; }
                }
                tell(who, "§cThe code expired. Run /mtcserver backup link again.");
            } catch (Exception ex) { tell(who, "§cGoogle sign-in failed: " + ex.getMessage()); }
        });
    }
    void unlink(CommandSender who) {
        state.remove("refresh_token"); state.remove("folderId"); access = null; save();
        tell(who, "§eGoogle Drive is unlinked on this server. §7If a sign-in is set on the website it comes back within seconds: sign out there (Admin > Backups).");
    }

    private String token() throws Exception {
        if (access != null && System.currentTimeMillis() < accessUntil) return access;
        JsonObject t = postForm("https://oauth2.googleapis.com/token", "client_id=" + enc(clientId()) + "&client_secret=" + enc(clientSecret())
                + "&refresh_token=" + enc(s(state, "refresh_token")) + "&grant_type=refresh_token");
        if (!t.has("access_token")) throw new IOException("Google refused the saved sign-in (" + (t.has("error") ? t.get("error").getAsString() : t) + "). Run /mtcserver backup link again.");
        access = t.get("access_token").getAsString(); accessUntil = System.currentTimeMillis() + (t.get("expires_in").getAsLong() - 60) * 1000;
        return access;
    }

    // ------------------------------------------------------------------ the backup
    /** called every minute: is a timed backup due? */
    void maybeRun() {
        if (!enabled() || !linked() || busy()) return;
        long now = System.currentTimeMillis();
        List<String> times = times();
        if (!times.isEmpty()) {   // fixed times of day (IST)
            ZonedDateTime today = ZonedDateTime.now(IST);
            for (String t : times) {
                try {
                    long at = today.with(LocalTime.parse(t.trim())).withSecond(0).withNano(0).toInstant().toEpochMilli();
                    if (now >= at && now - at < 30 * 60_000L && lastAt() < at) { run(Bukkit.getConsoleSender(), "scheduled"); return; }
                } catch (Exception ignored) { /* a time that does not parse is skipped */ }
            }
            return;
        }
        double hours = everyHours();
        if (hours > 0 && now - lastAt() >= hours * 3600_000L) run(Bukkit.getConsoleSender(), "scheduled");
    }

    /** "MTC Backup - Chunk & Bound Day 3 - 11 Dec 2026, 06.35 PM IST (after closing).zip" */
    private String backupName(String reason, long at) {
        String prefix = cfg().getString("name-prefix", "MTC Backup").trim();
        if (prefix.isEmpty() || prefix.equals("mtc-backup")) prefix = "MTC Backup";
        String ev = safe(plugin.eventTitle()); int day = plugin.eventDay();
        return safe(prefix) + (ev.isEmpty() ? "" : " - " + ev + (day > 0 ? " Day " + day : "")) + " - " + NICE.format(java.time.Instant.ofEpochMilli(at)) + " IST (" + safe(reason) + ").zip";
    }

    void run(CommandSender who, String reason) { run(who, reason, "", ""); }
    private static final String AUTO_OFF = "before auto off";
    /** the backup the website asks for just before it turns Minecraft off: its own Drive folder, only the newest is kept */
    void runBeforeOff(String cmdId, String folderId) { run(Bukkit.getConsoleSender(), AUTO_OFF, cmdId, folderId); }
    private void run(CommandSender who, String reason, String offId, String offFolder) {
        if (!linked()) { tell(who, "§cGoogle Drive is not linked yet: /mtcserver backup link"); return; }
        if (!running.compareAndSet(false, true)) { tell(who, "§eA backup is already running: " + progress); return; }
        // 1) on the main thread: save the worlds and pause auto-save while they are copied
        List<World> worlds = new ArrayList<>(); List<String> only = cfg().getStringList("worlds");
        for (World w : Bukkit.getWorlds()) if (only.isEmpty() || only.contains(w.getName())) worlds.add(w);
        Map<World, Boolean> auto = new HashMap<>();
        for (World w : worlds) { w.save(); auto.put(w, w.isAutoSave()); w.setAutoSave(false); }
        final boolean whole = "server".equals(what());
        if (cfg().getBoolean("announce", true)) Bukkit.broadcastMessage(MTCServerControl.P + "§7Backing up the " + (whole ? "server" : "world") + "... §8(a small lag spike is normal)");
        tell(who, "§eBackup started (" + reason + ").");
        long at = System.currentTimeMillis();
        String name = backupName(reason, at);
        JsonObject props = new JsonObject();   // shown on the website (Drive allows short values only)
        props.addProperty("mtc", "1"); props.addProperty("event", cut(plugin.eventTitle(), 90)); props.addProperty("day", String.valueOf(plugin.eventDay()));
        props.addProperty("reason", cut(reason, 90)); props.addProperty("worlds", cut(String.join(",", worlds.stream().map(World::getName).toArray(String[]::new)), 100));
        props.addProperty("mc", cut(Bukkit.getBukkitVersion(), 60)); props.addProperty("kind", whole ? "server" : "worlds");
        // 2) off the main thread: zip, then upload
        Bukkit.getScheduler().runTaskLaterAsynchronously(plugin, () -> {
            File zip = null; long size = 0; String err = "";
            try {
                File dir = new File(plugin.getDataFolder(), "backup-temp"); dir.mkdirs();
                for (File old : Objects.requireNonNull(dir.listFiles())) old.delete();
                zip = new File(dir, "backup.zip");
                progress = "zipping"; if (whole) zipServer(worlds, zip, at); else zipWorlds(worlds, zip);
                Bukkit.getScheduler().runTask(plugin, () -> auto.forEach(World::setAutoSave));   // copying is done: auto-save back on
                size = zip.length();
                progress = "uploading 0%"; upload(zip, name, props, offFolder);
                progress = "cleaning up"; if (offFolder.isEmpty()) prune(); else pruneBeforeOff(offFolder);
            } catch (Exception ex) {
                err = ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage();
                plugin.getLogger().warning("Backup failed: " + shortErr(err));
            } finally {
                Bukkit.getScheduler().runTask(plugin, () -> auto.forEach(World::setAutoSave));
                if (zip != null) zip.delete();
                state.addProperty("lastAt", System.currentTimeMillis()); state.addProperty("lastError", shortErr(err));
                if (err.isEmpty()) { state.addProperty("lastOkAt", System.currentTimeMillis()); state.addProperty("lastSize", size); state.addProperty("lastName", name); }
                if (!offId.isEmpty()) { state.addProperty("offId", offId); state.addProperty("offOk", err.isEmpty()); }   // the website waits for this answer
                save(); progress = ""; running.set(false);
                final String e2 = shortErr(err); final long s2 = size;
                tell(who, e2.isEmpty() ? "§aBackup uploaded to Google Drive (" + human(s2) + "): §f" + name : "§cBackup failed: " + e2);
                if (e2.isEmpty() && cfg().getBoolean("announce", true)) Bukkit.getScheduler().runTask(plugin, () -> Bukkit.broadcastMessage(MTCServerControl.P + "§aWorld backup saved."));
                reportList();
            }
        }, 40L);
    }

    /** a world's real folder: the one with level.dat (newer Paper reports world/dimensions/minecraft/<name>) */
    static Path worldDir(World w, Path root) {
        Path wp = w.getWorldFolder().toPath().toAbsolutePath().normalize();
        for (Path up = wp; up != null && up.startsWith(root) && !up.equals(root); up = up.getParent())
            if (Files.exists(up.resolve("level.dat"))) return up;
        return wp;
    }

    private void zipWorlds(List<World> worlds, File out) throws IOException {
        Path root = Bukkit.getWorldContainer().toPath().toAbsolutePath().normalize();
        try (ZipOutputStream z = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(out), 1 << 16))) {
            z.setLevel(Deflater.BEST_SPEED);
            Set<Path> done = new HashSet<>();
            for (World w : worlds) {
                Path dir = worldDir(w, root);
                if (!done.add(dir)) continue;   // nether/end inside "world" on newer Paper: zip the folder once
                Files.walkFileTree(dir, new SimpleFileVisitor<Path>() {
                    @Override public FileVisitResult visitFile(Path f, BasicFileAttributes a) throws IOException {
                        String n = f.getFileName().toString();
                        if (n.equals("session.lock")) return FileVisitResult.CONTINUE;
                        String rel = root.relativize(f).toString().replace('\\', '/');
                        try (InputStream in = Files.newInputStream(f)) { z.putNextEntry(new ZipEntry(rel)); in.transferTo(z); z.closeEntry(); }
                        catch (IOException skipped) { /* a file that is busy is skipped, the rest still backs up */ }
                        return FileVisitResult.CONTINUE;
                    }
                });
            }
        }
    }

    private static final String MARKER = "mtc-backup.json";   // in a whole-server backup: what it is and where the worlds are
    private static final Set<String> SKIP_TOP = new HashSet<>(Arrays.asList("cache", "libraries", "versions", "logs", "crash-reports", "debug", ".cache", "bundler"));
    static Path serverRoot() { return Paths.get("").toAbsolutePath().normalize(); }
    /** this plugin's own folder and jar are never backed up or overwritten */
    static boolean ownFile(String rel, String ownName) {
        String own = "plugins/" + ownName;
        return rel.equals(own) || rel.startsWith(own + "/") || rel.matches("plugins/MTCServerControl[^/]*\\.jar");
    }

    /** the whole server folder: worlds, plugins and their data, configs. Paper's download caches and logs are left out. */
    private void zipServer(List<World> worlds, File out, long at) throws IOException {
        Path root = serverRoot(); List<String> wl = new ArrayList<>();
        for (World w : worlds) { Path wp = worldDir(w, root); if (wp.startsWith(root) && !wp.equals(root)) { String rel = root.relativize(wp).toString().replace('\\', '/'); if (!wl.contains(rel)) wl.add(rel); } }
        zipTree(root, wl, out, cfg().getStringList("exclude"), plugin.getDataFolder().getName(), at, Bukkit.getBukkitVersion());
    }
    static void zipTree(Path root, List<String> worlds, File out, List<String> extra, String ownName, long at, String mc) throws IOException {
        JsonObject marker = new JsonObject(); marker.addProperty("type", "server"); marker.addProperty("at", at); marker.addProperty("mc", mc);
        JsonArray wl = new JsonArray(); for (String w : worlds) wl.add(w); marker.add("worlds", wl);
        Path outAbs = out.toPath().toAbsolutePath().normalize();
        try (ZipOutputStream z = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(out), 1 << 16))) {
            z.setLevel(Deflater.BEST_SPEED);
            z.putNextEntry(new ZipEntry(MARKER)); z.write(marker.toString().getBytes(StandardCharsets.UTF_8)); z.closeEntry();
            Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
                @Override public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes a) {
                    if (dir.equals(root)) return FileVisitResult.CONTINUE;
                    String rel = root.relativize(dir).toString().replace('\\', '/');
                    if (!rel.contains("/") && SKIP_TOP.contains(rel) || ownFile(rel, ownName) || rel.equals("plugins/.paper-remapped") || extra.contains(rel)) return FileVisitResult.SKIP_SUBTREE;
                    return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult visitFile(Path f, BasicFileAttributes a) {
                    String rel = root.relativize(f).toString().replace('\\', '/');
                    if (f.getFileName().toString().equals("session.lock") || ownFile(rel, ownName) || extra.contains(rel) || f.toAbsolutePath().normalize().equals(outAbs) || rel.equals(MARKER)) return FileVisitResult.CONTINUE;
                    try (InputStream in = Files.newInputStream(f)) { z.putNextEntry(new ZipEntry(rel)); in.transferTo(z); z.closeEntry(); }
                    catch (IOException skipped) { /* a file that is busy is skipped, the rest still backs up */ }
                    return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult visitFileFailed(Path f, IOException e) { return FileVisitResult.CONTINUE; }
            });
        }
    }

    private String folderName() { return cfg().getString("google.folder", "MTC Backups"); }

    private String folder() throws Exception {
        if (state.has("folderId") && !s(state, "folderId").isEmpty()) return state.get("folderId").getAsString();
        JsonObject meta = new JsonObject(); meta.addProperty("name", folderName()); meta.addProperty("mimeType", "application/vnd.google-apps.folder");
        HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create("https://www.googleapis.com/drive/v3/files?fields=id")).header("Authorization", "Bearer " + token())
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(meta.toString())).timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() >= 300) throw new IOException("could not make the Drive folder: " + googleErr(r));
        String id = JsonParser.parseString(r.body()).getAsJsonObject().get("id").getAsString();
        state.addProperty("folderId", id); save(); return id;
    }

    /** resumable upload, in pieces, retrying a piece a few times */
    private void upload(File f, String name, JsonObject props, String into) throws Exception {
        long total = f.length();
        JsonObject meta = new JsonObject(); meta.addProperty("name", name); JsonArray parents = new JsonArray(); parents.add(into.isEmpty() ? folder() : into); meta.add("parents", parents);
        meta.add("appProperties", props); meta.addProperty("mimeType", "application/zip");
        HttpResponse<String> start = http.send(HttpRequest.newBuilder(URI.create("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id"))
                .header("Authorization", "Bearer " + token()).header("Content-Type", "application/json; charset=UTF-8")
                .header("X-Upload-Content-Type", "application/zip").header("X-Upload-Content-Length", String.valueOf(total))
                .POST(HttpRequest.BodyPublishers.ofString(meta.toString())).timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString());
        if (start.statusCode() == 404 && into.isEmpty() && state.has("folderId")) { state.remove("folderId"); save(); throw new IOException("the Drive folder was deleted; it will be made again next time"); }
        String session = start.headers().firstValue("Location").orElseThrow(() -> new IOException("Google did not start the upload: " + googleErr(start)));
        long sent = 0; int fails = 0; byte[] buf = new byte[CHUNK];
        try (RandomAccessFile in = new RandomAccessFile(f, "r")) {
            while (sent < total) {
                int n = (int) Math.min(CHUNK, total - sent); in.seek(sent); in.readFully(buf, 0, n);
                try {
                    HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create(session)).header("Content-Range", "bytes " + sent + "-" + (sent + n - 1) + "/" + total)
                            .PUT(HttpRequest.BodyPublishers.ofByteArray(Arrays.copyOf(buf, n))).timeout(Duration.ofMinutes(5)).build(), HttpResponse.BodyHandlers.ofString());
                    if (r.statusCode() == 200 || r.statusCode() == 201) { sent = total; break; }
                    if (r.statusCode() == 308) {   // Google says how much it has
                        sent = r.headers().firstValue("Range").map(v -> Long.parseLong(v.replaceAll(".*-", "")) + 1).orElse(0L);
                        fails = 0; progress = "uploading " + (sent * 100 / total) + "%"; continue;
                    }
                    if (r.statusCode() >= 500 || r.statusCode() == 429) throw new IOException("Google " + r.statusCode());
                    throw new IOException("upload refused: " + googleErr(r));
                } catch (IOException ex) {
                    if (++fails > 6 || ex.getMessage() != null && ex.getMessage().startsWith("upload refused")) throw ex;
                    Thread.sleep(2000L * fails);
                    // ask Google how far it got, then carry on from there
                    HttpResponse<String> q = http.send(HttpRequest.newBuilder(URI.create(session)).header("Content-Range", "bytes */" + total)
                            .PUT(HttpRequest.BodyPublishers.noBody()).timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString());
                    if (q.statusCode() == 200 || q.statusCode() == 201) { sent = total; break; }
                    sent = q.headers().firstValue("Range").map(v -> Long.parseLong(v.replaceAll(".*-", "")) + 1).orElse(0L);
                }
            }
        }
    }

    /** the backups in the Drive folder, newest first */
    private JsonArray list() throws Exception { return list(""); }
    private JsonArray list(String in) throws Exception {
        String q = enc("'" + (in.isEmpty() ? folder() : in) + "' in parents and trashed=false");
        HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create("https://www.googleapis.com/drive/v3/files?q=" + q
                        + "&orderBy=createdTime%20desc&pageSize=200&fields=" + enc("files(id,name,size,createdTime,mimeType,appProperties)")))
                .header("Authorization", "Bearer " + token()).GET().timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() == 404 && in.isEmpty() && state.has("folderId")) { state.remove("folderId"); save(); return new JsonArray(); }
        if (r.statusCode() >= 300) throw new IOException("could not list the backups: " + googleErr(r));
        JsonArray out = new JsonArray();
        for (JsonElement e : JsonParser.parseString(r.body()).getAsJsonObject().getAsJsonArray("files")) {
            JsonObject f = e.getAsJsonObject();
            if (s(f, "name").toLowerCase(Locale.ROOT).endsWith(".zip") || s(f, "mimeType").equals("application/zip")) out.add(f);
        }
        return out;
    }

    /** keep only the newest N backups in the folder */
    private void prune() throws Exception {
        int keep = keep();
        JsonArray files = list();
        for (int i = keep; i < files.size(); i++) deleteFile(s(files.get(i).getAsJsonObject(), "id"));
    }

    /** the new one is safely in Drive: the older "before auto off" backups go. Anything else in that folder is left alone. */
    private void pruneBeforeOff(String in) throws Exception {
        boolean newest = true;
        for (JsonElement e : list(in)) {
            JsonObject f = e.getAsJsonObject(); JsonElement p = f.get("appProperties");
            if (p == null || !p.isJsonObject() || !AUTO_OFF.equals(s(p.getAsJsonObject(), "reason"))) continue;
            if (newest) { newest = false; continue; }
            deleteFile(s(f, "id"));
        }
    }

    private void deleteFile(String id) throws Exception {
        if (!id.matches("[A-Za-z0-9_-]{10,200}")) throw new IOException("not a Drive file id");
        HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create("https://www.googleapis.com/drive/v3/files/" + id)).header("Authorization", "Bearer " + token())
                .DELETE().timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() >= 300 && r.statusCode() != 404) throw new IOException("Drive did not delete it: " + googleErr(r));
    }

    /** send the list (and the Drive sign-in) to the website. Not on the main thread. */
    void reportList() {
        if (Bukkit.isPrimaryThread()) { Bukkit.getScheduler().runTaskAsynchronously(plugin, this::reportList); return; }
        JsonObject r = new JsonObject();
        try { if (linked()) { r.add("backups", list()); r.addProperty("folder", folderName()); } }
        catch (Exception ex) { r.addProperty("listError", shortErr(ex.getMessage())); }
        JsonObject li = linkInfo(); if (li != null) r.add("drive", li);
        plugin.report(r);
    }

    // ------------------------------------------------------------------ commands from the website
    /** delete one backup (website button) */
    void delete(String cmdId, String fileId) {
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
            String err = "";
            try { deleteFile(fileId); } catch (Exception ex) { err = shortErr(ex.getMessage()); }
            plugin.ack(cmdId, err.isEmpty(), err.isEmpty() ? "Deleted." : err);
            reportList();
        });
    }

    /**
     * Restore (website button): download the backup, then restart. The worlds are swapped on the next start,
     * before Minecraft loads them (the plugin loads at STARTUP). What was there is kept in
     * plugins/MTCServerControl/restore/previous until the next restore.
     */
    void restore(String cmdId, String fileId, String name, String by) {
        if (!linked()) { plugin.ack(cmdId, false, "Google Drive is not linked on this server."); return; }
        if (!running.compareAndSet(false, true)) { plugin.ack(cmdId, false, "Busy: " + progress + ". Try again in a moment."); return; }
        Bukkit.broadcastMessage(MTCServerControl.P + "§eA world backup is being downloaded to restore it. §7The server restarts when it is ready.");
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
            File part = new File(restoreDir, "download.part");
            try {
                if (!fileId.matches("[A-Za-z0-9_-]{10,200}")) throw new IOException("not a Drive file id");
                restoreDir.mkdirs(); part.delete();
                progress = "downloading the backup";
                HttpResponse<InputStream> r = dl.send(HttpRequest.newBuilder(URI.create("https://www.googleapis.com/drive/v3/files/" + fileId + "?alt=media"))
                        .header("Authorization", "Bearer " + token()).GET().timeout(Duration.ofHours(2)).build(), HttpResponse.BodyHandlers.ofInputStream());
                if (r.statusCode() >= 300) { String b; try (InputStream in = r.body()) { b = new String(in.readNBytes(4000), StandardCharsets.UTF_8); } throw new IOException("Drive refused the download: " + r.statusCode() + " " + shortErr(b)); }
                long total = r.headers().firstValueAsLong("Content-Length").orElse(-1), got = 0;
                try (InputStream in = r.body(); OutputStream out = new BufferedOutputStream(new FileOutputStream(part), 1 << 16)) {
                    byte[] buf = new byte[1 << 16]; int n;
                    while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); got += n; progress = "downloading the backup " + (total > 0 ? got * 100 / total + "%" : human(got)); }
                }
                progress = "checking the backup";
                Kind kind = inspect(part);   // throws if the zip is broken or has no worlds
                List<String> worlds = kind.worlds;
                File pending = new File(restoreDir, "pending.zip");
                Files.move(part.toPath(), pending.toPath(), StandardCopyOption.REPLACE_EXISTING);
                JsonObject info = new JsonObject(); info.addProperty("name", name); info.addProperty("fileId", fileId); info.addProperty("by", by); info.addProperty("at", System.currentTimeMillis());
                Files.write(new File(restoreDir, "pending.json").toPath(), info.toString().getBytes(StandardCharsets.UTF_8));
                plugin.ack(cmdId, true, "Downloaded (" + human(got) + (kind.server ? ", whole server" : "") + ", worlds: " + String.join(", ", worlds) + "). The server is restarting to put it in place.");
                Bukkit.getScheduler().runTask(plugin, () -> {
                    plugin.getLogger().info("Restoring \"" + name + "\": restarting now. The worlds are swapped when the server starts again.");
                    for (Player p : new ArrayList<>(Bukkit.getOnlinePlayers()))
                        p.kickPlayer("§6§lMTC EVENTS\n\n§eThe server is restarting to restore a world backup.\n\n§7It is back in a minute or two.");
                    try { Bukkit.spigot().restart(); } catch (Throwable t) { Bukkit.shutdown(); }
                });
            } catch (Exception ex) {
                part.delete(); progress = ""; running.set(false);
                String e = shortErr(ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage());
                plugin.getLogger().warning("Restore failed: " + e);
                Bukkit.getScheduler().runTask(plugin, () -> Bukkit.broadcastMessage(MTCServerControl.P + "§cThe restore did not work, nothing was changed."));
                plugin.ack(cmdId, false, e);
            }
        });
    }

    /** what a backup holds: whole server or worlds only, and its world folders. Throws if the zip is unusable. */
    static final class Kind { boolean server; List<String> worlds = new ArrayList<>(); }
    static Kind inspect(File zip) throws IOException {
        Kind k = new Kind(); Set<String> tops = new LinkedHashSet<>();
        try (ZipFile z = new ZipFile(zip)) {
            ZipEntry m = z.getEntry(MARKER);
            if (m != null) {
                k.server = true;
                try (InputStream in = z.getInputStream(m)) {
                    JsonObject o = JsonParser.parseString(new String(in.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
                    if (o.has("worlds")) for (JsonElement e : o.getAsJsonArray("worlds")) k.worlds.add(e.getAsString());
                }
            }
            for (Enumeration<? extends ZipEntry> en = z.entries(); en.hasMoreElements(); ) {
                String n = en.nextElement().getName().replace('\\', '/');
                if (n.startsWith("/") || n.contains("../") || n.equals("..") || n.contains(":")) throw new IOException("the backup has a strange file in it: " + n);
                if (!k.server) { if (!n.contains("/")) throw new IOException("the backup has a strange file in it: " + n); tops.add(n.substring(0, n.indexOf('/'))); }
            }
            if (!k.server) k.worlds.addAll(tops);
            // newer Paper keeps each dimension in world/dimensions/minecraft/<name>, with level.dat only in "world":
            // a listed folder without level.dat counts as the nearest parent folder that has one
            List<String> fixed = new ArrayList<>();
            for (String t : k.worlds) {
                String w = t.replaceAll("/+$", "");
                while (z.getEntry(w + "/level.dat") == null && w.contains("/")) w = w.substring(0, w.lastIndexOf('/'));
                if (z.getEntry(w + "/level.dat") == null) w = t;
                if (!fixed.contains(w)) fixed.add(w);
            }
            k.worlds = fixed;
            for (String t : k.worlds) {
                if (t.isEmpty() || t.contains("..") || t.startsWith("/") || t.equalsIgnoreCase("plugins")) throw new IOException("the backup has a strange folder in it: " + t);
                if (z.getEntry(t + "/level.dat") == null) throw new IOException("\"" + t + "\" in the backup is not a world (no level.dat)");
            }
        }
        if (k.worlds.isEmpty()) throw new IOException("the backup has no worlds in it");
        return k;
    }

    /**
     * On start, before the worlds load: put a downloaded backup in place.
     * Worlds: the old world folders are moved to restore/previous. Whole server: every file is put back too
     * (the old copy of each file it replaces goes to restore/previous); the server's port and IP lines are kept.
     * After a whole-server restore the server stops at once without saving, so plugins that already started
     * cannot write their old data over the restored files; on the next start everything loads from the backup.
     */
    void applyPendingRestore() {
        File zip = new File(restoreDir, "pending.zip"), infoF = new File(restoreDir, "pending.json");
        if (!zip.exists()) return;
        String name = "a backup";
        try { if (infoF.exists()) name = s(JsonParser.parseString(new String(Files.readAllBytes(infoF.toPath()), StandardCharsets.UTF_8)).getAsJsonObject(), "name"); } catch (Exception ignored) {}
        Path prev = restoreDir.toPath().resolve("previous");
        List<String> moved = new ArrayList<>(); List<String> saved = new ArrayList<>();
        JsonObject res = new JsonObject(); res.addProperty("name", name); res.addProperty("at", System.currentTimeMillis());
        Kind kind = null; Path root = null; int files = 0;
        try {
            kind = inspect(zip);
            root = kind.server ? serverRoot() : Bukkit.getWorldContainer().toPath().toAbsolutePath().normalize();
            plugin.getLogger().info("Restoring \"" + name + "\" (" + (kind.server ? "whole server, " : "") + "worlds " + String.join(", ", kind.worlds) + ")...");
            files = restoreInto(zip, kind, root, prev, plugin.getDataFolder().getName(), moved, saved);
            res.addProperty("ok", true); res.addProperty("worlds", String.join(", ", kind.worlds));
            if (kind.server) { res.addProperty("server", true); res.addProperty("files", files); }
            plugin.getLogger().info("Restored \"" + name + "\" (" + files + " files). What was here before is in plugins/" + plugin.getDataFolder().getName() + "/restore/previous.");
        } catch (Exception ex) {
            String e = shortErr(ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage());
            plugin.getLogger().severe("Restore failed, putting the old files back: " + e);
            if (root != null) {
                for (String rel : saved) try { Files.copy(prev.resolve(rel), root.resolve(rel), StandardCopyOption.REPLACE_EXISTING); } catch (Exception ignored) {}
                for (String w : moved) { Path cur = root.resolve(w);
                    try { deleteTree(cur); Files.move(prev.resolve(w), cur); } catch (Exception ex2) { plugin.getLogger().severe("Could not put " + w + " back: " + ex2.getMessage() + ". It is in restore/previous."); } }
            }
            res.addProperty("ok", false); res.addProperty("error", e);
            kind = null;
        }
        zip.delete(); infoF.delete();
        state.add("lastRestore", res); state.addProperty("lastRestoreSent", false); save();
        if (kind != null && kind.server) {
            plugin.getLogger().warning("==========================================================================");
            plugin.getLogger().warning(" Whole-server backup restored. The server stops NOW without saving, so the");
            plugin.getLogger().warning(" plugins load the restored files on the next start. If it does not start");
            plugin.getLogger().warning(" again by itself, press START in the panel.");
            plugin.getLogger().warning("==========================================================================");
            try { Thread.sleep(1500); } catch (InterruptedException ignored) {}
            Runtime.getRuntime().halt(1);   // no saving: plugins that already started must not write over the restored files
        }
    }
    /** put a backup's files under root; what is replaced goes to prev (moved = world folders moved, saved = files copied). Returns the files written. */
    static int restoreInto(File zip, Kind kind, Path root, Path prev, String ownName, List<String> moved, List<String> saved) throws IOException {
        int files = 0;
        deleteTree(prev); Files.createDirectories(prev);
        for (String w : kind.worlds) {   // the worlds that are here now go to restore/previous
            Path cur = root.resolve(w).normalize();
            if (!cur.startsWith(root) || cur.equals(root)) throw new IOException("bad world name " + w);
            if (Files.exists(cur)) { Files.createDirectories(prev.resolve(w).getParent()); Files.move(cur, prev.resolve(w)); moved.add(w); }
        }
        Properties keepProps = new Properties(); Path sp = root.resolve("server.properties");
        if (kind.server && Files.exists(sp)) try (InputStream in = Files.newInputStream(sp)) { keepProps.load(in); }
        try (ZipFile z = new ZipFile(zip)) {
            for (Enumeration<? extends ZipEntry> en = z.entries(); en.hasMoreElements(); ) {
                ZipEntry e = en.nextElement();
                String rel = e.getName().replace('\\', '/');
                if (rel.equals(MARKER) || kind.server && ownFile(rel, ownName)) continue;
                Path out = root.resolve(rel).normalize();
                if (!out.startsWith(root) || out.equals(root)) throw new IOException("bad path in the backup: " + e.getName());
                if (e.isDirectory()) { Files.createDirectories(out); continue; }
                Files.createDirectories(out.getParent());
                if (Files.isRegularFile(out)) { Path keep = prev.resolve(rel); Files.createDirectories(keep.getParent()); Files.copy(out, keep, StandardCopyOption.REPLACE_EXISTING); saved.add(rel); }
                try (InputStream in = z.getInputStream(e)) { Files.copy(in, out, StandardCopyOption.REPLACE_EXISTING); }
                files++;
            }
        }
        if (kind.server && Files.exists(sp) && !keepProps.isEmpty()) keepAddress(sp, keepProps);
        return files;
    }
    /** a restored server.properties keeps this server's own port and IP (the panel gives those) */
    private static void keepAddress(Path sp, Properties before) throws IOException {
        List<String> lines = new ArrayList<>(Files.readAllLines(sp, StandardCharsets.ISO_8859_1));
        for (String k : new String[]{"server-port", "server-ip", "query.port", "rcon.port"}) {
            String v = before.getProperty(k); if (v == null) continue;
            boolean found = false;
            for (int i = 0; i < lines.size(); i++) if (lines.get(i).startsWith(k + "=")) { lines.set(i, k + "=" + v); found = true; }
            if (!found) lines.add(k + "=" + v);
        }
        Files.write(sp, lines, StandardCharsets.ISO_8859_1);
    }

    /** the restore result, sent to the website once */
    JsonObject takeRestoreResult() {
        if (!state.has("lastRestore") || !state.has("lastRestoreSent") || state.get("lastRestoreSent").getAsBoolean()) return null;
        return state.getAsJsonObject("lastRestore");
    }
    void restoreResultSent() { state.addProperty("lastRestoreSent", true); save(); }

    /** commands already done (so a restart never runs one twice) */
    boolean seenCommand(String id) {
        JsonArray a = state.has("doneCmds") ? state.getAsJsonArray("doneCmds") : new JsonArray();
        for (JsonElement e : a) if (e.getAsString().equals(id)) return true;
        a.add(id); while (a.size() > 40) a.remove(0);
        state.add("doneCmds", a); save();
        return false;
    }

    // ------------------------------------------------------------------ helpers
    static void deleteTree(Path p) throws IOException {
        if (!Files.exists(p)) return;
        Files.walkFileTree(p, new SimpleFileVisitor<Path>() {
            @Override public FileVisitResult visitFile(Path f, BasicFileAttributes a) throws IOException { Files.delete(f); return FileVisitResult.CONTINUE; }
            @Override public FileVisitResult postVisitDirectory(Path d, IOException e) throws IOException { Files.delete(d); return FileVisitResult.CONTINUE; }
        });
    }
    private JsonObject postForm(String url, String body) throws Exception {
        HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create(url)).header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(body)).timeout(Duration.ofSeconds(20)).build(), HttpResponse.BodyHandlers.ofString());
        JsonElement e = JsonParser.parseString(r.body().isEmpty() ? "{}" : r.body());
        return e.isJsonObject() ? e.getAsJsonObject() : new JsonObject();
    }
    /** Google's long error JSON as one short line */
    private static String googleErr(HttpResponse<String> r) {
        try { JsonObject e = JsonParser.parseString(r.body()).getAsJsonObject().getAsJsonObject("error"); return r.statusCode() + " " + s(e, "message"); }
        catch (Exception ex) { return r.statusCode() + " " + shortErr(r.body()); }
    }
    private static String shortErr(String e) {
        if (e == null) return "";
        String one = e.replaceAll("\\s+", " ").trim();
        if (one.contains("\"message\"")) { java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"message\"\\s*:\\s*\"([^\"]{1,300})\"").matcher(one); if (m.find()) one = one.substring(0, Math.max(0, one.indexOf('{'))).trim() + " " + m.group(1); }
        return one.length() > 300 ? one.substring(0, 300) + "..." : one;
    }
    private void tell(CommandSender who, String msg) { Bukkit.getScheduler().runTask(plugin, () -> { if (who != null) who.sendMessage(MTCServerControl.P + msg); if (who != Bukkit.getConsoleSender()) plugin.getLogger().info(msg.replaceAll("§.", "")); }); }
    private static String enc(String s) { return URLEncoder.encode(s == null ? "" : s, StandardCharsets.UTF_8); }
    private static String s(JsonObject o, String k) { JsonElement e = o == null ? null : o.get(k); return e == null || e.isJsonNull() ? "" : e.getAsString(); }
    /** text that is safe in a file name */
    private static String safe(String s) { return s == null ? "" : s.replaceAll("§.", "").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim(); }
    /** Drive keeps short property values only (key + value up to 124 bytes) */
    private static String cut(String s, int bytes) {
        if (s == null) return ""; String t = s.replaceAll("§.", "");
        while (t.getBytes(StandardCharsets.UTF_8).length > bytes) t = t.substring(0, t.length() - 1);
        return t;
    }
    private static String fmtNum(double d) { return d == Math.rint(d) ? String.valueOf((long) d) : String.valueOf(d); }
    static String human(long b) { return b >= 1L << 30 ? String.format("%.2f GB", b / (double) (1L << 30)) : b >= 1L << 20 ? String.format("%.1f MB", b / (double) (1L << 20)) : (b / 1024) + " KB"; }
}
