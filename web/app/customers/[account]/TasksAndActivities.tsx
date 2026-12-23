"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Plus, Repeat } from "lucide-react";
import { Button } from "@/app/portal/ui";
import { clock } from "@/app/dispatch/format";
import { calendarDateInTz } from "@/lib/date";
import { customerHref } from "@/lib/customerSections";
import { repeatText } from "@/lib/customerTasksCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import type { CustomerActivity, CustomerTask } from "@/lib/customers";
import { useKeptOpen } from "../CustomerPlace";
import { useNotice } from "../useNotice";
import { AddActivityDialog, AddTaskDialog, FinishTaskDialog } from "./TaskDialogs";
import styles from "../customers.module.css";

/** How many of each the board's column shows; the Tasks & Activities page shows them all. */
const COLUMN_ITEMS = 4;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function TaskCard({ task, today, full, onDone }: { task: CustomerTask; today: string; full: boolean; onDone: () => void }) {
  const overdue = task.done === null && task.dueDate < today;
  return (
    <li className={styles.card} data-task={task.id} data-overdue={overdue ? "" : undefined} data-done={task.done === null ? undefined : ""}>
      {!full && <><h3>{task.subject}{task.repeat !== null && <Repeat size={12} role="img" aria-label={repeatText(task.repeat)} />}</h3>
        {task.description !== null && <p>{task.description}</p>}</>}
      {full ? <><dl className={styles.facts}>
        <Fact label="Task Type">{task.type}</Fact>
        <Fact label="Assigned To">{task.assignee ?? "Unassigned"}</Fact>
        <Fact label="Due Date">{shortDate(task.dueDate)}{overdue && " (Overdue)"}</Fact>
        {task.repeat !== null && <Fact label="Repeats">{repeatText(task.repeat)}</Fact>}
        <Fact label="Created Date">{shortDate(task.createdOn)}</Fact>
        <Fact label="Created By">{task.createdBy}</Fact>
        {task.done !== null && <Fact label="Done">{shortDate(task.done.on)} by {task.done.by}</Fact>}
      </dl><h3>{task.subject}</h3>{task.description !== null && <p>{task.description}</p>}</> : <p className={styles.cardFoot}>
        <span>{task.assignee === null ? "Unassigned" : `Assigned to ${task.assignee}`}</span>
        <span className={styles.due}>{overdue ? "Overdue" : "Due"} <strong>{shortDate(task.dueDate)}</strong></span>
      </p>}
      {task.done === null && <div className={styles.cardAction}><Button variant="text" onClick={onDone}>Mark Done</Button></div>}
    </li>
  );
}

function ActivityCard({ activity, zone, full }: { activity: CustomerActivity; zone: string; full: boolean }) {
  const date = shortDate(calendarDateInTz(new Date(activity.occurredAt), zone));
  return (
    <li className={styles.card} data-activity={activity.id}>
      {!full && <><h3>{activity.type}</h3><p>{activity.description}</p></>}
      {full ? <><dl className={styles.facts}>
        <Fact label="Activity Type">{activity.type}</Fact>
        <Fact label="Date & Time">{date} {clock(activity.occurredAt, zone)}</Fact>
        {activity.callerName !== null && <Fact label="Caller Name">{activity.callerName}</Fact>}
        <Fact label="Logged By">{activity.createdBy}</Fact>
      </dl><p>{activity.description}</p></> : <p className={styles.cardFoot}><span>{activity.createdBy}</span><span>{date}</span></p>}
    </li>
  );
}

type Open = { kind: "task" } | { kind: "activity"; now: string } | { kind: "finish"; task: CustomerTask } | null;

/** This moment on the client's clock as a date and time field holds it. */
function nowOnClock(zone: string): string {
  const now = new Date();
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return `${calendarDateInTz(now, zone)}T${time}`;
}

