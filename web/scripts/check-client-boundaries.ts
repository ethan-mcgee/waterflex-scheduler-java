// The portal's client boundaries are enforced by its database, not only by its routes: a row's clientId never changes,
// and a technician, depot or dealership never joins another client's rows, even when two clients share a metro.
// Every fixture row is rolled back.
//   DATABASE_URL=<portal test database> npx tsx scripts/check-client-boundaries.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "../lib/portalDatabase";

const prisma = createPrismaClient();
class RolledBack extends Error {}

/** Numbers the `?` placeholders as Postgres expects. */
function numbered(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

async function main() {
  try {
    await prisma.$transaction(async tx => {
      const run = (sql: string, ...args: (string | null)[]) => tx.$executeRawUnsafe(numbered(sql), ...args);
      /** Runs a statement that must fail with the named rule, inside a savepoint so the fixture transaction survives. */
      async function rejects(rule: string, sql: string, ...args: (string | null)[]) {
        await tx.$executeRawUnsafe("SAVEPOINT client_rule");
        const error = await run(sql, ...args).then(() => null, (failure: unknown) => failure);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT client_rule");
        assert.ok(error !== null, `Expected "${rule}" for: ${sql}`);
        const message = error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Error ? error.message : String(error);
        assert.ok(message.includes(rule), message);
      }

      const prefix = `clients-check-${randomUUID()}`;
      const acme = `${prefix}-acme`, brook = `${prefix}-brook`;
      for (const client of [acme, brook]) {
        await run("INSERT INTO client (id,name) VALUES (?,?)", client, client);
        await run("INSERT INTO dealership (id,\"clientId\",name,\"updatedAt\") VALUES (?,?,?,CURRENT_TIMESTAMP)", client, client, client);
        await run("INSERT INTO metro (id,name,timezone) VALUES (?,?,'America/Chicago')", client, client);
        await run("INSERT INTO depot (id,\"metroId\",\"dealershipId\",name,lat,lng) VALUES (?,?,?,?,41.25,-95.93)", client, client, client, client);
        await run("INSERT INTO technician (id,\"clientId\",name,color,\"homeLat\",\"homeLng\",\"shiftStartMin\",\"shiftEndMin\",\"updatedAt\") VALUES (?,?,?,'#000000',41.25,-95.93,480,1020,CURRENT_TIMESTAMP)", client, client, client);
        await run("INSERT INTO customer (id,\"clientId\",\"firstName\",\"lastName\",email,phone) VALUES (?,?,'Client','Fixture','client@example.invalid','0000000000')", client, client);
      }
      await run("INSERT INTO technician_depot_assignment (\"technicianId\",\"depotId\",\"effectiveDate\") VALUES (?,?,'1900-01-01')", acme, acme);

      await rejects("clientId cannot change", "UPDATE dealership SET \"clientId\"=? WHERE id=?", brook, acme);
      await rejects("clientId cannot change", "UPDATE technician SET \"clientId\"=? WHERE id=?", brook, acme);
      await rejects("clientId cannot change", "UPDATE customer SET \"clientId\"=? WHERE id=?", brook, acme);
      await rejects("depot of its own client", "INSERT INTO technician_depot_assignment (\"technicianId\",\"depotId\",\"effectiveDate\") VALUES (?,?,'2000-01-01')", acme, brook);
      await rejects("depot of its own client", "UPDATE technician_depot_assignment SET \"depotId\"=? WHERE \"technicianId\"=?", brook, acme);
      await rejects("another client's dealership", "UPDATE depot SET \"dealershipId\"=? WHERE id=?", brook, acme);
      // Two clients may serve the same metro, each with its own depots and technicians.
      await run("INSERT INTO depot (id,\"metroId\",\"dealershipId\",name,lat,lng) VALUES (?,?,?,?,41.25,-95.93)", `${brook}-second`, acme, brook, brook);
      assert.equal(await run("UPDATE depot SET \"metroId\"=? WHERE id=?", acme, brook), 1);
      await rejects("depot of its own client", "INSERT INTO technician_depot_assignment (\"technicianId\",\"depotId\",\"effectiveDate\") VALUES (?,?,'2001-01-01')", acme, `${brook}-second`);
      await rejects("another client's dealership", "UPDATE depot SET \"dealershipId\"=? WHERE id=?", acme, `${brook}-second`);

      // The same client may add depots to its own metro, and an unchanged clientId is not a change.
      await run("INSERT INTO depot (id,\"metroId\",\"dealershipId\",name,lat,lng) VALUES (?,?,?,?,41.26,-95.94)", `${acme}-second`, acme, acme, acme);
      await run("INSERT INTO technician_depot_assignment (\"technicianId\",\"depotId\",\"effectiveDate\") VALUES (?,?,'2000-01-01')", acme, `${acme}-second`);
      assert.equal(await run("UPDATE technician SET \"clientId\"=?, name='Renamed' WHERE id=?", acme, acme), 1);

      // Reason codes are each client's own. Two clients may use the same code string, each as its own row, but one client
      // never has the same code twice, a code never changes client, and no row names another client's code.
      for (const client of [acme, brook]) {
        await run("INSERT INTO service_catalog (id,\"clientId\",code,name,\"estDurationMin\",\"updatedAt\") VALUES (?,?,'SHARED',?,60,CURRENT_TIMESTAMP)", client, client, client);
        await run("INSERT INTO address (id,\"customerId\",line1,city,state,\"postalCode\") VALUES (?,?,'1 Main St','Omaha','NE','68102')", client, client);
        await run("INSERT INTO account (id,\"clientId\",\"accountNumber\",line1,city,state,\"postalCode\",source,\"importedAt\") VALUES (?,?,'1','1 Main St','Omaha','NE','68102','WATERFLEX_IMPORT',CURRENT_TIMESTAMP)", client, client);
      }
      await rejects("service_catalog_clientId_code_key", "INSERT INTO service_catalog (id,\"clientId\",code,name,\"estDurationMin\",\"updatedAt\") VALUES (?,?,'SHARED','Again',60,CURRENT_TIMESTAMP)", `${acme}-again`, acme);
      await rejects("clientId cannot change", "UPDATE service_catalog SET \"clientId\"=? WHERE id=?", brook, acme);
      // A category belongs to one client, its name is that client's alone, and it is not deleted from under its codes.
      const category = "INSERT INTO reason_code_category (id,\"clientId\",name,color,\"sortOrder\",\"updatedAt\") VALUES (?,?,?,?,0,CURRENT_TIMESTAMP)";
      for (const client of [acme, brook]) await run(category, client, client, "Filters", "teal");
      await rejects("reason_code_category_client_name", category, `${acme}-again`, acme, "filters", "blue");
      await rejects("reason_code_category_color", category, `${acme}-odd`, acme, "Odd", "#123456");
      await rejects("service_catalog_clientId_categoryId_fkey", "UPDATE service_catalog SET \"categoryId\"=? WHERE id=?", brook, acme);
      assert.equal(await run("UPDATE service_catalog SET \"categoryId\"=? WHERE id=?", acme, acme), 1);
      await rejects("service_catalog_clientId_categoryId_fkey", "DELETE FROM reason_code_category WHERE id=?", acme);
      await rejects("qualified for a reason code of its own client", "INSERT INTO technician_qualification (\"technicianId\",\"serviceId\") VALUES (?,?)", acme, brook);
      await run("INSERT INTO technician_qualification (\"technicianId\",\"serviceId\") VALUES (?,?)", acme, acme);
      await rejects("qualified for a reason code of its own client", "UPDATE technician_qualification SET \"serviceId\"=? WHERE \"technicianId\"=?", brook, acme);
      const job = "INSERT INTO job (id,\"customerId\",\"addressId\",\"serviceId\",\"durationMin\",\"updatedAt\") VALUES (?,?,?,?,60,CURRENT_TIMESTAMP)";
      await rejects("use a reason code of its own client", job, `${acme}-job-crossed`, acme, acme, brook);
      await run(job, acme, acme, acme, acme);
      await rejects("use a reason code of its own client", "UPDATE job SET \"serviceId\"=? WHERE id=?", brook, acme);
      await run("INSERT INTO service_catalog (id,\"clientId\",code,name,\"estDurationMin\",\"updatedAt\") VALUES (?,?,'SECOND',?,30,CURRENT_TIMESTAMP)", `${brook}-second-code`, brook, brook);
      await rejects("use a reason code of its own client", "INSERT INTO job_reason_code (\"jobId\",position,\"reasonCodeId\") VALUES (?,2,?)", acme, `${brook}-second-code`);
      const series = "INSERT INTO recurring_series (id,\"clientId\",\"accountId\",\"serviceId\",\"intervalUnit\",\"intervalCount\",\"startDate\") VALUES (?,?,?,?,'MONTH',3,'2026-01-05')";
      await rejects("recurring series can only use a reason code of its own client", series, `${acme}-series-crossed`, acme, acme, brook);
      await run(series, acme, acme, acme, acme);
      await rejects("recurring series can only use a reason code of its own client", "INSERT INTO recurring_reason_code (\"seriesId\",position,\"reasonCodeId\") VALUES (?,2,?)", acme, `${brook}-second-code`);

      // A template and the series made from it stay within one client, and a series has at most one end, which counts its visits.
      const template = "INSERT INTO recurring_template (id,\"clientId\",name,\"serviceId\",\"workOrderType\",\"callFirst\",\"showBalance\",\"intervalUnit\",\"intervalCount\",source) VALUES (?,?,?,?,'Service',false,false,'MONTH',?::int,'PORTAL')";
      await rejects("recurring template can only use a reason code of its own client", template, `${acme}-template-crossed`, acme, "Crossed", brook, "6");
      await rejects("recurring_template_interval", template, `${acme}-template-long`, acme, "Long", acme, "25");
      for (const client of [acme, brook]) await run(template, client, client, "Filters", client, "6");
      await rejects("recurring_template_clientId_name_key", template, `${acme}-template-again`, acme, "Filters", acme, "3");
      await rejects("clientId cannot change", "UPDATE recurring_template SET \"clientId\"=? WHERE id=?", brook, acme);
      await rejects("recurring template can only use a reason code of its own client", "INSERT INTO recurring_template_code (\"templateId\",position,\"reasonCodeId\") VALUES (?,2,?)", acme, `${brook}-second-code`);
      await rejects("only use a template of its own client", "UPDATE recurring_series SET \"templateId\"=? WHERE id=?", brook, acme);
      await rejects("only prefer a technician of its own client", "UPDATE recurring_series SET \"preferredTechnicianId\"=? WHERE id=?", brook, acme);
      await run("UPDATE recurring_series SET \"templateId\"=?,\"preferredTechnicianId\"=? WHERE id=?", acme, acme, acme);
      await rejects("recurring_series_templateId_fkey", "DELETE FROM recurring_template WHERE id=?", acme);
      await rejects("recurring_series_visits", "UPDATE recurring_series SET \"endAfterVisits\"=4 WHERE id=?", acme);
      await rejects("recurring_series_one_end", "UPDATE recurring_series SET \"endAfterVisits\"=4,\"visitsDone\"=0,\"endDate\"='2027-01-05' WHERE id=?", acme);
      await rejects("recurring_series_preferred_time", "UPDATE recurring_series SET \"preferredTime\"='NIGHT' WHERE id=?", acme);

      // Outreach belongs to a series, and so to its client; it holds only whole facts, and a notice that went nowhere says so.
      const cycle = "INSERT INTO outreach_cycle (id,\"seriesId\",\"dueDate\",\"jobId\") VALUES (?,?,'2026-04-05',?)";
      await run(cycle, acme, acme, acme);
      await rejects("outreach_cycle_seriesId_dueDate_key", cycle, `${acme}-cycle-again`, acme, null);
      await run(series, brook, brook, brook, brook);
      await rejects("only have a work order of its own client", cycle, `${brook}-cycle-crossed`, brook, acme);
      await rejects("outreach_cycle_outcome", "UPDATE outreach_cycle SET outcome='SKIPPED' WHERE id=?", acme);
      await rejects("outreach_cycle_reminders", "UPDATE outreach_cycle SET \"remindEveryDays\"=3 WHERE id=?", acme);
      const message = "INSERT INTO outreach_message (id,\"cycleId\",number,channel,recipient,subject,body,status,problem,\"sentAt\",\"createdBy\") VALUES (?,?,1,?,'to',?,'body',?,?,?::timestamptz,'Tester')";
      await rejects("outreach_message_channel", message, `${acme}-text`, acme, "TEXT", "A subject", "NOT_SENT", null, null);
      await rejects("outreach_message_sent", message, `${acme}-text`, acme, "TEXT", null, "NOT_SENT", null, "2026-01-06T00:00:00Z");
      await rejects("outreach_message_problem", message, `${acme}-text`, acme, "TEXT", null, "FAILED", null, "2026-01-06T00:00:00Z");
      await run(message, acme, acme, "TEXT", null, "NOT_SENT", null, null);
      await rejects("outreach_message_cycleId_number_channel_key", message, `${acme}-again`, acme, "TEXT", null, "NOT_SENT", null, null);
      const event = "INSERT INTO outreach_event (id,\"cycleId\",kind,outcome,\"createdBy\") VALUES (?,?,?,?,?)";
      await rejects("outreach_event_call", event, `${acme}-call`, acme, "CALL", null, "Tester");
      await rejects("outreach_event_author", event, `${acme}-call`, acme, "CALL", "SPOKE", null);
      const wording = "INSERT INTO message_template (\"serviceId\",\"clientId\",\"textBody\",\"emailSubject\",\"emailBody\") VALUES (?,?,'a','b','c')";
      await rejects("only be for a reason code of its own client", wording, brook, acme);
      await run(wording, acme, acme);

      // Feedback belongs to the client it was sent from, and an email that was not given is null, never blank.
      const feedback = "INSERT INTO portal_feedback (id,\"clientId\",name,email,message) VALUES (?,?,'Tester',?,?)";
      await rejects("portal_feedback_clientId_fkey", feedback, `${acme}-feedback-nobody`, `${acme}-nobody`, null, "Hello");
      await rejects("portal_feedback_written", feedback, `${acme}-feedback-blank`, acme, "", "Hello");
      await rejects("portal_feedback_written", feedback, `${acme}-feedback-empty`, acme, null, " ");
      await run(feedback, acme, acme, null, "Hello");

      // What the portal keeps about an account belongs to that account, and so to its client; a task never holds half of
      // a repeat or of its completion.
      const task = "INSERT INTO account_task (id,\"accountId\",type,\"dueDate\",subject,\"createdBy\",\"repeatUnit\",\"repeatCount\",\"completedAt\",\"completedBy\") VALUES (?,?,'Reminder','2026-01-05','Check','Tester',?::\"RecurrenceUnit\",?::integer,?::timestamptz,?)";
      await rejects("account_task_accountId_fkey", task, `${acme}-task-nobody`, `${acme}-nobody`, null, null, null, null);
      await rejects("account_task_repeat", task, `${acme}-task-half`, acme, "MONTH", null, null, null);
      await rejects("account_task_repeat", task, `${acme}-task-often`, acme, "MONTH", "25", null, null);
      await rejects("account_task_completed", task, `${acme}-task-unsigned`, acme, null, null, "2026-01-06T00:00:00Z", null);
      await run(task, acme, acme, "WEEK", "2", null, null);
      await rejects("account_activity_accountId_fkey", "INSERT INTO account_activity (id,\"accountId\",type,\"occurredAt\",description,\"createdBy\") VALUES (?,?,'Email',CURRENT_TIMESTAMP,'Note','Tester')", `${acme}-activity`, `${acme}-nobody`);
      await rejects("account_profile_accountId_fkey", "INSERT INTO account_profile (\"accountId\",remark) VALUES (?,'Note')", `${acme}-nobody`);

      // What is imported about an account names its client and its account together, so the two can never disagree.
      const invoice = "INSERT INTO invoice (id,\"clientId\",\"accountId\",source,\"externalId\",status,\"invoiceDate\",total) VALUES (?,?,?,'WATERFLEX_IMPORT',?,'Open','2026-01-05',10)";
      await rejects("invoice_clientId_accountId_fkey", invoice, `${acme}-crossed`, acme, brook, "1");
      await run(invoice, acme, acme, acme, "1");
      await run(invoice, brook, brook, brook, "1");
      await rejects("invoice_clientId_source_externalId_key", invoice, `${acme}-again`, acme, acme, "1");
      await rejects("invoice_clientId_accountId_fkey", "UPDATE invoice SET \"accountId\"=? WHERE id=?", brook, acme);
      await rejects("invoice_line_invoiceId_fkey", "INSERT INTO invoice_line (\"invoiceId\",position,description) VALUES (?,1,'Water')", `${acme}-nothing`);
      await run("INSERT INTO invoice_line (\"invoiceId\",position,description) VALUES (?,1,'Water')", acme);
      for (const [table, columns, values] of [["delivery", "id,\"externalId\",status,\"deliveryDate\"", "'x','1','Scheduled','2026-01-05'"], ["account_service", "id,\"externalId\",type", "'x','1','RENTAL'"],
        ["account_transaction", "id,\"externalId\",\"transactionDate\",description,total", "'x','1','2026-01-05','Water',1"], ["equipment", "id,\"externalId\",description", "'x','1','Softener'"],
        ["account_document", "id,\"externalId\",type,name,\"documentDate\"", "'x','1','STATEMENT','January','2026-01-05'"], ["account_price", "id,\"externalId\",description", "'x','1','Water'"],
        ["account_deposit", "id,\"externalId\",description", "'x','1','Bottle'"], ["account_custom_field", "id,\"externalId\"", "'x','Gate'"], ["account_balance", "period,amount", "'LAST_STATEMENT',1"], ["account_billing", "status", "'Active'"]] as const)
        await rejects(`${table}_clientId_accountId_fkey`, `INSERT INTO ${table} ("clientId","accountId",source,${columns}) VALUES (?,?,'WATERFLEX_IMPORT',${values})`, acme, brook);
      await rejects("account_billing_tax_id", "INSERT INTO account_billing (\"clientId\",\"accountId\",source,\"taxIdLastFour\") VALUES (?,?,'WATERFLEX_IMPORT','123456789')", acme, acme);
      await rejects("customer_data_import_kind", "INSERT INTO customer_data_import (\"clientId\",kind,source,\"rowCount\",\"importedAt\") VALUES (?,'secrets','WATERFLEX_IMPORT',1,CURRENT_TIMESTAMP)", acme);

      // A review says what was done on its own client's job: only that client's result codes and products, and only
      // the job's own customer's equipment. Half a time, half a signature and a fourth code are refused.
      for (const client of [acme, brook]) {
        await run("INSERT INTO result_code (id,\"clientId\",code,name) VALUES (?,?,'DONE','Done')", client, client);
        await run("INSERT INTO product (id,\"clientId\",source,\"externalId\",name) VALUES (?,?,'WATERFLEX_IMPORT','1','Water')", client, client);
        await run("INSERT INTO equipment (id,\"clientId\",\"accountId\",source,\"externalId\",description) VALUES (?,?,?,'WATERFLEX_IMPORT','1','Softener')", client, client, client);
      }
      await run("UPDATE customer SET \"accountId\"=? WHERE id=?", acme, acme);
      await rejects("result_code_clientId_code_key", "INSERT INTO result_code (id,\"clientId\",code,name) VALUES (?,?,'DONE','Again')", `${acme}-again`, acme);
      await rejects("clientId cannot change", "UPDATE result_code SET \"clientId\"=? WHERE id=?", brook, acme);
      const review = "INSERT INTO work_order_review (\"jobId\",\"startMin\",\"endMin\",\"finalizedBy\") VALUES (?,?::int,?::int,?)";
      await rejects("work_order_review_times", review, acme, "540", null, null);
      await rejects("work_order_review_times", review, acme, "600", "540", null);
      await rejects("work_order_review_finalized", review, acme, null, null, "Tester");
      await run(review, acme, "540", "600", null);
      const result = "INSERT INTO work_order_result (\"jobId\",position,\"resultCodeId\") VALUES (?,?::int,?)";
      await rejects("use a result code of its own client", result, acme, "1", brook);
      await rejects("work_order_result_position", result, acme, "4", acme);
      await run(result, acme, "1", acme);
      await rejects("work_order_result_jobId_resultCodeId_key", result, acme, "2", acme);
      await rejects("work_order_result_resultCodeId_fkey", "DELETE FROM result_code WHERE id=?", acme);
      const serviced = "INSERT INTO work_order_equipment (\"jobId\",position,\"equipmentId\",description) VALUES (?,1,?,'Softener')";
      await rejects("name equipment of its own customer", serviced, acme, brook);
      await run(serviced, acme, acme);
      const charge = "INSERT INTO work_order_charge (\"jobId\",position,\"productId\",description,quantity,\"unitPrice\",\"extendedPrice\") VALUES (?,1,?,'Water',1,1,1)";
      await rejects("charge for a product of its own client", charge, acme, brook);
      await run(charge, acme, acme);
      // A record an import removes leaves what the review says about it; a removed job takes its review along.
      await run("DELETE FROM equipment WHERE id=?", acme);
      await run("DELETE FROM product WHERE id=?", acme);
      assert.equal(await run("UPDATE work_order_equipment SET condition='Good' WHERE \"jobId\"=? AND \"equipmentId\" IS NULL", acme), 1);
      assert.equal(await run("UPDATE work_order_charge SET quantity=2 WHERE \"jobId\"=? AND \"productId\" IS NULL", acme), 1);
      await run("DELETE FROM job WHERE id=?", acme);
      assert.equal(await run("DELETE FROM result_code WHERE id=?", acme), 1);
      throw new RolledBack();
    }, { timeout: 60_000 });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  } finally {
    await prisma.$disconnect();
  }
  console.log("Client boundaries hold in the portal database");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
