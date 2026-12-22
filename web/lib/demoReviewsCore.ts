import { itemAmounts } from "./deliveryCore";
import { DEMO_ID_PREFIX, DEMO_STAFF } from "./demoCustomersCore";
import { centsToDecimal } from "./moneyCore";
import { MAX_RESULT_CODES } from "./workOrderReviewCore";

/**
 * What was done on the demo's finished visits (scripts/seed-demo-customers.ts), so the archive has something in every
 * column. It is worked out from each visit's own number, so a second run plans the same; the visits left unfinished
 * get nothing and wait in Outstanding.
 */

export const DEMO_RESULT_PREFIX = `${DEMO_ID_PREFIX}result-`;
export const DEMO_RESULT_CODES = [{ code: "DONE", name: "Completed as Requested" }, { code: "PART", name: "Part Replaced" }, { code: "ADJ", name: "Settings Adjusted" },
  { code: "TEST", name: "Water Tested" }, { code: "RETURN", name: "Return Visit Needed" }] as const;
const TYPES = ["Service", "Maintenance", "Installation"] as const;
const NOTES = ["Changed the filter and checked the pressure. All readings are normal.", "Cleaned the brine tank and restarted the softener.", "Tested the water at the kitchen tap. Hardness is back to normal.",
  "Tightened the bypass valve. The leak has stopped.", null] as const;
const CONDITIONS = ["Good", "Worn", "Needs Repair"] as const;

export interface DemoFinishedVisit { jobId: string; startMin: number; durationMin: number; equipment: { id: string; description: string } | null }
export interface DemoProduct { id: string; name: string; unitPrice: string; taxable: boolean }
export interface DemoReview {
  jobId: string; startMin: number; endMin: number; notes: string | null; finalizedBy: string; resultCodes: string[];
  equipment: { equipmentId: string; description: string; condition: string } | null;
  charge: { productId: string; description: string; quantity: string; unitPrice: string; extendedPrice: string; tax: string | null } | null;
}

/** "demo-1007-job-2" is visit 2 of customer 1007; every choice below follows from the two. */
function visitNumber(jobId: string): number {
  const match = /^demo-(\d+)-job-(\d+)$/.exec(jobId);
  if (match === null) throw new Error(`${jobId} is not a demo visit`);
  return Number(match[1]) * 3 + Number(match[2]);
}
function choose<T>(values: readonly T[], number: number): T {
  const value = values[number % values.length];
  if (value === undefined) throw new Error("There is nothing to choose from");
  return value;
}

export const demoWorkOrderType = (jobId: string): string => choose(TYPES, visitNumber(jobId));

export function planDemoReviews(visits: readonly DemoFinishedVisit[], products: readonly DemoProduct[]): DemoReview[] {
  return visits.map(({ jobId, startMin, durationMin, equipment }) => {
    const number = visitNumber(jobId), count = 1 + number % MAX_RESULT_CODES, product = number % 2 === 0 && products.length > 0 ? choose(products, number) : null;
    const quantity = String(1 + number % 2), amounts = product === null ? null : itemAmounts(quantity, product.unitPrice, !product.taxable);
    return { jobId, startMin: startMin + number % 4 * 5, endMin: startMin + durationMin + number % 5 * 5, notes: choose(NOTES, number), finalizedBy: DEMO_STAFF,
      resultCodes: Array.from({ length: count }, (_, index) => choose(DEMO_RESULT_CODES, number + index).code),
      equipment: equipment === null || number % 3 !== 0 ? null : { equipmentId: equipment.id, description: equipment.description, condition: choose(CONDITIONS, number) },
      charge: product === null || amounts === null ? null : { productId: product.id, description: product.name, quantity, unitPrice: product.unitPrice, extendedPrice: centsToDecimal(amounts.extended), tax: amounts.tax === null ? null : centsToDecimal(amounts.tax) } };
  });
}
