import type { ToolTraceEntry } from '@haanji/agent';

/** A tool call as the browser shows it. */
export interface TraceView {
  id: string;
  toolName: string;
  args: unknown;
  outcome: 'running' | 'allowed' | 'warning' | 'blocked' | 'failed';
  /** The guard code when blocked, or the error code when failed. */
  code?: string;
  message?: string;
  remediation?: string;
  warnings: { code: string; message: string }[];
  durationMs?: number;
  /** The start of the JSON result. */
  result?: string;
}

const MAX_RESULT_CHARS = 3000;

const isNotice = (value: unknown): value is { code: string; message: string } =>
  typeof value === 'object' &&
  value !== null &&
  'code' in value &&
  'message' in value &&
  typeof value.code === 'string' &&
  typeof value.message === 'string';

export function toTraceView(entry: ToolTraceEntry): TraceView {
  const { id, toolName, args, result, isError, guardCode, durationMs } = entry;
  const error = isNotice(result.error) ? result.error : undefined;
  const warnings = (Array.isArray(result.warnings) ? result.warnings : []).filter(isNotice);
  const json = JSON.stringify(result, null, 2);
  const message = error?.message ?? (guardCode ? result.message : undefined);
  const remediation = error && 'remediation' in error ? error.remediation : undefined;
  return {
    id,
    toolName,
    args,
    outcome: guardCode ? 'blocked' : isError ? 'failed' : warnings.length ? 'warning' : 'allowed',
    ...((guardCode ?? error?.code) ? { code: guardCode ?? error?.code } : {}),
    ...(typeof message === 'string' ? { message } : {}),
    ...(typeof remediation === 'string' ? { remediation } : {}),
    warnings: warnings.map(({ code, message: text }) => ({ code, message: text })),
    durationMs,
    result: json.length > MAX_RESULT_CHARS ? `${json.slice(0, MAX_RESULT_CHARS)}\n…` : json,
  };
}
