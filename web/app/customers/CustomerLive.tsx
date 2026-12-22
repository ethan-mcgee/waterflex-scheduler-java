"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { LiveData, useLiveHold } from "@/app/portal/LiveChanges";
import { useKeepPlace } from "./CustomerPlace";

/**
 * Live updates for a customer's page. The page arrives after its frame, behind the gray shapes of loading.tsx, so a
 * change announced in between reached nobody. It holds the frame's checks as it arrives and lets go at once: the end
 * of a hold has every part check its version, which finds that change. It arrives with the page's content and only for
 * a customer the dealership has, so it is also what keeps the page as the place to come back to.
 */
export default function CustomerLive(props: ComponentProps<typeof LiveData>) {
  const [arriving, setArriving] = useState(true);
  useLiveHold(arriving);
  useKeepPlace();
  useEffect(() => { const timer = setTimeout(() => setArriving(false), 0); return () => clearTimeout(timer); }, []);
  return <LiveData {...props} />;
}
