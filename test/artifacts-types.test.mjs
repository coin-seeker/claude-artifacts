import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsList, artifactsTypes } from '../src/artifacts/read-tools.mjs';
import { resolveArtifactType } from '../src/artifacts/types.mjs';
import { listArtifacts, resolveDesign } from '../src/artifacts/listing.mjs';
import { IMPL } from '../src/tools.mjs';

const titles = ['3D Builds', 'Android widget', 'Data', 'Design', 'Design System', 'Docs', 'Science file', 'Sheets', 'Slides', 'Whiteboard', 'Widgets'];
const types = titles.map((title, i) => ({ title, slug: `type-${i}`, show_in_create_menus: ![1, 6, 10].includes(i) }));
const scoped = { org: 'registry' };
const deps = { ensureSession: async () => scoped, withRpcPage: async (_, fn) => fn({}), readIndex: () => ({ byArtifact: {} }) };

test('all eleven rows normalize and cache per organization without conflating unknown types', async () => {
  const calls = [];
  const fake = { ...deps, frameRequest: async (scope, method, path) => {
    calls.push([scope.org, method, path]);
    return { types };
  } };
  const result = await artifactsTypes({}, fake);
  assert.deepEqual(result.map((item) => item.key), ['3d', 'other', 'data', 'design', 'design-system', 'doc', 'other', 'sheet', 'slides', 'whiteboard', 'other']);
  assert.deepEqual(result.filter((item) => !item.showInCreateMenus).map((item) => item.title), ['Android widget', 'Science file', 'Widgets']);
  assert.deepEqual(result.filter((item) => item.isLiveContent).map((item) => item.key), ['doc', 'sheet']);
  assert.deepEqual(result.filter((item) => item.supportsDesignSystem).map((item) => item.key), ['design']);
  for (const [key, aliases] of Object.entries({ '3d': ['3d', '3d-builds', '3d-builder'], slides: ['slides', 'presentation'],
    doc: ['doc', 'docs', 'document'], sheet: ['sheet', 'sheets', 'spreadsheet'] })) {
    for (const alias of aliases) assert.equal((await resolveArtifactType(scoped, alias, fake)).key, key);
  }
  for (const { slug, title } of types) {
    assert.equal((await resolveArtifactType(scoped, title, fake)).slug, slug);
    assert.equal((await resolveArtifactType(scoped, slug, fake)).title, title);
  }
  await assert.rejects(resolveArtifactType(scoped, 'unknown', fake), /Unknown artifact type/);
  await resolveArtifactType({ org: 'second' }, 'design', fake);
  assert.deepEqual(calls, [['registry', 'GET', '/api/frame/types'], ['second', 'GET', '/api/frame/types']]);
});

test('failed discovery uses measured fallback ids rather than the wrong type', async () => {
  const fake = { frameRequest: async () => { throw new Error('offline'); } };
  for (const [key, id] of Object.entries({ '3d': '8cb0ad20-41d2-4cbc-a6e0-5db7842d7614', doc: 'c8f0b311-af6a-4d22-a07b-61eb818fc35d',
    sheet: 'c8d96734-5e32-4d19-8f44-7bfb7f01b7e0', slides: '3e9dc3d6-8a10-4143-ac0b-5af4f2b03a61',
    data: '7dfcf06e-b15d-4b48-aeaf-1d6edfc6d7a0', whiteboard: 'b4ef24ed-f310-48cd-8ab3-011fe096f376' })) {
    assert.equal((await resolveArtifactType({ org: 'offline' }, key, fake)).slug, id);
  }
});

function listing() {
  const paths = [];
  const artifacts = [3, 0, 8, 5, 7].map((i) => ({ id: `id-${i}`, title: 'Sample', rel: 'mine', type_slug: types[i].slug,
    type_title: types[i].title, last_edit: { cowork: ['cse_1'] } }));
  return { ...deps, paths, afterDispatch: () => {}, getManifest: async () => ({ files: [], updatedAt: 'today' }),
    frameRequest: async (_, method, path) => {
      if (path === '/api/frame/types') return { types };
      if (path.startsWith('/api/frame/frames?')) return { frames: [] };
      paths.push(path);
      return { artifacts };
    } };
}

test('unfiltered list includes mixed types and metadata; a specific title restricts the request and result', async () => {
  const fake = listing();
  const rows = await artifactsList({}, fake);
  assert.deepEqual(rows.map(({ artifactType, typeSlug, typeTitle }) => [artifactType, typeSlug, typeTitle]), [
    ['design', 'type-3', 'Design'], ['3d', 'type-0', '3D Builds'], ['slides', 'type-8', 'Slides'], ['doc', 'type-5', 'Docs'], ['sheet', 'type-7', 'Sheets'],
  ]);
  assert.deepEqual((await artifactsList({ type: 'Docs' }, fake)).map((row) => row.projectId), ['id-5']);
  assert.deepEqual(fake.paths, ['/api/frame/artifacts?rel=mine&limit=100', '/api/frame/artifacts?rel=mine&limit=100&type=type-5']);
});

test('legacy design_list dispatch stays design-only with all legacy detail fields', async () => {
  const fake = listing();
  const rows = await IMPL.design_list({ details: true }, fake);
  assert.deepEqual(fake.paths, ['/api/frame/artifacts?rel=mine&limit=100&type=type-3']);
  assert.deepEqual(rows.map((row) => row.projectId), ['id-3']);
  for (const field of ['name', 'type', 'isOwned', 'createdAt', 'updatedAt', 'viewedAt', 'sessionId', 'account', 'backend', 'url', 'fileCount', 'remoteUpdatedAt', 'signature']) {
    assert.ok(Object.hasOwn(rows[0], field), field);
  }
});

test('an artifact outside the newest 100 is still recognised by its per-type list', async () => {
  const asked = [];
  const deps = { readIndex: () => ({ byArtifact: {} }), getManifest: async () => ({ title: 'Old', files: [] }),
    listArtifacts: async (_scope, { type }) => { asked.push(type); return type === '3d' ? [{ projectId: 'old', name: 'Old', artifactType: '3d' }] : []; } };
  assert.equal((await resolveDesign({}, { projectId: 'old' }, deps)).artifactType, '3d');
  assert.deepEqual(asked, ['all', '3d']);
});

test('a typed list follows short and empty pages, and refuses to pass off an unfinished scan as complete', async () => {
  const row = (id) => ({ id, title: id, rel: 'mine' });
  const pages = { '': { artifacts: [], next_page_token: 'a' }, a: { artifacts: [row('one')], next_page_token: 'b' }, b: { artifacts: [row('two'), row('three')] } };
  const asked = [];
  const base = { readIndex: () => ({ byArtifact: {} }), now: Date.now, resolveArtifactType: async () => ({ key: '3d', slug: 'slug', title: '3D Builds' }) };
  const frameRequest = async (_scope, _method, url) => {
    if (url.includes('/frames?')) return { frames: [] };
    asked.push(new URL(url, 'https://claude.ai').searchParams.get('page_token') ?? '');
    return pages[asked.at(-1)];
  };
  assert.deepEqual((await listArtifacts(scoped, { type: '3d', limit: 2 }, { ...base, frameRequest })).map((item) => item.projectId), ['one', 'two']);
  assert.deepEqual(asked, ['', 'a', 'b']);
  let n = 0;
  await assert.rejects(listArtifacts(scoped, { type: '3d' }, { ...base, frameRequest: async () => ({ artifacts: [], next_page_token: `t${n++}` }) }), /did not finish/);
});
