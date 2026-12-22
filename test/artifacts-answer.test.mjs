import test from 'node:test';
import assert from 'node:assert/strict';
import { ArtifactsHttpError } from '../src/artifacts/api.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';
import { projectRequiredActions } from '../src/artifacts/turn.mjs';
import { waitForArtifactTurn } from '../src/artifacts/generation-wait.mjs';
import { buildToolEvent } from '../src/history.mjs';
import { withRpcPage } from '../src/operation-pages.mjs';
import { resolveAccountFor } from '../src/account-routing.mjs';
import { ACCOUNTS, resolveAccount } from '../src/accounts.mjs';
import { ARTIFACTS_IMPL } from '../src/tools.mjs';

const projectId = 'demo';
const questions = [
  { question: 'Size?', header: 'Dimensions', kind: 'choice', options: [{ label: 'S', description: 'Small', private: 'secret' }] },
  { question: 'Colors?', multiSelect: true, extra: 'secret' },
];
const ask = { tool_name: 'AskUserQuestion', tool_use_id: 'u1', request_id: '', input: { questions } };
const second = { ...ask, tool_use_id: 'u2', request_id: ' r2 ', input: { questions: questions.slice(0, 1) } };
const bash = { tool_name: 'Bash', tool_use_id: 'b', request_id: 'rb', input: { command: 'secret' } };
const metadata = { tool_use_id: 'u1', suppressed_request_id: ' r1 ' };
const args = { projectId, answers: { 'Size?': ' custom ', 'Colors?': [' blue ', 'red'] } };
const tool = 'artifact_answer';
const answer = ARTIFACTS_IMPL[tool];

function fixture({ chat = false, rows = [ask], events = [], stuck = false, failure } = {}) {
  const entry = { lastSubmitSignature: 'original', ...(chat ? { surface: 'chat', chatId: 'conversation' } : { sessionId: 'worker' }) };
  const state = { worker_status: 'requires_action', status_bucket: 'blocked', requires_action_details_list: rows,
    external_metadata: { pending_actions: [metadata] } };
  const posts = [], reads = [], updates = [], monitors = [];
  let clock = 0;
  const deps = {
    ensureSession: async () => ({}), withRpcPage: (_, fn) => fn({}), env: {}, logEvent: () => {},
    readIndex: () => ({ byArtifact: { demo: entry } }), updateEntry: (id, patch) => updates.push([id, patch]),
    readChatMessages: async () => [], findChatWorkspace: async () => ({ id: 'workspace' }),
    readManifest: async () => ({ updatedAt: 0, files: [{ path: 'project/main.html', size: 1, sha256: 'hash' }] }),
    signature: () => 'new', randomUUID: () => 'uuid', now: () => clock, delay: async (ms) => { clock += ms; },
    monitorUntilSettled: (id) => monitors.push(id), waitForArtifactTurn: () => assert.fail('unexpected wait'),
    ccrRequest: async (_, path, method = 'GET', body) => {
      if (method === 'POST') {
        posts.push({ path, body });
        if (failure) throw failure;
        return { results: [{ event_id: 'uuid', sequence_num: '31' }] };
      }
      reads.push(path);
      if (path.includes('/events')) return { data: events, next_cursor: 'unused' };
      return posts.length && !stuck ? { worker_status: 'running', requires_action_details_list: [] } : state;
    },
  };
  return { deps, state, posts, reads, updates, monitors };
}

test('only questions expose whitelisted values and matched request ids', () => {
  const session = { external_metadata: { pending_action: metadata, pending_actions: [{ ...metadata, tool_use_id: 'other' }] } };
  const [first, direct, ...other] = projectRequiredActions([ask, second, bash, { type: 'replace_artifact', token: 'secret' }, {}], session);
  assert.deepEqual(first, { type: 'unknown', toolName: 'AskUserQuestion', fields: Object.keys(ask).sort(),
    requestId: 'r1', toolUseId: 'u1', questions: [
      { question: 'Size?', header: 'Dimensions', kind: 'choice', multiSelect: false, options: [{ label: 'S', description: 'Small' }] },
      { question: 'Colors?', multiSelect: true, options: [] },
    ] });
  assert.equal(direct.requestId, 'r2');
  assert.deepEqual(other, [{ type: 'unknown', toolName: 'Bash', fields: Object.keys(bash).sort() },
    { type: 'replace_artifact', fields: ['token', 'type'] }, { type: 'unknown', fields: [] }]);
});

