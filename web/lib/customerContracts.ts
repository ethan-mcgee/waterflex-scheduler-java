import { z } from "zod";
import { date, text } from "./contracts";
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

/** One day of the customer's own metro, to look at while a work order is taken in. Times are minutes of the metro's day. */
const dayMinute = z.int().min(0).max(1440);
export const customerDay = z.object({ metro: z.object({ id: text, name: text, timezone: text }).strict(), date,
  technicians: z.array(z.object({ id: text, name: text, color: text, photoUrl: text.nullable(), shift: z.object({ startMin: dayMinute, endMin: dayMinute }).strict().nullable() }).strict()),
  visits: z.array(z.object({ id: text, technicianId: text, startMin: dayMinute, endMin: dayMinute, time: text, customerName: text, accountNumber: text.nullable(), label: text, postalCode: text, request: text.nullable(), color: text, text }).strict()),
  absences: z.array(z.object({ technicianId: text, startMin: dayMinute, endMin: dayMinute }).strict()) }).strict();
export type CustomerDay = z.infer<typeof customerDay>;
