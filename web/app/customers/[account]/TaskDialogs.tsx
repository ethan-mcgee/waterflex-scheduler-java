"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/contracts";
import { recordAdded, taskFinished } from "@/lib/customerContracts";
import { ACTIVITY_TYPES, draftRepeat, MAX_NOTE, MAX_STAFF_NAME, MAX_SUBJECT, nextTaskDue, repeatText, TASK_TYPES, taskProblem, type TaskDraft } from "@/lib/customerTasksCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { sameDraft } from "@/lib/syncedDraftCore";
import type { CustomerTask } from "@/lib/customers";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { customerApi, rememberStaffName, send, staffName } from "../browser";
import { CheckField, ChoiceField, InputField, NoteField } from "../fields";
import { Modal, ModalForm, QuitConfirm } from "../Modal";
import styles from "../customers.module.css";

const asOptions = <T extends string>(values: readonly T[]) => values.map(value => ({ value, label: value }));
const UNITS = [{ value: "WEEK", label: "Week(s)" }, { value: "MONTH", label: "Month(s)" }] as const;
const NEW_TASK: TaskDraft = { type: "Reminder", assignee: "", dueDate: "", subject: "", description: "", repeats: false, count: "1", unit: "MONTH" };

/** The task as the portal takes it; only for a draft `taskProblem` passes. */
function taskBody(draft: TaskDraft) {
  const repeat = draftRepeat(draft);
  if (repeat === "invalid") throw new Error("The task's repeat was not checked before it was sent");
  return { type: draft.type, assignee: draft.assignee, dueDate: draft.dueDate, subject: draft.subject, description: draft.description, repeat };
}

function TaskFields({ draft, onChange }: { draft: TaskDraft; onChange: (draft: TaskDraft) => void }) {
  const set = (changed: Partial<TaskDraft>) => onChange({ ...draft, ...changed });
  return <>
    <ChoiceField label="Task Type" value={draft.type} options={asOptions(TASK_TYPES)} onChange={type => set({ type })} />
    <InputField label="Employee to Assign Task (Optional)" value={draft.assignee} maxLength={MAX_STAFF_NAME} onChange={assignee => set({ assignee })} />
    <InputField label="Due Date" type="date" value={draft.dueDate} required onChange={dueDate => set({ dueDate })} />
    <InputField label="Subject" value={draft.subject} maxLength={MAX_SUBJECT} required onChange={subject => set({ subject })} />
    <NoteField label="Task Description (Optional)" value={draft.description} maxLength={MAX_NOTE} onChange={description => set({ description })} />
    <CheckField label="Make This Task Recurring" checked={draft.repeats} onChange={repeats => set({ repeats })} />
    {draft.repeats && <div className={styles.fieldPair}>
      <InputField label="Repeat Every" value={draft.count} inputMode="numeric" maxLength={2} required onChange={count => set({ count })} />
      <ChoiceField label="Frequency" value={draft.unit} options={UNITS} onChange={unit => set({ unit })} />
    </div>}
  </>;
}

const YOUR_NAME = "Your Name";

/** A form's saving state: one save at a time, the page held still while it is out, and its refusal shown. */
function useSaving() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const save = async (author: string, problem: string | null, action: () => Promise<void>) => {
    if (problem !== null || author.trim() === "") { setError(problem ?? "Enter your name."); return; }
    setBusy(true);
    setError(null);
    try {
      await action();
      rememberStaffName(author);
      refresh();
    } catch (cause) {
      setError(errorMessage(cause, "It could not be saved. Try again."));
      setBusy(false);
    }
  };
  return { busy, error, save };
}

interface DialogProps { accountNumber: string; who: string; onClose: () => void; onSaved: (message: string) => void }

export function AddTaskDialog({ accountNumber, who, onClose, onSaved }: DialogProps) {
  const [draft, setDraft] = useState(NEW_TASK);
  const [author, setAuthor] = useState(staffName);
  const [quitting, setQuitting] = useState(false);
  const { busy, error, save } = useSaving();
  const leave = () => { if (busy) return; if (sameDraft(draft, NEW_TASK)) onClose(); else setQuitting(true); };
  return (
    <Modal title="Add Task" note={who} onClose={leave}>
      <ModalForm action="Save" busy={busy} error={error} onCancel={leave} onSubmit={() => void save(author, taskProblem(draft), async () => {
        await send(customerApi(accountNumber, "tasks"), "POST", { task: taskBody(draft), createdBy: author }, recordAdded);
        onSaved("The task was added.");
      })}>
        <TaskFields draft={draft} onChange={setDraft} />
        <InputField label={YOUR_NAME} value={author} maxLength={MAX_STAFF_NAME} autoComplete="name" required onChange={setAuthor} />
      </ModalForm>
      {quitting && <QuitConfirm title="Quit adding this task?" stay="Continue Adding Task" onStay={() => setQuitting(false)} onQuit={onClose} />}
    </Modal>
  );
}

