// Fills the default client (Omaha) with fictional customers for the Customers section: accounts numbered DEMO-1001
// onward, the visits they had and what was done on them, their recurring work orders with the templates of these and what
// customers were told about them, the reason codes and categories of these, their tasks and activity log, and their billing, deliveries, services, transactions and equipment. Run by hand only; no other client ever gets any.
//   npx tsx scripts/seed-demo-customers.ts --client default
//   npx tsx scripts/seed-demo-customers.ts --client default --remove
// A second run adds only what is missing, so it changes nothing. --remove deletes the demo's own rows; a demo customer
// someone has added a work order, recurring series, delivery, task or activity to is kept and listed.
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { requireClientTimeZone } from "../lib/clientTimeZone";
import { todayInTz } from "../lib/date";
import { localMinute } from "../lib/zonedTime";
import { PORTAL_SOURCE } from "../lib/deliveryCore";
import { DEMO_ID_PREFIX, DEMO_STAFF, planDemoCustomers } from "../lib/demoCustomersCore";
import { DEMO_CATEGORIES, DEMO_CATEGORY_PREFIX, DEMO_CODE_PREFIX, unsorted } from "../lib/demoCodesCore";
import { DEMO_RESULT_CODES, DEMO_RESULT_PREFIX, demoWorkOrderType, planDemoReviews } from "../lib/demoReviewsCore";
import { DEMO_TEMPLATE_PREFIX, planDemoRecurring } from "../lib/demoRecurringCore";
import { planDemoOutreach } from "../lib/demoOutreachCore";
import { contactOf, DEMO_SOURCE, shapeCustomer } from "../lib/accountLookup";
import { dayOf } from "../lib/customerDataCore";
import { companyName } from "../lib/outreach";
import { fillMessage, messageValues, reachOf, STANDARD_MESSAGE } from "../lib/outreachCore";
import { ownFields } from "../lib/recurringPlanCore";
import { moveCodesIn, VisitsNeedQualifying } from "../lib/reasonCodeActions";
import { catalogCodes, closeQualifications, heldQualifications, lockQualifications } from "../lib/reasonCodeQualifications";
import { customerSeriesOf, SERIES_INCLUDE } from "../lib/recurringSeries";
import { minuteOfDay } from "../lib/workOrdersDayCore";
import { required } from "../lib/contracts";
import { storeCustomerData } from "../lib/customerDataStore";
import { IMPORT_KINDS, type CustomerKind } from "../lib/customerImportCore";
import { planDemoCustomerData, type DemoData } from "../lib/demoCustomerDataCore";
import { prisma as shared } from "../lib/prisma";

const prisma = createPrismaClient();
const utcDay = (date: string) => new Date(`${date}T00:00:00.000Z`);
const TIMEOUT = { timeout: 60_000 };

/** One kind of the demo's customer data, through the same store an import uses. */
async function store<K extends CustomerKind>(clientId: string, kind: K, rows: DemoData[K]) {
  const { stored, problems } = await storeCustomerData(prisma, { clientId, source: DEMO_SOURCE, importedAt: new Date() }, kind, rows.map((row, index) => ({ line: index + 1, row })));
  if (problems.length > 0) throw new Error(`The demo's ${kind} do not fit its customers: ${problems.map(problem => problem.message).join("; ")}`);
  return stored;
}

/**
 * The demo's reason codes and their categories. The client's own codes are sorted with them only while nobody has
 * sorted them; otherwise its categories stay as they are, and only the demo's new codes are put in theirs.
 */
