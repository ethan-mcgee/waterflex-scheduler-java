// The portal database built by its migrations matches the Prisma schema: every column of every model, with its type
// and nullability. The scheduler checks its own database in scheduler-service SchemaContractIT.
import { z } from "zod";
import { required } from "../lib/contracts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getDMMF } from "@prisma/internals";
import { createPrismaClient } from "../lib/portalDatabase";

const prisma = createPrismaClient();
async function main() {
try {
  const column = z.object({ table_name: z.string(), column_name: z.string(), data_type: z.string(), udt_name: z.string(), is_nullable: z.enum(["YES", "NO"]) });
  const actual = z.array(column).parse(await prisma.$queryRaw`
    SELECT table_name, column_name, data_type, udt_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema()
  `);
  const timestampWithZone = new Set(["client.createdAt", "client_solver_settings.bookingSavedAt", "client_solver_settings.routingSavedAt", "client_overnight_time.savedAt", "technician.factsChangedAt", "technician_day_change.changedAt", "portal_api_offer_set.expiresAt", "portal_api_offer_set.endedAt", "portal_api_offer_set.createdAt", "portal_api_offer.windowStart", "portal_api_offer.windowEnd", "portal_api_daily_proposal.committedAt", "portal_api_daily_proposal.deniedAt", "portal_api_daily_proposal.createdAt", "portal_overnight_run.scheduledFor", "portal_overnight_run.createdAt", "portal_overnight_run.startedAt", "portal_overnight_run.heartbeatAt", "portal_overnight_run.finishedAt", "portal_overnight_worker.startedAt", "portal_overnight_worker.seenAt", "portal_overnight_day.finishedAt", "placement_undo.createdAt", "placement_undo.usedAt", "account.importedAt", "recurring_series.createdAt", "reservation.createdAt",
    "account_profile.updatedAt", "account_activity.occurredAt", "account_activity.createdAt", "account_task.createdAt", "account_task.completedAt",
    "customer_data_import.importedAt", "result_code.createdAt", "work_order_review.updatedAt", "work_order_review.finalizedAt",
    "recurring_template.createdAt", "outreach_cycle.remindersStoppedAt", "outreach_cycle.closedAt", "outreach_cycle.createdAt", "outreach_message.scheduledFor", "outreach_message.sentAt",
    "outreach_message.createdAt", "outreach_event.createdAt", "message_template.updatedAt", "portal_feedback.createdAt"]);
  const uuidColumns = new Set(["portal_api_offer_set.requestId", "portal_api_daily_proposal.requestId", "portal_api_daily_proposal.commitRequestId", "portal_overnight_run.id", "portal_overnight_run.currentRequestId", "portal_overnight_worker.id", "portal_overnight_day.runId", "portal_overnight_planned_day.runId"]);
  const dateColumns = new Set(["portal_api_offer.serviceDate", "portal_api_daily_proposal.serviceDate", "portal_overnight_day.serviceDate", "portal_overnight_planned_day.serviceDate",
    "recurring_series.startDate", "recurring_series.lastVisitDate", "recurring_series.endDate", "recurring_series.skippedDue", "outreach_cycle.dueDate", "reservation.dueDate", "reservation.serviceDate", "account_task.dueDate",
    "account_billing.lastPaymentDate", "account_billing.startDate", "account_billing.reinstateDate", "account_billing.terminationDate", "account_billing.noticeDate", "invoice.invoiceDate",
    "invoice.shipDate", "account_document.documentDate", "delivery.deliveryDate", "delivery.skipsDate", "account_service.startDate", "account_service.terminationDate", "account_service.reinstateDate",
    "account_service.nextDate", "account_service.nextAnnualDate", "account_service.rateChangeDate", "account_service.loanDate", "account_service.firstPaymentDate", "account_service.nextPaymentDate",
    "account_transaction.transactionDate", "account_transaction.statementDate", "equipment.installedDate", "equipment.warrantyDate", "equipment.extendedWarrantyDate", "work_order_equipment.purchaseDate"]);
  const sqlTypes: Record<string, string> = { String: "text", Int: "integer", BigInt: "bigint", Float: "double precision", Decimal: "numeric", Boolean: "boolean", DateTime: "timestamp without time zone", Json: "jsonb", Bytes: "bytea" };
  // Prisma 7's generated client keeps only a slim model description (no nullability or column names), so the full
  // description is read from the schema file itself.
  const dmmf = await getDMMF({ datamodel: readFileSync("prisma/schema.prisma", "utf8") });
  for (const model of dmmf.datamodel.models) {
    const table = model.dbName ?? model.name;
    for (const field of model.fields.filter(field => field.kind !== "object")) {
      const name = field.dbName ?? field.name;
      const found = required(actual.find(row => row.table_name === table && row.column_name === name), `${table}.${name}`);
      assert.equal(found.is_nullable, field.isRequired ? "NO" : "YES", `${table}.${name} nullability differs from Prisma`);
      assert.equal(found.data_type, field.isList ? "ARRAY" : field.kind === "enum" ? "USER-DEFINED" : timestampWithZone.has(`${table}.${name}`) ? "timestamp with time zone" : uuidColumns.has(`${table}.${name}`) ? "uuid" : dateColumns.has(`${table}.${name}`) ? "date" : required(sqlTypes[field.type], `SQL type for ${field.type}`), `${table}.${name} column type`);
      if (field.isList) assert.equal(found.udt_name, "_text", `${table}.${name} array type`);
      if (field.kind === "enum") assert.equal(found.udt_name, field.type, `${table}.${name} enum type`);
    }
  }
  // The scheduler keeps these in its own database; the portal reaches them only through /api/v1.
  for (const table of ["tenant", "tenant_api_token", "api_request", "api_daily_proposal", "api_proposal_technician_day", "api_commit_receipt",
    "api_booking_day", "api_booking_offer_set", "api_booking_offer", "api_booking_receipt", "road_route_cache"])
    assert.ok(!actual.some(row => row.table_name === table), `The portal database must not hold the scheduler's table ${table}`);
  console.log(`Portal database matches the Prisma schema for ${dmmf.datamodel.models.length} models and holds no scheduler tables`);
} finally {
  await prisma.$disconnect();
}
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
