import { supabase } from "@/lib/supabase";

// Accept either a record's uuid or its display code (PROP-3515, REQ-0013, …)
// wherever an agent route takes an id. Found 11/14/2026: find_requirement_matches
// returned HTTP 500 ("invalid input syntax for type uuid") when Claude passed
// the display codes Dan uses in chat. Extended 11/29/2026 (migration 042 build)
// to tasks, contacts and entities — complete_task rejected TASK-0303 — and to
// projects, which are addressed by project_code (TR-Nebraska Table).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ResolvableTable = "properties" | "requirements" | "tasks" | "contacts" | "entities" | "projects";

const LABEL: Record<ResolvableTable, string> = {
  properties: "Property",
  requirements: "Requirement",
  tasks: "Task",
  contacts: "Contact",
  entities: "Entity",
  projects: "Project",
};

export function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export async function resolveRecordId(table: ResolvableTable, value: string): Promise<string> {
  const v = value.trim();
  if (UUID_RE.test(v)) return v;
  const column = table === "projects" ? "project_code" : "display_code";
  const { data, error } = await supabase
    .from(table)
    .select("id")
    .ilike(column, v.replace(/[%_]/g, (c) => `\\${c}`))
    .limit(2);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { id: string }[];
  if (rows.length === 0) throw new Error(`${LABEL[table]} ${v} not found.`);
  if (rows.length > 1) throw new Error(`${LABEL[table]} ${v} is ambiguous — pass the id.`);
  return rows[0].id;
}

/** Same as resolveRecordId, but null/blank in → null out. */
export async function resolveOptionalId(table: ResolvableTable, value: unknown): Promise<string | null> {
  if (value === undefined || value === null) return null;
  const v = String(value).trim();
  if (!v) return null;
  return resolveRecordId(table, v);
}
