import Link from "next/link";
import { loadInvestmentSales } from "@/lib/investmentSales";
import { labelOf, RETAIL_SUBTYPES, INVESTMENT_PROFILES } from "@/lib/requirementCriteria";
import { MatchBreakdown, MatchScore } from "@/app/_components/MatchBreakdown";
import { updateSendAction } from "./actions";

export const dynamic = "force-dynamic";

// Investment Sales (migration 044, 12/5/2026 — design §3.5). Buyers / Sellers /
// Matches for shopping-center investment sales. Dan-only; owner signals shown
// here are confidential (never client-facing).

const MARKET: Record<string, string> = {
  omaha_metro: "Omaha",
  lincoln: "Lincoln",
  greater_nebraska: "Greater NE",
  cb_western_iowa: "CB / W. Iowa",
};
const TIER_STYLE: Record<string, string> = {
  a: "bg-red-600 text-white",
  b: "bg-amber-500 text-black",
  c: "bg-gray-500 text-white",
};

const usd = (n: unknown) => (typeof n === "number" ? "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : null);
const range = (a: unknown, b: unknown) => {
  const x = usd(a);
  const y = usd(b);
  if (x && y) return `${x}–${y}`;
  if (x) return `${x}+`;
  if (y) return `up to ${y}`;
  return null;
};
const arr = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3 mb-2 text-sm">{children}</div>;
}

function Col({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <h2 className="text-lg font-semibold mb-2">
        {title} <span className="text-sm font-normal text-gray-500">({count})</span>
      </h2>
      {children}
    </section>
  );
}

