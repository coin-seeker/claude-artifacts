import { frameRequest } from './api.mjs';
import { resolveTypeSlugs, resolveArtifactType, typeFields, typeInfo } from './types.mjs';
import { readIndex } from './index-store.mjs';
import { getManifest, projectFiles, artifactSignature } from './manifest.mjs';
import { listLimit } from '../list-details.mjs';
import { createPool } from '../variants.mjs';
import { currentAccount } from '../accounts.mjs';

export const PENDING_CREATE_TTL_MS = 600_000;

const READ_DEPS = { frameRequest, resolveTypeSlugs, readIndex, getManifest, now: Date.now };

export function toIso(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function artifactUrl(projectId, sessionId, chatId) {
  if (chatId) return `https://claude.ai/chat/${encodeURIComponent(chatId)}?artifact=${encodeURIComponent(projectId)}`;
  return sessionId
    ? `https://claude.ai/cowork/${encodeURIComponent(sessionId)}?artifact=${encodeURIComponent(projectId)}`
    : `https://claude.ai/code/artifact/${encodeURIComponent(projectId)}`;
}

async function designSystemInstances(scoped, deps) {
  try {
    const { designSystem } = await deps.resolveTypeSlugs(scoped, deps);
    const response = await deps.frameRequest(scoped, 'GET', `/api/frame/types/${encodeURIComponent(designSystem)}/instances?limit=50`);
    if (!Array.isArray(response?.instances) || response.instances.some((item) => typeof item.slug !== 'string' || typeof item.title !== 'string')) {
      throw new TypeError('Invalid Design System instances');
    }
    return response.instances;
  } catch (error) {
    // DS discovery is best-effort, like frame-view enrichment.
    if (!(error instanceof Error)) throw error;
    return [];
  }
}

export function listDesigns(scoped, args = {}, overrides = {}) {
  return listArtifacts(scoped, { type: 'design', ...args }, overrides);
}

const MAX_LIST_PAGES = 50;

// With a type filter the server scans a bounded window per page, so a page can hold fewer rows than asked, even
// none, and still name a next page (measured 2026-12-22). Reading only the first one would hide older artifacts.
async function listRows(scoped, wanted, filter, deps) {
  const rows = [];
  // The window grows with the limit, so a small typed request would crawl.
  const size = filter ? Math.max(100, wanted) : wanted;
  let token = null;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const cursor = token ? `&page_token=${encodeURIComponent(token)}` : '';
    const response = await deps.frameRequest(scoped, 'GET', `/api/frame/artifacts?rel=mine&limit=${size}${filter}${cursor}`);
    if (!Array.isArray(response?.artifacts)) throw new TypeError('Invalid artifacts listing');
    rows.push(...response.artifacts);
    const next = response.next_page_token;
    if (rows.length >= wanted || !next || next === token) return rows;
    token = next;
  }
  // Callers treat an absent row as deleted, so an unfinished scan must not look like a full list.
  throw new Error(`Artifact list did not finish within ${MAX_LIST_PAGES} pages`);
}

export async function listArtifacts(scoped, { type = 'all', limit, includeDesignSystems = false } = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const selected = type === 'all' ? null : type === 'design'
    ? typeInfo((await deps.resolveTypeSlugs(scoped, deps)).design, 'Design')
    : await (deps.resolveArtifactType ?? resolveArtifactType)(scoped, type, deps);
  const index = deps.readIndex();
  const pending = new Set(Object.entries(index.byArtifact).filter(([, entry]) => {
    const t = Date.parse(entry.pendingCreateAt);
    return (entry.account ?? 'main') === currentAccount() && Number.isFinite(t) && deps.now() - t < PENDING_CREATE_TTL_MS;
  }).map(([id]) => id));
  const filter = selected ? `&type=${encodeURIComponent(selected.slug)}` : '';
  const rows = await listRows(scoped, (listLimit(limit) ?? 100) + pending.size, filter, deps);
  let frames = [];
  try {
    const views = await deps.frameRequest(scoped, 'GET', '/api/frame/frames?thumb=1&limit=60');
    frames = Array.isArray(views?.frames) ? views.frames : [];
  } catch (error) {
    // View enrichment is best-effort; the primary listing has already succeeded.
    if (!(error instanceof Error)) throw error;
  }
  const viewed = new Map(frames.map((frame) => [frame.slug, toIso(frame.last_viewed_at)]));
  const designs = rows.filter((item) => !pending.has(item.id) && (!selected || !item.type_slug || item.type_slug === selected.slug)).map((item) => {
    if (typeof item.id !== 'string' || typeof item.title !== 'string') throw new TypeError('Invalid Design listing item');
    const updatedAt = toIso(item.updated_at);
    const lastViewed = viewed.get(item.id);
    const sessionId = item.last_edit?.cowork?.[0] || index.byArtifact[item.id]?.sessionId || null;
    const entry = index.byArtifact[item.id];
    const info = selected ?? typeInfo(item.type_slug ?? entry?.typeSlug ?? '', item.type_title ?? entry?.typeTitle ?? '');
    return {
      projectId: item.id, name: item.title, type: info.key === 'design-system' ? 'PROJECT_TYPE_DESIGN_SYSTEM' : 'PROJECT_TYPE_PROJECT', isOwned: item.rel === 'mine',
      ...typeFields(info), ...(item.last_edit?.chat?.[0] ? { workspaceSessionId: item.last_edit.chat[0] } : {}),
      createdAt: toIso(item.created_at), updatedAt, viewedAt: [lastViewed, updatedAt].filter(Boolean).sort().at(-1) || null,
      ...(entry?.surface === 'chat' ? {} : { sessionId }), account: currentAccount(), backend: 'artifacts', url: artifactUrl(item.id, sessionId, entry?.chatId),
    };
  }).filter((item) => selected || includeDesignSystems || item.artifactType !== 'design-system').slice(0, listLimit(limit) ?? 100);
  if (!includeDesignSystems || (selected && selected.key !== 'design')) return designs;
  const systems = await designSystemInstances(scoped, deps);
  const { designSystem } = await deps.resolveTypeSlugs(scoped, deps);
  return [...designs, ...systems.filter((item) => !designs.some((row) => row.projectId === item.slug)).map((item) => {
    const entry = index.byArtifact[item.slug];
    const sessionId = entry?.sessionId || null;
    return { projectId: item.slug, name: item.title, type: 'PROJECT_TYPE_DESIGN_SYSTEM', backend: 'artifacts', sessionId,
      ...typeFields(typeInfo(designSystem, 'Design System')),
      url: artifactUrl(item.slug, sessionId, entry?.chatId) };
  })];
}

