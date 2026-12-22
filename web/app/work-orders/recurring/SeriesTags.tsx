import type { DemandSeries } from "@/lib/recurringDemand";
import { isBooked } from "@/lib/recurringDemandCore";
import outreach from "./outreach/outreach.module.css";

/** Where a due visit stands, drawn in Outreach's colors for the same thing. */
export function SeriesStatus({ series }: { series: DemandSeries }) {
  const [label, tone] = isBooked(series) ? ["Booked", "BOOKED"] : series.reservation?.status === "RESERVED" ? ["Reserved", "WAITING"] : series.overdue ? ["Overdue", "NO_RESPONSE"] : ["Not Booked", "NOT_CONTACTED"];
  return <span className={outreach.pill} data-status={tone}>{label}</span>;
}
