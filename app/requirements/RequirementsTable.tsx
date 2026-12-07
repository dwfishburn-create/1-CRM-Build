"use client";

// Sortable Requirements table — 12/6/2026, split out of page.tsx so clicking a
// column header can re-sort instantly (client-side; all rows are already
// fetched, nothing re-queries Supabase). Added at Dan's request: a visible
// Created date, plus live sorting on any column, not just Created. See
// CRM_Requirements_and_Decisions_Log.md.

import { useMemo, useState } from "react";
import Link from "next/link";
import { dueClass } from "@/lib/records";

// NOTE: this file is a real "use client" component (not passed through as
// pre-rendered children the way SignalFields/CriteriaFields are), so its
// whole import graph gets bundled for the browser. Never import
// lib/retailBrands.ts (or anything else that pulls in lib/supabase.ts) here —
// that file throws immediately if its server-only env vars are missing,
// which they always are client-side, and that crashed this entire page in
// production on 12/6/2026. markets_label is computed server-side in
// page.tsx instead and passed down as a plain string.
export type RequirementRow = {
  id: string;
  display_code: string | null;
  deal_type: string | null;
  property_type: string | null;
  size_min: number | null;
  size_max: number | null;
  budget_min: number | null;
  budget_max: number | null;
  target_location: string | null;
  status: string;
  priority: string | null;
  reconfirm_date: string | null;
  confidence: string | null;
  markets_label: string;
  sides_label: string;
  /** Who it's actually for — a linked Entity or Contact's display name (12/6/2026 Who redesign). Null when nothing's linked yet. */
  party_name: string | null;
  /** Link to that entity's/contact's own page, paired with party_name. */
  party_href: string | null;
  source: string | null;
  /** Who represents this requirement's party — "Dan Fishburn", a broker's name, or null if unclaimed (12/7/2026). */
  represented_by: string | null;
  timeline: string | null;
  details: string | null;
  rtd_shared: boolean;
  /** Full RTD sharing (Details + linked contact info) — 048, extended 049. */
  rtd_share_details: boolean;
  created_at: string;
};

const STATUSES = [
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On Hold" },
  { value: "fulfilled", label: "Fulfilled" },
  { value: "dead", label: "Dead" },
];
const STATUS_ORDER = STATUSES.map((s) => s.value);
// Matches the Priority datalist suggestions in page.tsx — an exact match sorts
// by rank (High on top); anything freeform Dan typed instead sorts after, A→Z.
const PRIORITY_ORDER = ["High", "Medium", "Low"];

function statusLabel(value: string): string {
  return STATUSES.find((s) => s.value === value)?.label ?? value;
}

function formatNumber(n: number | null): string {
  if (n === null || n === undefined) return "";
  return new Intl.NumberFormat("en-US").format(n);
}

function rangeLabel(min: number | null, max: number | null, prefix = ""): string {
  if (min === null && max === null) return "—";
  if (min !== null && max !== null)
    return `${prefix}${formatNumber(min)}–${prefix}${formatNumber(max)}`;
  if (min !== null) return `${prefix}${formatNumber(min)}+`;
  return `up to ${prefix}${formatNumber(max)}`;
}

function createdLabel(d: string | null): string {
  return d ? d.slice(0, 10) : "—";
}

function truncate(s: string | null, max = 60): string {
  if (!s) return "—";
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
}

function codeNumber(code: string | null): number {
  if (!code) return -1;
  const m = code.match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : -1;
}

type SortKey =
  | "code"
  | "who"
  | "deal"
  | "property_type"
  | "when"
  | "location"
  | "why"
  | "size"
  | "budget"
  | "priority"
  | "markets"
  | "created"
  | "reconfirm"
  | "status";

// Column order and coloring mirror the Who/What/When/Where/Why quick-add
// form above the table (12/6/2026) — same colors, same left-to-right order —
// so the two read as one visual language. Deal+Property Type together are
// "What", Location is "Where"; Code and the rest (Size, Budget, Priority,
// Markets, Created, Re-confirm, Status) aren't part of that framing and stay
// uncolored.
const COLUMNS: { key: SortKey; label: string; color?: string }[] = [
  { key: "code", label: "Code" },
  { key: "who", label: "Who", color: "text-blue-700 dark:text-blue-400" },
  { key: "deal", label: "Deal", color: "text-purple-700 dark:text-purple-400" },
  { key: "property_type", label: "Property Type", color: "text-purple-700 dark:text-purple-400" },
  { key: "when", label: "When", color: "text-amber-700 dark:text-amber-400" },
  { key: "location", label: "Location", color: "text-emerald-700 dark:text-emerald-400" },
  { key: "why", label: "Why", color: "text-rose-700 dark:text-rose-400" },
  { key: "size", label: "Size (SF)" },
  { key: "budget", label: "Budget" },
  { key: "priority", label: "Priority" },
  { key: "markets", label: "Markets" },
  { key: "created", label: "Created" },
  { key: "reconfirm", label: "Re-confirm" },
  { key: "status", label: "Status" },
];

