"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Bell, Building2, ChevronLeft, ChevronRight, CircleQuestionMark, FlaskConical, SlidersHorizontal, UserRound, Users } from "lucide-react";
import type { ClientSummary } from "@/lib/clients";
import { locate, OPTIMIZE_HREF, sectionHome, visibleSections, type SectionKey } from "@/lib/portalSections";
import { customerMenu, openAccountNumber } from "@/lib/customerSections";
import { toReviewLabel } from "@/lib/overnightReviewCore";
import CustomerSearch from "@/app/customers/CustomerSearch";
import { CustomerPlaceProvider, useCustomerReturn } from "@/app/customers/CustomerPlace";
import DealershipMenu from "./DealershipMenu";
import { LiveChangesProvider, useLiveRefresh, useLiveVersion } from "./LiveChanges";
import type { LiveTopic } from "@/lib/liveChangesCore";
import { CustomersIcon, WorkOrdersIcon, type PortalIcon } from "./icons/icons";
import { DropLogo, FullLogo } from "./icons/Logos";
import { MapViewProvider } from "./MapViewContext";
import type { MapView } from "@/lib/mapView";
import theme from "./theme.module.css";
import styles from "./portal.module.css";

const ICONS: Readonly<Record<SectionKey, PortalIcon>> = {
  customers: CustomersIcon,
  "work-orders": WorkOrdersIcon,
  technicians: Users,
  branches: Building2,
  settings: SlidersHorizontal,
  testing: FlaskConical,
  help: CircleQuestionMark,
};

/** A day's change can turn a waiting plan out of date, so the overnight plans are checked on schedule changes too. */
const OVERNIGHT_TOPICS: readonly LiveTopic[] = ["overnight", "schedule"];

/**
 * Reloads the page when the client's overnight plans change while it is open (a run starts, makes a day or ends, a plan
 * is decided or goes out of date, a day passes its cutoff), so the Optimize link's count and the Optimize page's
 * overnight column stay current on every page.
 */
function OvernightWatch({ version }: { version: string }) {
  const refresh = useLiveRefresh();
  useLiveVersion({ topics: OVERNIGHT_TOPICS, url: "/api/overnight/version", version, onChange: refresh });
  return null;
}

/** The mark on the Optimize link: how many overnight plans wait, or that they could not be read; none when nothing waits. */
function reviewMark(plansToReview: number | null): { text: string; label: string; unread: boolean } | null {
  if (plansToReview === null) return { text: "!", label: "Overnight plans could not be read.", unread: true };
  return plansToReview === 0 ? null : { text: String(plansToReview), label: toReviewLabel(plansToReview), unread: false };
}

/**
 * The portal's one frame, in the WaterFlex developers' layout: an icon rail of sections, a top bar with the dealership
 * menu and the scheduling API's status, the open section's menu, and the page. While overnight plans wait for a
 * decision (`plansToReview`, null when they could not be read), the Optimize link carries their count, and so does the
 * Work Orders icon when another section is open. The frame keeps the page current as the data it shows changes
 * (app/portal/LiveChanges.tsx); `overnightVersion` is the overnight plans' version it was rendered with. The rail opens
 * to show its names over the page, with the open section's menu beside it, so no page changes width. From another
 * section the Customers icon leads back to the customer who was open, as their page was left; within Customers it
 * opens the search.
 */
