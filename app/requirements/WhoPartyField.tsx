"use client";

// The Who party for a brand-new requirement (12/6/2026 Who redesign) — search
// and link an existing Entity/Contact (or create a new company on the fly)
// right from Quick Add, instead of only after the fact on the detail page.
// Posts party_kind/party_id as hidden fields; createRequirement links them
// once the requirement itself is inserted (see app/requirements/actions.ts).
//
// Clears itself when the surrounding ActionForm resets on a successful save.
// ActionForm calls the native <form>.reset(), which does NOT reset this
// component's own React state just because the DOM did — so this listens for
// the form's native 'reset' event directly rather than relying on a prop.
import { useEffect, useRef, useState } from "react";
import { PartyPicker, type PartyHit } from "../_components/PartyPicker";

export function WhoPartyField() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<PartyHit | null>(null);

  useEffect(() => {
    const form = wrapRef.current?.closest("form");
    if (!form) return;
    const onReset = () => setSelected(null);
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  return (
    <div ref={wrapRef} className="mb-2">
      {selected ? (
        <div className="flex items-center gap-1.5 rounded border border-gray-300 bg-gray-50 px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-neutral-900">
          <span className="flex-1 truncate">{selected.title}</span>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
          >
            ✕
          </button>
        </div>
      ) : (
        <PartyPicker placeholder="Who's it for? Company or contact…" onSelect={setSelected} />
      )}
      <input type="hidden" name="party_kind" value={selected?.kind ?? ""} />
      <input type="hidden" name="party_id" value={selected?.id ?? ""} />
    </div>
  );
}
