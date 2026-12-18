"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import ui from "../components/ui.module.css";
import { errorMessage, readResponse, technicianPhotoResponse } from "@/lib/contracts";
import {
  clampView, coverScale, initialView, panView, PHOTO_CONTENT_TYPE, PHOTO_MAX_BYTES, PHOTO_MAX_ZOOM, PHOTO_SIZE_PX, sourceRect,
  zoomView, type CropBox, type CropView,
} from "@/lib/technicianPhotoCore";
import styles from "./technicians.module.css";

/** The crop frame's side on screen, in CSS pixels; the circle is inscribed in it. */
const FRAME_PX = 280;
/** How far one arrow key press moves the photo, in frame pixels. */
const KEY_PAN_PX = 10;
/** How much one +/- press or wheel notch zooms. */
const ZOOM_STEP = 1.1;
/** JPEG qualities tried in turn until the export fits under the upload limit. */
const QUALITIES = [0.88, 0.75, 0.6];

interface Loaded { image: HTMLImageElement; box: CropBox }
type Step = "source" | "camera" | "crop";

/** Whether this page can reach a camera: the camera API exists only on HTTPS or localhost pages, and a PC may have none. */
async function cameraAvailable(): Promise<boolean> {
  if (typeof navigator === "undefined" || navigator.mediaDevices?.getUserMedia === undefined) return false;
  try {
    return (await navigator.mediaDevices.enumerateDevices()).some(device => device.kind === "videoinput");
  } catch {
    return false;
  }
}

async function decode(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error("The photo has no size");
  return image;
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, PHOTO_CONTENT_TYPE, quality));
}

/**
 * Sets a technician's profile photo, as social sites do: choose a photo file or take one with the camera, then drag
 * and zoom it until the head fits the circle. Saving uploads the circle's square, PHOTO_SIZE_PX on a side.
 */
