/**
 * Reason codes and the time a work order is allotted. A work order carries one to three reason codes (WaterFlex's
 * complaint codes); each has minutes and a confidence buffer. Staff read and type the plain minutes: the codes' own, or
 * the ones the dispatcher allots instead. The buffer is always added behind them, so the scheduler plans with more than
 * is shown, and only an appointment's start and end give it away.
 */

/** The scheduler plans a job of 1 to 720 minutes (the public contract's `durationMinutes`). */
export const MIN_DURATION_MIN = 1;
export const MAX_DURATION_MIN = 720;
export const MAX_REASON_CODES = 3;

export interface ReasonCodeTime {
  estDurationMin: number;
  /** 0.15 is +15%. */
  bufferPct: number;
}

/** The codes' minutes without and with their buffers, unrounded; null when there are no codes or one's time is not usable. */
function totals(codes: readonly ReasonCodeTime[]): { plain: number; buffered: number } | null {
  if (codes.length === 0) return null;
  let plain = 0, buffered = 0;
  for (const code of codes) {
    if (!Number.isSafeInteger(code.estDurationMin) || code.estDurationMin <= 0) return null;
    if (!Number.isFinite(code.bufferPct) || code.bufferPct < 0) return null;
    plain += code.estDurationMin;
    buffered += code.estDurationMin * (1 + code.bufferPct);
  }
  return Number.isSafeInteger(plain) && Number.isFinite(buffered) ? { plain, buffered } : null;
}

/** Rounded to whole minutes, half up. 90 minutes and 15% is 103.5, which binary arithmetic leaves a hair under the half. */
const wholeMinutes = (minutes: number) => Math.round(minutes + 1e-9);

/** The time a set of codes is given, as staff read it: their minutes added up, with no buffer. */
export function codeMinutes(codes: readonly ReasonCodeTime[]): number | null {
  return totals(codes)?.plain ?? null;
}

/**
 * What the scheduler plans for a time allotted: those minutes with the codes' buffer added. Several codes with different
 * buffers share one, weighted by their minutes, so the codes' own minutes come out as each plus its buffer, summed and
 * rounded once.
 */
export function plannedMinutes(codes: readonly ReasonCodeTime[], allotted: number): number | null {
  const total = totals(codes);
  return total === null ? null : wholeMinutes(allotted * total.buffered / total.plain);
}

/** What the scheduler plans for a set of codes when nobody allots another time. */
export function suggestedMinutes(codes: readonly ReasonCodeTime[]): number | null {
  const total = totals(codes);
  return total === null ? null : wholeMinutes(total.buffered);
}

/** The time allotted as staff read it. A work order from before it was kept says the time it was planned with. */
export const shownMinutes = (order: { allottedMin: number | null; durationMin: number }): number => order.allottedMin ?? order.durationMin;

/** Said of codes, or of a time typed, that make a visit no day can hold. */
export const TOO_LONG = {
  codes: (minutes: number) => `These reason codes add up to ${minutes} minutes, more than a day can hold. Enter a shorter time allotted.`,
  typed: "That is more than a day can hold. Enter a shorter time allotted.",
};

/** The time a window plans with where staff type none, or why it has none; null while no reason code is chosen. */
export type OrderTime = { minutes: number; /** Whether these are not the codes' own minutes. */ overridden: boolean } | { problem: string } | null;

/**
 * The time of a work order taken in where no time is typed: what its recurring plan allots a visit (`planned`, as it is
 * stored), otherwise its codes' own minutes. There is no field to correct, so each problem names what can be changed.
 */
export function orderTime(codes: readonly ReasonCodeTime[], planned: string | null): OrderTime {
  if (codes.length === 0) return null;
  const plain = codeMinutes(codes);
  if (plain === null) return { problem: "A reason code chosen here has no usable time. Set its time under Settings, Reason Codes, or choose another." };
  const minutes = planned === null ? plain : /^\d{1,4}$/.test(planned) ? Number(planned) : 0;
  const held = minutes < MIN_DURATION_MIN ? null : plannedMinutes(codes, minutes);
  if (held !== null && held <= MAX_DURATION_MIN) return { minutes, overridden: minutes !== plain };
  if (planned !== null) return { problem: "The time allotted on the recurring work order cannot be planned. Change it there, then book this visit." };
  return { problem: codes.length > 1 ? `These reason codes add up to ${plain} minutes, more than a day can hold. Remove one.`
    : `This reason code takes ${plain} minutes, more than a day can hold. Choose another.` };
}

export type Allotment =
  | { /** What the scheduler plans with. */ durationMin: number; /** What staff read. */ allottedMin: number; /** What it would plan with for the codes alone. */ suggestedMin: number; overridden: boolean }
  | { refusal: { status: number; error: string } };

/**
 * The time a work order is allotted: the dispatcher's minutes when given, otherwise the codes', and either way the
 * codes' buffer on top. A time the scheduler cannot plan (over 12 hours with its buffer) needs a shorter one; codes
 * whose minutes are missing are never given any.
 */
export function allotTime(codes: readonly ReasonCodeTime[], override: number | undefined): Allotment {
  const plain = codeMinutes(codes), suggested = suggestedMinutes(codes);
  if (plain === null || suggested === null) return { refusal: { status: 503, error: "The reason codes' minutes are unavailable." } };
  if (override === undefined || override === plain)
    return suggested > MAX_DURATION_MIN ? { refusal: { status: 422, error: TOO_LONG.codes(plain) } }
      : { durationMin: suggested, allottedMin: plain, suggestedMin: suggested, overridden: false };
  if (!Number.isSafeInteger(override) || override < MIN_DURATION_MIN || override > MAX_DURATION_MIN)
    return { refusal: { status: 400, error: `Time allotted must be ${MIN_DURATION_MIN} to ${MAX_DURATION_MIN} minutes.` } };
  const planned = plannedMinutes(codes, override);
  if (planned === null) return { refusal: { status: 503, error: "The reason codes' minutes are unavailable." } };
  if (planned > MAX_DURATION_MIN) return { refusal: { status: 422, error: TOO_LONG.typed } };
  return { durationMin: planned, allottedMin: override, suggestedMin: suggested, overridden: true };
}

/** The codes as a card names them: the first one's label, and how many more there are. */
export function reasonCodesLabel(names: readonly string[]): string | null {
  const [first, ...rest] = names;
  if (first === undefined) return null;
  return rest.length === 0 ? first : `${first} +${rest.length} more`;
}
