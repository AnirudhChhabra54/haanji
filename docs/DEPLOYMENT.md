# Deploy to Vercel and Neon


1. **Database.** Create a Neon project and copy its **pooled** connection string.
2. **Import.** In Vercel, import the repo and set **Root Directory** to `apps/web`. Leave access to
   files outside it on, because the app uses the workspace packages.
   [`vercel.json`](../apps/web/vercel.json) sets the install and build commands.
3. **Environment variables:**

   | Variable | | Value |
   | --- | --- | --- |
   | `DATABASE_URL` | Required | The Neon string. Vercel has no persistent disk, so PGlite cannot be used |
   | `AI_PROVIDER` | For the chat | `gemini`, `groq`, `openrouter` or `anthropic` |
   | `AI_FALLBACK_PROVIDER` | Optional | Takes over when `AI_PROVIDER` is rate limited or down. Default: the first other provider with a key, such as `groq`. `none` turns it off |
   | `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` | For the chat | The key of that provider |
   | `NEXT_PUBLIC_APP_URL` | Recommended | `https://your-app.vercel.app`; read at build time |
   | `GROQ_API_KEY` | For Whisper voice | Also with another chat provider. Without it, voice uses the browser |
   | `DAILY_CHAT_CAP` | Optional | Chat messages a day, all users together. Default `500` |
   | `ALLOW_DEMO_MODE` | Optional | `false` turns off the demo accounts |

4. **Deploy.** There is no migration step: the first request creates the tables and loads the dataset.
   Make that request the health check below, so that no visitor waits for it.
5. **Check it:**

   ```sh
   APP=https://your-app.vercel.app

   # Creates and seeds the database the first time. Expect "status":"ok","dbMode":"postgres",
   # "restaurantCount":120,"dishCount":3000 and, with a model key, "aiConfigured":true.
   curl -s $APP/api/health

   TOKEN=$(curl -s -X POST $APP/api/eval/token -H 'Content-Type: application/json' \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Pune"}' | sed 's/.*"token":"\([^"]*\)".*/\1/')

   # Expect the 10 tools, then 401 without a token.
   curl -s -X POST $APP/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   curl -s -o /dev/null -w '%{http_code}\n' -X POST $APP/mcp

   # The full guardrail suite against the deployment.
   EVAL_BASE_URL=$APP pnpm eval -- --mode=deterministic
   ```

If `/api/health` answers `503`, the reason is in the Vercel function log, not in the reply.

The deterministic results above come from a local production build.
