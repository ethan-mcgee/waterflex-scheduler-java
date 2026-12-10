"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { maplibregl } from "@/lib/maplibre";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import { isDispatchGeometry, type GeometryResponse } from "@/lib/dispatchGeometry";
import { errorMessage } from "@/lib/contracts";
import { useMapInstance } from "@/app/dispatch/map/useMapInstance";
import { syncRouteLayers } from "@/app/dispatch/map/routeLayers";
import { depotMarkerElement, homeMarkerElement, stopMarkerElement } from "@/app/dispatch/map/markers";
import { readMapCamera, writeMapCamera } from "@/app/dispatch/map/cameraMemory";
import { mapCameraKey, storedMapCamera, type MapCamera, type MapPage } from "@/lib/mapCameraCore";
import { initials } from "@/lib/workOrdersDayCore";
import MapCredit from "@/app/dispatch/MapCredit";
import styles from "@/app/dispatch/dispatch.module.css";

export type MapView = "current" | "proposal" | "compare";
/** A plan's road geometry, or why it could not be drawn; `status` is the HTTP status when the server refused. */
export type GeometryResult = { geometry: GeometryResponse } | { error: string; status: number | null };

const DEFAULT_CENTER: [number, number] = [-95.9345, 41.2565];
/** Marks the camera moves that fit the map to a day, so they are not kept as where the user left the map. */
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
  /** Bumped after the current plan changes, to draw it again. */
  revision?: number;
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
  /** The page whose map remembers where the user zoomed and panned it, per metro, for this tab; omitted, nothing is kept. */
  cameraMemory?: MapPage;
};

