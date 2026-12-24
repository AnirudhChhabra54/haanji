import { createCommerceService, type CommerceService } from '@haanji/commerce';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export async function useMemoryCommerce(): Promise<CommerceService> {
  const service = createCommerceService({ mode: 'memory' });
  globalThis.__haanjiCommerce = service;
  return service;
}

type Handler<P> = (request: Request, context: { params: Promise<P> }) => Promise<Response>;

/** Calls route handlers like a browser: it keeps cookies between calls. */
export class Browser {
  readonly cookies = new Map<string, string>();

  async call<P extends Record<string, string>>(
    handler: Handler<P>,
    options: { body?: unknown; params?: P; query?: string; headers?: Record<string, string>; method?: string } = {},
  ): Promise<{ status: number; body: Json; response: Response }> {
    const { body, query = '', headers, method = body === undefined ? 'GET' : 'POST' } = options;
    const request = new Request(`http://haanji.test/x${query}`, {
      method,
      headers: {
        host: 'haanji.test',
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    // Without parameters this is undefined, as in a production build.
    const response = await handler(request, { params: Promise.resolve(options.params as P) });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      this.cookies.set(name!, value!);
    }
    const isJson = response.headers.get('content-type')?.includes('json');
    return { status: response.status, body: isJson ? await response.json() : null, response };
  }
}
