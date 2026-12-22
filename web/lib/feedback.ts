import type { z } from "zod";
import type { feedbackSend } from "./feedbackContracts";
import { prisma } from "./prisma";

/* Feedback sent from the Help Center, kept for each client apart. */

/** The most the page lists; it says how many there are in all. */
export const FEEDBACK_LISTED = 50;
export interface Feedback { id: string; name: string; email: string | null; message: string; at: string }

/** The client's latest feedback and how many there are. Without a time zone of the client's, times are in UTC and say so. */
export async function loadFeedback(clientId: string, zone: string | null): Promise<{ items: Feedback[]; total: number }> {
  const [rows, total] = await prisma.$transaction([
    prisma.portalFeedback.findMany({ where: { clientId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: FEEDBACK_LISTED }), prisma.portalFeedback.count({ where: { clientId } })]);
  const time = (at: Date) => at.toLocaleString("en-US", { dateStyle: "short", timeStyle: "short", timeZone: zone ?? "UTC" });
  return { total, items: rows.map(({ id, name, email, message, createdAt }) => ({ id, name, email, message, at: zone === null ? `${time(createdAt)} UTC` : time(createdAt) })) };
}

export async function keepFeedback(clientId: string, feedback: z.infer<typeof feedbackSend>): Promise<{ id: string }> {
  return prisma.portalFeedback.create({ data: { ...feedback, clientId }, select: { id: true } });
}
