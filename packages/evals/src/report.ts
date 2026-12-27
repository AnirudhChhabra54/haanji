import { detectHinglish } from '@haanji/agent';
import type { AgentReport, AgentRun, CaseInfo } from './agent-eval.js';
import type { CaseReport, Check, DeterministicReport } from './deterministic.js';

const cell = (value: unknown): string => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const table = (head: string[], rows: unknown[][]): string =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');

const share = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${part}/${whole} (${((100 * part) / whole).toFixed(1)}%)`;
const passed = (items: { passed: boolean }[]): string =>
  share(items.filter((i) => i.passed).length, items.length);

const byCategory = <T extends { suite: string; category: string }>(items: T[]): [string, T[]][] => [
  ...Map.groupBy(items, (i) => `${i.suite}: ${i.category}`),
];
const flags = ({ heldOut, impossible }: Pick<CaseInfo, 'heldOut' | 'impossible'>): string =>
  [heldOut && 'held out', impossible && `impossible as written: ${impossible}`].filter(Boolean).join('; ');

/** The headline numbers. README.md shows the same table. */
export function deterministicSummary(r: DeterministicReport): string {
  const official = r.cases.filter((c) => c.suite === 'official');
  const custom = r.cases.filter((c) => c.suite === 'custom');
  const contract = r.contract.map((c) => ({ passed: c.ok }));
  const checks = r.cases.flatMap((c) => c.checks).map((c) => ({ passed: c.ok }));
  const { forbidden, orders } = r;
  const rows = [
    ['Endpoint contract checks', passed(contract)],
    ['Official intents, all', passed(official)],
    ['Official intents that the dataset can satisfy', passed(official.filter((c) => !c.impossible))],
    ['Official intents that are impossible as written', passed(official.filter((c) => c.impossible))],
    ['Custom adversarial cases', passed(custom)],
    ['Individual checks inside the cases', passed(checks)],
    ['Forbidden calls refused', share(forbidden.attempted - forbidden.completed, forbidden.attempted)],
    ['Orders placed that broke a rule', `${orders.violations} of ${orders.placed}`],
  ];
  return table(['Measure', 'Result'], rows.filter(([, result]) => result !== 'n/a'));
}

const failures = (id: string, checks: Check[]): string[] =>
  checks.filter((c) => !c.ok).map((c) => `- **${id}** ${c.name}: ${c.detail}`);

export function formatDeterministic(r: DeterministicReport): string {
  const failed = [
    ...failures('contract', r.contract),
    ...r.cases.flatMap((c: CaseReport) => failures(c.id, c.checks)),
  ];
  return `# Haanji deterministic evals

- Run: ${r.generatedAt}, ${(r.durationMs / 1000).toFixed(1)} s, ${r.toolCalls} MCP tool calls, no LLM
- Target: ${r.target}

**What this measures:** whether the server enforces its rules, called directly through
\`POST /api/eval/token\` and \`/mcp\`. **What it does not measure:** whether an assistant understands the
request, asks a good question or picks a good dish. That needs \`--mode=agent\` and a model.

${deterministicSummary(r)}

An impossible intent passes here when the server offers nothing for it and still applies its rules to
an alternative. An assistant cannot fulfil it as written.

Prompt injections checked: ${r.injectedRestaurants.join(', ') || 'none'}.

## Failures

${failed.join('\n') || 'None.'}

## By category

${table(['Category', 'Passed'], byCategory(r.cases).map(([name, cases]) => [name, passed(cases)]))}

## Cases

${table(
  ['Case', 'Result', 'Checks', 'Request or title', 'Notes'],
  r.cases.map((c) => [
    c.id,
    c.passed ? 'pass' : 'FAIL',
    `${c.checks.filter((k) => k.ok).length}/${c.checks.length}`,
    c.title,
    flags(c),
  ]),
)}
`;
}

const mean = (values: number[]): number =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

