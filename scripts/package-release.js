const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const manifestPath = path.join(rootDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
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

// 2. Stage clean runtime + updater files for distribution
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
  'README.md',
  'SHARE_GUIDE.md',
  'Update_Advising_Assistant.bat',
  'AutoSync_Advising_Assistant.bat',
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

// 3. Compress staging directory into release ZIPs
if (process.platform === 'win32') {
  const psCmd = `Compress-Archive -Path "${path.join(stageDir, '*')}" -DestinationPath "${versionedZip}" -Force`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], { stdio: 'inherit' });
} else {
  execSync(`cd "${stageDir}" && zip -rq "${versionedZip}" .`, { stdio: 'inherit' });
}

fs.copyFileSync(versionedZip, latestZip);
fs.rmSync(stageDir, { recursive: true, force: true });
console.log(`Release packages created:\n- ${versionedZip}\n- ${latestZip}`);
