import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { exportCaptureHook, exportFormats } from '../src/artifacts/export.mjs';
import { pullArtifact } from '../src/artifacts/pull.mjs';
import { snapshotForToolCall, buildToolEvent } from '../src/history.mjs';
import { rewriteArtifactBlobs } from '../src/artifacts/assets.mjs';

function fixture(t, artifactType, { useDom = false, projectId = 'id', root = mkdtempSync(path.join(tmpdir(), 'artifact-export-')) } = {}) {
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [], bytes = {};
  const session = { page: { goto: () => assert.fail('RPC navigation') } };
  const page = { addInitScript: async (fn) => { assert.equal(fn, exportCaptureHook); calls.push('hook'); },
    goto: async (url) => calls.push(url), keyboard: { press: async (key) => calls.push(key) }, evaluate: async () => false };
  const design = { projectId, name: 'sample', artifactType, typeSlug: 'slug' };
  const files = ['doc', 'sheet'].includes(artifactType) ? [] : [{ path: 'project/design.json', sha256: 'hash' }];
  const manifest = { files, updatedAt: '2026-12-22T00:00:00Z' };
  const deps = { session, writeThumbnail: async () => null, writeListedThumbnail: async () => null, getManifest: async () => manifest, fetchFileBytes: async () => Buffer.from('{}'),
    withOperationPage: async (target, fn) => { assert.equal(target, session); calls.push('page'); return fn(page); },
    captureFormat: async (_, format) => {
      calls.push(format);
      if (bytes[format] instanceof Error) throw bytes[format];
      return { name: `../../item.${format}`, b64: Buffer.from(bytes[format] ?? format).toString('base64') };
    } };
  if (useDom) delete deps.captureFormat;
  const pull = (options) => pullArtifact(session, design, root, { ...deps, ...options });
  const snapshot = (result, tool = 'artifact_pull') => snapshotForToolCall({ tool, args: {}, result });
  const read = (id, rel) => readFileSync(path.join(root, '.revisions', 'id', id, rel), 'utf8');
  return { root, calls, bytes, manifest, pull, snapshot, read, page };
}

test('one operation page captures 3D exports in order and 3MF/STEP churn does not mint revisions', async (t) => {
  const f = fixture(t, '3d');
  const first = await f.pull();
  assert.deepEqual(f.calls, ['page', 'hook', 'https://claude.ai/code/artifact/id', 'stl', '3mf', 'step']);
  assert.deepEqual(first.files, [{ path: 'design.json', bytes: 2 }]);
  assert.deepEqual(first.exportedFiles[0], { path: 'exports/item.stl', bytes: 3, format: 'stl' });
  const revision = f.snapshot(first, 'design_pull');
  assert.equal(f.read(revision, 'exports/item.stl'), 'stl');
  assert.equal(f.read(revision, 'design.json'), '{}');
  assert.equal(JSON.parse(f.read(revision, '.meta.json')).exportedFiles.length, 3);
  Object.assign(f.bytes, { '3mf': 'changed', step: 'new' });
  assert.equal(f.snapshot(await f.pull()), null);
});

test('a failed format is isolated, and gaining a first viewable export mints a revision', async (t) => {
  const f = fixture(t, '3d');
  f.bytes.stl = new Error('failed');
  const result = await f.pull({ exports: ['stl', 'step'] });
  assert.deepEqual(result.exportErrors, [{ format: 'stl', error: 'failed' }]);
  assert.equal(result.errors, undefined);
  assert.equal(result.exportedFiles[0].format, 'step');
  assert.equal(JSON.parse(f.read(f.snapshot(result), '.meta.json')).incomplete, false);
  delete f.bytes.stl;
  assert.ok(f.snapshot(await f.pull()));
});

