/**
 * Money as the portal reads, adds and shows it. The database holds exact decimals; code holds whole cents, so no sum
 * is ever rounded by a floating point number. A price per unit may have four decimals and is only shown, so it stays text.
 */

/** Below ten billion dollars, which the database's NUMERIC(12,2) holds. */
const MONEY = /^(\d{1,10})(?:\.(\d{1,2})0*)?$/;
const PRICE = /^(\d{1,8})(?:\.(\d{1,4})0*)?$/;

/** The sign and bare digits of an amount as people and exports write it: $1,234.50, -5, (12.00). Null when it is not one. */
function bareAmount(text: string): { negative: boolean; digits: string } | null {
  const trimmed = text.trim();
  const bracketed = /^\((.+)\)$/.exec(trimmed)?.[1];
  const signed = bracketed ?? trimmed;
  const minus = signed.startsWith("-");
  if (bracketed !== undefined && minus) return null;
  const digits = (minus ? signed.slice(1) : signed).replace(/^\$/, "");
  if (digits.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits)) return null;
  return { negative: minus || bracketed !== undefined, digits: digits.replaceAll(",", "") };
}

/** An amount in cents, or null when the text is not an amount of whole cents. */
export function parseCents(text: string): number | null {
  const bare = bareAmount(text);
  const match = bare === null ? null : MONEY.exec(bare.digits);
  if (bare === null || match === null) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bare.negative && cents !== 0 ? -cents : cents;
}

/** Cents as the database takes them: -1234 is "-12.34". */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Not whole cents: ${cents}`);
  const digits = String(Math.abs(cents)).padStart(3, "0");
  return `${cents < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** A price per unit with up to four decimals, as the database takes it, or null when the text is not one. */
export function parseUnitPrice(text: string): string | null {
  const bare = bareAmount(text);
  const match = bare === null ? null : PRICE.exec(bare.digits);
  if (bare === null || match === null) return null;
  return `${bare.negative ? "-" : ""}${match[1]}.${(match[2] ?? "").padEnd(2, "0")}`;
}

/** What the database's decimals offer; a Prisma Decimal is one. */
export interface StoredDecimal { toFixed(places: number): string }

/** A stored amount in cents; a missing one stays missing. */
export function storedCents(value: StoredDecimal | null): number | null {
  if (value === null) return null;
  const cents = parseCents(value.toFixed(2));
  if (cents === null) throw new Error(`Not an amount of money: ${value.toFixed(2)}`);
  return cents;
}

const grouped = (whole: string) => whole.replace(/\B(?=(\d{3})+$)/g, ",");

/** Cents as they are shown: $1,234.50, or -$5.00. */
export function money(cents: number): string {
  const [whole = "0", fraction = "00"] = centsToDecimal(Math.abs(cents)).split(".");
  return `${cents < 0 ? "-" : ""}$${grouped(whole)}.${fraction}`;
}

/** A price per unit as it is shown, with two decimals or as many as it needs: $6.97, $0.0875. */
export function unitPrice(value: StoredDecimal): string {
  const [whole = "0", fraction = ""] = value.toFixed(4).replace("-", "").split(".");
  return `${value.toFixed(4).startsWith("-") ? "-" : ""}$${grouped(whole)}.${fraction.replace(/0{1,2}$/, "")}`;
}

/** A quantity or a percentage without needless zeros: 8, 1.5. */
export function plainDecimal(value: StoredDecimal, places = 2): string {
  return value.toFixed(places).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
