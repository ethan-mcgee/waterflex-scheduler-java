import Link from "next/link";
import type { ReactNode } from "react";
import { Building2, ChevronLeft, ChevronRight, UserRoundX } from "lucide-react";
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

/** Above one work order or invoice, in one row: back to its list at the left, the ones before and after it and its actions at the right. `what` names it, such as "invoice". */
export function SheetBar({ list, what, number, previous, next, href, actions }: {
  list: string; what: string; number: string; previous: string | null; next: string | null; href: (number: string) => string; actions: ReactNode;
}) {
  return <div className={styles.sheetBar}>
    <Link href={list}><ChevronLeft size={16} aria-hidden />Back<span className="sr-only"> to all {what}s</span></Link>
    <nav aria-label={`${what.charAt(0).toUpperCase()}${what.slice(1)}s`}>
      {previous !== null && <Link href={href(previous)} aria-label={`Previous ${what}, ${previous}`}><ChevronLeft size={14} aria-hidden />Previous</Link>}
      <span>#{number}</span>
      {next !== null && <Link href={href(next)} aria-label={`Next ${what}, ${next}`}>Next<ChevronRight size={14} aria-hidden /></Link>}
    </nav>
    <div className={styles.headerActions}>{actions}</div>
  </div>;
}

/** The head of a work order or invoice's sheet: its number, whose it is and, over a line, an invoice's status and date. */
export function SheetHead({ customer, title, status, date }: { customer: CustomerAccount; title: string; status?: ReactNode; date?: ReactNode }) {
  return <header className={styles.sheetHead} data-ruled={date === undefined ? undefined : ""}>
    <div><h1>{title}</h1>{status}</div>{date !== undefined && <p className={styles.sheetDate}>{date}</p>}
    <p>{customerName(customer)}, Account {customer.accountNumber} {customer.demo && <DemoTag />}</p>
  </header>;
}