for (const [key, text, binary] of [['doc', 'md', 'docx'], ['sheet', 'xlsx', 'csv']]) {
  test(`${key} revisions only change with ${text}, not ${binary}`, async (t) => {
    const f = fixture(t, key);
    f.bytes[text] = '\uFEFFfirst';
    const first = await f.pull();
    assert.deepEqual(first.files, []);
    const revision = f.snapshot(first);
    assert.equal(f.read(revision, `exports/item.${text}`), '\uFEFFfirst');
    assert.equal(f.read(revision, `exports/item.${binary}`), binary);
    f.bytes[binary] = 'timestamp';
    assert.equal(f.snapshot(await f.pull()), null);
    f.bytes[text] = 'changed';
    const next = await f.pull();
    assert.notEqual(next.signature, first.signature);
    assert.ok(f.snapshot(next));
  });
  test(`${key} uses updatedAt for deduplication when exports are disabled`, async (t) => {
    const f = fixture(t, key);
    const pull = () => f.pull({ exports: false });
    assert.ok(f.snapshot(await pull()));
    assert.equal(f.snapshot(await pull()), null);
    f.manifest.updatedAt = '2026-12-22T00:00:01Z';
    assert.ok(f.snapshot(await pull()));
    assert.deepEqual(f.calls, []);
  });
}

test('artifacts with one title keep separate folders', async (t) => {
  const first = fixture(t, '3d', { projectId: 'aaaaaaaa-1' });
  const second = fixture(t, '3d', { projectId: 'bbbbbbbb-2', root: first.root });
  const design = fixture(t, 'design', { projectId: 'cccccccc-3', root: first.root });
  second.bytes.stl = 'other';
  const [one, two, three] = [await first.pull(), await second.pull(), await design.pull()];
  assert.equal(new Set([one.dir, two.dir, three.dir]).size, 3);
  assert.equal(path.basename(three.dir), 'sample');
  assert.equal(readFileSync(path.join(one.dir, 'exports/item.stl'), 'utf8'), 'stl');
});

test('the folder drops exports this pull did not write, and a later full pull completes the revision', async (t) => {
  const f = fixture(t, '3d');
  const first = await f.pull();
  assert.ok(f.snapshot(first));
  f.manifest.files = [{ path: 'project/design.json', sha256: 'changed' }];
  f.bytes.stl = new Error('timeout');
  const deps = { fetchFileBytes: async () => Buffer.from('{"v":2}') };
  const second = await f.pull(deps);
  assert.deepEqual(readdirSync(path.join(second.dir, 'exports')).sort(), ['item.3mf', 'item.step']);
  assert.ok(f.snapshot(second));
  delete f.bytes.stl;
  const third = f.snapshot(await f.pull(deps));
  assert.equal(f.read(third, 'exports/item.stl'), 'stl');
  assert.equal(f.snapshot(await f.pull({ ...deps, exports: ['step'] })), null);
  assert.equal(f.snapshot(await f.pull(deps)), null);
});

for (const type of ['design', '3d']) test(`a ${type} project file inside exports/ survives the pull and its revision`, async (t) => {
  const f = fixture(t, type);
  f.manifest.files = [{ path: 'project/exports/report.pdf', sha256: 'hash' }];
  const result = await f.pull();
  assert.deepEqual(result.files, [{ path: 'exports/report.pdf', bytes: 2 }]);
  assert.equal(f.read(f.snapshot(result), 'exports/report.pdf'), '{}');
});

test('a sheet without its XLSX falls back to the CSV and the update time', async (t) => {
  const f = fixture(t, 'sheet');
  const pull = () => f.pull({ exports: ['csv'] });
  assert.ok(f.snapshot(await pull()));
  assert.equal(f.snapshot(await pull()), null);
  f.manifest.updatedAt = '2026-12-22T00:00:01Z';
  assert.ok(f.snapshot(await pull()));
});

test('slides hashes exclude both binary exports', async (t) => {
  const f = fixture(t, 'slides');
  assert.ok(f.snapshot(await f.pull()));
  Object.assign(f.bytes, { pptx: 'changed', pdf: 'new' });
  assert.equal(f.snapshot(await f.pull()), null);
});