async function sortCodes(clientId: string) {
  const added = await prisma.$transaction(async tx => {
    await lockQualifications(tx, clientId);
    const [before, categories, held] = await Promise.all([catalogCodes(tx, clientId), tx.reasonCodeCategory.findMany({ where: { clientId }, orderBy: { sortOrder: "asc" } }), heldQualifications(tx, clientId)]);
    const fresh = unsorted(before.map(({ code, name, categoryId }) => ({ code, name, category: categories.find(item => item.id === categoryId)?.name ?? null })), categories.map(item => item.name));
    // Everyone who does any of the client's work does the demo's too.
    const technicians = [...new Set(held.map(row => row.technicianId))];
    let count = 0;
    for (const { id: demoId, name, color, own, codes } of DEMO_CATEGORIES) {
      const missing = codes.filter(item => !before.some(row => row.code === item.code)), sorted = fresh ? own.filter(code => before.some(row => row.code === code)) : [];
      if (missing.length + sorted.length === 0) continue;
      const last = await tx.reasonCodeCategory.aggregate({ where: { clientId }, _max: { sortOrder: true } });
      const existing = categories.find(item => item.name.toLowerCase() === name.toLowerCase())?.id;
      const id = existing ?? (await tx.reasonCodeCategory.create({ data: { id: demoId, clientId, name, color, sortOrder: (last._max.sortOrder ?? -1) + 1 } })).id;
      try { if (sorted.length > 0) await moveCodesIn(tx, clientId, sorted, id, []); }
      catch (error) {
        if (!(error instanceof VisitsNeedQualifying)) throw error;
        await moveCodesIn(tx, clientId, sorted, id, error.visits.map(visit => visit.technicianId));
      }
      for (const [index, item] of missing.entries()) {
        const made = await tx.serviceCatalog.create({ data: { ...item, id: `${DEMO_CODE_PREFIX}${item.code}`, clientId, categoryId: id, sortOrder: 100 + count + index } });
        if (existing === undefined && sorted.length === 0) await tx.technicianQualification.createMany({ data: technicians.map(technicianId => ({ technicianId, serviceId: made.id })) });
      }
      count += missing.length;
    }
    await closeQualifications(tx, clientId);
    // The categories the first characters gave are empty now.
    if (fresh) await tx.reasonCodeCategory.deleteMany({ where: { id: { in: categories.map(item => item.id) }, codes: { none: {} } } });
    return count;
  }, TIMEOUT);
  console.log(added === 0 ? "Its reason codes were already there." : `Added ${added} reason codes.`);
}

/** What was done on the demo's finished visits, for those that do not say yet, and a type for those without one. */
async function review(clientId: string, zone: string) {
  const mine = { id: { startsWith: DEMO_ID_PREFIX }, customer: { clientId, account: { source: DEMO_SOURCE } } };
  const untyped = await prisma.job.findMany({ where: { ...mine, workOrderType: null }, select: { id: true } });
  const jobs = await prisma.job.findMany({ where: { ...mine, status: "COMPLETED", review: null }, orderBy: { orderNumber: "asc" }, select: { id: true, durationMin: true, appointment: { select: { plannedStart: true, plannedEnd: true } },
    customer: { select: { account: { select: { equipment: { where: { source: DEMO_SOURCE }, orderBy: { externalId: "asc" }, take: 1, select: { id: true, description: true } } } } } } } });
  const products = await prisma.product.findMany({ where: { clientId, source: DEMO_SOURCE, active: true, unitPrice: { not: null } }, orderBy: { externalId: "asc" } });
  const visits = jobs.map(job => ({ ...job, visit: required(job.appointment, `${job.id} visit`) }));
  const plan = planDemoReviews(visits.map(({ id, durationMin, visit, customer }) => ({ jobId: id, startMin: minuteOfDay(visit.plannedStart.toISOString(), zone), durationMin, equipment: customer.account?.equipment[0] ?? null })),
    products.map(product => ({ id: product.id, name: product.name, unitPrice: required(product.unitPrice, `${product.id} price`).toFixed(4), taxable: product.taxable !== false })));
  await prisma.$transaction(async tx => {
    // A code of the same name that someone made is used as it is.
    if (plan.length > 0) await tx.resultCode.createMany({ data: DEMO_RESULT_CODES.map(({ code, name }) => ({ id: `${DEMO_RESULT_PREFIX}${code}`, clientId, code, name })), skipDuplicates: true });
    const codes = await tx.resultCode.findMany({ where: { clientId, code: { in: DEMO_RESULT_CODES.map(item => item.code) } }, select: { id: true, code: true } });
    for (const { id } of untyped) await tx.job.update({ where: { id }, data: { workOrderType: demoWorkOrderType(id) } });
    await tx.workOrderReview.createMany({ data: plan.map(({ jobId, startMin, endMin, notes, finalizedBy }) => {
      const finalizedAt = new Date(required(visits.find(item => item.id === jobId), jobId).visit.plannedEnd.getTime() + 7_200_000);
      return { jobId, startMin, endMin, notes, finalizedBy, finalizedAt, updatedAt: finalizedAt };
    }) });
    await tx.workOrderResult.createMany({ data: plan.flatMap(({ jobId, resultCodes }) => resultCodes.map((code, index) => ({ jobId, position: index + 1, resultCodeId: required(codes.find(item => item.code === code)?.id, `Result code ${code}`) }))) });
    await tx.workOrderEquipment.createMany({ data: plan.flatMap(({ jobId, equipment }) => equipment === null ? [] : [{ jobId, position: 1, ...equipment }]) });
    await tx.workOrderCharge.createMany({ data: plan.flatMap(({ jobId, charge }) => charge === null ? [] : [{ jobId, position: 1, ...charge }]) });
  }, TIMEOUT);
  console.log(plan.length === 0 ? "What was done on their visits was already there." : `Added what was done on ${plan.length} finished visits.`);
}

