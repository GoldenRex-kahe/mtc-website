// Opens a backup zip that is in Google Drive without downloading all of it: reads the list of files at the end of the
// zip, then unpacks every level.dat, the marker and a few random files and checks their checksums.
// A pass means: the zip is complete, it has the worlds, and the sampled files are not broken. It is not a full restore.
const zlib = require('zlib');
const TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = buf => { let c = -1; for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const bad = m => new Error(m);

/** read(from, to) gives the bytes from..to-1 of the file. Returns { files, worlds, tested } or throws with the reason. */
async function checkZip(read, size, samples = 12, rnd = Math.random) {
  if (!(size > 22)) throw bad('the file is empty');
  const tail = await read(Math.max(0, size - 66000), size), base = size - tail.length;
  let i = tail.length - 22; while (i >= 0 && tail.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw bad('the zip is cut off (its end is missing)');
  let count = tail.readUInt16LE(i + 10), cdSize = tail.readUInt32LE(i + 12), cdAt = tail.readUInt32LE(i + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdAt === 0xffffffff) {   // zip64: over 4 GB or over 65535 files
    if (i < 20 || tail.readUInt32LE(i - 20) !== 0x07064b50) throw bad('the zip is broken (zip64 part is missing)');
    const at = Number(tail.readBigUInt64LE(i - 12)), z = at >= base ? tail.subarray(at - base, at - base + 56) : await read(at, at + 56);
    if (z.length < 56 || z.readUInt32LE(0) !== 0x06064b50) throw bad('the zip is broken (zip64 part is damaged)');
    count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdAt = Number(z.readBigUInt64LE(48));
  }
  if (cdAt + cdSize > size) throw bad('the zip is cut off');
  if (cdSize > 96 * 1048576) throw bad('the list of files is too big to check here');
  const cd = await read(cdAt, cdAt + cdSize), files = [];
  for (let p = 0; p + 46 <= cd.length;) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw bad('the list of files is damaged');
    const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
    const f = { name: cd.toString('utf8', p + 46, p + 46 + nl), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), at: cd.readUInt32LE(p + 42) };
    for (let x = p + 46 + nl, end = x + xl; x + 4 <= end;) {   // zip64 numbers of this file
      const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2); let q = x + 4;
      if (id === 1) for (const k of ['size', 'csize', 'at']) if (f[k] === 0xffffffff && q + 8 <= x + 4 + len) { f[k] = Number(cd.readBigUInt64LE(q)); q += 8; }
      x += 4 + len;
    }
    files.push(f); p += 46 + nl + xl + cl;
  }
  if (files.length !== count) throw bad(`the list has ${files.length} files but ${count} were expected`);
  const levels = files.filter(f => /(^|\/)level\.dat$/.test(f.name));
  if (!levels.length) throw bad('there is no world in it (no level.dat)');
  const marker = files.filter(f => f.name === 'mtc-backup.json');
  const small = files.filter(f => !levels.includes(f) && !marker.includes(f) && f.size > 0 && f.csize < 12 * 1048576), pick = [];
  while (pick.length < samples && small.length) pick.push(small.splice(Math.floor(rnd() * small.length), 1)[0]);
  const test = [...marker, ...levels.slice(0, 20), ...pick];
  for (const f of test) {
    const b = await read(f.at, Math.min(size, f.at + 30 + Buffer.byteLength(f.name) + 2048 + f.csize));
    if (b.length < 30 || b.readUInt32LE(0) !== 0x04034b50) throw bad(`${f.name} is damaged`);
    const from = 30 + b.readUInt16LE(26) + b.readUInt16LE(28), raw = b.subarray(from, from + f.csize);
    let data; try { data = f.method === 0 ? raw : zlib.inflateRawSync(raw); } catch { throw bad(`${f.name} cannot be unpacked`); }
    if (data.length !== f.size || crc32(data) !== f.crc) throw bad(`${f.name} is damaged (wrong checksum)`);
  }
  return { files: files.length, worlds: levels.map(f => f.name.replace(/\/?level\.dat$/, '') || 'world'), tested: test.length };
}
module.exports = { checkZip, crc32 };
