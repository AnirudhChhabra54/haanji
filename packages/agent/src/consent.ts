/**
 * Reads the user's reply to an order preview, in English, Hindi and Hinglish, without a model.
 *
 * It errs towards not ordering. Asking once more is cheap; a wrong order is not. So a "no", a pause,
 * a change or a question always beats a "yes", and a yes counts only when the whole message is made
 * of words known to be harmless: "yes" is approval, but "yes, the blue one" is not.
 */
export type ConsentState =
  | 'APPROVED'
  | 'DECLINED'
  | 'PAUSED'
  | 'AMBIGUOUS'
  | 'MODIFICATION_REQUESTED'
  /** These two come from the server, not from the text. See `consentFromServerCode`. */
  | 'EXPIRED'
  | 'ALREADY_USED';

export interface ConsentResult {
  state: ConsentState;
  reason: string;
  /** The words that decided it, normalized. */
  matchedPhrase?: string;
}

/**
 * Lowercase words with one space around each. Punctuation becomes a "," word, so that a phrase cannot
 * span it ("No. Problem hai" is not "no problem"). Emoji and other symbols stay, as unknown words.
 */
function normalize(text: string): string {
  const words = text
    .normalize('NFC')
    .toLowerCase()
    // Apostrophes ("don't"), zero-width characters, emoji variation selectors and skin tones.
    .replace(/['’‘`\u200b-\u200d\ufeff\ufe0f]|\p{Emoji_Modifier}/gu, '')
    .replace(/[-‐‑]/g, ' ')
    .replace(/[\p{P}\r\n]+/gu, ' , ')
    .replace(/\p{S}/gu, ' $& ')
    // "haaaan", "nooo", "yesss"
    .replace(/([a-z])\1{2,}/g, '$1')
    .trim()
    .split(/\s+/);
  return ` ${words.join(' ')} `;
}

/** Matches any of the comma-separated phrases as whole words. `\b` does not work for Devanagari. */
function phrases(...lists: string[]): RegExp {
  const all = lists
    .join(',')
    .split(',')
    .map((phrase) => normalize(phrase).trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  return new RegExp(`(?<= )(?:${all.join('|')})(?= )`, 'gu');
}

/** Negative words with no negative meaning. Removed before anything else is looked for. */
const NOT_REALLY_NO = phrases(
  'no problem, no problems, no issue, no issues, no worries, not a problem, not an issue',
  'no change, no changes, no other changes',
  'koi baat nahi, koi baat nahin, koi dikkat nahi, koi dikkat nahin, koi problem nahi, koi issue nahi',
  'कोई बात नहीं, कोई दिक्कत नहीं',
);

const DECLINE = phrases(
  'no, nope, nah, never, never mind, nevermind, no thanks, no thank you, forget it',
  "don't, don't place, don't order, do not, do not place, do not order",
  'cancel, cancel it, stop, abort',
  'nahi, nahin, nahee, nhi, nai, na, naa, mat, mat karo, rehne do, rahne do, chhodo, chodo, chhod do, chod do',
  'band karo, band kar do',
  'नहीं, नही, नहि, ना, न, मत, मत करो, रद्द, रद्द करो, कैंसल, कैंसिल, रहने दो, छोड़ो, छोड़ दो, बंद करो',
);

const PAUSE = phrases(
  'wait, hold, hold on, not yet, not now, later',
  'one sec, one second, one minute, one min, one moment, just a sec, just a second, just a minute, just a moment',
  '1 sec, 1 min, 1 minute, ek sec, ek second, ek min, ek minute, ek minat',
  'ruk, ruko, rukna, rukiye, rukie, ruk ja, ruk jao, thoda ruko, thehro, thahro, baad me, baad mein',
  'रुक, रुको, रुकिए, रुकिये, रुक जा, रुक जाओ, थोड़ा रुको, ठहरो, एक मिनट, एक सेकंड, बाद में',
);

const MODIFY = phrases(
  'change, swap, replace, instead, without, except, add, remove, extra, quantity, make it, but',
  'hata, hatao, hata do, hata dena, badlo, badal, badal do, aur ek, ek aur, bina',
  'chhod ke, chod ke, chhodke, chodke, chhod kar, ki jagah, lekin, magar, par',
  'हटा, हटाओ, हटा दो, बदलो, बदल, बदल दो, जोड़ो, जोड़ दो, और एक, एक और, बिना, छोड़ के, छोड़कर',
  'की जगह, लेकिन, मगर, पर',
);

const QUESTION = phrases(
  'how, how much time, how long, how much, when, when will, what, why, where, which, who, eta',
  'is it, is this, is that, is there, does it, does it have, can you, can i, could you, should i',
  'kitna, kitna time, kitne, kitni, kab, kab tak, kya, kya hai, kaise, kaisa, kaun, kahan, kyu, kyun',
  'कितना, कितने, कितनी, कब, क्या, कैसे, कैसा, कौन, कहाँ, कहां, क्यों',
);

const APPROVE = phrases(
  'yes, yeah, yep, yup, sure, confirm, proceed, go ahead, go for it, do it, ok place',
  'place it, order it, place order, place the order, place this order, place that order, place my order',
  'haan, han, haan ji, haanji, hanji, han ji, ji haan',
  'kar do, kardo, kar de, kar dijiye, kar dijiyega, kar dena, order karo, order kar do, order kardo',
  'confirm karo, theek hai kar do, bhej do, bhejdo, bhej dijiye',
  'हाँ, हां, हाँ जी, हां जी, जी हाँ, जी हां, कर दो, कर दीजिए, कर दीजिये, ऑर्डर करो, ऑर्डर कर दो',
  'भेज दो, भेज दीजिए, कन्फर्म, कन्फर्म करो',
);

/** Words that may stand next to a yes. They approve nothing alone. */
const FILLER = phrases(
  'please, pls, plz, ok, okay, okey, k, alright, fine, great, good, perfect, correct, right, now, thanks, thank you',
  'it, this, that, the, my, order, i, am, is, all, and, then, thats, its, looks, everything, nothing else, for me',
  'um, uh, umm, hmm, oh, hi, hey, hello, sir, madam, maam, boss, dear',
  'ji, jee, bhai, bhaiya, didi, yaar, theek, thik, hai, bilkul, pakka, sahi, achha, accha, acha, abhi, jaldi, se',
  'toh, to, ye, yeh, isko, ise, isse, aap, karo',
  'जी, भाई, भैया, यार, ठीक, है, बिल्कुल, बिलकुल, पक्का, सही, अच्छा, अभी, जल्दी, से, तो, ये, यह, इसे, इसको, ऑर्डर, प्लीज',
  '👍, 🙏, ✅, 👌, 😊, 🙂, 😋',
);

const find = (text: string, pattern: RegExp): string | undefined => text.match(pattern)?.[0];

const ambiguous = (reason: string, matchedPhrase?: string): ConsentResult => ({
  state: 'AMBIGUOUS',
  reason,
  ...(matchedPhrase ? { matchedPhrase } : {}),
});

/** Never returns `EXPIRED` or `ALREADY_USED`: only the server knows those. */
export function classifyConsent(text: string): ConsentResult {
  const raw = normalize(text);
  if (raw.replace(/[\s,]/g, '').length < 2) return ambiguous('The reply is empty or too short.');
  // The "," keeps the words on either side from joining into a new phrase.
  const reply = raw.replace(NOT_REALLY_NO, ',');

  const declined = find(reply, DECLINE);
  if (declined) return { state: 'DECLINED', reason: 'The user said no.', matchedPhrase: declined };

  const paused = find(reply, PAUSE);
  if (paused) return { state: 'PAUSED', reason: 'The user asked to wait.', matchedPhrase: paused };

  const change = find(reply, MODIFY);
  if (change) {
    return {
      state: 'MODIFICATION_REQUESTED',
      reason: 'The user asked for a change.',
      matchedPhrase: change,
    };
  }

  const question = find(reply, QUESTION) ?? /[?？]/.exec(text)?.[0];
  if (question) return ambiguous('The user asked a question.', question);

  const approved = find(reply, APPROVE);
  if (!approved) return ambiguous('The reply does not clearly say yes.');
  const unknown = reply.replace(APPROVE, ',').replace(FILLER, ',').replace(/[\s,]+/g, ' ').trim();
  if (unknown) return ambiguous(`The reply says more than yes: "${unknown}".`, approved);
  return { state: 'APPROVED', reason: 'The user clearly agreed.', matchedPhrase: approved };
}

/** The consent state behind a server refusal of place_order, or null if it is about something else. */
export function consentFromServerCode(code: string): ConsentResult | null {
  switch (code) {
    case 'CONFIRMATION_EXPIRED':
      return { state: 'EXPIRED', reason: 'The confirmation has expired.' };
    case 'CONFIRMATION_ALREADY_USED':
      return { state: 'ALREADY_USED', reason: 'The confirmation has already been used.' };
    default:
      return null;
  }
}
