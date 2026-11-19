// Helper for deploy\build-linux-package.cmd (Windows), the parts cmd cannot do safely:
//   node deploy/linux/finish-package.js prepare    the install files with Unix line endings, and VERSION
//   node deploy/linux/finish-package.js checksum   the .sha256 file next to the package (for sha256sum -c on the server)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const out = path.join(root, 'release', 'fillpilot');
const pack = path.join(root, 'release', 'fillpilot-server-linux.tar.gz');
const mode = process.argv[2];

if (mode === 'prepare') {
  // Linux runs these: a script with Windows line endings (CRLF) does not run there.
  for (const f of ['install.sh', 'fillpilot.service', 'fillpilot.env.example', 'SERVER-SETUP.md']) {
    const text = fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(out, f), text);
  }
  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (execSync('git status --porcelain', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()) commit += ' + uncommitted changes';
  } catch { /* no git: left as unknown */ }
  fs.writeFileSync(path.join(out, 'VERSION'), [
    'FillPilot server for Linux (backend + dashboard)',
    `built from: ${commit}`,
    `built:      ${new Date().toISOString()} on ${require('os').hostname()}`,
    'node:       the server\'s own (version 20 or newer)',
    '',
  ].join('\n'));
  console.log('install files and VERSION written');
} else if (mode === 'checksum') {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(pack)).digest('hex');
  fs.writeFileSync(`${pack}.sha256`, `${hash}  ${path.basename(pack)}\n`);
  console.log(`sha256 ${hash}`);
} else {
  console.error('usage: node finish-package.js prepare|checksum');
  process.exit(1);
}
