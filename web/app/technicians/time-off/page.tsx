import { prisma } from "@/lib/prisma";
import { photoUrl } from "@/lib/technicianPhotoCore";
import { activeClient } from "@/lib/activeClient";
import { parseTimeOffReport, timeOffIntervalView } from "@/lib/timeOffView";
import { removalProblem } from "@/lib/apiTimeOffCore";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { todayInTz } from "@/lib/date";
import TimeOffDemo from "./TimeOffDemo";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";

export const dynamic = "force-dynamic";
const FILTERS = {
  all: ["PENDING", "READY", "APPROVED"],
  pending: ["PENDING"],
  ready: ["READY"],
  approved: ["APPROVED"],
  denied: ["DENIED"],
  removed: ["REMOVED"],
} as const;
type FilterKey = keyof typeof FILTERS;
function isFilterKey(value: string | undefined): value is FilterKey { return value != null && Object.hasOwn(FILTERS, value); }

export default async function TimeOffPage({ searchParams: query }: { searchParams: Promise<{ status?: string }> }) {
  const searchParams = await query;
  const selectedFilter: FilterKey = isFilterKey(searchParams.status) ? searchParams.status : "all";
  const statuses = FILTERS[selectedFilter];
  const clientId = (await activeClient()).id;
  // Read before the requests, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const [technicians, loadedRequests] = await Promise.all([
    prisma.technician.findMany({ where: { clientId, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.timeOffRequest.findMany({
      where: { technician: { clientId }, status: { in: [...statuses] } },
      include: { technician: { select: { name: true, color: true, photo: { select: { updatedAt: true } } } }, intervals: { orderBy: { serviceDate: "asc" } }, report: true },
      orderBy: { createdAt: "desc" }, take: 101,
    }),
  ]);
  const truncated = loadedRequests.length > 100;
  // A client without a branch has no technicians, so it has no requests to remove and no today to judge them by.
  const zone = await clientTimeZone(clientId);
  const today = zone === null ? null : todayInTz(zone);
  const requests = loadedRequests.slice(0, 100).map(request => {
    const rawIntervals = request.intervals.map(interval => ({ date: interval.serviceDate.toISOString().slice(0, 10), startMin: interval.startMin, endMin: interval.endMin }));
    const parsedIntervals = timeOffIntervalView.array().nonempty().safeParse(rawIntervals);
    const intervalsValid = parsedIntervals.success;
    // Removal needs the request's last day; with unreadable intervals the button stays hidden rather than guessing one.
    const lastDate = parsedIntervals.success ? parsedIntervals.data.at(-1)?.date : undefined;
    const removable = lastDate !== undefined && today !== null && removalProblem(request.status, lastDate, today) === null;
    return {
      id: request.id, technicianId: request.technicianId, technicianName: request.technician.name, technicianColor: request.technician.color,
      technicianPhotoUrl: photoUrl(request.technicianId, request.technician.photo?.updatedAt ?? null),
      category: request.category, reason: request.reason, status: request.status, createdAt: request.createdAt.toISOString(),
      intervals: parsedIntervals.success ? parsedIntervals.data : [], intervalsValid, removable,
      reportStatus: request.report?.status ?? null, reportProgress: request.report?.progress ?? null,
      report: parseTimeOffReport(request.report?.data),
    };
  });
  // A request filed through the public API, another dispatcher's decision and an analysis's progress all appear here.
  return <>
    <LiveData topics={["time_off", "roster"]} version={version} />
    <TimeOffDemo technicians={technicians} requests={requests} selectedFilter={selectedFilter} truncated={truncated} />
  </>;
}
