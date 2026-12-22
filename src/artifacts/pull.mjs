import { execFile } from 'node:child_process';
import { mkdir, stat, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { expandHome, sanitizeName, sanitizeRelPath } from '../helpers.mjs';
import { DEFAULT_OUT } from '../pull.mjs';
import { getManifest, artifactSignature } from './manifest.mjs';
import { loadArtifactAssets, rewriteArtifactBlobs } from './assets.mjs';
import { canonicalMapKey } from '../preview-assets.mjs';
import { writeThumbnail, writeListedThumbnail } from './thumbnail.mjs';
import { exportArtifact, exportFormats, isExportFile } from './export.mjs';
import { isLiveContent } from './types.mjs';
import { liveHashSource } from '../history-values.mjs';

const exec = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function liveSignature(root, exports, { artifactType, updatedAt }) {
  const { files, updatedAt: stamp } = liveHashSource(artifactType, exports, updatedAt);
  const parts = stamp ? [`updatedAt:${stamp}`] : [];
  for (const file of files) parts.push(`${file.path}:${digest(await readFile(path.join(root, file.path)))}`);
  return digest(parts.sort().join('\n'));
}

// A failed format or a renamed part must not leave the previous version's file looking current.
async function dropStaleExports(root, written) {
  const kept = new Set(written.map((file) => path.join(root, file.path).normalize('NFC')));
  const dir = path.join(root, 'exports');
  const names = await readdir(dir).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
  for (const name of names) {
    const file = path.join(dir, name);
    if (isExportFile(name) && !kept.has(file.normalize('NFC'))) await rm(file, { force: true });
  }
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
  // Titles repeat, across types too, and a shared folder would mix two artifacts' files. Design keeps the plain
  // title folder that existing recordings point at.
  const folder = artifactType === 'design' ? safeName : `${safeName}-${design.projectId.slice(0, 8)}`;
  const root = path.join(baseDir, folder);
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
  // Only in the id-suffixed folders this server owns, and never a file this pull wrote.
  if (formats.length && artifactType !== 'design') await dropStaleExports(root, [...files, ...exportedFiles]);
  const common = { project, backend: 'artifacts', ...session, ...(errors.length ? { errors } : {}),
    artifactType, typeSlug: design.typeSlug ?? null, exportedFiles, ...(exportErrors.length ? { exportErrors } : {}) };
  if (options.zip === true) {
    await (options.runZip || runZip)(baseDir, folder);
    const zipPath = path.join(baseDir, `${folder}.zip`);
    return { ...common, dir: baseDir, files: [{ path: zipPath, bytes: (await stat(zipPath)).size }], signature: null };
  }
  // Not listed in `files`: revision snapshots hash `files`, and a re-rendered image would mint a
  // new revision on every pull of unchanged content.
  const thumbnail = artifactType === '3d'
    ? await (options.writeListedThumbnail || writeListedThumbnail)(scoped, root, design, options)
    : await (options.writeThumbnail || writeThumbnail)(root, written);
  const signature = !files.length && isLiveContent(artifactType)
    ? await liveSignature(root, exportedFiles, { artifactType, updatedAt: manifest.updatedAt }) : artifactSignature(manifest.files);
  return {
    ...common, dir: root, files, signature, remoteUpdatedAt: manifest.updatedAt,
    ...(thumbnail ? { thumbnail } : {}),
  };
}