/** The recurring templates, and a recurring work order for the demo customers that never had one. */
async function repeat(clientId: string, today: string) {
  const services = await prisma.serviceCatalog.findMany({ where: { clientId, active: true }, select: { id: true, code: true } });
  const technicians = await prisma.technician.findMany({ where: { clientId, active: true }, orderBy: { id: "asc" }, select: { id: true } });
  const accounts = await prisma.account.findMany({ where: { clientId, source: DEMO_SOURCE }, orderBy: { accountNumber: "asc" }, select: { id: true, recurringSeries: { select: { id: true } } } });
  const plan = planDemoRecurring({ accounts, codes: new Set(services.map(service => service.code)), technicians: technicians.map(technician => technician.id), today });
  const serviceOf = (code: string | undefined) => required(services.find(service => service.code === code)?.id, `Reason code ${code ?? ""}`);
  const extra = (codes: readonly string[]) => codes.slice(1).map((code, index) => ({ position: index + 2, reasonCodeId: serviceOf(code) }));
  // Matched by name: a template of the same name that someone made is used as it is.
  const known = await prisma.recurringTemplate.findMany({ where: { clientId }, select: { id: true, name: true } });
  const templates = plan.templates.filter(item => !known.some(row => row.id === item.id || row.name.toLowerCase() === item.name.toLowerCase()));
  const series = plan.series.filter(item => accounts.some(account => account.id === item.accountId && account.recurringSeries.length === 0));
  await prisma.$transaction(async tx => {
    for (const { reasonCodes, ...item } of templates) await tx.recurringTemplate.create({ data: { ...item, clientId, serviceId: serviceOf(reasonCodes[0]), source: DEMO_SOURCE, reasonCodes: { create: extra(reasonCodes) } } });
    const made = await tx.recurringTemplate.findMany({ where: { clientId, id: { startsWith: DEMO_TEMPLATE_PREFIX } }, select: { id: true } });
    for (const { template, ownDurationMin, startDate, endAfterVisits, ...item } of series) {
      const { id: templateId, name: _name, reasonCodes, ...details } = template, durationMin = ownDurationMin ?? details.durationMin, linked = made.some(row => row.id === templateId);
      await tx.recurringSeries.create({ data: { ...item, ...details, durationMin, clientId, templateId: linked ? templateId : null, ownFields: linked ? ownFields(template, { ...template, durationMin }) : [], serviceId: serviceOf(reasonCodes[0]),
        startDate: utcDay(startDate), endAfterVisits, visitsDone: endAfterVisits === null ? null : 0, reasonCodes: { create: extra(reasonCodes) } } });
    }
  }, TIMEOUT);
  console.log(templates.length + series.length === 0 ? "Their recurring work orders were already there." : `Added ${templates.length} recurring templates and ${series.length} recurring work orders.`);
}