for (const chat of [false, true]) for (const mixed of [false, true]) {
  test(`published files do not hide questions (chat=${chat}, mixed=${mixed})`, async () => {
    const f = fixture({ chat, rows: mixed ? [bash, ask] : [ask] });
    const result = await artifactsCheck({ projectId, waitSec: 30 }, f.deps);
    assert.equal(result.status, 'awaiting_input');
    assert.equal(result.waitedSec, 0);
    assert.equal(result.fileCount, 1);
    assert.equal(result.progress.changedFromSubmit, true);
    assert.deepEqual(result.requiresAction.map((item) => [item.requestId, item.questions[0].question]), [['r1', 'Size?']]);
    assert.equal(f.reads.length, 1);
    assert.equal(f.posts.length, Number(mixed));
    if (mixed) {
      assert.deepEqual(result.autoApproved, ['Bash']);
      assert.deepEqual(f.posts[0].body.events.filter((e) => e.payload.type === 'control_response').map((e) => e.payload.response.request_id), ['rb']);
    }
  });
}

test('chat sends verbatim questions once, confirms clearance and caches only the workspace', async () => {
  const f = fixture({ chat: true });
  const result = await answer(args, f.deps);
  assert.deepEqual(f.posts, [{ path: '/v1/code/sessions/workspace/events', body: { events: [{ payload: {
    type: 'control_response', uuid: 'uuid', response: { subtype: 'success', request_id: 'r1', response: {
      toolUseID: 'u1', behavior: 'allow', updatedInput: { questions, answers: { 'Size?': 'custom', 'Colors?': ['blue', 'red'] } },
      tool_name: 'AskUserQuestion', toolName: 'AskUserQuestion',
    } },
  } }] } }]);
  assert.deepEqual(result, { backend: 'artifacts', projectId, surface: 'chat', chatId: 'conversation', workspaceSessionId: 'workspace',
    requestId: 'r1', toolUseId: 'u1', questionCount: 2, answered: true, confirmed: true, submitted: true, pending: true,
    status: 'generating', eventId: 'uuid', sequenceNum: '31', url: 'https://claude.ai/chat/conversation?artifact=demo' });
  assert.deepEqual(f.reads, Array(2).fill('/v1/code/sessions/workspace'));
  assert.deepEqual(f.updates, [[projectId, { workspaceSessionId: 'workspace' }]]);
  assert.deepEqual(f.monitors, [projectId]);
  const event = buildToolEvent({ tool, args, result });
  assert.equal(event.sessionId, null);
  assert.equal(event.result.confirmed, true);
  assert.doesNotMatch(JSON.stringify(event), privateText);
});

test('cowork selects the requested pending row and accepts shorthand', async () => {
  const f = fixture({ rows: [ask, second] });
  const result = await answer({ projectId, requestId: 'r2', answers: '[No preference]' }, f.deps);
  assert.equal(result.sessionId, 'worker');
  assert.equal(result.requestId, 'r2');
  assert.deepEqual(f.posts[0].body.events[0].payload.response.response.updatedInput.answers, { 'Size?': '[No preference]' });
  assert.deepEqual(f.updates, []);
});

test('cowork uses one newest-first fallback page and wraps ordered multi-select strings', async () => {
  const event = (request_id, tool_name) => ({ payload: { type: 'control_request', request_id,
    request: { subtype: 'can_use_tool', tool_name, tool_use_id: 'u2' } } });
  const f = fixture({ rows: [{ ...ask, tool_use_id: 'u2' }], events: [event('other', 'Bash'), event('new', ask.tool_name), event('old', ask.tool_name)] });
  const result = await answer({ projectId, answers: ['small', ' blue '] }, f.deps);
  assert.equal(result.requestId, 'new');
  assert.deepEqual(f.reads.filter((p) => p.includes('/events')), ['/v1/code/sessions/worker/events?limit=100']);
  assert.deepEqual(f.posts[0].body.events[0].payload.response.response.updatedInput.answers, { 'Size?': 'small', 'Colors?': ['blue'] });
});

for (const timedOut of [false, true]) test(`wait preserves the original baseline and answer flags (timeout=${timedOut})`, async () => {
  const f = fixture();
  f.deps.waitForArtifactTurn = async (_, turn) => {
    assert.equal(turn.baseline, 'original');
    return { status: timedOut ? 'generating' : 'done', answered: false, timedOut };
  };
  const result = await answer({ ...args, wait: true }, f.deps);
  assert.equal(result.answered, true);
  assert.equal(result.confirmed, true);
  assert.equal(result.status, timedOut ? 'generating' : 'done');
  if (!timedOut) assert.notEqual(result.pending, true);
  assert.deepEqual(f.monitors, timedOut ? [projectId] : []);
});

