import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsCreate, artifactsVariants } from '../src/artifacts/generate.mjs';
import { openNewArtifact } from '../src/artifacts/composer.mjs';
import { artifactsPreview } from '../src/artifacts/preview.mjs';
import { artifactsUsage } from '../src/artifacts/usage.mjs';
import { resolveArtifactType } from '../src/artifacts/types.mjs';
import { classifyChatTurn } from '../src/artifacts/chat-turn.mjs';
import { classifyArtifactTurn, EMPTY_SIGNATURE } from '../src/artifacts/turn.mjs';
import { IMPL } from '../src/tools.mjs';

const scoped = { org: 'non-design' };
const projectId = '11111111-1111-1111-1111-111111111111';
const chatId = '22222222-2222-2222-2222-222222222222';
const frameRequest = async () => ({ types: [] });
const infoFor = (key) => resolveArtifactType(scoped, key, { frameRequest });
const args = { prompt: 'Build', name: 'sample', wait: false };
const rpc = { ensureSession: async () => scoped, withRpcPage: async (_, fn) => fn({}) };

function fixture() {
  const entry = {};
  const calls = [];
  return { ...rpc, entry, calls, frameRequest, withOperationPage: rpc.withRpcPage, findByName: () => null,
    readIndex: () => ({ byArtifact: {} }), updateEntry: (_, patch) => Object.assign(entry, patch),
    openNewDesign: async () => ({ projectId, sessionId: 'cse_1' }),
    openNewArtifact: async (_, info) => { calls.push(info.key); return { projectId, surface: 'chat', chatId }; },
    waitForInput: async () => {}, applyModelArtifacts: async () => ({ apiId: 'model' }), applyEffortArtifacts: async () => 'low',
    applyDesignSystemArtifacts: async (_, name) => { calls.push('picker'); return { name }; },
    getManifest: async () => ({ files: [] }), sendPrompt: async () => calls.push('send'), confirmSubmitted: async () => {},
    findWorkspaceSessionId: async () => null, ensureBypassMode: async () => false, monitorUntilSettled: () => {},
    artifactsIterate: async (input) => { calls.push('iterate'); return { projectId: input.projectId }; } };
}

for (const type of ['3d', 'slides', 'doc', 'sheet', 'data', 'whiteboard']) {
  test(`${type} creation skips the picker and records type metadata`, async () => {
    const deps = fixture();
    const result = await artifactsCreate({ ...args, fresh: true, type }, deps);
    assert.deepEqual(deps.calls, [type, 'send']);
    const info = await infoFor(type);
    for (const row of [result, deps.entry]) assert.deepEqual([row.artifactType, row.typeSlug, row.typeTitle], [type, info.slug, info.title]);
    await assert.rejects(artifactsCreate({ ...args, type, designSystem: 'Brand' }, deps), /designSystem is not supported/);
  });
}

for (const name of ['design_create', 'design_variants', 'artifact_create', 'artifact_variants']) test(`${name} still requires a grounding choice before opening a page`, async () => {
  const deps = { ensureSession: () => assert.fail('opened session') };
  await assert.rejects(IMPL[name]({ account: 'main', prompt: 'test' }, deps), /designSystem is required/);
});

test('variant fan-out preserves type across the create adapter', async () => {
  const out = await artifactsVariants({ ...args, type: '3d', count: 2 }, { artifactsCreate: async (input) => ({ type: input.type }) });
  assert.deepEqual(out.variants.map((item) => item.type), ['3d', '3d']);
});

for (const [requested, indexed, remote, reused] of [['3d', 'design', 'design', false], ['design', '3d', '3d', false],
  ['3d', '3d', null, true], ['design', null, 'design', true], ['design', null, '3d', false]]) {
  test(`reuse ${requested} with indexed ${indexed} and listed ${remote} is ${reused}`, async () => {
    const deps = fixture();
    const indexedSlug = indexed && (await infoFor(indexed)).slug;
    deps.findByName = () => ({ projectId: 'old', typeSlug: indexedSlug });
    deps.frameRequest = async (_, method, path) => {
      if (!path.startsWith('/api/frame/artifacts?')) return {};
      deps.calls.push(new URL(path, 'https://example.org').searchParams.get('type'));
      return { artifacts: [{ id: 'old', title: 'sample', type_slug: (await infoFor(remote)).slug }] };
    };
    const result = await artifactsCreate({ ...args, ...(requested === 'design' ? { withoutDesignSystem: true } : { type: requested }) }, deps);
    assert.equal(result.projectId, reused ? 'old' : projectId);
    assert.equal(deps.calls.includes('iterate'), reused);
    if (indexed !== requested) assert.equal(deps.calls[0], (await infoFor(requested)).slug);
  });
}

