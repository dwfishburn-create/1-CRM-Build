"use server";

import { revalidatePath } from "next/cache";
import { updateSend } from "@/lib/matchSends";

// Log a buyer's reply from the Investment Sales page (migration 044).
export async function updateSendAction(fd: FormData) {
  const id = String(fd.get("id") ?? "").trim();
  const response = String(fd.get("response") ?? "").trim();
  if (!id || !response) return;
  const patch: Record<string, unknown> = { response };
  const reason = String(fd.get("pass_reason") ?? "").trim();
  if (response === "passed" && reason) patch.pass_reason = reason;
  const note = String(fd.get("response_note") ?? "").trim();
  if (note) patch.response_note = note;
  await updateSend(id, patch);
  revalidatePath("/investment-sales");
  revalidatePath("/dashboard");
  revalidatePath("/tasks");
}
