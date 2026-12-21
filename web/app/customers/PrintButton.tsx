"use client";

import { Printer } from "lucide-react";
import { Button } from "@/app/portal/ui";

/** Prints the page; one marked data-print-page prints without the portal's frame. */
export default function PrintButton() {
  return <Button variant="outlined" onClick={() => window.print()}><Printer size={14} aria-hidden />Print</Button>;
}
