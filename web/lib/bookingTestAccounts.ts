import { createSeededRandom } from "./fakeDataCore";
import { haversineMiles } from "./geo";
import { addressKey, coordinateKey } from "./bookingTestAddresses";
import type { TestCodeWeight } from "./bookingTestCore";

/**
 * A booking test for a client with WaterFlex accounts books those accounts instead of generated addresses: each request
 * is a distinct located account within the run's radius of one of the client's depots, drawn in seeded order, and asks
 * for a reason code drawn in the proportions of the client's work order history.
 */

/** A located account as the draw reads it. */
export interface TestAccount {
  accountNumber: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  lat: number;
  lng: number;
}

/** A request's planned code and offer choice, from `generateTestInputPlans`. */
export interface TestPlan {
  ordinal: number;
  serviceCode: string;
  selectionUnit: number;
}

/** Address and coordinate keys already in use: live appointments and the run's accepted requests. */
export interface TakenPlaces {
  addresses: ReadonlySet<string>;
  coordinates: ReadonlySet<string>;
}

export type AccountDraw =
  | { inputs: AccountTestInput[] }
  | { shortfall: { eligible: number; needed: number } };

export interface AccountTestInput {
  ordinal: number;
  serviceCode: string;
  selectionUnit: number;
  location: { slug: string; neighborhood: string; line1: string; line2?: string; city: string; state: string; postalCode: string;
    lat: number; lng: number; accountNumber: string };
}

/** Separates the account order from the code plan, which reads the same seed. */
const ACCOUNT_ORDER_SALT = 0x5bd1e995;

/**
 * The accounts for the plans' ordinals: the eligible accounts (within `radiusMi` of a depot, at an address and pin no
 * live appointment or accepted request holds, one per address and pin) in an order fixed by the seed, the first one to
 * each plan. Fewer eligible accounts than plans is a shortfall, never a partial or repeated draw.
 */
export function drawTestAccounts(accounts: readonly TestAccount[], plans: readonly TestPlan[], seed: number, radiusMi: number,
  depots: readonly { lat: number; lng: number }[], taken: TakenPlaces): AccountDraw {
  const addresses = new Set(taken.addresses), coordinates = new Set(taken.coordinates);
  const eligible: TestAccount[] = [];
  // Account number order first, so the seed alone fixes the draw whatever order the database returned.
  for (const account of [...accounts].sort((a, b) => a.accountNumber.localeCompare(b.accountNumber))) {
    if (!depots.some(depot => haversineMiles(depot.lat, depot.lng, account.lat, account.lng) <= radiusMi)) continue;
    const address = addressKey(account), coordinate = coordinateKey(account);
    if (addresses.has(address) || coordinates.has(coordinate)) continue;
    addresses.add(address); coordinates.add(coordinate);
    eligible.push(account);
  }
  if (eligible.length < plans.length) return { shortfall: { eligible: eligible.length, needed: plans.length } };
  const random = createSeededRandom((seed ^ ACCOUNT_ORDER_SALT) >>> 0);
  for (let index = eligible.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    const swap = eligible[index], with_ = eligible[other];
    if (swap === undefined || with_ === undefined) throw new Error("Account shuffle index out of range");
    eligible[index] = with_; eligible[other] = swap;
  }
  return { inputs: plans.map((plan, index) => {
    const account = eligible[index];
    if (account === undefined) throw new Error(`No account drawn for request ${plan.ordinal + 1}`);
    const { accountNumber, line1, line2, city, state, postalCode, lat, lng } = account;
    return { ordinal: plan.ordinal, serviceCode: plan.serviceCode, selectionUnit: plan.selectionUnit,
      location: { slug: `account-${accountNumber}`, neighborhood: city, line1, ...(line2 === null ? {} : { line2 }), city, state, postalCode,
        lat, lng, accountNumber } };
  }) };
}

/**
 * The code mix of an accounts run: each active code weighted by how many visits it led in the client's history. A code
 * without a history count has no known share and is left out; none with one is an empty mix, which the run refuses.
 */
export function historyCodeWeights(codes: readonly { code: string; active: boolean; historyCount: number | null }[]): TestCodeWeight[] {
  return codes.flatMap(code => code.active && code.historyCount !== null && code.historyCount > 0 ? [{ code: code.code, weight: code.historyCount }] : [])
    .sort((a, b) => a.code.localeCompare(b.code));
}
