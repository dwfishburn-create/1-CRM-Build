import Link from "next/link";
import {
  cleanQuery, MIN_QUERY, QUICK_KINDS, QUICK_LABELS, quickSearch, type QuickGroup, type QuickKind,
} from "@/lib/quickSearch";
import { scopeForKind } from "@/lib/searchScope";

// Full results for the home-page search box (12/6/2026). Enter in the box
// lands here. Same function as the dropdown (rtd_quick_search), 25 per group,
// each group paged on its own: /find?q=chick&brand=25 shows brands 26–50.
// ?in=brand (or requirement, liquor) keeps the page scope from the box: only
// that group, with a link to search everything. Reached from the box only —
// not in the left menu.

const PAGE = 25;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export default async function FindPage({ searchParams }: PageProps<"/find">) {
  const sp = await searchParams;
  const q = cleanQuery(one(sp.q));
  const scope = scopeForKind(one(sp.in));
  const kinds: QuickKind[] = scope ? [scope.kind] : QUICK_KINDS;
  const offsets = Object.fromEntries(
    QUICK_KINDS.map((k) => [k, Math.max(0, Math.floor(Number(one(sp[k])) || 0))])
  ) as Record<QuickKind, number>;

  const runs = q.length >= MIN_QUERY
    ? await Promise.all(kinds.map((k) => quickSearch(q, { group: k, limit: PAGE, offset: offsets[k] })))
    : [];
  const groups: QuickGroup[] = runs.flatMap((r) => r.groups);
  const errors = [...new Set(runs.map((r) => r.error).filter((e): e is string => !!e))];
  const total = groups.reduce((n, g) => n + g.total, 0);

  const href = (kind: QuickKind, offset: number) => {
    const qs = new URLSearchParams({ q });
    if (scope) qs.set("in", scope.kind);
    for (const k of kinds) {
      const o = k === kind ? offset : offsets[k];
      if (o > 0) qs.set(k, String(o));
    }
    return `/find?${qs.toString()}#${kind}`;
  };

  return (
    <>
      <header className="stack" style={{ gap: 6 }}>
        <div className="eyebrow">Search the directory</div>
        <h1>{q ? <>Results for &ldquo;{q}&rdquo;</> : "Search"}</h1>
        {scope && (
          <p className="muted">
            Showing {scope.label.toLowerCase()} only.{" "}
            {q ? <Link href={`/find?q=${encodeURIComponent(q)}`}>Search everything instead</Link>
               : <Link href="/find">Search everything instead</Link>}
          </p>
        )}
      </header>

      <form method="get" action="/find" className="qsearch-box qsearch-form" role="search">
        {scope && <input type="hidden" name="in" value={scope.kind} />}
        <svg aria-hidden="true" viewBox="0 0 20 20" className="qsearch-icon" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="8.5" cy="8.5" r="5.5" />
          <path d="M13 13l4 4" strokeLinecap="round" />
        </svg>
        <input
          type="search" name="q" defaultValue={q} placeholder="Search brands, people, requirements…"
          aria-label="Search brands, people, requirements and liquor licenses" autoComplete="off" enterKeyHint="search"
        />
        <button className="btn btn-primary btn-sm">Search</button>
      </form>

      {errors.length > 0 && <p className="error">Search failed: {errors.join("; ")}</p>}

      {q.length < MIN_QUERY && (
        <div className="empty">
          Type at least {MIN_QUERY} characters. Brands match on name, trade name, aliases and category; people on name,
          title, email and phone; requirements on who they&apos;re for, type and location. On
          any page, press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to jump to the search box at the top.
        </div>
      )}

      {q.length >= MIN_QUERY && errors.length === 0 && groups.length === 0 && (
        <div className="empty">Nothing {scope ? `in ${scope.label.toLowerCase()} ` : ""}matches &ldquo;{q}&rdquo;. Try fewer words, or part of a name.</div>
      )}

      {groups.length > 0 && (
        <p className="muted small">
          {total.toLocaleString("en-US")} match{total === 1 ? "" : "es"} ·{" "}
          {groups.map((g) => `${g.total.toLocaleString("en-US")} ${g.label.toLowerCase()}`).join(" · ")}
        </p>
      )}

      {groups.map((g) => {
        const off = offsets[g.kind];
        const shownTo = off + g.hits.length;
        return (
          <section key={g.kind} id={g.kind} className="stack findgroup">
            <div className="resultshead">
              <h2>
                {QUICK_LABELS[g.kind]}{" "}
                <span className="muted-inline">
                  {g.total > g.hits.length ? `${off + 1}–${shownTo} of ${g.total.toLocaleString("en-US")}` : g.total}
                </span>
              </h2>
            </div>
            {g.hits.length === 0 ? (
              <p className="muted small">No more {g.label.toLowerCase()} — <Link href={href(g.kind, 0)}>back to the first page</Link>.</p>
            ) : (
              <ul className="findlist">
                {g.hits.map((h) => (
                  <li key={h.kind + h.id}>
                    <Link href={h.href}>
                      <b>
                        {h.title}
                        {h.code && <span className="qsearch-code">{h.code}</span>}
                      </b>
                      {h.context && <span>{h.context}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {(off > 0 || shownTo < g.total) && (
              <div className="pager">
                <span>Showing {off + 1}–{shownTo} of {g.total.toLocaleString("en-US")}</span>
                <span style={{ display: "flex", gap: 10 }}>
                  {off > 0 && <Link className="btn btn-outline btn-sm" href={href(g.kind, Math.max(0, off - PAGE))}>Previous</Link>}
                  {shownTo < g.total && <Link className="btn btn-outline btn-sm" href={href(g.kind, off + PAGE)}>Show more</Link>}
                </span>
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}
