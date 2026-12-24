import { expect, type Page } from "./portalTest";
import type { PrismaClient } from "@prisma/client";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { bookingColumns, routingColumns, type BookingSettingsInput, type RoutingSettingsInput } from "../lib/clientSettings";

/** What the browser tests of Optimizer Settings share: settings to start from, and what makes a page of it fit a window. */

export const BOOKING: BookingSettingsInput = { offerLimit: 4, windowHours: 4, regularWindowThreshold: 2, horizonMode: "FIXED", bookingHorizonWeekdays: 10, horizonLeadWeekdays: 2, horizonFullPercent: 80 };
export const ROUTING: RoutingSettingsInput = { regularHourly: "32", overtimeHourly: "48", mileagePerMile: "0.67", fairnessBudgetPercent: "2", travelBufferPercent: "20", travelBufferMinutes: 5,
  arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60, dailySearch: "TABU_KOPT", costSearchSeconds: 60, fairnessSearchSeconds: 30, unimprovedSearchSeconds: null };

/** The test client's settings as another person would save them, each section under its next version. */
export async function saveBooking(prisma: PrismaClient, settings: Partial<BookingSettingsInput> = {}) {
  await prisma.clientSolverSettings.update({ where: { clientId: DEFAULT_CLIENT_ID }, data: { ...bookingColumns({ ...BOOKING, ...settings }), bookingVersion: { increment: 1 }, bookingSavedAt: new Date() } });
}
export async function saveRouting(prisma: PrismaClient, settings: Partial<RoutingSettingsInput> = {}) {
  await prisma.clientSolverSettings.update({ where: { clientId: DEFAULT_CLIENT_ID }, data: { ...routingColumns({ ...ROUTING, ...settings }), routingVersion: { increment: 1 }, routingSavedAt: new Date() } });
}

/** The client's settings as they are now, to put back once a test that changes them ends. */
export async function keepSettings(prisma: PrismaClient): Promise<() => Promise<void>> {
  const { clientId, ...columns } = await prisma.clientSolverSettings.findUniqueOrThrow({ where: { clientId: DEFAULT_CLIENT_ID } });
  return async () => { await prisma.clientSolverSettings.update({ where: { clientId }, data: columns }); };
}

export type OptimizerTab = "booking" | "routing" | "lunch" | "overnight";
export async function openOptimizer(page: Page, tab: OptimizerTab = "booking") {
  await page.goto(`/settings/optimizer?tab=${tab}`);
  await expect(page.getByRole("tab", { selected: true })).toHaveId(`optimizer-${tab}-tab`);
  await page.evaluate(async () => { await document.fonts.ready; });
}

/** Types a field's whole text anew. It is entered first, as a person does: an amount drops its "$" then. */
export async function fill(page: Page, label: string, text: string) {
  const field = page.getByRole("textbox", { name: label, exact: true });
  await field.focus();
  await field.fill(text);
}

/** How far the page can scroll each way, and any part of it that scrolls by itself. */
export const scrolls = (page: Page) => page.evaluate(() => {
  const root = document.scrollingElement;
  if (root === null) throw new Error("Expected a scrolling element");
  const inside = [...document.querySelectorAll("main *")].filter(part => part.closest("[popover]") === null && ["auto", "scroll"].includes(getComputedStyle(part).overflowY) && part.scrollHeight > part.clientHeight + 1);
  return { down: root.scrollHeight - window.innerHeight, across: root.scrollWidth - window.innerWidth, inside: inside.map(part => part.className) };
});
export const NO_SCROLL = { down: 0, across: 0, inside: [] };

