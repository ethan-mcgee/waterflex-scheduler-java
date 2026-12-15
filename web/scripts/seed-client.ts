// Seeds a client on start (local Compose, the hurst-water-setup service): the first time, it sets the client up from its
// spec and imports its reason codes and WaterFlex accounts from <data>/reason-codes.csv and <data>/accounts.csv; after
// that it changes nothing. It runs the same scripts the README lists, from web/, so a manual import still works the same.
//   npx tsx scripts/seed-client.ts --spec scripts/clients/hurst-water.json --data ../.scratch/hurst
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { seedPlan, type SeedStep } from "../lib/clientSeedCore";

const prisma = createPrismaClient();
// Only what seeding needs; setup-client.ts validates the whole spec.
const specClient = z.object({ client: z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/), name: z.string().trim().min(1) }) });

function option(args: readonly string[], name: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error("Usage: --spec <scripts/clients/<id>.json> --data <folder with reason-codes.csv and accounts.csv>");
  return value;
}

function run(script: string, args: readonly string[]) {
  const result = spawnSync("npx", ["tsx", `scripts/${script}`, ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${script} failed with exit code ${result.status ?? "none (killed)"}`);
}

async function main() {
  const args = process.argv.slice(2);
  const spec = option(args, "--spec"), data = option(args, "--data");
  const { client } = specClient.parse(JSON.parse(readFileSync(spec, "utf8")) as unknown);
  const codesFile = join(data, "reason-codes.csv"), accountsFile = join(data, "accounts.csv");
  const [known, reasonCodes, accounts] = await Promise.all([
    prisma.client.findUnique({ where: { id: client.id }, select: { id: true } }),
    prisma.serviceCatalog.count({ where: { clientId: client.id } }),
    prisma.account.count({ where: { clientId: client.id } }),
  ]);
  await prisma.$disconnect();
  const plan = seedPlan(client.name, { clientExists: known !== null, reasonCodes, accounts },
    { reasonCodes: existsSync(codesFile), accounts: existsSync(accountsFile) });
  for (const note of plan.notes) console.log(note);
  if (plan.steps.length === 0) { console.log(`${client.name} (${client.id}) is already set up.`); return; }

  const commands: Record<SeedStep, () => void> = {
    "setup": () => run("setup-client.ts", ["--spec", spec]),
    "reason-codes": () => run("import-reason-codes.ts", ["--client", client.id, "--file", codesFile]),
    "accounts": () => run("import-accounts.ts", ["--client", client.id, "--file", accountsFile]),
  };
  for (const step of plan.steps) commands[step]();
  console.log(`${client.name} (${client.id}) is seeded.`);
}

main().catch(async error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
  await prisma.$disconnect();
});
