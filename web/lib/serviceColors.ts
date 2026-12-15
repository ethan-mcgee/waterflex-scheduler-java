import { reasonCodeGroup } from "./reasonCodeGroups";

/**
 * The color each service is drawn in on the schedule: the card's edge, its tint, its border, its text, and the lighter
 * shade its drive time takes. A color belongs to a reason code group (the code's first character, so R01 and R11 share
 * one), and groups take colors in their order, so a service keeps its color from week to week and on every screen;
 * past the palette's length the colors repeat.
 */

export interface ServiceColor { color: string; tint: string; border: string; text: string; drive: string }

const PALETTE: ReadonlyArray<Omit<ServiceColor, "drive">> = [
  { color: "#2563eb", tint: "#eff6ff", border: "#bfdbfe", text: "#172554" },
  { color: "#0d9488", tint: "#f0fdfa", border: "#99f6e4", text: "#134e4a" },
  { color: "#d97706", tint: "#fffbeb", border: "#fde68a", text: "#78350f" },
  { color: "#7c3aed", tint: "#f5f3ff", border: "#ddd6fe", text: "#2e1065" },
  { color: "#e11d48", tint: "#fff1f2", border: "#fecdd3", text: "#881337" },
  { color: "#4f46e5", tint: "#eef2ff", border: "#c7d2fe", text: "#1e1b4b" },
  { color: "#059669", tint: "#ecfdf5", border: "#a7f3d0", text: "#064e3b" },
  { color: "#ea580c", tint: "#fff7ed", border: "#fed7aa", text: "#7c2d12" },
  { color: "#0891b2", tint: "#ecfeff", border: "#a5f3fc", text: "#164e63" },
  { color: "#475569", tint: "#f8fafc", border: "#cbd5e1", text: "#0f172a" },
];

/** How strongly a drive band shows its service color over the card's tint. */
const DRIVE_OPACITY = 0.3;

function rgba(hex: string, alpha: number): string {
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`;
}

/** The color of every service code, its group's. Duplicate codes are refused: each code names one service. */
export function serviceColors(codes: readonly string[]): Map<string, ServiceColor> {
  if (new Set(codes).size !== codes.length) throw new Error("Service codes must be unique to be given colors");
  const groups = [...new Set(codes.map(reasonCodeGroup))].sort();
  const colorOfGroup = new Map(groups.map((group, index) => {
    const base = PALETTE[index % PALETTE.length];
    if (base === undefined) throw new Error("The service palette is empty");
    return [group, { ...base, drive: rgba(base.color, DRIVE_OPACITY) }] as const;
  }));
  return new Map(codes.map(code => {
    const color = colorOfGroup.get(reasonCodeGroup(code));
    if (color === undefined) throw new Error(`Reason code group of ${code} has no color`);
    return [code, color];
  }));
}

/** The color of one service, which must be in the map: a missing service is a loading mistake, never a default color. */
export function colorOf(colors: ReadonlyMap<string, ServiceColor>, code: string): ServiceColor {
  const color = colors.get(code);
  if (color === undefined) throw new Error(`Service ${code} has no schedule color`);
  return color;
}