export default function PhotoEditor({ technicianId, name, onClose, onSaved }: {
  technicianId: string;
  name: string;
  onClose: () => void;
  onSaved: (photoUrl: string) => void;
}) {
  const [step, setStep] = useState<Step>("source");
  const [camera, setCamera] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [view, setView] = useState<CropView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const urlRef = useRef<string | null>(null);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    let live = true;
    void cameraAvailable().then(available => { if (live) setCamera(available); });
    return () => {
      live = false;
      stopCamera();
      if (urlRef.current !== null) URL.revokeObjectURL(urlRef.current);
    };
  }, [stopCamera]);

  /** Opens a picked file or a camera capture in the crop step, freeing the one it replaces. */
  const open = useCallback(async (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    try {
      const image = await decode(url);
      if (urlRef.current !== null) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      const box = { width: image.naturalWidth, height: image.naturalHeight, frame: FRAME_PX };
      setLoaded({ image, box });
      setView(initialView(box));
      setError("");
      setStep("crop");
    } catch {
      URL.revokeObjectURL(url);
      setError("That photo could not be opened. Choose a JPEG, PNG or WebP photo.");
    }
  }, []);

  async function startCamera() {
    setError("");
    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      setStep("camera");
    } catch (reason) {
      setError(reason instanceof DOMException && reason.name === "NotAllowedError"
        ? "The browser was not allowed to use the camera. Allow it in the address bar, or choose a photo instead."
        : "The camera could not be started. Choose a photo instead.");
    }
  }

  // The video element exists only in the camera step, so the stream is attached once it renders.
  useEffect(() => {
    const video = videoRef.current, stream = streamRef.current;
    if (step !== "camera" || video === null || stream === null) return;
    video.srcObject = stream;
    void video.play().catch(() => setError("The camera preview could not start."));
  }, [step]);

  async function capture() {
    const video = videoRef.current;
    if (video === null || video.videoWidth === 0 || video.videoHeight === 0) { setError("The camera has not started yet."); return; }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (context === null) { setError("This browser cannot take a photo."); return; }
    // Mirrored, as the preview is, so the photo is what the technician saw.
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
    context.drawImage(video, 0, 0);
    const blob = await toBlob(canvas, 0.92);
    if (blob === null) { setError("The photo could not be taken."); return; }
    stopCamera();
    await open(blob);
  }

  function cancelCamera() {
    stopCamera();
    setStep(loaded === null ? "source" : "crop");
  }

  // The crop preview: the image as the view places it, sharp on high density screens. The circle is a CSS overlay.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (step !== "crop" || canvas === null || loaded === null || view === null) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(FRAME_PX * ratio);
    canvas.height = Math.round(FRAME_PX * ratio);
    const context = canvas.getContext("2d");
    if (context === null) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, FRAME_PX, FRAME_PX);
    context.imageSmoothingQuality = "high";
    context.drawImage(loaded.image, view.x, view.y, loaded.box.width * view.scale, loaded.box.height * view.scale);
  }, [step, loaded, view]);

  const zoomBy = useCallback((factor: number, focus = { x: FRAME_PX / 2, y: FRAME_PX / 2 }) => {
    if (loaded === null) return;
    setView(current => current === null ? current : zoomView(current, current.scale * factor, focus, loaded.box));
  }, [loaded]);

  // The wheel zooms around the pointer. React's wheel listener is passive, so this one is added by hand to stop the page scrolling.
  useEffect(() => {
    const frame = frameRef.current;
    if (step !== "crop" || frame === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = frame.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [step, zoomBy]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId || loaded === null) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
    setView(current => current === null ? current : panView(current, dx, dy, loaded.box));
  }
  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  }
  function frameKey(event: KeyboardEvent<HTMLDivElement>) {
    if (loaded === null) return;
    const moves: Record<string, [number, number]> = { ArrowLeft: [KEY_PAN_PX, 0], ArrowRight: [-KEY_PAN_PX, 0], ArrowUp: [0, KEY_PAN_PX], ArrowDown: [0, -KEY_PAN_PX] };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      setView(current => current === null ? current : panView(current, move[0], move[1], loaded.box));
    } else if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomBy(ZOOM_STEP); }
    else if (event.key === "-" || event.key === "_") { event.preventDefault(); zoomBy(1 / ZOOM_STEP); }
  }

  async function save() {
    if (loaded === null || view === null) return;
    setBusy(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = PHOTO_SIZE_PX;
      canvas.height = PHOTO_SIZE_PX;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("This browser cannot export the photo.");
      context.imageSmoothingQuality = "high";
      const source = sourceRect(view, loaded.box);
      context.drawImage(loaded.image, source.x, source.y, source.size, source.size, 0, 0, PHOTO_SIZE_PX, PHOTO_SIZE_PX);
      let blob: Blob | null = null;
      for (const quality of QUALITIES) {
        blob = await toBlob(canvas, quality);
        if (blob !== null && blob.size <= PHOTO_MAX_BYTES) break;
      }
      if (blob === null) throw new Error("The photo could not be exported.");
      if (blob.size > PHOTO_MAX_BYTES) throw new Error("The photo is too detailed to save. Try another photo.");
      const response = await fetch(`/api/technicians/${encodeURIComponent(technicianId)}/photo`, { method: "PUT", headers: { "Content-Type": PHOTO_CONTENT_TYPE }, body: blob });
      const saved = await readResponse(response, technicianPhotoResponse);
      onSaved(saved.photoUrl);
    } catch (reason) {
      setError(errorMessage(reason, "The photo could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  function dialogKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); }
  }

  const zoom = loaded !== null && view !== null ? view.scale / coverScale(loaded.box) : 1;

  return (
    <div className={`${styles.modalBackdrop} ${styles.photoBackdrop}`} role="presentation" onMouseDown={event => event.stopPropagation()}>
      <div className={`${styles.modal} ${styles.photoModal}`} role="dialog" aria-modal="true" aria-labelledby="photo-editor-title" onKeyDown={dialogKey}>
        <h2 id="photo-editor-title" className={styles.modalTitle}>Profile Photo</h2>
        <p className={styles.modalSubtitle}>
          {step === "crop" ? `Drag and zoom so ${name}'s head fits the circle.` : step === "camera" ? "Center your face, then take the photo." : `Choose a photo of ${name}${camera ? " or take one with the camera" : ""}.`}
        </p>

        {step === "source" && <div className={styles.photoSources}>
          <button type="button" className={`${ui.button} ${ui.buttonBrand}`} onClick={() => fileRef.current?.click()}>Choose a Photo</button>
          {camera && <button type="button" className={ui.button} onClick={() => void startCamera()}>Use Camera</button>}
        </div>}
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden data-photo-file
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file !== undefined) void open(file); }} />

        {step === "camera" && <div className={styles.photoCamera}>
          <video ref={videoRef} className={styles.photoVideo} muted playsInline aria-label="Camera preview" />
          <div className={styles.modalActions}>
            <button type="button" className={ui.button} onClick={cancelCamera}>Cancel</button>
            <button type="button" className={`${ui.button} ${ui.buttonBrand}`} onClick={() => void capture()}>Take Photo</button>
          </div>
        </div>}

        {step === "crop" && loaded !== null && view !== null && <>
          <div ref={frameRef} className={styles.cropFrame} style={{ width: FRAME_PX, height: FRAME_PX }} tabIndex={0} role="group" data-crop-frame
            aria-label="Photo position. Drag, or use the arrow keys, to move the photo; use plus and minus to zoom."
            onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onKeyDown={frameKey}>
            <canvas ref={canvasRef} className={styles.cropCanvas} style={{ width: FRAME_PX, height: FRAME_PX }} aria-hidden="true" />
            <span className={styles.cropMask} aria-hidden="true" />
          </div>
          <label className={styles.cropZoom}>
            <span>Zoom</span>
            <input type="range" min={1} max={PHOTO_MAX_ZOOM} step={0.01} value={zoom} aria-label="Zoom"
              onChange={event => {
                const next = Number(event.target.value);
                setView(current => current === null ? current
                  : clampView(zoomView(current, coverScale(loaded.box) * next, { x: FRAME_PX / 2, y: FRAME_PX / 2 }, loaded.box), loaded.box));
              }} />
          </label>
          <div className={styles.photoSources}>
            <button type="button" className={ui.button} disabled={busy} onClick={() => fileRef.current?.click()}>Choose Another</button>
            {camera && <button type="button" className={ui.button} disabled={busy} onClick={() => void startCamera()}>Use Camera</button>}
          </div>
        </>}

        {error && <p role="alert" className={styles.errorText}>{error}</p>}
        {step !== "camera" && <div className={styles.modalActions}>
          <button type="button" className={ui.button} disabled={busy} onClick={onClose}>Cancel</button>
          {step === "crop" && <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy} onClick={() => void save()}>Save Photo</button>}
        </div>}
      </div>
    </div>
  );
}
