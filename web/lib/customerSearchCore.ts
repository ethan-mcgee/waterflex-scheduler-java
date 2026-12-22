/**
 * Finding a customer by anything they may give on the phone: account number, name, address, phone or invoice number. The database
 * search is in accountLookup.ts; these are the rules it shares with the page, which marks what matched.
 */

/** What about the customer matched, in the order the results list them. */
export const MATCH_KINDS = ["ACCOUNT", "NAME", "ADDRESS", "PHONE", "INVOICE"] as const;
export type MatchKind = (typeof MATCH_KINDS)[number];

/** The shortest search worth running, and how many customers the list shows. */
export const MIN_CUSTOMER_QUERY = 2;
export const SHOWN_CUSTOMERS = 8;
/** How many of the shown customers each kind of match may take while others also have matches. */
export const SHOWN_PER_KIND = 3;
/** The fewest digits searched as part of a phone number: two match most phones there are. */
const MIN_PHONE_DIGITS = 3;

/** The digits to look for in phone numbers, or null when the text is not part of one ("123 Main" is an address). */
export function phoneTerm(query: string): string | null {
  if (!/^[\d\s().+-]+$/.test(query)) return null;
  const digits = query.replace(/\D/g, "");
  return digits.length < MIN_PHONE_DIGITS ? null : digits;
}

export interface Marked { text: string; hit: boolean }

function split(text: string, start: number, end: number): Marked[] {
  return [{ text: text.slice(0, start), hit: false }, { text: text.slice(start, end), hit: true }, { text: text.slice(end), hit: false }]
    .filter(part => part.text !== "");
}

/** The text in parts, the first place the term is found marked; the whole text unmarked when it is not there. */
export function markText(text: string, term: string): Marked[] {
  const at = term === "" ? -1 : text.toLowerCase().indexOf(term.toLowerCase());
  return at < 0 ? [{ text, hit: false }] : split(text, at, at + term.length);
}

/** The same for a phone as it is shown: "(805) 720-4160" holds 7204, whatever stands between its digits. */
export function markPhone(shown: string, digits: string): Marked[] {
  const places = [...shown].flatMap((character, index) => /\d/.test(character) ? [index] : []);
  const at = digits === "" ? -1 : places.map(index => shown.charAt(index)).join("").indexOf(digits);
  const first = places[at], last = places[at + digits.length - 1];
  return first === undefined || last === undefined ? [{ text: shown, hit: false }] : split(shown, first, last + 1);
}

/** An address on one line, as the search matches it: "4000 Cedarhurst Ln, Apt 104, Omaha, NE 68104". */
export function customerAddress(place: { line1: string; line2: string | null; city: string; state: string; postalCode: string }): string {
  return [place.line1, place.line2, place.city, `${place.state} ${place.postalCode}`].filter(part => part !== null && part !== "").join(", ");
}
