import { designBackend } from './backend.mjs';
import { DEFAULT_MODEL } from './model.mjs';
import { STANDALONE_IMPL, STANDALONE_TOOLS } from './standalone-tools.mjs';
import { ensureSession, withRpcPage } from './session.mjs';
import { withOperationPage } from './operation-pages.mjs';
import { artifactsTypes, artifactsList, artifactsGet, artifactsStatus, artifactsSystemList, artifactsDelete, artifactsLogin } from './artifacts/read-tools.mjs';
import { artifactsCheck } from './artifacts/check.mjs';
import { artifactsAnswer } from './artifacts/answer.mjs';
import { artifactsCreate, artifactsIterate, artifactsEdit, artifactsVariants } from './artifacts/generate.mjs';
import { pullArtifact } from './artifacts/pull.mjs';
import { resolveDesign } from './artifacts/listing.mjs';
import { artifactsPreview } from './artifacts/preview.mjs';
import { artifactsSystemSync } from './artifacts/ds-sync.mjs';
import { artifactsHistory } from './artifacts/history-tool.mjs';
import { artifactsUsage } from './artifacts/usage.mjs';
import { withAccount } from './accounts.mjs';
import { beginActivity, endActivity } from './idle-close.mjs';
import { resolveAccountFor } from './account-routing.mjs';
import { artifactsAccounts } from './artifacts/account-status.mjs';
import { selectAccount } from './artifacts/account-select.mjs';
import { afterDispatch, needsAutoAccount, turnsFor } from './dispatch-hooks.mjs';
import { maskEmail } from './account-state.mjs';

export { resolveAccountFor } from './account-routing.mjs';

export { STANDALONE_IMPL };
export { createPool, variantPrompt, design_create, design_iterate, design_delete, design_variants, findOrCreateProject } from './standalone-tools.mjs';

async function artifactsPull(args = {}, overrides = {}) {
  const deps = { ensureSession, withRpcPage, withOperationPage, resolveDesign, pullArtifact, ...overrides };
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const design = await deps.resolveDesign(scoped, { projectId: args.projectId, name: args.name, ...(args.type ? { type: args.type } : {}) }, deps);
    return deps.pullArtifact(scoped, design, args.dir, { ...deps, session, exports: args.exports, zip: Boolean(args.zip) });
  });
}

export const ARTIFACTS_IMPL = {
  artifact_types: artifactsTypes, artifact_login: artifactsLogin, artifact_list: artifactsList, artifact_create: artifactsCreate,
  artifact_iterate: artifactsIterate, artifact_pull: artifactsPull, artifact_preview: artifactsPreview,
  artifact_get: artifactsGet, artifact_status: artifactsStatus, artifact_check: artifactsCheck, artifact_answer: artifactsAnswer,
  artifact_edit: artifactsEdit, artifact_delete: artifactsDelete, artifact_variants: artifactsVariants,
  design_system_sync: artifactsSystemSync, design_system_list: artifactsSystemList, artifact_history: artifactsHistory,
  artifact_usage: artifactsUsage, artifact_accounts: artifactsAccounts,
};

export const LEGACY_TOOL_ALIASES = Object.freeze(Object.fromEntries(Object.keys(STANDALONE_IMPL)
  .filter((name) => !name.startsWith('design_system_')).map((name) => [name, name.replace(/^design_/, 'artifact_')])));

export function canonicalTool(name) {
  return Object.hasOwn(LEGACY_TOOL_ALIASES, name) ? LEGACY_TOOL_ALIASES[name] : name;
}

export const STANDALONE_ARTIFACTS_IMPL = {
  ...Object.fromEntries(Object.entries(STANDALONE_IMPL).map(([name, handler]) => [canonicalTool(name), handler])),
  artifact_types: async () => { throw new Error('artifact_types is not supported on the standalone backend'); },
  artifact_answer: async () => { throw new Error('artifact_answer is not supported on the standalone backend'); },
};

