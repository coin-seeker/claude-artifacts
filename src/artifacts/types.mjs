import { frameRequest } from './api.mjs';

// GET /api/frame/types, measured 2026-12-22. Unrecognized rows remain addressable by title/slug.
const known = [
  ['design', 'Design', 'bcd2878f-a88d-4094-a616-8e39d8a5fd8a'],
  ['design-system', 'Design System', '23336be2-ea67-47fa-abc1-ead8c645a326'],
  ['3d', '3D Builds', '8cb0ad20-41d2-4cbc-a6e0-5db7842d7614', '3d-builds', '3d-builder'],
  ['slides', 'Slides', '3e9dc3d6-8a10-4143-ac0b-5af4f2b03a61', 'presentation'],
  ['doc', 'Docs', 'c8f0b311-af6a-4d22-a07b-61eb818fc35d', 'docs', 'document'],
  ['sheet', 'Sheets', 'c8d96734-5e32-4d19-8f44-7bfb7f01b7e0', 'sheets', 'spreadsheet'],
  ['data', 'Data', '7dfcf06e-b15d-4b48-aeaf-1d6edfc6d7a0'],
  ['whiteboard', 'Whiteboard', 'b4ef24ed-f310-48cd-8ab3-011fe096f376'],
];
const cache = new Map();
export const isLiveContent = (key) => key === 'doc' || key === 'sheet';

export function typeInfo(slug, title, visible = true) {
  const match = known.find(([, , id]) => id === slug) ?? known.find(([, name]) => name === title);
  const key = match?.[0] ?? 'other';
  return Object.freeze({ key, slug, title: title || match?.[1] || '', isLiveContent: isLiveContent(key), supportsDesignSystem: key === 'design', showInCreateMenus: visible });
}

export const typeFields = ({ key, slug, title }) => ({ artifactType: key, typeSlug: slug, typeTitle: title });

async function discover(scoped, request) {
  try {
    const response = await request(scoped, 'GET', '/api/frame/types');
    const types = Array.isArray(response) ? response : response?.types;
    if (Array.isArray(types) && types.length) return types;
  } catch (error) {
    // Type discovery is explicitly best-effort; HTTP/auth/network errors use the verified slugs.
    if (!(error instanceof Error)) throw error;
  }
  return known.map(([, title, slug]) => ({ title, slug }));
}

export async function listArtifactTypes(scoped, overrides = {}) {
  if (!cache.has(scoped.org)) cache.set(scoped.org, discover(scoped, overrides.frameRequest ?? frameRequest));
  const rows = await cache.get(scoped.org);
  return rows.filter((row) => typeof row?.slug === 'string' && row.slug && typeof row.title === 'string' && row.title)
    .map((row) => typeInfo(row.slug, row.title, row.show_in_create_menus !== false));
}

export async function resolveArtifactType(scoped, input = 'design', overrides = {}) {
  const types = await (overrides.listArtifactTypes ?? listArtifactTypes)(scoped, overrides);
  const value = String(input).trim();
  const fallback = known.find(([key, title, slug, ...aliases]) => slug === value || title === value || [key, ...aliases].includes(value.toLowerCase()));
  const exact = types.find((type) => type.slug === value || (!fallback && type.title === value));
  if (exact) return exact;
  if (!fallback) throw new Error(`Unknown artifact type: ${value}`);
  const [key, title, slug] = fallback;
  return types.find((type) => type.key === key) ?? typeInfo(slug, title);
}

export async function resolveTypeSlugs(scoped, overrides = {}) {
  const [design, system] = await Promise.all(['design', 'design-system'].map((key) => resolveArtifactType(scoped, key, overrides)));
  return { design: design.slug, designSystem: system.slug };
}
