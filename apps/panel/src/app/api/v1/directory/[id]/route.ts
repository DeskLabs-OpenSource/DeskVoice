import { deleteDirectoryEntry, directoryEntry, saveDirectoryEntry } from "@deskvoice/core";
import { z } from "zod";
import { handle, notFound } from "../../../../../server/context";

export const PUT = handle({ support: false, configure: true, body: directoryEntry }, async ({ q, body, params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw notFound();
  const entry = await saveDirectoryEntry(q, body, id.data);
  if (!entry) throw notFound();
  return entry;
});

export const DELETE = handle({ support: false, configure: true }, async ({ q, params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success || !await deleteDirectoryEntry(q, id.data)) throw notFound();
  return null;
});
