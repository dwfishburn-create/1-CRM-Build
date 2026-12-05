"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { archiveProjects, unarchiveProject } from "@/lib/projectArchive";

// Archive / unarchive from the deal page (migration 043, 12/5/2026). The
// database function does the work in one transaction and refuses a project
// that isn't closed, has unpaid commission (unless allowed) or has open items
// (unless they're to be closed) — its reason comes back on the page.

type Blocked = { outcome: string; blockers?: string[] };

export async function archiveProjectAction(formData: FormData) {
  const id = String(formData.get("project_id") || "").trim();
  if (!id) throw new Error("project_id is required.");
  const here = `/projects/${id}`;
  const note = String(formData.get("note") || "").trim() || null;
  const keepTaskIds = formData.getAll("keep_task_id").map(String).filter(Boolean);

  const result = await archiveProjects([id], {
    note,
    dryRun: false,
    closeOpenItems: formData.get("close_open_items") === "on",
    keepTaskIds,
    allowUnpaid: formData.get("allow_unpaid") === "on",
  });
  const row = ((result.projects as Blocked[] | undefined) ?? [])[0];
  revalidatePath(here);
  revalidatePath("/projects");
  revalidatePath("/dashboard");
  if (!row || row.outcome !== "archived") {
    const why = row?.blockers?.join("; ") || row?.outcome || "unknown reason";
    redirect(`${here}?archive_error=${encodeURIComponent(why)}#archive`);
  }
  redirect(here);
}

export async function unarchiveProjectAction(formData: FormData) {
  const id = String(formData.get("project_id") || "").trim();
  if (!id) throw new Error("project_id is required.");
  const note = String(formData.get("note") || "").trim() || null;
  await unarchiveProject(id, note);
  revalidatePath(`/projects/${id}`);
  revalidatePath("/projects");
  redirect(`/projects/${id}`);
}
