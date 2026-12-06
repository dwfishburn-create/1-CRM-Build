"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { QuickHit, QuickResults } from "@/lib/quickSearch";
import { quickSearchAction } from "./find/actions";

// Quick search at the top of the home page (12/6/2026) — the CRM's global
// search box, RTD edition.
//
//   /  or  Ctrl+K (Cmd+K on a Mac)   focus the box from anywhere on the page
//   type                             results drop down, grouped by type
//   ↑ ↓                              move through results
//   Enter                            open the highlighted result, or the full
//                                    results page (/find) if none is highlighted
//   Esc                              close
//
// Matching and ranking happen in rtd_quick_search (migration 045); this only
// debounces, drops out-of-order responses and handles the keyboard.

const MIN = 2;
const DEBOUNCE_MS = 200;

export function QuickSearch() {
  const router = useRouter();
  const pathname = usePathname();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const reqSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [q, setQ] = useState("");
  // Open only on the page where it was opened, so navigating closes it
  // without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn !== null && openOn === pathname;
  const setOpen = useCallback((v: boolean) => setOpenOn(v ? pathname : null), [pathname]);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<QuickResults | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(-1);

  const flat: QuickHit[] = useMemo(() => (results ? results.groups.flatMap((g) => g.hits) : []), [results]);

  // "/" and Ctrl/Cmd+K focus the box — except "/" while typing in another
  // field (the size box, a note), where it is just a slash.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing =
        !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Close on a click or tap outside.
  useEffect(() => {
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [setOpen]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Debounced; each request carries a sequence number so a slow early
  // response never overwrites a later one.
  const runSearch = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    const term = value.trim();
    const seq = ++reqSeq.current;
    if (term.length < MIN) {
      setResults(null);
      setLoading(false);
      setFailed(false);
      return;
    }
    setLoading(true);
    timer.current = setTimeout(async () => {
      try {
        const r = await quickSearchAction(term);
        if (seq !== reqSeq.current) return;
        setResults(r);
        setFailed(!!r.error);
        setActive(-1);
      } catch {
        if (seq !== reqSeq.current) return;
        setFailed(true);
        setResults(null);
      } finally {
        if (seq === reqSeq.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
  };

  const goFull = useCallback(() => {
    const term = q.trim();
    if (term.length < MIN) return;
    setOpen(false);
    inputRef.current?.blur();
    router.push(`/find?q=${encodeURIComponent(term)}`);
  }, [q, router, setOpen]);

  const goHit = useCallback(
    (h: QuickHit) => {
      setOpen(false);
      setActive(-1);
      inputRef.current?.blur();
      router.push(h.href);
    },
    [router, setOpen]
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (flat.length === 0 ? -1 : (i + 1) % flat.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (flat.length === 0 ? -1 : i <= 0 ? flat.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active >= 0 && flat[active]) goHit(flat[active]);
      else goFull();
    }
  };

  const term = q.trim();
  const showPanel = open && term.length >= MIN;
  let idx = -1;

  return (
    <div ref={boxRef} className="qsearch" role="search">
      <div className="qsearch-box">
        <svg aria-hidden="true" viewBox="0 0 20 20" className="qsearch-icon" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="8.5" cy="8.5" r="5.5" />
          <path d="M13 13l4 4" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            runSearch(e.target.value);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search brands, people, requirements…"
          aria-label="Search brands, people, requirements and liquor licenses"
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        <kbd aria-hidden="true">/</kbd>
      </div>

      {showPanel && (
        <div id={listId} role="listbox" className="qsearch-panel">
          {failed && (
            <p className="qsearch-msg error">
              {results?.error ? `Search failed: ${results.error}` : "Search didn’t respond. Try again in a moment."}
            </p>
          )}
          {!failed && loading && !results && <p className="qsearch-msg">Searching…</p>}
          {!failed && results && results.groups.length === 0 && !loading && (
            <p className="qsearch-msg">Nothing matches &ldquo;{term}&rdquo;.</p>
          )}
          {results?.groups.map((g) => (
            <div key={g.kind} className="qsearch-group" role="group" aria-label={g.label}>
              <div className="qsearch-head">
                <span>{g.label}</span>
                {g.total > g.hits.length && <span>{g.hits.length} of {g.total.toLocaleString("en-US")}</span>}
              </div>
              {g.hits.map((h) => {
                idx++;
                const i = idx;
                return (
                  <button
                    key={h.kind + h.id}
                    id={`${listId}-${i}`}
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    className="qsearch-hit"
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => goHit(h)}
                  >
                    <span className="qsearch-title">
                      {h.title}
                      {h.code && <span className="qsearch-code">{h.code}</span>}
                    </span>
                    {h.context && <span className="qsearch-context">{h.context}</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {results && results.groups.length > 0 && (
            <button
              type="button"
              className="qsearch-foot"
              onMouseDown={(e) => e.preventDefault()}
              onClick={goFull}
            >
              All results for &ldquo;{term}&rdquo; →<span className="qsearch-enter">Enter</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