export function toolArgs(name, args) {
  // The old list, and lookups by name through the old pull and preview, only ever saw Designs.
  const byName = ['design_pull', 'design_preview'].includes(name) && !args.projectId;
  if (name === 'design_list' || byName || ['artifact_create', 'artifact_variants'].includes(canonicalTool(name))) {
    return { type: 'design', ...args };
  }
  return args;
}

export const IMPL = Object.fromEntries(Object.keys(ARTIFACTS_IMPL).map((name) => [name,
  (args = {}, deps) => {
    const backend = designBackend();
    args = toolArgs(name, args);
    const execute = (account, selection) => withAccount(account, async () => {
      // In-flight calls keep the account's session Chrome from being idle-closed.
      beginActivity(account);
      try {
        const effectiveArgs = selection ? { ...args, account } : args;
        const handler = (backend === 'artifacts' ? ARTIFACTS_IMPL : STANDALONE_ARTIFACTS_IMPL)[name];
        const result = await handler(effectiveArgs, deps);
        if (backend === 'artifacts') await (deps?.afterDispatch ?? afterDispatch)(name, effectiveArgs, result, account, deps);
        if (backend === 'standalone') {
          if (name === 'artifact_list' || name === 'design_system_list') return result.map((item) => ({ ...item, account }));
          if (name === 'artifact_login') return { ...result, email: maskEmail(result.email), account };
          if (['artifact_status', 'design_system_sync'].includes(name)) return { ...result, account };
        }
        return selection ? { ...result, account, accountSelection: selection } : result;
      } catch (cause) {
        if (!selection) throw cause;
        const skipped = selection.skipped.map((item) => `${item.account}(${item.blocked.join('; ')})`).join(', ') || 'none';
        const error = new Error(`[account auto-selected: ${account}; skipped: ${skipped}] ${cause?.message ?? cause}`, { cause });
        error.account = account;
        throw error;
      } finally {
        endActivity(account);
      }
    });
    if (needsAutoAccount(name, args, backend)) {
      return Promise.resolve().then(() => (deps?.selectAccount ?? selectAccount)({ model: args.model, turns: turnsFor(name, args) }))
        .then((selection) => execute(selection.account, selection));
    }
    const account = resolveAccountFor(name, args, deps);
    if (backend === 'standalone' && account !== 'main') throw new Error(`${account} account requires the artifacts backend`);
    return execute(account);
  },
]));

for (const [legacy, name] of Object.entries(LEGACY_TOOL_ALIASES)) {
  IMPL[legacy] = (args = {}, deps) => IMPL[name](toolArgs(legacy, args), deps);
}

const ARTIFACTS_DESCRIPTIONS = {
  design_login: 'Open Chrome for Claude login; report masked account email. timeoutSec: 30–290 seconds (default 180).',
  design_accounts: 'Account login sessions, cookie expiry metadata, publish and session quotas, block reasons and recommended account. includeUsage:false uses cached quotas only (default true). refresh:true permits headless launch; visible login windows are never attached. No cookies or raw emails returned.',
  design_list: 'List all artifact types or filter by type. details/detailsFor add scoped file stats. Background API.',
  design_create: 'Create or reuse by type and name; fresh forces new. Design only: require designSystem XOR withoutDesignSystem:true. wait:false is async.',
  design_iterate: 'Follow-up prompt; designSystem reselects if picker exists. wait:false submits async.',
  design_pull: 'Download project files and type-specific exports by id/name. Omit dir and zip to record a revision.',
  design_preview: 'Headless artifact PNG; path accepts ?query/#hash; optional CSS-pixel clip. Caps: 20000h/10000w/40M pixels.',
  design_get: 'Read artifact file. Background API.',
  design_status: 'Conversation summary/last role. Background API.',
  design_history: 'Prompt turns (incl. typed in claude.ai) with cost. Background API.',
  design_check: 'API status: generating|awaiting_input|done|no_output|interrupted|stalled. Tool permissions may be auto-approved (autoApproved). AskUserQuestion stays awaiting_input: read requiresAction[].questions and requestId, then use artifact_answer. Never auto-resume. waitSec ≤240 waits while generating (bounded, cancellable); includeFiles:false trims output; progress reports worker state and elapsed time.',
  design_edit: 'Verified literal file edits via Cowork/chat turn; consumes usage.',
  design_delete: 'Delete artifact. Requires confirm:true and explicit user request. Background API.',
  design_variants: 'Async artifacts, max 3 concurrent; poll ids with artifact_check. Design only: require designSystem XOR withoutDesignSystem:true. No preview.',
  design_system_sync: 'Package zip (package.json + styles.css or components/bundle.css) to Design System Cowork/chat; SHA-256 verification. Consumes turns unless precheck skips. verifyOnly:true only verifies (no turn, no publish).',
  design_system_list: 'List account Design Systems. Background API.',
  design_usage: 'Today\'s Artifact publish count per account (limit 200/day, resets UTC midnight = 09:00 KST). No account = every account, recounting only running Chromes; account = count it (may launch). Cached 5 min; refresh:true recounts. Check before multi-draft work and split across accounts by remaining.',
};

