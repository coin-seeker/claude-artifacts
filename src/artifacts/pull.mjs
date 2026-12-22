import { execFile } from 'node:child_process';
import { mkdir, stat, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { expandHome, sanitizeName, sanitizeRelPath } from '../helpers.mjs';
import { DEFAULT_OUT } from '../pull.mjs';
import { getManifest, artifactSignature } from './manifest.mjs';
import { loadArtifactAssets, rewriteArtifactBlobs } from './assets.mjs';
import { canonicalMapKey } from '../preview-assets.mjs';
import { writeThumbnail } from './thumbnail.mjs';
import { exportArtifact, exportFormats } from './export.mjs';
import { isLiveContent } from './types.mjs';

const exec = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function liveSignature(root, exports, { artifactType, updatedAt }) {
  const text = exports.filter((file) => file.format === (artifactType === 'doc' ? 'md' : 'csv'));
  if (!text.length) return digest(`updatedAt:${updatedAt}`);
  const parts = [];
  for (const file of text) parts.push(`${file.path}:${digest(await readFile(path.join(root, file.path)))}`);
  // CSV represents only the active sheet (2026-12-22). Include changes to the rest of the workbook.
  if (artifactType === 'sheet') parts.push(`updatedAt:${updatedAt}`);
  return digest(parts.sort().join('\n'));
}

async function runZip(baseDir, safeName) {
  // Absolute destination and ./ input prevent titles beginning with '-' becoming options.
  await exec('/usr/bin/zip', ['-r', '-q', path.join(baseDir, `${safeName}.zip`), `./${safeName}`], { cwd: baseDir });
}

// Four positional arguments preserve T5's public contract; options also carries test DI.
export async function pullArtifact(scoped, design, outDir = DEFAULT_OUT, options = {}) {
  const artifactType = design.artifactType ?? 'design';
  const formats = exportFormats(artifactType, options.exports);
  const manifest = await (options.getManifest || getManifest)(scoped, design.projectId, options);
  const baseDir = path.resolve(expandHome(outDir || DEFAULT_OUT));
  const safeName = sanitizeName(manifest.title || design.name);
  if (safeName === '.' || safeName === '..') throw new Error(`unsafe project name: ${safeName}`);
  const root = path.join(baseDir, safeName);
  await mkdir(root, { recursive: true });
  const { assets, errors, blobPaths } = await loadArtifactAssets(design.projectId, manifest, options);
  const files = [];
  const written = new Map();
  for (const [rel, asset] of assets) {
    const safeRel = sanitizeRelPath(rel, root);
    const bytes = rewriteArtifactBlobs(rel, asset, blobPaths);
    try {
      const target = path.join(root, safeRel);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
      files.push({ path: rel, bytes: bytes.length });
      written.set(canonicalMapKey(rel), { path: rel, bytes, contentType: asset.contentType });
    } catch (error) {
      errors.push({ path: rel, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // Omit an unknown session rather than emitting null: consumers type sessionId as an optional string.
  const session = design.sessionId ? { sessionId: design.sessionId } : {};
  const project = { projectId: design.projectId, name: design.name, type: 'PROJECT_TYPE_PROJECT', ...session };
  const { exportedFiles, exportErrors } = await (options.exportArtifact ?? exportArtifact)(options.session,
    { projectId: design.projectId, root, formats }, options);
  const common = { project, backend: 'artifacts', ...session, ...(errors.length ? { errors } : {}),
    artifactType, typeSlug: design.typeSlug ?? null, exportedFiles, ...(exportErrors.length ? { exportErrors } : {}) };
  if (options.zip === true) {
    await (options.runZip || runZip)(baseDir, safeName);
    const zipPath = path.join(baseDir, `${safeName}.zip`);
    return { ...common, dir: baseDir, files: [{ path: zipPath, bytes: (await stat(zipPath)).size }], signature: null };
  }
  // Not listed in `files`: revision snapshots hash `files`, and a re-rendered image would mint a
  // new revision on every pull of unchanged content.
  const thumbnail = await (options.writeThumbnail || writeThumbnail)(root, written);
  const signature = !files.length && isLiveContent(artifactType)
    ? await liveSignature(root, exportedFiles, { artifactType, updatedAt: manifest.updatedAt }) : artifactSignature(manifest.files);
  return {
    ...common, dir: root, files, signature, remoteUpdatedAt: manifest.updatedAt,
    ...(thumbnail ? { thumbnail } : {}),
  };
}
