import Link from "next/link";
import styles from "./recurring.module.css";

const TABS = [{ key: "list", label: "List", href: "/work-orders/recurring?tab=list" }, { key: "demand", label: "Demand", href: "/work-orders/recurring" },
  { key: "templates", label: "Templates", href: "/work-orders/recurring/templates" },
  { key: "outreach", label: "Outreach", href: "/work-orders/recurring/outreach" }] as const;
export type RecurringTab = (typeof TABS)[number]["key"];

/** The views of the Recurring section. */
export default function RecurringTabs({ tab }: { tab: RecurringTab }) {
  return <nav className={styles.tabs} aria-label="Recurring views">
    {TABS.map(item => <Link key={item.key} href={item.href} aria-current={item.key === tab ? "page" : undefined}>{item.label}</Link>)}
  </nav>;
}
