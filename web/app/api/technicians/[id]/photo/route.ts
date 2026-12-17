import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { isJpeg, PHOTO_CONTENT_TYPE, PHOTO_MAX_BYTES, photoUrl } from "@/lib/technicianPhotoCore";

type Params = { params: Promise<{ id: string }> };

/** The technician, if it belongs to the active client; a photo is never read or written across clients. */
async function ownTechnician(request: NextRequest, params: Params["params"]): Promise<string | null> {
  const { id } = await params;
  const found = await prisma.technician.findFirst({ where: { id, clientId: (await activeClient(request)).id }, select: { id: true } });
  return found?.id ?? null;
}

/** The photo itself, cached for good: its address changes whenever the photo does. */
export async function GET(request: NextRequest, { params }: Params) {
  const id = await ownTechnician(request, params);
  if (id === null) return NextResponse.json({ error: "Technician not found" }, { status: 404 });
  const photo = await prisma.technicianPhoto.findUnique({ where: { technicianId: id }, select: { contentType: true, bytes: true } });
  if (photo === null) return NextResponse.json({ error: "This technician has no photo" }, { status: 404 });
  return new NextResponse(new Uint8Array(photo.bytes), { headers: {
    "Content-Type": photo.contentType, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" } });
}

/** Saves the editor's cropped JPEG as the technician's photo, replacing any earlier one. */
export async function PUT(request: NextRequest, { params }: Params) {
  const id = await ownTechnician(request, params);
  if (id === null) return NextResponse.json({ error: "Technician not found" }, { status: 404 });
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? null;
  if (type !== PHOTO_CONTENT_TYPE) return NextResponse.json({ error: "Send the photo as a JPEG" }, { status: 415 });
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > PHOTO_MAX_BYTES) return NextResponse.json({ error: "The photo is too large" }, { status: 413 });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES)
    return NextResponse.json({ error: bytes.length === 0 ? "The photo is empty" : "The photo is too large" }, { status: 413 });
  if (!isJpeg(bytes)) return NextResponse.json({ error: "The photo is not a valid JPEG" }, { status: 400 });
  const saved = await prisma.technicianPhoto.upsert({ where: { technicianId: id }, select: { updatedAt: true },
    create: { technicianId: id, contentType: PHOTO_CONTENT_TYPE, bytes }, update: { contentType: PHOTO_CONTENT_TYPE, bytes } });
  return NextResponse.json({ photoUrl: photoUrl(id, saved.updatedAt) });
}

/** Removes the technician's photo, so their initials show again. Removing a photo that is not there changes nothing. */
export async function DELETE(request: NextRequest, { params }: Params) {
  const id = await ownTechnician(request, params);
  if (id === null) return NextResponse.json({ error: "Technician not found" }, { status: 404 });
  await prisma.technicianPhoto.deleteMany({ where: { technicianId: id } });
  return new NextResponse(null, { status: 204 });
}
