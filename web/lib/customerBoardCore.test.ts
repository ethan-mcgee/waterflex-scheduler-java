import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_CARDS, BOARD_COOKIE, boardCookie, boardLayout, DEFAULT_BOARD, moveCard, rememberedBoard } from "./customerBoardCore";

const value = (cookie: string) => cookie.slice(BOARD_COOKIE.length + 1).split(";")[0];

test("a board is remembered as it was chosen", () => {
  const board = moveCard(DEFAULT_BOARD, 3, 0).map(card => card.key === "map" ? { ...card, shown: false } : card);
  assert.deepEqual(rememberedBoard(value(boardCookie(board))), board);
  assert.equal(board[0]?.key, "work-orders");
});

test("no cookie, or one that names no card, is the design's board", () => {
  assert.deepEqual(rememberedBoard(undefined), DEFAULT_BOARD);
  assert.deepEqual(rememberedBoard(""), DEFAULT_BOARD);
  assert.deepEqual(rememberedBoard("nonsense.!more"), DEFAULT_BOARD);
});

test("an old cookie loses no card: unknown and repeated ones are dropped, missing ones shown at the end", () => {
  const board = rememberedBoard("map.!services.gone.map");
  assert.deepEqual(board.slice(0, 2), [{ key: "map", shown: true }, { key: "services", shown: false }]);
  assert.equal(board.length, BOARD_CARDS.length);
  assert.ok(board.slice(2).every(card => card.shown));
});

test("a card moves both ways, and a move off the board changes nothing", () => {
  const keys = (board: readonly { key: string }[]) => board.slice(0, 3).map(card => card.key);
  assert.deepEqual(keys(moveCard(DEFAULT_BOARD, 0, 2)), ["balances", "deliveries", "services"]);
  assert.deepEqual(keys(moveCard(DEFAULT_BOARD, 2, 0)), ["deliveries", "services", "balances"]);
  assert.deepEqual(moveCard(DEFAULT_BOARD, 0, -1), DEFAULT_BOARD);
  assert.deepEqual(moveCard(DEFAULT_BOARD, 0, BOARD_CARDS.length), DEFAULT_BOARD);
  assert.deepEqual(moveCard(DEFAULT_BOARD, 99, 0), DEFAULT_BOARD);
});

test("half cards share a row in pairs, and one without a partner takes the whole row", () => {
  const wide = (cookie: string) => boardLayout(rememberedBoard(cookie).map((card, index) => ({ ...card, shown: card.shown && index < cookie.split(".").length })))
    .map(card => `${card.key}${card.wide ? "" : "/2"}`);
  assert.deepEqual(boardLayout(DEFAULT_BOARD).filter(card => !card.wide).map(card => card.key), ["deliveries", "work-orders", "invoices", "equipment"]);
  assert.deepEqual(wide("work-orders.map.invoices"), ["work-orders", "map", "invoices"]);
  assert.deepEqual(wide("work-orders.invoices.equipment"), ["work-orders/2", "invoices/2", "equipment"]);
  assert.deepEqual(wide("deliveries.!work-orders.map"), ["deliveries", "map"]);
});
