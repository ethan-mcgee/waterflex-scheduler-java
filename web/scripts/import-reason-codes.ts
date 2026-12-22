// Imports one client's reason code catalog, keyed by code: a new code is added and a known one gets the file's label and
// minutes. A buffer left blank gives a new code the catalog's default and leaves a known code's buffer as it is; so does
// a blank history count. Codes missing from the file are left alone; retire them on the Reason codes settings page.
// Another client's codes are never read or changed, even one with the same code.
//
// A category names the reason code category to put the code in, made when the client has none of that name. A blank one
// leaves the code where it is. A client with no categories at all, and none in the file, gets one for each first
// character of its codes (R01 and R11). A technician qualified for a category is qualified for its new codes too. A
// code whose booked visits would lose their qualified technician is left where it is and reported: move it in Settings,
// which asks what to do about the visits.
//   npx tsx scripts/import-reason-codes.ts --client <client-id> --file <reason-codes.csv>
// Columns: code, label, minutes, and optionally buffer_pct (0.15 or 15%), history_count (how often the code led a visit
// in the client's imported history; the booking test draws codes in that proportion) and category.
import { readFileSync } from "node:fs";
import { createPrismaClient } from "../lib/portalDatabase";
import { parseReasonCodes } from "../lib/waterflexImportCore";
import { firstCategories } from "../lib/reasonCodeCategories";
import { addCategoryIn, moveCodesIn, VisitsNeedQualifying } from "../lib/reasonCodeActions";
import { closeQualifications, lockQualifications } from "../lib/reasonCodeQualifications";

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
  const { categories, qualified, kept } = await prisma.$transaction(async tx => {
    await lockQualifications(tx, clientId);
    for (const { code, name, estDurationMin, bufferPct, historyCount } of codes) {
      const optional = { ...(bufferPct === null ? {} : { bufferPct }), ...(historyCount === null ? {} : { historyCount }) };
      await tx.serviceCatalog.upsert({
        where: { clientId_code: { clientId, code } },
        create: { clientId, code, name, estDurationMin, ...optional },
        update: { name, estDurationMin, ...optional },
      });
    }
    const existing = await tx.reasonCodeCategory.findMany({ where: { clientId }, select: { id: true, name: true } });
    const wanted = new Map<string, { name: string; codes: string[] }>();
    for (const { code, category } of codes) if (category !== null) {
      const key = category.toLowerCase(), group = wanted.get(key);
      if (group === undefined) wanted.set(key, { name: category, codes: [code] }); else group.codes.push(code);
    }
    const groups = wanted.size > 0 || existing.length > 0 ? [...wanted.values()]
      : firstCategories(await tx.serviceCatalog.findMany({ where: { clientId }, orderBy: { code: "asc" }, select: { code: true, name: true } }));
    const stayed: string[] = [];
    let made = 0;
    for (const group of groups) {
      let id = existing.find(item => item.name.toLowerCase() === group.name.toLowerCase())?.id;
      if (id === undefined) { id = (await addCategoryIn(tx, clientId, group.name, null)).id; made += 1; }
      // A move is refused before anything of it is written, so it is tried again without the codes it cannot take.
      for (let moving = group.codes; moving.length > 0;) {
        try { await moveCodesIn(tx, clientId, moving, id, []); break; }
        catch (error) {
          if (!(error instanceof VisitsNeedQualifying)) throw error;
          const visits = Map.groupBy(error.visits, visit => visit.code);
          for (const [code, booked] of visits) stayed.push(`${code} was not put in ${group.name}: ${booked.length} booked ${booked.length === 1 ? "visit" : "visits"} would lose the qualified technician. Move it in Settings, Reason Codes.`);
          moving = moving.filter(code => !visits.has(code));
        }
      }
    }
    return { categories: made, qualified: await closeQualifications(tx, clientId), kept: stayed };
  }, { timeout: 120_000 });
  const added = codes.filter(code => !known.has(code.code)).length;
  console.log(`Imported ${codes.length} reason codes for ${clientId}: ${added} new, ${codes.length - added} updated, ${categories} categories made; `
    + `${qualified} technician qualifications added to complete their categories.`);
  for (const line of kept) console.log(line);
  if (problems.length > 0) {
    console.log(`Skipped ${problems.length} rows:`);
    for (const problem of problems) console.log(`  line ${problem.line}: ${problem.message}`);
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
