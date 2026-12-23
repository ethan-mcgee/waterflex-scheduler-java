import type { ServiceColor } from "@/lib/categoryColors";
import type { ReasonCodeRef } from "@/lib/reasonCodeCategories";
import type { WorkOrderFields, WorkOrderStatus } from "@/lib/workOrdersDayCore";

export interface ScheduleTechnician {
  id: string;
  name: string;
  color: string;
  /** The photo's versioned address; null when the technician has none, and their initials show. */
  photoUrl: string | null;
  shiftStartMin: number;
  shiftEndMin: number;
  days: Record<string, { member: boolean; available: boolean; shiftStartMin: number | null; shiftEndMin: number | null }>;
}

export interface ScheduleAppointment {
  id: string;
  jobId: string;
  technicianId: string;
  technicianName: string;
  date: string;
  customerName: string;
  /** The customer's WaterFlex account number; null for a customer taken in from a typed address, who has no account. */
  accountNumber: string | null;
  serviceCode: string;
  serviceName: string;
  /** The color the visit is drawn in: its first reason code's category's. */
  serviceColor: ServiceColor;
  /** The work order status, or null for a job state the portal shows no status for. */
  status: WorkOrderStatus | null;
  workOrder: WorkOrderFields;
  addressLine: string;
  /** City, state and ZIP, which the City / ZIP filter searches. */
  place: string;
  /** The ZIP the card names on its first line. */
  postalCode: string;
  windowStart: string;
  windowEnd: string;
  plannedStart: string;
  plannedEnd: string;
}

export interface ScheduleAbsence {
  technicianId: string;
  date: string;
  startMin: number;
  endMin: number;
}

/** A job waiting to be placed on the calendar: PENDING, with no appointment yet. */
export interface ScheduleJob {
  id: string;
  customerName: string;
  serviceCode: string;
  serviceName: string;
  serviceColor: ServiceColor;
  /** What its visit will take, which its places are drawn over; the minutes staff read are the work order's. */
  durationMin: number;
  /** The time allotted as staff read it. */
  shownMin: number;
  workOrder: WorkOrderFields;
  addressLine: string;
  /** City, state and ZIP, which the City / ZIP filter searches. */
  place: string;
  /** False until the address has coordinates; such a job needs its pin confirmed before it can be placed. */
  located: boolean;
  /** The manual follow-up the job is waiting on, or null when there is none. */
  followUp: string | null;
}

/** A reason code the new-job form and the work order editor offer, with the minutes that suggest a time. */
export interface ScheduleService extends ReasonCodeRef { estDurationMin: number; bufferPct: number }
