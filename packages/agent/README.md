# @haanji/agent

The Haanji chat assistant: any of four model providers (Vercel AI SDK 7) over the Haanji MCP tools.
The rules on diet, allergies, money and confirmation are enforced by the MCP server. This package
adds the one check that needs the conversation: the turn gate.

## Choose a model

| `AI_PROVIDER` | Key | Default model |
| --- | --- | --- |
| `gemini` | `GOOGLE_GENERATIVE_AI_API_KEY` or `GEMINI_API_KEY` | `gemini-3.5-flash-lite` |
| `groq` | `GROQ_API_KEY` | `openai/gpt-oss-120b` |
| `openrouter` | `OPENROUTER_API_KEY` | `google/gemini-3.5-flash-lite` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` |

Without `AI_PROVIDER`, the first row with a key is used. `AI_MODEL` overrides the default model.
`resolveAgentConfig()` says what is selected, or which key is missing, and never returns a key.

`createAgentModelChain()` returns that model and its backup: `AI_FALLBACK_PROVIDER`, or the first other
row with a key; `none` turns it off. Pass the backup to a turn as `fallbackModel`.

Prices for `estimateCostUsd` are in `src/providers.ts`, with sources and the date they were checked.
A model that is not listed there costs `null`, not zero.

## Run a turn

```ts
const result = await runHaanjiTurn({ messages, userProfile, mcpUrl, bearerToken });
messages.push(...result.responseMessages);
```

`streamHaanjiTurn` takes the same options and yields `model_failover`, `text_delta`, `tool_start`, `tool_end`,
`guard_block`, `preview_ready`, `order_placed`, and finally `done` or `error`.

## The turn gate

`place_order` runs only if the user has sent a message since its `confirmation_id` was issued. Above
₹2,000 the first `place_order` issues a new id, so a second reply is needed. An id that the gate has
not seen being issued is refused. For this to work across turns, the caller must:

- keep every user message in `messages`, because the gate counts them; and
- keep the tool messages (append `responseMessages`), or pass `pendingConfirmation` and
  `lastOrderId` from the last result.

Store this history on the server. The gate trusts it, so a browser must not be able to write tool
messages. The gate does not judge whether the reply means yes: the prompt covers that.
