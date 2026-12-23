import { z } from "zod";
import { randomBytes } from "node:crypto";
import { testInput, testConfig, offer, testAttempt, errorMessage, optimization, date, appointmentSearch, offersResponse, apiProposal, searchStages,
  type testHorizon } from "./contracts";
import { appointmentSearchMessage } from "./appointmentSearch";
import { Prisma, type BookingTestGeneration } from "@prisma/client";
import { prisma } from "./prisma";
import { bookingHorizon, chooseTestOffer, generateTestInputPlans, validateTestConfig, validateTestConfigInput, type TestConfig, type TestConfigInput } from "./bookingTestCore";
import { OMAHA_METRO_ID } from "./fakeDataCore";
import { nominatimUrlFor } from "./metroServices";
import { clientMainDepot, metroTimeZone } from "./clientTimeZone";
import { DEFAULT_CLIENT_ID } from "./clients";
import { drawTestAccounts, historyCodeWeights } from "./bookingTestAccounts";
import { metroClientId } from "./metroClient";
import { bookApiOffer, BookingRefused, searchApiOffersMeasured } from "./apiBooking";
import { clientHorizon } from "./bookingHorizon";
import { loadSolverSettings } from "./clientSettingsStore";
import { todayInTz } from "./date";
import { metroBoardTechnicians } from "./boardTechnicians";
import { dayStart } from "./boardTechniciansCore";
import { view } from "./apiDispatch";
import { purgeApiJobs } from "./apiPurge";
import { ChangeRefused } from "./apiMasterDataCore";
import { servesMetro } from "./clientScope";
import { addressKey, coordinateKey, createAddressCandidateBatch, evaluateAddressCandidateBatch, initialAddressRandomState,
  reverseTestAddress, type AddressGenerationDependencies, type PendingAddressCandidate, type TestServiceArea } from "./bookingTestAddresses";

function json(value: unknown): Prisma.InputJsonValue {
  const raw: unknown = JSON.parse(JSON.stringify(value));
  const result = z.json().parse(raw);
  if (result === null) throw new Error("Expected a non-null JSON journal value");
  return result;
}
const include = { requests: { orderBy: { ordinal: "asc" as const } }, previews: { orderBy: { serviceDate: "asc" as const } }, generation: true };
export class TestRunError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}
/**
 * How a run books; tests replace single steps to inject failures. `stages` is what the search covered and how long its
 * stages took; an engine that does not measure leaves it out and the attempt records none.
 */
export interface TestEngine {
  offers: (jobId: string) => Promise<z.infer<typeof offersResponse> & { stages?: z.infer<typeof searchStages> }>;
  select: (jobId: string, offerId: string) => Promise<unknown>;
}
/** Booking as a customer does through the public API. Each booking routes its day; a run never optimizes. */
export function apiTestEngine(clientId: string): TestEngine {
  return {
    offers: async jobId => { const { view, stages } = await searchApiOffersMeasured(clientId, jobId); return { ...view, stages }; },
    select: (jobId, offerId) => bookApiOffer(clientId, jobId, offerId),
  };
}
/**
 * Addresses come from the metro's own Nominatim; a metro this portal serves no lookup for cannot generate any. Every
 * reverse-geocoded address is tried: one the scheduler cannot reach gets no offer.
 */
export function apiGenerationDependencies(metroId: string): AddressGenerationDependencies {
  const nominatim = nominatimUrlFor(metroId);
  if (nominatim === null) throw new TestRunError("This portal serves no address lookup for the client's region.", 503);
  return {
    reverse: (lat, lng, signal) => reverseTestAddress(nominatim, lat, lng, signal),
    routable: async candidates => new Set(candidates.map(candidate => candidate.id)),
  };
}
/** A preview saved by an older run: a daily proposal, or an engine optimization run from before the public API. New runs save none. */
const previewResult = z.union([optimization, apiProposal]);
/** Only an explicit conflict discards a chosen offer; anything else may have booked it and is retried as is. */
const conflict = (error: unknown) => error instanceof BookingRefused && error.status === 409;
function resolvedSeed(): number { return randomBytes(4).readUInt32BE(0); }
function sameRequestedConfig(saved: TestConfig, requested: TestConfigInput): boolean {
  return saved.count === requested.count && saved.policy === requested.policy && JSON.stringify(saved.weights) === JSON.stringify(requested.weights)
    && saved.radiusMi === requested.radiusMi && (requested.seed == null || saved.seed === requested.seed);
}
/** The client a run books for: the one named when it was created, or for runs from before clients the Omaha metro's only client. */
async function runClient(db: Prisma.TransactionClient, run: { clientId: string | null }): Promise<string> {
  return run.clientId ?? metroClientId(db, OMAHA_METRO_ID);
}

