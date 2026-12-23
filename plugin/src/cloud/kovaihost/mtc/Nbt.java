package cloud.kovaihost.mtc;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** Reads and writes Minecraft's saved player files (gzipped NBT). No server code needed. Compounds are LinkedHashMaps, so the order is kept. */
final class Nbt {
    private Nbt() {}
    /** a list keeps its element type, also when it is empty */
    static final class NList extends ArrayList<Object> { byte type; NList(byte type) { this.type = type; } }

    static Map<String, Object> read(byte[] gz) throws IOException {
        try (DataInputStream in = new DataInputStream(new BufferedInputStream(new GZIPInputStream(new ByteArrayInputStream(gz))))) {
            if (in.readByte() != 10) throw new IOException("not a player file");
            in.readUTF(); return compound(in, 0);
        }
    }
    static byte[] write(Map<String, Object> root) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(new BufferedOutputStream(new GZIPOutputStream(b)))) { out.writeByte(10); out.writeUTF(""); put(out, root); }
        return b.toByteArray();
    }
    /** first into a new file, then swapped, so a crash can never leave half a file */
    static void save(File f, Map<String, Object> root) throws IOException {
        byte[] data = write(root); if (!read(data).equals(root)) throw new IOException("the new file did not read back the same");
        Path tmp = new File(f.getParentFile(), f.getName() + ".mtc-tmp").toPath(); Files.write(tmp, data);
        try { Files.move(tmp, f.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
        catch (AtomicMoveNotSupportedException e) { Files.move(tmp, f.toPath(), StandardCopyOption.REPLACE_EXISTING); }
    }

    private static Map<String, Object> compound(DataInputStream in, int depth) throws IOException {
        if (depth > 512) throw new IOException("nested too deep");
        Map<String, Object> m = new Compound(); byte t;
        while ((t = in.readByte()) != 0) { String k = in.readUTF(); m.put(k, value(in, t, depth + 1)); }
        return m;
    }
    static final class Compound extends LinkedHashMap<String, Object> {}
    static final class Ints { final int[] v; Ints(int[] v) { this.v = v; } @Override public boolean equals(Object o) { return o instanceof Ints && Arrays.equals(v, ((Ints) o).v); } @Override public int hashCode() { return Arrays.hashCode(v); } }
    static final class Longs { final long[] v; Longs(long[] v) { this.v = v; } @Override public boolean equals(Object o) { return o instanceof Longs && Arrays.equals(v, ((Longs) o).v); } @Override public int hashCode() { return Arrays.hashCode(v); } }
    static final class Bytes { final byte[] v; Bytes(byte[] v) { this.v = v; } @Override public boolean equals(Object o) { return o instanceof Bytes && Arrays.equals(v, ((Bytes) o).v); } @Override public int hashCode() { return Arrays.hashCode(v); } }

    private static Object value(DataInputStream in, byte t, int depth) throws IOException {
        switch (t) {
            case 1: return in.readByte();
            case 2: return in.readShort();
            case 3: return in.readInt();
            case 4: return in.readLong();
            case 5: return in.readFloat();
            case 6: return in.readDouble();
            case 7: { byte[] b = new byte[in.readInt()]; in.readFully(b); return new Bytes(b); }
            case 8: return in.readUTF();
            case 9: { if (depth > 512) throw new IOException("nested too deep"); NList l = new NList(in.readByte()); int n = in.readInt(); for (int i = 0; i < n; i++) l.add(value(in, l.type, depth + 1)); return l; }
            case 10: return compound(in, depth);
            case 11: { int[] a = new int[in.readInt()]; for (int i = 0; i < a.length; i++) a[i] = in.readInt(); return new Ints(a); }
            case 12: { long[] a = new long[in.readInt()]; for (int i = 0; i < a.length; i++) a[i] = in.readLong(); return new Longs(a); }
            default: throw new IOException("unknown tag " + t);
        }
    }
    private static byte type(Object o) throws IOException {
        if (o instanceof Byte) return 1; if (o instanceof Short) return 2; if (o instanceof Integer) return 3; if (o instanceof Long) return 4;
        if (o instanceof Float) return 5; if (o instanceof Double) return 6; if (o instanceof Bytes) return 7; if (o instanceof String) return 8;
        if (o instanceof NList) return 9; if (o instanceof Map) return 10; if (o instanceof Ints) return 11; if (o instanceof Longs) return 12;
        throw new IOException("cannot write " + (o == null ? "nothing" : o.getClass().getName()));
    }
    @SuppressWarnings("unchecked")
    private static void put(DataOutputStream out, Object o) throws IOException {
        switch (type(o)) {
            case 1: out.writeByte((Byte) o); break;
            case 2: out.writeShort((Short) o); break;
            case 3: out.writeInt((Integer) o); break;
            case 4: out.writeLong((Long) o); break;
            case 5: out.writeFloat((Float) o); break;
            case 6: out.writeDouble((Double) o); break;
            case 7: { byte[] b = ((Bytes) o).v; out.writeInt(b.length); out.write(b); break; }
            case 8: out.writeUTF((String) o); break;
            case 9: { NList l = (NList) o; byte t = l.isEmpty() ? l.type : type(l.get(0)); out.writeByte(t); out.writeInt(l.size());
                for (Object x : l) { if (type(x) != t) throw new IOException("mixed list"); put(out, x); } break; }
            case 10: for (Map.Entry<String, Object> e : ((Map<String, Object>) o).entrySet()) { out.writeByte(type(e.getValue())); out.writeUTF(e.getKey()); put(out, e.getValue()); } out.writeByte(0); break;
            case 11: { int[] a = ((Ints) o).v; out.writeInt(a.length); for (int x : a) out.writeInt(x); break; }
            default: { long[] a = ((Longs) o).v; out.writeInt(a.length); for (long x : a) out.writeLong(x); }
        }
    }
    static int num(Object o, int def) { return o instanceof Number ? ((Number) o).intValue() : def; }
}
