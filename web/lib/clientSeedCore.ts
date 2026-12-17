// What seeding a client on start does: set it up from its spec and load its reason codes and WaterFlex accounts the first
// time, and leave everything alone after that. A catalog or account list the client already has is never imported
// again on start, so edits made in the portal survive a restart; the import scripts update them on purpose.

/** What the portal database already holds for the client. */
export interface SeedState { clientExists: boolean; reasonCodes: number; accounts: number }

/** Which of the client's import files are present. */
export interface SeedFiles { reasonCodes: boolean; accounts: boolean }

export type SeedStep = "setup" | "reason-codes" | "accounts";

export interface SeedPlan { steps: SeedStep[]; notes: string[] }

/**
 * The steps, in order. Setup runs first when the client does not exist yet, since the imports need it, and again after
 * reason codes are imported, since it qualifies the technicians for the client's codes. A missing file is a note, never
 * a failure: the client is still set up and the other clients are not held back.
 */
export function seedPlan(clientName: string, state: SeedState, files: SeedFiles): SeedPlan {
  const notes: string[] = [];
  const importCodes = state.reasonCodes === 0 && files.reasonCodes;
  const importAccounts = state.accounts === 0 && files.accounts;
  if (state.reasonCodes > 0) notes.push(`Kept ${clientName}'s ${state.reasonCodes} reason codes; import-reason-codes.ts updates them.`);
  else if (!files.reasonCodes) notes.push(`No reason-codes.csv: ${clientName} has no reason codes, so its technicians can be offered no work, until it is imported.`);
  if (state.accounts > 0) notes.push(`Kept ${clientName}'s ${state.accounts} accounts; import-accounts.ts updates them.`);
  else if (!files.accounts) notes.push(`No accounts.csv: ${clientName} has no WaterFlex accounts until it is imported.`);

  const steps: SeedStep[] = [];
  if (!state.clientExists) steps.push("setup");
  if (importCodes) steps.push("reason-codes");
  if (importAccounts) steps.push("accounts");
  if (importCodes) steps.push("setup");
  return { steps, notes };
}
