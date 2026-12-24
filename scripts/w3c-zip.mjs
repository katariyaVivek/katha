// Zero-dependency EPUB ZIP packager for unpacked W3C EPUB 3 test directories.
// Stores `mimetype` first with STORE (method 0) and deflates all other files in
// deterministic sorted POSIX path order using Node's built-in `node:zlib`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

export const ZIP_METHOD_STORE = 0;
export const ZIP_METHOD_DEFLATE = 8;
export const ZIP_METHOD_BZIP2 = 12;

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Deterministically builds a ZIP archive buffer in memory with fixed DOS timestamps (0).
 * @param {Array<{ name: string, data: Uint8Array | Buffer | string, method?: number }>} entries
 * @param {{ multiDisk?: boolean, diskNumber?: number, centralDirStartDisk?: number }} [options]
 * @returns {Buffer}
 */
export function buildZipBuffer(entries, options = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const rawData =
      typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data);
    const method = entry.method ?? (rawData.length === 0 ? ZIP_METHOD_STORE : ZIP_METHOD_DEFLATE);
    const compressedData =
      method === ZIP_METHOD_DEFLATE ? deflateRawSync(rawData, { level: 9 }) : rawData;

    const crc = computeCrc32(rawData);
    const compressedSize = compressedData.length;
    const uncompressedSize = rawData.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // deterministic DOS mod time
    localHeader.writeUInt16LE(0, 12); // deterministic DOS mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedSize, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBytes, compressedData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12); // deterministic DOS mod time
    centralHeader.writeUInt16LE(0, 14); // deterministic DOS mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedSize, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressedData.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.length;
  }

  const diskNumber = options.diskNumber ?? (options.multiDisk ? 1 : 0);
  const centralDirStartDisk = options.centralDirStartDisk ?? 0;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(diskNumber, 4);
  eocd.writeUInt16LE(centralDirStartDisk, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function collectFilesRecursive(rootDir, currentDir = rootDir, out = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(rootDir, fullPath, out);
    } else if (entry.isFile()) {
      const rel = relative(rootDir, fullPath).split(sep).join('/');
      out.push({ rel, fullPath });
    }
  }
  return out;
}

/**
 * Packages an unpacked EPUB directory into an EPUB ZIP buffer in memory.
 * `mimetype` is always placed first with STORE (uncompressed); all other files are deflated
 * unless `options.compressionMethod` overrides the method.
 * @param {string} epubDir
 * @param {{ compressionMethod?: number, multiDisk?: boolean, diskNumber?: number, centralDirStartDisk?: number }} [options]
 * @returns {Buffer}
 */
export function packageEpubDirectory(epubDir, options = {}) {
  if (!statSync(epubDir).isDirectory()) {
    throw new Error(`${epubDir}: not a directory`);
  }

  const files = collectFilesRecursive(epubDir).sort((a, b) => a.rel.localeCompare(b.rel));
  const mimetypeFile = files.find((f) => f.rel === 'mimetype');
  const otherFiles = files.filter((f) => f.rel !== 'mimetype');
  const contentMethod = options.compressionMethod ?? ZIP_METHOD_DEFLATE;

  const entries = [];
  if (mimetypeFile) {
    entries.push({
      name: 'mimetype',
      data: readFileSync(mimetypeFile.fullPath),
      method: ZIP_METHOD_STORE,
    });
  }

  for (const file of otherFiles) {
    entries.push({
      name: file.rel,
      data: readFileSync(file.fullPath),
      method: contentMethod,
    });
  }

  return buildZipBuffer(entries, {
    multiDisk: options.multiDisk,
    diskNumber: options.diskNumber,
    centralDirStartDisk: options.centralDirStartDisk,
  });
}
