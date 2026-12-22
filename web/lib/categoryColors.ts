/**
 * The colors a reason code category can have. A category keeps one of these by name, so every shade drawn from it (a
 * card's edge, tint, border, text and drive time, and a tag's fill) is one that reads well, on every page.
 */

export const CATEGORY_COLORS = ["blue", "teal", "amber", "violet", "rose", "indigo", "green", "orange", "cyan", "slate"] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

/** What each color is called where one is chosen. */
export const COLOR_LABELS: Readonly<Record<CategoryColor, string>> = {
  blue: "Blue", teal: "Teal", amber: "Amber", violet: "Violet", rose: "Rose", indigo: "Indigo", green: "Green", orange: "Orange", cyan: "Cyan", slate: "Slate",
};

export interface ServiceColor { color: string; tint: string; border: string; text: string; drive: string }

/** How strongly a drive band shows its service color over the card's tint. */
const DRIVE_OPACITY = 0.3;

function rgba(hex: string, alpha: number): string {
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`;
}

const shades = (color: string, tint: string, border: string, text: string): ServiceColor => ({ color, tint, border, text, drive: rgba(color, DRIVE_OPACITY) });

const PALETTE: Readonly<Record<CategoryColor, ServiceColor>> = {
  blue: shades("#2563eb", "#eff6ff", "#bfdbfe", "#172554"),
  teal: shades("#0d9488", "#f0fdfa", "#99f6e4", "#134e4a"),
  amber: shades("#d97706", "#fffbeb", "#fde68a", "#78350f"),
  violet: shades("#7c3aed", "#f5f3ff", "#ddd6fe", "#2e1065"),
  rose: shades("#e11d48", "#fff1f2", "#fecdd3", "#881337"),
  indigo: shades("#4f46e5", "#eef2ff", "#c7d2fe", "#1e1b4b"),
  green: shades("#059669", "#ecfdf5", "#a7f3d0", "#064e3b"),
  orange: shades("#ea580c", "#fff7ed", "#fed7aa", "#7c2d12"),
  cyan: shades("#0891b2", "#ecfeff", "#a5f3fc", "#164e63"),
  slate: shades("#475569", "#f8fafc", "#cbd5e1", "#0f172a"),
};

/** An uncategorized code's color: a gray no category can have, so it never reads as one. */
const UNCATEGORIZED = shades("#a3a3a3", "#fafafa", "#d4d4d4", "#404040");

/** The shades a code is drawn in: its category's, or gray for a code in none. */
export const serviceColor = (category: { color: CategoryColor } | null): ServiceColor => category === null ? UNCATEGORIZED : PALETTE[category.color];

const isCategoryColor = (value: string): value is CategoryColor => (CATEGORY_COLORS as readonly string[]).includes(value);

/** A stored color, which the database keeps to the ten above: any other is a mistake, never drawn as some default. */
export function categoryColor(value: string): CategoryColor {
  if (!isCategoryColor(value)) throw new Error(`Unknown reason code category color ${value}`);
  return value;
}

/** The color to offer for a new category: the first that no category has, or the one the fewest have. */
export function nextColor(used: readonly CategoryColor[]): CategoryColor {
  const count = (color: CategoryColor) => used.filter(item => item === color).length;
  return CATEGORY_COLORS.reduce((least, color) => count(color) < count(least) ? color : least);
}
