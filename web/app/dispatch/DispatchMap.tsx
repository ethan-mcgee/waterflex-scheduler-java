"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { maplibregl } from "@/lib/maplibre";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import { isDispatchGeometry, type GeometryResponse } from "@/lib/dispatchGeometry";
import { errorMessage } from "@/lib/contracts";
import { useMapInstance } from "@/app/dispatch/map/useMapInstance";
import { syncRouteLayers } from "@/app/dispatch/map/routeLayers";
import { depotMarkerElement, homeMarkerElement, stopMarkerElement } from "@/app/dispatch/map/markers";
import { boxBounds, boxKey, dayFitPoints, FIT_MAX_ZOOM, FIT_PADDING, fitBox, type FitBox } from "@/lib/mapFitCore";
import MapControls from "@/app/dispatch/map/MapControls";
import { allowBox } from "@/app/dispatch/map/mapLimits";
import { pointBox } from "@/lib/mapLimitsCore";
import { initials } from "@/lib/workOrdersDayCore";
import MapCredit from "@/app/dispatch/MapCredit";
import styles from "@/app/dispatch/dispatch.module.css";

export type MapView = "current" | "proposal" | "compare";
/** A plan's road geometry, or why it could not be drawn; `status` is the HTTP status when the server refused. */
export type GeometryResult = { geometry: GeometryResponse } | { error: string; status: number | null };

/** Widens the map's limit to take in the day's box, with room around its outermost markers. */
function fitLimit(map: maplibregl.Map, box: FitBox): void {
  allowBox(map, pointBox([box.west, box.south]));
  allowBox(map, pointBox([box.east, box.north]));
}

/** Marks the camera moves that frame the day, so they are not taken for the user moving the map. */
const FITTED = "waterflexFitted";

async function fetchGeometry(url: string, date: string, phase: "current" | "proposal", signal: AbortSignal): Promise<GeometryResult> {
  const response = await fetch(url, { cache: "no-store", signal });
  const raw: unknown = await response.json().catch(() => undefined);
  if (!response.ok) return { error: errorMessage(raw, `Road geometry unavailable (${response.status})`), status: response.status };
  if (!isDispatchGeometry(raw, date, phase)) return { error: "Invalid road geometry.", status: null };
  return { geometry: raw };
}

type Props = {
  technicians: BoardTechnician[];
  appointments: BoardAppointment[];
  timezone: string;
  metroId: string;
  date: string;
  /**
   * Changes when the current plan changes, to fetch it again: a counter the board bumps, or a text the schedule builds
   * from the day's visits. The routes already drawn stay until the new ones arrive.
   */
  revision?: number | string;
  /** An improved proposal whose optimized routes are drawn beside the current ones. */
  proposalId?: string | null;
  view?: MapView;
  focusTechnicianId?: string | null;
  changedAppointmentIds?: ReadonlySet<string>;
  /** Technicians whose route the proposal changes; Compare draws only their current routes under the optimized ones. */
  changedTechnicianIds?: ReadonlySet<string>;
  /** Fades the current plan while the optimizer searches. */
  dimmed?: boolean;
  notice?: string | null;
  overlay?: ReactNode;
  onSelectStop?: (appointmentId: string, plan: "current" | "proposal") => void;
  onCurrentGeometry?: (result: GeometryResult) => void;
  onProposalGeometry?: (result: GeometryResult) => void;
};

