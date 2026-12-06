"use client";

// Replaces the old pair of bare <select> dropdowns (every contact, every
// entity in the whole CRM, unsearchable) with one search-and-link combobox
// (12/6/2026 Who redesign). Picking a result links it immediately — no
// separate "Link" button click — mirroring addRequirementParty's existing
// one-call insert.
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { PartyPicker, type PartyHit } from "../../_components/PartyPicker";
import { addRequirementParty } from "./actions";

export function LinkPartyField({
  requirementId,
  excludeIds,
}: {
  requirementId: string;
  excludeIds: string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const exclude = new Set(excludeIds);

  function link(hit: PartyHit) {
    const fd = new FormData();
    fd.set("requirement_id", requirementId);
    fd.set(hit.kind === "entity" ? "entity_id" : "contact_id", hit.id);
    startTransition(async () => {
      await addRequirementParty(fd);
      router.refresh();
    });
  }

  return (
    <div className="flex-1">
      <PartyPicker placeholder="Link a company or contact…" onSelect={link} excludeIds={exclude} />
      {pending && <p className="mt-1 text-xs text-gray-500">Linking…</p>}
    </div>
  );
}
