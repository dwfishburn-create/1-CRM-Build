import Link from "next/link";
import { db } from "@/lib/supabase";
import { day, when } from "@/lib/rtd";
import { askingLabel, firstName, listingKind, sizeLabel, titleOf, type ListingSummary } from "@/lib/listings";

// Shared listings (migration 053): the listings you co-list with Dan. Only
// each listing's co-brokers see it — this page is not shared with the whole team.

export default async function ListingsPage() {
  const supabase = await db();
  const { data, error } = await supabase.rpc("rtd_shared_listings");
  if (error) return <p className="error">Couldn&apos;t load shared listings: {error.message}</p>;
  const rows = (data ?? []) as ListingSummary[];

  // "Dan & Jami" — who each listing is shared between (054). When every listing
  // has the same people, the page heading says so too.
  const teamOf = (r: ListingSummary) => (r.team ?? []).map(firstName).filter(Boolean).join(" & ");
  const teams = Array.from(new Set(rows.map(teamOf).filter(Boolean)));
  const pageTeam = teams.length === 1 && rows.every((r) => teamOf(r) === teams[0]) ? teams[0] : null;

  return (
    <>
      <header className="resultshead">
        <div className="stack" style={{ gap: 4 }}>
          <h1>
            Shared listings{pageTeam && <> · <span style={{ whiteSpace: "nowrap" }}>{pageTeam}</span></>}
          </h1>
          <p className="muted">
            Listings you co-list with Dan. Only the brokers on each listing see it. Prospects you add and calls you log go
            straight into Dan&apos;s CRM.
          </p>
        </div>
      </header>

      {rows.length === 0 ? (
        <p className="empty">No listings are shared with you yet.</p>
      ) : (
        <div className="tablebox">
          <table>
            <thead>
              <tr>
                <th>Listing</th>
                <th>Shared with</th>
                <th>Type</th>
                <th>Size</th>
                <th>Asking</th>
                <th>Listing agreement</th>
                <th>Prospects</th>
                <th>Last touch</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/listings/${r.id}`}><b>{titleOf(r)}</b></Link>
                    {r.address && <div className="muted small">{r.project_code}</div>}
                    {r.status !== "active" && <span className="pill pill-plain">{r.status.replace("_", " ")}</span>}
                  </td>
                  <td><b>{teamOf(r) || "—"}</b></td>
                  <td>{listingKind(r.project_type)}</td>
                  <td className="mono">{sizeLabel(r)}</td>
                  <td className="mono">{askingLabel(r)}</td>
                  <td>
                    {r.la_expires_on ? <>Expires {day(r.la_expires_on)}</> : <span className="muted">—</span>}
                    {r.la_executed_on && <div className="muted small">Executed {day(r.la_executed_on)}</div>}
                  </td>
                  <td className="mono">
                    {r.active_prospects}
                    {r.prospects !== r.active_prospects && <span className="muted"> / {r.prospects}</span>}
                  </td>
                  <td className="muted">{r.last_touch_at ? when(r.last_touch_at) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
