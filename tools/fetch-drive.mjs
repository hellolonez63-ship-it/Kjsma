#!/usr/bin/env node
/**
 * Download ball models from Google Drive for CI.
 *
 * Why not commit them: the Drive library is 1000+ files and several GB. Committing
 * that would bloat git history permanently, and the workspace has a hard size limit.
 * Instead the workflow downloads only what it needs, converts it, and commits nothing.
 *
 * Two input modes:
 *   --manifest models/manifest.txt   one "<file-id> <name>" per line
 *   --folder <drive-folder-id>       needs gdown (pip install gdown)
 *
 *   node tools/fetch-drive.mjs --manifest models/manifest.txt --out models
 */
import { readFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (names, fallback = null) => {
  for (const n of names) {
    const i = args.indexOf(n);
    if (i !== -1 && args[i + 1]) return args[i + 1];
  }
  return fallback;
};

const manifestPath = opt(['--manifest']);
const folderId = opt(['--folder']);
const outDir = opt(['--out'], 'models');

if (!manifestPath && !folderId) {
  console.error('usage: node tools/fetch-drive.mjs --manifest <file> | --folder <drive-folder-id> [--out dir]');
  process.exit(2);
}

await mkdir(outDir, { recursive: true });

/** Keep names filesystem-safe; Drive names contain slashes and quotes. */
function safeName(name) {
  return name
    .replace(/[/\\]/g, '_')
    .replace(/[<>:"|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

async function exists(path) {
  try {
    const s = await stat(path);
    return s.size > 1024;
  } catch {
    return false;
  }
}

/** Download one file by id via gdown's CLI, which handles the confirm-token dance. */
function downloadWithGdown(id, dest) {
  const result = spawnSync('gdown', ['--id', id, '-O', dest, '--quiet'], {
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || 'gdown failed').trim().split('\n').pop() };
  }
  return { ok: true };
}

/** Reject anything that is not actually a GLB (Drive serves HTML error pages). */
async function verifyGlb(path) {
  const fh = await readFile(path);
  if (fh.length < 12) return 'too small';
  const magic = fh.subarray(0, 4).toString('latin1');
  if (magic !== 'glTF') {
    const head = fh.subarray(0, 200).toString('utf8');
    if (/<html/i.test(head)) return 'got an HTML page (not shared publicly?)';
    return `bad magic "${magic}"`;
  }
  return null;
}

const entries = [];

if (manifestPath) {
  const raw = await readFile(manifestPath, 'utf8');
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [id, ...rest] = trimmed.split(/\s+/);
    if (!id) continue;
    entries.push({ id, name: rest.join(' ') || `${id}.glb` });
  }
} else {
  // Folder mode: let gdown enumerate. It writes the whole folder to outDir.
  console.log(`Listing folder ${folderId} with gdown…`);
  const listing = spawnSync('gdown', ['--folder', '--fuzzy', folderId, '--quiet'], {
    encoding: 'utf8',
    timeout: 600,
  });
  if (listing.status !== 0) {
    console.error(`gdown folder listing failed: ${(listing.stderr || '').trim().split('\n').pop()}`);
    console.error('Folder mode needs the folder shared as "anyone with the link".');
    process.exit(1);
  }
  console.log('Folder downloaded by gdown.');
  process.exit(0);
}

console.log(`Fetching ${entries.length} file(s) into ${outDir}\n`);

const failures = [];
let downloaded = 0;
let skipped = 0;

for (const [i, entry] of entries.entries()) {
  const name = safeName(entry.name.endsWith('.glb') ? entry.name : `${entry.name}.glb`);
  const dest = join(outDir, name);

  if (await exists(dest)) {
    skipped++;
    continue;
  }

  const result = downloadWithGdown(entry.id, dest);
  if (!result.ok) {
    failures.push({ ...entry, error: result.error });
    console.error(`  FAIL ${name}: ${result.error}`);
    continue;
  }

  const problem = await verifyGlb(dest);
  if (problem) {
    failures.push({ ...entry, error: problem });
    console.error(`  FAIL ${name}: ${problem}`);
    continue;
  }

  downloaded++;
  if ((i + 1) % 10 === 0) console.log(`  …${i + 1}/${entries.length}`);
}

// A small provenance file so the pack records where each ball came from.
await writeFile(join(outDir, 'sources.json'), JSON.stringify({
  fetched: new Date().toISOString(),
  requested: entries.length,
  downloaded,
  skipped,
  failed: failures.length,
  entries,
  failures,
}, null, 2));

console.log(`\n${downloaded} downloaded, ${skipped} already present, ${failures.length} failed`);
if (failures.length && downloaded === 0) process.exit(1);
