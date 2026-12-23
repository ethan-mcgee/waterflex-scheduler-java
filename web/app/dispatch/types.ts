import type { CategoryRef } from "@/lib/reasonCodeCategories";

export interface BoardTechnician {
  id: string;
  name: string;
  color: string;
  /** The photo's versioned address; null when the technician has none, and their initials show. */
  photoUrl: string | null;
  homeLat: number;
  homeLng: number;
  shiftStartMin: number;
  shiftEndMin: number;
}

export interface BoardAppointment {
  id: string;
  technicianId: string;
  sequence: number;
  windowStart: string;
  windowEnd: string;
  plannedStart: string;
  plannedEnd: string;
  customerName: string;
  serviceName: string;
  /** The first reason code's category; null when the code is in none. */
  category: CategoryRef | null;
  addressLine: string;
  lat: number | null;
  lng: number | null;
  /** The time allotted as staff read it, without the buffer planned with it. */
  allottedMin: number;
  /** How the address was located, or null when it has not been geocoded. */
  geocodePrecision: string | null;
  /** When a person confirmed the map pin, or null when nobody has. */
  pinConfirmedAt: string | null;
  jobStatus: "PENDING" | "SCHEDULED" | "COMPLETED" | "CANCELLED";
}
