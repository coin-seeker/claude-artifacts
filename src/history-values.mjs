import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sanitizeRelPath } from './helpers.mjs';

export function text(value) {
  return typeof value === 'string' && value ? value : null;
}

// Only snapshot this pull's manifest, not stale files remaining in its directory.
export function manifestDigests(dir, files) {
  const byPath = new Map();
  for (const file of files) {
    const rel = sanitizeRelPath(file?.path, dir);
    if (byPath.has(rel)) continue;
    const bytes = readFileSync(path.join(dir, rel));
    byPath.set(rel, { path: rel, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), body: bytes });
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function aggregateHash(entries, updatedAt) {
  const digest = createHash('sha256');
  for (const entry of entries) digest.update(`${entry.path}\0${entry.sha256}\n`);
  if (updatedAt) digest.update(`updatedAt:${updatedAt}`);
  return digest.digest('hex');
}

export function hasViewableExport(files) {
  return Array.isArray(files) && files.some((item) => /\.(?:stl|3mf|glb|gltf|obj|pdf|md|csv)$/i.test(item.path));
}

export function flag(value) {
  return typeof value === 'boolean' ? value : null;
}

export function firstText(...values) {
  for (const value of values) {
    const found = text(value);
    if (found !== null) return found;
  }
  return null;
}
