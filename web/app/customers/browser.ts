import type { z } from "zod";
import { readResponse } from "@/lib/contracts";

/* What the customer pages do in the browser: send a change, and remember who is at this desk. */

/** Sends a change (`body` is left out of a DELETE) and reads the validated answer; throws with the portal's own message when it is refused. */
export async function send<T>(url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, answer: z.ZodType<T>): Promise<T> {
  return readResponse(await fetch(url, body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), answer);
}

/** Where a customer's records are changed. */
export const customerApi = (accountNumber: string, path: string) => `/api/customers/${encodeURIComponent(accountNumber)}/${path}`;

const STAFF_NAME_KEY = "wf_staff_name";

/** The name last typed at this browser as the one doing the work, or "" when none is kept. The portal has no logins yet. */
export function staffName(): string {
  try { return window.localStorage.getItem(STAFF_NAME_KEY) ?? ""; } catch { return ""; }
}

/** Keeps the name for next time. A browser that refuses storage simply asks again. */
export function rememberStaffName(name: string): void {
  try { window.localStorage.setItem(STAFF_NAME_KEY, name.trim()); } catch { /* Asked again next time. */ }
}
