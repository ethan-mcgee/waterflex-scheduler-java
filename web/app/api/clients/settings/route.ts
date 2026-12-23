import { NextRequest, NextResponse } from "next/server";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { saveSolverSettings, toView, type SaveSolverSettings } from "@/lib/clientSettings";
import { createSolverSettings, saveBookingSettings, saveRoutingSettings, type SaveOutcome } from "@/lib/clientSettingsStore";

function store(clientId: string, save: SaveSolverSettings): Promise<SaveOutcome> {
  switch (save.section) {
    case "booking": return saveBookingSettings(clientId, save.expectedVersion, save.settings);
    case "routing": return saveRoutingSettings(clientId, save.expectedVersion, save.settings);
    case "first": return createSolverSettings(clientId, save.settings);
  }
}

/** Saves one section of the active client's settings, or all of them for a client that has none yet. */
export async function PUT(request: NextRequest) {
  const parsed = await readBody(request, saveSolverSettings);
  if (!parsed.success) return NextResponse.json({ error: "Invalid settings" }, { status: 400 });
  const client = await activeClient(request);
  const outcome = await store(client.id, parsed.data);
  if ("stale" in outcome) return NextResponse.json({ error: "These settings changed since you opened them. Reload to see the current values." }, { status: 409 });
  return NextResponse.json(toView(outcome.saved));
}