/** What the demo's recurring customers were told, for those whose due visits nothing has happened for yet. Nothing is sent. */
async function tell(clientId: string, zone: string, today: string) {
  const rows = await prisma.recurringSeries.findMany({ where: { clientId, active: true, id: { startsWith: DEMO_ID_PREFIX }, account: { source: DEMO_SOURCE } }, orderBy: { account: { accountNumber: "asc" } }, include: { ...SERIES_INCLUDE, outreachCycles: { select: { id: true } }, account: { include: { profile: true,
    customer: { select: { jobs: { where: { id: { startsWith: DEMO_ID_PREFIX }, status: { in: ["SCHEDULED", "COMPLETED"] }, outreachCycles: { none: {} } }, select: { id: true, orderNumber: true, status: true, appointment: { select: { serviceDate: true } } } } } } } } } });
  // Planned for all of them together, once: one told something before has cycles, and keeps what it has.
  if (rows.some(row => row.outreachCycles.length > 0)) { console.log("Their outreach was already there."); return; }
  const facts = rows.flatMap(row => {
    const series = customerSeriesOf(row), customer = shapeCustomer(row.account), { textOptOut, emailOptOut } = customer.profile, { text, email } = reachOf({ ...contactOf(customer), textOptOut, emailOptOut });
    return series.running ? [{ row, customer, id: row.id, dueDate: series.dueDate, text, email, visits: (row.account.customer?.jobs ?? []).flatMap(job => job.appointment === null ? [] : [{ jobId: job.id, orderNumber: job.orderNumber, date: dayOf(job.appointment.serviceDate), status: job.status === "COMPLETED" ? "COMPLETED" as const : "SCHEDULED" as const }])
      .filter(visit => visit.date < today).sort((a, b) => b.date.localeCompare(a.date)) }] : [];
  });
  const plan = planDemoOutreach(facts, today), company = await companyName(clientId), at = (date: string, minute: number) => localMinute(date, minute, false, zone);
  await prisma.$transaction(async tx => {
    for (const { seriesId, dueDate, jobId, reminders, closed, messages, events } of plan) {
      const { row, customer } = required(facts.find(item => item.id === seriesId), seriesId), id = `${seriesId}-${dueDate}`, values = messageValues(company, { customer: customer.name ?? "there", service: row.service.name, dueDate, address: customer.line1 });
      await tx.outreachCycle.create({ data: { id, seriesId, dueDate: utcDay(dueDate), jobId, remindEveryDays: reminders?.everyDays ?? null, remindMost: reminders?.most ?? null,
        ...(closed === null ? {} : { outcome: closed.outcome, reason: closed.reason, note: closed.note, closedBy: DEMO_STAFF, closedAt: at(closed.on, 960) }),
        messages: { create: messages.map(({ number, channel, recipient, status, problem, on }) => ({ id: `${id}-${number}-${channel.toLowerCase()}`, number, channel, recipient, status, problem, createdBy: DEMO_STAFF, subject: channel === "TEXT" ? null : fillMessage(STANDARD_MESSAGE.emailSubject, values),
          body: fillMessage(channel === "TEXT" ? STANDARD_MESSAGE.textBody : STANDARD_MESSAGE.emailBody, values), sentAt: status === "NOT_SENT" || status === "SCHEDULED" ? null : at(on, 540), scheduledFor: status === "SCHEDULED" ? at(on, 540) : null, createdAt: status === "SCHEDULED" ? at(today, 0) : at(on, 540) })) },
        events: { create: events.map(({ on, ...event }, index) => ({ id: `${id}-event-${index + 1}`, ...event, createdBy: DEMO_STAFF, createdAt: at(on, 600 + index) })) } } });
      if (closed?.outcome === "ENDED") await tx.recurringSeries.update({ where: { id: seriesId }, data: { active: false } });
    }
  }, TIMEOUT);
  console.log(`Added what happened for ${plan.length} due visits.`);
}

