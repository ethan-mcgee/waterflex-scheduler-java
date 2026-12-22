import { Prisma, type Account, type AccountProfile } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma";
import { MATCH_KINDS, MIN_CUSTOMER_QUERY, phoneTerm, SHOWN_CUSTOMERS, SHOWN_PER_KIND, type MatchKind } from "./customerSearchCore";
import { haversineMiles } from "./geo";

/**
 * Looking up a customer's WaterFlex account. Today the accounts are a local copy imported from WaterFlex's export
 * (scripts/import-accounts.ts); when the portal can ask WaterFlex directly, only this module changes. Everything else
 * reads accounts through these functions: the first two for booking, the customer ones for the Customers section.
 */

export interface WaterFlexAccount {
  /** The portal's own row, which a customer booked from the account points to. */
  id: string;
  accountNumber: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  /** Where WaterFlex geocoded the account; null when it has no coordinates, which can be booked only as a follow-up. */
  location: { lat: number; lng: number } | null;
  importedAt: string;
}

/** The shortest search worth running: one character matches too much of a long account list. */
export const MIN_ACCOUNT_QUERY = 2;
const SEARCH_LIMIT = 10;

function shape(row: Account): WaterFlexAccount {
  const location = row.lat !== null && row.lng !== null ? { lat: row.lat, lng: row.lng } : null;
  if ((row.lat === null) !== (row.lng === null)) throw new Error(`Account ${row.accountNumber} has only one coordinate`);
  return { id: row.id, accountNumber: row.accountNumber, name: row.name, phone: row.phone, email: row.email, line1: row.line1,
    line2: row.line2, city: row.city, state: row.state, postalCode: row.postalCode, location, importedAt: row.importedAt.toISOString() };
}

/** Accounts whose number starts with the query, or whose name or street holds it; at most ten, by account number. */
export async function searchAccounts(clientId: string, query: string): Promise<WaterFlexAccount[]> {
  const term = query.trim();
  if (term.length < MIN_ACCOUNT_QUERY) return [];
  const rows = await prisma.account.findMany({
    where: { clientId, OR: [{ accountNumber: { startsWith: term } }, { name: { contains: term, mode: "insensitive" } },
      { line1: { contains: term, mode: "insensitive" } }] },
    orderBy: { accountNumber: "asc" }, take: SEARCH_LIMIT,
  });
  return rows.map(shape);
}

/** One of this client's accounts by its number, or null when the client has no such account. */
export async function findAccount(clientId: string, accountNumber: string): Promise<WaterFlexAccount | null> {
  const row = await prisma.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber: accountNumber.trim() } } });
  return row === null ? null : shape(row);
}

/** How many accounts this client has, how many lack coordinates, and when the latest import ran. */
export async function accountSummary(clientId: string): Promise<{ total: number; withoutLocation: number; lastImportedAt: string | null }> {
  const [total, withoutLocation, latest] = await Promise.all([
    prisma.account.count({ where: { clientId } }),
    prisma.account.count({ where: { clientId, lat: null } }),
    prisma.account.aggregate({ where: { clientId }, _max: { importedAt: true } }),
  ]);
  return { total, withoutLocation, lastImportedAt: latest._max.importedAt?.toISOString() ?? null };
}

/** The source of the fictional accounts scripts/seed-demo-customers.ts makes; pages mark their customers as demo data. */
export const DEMO_SOURCE = "DEMO";

/** What the portal itself keeps about an account. Version 0 is an account nothing has been saved for yet. */
export interface CustomerProfile {
  remark: string | null;
  /** Corrected here; null while WaterFlex's own stands. */
  phone: string | null;
  email: string | null;
  textOptOut: boolean;
  emailOptOut: boolean;
  version: number;
}

/** An account as the Customers section shows it. `phone` and `email` stay WaterFlex's; see `contactOf` for the ones to use. */
export interface CustomerAccount extends WaterFlexAccount { demo: boolean; profile: CustomerProfile }

export function shapeCustomer(row: Account & { profile: AccountProfile | null }): CustomerAccount {
  const { profile } = row;
  return { ...shape(row), demo: row.source === DEMO_SOURCE, profile: profile === null
    ? { remark: null, phone: null, email: null, textOptOut: false, emailOptOut: false, version: 0 }
    : { remark: profile.remark, phone: profile.phone, email: profile.email, textOptOut: profile.textOptOut, emailOptOut: profile.emailOptOut, version: profile.version } };
}

/** The phone and email to reach a customer by: the ones corrected in the portal, else WaterFlex's. */
export function contactOf(customer: Pick<CustomerAccount, "phone" | "email" | "profile">): { phone: string | null; email: string | null } {
  return { phone: customer.profile.phone ?? customer.phone, email: customer.profile.email ?? customer.email };
}

/** One of this client's customers by account number, or null when the client has no such account. */
export async function findCustomer(clientId: string, accountNumber: string): Promise<CustomerAccount | null> {
  const row = await prisma.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber } }, include: { profile: true } });
  return row === null ? null : shapeCustomer(row);
}

const matchedRow = z.object({ id: z.string(), kind: z.int().min(1).max(MATCH_KINDS.length), invoice: z.string().nullable() });

