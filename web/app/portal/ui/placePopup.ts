const GAP = 6, EDGE = 8;

/**
 * Puts a popup that is about to show under `anchor`; where that does not fit the window, beside `beside`, so that
 * neither is covered. It is measured before it shows, so it never appears in one place and jumps to another.
 */
export function placePopup(popup: HTMLElement, anchor: Element, beside: Element = anchor) {
  popup.style.display = "block";
  const { width, height } = popup.getBoundingClientRect(), side = beside.getBoundingClientRect(), over = anchor.getBoundingClientRect();
  popup.style.removeProperty("display");
  const under = side.bottom + GAP, fits = under + height + EDGE <= window.innerHeight, left = fits ? over.left : side.right + GAP;
  popup.style.top = `${fits ? under : Math.max(EDGE, window.innerHeight - height - EDGE)}px`;
  popup.style.left = `${Math.max(EDGE, Math.min(left, document.documentElement.clientWidth - width - EDGE))}px`;
}