for (const [key, label] of [['doc', '문서'], ['sheet', '스프레드시트'], ['3d', '3D Builds(베타)'], ['slides', '슬라이드']]) {
  test(`${key} selects the first menu line and opens the chat composer`, async (t) => {
    const info = await infoFor(key);
    const urls = [];
    const clicked = [];
    const chat = `https://claude.ai/chat/${chatId}?artifact=${projectId}`;
    const element = (name) => ({ innerText: `\uE012\n${name}\nDescription`, getClientRects: () => [1], getAttribute: () => null, click: () => clicked.push(name) });
    globalThis.document = { querySelectorAll: (selector) => selector.includes('템플릿으로 새로 만들기') ? [element('open')] : [element('Other'), element(label)] };
    t.after(() => { delete globalThis.document; });
    const page = { goto: async (url) => urls.push(url), evaluate: async (fn, input) => fn(input), url: () => info.isLiveContent ? 'https://claude.ai/artifact/short' : chat,
      waitForResponse: async (match) => {
        const post = (url, body) => ({ ok: () => true, url: () => url, request: () => ({ method: () => 'POST', postData: () => JSON.stringify(body) }) });
        const chats = 'https://claude.ai/api/organizations/org/chat_conversations';
        const body = { uuid: chatId, started_with_artifact: { artifact_uuid: projectId, type_id: info.slug } };
        assert.equal(match(post(`https://claude.ai/api/frame/types/${info.slug}/create?org=test`, { title: 'Untitled' })), false);
        assert.equal(match(post(chats, { ...body, started_with_artifact: { artifact_uuid: projectId, type_id: 'other' } })), false);
        const response = post(chats, body);
        assert.ok(match(response));
        return response;
      } };
    const out = await openNewArtifact(page, info);
    assert.deepEqual(clicked, ['open', label]);
    assert.deepEqual([out.projectId, out.chatId], [projectId, chatId]);
    assert.deepEqual(urls, info.isLiveContent ? ['https://claude.ai/artifacts', chat] : ['https://claude.ai/artifacts']);
  });
}

const session = { worker_status: 'idle', status_bucket: 'review_ready' };
for (const stop_reason of ['end_turn', 'stop_sequence']) test(`live content accepts idle ${stop_reason}, not a running session`, () => {
  const messages = [{ index: 1, sender: 'human' }, { index: 2, sender: 'assistant', stop_reason }];
  const options = { messages, signature: EMPTY_SIGNATURE, session, liveContent: true };
  assert.equal(classifyChatTurn(options).status, 'done');
  assert.equal(classifyChatTurn({ ...options, liveContent: false }).status, 'no_output');
  assert.equal(classifyChatTurn({ ...options, session: { worker_status: 'running' }, now: 1 }).status, 'generating');
});

test('Cowork needs an idle success before live content can finish without files', () => {
  const events = [{ sequence_num: '1', payload: { type: 'user', message: { content: 'write' } } },
    { sequence_num: '2', payload: { type: 'result', subtype: 'success', num_turns: 1 } }];
  assert.equal(classifyArtifactTurn({ events, session, liveContent: true, signature: EMPTY_SIGNATURE }).status, 'done');
});

test('preview refuses a non-HTML artifact and points to pull', async () => {
  await assert.rejects(artifactsPreview({ projectId }, { ...rpc, resolveDesign: async () => ({ projectId, artifactType: '3d' }),
    getManifest: async () => ({ files: [{ path: 'project/main.part.txt' }] }), fetchFileBytes: async () => Buffer.from('part'),
    previewProject: () => assert.fail('unexpected preview') }), /HTML preview.*3d.*artifact_pull/);
});

test('usage counts chat and Cowork publishes across all types and listing pages', async () => {
  const calls = [];
  const date = '2026-12-22T12:00:00Z';
  const rows = ['design', 'design-system', '3d', 'slides', 'doc', 'sheet'].map((id) => ({ id, title: id, updated_at: date,
    last_edit: id.startsWith('design') ? { cowork: [id] } : { chat: [id] } }));
  const result = await artifactsUsage({ account: 'main', refresh: true }, { ...rpc, now: () => Date.parse(date), readCache: () => ({}), writeCache: () => {},
    readAccountState: () => null, readSelectionConfig: () => ({ thresholds: {} }), readIndex: () => ({ byArtifact: {} }), readSessionQuota: async () => null,
    frameRequest: async (_, method, path) => { calls.push(path); return calls.length === 1 ? { artifacts: rows.slice(0, 2), next_page_token: 'next' } : { artifacts: rows.slice(2) }; },
    ccrRequest: async () => ({ data: [{ created_at: date, payload: { message: { content: [{ type: 'tool_use', name: 'Artifact', input: { action: 'publish' } }] } } }] }) });
  assert.deepEqual(calls, ['/api/frame/artifacts?rel=mine&limit=100', '/api/frame/artifacts?rel=mine&limit=100&page_token=next']);
  assert.equal(result.accounts[0].publishes, 6);
});
