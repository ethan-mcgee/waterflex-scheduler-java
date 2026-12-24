// The live triggers against a migrated database: every table a portal page shows announces its topic for its own client
// and moves that client's live version once per transaction, at commit; another client hears nothing and keeps its
// version; a rolled back transaction tells no one; an overnight run's heartbeat is silent; and many transactions writing
// one client at once all finish, with the version moved once for each. Uses throwaway clients and removes them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { portalConnection } from "../lib/portalDatabase";
import { LIVE_CHANNEL, listenedSchema, parseLiveChange, type LiveChange } from "../lib/liveChangesCore";
import { liveVersion } from "../lib/liveVersion";
import { createSolverSettings } from "../lib/clientSettingsStore";

const run = randomUUID().slice(0, 8);
const one = `live-it-${run}`, other = `live-it-other-${run}`;
const DAY = new Date("2031-03-03T00:00:00Z");
/** Valid optimizer settings, as scripts/smoke-client-settings.ts saves them. */
const settings = { regularHourly: "30", overtimeHourly: "45", mileagePerMile: "0.67", travelBufferPercent: "20",
  travelBufferMinutes: 5, arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60, fairnessBudgetPercent: "2", offerLimit: 4, windowHours: 4, bookingHorizonWeekdays: 10, horizonMode: "FIXED" as const, horizonLeadWeekdays: 2, horizonFullPercent: 85, dailySearch: "TABU_KOPT" as const, costSearchSeconds: 10, fairnessSearchSeconds: 5, unimprovedSearchSeconds: null, regularWindowThreshold: 2 };
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

