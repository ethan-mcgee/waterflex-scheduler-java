import type { DemandSeries } from "@/lib/recurringDemand";
import { isBooked } from "@/lib/recurringDemandCore";
import { pastelOf, typePastels } from "@/lib/workOrdersDayCore";
import { TypeTag } from "@/app/portal/ui";
import outreach from "./outreach/outreach.module.css";

/** Where a due visit stands, drawn in Outreach's colors for the same thing. */
export function SeriesStatus({ series }: { series: DemandSeries }) {
  const [label, tone] = isBooked(series) ? ["Booked", "BOOKED"] : series.reservation?.status === "RESERVED" ? ["Reserved", "WAITING"] : series.overdue ? ["Overdue", "NO_RESPONSE"] : ["Not Booked", "NOT_CONTACTED"];
  return <span className={outreach.pill} data-status={tone}>{label}</span>;
}

/** The work order type as a pill; nothing for a series without one. `types` are the dealership's, so each keeps its color on every tab here. */
export function SeriesType({ series, types }: { series: DemandSeries; types: readonly string[] }) {
  return series.workOrderType === null ? null : <TypeTag label={series.workOrderType} background={pastelOf(typePastels(types), series.workOrderType)} />;
}
