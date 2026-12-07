"use server";

import { revalidatePath } from "next/cache";
import { supabase } from "@/lib/supabase";
import { nextDisplayCode } from "@/lib/displayCode";
import { signalFieldsFromForm, syncReconfirmTaskSafe } from "@/lib/requirementReconfirm";
import { criteriaFromForm } from "@/lib/requirementCriteria";
import type { FormResult } from "../_components/ActionForm";

// A Requirement is a standing, informal capture of what someone told Dan
// they need — distinct from a formal Project/Assignment. See
// CRM_Requirements_and_Decisions_Log.md, 8/22/2026 entry.
//
// 10/13/2026: returns a FormResult (ActionForm) instead of throwing, so a bad
// date or market shows beside the form and keeps what was typed; and an
// active requirement with a re-confirm date gets its re-confirm task.
export async function createRequirement(_prev: FormResult, formData: FormData): Promise<FormResult> {
  try {
    return await createRequirementInner(formData);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), at: Date.now() };
  }
}

async function createRequirementInner(formData: FormData): Promise<FormResult> {
  const deal_type = String(formData.get("deal_type") || "").trim() || null;
  const property_type =
    String(formData.get("property_type") || "").trim() || null;

  const size_min_raw = String(formData.get("size_min") || "").trim();
  const size_min = size_min_raw ? Number(size_min_raw) : null;
  const size_max_raw = String(formData.get("size_max") || "").trim();
  const size_max = size_max_raw ? Number(size_max_raw) : null;
  const budget_min_raw = String(formData.get("budget_min") || "").trim();
  const budget_min = budget_min_raw ? Number(budget_min_raw) : null;
  const budget_max_raw = String(formData.get("budget_max") || "").trim();
  const budget_max = budget_max_raw ? Number(budget_max_raw) : null;

  const target_location =
    String(formData.get("target_location") || "").trim() || null;
  const timeline = String(formData.get("timeline") || "").trim() || null;
  const status = String(formData.get("status") || "").trim() || "active";
  const priority = String(formData.get("priority") || "").trim() || "medium";
  const details = String(formData.get("details") || "").trim() || null;
  const source = String(formData.get("source") || "").trim() || null;
  const represented_by = String(formData.get("represented_by") || "").trim() || null;
  const signal = { ...signalFieldsFromForm(formData), ...criteriaFromForm(formData) };

  const display_code = await nextDisplayCode("requirements", "REQ");

  const { data, error } = await supabase.from("requirements").insert({
    display_code,
    deal_type,
    property_type,
    size_min,
    size_max,
    budget_min,
    budget_max,
    target_location,
    timeline,
    status,
    priority,
    details,
    source,
    represented_by,
    ...signal,
  }).select("id").single();

  if (error) throw new Error(error.message);

  // Who (12/6/2026 redesign): Quick Add's new PartyPicker lets Dan link the
  // requirement to who it's actually for — an existing Entity/Contact, or one
  // just created on the fly — right away instead of only from the detail
  // page afterward. party_kind/party_id ride along as hidden fields
  // (WhoPartyField.tsx); nothing is posted when Dan skips it.
  const party_kind = String(formData.get("party_kind") || "").trim();
  const party_id = String(formData.get("party_id") || "").trim();
  if (party_id && (party_kind === "entity" || party_kind === "contact")) {
    const { error: partyError } = await supabase.from("requirement_parties").insert({
      requirement_id: data.id,
      entity_id: party_kind === "entity" ? party_id : null,
      contact_id: party_kind === "contact" ? party_id : null,
    });
    // Never fail the whole save over the party link — the requirement itself
    // already saved; Dan can link it from the detail page if this hiccups.
    if (partyError) console.error("requirement_parties insert (create):", partyError.message);
  }

  const reconfirm = await syncReconfirmTaskSafe(data.id);

  revalidatePath("/requirements");
  revalidatePath("/dashboard");
  revalidatePath("/tasks");
  revalidatePath("/");
  return { ok: true, warning: reconfirm.reconfirm_warning, at: Date.now() };
}
