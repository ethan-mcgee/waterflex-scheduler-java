// Imports one kind of a client's customer data from a CSV file: invoices, deliveries, services and so on. A row the
// client already has is updated, so an import can be repeated; rows that cannot be read, or that name an account or a
// record the client does not have, are listed and skipped. Import accounts first (scripts/import-accounts.ts), and a
// record's kind before its lines: invoices, then invoice-lines.
//   npx tsx scripts/import-customer-data.ts --client <clientId> --kind <kind> --file <file.csv>
//   npx tsx scripts/import-customer-data.ts --columns     lists every kind with its columns
import { readFileSync } from "node:fs";
import { createPrismaClient } from "../lib/portalDatabase";
import { storeCustomerData, type StoredData } from "../lib/customerDataStore";
import { columnsOf, IMPORT_KINDS, isCustomerKind, parseCustomerData, type CustomerKind } from "../lib/customerImportCore";

const prisma = createPrismaClient();
const USAGE = "Usage: --client <clientId> --kind <kind> --file <file.csv>, or --columns";

function option(args: readonly string[], name: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(USAGE);
  return value;
}

async function run<K extends CustomerKind>(clientId: string, kind: K, text: string): Promise<StoredData> {
  const { rows, problems } = parseCustomerData(kind, text);
  const result = await storeCustomerData(prisma, { clientId, source: "WATERFLEX_IMPORT", importedAt: new Date() }, kind, rows);
  return { stored: result.stored, problems: [...problems, ...result.problems].sort((one, other) => one.line - other.line) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--columns")) {
    for (const kind of IMPORT_KINDS) console.log(`${kind}\n${columnsOf(kind).map(column => `  ${column.names.join(" or ")}: ${column.what}${column.required ? ", needed" : ""}`).join("\n")}`);
    return;
  }
  const clientId = option(args, "--client"), kind = option(args, "--kind"), file = option(args, "--file");
  if (!isCustomerKind(kind)) throw new Error(`There is no kind ${kind}. The kinds are ${IMPORT_KINDS.join(", ")}`);
  if ((await prisma.client.findUnique({ where: { id: clientId } })) === null) throw new Error(`There is no client ${clientId}`);
  const { stored, problems } = await run(clientId, kind, readFileSync(file, "utf8"));
  console.log(`Imported ${stored} rows of ${kind} for ${clientId}.`);
  if (problems.length > 0) console.log(`Skipped ${problems.length} rows:\n${problems.map(problem => `  line ${problem.line}: ${problem.message}`).join("\n")}`);
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
