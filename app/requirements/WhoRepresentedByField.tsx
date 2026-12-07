"use client";

// Who represents this requirement's party (12/7/2026). Dan: there was no
// field anywhere for this — the closest thing was prose buried in the
// freeform broker/source field below. This pairs the two: picking "Dan
// Fishburn" from the datalist (or typing/pasting an outside broker's name)
// mirrors into "Represented by" automatically, as long as Dan hasn't typed
// something different there himself — one less field to fill by hand when
// the broker's name is the same thing either way (as it usually is: see
// REQ-0102, whose old free-text source already named Scott Moore).
//
// See CRM_Requirements_and_Decisions_Log.md, 12/7/2026 entry.

import { useRef } from "react";

export function WhoRepresentedByField({ sourceOptions }: { sourceOptions: string[] }) {
  const repRef = useRef<HTMLInputElement>(null);
  const repTouched = useRef(false);

  return (
    <>
      <input
        name="source"
        list="sources"
        placeholder="Broker involved? (direct, referral, broker name…)"
        onChange={(e) => {
          if (!repTouched.current && repRef.current && !repRef.current.value) {
            repRef.current.value = e.target.value;
          }
        }}
        className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
      />
      <datalist id="sources">
        {sourceOptions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      <input
        ref={repRef}
        name="represented_by"
        list="represented-by-options"
        placeholder="Represented by: Dan Fishburn, or paste a broker's name…"
        onChange={() => {
          repTouched.current = true;
        }}
        className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full mt-1"
      />
      <datalist id="represented-by-options">
        <option value="Dan Fishburn" />
      </datalist>
    </>
  );
}
