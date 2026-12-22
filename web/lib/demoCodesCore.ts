import type { CategoryColor } from "./categoryColors";
import { DEMO_ID_PREFIX } from "./demoCustomersCore";
import { firstCategories } from "./reasonCodeCategories";

/**
 * The demo's reason codes in their categories (scripts/seed-demo-customers.ts), around the default client's own four,
 * so its pages show categories as a dealership with a full catalog sees them.
 */

export const DEMO_CATEGORY_PREFIX = `${DEMO_ID_PREFIX}category-`;
export const DEMO_CODE_PREFIX = `${DEMO_ID_PREFIX}code-`;

export interface DemoCode { code: string; name: string; estDurationMin: number; bufferPct: number }
export interface DemoCategory { id: string; name: string; color: CategoryColor; own: readonly string[]; codes: readonly DemoCode[] }

const code = (value: string, name: string, estDurationMin: number, bufferPct = 0.15): DemoCode => ({ code: value, name, estDurationMin, bufferPct });
const category = (key: string, name: string, color: CategoryColor, own: readonly string[], codes: readonly DemoCode[]): DemoCategory => ({ id: `${DEMO_CATEGORY_PREFIX}${key}`, name, color, own, codes });

/** `own` are the client's own codes that belong in the category. */
export const DEMO_CATEGORIES: readonly DemoCategory[] = [
  category("softeners", "Water Softeners", "blue", ["SOFTENER_INSTALL"], [code("SOFTENER_SERVICE", "Softener Service", 60), code("SOFTENER_RESIN", "Resin Replacement", 90), code("SOFTENER_SETTINGS", "Softener Settings Check", 30)]),
  category("filters", "Filters", "teal", ["FILTER_SWAP"], [code("FILTER_CARBON", "Carbon Tank Rebed", 90), code("FILTER_IRON", "Iron Filter Service", 60), code("FILTER_UV", "UV Lamp Replacement", 30)]),
  category("reverse-osmosis", "Reverse Osmosis", "violet", [], [code("RO_INSTALL", "Reverse Osmosis Installation", 120, 0.2), code("RO_FILTERS", "Reverse Osmosis Filter Change", 45), code("RO_MEMBRANE", "Membrane Replacement", 60), code("RO_TANK", "Storage Tank Replacement", 45)]),
  category("repairs", "Repairs", "rose", ["REPAIR_DIAGNOSTIC"], [code("REPAIR_LEAK", "Leaking System", 60, 0.25), code("REPAIR_VALVE", "Control Valve Repair", 90, 0.25), code("REPAIR_PRESSURE", "Low Water Pressure", 60, 0.25)]),
  category("testing", "Testing & Inspections", "amber", ["SYSTEM_INSPECTION"], [code("TEST_WATER", "Water Test", 30), code("TEST_WELL", "Well Water Sample", 30)]),
  category("deliveries", "Deliveries & Pickups", "slate", [], [code("DELIVER_SALT", "Salt Delivery", 20), code("DELIVER_TANK", "Tank Exchange", 30), code("PICKUP_EQUIPMENT", "Equipment Pickup", 45)]),
];

/** Whether nobody has sorted the client's codes yet: it has no category, or only the ones each code's first character gave it. */
export function unsorted(codes: ReadonlyArray<{ code: string; name: string; category: string | null }>, categories: readonly string[]): boolean {
  if (categories.length === 0) return true;
  const started = firstCategories(codes);
  return started.length === categories.length && started.every(group => categories.includes(group.name) && group.codes.every(value => codes.find(item => item.code === value)?.category === group.name));
}
