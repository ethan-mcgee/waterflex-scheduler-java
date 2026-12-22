"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import type { OpenReview } from "@/lib/workOrderReviews";
import { Button } from "@/app/portal/ui";
import { Modal } from "@/app/customers/Modal";
import { useNotice } from "@/app/customers/useNotice";
import ReviewDialog from "./ReviewDialog";
import styles from "@/app/customers/customers.module.css";

const never = () => () => undefined;
/** False while the server renders and the page takes over, then true. */
const useInBrowser = () => useSyncExternalStore(never, () => true, () => false);

/** The review the page's address names, or why that work order has none; and a note once one was saved. */
export default function ReviewWindow({ review, gone, back }: { review: OpenReview | null; gone: string | null; back: string }) {
  const router = useRouter();
  const { tell, note } = useNotice();
  // An address can open this with the page, and a window is drawn on the portal's frame, which only the browser has.
  const drawn = useInBrowser();
  const close = () => router.replace(back, { scroll: false });
  return <>
    {drawn && review !== null && <ReviewDialog key={review.jobId} review={review} onClose={close} onDone={message => { tell(message); close(); }} />}
    {drawn && gone !== null && <Modal title="Nothing to Review" note={gone} onClose={close} size="narrow"><div className={styles.formActions}><Button onClick={close}>Close</Button></div></Modal>}
    {note}
  </>;
}
