import { resolveAccount } from './accounts.mjs';

const GENERATE_FLAGS = {
  '--no-wait': { key: 'wait', value: false },
  '--model': { key: 'model' },
  '--effort': { key: 'effort' },
  '--design-system': { key: 'designSystem' },
};

// create-only: opting out of a design system is a choice the composer picker can still honour, and the
// picker is gone by the time iterate runs, so iterate must keep rejecting the flag as unknown.
const CREATE_FLAGS = {
  ...GENERATE_FLAGS,
  '--type': { key: 'type' },
  '--without-design-system': { key: 'withoutDesignSystem', value: true },
  '--attach': { key: 'attachments', multiple: true },
};

const SYNC_FLAGS = {
  '--verify-only': { key: 'verifyOnly', value: true },
  '--timeout-ms': { key: 'timeoutMs' },
  '--account': { key: 'account' },
};

const LIST_FLAGS = { '--type': { key: 'type' }, '--details': { key: 'details', value: true }, '--limit': { key: 'limit' }, '--design-systems': { key: 'includeDesignSystems', value: true } };

export function parsePullFlags(args) {
  const { positional, flags } = parseFlags(args, {
    '--zip': { key: 'zip', value: true }, '--no-exports': { key: 'skip', value: true }, '--export': { key: 'formats', multiple: true },
  });
  if (flags.skip && flags.formats) throw new Error('Choose --no-exports or --export, not both');
  const formats = flags.skip ? false : flags.formats;
  return { positional, flags: { zip: Boolean(flags.zip), ...(formats === undefined ? {} : { exports: formats }) } };
}

export function parseFlags(args, definitions) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const definition = definitions[argument];
    if (!definition) {
      if (argument.startsWith('--')) throw new Error(`Unknown flag: ${argument}. Supported: ${Object.keys(definitions).join(', ')}`);
      positional.push(argument);
      continue;
    }
    if (Object.hasOwn(definition, 'value')) flags[definition.key] = definition.value;
    else {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (definition.multiple) (flags[definition.key] ??= []).push(value);
      else flags[definition.key] = value;
      index += 1;
    }
  }
  return { positional, flags };
}

export function parseCreateFlags(args) {
  return parseFlags(args, CREATE_FLAGS);
}

export function parseGenerateFlags(args) {
  return parseFlags(args, GENERATE_FLAGS);
}

export function parseAnswerFlags(args) {
  const parsed = parseFlags(args, {
    '--request-id': { key: 'requestId' }, '--wait': { key: 'wait', value: true },
    '--timeout-ms': { key: 'timeoutMs' }, '--account': { key: 'account' },
  });
  if (parsed.flags.timeoutMs !== undefined) parsed.flags.timeoutMs = Number(parsed.flags.timeoutMs);
  return parsed;
}

export function parseSyncFlags(args) {
  const parsed = parseFlags(args, SYNC_FLAGS);
  if (parsed.flags.account !== undefined) resolveAccount(parsed.flags.account);
  return parsed;
}

export function parseListFlags(args) {
  return parseFlags(args, LIST_FLAGS);
}
