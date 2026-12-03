import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const runtimeDir = path.join(rootDir, 'src-tauri', 'runtime');
const targetNodeExe = path.join(runtimeDir, 'node.exe');

fs.mkdirSync(runtimeDir, { recursive: true });

if (process.platform === 'win32') {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) {
    console.error(`Error: Node.js v22+ is required to bundle node:sqlite (found v${process.versions.node}).`);
    process.exit(1);
  }
  fs.copyFileSync(process.execPath, targetNodeExe);
  console.log(`Bundled Windows Node.js v${process.versions.node} runtime into ${targetNodeExe}`);
} else {
  console.log('Non-Windows host detected; skipping Windows node.exe runtime copy.');
}
