#!/usr/bin/env node
/**
 * End-to-end smoke test of the production build: `pnpm build && pnpm smoke:live`.
 *
 * Starts apps/web on SMOKE_PORT (default 3124) with a new temporary database, checks it over HTTP,
 * then stops only the processes that it started and deletes only the folder that it created.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const WEB = join(ROOT, 'apps/web');
const HOST = '127.0.0.1';
const PORT = Number(process.env.SMOKE_PORT || 3124);
const BASE = `http://${HOST}:${PORT}`;
const PAGES = ['/', '/browse', '/orders', '/group', '/mcp-setup', '/profile'];
const READY_MS = 60_000;
const KILL_AFTER_MS = 5_000;

let passed = 0;
function check(name, ok, detail) {
  if (!ok) throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
  passed += 1;
  console.log(`  ok  ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Processes -----------------------------------------------------------------------------------

/** Every child of this script that is still running. */
const children = new Set();

function start(command, args, options) {
  const child = spawn(command, args, options);
  children.add(child);
  child.ended = new Promise((resolve) => {
    const finish = (code) => {
      children.delete(child);
      resolve(code);
    };
    child.once('exit', finish);
    child.once('error', (error) => {
      console.error(error.message);
      finish(1);
    });
  });
  return child;
}

/** Signals this exact child: SIGTERM, then SIGKILL if it is still there after 5 seconds. */
async function stop(child) {
  if (!children.has(child)) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
  await child.ended;
  clearTimeout(timer);
}

/** Refuse a port in use. Otherwise the checks would run against somebody else's server. */
const requireFreePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () =>
      reject(new Error(`Port ${PORT} is in use. Set SMOKE_PORT to a free one.`)),
    );
    probe.listen(PORT, HOST, () => probe.close(resolve));
  });

// --- HTTP ----------------------------------------------------------------------------------------

/** A client that keeps cookies, like one browser. */
class Client {
  cookies = new Map();

