import Link from "next/link";
import type { ReactNode } from "react";
import { Building2, UserRoundX } from "lucide-react";
import { Button, EmptyState } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import type { LiveTopic } from "@/lib/liveChangesCore";
import { CUSTOMERS_HREF, customerHref } from "@/lib/customerSections";
import type { CustomerAccount } from "@/lib/accountLookup";
import type { OpenedCustomer } from "./openCustomer";
import styles from "./customers.module.css";

/** What a customer's pages show: the account, what the portal keeps about it, their work orders and who does them. */
export const CUSTOMER_TOPICS: readonly LiveTopic[] = ["accounts", "customers", "schedule", "reason_codes", "roster", "branches", "outreach"];

export const customerName = (customer: Pick<CustomerAccount, "name">) => customer.name ?? "Name not given";

/** Marks a fictional customer, so nobody calls one. */
export function DemoTag() {
  return <span className={styles.demo} title="A fictional customer, made for this dealership's demo.">Demo Data</span>;
}

/** Why there is no customer to show, with a way back. It stays current, so an account imported meanwhile appears. */
export function NoCustomer({ opened }: { opened: Exclude<OpenedCustomer, { kind: "open" }> }) {
  return <>
    <LiveData topics={CUSTOMER_TOPICS} version={opened.version} />
    {opened.kind === "missing"
      ? <EmptyState icon={UserRoundX} title="No Such Account for This Dealership" actions={<Button href={CUSTOMERS_HREF}>Search Customers</Button>}>
          {opened.dealership} has no account {opened.accountNumber}.</EmptyState>
      : <EmptyState icon={Building2} title="No Branch Yet" actions={<Button href="/branches">Add a Branch</Button>}>
          This dealership has no branch, so its time zone is unknown and dates cannot be shown.</EmptyState>}
  </>;
}

/** Where the page is, back to the search and the customer's board. */
export function CustomerCrumbs({ accountNumber, page }: { accountNumber: string; page: readonly string[] }) {
  return (
    <nav className={styles.crumbs} aria-label="Breadcrumb">
      <ol>
        <li><Link href={CUSTOMERS_HREF}>Customer Search</Link></li>
        <li><Link href={customerHref(accountNumber)}>Account {accountNumber}</Link></li>
        {page.map((name, index) => <li key={name} aria-current={index === page.length - 1 ? "page" : undefined}>{name}</li>)}
      </ol>
    </nav>
  );
}

/** The top of each of a customer's pages but the board: the page's name, whose it is, and its actions. */
export function CustomerPageHeader({ customer, title, crumbs, actions }: { customer: CustomerAccount; title: string; crumbs?: readonly string[]; actions?: ReactNode }) {
  return (
    <header className={styles.pageHeader}>
      <div>
        <CustomerCrumbs accountNumber={customer.accountNumber} page={crumbs ?? [title]} />
        <h1>{title}</h1>
        <p>{customerName(customer)}, Account {customer.accountNumber} {customer.demo && <DemoTag />}</p>
      </div>
      {actions !== undefined && <div className={styles.headerActions}>{actions}</div>}
    </header>
  );
}
