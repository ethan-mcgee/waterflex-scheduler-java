"use client";

import { useState } from "react";
import { errorMessage, workOrderSaved } from "@/lib/contracts";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button } from "@/app/portal/ui";
import { customerApi, send } from "./browser";
import { useNotice } from "./useNotice";

/** Has a work order's ticket show what the customer owes, or takes it off again. */
export default function TicketBalanceButton({ accountNumber, jobId, shown }: { accountNumber: string; jobId: string; shown: boolean }) {
  const [busy, setBusy] = useState(false);
  const { tell, note } = useNotice();
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  async function toggle() {
    setBusy(true);
    try {
      await send(customerApi(accountNumber, `work-orders/${encodeURIComponent(jobId)}`), "PATCH", { showBalance: !shown }, workOrderSaved);
      refresh();
      tell(shown ? "The ticket no longer shows the balance." : "The ticket now shows the balance.");
    } catch (cause) { tell(errorMessage(cause, "The ticket could not be changed. Try again.")); }
    finally { setBusy(false); }
  }
  return <><Button variant="outlined" onClick={() => void toggle()} disabled={busy}>{shown ? "Hide Balance on Ticket" : "Show Balance on Ticket"}</Button>{note}</>;
}
