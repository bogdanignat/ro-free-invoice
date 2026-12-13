// Masks third-party bank data in the text of a received invoice's `content` (ReceivedDocument): IBANs everywhere,
// card numbers everywhere except under the code keys below. The text is the supplier's, so every pattern is bounded.

const IBAN_MASK = '[IBAN ascuns]';
const CARD_MASK = '[card ascuns]';

// Identifier and code fields of ReceivedDocument (cubes/invoicing/efactura/received-ubl/domain/document.ts).
const CODE_KEYS = new Set([
  'id', 'number', 'typeCode', 'sellerItemId', 'standardItemId', 'classifications',
  'vatId', 'taxRegistrationId', 'registrationId', 'reasonCode', 'exemptionCode',
]);

// IBAN candidate: country + check digits, then 11-30 alphanumerics, each after at most 4 separators. Separators and
// alphanumerics are disjoint, so a candidate parses one way only and backtracking stays bounded.
const IBAN_CANDIDATE = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?:[ \t\r\n  .-]{0,4}[A-Za-z0-9]){11,30}(?![A-Za-z0-9])/g;
const IBAN_GROUP_END = /(?<=[A-Za-z0-9])[^A-Za-z0-9]/g;
// Digit groups as whole words, split by the IBAN separators: digits inside an alphanumeric code (`1B31 0075`) are no card.
const DIGIT_RUN = /(?<![A-Za-z0-9])\d+(?:[ \t\r\n\u00a0\u202f.-]{1,4}\d+)*(?![A-Za-z0-9])/g;
const CARD_SEPARATOR = /([ \t\r\n\u00a0\u202f.-]{1,4})/;

// IBAN length per country, SWIFT IBAN Registry release 99 (December 2024).
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21, CR: 22,
  CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22,
  GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30,
  KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20,
  MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26,
  UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Remainder modulo 97 of an alphanumeric string read as ISO 13616 digits (A = 10 … Z = 35). */
export function mod97(text: string): number {
  let rest = 0;
  for (const char of text.toUpperCase()) {
    const value = parseInt(char, 36);
    rest = (value < 10 ? rest * 10 + value : rest * 100 + value) % 97;
  }
  return rest;
}

// A known country has one length, so prose after a plate like `HR16ABC` gets a single mod-97 try, not one per word.
function hasIbanLength(iban: string): boolean {
  const length = IBAN_LENGTHS[iban.slice(0, 2).toUpperCase()];
  return length ? iban.length === length : iban.length >= 15 && iban.length <= 34;
}

const isIban = (iban: string): boolean => hasIbanLength(iban) && mod97(iban.slice(4) + iban.slice(0, 4)) === 1;

/** Length of the longest prefix of the candidate, cut at a group end, that is a valid IBAN; 0 when none is. */
function ibanLength(candidate: string): number {
  const cuts = [...candidate.matchAll(IBAN_GROUP_END)].map((match) => match.index).concat(candidate.length);
  for (const cut of cuts.reverse()) {
    if (isIban(candidate.slice(0, cut).replace(/[^A-Za-z0-9]/g, ''))) return cut;
  }
  return 0;
}

function maskIbans(text: string): string {
  const candidates = new RegExp(IBAN_CANDIDATE);
  let masked = '';
  let copied = 0;
  for (let match = candidates.exec(text); match; match = candidates.exec(text)) {
    const length = ibanLength(match[0]);
    // An invalid candidate may hide the start of an IBAN inside it: resume right after its start.
    if (length === 0) { candidates.lastIndex = match.index + 1; continue; }
    masked += text.slice(copied, match.index) + IBAN_MASK;
    copied = candidates.lastIndex = match.index + length;
  }
  return masked + text.slice(copied);
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1 && (digit *= 2) > 9) digit -= 9;
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * Index of the last group of the longest card from group `start`, -1 when none. A card passes Luhn and is either one
 * solid group of 15-19 digits (so EAN-13 and GTIN-14 codes stay) or 13-19 digits grouped like a card: 4 digits, then
 * groups of 4 or 6, the last of 1-6 (4-4-4-4, 4-6-5, 4-6-4, 4-4-4-4-3). Phones and dates have 2-3 digit middle groups.
 */
function cardEnd(groups: string[], start: number): number {
  let digits = groups[start];
  if (digits.length >= 15) return digits.length <= 19 && luhn(digits) ? start : -1;
  if (digits.length !== 4) return -1;
  let found = -1;
  for (let end = start + 2; end < groups.length; end += 2) {
    const group = groups[end];
    digits += group;
    if (group.length > 6 || digits.length > 19) break;
    if (digits.length >= 13 && luhn(digits)) found = end;
    if (group.length !== 4 && group.length !== 6) break; // only the last group may have another length
  }
  return found;
}

function maskCardsInRun(run: string): string {
  const groups = run.split(CARD_SEPARATOR); // digit groups at even indexes, separators at odd ones
  let masked = '';
  for (let start = 0; start < groups.length; start += 2) {
    const end = cardEnd(groups, start);
    if (end >= 0) start = end;
    masked += (end >= 0 ? CARD_MASK : groups[start]) + (groups[start + 1] ?? '');
  }
  return masked;
}

function maskText(text: string, cards: boolean): string {
  const masked = maskIbans(text);
  return cards ? masked.replace(DIGIT_RUN, maskCardsInRun) : masked;
}

function mask(value: unknown, inCode: boolean): unknown {
  if (typeof value === 'string') return maskText(value, !inCode);
  if (Array.isArray(value)) return value.map((item) => mask(item, inCode));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item, inCode || CODE_KEYS.has(key))]));
}

/** Masks IBANs in every text of `content` and card numbers in every text outside its code fields. */
export const maskBankData = (content: unknown): unknown => mask(content, false);
