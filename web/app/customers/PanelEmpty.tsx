import type { ComponentProps } from "react";
import { EmptyState } from "@/app/portal/ui";
import styles from "./customers.module.css";

/** An empty state inside a panel that already has its own white ground: flat, with its icon in a pale circle. */
export function PanelEmpty(props: ComponentProps<typeof EmptyState>) {
  return <div className={styles.panelEmpty}><EmptyState {...props} /></div>;
}