/** The client's located WaterFlex accounts: with any, a run books them rather than generated addresses. */
function locatedAccounts(clientId: string) {
  return prisma.account.count({ where: { clientId, lat: { not: null }, lng: { not: null } } });
}

/** What a new run for the client would be (`testSetup`), or null while the client has no branch. */
export async function testSetupFor(clientId: string) {
  const main = await clientMainDepot(clientId);
  if (main === null) return null;
  const accounts = await locatedAccounts(clientId);
  return { metroId: main.metro.id, timeZone: await metroTimeZone(main.metro.id), source: accounts > 0 ? "ACCOUNTS" as const : "GENERATED" as const,
    locatedAccounts: accounts };
}

/** The client's depots in the metro: a run's service area. Another client's depots in a shared metro are not its own. */
function runDepots(clientId: string, metroId: string) {
  return prisma.depot.findMany({ where: { metroId, dealership: { clientId } }, select: { lat: true, lng: true } });
}

/**
 * Creates a run that books for `clientId` in its main branch's metro, on that metro's clock. A client with located
 * WaterFlex accounts books them, with reason codes in the proportions of its history; any other books generated
 * addresses.
 */
export async function createTestRun(id: string, value: unknown, clientId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new TestRunError("A UUID run identity is required.", 400);
  let requested: TestConfigInput;
  try { requested = validateTestConfigInput(value); } catch (error) { throw new TestRunError(errorMessage(error), 400); }
  const existing = await prisma.bookingTestRun.findUnique({ where: { id }, include });
  if (existing) {
    if (!sameRequestedConfig(validateTestConfig(existing.config), requested)) throw new TestRunError("Run identity already used with different settings.");
    return readTestRun(id);
  }
  const setup = await testSetupFor(clientId);
  if (setup === null) throw new TestRunError("The active client has no branch yet. Add a branch first.", 422);
  if (!(await servesMetro(clientId, setup.metroId))) throw new TestRunError("The active client has no depot in its main metro.", 422);
  const metro = await prisma.metro.findUnique({ where: { id: setup.metroId } });
  if (metro === null || !Number.isFinite(metro.serviceRadiusMi) || metro.serviceRadiusMi <= 0)
    throw new TestRunError(`Configure the ${metro?.name ?? setup.metroId} service area first.`, 422);
  if (requested.radiusMi > metro.serviceRadiusMi) throw new TestRunError(`Test radius cannot exceed the configured ${metro.name} service radius.`, 422);
  let codes: { code: string; weight: number }[] | undefined;
  if (setup.source === "ACCOUNTS") {
    codes = historyCodeWeights(await prisma.serviceCatalog.findMany({ where: { clientId }, select: { code: true, active: true, historyCount: true } }));
    if (!codes.length) throw new TestRunError("None of the client's active reason codes has a history count. Import its reason codes with history_count first.", 422);
  }
  const config = validateTestConfig({ ...requested, seed: requested.seed ?? resolvedSeed(), metroId: setup.metroId, source: setup.source,
    ...(codes === undefined ? {} : { codes }) });
  const saved = await prisma.bookingTestRun.upsert({ where: { id }, update: {}, create: {
    id, clientId, config: json(config), horizon: bookingHorizon(setup.timeZone),
    generation: { create: { acceptedInputs: [], randomState: BigInt(initialAddressRandomState(config)) } },
  }, include }).catch(async error => {
    // Prisma's nested upsert may lose a concurrent create race; read its winner.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    return prisma.bookingTestRun.findUniqueOrThrow({ where: { id }, include });
  });
  if (!sameRequestedConfig(validateTestConfig(saved.config), requested)) throw new TestRunError("Run identity already used with different settings.");
  return readTestRun(id);
}
export async function readTestRun(id: string) {
  const run = await prisma.bookingTestRun.findUnique({ where: { id }, include });
  if (!run) throw new TestRunError("Test run not found.", 404);
  // A public-API proposal is shown as it is now, so one applied from the page reads as applied.
  const proposals = new Map((await prisma.portalApiDailyProposal.findMany({ where: { id: { in: run.previews.flatMap(p => p.optimizationId ? [p.optimizationId] : []) } } }))
    .map(row => [row.id, view(row, null)]));
  const previews = run.previews.map(preview => ({ ...preview, result: (preview.optimizationId === null ? undefined : proposals.get(preview.optimizationId)) ?? preview.result }));
  const { generation, ...visible } = run;
  const config = validateTestConfig(run.config);
  const clientId = await runClient(prisma, run);
  // The route maps show the days the run searched and booked; every route on them belongs to one of these technicians.
  const days = [...new Set([...z.array(date).parse(run.horizon), ...run.requests.flatMap(request => request.serviceDate === null ? [] : [request.serviceDate])])].map(dayStart);
  return { ...visible, previews, config, generation: publicGeneration(generation, run.config), timeZone: await metroTimeZone(config.metroId),
    currentHorizon: await testClientHorizon(clientId, config.metroId), technicians: await metroBoardTechnicians(clientId, config.metroId, days) };
}

