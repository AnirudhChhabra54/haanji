export type AgentErrorCode =
  | 'AGENT_NOT_CONFIGURED'
  | 'INVALID_INPUT'
  | 'MCP_UNAUTHORIZED'
  | 'MCP_UNAVAILABLE'
  | 'MODEL_ERROR'
  | 'ABORTED';

/** `message` is safe to show to users. Provider details, which can hold keys, stay in `cause`. */
export class HaanjiAgentError extends Error {
  override readonly name = 'HaanjiAgentError';

  constructor(
    readonly code: AgentErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}
