import { VARIANTS_MAX_COUNT } from './variants.mjs';
import { markUsageDirty, scheduleRecount } from './artifacts/usage.mjs';

const MUTATIONS = new Set(['artifact_create', 'artifact_iterate', 'artifact_answer', 'artifact_edit', 'artifact_variants', 'design_system_sync']);
const TERMINAL = new Set(['done', 'no_output', 'interrupted', 'stalled']);

export function needsAutoAccount(name, args, backend) {
  return backend === 'artifacts' && ['artifact_create', 'artifact_variants'].includes(name) && args.account === undefined && !args.projectId;
}

export function turnsFor(name, args) {
  return name === 'artifact_variants' ? Math.max(1, Math.min(VARIANTS_MAX_COUNT, Number(args.count) || 3)) : 1;
}

export function afterDispatch(name, args, result, account, overrides = {}) {
  const deps = { markUsageDirty, scheduleRecount, ...overrides };
  if (MUTATIONS.has(name)) deps.markUsageDirty(account);
  if ((name === 'artifact_check' && TERMINAL.has(result?.status))
    || (name === 'artifact_answer' && args.wait === true)
    || (['artifact_create', 'artifact_iterate'].includes(name) && args.wait !== false)) deps.scheduleRecount(account);
}
