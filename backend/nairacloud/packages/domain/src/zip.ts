import * as zlib from 'zlib';

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOC_SIG = 0x06054b50;

// Standard CRC-32 table (polynomial 0xedb88320)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (CRC_TABLE[(crc ^ buf[i]) >>> 0] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildLocalHeader(
  name: string,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const header = Buffer.allocUnsafe(30 + nameBuf.length);
  header.writeUInt32LE(ZIP_LOCAL_SIG, 0);
  header.writeUInt16LE(20, 4); // version needed to extract
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(8, 8); // compression: deflate
  header.writeUInt16LE(0, 10); // modification time
  header.writeUInt16LE(0, 12); // modification date
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(uncompressedSize, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28); // extra field length
  nameBuf.copy(header, 30);
  return header;
}

function buildCentralHeader(
  name: string,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  localOffset: number,
): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const header = Buffer.allocUnsafe(46 + nameBuf.length);
  header.writeUInt32LE(ZIP_CENTRAL_SIG, 0);
  header.writeUInt16LE(0, 4); // version made by
  header.writeUInt16LE(20, 6); // version needed
  header.writeUInt16LE(0, 8); // flags
  header.writeUInt16LE(8, 10); // compression: deflate
  header.writeUInt16LE(0, 12); // modification time
  header.writeUInt16LE(0, 14); // modification date
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(compressedSize, 20);
  header.writeUInt32LE(uncompressedSize, 24);
  header.writeUInt16LE(nameBuf.length, 28);
  header.writeUInt16LE(0, 30); // extra field length
  header.writeUInt16LE(0, 32); // comment length
  header.writeUInt16LE(0, 34); // disk number start
  header.writeUInt16LE(0, 36); // internal file attributes
  header.writeUInt32LE(0, 38); // external file attributes
  header.writeUInt32LE(localOffset, 42);
  nameBuf.copy(header, 46);
  return header;
}

function buildEOCD(centralDirSize: number, centralDirOffset: number, numEntries: number): Buffer {
  const header = Buffer.allocUnsafe(22);
  header.writeUInt32LE(ZIP_EOC_SIG, 0);
  header.writeUInt16LE(0, 4); // disk number
  header.writeUInt16LE(0, 6); // central directory disk
  header.writeUInt16LE(numEntries, 8); // entries on this disk
  header.writeUInt16LE(numEntries, 10); // total entries
  header.writeUInt32LE(centralDirSize, 12);
  header.writeUInt32LE(centralDirOffset, 16);
  header.writeUInt16LE(0, 20); // comment length
  return header;
}

export type ZipEntry = { name: string; data: Buffer | string };

export function createZip(entries: ZipEntry[]): Buffer {
  const parts: {
    name: string;
    crc: number;
    compressedSize: number;
    uncompressedSize: number;
    localOffset: number;
    compressedData: Buffer;
  }[] = [];
  const chunks: Buffer[] = [];

  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const localHeader = buildLocalHeader(entry.name, crc, compressed.length, data.length);
    parts.push({
      name: entry.name,
      crc,
      compressedSize: compressed.length,
      uncompressedSize: data.length,
      localOffset: offset,
      compressedData: compressed,
    });
    chunks.push(localHeader, compressed);
    offset += localHeader.length + compressed.length;
  }

  const fileBuffer = Buffer.concat(chunks);
  const centralChunks: Buffer[] = [];

  for (const part of parts) {
    centralChunks.push(
      buildCentralHeader(
        part.name,
        part.crc,
        part.compressedSize,
        part.uncompressedSize,
        part.localOffset,
      ),
    );
  }

  const centralBuffer = Buffer.concat(centralChunks);
  const eocd = buildEOCD(centralBuffer.length, fileBuffer.length, parts.length);

  return Buffer.concat([fileBuffer, centralBuffer, eocd]);
}
