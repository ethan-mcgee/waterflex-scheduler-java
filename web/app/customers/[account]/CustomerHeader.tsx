"use client";

import Link from "next/link";
import { useId, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Pencil } from "lucide-react";
import { useKeptOpen } from "../CustomerPlace";
import styles from "../customers.module.css";

/** The board's first card: whose board it is, and their contact details and remark, which fold away. */
export default function CustomerHeader({ title, tag, editHref, children }: { title: ReactNode; tag: ReactNode; editHref: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useKeptOpen("customer", true);
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <section className={styles.header} aria-label="Customer">
      <div className={styles.headerTitle}>
        <h1>{title}</h1>{tag}
        <Link href={editHref} className={styles.iconButton} aria-label="Edit customer details" title="Edit customer details"><Pencil size={15} aria-hidden /></Link>
        <button type="button" className={styles.iconButton} aria-expanded={open} aria-controls={id} aria-label="Customer information" onClick={() => setOpen(!open)}><Icon size={17} aria-hidden /></button>
      </div>
      <div id={id} hidden={!open}>{children}</div>
    </section>
  );
}
