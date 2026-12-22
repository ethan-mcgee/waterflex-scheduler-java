"use client";

import { useRouter } from "next/navigation";
import { startTransition, useOptimistic, useState } from "react";

/**
 * Filters kept in the page's address, so what is shown can be reloaded, exported or shared. A choice shows at once and
 * is built on by the next one, even before the page has answered: two quick choices both count. `address` writes a
 * filter as the page's address, and `open` is the filter with nothing chosen.
 */
export function useAddressFilters<F extends { from: string | null; to: string | null }>({ filter, open, address }: { filter: F; open: F; address: (filter: F) => string }) {
  const router = useRouter();
  const [shown, show] = useOptimistic(filter);
  // Dates that are out of order: they stay in their fields and are not applied.
  const [held, setHeld] = useState<{ from: string; to: string } | null>(null);
  const days = held ?? { from: shown.from ?? "", to: shown.to ?? "" };
  const go = (next: F) => startTransition(() => { show(next); router.replace(address(next), { scroll: false }); });
  return {
    shown, days, backwards: held !== null, filtered: held !== null || address(shown) !== address(open),
    choose: (change: Partial<F>) => go({ ...shown, ...change }),
    setDay: (name: "from" | "to", value: string) => {
      const next = { ...days, [name]: value };
      if (next.from !== "" && next.to !== "" && next.from > next.to) { setHeld(next); return; }
      setHeld(null);
      go({ ...shown, from: next.from === "" ? null : next.from, to: next.to === "" ? null : next.to });
    },
    clear: () => { setHeld(null); go(open); },
  };
}
