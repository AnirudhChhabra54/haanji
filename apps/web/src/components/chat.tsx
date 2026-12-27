'use client';

import type { Weather } from '@haanji/commerce';
import { ArrowUp, Loader2, Mic, Receipt, Square, Trash2, Volume2, VolumeX } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AiStatus } from '@/app/api/chat/route';
import { ApiError, api, readSse, toBody } from '@/lib/api-client';
import type { ChatMessage } from '@/lib/chat-store';
import type { ChatEvent } from '@/lib/chat-turn';
import type { ApiErrorBody } from '@/lib/http';
import { rupees } from '@/lib/options';
import { useDictation, useReadAloud } from '@/lib/use-voice';
import { useApp } from './app-provider';
import { TraceCard } from './trace-card';
import { Button, Notice } from './ui';

const STARTERS = [
  'Kuch teekha mangwao, 300 ke andar, peanut mat daalna',
  'Order something spicy under ₹300',
  'Light Jain lunch in Mumbai',
  'Something nice',
];
const CART_TOOLS = new Set(['add_to_cart', 'update_cart_item', 'clear_cart']);

const newMessage = (role: ChatMessage['role'], text = ''): ChatMessage => ({
  id: crypto.randomUUID(),
  role,
  text,
  trace: [],
});

/** Bold text, bullets and line breaks are all that the assistant uses. */
function RichText({ text }: { text: string }) {
  const inline = (line: string) =>
    line.split(/(\*\*[^*]+\*\*)/).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : (
        part
      ),
    );
  return text.split('\n').map((line, i) => {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    return (
      <p key={i} className={bullet ? 'relative pl-4 before:absolute before:left-0 before:content-["•"]' : 'min-h-[0.6em]'}>
        {inline(bullet ? bullet[1]! : line)}
      </p>
    );
  });
}

