import { useId, type ReactNode } from "react";
import { CloseButton } from "@/app/portal/ui";
import styles from "./optimizer.module.css";

/**
 * What a group of settings does, drawn beside it: a blue frame with its name set into the line, as a field has its label.
 * `empty` is a new client's, whose settings are not filled in yet, so there is nothing to draw an example from. `mark`
 * stands before the name, and `onClose` puts the frame away.
 */
export function GraphicFrame({ title, mark, lead, empty = false, onClose, children }: { title: string; mark?: ReactNode; lead?: ReactNode; empty?: boolean; onClose?: () => void; children?: ReactNode }) {
  const id = useId();
  return (
    <div className={styles.graphic} role="group" aria-labelledby={id}>
      <h3 id={id}>{mark}{title}</h3>
      {onClose !== undefined && <span className={styles.graphicClose}><CloseButton label="Close" onClick={onClose} /></span>}
      {empty ? <p className={styles.graphicEmpty}>An example shows here once these settings are filled in.</p>
        : <div>{lead !== undefined && <p className={styles.lead}>{lead}</p>}{children}</div>}
    </div>
  );
}
