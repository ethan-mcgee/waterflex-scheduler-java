import { addCalendarDays } from "./date";
import { DEMO_ID_PREFIX } from "./demoCustomersCore";
import type { PreferredTime, VisitDetails } from "./recurringPlanCore";

/**
 * The demo's recurring templates and the recurring work orders of its customers (scripts/seed-demo-customers.ts). They
 * use the client's own reason codes, and only templates whose codes it has are made. The due dates run from overdue to
 * two months ahead, so the demand page and the outreach page have something in every group.
 */

export const DEMO_TEMPLATE_PREFIX = `${DEMO_ID_PREFIX}template-`;
export type DemoTemplate = VisitDetails & { id: string; name: string; workOrderType: string };
const template = (key: string, name: string, details: Omit<DemoTemplate, "id" | "name">): DemoTemplate => ({ id: `${DEMO_TEMPLATE_PREFIX}${key}`, name, ...details });
const TEMPLATES: readonly DemoTemplate[] = [
  template("filter", "Filter Replacement", { workOrderType: "Maintenance", reasonCodes: ["FILTER_SWAP"], durationMin: null, customerRequest: "Replace the sediment and carbon filters", callFirst: false, showBalance: false, intervalUnit: "MONTH", intervalCount: 6 }),
  template("inspection", "Annual Inspection", { workOrderType: "Service", reasonCodes: ["SYSTEM_INSPECTION"], durationMin: null, customerRequest: "Inspect the softener, the tank and the lines", callFirst: true, showBalance: false, intervalUnit: "MONTH", intervalCount: 12 }),
  template("softener", "Softener Service", { workOrderType: "Maintenance", reasonCodes: ["REPAIR_DIAGNOSTIC", "SYSTEM_INSPECTION"], durationMin: 60, customerRequest: "Check the resin, refill the salt and test the hardness", callFirst: true, showBalance: true, intervalUnit: "MONTH", intervalCount: 3 }),
  template("salt", "Salt Level Check", { workOrderType: "Service", reasonCodes: ["SYSTEM_INSPECTION"], durationMin: 15, customerRequest: null, callFirst: false, showBalance: false, intervalUnit: "WEEK", intervalCount: 4 }),
  template("reverse-osmosis", "Reverse Osmosis Service", { workOrderType: "Maintenance", reasonCodes: ["RO_FILTERS"], durationMin: null, customerRequest: "Change the filters and test the membrane", callFirst: false, showBalance: false, intervalUnit: "MONTH", intervalCount: 12 }),
];
/** The templates in turn as customers have them; the salt check is left for someone to try. */
const TURNS = [0, 1, 4, 2, 0, 1] as const;
/** How far off each plan's next visit is, in days; one customer in five has no plan. */
const DUE_IN = [-12, 3, 9, 24, -5, 1, 16, 38, -2, 5, 11, 29, 6, 13, 52, 20] as const;

export interface DemoSeries {
  id: string; accountId: string; template: DemoTemplate; ownDurationMin: number | null; startDate: string; endAfterVisits: number | null; preferredTechnicianId: string | null; preferredTime: PreferredTime | null;
}

export function planDemoRecurring({ accounts, codes, technicians, today }: { accounts: readonly { id: string }[]; codes: ReadonlySet<string>; technicians: readonly string[]; today: string }): { templates: DemoTemplate[]; series: DemoSeries[] } {
  const templates = TEMPLATES.filter(item => item.reasonCodes.every(code => codes.has(code)));
  const series = accounts.flatMap(({ id }, index) => {
    const turn = TURNS[index % TURNS.length], due = DUE_IN[index % DUE_IN.length];
    const chosen = turn === undefined ? undefined : TEMPLATES[turn];
    if (index % 5 === 4 || chosen === undefined || due === undefined || !templates.includes(chosen)) return [];
    return [{ id: `${id}-series`, accountId: id, template: chosen, ownDurationMin: index % 11 === 2 ? 90 : null, startDate: addCalendarDays(today, due), endAfterVisits: index % 9 === 3 ? 4 : null,
      preferredTechnicianId: index % 4 === 1 && technicians.length > 0 ? technicians[index % technicians.length] ?? null : null, preferredTime: index % 6 === 0 ? "MORNING" as const : index % 6 === 5 ? "AFTERNOON" as const : null }];
  });
  return { templates, series };
}