/** "Add Task" and "Add Activity Log" in the head of the Tasks & Activities page. */
export function TaskActions({ accountNumber, who, today, zone }: { accountNumber: string; who: string; today: string; zone: string }) {
  const [open, setOpen] = useState<Open>(null);
  const { tell, note } = useNotice();
  const close = () => setOpen(null), saved = (message: string) => { close(); tell(message); };
  return <>
    <Button variant="text" onClick={() => setOpen({ kind: "task" })}>Add Task</Button>
    <Button variant="text" onClick={() => setOpen({ kind: "activity", now: nowOnClock(zone) })}>Add Activity Log</Button>
    {open?.kind === "task" && <AddTaskDialog accountNumber={accountNumber} who={who} today={today} onClose={close} onSaved={saved} />}
    {open?.kind === "activity" && <AddActivityDialog accountNumber={accountNumber} who={who} now={open.now} onClose={close} onSaved={saved} />}
    {note}
  </>;
}

/**
 * What there is to do for a customer and what has happened with them: a column beside the board, where each shows its
 * first few, or the whole Tasks & Activities page.
 */
export default function TasksAndActivities({ accountNumber, who, tasks, activities, today, zone, placement }: {
  accountNumber: string; who: string; tasks: CustomerTask[]; activities: CustomerActivity[]; today: string; zone: string; placement: "column" | "page";
}) {
  const [open, setOpen] = useState<Open>(null);
  const [finishedOpen, setFinishedOpen] = useKeptOpen("finished-tasks", false);
  const { tell, note } = useNotice();
  const full = placement === "page";
  const close = () => setOpen(null);
  const saved = (message: string) => { close(); tell(message); };
  const todo = tasks.filter(task => task.done === null), done = tasks.filter(task => task.done !== null);
  const cut = <T,>(items: readonly T[]) => full ? items : items.slice(0, COLUMN_ITEMS);
  const card = (task: CustomerTask) => <TaskCard key={task.id} task={task} today={today} full={full} onDone={() => setOpen({ kind: "finish", task })} />;
  const more = (count: number, what: string) => !full && count > COLUMN_ITEMS
    && <Link className={styles.moreLink} href={customerHref(accountNumber, "tasks")}>View all {count} {what}</Link>;
  return (
    <div className={full ? styles.lists : styles.column}>
      <section aria-label="Tasks">
        <div className={styles.listHead}><h2>Tasks{todo.length > 0 && <span className={styles.count}>{todo.length}</span>}</h2>
          {!full && <Button onClick={() => setOpen({ kind: "task" })} title="Add a task"><Plus size={13} aria-hidden />Add<span className="sr-only"> Task</span></Button>}</div>
        {todo.length === 0 ? <p className={styles.nothing}>No tasks to do.</p> : <ul className={styles.cards}>{cut(todo).map(card)}</ul>}
        {more(todo.length, "tasks")}
        {full && done.length > 0 && <details className={styles.finished} open={finishedOpen} onToggle={event => setFinishedOpen(event.currentTarget.open)}><summary>Finished Tasks ({done.length})</summary><ul className={styles.cards}>{done.map(card)}</ul></details>}
      </section>
      <section aria-label="Activity Log">
        <div className={styles.listHead}><h2>Activity Log</h2>
          {!full && <Button onClick={() => setOpen({ kind: "activity", now: nowOnClock(zone) })} title="Add an activity"><Plus size={13} aria-hidden />Add<span className="sr-only"> Activity Log</span></Button>}</div>
        {activities.length === 0 ? <p className={styles.nothing}>No activity has been logged.</p>
          : <ul className={styles.cards}>{cut(activities).map(activity => <ActivityCard key={activity.id} activity={activity} zone={zone} full={full} />)}</ul>}
        {more(activities.length, "activities")}
      </section>
      {open?.kind === "task" && <AddTaskDialog accountNumber={accountNumber} who={who} today={today} onClose={close} onSaved={saved} />}
      {open?.kind === "activity" && <AddActivityDialog accountNumber={accountNumber} who={who} now={open.now} onClose={close} onSaved={saved} />}
      {open?.kind === "finish" && <FinishTaskDialog accountNumber={accountNumber} task={open.task} onClose={close} onSaved={saved} />}
      {note}
    </div>
  );
}
