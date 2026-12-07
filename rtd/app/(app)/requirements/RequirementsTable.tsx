"use client";

// Sortable Requirements table (12/6/2026) — built like the CRM's
// app/requirements/RequirementsTable.tsx: every row is already fetched, so
// clicking a column header re-sorts instantly in the browser (nothing
// re-queries the database), blanks always sort to the bottom, and the default
// view is newest-created first. Clicking a row opens the requirement.
//
// NOTE: this is a real client component, so its whole import graph ships to
// the browser. Never import lib/rtd.ts, lib/search.ts or lib/supabase.ts here
// (they pull in the server-only Supabase client). page.tsx works out every
// display string server-side and hands down plain values.

import { useMemo, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export type ReqRow = {
  id: string;
  code: string;            // REQ-0012, or "New" for one added in the RTD and not in the CRM yet
  party: string;
  sides: string;           // "Tenant", "Investor", … ("" when not set)
  representedBy: string;   // who represents this party — "Dan Fishburn", a broker's name, or "" (049)
  addedBy: string;         // "added by Jami" / "from Dan's CRM"
  notInCrm: boolean;       // shown to Dan only
  deal: string;
  propertyType: string;
  timeline: string;
  location: string;        // target location · markets
  note: string;            // the RTD note (the CRM's private "Why" never reaches the RTD)
  contact: string;         // who to call
  sizeMin: number | null;
  sizeMax: number | null;
  sizeLabel: string;
  budgetMin: number | null;
  budgetMax: number | null;
  budgetLabel: string;
  heard: string;           // source_date, YYYY-MM-DD
  heardLabel: string;
  confidence: string;
  created: string;         // ISO timestamp
  createdLabel: string;
  reconfirm: string;       // YYYY-MM-DD
  reconfirmLabel: string;
  overdue: boolean;
  status: string;
  statusLabel: string;
};

const STATUS_ORDER = ["active", "on_hold", "fulfilled", "dead"];

type SortKey =
  | "code" | "who" | "deal" | "property_type" | "when" | "location" | "note"
  | "size" | "budget" | "heard" | "created" | "reconfirm" | "status";

const COLUMNS: { key: SortKey; label: string; tone?: string }[] = [
  { key: "code", label: "Code" },
  { key: "who", label: "Who", tone: "who" },
  { key: "deal", label: "Deal", tone: "what" },
  { key: "property_type", label: "Property type", tone: "what" },
  { key: "when", label: "When", tone: "when" },
  { key: "location", label: "Location", tone: "where" },
  { key: "note", label: "Note", tone: "why" },
  { key: "size", label: "Size (SF)" },
  { key: "budget", label: "Budget" },
  { key: "heard", label: "Heard" },
  { key: "created", label: "Created" },
  { key: "reconfirm", label: "Re-confirm" },
  { key: "status", label: "Status" },
];

// Direction on first click: text A→Z, numbers and dates biggest / newest
// first, status in its natural order (Active first) — as the CRM.
const INITIAL_ASC: Record<SortKey, boolean> = {
  code: false, who: true, deal: true, property_type: true, when: true, location: true, note: true,
  size: false, budget: false, heard: false, created: false, reconfirm: true, status: true,
};

function codeNumber(code: string): number {
  const m = code.match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER; // "New" counts as newest
}

function text(v: string): [string, boolean] {
  return [v.toLowerCase(), !v];
}

function sortValue(r: ReqRow, key: SortKey): [number | string, boolean] {
  switch (key) {
    case "code": return [codeNumber(r.code), false];
    case "who": return text(r.party);
    case "deal": return text(r.deal);
    case "property_type": return text(r.propertyType);
    case "when": return text(r.timeline);
    case "location": return text(r.location);
    case "note": return text(r.note);
    case "size": { const v = r.sizeMin ?? r.sizeMax; return [v ?? 0, v == null]; }
    case "budget": { const v = r.budgetMin ?? r.budgetMax; return [v ?? 0, v == null]; }
    case "heard": return [r.heard, !r.heard];
    case "created": return [r.created, !r.created];
    case "reconfirm": return [r.reconfirm, !r.reconfirm];
    case "status": { const i = STATUS_ORDER.indexOf(r.status); return [i === -1 ? 99 : i, false]; }
  }
}

function clip(s: string, max = 70): string {
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
}

export function RequirementsTable({ rows, isAdmin }: { rows: ReqRow[]; isAdmin: boolean }) {
  const router = useRouter();
  const [sortKey, setSortKey] = useState<SortKey>("created");
  const [asc, setAsc] = useState(false);

  const sorted = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      const [av, aBlank] = sortValue(a, sortKey);
      const [bv, bBlank] = sortValue(b, sortKey);
      if (aBlank !== bBlank) return aBlank ? 1 : -1;
      if (av < bv) return asc ? -1 : 1;
      if (av > bv) return asc ? 1 : -1;
      return 0;
    });
    return out;
  }, [rows, sortKey, asc]);

  function sortBy(key: SortKey) {
    if (key === sortKey) setAsc((v) => !v);
    else { setSortKey(key); setAsc(INITIAL_ASC[key]); }
  }

  function open(e: MouseEvent, id: string) {
    // Let real links (and selecting text) behave normally.
    if ((e.target as HTMLElement).closest("a")) return;
    if (window.getSelection()?.toString()) return;
    router.push(`/requirements/${id}`);
  }

  return (
    <div className="tablebox">
      <table className="reqtable">
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="col" className={c.tone ? `tone-${c.tone}` : undefined}
                  aria-sort={sortKey === c.key ? (asc ? "ascending" : "descending") : "none"}>
                <button type="button" className="sortbtn" onClick={() => sortBy(c.key)} title="Click to sort">
                  {c.label}<span className="sortmark" aria-hidden>{sortKey === c.key ? (asc ? " ▲" : " ▼") : ""}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id} className="rowlink" onClick={(e) => open(e, r.id)}>
              <td className="mono nowrap">
                <Link href={`/requirements/${r.id}`}>{r.code}</Link>
              </td>
              <td>
                <Link className="name" href={`/requirements/${r.id}`}>{r.party}</Link>
                <div className="sub">
                  {[r.sides, r.representedBy ? `Rep: ${r.representedBy}` : null, r.addedBy].filter(Boolean).join(" · ")}
                </div>
                {isAdmin && r.notInCrm && <span className="pill pill-crm">Not in CRM</span>}
              </td>
              <td className="sub">{r.deal || "—"}</td>
              <td>{r.propertyType || "—"}</td>
              <td className="sub">{r.timeline || "—"}</td>
              <td>{r.location || "—"}</td>
              <td className="sub" title={r.note || undefined}>
                {r.note ? clip(r.note) : "—"}
                {r.contact && <div>Call: {clip(r.contact, 40)}</div>}
              </td>
              <td className="mono nowrap">{r.sizeLabel}</td>
              <td className="mono nowrap">{r.budgetLabel || "—"}</td>
              <td className="sub nowrap">
                {r.heardLabel || "—"}
                {r.confidence && <div>{r.confidence} confidence</div>}
              </td>
              <td className="sub nowrap">{r.createdLabel || "—"}</td>
              <td className="nowrap">
                <span className={r.overdue ? "unverified" : "sub"}>{r.reconfirmLabel || "—"}</span>
                {r.overdue && <div className="unverified">Overdue</div>}
              </td>
              <td>
                <span className={r.status === "active" ? "pill pill-fit" : "pill pill-plain"}>{r.statusLabel}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
