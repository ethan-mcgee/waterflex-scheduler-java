"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, GripVertical, LayoutDashboard } from "lucide-react";
import { Button } from "@/app/portal/ui";
import { boardCard, boardCookie, DEFAULT_BOARD, moveCard, type BoardChoice } from "@/lib/customerBoardCore";
import { Modal } from "../Modal";
import styles from "../customers.module.css";

function keepBoard(board: readonly BoardChoice[]) { document.cookie = boardCookie(board); }

function BoardSettings({ board, onClose }: { board: readonly BoardChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<BoardChoice[]>([...board]);
  const [dragged, setDragged] = useState<number | null>(null);
  const move = (from: number, to: number) => setDraft(current => moveCard(current, from, to));
  const save = () => { keepBoard(draft); onClose(); router.refresh(); };
  return (
    <Modal title="Customize Board" note="Choose the cards to show on every customer's board, and drag them into order. The choice is kept in this browser." onClose={onClose}>
      <ol className={styles.boardCards}>
        {draft.map((choice, index) => {
          const { label } = boardCard(choice.key);
          return <li key={choice.key} data-board-card={choice.key} data-dragged={dragged === index ? "" : undefined} data-hidden={choice.shown ? undefined : ""} draggable
            onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", choice.key); setDragged(index); }}
            onDragOver={event => { if (dragged === null) return; event.preventDefault(); if (dragged !== index) { move(dragged, index); setDragged(index); } }}
            onDrop={event => event.preventDefault()} onDragEnd={() => setDragged(null)}>
            <GripVertical size={15} aria-hidden />
            <label><input type="checkbox" checked={choice.shown} onChange={event => { const shown = event.target.checked; setDraft(current => current.map(item => item.key === choice.key ? { ...item, shown } : item)); }} />{label}</label>
            <button type="button" className={styles.iconButton} aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={14} aria-hidden /></button>
            <button type="button" className={styles.iconButton} aria-label={`Move ${label} down`} disabled={index === draft.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={14} aria-hidden /></button>
          </li>;
        })}
      </ol>
      <div className={styles.formActions}>
        <Button variant="text" onClick={() => setDraft([...DEFAULT_BOARD])}>Restore Defaults</Button>
        <Button variant="text" onClick={onClose}>Cancel</Button>
        <Button onClick={save}>Save</Button>
      </div>
    </Modal>
  );
}

export default function CustomizeBoard({ board }: { board: readonly BoardChoice[] }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="text" onClick={() => setOpen(true)}><LayoutDashboard size={14} aria-hidden />Customize Board</Button>
    {open && <BoardSettings board={board} onClose={() => setOpen(false)} />}
  </>;
}