/** Refuses a run another client started: each client sees and drives only its own runs. */
export async function requireOwnTestRun(id: string, clientId: string): Promise<void> {
  const run = await prisma.bookingTestRun.findUnique({ where: { id }, select: { clientId: true } });
  if (run === null || (run.clientId ?? DEFAULT_CLIENT_ID) !== clientId) throw new TestRunError("Test run not found.", 404);
}

/**
 * The dates a booking search for `clientId` in the metro (by default its main branch's) would cover today, on the
 * metro's clock: the client's own horizon, fixed or dynamic. Null when it cannot be worked out (no branch, no solver
 * settings, or the schedule refused), which the page shows as unavailable.
 */
export async function testClientHorizon(clientId: string, metroId?: string): Promise<z.infer<typeof testHorizon>> {
  try {
    const settings = await loadSolverSettings(clientId);
    const metro = metroId ?? (await clientMainDepot(clientId))?.metro.id ?? null;
    if (settings === null || metro === null) return null;
    const horizon = await clientHorizon(clientId, metro, todayInTz(await metroTimeZone(metro)), settings);
    return { mode: horizon.mode, dates: horizon.dates };
  } catch (error) {
    console.error("Booking test horizon unavailable", clientId, error instanceof Error ? error.message : error);
    return null;
  }
}
/** The client's runs, newest first; runs from before clients belong to the default client. */
export async function listTestRuns(clientId: string) {
  const runs = await prisma.bookingTestRun.findMany({ where: clientId === DEFAULT_CLIENT_ID ? { OR: [{ clientId }, { clientId: null }] } : { clientId },
    orderBy: { createdAt: "desc" }, select: { id: true, status: true, config: true, createdAt: true,
    purgedAt: true, purgedCount: true, generation: { select: { acceptedInputs: true, candidatesTried: true, batches: true, elapsedMs: true,
      completedAt: true, consecutiveNoProgressBatches: true } } } });
  return runs.map(run => { const { generation, ...visible } = run;
    return { ...visible, config: validateTestConfig(run.config), generation: publicGeneration(generation, run.config) };
  });
}

function publicGeneration(generation: { acceptedInputs: Prisma.JsonValue; candidatesTried: bigint; batches: bigint; elapsedMs: bigint;
  completedAt: Date | null; consecutiveNoProgressBatches: bigint } | null, configValue: Prisma.JsonValue) {
  if (!generation) return null;
  const config = testConfig.safeParse(configValue);
  const counters = [generation.candidatesTried, generation.batches, generation.elapsedMs, generation.consecutiveNoProgressBatches].map(Number);
  if (!config.success || !Array.isArray(generation.acceptedInputs) || counters.some(value => !Number.isSafeInteger(value) || value < 0)) return null;
  return { acceptedCount: Array.isArray(generation.acceptedInputs) ? generation.acceptedInputs.length : 0,
    targetCount: config.data.count, candidatesTried: counters[0], batches: counters[1],
    elapsedMs: counters[2], completedAt: generation.completedAt, consecutiveNoProgressBatches: counters[3] };
}