interface ActivityDraft { occurredAt: string; type: (typeof ACTIVITY_TYPES)[number]; callerName: string; description: string }

/** Logs what happened. `now` is this moment on the client's clock, "2026-12-21T18:00", which the time starts at. */
export function AddActivityDialog({ accountNumber, who, now, onClose, onSaved }: DialogProps & { now: string }) {
  const [first] = useState<ActivityDraft>({ occurredAt: now, type: "Phone Call", callerName: "", description: "" });
  const [draft, setDraft] = useState(first);
  const [task, setTask] = useState<TaskDraft | null>(null);
  const [author, setAuthor] = useState(staffName);
  const [quitting, setQuitting] = useState(false);
  const { busy, error, save } = useSaving();
  const set = (changed: Partial<ActivityDraft>) => setDraft(current => ({ ...current, ...changed }));
  const leave = () => { if (busy) return; if (sameDraft(draft, first) && task === null) onClose(); else setQuitting(true); };
  const problem = draft.occurredAt === "" ? "Enter the date and time of the activity." : draft.description.trim() === "" ? "Describe the activity." : task === null ? null : taskProblem(task);
  return (
    <Modal title="Add Activity Log" note={who} onClose={leave}>
      <ModalForm action="Save" busy={busy} error={error} onCancel={leave} onSubmit={() => void save(author, problem, async () => {
        await send(customerApi(accountNumber, "activities"), "POST", { ...draft, occurredAt: draft.occurredAt.slice(0, 16), createdBy: author, task: task === null ? null : taskBody(task) }, recordAdded);
        onSaved(task === null ? "The activity was logged." : "The activity was logged and its task was added.");
      })}>
        <InputField label="Activity Date and Time" type="datetime-local" value={draft.occurredAt} required onChange={occurredAt => set({ occurredAt })} />
        <ChoiceField label="Activity Type" value={draft.type} options={asOptions(ACTIVITY_TYPES)} onChange={type => set({ type })} />
        <InputField label="Caller Name (Optional)" value={draft.callerName} maxLength={MAX_STAFF_NAME} onChange={callerName => set({ callerName })} />
        <NoteField label="Activity Description" value={draft.description} maxLength={MAX_NOTE} required onChange={description => set({ description })} />
        <CheckField label="Add Task" checked={task !== null} onChange={checked => setTask(checked ? NEW_TASK : null)} />
        {task !== null && <fieldset className={styles.taskPart}><legend>Task</legend><TaskFields draft={task} onChange={setTask} /></fieldset>}
        <InputField label={YOUR_NAME} value={author} maxLength={MAX_STAFF_NAME} autoComplete="name" required onChange={setAuthor} />
      </ModalForm>
      {quitting && <QuitConfirm title="Quit adding this activity?" stay="Continue Adding Activity" onStay={() => setQuitting(false)} onQuit={onClose} />}
    </Modal>
  );
}

/** Marks a task done, saying first when a repeating one comes due again. */
export function FinishTaskDialog({ accountNumber, task, onClose, onSaved }: Omit<DialogProps, "who"> & { task: CustomerTask }) {
  const [author, setAuthor] = useState(staffName);
  const { busy, error, save } = useSaving();
  const leave = () => { if (!busy) onClose(); };
  const next = task.repeat === null ? "" : ` It repeats ${repeatText(task.repeat).toLowerCase()}, so the next one will be due ${shortDate(nextTaskDue(task.dueDate, task.repeat))}.`;
  return (
    <Modal title="Mark Task Done" note={`“${task.subject}”, due ${shortDate(task.dueDate)}.${next}`} onClose={leave} size="narrow">
      <ModalForm action="Mark Done" busy={busy} error={error} onCancel={leave} onSubmit={() => void save(author, null, async () => {
        const { nextDueDate } = await send(customerApi(accountNumber, `tasks/${encodeURIComponent(task.id)}/done`), "POST", { completedBy: author }, taskFinished);
        onSaved(nextDueDate === null ? "The task is done." : `The task is done. The next one is due ${shortDate(nextDueDate)}.`);
      })}>
        <InputField label={YOUR_NAME} value={author} maxLength={MAX_STAFF_NAME} autoComplete="name" required onChange={setAuthor} />
      </ModalForm>
    </Modal>
  );
}