export default async function InvestmentSalesPage() {
  const d = await loadInvestmentSales();
  const c = d.counts;

  return (
    <main className="p-6 max-w-[1500px]">
      <div className="flex flex-wrap items-baseline gap-3 mb-1">
        <h1 className="text-2xl font-bold">Investment Sales</h1>
        <a href="/investment-sales/export" className="text-sm bg-blue-600 text-white rounded px-3 py-1">
          Export roster (.xlsx)
        </a>
      </div>
      <p className="text-sm text-gray-500 mb-4">
        Investor buyers (requirements with the investor side), your CS listings and the seller watch list, and what&apos;s been sent.
        Add buyers on <Link href="/requirements" className="underline">Requirements</Link>; flag likely sellers on a property page.
      </p>

      <div className="flex flex-wrap gap-2 mb-6 text-sm">
        {[
          ["Buyers active", c.buyers_active],
          ["On hold", c.buyers_on_hold],
          ["CS listings", c.listings],
          ["Watch A", c.watch_a],
          ["Watch B", c.watch_b],
          ["Watch C", c.watch_c],
          ["Strong, not sent", d.strong.length],
          ["Awaiting reply", d.waiting.length],
          ["Sent this month", c.sent_this_month],
          ["Response rate", c.response_rate === null ? "—" : `${c.response_rate}%`],
        ].map(([label, v]) => (
          <div key={label as string} className="rounded-md border border-gray-200 dark:border-gray-700 px-3 py-1.5">
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-lg font-semibold">{v}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* ------------------------------ Buyers ------------------------------ */}
        <Col title="Buyers" count={d.roster.length}>
          {d.roster.length === 0 && <p className="text-sm text-gray-400">No investor requirements yet.</p>}
          {d.roster.map((r) => {
            const who = (r.group_name as string) || [r.first_name, r.last_name].filter(Boolean).join(" ") || "(no party linked)";
            const person = r.group_name ? [r.first_name, r.last_name].filter(Boolean).join(" ") : "";
            const gaps = [
              r.cap_rate_min === null && "no cap rate floor",
              r.budget_min === null && r.budget_max === null && "no price range",
              arr(r.retail_subtypes).length === 0 && "no retail type",
              arr(r.target_markets).length === 0 && "no markets",
            ].filter(Boolean) as string[];
            return (
              <Card key={r.id}>
                <div className="flex items-baseline justify-between gap-2">
                  <Link href={`/requirements/${r.id}`} className="font-medium text-blue-600 underline">
                    {who}
                  </Link>
                  <span className="text-xs text-gray-500">
                    {r.display_code as string}
                    {r.status === "on_hold" ? " · on hold" : ""}
                  </span>
                </div>
                {person && <div className="text-xs text-gray-500">{person}</div>}
                <div className="mt-1 text-xs text-gray-700 dark:text-gray-300">
                  {[
                    range(r.budget_min, r.budget_max),
                    typeof r.cap_rate_min === "number" ? `${r.cap_rate_min}%+ cap` : null,
                    arr(r.retail_subtypes).map((x) => labelOf(RETAIL_SUBTYPES, x)).join(", ") || null,
                    arr(r.investment_profile).map((x) => labelOf(INVESTMENT_PROFILES, x)).join(", ") || null,
                    arr(r.target_markets).map((x) => MARKET[x] ?? x).join(", ") || null,
                    r.exchange_1031 ? `1031${r.exchange_identify_by ? ` · ID by ${r.exchange_identify_by}` : ""}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                <div className="mt-1 text-xs text-gray-500">
                  {r.sends ? `${r.sends} sent, last ${r.last_sent_on}${r.responses ? ` (${r.responses})` : ""}` : "Nothing sent yet"}
                  {r.reconfirm_date ? ` · reconfirm ${r.reconfirm_date}` : ""}
                </div>
                {gaps.length > 0 && <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">Missing: {gaps.join(", ")}</div>}
              </Card>
            );
          })}
        </Col>

        {/* ------------------------------ Sellers ----------------------------- */}
        <Col title="Sellers" count={d.listings.length + d.watch.length}>
          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 mb-1">Your CS listings</h3>
          {d.listings.length === 0 && <p className="text-sm text-gray-400 mb-3">No active CS listings.</p>}
          {d.listings.map((l) => (
            <Card key={l.project_id}>
              <div className="flex items-baseline justify-between gap-2">
                <Link href={`/projects/${l.project_id}`} className="font-medium text-blue-600 underline">
                  {l.project_code}
                </Link>
                {l.property_id && (
                  <Link href={`/properties/${l.property_id}`} className="text-xs underline text-gray-500">
                    {l.property_code}
                  </Link>
                )}
              </div>
              <div className="text-xs text-gray-700 dark:text-gray-300 mt-1">
                {[usd(l.asking_price), typeof l.cap_rate === "number" ? `${l.cap_rate}% cap` : null, usd(l.noi) && `NOI ${usd(l.noi)}`, l.tenancy_type?.replace(/_/g, " ")]
                  .filter(Boolean)
                  .join(" · ") || "No investment facts on file"}
              </div>
              {l.missing.length > 0 ? (
                <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">Needs: {l.missing.join(", ")} — matching can&apos;t score it until then</div>
              ) : (
                <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">Investment facts complete</div>
              )}
            </Card>
          ))}
          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 mt-4 mb-1">Seller watch</h3>
          {d.watch.length === 0 && <p className="text-sm text-gray-400">Nothing on the watch list — flag a likely seller on its property page.</p>}
          {d.watch.map((w) => {
            const p = w as unknown as {
              id: string;
              display_code: string | null;
              address: string | null;
              city: string | null;
              sale_watch: string;
              sale_watch_reason: string | null;
              sale_watch_review_on: string | null;
              owner: string | null;
              latest_signal: { signal_type: string; signal_date: string; indicated_price: number | null } | null;
            };
            return (
              <Card key={p.id}>
                <div className="flex items-baseline gap-2">
                  <span className={`text-xs font-bold rounded px-1.5 ${TIER_STYLE[p.sale_watch] ?? ""}`}>{p.sale_watch.toUpperCase()}</span>
                  <Link href={`/properties/${p.id}`} className="font-medium text-blue-600 underline">
                    {[p.address, p.city].filter(Boolean).join(", ")}
                  </Link>
                </div>
                <div className="text-xs text-gray-500 mt-1">
                  {[p.owner, p.sale_watch_reason, p.sale_watch_review_on && `review ${p.sale_watch_review_on}`].filter(Boolean).join(" · ")}
                </div>
                {p.latest_signal && (
                  <div className="text-xs mt-1">
                    Owner signal {p.latest_signal.signal_date}: {p.latest_signal.signal_type}
                    {p.latest_signal.indicated_price ? ` at ${usd(p.latest_signal.indicated_price)}` : ""}
                  </div>
                )}
              </Card>
            );
          })}
        </Col>

        {/* ------------------------------ Matches ----------------------------- */}
        <Col title="Matches" count={d.strong.length + d.waiting.length + d.answered.length}>
          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 mb-1">Strong, not sent yet</h3>
          {d.strong.length === 0 && <p className="text-sm text-gray-400 mb-3">None right now.</p>}
          {d.strong.map((m) => (
            <Card key={`${m.requirement_id}-${m.property.id}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <Link href={`/properties/${m.property.id}`} className="font-medium text-blue-600 underline">
                    {[m.property.address, m.property.city].filter(Boolean).join(", ")}
                  </Link>
                  <div className="text-xs text-gray-500">
                    → {m.party} ({m.requirement_code}) · {m.lane === "off_market" ? "off-market (watch list)" : "listed"}
                  </div>
                </div>
                <MatchScore pct={m.pct} strong={m.strong} paused={m.paused} />
              </div>
              <div className="mt-1">
                <MatchBreakdown met={m.met} missed={m.missed} unknown={m.unknown} />
              </div>
            </Card>
          ))}

          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 mt-4 mb-1">Sent — awaiting reply</h3>
          {d.waiting.length === 0 && <p className="text-sm text-gray-400 mb-3">Nothing waiting.</p>}
          {d.waiting.map((s) => (
            <Card key={s.id}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{s.what}</span>
                <span className={`text-xs ${s.age_days > 10 ? "text-red-600 font-semibold" : "text-gray-500"}`}>{s.age_days}d</span>
              </div>
              <div className="text-xs text-gray-500">
                → {s.who} ({s.requirement_code}) · sent {s.sent_on}
                {s.sent_by !== "Dan" ? ` by ${s.sent_by}` : ""}
              </div>
              <form action={updateSendAction} className="mt-2 flex flex-wrap items-center gap-1">
                <input type="hidden" name="id" value={s.id} />
                <select name="response" defaultValue="" className="text-xs border border-gray-300 rounded px-1 py-0.5">
                  <option value="" disabled>
                    Log reply…
                  </option>
                  <option value="interested">Interested</option>
                  <option value="requested_info">Requested info</option>
                  <option value="toured">Toured</option>
                  <option value="offer">Offer</option>
                  <option value="passed">Passed</option>
                </select>
                <select name="pass_reason" defaultValue="" className="text-xs border border-gray-300 rounded px-1 py-0.5">
                  <option value="">(if passed) why</option>
                  <option value="price">Price</option>
                  <option value="location">Location</option>
                  <option value="tenancy">Tenancy</option>
                  <option value="size">Size</option>
                  <option value="timing">Timing</option>
                  <option value="other">Other</option>
                </select>
                <input name="response_note" placeholder="note" className="text-xs border border-gray-300 rounded px-1 py-0.5 w-28" />
                <button type="submit" className="text-xs bg-blue-600 text-white rounded px-2 py-0.5">
                  Save
                </button>
              </form>
            </Card>
          ))}

          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 mt-4 mb-1">Responses</h3>
          {d.answered.length === 0 && <p className="text-sm text-gray-400">No replies logged yet.</p>}
          {d.answered.map((s) => (
            <Card key={s.id}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{s.what}</span>
                <span className="text-xs rounded bg-gray-100 dark:bg-gray-800 px-1.5">{s.response.replace(/_/g, " ")}</span>
              </div>
              <div className="text-xs text-gray-500">
                {s.who} ({s.requirement_code}) · {s.response_on ?? s.sent_on}
                {s.pass_reason ? ` · reason: ${s.pass_reason}` : ""}
                {s.response_note ? ` · ${s.response_note}` : ""}
              </div>
            </Card>
          ))}
        </Col>
      </div>
    </main>
  );
}