async function seed(clientId: string) {
  const zone = await requireClientTimeZone(clientId, prisma);
  const today = todayInTz(zone);
  await sortCodes(clientId);
  const services = await prisma.serviceCatalog.findMany({ where: { clientId, active: true }, orderBy: { code: "asc" } });
  const technicians = await prisma.technician.findMany({ where: { clientId, active: true }, orderBy: { id: "asc" }, select: { id: true } });
  const taken = await prisma.appointment.findMany({ where: { technician: { clientId }, serviceDate: { lt: utcDay(today) } }, select: { technicianId: true, serviceDate: true } });
  const plan = planDemoCustomers({ today, technicians: technicians.map(technician => technician.id), codes: services.map(service => ({ code: service.code, minutes: service.estDurationMin })),
    busy: new Set(taken.map(item => `${item.technicianId}|${item.serviceDate.toISOString().slice(0, 10)}`)) });
  const known = await prisma.account.findMany({ where: { clientId, accountNumber: { in: plan.map(customer => customer.accountNumber) } } });
  const foreign = known.filter(account => account.source !== DEMO_SOURCE);
  if (foreign.length > 0) throw new Error(`These account numbers are taken by accounts that are not demo data: ${foreign.map(account => account.accountNumber).join(", ")}`);
  const missing = plan.filter(customer => !known.some(account => account.accountNumber === customer.accountNumber));
  const booked = missing.filter(customer => customer.visits.length > 0);
  const serviceOf = (code: string) => required(services.find(service => service.code === code)?.id, `Reason code ${code}`);
  // Taken in from the oldest, so the work order numbers run with the days they were asked for.
  const visits = booked.flatMap(customer => customer.visits.map(visit => ({ customer, visit }))).sort((a, b) => a.visit.requestedOn.localeCompare(b.visit.requestedOn));
  const at = (date: string, minute: number) => localMinute(date, minute, false, zone);

  await prisma.$transaction(async tx => {
    await tx.account.createMany({ data: missing.map(({ id, accountNumber, name, phone, email, line1, city, state, postalCode, location }) => ({ id, clientId, accountNumber, name, phone, email,
      line1, city, state, postalCode, lat: location?.lat ?? null, lng: location?.lng ?? null, source: DEMO_SOURCE, importedAt: new Date() })) });
    await tx.accountProfile.createMany({ data: missing.filter(customer => customer.remark !== null || customer.textOptOut).map(({ id, remark, textOptOut }) => ({ accountId: id, remark, textOptOut })) });
    await tx.customer.createMany({ data: booked.map(({ id, firstName, lastName, phone, email }) => ({ id: `${id}-customer`, clientId, accountId: id, firstName, lastName,
      phone: required(phone, `${id} phone`), email: required(email, `${id} email`) })) });
    await tx.address.createMany({ data: booked.map(({ id, line1, city, state, postalCode, location }) => ({ id: `${id}-address`, customerId: `${id}-customer`, line1, city, state, postalCode,
      ...required(location, `${id} location`), geocodePrecision: "WATERFLEX_ACCOUNT", geocodedAt: new Date() })) });
    await tx.job.createMany({ data: visits.map(({ customer, visit }) => ({ id: visit.id, customerId: `${customer.id}-customer`, addressId: `${customer.id}-address`, serviceId: serviceOf(visit.code),
      durationMin: visit.durationMin, allottedMin: visit.durationMin, suggestedDurationMin: visit.durationMin, status: visit.status, callFirst: visit.callFirst, createdAt: at(visit.requestedOn, 600) })) });
    await tx.appointment.createMany({ data: visits.map(({ visit }) => ({ id: `${visit.id}-visit`, jobId: visit.id, technicianId: visit.technicianId, serviceDate: utcDay(visit.date),
      windowStart: at(visit.date, visit.windowStartMin), windowEnd: at(visit.date, visit.windowEndMin), plannedStart: at(visit.date, visit.startMin),
      plannedEnd: at(visit.date, visit.startMin + visit.durationMin), sequence: visit.sequence, createdAt: at(visit.requestedOn, 605),
      ...(visit.status === "CANCELLED" ? { cancelledAt: at(visit.requestedOn, 900), cancellationReason: "The customer asked to cancel." } : {}) })) });
    await tx.accountActivity.createMany({ data: missing.flatMap(customer => customer.activities.map(({ id, type, date, minute, callerName, description }) => ({ id, accountId: customer.id, type,
      occurredAt: at(date, minute), callerName, description, createdBy: DEMO_STAFF }))) });
    await tx.accountTask.createMany({ data: missing.flatMap(customer => customer.tasks.map(({ id, type, dueDate, subject, description, assignee, repeatMonths }) => ({ id, accountId: customer.id, type,
      dueDate: utcDay(dueDate), subject, description, assignee, repeatUnit: repeatMonths === null ? null : "MONTH" as const, repeatCount: repeatMonths, createdBy: DEMO_STAFF }))) });
  }, TIMEOUT);
  console.log(`Added ${missing.length} demo customers with ${visits.length} past work orders to ${clientId}; ${known.length} were already there.`);
  // A kind from a real import is left as it is, and so is the demo's own, unless customers were just added who lack it:
  // a customer that was kept by --remove keeps the record of the demo's import too.
  const imports = await prisma.customerDataImport.findMany({ where: { clientId }, select: { kind: true, source: true } });
  const present = new Set(imports.filter(row => missing.length === 0 || row.source !== DEMO_SOURCE).map(row => row.kind));
  const data = planDemoCustomerData(plan.map(customer => customer.accountNumber), today);
  const added: string[] = [];
  for (const kind of IMPORT_KINDS) if (!present.has(kind)) added.push(`${await store(clientId, kind, data[kind])} ${kind}`);
  console.log(added.length === 0 ? "Their customer data was already there." : `Added ${added.join(", ")}.`);
  await review(clientId, zone);
  await repeat(clientId, today);
  await tell(clientId, zone, today);
}

