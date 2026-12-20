"use server";

import { supabase } from "@/lib/supabase";

// RealNex full import (migration 059, 12/20/2026). The phase files are uploaded in the
// browser (they hold contact data, so they are never committed to this public repo) and
// fed to the database here one chunk per call, well inside Vercel's 60s limit.

const FN: Record<number, string> = {
  1: "rn_load_companies",
  2: "rn_load_contacts",
  3: "rn_load_projects",
  4: "rn_load_leads",
  5: "rn_load_history",
  6: "rn_load_comps_spaces",
};

export async function loadChunk(
  phase: number,
  rows: unknown[]
): Promise<{ ok: true; counts: Record<string, unknown> } | { ok: false; error: string }> {
  const fn = FN[phase];
  if (!fn) return { ok: false, error: `Unknown phase ${phase}` };
  const { data, error } = await supabase.rpc(fn, { p_rows: rows });
  if (error) return { ok: false, error: error.message };
  return { ok: true, counts: (data ?? {}) as Record<string, unknown> };
}

export async function rollbackPhase(
  phase: number
): Promise<{ ok: true; result: { remaining: number } & Record<string, unknown> } | { ok: false; error: string }> {
  const { data, error } = await supabase.rpc("rn_rollback_phase", { p_phase: phase, p_limit: 2000 });
  if (error) return { ok: false, error: error.message };
  return { ok: true, result: data as { remaining: number } };
}

export async function importStatus(): Promise<unknown> {
  const { data, error } = await supabase.rpc("rn_import_status");
  return error ? { error: error.message } : data;
}
