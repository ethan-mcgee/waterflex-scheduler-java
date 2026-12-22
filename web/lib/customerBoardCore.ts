/*
 * The customer board's cards: which are shown and in what order. The portal has no logins yet, so the choice is kept in
 * this browser, in a cookie the server reads, so the board is drawn right the first time.
 */

export const BOARD_CARDS = [
  { key: "services", label: "Services", width: "full" },
  { key: "balances", label: "Balances", width: "full" },
  { key: "deliveries", label: "Deliveries", width: "half" },
  { key: "work-orders", label: "Work Orders", width: "half" },
  { key: "map", label: "Map", width: "full" },
  { key: "transactions", label: "Transactions", width: "full" },
  { key: "invoices", label: "Invoices", width: "half" },
  { key: "equipment", label: "Equipment", width: "half" },
] as const;
export type BoardCard = (typeof BOARD_CARDS)[number]["key"];

export interface BoardChoice { key: BoardCard; shown: boolean }

export const DEFAULT_BOARD: readonly BoardChoice[] = BOARD_CARDS.map(card => ({ key: card.key, shown: true }));

export function boardCard(key: BoardCard): (typeof BOARD_CARDS)[number] {
  const card = BOARD_CARDS.find(item => item.key === key);
  if (card === undefined) throw new Error(`Unknown board card ${key}`);
  return card;
}

export const BOARD_COOKIE = "wf_customer_board";
const YEAR_S = 365 * 24 * 60 * 60;

/**
 * The board a cookie describes: its cards in order, a hidden one marked with "!". A card it does not know is dropped
 * and one it does not name (added to the portal since) is shown at the end, so an old cookie never loses a card.
 */
export function rememberedBoard(raw: string | undefined): BoardChoice[] {
  const chosen: BoardChoice[] = [];
  for (const part of (raw ?? "").split(".")) {
    const shown = !part.startsWith("!");
    const card = BOARD_CARDS.find(item => item.key === (shown ? part : part.slice(1)));
    if (card !== undefined && !chosen.some(item => item.key === card.key)) chosen.push({ key: card.key, shown });
  }
  if (chosen.length === 0) return [...DEFAULT_BOARD];
  return [...chosen, ...DEFAULT_BOARD.filter(card => !chosen.some(item => item.key === card.key))];
}

/** The `document.cookie` assignment that keeps a board for a year in this browser. */
export function boardCookie(board: readonly BoardChoice[]): string {
  return `${BOARD_COOKIE}=${board.map(card => `${card.shown ? "" : "!"}${card.key}`).join(".")}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax`;
}

/** The board with one card moved to another's place, the ones between shifting along. */
export function moveCard(board: readonly BoardChoice[], from: number, to: number): BoardChoice[] {
  const moved = board[from];
  if (moved === undefined || to < 0 || to >= board.length) return [...board];
  const rest = board.filter((_, index) => index !== from);
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

/**
 * The shown cards in order, each with the width it is drawn at. A half-width card takes half a row only beside another
 * one; with no partner next to it, it takes the whole row, so no order leaves a hole in the board.
 */
export function boardLayout(board: readonly BoardChoice[]): { key: BoardCard; wide: boolean }[] {
  const shown = board.filter(card => card.shown).map(card => ({ key: card.key, half: boardCard(card.key).width === "half" }));
  const laid: { key: BoardCard; wide: boolean }[] = [];
  for (let index = 0; index < shown.length; index += 1) {
    const card = shown[index], partner = shown[index + 1];
    if (card === undefined) break;
    const paired = card.half && partner !== undefined && partner.half;
    laid.push({ key: card.key, wide: !paired });
    if (paired) { laid.push({ key: partner.key, wide: false }); index += 1; }
  }
  return laid;
}