// The transaction owns only the advisory lock. Journal writes commit independently,
// surviving process loss, while PostgreSQL releases the lock if its connection dies.
async function exclusively<T>(operation: () => Promise<T>): Promise<T> {
  return prisma.$transaction(async tx => {
    const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(731902, 1) AS locked`;
    if (!lock?.locked) throw new TestRunError("Another test operation is finishing. Reload and resume when it completes.");
    return operation();
  }, { timeout: 180_000, maxWait: 5_000 });
}
export async function controlTestRun(id: string, action: "resume" | "pause" | "stop") {
  if (action === "resume") return exclusively(async () => {
    await prisma.bookingTestRun.updateMany({ where: { id, status: { in: ["PAUSED", "RUNNING"] } }, data: { status: "RUNNING", error: null, revision: { increment: 1 } } });
    return readTestRun(id);
  });
  await prisma.bookingTestRun.updateMany({ where: { id, status: { in: ["PAUSED", "RUNNING"] } }, data: { status: action === "stop" ? "STOPPED" : "PAUSED", revision: { increment: 1 } } });
  return readTestRun(id);
}

export async function purgeTestRun(id: string) {
  return exclusively(async () => {
    const run = await prisma.bookingTestRun.findUnique({ where: { id } });
    if (!run) throw new TestRunError("Test run not found.", 404);
    if (run.status === "PURGED") return readTestRun(id);
    if (!["PAUSED", "STOPPED", "COMPLETED"].includes(run.status)) throw new TestRunError("Pause or stop the run before deleting generated appointments.");
    const prefix = `booking-test:${id}:`;
    const candidates = await prisma.job.findMany({
      where: { id: { startsWith: prefix } },
      select: { id: true, customerId: true, addressId: true, appointment: { select: { id: true, technicianId: true, serviceDate: true } } },
    });
    const jobs = candidates.filter(job => /^\d+$/.test(job.id.slice(prefix.length)));
    const jobIds = jobs.map(job => job.id);
    // The open days the run leaves are re-timed with the purge; frozen days keep their times.
    const appointments = await prisma.appointment.count({ where: { jobId: { in: jobIds } } });
    try { await purgeApiJobs(await runClient(prisma, run), validateTestConfig(run.config).metroId, jobIds); }
    catch (error) { if (error instanceof ChangeRefused) throw new TestRunError(error.message, error.status); throw error; }
    await prisma.bookingTestRun.update({ where: { id }, data: { status: "PURGED", purgedAt: new Date(), purgedCount: appointments, error: null, revision: { increment: 1 } } });
    return readTestRun(id);
  });
}

async function ensureJob(request: Awaited<ReturnType<typeof readTestRun>>["requests"][number], run: { clientId: string | null }) {
  const input = testInput.parse(request.input);
  return prisma.$transaction(async tx => {
    const existing = await tx.job.findUnique({ where: { id: request.id } });
    if (existing) return existing;
    const clientId = await runClient(tx, run);
    // The run's client's own code: another client's code of the same name is not this client's service.
    const service = await tx.serviceCatalog.findUnique({ where: { clientId_code: { clientId, code: input.serviceCode } } });
    if (!service?.active) throw new Error(`Service ${input.serviceCode} is not active.`);
    const durationMin = Math.round(service.estDurationMin * (1 + service.bufferPct));
    const synthetic = { firstName: "Synthetic", lastName: `Test ${request.ordinal + 1}`, email: `${request.runId}.${request.ordinal}@test.waterflex.invalid` };
    const { accountNumber } = input.location;
    if (accountNumber !== undefined) {
      // As work order intake books an account: its one customer, at the account's address and WaterFlex pin.
      const account = await tx.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber } } });
      if (account === null) throw new Error(`Account ${accountNumber} is no longer this client's.`);
      if (account.lat === null || account.lng === null) throw new Error(`Account ${accountNumber} no longer has coordinates.`);
      const name = account.name?.trim().split(/\s+/) ?? [];
      const lastName = name.length > 1 ? name.pop() : undefined;
      const contact = { firstName: lastName === undefined ? synthetic.firstName : name.join(" "), lastName: lastName ?? synthetic.lastName,
        email: account.email ?? synthetic.email, phone: account.phone ?? "555-555-0100" };
      // A customer the account already has keeps the contact details a dispatcher confirmed.
      const customer = await tx.customer.upsert({ where: { accountId: account.id }, update: {}, create: { clientId, accountId: account.id, ...contact } });
      const place = { line1: account.line1, line2: account.line2, city: account.city, state: account.state, postalCode: account.postalCode,
        lat: account.lat, lng: account.lng };
      const address = await tx.address.findFirst({ where: { customerId: customer.id, ...place } })
        ?? await tx.address.create({ data: { customerId: customer.id, ...place, geocodePrecision: "WATERFLEX_ACCOUNT", geocodedAt: account.importedAt } });
      return tx.job.create({ data: { id: request.id, customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin, allottedMin: service.estDurationMin,
        bookingRequestId: request.id, externalId: request.id } });
    }
    const customer = await tx.customer.create({ data: { id: request.id, clientId, externalId: request.id, ...synthetic, phone: "402-555-0100" } });
    const { line1, city, state, postalCode, lat, lng } = input.location;
    await tx.address.create({ data: { id: request.id, customerId: customer.id, line1, city, state, postalCode, lat, lng, geocodePrecision: "OSM_HOUSE", geocodedAt: new Date() } });
    return tx.job.create({ data: { id: request.id, customerId: customer.id, addressId: request.id, serviceId: service.id, durationMin, allottedMin: service.estDurationMin,
      bookingRequestId: request.id, externalId: request.id } });
  });
}