/** The "Was" notes that something else is drawn over: the next field, its name, or an example's title. */
export const covered = (page: Page) => page.evaluate(() => [...document.querySelectorAll("main [data-field] [id$='-was']")].filter(note => note.checkVisibility()).filter(note => {
  const box = note.getBoundingClientRect(), own = note.closest("[data-field]");
  return [...document.querySelectorAll("main [data-field] label, main [data-field] input, main [data-field] select, main [role=group] > h3")].filter(part => part.checkVisibility() && part.closest("[data-field]") !== own).some(part => {
    const other = part.getBoundingClientRect();
    return box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom;
  });
}).map(note => note.textContent));

/**
 * The texts and fields a page cuts off: a text wider than a box that hides what runs over it, a bar or a card that is
 * shorter than its text, a field's text that runs past the field, and anything that leaves its section. It looks at the
 * page as it is and with wider text, so what it finds does not depend on the computer.
 */
export async function cutOff(page: Page): Promise<string[]> {
  const asDrawn = await cut(page), wider = await widerText(page, () => cut(page));
  return [...new Set([...asDrawn, ...wider])];
}
const cut = (page: Page) => page.evaluate(() => {
  const main = document.querySelector("main");
  if (main === null) throw new Error("Expected the page's main part");
  const cut = new Set<string>(), shown = (part: Element) => part.closest(".sr-only, [popover], option") === null && part.checkVisibility({ visibilityProperty: true });
  const inside = (part: DOMRect, of: DOMRect) => part.left >= of.left - 1 && part.right <= of.right + 1 && part.top >= of.top - 1 && part.bottom <= of.bottom + 1;
  const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    const parent = node.parentElement, text = node.textContent?.trim() ?? "";
    if (parent === null || text === "" || !shown(parent)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect(), beside = parent.closest("[data-beside]");
    for (let holder: Element | null = parent; holder !== null && holder !== main; holder = holder.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(holder), hides = overflowX !== "visible" || overflowY !== "visible";
      if (!hides && !holder.matches("section, b, button, label, [role=cell]")) continue;
      if (holder !== beside && !inside(box, holder.getBoundingClientRect())) cut.add(text);
    }
  }
  for (const input of main.querySelectorAll("input")) if (shown(input) && input.scrollWidth > input.clientWidth) cut.add(`the field with ${input.value}`);
  for (const field of main.querySelectorAll("section [data-field]")) {
    const section = field.closest("section");
    if (section !== null && shown(field) && !inside(field.getBoundingClientRect(), section.getBoundingClientRect())) cut.add(`the field ${field.textContent}`);
  }
  return [...cut];
});

/**
 * What `look` finds while the page's text is wider than its font says: 12% up to 11 px, and 8% above. Linux moves each
 * letter to a whole pixel, which draws text up to 6% wider than macOS does and the smallest up to 9%, so a text that fits
 * one computer with nothing to spare is cut off or takes a second line on another; this adds only what is missing of it.
 */
export async function widerText<T>(page: Page, look: () => Promise<T>): Promise<T> {
  await page.evaluate(() => {
    const drawing = document.createElement("canvas").getContext("2d");
    if (drawing === null) throw new Error("Expected a canvas to measure text with");
    for (const part of document.querySelectorAll<HTMLElement>("main :not(svg, svg *), [data-section-menu] a")) {
      const text = part instanceof HTMLInputElement ? part.value : [...part.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent ?? "").join("").trim();
      if (text === "") continue;
      const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(part);
      drawing.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      const width = (rendering: CanvasTextRendering) => { drawing.textRendering = rendering; return drawing.measureText(text).width; };
      part.style.letterSpacing = `${Math.max(0, width("geometricPrecision") * (parseFloat(fontSize) > 11 ? 1.08 : 1.12) - width("auto")) / text.length}px`;
      part.dataset.widerText = "";
    }
  });
  try { return await look(); }
  finally {
    await page.evaluate(() => { for (const part of document.querySelectorAll<HTMLElement>("[data-wider-text]")) { part.style.removeProperty("letter-spacing"); if (part.getAttribute("style") === "") part.removeAttribute("style"); delete part.dataset.widerText; } });
  }
}
