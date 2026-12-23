import { useId, type ReactNode } from "react";
import styles from "./optimizer.module.css";

/**
 * What a group of settings does, drawn beside it: a blue frame with its name set into the line, as a field has its label.
 * `empty` is a new client's, whose settings are not filled in yet, so there is nothing to draw an example from.
 */
export function GraphicFrame({ title, lead, empty = false, children }: { title: string; lead?: ReactNode; empty?: boolean; children?: ReactNode }) {
  const id = useId();
  return (
    <div className={styles.graphic} role="group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {empty ? <p className={styles.graphicEmpty}>An example shows here once these settings are filled in.</p>
        : <div>{lead !== undefined && <p className={styles.lead}>{lead}</p>}{children}</div>}
    </div>
  );
}
