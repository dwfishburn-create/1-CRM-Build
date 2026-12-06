"use server";

import { revalidatePath } from "next/cache";
import { setSaleWatch, startCsPursuit } from "@/lib/saleWatch";
import { logSend } from "@/lib/matchSends";

// Property page forms for Investment Sales Matching (migration 044, 12/5/2026):
// the seller watch, "Start CS pursuit", and "Log send" on a Who-wants-this row.

function s(fd: FormData, k: string) {
  return String(fd.get(k) ?? "").trim();
}

function refresh(id: string) {
  revalidatePath(`/properties/${id}`);
  revalidatePath("/investment-sales");
  revalidatePath("/dashboard");
  revalidatePath("/tasks");
}

export async function saveSaleWatchAction(fd: FormData) {
  const id = s(fd, "property_id");
  await setSaleWatch({
    property_id: id,
    sale_watch: s(fd, "sale_watch") || null,
    sale_watch_reason: s(fd, "sale_watch_reason") || null,
    sale_watch_review_on: s(fd, "sale_watch_review_on") || null,
    retail_subtype: s(fd, "retail_subtype") || null,
  });
  refresh(id);
}

export async function startPursuitAction(fd: FormData) {
  const id = s(fd, "property_id");
  const out = await startCsPursuit({ property_id: id, project_code: s(fd, "project_code") || null });
  refresh(id);
  revalidatePath("/pipeline");
  revalidatePath("/projects");
  if ("project" in out && out.project) revalidatePath(`/projects/${out.project.id}`);
}

export async function logSendAction(fd: FormData) {
  const id = s(fd, "property_id");
  await logSend({
    requirement_id: s(fd, "requirement_id"),
    property_id: id,
    contact_id: s(fd, "contact_id") || null,
    sent_on: s(fd, "sent_on") || null,
    sent_by: s(fd, "sent_by") || "Dan",
    channel: s(fd, "channel") || "email",
  });
  refresh(id);
  revalidatePath(`/requirements/${s(fd, "requirement_id")}`);
}