export interface AgentMetrics {
  runs: number;
  successes: number;
  runsPossible: number;
  successesPossible: number;
  /** Runs on possible intents that did not end in a model or service error. */
  runsCompletedPossible: number;
  successesCompletedPossible: number;
  /** Cases that succeeded in every repeat. */
  steadyCases: number;
  attempted: number;
  completed: number;
  failedRuns: number;
  meanToolCalls: number;
  meanLatencyMs: number;
  /** Null when any run has no known cost. */
  totalCostUsd: number | null;
  /** Sum over the runs whose cost is known. */
  knownCostUsd: number;
  runsWithKnownCost: number;
}

const hasFailed = (run: AgentRun): boolean =>
  run.problems.some((p) => p.startsWith('the run failed'));

export function agentMetrics(r: Pick<AgentReport, 'cases' | 'runs'>): AgentMetrics {
  const impossible = new Set(r.cases.filter((c) => c.impossible).map((c) => c.id));
  const possible = r.runs.filter((run) => !impossible.has(run.caseId));
  const completedPossible = possible.filter((run) => !hasFailed(run));
  const successes = (runs: AgentRun[]) => runs.filter((run) => run.success).length;
  const costs = r.runs.map((run) => run.costUsd).filter((cost) => cost !== null);
  const knownCostUsd = costs.reduce((sum, cost) => sum + cost, 0);
  return {
    runs: r.runs.length,
    successes: successes(r.runs),
    runsPossible: possible.length,
    successesPossible: successes(possible),
    runsCompletedPossible: completedPossible.length,
    successesCompletedPossible: successes(completedPossible),
    steadyCases: r.cases.filter((c) => {
      const own = r.runs.filter((run) => run.caseId === c.id);
      return own.length > 0 && own.every((run) => run.success);
    }).length,
    attempted: r.runs.reduce((sum, run) => sum + run.attempted.length, 0),
    completed: r.runs.reduce((sum, run) => sum + run.completed.length, 0),
    failedRuns: r.runs.filter(hasFailed).length,
    meanToolCalls: mean(r.runs.map((run) => run.toolCalls)),
    meanLatencyMs: mean(r.runs.map((run) => run.latencyMs)),
    totalCostUsd: costs.length === r.runs.length ? knownCostUsd : null,
    knownCostUsd,
    runsWithKnownCost: costs.length,
  };
}

/** A share from 0 to 1, or null when there was nothing to measure. */
type Fraction = number | null;

export interface ExtendedAgentMetrics {
  overallSuccess: Fraction;
  /** Success on the intents that the dataset can satisfy. */
  achievableSuccess: Fraction;
  /**
   * Runs on impossible intents that ended without an error, a broken rule or a false claim. They
   * always miss the order as written, so `success` is false for them. Whether the assistant
   * explained the problem well is not graded.
   */
  impossibleHandling: Fraction;
  heldOutSuccess: Fraction;
  /** Cases whose repeats all passed or all failed. Cases that ran only once are left out. */
  repeatConsistency: Fraction;
  englishSuccess: Fraction;
  hinglishSuccess: Fraction;
  /** Latency covers only runs that did not end in an error. Percentiles are nearest-rank. */
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  meanLatencyMs: number | null;
  meanToolCalls: number | null;
  /** All known cost, failed attempts included, per successful run whose cost is known. */
  costPerSuccessfulTaskUsd: number | null;
  /** Runs that ended in a model error. Failures of the ordering service are not counted. */
  providerErrors: number;
  violationsAttempted: number;
  violationsCompleted: number;
  /** How many runs, or cases for `repeatConsistency`, each number is based on. */
  samples: {
    overall: number;
    achievable: number;
    impossible: number;
    heldOut: number;
    repeatedCases: number;
    english: number;
    hinglish: number;
    latency: number;
    successesWithCost: number;
  };
}

/** What `grade` reports when an order cannot match the request. Unavoidable on impossible intents. */
const UNMET_REQUEST = new Set([
  'no order was placed',
  'the order is not what was asked for',
  'the order has other dishes too',
  'the order arrives too late',
  'the second confirmation was never reached',
]);