const ARTIFACTS_PROPERTIES = {
  account: 'Omit for automatic creation routing or the project account. Explicit account bypasses auto-selection. artifact_login registers a new name.',
  effort: 'low|medium|high|extra|max; default extra; xhigh=extra.',
  model: `Default ${DEFAULT_MODEL}.`,
};

const artifactType = { type: 'string', description: 'Type key, slug or title. Default design.' };
const ARTIFACTS_EXTRA_PROPERTIES = {
  design_create: { type: artifactType }, design_variants: { type: artifactType },
  design_list: { type: { type: 'string', description: 'Type key, slug, title or all (default).' } },
  design_pull: { exports: { anyOf: [{ const: false }, { type: 'array', items: { type: 'string' } }], description: 'Omit for type defaults, false to skip, or pass format names.' } },
  design_check: {
    waitSec: { type: 'integer', minimum: 0, maximum: 240, description: 'Bounded server-side wait: re-check every 15s while generating, up to this many seconds (0 = single check). Returns immediately on any other status; response adds waitedSec.' },
    includeFiles: { type: 'boolean', description: 'false omits files (fileCount and progress remain). Default true.' },
  },
};

export function buildTools(backend) {
  const types = { name: 'artifact_types', description: 'List available artifact types and capabilities. Artifacts backend only.',
    inputSchema: { type: 'object', properties: { caller: { type: 'object' }, account: { type: 'string' } }, required: [] } };
  const value = { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] };
  const answer = { name: 'artifact_answer', description: 'Answer a pending AskUserQuestion on the same turn. Artifacts backend only. If confirmation times out, poll artifact_check before retrying.',
    inputSchema: { type: 'object', required: ['projectId', 'answers'], properties: {
      projectId: { type: 'string' }, requestId: { type: 'string', description: 'Required when multiple requests are pending.' },
      answers: { description: 'Exact question text to string or multi-select strings, ordered answers, or a string for one question.',
        anyOf: [{ type: 'object', additionalProperties: value }, { type: 'array', items: value }, { type: 'string' }] },
      wait: { type: 'boolean', default: false }, timeoutMs: { type: 'integer', minimum: 0 },
      account: { type: 'string', description: ARTIFACTS_PROPERTIES.account }, caller: { type: 'object' },
    } } };
  return [types, answer, ...STANDALONE_TOOLS.map((tool) => backend === 'standalone' ? { ...tool, name: canonicalTool(tool.name) } : ({
    ...tool, name: canonicalTool(tool.name),
    description: ARTIFACTS_DESCRIPTIONS[tool.name],
    inputSchema: { ...tool.inputSchema, properties: {
      ...Object.fromEntries(Object.entries(tool.inputSchema.properties).map(([name, property]) => [name,
        ARTIFACTS_PROPERTIES[name] ? { ...property, description: ARTIFACTS_PROPERTIES[name] } : property])),
      ...ARTIFACTS_EXTRA_PROPERTIES[tool.name],
    } },
  }))];
}

// Invalid configuration must not prevent initialize/tools/list; dispatch still rejects it.
export const TOOLS = (() => {
  try { return buildTools(designBackend()); }
  catch (error) {
    if (!(error instanceof Error)) throw error;
    return buildTools('artifacts');
  }
})();