export function Chat({
  weather,
  onShowSlip,
  children,
}: {
  weather: Weather;
  /** Brings the order slip into view on small screens. */
  onShowSlip(): void;
  /** Shown above the transcript. */
  children: ReactNode;
}) {
  const app = useApp();
  const { confirmation } = app;
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState<AbortController | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const dictation = useDictation({ server: voiceAvailable, draft, setDraft });
  const voice = useReadAloud();

  useEffect(() => {
    api<{ ai: AiStatus; voiceAvailable: boolean; messages: ChatMessage[] }>('/api/chat').then(
      (r) => {
        setAi(r.ai);
        setVoiceAvailable(r.voiceAvailable);
        setMessages(r.messages);
      },
      (cause) => setError(toBody(cause)),
    );
  }, []);
  useEffect(() => {
    if (messages.length) end.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const editReply = (edit: (message: ChatMessage) => ChatMessage) =>
    setMessages((all) => [...all.slice(0, -1), edit(all.at(-1)!)]);

  const handle = (event: ChatEvent, replyId: string) => {
    switch (event.type) {
      case 'text_delta':
        return editReply((m) => ({ ...m, text: m.text + event.text }));
      case 'model_failover':
        return editReply((m) => ({ ...m, failover: { from: event.from, to: event.to } }));
      case 'tool_start':
        return editReply((m) => ({
          ...m,
          trace: [
            ...m.trace,
            { id: event.id, toolName: event.toolName, args: event.args, outcome: 'running', warnings: [] },
          ],
        }));
      case 'tool_end': {
        const { entry } = event;
        editReply((m) => ({ ...m, trace: m.trace.map((t) => (t.id === entry.id ? entry : t)) }));
        if (CART_TOOLS.has(entry.toolName)) app.setConfirmation(null);
        if (CART_TOOLS.has(entry.toolName) || entry.toolName === 'preview_order') void app.refreshCart();
        return;
      }
      case 'preview_ready':
        return app.setConfirmation(event);
      case 'order_placed':
        app.setConfirmation(null);
        app.setActiveOrderId(event.orderId);
        app.ordersChanged();
        void app.refreshCart();
        return;
      case 'done':
        // A closing note is only in the result.
        return voice.announce(replyId, event.result.text);
      case 'error':
        editReply((m) => ({ ...m, error: { code: event.code, message: event.message } }));
    }
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || reply) return;
    // Otherwise late speech would refill the box that is emptied here.
    dictation.cancel();
    const stop = new AbortController();
    const answer = newMessage('assistant');
    setReply(stop);
    setError(null);
    setDraft('');
    setMessages((all) => [...all, newMessage('user', message), answer]);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, weather }),
        signal: stop.signal,
      });
      if (!response.ok) {
        const body = (await response.json()) as { error: ApiErrorBody };
        throw new ApiError(response.status, body.error);
      }
      for await (const event of readSse(response)) handle(event as ChatEvent, answer.id);
    } catch (cause) {
      const failure = stop.signal.aborted
        ? { code: 'ABORTED', message: 'This reply was stopped.' }
        : cause instanceof ApiError
          ? cause.body
          : { code: 'CONNECTION_LOST', message: 'The connection dropped. Check your cart, then try again.' };
      editReply((m) => ({ ...m, error: failure }));
      void app.refreshCart();
    } finally {
      setReply(null);
    }
  };

  const clear = async () => {
    reply?.abort();
    voice.stop();
    await api('/api/chat', { method: 'DELETE' }).catch(() => {});
    setMessages([]);
  };

  return (
    <section aria-label="Chat with Haanji" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
        {children}

        {ai && !ai.configured && (
          <Notice tone="amber" title="Chat needs an AI key. Everything else works without one.">
            <p>
              Set {(ai.options ?? []).map(({ env, label }, i, all) => (
                <span key={env}>
                  {i > 0 && (i === all.length - 1 ? ' or ' : ', ')}
                  <span className="font-mono text-xs">{env}</span> ({label})
                </span>
              ))} in <span className="font-mono text-xs">.env</span>, with <span className="font-mono text-xs">AI_PROVIDER</span> to match, and restart.
            </p>
            <p className="mt-1">
              Until then, <Link href="/browse" className="font-semibold underline">browse and order yourself</Link> or{' '}
              <Link href="/mcp-setup" className="font-semibold underline">connect your own AI assistant</Link>.
            </p>
          </Notice>
        )}
        {error && <Notice tone="red" code={error.code}>{error.message}</Notice>}

        {messages.length === 0 && (
          <div>
            <h2 className="font-display text-lg font-bold">Haan ji, what would you like?</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {STARTERS.map((text) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => send(text)}
                  className="rounded-2xl rounded-bl-sm border border-line-strong bg-white px-3.5 py-2 text-left text-[15px] hover:border-tandoor"
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}

        <ol className="space-y-5" aria-live="polite" aria-busy={reply !== null}>
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <li key={m.id} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-4 py-2.5 break-words whitespace-pre-wrap text-canvas">
                {m.text}
              </li>
            ) : (
              <li key={m.id} className="max-w-2xl space-y-2">
                {m.failover && (
                  <p className="w-fit rounded bg-husk px-1.5 py-0.5 text-xs text-walnut">
                    Switched to {m.failover.to}
                  </p>
                )}
                {m.trace.length > 0 && (
                  <div className="space-y-1.5" aria-live="off">
                    {m.trace.map((t) => (
                      <TraceCard key={t.id} trace={t} />
                    ))}
                  </div>
                )}
                {m.text ? (
                  <div className="leading-relaxed break-words"><RichText text={m.text} /></div>
                ) : (
                  !m.error && reply && i === messages.length - 1 && <p className="text-walnut">One moment…</p>
                )}
                {voice.supported && m.text && !(reply && i === messages.length - 1) && (
                  <Button
                    variant="quiet"
                    size="sm"
                    className="-ml-3"
                    aria-label={voice.speaking === m.id ? 'Stop reading this reply' : 'Listen to this reply'}
                    onClick={() => (voice.speaking === m.id ? voice.stop() : voice.read(m.id, m.text))}
                  >
                    {voice.speaking === m.id ? (
                      <Square aria-hidden className="size-3.5 fill-current" />
                    ) : (
                      <Volume2 aria-hidden className="size-4" />
                    )}
                    {voice.speaking === m.id ? 'Stop' : 'Listen'}
                  </Button>
                )}
                {m.error && (
                  <Notice tone={m.error.code === 'AI_NOT_CONFIGURED' || m.error.code === 'ABORTED' ? 'amber' : 'red'} code={m.error.code}>
                    {m.error.message}
                  </Notice>
                )}
              </li>
            ),
          )}
        </ol>
        {confirmation && messages.length > 0 && !reply && (
          <Button variant="secondary" onClick={onShowSlip} className="lg:hidden">
            <Receipt aria-hidden className="size-4" />
            See the order slip, {rupees(confirmation.total)}
          </Button>
        )}
        <div ref={end} />
      </div>

      <form
        className="border-t border-line bg-canvas px-4 py-3 sm:px-6"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        {/* The placeholder is hidden once there is text, so say it here too. */}
        <p role="status" className={dictation.phase === 'idle' ? 'sr-only' : 'mb-2 flex items-center gap-2 text-sm font-medium text-walnut'}>
          {dictation.phase === 'listening' && (
            <span aria-hidden className="relative flex size-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-tandoor opacity-75" />
              <span className="relative inline-flex size-2.5 rounded-full bg-tandoor" />
            </span>
          )}
          {dictation.phase === 'transcribing'
            ? 'Transcribing…'
            : dictation.phase === 'listening'
              ? 'Recording… tap the stop button to finish.'
              : ''}
        </p>
        {dictation.problem && <p role="alert" className="mb-2 text-sm text-chili">{dictation.problem}</p>}
        <div className="flex items-end gap-2 rounded-xl border border-field bg-white p-1.5 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-tandoor">
          <textarea
            aria-label="Message Haanji"
            rows={1}
            maxLength={2000}
            value={draft}
            placeholder={
              dictation.phase === 'listening'
                ? 'Listening…'
                : dictation.phase === 'transcribing'
                  ? 'Transcribing…'
                  : 'What do you feel like eating?'
            }
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(draft);
              }
            }}
            className="field-sizing-content max-h-36 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-walnut"
          />
          <Button
            variant="quiet"
            size="sm"
            disabled={!dictation.supported}
            aria-pressed={dictation.phase === 'listening'}
            aria-label={
              dictation.phase === 'listening'
                ? 'Stop listening'
                : dictation.phase === 'transcribing'
                  ? 'Cancel transcribing'
                  : 'Speak your order'
            }
            title={
              !dictation.supported
                ? 'This browser has no voice input. Try Chrome, Edge or Safari.'
                : dictation.phase === 'listening'
                  ? 'Recording… tap to stop'
                  : dictation.phase === 'transcribing'
                    ? 'Transcribing… tap to cancel'
                    : 'Speak your order'
            }
            onClick={() => {
              // The microphone would hear a reply that is being read.
              voice.stop();
              dictation.toggle();
            }}
            className={`relative size-10 px-0! transition-all ${
              dictation.phase === 'listening'
                ? 'bg-tandoor! text-white! hover:bg-tandoor-deep!'
                : dictation.phase === 'transcribing'
                  ? 'bg-tandoor-wash text-tandoor'
                  : ''
            }`}
          >
            {dictation.phase === 'listening' && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0 animate-ping rounded-md bg-tandoor opacity-35"
              />
            )}
            {dictation.phase === 'transcribing' ? (
              <Loader2 aria-hidden className="size-5 animate-spin" />
            ) : dictation.phase === 'listening' ? (
              <Square aria-hidden className="size-3.5 fill-current" />
            ) : (
              <Mic aria-hidden className="size-5" />
            )}
          </Button>
          {reply ? (
            <Button size="sm" aria-label="Stop the reply" onClick={() => reply.abort()} className="size-10 px-0!">
              <Square aria-hidden className="size-4 fill-current" />
            </Button>
          ) : (
            <Button type="submit" size="sm" aria-label="Send" disabled={!draft.trim()} className="size-10 px-0!">
              <ArrowUp aria-hidden className="size-5" />
            </Button>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-1 text-sm">
          <Button
            variant="quiet"
            size="sm"
            disabled={!voice.supported}
            aria-pressed={voice.on}
            onClick={voice.toggle}
            title={voice.supported ? undefined : 'This browser cannot read aloud.'}
          >
            {voice.on ? <Volume2 aria-hidden className="size-4" /> : <VolumeX aria-hidden className="size-4" />}
            {voice.on ? 'Reading replies aloud' : 'Read replies aloud'}
          </Button>
          {messages.length > 0 && (
            <Button variant="quiet" size="sm" className="ml-auto" onClick={clear}>
              <Trash2 aria-hidden className="size-4" />
              Clear chat
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
