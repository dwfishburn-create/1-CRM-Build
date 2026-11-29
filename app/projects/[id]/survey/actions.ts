"use server";

import { revalidatePath } from "next/cache";
import { supabase } from "@/lib/supabase";
import { surveyPatch } from "@/lib/surveyCandidates";
import type { FormResult } from "@/app/_components/ActionForm";

// Server actions for the Property Survey page (11/29/2026, migration 042).

function str(fd: FormData, key: string): string {
  return String(fd.get(key) ?? "").trim();
}
function failed(e: unknown): FormResult {
  return { ok: false, error: e instanceof Error ? e.message : String(e), at: Date.now() };
}
function refresh(projectId: string) {
  revalidatePath(`/projects/${projectId}/survey`);
  revalidatePath(`/projects/${projectId}`);
}

export async function saveAssumptionsAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const project_id = str(fd, "project_id");
  try {
    const patch: Record<string, number | null> = {};
    const budget = str(fd, "survey_budget_annual").replace(/[$,]/g, "");
    patch.survey_budget_annual = budget ? Number(budget) : null;
    for (const key of ["survey_opex_placeholder", "survey_mg_addon", "survey_budget_tolerance_pct"]) {
      const v = str(fd, key).replace(/[$,%]/g, "");
      if (!v) throw new Error(`${key.replace("survey_", "").replace(/_/g, " ")} needs a number.`);
      patch[key] = Number(v);
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw new Error(`${k} must be a number ≥ 0.`);
    }
    const { error } = await supabase.from("projects").update(patch).eq("id", project_id);
    if (error) throw new Error(error.message);
    refresh(project_id);
    return { ok: true, at: Date.now() };
  } catch (e) {
    return failed(e);
  }
}

export async function updateCandidateAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const project_id = str(fd, "project_id");
  const id = str(fd, "id");
  try {
    const body: Record<string, unknown> = {};
    for (const key of [
      "survey_status",
      "status_note",
      "available_sf",
      "asking_rate",
      "rate_basis",
      "listed_cam",
      "est_annual_cost",
      "outreach_sent_on",
      "reply_received_on",
      "removed_reason",
    ]) {
      if (fd.has(key)) body[key] = String(fd.get(key) ?? "").replace(/[$,]/g, "").trim();
    }
    const patch = surveyPatch(body);
    const { error } = await supabase.from("project_properties").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
    refresh(project_id);
    return { ok: true, at: Date.now() };
  } catch (e) {
    return failed(e);
  }
}