// The direction each column starts in the first time it's clicked — text
// columns start A→Z, numbers/dates start highest-or-newest-first, Priority
// and Status start at the front of their natural order (High, Active).
const INITIAL_ASC: Record<SortKey, boolean> = {
  code: false,
  who: true,
  deal: true,
  property_type: true,
  when: true,
  location: true,
  why: true,
  size: false,
  budget: false,
  priority: true,
  markets: true,
  created: false,
  reconfirm: true,
  status: true,
};

// [comparable value, isBlank] — blanks always sort to the bottom, regardless
// of sort direction, so an empty field never ends up looking like a winner.
function sortValueFor(r: RequirementRow, key: SortKey): [number | string, boolean] {
  switch (key) {
    case "code":
      return [codeNumber(r.display_code), false];
    case "who": {
      // Sort by the linked party name when there is one, falling back to the
      // sides category — same precedence as what the column itself shows.
      const v = r.party_name || r.sides_label;
      return [v.toLowerCase(), !v];
    }
    case "when":
      return [(r.timeline ?? "").toLowerCase(), !r.timeline];
    case "why":
      return [(r.details ?? "").toLowerCase(), !r.details];
    case "deal":
      return [(r.deal_type ?? "").toLowerCase(), !r.deal_type];
    case "property_type":
      return [(r.property_type ?? "").toLowerCase(), !r.property_type];
    case "location":
      return [(r.target_location ?? "").toLowerCase(), !r.target_location];
    case "size": {
      const v = r.size_min ?? r.size_max;
      return [v ?? 0, v == null];
    }
    case "budget": {
      const v = r.budget_min ?? r.budget_max;
      return [v ?? 0, v == null];
    }
    case "priority": {
      const idx = r.priority ? PRIORITY_ORDER.indexOf(r.priority) : -1;
      return [idx === -1 ? (r.priority ?? "").toLowerCase() : idx, !r.priority];
    }
    case "markets":
      return [r.markets_label.toLowerCase(), !r.markets_label];
    case "created":
      return [r.created_at ?? "", !r.created_at];
    case "reconfirm":
      return [r.reconfirm_date ?? "", !r.reconfirm_date];
    case "status": {
      const idx = STATUS_ORDER.indexOf(r.status);
      return [idx === -1 ? r.status : idx, false];
    }
    default:
      return ["", true];
  }
}