test('waiting forwards the next pending question', async () => {
  const requiresAction = projectRequiredActions([second]);
  const result = await waitForArtifactTurn({}, { projectId, timeoutMs: 10 }, {
    artifactsCheck: async () => ({ status: 'awaiting_input', requiresAction, files: [] }),
  });
  assert.deepEqual(result.requiresAction, requiresAction);
});

const privateText = /Size\?|Colors\?|Dimensions|custom|secret/;
for (const [reason, answers] of [['shorthand', 'custom'], ['length', ['custom']], ['single array', [['custom'], 'red']],
  ['empty multi', ['custom', []]], ['empty string', ['custom', [' ']]], ['missing', { 'Size?': 'custom' }],
  ['unknown', { ...args.answers, secret: 'custom' }]]) test(`invalid ${reason} is rejected without recording prose`, async () => {
  const f = fixture();
  await assert.rejects(answer({ projectId, answers }, f.deps), (error) => {
    if (['missing', 'unknown'].includes(reason)) assert.match(error.message, /Size\?.*Colors\?.*No preference/);
    assert.match(error.historyMessage, /^answer_invalid/);
    assert.doesNotMatch(JSON.stringify(buildToolEvent({ tool, args, error })), privateText);
    return true;
  });
  assert.equal(f.posts.length, 0);
});

for (const [rows, bucket, requestId, message] of [
  [[], 'completed', undefined, /idle.*completed/], [[], 'blocked', undefined, /artifact_iterate/],
  [[bash], 'blocked', undefined, /Bash.*https:/], [[ask, second], 'blocked', undefined, /r1.*Dimensions.*r2/],
  [[ask, second], 'blocked', 'wrong', /r1.*Dimensions.*r2/], [[ask], 'blocked', 'wrong', /r1/],
  [[{ ...ask, tool_use_id: 'missing' }], 'blocked', undefined, /missing.*https:/],
]) test(`selection failure ${message} (${requestId}) never sends or logs prose`, async () => {
  const f = fixture({ rows });
  Object.assign(f.state, { status_bucket: bucket, worker_status: 'idle' });
  await assert.rejects(answer({ ...args, requestId }, f.deps), (error) => {
    assert.match(error.message, message);
    assert.match(error.historyMessage, /^answer_/);
    assert.doesNotMatch(JSON.stringify(buildToolEvent({ tool, args, error })), privateText);
    return true;
  });
  assert.equal(f.posts.length, 0);
});

test('overlapping answers reject before a second POST', async () => {
  const f = fixture();
  const first = answer(args, f.deps);
  await assert.rejects(answer(args, f.deps), /in progress/);
  await first;
  assert.equal(f.posts.length, 1);
});

for (const status of [400, 422]) test(`HTTP ${status} echo stays private and only expired 400 maps to check`, async () => {
  const failure = new ArtifactsHttpError(status, '/events', 'control_response_stale: Size? custom');
  const f = fixture({ failure });
  await assert.rejects(answer(args, f.deps), (error) => {
    if (status === 400) assert.match(error.message, /expired.*artifact_check/);
    else assert.equal(error.message, failure.message);
    const event = buildToolEvent({ tool, args, error });
    assert.match(event.error, new RegExp(`^answer_http_${status}`));
    assert.doesNotMatch(JSON.stringify(event), privateText);
    return true;
  });
  assert.equal(f.posts.length, 1);
});

test('confirmation timeout does not resend or wait; history inherits the original turn and keeps only codes', async () => {
  const f = fixture({ stuck: true });
  const create = buildToolEvent({ tool: 'artifact_create', result: { projectId } });
  const result = await answer({ ...args, wait: true }, { ...f.deps, confirmTimeoutMs: 1000 });
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.monitors, []);
  assert.equal(result.status, 'awaiting_input');
  assert.equal(result.pending, false);
  assert.equal(result.sequenceNum, '31');
  assert.match(result.problem, /^answer_confirmation_timeout:.*artifact_check/);
  const event = buildToolEvent({ tool, args, result });
  const check = buildToolEvent({ tool: 'artifact_check', args: { projectId }, result: {
    requiresAction: projectRequiredActions([ask, second]), problem: 'need_input: Size?',
  } });
  assert.equal(event.attemptId, create.attemptId);
  assert.equal(check.attemptId, create.attemptId);
  assert.equal(event.result.answered, true);
  assert.equal(event.result.confirmed, false);
  assert.equal(event.result.confirmationTimedOut, true);
  assert.equal(event.result.questionCount, 2);
  assert.equal(event.result.problem, 'answer_confirmation_timeout');
  assert.deepEqual(check.result, { questionCount: 3, problem: 'need_input' });
  assert.doesNotMatch(JSON.stringify([check, event]), privateText);
});

