import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** Why a write was refused, for a route to answer with. */
export type Failure = { status: number; error: string };
/** Refuses a write from inside its transaction, so nothing of it is kept. */
export class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Runs a write in one transaction and gives back a refusal as a value; any other error is thrown on. */
export async function written<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | Failure> {
  try { return await prisma.$transaction(work); }
  catch (error) { if (error instanceof Refused) return { status: error.status, error: error.message }; throw error; }
}
