"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/supabase";
import { dbMessage } from "@/lib/rtd";
import type { FormResult } from "@/app/_components/ActionForm";

// Shared Listings writes (migration 053). Each calls one rtd_listing_* function
// as the signed-in person; the database checks they're a co-broker on the
// listing and writes straight into the CRM, stamped with their name.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const fail = (error: string): FormResult => ({ ok: false, error, at: Date.now() });
const done = (message: string): FormResult => ({ ok: true, message, at: Date.now() });

type Rpc = {
  status?: string;
  message?: string;
  prospect_no?: number;
  matches?: { name: string; email?: string; display_code?: string }[];
};

async function call(fn: string, args: Record<string, unknown>): Promise<{ data?: Rpc; error?: string }> {
  const supabase = await db();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { error: dbMessage(error.message) };
  return { data: (data ?? {}) as Rpc };
}

export async function addProspect(_p: FormResult, fd: FormData): Promise<FormResult> {
  const listingId = str(fd, "listing_id");
  if (!UUID.test(listingId)) return fail("Missing listing.");
  const fields: Record<string, string> = {};
  for (const k of ["first_name", "last_name", "title", "company", "email", "phone", "source", "stage", "working_by", "next_step", "note"]) {
    const v = str(fd, k);
    if (v) fields[k] = v;
  }
  if (!fields.first_name && !fields.last_name && !fields.company) return fail("Give a person's name or a company.");
  const r = await call("rtd_listing_add_prospect", { p_project: listingId, p_fields: fields, p_force: fd.get("force") === "1" });
  if (r.error) return fail(r.error);
  if (r.data?.status === "duplicate") {
    return {
      ok: false,
      error: r.data.message ?? "This looks like someone already in the CRM.",
      matches: (r.data.matches ?? []).map((m) => ({
        label: `${m.name}${m.email ? ` · ${m.email}` : ""}${m.display_code ? ` (${m.display_code})` : ""}`,
      })),
      forceLabel: "It's a different one — add it anyway",
      at: Date.now(),
    };
  }
  if (r.data?.status === "exists") return fail(r.data.message ?? "Already on this listing.");
  revalidatePath(`/listings/${listingId}`);
  revalidatePath("/listings");
  return done(`${r.data?.message ?? "Added."} It's in Dan's CRM now.`);
}

export async function logTouch(_p: FormResult, fd: FormData): Promise<FormResult> {
  const id = str(fd, "prospect_id");
  const listingId = str(fd, "listing_id");
  if (!UUID.test(id)) return fail("Missing prospect.");
  const r = await call("rtd_listing_log_touch", {
    p_id: id,
    p_type: str(fd, "type"),
    p_summary: str(fd, "summary") || null,
    p_next_step: str(fd, "next_step") || null,
    p_stage: str(fd, "stage") || null,
  });
  if (r.error) return fail(r.error);
  if (UUID.test(listingId)) revalidatePath(`/listings/${listingId}`);
  revalidatePath("/listings");
  return done("Logged.");
}

export async function updateProspect(_p: FormResult, fd: FormData): Promise<FormResult> {
  const id = str(fd, "prospect_id");
  const listingId = str(fd, "listing_id");
  if (!UUID.test(id)) return fail("Missing prospect.");
  const fields: Record<string, string> = {};
  for (const k of ["stage", "working_by", "next_step", "note"]) if (fd.has(k)) fields[k] = str(fd, k);
  const r = await call("rtd_listing_update_prospect", { p_id: id, p_fields: fields });
  if (r.error) return fail(r.error);
  if (r.data?.status === "no_change") return fail("Nothing changed.");
  if (UUID.test(listingId)) revalidatePath(`/listings/${listingId}`);
  return done("Saved.");
}
