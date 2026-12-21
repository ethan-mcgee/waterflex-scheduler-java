"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { NearbyCustomer } from "@/lib/accountLookup";
import { customerHref } from "@/lib/customerSections";
import { CheckField } from "../../fields";
import CustomerMap from "../CustomerMap";
import styles from "../../customers.module.css";

/** The customer's address beside a map of it, with their neighbouring customers when asked for. */
export default function NeighbourMap({ pin, label, customers, more, miles, address }: {
  pin: { lat: number; lng: number }; label: string; customers: NearbyCustomer[]; more: boolean; miles: number; address: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const chosen = shown ? customers.find(customer => customer.accountNumber === selected) ?? null : null;
  const within = `within ${miles} ${miles === 1 ? "mile" : "miles"}`;
  return (
    <div className={styles.mapPage}>
      <aside>
        {address}
        <div className={styles.panel}>
          <CheckField label="Show Neighboring Customers" checked={shown} onChange={setShown} />
          {shown && <p role="status">{customers.length === 0 ? `No other customer ${within}.` : more ? `The nearest ${customers.length} customers ${within}.` : `${customers.length} ${customers.length === 1 ? "customer" : "customers"} ${within}.`}</p>}
        </div>
        {chosen !== null && <div className={styles.panel} data-chosen-neighbour>
          <h2>{chosen.name ?? "Name not given"}</h2>
          <p>Account {chosen.accountNumber}<br />{chosen.address}<br />{chosen.miles.toFixed(1)} mi away</p>
          <Link href={customerHref(chosen.accountNumber)}>Open Customer</Link>
        </div>}
      </aside>
      <CustomerMap pin={pin} label={label} neighbours={shown ? customers : undefined} selected={chosen?.accountNumber ?? null} onSelect={setSelected} />
    </div>
  );
}