// The fourth argument is the adapter DI bag; the first three preserve T3's public contract.
export async function withDesignDetails(scoped, items, only, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const wanted = Array.isArray(only) ? new Set(only.map(String)) : null;
  const acquire = createPool(4);
  return Promise.all(items.map((item) => acquire(async () => {
    if (wanted && !wanted.has(item.projectId)) return item;
    try {
      const manifest = await deps.getManifest(scoped, item.projectId, deps);
      return { ...item, fileCount: projectFiles(manifest.files).length, remoteUpdatedAt: manifest.updatedAt, signature: artifactSignature(manifest.files) };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { ...item, detailsError: error.message };
    }
  })));
}

export async function resolveDesign(scoped, { projectId, name, type = 'all' } = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  if (!projectId && !name) throw new Error('projectId or name is required');
  let items;
  try {
    items = await (deps.listArtifacts ?? deps.listDesigns ?? listArtifacts)(scoped, { type }, deps);
  } catch (error) {
    // Direct ids remain readable even when discovery is unavailable.
    if (!(error instanceof Error) || !projectId) throw error;
    items = [];
  }
  if (projectId) {
    const found = items.find((item) => item.projectId === projectId);
    if (found) return found;
    const manifest = await deps.getManifest(scoped, projectId, deps);
    const entry = deps.readIndex().byArtifact[projectId];
    if (!entry?.artifactType) {
      // Past the newest 100 of all types the list no longer tells a 3D Build from a Design, and a pull would
      // then skip its exports. The per-type lists still do.
      for (const key of ['3d', 'slides', 'doc', 'sheet']) {
        const rows = await (deps.listArtifacts ?? deps.listDesigns ?? listArtifacts)(scoped, { type: key }, deps).catch(() => []);
        const typed = rows.find((item) => item.projectId === projectId);
        if (typed) return typed;
      }
    }
    const sessionId = entry?.sessionId || null;
    return { projectId, name: manifest.title, type: 'PROJECT_TYPE_PROJECT', artifactType: entry?.artifactType, typeSlug: entry?.typeSlug, typeTitle: entry?.typeTitle,
      ...(entry?.surface === 'chat' ? {} : { sessionId }), backend: 'artifacts', url: artifactUrl(projectId, sessionId, entry?.chatId) };
  }
  const target = name.normalize('NFC');
  const found = items.filter((item) => (item.account ?? 'main') === currentAccount() && item.name.normalize('NFC') === target)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
  if (!found) throw new Error(`remote project not found by name: ${name}`);
  return found;
}

export async function resolveSessionId(scoped, id, overrides = {}) {
  const deps = { ...READ_DEPS, listDesigns, ...overrides };
  const indexed = deps.readIndex().byArtifact[id]?.sessionId;
  if (indexed) return indexed;
  const items = await deps.listDesigns(scoped, {}, deps);
  const sessionId = items.find((item) => item.projectId === id)?.sessionId;
  if (sessionId) return sessionId;
  const systems = await designSystemInstances(scoped, deps);
  return systems.find((item) => item.slug === id)?.last_edit?.cowork?.[0] || null;
}