test('per-format timeout does not block the next format; total cap stops the whole operation', async (t) => {
  const f = fixture(t, '3d');
  const captureFormat = async (_, format) => format === 'stl' ? new Promise(() => {}) : { name: 'x.step', b64: 'eA==' };
  const result = await f.pull({ captureFormat, exports: ['stl', 'step'], formatTimeoutMs: 10 });
  assert.match(result.exportErrors[0].error, /timed out/);
  assert.ok(f.calls.includes('Escape'));
  assert.equal(result.exportedFiles[0].format, 'step');
  const capped = await f.pull({ captureFormat, totalTimeoutMs: 10 });
  assert.deepEqual(capped.exportErrors.map((item) => item.format), ['stl', '3mf', 'step']);
});

test('the hook captures only download anchors and preserves normal navigation', () => {
  let clicks = 0;
  class Anchor { click() { clicks++; } }
  const context = { URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }, HTMLAnchorElement: Anchor, window: {} };
  runInNewContext(`(${exportCaptureHook})()`, context);
  const blob = new Blob(['model']);
  const a = Object.assign(new Anchor(), { href: context.URL.createObjectURL(blob) });
  a.click();
  a.download = 'model.stl';
  a.click();
  assert.equal(clicks, 1);
  assert.equal(context.window.__artifactExports[0].blob, blob);
});

test('DOM export uses Korean controls, a nested font picker and the iframe download dialog on one page', async (t) => {
  const f = fixture(t, 'slides', { useDom: true });
  const clicks = [];
  const queue = [];
  const element = (label) => ({ innerText: `\uE100${label}`, getClientRects: () => [1], getAttribute: () => null, click() {
    clicks.push(label);
    const format = { '기본 글꼴': 'pptx', '다운로드': 'pdf' }[label];
    if (format) queue.push({ name: `item.${format}`, blob: new Blob([format]) });
  } });
  const main = { querySelectorAll: () => ['공유', '내보내기', 'PowerPoint', '기본 글꼴', 'PDF'].map(element) };
  const dialog = { ...element('dialog'), querySelectorAll: () => [element('다운로드')] };
  const frame = (document, captures) => ({ evaluate: async (fn, arg) => runInNewContext(`(${fn})(arg)`, {
    document, window: { __artifactExports: captures }, arg, btoa,
  }) });
  Object.assign(f.page, frame(main, []));
  const child = frame({ querySelectorAll: () => clicks.at(-1) === 'PDF' ? [dialog] : [] }, queue);
  f.page.frames = () => [f.page, child];
  f.page.mainFrame = () => f.page;
  const result = await f.pull({ formatTimeoutMs: 1500 });
  assert.deepEqual(result.exportedFiles.map((item) => item.format), ['pptx', 'pdf']);
  assert.deepEqual(clicks, ['공유', '내보내기', 'PowerPoint', '기본 글꼴', '공유', '내보내기', 'PDF', '다운로드']);
});

test('a leftover print guide on top does not hide the next export dialog', async (t) => {
  const f = fixture(t, '3d', { useDom: true });
  const queue = [];
  const button = (label, click = () => {}) => ({ innerText: label, getClientRects: () => [1], getAttribute: () => null, click });
  const main = { querySelectorAll: () => ['공유', '내보내기', 'STEP (CAD)'].map((label) => button(label)) };
  const dialog = (text, buttons) => ({ ...button(text), querySelectorAll: () => buttons });
  const child = { querySelectorAll: () => [
    dialog('Export all parts as 3MF', [button('Download', () => queue.push({ name: 'old.3mf', blob: new Blob(['x']) }))]),
    dialog('Export all parts as STEP', [button('Download', () => queue.push({ name: 'cube.step', blob: new Blob(['step']) }))]),
    dialog('How to print', [button('Done')]),
  ] };
  const frame = (document, captures) => ({ evaluate: async (fn, arg) => runInNewContext(`(${fn})(arg)`, { document, window: { __artifactExports: captures }, arg, btoa }) });
  Object.assign(f.page, frame(main, []));
  const inner = frame(child, queue);
  f.page.frames = () => [f.page, inner];
  f.page.mainFrame = () => f.page;
  const result = await f.pull({ exports: ['step'], formatTimeoutMs: 1500 });
  assert.deepEqual(result.exportedFiles.map((item) => item.path), ['exports/cube.step']);
});

