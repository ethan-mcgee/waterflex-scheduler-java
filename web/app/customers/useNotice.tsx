"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { CloseButton } from "@/app/portal/ui";
import styles from "./customers.module.css";

const NOTICE_MS = 5_000;

/** A short note in the corner after something was saved; it goes by itself. */
export function useNotice() {
  const [notice, setNotice] = useState<{ id: number; message: string } | null>(null);
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const tell = useCallback((message: string) => setNotice(current => ({ id: (current?.id ?? 0) + 1, message })), []);
  return { tell, note: <div className={styles.noticeArea} role="status">{notice !== null && <div className={styles.notice} key={notice.id}>
    <CircleCheck size={16} aria-hidden /><span>{notice.message}</span><CloseButton label="Close the note" onClick={() => setNotice(null)} />
  </div>}</div> };
}
