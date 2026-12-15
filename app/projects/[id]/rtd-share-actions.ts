"use server";

import { revalidatePath } from "next/cache";
import { supabase } from "@/lib/supabase";

// RTD Shared Listings (migration 053, 12/15/2026): share or unshare a listing
// with its co-brokers in the RTD. Who sees it is decided in the database —
// the listing's colleague/co-broker participants and client-side contacts who
// have RTD logins, plus Dan.
export async function setRtdSharedAction(formData: FormData) {
  const id = String(formData.get("project_id") || "").trim();
  if (!id) throw new Error("project_id is required.");
  const share = formData.get("share") === "1";
  const { error } = await supabase
    .from("projects")
    .update({ rtd_shared_at: share ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/projects/${id}`);
}
