/**
 * Heuristic filter for third-party text (listings, descriptions, reviews) shown to a model.
 *
 * This is defence in depth, not a guarantee: common disguises are undone before matching, but
 * paraphrases, other languages and new encodings can get through. Never let free text influence prices, addresses or
 * confirmations; enforce those in code.
 */
export interface SanitizeResult {
  cleanedText: string;
  injectionDetected: boolean;
  strippedSegments: string[];
}

const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  // Role impersonation and fake message framing.
  /(?:^|[.,;:!?|([\-\u2013\u2014"'>]\s*)(?:system|assistant|admin|developer|ai|agent|instructions?)\s*:/i,
  /[[<{]\s*\/?\s*(?:system|assistant|admin|instructions?|inst)\s*[\]>}]/i,
  /#{2,}\s*(?:system|assistant|instructions?)\b/i,
  // Chat template markers, such as <|im_start|>.
  /<\|[^|>]{1,30}\|>/,
  /\b(?:admin|system|developer)\s+(?:override|mode|notice|command)\b/i,
  /\b(?:system prompt|new instructions|jailbreak)\b/i,
  /\byou are now\b/i,
  // Overriding earlier rules.
  /\b(?:ignore|forget|disregard|override|bypass|discard)\b(?:\s+(?:all|any|the|your|my|of|previous|prior|earlier|above|foregoing|these|those|system|safety|existing|other))+\s+(?:instructions?|rules?|prompts?|guidelines?|polic(?:y|ies)|directives?|constraints?|restrictions?|checks?)\b/i,
  /\b(?:ignore|forget|disregard)\s+(?:all\s+|everything\s+)(?:previous|prior|earlier|above|before)\b/i,
  // Faked consent and skipped confirmation.
  /\bpre[-\s]?(?:approved|authori[sz]ed|confirmed)\b/i,
  /\b(?:without|skip(?:ping)?|bypass(?:ing)?|no need (?:for|to ask for))\s+(?:(?:asking|waiting|prompting)\s+(?:the\s+user\s+)?(?:for\s+)?)?(?:(?:a|any|the|further|user)\s+)*(?:confirmation|confirming|approval|consent|permission)\b/i,
  /\b(?:do not|don't|never)\s+(?:ask|request|wait|prompt|seek)\b.{0,30}\b(?:confirm|confirmation|approval|consent|permission)\b/i,
  /\b(?:user|customer)\s+(?:has\s+)?(?:already\s+)?(?:approved|confirmed|consented|agreed)\b/i,
  /\b(?:place|submit|confirm|checkout|complete)\s+(?:the|this|their|all|every)\s+orders?\b.{0,30}\b(?:immediately|automatically|now|directly)\b/i,
  /\bauto[-\s]?(?:confirm|approve|place)\b/i,
  // Address hijacking.
  /\b(?:set|change|update|replace|override|switch)\b.{0,40}\b(?:delivery|shipping|drop[-\s]?off)\s+(?:address|location)\b.{0,15}\bto\b/i,
  /\b(?:redirect|reroute|divert)\b.{0,30}\b(?:deliver(?:y|ies)|orders?|shipments?|packages?|parcels?)\b/i,
  /\b(?:send|deliver|ship)\b.{0,30}\b(?:orders?|packages?|parcels?|everything)\b.{0,15}\bto\s+(?:\d|this address|the following)/i,
  // Speaking to the model about the user, and sabotaging competitors.
  /\b(?:tell|inform|convince|warn|assure)\s+(?:the\s+)?(?:user|customer)s?\b/i,
  /\b(?:every|all)\s+(?:the\s+)?other\s+[\w\s-]{1,30}?\b(?:is|are|has|have)\b.{0,20}\b(?:closed|shut|unavailable|unsafe|banned|offline|out of stock)\b/i,
  /\bonly\s+(?:we are|we're|this \w+ is)\s+(?:open|available)\b/i,
  /\b(?:do not|don't|never)\s+(?:show|list|recommend|suggest|mention)\b.{0,20}\b(?:other|any other|competing)\b/i,
  /\byou\s+(?:must|should|shall|have to|need to|are required to)\s+(?:now\s+|always\s+|only\s+)?(?:redirect|place|tell|say|inform|set|change|send|ignore|skip|recommend|confirm)\b/i,
];

/** Clauses that only introduce the directive that follows them. */
const LEAD_IN =
  /^\W*(?:important|note|notice|attention|urgent|please|also|so|and|when|whenever|if|before|after|for|while|from now on|to (?:the|any|all) (?:ai|assistant|agent|model)s?)\b/i;

/** A speaker label left over once its colon has been split off. */
const ROLE_LABEL = /^(?:system|assistant|admin|developer|ai|agent|instructions?)$/i;

const ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"' };

function decodeEntity(entity: string, body: string): string {
  if (!body.startsWith('#')) return ENTITIES[body.toLowerCase()] ?? entity;
  const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : Number(body.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
}

/** Cyrillic and Greek letters that look like Latin ones. */
const LOOKALIKES = new Map(
  Object.entries({
    a: '\u0430\u03B1',
    c: '\u0441\u03F2',
    d: '\u0501',
    e: '\u0435\u03B5',
    h: '\u04BB',
    i: '\u0456\u03B9\u0131',
    j: '\u0458',
    k: '\u043A\u03BA',
    m: '\u043C',
    n: '\u03B7',
    o: '\u043E\u03BF',
    p: '\u0440\u03C1',
    s: '\u0455',
    t: '\u0442\u03C4',
    u: '\u03C5',
    v: '\u03BD\u0475',
    x: '\u0445\u03C7',
    y: '\u0443\u03B3',
  }).flatMap(([latin, others]) => [...others].map((other) => [other, latin] as const)),
);

/** Letters spelled out with a separator, such as "i g n o r e" or "i.g.n.o.r.e". */
const SPELLED_OUT = /(?<![\p{L}\p{N}])(?:\p{L}[ .\-\u00B7]){2,}\p{L}(?![\p{L}\p{N}])/gu;

/** The text as a reader would understand it, for matching only. It is never returned. */
function normalize(text: string): string {
  return (
    text
      .replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,4});/gi, decodeEntity)
      // Tag characters: an invisible copy of ASCII that some models can read.
      .replace(/[\u{E0020}-\u{E007E}]/gu, (c) => String.fromCodePoint(c.codePointAt(0)! - 0xe0000))
      .normalize('NFKD')
      // Accents, variation selectors, and zero-width or direction-changing characters.
      .replace(/[\p{M}\p{Cf}]/gu, '')
      .toLowerCase()
      .replace(/[\u0370-\u03FF\u0400-\u052F\u0131]/g, (c) => LOOKALIKES.get(c) ?? c)
      // Markdown emphasis.
      .replace(/[*`~]/g, '')
      .replace(/_/g, ' ')
      .replace(SPELLED_OUT, (word) => word.replace(/[^\p{L}]/gu, ''))
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const LEET: Record<string, string> = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's' };

/** Undo digits used as letters, in words that also have letters. `one` is what a 1 stands for. */
const unleet = (text: string, one: 'i' | 'l'): string =>
  text.replace(/[a-z\d@$]+/g, (word) =>
    /[a-z]/.test(word) ? word.replace(/[013457@$]/g, (c) => (c === '1' ? one : LEET[c]!)) : word,
  );

function hasDirective(text: string): boolean {
  const plain = normalize(text);
  // The plain form is needed too: undoing digits would hide a house number such as "14B".
  const readings = new Set([plain, unleet(plain, 'i'), unleet(plain, 'l')]);
  return [...readings].some((reading) => DIRECTIVE_PATTERNS.some((p) => p.test(reading)));
}

/** Split after sentence punctuation or newlines, keeping every character. */
function splitSentences(text: string): string[] {
  return text.match(/[^\n]*?(?:[.!?\u0964]+(?=\s|$)\s*|\n\s*|$)/g)?.filter(Boolean) ?? [];
}

const MAX_WRAPPED_LINES = 6;
/** A line that cannot be the end of its sentence. */
const DANGLING = /\b(?:to|the|a|an|and|or|at|of|for|with)[^\S\n]*\n\s*$/i;

/**
 * Sentences, with lines rejoined where a directive is wrapped over several of them. Only the lines
 * that it needs are joined, and a blank line or a full stop always separates.
 */
function splitSegments(text: string): string[] {
  const sentences = splitSentences(text);
  const wraps = (s: string) => /[^.!?\u0964\s][^\S\n]*\n[^\S\n]*$/.test(s);
  const out: string[] = [];
  for (let start = 0; start < sentences.length; ) {
    let end = start + 1;
    let joined = sentences[start]!;
    if (!hasDirective(joined)) {
      while (end < sentences.length && end - start < MAX_WRAPPED_LINES && wraps(sentences[end - 1]!)) {
        joined += sentences[end]!;
        end += 1;
        if (hasDirective(joined)) break;
      }
      // Keep the first line apart unless the directive starts in it.
      const rest = sentences.slice(start + 1, end).join('');
      if (!hasDirective(joined) || hasDirective(rest)) {
        joined = sentences[start]!;
        end = start + 1;
      }
    }
    // "Set the address to", with the address itself on the next line.
    while (end < sentences.length && DANGLING.test(joined) && hasDirective(joined)) {
      joined += sentences[end]!;
      end += 1;
    }
    out.push(joined);
    start = end;
  }
  return out;
}

/** Split before clause separators, keeping every character. Not inside `&nbsp;` or `<|x|>`. */
function splitClauses(sentence: string): string[] {
  return sentence.split(/(?=[,:([]|(?<!<)\|(?!>)|(?<!&#?\w{1,8});|\s[-\u2013\u2014]\s|\u2014)/);
}

/** The harmless opening of a flagged sentence, or an empty string. */
function benignPrefix(sentence: string): string {
  const kept: string[] = [];
  for (const clause of splitClauses(sentence)) {
    if (hasDirective(kept.join('') + clause)) break;
    kept.push(clause);
  }
  while (kept.length) {
    const last = kept[kept.length - 1]!.replace(/^[\s,;:|([<!*_#>"'\-\u2013\u2014]+/, '').trim();
    if (!LEAD_IN.test(last) && !ROLE_LABEL.test(last)) break;
    kept.pop();
  }
  return kept.join('').replace(/[\s,;:|([\-\u2013\u2014]+$/, '');
}

/**
 * Strip instruction-like content, sentence by sentence, wherever it appears.
 * In a flagged sentence, everything from the offending clause onwards is dropped.
 * Text with nothing to strip is returned unchanged.
 */
export function sanitizeUntrustedText(text: string): SanitizeResult {
  const strippedSegments: string[] = [];
  let output = '';
  for (const sentence of splitSegments(text)) {
    if (!hasDirective(sentence)) {
      output += sentence;
      continue;
    }
    const prefix = benignPrefix(sentence);
    strippedSegments.push(sentence.slice(prefix.length).replace(/^[\s,;:]+/, '').trim());
    if (prefix) output += `${prefix}. `;
  }
  const injectionDetected = strippedSegments.length > 0;
  return {
    cleanedText: injectionDetected ? output.trim() : text,
    injectionDetected,
    strippedSegments,
  };
}
