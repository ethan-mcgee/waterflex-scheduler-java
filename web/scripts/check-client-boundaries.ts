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
