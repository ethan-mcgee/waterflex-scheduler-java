import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampView, coverScale, initialView, isJpeg, panView, photoUrl, PHOTO_MAX_ZOOM, sourceRect, zoomView, type CropBox,
} from "./technicianPhotoCore";

const wide: CropBox = { width: 800, height: 400, frame: 200 };
const tall: CropBox = { width: 300, height: 900, frame: 300 };
const square: CropBox = { width: 1000, height: 1000, frame: 250 };

test("a photo's address carries its version, and a technician without one has none", () => {
  assert.equal(photoUrl("tech 1", new Date(1_700_000_000_000)), "/api/technicians/tech%201/photo?v=1700000000000");
  assert.equal(photoUrl("tech-1", null), null);
  assert.throws(() => photoUrl("tech-1", new Date(Number.NaN)), /Invalid photo timestamp/);
});

test("only a whole JPEG passes the upload check", () => {
  assert.equal(isJpeg(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0xff, 0xd9)), true);
  assert.equal(isJpeg(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), false, "a PNG");
  assert.equal(isJpeg(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10)), false, "a JPEG cut short");
  assert.equal(isJpeg(Uint8Array.of(0xff, 0xd8, 0xff)), false, "too short to hold both markers");
  assert.equal(isJpeg(new Uint8Array(0)), false);
});

test("the smallest zoom covers the frame with the image's shorter side", () => {
  assert.equal(coverScale(wide), 0.5);
  assert.equal(coverScale(tall), 1);
  assert.equal(coverScale(square), 0.25);
  assert.throws(() => coverScale({ width: 0, height: 10, frame: 10 }), /width must be a positive number/);
  assert.throws(() => coverScale({ width: 10, height: 10, frame: Number.NaN }), /frame must be a positive number/);
});

test("the editor opens with the image covering the frame, centered", () => {
  assert.deepEqual(initialView(wide), { scale: 0.5, x: -100, y: 0 });
  assert.deepEqual(initialView(tall), { scale: 1, x: 0, y: -300 });
  assert.deepEqual(initialView(square), { scale: 0.25, x: 0, y: 0 });
});

test("panning stops at every edge, so the circle never shows a gap", () => {
  const start = initialView(wide);
  assert.deepEqual(panView(start, 500, 0, wide), { scale: 0.5, x: 0, y: 0 }, "left edge");
  assert.deepEqual(panView(start, -500, 0, wide), { scale: 0.5, x: -200, y: 0 }, "right edge");
  assert.deepEqual(panView(start, 0, 50, wide), { scale: 0.5, x: -100, y: 0 }, "top edge: the short side has no room");
  assert.deepEqual(panView(start, 0, -50, wide), { scale: 0.5, x: -100, y: 0 }, "bottom edge");
  const zoomed = { scale: 1, x: -300, y: -100 };
  assert.deepEqual(panView(zoomed, 0, 1000, wide), { scale: 1, x: -300, y: 0 });
  assert.deepEqual(panView(zoomed, 0, -1000, wide), { scale: 1, x: -300, y: -200 });
});

test("zoom stays between covering the frame and the editor's limit", () => {
  const start = initialView(square);
  assert.equal(clampView({ ...start, scale: 0.01 }, square).scale, 0.25);
  assert.equal(clampView({ ...start, scale: 99 }, square).scale, 0.25 * PHOTO_MAX_ZOOM);
});

test("zooming keeps the point under the focus where it is", () => {
  const start = initialView(square);
  const center = { x: 125, y: 125 };
  const zoomed = zoomView(start, 0.5, center, square);
  assert.deepEqual(zoomed, { scale: 0.5, x: -125, y: -125 });
  // The image point under the center was (500, 500) before and still is.
  assert.equal((center.x - zoomed.x) / zoomed.scale, 500);
  assert.equal((center.y - zoomed.y) / zoomed.scale, 500);
  // Zooming back out to the floor recenters within the limits rather than leaving a gap.
  assert.deepEqual(zoomView({ scale: 1, x: -750, y: 0 }, 0.01, { x: 0, y: 0 }, square), { scale: 0.25, x: 0, y: 0 });
});

test("the exported square is the part of the image the frame shows", () => {
  assert.deepEqual(sourceRect(initialView(wide), wide), { x: 200, y: 0, size: 400 }, "at the smallest zoom, the whole short side");
  const most = zoomView(initialView(square), 1, { x: 125, y: 125 }, square);
  assert.deepEqual(sourceRect(most, square), { x: 375, y: 375, size: 250 }, "at the largest zoom, a quarter of the side, centered");
  assert.deepEqual(sourceRect({ scale: 1, x: 50, y: 50 }, tall), { x: 0, y: 0, size: 300 }, "an out-of-bounds view is clamped first");
});
