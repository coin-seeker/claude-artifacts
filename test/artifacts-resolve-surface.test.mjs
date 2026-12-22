import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readIndex, updateEntry } from '../src/artifacts/index-store.mjs';
import { resolveArtifactSurface } from '../src/artifacts/chat-turn.mjs';
import { NotLoggedInError } from '../src/session.mjs';
import { ArtifactsHttpError } from '../src/artifacts/api.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';
import { artifactsStatus } from '../src/artifacts/read-tools.mjs';
import { artifactsHistory } from '../src/artifacts/history-tool.mjs';
import { artifactsIterate, artifactsEdit } from '../src/artifacts/generate.mjs';

const scope = { org: 'org/one' };
const projectId = 'web';
const args = { projectId, prompt: 'change', wait: false, edits: [{ oldString: 'old', newString: 'new' }] };
const types = { '3d': '3D Builds', slides: 'Slides', doc: 'Docs', sheet: 'Sheets' };
const live = new Set(['doc', 'sheet']);
const onPage = async (_, fn) => fn({});

function fixture(key, extra = {}) {
  const paths = [];
  const index = { byArtifact: {} };
  const chat = { uuid: 'chat', settings: { started_with_artifact: { artifact_uuid: projectId, type_id: `slug-${key}` } },
    ...(!live.has(key) && { workspace_session_id: 'cse_test' }) };
  const path = key === '3d' ? 'main.part.txt' : 'slides/1.html';
  const manifest = { files: live.has(key) ? [] : [{ path: `project/${path}`, sha256: 'hash' }], updatedAt: '2026-12-22T00:00:00Z' };
  const messages = [{ index: 1, sender: 'human', content: 'write' }, { index: 2, sender: 'assistant', content: 'done', stop_reason: 'end_turn' }];
  let reads = 0;
  return { paths, index, chat, path, ensureSession: async () => scope, withRpcPage: onPage, withOperationPage: onPage,
    readIndex: () => index, updateEntry: (id, patch) => { index.byArtifact[id] = { ...index.byArtifact[id], ...patch }; },
    designApiRequest: async (_, method, url) => {
      paths.push(url);
      return { data: url.includes('offset=0&') ? Array.from({ length: 50 }, () => ({ uuid: 'other' })) : [chat] };
    },
    frameRequest: async (_, method, url) => url === '/api/frame/types'
      ? { types: Object.entries(types).map(([id, title]) => ({ slug: `slug-${id}`, title })) } : { artifacts: [] },
    resolveSessionId: async () => assert.fail('unexpected Cowork fallback'),
    readChatMessages: async () => messages, readManifest: async () => manifest, getManifest: async () => manifest,
    ccrRequest: async () => ({ worker_status: 'idle', status_bucket: 'review_ready' }),
    openDesignSession: async (_, target) => assert.equal(target.chatId, 'chat'), applyModelArtifacts: async () => ({ apiId: 'm' }),
    applyEffortArtifacts: async () => 'low', sendPrompt: async () => {}, confirmSubmitted: async () => {},
    ensureBypassMode: async () => false, monitorUntilSettled: () => {}, waitForArtifactTurn: async () => ({ status: 'done' }),
    artifactsGet: async (input) => { assert.equal(input.path, path); return { text: reads++ ? 'new' : 'old' }; }, ...extra };
}

for (const key of ['3d', 'slides']) {
  for (const [operation, field, expected] of [[artifactsCheck, 'status', 'done'], [artifactsStatus, 'messages', 2],
    [artifactsHistory, 'chatId', 'chat'], [artifactsIterate, 'pending', true], [artifactsEdit, 'verified', true]]) {
    test(`${operation.name} discovers unindexed ${key} on page two and caches chat identity`, async () => {
      const deps = fixture(key);
      const result = await operation({ ...args, path: deps.path }, deps);
      assert.equal(result[field], expected);
      assert.deepEqual(deps.paths, [0, 50].map((offset) => `/api/organizations/org%2Fone/chat_conversations_v2?limit=50&offset=${offset}&archived=false&consistency=strong`));
      const { surface, chatId, workspaceSessionId, typeSlug, artifactType } = deps.index.byArtifact.web;
      assert.deepEqual([surface, chatId, workspaceSessionId, typeSlug, artifactType], ['chat', 'chat', 'cse_test', `slug-${key}`, key]);
    });
  }
}

