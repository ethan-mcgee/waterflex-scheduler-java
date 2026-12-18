import { NextRequest, NextResponse } from "next/server";
import { denyProposalRequest, readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { denyApiProposal } from "@/lib/apiDispatch";
import { apiDispatchStep } from "@/lib/apiDispatchRoute";

/** Denies one of the client's improved daily proposals, so it is never applied; only the client's own proposals are found. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, denyProposalRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  return apiDispatchStep(() => denyApiProposal(clientId, parsed.data.proposalId));
}
