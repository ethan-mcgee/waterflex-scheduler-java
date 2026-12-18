import styles from "@/app/dispatch/dispatch.module.css";
import type { BoardTechnician } from "@/app/dispatch/types";
import type { GeometryResponse } from "@/lib/dispatchGeometry";
import { formatDuration, formatMiles } from "@/lib/planDiff";
import { initials } from "@/lib/workOrdersDayCore";
import AvatarPhoto from "@/app/components/AvatarPhoto";

const UNKNOWN_COLOR = "#69766f";

type Route = { technicianId: string; visits: number; seconds: number; meters: number };

/** Each routed technician's visits, drive time and distance on the drawn day, in the board's technician order. */
export function routesOf(geometry: GeometryResponse, order: readonly string[]): Route[] {
  const routes = new Map<string, Route>();
  const route = (technicianId: string) => {
    const found = routes.get(technicianId);
    if (found !== undefined) return found;
    const created = { technicianId, visits: 0, seconds: 0, meters: 0 };
    routes.set(technicianId, created);
    return created;
  };
  for (const stop of geometry.stops) route(stop.technicianId).visits += 1;
  for (const { properties } of geometry.features) {
    const item = route(properties.technicianId);
    item.seconds += properties.seconds; item.meters += properties.meters;
  }
  const rank = (id: string) => { const index = order.indexOf(id); return index === -1 ? order.length : index; };
  return [...routes.values()].sort((a, b) => rank(a.technicianId) - rank(b.technicianId) || a.technicianId.localeCompare(b.technicianId));
}

/**
 * The current plan's routes, one row per technician, from the drawn day. While the day is being drawn, or when it could
 * not be, it says so rather than showing empty routes.
 */
export default function RouteList({ geometry, failure, technicians }: { geometry: GeometryResponse | null; failure: string | null; technicians: BoardTechnician[] }) {
  const byId = new Map(technicians.map(tech => [tech.id, tech]));
  const routes = geometry === null ? [] : routesOf(geometry, technicians.map(tech => tech.id));
  const visits = routes.reduce((sum, item) => sum + item.visits, 0);
  return <section className={styles.routeList} aria-labelledby="routes-heading">
    <div className={styles.titleRow}><h3 id="routes-heading">Current Plan</h3>
      {geometry !== null && <span className={styles.caption}>{visits} visit{visits === 1 ? "" : "s"} on {routes.length} route{routes.length === 1 ? "" : "s"}</span>}</div>
    {geometry === null
      ? <p className={styles.caption}>{failure === null ? "Loading routes..." : `Routes unavailable: ${failure}`}</p>
      : routes.length === 0 ? <p className={styles.caption}>No routes on this day.</p>
      : <ul className={styles.routeRows}>
        {routes.map(item => {
          const tech = byId.get(item.technicianId);
          const name = tech?.name ?? item.technicianId, color = tech?.color ?? UNKNOWN_COLOR;
          return <li key={item.technicianId}>
            <span className={styles.routeAvatar} style={{ background: color }} aria-hidden="true"><AvatarPhoto src={tech?.photoUrl ?? null} fallback={initials(name)} /></span>
            <span className={styles.routeName}><strong>{name}</strong><small>{item.visits} visit{item.visits === 1 ? "" : "s"}</small></span>
            <span className={styles.routeDrive}>{formatDuration(item.seconds)} · {formatMiles(item.meters)}</span>
          </li>;
        })}
      </ul>}
  </section>;
}
