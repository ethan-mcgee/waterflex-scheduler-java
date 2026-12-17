"use client";

import Image from "next/image";
import { useState, type CSSProperties, type ReactNode } from "react";

/** The photo's own round clip, so a badge on the avatar (a change count) can still sit outside the circle. */
const CLIP: CSSProperties = { position: "absolute", inset: 0, overflow: "hidden", borderRadius: "50%" };

/**
 * A technician's photo filling its avatar circle, whose parent is positioned. Without a photo, or when it
 * fails to load, the fallback (their initials) shows instead. Unoptimized: the photo is already a small square, and
 * Next's image optimizer fetches it without the client cookie the photo route needs.
 */
export default function AvatarPhoto({ src, fallback }: { src: string | null; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src === null || failed === src) return fallback;
  return <span style={CLIP} data-avatar-photo>
    <Image src={src} alt="" fill unoptimized sizes="64px" draggable={false} style={{ objectFit: "cover" }} onError={() => setFailed(src)} />
  </span>;
}