export default function PortalShell({ clients, activeClientId, showBookingTests, mapView, plansToReview, overnightVersion, children }: {
  clients: ClientSummary[]; activeClientId: string; showBookingTests: boolean; mapView: MapView; plansToReview: number | null; overnightVersion: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  // The server's page shows before anything on it works. An effect runs only once React has taken it over, so the mark
  // tells the browser tests when a page can be used (tests/portalTest.ts).
  useEffect(() => { document.documentElement.dataset.hydrated = "true"; }, []);
  const mark = reviewMark(plansToReview);
  // The mark is a description, not part of a link's name, so "Optimize" and "Work Orders" still answer by their names.
  const markId = useId();
  const count = (className: string | undefined) => mark === null ? null
    : <span className={className} data-plans-to-review={mark.text} data-unread={mark.unread ? "" : undefined} title={mark.label} aria-hidden>{mark.text}</span>;
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const sections = visibleSections(showBookingTests);
  const { section: active, link: sectionLink } = locate(pathname, sections);
  // An open customer's pages take the place of the section's menu, and the search moves to the top bar.
  const openAccount = openAccountNumber(pathname);
  const { links, current } = openAccount === null || pathname === null ? { links: active.links, current: sectionLink } : customerMenu(openAccount, pathname);
  // The search page and the Help Center stand alone: a menu there would only name the page that is open.
  const alone = openAccount === null && (active.key === "customers" || active.key === "help");
  const { places, href: lastCustomer } = useCustomerReturn(activeClientId);
  const railItem = (section: (typeof sections)[number]) => {
    const Icon = ICONS[section.key];
    const selected = section.key === active.key;
    // The name comes from text, not aria-label, so a section name never answers a page's label lookup.
    // The open section's menu shows the count on its own link, so the icon carries it only from another section.
    const marked = mark !== null && section.key === "work-orders" && !selected;
    // The page scrolls itself to where it was, so the link must not send it to the top.
    const back = section.key === "customers" && !selected ? lastCustomer : null;
    return <Link key={section.key} href={back ?? sectionHome(section)} scroll={back === null} onNavigate={back === null ? undefined : () => places.goBack(back)} className={`${styles.railItem} ${selected ? styles.railActive : ""}`}
      title={open ? undefined : section.label} aria-current={selected ? "true" : undefined} aria-describedby={marked ? markId : undefined} onClick={close}>
      <span className={styles.railIcon}><Icon size={18} aria-hidden /></span>
      <span className={open ? styles.railLabel : "sr-only"}>{section.label}</span>
      {marked && count(styles.railCount)}
    </Link>;
  };
  return (
    <LiveChangesProvider clientId={activeClientId}>
    <OvernightWatch version={overnightVersion} />
    <div className={`${theme.theme} ${styles.frame}`} data-portal-frame data-section={active.key} data-alone={alone ? "" : undefined} data-rail-open={open ? "" : undefined}>
      {open && <div className={styles.railBackdrop} data-rail-backdrop onClick={close} />}
      <nav className={styles.rail} aria-label="Sections" onKeyDown={event => { if (open && event.key === "Escape") { event.stopPropagation(); close(); } }}>
        <Link className={styles.logo} href="/work-orders/schedule" aria-label="WaterFlex home" onClick={close}>
          {open ? <FullLogo height={28} /> : <DropLogo height={32} />}
        </Link>
        <div className={styles.railItems}>
          {sections.filter(section => section.key !== "help").map(railItem)}
        </div>
        <div className={`${styles.railItems} ${styles.railFoot}`}>
          {sections.filter(section => section.key === "help").map(railItem)}
          <button type="button" className={styles.railItem} aria-expanded={open} title={open ? undefined : "Show section names"} onClick={() => setOpen(!open)}>
            <span className={styles.railIcon}>{open ? <ChevronLeft size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}</span>
            <span className={open ? styles.railLabel : "sr-only"}>{open ? "Close" : "Show section names"}</span>
          </button>
        </div>
      </nav>

      <header className={styles.topbar}>
        <span className={styles.product}>{active.label}</span>
        {(openAccount !== null || active.key === "work-orders" || active.key === "help") && <CustomerSearch key={pathname} placement="bar" />}
        <div className={styles.topActions}>
          <DealershipMenu clients={clients} activeClientId={activeClientId} />
          <span className={styles.topIcon} role="img" aria-label="Notifications (not available yet)" title="Notifications are not available yet">
            <Bell size={16} aria-hidden />
          </span>
          <span className={styles.topIcon} role="img" aria-label="Account (not available yet)" title="Accounts are not available yet">
            <UserRound size={16} aria-hidden />
          </span>
        </div>
      </header>

      <nav className={styles.sections} aria-label="Pages" data-section-menu>
        {links.map(({ href, label }) => {
          const selected = current?.href === href;
          const marked = mark !== null && href === OPTIMIZE_HREF;
          return <Link key={href} href={href} className={selected ? styles.sectionActive : undefined} aria-current={selected ? "page" : undefined} onClick={close}
            aria-describedby={marked ? markId : undefined}>{label}{marked && count(styles.sectionCount)}</Link>;
        })}
      </nav>
      {mark !== null && <span id={markId} hidden>{mark.label}</span>}

      <main className={styles.content}><MapViewProvider value={mapView}><CustomerPlaceProvider places={places}>{children}</CustomerPlaceProvider></MapViewProvider></main>
    </div>
    </LiveChangesProvider>
  );
}