async function remove(clientId: string) {
  const accounts = await prisma.account.findMany({ where: { clientId, source: DEMO_SOURCE }, orderBy: { accountNumber: "asc" },
    include: { recurringSeries: { select: { id: true } }, tasks: { select: { id: true } }, activities: { select: { id: true } }, deliveries: { where: { source: PORTAL_SOURCE }, select: { id: true } }, customer: { select: { id: true, jobs: { select: { id: true } } } } } });
  const added = (rows: readonly { id: string }[]) => rows.filter(row => !row.id.startsWith(DEMO_ID_PREFIX)).length;
  const kept = accounts.flatMap(account => {
    const found = ([["work orders", added(account.customer?.jobs ?? [])], ["recurring series", added(account.recurringSeries)], ["tasks", added(account.tasks)],
      ["activities", added(account.activities)], ["deliveries", account.deliveries.length]] as const).filter(([, count]) => count > 0);
    return found.length === 0 ? [] : [{ id: account.id, text: `${account.accountNumber}: ${found.map(([what, count]) => `${count} ${what}`).join(", ")}` }];
  });
  const gone = accounts.filter(account => !kept.some(item => item.id === account.id));
  const accountIds = gone.map(account => account.id), customerIds = gone.flatMap(account => account.customer === null ? [] : [account.customer.id]);
  await prisma.$transaction(async tx => {
    await tx.appointment.deleteMany({ where: { job: { customerId: { in: customerIds } } } });
    await tx.job.deleteMany({ where: { customerId: { in: customerIds } } });
    await tx.address.deleteMany({ where: { customerId: { in: customerIds } } });
    await tx.customer.deleteMany({ where: { id: { in: customerIds } } });
    // A recurring work order takes its reservations with it, and a demo template goes once none is left that uses it.
    await tx.recurringSeries.deleteMany({ where: { accountId: { in: accountIds } } });
    await tx.recurringTemplate.deleteMany({ where: { clientId, source: DEMO_SOURCE, series: { none: {} } } });
    await tx.account.deleteMany({ where: { id: { in: accountIds } } });
    // A job takes its review with it; a demo result code goes once no work order has it.
    await tx.resultCode.deleteMany({ where: { clientId, id: { startsWith: DEMO_RESULT_PREFIX }, results: { none: {} } } });
    // A demo reason code goes once nothing names it, and a demo category once no code is in it.
    const idle = await tx.serviceCatalog.findMany({ where: { clientId, id: { startsWith: DEMO_CODE_PREFIX }, jobs: { none: {} }, jobReasonCodes: { none: {} }, recurringSeries: { none: {} }, recurringReasonCodes: { none: {} },
      recurringTemplates: { none: {} }, recurringTemplateCodes: { none: {} }, messageTemplate: null }, select: { id: true } });
    await tx.technicianQualification.deleteMany({ where: { serviceId: { in: idle.map(item => item.id) } } });
    await tx.serviceCatalog.deleteMany({ where: { id: { in: idle.map(item => item.id) } } });
    await tx.reasonCodeCategory.deleteMany({ where: { clientId, id: { startsWith: DEMO_CATEGORY_PREFIX }, codes: { none: {} } } });
    // An account takes its customer data with it. What is the client's goes only with the last demo customer.
    if (kept.length === 0) {
      await tx.product.deleteMany({ where: { clientId, source: DEMO_SOURCE } });
      await tx.customerDataImport.deleteMany({ where: { clientId, source: DEMO_SOURCE } });
    }
  }, TIMEOUT);
  console.log(`Removed ${gone.length} demo customers from ${clientId}.`);
  if (kept.length > 0) console.log(`Kept ${kept.length}, as these were added to them by hand:\n${kept.map(item => `  ${item.text}`).join("\n")}`);
}

async function main() {
  const args = process.argv.slice(2);
  const clientId = args[args.indexOf("--client") + 1];
  if (!args.includes("--client") || clientId === undefined || clientId.startsWith("--")) throw new Error("Usage: --client default [--remove]");
  if (clientId !== DEFAULT_CLIENT_ID) throw new Error(`Demo customers are only for the client "${DEFAULT_CLIENT_ID}". ${clientId} was not changed.`);
  await (args.includes("--remove") ? remove(clientId) : seed(clientId));
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await shared.$disconnect(); });
