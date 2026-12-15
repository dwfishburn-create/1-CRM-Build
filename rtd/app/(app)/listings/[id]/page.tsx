import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/supabase";
import { day, when } from "@/lib/rtd";
import {
  askingLabel, firstName, listingKind, mapLink, sizeLabel, SOURCES, STAGES, stageLabel, titleOf, TOUCH_TYPES,
  type ListingDetail, type ListingProspect,
} from "@/lib/listings";
import { ActionForm } from "@/app/_components/ActionForm";
import { addProspect, logTouch, updateProspect } from "../actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function StageSelect({ name, value, blank }: { name: string; value?: string | null; blank: string }) {
  return (
    <select name={name} defaultValue={value ?? ""}>
      <option value="">{blank}</option>
      {STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
    </select>
  );
}

function WorkingSelect({ team, value }: { team: string[]; value?: string | null }) {
  const names = value && !team.includes(value) ? [...team, value] : team;
  return (
    <select name="working_by" defaultValue={value ?? ""}>
      <option value="">Nobody yet</option>
      {names.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}

function ProspectCard({ p, listingId, team }: { p: ListingProspect; listingId: string; team: string[] }) {
  const passed = p.stage === "passed";
  return (
    <div className={passed ? "person former" : "person"} id={`p${p.prospect_no ?? ""}`}>
      <div className="notehead">
        <b className="mono">#{p.prospect_no ?? "?"}</b>
        <b>{p.name}</b>
        {p.company && p.company !== p.name && <span className="muted-inline">{p.company}</span>}
        <span className={passed ? "pill pill-plain" : "pill pill-fit"}>{stageLabel(p.stage)}</span>
        {p.working_by && <span className="pill pill-claim">{firstName(p.working_by)} working it</span>}
      </div>
      {(p.title || p.email || p.phone) && (
        <div className="muted small">
          {[p.title, p.email, p.phone].filter(Boolean).join(" · ")}
        </div>
      )}
      {p.note && <p className="small">{p.note}</p>}
      {p.next_step && <p className="small"><span className="muted">Next: </span>{p.next_step}</p>}
      <p className="muted small">
        {p.last_touch
          ? <>Last: {p.last_touch.type} · {firstName(p.last_touch.who) || "Dan"} · {when(p.last_touch.at)}
              {p.last_touch.summary && <> — {p.last_touch.summary}</>}</>
          : "No touches logged yet."}
        {p.added_by && <> · added by {firstName(p.added_by)}</>}
        {p.first_contact_date && <> · first contact {day(p.first_contact_date)}</>}
      </p>

      <details className="editbox">
        <summary>Log a touch</summary>
        <ActionForm action={logTouch} submitLabel="Log it" className="aform grid2">
          <input type="hidden" name="prospect_id" value={p.id} />
          <input type="hidden" name="listing_id" value={listingId} />
          <label className="field">What
            <select name="type" defaultValue="Call – talked">
              {TOUCH_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="field">Stage now
            <StageSelect name="stage" blank="(no change)" />
          </label>
          <label className="field span2">What happened
            <input name="summary" placeholder="Wants the plat and $/SF; decision in January" />
          </label>
          <label className="field span2">Next step
            <input name="next_step" placeholder="Send plat Friday" />
          </label>
        </ActionForm>
      </details>

      <details className="editbox">
        <summary>Update</summary>
        <ActionForm action={updateProspect} submitLabel="Save" className="aform grid2" resetOnOk={false}>
          <input type="hidden" name="prospect_id" value={p.id} />
          <input type="hidden" name="listing_id" value={listingId} />
          <label className="field">Stage
            <StageSelect name="stage" value={p.stage} blank="No stage" />
          </label>
          <label className="field">Working it
            <WorkingSelect team={team} value={p.working_by} />
          </label>
          <label className="field span2">Next step
            <input name="next_step" defaultValue={p.next_step ?? ""} />
          </label>
          <label className="field span2">Note (one line)
            <input name="note" defaultValue={p.note ?? ""} />
          </label>
        </ActionForm>
      </details>
    </div>
  );
}

export default async function ListingPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ show?: string }>;
}) {
  const { id } = await params;
  const { show } = await searchParams;
  if (!UUID.test(id)) notFound();
  const supabase = await db();
  const { data, error } = await supabase.rpc("rtd_shared_listing", { p_id: id });
  if (error) return <p className="error">Couldn&apos;t load this listing: {error.message}</p>;
  if (!data) notFound();
  const l = data as ListingDetail;
  const map = mapLink(l);
  const showAll = show === "all";
  const prospects = showAll ? l.prospects : l.prospects.filter((p) => p.stage !== "passed");
  const passedCount = l.prospects.length - l.prospects.filter((p) => p.stage !== "passed").length;

  return (
    <>
      <Link href="/listings" className="backlink">← Shared listings</Link>
      <header className="brandhead">
        <div className="stack" style={{ gap: 6 }}>
          <div className="eyebrow">{listingKind(l.project_type)} · {l.project_code}</div>
          <h1>{titleOf(l)}</h1>
          <p className="muted">
            Shared with {l.team.map(firstName).join(" & ")}
            {l.flyer_url && <> · <a href={l.flyer_url} target="_blank" rel="noreferrer">{l.flyer_label || "Flyer"}</a></>}
            {map && <> · <a href={map} target="_blank" rel="noreferrer">Map</a></>}
          </p>
        </div>
        <span className={l.status === "active" ? "pill pill-fit big" : "pill pill-plain big"}>{l.status.replace("_", " ")}</span>
      </header>

      <div className="facts">
        <div className="fact"><span className="k">Size</span><span className="v mono">{sizeLabel(l)}</span>
          {l.property_type && <span className="s">{l.property_type}</span>}</div>
        <div className="fact"><span className="k">Asking</span><span className="v mono">{askingLabel(l)}</span>
          {l.listing_type && <span className="s">{l.listing_type}</span>}</div>
        <div className="fact"><span className="k">Prospects</span>
          <span className="v mono">{l.prospects.length - passedCount}</span>
          <span className="s">{passedCount > 0 ? `${passedCount} passed` : "active"}</span></div>
        <div className="fact"><span className="k">Last touch</span>
          <span className="v">{l.recent[0] ? when(l.recent[0].at) : "—"}</span>
          {l.recent[0] && <span className="s">{firstName(l.recent[0].who) || "Dan"} · #{l.recent[0].prospect_no}</span>}</div>
      </div>

      {/* Listing agreement row (056-057): executed, expires, Existing Prospect List due. */}
      <div className="facts" style={{ marginTop: 14 }}>
        <div className="fact"><span className="k">LA executed</span>
          <span className="v">{l.la_executed_on ? day(l.la_executed_on) : "—"}</span>
          <span className="s">{l.la_executed_on ? "Original listing agreement" : "Not on file"}</span></div>
        <div className="fact"><span className="k">LA expires</span>
          <span className="v">{l.la_expires_on ? day(l.la_expires_on) : "—"}</span>
          <span className="s">{l.la_expires_on ? "Current term" : "Not on file"}</span></div>
        <div className="fact"><span className="k">Existing Prospect List due</span>
          <span className="v">{l.prospect_list_due_on ? day(l.prospect_list_due_on) : "—"}</span>
          <span className="s">{l.prospect_list_due_on ? "To the client after expiration" : "Not on file"}</span></div>
      </div>

      <div className="cols">
        <section className="col-main">
          <div className="resultshead">
            <h2>Prospects</h2>
            {passedCount > 0 && (
              <Link href={showAll ? `/listings/${l.id}` : `/listings/${l.id}?show=all`} className="small">
                {showAll ? "Hide passed" : `Show ${passedCount} passed`}
              </Link>
            )}
          </div>
          <div className="card">
            {prospects.length === 0
              ? <p className="muted">No prospects yet — add the first one below.</p>
              : prospects.map((p) => <ProspectCard key={p.id} p={p} listingId={l.id} team={l.team} />)}
          </div>

          <details className="card editbox" open={l.prospects.length === 0}>
            <summary>Add a prospect</summary>
            <p className="muted small">Gets the next # and goes straight into Dan&apos;s CRM. A person or just a company is fine.</p>
            <ActionForm action={addProspect} submitLabel="Add prospect" className="aform grid2">
              <input type="hidden" name="listing_id" value={l.id} />
              <label className="field">First name<input name="first_name" /></label>
              <label className="field">Last name<input name="last_name" /></label>
              <label className="field">Company<input name="company" placeholder="QuikTrip" /></label>
              <label className="field">Title<input name="title" /></label>
              <label className="field">Email<input name="email" type="email" /></label>
              <label className="field">Phone<input name="phone" /></label>
              <label className="field">Source
                <select name="source" defaultValue="">
                  <option value="">—</option>
                  {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>
              <label className="field">Stage<StageSelect name="stage" blank="—" /></label>
              <label className="field">Working it
                <WorkingSelect team={l.team} value={l.me.display_name} />
              </label>
              <label className="field">Next step<input name="next_step" /></label>
              <label className="field span2">Note (one line)<input name="note" placeholder="C-store; wants ~2 AC on the hard corner" /></label>
            </ActionForm>
          </details>
        </section>

        <aside className="col-side">
          <h2>Recent touches</h2>
          <div className="card history">
            {l.recent.length === 0 && <p className="muted small">Nothing logged yet.</p>}
            {l.recent.map((t, i) => (
              <div className="hrow" key={i}>
                <div className="hhead">
                  <b>{firstName(t.who) || "Dan"}</b>
                  <span className="muted-inline">{when(t.at)}</span>
                </div>
                <div className="small">
                  <a href={`#p${t.prospect_no ?? ""}`}>#{t.prospect_no}</a> {t.name} · {t.type}
                  {t.summary && <> — {t.summary}</>}
                </div>
                {t.next_step && <div className="muted small">Next: {t.next_step}</div>}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </>
  );
}
