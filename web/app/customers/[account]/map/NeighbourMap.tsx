"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { NearbyCustomer, NeighbourKind } from "@/lib/accountLookup";
import { customerHref } from "@/lib/customerSections";
import { CheckField } from "@/app/portal/ui/fields";
import CustomerMap from "../CustomerMap";
import styles from "../../customers.module.css";

const KINDS: readonly { kind: NeighbourKind; label: string }[] = [{ kind: "DELIVERY", label: "Delivery" }, { kind: "RENTAL", label: "Rental" }, { kind: "EQUIPMENT", label: "Equipment" }];

/** The customer's address and the choice of neighbors over a map of them, with their neighbouring customers when asked for. */
export default function NeighbourMap({ pin, label, customers, more, miles, address, kinds }: {
  pin: { lat: number; lng: number }; label: string; customers: NearbyCustomer[]; more: boolean; miles: number; address: ReactNode;
  /** The kinds the dealership has imported, so a filter that could only ever find nobody is not offered. */
  kinds: readonly NeighbourKind[];
}) {
  const [all, setAll] = useState(false);
  const [chosenKinds, setChosenKinds] = useState<readonly NeighbourKind[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  // Drawn in the color of the first kind asked for that they have; with View All, everyone is drawn.
  const drawn = useMemo(() => customers.flatMap(customer => { const shownAs = chosenKinds.find(kind => customer.has.includes(kind));
    return shownAs !== undefined ? [{ ...customer, shownAs }] : all ? [customer] : []; }), [customers, chosenKinds, all]);
  const shown = all || chosenKinds.length > 0;
  const missing = KINDS.filter(item => !kinds.includes(item.kind));
  const chosen = drawn.find(customer => customer.accountNumber === selected) ?? null;
  const within = `within ${miles} ${miles === 1 ? "mile" : "miles"}`;
  return (
    <div className={styles.mapPage}>
      <div className={styles.mapCards}>
        {address}
        <div className={styles.panel}>
          <fieldset className={styles.mapKinds}><legend>Show Neighboring Customers</legend>
            {KINDS.filter(item => kinds.includes(item.kind)).map(({ kind, label: name }) => <div key={kind} data-kind={kind}><CheckField label={name} checked={chosenKinds.includes(kind)}
              onChange={on => setChosenKinds(KINDS.map(item => item.kind).filter(item => item === kind ? on : chosenKinds.includes(item)))} /></div>)}
            <CheckField label="View All" checked={all} onChange={setAll} />
          </fieldset>
          {missing.length > 0 && <p className={styles.hint}>Not imported for this dealership yet, so it cannot be chosen: {missing.map(item => item.label).join(", ")}.</p>}
          {shown && <p role="status">{drawn.length === 0 ? `No ${all ? "other" : "such"} customer ${within}.` : more ? `${drawn.length} of the nearest ${customers.length} customers ${within}.` : `${drawn.length} ${drawn.length === 1 ? "customer" : "customers"} ${within}.`}</p>}
        </div>
      </div>
      <div className={styles.mapArea}>
        <CustomerMap pin={pin} label={label} neighbours={drawn} selected={chosen?.accountNumber ?? null} onSelect={setSelected} />
        {chosen !== null && <div className={styles.panel} data-chosen-neighbour>
          <h2>{chosen.name ?? "Name not given"}</h2>
          <p>Account {chosen.accountNumber}<br />{chosen.address}<br />{chosen.miles.toFixed(1)} mi away</p>
          <Link href={customerHref(chosen.accountNumber)}>Open Customer</Link>
        </div>}
      </div>
    </div>
  );
}
