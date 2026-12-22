import { setTimeout as delay } from 'node:timers/promises';
import { homeUrl } from '../backend.mjs';
import { artifactUrl } from './listing.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Docs and Sheets land on /artifact/<short>, and the type create response names neither id. The page then
// creates the conversation with both of them in its request body (measured 2026-12-22).
export function parseConversationRequest(body) {
  const chatId = body?.uuid;
  const projectId = body?.started_with_artifact?.artifact_uuid;
  if (![chatId, projectId].every((id) => typeof id === 'string' && UUID.test(id))) return null;
  return { surface: 'chat', sessionId: null, chatId, projectId };
}

function createdConversation(response, slug) {
  const request = response.request();
  if (request.method() !== 'POST' || !/^\/api\/organizations\/[^/]+\/chat_conversations$/.test(designUrl(response.url())?.pathname ?? '')) return null;
  try {
    const body = JSON.parse(request.postData() ?? 'null');
    return body?.started_with_artifact?.type_id === slug ? parseConversationRequest(body) : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function designUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://claude.ai' ? url : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

// Independent of the session path: failed navigation polling must still be able to clean up.
export function artifactIdFromUrl(value) {
  const id = designUrl(value)?.searchParams.get('artifact');
  return id && UUID.test(id) ? id : null;
}

export function parseDesignLocation(value) {
  const url = designUrl(value);
  const projectId = artifactIdFromUrl(value);
  if (!url || !projectId) return null;
  const cowork = /^\/cowork\/(cse_[A-Za-z0-9]+)$/.exec(url.pathname);
  if (cowork) return { surface: 'cowork', sessionId: cowork[1], chatId: null, projectId };
  const chat = /^\/chat\/([^/]+)$/.exec(url.pathname);
  if (chat && UUID.test(chat[1])) return { surface: 'chat', sessionId: null, chatId: chat[1], projectId };
  return null;
}

export async function poll(read, message, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error(typeof message === 'function' ? message() : message);
}

// Home cards carry an icon-font glyph and a newline (U+E0B8, 2026-10-25). Keep older aria-labels working.
function clickHomeCard(page, labels, ariaLabels = []) {
  return page.evaluate(({ labels, ariaLabels }) => {
    const label = (element) => String(element.innerText ?? '').replace(/[\uE000-\uF8FF]/g, '').trim();
    const usable = (element) => element.getClientRects().length && !element.disabled;
    const buttons = [...document.querySelectorAll('button')].filter(usable);
    const button = buttons.find((element) => labels.includes(label(element)))
      ?? buttons.find((element) => ariaLabels.includes(element.getAttribute('aria-label')));
    if (!button) return false;
    button.click();
    return true;
  }, { labels, ariaLabels });
}

// A home card click first routes to a client placeholder id, then replaces it with the id returned by
// POST /api/frame/types/<type>/create about 0.7 s later (2026-12-05). Only accept stable server ids.
const PLACEHOLDER_ARTIFACT = /^a57e1d00-0000-/i;
// Five concurrent tabs delayed the home cards by 2.4–29.1 s on 2026-12-06.
const HOME_CARD_TIMEOUT_MS = 90_000;
export function createdLocation(page, message) {
  let previous = null;
  return poll(() => {
    const location = parseDesignLocation(page.url());
    if (!location || PLACEHOLDER_ARTIFACT.test(location.projectId)) { previous = null; return null; }
    if (previous === location.projectId) return location;
    previous = location.projectId;
    return null;
  }, message);
}

export async function openNewDesign(page) {
  await page.goto(homeUrl(), { waitUntil: 'domcontentloaded' });
  await poll(() => clickHomeCard(page, ['Design', '디자인'], ['Design, New', '디자인, 신규']), 'New Design card unavailable', HOME_CARD_TIMEOUT_MS);
  return createdLocation(page, 'New Design artifact URL unavailable');
}

export async function openNewDesignSystem(page) {
  await page.goto('https://claude.ai/artifacts/design', { waitUntil: 'domcontentloaded' });
  await poll(() => clickHomeCard(page, ['Design System', '디자인 시스템']), 'New Design System card unavailable', HOME_CARD_TIMEOUT_MS);
  return createdLocation(page, 'New Design System URL unavailable');
}

export function clickTemplate(page, labels) {
  return poll(() => page.evaluate((names) => {
    const item = [...document.querySelectorAll('[role=menu][data-open] [role=menuitem]')].find((element) => {
      const first = element.innerText.replace(/[\uE000-\uF8FF]/g, '').trim().split('\n')[0].trim();
      return names.includes(first.replace(/\s*\(베타\)$/, ''));
    });
    if (!item) return false;
    item.click();
    return true;
  }, labels), `Artifact template unavailable: ${labels[0]}`);
}

export async function openTemplateChat(page, info, click) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.ok() && createdConversation(res, info.slug) !== null),
    click(),
  ]);
  const created = createdConversation(response, info.slug);
  await page.goto(artifactUrl(created.projectId, null, created.chatId), { waitUntil: 'domcontentloaded' });
  return created;
}

export async function waitForInput(page) {
  await poll(() => page.evaluate(() => !!document.querySelector('[data-testid=chat-input]')), 'Design composer input unavailable');
}

export async function openDesignSession(page, sessionId, projectId) {
  const location = typeof sessionId === 'object' && sessionId !== null ? sessionId : { sessionId, projectId };
  await page.goto(artifactUrl(projectId ?? location.projectId, location.sessionId, location.chatId), { waitUntil: 'domcontentloaded' });
  await waitForInput(page);
  return parseDesignLocation(page.url());
}
