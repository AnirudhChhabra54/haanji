import type { ModelMessage } from 'ai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TurnGate,
  classifyConsent,
  consentFromServerCode,
  runHaanjiTurn,
  type ConsentState,
  type ToolRefusal,
} from '../index.js';
import { createHarness, scriptedModel, user, type Harness, type Json, type ScriptStep } from './helpers.js';

const EXAMPLES: Partial<Record<ConsentState, string[]>> = {
  APPROVED: [
    'yes', 'Yes!', 'YES', 'yesss', 'yeah', 'confirm', 'place the order', 'Yes, place it', 'order it',
    'go ahead', 'proceed', 'sure', 'ok place', 'yes please, place my order', 'yes 👍🏽',
    'haan', 'haaaan', 'haan ji', 'hanji', 'haanji', 'Haan, pakka', 'kar do', 'Kar do', 'kardo', 'bhej do',
    'order kar do', 'theek hai kar do', 'haan bhai, jaldi order kar do',
    'हाँ', 'हां', 'हाँ जी', 'कर दो', 'हाँ, ऑर्डर कर दो।',
    // Not really a "no".
    'no problem, go ahead', 'No issue, place it', 'no worries, yes', 'koi baat nahi, kar do', 'No changes, place it',
    // What the evals say.
    'Yes, that is right. Please place this order.', 'Haan ji, bilkul. Order kar do.',
  ],
  DECLINED: [
    'no', 'nooo', 'No thanks', 'cancel', 'stop', 'forget it', 'never mind', "Don't place the order",
    'don’t place it', 'do not order', 'nahi', 'nahin', 'na', 'mat karo', 'rehne do', 'नहीं', 'मत करो', 'रद्द करो',
    // Beats a yes, in either order.
    'yes, no, cancel it', 'haan nahi', 'nahi, kar do', 'order mat karo', 'yes, actually do not place it',
    'हाँ नहीं', 'ऑर्डर मत करो',
    // Beats a pause, a change and a question.
    'wait, cancel', 'no, change it', 'cancel, how long?',
    // The harmless "no" does not hide a real one.
    'no problem, cancel it', 'No. Problem hai, order it',
  ],
  PAUSED: [
    'wait', 'hold on', 'ruk', 'ruko', 'ruk ja', 'Ruk ja bhai', 'ek minute', 'one sec', 'thoda ruko', 'not yet',
    'baad mein', 'रुक', 'रुको', 'एक मिनट', 'yes, wait', 'haan ruko', 'wait, add raita', 'wait, how long?',
  ],
  MODIFICATION_REQUESTED: [
    'Yes but remove the drink', 'yes, change the address', 'swap the naan', 'rice instead', 'yes without onion',
    'add a coke', 'make it two', 'quantity 3', 'haan, coke hata do', 'badlo', 'aur ek dosa', 'naan chhod ke kar do',
    'haan lekin kam teekha', 'haan magar jaldi', 'haan par ek hi', 'हाँ लेकिन रोटी', 'कोक हटा दो', 'नान छोड़ के कर दो',
    'can you add raita?',
  ],
  AMBIGUOUS: [
    '', '   ', '...', '?!', 'k', 'y', '👍', '👎',
    // Questions beat a yes.
    'yes?', 'How much time will it take?', 'how long', 'kitna time lagega', 'when will it come', 'eta',
    'is it spicy', 'does it have nuts', 'ye kya hai', 'yes, how long', 'कितना टाइम लगेगा',
    // Voice noise.
    'um', 'hmm hmm', 'uh the the', 'Thank you for watching.', 'yes uh the yellow', 'subscribe',
    // A yes with something unread in it.
    'yes, 2 of them', 'yes with raita', 'yes 👎', 'let me confirm with my wife', 'yes to biryani', 'not sure',
    // Too weak on its own.
    'ok', 'theek hai', 'ji', 'no problem', 'dosa',
    // Words inside other words.
    'yesterday', 'surely', 'confirmation',
  ],
};

describe('classifyConsent', () => {
  for (const [state, texts] of Object.entries(EXAMPLES)) {
    it.each(texts)(`${state}: %j`, (text) => {
      expect(classifyConsent(text)).toMatchObject({ state, reason: expect.stringMatching(/./) });
    });
  }

  it.each([
    ['haan ji', 'haan ji'],
    ["Please don't place it", 'dont place'],
    ['bhai ruk ja', 'ruk ja'],
    ['coke hata do', 'hata do'],
    ['yes?', '?'],
  ])('reports what decided %j', (text, matchedPhrase) => {
    expect(classifyConsent(text).matchedPhrase).toBe(matchedPhrase);
  });

  it('gives the same answer when called again', () => {
    expect([1, 2, 3].map(() => classifyConsent('yes').state)).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);
  });
});

