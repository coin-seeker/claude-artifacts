import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureSession } from '../session.mjs';
import { withRpcPage } from '../operation-pages.mjs';
import { logEvent } from '../log.mjs';
import { ccrRequest, ArtifactsHttpError } from './api.mjs';
import { readIndex, updateEntry } from './index-store.mjs';
import { artifactUrl } from './listing.mjs';
import { getManifest, artifactSignature } from './manifest.mjs';
import { resolveArtifactSurface, findChatWorkspace, chatIdle } from './chat-turn.mjs';
import { resolvePendingRequestId, projectQuestions } from './turn.mjs';
import { monitorUntilSettled, waitForArtifactTurn } from './generation-wait.mjs';
import { isLiveContent } from './types.mjs';

const ANSWER_DEPS = {
  ensureSession, withRpcPage, ccrRequest, resolveArtifactSurface, findChatWorkspace, updateEntry, readIndex,
  getManifest, artifactSignature, monitorUntilSettled, waitForArtifactTurn, delay, now: Date.now, randomUUID,
  logEvent, confirmTimeoutMs: 15_000, confirmPollMs: 500,
};
const answeringProjects = new Set();

function invalid(code, message) {
  return Object.assign(new Error(message), { historyMessage: `answer_invalid: ${code}` });
}

function answerString(value) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('value', 'Each answer must be a non-empty string');
  return value.trim();
}

function normalizeAnswers(questions, answers) {
  if (!Array.isArray(questions) || !questions.length || questions.some((q) => typeof q?.question !== 'string' || !q.question.trim())) {
    throw invalid('questions', 'No readable AskUserQuestion questions; check the artifact in claude.ai');
  }
  const keys = questions.map((q) => q.question);
  if (new Set(keys).size !== keys.length) throw invalid('duplicate_question', 'Duplicate question text cannot be answered unambiguously');
  const ordered = typeof answers === 'string' ? [answers] : answers;
  if (Array.isArray(ordered)) {
    if (ordered.length !== keys.length) throw invalid('length', `Expected ${keys.length} answers in question order; a string requires exactly one question`);
  } else {
    if (typeof ordered !== 'object') throw invalid('shape', 'answers must be a question map, an ordered array or a string');
    const unknown = Object.keys(ordered).some((key) => !keys.includes(key));
    if (unknown || keys.some((key) => !Object.hasOwn(ordered, key))) {
      throw invalid(unknown ? 'unknown_question' : 'missing_question',
        `${unknown ? 'Unknown' : 'Missing'} question key. Expected exact questions: ${JSON.stringify(keys)}. Use "[No preference]" to skip.`);
    }
  }
  return Object.fromEntries(questions.map(({ question, multiSelect }, index) => {
    const value = Array.isArray(ordered) ? ordered[index] : ordered[question];
    if (multiSelect !== true) return [question, answerString(value)];
    const choices = Array.isArray(value) ? value : [value];
    if (!choices.length) throw invalid('empty_multi', 'A multi-select answer requires at least one choice');
    return [question, choices.map(answerString)];
  }));
}

async function selectQuestion(session, { requestId, url, chat }, readEvents) {
  // artifact_check ignores the stale list an idle chat session can keep. The server accepts replays, so
  // answering such a row would inject a late response into a finished turn.
  if (chat && session.requires_action_details_list?.length && chatIdle([], session)) {
    throw invalid('not_pending', `The turn has already ended; use artifact_iterate for changes: ${url}`);
  }
  const actions = session.requires_action_details_list ?? [];
  const pending = actions.filter((row) => row?.tool_name === 'AskUserQuestion');
  if (!pending.length) {
    const action = actions[0];
    if (actions.length) throw invalid('other_action', `Pending action ${action?.tool_name ?? action?.type ?? 'unknown'} is not AskUserQuestion: ${url}`);
    if (session.status_bucket === 'blocked') throw invalid('blocked', `Use artifact_iterate to answer a post-turn question: ${url}`);
    throw invalid('not_pending', `No pending AskUserQuestion (${session.worker_status}/${session.status_bucket}): ${url}`);
  }
  const candidates = pending.map((item) => ({ item, id: resolvePendingRequestId(item, session) }));
  // A single newest-first page serves every unresolved row. Checks never need this read.
  let events;
  for (const candidate of candidates) {
    const useId = candidate.item.tool_use_id;
    if (typeof useId !== 'string' || !useId.trim()) throw invalid('tool_use_id', `Missing tool_use_id: ${url}`);
    if (candidate.id) continue;
    events ??= (await readEvents()).data;
    const match = events.find(({ payload }) => payload?.type === 'control_request'
      && payload.request?.subtype === 'can_use_tool' && payload.request.tool_name === 'AskUserQuestion'
      && payload.request.tool_use_id === useId && typeof payload.request_id === 'string' && payload.request_id.trim());
    candidate.id = match?.payload.request_id.trim() ?? null;
  }
  if (candidates.length === 1 && !candidates[0].id) {
    throw invalid('unresolved', `Cannot resolve requestId for tool_use_id ${pending[0].tool_use_id}: ${url}`);
  }
  const selected = requestId === undefined && candidates.length === 1 ? candidates[0]
    : candidates.find(({ id }) => id && id === requestId);
  if (selected) return selected;
  const options = candidates.map(({ id, item }) => {
    const titles = projectQuestions(item.input).map((q) => q.header ?? q.question);
    return `${id ?? `unresolved tool_use_id ${item.tool_use_id}`}: ${titles.join(', ')}`;
  });
  throw invalid('request_id', `Specify a matching requestId. Pending: ${options.join('; ')}. ${url}`);
}

