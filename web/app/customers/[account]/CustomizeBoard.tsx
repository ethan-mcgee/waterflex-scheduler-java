"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, GripVertical, LayoutDashboard } from "lucide-react";
import { Button } from "@/app/portal/ui";
import { BOARD_CARDS, boardCard, boardCookie, boardLayout, DEFAULT_BOARD, moveCard, type BoardChoice } from "@/lib/customerBoardCore";
import { Modal } from "../Modal";
import styles from "../customers.module.css";

function keepBoard(board: readonly BoardChoice[]) { document.cookie = boardCookie(board); }

function BoardSettings({ board, onClose }: { board: readonly BoardChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<BoardChoice[]>([...board]);
  const [dragged, setDragged] = useState<number | null>(null);
  const move = (from: number, to: number) => setDraft(current => moveCard(current, from, to));
  const save = () => { keepBoard(draft); onClose(); router.refresh(); };
  const wide = new Map(boardLayout(draft).map(card => [card.key, card.wide]));
  const show = (key: BoardChoice["key"], shown: boolean) => setDraft(current => current.map(item => item.key === key ? { ...item, shown } : item));
  return (
    <Modal title="Customize Board" note="The choice is kept in this browser and used for every customer's board." onClose={onClose} size="wide">
      <fieldset className={styles.cardChoices}><legend>Select Cards to Display on Customer Board</legend>
        {BOARD_CARDS.map(({ key, label }) => <label key={key} className={styles.check}><input type="checkbox" checked={draft.some(item => item.key === key && item.shown)} onChange={event => show(key, event.target.checked)} />{label}</label>)}
      </fieldset>
      <p className={styles.dialogNote}>Drag the cards into order, or move them with their arrows.</p>
      <div className={styles.boardPreview}>
      <p>Customer Main Info</p>
      <ol className={styles.boardCards}>
        {draft.map((choice, index) => {
          const { label } = boardCard(choice.key);
          return <li key={choice.key} data-board-card={choice.key} data-dragged={dragged === index ? "" : undefined} data-hidden={choice.shown ? undefined : ""} data-wide={wide.get(choice.key) === false ? undefined : ""} draggable
            onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", choice.key); setDragged(index); }}
            onDragOver={event => { if (dragged === null) return; event.preventDefault(); if (dragged !== index) { move(dragged, index); setDragged(index); } }}
            onDrop={event => event.preventDefault()} onDragEnd={() => setDragged(null)}>
            <GripVertical size={15} aria-hidden />
            <span>{label}{!choice.shown && <small>Hidden</small>}</span>
            <button type="button" className={styles.iconButton} aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={14} aria-hidden /></button>
            <button type="button" className={styles.iconButton} aria-label={`Move ${label} down`} disabled={index === draft.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={14} aria-hidden /></button>
          </li>;
        })}
      </ol>
      <p>Tasks & Activity Log</p>
      </div>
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