async function reconcile(jobId: string) {
  // Wait behind any scheduler transaction whose HTTP response was lost before inspecting its commit.
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '50s'");
    await tx.$queryRaw`SELECT id FROM job WHERE id = ${jobId} FOR UPDATE`;
    return tx.appointment.findUnique({ where: { jobId } });
  }, { timeout: 55_000 });
}

const pendingCandidate = z.object({ id: z.string().min(1), ordinal: z.int().nonnegative(), serviceCode: z.string().min(1),
  selectionUnit: z.number().finite().min(0).lt(1), lat: z.number().finite().min(-90).max(90), lng: z.number().finite().min(-180).max(180) });

async function activeAddressCollisions() {
  const active = await prisma.address.findMany({ where: { jobs: { some: { appointment: { is: { cancelledAt: null } } } } },
    select: { line1: true, city: true, state: true, postalCode: true, lat: true, lng: true } });
  return { addresses: new Set(active.map(addressKey)), coordinates: new Set(active.flatMap(address =>
    address.lat == null || address.lng == null ? [] : [coordinateKey({ lat: address.lat, lng: address.lng })])) };
}

function parseGeneration(generation: BookingTestGeneration, config: TestConfig) {
  const accepted = z.array(testInput).max(config.count).parse(generation.acceptedInputs);
  const plans = generateTestInputPlans(config);
  if (new Set(accepted.map(input => input.ordinal)).size !== accepted.length || accepted.some(input => input.ordinal >= config.count))
    throw new Error("Invalid accepted address ordinals.");
  const pending = generation.pendingCandidates == null ? null : z.array(pendingCandidate).min(1).max(12).parse(generation.pendingCandidates);
  const validPlan = (value: { ordinal: number; serviceCode: string; selectionUnit: number }) => {
    const plan = plans[value.ordinal];
    return plan?.serviceCode === value.serviceCode && Math.abs(plan.selectionUnit - value.selectionUnit) <= Number.EPSILON;
  };
  if (accepted.some(input => !validPlan(input))) throw new Error("Invalid accepted address plan.");
  if (pending?.some(candidate => !validPlan(candidate) || accepted.some(input => input.ordinal === candidate.ordinal)))
    throw new Error("Invalid pending address plan.");
  if (new Set(pending?.map(candidate => candidate.ordinal)).size !== (pending?.length ?? 0)) throw new Error("Duplicate pending address ordinal.");
  if (new Set(accepted.map(input => addressKey(input.location))).size !== accepted.length) throw new Error("Duplicate accepted address.");
  if (new Set(accepted.map(input => coordinateKey(input.location))).size !== accepted.length) throw new Error("Duplicate accepted coordinate.");
  const state = Number(generation.randomState);
  const counters = [generation.candidatesTried, generation.batches, generation.elapsedMs, generation.consecutiveNoProgressBatches].map(Number);
  if (!Number.isSafeInteger(state) || state < 0 || state > 0xffffffff || !Number.isInteger(generation.roundRobinCursor) ||
      generation.roundRobinCursor < 0 || generation.roundRobinCursor >= config.count ||
      counters.some(value => !Number.isSafeInteger(value) || value < 0))
    throw new Error("Invalid address generation counters.");
  if (generation.completedAt && (accepted.length !== config.count || pending)) throw new Error("Invalid completed address generation journal.");
  return { accepted, pending, state, cursor: generation.roundRobinCursor };
}

