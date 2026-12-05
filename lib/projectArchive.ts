import { supabase } from "@/lib/supabase";
import { resolveRecordId } from "@/lib/resolveRecordId";

// Project archiving (migration 043, 12/5/2026). archived_at is a flag that
// sits alongside status and result — it never changes them, so won / lost /
// dropped stay intact for win-rate stats. The work happens in the
// archive_projects() / unarchive_project() Postgres functions so each project
// archives in one transaction; this file only resolves ids and calls them.

export type ArchiveOptions = {
  note?: string | null;
  dryRun?: boolean;
  closeOpenItems?: boolean;
  keepTaskIds?: string[];
  allowUnpaid?: boolean;
};

/** Accepts uuids or project codes ("CS-916 US Hwy 30 Blair NE"). */
export async function resolveProjectIds(values: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const v of values) out.push(await resolveRecordId("projects", v));
  return out;
}

/** Accepts uuids or TASK-#### codes. */
export async function resolveTaskIds(values: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const v of values) out.push(await resolveRecordId("tasks", v));
  return out;
}

export async function archiveProjects(projectIds: string[], opts: ArchiveOptions = {}) {
  const { data, error } = await supabase.rpc("archive_projects", {
    p_ids: projectIds,
    p_note: opts.note ?? null,
    p_dry_run: opts.dryRun ?? true,
    p_close_open: opts.closeOpenItems ?? false,
    p_keep_task_ids: opts.keepTaskIds ?? [],
    p_allow_unpaid: opts.allowUnpaid ?? false,
  });
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
}

export async function unarchiveProject(projectId: string, note?: string | null) {
  const { data, error } = await supabase.rpc("unarchive_project", {
    p_id: projectId,
    p_note: note ?? null,
  });
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
}

/** M/D/YYYY in Central time — the date stamp used on appended notes. */
export function centralStamp(d = new Date()): string {
  return d.toLocaleDateString("en-US", { timeZone: "America/Chicago" });
}

/**
 * The project's notes with text added, so a caller can add a paragraph
 * without resending the whole field. position "end" appends a dated
 * paragraph; "start" puts the text on top (banners). Returns the new value.
 */
export async function notesWithAddition(projectId: string, text: string, position: "start" | "end") {
  const clean = text.trim();
  if (!clean) throw new Error("Note text is empty.");
  const { data, error } = await supabase.from("projects").select("notes").eq("id", projectId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Project not found.");
  const current = (data.notes as string | null)?.trim() ?? "";
  const stamped = position === "end" ? `${centralStamp()}: ${clean}` : clean;
  const next = !current ? stamped : position === "end" ? `${current}\n\n${stamped}` : `${stamped}\n\n${current}`;
  return next;
}
