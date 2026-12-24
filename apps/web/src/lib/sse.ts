/** Send named JSON events. It ends quietly when the reader has gone. */
export interface SseWriter {
  send(event: string, data: unknown): void;
  comment(text: string): void;
}

const HEARTBEAT_MS = 15_000;

/** A Server-Sent Events response. `run` should stop when `signal` aborts. */
export function sseResponse(
  request: Request,
  run: (writer: SseWriter, signal: AbortSignal) => Promise<void>,
  headers: Record<string, string> = {},
): Response {
  const gone = new AbortController();
  const signal = AbortSignal.any([request.signal, gone.signal]);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        if (signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          gone.abort();
        }
      };
      const comment = (text: string) => write(`: ${text}\n\n`);
      const heartbeat = setInterval(() => comment('heartbeat'), HEARTBEAT_MS);
      write('retry: 2000\n\n');
      try {
        await run(
          { send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), comment },
          signal,
        );
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // Already closed by the reader.
        }
      }
    },
    cancel: () => gone.abort(),
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      // Stops nginx-style proxies from holding events back.
      'X-Accel-Buffering': 'no',
      ...headers,
    },
  });
}

/** Resolves early when the signal aborts. */
export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