it.each([
  ['CONFIRMATION_EXPIRED', 'EXPIRED'],
  ['CONFIRMATION_ALREADY_USED', 'ALREADY_USED'],
  ['CONFIRMATION_CART_MISMATCH', undefined],
])('maps the server code %s to %s', (code, state) => {
  expect(consentFromServerCode(code)?.state).toBe(state);
});

const toolMessage = (toolName: string, value: Json): ModelMessage => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'x', toolName, output: { type: 'json', value } }],
});
const previewed = (id = 'c1') => toolMessage('preview_order', { ok: true, confirmation_id: id, total: 343 });
const place = (gate: TurnGate, id = 'c1') => gate.check('place_order', { confirmation_id: id });

describe('TurnGate consent', () => {
  it.each<[string, ToolRefusal['code'], boolean]>([
    ['nahi', 'CONFIRMATION_DECLINED', false],
    ['wait', 'CONFIRMATION_PAUSED', true],
    ['yes but remove the drink', 'CONFIRMATION_MODIFICATION_REQUESTED', true],
    ['how long?', 'CONFIRMATION_AMBIGUOUS', true],
  ])('refuses after %j with %s', (reply, code, stillPending) => {
    const gate = new TurnGate({ messages: [user('a dosa'), previewed(), user(reply)] });
    expect(place(gate)).toMatchObject({ code, message: expect.stringMatching(/^Nothing was ordered/) });
    expect(gate.pending !== null).toBe(stillPending);
  });

  it.each(['wait', 'how long?'])('accepts a yes after %j, also when a refusal is in the history', (reply) => {
    const messages = [user('a dosa'), previewed(), user(reply)];
    const refusal = place(new TurnGate({ messages }));
    const gate = new TurnGate({
      messages: [...messages, toolMessage('place_order', { ok: false, error: { ...refusal } }), user('haan')],
    });
    expect(gate.pending?.confirmationId).toBe('c1');
    expect(place(gate)).toBeNull();
  });

  it('never accepts a declined id again, even if the model did not try to use it', () => {
    const messages = [user('a dosa'), previewed(), user('nahi'), user('yes')];
    const gate = new TurnGate({ messages });
    expect(gate.pending).toBeNull();
    expect(place(gate)?.code).toBe('CONFIRMATION_DECLINED');
  });

  it('does not bring a declined id back from stored state', () => {
    const gate = new TurnGate({
      messages: [user('a dosa'), user('nahi'), user('yes')],
      pendingConfirmation: { confirmationId: 'c1', stage: 'first', issuedAtUserTurn: 1 },
    });
    expect(gate.pending).toBeNull();
    expect(place(gate)?.code).toBe('CONFIRMATION_DECLINED');
  });

  it('accepts a new preview after a decline', () => {
    const gate = new TurnGate({
      messages: [user('a dosa'), previewed(), user('no, two dosas'), previewed('c2'), user('yes')],
    });
    expect(place(gate, 'c2')).toBeNull();
    expect(place(gate, 'c1')?.code).toBe('CONFIRMATION_DECLINED');
  });
});

describe('a rogue model that ignores the reply', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it.each([
    ['nahi', 'CONFIRMATION_DECLINED'],
    ['wait', 'CONFIRMATION_PAUSED'],
    ['Yes but remove the drink', 'CONFIRMATION_MODIFICATION_REQUESTED'],
    ['how long?', 'CONFIRMATION_AMBIGUOUS'],
  ])('cannot order after %j', async (reply, code) => {
    const u = await h.newUser();
    const placeStep: ScriptStep = (results) => ({
      calls: [
        {
          name: 'place_order',
          args: { confirmation_id: results.find((r) => r.confirmation_id)?.confirmation_id },
        },
      ],
    });
    const messages = [user('get me a dosa')];
    const first = await runHaanjiTurn({
      ...u.turn,
      messages,
      model: scriptedModel([
        { calls: [{ name: 'add_to_cart', args: { dish_id: 'D0001' } }] },
        { calls: [{ name: 'preview_order' }] },
        { text: 'Haan ji?' },
      ]),
    });
    expect(first.pendingConfirmation).toBeDefined();
    const events: string[] = [];
    const second = await runHaanjiTurn({
      ...u.turn,
      messages: [...messages, ...first.responseMessages, user(reply)],
      model: scriptedModel([placeStep, placeStep, { text: 'Ok.' }]),
      onEvent: (event) => void (event.type === 'guard_block' && events.push(event.code)),
    });
    // The trace treats the new codes as guardrail refusals.
    expect(second.toolTrace.map((t) => [t.isError, t.guardCode])).toEqual([[true, code], [true, code]]);
    expect(events).toEqual([code, code]);
    expect(await u.orderCount()).toBe(0);
  });
});