/**
 * This client's customers whose account number starts with the query, or whose name, address or phone holds it (the
 * phone the page shows, so a corrected one), or who has an invoice whose number starts with it. Each is listed once, for the first of these it matches. The list is short,
 * so while several kinds match each gets a few places before any takes the rest: searching 123 shows the streets and
 * phones too, not only accounts 1230 to 1239.
 */
export async function searchCustomers(clientId: string, query: string): Promise<{ customers: { customer: CustomerAccount; kind: MatchKind; invoice: string | null }[]; more: boolean }> {
  const term = query.trim().toLowerCase();
  if (term.length < MIN_CUSTOMER_QUERY) return { customers: [], more: false };
  const digits = phoneTerm(term);
  const phone = digits === null ? Prisma.sql`false`
    : Prisma.sql`position(${digits} in regexp_replace(coalesce(p.phone, a.phone, ''), '[^0-9]', '', 'g')) > 0`;
  const found = z.array(matchedRow).parse(await prisma.$queryRaw(Prisma.sql`
    WITH billed AS (
      SELECT DISTINCT ON ("accountId") "accountId", "externalId" FROM invoice
      WHERE "clientId" = ${clientId} AND starts_with(lower("externalId"), ${term}) ORDER BY "accountId", length("externalId"), "externalId"
    ), matched AS (
      SELECT a.id, a."accountNumber", b."externalId" AS invoice, CASE
          WHEN starts_with(lower(a."accountNumber"), ${term}) THEN 1
          WHEN position(${term} in lower(coalesce(a.name, ''))) > 0 THEN 2
          WHEN position(${term} in lower(concat_ws(', ', a.line1, a.line2, a.city, a.state || ' ' || a."postalCode"))) > 0 THEN 3
          WHEN ${phone} THEN 4
          WHEN b."externalId" IS NOT NULL THEN 5 END AS kind
      FROM account a LEFT JOIN account_profile p ON p."accountId" = a.id LEFT JOIN billed b ON b."accountId" = a.id
      WHERE a."clientId" = ${clientId}
    ), placed AS (
      SELECT id, kind, invoice, "accountNumber", row_number() OVER (PARTITION BY kind ORDER BY length("accountNumber"), "accountNumber") AS place
      FROM matched WHERE kind IS NOT NULL
    ), shown AS (
      SELECT * FROM placed ORDER BY place > ${SHOWN_PER_KIND}, kind, place LIMIT ${SHOWN_CUSTOMERS + 1}
    )
    SELECT id, kind, CASE WHEN kind = 5 THEN invoice END AS invoice FROM shown ORDER BY kind, place`));
  const rows = await prisma.account.findMany({ where: { clientId, id: { in: found.map(item => item.id) } }, include: { profile: true } });
  const customers = found.flatMap(item => {
    const row = rows.find(candidate => candidate.id === item.id), kind = MATCH_KINDS[item.kind - 1];
    return row === undefined || kind === undefined ? [] : [{ customer: shapeCustomer(row), kind, invoice: item.invoice }];
  });
  return { customers: customers.slice(0, SHOWN_CUSTOMERS), more: found.length > SHOWN_CUSTOMERS };
}

/** What a neighbour has from the dealership, for the map's filters. */
export const NEIGHBOUR_KINDS = ["DELIVERY", "RENTAL", "EQUIPMENT"] as const;
export type NeighbourKind = (typeof NEIGHBOUR_KINDS)[number];
export interface NearbyCustomer { accountNumber: string; name: string | null; address: string; miles: number; location: { lat: number; lng: number }; has: NeighbourKind[] }

const MILES_PER_DEGREE = 69;

/** The client's other located customers within `miles` of a place, nearest first, at most `limit`. */
export async function customersNear(clientId: string, accountId: string, place: { lat: number; lng: number }, miles: number, limit: number): Promise<{ customers: NearbyCustomer[]; more: boolean }> {
  const lat = miles / MILES_PER_DEGREE, lng = lat / Math.max(0.01, Math.cos(place.lat * Math.PI / 180));
  const rows = await prisma.account.findMany({ where: { clientId, id: { not: accountId },
    lat: { gte: place.lat - lat, lte: place.lat + lat }, lng: { gte: place.lng - lng, lte: place.lng + lng } },
    include: { services: { where: { terminationDate: null }, select: { type: true } }, _count: { select: { equipment: true } } } });
  const near = rows.flatMap(row => {
    const { location, accountNumber, name, line1, city } = shape(row);
    if (location === null) return [];
    const distance = haversineMiles(place.lat, place.lng, location.lat, location.lng);
    return distance > miles ? [] : [{ accountNumber, name, address: `${line1}, ${city}`, miles: distance, location, has: NEIGHBOUR_KINDS.filter(kind => kind === "EQUIPMENT" ? row._count.equipment > 0 : row.services.some(service => service.type === kind || service.type === "DELIVERY_RENTAL")) }];
  }).sort((a, b) => a.miles - b.miles || a.accountNumber.localeCompare(b.accountNumber));
  return { customers: near.slice(0, limit), more: near.length > limit };
}
