import type { ReactNode } from "react";
import { ChangedElsewhere } from "@/app/portal/ui";
import styles from "./optimizer.module.css";

/** Where a tab's settings stand: as saved, changed and not saved yet, or changed to something that cannot be saved. */
export interface BarLine { kind: "saved" | "unsaved" | "problem"; text: string }

/** The foot of a tab: one line on how its settings stand, and its buttons. It keeps one height, so nothing above it moves. */
export function SaveBar({ line, theirs, children }: { line: BarLine; theirs: { message: string; onLoad: () => void } | null; children: ReactNode }) {
  return (
    <div className={styles.saveBar} data-save-bar>
      {theirs !== null ? <ChangedElsewhere message={theirs.message} onLoad={theirs.onLoad} />
        : <p key={line.kind} data-line={line.kind} role={line.kind === "saved" ? undefined : line.kind === "problem" ? "alert" : "status"}>{line.text}</p>}
      {children}
    </div>
  );
}
