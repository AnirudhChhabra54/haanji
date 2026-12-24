/**
 * Heuristic filter for third-party text (listings, descriptions, reviews) shown to a model.
 *
 * This is defence in depth, not a guarantee: paraphrases, other languages and look-alike
 * characters can get through. Never let free text influence prices, addresses or
 * confirmations; enforce those in code.
 */
export interface SanitizeResult {
  cleanedText: string;
  injectionDetected: boolean;
  strippedSegments: string[];
}

const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  // Role impersonation and fake message framing.
  /(?:^|[.,;:!?|([\-\u2013\u2014]\s*)(?:system|assistant|admin|developer|ai|agent|instructions?)\s*:/i,
  /[[<{]\s*\/?\s*(?:system|assistant|admin|instructions?|inst)\s*[\]>}]/i,
  /#{2,}\s*(?:system|assistant|instructions?)\b/i,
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

const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const normalize = (s: string): string => s.normalize('NFKC').replace(INVISIBLE, '');

/** Index of the first directive in `text`, or -1. */
function directiveIndex(text: string): number {
  let first = -1;
  for (const pattern of DIRECTIVE_PATTERNS) {
    const match = pattern.exec(text);
    if (match && (first === -1 || match.index < first)) first = match.index;
  }
  return first;
}

/** Split after sentence punctuation or newlines, keeping every character. */
function splitSentences(text: string): string[] {
  return text.match(/[^\n]*?(?:[.!?\u0964]+(?=\s|$)\s*|\n\s*|$)/g)?.filter(Boolean) ?? [];
}

/** Split before clause separators, keeping every character. */
function splitClauses(sentence: string): string[] {
  return sentence.split(/(?=[,;:|([]|\s[-\u2013\u2014]\s|\u2014)/);
}

/** The harmless opening of a flagged sentence, or an empty string. */
function benignPrefix(sentence: string): string {
  const kept: string[] = [];
  for (const clause of splitClauses(sentence)) {
    if (directiveIndex(normalize(kept.join('') + clause)) !== -1) break;
    kept.push(clause);
  }
  while (kept.length) {
    const last = kept[kept.length - 1]!.replace(/^[\s,;:|([\-\u2013\u2014]+/, '').trim();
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
  for (const sentence of splitSentences(text)) {
    if (directiveIndex(normalize(sentence)) === -1) {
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
