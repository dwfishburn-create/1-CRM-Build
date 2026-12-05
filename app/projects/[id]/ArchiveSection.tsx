import { supabase } from "@/lib/supabase";
import { archiveProjectAction, unarchiveProjectAction } from "./archive-actions";

// Archive panel + status history on the deal page (migration 043, 12/5/2026).
// Archived: a banner with the date and reason, and Unarchive. Closed but not
// archived: an "Archive this project" panel that lists exactly what archiving
// will cancel or close first. Open deals: nothing but the history.

type OpenTask = { id: string; display_code: string | null; title: string | null; description: string | null; due_date: string | null };
type HistoryRow = { changed_at: string; field: string; old_value: string | null; new_value: string | null; note: string | null };

const LABEL: Record<string, string> = {
  active: "Active",
  on_hold: "On Hold",
  closed_won: "Closed — Won",
  closed_lost: "Closed — Lost",
};

function central(ts: string): string {
  return new Date(ts).toLocaleDateString("en-US", { timeZone: "America/Chicago" });
}

function historyText(h: HistoryRow): string {
  if (h.field === "archived") return h.new_value === "yes" ? "Archived" : "Unarchived";
  const label = h.field === "status" ? "Status" : "Result";
  const show = (v: string | null) => (v ? LABEL[v] ?? v : "—");
  if (h.old_value == null) return `${label}: ${show(h.new_value)}`;
  return `${label}: ${show(h.old_value)} → ${show(h.new_value)}`;
}

export default async function ArchiveSection(props: {
  project: { id: string; status: string; result: string | null; archived_at: string | null; archived_note: string | null };
  archiveError?: string;
}) {
  const { project, archiveError } = props;
  const closed =
    ["closed_won", "closed_lost"].includes(project.status) ||
    ["won", "lost", "dropped"].includes(project.result ?? "");

  const [{ data: history }, { data: openTasks }, { count: openDeadlines }, { count: unpaid }] = await Promise.all([
    supabase
      .from("project_status_history")
      .select("changed_at, field, old_value, new_value, note")
      .eq("project_id", project.id)
      .order("changed_at", { ascending: false })
      .returns<HistoryRow[]>(),
    supabase
      .from("tasks")
      .select("id, display_code, title, description, due_date")
      .eq("project_id", project.id)
      .eq("status", "open")
      .order("due_date", { ascending: true, nullsFirst: false })
      .returns<OpenTask[]>(),
    supabase
      .from("project_deadlines")
      .select("id", { count: "exact", head: true })
      .eq("project_id", project.id)
      .eq("is_completed", false),
    supabase
      .from("commission_payments")
      .select("id", { count: "exact", head: true })
      .eq("project_id", project.id)
      .is("received_date", null),
  ]);

  const tasks = openTasks ?? [];
  const nDeadlines = openDeadlines ?? 0;
  const nUnpaid = unpaid ?? 0;
  const hasOpen = tasks.length > 0 || nDeadlines > 0;

  return (
    <div id="archive" className="mb-6">
      {project.archived_at && (
        <div className="border border-gray-300 dark:border-neutral-700 bg-gray-50 dark:bg-neutral-900 rounded-lg p-3 mb-3 text-sm">
          <div className="font-semibold">Archived {central(project.archived_at)}</div>
          {project.archived_note && <div className="text-gray-600 dark:text-gray-400 mt-1">{project.archived_note}</div>}
          <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Hidden from the Projects list, Pipeline and pick-lists. Status and result are unchanged.
          </div>
          <form action={unarchiveProjectAction} className="mt-2 flex gap-2 items-center">
            <input type="hidden" name="project_id" value={project.id} />
            <input
              name="note"
              placeholder="Why (optional)"
              className="border border-gray-300 dark:border-neutral-700 rounded px-2 py-1 text-sm bg-transparent"
            />
            <button type="submit" className="px-3 py-1 rounded border border-gray-400 text-sm">
              Unarchive
            </button>
          </form>
        </div>
      )}

      {archiveError && (
        <p className="text-sm text-red-600 mb-2">Not archived: {archiveError}</p>
      )}

      {!project.archived_at && closed && (
        <details className="border border-gray-200 dark:border-neutral-800 rounded-lg p-3 mb-3 text-sm" open={!!archiveError}>
          <summary className="cursor-pointer font-medium">Archive this project</summary>
          <form action={archiveProjectAction} className="mt-3 space-y-3">
            <input type="hidden" name="project_id" value={project.id} />
            <p className="text-gray-600 dark:text-gray-400">
              Archiving hides this deal from the Projects list, Pipeline, Dashboard deadlines and pick-lists.
              Status and result stay as they are, so win-rate stats don&apos;t change.
            </p>
            {tasks.length > 0 && (
              <div>
                <div className="font-medium mb-1">
                  {tasks.length} open task{tasks.length === 1 ? "" : "s"} will be cancelled — tick any to keep open:
                </div>
                <ul className="space-y-1">
                  {tasks.map((t) => (
                    <li key={t.id}>
                      <label className="flex gap-2 items-start">
                        <input type="checkbox" name="keep_task_id" value={t.id} className="mt-1" />
                        <span>
                          {t.display_code} — {t.title ?? t.description?.slice(0, 100) ?? "Untitled"}
                          {t.due_date && <span className="text-gray-500"> (due {t.due_date})</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {nDeadlines > 0 && (
              <div>
                {nDeadlines} open deadline{nDeadlines === 1 ? "" : "s"} will be closed (marked &quot;project
                archived&quot;).
              </div>
            )}
            {hasOpen && (
              <label className="flex gap-2 items-center">
                <input type="checkbox" name="close_open_items" required />
                Cancel the open tasks (except any ticked above) and close the open deadlines
              </label>
            )}
            {nUnpaid > 0 && (
              <label className="flex gap-2 items-center text-amber-700 dark:text-amber-400">
                <input type="checkbox" name="allow_unpaid" required />
                {nUnpaid} commission payment{nUnpaid === 1 ? " is" : "s are"} not marked received — archive anyway
              </label>
            )}
            <textarea
              name="note"
              rows={2}
              placeholder="Why it's being archived (shown on this page and in the history)"
              className="w-full border border-gray-300 dark:border-neutral-700 rounded px-2 py-1 bg-transparent"
            />
            <button type="submit" className="px-3 py-1.5 rounded bg-gray-800 text-white dark:bg-gray-200 dark:text-black">
              Archive project
            </button>
          </form>
        </details>
      )}

      {(history ?? []).length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-gray-600 dark:text-gray-400">
            Status history ({history!.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {history!.map((h, i) => (
              <li key={i}>
                <span className="text-gray-500 dark:text-gray-400 tabular-nums">{central(h.changed_at)}</span>{" "}
                {historyText(h)}
                {h.note && <span className="text-gray-500 dark:text-gray-400"> — {h.note}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
