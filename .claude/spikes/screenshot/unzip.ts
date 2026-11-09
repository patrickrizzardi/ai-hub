// Spike: a minimal safe zip extractor for Bun (the hub image has no unzip, no python, and
// Bun.Archive reads tar only: "ReadError" on a zip).
//   bun unzip.ts <zip> <destdir> [stripComponents]
// Refuses: absolute names, '..' components, symlink members, anything but stored/deflate.
// Keeps the unix mode bits from the central directory (executables stay executable), clears
// setuid/setgid/world-write.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const [zipPath, dest, stripArg] = process.argv.slice(2);
if (!zipPath || !dest) throw new Error('usage: unzip.ts zip dest [strip]');
const strip = Number(stripArg ?? 0);
const buf = Buffer.from(await Bun.file(zipPath).arrayBuffer());

// end of central directory record: signature 0x06054b50, within the last 64 KiB + 22 bytes
let eocd = -1;
for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
  if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
if (eocd < 0) throw new Error('no end of central directory');
const count = buf.readUInt16LE(eocd + 10);
let p = buf.readUInt32LE(eocd + 16);
if (count === 0xffff || p === 0xffffffff) throw new Error('zip64 not handled');

let files = 0, dirs = 0, bytes = 0;
for (let n = 0; n < count; n++) {
  if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
  const method = buf.readUInt16LE(p + 10);
  const csize = buf.readUInt32LE(p + 20);
  const usize = buf.readUInt32LE(p + 24);
  const nameLen = buf.readUInt16LE(p + 28);
  const extraLen = buf.readUInt16LE(p + 30);
  const commentLen = buf.readUInt16LE(p + 32);
  const ext = buf.readUInt32LE(p + 38);
  const local = buf.readUInt32LE(p + 42);
  const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
  p += 46 + nameLen + extraLen + commentLen;

  const mode = (ext >>> 16) & 0xffff;
  const type = mode & 0o170000;
  if (name.startsWith('/') || name.split('/').includes('..')) throw new Error(`refused name ${name}`);
  if (type === 0o120000) throw new Error(`refused symlink ${name}`);
  const parts = name.split('/').filter(Boolean).slice(strip);
  if (parts.length === 0) continue;
  const target = join(dest, ...parts);
  if (name.endsWith('/')) { mkdirSync(target, { recursive: true }); dirs++; continue; }

  if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('bad local header');
  const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const raw = buf.subarray(dataAt, dataAt + csize);
  let data: Buffer;
  if (method === 0) data = raw;
  else if (method === 8) data = inflateRawSync(raw);
  else throw new Error(`method ${method} for ${name}`);
  if (data.length !== usize) throw new Error(`size mismatch for ${name}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  chmodSync(target, (mode & 0o777 & ~0o022) | 0o444 | (mode & 0o111));
  files++; bytes += usize;
}
console.log(JSON.stringify({ files, dirs, bytes }));
