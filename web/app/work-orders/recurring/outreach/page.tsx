import { redirect } from "next/navigation";

/** The outreach states had a page of their own before they became the Recurring page. An old link goes there, with what it asked for. */
export default async function OldOutreachPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams(Object.entries(await searchParams).flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : [])).toString();
  redirect(`/work-orders/recurring${query === "" ? "" : `?${query}`}`);
}