test('answers use the indexed account', () => {
  const account = Object.keys(ACCOUNTS).find((name) => name !== resolveAccount());
  const readIndex = () => ({ byArtifact: { demo: { account } } });
  assert.equal(resolveAccountFor(tool, args, { readIndex }), account);
});

for (const recovers of [true, false]) for (const broken of ['error', 'empty body']) test(`a failed confirmation read (${broken}) never reports the sent answer as failed (recovers=${recovers})`, async () => {
  const f = fixture({ chat: true });
  const { ccrRequest } = f.deps;
  let failures = 0;
  f.deps.ccrRequest = async (scoped, path, method, body) => {
    if (f.posts.length && method !== 'POST' && (!recovers || failures === 0)) {
      failures += 1;
      if (broken === 'error') throw new Error('network');
      return null;
    }
    return ccrRequest(scoped, path, method, body);
  };
  const result = await answer(args, f.deps);
  assert.ok(failures > 0);
  assert.equal(f.posts.length, 1);
  assert.deepEqual([result.answered, result.confirmed, result.status],
    recovers ? [true, true, 'generating'] : [true, false, 'awaiting_input']);
});

test('a stale question in an idle chat session is refused before any POST', async () => {
  const f = fixture({ chat: true });
  Object.assign(f.state, { worker_status: 'idle', status_bucket: 'review_ready' });
  await assert.rejects(answer(args, f.deps), (error) => error.historyMessage === 'answer_invalid: not_pending' && /artifact_iterate/.test(error.message));
  assert.equal(f.posts.length, 0);
});

// The real page helper repeats its callback on a second page when the first one dies.
function withRealPages(f) {
  const tab = () => ({ url: () => 'https://claude.ai/chat', isClosed: () => false });
  const tabs = [tab(), tab(), tab()];
  f.deps.ensureSession = async () => ({ page: tabs[0], browser: { contexts: () => [{ pages: () => tabs }] } });
  f.deps.withRpcPage = withRpcPage;
  return f;
}

for (const [name, failure] of [['lost page', new Error('Target page, context or browser has been closed')],
  ['timeout', new Error('signal timed out')], ['HTTP 502', new ArtifactsHttpError(502, '/events', 'Size? custom')]]) {
  for (const stuck of [false, true]) test(`${name} during the POST never sends twice (still pending=${stuck})`, async () => {
    const f = withRealPages(fixture({ chat: true, failure, stuck }));
    const result = await answer(args, f.deps);
    assert.equal(f.posts.length, 1);
    assert.deepEqual([result.answered, result.confirmed, result.status],
      stuck ? [false, false, 'awaiting_input'] : [true, true, 'generating']);
    assert.deepEqual(f.monitors, stuck ? [] : [projectId]);
    if (!stuck) return;
    assert.equal(result.confirmationTimedOut, true);
    const event = buildToolEvent({ tool, args, result });
    assert.equal(event.result.problem, 'answer_delivery_unknown');
    assert.doesNotMatch(JSON.stringify(event), privateText);
  });
}

test('a page lost while waiting repeats the wait, never the answer', async () => {
  const f = withRealPages(fixture({ chat: true }));
  let waits = 0;
  f.deps.waitForArtifactTurn = async () => {
    waits += 1;
    if (waits === 1) throw new Error('Target closed');
    return { status: 'done', answered: false };
  };
  const result = await answer({ ...args, wait: true }, f.deps);
  assert.deepEqual([waits, f.posts.length, result.status, result.answered], [2, 1, 'done', true]);
});

for (const failure of [new ArtifactsHttpError(502, '/chat', 'Size? custom'), new Error('network')]) {
  test(`a failed wait (${failure.name}) keeps the confirmed answer and starts the monitor`, async () => {
    const f = withRealPages(fixture({ chat: true }));
    f.deps.waitForArtifactTurn = async () => { throw failure; };
    const result = await answer({ ...args, wait: true }, f.deps);
    assert.deepEqual([result.answered, result.confirmed, result.pending, result.status], [true, true, true, 'generating']);
    assert.equal(f.posts.length, 1);
    assert.deepEqual(f.monitors, [projectId]);
    const event = buildToolEvent({ tool, args, result });
    assert.equal(event.ok, true);
    assert.equal(event.result.problem, 'answer_wait_failed');
    assert.doesNotMatch(JSON.stringify([result.problem, event]), privateText);
  });
}