type AdvanceDependencies = TestEngine & { generation?: AddressGenerationDependencies };

/** An accounts run's requests, all at once: the plans' ordinals still missing, each given a drawn account. */
async function drawAccountInputs(clientId: string, config: TestConfig, generation: ReturnType<typeof parseGeneration>, depots: TestServiceArea["depots"]) {
  const missing = generateTestInputPlans(config).filter(plan => !generation.accepted.some(input => input.ordinal === plan.ordinal));
  const taken = await activeAddressCollisions();
  for (const input of generation.accepted) { taken.addresses.add(addressKey(input.location)); taken.coordinates.add(coordinateKey(input.location)); }
  const accounts = (await prisma.account.findMany({ where: { clientId, lat: { not: null }, lng: { not: null } },
    select: { accountNumber: true, line1: true, line2: true, city: true, state: true, postalCode: true, lat: true, lng: true } }))
    .flatMap(account => account.lat === null || account.lng === null ? [] : [{ ...account, lat: account.lat, lng: account.lng }]);
  const draw = drawTestAccounts(accounts, missing, config.seed, config.radiusMi, depots, taken);
  if ("shortfall" in draw) throw new Error(`Only ${draw.shortfall.eligible} of the client's located accounts within ${config.radiusMi} miles of its branches are free `
    + `to book, and ${draw.shortfall.needed} more are needed. Choose fewer requests or a larger radius.`);
  return draw.inputs.map(input => testInput.parse(input));
}

