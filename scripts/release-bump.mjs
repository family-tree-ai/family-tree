#!/usr/bin/env node
/**
 * Prepare a Semantic Versioning release:
 * 1. Inspects Conventional Commits since the latest v*.*.* Git tag (or accepts major|minor|patch|X.Y.Z).
 * 2. Bumps package.json and package-lock.json without creating a Git tag (tagging happens automatically
 *    in .github/workflows/release.yml after Deploy Production succeeds).
 * 3. Prepends a new versioned section to CHANGELOG.md.
 *
 * Usage:
 *   npm run release:prepare              # auto-detect bump from commits since last v* tag
 *   npm run release:prepare -- minor     # explicit bump (major | minor | patch)
 *   npm run release:prepare -- 0.2.0     # explicit SemVer version
 *   npm run release:prepare -- --dry-run # preview version & changelog entry without writing files
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const explicit = args.find((a) => !a.startsWith('--'));

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function getLastTag() {
  try {
    return execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*.*.*'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function getCommitsSince(tag) {
  const range = tag ? `${tag}..HEAD` : 'HEAD';
  const raw = git('log', range, '--pretty=format:%H%x1f%s%x1f%b%x1e');
  if (!raw) return [];
  return raw
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash, subject = '', body = ''] = entry.split('\x1f');
      return { hash: hash.slice(0, 7), subject: subject.trim(), body: body.trim() };
    });
}

function bumpSemver(current, level) {
  const [maj, min, pat] = current.split('.').map(Number);
  if (level === 'major') return `${maj + 1}.0.0`;
  if (level === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

function classifyCommits(commits) {
  const groups = {
    breaking: [],
    feat: [],
    fix: [],
    other: [],
  };
  let level = 'patch';

  for (const c of commits) {
    if (/^release(\(.+\))?:/i.test(c.subject)) continue;
    const m = c.subject.match(/^([a-z]+)(\([^)]+\))?(!)?:\s*(.+)$/i);
    const type = m ? m[1].toLowerCase() : 'other';
    const bang = Boolean(m && m[3]);
    const isBreaking = bang || /BREAKING CHANGE:/i.test(c.body);

    if (isBreaking) {
      level = 'major';
      groups.breaking.push(c);
    } else if (type === 'feat') {
      if (level !== 'major') level = 'minor';
      groups.feat.push(c);
    } else if (type === 'fix' || type === 'perf') {
      groups.fix.push(c);
    } else {
      groups.other.push(c);
    }
  }
  return { level, groups };
}

function formatSection(version, date, groups) {
  const lines = [`## [${version}] - ${date}`, ''];
  const appendGroup = (heading, items) => {
    if (!items.length) return;
    lines.push(`### ${heading}`);
    for (const item of items) {
      lines.push(`- ${item.subject} (${item.hash})`);
    }
    lines.push('');
  };
  appendGroup('Breaking Changes', groups.breaking);
  appendGroup('Added', groups.feat);
  appendGroup('Fixed', groups.fix);
  appendGroup('Changed', groups.other);
  if (lines.length === 2) {
    lines.push('### Changed', '- Maintenance release.', '');
  }
  return lines.join('\n');
}

const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const currentVersion = pkg.version;
const lastTag = getLastTag();
const commits = getCommitsSince(lastTag);
const { level, groups } = classifyCommits(commits);

let nextVersion;
if (!explicit) {
  nextVersion = bumpSemver(currentVersion, level);
} else if (['major', 'minor', 'patch'].includes(explicit)) {
  nextVersion = bumpSemver(currentVersion, explicit);
} else if (/^\d+\.\d+\.\d+$/.test(explicit)) {
  nextVersion = explicit;
} else {
  console.error(`Invalid version argument "${explicit}". Use major, minor, patch, or X.Y.Z.`);
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const section = formatSection(nextVersion, today, groups);

console.log(`Current version: ${currentVersion} (last tag: ${lastTag ?? 'none'})`);
console.log(`Next version:    ${nextVersion} (${commits.length} commits analyzed)`);
console.log('');
console.log(section);

if (dryRun) {
  console.log('[dry-run] No files were modified.');
  process.exit(0);
}

// Update package.json and package-lock.json without creating a git commit or tag
execFileSync('npm', ['version', nextVersion, '--no-git-tag-version'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

// Prepend section to CHANGELOG.md under ## [Unreleased]
const changelogPath = path.join(ROOT, 'CHANGELOG.md');
const header = `# Changelog\n\nAll notable changes to this project are documented in this file.\n\nThe format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).\n\n## [Unreleased]\n\n`;
let existing = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : header;
if (existing.includes('## [Unreleased]')) {
  existing = existing.replace(/## \[Unreleased\]\r?\n+/, `## [Unreleased]\n\n${section}\n`);
} else {
  existing = `${header}${section}\n${existing}`;
}
fs.writeFileSync(changelogPath, existing, 'utf8');
console.log(`Updated package.json, package-lock.json, and CHANGELOG.md for v${nextVersion}.`);
