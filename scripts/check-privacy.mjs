// CI privacy and secret leak scanner for tracked repository files.
// Verifies that no prohibited commercial genealogy site names, private local files,
// or hardcoded secrets (Supabase secret keys, Google OAuth secrets, private keys)
// are present in the repository.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

const SKIP_DIRS = new Set([
  '.git',
  '.wrangler',
  'node_modules',
  'dist',
  'upload.local',
  'notes.local',
  'design-backup.local',
  '__pycache__',
]);

const FORBIDDEN_FILES = [
  /\.ged$/i,
  /\.local\.(json|md)$/i,
  /^\.env(?!\.example$)/i,
  /^\.dev\.vars/i,
];

const TEXT_EXT = /\.(md|mjs|cjs|js|ts|tsx|json|jsonc|html|css|sql|yml|yaml|toml|txt|url|example)$/i;

// Base64-encoded prohibited commercial genealogy site terms so the words never appear in source.
const FORBIDDEN_TERMS = [
  Buffer.from('bXloZXJpdGFnZQ==', 'base64').toString(),
];

const SECRET_PATTERNS = [
  { name: 'Supabase secret key', re: /\bsb_secret_[A-Za-z0-9_-]{16,}\b/ },
  { name: 'Google OAuth client secret', re: /\bGOCSPX-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'OpenAI API key', re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'PEM private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const findings = [];
let scanned = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (/^src\/data\/sources\.local$/.test(rel)) {
        findings.push(`${rel}: private local sources directory must not be committed`);
        continue;
      }
      walk(rel);
      continue;
    }

    if (FORBIDDEN_FILES.some((re) => re.test(entry.name))) {
      findings.push(`${rel}: private local file pattern must not be committed`);
      continue;
    }

    if (!TEXT_EXT.test(entry.name)) continue;
    scanned++;

    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const lower = raw.toLowerCase();

    for (const term of FORBIDDEN_TERMS) {
      if (lower.includes(term)) {
        findings.push(`${rel}: contains prohibited genealogy site reference`);
      }
    }

    for (const { name, re } of SECRET_PATTERNS) {
      if (re.test(raw)) {
        findings.push(`${rel}: potential ${name} detected`);
      }
    }
  }
}

walk('');

if (findings.length > 0) {
  console.error(`\n✖ Privacy/secret check failed (${findings.length} issue(s)):`);
  for (const f of findings) console.error('  - ' + f);
  console.error('');
  process.exit(1);
}

console.log(`✓ Privacy & secret check passed (${scanned} files scanned, 0 issues).`);
