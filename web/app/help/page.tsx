import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { loadFeedback } from "@/lib/feedback";
import { liveVersion } from "@/lib/liveVersion";
import { LiveData } from "@/app/portal/LiveChanges";
import { PageHeader, Panel } from "@/app/portal/ui";
import FeedbackForm from "./FeedbackForm";
import styles from "./help.module.css";

export const dynamic = "force-dynamic";

export default async function HelpPage() {
  const clientId = (await activeClient()).id;
  // Read before the feedback, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const { items, total } = await loadFeedback(clientId, await clientTimeZone(clientId));
  return <>
    <LiveData topics={["feedback", "branches"]} version={version} />
    <PageHeader crumbs={["Help Center"]} title="Help Center" description="Guides are still being written. Until then, send us your questions, feedback and ideas." />
    <Panel className={styles.panel} label="Send feedback">
      <div className={styles.column}><FeedbackForm key={clientId} /></div>
    </Panel>
    <Panel className={styles.panel} label="Feedback sent">
      <div className={styles.column}>
        <h2>Feedback Sent{total > 0 && <span className={styles.count}>{total}</span>}</h2>
        {total === 0 ? <p className={styles.quiet}>No feedback was sent yet.</p> : <ul className={styles.list}>
          {items.map(({ id, name, email, message, at }) => <li key={id} data-feedback={id}>
            <p className={styles.message}>{message}</p>
            <p className={styles.quiet}>{name}{email !== null && <>, <a href={`mailto:${email}`}>{email}</a></>}<span>{at}</span></p>
          </li>)}
        </ul>}
        {total > items.length && <p className={styles.quiet}>The latest {items.length} are shown.</p>}
      </div>
    </Panel>
  </>;
}