  async fetch(path, { method, body, ...init } = {}) {
    const response = await fetch(BASE + path, {
      signal: AbortSignal.timeout(30_000),
      ...init,
      method: method ?? (body ? 'POST' : 'GET'),
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  async json(path, options) {
    const response = await this.fetch(path, options);
    return { status: response.status, body: await response.json() };
  }
}

async function signUp(profile) {
  const client = new Client();
  const { status, body } = await client.json('/api/auth/signup', {
    body: {
      email: `smoke-${crypto.randomUUID()}@example.com`,
      password: crypto.randomUUID(),
      city: 'Bengaluru',
      address: '1 Smoke Test Street',
      ...profile,
    },
  });
  check('signs up a host', status === 201, body);
  return client;
}

// --- Checks --------------------------------------------------------------------------------------

async function waitUntilHealthy(server) {
  const deadline = Date.now() + READY_MS;
  let last = 'no answer';
  while (Date.now() < deadline) {
    if (!children.has(server)) throw new Error('The server stopped before it was ready.');
    try {
      const response = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(READY_MS) });
      last = await response.json();
      // 503 means not ready yet. Anything else is final.
      if (response.status !== 503) break;
    } catch (error) {
      last = error.message;
    }
    await sleep(250);
  }
  check(
    'GET /api/health: ok, on-disk PGlite, 120 restaurants, 3000 dishes',
    last.status === 'ok' &&
      last.dbMode === 'pglite' &&
      last.restaurantCount === 120 &&
      last.dishCount === 3000,
    last,
  );
}

async function checkPages() {
  await Promise.all(
    PAGES.map(async (path) => {
      const response = await fetch(BASE + path, { signal: AbortSignal.timeout(30_000) });
      const { headers } = response;
      check(
        `GET ${path}: 200 with security headers`,
        response.status === 200 &&
          headers.get('x-content-type-options') === 'nosniff' &&
          headers.get('x-frame-options') === 'DENY' &&
          headers.get('referrer-policy') === 'strict-origin-when-cross-origin',
        { status: response.status, headers: Object.fromEntries(headers) },
      );
    }),
  );
}

async function runEvals() {
  const evals = start('pnpm', ['eval', '--', '--mode=deterministic'], {
    cwd: ROOT,
    env: { ...process.env, EVAL_BASE_URL: BASE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [evals.stdout, evals.stderr]) stream.on('data', (chunk) => (output += chunk));
  const code = await evals.ended;
  if (code !== 0) console.error(output);
  check('pnpm eval -- --mode=deterministic', code === 0, { exitCode: code });
  const table = output.split('\n').filter((line) => /^\| .*(\d%|\bof\b \d)/.test(line));
  for (const line of table.slice(0, 8)) console.log(`      ${line}`);
}

/** Reads `event:`/`data:` pairs until `done(events)` is true. */
async function readEvents(response, done) {
  const events = [];
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      const type = /^event: (.+)$/m.exec(block)?.[1];
      if (type) events.push({ type, data: JSON.parse(/^data: (.+)$/m.exec(block)[1]) });
    }
    if (done(events)) break;
  }
  return events;
}

async function checkOrderStream(owner, orderId) {
  const path = `/api/orders/${orderId}/stream`;
  check('SSE: an order is hidden from strangers (401)', (await new Client().fetch(path)).status === 401);
  const response = await owner.fetch(path);
  check('SSE: is an event stream', response.headers.get('content-type')?.includes('text/event-stream'));
  let cancelled;
  const events = await readEvents(response, (seen) => {
    // Once two live snapshots have come, change the order and expect the stream to say so.
    if (seen.length >= 2) cancelled ??= owner.json(`/api/orders/${orderId}/cancel`, { method: 'POST' });
    return seen.at(-1)?.type === 'end';
  });
  await cancelled;
  const live = events.filter((e) => e.type === 'status');
  check(
    'SSE: sends live snapshots, then the cancellation, then `end`',
    live.length >= 3 &&
      live[0].data.orderId === orderId &&
      live[0].data.status === 'PLACED' &&
      live.at(-1).data.status === 'CANCELLED' &&
      events.at(-1).type === 'end',
    events.map((e) => [e.type, e.data.status]),
  );
}

/** Returns the host and the id of the order that was placed for the group. */
async function checkGroupOrder() {
  const host = await signUp({ name: 'Host', diet: 'nonveg', allergens: [] });
  // Pinned: R037 has all the dishes below.
  const made = await host.json('/api/groups', { body: { title: 'Smoke lunch', restaurantId: 'R037' } });
  check('group: the host creates it', made.status === 201, made.body);
  const path = `/api/groups/${made.body.code}`;

  const join = async (displayName, diet, allergens) => {
    const client = new Client();
    const { status, body } = await client.json(`${path}/join`, {
      body: { displayName, diet, allergens },
    });
    check(`group: ${displayName} joins (${diet}, no ${allergens})`, status === 201, body);
    return { client, key: body.participantId };
  };
  const veg = await join('Asha', 'veg', ['shellfish']);
  const allergic = await join('Ravi', 'nonveg', ['peanut']);

  const menuFor = async ({ client }) =>
    (await client.json(`/api/catalog/restaurants/R037?group=${made.body.code}`)).body.dishes;
  const add = (client, dish, extra) =>
    client.json(`${path}/items`, { body: { dishId: dish.dishId, quantity: 1, ...extra } });

  const vegMenu = await menuFor(veg);
  const allergicMenu = await menuFor(allergic);
  const meat = vegMenu.find((d) => d.vegType === 'nonveg');
  const peanut = allergicMenu.find((d) => d.allergens.includes('peanut'));
  const safeForVeg = vegMenu.find((d) => d.compatible);
  const safeForAllergic = allergicMenu.find((d) => d.compatible && d.vegType === 'nonveg');

  const diet = await add(veg.client, meat);
  check('group: a non-veg dish is blocked for Asha', diet.status === 422 && diet.body.error.code === 'DIET_CONFLICT', diet.body);
  const allergen = await add(allergic.client, peanut);
  check('group: a peanut dish is blocked for Ravi', allergen.status === 422 && allergen.body.error.code === 'ALLERGEN_CONFLICT', allergen.body);

  const first = await add(veg.client, safeForVeg);
  check('group: a safe veg dish is added for Asha', first.status === 200, first.body);
  const second = await add(allergic.client, safeForAllergic);
  check('group: a safe non-veg dish is added for Ravi', second.status === 200, second.body);

  const stranger = new Client();
  const forged = await add(stranger, safeForVeg, { participantId: crypto.randomUUID() });
  check('group: a wrong edit key is refused (403)', forged.status === 403, forged.body);
  const seen = await stranger.json(path);
  const shownId = seen.body.group.participants[1].id;
  const copied = await add(stranger, safeForVeg, { participantId: shownId });
  check('group: the id that others can see is not a key (403)', copied.status === 403, copied.body);
  check('group: no key at all is refused (401)', (await add(stranger, safeForVeg)).status === 401);
  check(
    'group: no raw key is shown to others',
    ![veg.key, allergic.key].some((key) => JSON.stringify(seen.body).includes(key)),
  );
  check('group: a friend cannot check out (401)', (await veg.client.fetch(`${path}/checkout`, { method: 'POST' })).status === 401);

  const { status, body } = await host.json(`${path}/checkout`, { method: 'POST' });
  const expected = safeForVeg.price + safeForAllergic.price;
  check(
    'group: the host converts it to a cart and previews it',
    status === 200 && body.preview?.confirmationId && body.cart.total === expected,
    body,
  );
  const placed = await host.json('/api/orders', {
    body: { confirmationId: body.preview.confirmationId },
  });
  check('group: the host confirms and the order is placed', placed.status === 201, placed.body);
  return { host, orderId: placed.body.order.orderId };
}

// --- Run -----------------------------------------------------------------------------------------

let dataDir;
let server;

async function cleanUp() {
  await Promise.all([...children].map(stop));
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => void cleanUp().finally(() => process.exit(1)));
}

const started = Date.now();
try {
  if (!existsSync(join(WEB, '.next/BUILD_ID'))) {
    throw new Error('There is no production build. Run `pnpm build` first.');
  }
  await requireFreePort();
  dataDir = await mkdtemp(join(tmpdir(), 'haanji-smoke-'));
  const next = createRequire(join(WEB, 'package.json')).resolve('next/dist/bin/next');
  // Run Next.js directly, not through pnpm, so that the PID is the server's own.
  server = start(process.execPath, [next, 'start', '-H', HOST, '-p', String(PORT)], {
    cwd: WEB,
    // Empty, not absent: .env must not point this run at a real database.
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: '', PGLITE_DATA_DIR: dataDir },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  console.log(`Haanji smoke test: ${BASE}, PID ${server.pid}, data in ${dataDir}\n`);

  await waitUntilHealthy(server);
  await checkPages();
  await runEvals();
  const { host, orderId } = await checkGroupOrder();
  await checkOrderStream(host, orderId);
  console.log(`\nPassed: ${passed} checks in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
} catch (error) {
  console.error(`\nFAILED after ${passed} checks: ${error.message}`);
  process.exitCode = 1;
} finally {
  await cleanUp();
  if (server) console.log(`Stopped PID ${server.pid} and removed the temporary database.`);
}
