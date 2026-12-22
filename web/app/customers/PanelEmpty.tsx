import type { ComponentProps } from "react";
import { EmptyState } from "@/app/portal/ui";
import styles from "./customers.module.css";

/** An empty state inside a panel that already has its own white ground: flat, with its icon in a pale circle, or large and gray for a `search` that found nothing. */
export function PanelEmpty({ search = false, ...props }: ComponentProps<typeof EmptyState> & { search?: boolean }) {
  return <div className={styles.panelEmpty} data-search={search ? "" : undefined}><EmptyState {...props} /></div>;
}
