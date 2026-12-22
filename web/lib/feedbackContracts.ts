import { z } from "zod";
import { text } from "./contracts";
import { MAX_STAFF_NAME } from "./customerTasksCore";

/* What the Help Center and its route send each other. Browser-safe, like contracts.ts. */

export const MAX_FEEDBACK = 2_000;
export const MAX_FEEDBACK_EMAIL = 254;

/** `email` is null when none was given: a reply is not always wanted. */
export const feedbackSend = z.object({ name: text.max(MAX_STAFF_NAME), email: z.string().trim().max(MAX_FEEDBACK_EMAIL).pipe(z.email()).nullable(), message: text.max(MAX_FEEDBACK) }).strict();
export const feedbackKept = z.object({ id: text }).strict();

/** What is wrong with the form as typed, or null when it can be sent. */
export function feedbackProblem({ name, email, message }: { name: string; email: string; message: string }): string | null {
  if (email.trim() !== "" && !z.email().safeParse(email.trim()).success) return "Enter a valid email address, or leave it empty.";
  if (name.trim() === "") return "Enter your name.";
  return message.trim() === "" ? "Write your feedback first." : null;
}