async function sendAnswer(post, payload) {
  try {
    return await post({ events: [{ payload }] });
  } catch (error) {
    if (!(error instanceof ArtifactsHttpError) || error.status !== 400) throw error;
    const code = error.message.match(/\bcontrol_response_(?:replayed|stale|unknown_request|historical_replay)\b/)?.[0];
    if (!code) throw error;
    throw Object.assign(new Error(`Question expired (${code}); run artifact_check before answering again`, { cause: error }),
      { historyMessage: `answer_http_400: ${code}` });
  }
}

async function confirmClearance(readSession, toolUseId, deps) {
  const deadline = deps.now() + deps.confirmTimeoutMs;
  while (deps.now() < deadline) {
    await deps.delay(Math.min(deps.confirmPollMs, deadline - deps.now()));
    let state;
    try {
      state = await readSession();
    } catch (error) {
      // The answer is already sent, so a failed read means "not confirmed yet", never "answer failed".
      deps.logEvent('artifacts.answer_confirm_read_failed', { error: error?.name ?? 'Error' });
      continue;
    }
    if (!state.requires_action_details_list?.some((row) => row?.tool_use_id === toolUseId)) return true;
  }
  return false;
}

async function answerOnPage(scoped, args, deps) {
  const { projectId } = args;
  const surface = await deps.resolveArtifactSurface(scoped, projectId, deps);
  const { entry, sessionId, chatId } = surface;
  const url = artifactUrl(projectId, sessionId, chatId);
  const chat = surface.surface === 'chat';
  let workspaceSessionId = surface.workspaceSessionId ?? entry?.workspaceSessionId;
  if (chat && !workspaceSessionId) {
    workspaceSessionId = (await deps.findChatWorkspace(scoped, chatId, deps))?.id;
    if (!workspaceSessionId) throw invalid('workspace', `No chat workspace session found: ${url}`);
    deps.updateEntry(projectId, { workspaceSessionId });
  }
  const path = `/v1/code/sessions/${encodeURIComponent(chat ? workspaceSessionId : sessionId)}`;
  const readSession = () => deps.ccrRequest(scoped, path);
  const { item, id } = await selectQuestion(await readSession(), { requestId: args.requestId, url, chat },
    () => deps.ccrRequest(scoped, `${path}/events?limit=100`));
  const questions = item.input?.questions;
  const answers = normalizeAnswers(questions, args.answers);
  const toolUseId = item.tool_use_id;
  const payload = {
    type: 'control_response', uuid: deps.randomUUID(),
    response: { subtype: 'success', request_id: id, response: {
      toolUseID: toolUseId, behavior: 'allow', updatedInput: { questions, answers },
      tool_name: 'AskUserQuestion', toolName: 'AskUserQuestion',
    } },
  };
  // The server can accept replays. Never retry the POST, even if confirmation times out.
  const receipt = await sendAnswer((body) => deps.ccrRequest(scoped, `${path}/events`, 'POST', body), payload);
  const sent = receipt?.results?.[0];
  const base = {
    backend: 'artifacts', projectId, surface: surface.surface, ...(chat ? { chatId, workspaceSessionId } : { sessionId }),
    requestId: id, toolUseId, questionCount: questions.length, submitted: true, url,
    eventId: sent?.event_id ?? payload.uuid, sequenceNum: sent?.sequence_num ?? null,
  };
  if (!await confirmClearance(readSession, toolUseId, deps)) {
    return { ...base, answered: true, confirmed: false, confirmationTimedOut: true, pending: false, status: 'awaiting_input',
      problem: `answer_confirmation_timeout: control_response was accepted by server but pending question did not clear within ${deps.confirmTimeoutMs / 1000}s; poll artifact_check before retrying` };
  }
  if (args.wait !== true) {
    deps.monitorUntilSettled(projectId);
    return { ...base, answered: true, confirmed: true, pending: true, status: 'generating' };
  }
  const settled = await deps.waitForArtifactTurn(scoped, {
    projectId, baseline: entry?.lastSubmitSignature, liveContent: isLiveContent(surface.artifactType), timeoutMs: args.timeoutMs ?? 240_000,
  }, deps);
  if (settled.timedOut) deps.monitorUntilSettled(projectId);
  return { ...base, ...settled, answered: true, confirmed: true };
}

export async function artifactsAnswer(args = {}, overrides = {}) {
  const projectId = typeof args.projectId === 'string' && args.projectId.trim();
  if (!projectId) throw invalid('project_id', 'projectId is required');
  if (args.answers == null) throw invalid('answers', 'answers is required');
  if (args.timeoutMs !== undefined && (!Number.isSafeInteger(args.timeoutMs) || args.timeoutMs < 0)) {
    throw invalid('timeout', 'timeoutMs must be a non-negative integer');
  }
  if (answeringProjects.has(projectId)) throw invalid('in_progress', 'An answer is already in progress for this project');
  answeringProjects.add(projectId);
  try {
    const deps = { ...ANSWER_DEPS, ...overrides };
    const session = await deps.ensureSession({ visible: false });
    return await deps.withRpcPage(session, (page) => answerOnPage({ ...session, page }, { ...args, projectId }, deps));
  } catch (error) {
    // HTTP details and validation messages may quote the questions or answers.
    if (error instanceof Error) error.historyMessage ??= error instanceof ArtifactsHttpError ? `answer_http_${error.status}` : 'answer_failed';
    throw error;
  } finally {
    answeringProjects.delete(projectId);
  }
}
