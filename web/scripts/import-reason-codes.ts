// Imports one client's reason code catalog, keyed by code: a new code is added and a known one gets the file's label and
// minutes. A buffer left blank gives a new code the catalog's default and leaves a known code's buffer as it is; so does
// a blank history count. Codes missing from the file are left alone; retire them on the Reason codes settings page.
// Another client's codes are never read or changed, even one with the same code. A technician qualified for a group
// (the codes' first character) is qualified for the group's new codes too.
//   npx tsx scripts/import-reason-codes.ts --client <client-id> --file <reason-codes.csv>
// Columns: code, label, minutes, and optionally buffer_pct (0.15 or 15%) and history_count (how often the code led a
// visit in the client's imported history; the booking test draws codes in that proportion).
import { readFileSync } from "node:fs";
import { createPrismaClient } from "../lib/portalDatabase";
import { parseReasonCodes } from "../lib/waterflexImportCore";
import { closeGroupQualifications } from "../lib/reasonCodeQualifications";

const prisma = createPrismaClient();

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const clientId = option(args, "--client"), file = option(args, "--file");
  if (clientId === undefined || file === undefined) throw new Error("Usage: --client <client-id> --file <reason-codes.csv>");
  if ((await prisma.client.findUnique({ where: { id: clientId } })) === null) throw new Error(`There is no client ${clientId}.`);
  const { codes, problems } = parseReasonCodes(readFileSync(file, "utf8"));
  const known = new Set((await prisma.serviceCatalog.findMany({ where: { clientId }, select: { code: true } })).map(row => row.code));
  await prisma.$transaction(codes.map(({ code, name, estDurationMin, bufferPct, historyCount }) => {
    const optional = { ...(bufferPct === null ? {} : { bufferPct }), ...(historyCount === null ? {} : { historyCount }) };
    return prisma.serviceCatalog.upsert({
      where: { clientId_code: { clientId, code } },
      create: { clientId, code, name, estDurationMin, ...optional },
      update: { name, estDurationMin, ...optional },
    });
  }));
  const added = codes.filter(code => !known.has(code.code)).length;
  // A new code joins its group (its first character), so the technicians qualified for the group get it too.
  const qualified = await closeGroupQualifications(prisma, clientId);
  console.log(`Imported ${codes.length} reason codes for ${clientId}: ${added} new, ${codes.length - added} updated; `
    + `${qualified} technician qualifications added to complete their groups.`);
  if (problems.length > 0) {
    console.log(`Skipped ${problems.length} rows:`);
    for (const problem of problems) console.log(`  line ${problem.line}: ${problem.message}`);
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
