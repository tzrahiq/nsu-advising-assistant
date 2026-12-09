const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const manifestPath = path.join(rootDir, 'manifest.json');
const versionPath = path.join(rootDir, 'version.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const versionData = JSON.parse(fs.readFileSync(versionPath, 'utf8'));

if (manifest.version !== versionData.version) {
  throw new Error(`Version mismatch: manifest.json (${manifest.version}) !== version.json (${versionData.version})`);
}

const version = manifest.version;
console.log(`Packaging NSU Advising Assistant v${version}...`);

// 1. Run unit tests & syntax validation
execFileSync(process.execPath, [path.join(rootDir, 'test_parser.js')], { stdio: 'inherit' });

const jsDirs = ['background', 'content', 'options', 'popup', 'utils'];
for (const dir of jsDirs) {
  const fullDir = path.join(rootDir, dir);
  if (!fs.existsSync(fullDir)) continue;
  for (const file of fs.readdirSync(fullDir)) {
    if (file.endsWith('.js')) {
      execFileSync(process.execPath, ['-c', path.join(fullDir, file)], { stdio: 'inherit' });
    }
  }
}

// 2. Deterministic cross-platform ZIP writer (pure Node zlib, zero external deps)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(baseDir, relPrefix = '') {
  const results = [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const entry of entries) {
    const fullPath = path.join(baseDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ fullPath, relPath });
    }
  }
  return results;
}

function writeDeterministicZip(sourceDir, outZipPath) {
  const files = collectFiles(sourceDir);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  // Fixed MS-DOS timestamp (2026-01-01 00:00:00) for byte-identical output across OSes
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useStore = compressed.length >= raw.length;
    const method = useStore ? 0 : 8;
    const payload = useStore ? raw : compressed;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.relPath, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outZipPath, Buffer.concat([...localChunks, centralBuf, eocd]));
}

// 3. Stage clean runtime + updater files for distribution
const distDir = path.join(rootDir, 'dist');
const stageDir = path.join(distDir, 'stage');
const versionedZip = path.join(distDir, `nsu-advising-assistant-v${version}.zip`);
const latestZip = path.join(distDir, 'nsu-advising-assistant.zip');

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });
if (fs.existsSync(versionedZip)) fs.unlinkSync(versionedZip);
if (fs.existsSync(latestZip)) fs.unlinkSync(latestZip);

const distEntries = [
  'manifest.json',
  'theme.css',
  'README.md',
  'SHARE_GUIDE.md',
  'for_friends',
  'update.sh',
  'background',
  'content',
  'icons',
  'options',
  'popup',
  'utils'
];

for (const entry of distEntries) {
  const src = path.join(rootDir, entry);
  const dst = path.join(stageDir, entry);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dst, { recursive: true });
  }
}

writeDeterministicZip(stageDir, versionedZip);
fs.copyFileSync(versionedZip, latestZip);
fs.rmSync(stageDir, { recursive: true, force: true });
console.log(`Release packages created:\n- ${versionedZip}\n- ${latestZip}`);
