import Link from "next/link";
import { getMe } from "@/lib/supabase";
import { MARKETS, marketLabel, sizeRange } from "@/lib/search";
import { budgetRange, CONFIDENCE, day, REQ_STATUS, todayCentral } from "@/lib/rtd";
import { listRequirements, overdue, parseReqParams, reqQuery, requirementTypes, SIDES } from "@/lib/requirements";
import { RequirementsTable, type ReqRow } from "./RequirementsTable";

// Requirements (rebuilt 12/6/2026 to read like the CRM's Requirements page):
// heading and filters on top, then one table of every requirement the RTD can
// see — any status by default, newest-created first, click a column to sort.
// What's in it: every requirement added here, plus every requirement created
// in Dan's CRM since 047 (shared automatically), plus older CRM ones Dan shared
// by hand. The filters still run in the database (rtd_requirements); sorting
// happens in the browser (RequirementsTable).

const PAGE = 1000;

export default async function Requirements({ searchParams }: PageProps<"/requirements">) {
  const p = parseReqParams(await searchParams);
  const [{ rows, error }, types, me] = await Promise.all([
    listRequirements(p, PAGE),
    requirementTypes(),
    getMe(),
  ]);
  const isAdmin = !!me?.is_admin;
  const total = rows[0]?.total_count ?? 0;
  const today = todayCentral();
  const filtered = !!(p.q || p.type || p.deal || p.market || p.size || p.status !== "all");

  const tableRows: ReqRow[] = rows.map((r) => ({
    id: r.id,
    code: r.rtd_only ? "New" : r.display_code,
    party: r.party,
    sides: (r.sides ?? []).map((s) => SIDES[s] ?? s).join(", "),
    representedBy: r.represented_by ?? "",
    addedBy: r.added_by ? `added by ${r.added_by}` : r.rtd_only ? "" : "from Dan's CRM",
    notInCrm: r.not_in_crm,
    deal: r.deal_type ?? "",
    propertyType: r.property_type ?? "",
    timeline: r.timeline ?? "",
    location: [r.target_location, r.target_markets.length ? r.target_markets.map(marketLabel).join(", ") : null]
      .filter(Boolean).join(" · "),
    note: r.rtd_note ?? "",
    contact: r.rtd_contact ?? "",
    sizeMin: r.size_min == null ? null : Number(r.size_min),
    sizeMax: r.size_max == null ? null : Number(r.size_max),
    sizeLabel: r.size_min == null && r.size_max == null ? "—" : sizeRange(r.size_min, r.size_max),
    budgetMin: r.budget_min == null ? null : Number(r.budget_min),
    budgetMax: r.budget_max == null ? null : Number(r.budget_max),
    budgetLabel: budgetRange(r.budget_min, r.budget_max),
    heard: r.source_date ?? "",
    heardLabel: day(r.source_date),
    confidence: r.confidence ? CONFIDENCE[r.confidence] ?? r.confidence : "",
    created: r.created_at ?? "",
    createdLabel: day(r.created_at),
    reconfirm: r.reconfirm_date ?? "",
    reconfirmLabel: day(r.reconfirm_date),
    overdue: overdue(r, today),
    status: r.status,
    statusLabel: REQ_STATUS[r.status] ?? r.status,
  }));

  return (
    <>
      <header className="resultshead">
        <div className="stack" style={{ gap: 6 }}>
          <div className="eyebrow">Who&apos;s looking for space</div>
          <h1>Requirements</h1>
          <p className="muted" style={{ maxWidth: 720 }}>
            What someone told us they need. New requirements from Dan&apos;s CRM show up here on their own;
            add what you hear about. Click a column to sort, a row to open it.
          </p>
        </div>
        <Link className="btn btn-primary" href="/requirements/new">Add a requirement</Link>
      </header>

      <form className="searchform" method="get" action="/requirements">
        <label className="field wide">Company or location<input name="q" defaultValue={p.q} placeholder="Ace, Sarpy County…" /></label>
        <label className="field">Property type
          <select name="type" defaultValue={p.type}>
            <option value="">Any type</option>
            {types.property_types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="field">Deal type
          <select name="deal" defaultValue={p.deal}>
            <option value="">Any deal</option>
            {types.deal_types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="field">Market
          <select name="market" defaultValue={p.market}>
            <option value="">Any market</option>
            {MARKETS.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
          </select>
        </label>
        <label className="field">Fits size (SF)<input name="size" inputMode="numeric" defaultValue={p.size ? p.size.toLocaleString("en-US") : ""} placeholder="2,400" /></label>
        <label className="field">Status
          <select name="status" defaultValue={p.status}>
            <option value="all">Any status</option>
            {Object.entries(REQ_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <div className="row">
          <button className="btn btn-primary">Search</button>
          {filtered && <Link href="/requirements">Clear filters</Link>}
        </div>
      </form>

      <section className="stack">
        <div className="resultshead">
          <h2>{total === 0 ? (filtered ? "No requirements match" : "No requirements yet") : `${total.toLocaleString("en-US")} ${total === 1 ? "requirement" : "requirements"}`}</h2>
          {total > 0 && (
            <a className="btn btn-outline" href={`/requirements-export?${reqQuery(p, { offset: 0 })}`}>Export to Excel</a>
          )}
        </div>
        {error && <p className="error">{error}</p>}
        {!error && total === 0 && (
          <div className="empty">
            {filtered
              ? "Nothing matches those filters. Try clearing one."
              : "Nothing here yet. New requirements from Dan's CRM appear here automatically, and you can add what you hear about with Add a requirement."}
          </div>
        )}
        {tableRows.length > 0 && <RequirementsTable rows={tableRows} isAdmin={isAdmin} />}
        {total > rows.length && (
          <div className="pager">
            <span>Showing {p.offset + 1}–{p.offset + rows.length} of {total}</span>
            <span style={{ display: "flex", gap: 10 }}>
              {p.offset > 0 && <Link className="btn btn-outline" href={`/requirements?${reqQuery(p, { offset: Math.max(0, p.offset - PAGE) })}`}>Previous</Link>}
              {p.offset + rows.length < total && <Link className="btn btn-outline" href={`/requirements?${reqQuery(p, { offset: p.offset + PAGE })}`}>Next {PAGE}</Link>}
            </span>
          </div>
        )}
      </section>
    </>
  );
}
