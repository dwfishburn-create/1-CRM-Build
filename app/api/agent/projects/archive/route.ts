import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  archiveProjects,
  resolveProjectIds,
  resolveTaskIds,
  unarchiveProject,
} from "@/lib/projectArchive";

// POST /api/agent/projects/archive — archive closed projects (migration 043).
// Body: { ids: string[] (uuid or project_code, ≤50), note?, dry_run? (default
//         TRUE), close_open_items?, keep_task_ids?, allow_unpaid? }
//   or: { unarchive: true, id, note? }
// A dry run changes nothing and reports, per project, the open tasks and
// deadlines that archiving would cancel/close and any unpaid commission. A
// project that isn't closed, has unpaid commission (without allow_unpaid), or
// has open items (without close_open_items) is reported as blocked and left
// alone; the rest of the batch still goes through.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    if (body.unarchive === true) {
      const raw = String(body.id ?? (Array.isArray(body.ids) ? body.ids[0] : "") ?? "").trim();
      if (!raw) return NextResponse.json({ error: "id is required to unarchive." }, { status: 400 });
      const [id] = await resolveProjectIds([raw]);
      const result = await unarchiveProject(id, body.note ? String(body.note) : null);
      return NextResponse.json(result);
    }

    const rawIds = Array.isArray(body.ids) ? body.ids.map((v) => String(v).trim()).filter(Boolean) : [];
    if (body.id && rawIds.length === 0) rawIds.push(String(body.id).trim());
    if (rawIds.length === 0) return NextResponse.json({ error: "ids is required." }, { status: 400 });
    if (rawIds.length > 50) return NextResponse.json({ error: "At most 50 projects per call." }, { status: 400 });

    const ids = await resolveProjectIds(rawIds);
    const keepRaw = Array.isArray(body.keep_task_ids)
      ? body.keep_task_ids.map((v) => String(v).trim()).filter(Boolean)
      : [];
    const keepTaskIds = keepRaw.length ? await resolveTaskIds(keepRaw) : [];

    const result = await archiveProjects(ids, {
      note: body.note ? String(body.note) : null,
      dryRun: body.dry_run !== false,
      closeOpenItems: body.close_open_items === true,
      keepTaskIds,
      allowUnpaid: body.allow_unpaid === true,
    });
    return NextResponse.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const status = / not found\.| is ambiguous/.test(msg) ? 404 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
