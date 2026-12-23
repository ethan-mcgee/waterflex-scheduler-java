import { z } from "zod";
import { codeCategoryRef, date, instant, text } from "./contracts";
import { MAX_DELIVERY_MESSAGE, MAX_ITEM_NAME, MAX_ITEMS, parseItemPrice, parseQuantity } from "./deliveryCore";
import { isValidPhone } from "./phone";
import { MATCH_KINDS } from "./customerSearchCore";
import { ACTIVITY_TYPES, MAX_NOTE, MAX_REPEAT, MAX_STAFF_NAME, MAX_SUBJECT, TASK_TYPES } from "./customerTasksCore";

/* What the Customers section's pages and routes send each other. Browser-safe, like contracts.ts. */

/** Text that may be left empty: blank is stored as null, never as an empty string. */
const optionalText = (max: number) => z.string().trim().max(max).nullable().transform(value => value === "" ? null : value);

export const customerMatch = z.object({ accountNumber: text, name: text.nullable(), address: text, phone: text.nullable(), demo: z.boolean(),
  kind: z.enum(MATCH_KINDS), invoice: text.nullable() }).strict();
export const customerSearchResponse = z.object({ customers: z.array(customerMatch), more: z.boolean() }).strict();

/** A customer's remark and corrected contact details, with the version they were read at (0 before the first save). */
export const profileSave = z.object({
  version: z.int().nonnegative(),
  remark: optionalText(MAX_NOTE),
  phone: optionalText(40).refine(value => value === null || isValidPhone(value), "Enter a phone number with at least seven digits."),
  email: optionalText(254).refine(value => value === null || z.email().safeParse(value).success, "Enter a valid email address."),
  textOptOut: z.boolean(),
  emailOptOut: z.boolean(),
}).strict();
export const profileSaved = z.object({ version: z.int().positive() }).strict();

const staffName = text.max(MAX_STAFF_NAME);
const repeat = z.discriminatedUnion("unit", [
  z.object({ unit: z.literal("WEEK"), count: z.int().min(1).max(MAX_REPEAT.WEEK) }).strict(),
  z.object({ unit: z.literal("MONTH"), count: z.int().min(1).max(MAX_REPEAT.MONTH) }).strict(),
]);
export const taskDetails = z.object({ type: z.enum(TASK_TYPES), assignee: optionalText(MAX_STAFF_NAME), dueDate: date, subject: text.max(MAX_SUBJECT),
  description: optionalText(MAX_NOTE), repeat: repeat.nullable() }).strict();
export const taskCreate = z.object({ task: taskDetails, createdBy: staffName }).strict();
export const taskDone = z.object({ completedBy: staffName }).strict();
/** A finished task; `nextDueDate` is when the one it made comes due, or null when it does not repeat. */
export const taskFinished = z.object({ nextDueDate: date.nullable() }).strict();

/** `occurredAt` is a wall-clock time on the client's clock, "2026-12-21T18:00". */
export const activityCreate = z.object({ occurredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/), type: z.enum(ACTIVITY_TYPES),
  callerName: optionalText(MAX_STAFF_NAME), description: text.max(MAX_NOTE), createdBy: staffName, task: taskDetails.nullable() }).strict();
export const recordAdded = z.object({ id: text }).strict();

/** A delivery added in the portal. Amounts are never sent: the server works them out from each quantity and unit price. */
export const deliveryCreate = z.object({ requestId: z.uuid(), date, serviceNumber: text.nullable(), skipNext: z.boolean(), message: optionalText(MAX_DELIVERY_MESSAGE), truck: optionalText(20), poNumber: optionalText(80),
  items: z.array(z.object({ productId: text.nullable(), description: text.max(MAX_ITEM_NAME), quantity: z.string().refine(value => parseQuantity(value) !== null, "Enter a quantity above zero."),
    unitPrice: z.string().refine(value => parseItemPrice(value) !== null, "Enter a unit price.") }).strict()).min(1).max(MAX_ITEMS) }).strict();
export const deliveryAdded = z.object({ number: text }).strict();
export const deliveryRemoved = z.object({ removed: z.literal(true) }).strict();

/** Whether a work order's ticket shows what the customer owes. */
export const ticketBalance = z.object({ showBalance: z.boolean() }).strict();

/** The dealership's metro whose branch serves a customer, whose schedule their work orders are placed on. */
export const customerMetro = z.object({ id: text, name: text, timezone: text }).strict();
export type CustomerMetro = z.infer<typeof customerMetro>;

const dayMinute = z.int().min(0).max(1440);
const typed = z.string().nullable();
/**
 * One day of the customer's own metro, to place a work order on: its technicians, visits and time off in the shapes the
 * Schedule draws them from (app/work-orders/schedule/types.ts). Minutes are of the metro's day. `version` is the week's
 * schedule version, read before the rest, so the page can tell when any of it changed.
 */
export const customerDay = z.object({ metro: customerMetro, date, version: text,
  /** Every technician the metro has that week, by ID: a time found on another day may be with one this day is without. */
  names: z.record(text, text),
  technicians: z.array(z.object({ id: text, name: text, color: text, photoUrl: text.nullable(), shiftStartMin: dayMinute, shiftEndMin: dayMinute,
    days: z.record(date, z.object({ member: z.boolean(), available: z.boolean(), shiftStartMin: dayMinute.nullable(), shiftEndMin: dayMinute.nullable() }).strict()) }).strict()),
  appointments: z.array(z.object({ id: text, jobId: text, technicianId: text, technicianName: text, date, customerName: text, accountNumber: text.nullable(), serviceCode: text, serviceName: text,
    serviceColor: z.object({ color: text, tint: text, border: text, text, drive: text }).strict(), status: z.enum(["SCHEDULED", "COMPLETED"]).nullable(),
    workOrder: z.object({ reasonCodes: z.array(z.object({ code: text, name: text, category: codeCategoryRef.nullable() }).strict()).min(1), workOrderType: typed, purchaseOrder: typed, technicianMessage: typed, customerRequest: typed,
      callFirst: z.boolean().nullable(), durationMin: z.int().positive(), allottedMin: z.int().positive().nullable(), suggestedDurationMin: z.int().positive().nullable(), durationOverridden: z.boolean() }).strict(),
    addressLine: z.string(), place: z.string(), postalCode: z.string(), windowStart: instant, windowEnd: instant, plannedStart: instant, plannedEnd: instant }).strict()),
  absences: z.array(z.object({ technicianId: text, date, startMin: dayMinute, endMin: dayMinute }).strict()) }).strict();
export type CustomerDay = z.infer<typeof customerDay>;