async function advanceGeneration(id: string, clientId: string, config: TestConfig, generation: ReturnType<typeof parseGeneration>,
  dependencies: () => AddressGenerationDependencies) {
  const area: TestServiceArea = { radiusMi: config.radiusMi, depots: await runDepots(clientId, config.metroId) };
  let pending: PendingAddressCandidate[];
  if (config.source === "ACCOUNTS") pending = [];
  else if (generation.pending) pending = generation.pending;
  else if (generation.accepted.length < config.count) {
    const batch = createAddressCandidateBatch(config, area, new Set(generation.accepted.map(input => input.ordinal)), generation.state, generation.cursor);
    pending = batch.candidates;
    await prisma.bookingTestGeneration.update({ where: { runId: id }, data: { randomState: BigInt(batch.randomState),
      roundRobinCursor: batch.roundRobinCursor, pendingCandidates: json(pending) } });
  } else pending = [];

  const started = Date.now();
  let found: z.infer<typeof testInput>[] = [];
  try {
    if (config.source === "ACCOUNTS") found = await drawAccountInputs(clientId, config, generation, area.depots);
    else if (pending.length) {
      const active = await activeAddressCollisions();
      for (const input of generation.accepted) { active.addresses.add(addressKey(input.location)); active.coordinates.add(coordinateKey(input.location)); }
      found = await evaluateAddressCandidateBatch(pending, area, active, dependencies());
    }
  } catch (error) {
    const elapsedMs = Date.now() - started;
    await prisma.bookingTestGeneration.update({ where: { runId: id }, data: { elapsedMs: { increment: BigInt(elapsedMs) } } });
    await prisma.bookingTestRun.updateMany({ where: { id, status: "RUNNING" }, data: { status: "PAUSED", error: errorMessage(error) } });
    return;
  }
  const elapsedMs = Date.now() - started;
  await prisma.$transaction(async tx => {
    const currentRun = await tx.bookingTestRun.findUniqueOrThrow({ where: { id }, include: { generation: true } });
    if (!currentRun.generation) throw new Error("Address generation journal disappeared.");
    const current = parseGeneration(currentRun.generation, config);
    const accepted = new Map(current.accepted.map(input => [input.ordinal, input]));
    for (const input of found) if (!accepted.has(input.ordinal)) accepted.set(input.ordinal, input);
    let values = [...accepted.values()].sort((left, right) => left.ordinal - right.ordinal);
    if (values.length === config.count) {
      const active = await tx.address.findMany({ where: { jobs: { some: { appointment: { is: { cancelledAt: null } } } } },
        select: { line1: true, city: true, state: true, postalCode: true, lat: true, lng: true } });
      const addresses = new Set(active.map(addressKey));
      const coordinates = new Set(active.flatMap(address => address.lat == null || address.lng == null ? [] : [coordinateKey({ lat: address.lat, lng: address.lng })]));
      values = values.filter(input => !addresses.has(addressKey(input.location)) && !coordinates.has(coordinateKey(input.location)));
    }
    const processedBatch = pending.length > 0;
    const newlyAccepted = Math.max(0, values.length - current.accepted.length);
    const complete = values.length === config.count && currentRun.status === "RUNNING";
    if (complete) await tx.bookingTestRequest.createMany({ data: values.map(input => ({ id: `booking-test:${id}:${input.ordinal}`,
      runId: id, ordinal: input.ordinal, input: json(input) })) });
    await tx.bookingTestGeneration.update({ where: { runId: id }, data: { acceptedInputs: json(values), pendingCandidates: Prisma.DbNull,
      candidatesTried: { increment: BigInt(processedBatch ? pending.length : 0) }, batches: { increment: BigInt(processedBatch ? 1 : 0) }, elapsedMs: { increment: BigInt(elapsedMs) },
      consecutiveNoProgressBatches: processedBatch ? (newlyAccepted ? 0n : currentRun.generation.consecutiveNoProgressBatches + 1n) : currentRun.generation.consecutiveNoProgressBatches,
      completedAt: complete ? new Date() : null } });
  });
}

