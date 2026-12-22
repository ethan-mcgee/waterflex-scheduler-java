import { ColoredLogo } from "@/app/portal/icons/Logos";
import CustomerSearch from "./CustomerSearch";
import styles from "./customers.module.css";

/** The Customers section opens on its search; a customer's own pages are under /customers/<account number>. */
export default function CustomersPage() {
  return (
    <div className={styles.home}>
      <ColoredLogo height={41} />
      <h1 className="sr-only">Customer Search</h1>
      <CustomerSearch placement="page" />
    </div>
  );
}
