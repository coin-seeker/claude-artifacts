import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withOperationPage } from '../operation-pages.mjs';
import { sanitizeName } from '../helpers.mjs';

const defaults = new Map([
  ['3d', ['stl', '3mf', 'step']], ['slides', ['pptx', 'pdf']], ['doc', ['md', 'docx']], ['sheet', ['csv', 'xlsx']],
]);
const labels = { stl: 'STL', '3mf': '3MF', step: 'STEP', zip: 'ZIP', pptx: 'PowerPoint', pdf: 'PDF', md: 'Markdown', docx: 'Word', csv: 'CSV', xlsx: 'Excel' };

export const isExportFile = (name) => Object.hasOwn(labels, name.slice(name.lastIndexOf('.') + 1).toLowerCase());

export function exportFormats(type, requested) {
  if (requested === false) return [];
  if (requested === undefined) return defaults.get(type) ?? [];
  if (!Array.isArray(requested) || requested.some((format) => typeof format !== 'string' || !format.trim())) {
    throw new TypeError('exports must be false or an array of format names');
  }
  return [...new Set(requested.map((format) => format.trim().toLowerCase()))];
}

// 2026-12-22: these downloads are blob anchors inside frames, not Playwright download events.
export function exportCaptureHook() {
  const captures = window.__artifactExports = [];
  const blobs = new Map();
  const create = URL.createObjectURL;
  URL.createObjectURL = function (blob) {
    const url = create.call(this, blob);
    blobs.set(url, blob);
    return url;
  };
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = function (url) {
    blobs.delete(url);
    return revoke.call(this, url);
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    const blob = blobs.get(this.href);
    if (blob && this.download) captures.push({ name: this.download, blob });
    else return click.call(this);
  };
}

async function readCapture(format) {
  const queue = window.__artifactExports;
  const item = queue?.find((entry) => entry.name.toLowerCase().endsWith(`.${format}`));
  if (!item) return null;
  queue.splice(queue.indexOf(item), 1);
  const bytes = new Uint8Array(await item.blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { name: item.name, b64: btoa(binary) };
}

// Korean UI measured 2026-12-22; English controls are unverified best-effort fallbacks.
function clickControl({ pattern, dialog, dismiss = false }) {
  const visible = (element) => element.getClientRects().length && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
  // After a print format the 3D app leaves "How to print" on top of the next export dialog (2026-12-22),
  // so prefer the dialog that names this format over the topmost one.
  const dialogs = dialog ? [...document.querySelectorAll('[role=dialog],dialog')].filter(visible) : [];
  const root = dialog ? dialogs.find((element) => element.innerText.includes(dialog)) ?? dialogs.at(-1) : document;
  if (!root) return false;
  const target = [...root.querySelectorAll('button,[role^=menuitem]')].find((element) => {
    if (!visible(element)) return false;
    const label = `${element.getAttribute('aria-label') || ''} ${element.innerText || ''}`.replace(/[\uE000-\uF8FF]/g, '').trim();
    return new RegExp(pattern, 'i').test(label);
  });
  if (!target) return false;
  const expanded = target.getAttribute('aria-expanded') === 'true';
  if (dismiss ? expanded : !expanded) target.click();
  return true;
}

const share = '^(공유|Share)(?:[, .]|$)';
async function ready(read, signal) {
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (value) return value;
    await delay(200, undefined, { signal });
  }
}

async function captureFormat(page, format, signal) {
  // A tab behind another one stops drawing, and menus opened there can hang (measured 2026-12-22).
  await page.bringToFront?.();
  const click = (pattern) => ready(() => page.evaluate(clickControl, { pattern }), signal);
  await click(share);
  await click('^(내보내기|Export)');
  if (format === 'zip') await click('^(더 많은 형식|More formats)');
  await click(`^${labels[format]}`);
  if (format === 'pptx') await click('^(기본 글꼴|Default font|Standard font)');
  let confirmed = false;
  return ready(async () => {
    for (const frame of page.frames()) {
      signal.throwIfAborted();
      const capture = await frame.evaluate(readCapture, format).catch(() => null);
      if (capture) return capture;
      if (!confirmed && frame !== page.mainFrame()) {
        signal.throwIfAborted();
        confirmed = await frame.evaluate(clickControl, { pattern: '^(다운로드|Download)', dialog: labels[format] }).catch(() => false);
      }
    }
    return null;
  }, signal);
}

async function bounded(ms, run) {
  if (ms <= 0) throw new Error('Export time budget exhausted');
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Export timed out after ${ms} ms`);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try { return await Promise.race([run(controller.signal), timeout]); }
  finally { clearTimeout(timer); }
}

async function saveCapture(root, format, capture) {
  const name = sanitizeName(path.basename(capture.name.replaceAll('\\', '/')));
  if (!name.toLowerCase().endsWith(`.${format}`)) throw new Error(`Expected a .${format} download`);
  const bytes = Buffer.from(capture.b64, 'base64');
  if (!bytes.length) throw new Error('Empty export');
  const rel = `exports/${name}`;
  await mkdir(path.join(root, 'exports'), { recursive: true });
  await writeFile(path.join(root, rel), bytes);
  return { path: rel, bytes: bytes.length, format };
}

export async function exportArtifact(session, { projectId, root, formats }, overrides = {}) {
  const deps = { withOperationPage, captureFormat, formatTimeoutMs: 35_000, totalTimeoutMs: 120_000, ...overrides };
  const exportedFiles = [], exportErrors = [];
  if (!formats.length) return { exportedFiles, exportErrors };
  const deadline = Date.now() + deps.totalTimeoutMs;
  const remaining = () => deadline - Date.now();
  let index = 0;
  try {
    await bounded(deps.totalTimeoutMs, (total) => deps.withOperationPage(session, async (page) => {
      total.throwIfAborted();
      await page.addInitScript(exportCaptureHook);
      await page.goto(`https://claude.ai/code/artifact/${encodeURIComponent(projectId)}`, {
        waitUntil: 'domcontentloaded', timeout: Math.max(1, remaining()),
      });
      for (const format of formats) {
        total.throwIfAborted();
        try {
          if (!Object.hasOwn(labels, format)) throw new Error(`Unsupported export format: ${format}`);
          const capture = await bounded(Math.min(remaining(), deps.formatTimeoutMs), (signal) =>
            deps.captureFormat(page, format, AbortSignal.any([signal, total])));
          total.throwIfAborted();
          const file = await saveCapture(root, format, capture);
          total.throwIfAborted();
          exportedFiles.push(file);
        } catch (error) {
          total.throwIfAborted();
          exportErrors.push({ format, error: String(error?.message ?? error) });
          await bounded(Math.min(remaining(), 1000), async () => {
            await page.keyboard.press('Escape');
            await page.evaluate(clickControl, { pattern: share, dismiss: true });
          }).catch(() => {});
        }
        index++;
      }
    }));
  } catch (error) {
    for (const format of formats.slice(index)) {
      if (!exportErrors.some((item) => item.format === format)) exportErrors.push({ format, error: String(error?.message ?? error) });
    }
  }
  return { exportedFiles, exportErrors };
}
