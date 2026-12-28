import { inflateRawSync } from 'node:zlib';

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Reads the wanted files of a zip archive (stored or deflated, no zip64). */
export function readZip(
  archive: Buffer,
  wanted: (name: string) => boolean,
): Map<string, Buffer> {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== END) end -= 1;
  if (end < 0) throw new Error('not a zip file');
  const files = new Map<string, Buffer>();
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (archive.readUInt32LE(at) !== CENTRAL) throw new Error('damaged zip');
    const method = archive.readUInt16LE(at + 10);
    const size = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const skip = archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString('latin1', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + skip;
    if (!wanted(name)) continue;
    if (archive.readUInt32LE(local) !== LOCAL) throw new Error('damaged zip');
    const start =
      local +
      30 +
      archive.readUInt16LE(local + 26) +
      archive.readUInt16LE(local + 28);
    const body = archive.subarray(start, start + size);
    if (method !== 0 && method !== 8) {
      throw new Error(`zip method ${method} is not supported`);
    }
    files.set(name, method === 0 ? body : inflateRawSync(body));
  }
  return files;
}