export function RequirementsTable({ requirements }: { requirements: RequirementRow[] }) {
  // Default view: unchanged from before this existed — newest-created first.
  const [sortKey, setSortKey] = useState<SortKey>("created");
  const [asc, setAsc] = useState(false);

  const sorted = useMemo(() => {
    const rows = [...requirements];
    rows.sort((a, b) => {
      const [av, aBlank] = sortValueFor(a, sortKey);
      const [bv, bBlank] = sortValueFor(b, sortKey);
      if (aBlank !== bBlank) return aBlank ? 1 : -1;
      if (av < bv) return asc ? -1 : 1;
      if (av > bv) return asc ? 1 : -1;
      return 0;
    });
    return rows;
  }, [requirements, sortKey, asc]);

  function headerClick(key: SortKey) {
    if (key === sortKey) {
      setAsc((a) => !a);
    } else {
      setSortKey(key);
      setAsc(INITIAL_ASC[key]);
    }
  }

  return (
    /* max-h + overflow-auto (not just overflow-x-auto) so this div is an
       actual vertical scroll container — per the CSS overflow spec, once
       overflow-x isn't "visible", overflow-y computes as "auto" too, which
       makes sticky-positioned cells stick to THIS div rather than the
       viewport. With overflow-x-auto alone the div's height just matched
       its content (nothing to scroll within it), so the sticky header had
       no scrollport to stick against and silently did nothing. Capping the
       height gives it a real internal scrollbar, which is also the more
       Excel-"Freeze Top Row"-like feel Dan asked for. */
    <div className="overflow-auto max-h-[70vh]">
      <table className="w-full text-sm border-collapse">
        {/* Frozen header (12/6/2026, Dan: scroll the records with the column
            headers staying put so it's clear what you're looking at). Sticky
            is set on each <th> rather than the <thead> — more reliably
            supported across browsers — with an explicit background so rows
            scrolling underneath don't show through. */}
        <thead>
          <tr className="text-left border-b border-gray-300 dark:border-neutral-700">
            {COLUMNS.map((c) => (
              <th
                key={c.key}
                onClick={() => headerClick(c.key)}
                className={`py-2 pr-3 cursor-pointer select-none hover:underline whitespace-nowrap sticky top-0 z-10 bg-white dark:bg-neutral-950 ${c.color ?? ""}`}
                title="Click to sort"
              >
                {c.label}
                {sortKey === c.key && (asc ? " ▲" : " ▼")}
              </th>
            ))}
            {/* Not a data column, so not sortable — always the last thing in
                the row, a clear way in to the full record (signal fields,
                matching criteria, linked contacts/entities) beyond what this
                table shows. Added at Dan's request, 12/6/2026. */}
            <th className="py-2 pr-3 sticky top-0 z-10 bg-white dark:bg-neutral-950">Details</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id} className="border-b border-gray-100">
              <td className="py-2 pr-3">
                <Link href={`/requirements/${r.id}`} className="text-blue-600 underline">
                  {r.display_code ?? r.id.slice(0, 8)}
                  {r.rtd_shared && (
                    <span
                      className="ml-1 rounded bg-lime-100 px-1 text-[10px] font-semibold text-lime-900"
                      title="Shared to the Retail Tenant Directory"
                    >
                      RTD
                    </span>
                  )}
                  {r.rtd_shared && r.rtd_share_details && (
                    <span
                      className="ml-1 rounded bg-purple-100 px-1 text-[10px] font-semibold text-purple-900"
                      title="Fully shared — Details and linked contact info included"
                    >
                      FULL
                    </span>
                  )}
                </Link>
              </td>
              <td className="py-2 pr-3">
                {/* Who (12/6/2026 redesign): the linked party's own name
                    leads, as a link to its entity/contact page; sides and
                    broker/source are secondary, each on their own line so
                    they read as separate facts instead of one run-on string. */}
                {r.party_name && r.party_href ? (
                  <Link href={r.party_href} className="text-blue-600 underline font-medium">
                    {r.party_name}
                  </Link>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400 text-xs italic">Unlinked — open to link</span>
                )}
                {r.sides_label && <div className="text-gray-500 text-xs">{r.sides_label}</div>}
                {r.represented_by && (
                  <div className="text-gray-500 text-xs">Rep: {r.represented_by}</div>
                )}
                {r.source && (
                  <div className="text-gray-400 text-xs" title={r.source}>
                    via {truncate(r.source, 36)}
                  </div>
                )}
              </td>
              <td className="py-2 pr-3 text-gray-500">{r.deal_type ?? "—"}</td>
              <td className="py-2 pr-3">{r.property_type ?? "—"}</td>
              <td className="py-2 pr-3 text-gray-500">{r.timeline ?? "—"}</td>
              <td className="py-2 pr-3">{r.target_location ?? "—"}</td>
              <td className="py-2 pr-3 text-gray-500" title={r.details ?? undefined}>
                {truncate(r.details)}
              </td>
              <td className="py-2 pr-3 text-gray-500">{rangeLabel(r.size_min, r.size_max)}</td>
              <td className="py-2 pr-3 text-gray-500">{rangeLabel(r.budget_min, r.budget_max, "$")}</td>
              <td className="py-2 pr-3">{r.priority ?? "—"}</td>
              <td className="py-2 pr-3 text-gray-500">{r.markets_label || "—"}</td>
              <td className="py-2 pr-3 text-gray-500">{createdLabel(r.created_at)}</td>
              <td className="py-2 pr-3">
                <span className={r.status === "active" ? dueClass(r.reconfirm_date) : "text-gray-400"}>
                  {r.reconfirm_date ?? "—"}
                </span>
                {r.confidence && <span className="text-xs text-gray-400"> · {r.confidence}</span>}
              </td>
              <td className="py-2 pr-3">{statusLabel(r.status)}</td>
              <td className="py-2 pr-3">
                <Link
                  href={`/requirements/${r.id}`}
                  className="inline-block whitespace-nowrap rounded border border-gray-300 dark:border-gray-600 px-2 py-1 text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                >
                  View →
                </Link>
              </td>
            </tr>
          ))}
          {sorted.length === 0 && (
            <tr>
              <td colSpan={COLUMNS.length + 1} className="py-4 text-gray-400">
                No requirements yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
