"use client";

import { useState } from "react";
import { errorMessage, overnightRunCancelled, readResponse } from "@/lib/contracts";
import { portalFetch } from "@/lib/portalFetch";

/**
 * "Cancel Run" for a queued or running overnight run, with its question asked in place rather than in a browser
 * dialog. Cancelling stops the run and the day the scheduler is calculating; the days already proposed stay for review.
 * `onDone` gets what to tell the user once the run has ended, cancelled now or already ended; `onError` why it was not.
 */
export default function CancelOvernightRun({ runId, onDone, onError, buttonClass, confirmButtonClass, questionClass }: {
  runId: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
  /** Class names, as a CSS module gives them. */
  buttonClass: string | undefined;
  confirmButtonClass: string | undefined;
  questionClass: string | undefined;
}) {
  const [phase, setPhase] = useState<"idle" | "asking" | "cancelling">("idle");

  async function cancel() {
    setPhase("cancelling");
    try {
      const response = await portalFetch("/api/clients/overnight/run/cancel", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId }) });
      // Ended meanwhile (finished, or abandoned): nothing is left to cancel, and the page shows how it ended.
      if (response.status === 409) { onDone("The run had already ended."); return; }
      await readResponse(response, overnightRunCancelled);
      onDone("Run cancelled. Days already proposed stay for review.");
    } catch (error) { onError(errorMessage(error)); }
    finally { setPhase("idle"); }
  }

  if (phase === "idle") return <button type="button" className={buttonClass} onClick={() => setPhase("asking")}>Cancel Run</button>;
  return <span role="group" aria-label="Cancel the overnight run" className={questionClass}>
    <span>Cancel this run? Days already proposed stay for review.</span>
    <button type="button" className={confirmButtonClass} disabled={phase === "cancelling"} onClick={() => void cancel()}>
      {phase === "cancelling" ? "Cancelling..." : "Cancel Run"}</button>
    <button type="button" className={buttonClass} disabled={phase === "cancelling"} onClick={() => setPhase("idle")}>Keep Running</button>
  </span>;
}