async function main() {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") throw new Error("DATABASE_URL is not set.");
  const connection = portalConnection(url);
  const schema = listenedSchema(connection.schema);
  const listener = new Client({ connectionString: connection.connectionString });
  const heard: LiveChange[] = [];
  await listener.connect();
  listener.on("notification", message => {
    if (message.channel !== LIVE_CHANNEL) return;
    const change = parseLiveChange(message.payload ?? "");
    if (change !== null && change.schema === schema && (change.clientId === one || change.clientId === other)) heard.push(change);
  });
  await listener.query(`LISTEN ${LIVE_CHANNEL}`);
  const metro = await prisma.metro.create({ data: { name: `Live smoke ${run}`, timezone: "America/Chicago" } });
  await prisma.client.createMany({ data: [{ id: one, name: "Live smoke" }, { id: other, name: "Live smoke other" }] });
  try {
    /** Runs `write` and returns what it announced and how far it moved the client's version. */
    const change = async (write: () => Promise<unknown>) => {
      const before = BigInt(await liveVersion(one));
      heard.length = 0;
      await write();
      await settle();
      const topics = heard.filter(item => item.clientId === one).map(item => item.topic).sort();
      return { topics, moved: Number(BigInt(await liveVersion(one)) - before), toOther: heard.filter(item => item.clientId === other).length };
    };
    const expect = async (label: string, write: () => Promise<unknown>, topics: string[]) => {
      const result = await change(write);
      assert.deepEqual(result, { topics: [...topics].sort(), moved: 1, toOther: 0 }, label);
    };

    assert.equal(await liveVersion(one), "0", "A client with no change yet starts at version 0");
    const otherBefore = await liveVersion(other);

    // Rows that carry their client.
    const dealership = await prisma.dealership.create({ data: { clientId: one, name: "Live dealer" } });
    await expect("a dealership renamed", () => prisma.dealership.update({ where: { id: dealership.id }, data: { name: "Live dealer 2" } }), ["branches"]);
    const service = await prisma.serviceCatalog.create({ data: { clientId: one, code: `LV${run}`, name: "Live service", estDurationMin: 30 } });
    await expect("a reason code renamed", () => prisma.serviceCatalog.update({ where: { id: service.id }, data: { name: "Live service 2" } }), ["reason_codes"]);
    await expect("an overnight run time added", () => prisma.clientOvernightTime.create({ data: { clientId: one, localMinute: 120, enabled: true } }), ["settings"]);
    await expect("optimizer settings saved", async () => { assert.ok("saved" in await createSolverSettings(one, settings)); }, ["settings"]);
    await expect("a lunch rule added", () => prisma.clientLunchRule.create({ data: { clientId: one, effectiveDate: DAY, enabled: true, durationMinutes: 30,
      earliestStartMinute: 660, latestEndMinute: 840, order: "LUNCH_THEN_DRIVE" } }), ["settings"]);
    const account = await prisma.account.create({ data: { clientId: one, accountNumber: `A${run}`, line1: "1 Main", city: "Omaha", state: "NE",
      postalCode: "68102", source: "smoke", importedAt: new Date() } });
    // An import of many accounts in one transaction announces once and moves the version once.
    await expect("an import of many accounts", () => prisma.account.createMany({ data: Array.from({ length: 200 }, (_, index) => ({ clientId: one,
      accountNumber: `B${run}-${index}`, line1: "2 Main", city: "Omaha", state: "NE", postalCode: "68102", source: "smoke", importedAt: new Date() })) }), ["accounts"]);
    // What the portal keeps about an account belongs to the account's client.
    await expect("an account's remark saved", () => prisma.accountProfile.create({ data: { accountId: account.id, remark: "Live remark" } }), ["customers"]);
    const activity = await prisma.accountActivity.create({ data: { accountId: account.id, type: "Phone Call", occurredAt: new Date(), description: "Live call", createdBy: "Live" } });
    await expect("an activity corrected", () => prisma.accountActivity.update({ where: { id: activity.id }, data: { description: "Live call 2" } }), ["customers"]);
    await expect("a task added", () => prisma.accountTask.create({ data: { accountId: account.id, type: "Reminder", dueDate: DAY, subject: "Live task", activityId: activity.id, createdBy: "Live" } }), ["customers"]);
    // Customer data reaches the open customer pages, a record's own row and its lines alike.
    const owned = { clientId: one, accountId: account.id, source: "smoke" };
    await expect("a product added", () => prisma.product.create({ data: { clientId: one, source: "smoke", externalId: "P1", name: "Water" } }), ["customers"]);
    await expect("a kind imported", () => prisma.customerDataImport.create({ data: { clientId: one, kind: "invoices", source: "smoke", rowCount: 1, importedAt: new Date() } }), ["customers"]);
    await expect("billing added", () => prisma.accountBilling.create({ data: { ...owned, status: "Active" } }), ["customers"]);
    await expect("a balance added", () => prisma.accountBalance.create({ data: { ...owned, period: "CURRENT_BALANCE", amount: "80.00" } }), ["customers"]);
    const invoice = await prisma.invoice.create({ data: { ...owned, externalId: "1", status: "Open", invoiceDate: DAY, total: "10.00" } });
    await expect("an invoice paid", () => prisma.invoice.update({ where: { id: invoice.id }, data: { openAmount: "0.00" } }), ["customers"]);
    await expect("an invoice's line added", () => prisma.invoiceLine.create({ data: { invoiceId: invoice.id, position: 1, description: "Water" } }), ["customers"]);
    const delivery = await prisma.delivery.create({ data: { ...owned, externalId: "1", status: "Scheduled", deliveryDate: DAY } });
    await expect("a delivery's line added", () => prisma.deliveryLine.create({ data: { deliveryId: delivery.id, position: 1, description: "Water" } }), ["customers"]);
    const accountService = await prisma.accountService.create({ data: { ...owned, externalId: "1", type: "DELIVERY" } });
    await expect("a service's stop added", () => prisma.accountServiceStop.create({ data: { serviceId: accountService.id, position: 1, route: "6" } }), ["customers"]);
    const price = await prisma.accountPrice.create({ data: { ...owned, externalId: "1", description: "Water", breakType: "CUMULATIVE" } });
    await expect("a price's break added", () => prisma.accountPriceBreak.create({ data: { priceId: price.id, position: 1, atLeast: "1", price: "6.97" } }), ["customers"]);
    await expect("a transaction added", () => prisma.accountTransaction.create({ data: { ...owned, externalId: "1", transactionDate: DAY, description: "Water", total: "6.97" } }), ["customers"]);
    await expect("equipment added", () => prisma.equipment.create({ data: { ...owned, externalId: "1", description: "Softener" } }), ["customers"]);
    await expect("a document added", () => prisma.accountDocument.create({ data: { ...owned, externalId: "1", type: "STATEMENT", name: "January", documentDate: DAY } }), ["customers"]);
    await expect("a deposit added", () => prisma.accountDeposit.create({ data: { ...owned, externalId: "1", description: "Bottle" } }), ["customers"]);
    await expect("a custom field added", () => prisma.accountCustomField.create({ data: { ...owned, externalId: "Gate", value: "4411" } }), ["customers"]);
    let seriesId = "";
    await expect("a recurring series added", async () => { seriesId = (await prisma.recurringSeries.create({ data: { clientId: one, accountId: account.id, serviceId: service.id,
      intervalUnit: "MONTH", intervalCount: 3, startDate: DAY } })).id; }, ["schedule"]);
    // Outreach belongs to the series' client.
    const cycle = await prisma.outreachCycle.create({ data: { seriesId, dueDate: DAY, remindEveryDays: 3, remindMost: 3 } });
    await expect("reminders stopped", () => prisma.outreachCycle.update({ where: { id: cycle.id }, data: { remindersStoppedAt: new Date() } }), ["outreach"]);
    await expect("a notice recorded", () => prisma.outreachMessage.create({ data: { cycleId: cycle.id, number: 1, channel: "TEXT", recipient: "4025550100", body: "Due", status: "NOT_SENT", createdBy: "Live" } }), ["outreach"]);
    await expect("a call logged", () => prisma.outreachEvent.create({ data: { cycleId: cycle.id, kind: "CALL", outcome: "SPOKE", createdBy: "Live" } }), ["outreach"]);
    await expect("a message reworded", () => prisma.messageTemplate.create({ data: { serviceId: service.id, clientId: one, textBody: "a", emailSubject: "b", emailBody: "c" } }), ["outreach"]);
    const template = await prisma.recurringTemplate.create({ data: { clientId: one, name: "Live template", serviceId: service.id, workOrderType: "Service", callFirst: false, showBalance: false,
      intervalUnit: "MONTH", intervalCount: 6, source: "PORTAL" } });
    await expect("feedback sent", () => prisma.portalFeedback.create({ data: { clientId: one, name: "Live", message: "Live feedback" } }), ["feedback"]);
    await expect("a recurring template retired", () => prisma.recurringTemplate.update({ where: { id: template.id }, data: { active: false } }), ["outreach"]);
    await expect("a recurring template's second code added", () => prisma.recurringTemplateCode.create({ data: { templateId: template.id, position: 2, reasonCodeId: service.id } }), ["outreach"]);

    // A depot and its policy belong to their dealership's client.
    const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Live depot", lat: 41.25, lng: -95.93 } });
    await expect("a depot renamed", () => prisma.depot.update({ where: { id: depot.id }, data: { name: "Live depot 2" } }), ["branches"]);
    await expect("a depot policy added", () => prisma.depotEndpointPolicy.create({ data: { depotId: depot.id, effectiveDate: DAY, departure: "DEPOT", returnTo: "HOME" } }), ["branches"]);

    // A technician tells the schedule and the roster; the rows that belong to a technician tell theirs.
    const technician = await prisma.technician.create({ data: { clientId: one, name: "Live tech", color: "#123456", homeLat: 41.2, homeLng: -95.9,
      shiftStartMin: 480, shiftEndMin: 1020 } });
    const technicianTopics = (await change(() => prisma.technician.update({ where: { id: technician.id }, data: { name: "Live tech 2" } }))).topics;
    assert.ok(technicianTopics.includes("schedule") && technicianTopics.includes("roster"), `A technician tells the schedule and the roster: ${technicianTopics.join(", ")}`);
    await expect("a photo stored", () => prisma.technicianPhoto.create({ data: { technicianId: technician.id, contentType: "image/jpeg", bytes: Buffer.from([1, 2, 3]) } }), ["roster"]);
    const roster = async (label: string, write: () => Promise<unknown>) => {
      const result = await change(write);
      assert.ok(result.topics.includes("roster"), `${label}: ${result.topics.join(", ")}`);
      assert.deepEqual([result.moved, result.toOther], [1, 0], label);
    };
    // These also stamp the technician's days (the facts triggers), so the schedule may hear them too.
    await roster("a qualification added", () => prisma.technicianQualification.create({ data: { technicianId: technician.id, serviceId: service.id } }));
    await roster("a depot assignment", () => prisma.technicianDepotAssignment.create({ data: { technicianId: technician.id, effectiveDate: DAY, depotId: depot.id } }));
    const version = await prisma.technicianAvailabilityVersion.create({ data: { technicianId: technician.id, effectiveDate: DAY } });
    await roster("an availability day", () => prisma.technicianAvailabilityDay.create({ data: { versionId: version.id, dayOfWeek: 1, available: true, shiftStartMin: 480, shiftEndMin: 1020 } }));
    await roster("a shift override", () => prisma.technicianShiftOverride.create({ data: { technicianId: technician.id, serviceDate: DAY } }));
    const request = await prisma.timeOffRequest.create({ data: { technicianId: technician.id, category: "Other", reason: "Live smoke" } });
    const interval = await change(() => prisma.timeOffInterval.create({ data: { requestId: request.id, serviceDate: DAY, startMin: 480, endMin: 600 } }));
    assert.ok(interval.topics.includes("time_off"), `A time off interval tells time off: ${interval.topics.join(", ")}`);
    assert.deepEqual([interval.moved, interval.toOther], [1, 0]);
    // A report's progress is shown on the Time Off page as it is analyzed.
    await expect("a time off report started", () => prisma.timeOffReport.create({ data: { requestId: request.id, status: "QUEUED" } }), ["time_off"]);
    await expect("a time off report's progress", () => prisma.timeOffReport.update({ where: { requestId: request.id }, data: { status: "ANALYZING", progress: 40 } }), ["time_off"]);

    // A visit's review tells the customer pages and the lists of work orders; only finalizing, which changes the job, tells the schedule.
    const resultCode = { id: `live-result-${run}`, clientId: one, code: "DONE", name: "Done" };
    await expect("a result code added", () => prisma.resultCode.create({ data: resultCode }), ["reason_codes"]);
    const customer = await prisma.customer.create({ data: { clientId: one, firstName: "Live", lastName: "Review", phone: "0000000000", email: "live@example.invalid",
      addresses: { create: { line1: "1 Main", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
    const job = await prisma.job.create({ data: { customerId: customer.id, addressId: customer.addresses[0]?.id ?? "", serviceId: service.id, durationMin: 60, status: "SCHEDULED" } });
    const jobId = job.id;
    await expect("a review saved", () => prisma.workOrderReview.create({ data: { jobId, results: { create: { position: 1, resultCodeId: resultCode.id } } } }), ["customers"]);
    await expect("equipment serviced", () => prisma.workOrderEquipment.create({ data: { jobId, position: 1, description: "Softener" } }), ["customers"]);
    await expect("a charge added", () => prisma.workOrderCharge.create({ data: { jobId, position: 1, description: "Water", quantity: "1", unitPrice: "1", extendedPrice: "1" } }), ["customers"]);
    await expect("a work order completed", () => prisma.job.update({ where: { id: jobId }, data: { status: "COMPLETED" } }), ["schedule"]);

    // The overnight run's heartbeat is silent; its status is not.
    const runId = randomUUID();
    await expect("an overnight run queued", () => prisma.portalOvernightRun.create({ data: { id: runId, clientId: one, trigger: "MANUAL", status: "QUEUED" } }), ["overnight"]);
    await expect("an overnight run started", () => prisma.portalOvernightRun.update({ where: { id: runId },
      data: { status: "RUNNING", startedAt: new Date(), heartbeatAt: new Date() } }), ["overnight"]);
    assert.deepEqual(await change(() => prisma.portalOvernightRun.update({ where: { id: runId }, data: { heartbeatAt: new Date() } })),
      { topics: [], moved: 0, toOther: 0 }, "A heartbeat tells no one and moves nothing");
    // A day the run finishes belongs to the run's client; the run's id is a uuid, so this proves the lookup's cast.
    await expect("an overnight run's days worked out", () => prisma.portalOvernightPlannedDay.create({ data: { runId, position: 0, metroId: metro.id, serviceDate: DAY } }), ["overnight"]);
    await expect("an overnight day finished", () => prisma.portalOvernightDay.create({ data: { runId, metroId: metro.id, serviceDate: DAY, outcome: "SKIPPED", message: "No visits booked" } }), ["overnight"]);
    await prisma.portalOvernightRun.delete({ where: { id: runId } });

    // A rolled back transaction tells no one and moves nothing.
    const rolledBack = await change(async () => {
      await prisma.$transaction(async tx => {
        await tx.dealership.update({ where: { id: dealership.id }, data: { name: "Never kept" } });
        throw new Error("rolled back on purpose");
      }).catch((error: unknown) => { if (!(error instanceof Error) || error.message !== "rolled back on purpose") throw error; });
    });
    assert.deepEqual(rolledBack, { topics: [], moved: 0, toOther: 0 }, "A rolled back transaction is silent");

    // Several tables in one transaction: each topic once, the version once.
    await expect("one transaction over several tables", () => prisma.$transaction([
      prisma.dealership.update({ where: { id: dealership.id }, data: { name: "Live dealer 3" } }),
      prisma.serviceCatalog.update({ where: { id: service.id }, data: { name: "Live service 3" } }),
      prisma.dealership.update({ where: { id: dealership.id }, data: { name: "Live dealer 4" } }),
    ]), ["branches", "reason_codes"]);

    // Many transactions writing one client at once all finish, none deadlocked, and each moves the version once.
    const before = BigInt(await liveVersion(one));
    await Promise.all(Array.from({ length: 20 }, (_, index) => prisma.$transaction(async tx => {
      await tx.dealership.update({ where: { id: dealership.id }, data: { name: `Concurrent ${index}` } });
      await tx.serviceCatalog.update({ where: { id: service.id }, data: { name: `Concurrent ${index}` } });
    })));
    assert.equal(BigInt(await liveVersion(one)) - before, 20n, "Twenty concurrent transactions move the version twenty times");

    assert.equal(await liveVersion(other), otherBefore, "Another client's version never moved");
    console.log("Live triggers: topics, versions, isolation, rollback, heartbeat and concurrency hold");
  } finally {
    await listener.end();
    // Children first: most foreign keys here restrict deletes.
    for (const step of [
      () => prisma.timeOffReport.deleteMany({ where: { request: { technician: { clientId: one } } } }),
      () => prisma.timeOffInterval.deleteMany({ where: { request: { technician: { clientId: one } } } }),
      () => prisma.timeOffRequest.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianShiftOverride.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianAvailabilityDay.deleteMany({ where: { version: { technician: { clientId: one } } } }),
      () => prisma.technicianAvailabilityVersion.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianDepotAssignment.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianQualification.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianPhoto.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technicianDayChange.deleteMany({ where: { technician: { clientId: one } } }),
      () => prisma.technician.deleteMany({ where: { clientId: one } }),
      () => prisma.portalFeedback.deleteMany({ where: { clientId: one } }),
      () => prisma.recurringSeries.deleteMany({ where: { clientId: one } }),
      () => prisma.recurringTemplate.deleteMany({ where: { clientId: one } }),
      () => prisma.job.deleteMany({ where: { customer: { clientId: one } } }),
      () => prisma.address.deleteMany({ where: { customer: { clientId: one } } }),
      () => prisma.customer.deleteMany({ where: { clientId: one } }),
      () => prisma.resultCode.deleteMany({ where: { clientId: one } }),
      () => prisma.account.deleteMany({ where: { clientId: one } }),
      () => prisma.depotEndpointPolicy.deleteMany({ where: { depot: { dealership: { clientId: one } } } }),
      () => prisma.depot.deleteMany({ where: { dealership: { clientId: one } } }),
      () => prisma.dealership.deleteMany({ where: { clientId: one } }),
      () => prisma.serviceCatalog.deleteMany({ where: { clientId: one } }),
      () => prisma.clientLunchRule.deleteMany({ where: { clientId: one } }),
      () => prisma.clientSolverSettings.deleteMany({ where: { clientId: one } }),
      () => prisma.clientOvernightTime.deleteMany({ where: { clientId: one } }),
      // A run left by a failure part-way; its days go with it.
      () => prisma.portalOvernightRun.deleteMany({ where: { clientId: { in: [one, other] } } }),
      () => prisma.client.deleteMany({ where: { id: { in: [one, other] } } }),
      () => prisma.metro.delete({ where: { id: metro.id } }),
    ]) await step();
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
