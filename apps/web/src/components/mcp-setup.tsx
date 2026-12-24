'use client';

import type { McpTokenInfo } from '@haanji/commerce';
import { Check, Copy } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { formatDate } from '@/lib/options';
import { Badge, Button, Code, Field, Loading, Notice, Problem } from './ui';

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => {
            setState('copied');
            setTimeout(() => setState('idle'), 2000);
          },
          () => setState('failed'),
        )
      }
    >
      {state === 'copied' ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy it' : label}
    </Button>
  );
}

const Snippet = ({ label, text }: { label: string; text: string }) => (
  <div className="mt-3">
    <pre
      // Focusable, so that it can be scrolled with the keyboard.
      tabIndex={0}
      role="region"
      aria-label={label}
      className="overflow-x-auto rounded-lg bg-ink p-4 font-mono text-[13px] leading-relaxed text-canvas"
    >
      {text}
    </pre>
    <div className="mt-2"><CopyButton text={text} /></div>
  </div>
);

const json = (value: unknown) => JSON.stringify(value, null, 2);

function clients(url: string, token: string) {
  const auth = `Bearer ${token}`;
  return [
    {
      name: 'Claude Desktop',
      how: 'Add this to claude_desktop_config.json (Settings, Developer, Edit config) and restart. It needs Node.js: mcp-remote passes your token to the remote server.',
      text: json({
        mcpServers: {
          haanji: {
            command: 'npx',
            args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${HAANJI_AUTH}'],
            env: { HAANJI_AUTH: auth },
          },
        },
      }),
    },
    {
      name: 'Cursor',
      how: 'Add this to ~/.cursor/mcp.json, or to .cursor/mcp.json in a project.',
      text: json({ mcpServers: { haanji: { url, headers: { Authorization: auth } } } }),
    },
    {
      name: 'Claude Code',
      how: 'Run this in a terminal. Any other client with custom HTTP connectors works with the same URL and header.',
      text: `claude mcp add --transport http haanji ${url} \\\n  --header "Authorization: ${auth}"`,
    },
    {
      name: 'MCP Inspector',
      how: 'Run this, choose Streamable HTTP, enter the URL, and add the Authorization header.',
      text: `npx @modelcontextprotocol/inspector\n\nURL: ${url}\nAuthorization: ${auth}`,
    },
  ];
}

export function McpSetup() {
  const [tokens, setTokens] = useState<McpTokenInfo[] | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [client, setClient] = useState(0);

  const load = useCallback(
    () =>
      api<{ tokens: McpTokenInfo[] }>('/api/auth/tokens').then(
        (r) => setTokens(r.tokens),
        (cause) => setError(toBody(cause)),
      ),
    [],
  );
  useEffect(() => void load(), [load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (cause) {
      setError(toBody(cause));
    } finally {
      setBusy(false);
    }
  };
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const label = String(new FormData(form).get('label') ?? '').trim();
    void run(async () => {
      const { token } = await api<{ token: string }>('/api/auth/tokens', { body: label ? { label } : {} });
      setCreated(token);
      form.reset();
    });
  };

  // This component renders only for a signed-in user, so never on the server.
  const { origin } = window.location;
  const all = clients(`${origin}/mcp`, created ?? 'YOUR_TOKEN');
  const chosen = all[client]!;
  const active = tokens?.filter((t) => !t.revokedAt);

  return (
    <div className="space-y-10">
      <section>
        <h2 className="font-display text-2xl font-bold">Your access tokens</h2>
        <p className="mt-1 max-w-2xl text-walnut">
          A token lets an assistant search, fill your cart and order as you, inside your diet,
          allergy and budget rules. Treat it like a password.
        </p>
        <form onSubmit={create} className="mt-4 flex max-w-lg flex-wrap items-end gap-3">
          <Field className="min-w-48 flex-1" label="Name this token" name="label" maxLength={80} placeholder="Claude on my laptop" />
          <Button type="submit" busy={busy}>Create token</Button>
        </form>
        {created && (
          <div className="mt-4 max-w-2xl">
            <Notice tone="green" title="Copy your token now. It will not be shown again.">
              <p className="my-2 font-mono text-sm break-all">{created}</p>
              <CopyButton text={created} label="Copy token" />
            </Notice>
          </div>
        )}
        {error && <div className="mt-4 max-w-2xl"><Problem error={error} /></div>}
        {!active ? (
          <Loading />
        ) : active.length === 0 ? (
          <p className="mt-4 text-walnut">No active tokens.</p>
        ) : (
          <ul className="mt-4 max-w-2xl divide-y divide-line rounded-xl border border-line bg-white">
            {active.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="font-semibold">{t.label} <Code>{t.tokenPrefix}…</Code></p>
                  <p className="text-sm text-walnut">
                    Created {formatDate(t.createdAt)}. {t.lastUsedAt ? `Last used ${formatDate(t.lastUsedAt)}.` : 'Not used yet.'}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  aria-label={`Revoke ${t.label}`}
                  onClick={() => run(async () => void (await api(`/api/auth/tokens/${t.id}`, { method: 'DELETE' })))}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="font-display text-2xl font-bold">Connect an assistant</h2>
        <p className="mt-1 text-walnut">
          Server address: <span className="font-mono text-sm text-ink">{origin}/mcp</span>{' '}
          <Badge>Streamable HTTP</Badge>
        </p>
        <div role="group" aria-label="Assistant" className="mt-4 flex flex-wrap gap-2">
          {all.map(({ name }, i) => (
            <Button key={name} size="sm" variant={i === client ? 'primary' : 'secondary'} aria-pressed={i === client} onClick={() => setClient(i)}>
              {name}
            </Button>
          ))}
        </div>
        <p className="mt-4 max-w-2xl">{chosen.how}</p>
        {!created && <p className="mt-1 text-sm text-walnut">Create a token above and it is filled in here for you.</p>}
        <div className="max-w-3xl"><Snippet label={`Setup for ${chosen.name}`} text={chosen.text} /></div>
      </section>

      <section className="max-w-3xl">
        <h2 className="font-display text-2xl font-bold">Test with a throwaway user</h2>
        <p className="mt-1 text-walnut">
          <Code>POST /api/eval/token</Code> creates a separate user with any profile and returns a
          token for it. Your account is not touched. The limit is 120 requests a minute.
        </p>
        <Snippet
          label="Test commands"
          text={`curl -s ${origin}/api/eval/token \\
  -H 'Content-Type: application/json' \\
  -d '{"diet":"jain","allergens":["peanut"],"city":"Mumbai","budget":500}'

curl -s ${origin}/mcp \\
  -H 'Authorization: Bearer TOKEN_FROM_ABOVE' \\
  -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`}
        />
      </section>
    </div>
  );
}
