import { z } from "zod";
import { date, text } from "./contracts";
import { MAX_DURATION_MIN, MAX_REASON_CODES, MIN_DURATION_MIN } from "./reasonCodesCore";
import { MAX_INTERVAL, MAX_VISITS } from "./recurringPlanCore";

/* What the recurring templates and a customer's recurring work orders send their routes. Browser-safe, like contracts.ts. */

export const MAX_TEMPLATE_NAME = 80;
/** An optional text: blank is sent as null, never as "". */
const optional = (max: number) => text.max(max).nullable();

const visitDetails = {
  workOrderType: text.max(80), reasonCodes: z.array(text).min(1).max(MAX_REASON_CODES).refine(codes => new Set(codes).size === codes.length, "A reason code can be given once"),
  durationMin: z.int().min(MIN_DURATION_MIN).max(MAX_DURATION_MIN).nullable(), customerRequest: optional(1000), callFirst: z.boolean(), showBalance: z.boolean(),
  intervalUnit: z.enum(["WEEK", "MONTH"]), intervalCount: z.int().min(1),
};
const intervalFits = (value: { intervalUnit: "WEEK" | "MONTH"; intervalCount: number }) => value.intervalCount <= MAX_INTERVAL[value.intervalUnit];
/** The values a window opened with, so a save over a newer change is refused; null for a new one. */
const revision = z.string().max(4000).nullable();

export const templateSave = z.object({ name: text.max(MAX_TEMPLATE_NAME), ...visitDetails, revision }).strict().refine(intervalFits, "That is too long between visits");
/** Retires a template or offers it again. */
export const templateStatus = z.object({ active: z.boolean() }).strict();
/** `followed` is how many customers' series took the change. */
export const templateSaved = z.object({ id: text, followed: z.int().nonnegative() }).strict();
export const templateDeleted = z.object({ deleted: z.literal(true) }).strict();

export const seriesSave = z.object({ templateId: text.nullable(), ...visitDetails, purchaseOrder: optional(80), firstVisitDate: date,
  endDate: date.nullable(), endAfterVisits: z.int().min(1).max(MAX_VISITS).nullable(), preferredTechnicianId: text.nullable(), preferredTime: z.enum(["MORNING", "AFTERNOON"]).nullable(), revision }).strict()
  .refine(intervalFits, "That is too long between visits").refine(value => value.endDate === null || value.endAfterVisits === null, "A plan has one end");
export const seriesSaved = z.object({ id: text, dueDate: date }).strict();
export const seriesEnded = z.object({ ended: z.literal(true) }).strict();
export type TemplateInput = z.infer<typeof templateSave>;
export type SeriesInput = z.infer<typeof seriesSave>;
