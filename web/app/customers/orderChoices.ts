import { contactOf, type CustomerAccount } from "@/lib/accountLookup";
import { splitAccountName } from "@/lib/accountName";
import { customerBalances } from "@/lib/customerData";
import { money, storedCents } from "@/lib/moneyCore";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { reasonCodeOptions } from "@/lib/reasonCodeOptions";
import { workOrderTypes } from "@/lib/recurringSeries";
import { offeredTypes } from "@/lib/workOrderTypesCore";
import type { WorkOrderFor } from "./AddWorkOrder";
import { nearestMetro } from "./customerDay";
import { customerName } from "./CustomerFrame";

/** What the customer owes now, in cents; null when no current balance was imported. */
export async function currentBalance(clientId: string, accountId: string): Promise<number | null> {
  return storedCents((await customerBalances(clientId, accountId)).find(row => row.period === "CURRENT_BALANCE")?.amount ?? null);
}

/** What the Add Work Order window opens with for a customer. A name that cannot be split, or a phone that is not ten digits, is left to be typed. */
export async function workOrderFor(clientId: string, customer: CustomerAccount, zone: string): Promise<WorkOrderFor> {
  const [services, types, balance, metro] = await Promise.all([
    reasonCodeOptions(clientId), workOrderTypes(clientId), currentBalance(clientId, customer.id), nearestMetro(clientId, customer.location)]);
  const name = splitAccountName(customer.name), { phone, email } = contactOf(customer), digits = phone === null ? null : tenDigitPhone(phone);
  return { accountNumber: customer.accountNumber, who: `${customerName(customer)}, Account ${customer.accountNumber}`, located: customer.location !== null, metro, services, types: offeredTypes(types), zone,
    contact: { firstName: name?.firstName ?? "", lastName: name?.lastName ?? "", phone: digits === null ? "" : formatTenDigitPhone(digits), email: email ?? "" }, balance: balance === null ? null : money(balance) };
}
