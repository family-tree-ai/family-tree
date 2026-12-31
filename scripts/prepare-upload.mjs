// Copies the whole project into upload.local/, ready to drag into GitHub's "Add file → Upload files"
// page, EXCEPT our family's files (GEDCOM, *.local.json, saved sources, *.local.md, notes.local/),
// .env.local, the old-design backup and build output. Then it scans every copied text file for
// family names taken from the local data files, and stops if any appears. Run:  npm run prepare-upload
// GitHub takes at most 100 files per browser upload, so a bigger set is split into folders 01, 02, ...
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'upload.local');
const BATCH = 100;

// Keep in step with .gitignore.
const SKIP_DIRS = new Set(['node_modules', 'dist', '.wrangler', 'upload.local', 'notes.local', 'design-backup.local', '__pycache__', '.git']);
// .zip: backups and packages of the project may hold the family's files.
const SKIP_FILE = [/\.ged$/i, /\.local\.(json|md)$/, /\.tsbuildinfo$/, /^\.env(?!\.example$)/, /^\.dev\.vars/i, /\.(zip|7z|rar)$/i, /\(private\)/i];
const SKIP_PATH = [/^src\/data\/sources\.local\//];

const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !SKIP_PATH.some((re) => re.test(rel + '/'))) walk(rel);
    } else if (e.isFile() && !SKIP_FILE.some((re) => re.test(e.name)) && !SKIP_PATH.some((re) => re.test(rel))) {
      files.push(rel);
    }
  }
};
walk('');
files.sort();

// Safety scan: full names of family members (from the local data files, when they exist on this
// computer), plus the name of the genealogy site the tree was first imported from.
const needles = new Set([Buffer.from('bXloZXJpdGFnZQ==', 'base64').toString()]);
const dataDir = path.join(root, 'src', 'data');
const add = (...parts) => {
  const s = parts.filter(Boolean).join(' ').trim();
  if (s.length >= 6 && s.includes(' ')) needles.add(s.toLowerCase());
};
if (fs.existsSync(dataDir)) {
  for (const f of fs.readdirSync(dataDir).filter((n) => n.endsWith('.local.json'))) {
    let json;
    try { json = JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); } catch { continue; }
    for (const p of Object.values(json?.people ?? {})) {
      add(p.firstName, p.lastName);
      add(p.firstNameHe, p.lastNameHe);
    }
  }
}
const TEXT = /\.(md|mjs|cjs|js|ts|tsx|json|jsonc|html|css|sql|yml|yaml|txt|url|example)$|^\.gitignore$/i;
const leaks = [];
for (const rel of files) {
  if (!TEXT.test(path.basename(rel))) continue;
  const text = fs.readFileSync(path.join(root, rel), 'utf8').toLowerCase();
  for (const n of needles) if (text.includes(n)) leaks.push(`${rel}: "${n}"`);
}
if (leaks.length) {
  console.error('✗ Stopped: private names found in files that would be uploaded:\n  ' + leaks.join('\n  '));
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
const batches = files.length <= BATCH ? [files] : Array.from({ length: Math.ceil(files.length / BATCH) }, (_, i) => files.slice(i * BATCH, (i + 1) * BATCH));
batches.forEach((list, i) => {
  const base = batches.length === 1 ? out : path.join(out, String(i + 1).padStart(2, '0'));
  for (const rel of list) {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(base, rel));
  }
});
console.log(`✓ ${files.length} files copied to upload.local/ (checked against ${needles.size} private names).`);
console.log(batches.length === 1
  ? '  Drag the CONTENTS of upload.local into GitHub (Add file → Upload files).'
  : `  ${batches.length} folders (01–${String(batches.length).padStart(2, '0')}): drag the CONTENTS of each one into GitHub, one at a time.`);
