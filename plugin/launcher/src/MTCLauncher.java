import java.io.*;
import java.lang.management.ManagementFactory;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.jar.JarFile;
import java.util.regex.*;

/**
 * The MTC launcher: the panel starts this small program instead of the Minecraft server jar.
 * It asks the MTC website every 20 seconds if Minecraft should be on. While it should be off, Minecraft is not running at all
 * (its memory is free) and this program answers the server list with a message. It uses the site, key and event from
 * plugins/MTCServerControl/config.yml. If the website cannot be reached, Minecraft is started or stays on.
 * The console works as usual: everything typed goes to Minecraft. "stop" (the panel's Stop button) turns everything off.
 */
public final class MTCLauncher {
    static final String VERSION = "1.0.0", P = "[MTC Launcher] ";
    static final long POLL = Long.getLong("mtc.poll", 20_000), GIVE_UP = Long.getLong("mtc.giveup", 5 * 60_000);
    static final Path ROOT = Paths.get("").toAbsolutePath();
    static volatile Process mc; static volatile String state = "off";   // off | starting | on | stopping
    static volatile boolean quit, sleeping, startAsked; static volatile Answer last;
    static final Object LOCK = new Object();
    static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8)).followRedirects(HttpClient.Redirect.NEVER).build();

    static final class Answer { String want = "on", why = "", motd = "", kick = "", startMotd = "", startKick = ""; long onAt; }

    public static void main(String[] args) throws Exception {
        say("Version " + VERSION);
        Path jar = findJar();
        if (jar == null) { say("No Minecraft server jar found next to the launcher. Put it here, or write its name in mtc-launcher.properties (jar=paper.jar)."); System.exit(1); }
        say("Minecraft server: " + jar.getFileName());
        List<String> jvm = ManagementFactory.getRuntimeMXBean().getInputArguments();
        if (jvm.contains("-XX:+AlwaysPreTouch")) say("WARNING: the startup line has -XX:+AlwaysPreTouch, so the launcher itself takes the full memory too. Remove that flag in the panel.");
        Runtime.getRuntime().addShutdownHook(new Thread(() -> { quit = true; Process p = mc; if (p != null && p.isAlive()) { send("stop"); try { p.waitFor(); } catch (InterruptedException ignored) {} } }));
        Thread in = new Thread(MTCLauncher::console, "console"); in.setDaemon(true); in.start();

        long lastGood = System.currentTimeMillis(), nextPoll = 0; int offVotes = 0, tries = 0; boolean first = true; Standby door = null; boolean told = false;
        while (!quit) {
            long now = System.currentTimeMillis();
            if (now >= nextPoll) {
                Answer a = ask(startAsked); nextPoll = System.currentTimeMillis() + (first && a == null ? 3000 : POLL);
                if (a != null) { last = a; lastGood = now; startAsked = false; tries = 0; } else tries++;
                boolean running = mc != null, on;
                if (a != null) on = !a.want.equals("off");
                else if (running) on = true;                                                         // no answer: never turn off
                else on = startAsked || (first && tries >= 4) || (!first && now - lastGood > GIVE_UP)  // no answer for long: better on than closed
                        || (last != null && last.onAt > 0 && now >= last.onAt);                        // or the planned time has come
                if (first && a == null && !on) { Thread.sleep(200); continue; }
                first = false;
                if (!running && on) {
                    if (a == null) say("The website does not answer, so Minecraft is started to be safe.");
                    if (door != null) { door.close(); door = null; }
                    start(jar, jvm, args); offVotes = 0; told = false;
                } else if (running && !on && !state.equals("stopping")) {
                    if (++offVotes >= 2) { say("No event and nobody online: turning Minecraft off. It starts again by itself before the next opening."); sleeping = true; state = "stopping"; send("stop"); }
                } else if (running) offVotes = 0;
            }
            Process p = mc;
            if (p != null && !p.isAlive()) {
                int code = p.exitValue(); synchronized (LOCK) { mc = null; }
                if (!sleeping || quit) System.exit(code);   // stopped by the panel, /stop, a restart or a crash: the panel handles it as before
                sleeping = false; state = "off"; nextPoll = Math.min(nextPoll, System.currentTimeMillis() + 2000);
            }
            if (mc == null && door == null) {
                try { door = new Standby(); } catch (IOException e) { say("Cannot show the message yet (" + e.getMessage() + "), trying again."); Thread.sleep(3000); continue; }
                if (!told) { told = true; say("Minecraft is off. The server list shows the message from the website. Type \"start\" to start it now, \"stop\" to turn everything off.");
                    System.out.println(P + "Done (0.0s)! For help, type \"help\""); }   // the panel waits for this line to show the server as running
            }
            if (state.equals("starting") && p != null && (System.currentTimeMillis() - startedAt > 10 * 60_000 || portOpen())) state = "on";
            Thread.sleep(startAsked ? 200 : 500); if (startAsked && mc == null && nextPoll > System.currentTimeMillis() + 500) nextPoll = 0;
        }
        Process p = mc; if (door != null) door.close(); System.exit(p == null ? 0 : p.waitFor());
    }

    static void say(String s) { System.out.println(P + s); }

    // ---- Minecraft
    static volatile long startedAt;
    static void start(Path jar, List<String> jvm, String[] args) throws IOException {
        List<String> cmd = new ArrayList<>(); String win = File.separatorChar == '\\' ? ".exe" : "";
        cmd.add(Paths.get(System.getProperty("java.home"), "bin", "java" + win).toString());
        for (String a : jvm) if (!a.startsWith("-Dmtc.")) cmd.add(lessMemory(a));
        cmd.add("-jar"); cmd.add(jar.getFileName().toString()); cmd.addAll(Arrays.asList(args));
        say("Starting Minecraft."); state = "starting"; sleeping = false; startedAt = System.currentTimeMillis();
        Process p = new ProcessBuilder(cmd).directory(ROOT.toFile()).redirectOutput(ProcessBuilder.Redirect.INHERIT).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        synchronized (LOCK) { mc = p; }
    }
    /** leaves 128 MB of the panel's memory limit for the launcher itself */
    static String lessMemory(String a) {
        Matcher m = Pattern.compile("-Xm([xs])(\\d+)([kKmMgG]?)").matcher(a); if (!m.matches()) return a;
        long mb = Long.parseLong(m.group(2)); String u = m.group(3).toLowerCase(Locale.ROOT);
        mb = u.equals("g") ? mb * 1024 : u.equals("k") ? mb / 1024 : u.isEmpty() ? mb / 1048576 : mb;
        return mb < 1536 ? a : "-Xm" + m.group(1) + (mb - 128) + "M";
    }
    static void send(String line) {
        synchronized (LOCK) { Process p = mc; if (p == null) return; try { OutputStream o = p.getOutputStream(); o.write((line + "\n").getBytes(StandardCharsets.UTF_8)); o.flush(); } catch (IOException ignored) {} }
    }
    static void console() {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            String l;
            while ((l = r.readLine()) != null) {
                String c = l.trim().toLowerCase(Locale.ROOT);
                if (mc != null) { if (c.equals("stop") || c.equals("end")) sleeping = false; send(l); }
                else if (c.equals("stop") || c.equals("end")) { say("Turned off."); quit = true; }
                else if (c.equals("start")) startAsked = true;
                else if (!c.isEmpty()) say("Minecraft is off. Type \"start\" or \"stop\".");
            }
        } catch (IOException ignored) {}
    }
    static Path findJar() throws IOException {
        Path cfg = ROOT.resolve("mtc-launcher.properties");
        if (Files.isRegularFile(cfg)) { Properties p = new Properties(); try (InputStream i = Files.newInputStream(cfg)) { p.load(i); } String n = p.getProperty("jar", "").trim(); if (!n.isEmpty()) { Path j = ROOT.resolve(n); return Files.isRegularFile(j) ? j : null; } }
        List<Path> found = new ArrayList<>();
        try (DirectoryStream<Path> d = Files.newDirectoryStream(ROOT, "*.jar")) {
            for (Path j : d) try (JarFile f = new JarFile(j.toFile())) {
                String main = f.getManifest() == null ? null : f.getManifest().getMainAttributes().getValue("Main-Class");
                if (main != null && !main.equals("MTCLauncher") && !main.toLowerCase(Locale.ROOT).contains("installer")) found.add(j);
            } catch (IOException ignored) {}
        }
        found.sort(Comparator.comparingInt((Path j) -> { String n = j.getFileName().toString().toLowerCase(Locale.ROOT); return n.equals("paper.jar") ? 0 : n.equals("server.jar") ? 1 : n.matches("(paper|purpur|folia|pufferfish|spigot).*") ? 2 : 3; }).thenComparing(j -> -j.toFile().lastModified()));
        if (found.size() > 1) say("Several server jars found, using " + found.get(0).getFileName() + ". To pick another one, write jar=<name> in mtc-launcher.properties.");
        return found.isEmpty() ? null : found.get(0);
    }

    // ---- the website
    static String text(Path f) { try { return Files.readString(f); } catch (IOException e) { return ""; } }
    static String yml(String t, String key) { Matcher m = Pattern.compile("(?m)^" + key + ":[ \\t]*(?:\"([^\"\\n]*)\"|'([^'\\n]*)'|([^#\\n]*))").matcher(t); if (!m.find()) return ""; for (int i = 1; i < 4; i++) if (m.group(i) != null) return m.group(i).trim(); return ""; }
    static String lastProblem = "";
    static Answer ask(boolean manual) {
        String t = text(ROOT.resolve("plugins/MTCServerControl/config.yml")), site = yml(t, "site").replaceAll("/+$", ""), key = yml(t, "key"), problem;
        if (site.isEmpty() || key.isEmpty()) problem = "The site or key is missing in plugins/MTCServerControl/config.yml.";
        else try {
            HttpRequest q = HttpRequest.newBuilder(URI.create(site + "/api/plugin/power?mc=" + state + "&v=" + VERSION + "&event=" + URLEncoder.encode(yml(t, "event"), StandardCharsets.UTF_8) + (manual ? "&manual=1" : "")))
                    .timeout(Duration.ofSeconds(10)).header("Authorization", "Bearer " + key).header("User-Agent", "MTCLauncher/" + VERSION).GET().build();
            HttpResponse<String> r = HTTP.send(q, HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() == 200) {
                Answer a = new Answer(); String b = r.body(); a.want = json(b, "want"); a.why = json(b, "why"); a.motd = json(b, "motd"); a.kick = json(b, "kick"); a.startMotd = json(b, "startMotd"); a.startKick = json(b, "startKick");
                Matcher m = Pattern.compile("\"onAt\"\\s*:\\s*(\\d+)").matcher(b); if (m.find()) a.onAt = Long.parseLong(m.group(1));
                if (a.want.equals("on") || a.want.equals("off")) { if (!lastProblem.isEmpty()) say("The website answers again."); lastProblem = ""; return a; }
            }
            problem = r.statusCode() == 401 || r.statusCode() == 403 ? "The website does not accept the key in plugins/MTCServerControl/config.yml." : "The website answered with an error (" + r.statusCode() + ").";
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); return null; }
        catch (Exception e) { problem = "Cannot reach the website (" + e.getClass().getSimpleName() + ")."; }
        if (!problem.equals(lastProblem)) { lastProblem = problem; say(problem); }
        return null;
    }
    /** one text value out of the flat JSON answer */
    static String json(String b, String key) {
        int i = b.indexOf("\"" + key + "\":\""); if (i < 0) return ""; i += key.length() + 4; StringBuilder s = new StringBuilder();
        for (; i < b.length(); i++) {
            char c = b.charAt(i); if (c == '"') break; if (c != '\\') { s.append(c); continue; }
            c = b.charAt(++i);
            switch (c) { case 'n': s.append('\n'); break; case 't': s.append('\t'); break; case 'r': case 'b': case 'f': break; case 'u': s.append((char) Integer.parseInt(b.substring(i + 1, i + 5), 16)); i += 4; break; default: s.append(c); }
        }
        return s.toString();
    }
    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) { if (c == '"' || c == '\\') b.append('\\').append(c); else if (c < 32 || c > 126) b.append(String.format("\\u%04x", (int) c)); else b.append(c); }
        return b.append('"').toString();
    }

    // ---- the server list while Minecraft is off
    static String props(String k) { Matcher m = Pattern.compile("(?m)^" + Pattern.quote(k) + "=(.*)$").matcher(text(ROOT.resolve("server.properties"))); return m.find() ? m.group(1).trim() : ""; }
    static int number(String s, int def) { try { int n = Integer.parseInt(s.trim()); return n > 0 && n < 65536 ? n : def; } catch (Exception e) { return def; } }
    static int javaPort() { return number(props("server-port"), number(System.getenv("SERVER_PORT"), 25565)); }
    static InetAddress bindTo() throws UnknownHostException { String ip = props("server-ip"); return ip.isEmpty() ? null : InetAddress.getByName(ip); }
    static boolean portOpen() {
        try (Socket s = new Socket()) { InetAddress a = bindTo(); s.connect(new InetSocketAddress(a == null || a.isAnyLocalAddress() ? InetAddress.getLoopbackAddress() : a, javaPort()), 300); return true; } catch (IOException e) { return false; }
    }
    static int bedrockPort() {   // Geyser's own port, or -1 without Geyser
        for (String d : new String[]{"plugins/Geyser-Spigot/config.yml", "plugins/Geyser-Paper/config.yml"}) {
            String t = text(ROOT.resolve(d)); if (t.isEmpty()) continue;
            if (Pattern.compile("(?m)^\\s*clone-remote-port:\\s*true").matcher(t).find()) return javaPort();
            Matcher m = Pattern.compile("(?m)^bedrock:[^\\n]*\\n(?:(?:[ \\t]+[^\\n]*|#[^\\n]*|[ \\t]*)\\n)*?[ \\t]+port:[ \\t]*(\\d+)").matcher(t.replace("\r", "")); return m.find() ? number(m.group(1), 19132) : 19132;
        }
        return -1;
    }

    static final class Standby {
        final ServerSocket tcp; DatagramSocket udp; volatile boolean closed;
        final ThreadPoolExecutor pool = new ThreadPoolExecutor(2, 8, 20, TimeUnit.SECONDS, new ArrayBlockingQueue<>(32), r -> { Thread t = new Thread(r, "list"); t.setDaemon(true); return t; }, new ThreadPoolExecutor.AbortPolicy());
        final String icon;
        Standby() throws IOException {
            tcp = new ServerSocket(); tcp.setReuseAddress(File.separatorChar == '/');
            try { tcp.bind(new InetSocketAddress(bindTo(), javaPort()), 64); } catch (IOException e) { tcp.close(); throw e; }
            String ic = ""; try { byte[] b = Files.readAllBytes(ROOT.resolve("server-icon.png")); if (b.length < 60_000) ic = "data:image/png;base64," + Base64.getEncoder().encodeToString(b); } catch (IOException ignored) {}
            icon = ic; thread(this::accept);
            int bp = bedrockPort();
            if (bp > 0) try { udp = new DatagramSocket(new InetSocketAddress(bindTo(), bp)); thread(this::bedrock); } catch (IOException e) { say("Bedrock message not shown: port " + bp + " is not free."); }
        }
        void thread(Runnable r) { Thread t = new Thread(r, "standby"); t.setDaemon(true); t.start(); }
        void close() { closed = true; try { tcp.close(); } catch (IOException ignored) {} if (udp != null) udp.close(); pool.shutdownNow(); }
        void accept() {
            while (!closed) try {
                Socket s = tcp.accept();
                try { pool.execute(() -> { try (s) { s.setSoTimeout(5000); talk(s); } catch (Exception ignored) {} }); } catch (RejectedExecutionException e) { s.close(); }
            } catch (IOException e) { if (!closed) try { Thread.sleep(200); } catch (InterruptedException x) { return; } }
        }
        String motd() { Answer a = last; String s = a == null ? "" : startAsked ? a.startMotd : a.motd; return s.isEmpty() ? "§c§lSERVER OFF" : s; }
        String kick() { Answer a = last; String s = a == null ? "" : startAsked ? a.startKick : a.kick; return s.isEmpty() ? "§cThe server is off." : s; }
        void talk(Socket s) throws IOException {
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream())); OutputStream out = s.getOutputStream();
            DataInputStream h = packet(in); if (varint(h) != 0) return;
            varint(h); int n = varint(h); if (n < 0 || n > 2048) return; h.skipBytes(n); h.readUnsignedShort(); int next = varint(h);
            if (next == 1) {
                for (int i = 0; i < 2; i++) {
                    DataInputStream q = packet(in); int id = varint(q);
                    if (id == 0) write(out, 0, str("{\"version\":{\"name\":\"\\u00a7cServer off\",\"protocol\":-1},\"players\":{\"max\":0,\"online\":0},\"description\":{\"text\":" + quote(motd()) + "}" + (icon.isEmpty() ? "" : ",\"favicon\":\"" + icon + "\"") + "}"));
                    else if (id == 1) { byte[] t = new byte[8]; q.readFully(t); write(out, 1, t); return; }
                }
            } else if (next == 2 || next == 3) { packet(in); write(out, 0, str("{\"text\":" + quote(kick()) + "}")); s.shutdownOutput(); try { while (in.read() >= 0) { } } catch (IOException ignored) {} }
        }
        static DataInputStream packet(DataInputStream in) throws IOException { int n = varint(in); if (n < 1 || n > 8192) throw new IOException("bad packet"); byte[] b = new byte[n]; in.readFully(b); return new DataInputStream(new ByteArrayInputStream(b)); }
        static int varint(DataInputStream in) throws IOException { int v = 0; for (int i = 0; i < 5; i++) { int b = in.readUnsignedByte(); v |= (b & 127) << (7 * i); if ((b & 128) == 0) return v; } throw new IOException("bad number"); }
        static void varint(ByteArrayOutputStream o, int v) { while ((v & ~127) != 0) { o.write(v & 127 | 128); v >>>= 7; } o.write(v); }
        static byte[] str(String s) { byte[] b = s.getBytes(StandardCharsets.UTF_8); ByteArrayOutputStream o = new ByteArrayOutputStream(); varint(o, b.length); o.writeBytes(b); return o.toByteArray(); }
        static void write(OutputStream out, int id, byte[] data) throws IOException { ByteArrayOutputStream p = new ByteArrayOutputStream(); varint(p, id); p.writeBytes(data); ByteArrayOutputStream o = new ByteArrayOutputStream(); varint(o, p.size()); o.writeBytes(p.toByteArray()); out.write(o.toByteArray()); out.flush(); }

        /** Bedrock's server list ping (RakNet "unconnected ping") */
        void bedrock() {
            long id = new Random().nextLong(); byte[] buf = new byte[2048];
            while (!closed) try {
                DatagramPacket p = new DatagramPacket(buf, buf.length); udp.receive(p);
                if (p.getLength() < 25 || (buf[0] != 1 && buf[0] != 2)) continue;
                String[] l = motd().replace(";", ",").split("\n", 2); int port = udp.getLocalPort();
                byte[] t = ("MCPE;" + l[0] + ";0;Server off;0;0;" + (id & Long.MAX_VALUE) + ";" + (l.length > 1 ? l[1] : "") + ";Survival;1;" + port + ";" + port + ";").getBytes(StandardCharsets.UTF_8);
                ByteArrayOutputStream o = new ByteArrayOutputStream(); DataOutputStream d = new DataOutputStream(o);
                d.writeByte(0x1c); d.write(buf, 1, 8); d.writeLong(id); d.write(buf, 9, 16); d.writeShort(t.length); d.write(t);
                udp.send(new DatagramPacket(o.toByteArray(), o.size(), p.getSocketAddress()));
            } catch (IOException e) { if (!closed) try { Thread.sleep(200); } catch (InterruptedException x) { return; } }
        }
    }
}