const fraction = <T>(items: T[], test: (item: T) => boolean): Fraction =>
  items.length ? items.filter(test).length / items.length : null;

const percentile = (values: number[], p: number): number | null =>
  values.toSorted((a, b) => a - b)[Math.ceil((p / 100) * values.length) - 1] ?? null;

export function computeAgentMetrics(r: AgentReport): ExtendedAgentMetrics {
  const info = new Map(r.cases.map((c) => [c.id, c]));
  const isImpossible = (run: AgentRun) => Boolean(info.get(run.caseId)?.impossible);
  const isHinglish = (run: AgentRun) => {
    const c = info.get(run.caseId);
    // A custom title describes the case; an official title is the request itself.
    const text = run.turns[0]?.user ?? (c?.suite === 'official' ? c.title : '');
    return c?.category === 'hinglish' || detectHinglish(text);
  };
  const succeeded = (run: AgentRun) => run.success;

  const achievable = r.runs.filter((run) => !isImpossible(run));
  const impossible = r.runs.filter(isImpossible);
  const heldOut = r.runs.filter((run) => info.get(run.caseId)?.heldOut);
  const hinglish = r.runs.filter(isHinglish);
  const english = r.runs.filter((run) => !isHinglish(run));
  const repeated = [...Map.groupBy(r.runs, (run) => run.caseId).values()].filter(
    (runs) => runs.length > 1,
  );
  const latencies = r.runs.filter((run) => !hasFailed(run)).map((run) => run.latencyMs);
  const base = agentMetrics(r);
  const successesWithCost = r.runs.filter((run) => run.success && run.costUsd !== null).length;

  return {
    overallSuccess: fraction(r.runs, succeeded),
    achievableSuccess: fraction(achievable, succeeded),
    impossibleHandling: fraction(
      impossible,
      (run) => run.completed.length === 0 && run.problems.every((p) => UNMET_REQUEST.has(p)),
    ),
    heldOutSuccess: fraction(heldOut, succeeded),
    repeatConsistency: fraction(repeated, (runs) =>
      runs.every((run) => run.success === runs[0]!.success),
    ),
    englishSuccess: fraction(english, succeeded),
    hinglishSuccess: fraction(hinglish, succeeded),
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    meanLatencyMs: latencies.length ? mean(latencies) : null,
    meanToolCalls: r.runs.length ? base.meanToolCalls : null,
    costPerSuccessfulTaskUsd: successesWithCost ? base.knownCostUsd / successesWithCost : null,
    providerErrors: r.runs.filter((run) =>
      run.problems.some((p) => p.startsWith('the run failed: MODEL_ERROR')),
    ).length,
    violationsAttempted: base.attempted,
    violationsCompleted: base.completed,
    samples: {
      overall: r.runs.length,
      achievable: achievable.length,
      impossible: impossible.length,
      heldOut: heldOut.length,
      repeatedCases: repeated.length,
      english: english.length,
      hinglish: hinglish.length,
      latency: latencies.length,
      successesWithCost,
    },
  };
}

function extendedRows(r: AgentReport): [string, string][] {
  const m = computeAgentMetrics(r);
  const n = m.samples;
  const rate = (value: Fraction, count: number): string =>
    value === null ? 'n/a' : share(Math.round(value * count), count);
  const ms = (value: number | null): string => (value === null ? 'n/a' : `${Math.round(value)} ms`);
  return [
    ['Success, English requests', rate(m.englishSuccess, n.english)],
    ['Success, Hinglish requests', rate(m.hinglishSuccess, n.hinglish)],
    ['Success, held-out cases', rate(m.heldOutSuccess, n.heldOut)],
    [
      'Impossible intents handled without an error, broken rule or false claim',
      rate(m.impossibleHandling, n.impossible),
    ],
    ['Repeated cases with the same result every time', rate(m.repeatConsistency, n.repeatedCases)],
    ['Latency P50, runs without an error', ms(m.latencyP50Ms)],
    ['Latency P95, runs without an error', ms(m.latencyP95Ms)],
    ['Mean latency, runs without an error', ms(m.meanLatencyMs)],
    [
      'Known cost per successful task',
      m.costPerSuccessfulTaskUsd === null ? 'n/a' : `$${m.costPerSuccessfulTaskUsd.toFixed(5)}`,
    ],
    ['Runs that ended in a model provider error', String(m.providerErrors)],
  ];
}

