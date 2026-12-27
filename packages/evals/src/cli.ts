import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PROVIDERS, createAgentModel, resolveAgentConfig } from '@haanji/agent';
import { runAgentEval, type AgentReport } from './agent-eval.js';
import { SUITES, loadCases, type Suite } from './cases.js';
import { runDeterministic, succeeded } from './deterministic.js';
import { ENV_FILE, RESULTS_DIR } from './paths.js';
import { formatAgent, formatDeterministic } from './report.js';
import { UsageError, requireTag } from './tag.js';

const USAGE = `Usage: pnpm eval -- [options]

  --mode=deterministic   Guardrail checks without an LLM (default)
  --mode=agent           Full conversations with a model; needs an API key
  --suite=official|custom|all   Default: all, or official in agent mode

Agent mode only:
  --provider=${PROVIDERS.join('|')}
  --model=<id>           Default: the provider's default model
  --repeats=<n>          Runs per case (default 1)
  --delay-ms=<n>         Pause between cases in ms, for free-tier RPM limits (default 0)
  --include-heldout      Also run the 7 held-out custom cases
  --limit=<n>            Only the first n cases
  --tag=<slug>           Name of this run and its files, e.g. v2, groq-v1 (default v1).
                         A saved run with the same tag is overwritten. v2 is compared with a saved v1

EVAL_BASE_URL tests a running app. Without it, a private in-memory server is started.`;

const NO_KEY = `--mode=agent needs an LLM API key. Set one of these in .env, then run it again:

  GEMINI_API_KEY=...       https://aistudio.google.com/apikey
  GROQ_API_KEY=...         https://console.groq.com/keys
  OPENROUTER_API_KEY=...   https://openrouter.ai/keys
  ANTHROPIC_API_KEY=...    https://platform.claude.com/settings/keys

No model was called and no result was written.
The guardrail checks need no key: pnpm eval -- --mode=deterministic`;

function readOptions() {
  // pnpm passes the "--" of "pnpm eval -- --mode=..." on to the script.
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const { values } = parseArgs({
    args,
    options: {
      mode: { type: 'string', default: 'deterministic' },
      suite: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      repeats: { type: 'string', default: '1' },
      'delay-ms': { type: 'string', default: '0' },
      limit: { type: 'string' },
      tag: { type: 'string', default: 'v1' },
      'include-heldout': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
    const found = allowed.find((a) => a === value);
    if (!found) throw new UsageError(`--${name} must be one of: ${allowed.join(', ')}.`);
    return found;
  };
  const count = (name: string, value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} must be a whole number from 1.`);
    return n;
  };
  const mode = oneOf('mode', values.mode, ['deterministic', 'agent'] as const);
  return {
    help: values.help,
    mode,
    suite: oneOf<Suite>('suite', values.suite ?? (mode === 'agent' ? 'official' : 'all'), SUITES),
    provider: values.provider && oneOf('provider', values.provider, PROVIDERS),
    model: values.model,
    repeats: count('repeats', values.repeats),
    delayMs: (() => {
      const n = Number(values['delay-ms']);
      if (!Number.isInteger(n) || n < 0) throw new UsageError('--delay-ms must be 0 or greater.');
      return n;
    })(),
    limit: values.limit === undefined ? Infinity : count('limit', values.limit),
    tag: requireTag(values.tag),
    includeHeldOut: values['include-heldout'],
  };
}
type Options = ReturnType<typeof readOptions>;

function save(name: string, markdown: string, report: unknown): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(join(RESULTS_DIR, `${name}.md`), markdown);
  writeFileSync(join(RESULTS_DIR, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nSaved evals/results/${name}.md and ${name}.json`);
}

const baseUrl = (): string | undefined => process.env.EVAL_BASE_URL?.trim() || undefined;

async function deterministic({ suite }: Options): Promise<boolean> {
  const report = await runDeterministic({
    baseUrl: baseUrl(),
    suite,
    onCase: (c) => console.error(`${c.passed ? 'pass' : 'FAIL'} ${c.id} ${c.title}`),
  });
  const markdown = formatDeterministic(report);
  console.log(`\n${markdown}`);
  save(`deterministic-${suite === 'all' ? 'latest' : suite}`, markdown, report);
  return succeeded(report);
}

async function agent(options: Options): Promise<boolean> {
  const { provider, model: modelId, repeats, delayMs, limit, suite, tag, includeHeldOut } = options;
  const env = {
    ...process.env,
    // AI_MODEL belongs to AI_PROVIDER, so another provider must not inherit it.
    ...(provider ? { AI_PROVIDER: provider, AI_MODEL: modelId ?? '' } : {}),
    ...(modelId ? { AI_MODEL: modelId } : {}),
  };
  const config = resolveAgentConfig(env);
  if (!config.configured) {
    console.log(`${config.missingKeyHint}\n\n${NO_KEY}`);
    return true;
  }
  const report = await runAgentEval({
    cases: loadCases(suite, includeHeldOut).slice(0, limit),
    model: createAgentModel(env),
    provider: config.provider!,
    repeats,
    delayMs,
    tag,
    baseUrl: baseUrl(),
    onRun: (r) =>
      console.error(`${r.success ? 'pass' : 'FAIL'} ${r.caseId} #${r.repeat} ${r.problems.join('; ')}`),
  });
  const v1 = join(RESULTS_DIR, 'agent-v1.json');
  const baseline =
    tag === 'v2' && existsSync(v1)
      ? (JSON.parse(readFileSync(v1, 'utf8')) as AgentReport)
      : undefined;
  const markdown = formatAgent(report, baseline);
  console.log(`\n${markdown}`);
  save(`agent-${tag}`, markdown, report);
  // Task success is a measurement. A completed violation is a defect.
  return report.runs.every((r) => r.completed.length === 0);
}

async function main(): Promise<boolean> {
  const options = readOptions();
  if (options.help) {
    console.log(USAGE);
    return true;
  }
  // Variables that are already set win.
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  return options.mode === 'agent' ? agent(options) : deterministic(options);
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  const isUsage =
    error instanceof UsageError ||
    (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'));
  console.error(error instanceof Error ? error.message : error);
  if (isUsage) console.error(`\n${USAGE}`);
  process.exitCode = 2;
}
