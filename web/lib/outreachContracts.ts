import { z } from "zod";
import { accountBookingRequest, codeCategoryRef, date, text } from "./contracts";
import { customerMetro } from "./customerContracts";
import { MAX_NOTE, MAX_STAFF_NAME } from "./customerTasksCore";
import { MAX_EMAIL, MAX_EMAIL_SUBJECT, MAX_TEXT, messageProblem, SKIP_REASONS } from "./outreachCore";

/* What the recurring outreach page and its routes send each other. Browser-safe, like contracts.ts. */

/** The most customers one action takes at a time. */
export const MAX_CYCLES = 2000;
const staffName = text.max(MAX_STAFF_NAME);
const note = z.string().trim().max(MAX_NOTE).nullable().transform(value => value === "" ? null : value);
const cycle = { seriesId: text, dueDate: date };
export const cycleQuery = z.object(cycle).strict();
const items = z.array(cycleQuery).min(1).max(MAX_CYCLES).refine(list => new Set(list.map(item => item.seriesId)).size === list.length, "A recurring work order can be given once");
export type CycleRef = z.infer<typeof items>[number];

export const notifyRequest = z.object({ items, by: staffName }).strict();
/** Customers whose notice was recorded without sending, sent, or failed, and those who cannot be written to. */
export const notifyResult = z.object({ notSent: z.int().nonnegative(), sent: z.int().nonnegative(), failed: z.int().nonnegative(), skipped: z.int().nonnegative() }).strict();
export const callRequest = z.object({ ...cycle, outcome: z.enum(["SPOKE", "MESSAGE", "NO_ANSWER"]), note, by: staffName }).strict();
export const stopRequest = z.object({ items, by: staffName }).strict();
export const skipRequest = z.object({ items, what: z.enum(["VISIT", "PLAN"]), reason: z.enum(SKIP_REASONS), note, by: staffName }).strict();
/** Calls off notices that are scheduled and have not gone out. */
export const cancelSendRequest = stopRequest;
/** How many cycles an action changed. */
export const cyclesChanged = z.object({ changed: z.int().nonnegative() }).strict();

/** Books a due visit: the work order as Add Work Order sends it, for the series it is due for. */
export const visitRequest = z.object({ ...cycle, by: staffName.nullable(), order: accountBookingRequest }).strict();
export const visitTaken = z.object({ jobId: text }).strict();
/** What the Book Visit window opens with. A field the customer or the plan does not have is "". */
const typed = z.string();
export const visitStart = z.object({
  order: z.object({ accountNumber: text, who: text, contact: z.object({ firstName: typed, lastName: typed, phone: typed, email: typed }).strict(), located: z.boolean(), metro: customerMetro.nullable(),
    services: z.array(z.object({ code: text, name: text, category: codeCategoryRef.nullable(), estDurationMin: z.number(), bufferPct: z.number() }).strict()), types: z.array(text), zone: text, balance: text.nullable() }).strict(),
  visit: z.object({ ...cycle, service: text, prefers: text.nullable(), draft: z.object({ reasonCodes: z.array(typed).min(1), allotted: typed.nullable(), workOrderType: typed, purchaseOrder: typed, customerRequest: typed,
    callFirst: z.boolean(), showBalance: z.boolean() }).strict() }).strict(),
}).strict();
export type VisitStart = z.infer<typeof visitStart>;

/** A service's own message, over the one it was read as. */
export const messageSave = z.object({ textBody: text.max(MAX_TEXT), emailSubject: text.max(MAX_EMAIL_SUBJECT), emailBody: text.max(MAX_EMAIL), revision: z.string().max(8000) }).strict()
  .superRefine((value, context) => { const problem = messageProblem(value); if (problem !== null) context.addIssue({ code: "custom", message: problem }); });
export const messageSaved = z.object({ saved: z.literal(true) }).strict();
