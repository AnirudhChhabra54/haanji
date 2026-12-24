import type { ApiErrorBody } from './http';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
}

const OFFLINE: ApiErrorBody = {
  code: 'NETWORK_ERROR',
  message: 'Haanji could not be reached. Check your connection and try again.',
};

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const { body, signal, method = body === undefined ? 'GET' : 'POST' } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      signal,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, OFFLINE);
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: ApiErrorBody }) | null;
  if (!response.ok || !data) throw new ApiError(response.status, data?.error ?? OFFLINE);
  return data;
}

export const toBody = (error: unknown): ApiErrorBody =>
  error instanceof ApiError
    ? error.body
    : { code: 'UNEXPECTED', message: 'Something went wrong. Please try again.' };

/** Reads named JSON events from a fetch response. EventSource cannot send a POST. */
export async function* readSse(response: Response): AsyncGenerator<unknown, void> {
  if (!response.body) return;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const data = block.split('\n').find((line) => line.startsWith('data: '));
        if (data) yield JSON.parse(data.slice(6));
      }
    }
  } finally {
    reader.releaseLock();
  }
}