/** The client's routes for a metro day on the scheduler's road geometry: the current plan, an optimized one, or both. */
export default function DispatchMap({ technicians, appointments, timezone, metroId, date, revision = 0, proposalId = null, view = "current", focusTechnicianId = null,
  changedAppointmentIds, changedTechnicianIds, dimmed = false, notice = null, overlay, onSelectStop, onCurrentGeometry, onProposalGeometry, cameraMemory }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const cameraKey = cameraMemory === undefined ? null : mapCameraKey(cameraMemory, metroId);
  // The camera the user left this metro's map at opens the map there; the map is client-only, so storage is readable.
  const [leftCamera] = useState(() => cameraKey === null ? null : readMapCamera(cameraKey));
  const center = useMemo<[number, number]>(() => {
    const points = [...technicians.map(tech => [tech.homeLng, tech.homeLat] satisfies [number, number]),
      ...appointments.flatMap(item => item.lat !== null && item.lng !== null ? [[item.lng, item.lat] satisfies [number, number]] : [])];
    return points.length ? [points.reduce((sum, point) => sum + point[0], 0) / points.length, points.reduce((sum, point) => sum + point[1], 0) / points.length] : DEFAULT_CENTER;
  }, [technicians, appointments]);
  const { map, loaded } = useMapInstance(element, center, leftCamera);
  // Each fetched plan is stored with the request it answers, so a new metro day, revision or proposal starts empty
  // without a reset inside the effect.
  const currentKey = `${metroId}|${date}|${revision}`, proposalKey = proposalId === null ? null : `${proposalId}|${date}`;
  const [currentFetch, setCurrentFetch] = useState<{ key: string; geometry: GeometryResponse | null; error: string | null } | null>(null);
  const [proposalFetch, setProposalFetch] = useState<{ key: string; geometry: GeometryResponse } | null>(null);
  const current = currentFetch !== null && currentFetch.key === currentKey ? currentFetch.geometry : null;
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
      setCurrentFetch("geometry" in result ? { key: currentKey, geometry: result.geometry, error: null }
        : { key: currentKey, geometry: null, error: `${result.error} Stop markers remain visible.` });
      callbacks.current.onCurrentGeometry?.(result);
    }).catch((cause: unknown) => {
      if (request.signal.aborted) return;
      const message = errorMessage(cause, "Road routes are unavailable.");
      setCurrentFetch({ key: currentKey, geometry: null, error: `${message} Stop markers remain visible.` });
      callbacks.current.onCurrentGeometry?.({ error: message, status: null });
    });
    return () => request.abort();
  }, [loaded, metroId, date, revision, currentKey]);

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
  }, [proposalId, date, proposalKey]);

  const colorByTech = useMemo(() => new Map(technicians.map(tech => [tech.id, tech.color])), [technicians]);
  const nameByTech = useMemo(() => new Map(technicians.map(tech => [tech.id, tech.name])), [technicians]);
  const techById = useMemo(() => new Map(technicians.map(tech => [tech.id, tech])), [technicians]);
  // A route or route anchor for a technician the board does not know is not drawn, rather than drawn under an invented
  // name and color; the map says which technician instead.
  const unknownTechnician = useMemo(() => [current, proposal].flatMap(geometry => [
    ...(geometry?.features ?? []).map(feature => feature.properties.technicianId),
    ...(geometry?.endpoints ?? []).map(endpoint => endpoint.technicianId),
  ]).find(technicianId => !techById.has(technicianId)) ?? null, [current, proposal, techById]);
  const error = unknownTechnician !== null ? `Unknown route technician ${unknownTechnician}.` : fetchError;

  // Keep the camera once the user moves the map themselves (a drag, the wheel, the zoom buttons). A fit to the day is
  // marked as one and never kept; a resize fires a move that leaves the camera where it was, so a move is kept only
  // when it changed the camera. The frame's data-map-zoom says where the camera is.
  useEffect(() => {
    if (map === null) return;
    const now = (): MapCamera => { const at = map.getCenter(); return { lng: at.lng, lat: at.lat, zoom: map.getZoom() }; };
    let from: string | null = null;
    const started = (event: object) => { from = FITTED in event ? null : storedMapCamera(now()); };
    const moved = () => {
      frame.current?.setAttribute("data-map-zoom", map.getZoom().toFixed(3));
      const camera = now(), began = from;
      from = null;
      if (cameraKey !== null && began !== null && storedMapCamera(camera) !== began) writeMapCamera(cameraKey, camera);
    };
    frame.current?.setAttribute("data-map-zoom", map.getZoom().toFixed(3));
    map.on("movestart", started);
    map.on("moveend", moved);
    return () => { map.off("movestart", started); map.off("moveend", moved); };
  }, [map, cameraKey]);

  // Fit the camera to the current plan once per metro day; later views keep where the dispatcher has panned. A map the
  // user has zoomed or panned in this metro stays where they left it, across days and returns to the page.
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (map === null || !loaded || current === null || fitted.current === `${metroId}|${date}`) return;
    fitted.current = `${metroId}|${date}`;
    if (cameraKey !== null && readMapCamera(cameraKey) !== null) return;
    const bounds = new maplibregl.LngLatBounds();
    current.features.forEach(feature => feature.geometry.coordinates.forEach(point => bounds.extend(point)));
    current.stops.forEach(stop => bounds.extend([stop.lng, stop.lat]));
    current.endpoints?.forEach(endpoint => { bounds.extend([endpoint.departureLng, endpoint.departureLat]); bounds.extend([endpoint.returnLng, endpoint.returnLat]); });
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 56, maxZoom: 14, duration: 0 }, { [FITTED]: true });
  }, [map, loaded, current, metroId, date, cameraKey]);

  useEffect(() => {
    if (map === null || !loaded || unknownTechnician !== null) return;
    const showProposal = proposal !== null && view !== "current";
    const base = { colorByTech, focusTechnicianId, dimmed };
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
          // A home shows its technician's initials in their color; a click, Enter or Space opens their name in a pill.
          // The pill has no close button, so focus stays on the home and the same key closes it again.
          const home = homeMarkerElement(initials(technician.name), technician.color, `${technician.name}'s home`, faded(technician.id));
          markers.push(new maplibregl.Marker({ element: home }).setLngLat([lng, lat]).addTo(map)
            .setPopup(new maplibregl.Popup({ offset: 16, closeButton: false, className: styles.homePopup }).setText(technician.name)));
        }
      }
    }
    return () => markers.forEach(marker => marker.remove());
  }, [map, loaded, unknownTechnician, current, proposal, view, focusTechnicianId, changedAppointmentIds, changedTechnicianIds, dimmed, appointments, timezone, colorByTech, nameByTech, techById]);

  return <div ref={frame} className={styles.mapFrame}>
    <div ref={element} className={styles.mapCanvas} />
    {overlay}
    <MapCredit />
    {notice && <div className={styles.mapNotice} role="status">{notice}</div>}
    {error && <div role="status" className={styles.mapError}>{error}</div>}
  </div>;
}
