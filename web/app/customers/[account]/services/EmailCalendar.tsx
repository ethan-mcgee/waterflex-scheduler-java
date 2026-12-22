"use client";

import { useState } from "react";
import { Button } from "@/app/portal/ui";
import { InputField } from "@/app/portal/ui/fields";
import styles from "../../customers.module.css";

/** The design's way to email a customer their delivery dates, drawn and off: the portal has no email provider. */
export default function EmailCalendar({ email }: { email: string | null }) {
  const [to] = useState(email ?? "");
  return <div className={styles.emailCalendar}><p>Email calendar for future delivery dates?</p><InputField label="Email" type="email" value={to} disabled onChange={() => undefined} />
    <Button variant="outlined" disabled title="Email is not set up yet.">Email Calendar</Button><p className={styles.hint}>Email is not set up yet.</p></div>;
}
