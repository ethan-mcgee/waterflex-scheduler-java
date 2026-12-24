import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { FIRST_LUNCH_RULE_DATE, INITIAL_LUNCH_RULE, lunchRuleValues } from "./lunchBreak";
import { bookingColumns, routingColumns, toStored, type BookingSettingsInput, type RoutingSettingsInput, type SolverSettingsInput,
  type StoredSolverSettings } from "./clientSettings";

const columns = {
  regularHourly: true, overtimeHourly: true, mileagePerMile: true, travelBufferPct: true, travelBufferMinutes: true,
  arrivalBufferPercent: true, arrivalBufferMinMinutes: true, arrivalBufferMaxMinutes: true,
  fairnessBudget: true, offerLimit: true, windowHours: true, bookingHorizonWeekdays: true,
  horizonMode: true, horizonLeadWeekdays: true, horizonFullPercent: true,
  dailySearch: true, costSearchSeconds: true, fairnessSearchSeconds: true, unimprovedSearchSeconds: true, regularWindowThreshold: true,
  bookingVersion: true, bookingSavedAt: true, routingVersion: true, routingSavedAt: true,
} as const;

/** The client's settings, or null when the client has not configured them. */
export async function loadSolverSettings(clientId: string): Promise<StoredSolverSettings | null> {
  return prisma.clientSolverSettings.findUnique({ where: { clientId }, select: columns });
}

export type SaveOutcome = { saved: StoredSolverSettings } | { stale: true };

/** Saves a client's first settings, every one of them at once. A client that already has some is reported as stale. */
export async function createSolverSettings(clientId: string, input: SolverSettingsInput): Promise<SaveOutcome> {
  try {
    // A new client starts with lunch off, as the first version of its dated lunch rule, so every date has one.
    return { saved: await prisma.clientSolverSettings.create({ data: { clientId, ...toStored(input),
      lunchRules: { create: { effectiveDate: FIRST_LUNCH_RULE_DATE, ...lunchRuleValues(INITIAL_LUNCH_RULE) } } }, select: columns }) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { stale: true };
    throw error;
  }
}

/** Changes the client's row where `version` still matches, and reads it back; a row that moved on is reported as stale. */
async function saveSection(clientId: string, version: Prisma.ClientSolverSettingsWhereInput, data: Prisma.ClientSolverSettingsUpdateManyMutationInput): Promise<SaveOutcome> {
  return prisma.$transaction(async tx => {
    const updated = await tx.clientSolverSettings.updateMany({ where: { clientId, ...version }, data });
    if (updated.count !== 1) return { stale: true } as const;
    const saved = await tx.clientSolverSettings.findUnique({ where: { clientId }, select: columns });
    if (saved === null) throw new Error(`Settings for client ${clientId} disappeared after saving`);
    return { saved };
  });
}

/**
 * Saves the client's booking settings if nobody saved them since `expectedVersion` was read. Another save of them in
 * between is reported as stale rather than overwritten; a save of the routing settings is no conflict and is kept.
 */
export async function saveBookingSettings(clientId: string, expectedVersion: number, input: BookingSettingsInput): Promise<SaveOutcome> {
  return saveSection(clientId, { bookingVersion: expectedVersion }, { ...bookingColumns(input), bookingVersion: { increment: 1 }, bookingSavedAt: new Date() });
}

/** Saves the client's routing settings, as {@link saveBookingSettings} saves its booking settings. */
export async function saveRoutingSettings(clientId: string, expectedVersion: number, input: RoutingSettingsInput): Promise<SaveOutcome> {
  return saveSection(clientId, { routingVersion: expectedVersion }, { ...routingColumns(input), routingVersion: { increment: 1 }, routingSavedAt: new Date() });
}
