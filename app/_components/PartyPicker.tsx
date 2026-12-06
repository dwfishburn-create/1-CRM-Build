"use client";

// A small search-and-link combobox for attaching a record to who it's
// actually for — an existing Entity (company) or Contact (person) — plus a
// "+ Add as a new company" escape hatch when the right one isn't in the CRM
// yet. Built 12/6/2026 for the Requirements "Who" redesign: Dan's complaint
// was that "Who" showed sides/source mashed together instead of the actual
// party (e.g. "The Salvation Army"), because nothing searchable existed to
// link one quickly — the only prior option was a bare <select> listing every
// contact and entity in the CRM, unsearchable and too slow to use.
//
// Deliberately narrower than GlobalSearch.tsx (the top-nav box): no page
// scope chip, no "/" or Ctrl+K shortcut, no router navigation on select — the
// caller decides what a pick means via onSelect. Reuses the same
// searchAction server action and the same debounce/sequence-guard pattern,
// filtered down to just the Companies and Contacts groups.
//
// "+ Add as a new company" calls the same createEntity server action the
// Entities page itself uses (including its look-alike dedupe check), so a
// company created here is created the one established way, not a second one
// invented for this component.

import { useEffect, useRef, useState } from "react";
import { searchAction } from "./searchActions";
import { createEntity } from "@/app/entities/actions";
import type { FormMatch } from "./ActionForm";

const MIN = 2;
const DEBOUNCE_MS = 200;

export type PartyHit = { kind: "entity" | "contact"; id: string; title: string; href: string };

export function PartyPicker({
  onSelect,
  excludeIds,
  placeholder = "Search companies or contacts…",
  allowCreate = true,
}: {
  onSelect: (hit: PartyHit) => void;
  /** Ids already linked elsewhere — filtered out of results so picking twice isn't easy to do by accident. */
  excludeIds?: Set<string>;
  placeholder?: string;
  /** Show "+ Add as a new company" when searching. Default on. */
  allowCreate?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const reqSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hits, setHits] = useState<PartyHit[]>([]);
  const [creating, setCreating] = useState(false);
  const [conflict, setConflict] = useState<{ matches: FormMatch[]; name: string } | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function runSearch(value: string) {
    if (timer.current) clearTimeout(timer.current);
    const term = value.trim();
    const seq = ++reqSeq.current;
    if (term.length < MIN) {
      setHits([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    timer.current = setTimeout(async () => {
      try {
        const r = await searchAction(term, null);
        if (seq !== reqSeq.current) return;
        const flat: PartyHit[] = r.groups
          .filter((g) => g.kind === "entity" || g.kind === "contact")
          .flatMap((g) =>
            g.hits
              .filter((h) => !excludeIds?.has(h.id))
              .map((h) => ({ kind: h.kind as "entity" | "contact", id: h.id, title: h.title, href: h.href }))
          );
        setHits(flat);
      } catch {
        if (seq !== reqSeq.current) return;
        setHits([]);
      } finally {
        if (seq === reqSeq.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
  }

  function reset() {
    setQ("");
    setHits([]);
    setOpen(false);
    setConflict(null);
    setCreateError(null);
  }

  function pick(h: PartyHit) {
    onSelect(h);
    reset();
  }

  async function createNew(name: string, allowDuplicate: boolean) {
    setCreating(true);
    setCreateError(null);
    try {
      const fd = new FormData();
      fd.set("name", name);
      if (allowDuplicate) fd.set("allow_duplicate", "true");
      const result = await createEntity(null, fd);
      if (!result) {
        setCreateError("Something went wrong — try again.");
        return;
      }
      if (!result.ok) {
        if (result.matches && result.matches.length > 0) {
          setConflict({ matches: result.matches, name });
        } else {
          setCreateError(result.error ?? "Couldn't create that company.");
        }
        return;
      }
      if (!result.id) {
        setCreateError("Created, but couldn't tell which one to link — open Entities and link it by hand.");
        return;
      }
      pick({ kind: "entity", id: result.id, title: name, href: `/entities/${result.id}` });
    } finally {
      setCreating(false);
    }
  }

  const term = q.trim();
  const showPanel = open && (term.length >= MIN || !!conflict);

  return (
    <div ref={boxRef} className="relative">
      <input
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setConflict(null);
          setCreateError(null);
          setOpen(true);
          runSearch(e.target.value);
        }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full dark:border-gray-600 dark:bg-neutral-900"
      />
      {showPanel && (
        <div className="absolute left-0 right-0 z-20 mt-1 max-h-72 overflow-y-auto rounded-lg border border-neutral-200 bg-white py-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900">
          {loading && (
            <p className="px-3 py-2 text-sm text-neutral-500 dark:text-neutral-400">Searching…</p>
          )}
          {!loading && !conflict && term.length >= MIN && hits.length === 0 && (
            <p className="px-3 py-2 text-sm text-neutral-500 dark:text-neutral-400">
              No companies or contacts match &ldquo;{term}&rdquo;.
            </p>
          )}
          {!conflict &&
            hits.map((h) => (
              <button
                key={h.kind + h.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(h)}
                className="block w-full px-3 py-1.5 text-left text-neutral-900 hover:bg-blue-600 hover:text-white dark:text-neutral-100"
              >
                <span className="block truncate text-[14px]">{h.title}</span>
                <span className="block truncate text-[12px] text-neutral-500 group-hover:text-blue-100 dark:text-neutral-400">
                  {h.kind === "entity" ? "Company" : "Contact"}
                </span>
              </button>
            ))}
          {allowCreate && !conflict && term.length >= MIN && (
            <button
              type="button"
              disabled={creating}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => createNew(term, false)}
              className="block w-full border-t border-neutral-200 px-3 py-2 text-left text-[13px] text-blue-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-blue-400 dark:hover:bg-neutral-800"
            >
              {creating ? "Adding…" : <>+ Add &ldquo;{term}&rdquo; as a new company</>}
            </button>
          )}
          {createError && (
            <p className="px-3 py-2 text-sm text-red-600 dark:text-red-400">{createError}</p>
          )}
          {conflict && (
            <div className="px-3 py-2 text-sm">
              <p className="mb-1 text-neutral-700 dark:text-neutral-300">
                This looks like a company already in the CRM:
              </p>
              <ul className="mb-2 list-disc pl-5">
                {conflict.matches.map((m) => (
                  <li key={m.href}>
                    <a href={m.href} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                      {m.label}
                    </a>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={creating}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => createNew(conflict.name, true)}
                className="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-800"
              >
                {creating ? "Adding…" : "It's a different one — create it anyway"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
