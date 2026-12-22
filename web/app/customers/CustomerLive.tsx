"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { LiveData, useLiveHold } from "@/app/portal/LiveChanges";

/**
 * Live updates for a customer's page. The page arrives after its frame, behind the gray shapes of loading.tsx, so a
 * change announced in between reached nobody. It holds the frame's checks as it arrives and lets go at once: the end
 * of a hold has every part check its version, which finds that change.
 */
export default function CustomerLive(props: ComponentProps<typeof LiveData>) {
  const [arriving, setArriving] = useState(true);
  useLiveHold(arriving);
  useEffect(() => { const timer = setTimeout(() => setArriving(false), 0); return () => clearTimeout(timer); }, []);
  return <LiveData {...props} />;
}
