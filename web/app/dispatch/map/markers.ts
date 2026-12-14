import styles from "@/app/dispatch/dispatch.module.css";

/**
 * DOM elements for the board's map markers; MapLibre positions them, and CSS-module classes style them. Data attributes
 * name what a marker is (data-stop-marker, data-home-marker, data-dimmed), so nothing outside the stylesheet depends on class names.
 */

const DEPOT_ICON = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z"></path><path d="M6 18h12M6 14h12"></path><rect x="6" y="10" width="12" height="12"></rect></svg>';

function className(...names: Array<string | false | undefined>): string {
  return names.filter((name): name is string => typeof name === "string" && name.length > 0).join(" ");
}

/** A visit: white circle, technician-color ring and the 1-based stop number; a changed visit gets a brand ring. */
export function stopMarkerElement(stopNumber: number, color: string, label: string, options: { changed: boolean; dimmed: boolean; onSelect?: () => void }): HTMLElement {
  const element = document.createElement(options.onSelect ? "button" : "span");
  if (element instanceof HTMLButtonElement) element.type = "button";
  element.className = className(styles.stopMarker, options.changed && styles.stopMarkerChanged, options.dimmed && styles.markerDimmed);
  element.dataset.stopMarker = String(stopNumber);
  if (options.dimmed) element.dataset.dimmed = "";
  element.style.borderColor = color;
  element.textContent = String(stopNumber);
  element.setAttribute("aria-label", label);
  element.title = label;
  const select = options.onSelect;
  if (select) element.addEventListener("click", event => { event.stopPropagation(); select(); });
  return element;
}

/**
 * A technician's home: their initials on a circle in their color, or their photo ringed in it. MapLibre's popup makes it focusable and opens the
 * technician's name on a click, Enter or Space, so it is a span with a button role rather than a button, whose own
 * Enter click would close the popup it had just opened.
 */
export function homeMarkerElement(initials: string, color: string, label: string, dimmed: boolean, photoUrl: string | null = null): HTMLElement {
  const element = document.createElement("span");
  element.className = className(styles.homeMarker, dimmed && styles.markerDimmed, photoUrl !== null && styles.homeMarkerPhoto);
  element.dataset.homeMarker = initials;
  if (dimmed) element.dataset.dimmed = "";
  element.style.background = color;
  element.textContent = initials;
  if (photoUrl !== null) {
    // The photo is the marker's background, so the label and popup stay as they are; a photo that fails to load leaves the initials.
    element.dataset.homePhoto = "";
    // Inline, after the color: the background shorthand above resets size and position, which a class could not undo.
    element.style.backgroundImage = `url(${JSON.stringify(photoUrl)})`;
    element.style.backgroundSize = "cover";
    element.style.backgroundPosition = "center";
    element.style.boxShadow = `0 0 0 2px ${color}, 0 0 0 4px #ffffff`;
    const probe = new Image();
    probe.addEventListener("error", () => {
      element.className = className(styles.homeMarker, dimmed && styles.markerDimmed);
      delete element.dataset.homePhoto;
      element.style.backgroundImage = "";
      element.style.boxShadow = "";
    });
    probe.src = photoUrl;
  }
  element.setAttribute("role", "button");
  element.setAttribute("aria-label", label);
  element.title = label;
  return element;
}

/** A depot: navy square with a white warehouse. */
export function depotMarkerElement(label: string): HTMLElement {
  const element = document.createElement("span");
  element.className = styles.depotMarker ?? "";
  element.innerHTML = DEPOT_ICON;
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", label);
  element.title = label;
  return element;
}