/** The client's routes for a metro day on the scheduler's road geometry: the current plan, an optimized one, or both. */
export default function DispatchMap({ technicians, appointments, timezone, metroId, date, revision = 0, proposalId = null, view = "current", focusTechnicianId = null,
  changedAppointmentIds, changedTechnicianIds, dimmed = false, notice = null, overlay, onSelectStop, onCurrentGeometry, onProposalGeometry }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const homes = useMemo(() => technicians.map(tech => ({ lng: tech.homeLng, lat: tech.homeLat })), [technicians]);
  // Before any plan has loaded, the fit button would frame the homes and visits, so the map opens there.
  const [openingBox] = useState<FitBox | null>(() => fitBox(dayFitPoints({ plans: [], homes, visits: appointments })));
  const { map, loaded, streets, satellite, fellBack } = useMapInstance(element, openingBox, metroId);
  // Each fetched plan is stored with the request it answers, so a new metro day or proposal starts empty without a
  // reset inside the effect. A new revision of the same day keeps the routes drawn until its own arrive, so the map
  // never flashes empty or reframes while they load; its error, though, is only ever shown for the revision it answers.
  const dayKey = `${metroId}|${date}`;
  const currentKey = `${dayKey}|${revision}`, proposalKey = proposalId === null ? null : `${proposalId}|${date}`;
  const [currentFetch, setCurrentFetch] = useState<{ key: string; dayKey: string; geometry: GeometryResponse | null; error: string | null } | null>(null);
  const [proposalFetch, setProposalFetch] = useState<{ key: string; geometry: GeometryResponse } | null>(null);
  const current = currentFetch !== null && currentFetch.dayKey === dayKey ? currentFetch.geometry : null;
  const proposal = proposalFetch !== null && proposalFetch.key === proposalKey ? proposalFetch.geometry : null;
  const fetchError = currentFetch !== null && currentFetch.key === currentKey ? currentFetch.error : null;
  const callbacks = useRef({ onCurrentGeometry, onProposalGeometry, onSelectStop });
  // The map's handlers read the latest callbacks; refresh them after each commit, never during render.
  useLayoutEffect(() => { callbacks.current = { onCurrentGeometry, onProposalGeometry, onSelectStop }; });

  // The current plan is drawn once per metro day and revision; re-renders and proposal changes never refetch it. It is
  // fetched after the map loads, so React's development double mount does not ask the scheduler twice.
  useEffect(() => {
    if (!loaded) return;
    const request = new AbortController();
    void fetchGeometry(`/api/dispatch/geometry?${new URLSearchParams({ metroId, date })}`, date, "current", request.signal).then(result => {
      if (request.signal.aborted) return;
      setCurrentFetch("geometry" in result ? { key: currentKey, dayKey, geometry: result.geometry, error: null }
        : { key: currentKey, dayKey, geometry: null, error: `${result.error} Stop markers remain visible.` });
      callbacks.current.onCurrentGeometry?.(result);
    }).catch((cause: unknown) => {
      if (request.signal.aborted) return;
      const message = errorMessage(cause, "Road routes are unavailable.");
      setCurrentFetch({ key: currentKey, dayKey, geometry: null, error: `${message} Stop markers remain visible.` });
      callbacks.current.onCurrentGeometry?.({ error: message, status: null });
    });
    return () => request.abort();
  }, [loaded, metroId, date, revision, currentKey, dayKey]);

  useEffect(() => {
    if (proposalId === null || proposalKey === null) return;
    const request = new AbortController();
    void fetchGeometry(`/api/dispatch/proposals/${encodeURIComponent(proposalId)}/geometry`, date, "proposal", request.signal).then(result => {
      if (request.signal.aborted) return;
      if ("geometry" in result) setProposalFetch({ key: proposalKey, geometry: result.geometry });
      callbacks.current.onProposalGeometry?.(result);
    }).catch((cause: unknown) => {
      if (!request.signal.aborted) callbacks.current.onProposalGeometry?.({ error: errorMessage(cause, "Optimized routes are unavailable."), status: null });
    });
    return () => request.abort();
    // A new revision of the day asks for the plan again, as a day changed since it was made refuses it.
  }, [proposalId, date, proposalKey, revision]);

  const colorByTech = useMemo(() => new Map(technicians.map(tech => [tech.id, tech.color])), [technicians]);
  const nameByTech = useMemo(() => new Map(technicians.map(tech => [tech.id, tech.name])), [technicians]);
  const techById = useMemo(() => new Map(technicians.map(tech => [tech.id, tech])), [technicians]);
  // A route or route anchor for a technician the board does not know is not drawn, rather than drawn under an invented
  // name and color; the map says which technician instead.
  const unknownTechnician = useMemo(() => [current, proposal].flatMap(geometry => [
    ...(geometry?.features ?? []).map(feature => feature.properties.technicianId),
    ...(geometry?.endpoints ?? []).map(endpoint => endpoint.technicianId),
  ]).find(technicianId => !techById.has(technicianId)) ?? null, [current, proposal, techById]);
  const error = unknownTechnician !== null ? `Unknown route technician ${unknownTechnician}.`
    : fetchError ?? (streets || satellite ? null : "This portal serves no street map for this region; routes are drawn without streets.")
    ?? (fellBack ? "Satellite imagery is unavailable; the street map is shown." : null);
  // The fit button frames what the map shows now: the optimized routes too while they are drawn.
  const shownBox = useMemo(() => fitBox(dayFitPoints({ plans: [current, proposal !== null && view !== "current" ? proposal : null], homes, visits: appointments })),
    [current, proposal, view, homes, appointments]);
  const shownKey = boxKey(shownBox);
  const latest = useRef({ shownBox, dayKey });
  useLayoutEffect(() => { latest.current = { shownBox, dayKey }; });
  /** The metro day on which the user has moved the map themselves; the map then stays where they put it. */
  const userMoved = useRef<string | null>(null);

  // The map is framed as the fit button would frame it: when it opens, as the day's plans arrive, and when its frame is
  // resized. Once the user moves it (a drag, the wheel, the zoom buttons), it stays where they put it until the fit button
  // or another day. A resize fires a move that leaves the camera where it was, so only a move that changed it counts.
  // The frame's data-map-zoom says where the camera is.
  useEffect(() => {
    if (map === null) return;
    const camera = () => { const at = map.getCenter(); return `${at.lng.toFixed(6)},${at.lat.toFixed(6)},${map.getZoom().toFixed(3)}`; };
    let from: string | null = null;
    const started = (event: object) => { from = FITTED in event ? null : camera(); };
    const moved = () => {
      frame.current?.setAttribute("data-map-zoom", map.getZoom().toFixed(3));
      if (from !== null && camera() !== from) userMoved.current = latest.current.dayKey;
      from = null;
    };
    const resized = () => {
      const { shownBox: box, dayKey: day } = latest.current;
      if (box === null || userMoved.current === day) return;
      fitLimit(map, box);
      map.fitBounds(boxBounds(box), { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: 0 }, { [FITTED]: true });
    };
    frame.current?.setAttribute("data-map-zoom", map.getZoom().toFixed(3));
    map.on("movestart", started);
    map.on("moveend", moved);
    map.on("resize", resized);
    return () => { map.off("movestart", started); map.off("moveend", moved); map.off("resize", resized); };
  }, [map]);

  useEffect(() => {
    const box = latest.current.shownBox;
    if (map === null || box === null) return;
    // What the map shows is always reachable, even routes reaching past the coverage.
    fitLimit(map, box);
    if (userMoved.current === dayKey) return;
    map.fitBounds(boxBounds(box), { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: 0 }, { [FITTED]: true });
  }, [map, shownKey, dayKey]);

  // The fit button eases to the day, and the map follows the day's framing again until the user next moves it.
  const fitToDay = useCallback(() => {
    if (map === null || shownBox === null) return;
    userMoved.current = null;
    fitLimit(map, shownBox);
    map.fitBounds(boxBounds(shownBox), { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM }, { [FITTED]: true });
  }, [map, shownBox]);

  useEffect(() => {
    if (map === null || !loaded || unknownTechnician !== null) return;
    const showProposal = proposal !== null && view !== "current";
    const base = { colorByTech, focusTechnicianId, dimmed, casing: satellite };
    syncRouteLayers(map, "current", current, { ...base, visible: !showProposal || view === "compare", ghost: showProposal,
      only: showProposal ? changedTechnicianIds ?? new Set<string>() : null });
    syncRouteLayers(map, "proposal", proposal, { ...base, visible: showProposal, ghost: false, only: null });

    const plan = showProposal ? "proposal" : "current";
    const shown = showProposal ? proposal : current;
    const appointmentById = new Map(appointments.map(item => [item.id, item]));
    const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
    const faded = (technicianId: string) => dimmed || (focusTechnicianId !== null && focusTechnicianId !== technicianId);
    const stops = shown?.stops ?? appointments.flatMap(item => item.lat !== null && item.lng !== null
      ? [{ id: item.id, technicianId: item.technicianId, sequence: item.sequence, plannedStart: item.plannedStart, lat: item.lat, lng: item.lng }] : []);
    const markers: maplibregl.Marker[] = [];
    for (const stop of stops) {
      const appointment = appointmentById.get(stop.id);
      const changed = showProposal && (changedAppointmentIds?.has(stop.id) ?? false);
      const label = `${nameByTech.get(stop.technicianId) ?? "Technician"}, stop ${stop.sequence + 1}: ${appointment?.customerName ?? stop.id}, ` +
        `${appointment?.serviceName ?? "visit"}, planned ${time.format(new Date(stop.plannedStart))}${changed ? " (changed)" : ""}`;
      const select = callbacks.current.onSelectStop;
      const marker = new maplibregl.Marker({ element: stopMarkerElement(stop.sequence + 1, colorByTech.get(stop.technicianId) ?? "#69766f", label,
        { changed, dimmed: faded(stop.technicianId), onSelect: select ? () => callbacks.current.onSelectStop?.(stop.id, plan) : undefined }) }).setLngLat([stop.lng, stop.lat]);
      // A popup is set after addTo, which detaches the key listener an earlier setPopup added (MapLibre 6.20).
      markers.push(marker.addTo(map));
      if (!select) marker.setPopup(new maplibregl.Popup().setText(label));
    }
    // Route anchors follow the depot endpoint policy: every technician working the day shows where their route leaves
    // from and returns to, their home or the depot, even on a day with no visits.
    const depots = new Set<string>(), homes = new Set<string>();
    for (const endpoint of shown?.endpoints ?? []) {
      const technician = techById.get(endpoint.technicianId);
      // unknownTechnician stops the effect before any endpoint whose technician the board lacks.
      if (technician === undefined) throw new Error(`Route anchor for unknown technician ${endpoint.technicianId}`);
      const anchors: Array<[string, number, number]> = [[endpoint.departure, endpoint.departureLng, endpoint.departureLat], [endpoint.returnTo, endpoint.returnLng, endpoint.returnLat]];
      for (const [anchor, lng, lat] of anchors) {
        const at = `${lng},${lat}`;
        if (anchor === "DEPOT") {
          if (depots.has(at)) continue;
          depots.add(at);
          markers.push(new maplibregl.Marker({ element: depotMarkerElement("Depot") }).setLngLat([lng, lat]).addTo(map));
        } else {
          if (homes.has(`${endpoint.technicianId}|${at}`)) continue;
          homes.add(`${endpoint.technicianId}|${at}`);
          // A home shows its technician's photo, or their initials, in their color; a click, Enter or Space opens their name in a pill.
          // The pill has no close button, so focus stays on the home and the same key closes it again.
          const home = homeMarkerElement(initials(technician.name), technician.color, `${technician.name}'s home`, faded(technician.id), technician.photoUrl);
          markers.push(new maplibregl.Marker({ element: home }).setLngLat([lng, lat]).addTo(map)
            .setPopup(new maplibregl.Popup({ offset: 16, closeButton: false, className: styles.homePopup }).setText(technician.name)));
        }
      }
    }
    return () => markers.forEach(marker => marker.remove());
  }, [map, loaded, unknownTechnician, current, proposal, view, focusTechnicianId, changedAppointmentIds, changedTechnicianIds, dimmed, satellite, appointments, timezone, colorByTech, nameByTech, techById]);

  return <div ref={frame} className={styles.mapFrame}>
    <div ref={element} className={styles.mapCanvas} />
    {overlay}
    <MapControls map={map} onFit={fitToDay} fitDisabled={shownBox === null} />
    <MapCredit map={map} satellite={satellite} />
    {notice && <div className={styles.mapNotice} role="status">{notice}</div>}
    {error && <div role="status" className={styles.mapError}>{error}</div>}
  </div>;
}
