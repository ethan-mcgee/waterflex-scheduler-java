import { z } from "zod";
import { date, text } from "./contracts";
import { MAX_STAFF_NAME } from "./customerTasksCore";
import { MAX_REVIEW_NOTES, MAX_REVIEW_ROWS, MAX_REVIEW_TEXT, MAX_RESULT_CODES, reviewProblem } from "./workOrderReviewCore";

/* What the Outstanding and Result Codes pages and their routes send each other. Browser-safe, like contracts.ts. */

export const resultCodeCreate = z.object({ code: text.max(40), name: text.max(120) }).strict();
export const resultCodeChange = z.object({ name: text.max(120), active: z.boolean() }).strict();
export const resultCodeSaved = z.object({ code: text }).strict();

/** A field of the form: "" when nothing was given. */
const field = (max: number) => z.string().max(max);
const draft = z.object({
  start: field(5), end: field(5), resultCodes: z.array(field(40)).max(MAX_RESULT_CODES), notes: field(MAX_REVIEW_NOTES),
  equipment: z.array(z.object({ equipmentId: field(60), description: field(MAX_REVIEW_TEXT), condition: field(MAX_REVIEW_TEXT), purchaseDate: z.literal("").or(date), price: field(16),
    warranty: field(MAX_REVIEW_TEXT), vendorInvoiceNumber: field(MAX_REVIEW_TEXT) }).strict()).max(MAX_REVIEW_ROWS),
  charges: z.array(z.object({ productId: field(60), description: field(MAX_REVIEW_TEXT), quantity: field(8), unitPrice: field(12) }).strict()).max(MAX_REVIEW_ROWS),
}).strict().superRefine((value, context) => {
  const problem = reviewProblem(value, "repair");
  if (problem !== null) context.addIssue({ code: "custom", message: problem });
});

/** The whole review, with the version it was read at (0 before the first save). */
export const reviewSave = z.object({ version: z.int().nonnegative(), draft }).strict();
export const reviewSaved = z.object({ version: z.int().positive() }).strict();
/** The review and its finalizing in one request; `seriesIds` are the recurring series the visit counts for. */
export const reviewFinalize = z.object({ version: z.int().nonnegative(), draft, finalizedBy: text.max(MAX_STAFF_NAME), seriesIds: z.array(text).max(20) }).strict();
export const reviewFinalized = z.object({ orderNumber: z.int().positive() }).strict();