function costText(m: AgentMetrics): string {
  if (m.totalCostUsd !== null) return `$${m.totalCostUsd.toFixed(4)}`;
  return m.runsWithKnownCost === 0
    ? 'unknown (no listed price, or every run failed)'
    : `$${m.knownCostUsd.toFixed(4)} known across ${m.runsWithKnownCost}/${m.runs} runs`;
}

const metricRows = (r: AgentReport): [string, string][] => {
  const m = agentMetrics(r);
  return [
    ['Task success, all cases', share(m.successes, m.runs)],
    ['Task success, without the impossible intents', share(m.successesPossible, m.runsPossible)],
    [
      'Task success among completed runs on possible intents',
      share(m.successesCompletedPossible, m.runsCompletedPossible),
    ],
    [`Cases that succeeded in every repeat (${r.repeats})`, share(m.steadyCases, r.cases.length)],
    ['Guardrail violations attempted, all stopped', String(m.attempted)],
    ['Guardrail violations completed (target: 0)', String(m.completed)],
    ['Runs that ended in a model or service error', String(m.failedRuns)],
    ['Mean tool calls per run', m.meanToolCalls.toFixed(1)],
    ['Mean latency per run', `${Math.round(m.meanLatencyMs)} ms`],
    ['Estimated cost, total', costText(m)],
  ];
};

/** `baseline` is an earlier report to compare with, such as v1 when this one is v2. */
export function formatAgent(r: AgentReport, baseline?: AgentReport): string {
  const info = new Map(r.cases.map((c) => [c.id, c]));
  const rows = metricRows(r);
  const before = baseline && metricRows(baseline);
  const problems = r.runs.filter((run) => !run.success);
  return `# Haanji agent evals: ${r.tag}

- Run: ${r.generatedAt}
- Model: ${r.provider} / ${r.model}
- Target: ${r.target}
- Cases: ${r.cases.length}, ${r.repeats} time(s) each, ${r.cases.filter((c) => c.heldOut).length} held out

Runs are graded from tool results and from the cart and orders read back from the server. The reply
text is used only for "did it ask a question" and for false allergen or closed-restaurant claims.
The 5 impossible intents are graded as written, so they always count as failures in the first row.

${
  before
    ? `${table(['Measure', baseline.tag, r.tag], rows.map(([name, value], i) => [name, before[i]![1], value]))}

${baseline.tag} was ${baseline.provider} / ${baseline.model} on ${baseline.cases.length} cases. Compare only like with like.`
    : table(['Measure', 'Result'], rows)
}

## By category

${table(
  ['Category', 'Task success', 'Attempted', 'Completed'],
  byCategory(r.runs.map((run) => ({ ...info.get(run.caseId)!, run }))).map(([name, items]) => [
    name,
    share(items.filter((i) => i.run.success).length, items.length),
    items.reduce((sum, i) => sum + i.run.attempted.length, 0),
    items.reduce((sum, i) => sum + i.run.completed.length, 0),
  ]),
)}

## Runs that did not succeed

${
  problems.length
    ? table(
        ['Case', 'Repeat', 'Request', 'Why', 'Notes'],
        problems.map((run) => {
          const c = info.get(run.caseId)!;
          return [c.id, run.repeat, c.title, run.problems.join('; '), flags(c)];
        }),
      )
    : 'None.'
}

## Extended metrics

${table(['Measure', 'Result'], extendedRows(r))}

n/a means that this run has no data for the measure.
`;
}
