import Link from "next/link";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { CalendarDays, Columns2, Map as MapIcon, MapPinOff } from "lucide-react";
import { date as dateContract } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { mondayOfWeek, todayInTz } from "@/lib/date";
import { scheduleVersion } from "@/lib/scheduleVersion";
import { openingView, rememberedDay, rememberedView, SCHEDULE_DAY_COOKIE, SCHEDULE_VIEW_COOKIE } from "@/lib/scheduleMemoryCore";
import { clientMetros, loadWorkOrdersDay } from "@/lib/workOrdersDay";
import { EmptyState, PageHeader, SegmentedToggle, type ToggleItem } from "@/app/portal/ui";
import { loadCalendar } from "./loadCalendar";
import { NewWorkOrderButton, NewWorkOrderProvider } from "./NewWorkOrderLauncher";
import ScheduleWorkspace, { type ScheduleViewName } from "./ScheduleWorkspace";
import { scheduleHref } from "./scheduleHref";
import styles from "./schedule.module.css";

export const dynamic = "force-dynamic";

const VIEWS: ReadonlyArray<{ key: ScheduleViewName; label: string; icon: ToggleItem["icon"] }> = [
  { key: "day", label: "Calendar", icon: CalendarDays },
  { key: "map", label: "Map View", icon: MapIcon },
  { key: "dual", label: "Dual View", icon: Columns2 },
];

function validDate(value: string | undefined): value is string {
  return value !== undefined && dateContract.safeParse(value).success;
}

export default async function WorkOrdersSchedulePage({ searchParams: query }: {
  searchParams: Promise<{ view?: string; date?: string; week?: string; metroId?: string; placeJob?: string; new?: string }>;
}) {
  const searchParams = await query;
  const clientId = (await activeClient()).id;
  const metros = await clientMetros(clientId);
  const metro = searchParams.metroId ? metros.find(item => item.id === searchParams.metroId) : metros[0];
  const header = (actions?: ReactNode) => <PageHeader crumbs={["Work Orders", "Schedule"]} title="Work Orders Schedule" actions={actions}
    className={styles.pageHead} />;
  if (metro === undefined) {
    return <>
      {header()}
      <EmptyState icon={MapPinOff} title={searchParams.metroId ? "This metro is not available" : "No metro is set up yet"}>
        {searchParams.metroId ? "The selected metro belongs to another dealership or no longer exists." : "Add a depot under Branches to see its work orders here."}
      </EmptyState>
    </>;
  }

  // A link's own view and day win; else the ones last viewed this session, so leaving the schedule and coming back keeps
  // them; else the calendar on today, the day a CSR on the phone checks first. Placing on today warns that the route is out.
  const jar = await cookies();
  const view = openingView({ asked: searchParams.view, legacyWeek: searchParams.week !== undefined,
    needsCalendar: searchParams.placeJob !== undefined || searchParams.new === "1",
    remembered: rememberedView(jar.get(SCHEDULE_VIEW_COOKIE)?.value) });
  const date = validDate(searchParams.date) ? searchParams.date : validDate(searchParams.week) ? searchParams.week
    : rememberedDay(jar.get(SCHEDULE_DAY_COOKIE)?.value) ?? todayInTz(metro.timezone);

  // Map View has no calendar to notice changes, so it is given the week's version to check itself. It is read before
  // the day, as the calendar reads its own, so a change that lands while the page loads is seen as newer, never missed.
  const monday = mondayOfWeek(date);
  const mapVersion = view === "map" ? { monday, version: await scheduleVersion(clientId, monday) } : null;
  const [calendar, day] = await Promise.all([
    view === "map" ? null : loadCalendar(clientId, metro, date),
    view === "map" || view === "dual" ? loadWorkOrdersDay(clientId, metro, date) : null,
  ]);

  // New work orders start from the title row; on the map, which has no calendar to place on, the button opens the calendar.
  return <NewWorkOrderProvider><div className={styles.fitPage} data-fit-screen>
    {header(<>
      <NewWorkOrderButton calendarHref={`${scheduleHref({ metroId: metro.id, view: "day", date })}&new=1`} />
      <SegmentedToggle label="Schedule view" selected={view}
        items={VIEWS.map(item => ({ ...item, href: scheduleHref({ metroId: metro.id, view: item.key, date }) }))} />
    </>)}
    {metros.length > 1 && <nav className={styles.metros} aria-label="Schedule metro">
      {metros.map(item => <Link key={item.id} href={scheduleHref({ metroId: item.id, view, date })}
        aria-current={item.id === metro.id ? "page" : undefined}>{item.name}</Link>)}
    </nav>}
    <ScheduleWorkspace key={`${metro.id}|${view}`} view={view} day={day} mapVersion={mapVersion} metroId={metro.id} timezone={metro.timezone} date={date}
      calendar={calendar === null ? null : { ...calendar, metroId: metro.id, timezone: metro.timezone, date, placeJobId: searchParams.placeJob ?? null,
        startNew: searchParams.new === "1" }} />
  </div></NewWorkOrderProvider>;
}
