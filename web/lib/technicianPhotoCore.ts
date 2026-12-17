// A technician's profile photo: the rules the upload is held to, its address, and the crop editor's arithmetic. Pure,
// so the browser editor, the API route and the unit tests share one definition.

/** The only type a photo is stored as: the editor always exports a JPEG. */
export const PHOTO_CONTENT_TYPE = "image/jpeg";
/** The largest photo the API accepts. A 512 px JPEG at the editor's quality is far smaller. */
export const PHOTO_MAX_BYTES = 512 * 1024;
/** The side of the square the editor exports, large enough for the biggest avatar on a high density screen. */
export const PHOTO_SIZE_PX = 512;
/** How far past "just covers the circle" the editor lets a photo be zoomed. */
export const PHOTO_MAX_ZOOM = 4;

/** Where a technician's photo is served, versioned by when it last changed so it can be cached for good; null without one. */
export function photoUrl(technicianId: string, updatedAt: Date | null): string | null {
  if (updatedAt === null) return null;
  const version = updatedAt.getTime();
  if (!Number.isFinite(version)) throw new Error(`Invalid photo timestamp for technician ${technicianId}`);
  return `/api/technicians/${encodeURIComponent(technicianId)}/photo?v=${version}`;
}

/** Whether the bytes are a whole JPEG: its start-of-image marker first and its end-of-image marker last. */
export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

/**
 * Where the photo sits in the editor's square frame: `scale` frame pixels per image pixel, and the image's top left
 * corner at (`x`, `y`) in frame pixels. The circle is inscribed in the frame, so an image that covers the frame covers
 * the circle.
 */
export interface CropView { scale: number; x: number; y: number }

/** An image's natural size and the frame's side, all in pixels. */
export interface CropBox { width: number; height: number; frame: number }

function checked(box: CropBox): CropBox {
  for (const [name, value] of Object.entries(box))
    if (!Number.isFinite(value) || value <= 0) throw new Error(`Crop ${name} must be a positive number, got ${value}`);
  return box;
}

/** The smallest scale at which the image still covers the whole frame. */
export function coverScale(box: CropBox): number {
  const { width, height, frame } = checked(box);
  return frame / Math.min(width, height);
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The view moved back inside its limits: zoom between covering the frame and PHOTO_MAX_ZOOM times that, no gap inside the frame. */
export function clampView(view: CropView, box: CropBox): CropView {
  const cover = coverScale(box);
  const scale = clamp(view.scale, cover, cover * PHOTO_MAX_ZOOM);
  return {
    scale,
    x: clamp(view.x, box.frame - box.width * scale, 0),
    y: clamp(view.y, box.frame - box.height * scale, 0),
  };
}

/** The editor's opening view: the image just covering the frame, centered. */
export function initialView(box: CropBox): CropView {
  const scale = coverScale(box);
  return clampView({ scale, x: (box.frame - box.width * scale) / 2, y: (box.frame - box.height * scale) / 2 }, box);
}

/** The view dragged by (dx, dy) frame pixels. */
export function panView(view: CropView, dx: number, dy: number, box: CropBox): CropView {
  return clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, box);
}

/** The view zoomed to `scale`, keeping the image point under `focus` (frame pixels) where it is. */
export function zoomView(view: CropView, scale: number, focus: { x: number; y: number }, box: CropBox): CropView {
  const cover = coverScale(box);
  const next = clamp(scale, cover, cover * PHOTO_MAX_ZOOM);
  const ratio = next / view.scale;
  return clampView({ scale: next, x: focus.x - (focus.x - view.x) * ratio, y: focus.y - (focus.y - view.y) * ratio }, box);
}

/** The square of the source image, in image pixels, that the frame shows: what the exported photo is drawn from. */
export function sourceRect(view: CropView, box: CropBox): { x: number; y: number; size: number } {
  const { scale, x, y } = clampView(view, box);
  // (0 - x) rather than -x, so an image at the frame's edge starts at 0 rather than -0.
  return { x: (0 - x) / scale, y: (0 - y) / scale, size: box.frame / scale };
}
