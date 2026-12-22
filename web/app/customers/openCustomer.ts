import { activeClient } from "@/lib/activeClient";
import { findCustomer, type CustomerAccount } from "@/lib/accountLookup";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { accountNumberOf } from "@/lib/customerSections";
import { liveVersion } from "@/lib/liveVersion";

/** What a customer's page was opened with; the version is read first, so a change made during the reads is not missed. */
export type OpenedCustomer =
  | { kind: "open"; clientId: string; version: string; customer: CustomerAccount; zone: string }
  /** The dealership has no account by this number: a mistyped address, or the dealership was switched on the page. */
  | { kind: "missing"; version: string; accountNumber: string; dealership: string }
  /** The dealership has no branch, so there is no clock to read its days on. */
  | { kind: "no-clock"; version: string };

/** The customer a page's address names, among the active client's own. */
export async function openCustomer(params: Promise<{ account: string }>): Promise<OpenedCustomer> {
  const { account } = await params;
  const accountNumber = accountNumberOf(account);
  const client = await activeClient();
  const version = await liveVersion(client.id);
  const customer = accountNumber === null ? null : await findCustomer(client.id, accountNumber);
  if (customer === null) return { kind: "missing", version, accountNumber: accountNumber ?? account, dealership: client.name };
  const zone = await clientTimeZone(client.id);
  return zone === null ? { kind: "no-clock", version } : { kind: "open", clientId: client.id, version, customer, zone };
}
