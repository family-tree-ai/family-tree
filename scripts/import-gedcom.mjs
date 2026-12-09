// Usage: npm run import:gedcom [path/to/file.ged]
// Converts a GEDCOM export into src/data/family.local.json (kept out of git).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGedcom } from './gedcom.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let file = process.argv[2];
if (!file) {
  const found = readdirSync(projectRoot).filter((f) => f.toLowerCase().endsWith('.ged'));
  if (found.length !== 1) {
    console.error(found.length ? `Multiple GEDCOM files found, please specify one: ${found.join(', ')}` : 'No .ged file found in project directory');
    process.exit(1);
  }
  file = resolve(projectRoot, found[0]);
}

const data = parseGedcom(readFileSync(file, 'utf8'));
const out = resolve(projectRoot, 'src/data/family.local.json');
writeFileSync(out, JSON.stringify(data, null, 2), 'utf8');

const people = Object.values(data.people);
console.log(`Imported ${people.length} people and ${Object.keys(data.unions).length} families`);
console.log(`  Deceased: ${people.filter((p) => p.deceased).length}, with birth date: ${people.filter((p) => p.birth?.date).length}`);
console.log(`Saved to: ${out}`);