function plateZip(t, entries) {
  const dir = mkdtempSync(path.join(tmpdir(), 'plate-zip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(entries)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  execFileSync('/usr/bin/zip', ['-q', '-r', 'out.zip', ...Object.keys(entries)], { cwd: dir });
  return readFileSync(path.join(dir, 'out.zip'));
}

test('a design split over plates confirms the page dialog and saves the model files inside the ZIP', async (t) => {
  const f = fixture(t, '3d', { useDom: true });
  const zip = plateZip(t, { 'plate-1/base.stl': 'base', 'plate-2/base.stl': 'figure', 'readme.txt': 'x' });
  const captures = [];
  let asked = false;
  const button = (label, click = () => {}) => ({ innerText: label, getClientRects: () => [1], getAttribute: () => null, click });
  const dialog = (text, buttons) => ({ ...button(text), querySelectorAll: () => buttons });
  const save = dialog('이 파일을 저장하시겠습니까? item.zip', [button('취소'), button('파일 저장', () => captures.push({ name: 'item.zip', blob: new Blob([zip]) }))]);
  const main = { querySelectorAll: (selector) => selector.startsWith('[role=dialog]') ? (asked ? [save] : [])
    : ['공유', '내보내기', 'STL'].map((label) => button(label)) };
  const child = { querySelectorAll: () => [dialog('Export all parts as STL', [button('Download', () => { asked = true; })])] };
  const frame = (document, queue) => ({ evaluate: async (fn, arg) => runInNewContext(`(${fn})(arg)`, { document, window: { __artifactExports: queue }, arg, btoa, Uint8Array }) });
  Object.assign(f.page, frame(main, captures));
  const inner = frame(child, []);
  f.page.frames = () => [f.page, inner];
  f.page.mainFrame = () => f.page;
  const result = await f.pull({ exports: ['stl'], formatTimeoutMs: 3000 });
  assert.equal(result.exportErrors, undefined);
  assert.deepEqual(result.exportedFiles, [
    { path: 'exports/plate-1-base.stl', bytes: 4, format: 'stl' }, { path: 'exports/plate-2-base.stl', bytes: 6, format: 'stl' },
  ]);
  assert.equal(readFileSync(path.join(result.dir, 'exports/plate-2-base.stl'), 'utf8'), 'figure');
});

test('a ZIP without the requested format is an export error', async (t) => {
  const f = fixture(t, '3d');
  const b64 = plateZip(t, { 'readme.txt': 'x' }).toString('base64');
  const result = await f.pull({ exports: ['stl'], captureFormat: async () => ({ name: 'item.zip', b64 }) });
  assert.deepEqual(result.exportErrors, [{ format: 'stl', error: 'The exported ZIP has no .stl file' }]);
});

test('binary assets remain byte-identical even with apparent blob references', () => {
  const bytes = Buffer.from('\xff/_blob/id', 'latin1');
  for (const suffix of ['glb', 'gltf', 'stl', '3mf', 'obj', 'step', 'stp', 'bin', 'pptx', 'docx', 'xlsx', 'pdf']) {
    assert.equal(rewriteArtifactBlobs(`part.${suffix}`, { bytes }, new Set(['_blob/id'])), bytes);
  }
  for (const type of ['design', 'design-system', 'other']) assert.deepEqual(exportFormats(type), []);
});

test('canonical and legacy events share generation attempts and expose type metadata', () => {
  const result = { projectId: 'part', artifactType: '3d', typeSlug: 'cad' };
  const created = buildToolEvent({ tool: 'artifact_create', result });
  assert.ok(created.attemptId);
  for (const tool of ['design_check', 'artifact_check', 'design_pull', 'artifact_pull']) {
    const event = buildToolEvent({ tool, result });
    assert.equal(event.attemptId, created.attemptId);
    assert.equal(event.tool, tool);
    for (const value of [event, event.result]) assert.deepEqual([value.artifactType, value.typeSlug], ['3d', 'cad']);
  }
});
