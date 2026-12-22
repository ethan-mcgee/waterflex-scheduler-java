"use client";

import { Button } from "@/app/portal/ui";

/** Prints the page; one marked data-print-page prints without the portal's frame. */
export default function PrintButton() {
  return <Button variant="text" onClick={() => window.print()}>Print</Button>;
}