for (const key of live) {
  test(`unindexed ${key} can finish without a workspace or any published files`, async () => {
    const deps = fixture(key);
    const result = await artifactsCheck(args, deps);
    assert.equal(result.status, 'done');
    assert.equal(result.fileCount, 0);
    assert.deepEqual(deps.index.byArtifact.web, { surface: 'chat', chatId: 'chat', artifactType: key, typeSlug: `slug-${key}`, typeTitle: types[key] });
  });
  test(`unindexed ${key} refuses edits before fetching any file`, async () => {
    const deps = fixture(key, { artifactsGet: () => assert.fail('attempted get'), getManifest: () => assert.fail('attempted manifest') });
    await assert.rejects(artifactsEdit(args, deps), /artifact_iterate/);
  });
}

test('runtime files alone are not editable', async () => {
  const deps = fixture('slides', { getManifest: async () => ({ files: [{ path: 'artifact-type/runtime.js' }] }) });
  await assert.rejects(artifactsEdit(args, deps), /artifact_iterate/);
});

test('frame last_edit.chat fills a missing workspace and persists the typed index', async (t) => {
  const previous = process.env.CLAUDE_DESIGN_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'surface-'));
  process.env.CLAUDE_DESIGN_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_STATE_DIR;
    else process.env.CLAUDE_DESIGN_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const deps = fixture('3d', { readIndex, updateEntry, frameItem: { last_edit: { chat: ['cse_frame'] } } });
  delete deps.chat.workspace_session_id;
  await resolveArtifactSurface(scope, projectId, deps);
  const cached = await resolveArtifactSurface(scope, projectId, deps);
  assert.deepEqual(cached.entry, { account: 'main', surface: 'chat', chatId: 'chat', workspaceSessionId: 'cse_frame',
    typeSlug: 'slug-3d', typeTitle: '3D Builds', artifactType: '3d' });
  assert.equal(deps.paths.length, 2);
  for (const key of ['artifactType', 'typeSlug', 'typeTitle']) assert.throws(() => updateEntry(projectId, { [key]: 123 }), TypeError);
});

test('four full chat pages without a match fall back to Cowork', async () => {
  let count = 0;
  const deps = fixture('3d', { designApiRequest: async () => { count++; return Array(50).fill({}); }, resolveSessionId: async () => 'cse_old' });
  const result = await resolveArtifactSurface(scope, projectId, deps);
  assert.equal(count, 4);
  assert.deepEqual([result.surface, result.sessionId, result.chatId], ['cowork', 'cse_old', null]);
});

test('an id absent from both surfaces gets the existing Cowork error', async () => {
  const deps = fixture('3d', { designApiRequest: async () => [], resolveSessionId: async () => null });
  await assert.rejects(resolveArtifactSurface(scope, projectId, deps), /no Cowork session found for artifact web/);
});

for (const source of ['index', 'frame', 'row']) test(`known Cowork session from ${source} skips every discovery request`, async () => {
  const deps = fixture('doc');
  if (source === 'index') deps.index.byArtifact.web = { sessionId: 'cse_known' };
  else deps.frameItem = source === 'frame' ? { last_edit: { cowork: ['cse_known'] } } : { sessionId: 'cse_known' };
  const result = await resolveArtifactSurface(scope, projectId, deps);
  assert.deepEqual([result.surface, result.sessionId, deps.paths.length], ['cowork', 'cse_known', 0]);
});

for (const error of [new NotLoggedInError('login'), ...[401, 403, 429].map((status) => new ArtifactsHttpError(status, '/chat'))]) {
  test(`chat discovery propagates ${error.status ?? error.name}`, async () => {
    const deps = fixture('3d', { designApiRequest: async () => { throw error; } });
    await assert.rejects(resolveArtifactSurface(scope, projectId, deps), (caught) => caught === error);
  });
}

test('other discovery failures are logged before Cowork fallback', async () => {
  const logs = [];
  const deps = fixture('3d', { logEvent: (name) => logs.push(name), designApiRequest: async () => { throw new Error('offline'); }, resolveSessionId: async () => 'cse_old' });
  const result = await resolveArtifactSurface(scope, projectId, deps);
  assert.deepEqual([result.sessionId, logs], ['cse_old', ['artifacts.discovery_unavailable']]);
});
