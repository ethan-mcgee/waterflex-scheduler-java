import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { categoryChange, categorySaved, readBody } from "@/lib/contracts";
import { changeCategory, deleteCategory } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

type Params = { params: Promise<{ id: string }> };

/** Renames or recolors one of the active client's reason code categories. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const parsed = await readBody(req, categoryChange);
  if (!parsed.success) return NextResponse.json({ error: "Give the category a name of up to 60 characters and a color." }, { status: 400 });
  const { id } = await params, clientId = (await activeClient(req)).id;
  return settingsAnswer(() => changeCategory(clientId, id, parsed.data), categorySaved);
}

/** Deletes a category that no reason code is in. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const { id } = await params, clientId = (await activeClient(req)).id;
  return settingsAnswer(() => deleteCategory(clientId, id), categorySaved);
}
