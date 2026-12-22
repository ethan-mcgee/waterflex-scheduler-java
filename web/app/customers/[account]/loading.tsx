import styles from "../customers.module.css";

/** Drawn while a customer's page is being read: gray shapes where its head and cards will be. */
export default function CustomerLoading() {
  return <div role="status"><span className="sr-only">Loading</span>
    <div className={styles.loading} aria-hidden><i /><i /><i /><i /><i /><i /></div></div>;
}