/** Advances a run one step. Without `dependencies` a run books through the scheduler as it was created to. */
export async function advanceTestRun(id: string, revision: number, dependencies?: AdvanceDependencies) {
  return exclusively(async () => {
    const run = await readTestRun(id);
    const clientId = await runClient(prisma, run);
    const engine: AdvanceDependencies = dependencies ?? apiTestEngine(clientId);
    if (run.status !== "RUNNING" || run.revision !== revision) return run;
    const raw = await prisma.bookingTestRun.findUnique({ where: { id }, include });
    if (!raw) throw new TestRunError("Test run not found.", 404);
    let generation: ReturnType<typeof parseGeneration> | null = null;
    try {
      const config = validateTestConfig(run.config);
      if (raw.generation) generation = parseGeneration(raw.generation, config);
      if (raw.generation && ((raw.generation.completedAt == null && raw.requests.length !== 0) ||
          (raw.generation.completedAt != null && raw.requests.length !== config.count))) throw new Error("Invalid generated request journal.");
      z.array(date).parse(run.horizon);
      for (const preview of run.previews) previewResult.nullable().parse(preview.result);
      for (const request of run.requests) {
        testInput.parse(request.input); z.array(offer).parse(request.offers);
        offer.nullable().parse(request.selected); z.array(testAttempt).parse(request.attempts);
      }
    } catch {
      await prisma.bookingTestRun.updateMany({ where: { id, revision, status: "RUNNING" },
        data: { status: "PAUSED", error: "Malformed booking-test journal. Raw journal and selected offer retained for reconciliation.", revision: { increment: 1 } } });
      return readTestRun(id);
    }
    const claim = await prisma.bookingTestRun.updateMany({ where: { id, revision, status: "RUNNING" }, data: { revision: { increment: 1 }, error: null } });
    if (!claim.count) return readTestRun(id);
    if (raw.generation && !raw.generation.completedAt) {
      if (!generation) throw new Error("Validated generation journal is missing.");
      const config = validateTestConfig(run.config);
      // Only a generated run looks addresses up; an accounts run needs no lookup for its region.
      await advanceGeneration(id, clientId, config, generation, () => engine.generation ?? apiGenerationDependencies(config.metroId));
      return readTestRun(id);
    }
    const request = run.requests.find(r => !["BOOKED", "NO_OFFER"].includes(r.status));
    if (request) {
      const started = Date.now();
      let offers = z.array(offer).parse(request.offers);
      let selected = offer.nullable().parse(request.selected);
      let errorMessage: string | null = null;
      let search: z.infer<typeof appointmentSearch> | null = null;
      let stages: z.infer<typeof searchStages> | null = null;
      let outcome = "ERROR";
      try {
        await prisma.bookingTestRequest.update({ where: { id: request.id }, data: { status: "PROCESSING", startedAt: request.startedAt ?? new Date(), error: null } });
        await ensureJob(request, run);
        let appointment = await reconcile(request.id);
        if (appointment?.cancelledAt) throw new Error("The test appointment was cancelled. Review the schedule before continuing.");
        if (!appointment) {
          if (!selected) {
            const raw = await engine.offers(request.id);
            // Parsing the response drops `stages`, so it is read and checked first.
            stages = raw.stages === undefined ? null : searchStages.parse(raw.stages);
            const result = offersResponse.parse(raw);
            search = result.search;
            offers = result.offers;
            if (search.outcome !== "AVAILABLE" && search.outcome !== "NO_CANDIDATE_FOUND") {
              outcome = search.outcome;
              throw new Error(appointmentSearchMessage(search) ?? "Appointment search did not complete");
            }
            const input = testInput.parse(request.input);
            selected = chooseTestOffer(offers, validateTestConfig(run.config).policy, input.selectionUnit);
            await prisma.bookingTestRequest.update({ where: { id: request.id }, data: { offers: json(offers), selected: selected ? json(selected) : Prisma.DbNull } });
          }
          if (selected) {
            await engine.select(request.id, selected.offerId);
            appointment = await prisma.appointment.findUnique({ where: { jobId: request.id } });
            if (!appointment || appointment.cancelledAt) throw new Error("Selection response has no active persisted appointment. Resume to reconcile.");
          }
        }
        outcome = appointment ? "BOOKED" : "NO_OFFER";
        await prisma.bookingTestRequest.update({ where: { id: request.id }, data: { status: outcome, appointmentId: appointment?.id,
          serviceDate: appointment?.serviceDate.toISOString().slice(0, 10), completedAt: new Date() } });
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : "Unknown booking failure";
        // Only an explicit conflict discards a choice. Ambiguous failures retain it for an idempotent retry.
        await prisma.bookingTestRequest.update({ where: { id: request.id }, data: { status: "ERROR", error: errorMessage,
          ...(conflict(error) ? { selected: Prisma.DbNull } : {}) } });
        await prisma.bookingTestRun.updateMany({ where: { id, status: "RUNNING" }, data: { status: "PAUSED", error: errorMessage } });
      } finally {
        const elapsedMs = Date.now() - started;
        await prisma.bookingTestRequest.update({ where: { id: request.id }, data: { elapsedMs: { increment: elapsedMs },
          attempts: json([...z.array(testAttempt).parse(request.attempts), { at: new Date(started).toISOString(),
            horizon: stages?.searchedDates ?? [], elapsedMs, offers, selected, outcome, error: errorMessage, search, stages }]) } });
      }
    } else {
      // Booking already routed every day; a run ends with its last booking and never asks for an optimization.
      await prisma.bookingTestRun.updateMany({ where: { id, status: "RUNNING" }, data: { status: "COMPLETED" } });
    }
    return readTestRun(id);
  });
}
