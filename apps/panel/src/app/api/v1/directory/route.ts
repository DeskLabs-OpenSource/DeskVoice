import { directoryEntry, listDirectory, saveDirectoryEntry } from "@deskvoice/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../server/context";

const filters = z.object({ term: z.string().max(150), page: z.coerce.number().int().min(0).max(100000) });

export const GET = handle({ support: false }, async ({ q, url }) => {
  const filter = filters.safeParse({ term: url.searchParams.get("term") ?? "", page: url.searchParams.get("page") ?? "0" });
  if (!filter.success) throw new ApiError(400, "validation_error", "Invalid directory filters");
  const items = await listDirectory(q, filter.data.term, filter.data.page);
  return { items: items.slice(0, 50), more: items.length > 50 };
});

export const POST = handle({ support: false, configure: true, body: directoryEntry }, ({ q, body }) => saveDirectoryEntry(q, body));
