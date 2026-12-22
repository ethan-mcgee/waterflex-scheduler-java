import type { z } from "zod";
import { needsQualifying, readResponse } from "@/lib/contracts";

export type StrandedVisit = z.infer<typeof needsQualifying>["visits"][number];

/** A move the portal did not make, because these booked visits would lose their qualified technician. */
export class VisitsStranded extends Error {
  constructor(message: string, readonly visits: StrandedVisit[]) { super(message); }
}

/** Sends a change of the catalog and reads what was saved, or throws why it was not. */
export async function send<T>(url: string, method: "POST" | "PATCH" | "DELETE", saved: z.ZodType<T>, body?: unknown): Promise<T> {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  if (response.status === 409) {
    const refused = needsQualifying.safeParse(await response.clone().json().catch(() => null));
    if (refused.success) throw new VisitsStranded(refused.data.error, refused.data.visits);
  }
  return readResponse(response, saved);
}
