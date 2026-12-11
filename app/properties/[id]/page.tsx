import Link from "next/link";
import { notFound } from "next/navigation";
import { supabase } from "@/lib/supabase";
import {
  contactHref,
  entityHref,
  money,
  one,
  personName,
  projectHref,
  propertyHref,
  propertyLabel,
  psf,
  sf,
} from "@/lib/records";
import {
  ACTIVITY_SELECT,
  ActivityFeed,
  Empty,
  Field,
  LEASE_SELECT,
  LeaseList,
  NotesBox,
  Section,
  TASK_SELECT,
  TaskList,
  type ActivityLite,
  type LeaseLite,
  type TaskLite,
} from "@/app/_components/RecordParts";
import { LogActivityForm } from "@/app/_components/LogActivityForm";
import { contactOptions } from "@/lib/contactOptions";
import { LicensePanel } from "@/app/liquor-licenses/LicensePanel";
import { MatchBreakdown, MatchScore } from "@/app/_components/MatchBreakdown";
import { matchesForProperty } from "@/lib/requirementMatch";
import { isTaskable, MIN_KNOWN_CRITERIA, TASK_MIN_PCT } from "@/lib/requirementMatchCore";
import { createMatchTasksAction } from "./matchActions";
import { logSendAction, saveSaleWatchAction, startPursuitAction } from "./investmentActions";
import { RETAIL_SUBTYPES } from "@/lib/requirementCriteria";

export const dynamic = "force-dynamic";

// Property detail page (9/24/2026). Everything hangs off a property, so this
// is the widest of the three pages: ownership, tenancy, the Space/Lease model
// with open lease events, deals it is a candidate on, owner signals, comps,
// expenses, reference links, tasks and activity.

type PropLite = { id: string; display_code: string | null; address: string; suite_number: string | null };

type Property = {
  id: string;
  display_code: string | null;
  // migration 044
  retail_subtype: string | null;
  sale_watch: string | null;
  sale_watch_reason: string | null;
  sale_watch_since: string | null;
  sale_watch_review_on: string | null;
  address: string;
  suite_number: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  county: string | null;
  parcel_number: string | null;
  property_type: string | null;
  submarket: string | null;
  building_sf: number | null;
  land_acres: number | null;
  year_built: number | null;
  market_status: string | null;
  research_status: string | null;
  priority: string | null;
  notes: string | null;
  photo_url: string | null;
  photo_source: string | null;
  parent_property_id: string | null;
  parent: PropLite | PropLite[] | null;
};

type EntBrief = { id: string; name: string };
type ConBrief = { id: string; first_name: string | null; last_name: string | null };

type OwnerRow = {
  id: string;
  is_current: boolean;
  is_headquarters: boolean;
  ownership_start_date: string | null;
  ownership_end_date: string | null;
  entity: EntBrief | EntBrief[] | null;
};

type TenantRow = {
  id: string;
  is_current: boolean;
  lease_start_date: string | null;
  lease_end_date: string | null;
  notes: string | null;
  entity: EntBrief | EntBrief[] | null;
  contact: ConBrief | ConBrief[] | null;
};

type SpaceRow = {
  id: string;
  display_code: string | null;
  suite_number: string | null;
  building_sf: number | null;
  space_status: string;
};

type CandidateRow = {
  id: string;
  status: string;
  project: { id: string; project_code: string; client_name: string; status: string } | { id: string; project_code: string; client_name: string; status: string }[] | null;
};

type SignalRow = {
  id: string;
  display_code: string | null;
  signal_date: string;
  signal_type: string;
  source: string | null;
  indicated_price: number | null;
  indicated_rent: number | null;
  indicated_rent_basis: string | null;
  conditions: string | null;
  contact: ConBrief | ConBrief[] | null;
};

type SaleComp = { id: string; sale_date: string | null; sale_price: number | null; price_per_sf: number | null; cap_rate: number | null; buyer: string | null; seller: string | null };
type LeaseComp = { id: string; lease_date: string | null; tenant: string | null; sf: number | null; final_rent: number | null; lease_term_months: number | null };
type Expense = { id: string; year: number; category: string; amount: number };
type PriceObs = {
  id: string;
  listing_type: string;
  status: string;
  asking_price: number | null;
  asking_rate: number | null;
  rate_basis: string | null;
  sf: number | null;
  listing_broker: string | null;
  listing_firm: string | null;
  observed_on: string;
  source: string | null;
};
type RefLink = { id: string; label: string; url: string | null; link_type: string | null; notes: string | null };

type PropertyContactRow = {
  id: string;
  role: string;
  is_current: boolean;
  last_confirmed_on: string | null;
  first_seen_on: string;
  notes: string | null;
  contact:
    | { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null }
    | { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null }[]
    | null;
  entity: { id: string; name: string } | { id: string; name: string }[] | null;
};

export default async function PropertyDetailPage(props: PageProps<"/properties/[id]">) {
  const { id } = await props.params;
  const openLog = (await props.searchParams)?.log === "1";

  const { data: property } = await supabase
    .from("properties")
    .select(
      "id, display_code, address, suite_number, city, state, zip, county, parcel_number, property_type, submarket, building_sf, land_acres, year_built, market_status, research_status, priority, notes, photo_url, photo_source, retail_subtype, sale_watch, sale_watch_reason, sale_watch_since, sale_watch_review_on, parent_property_id, parent:properties!parent_property_id(id, display_code, address, suite_number)"
    )
    .eq("id", id)
    .maybeSingle()
    .returns<Property | null>();

  if (!property) notFound();

  const results = await Promise.all([
    supabase
      .from("properties")
      .select("id, display_code, address, suite_number")
      .eq("parent_property_id", id)
      .returns<PropLite[]>(),
    supabase
      .from("property_owner")
      .select("id, is_current, is_headquarters, ownership_start_date, ownership_end_date, entity:entities!entity_id(id, name)")
      .eq("property_id", id)
      .returns<OwnerRow[]>(),
    supabase
      .from("property_tenant")
      .select("id, is_current, lease_start_date, lease_end_date, notes, entity:entities!entity_id(id, name), contact:contacts!contact_id(id, first_name, last_name)")
      .eq("property_id", id)
      .returns<TenantRow[]>(),
    supabase
      .from("spaces")
      .select("id, display_code, suite_number, building_sf, space_status")
      .eq("property_id", id)
      .order("suite_number", { ascending: true })
      .returns<SpaceRow[]>(),
    supabase
      .from("project_properties")
      .select("id, status, project:projects!project_id(id, project_code, client_name, status)")
      .eq("property_id", id)
      .returns<CandidateRow[]>(),
    supabase
      .from("owner_signals")
      .select("id, display_code, signal_date, signal_type, source, indicated_price, indicated_rent, indicated_rent_basis, conditions, contact:contacts!contact_id(id, first_name, last_name)")
      .eq("property_id", id)
      .order("signal_date", { ascending: false })
      .returns<SignalRow[]>(),
    supabase
      .from("sale_comps")
      .select("id, sale_date, sale_price, price_per_sf, cap_rate, buyer, seller")
      .eq("property_id", id)
      .order("sale_date", { ascending: false })
      .returns<SaleComp[]>(),
    supabase
      .from("lease_comps")
      .select("id, lease_date, tenant, sf, final_rent, lease_term_months")
      .eq("property_id", id)
      .order("lease_date", { ascending: false })
      .returns<LeaseComp[]>(),
    supabase
      .from("property_expenses")
      .select("id, year, category, amount")
      .eq("property_id", id)
      .order("year", { ascending: false })
      .returns<Expense[]>(),
    supabase
      .from("reference_links")
      .select("id, label, url, link_type, notes")
      .eq("property_id", id)
      .returns<RefLink[]>(),
    supabase
      .from("tasks")
      .select(TASK_SELECT)
      .eq("status", "open")
      .eq("property_id", id)
      .order("due_date", { ascending: true, nullsFirst: false })
      .returns<TaskLite[]>(),
    supabase
      .from("activity_log")
      .select(ACTIVITY_SELECT)
      .eq("property_id", id)
      .order("activity_date", { ascending: false })
      .limit(100)
      .returns<ActivityLite[]>(),
  ]);
  const [
    { data: children },
    { data: owners },
    { data: tenants },
    { data: spaces },
    { data: candidates },
    { data: signals },
    { data: saleComps },
    { data: leaseComps },
    { data: expenses },
    { data: refLinks },
    { data: tasks },
    { data: activity },
  ] = results;

  // Listing brokers and other people tied to this property (migration 042,
  // 11/29/2026). INTERNAL — never carried into a client-facing map popup.
  const { data: propertyContacts } = await supabase
    .from("property_contacts")
    .select(
      "id, role, is_current, last_confirmed_on, first_seen_on, notes, contact:contacts!contact_id(id, first_name, last_name, email, phone), entity:entities!entity_id(id, name)"
    )
    .eq("property_id", id)
    .order("is_current", { ascending: false })
    .order("updated_at", { ascending: false })
    .returns<PropertyContactRow[]>();
  // Surface any failed query rather than rendering an empty section —
  // an empty list and a broken query otherwise look identical.
  const loadErrors = results
    .map((r) => r.error?.message)
    .filter((m): m is string => !!m);

  // Leases hang off spaces, so they need the space ids first.
  const spaceIds = (spaces ?? []).map((s) => s.id);
  const { data: leases, error: leaseError } = spaceIds.length
    ? await supabase.from("leases").select(LEASE_SELECT).in("space_id", spaceIds).returns<LeaseLite[]>()
    : { data: [] as LeaseLite[], error: null };
  if (leaseError) loadErrors.push(`leases: ${leaseError.message}`);

  // Listing price history (migration 036).
  const { data: prices, error: priceError } = await supabase
    .from("listing_price_history")
    .select("id, listing_type, status, asking_price, asking_rate, rate_basis, sf, listing_broker, listing_firm, observed_on, source")
    .eq("property_id", id)
    .order("observed_on", { ascending: false })
    .order("created_at", { ascending: false })
    .returns<PriceObs[]>();
  if (priceError) loadErrors.push(`price history: ${priceError.message}`);

  // Who wants this? (Phase 4, 11/14/2026) — every active / on-hold
  // requirement scored against this property and its latest listing.
  let whoWants: Awaited<ReturnType<typeof matchesForProperty>> | null = null;
  try {
    whoWants = await matchesForProperty(id);
  } catch (e) {
    loadErrors.push(`requirement matches: ${e instanceof Error ? e.message : String(e)}`);
  }
  const wantMatches = (whoWants?.matches ?? []).filter((m) => m.strong || (m.paused && (m.pct ?? 0) >= 50));
  const nearMisses = (whoWants?.matches ?? []).filter((m) => !m.strong && !m.paused && (m.pct ?? 0) >= 50);
  const isDanListing = (whoWants?.listings ?? []).some(
    (l) => l.is_dan_listing && ["active", "price_change", "relisted", "under_contract"].includes(l.status)
  );
  const taskableCount = isDanListing ? wantMatches.filter((m) => isTaskable(m) && !m.sent).length : 0;

  const parent = one(property.parent);

  const allContacts = await contactOptions();
  const here = `/properties/${id}`;
  const cityLine = [property.city, property.state, property.zip].filter(Boolean).join(", ");

  return (
    <div className="p-8 max-w-5xl mx-auto">
      <Link href="/properties" className="text-sm text-blue-600 underline">
        ← All properties
      </Link>

      {loadErrors.length > 0 && (
        <div className="mt-3 border border-red-300 bg-red-50 rounded-lg p-3 text-sm text-red-700">
          Some sections failed to load: {loadErrors.join(" | ")}
        </div>
      )}

      <h1 className="text-2xl font-semibold mt-2 mb-1">
        {property.address}
        {property.suite_number && ` #${property.suite_number}`}
        {property.display_code && (
          <span className="text-gray-400 font-normal"> — {property.display_code}</span>
        )}
      </h1>
      <p className="text-gray-500 mb-6">
        {cityLine}
        {parent && (
          <>
            {" · space inside "}
            <Link href={propertyHref(parent.id)} className="text-blue-600 underline">
              {propertyLabel(parent)}
            </Link>
          </>
        )}
      </p>

      {property.photo_url && (
        <figure className="mb-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={property.photo_url}
            alt={property.address}
            className="w-full max-w-xl h-64 object-cover rounded-lg border border-gray-200"
          />
          {property.photo_source && (
            <figcaption className="text-xs text-gray-500 mt-1">Photo: {property.photo_source}</figcaption>
          )}
        </figure>
      )}

      <div className="grid grid-cols-4 gap-4 mb-6 border border-gray-200 rounded-lg p-4">
        <Field label="Type">{property.property_type ?? "—"}</Field>
        <Field label="Building">{sf(property.building_sf)}</Field>
        <Field label="Land">{property.land_acres != null ? `${property.land_acres} ac` : "—"}</Field>
        <Field label="Year built">{property.year_built ?? "—"}</Field>
        <Field label="Submarket">{property.submarket ?? "—"}</Field>
        <Field label="Parcel">{property.parcel_number ?? "—"}</Field>
        <Field label="Market status">{property.market_status ?? "—"}</Field>
        <Field label="Research">{property.research_status ?? "—"}</Field>
      </div>

      <NotesBox text={property.notes} />

      <LogActivityForm
        defaultOpen={openLog}
        returnPath={here}
        propertyId={property.id}
        projects={(candidates ?? [])
          .map((c) => one(c.project))
          .filter((p): p is NonNullable<typeof p> => !!p)
          .map((p) => ({ id: p.id, label: `${p.project_code} — ${p.client_name}` }))}
        allContacts={allContacts}
      />

      <Section title="Open tasks" count={tasks?.length ?? 0}>
        <TaskList tasks={tasks ?? []} returnPath={here} contacts={allContacts} />
      </Section>

      <Section title="Ownership" count={owners?.length ?? 0}>
        {(owners ?? []).length === 0 ? (
          <Empty>Owner not researched yet.</Empty>
        ) : (
          <ul className="text-sm space-y-1">
            {(owners ?? []).map((o) => {
              const e = one(o.entity);
              return (
                <li key={o.id}>
                  {e ? (
                    <Link href={entityHref(e.id)} className="text-blue-600 underline">
                      {e.name}
                    </Link>
                  ) : (
                    "Unknown entity"
                  )}
                  <span className="text-gray-500">
                    {o.is_current ? " · current" : " · former"}
                    {o.is_headquarters && " · owner-occupied HQ"}
                    {o.ownership_start_date && <> · since {o.ownership_start_date}</>}
                    {o.ownership_end_date && <> · until {o.ownership_end_date}</>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {(propertyContacts ?? []).length > 0 && (
        <Section title="Listing brokers & contacts" count={propertyContacts!.length}>
          <ul className="text-sm space-y-1">
            {propertyContacts!.map((pc) => {
              const c = one(pc.contact);
              const e = one(pc.entity);
              return (
                <li key={pc.id} className={pc.is_current ? "" : "text-gray-500"}>
                  {c ? (
                    <Link href={contactHref(c.id)} className="text-blue-600 underline">
                      {personName(c)}
                    </Link>
                  ) : null}
                  {c && e ? " · " : ""}
                  {e ? (
                    <Link href={entityHref(e.id)} className="text-blue-600 underline">
                      {e.name}
                    </Link>
                  ) : null}
                  <span className="text-gray-500">
                    {" "}
                    · {pc.role}
                    {pc.is_current ? "" : " (former)"}
                    {c?.email && <> · {c.email}</>}
                    {c?.phone && <> · {c.phone}</>}
                    {pc.last_confirmed_on ? <> · confirmed {pc.last_confirmed_on}</> : <> · since {pc.first_seen_on}</>}
                  </span>
                  {pc.notes && <div className="text-xs text-gray-500">{pc.notes}</div>}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <LicensePanel propertyId={id} />

      <Section title="Spaces & leases" count={spaces?.length ?? 0}>
        {(spaces ?? []).length > 0 && (
          <p className="text-sm text-gray-500 mb-2">
            {(spaces ?? [])
              .map((s) => `${s.suite_number ?? s.display_code ?? "Space"} (${s.space_status}${s.building_sf != null ? `, ${Math.round(s.building_sf).toLocaleString()} SF` : ""})`)
              .join(" · ")}
          </p>
        )}
        <LeaseList leases={leases ?? []} hide="property" />
      </Section>

      {(tenants ?? []).length > 0 && (
        <Section title="Tenancy links (legacy)" count={tenants!.length}>
          <ul className="text-sm space-y-1">
            {tenants!.map((t) => {
              const e = one(t.entity);
              const c = one(t.contact);
              return (
                <li key={t.id}>
                  {e && (
                    <Link href={entityHref(e.id)} className="text-blue-600 underline">
                      {e.name}
                    </Link>
                  )}
                  {!e && c && (
                    <Link href={contactHref(c.id)} className="text-blue-600 underline">
                      {personName(c)}
                    </Link>
                  )}
                  <span className="text-gray-500">
                    {t.is_current ? " · current" : " · former"}
                    {(t.lease_start_date || t.lease_end_date) && (
                      <> · {t.lease_start_date ?? "?"} → {t.lease_end_date ?? "?"}</>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {(children ?? []).length > 0 && (
        <Section title="Suites recorded as child properties" count={children!.length}>
          <ul className="text-sm space-y-1">
            {children!.map((c) => (
              <li key={c.id}>
                <Link href={propertyHref(c.id)} className="text-blue-600 underline">
                  {propertyLabel(c)}
                </Link>
                {c.display_code && <span className="text-gray-400"> {c.display_code}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Deals" count={candidates?.length ?? 0}>
        {(candidates ?? []).length === 0 ? (
          <Empty>Not on any project.</Empty>
        ) : (
          <ul className="text-sm space-y-1">
            {(candidates ?? []).map((c) => {
              const p = one(c.project);
              if (!p) return null;
              return (
                <li key={c.id}>
                  <Link href={projectHref(p.id)} className="text-blue-600 underline">
                    {p.project_code}
                  </Link>
                  <span className="text-gray-500"> · {p.client_name} · {c.status}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {(signals ?? []).length > 0 && (
        <Section title="Owner signals" count={signals!.length}>
          <p className="text-xs text-amber-700 mb-2">Confidential — not client-facing. Newest first.</p>
          <ul className="text-sm space-y-1">
            {signals!.map((s) => {
              const c = one(s.contact);
              return (
                <li key={s.id}>
                  {s.signal_date} · {s.signal_type}
                  {s.indicated_price != null && <> · {money(s.indicated_price)}</>}
                  {s.indicated_rent != null && <> · {money(s.indicated_rent)} {s.indicated_rent_basis ?? ""}</>}
                  {s.source && <span className="text-gray-500"> · {s.source}</span>}
                  {c && (
                    <>
                      {" · "}
                      <Link href={contactHref(c.id)} className="text-blue-600 underline">
                        {personName(c)}
                      </Link>
                    </>
                  )}
                  {s.conditions && <span className="text-gray-500"> · {s.conditions}</span>}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {((saleComps ?? []).length > 0 || (leaseComps ?? []).length > 0) && (
        <Section title="Comps" count={(saleComps?.length ?? 0) + (leaseComps?.length ?? 0)}>
          <ul className="text-sm space-y-1">
            {(saleComps ?? []).map((c) => (
              <li key={c.id}>
                Sale {c.sale_date ?? "—"} · {money(c.sale_price)}
                {c.price_per_sf != null && <> · {psf(c.price_per_sf)}</>}
                {c.cap_rate != null && <> · {c.cap_rate}% cap</>}
                {(c.buyer || c.seller) && <span className="text-gray-500"> · {c.seller ?? "?"} → {c.buyer ?? "?"}</span>}
              </li>
            ))}
            {(leaseComps ?? []).map((c) => (
              <li key={c.id}>
                Lease {c.lease_date ?? "—"} · {c.tenant ?? "—"} · {sf(c.sf)}
                {c.final_rent != null && <> · {psf(c.final_rent)}</>}
                {c.lease_term_months != null && <> · {c.lease_term_months} mo</>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(expenses ?? []).length > 0 && (
        <Section title="Expenses" count={expenses!.length}>
          <ul className="text-sm space-y-1">
            {expenses!.map((x) => (
              <li key={x.id}>
                {x.year} · {x.category} · {money(x.amount)}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Seller watch" count={property.sale_watch ? 1 : 0}>
        <p className="text-xs text-gray-500 mb-2">
          Likely seller? Flag it here; what the owner actually says goes in owner signals. Becomes a CS pursuit only at a
          real seller conversation. A = likely seller within 12 months · B = worth a call · C = watching.
          {property.sale_watch_since ? ` Watching since ${property.sale_watch_since}.` : ""}
        </p>
        <form action={saveSaleWatchAction} className="grid grid-cols-4 gap-2 items-end text-sm">
          <input type="hidden" name="property_id" value={id} />
          <label className="text-xs text-gray-600 dark:text-gray-400">
            Tier
            <select name="sale_watch" defaultValue={property.sale_watch ?? ""} className="border border-gray-300 rounded px-2 py-1 w-full">
              <option value="">— not watching —</option>
              <option value="a">A — likely within 12 months</option>
              <option value="b">B — worth a call</option>
              <option value="c">C — watching</option>
            </select>
          </label>
          <label className="text-xs text-gray-600 dark:text-gray-400">
            Review on
            <input type="date" name="sale_watch_review_on" defaultValue={property.sale_watch_review_on ?? ""} className="border border-gray-300 rounded px-2 py-1 w-full" />
          </label>
          <label className="text-xs text-gray-600 dark:text-gray-400">
            Retail type
            <select name="retail_subtype" defaultValue={property.retail_subtype ?? ""} className="border border-gray-300 rounded px-2 py-1 w-full">
              <option value="">— read from type —</option>
              {RETAIL_SUBTYPES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="text-xs bg-blue-600 text-white rounded px-3 py-1.5">
            Save watch
          </button>
          <label className="col-span-4 text-xs text-gray-600 dark:text-gray-400">
            Why
            <input name="sale_watch_reason" defaultValue={property.sale_watch_reason ?? ""} placeholder="held 15+ yrs, loan maturing 2027, estate …" className="border border-gray-300 rounded px-2 py-1 w-full" />
          </label>
        </form>
        {property.sale_watch && (
          <form action={startPursuitAction} className="mt-2 flex items-center gap-2">
            <input type="hidden" name="property_id" value={id} />
            <button type="submit" className="text-xs border border-emerald-600 text-emerald-700 dark:text-emerald-300 rounded px-3 py-1">
              Start CS pursuit (10%)
            </button>
            <span className="text-xs text-gray-500">Only once there&apos;s a real seller conversation — it adds a deal to Pipeline.</span>
          </form>
        )}
      </Section>

      <Section title="Who wants this?" count={wantMatches.length}>
        <p className="text-xs text-gray-500 mb-2">
          Active requirements scored against this property
          {(whoWants?.listings ?? []).length ? " and its listing" : " (no listing on file — off-market fits are owner-conversation angles)"}.
          Strong = 50%+ of the known criteria, at least {MIN_KNOWN_CRITERIA} known, with property type and market not
          missed and no knockout (price, tenancy or investment profile missed); ? = not stated, not a miss. Tasks
          only at {TASK_MIN_PCT}%+ and only on your own listings.
          {(whoWants?.owners ?? []).some((o) => o.do_not_solicit) && (
            <span className="text-red-700"> Owner is do-not-solicit — no owner outreach.</span>
          )}
        </p>
        {wantMatches.length === 0 ? (
          <p className="text-sm text-gray-400">No strong matches.</p>
        ) : (
          <table className="text-sm w-full">
            <tbody>
              {wantMatches.map((m) => (
                <tr key={m.requirement_id} className="border-t border-gray-100 align-top">
                  <td className="pr-3 py-2">
                    <MatchScore pct={m.pct} strong={m.strong} paused={m.paused} />
                  </td>
                  <td className="pr-3 py-2">
                    <Link href={`/requirements/${m.requirement_id}`} className="text-blue-600 underline">
                      {m.label}
                    </Link>
                    <div className="text-xs text-gray-500">
                      {m.lane === "buyer" ? "Buyer lane" : m.lane === "tenant" ? "Tenant lane" : "Off-market fit"}
                      {m.exchange_note ? ` · ${m.exchange_note}` : ""}
                    </div>
                    {m.sent ? (
                      <div className="mt-1 text-xs rounded bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200 px-1.5 py-0.5 inline-block">
                        {m.sent.label}
                      </div>
                    ) : (
                      m.lane === "buyer" && (
                        <form action={logSendAction} className="mt-1 flex items-center gap-1">
                          <input type="hidden" name="property_id" value={id} />
                          <input type="hidden" name="requirement_id" value={m.requirement_id} />
                          <input type="hidden" name="contact_id" value={m.parties.find((p) => p.contact_id)?.contact_id ?? ""} />
                          <button type="submit" className="text-xs border border-gray-300 dark:border-gray-600 rounded px-2 py-0.5">
                            Log sent today
                          </button>
                        </form>
                      )
                    )}
                  </td>
                  <td className="py-2">
                    <MatchBreakdown met={m.met} missed={m.missed} unknown={m.unknown} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {nearMisses.length > 0 && (
          <p className="text-xs text-gray-500 mt-2">
            Not strong:{" "}
            {nearMisses.map((m, i) => (
              <span key={m.requirement_id}>
                {i > 0 && ", "}
                <Link href={`/requirements/${m.requirement_id}`} className="underline">
                  {m.requirement.display_code}
                </Link>{" "}
                {m.pct}%{m.not_strong_reason ? ` (${m.not_strong_reason})` : ""}
              </span>
            ))}
          </p>
        )}
        {taskableCount > 0 && (
          <form action={createMatchTasksAction} className="mt-2">
            <input type="hidden" name="property_id" value={id} />
            <button type="submit" className="text-xs bg-blue-600 text-white rounded px-3 py-1">
              Add {taskableCount} {TASK_MIN_PCT}%+ match{taskableCount === 1 ? "" : "es"} to this listing&apos;s pitch task
            </button>
            <span className="text-xs text-gray-500 ml-2">One task per listing; skips pairs already alerted.</span>
          </form>
        )}
      </Section>

      {(prices ?? []).length > 0 && (
        <Section title="Listing price history" count={prices!.length}>
          <table className="text-sm w-full">
            <thead>
              <tr className="text-left text-gray-500">
                <th className="pr-3 font-normal">Date</th>
                <th className="pr-3 font-normal">Type</th>
                <th className="pr-3 font-normal">Status</th>
                <th className="pr-3 font-normal">Asking</th>
                <th className="pr-3 font-normal">Broker</th>
                <th className="font-normal">Source</th>
              </tr>
            </thead>
            <tbody>
              {prices!.map((r) => (
                <tr key={r.id} className="border-t border-gray-100">
                  <td className="pr-3">{r.observed_on}</td>
                  <td className="pr-3">{r.listing_type}</td>
                  <td className="pr-3">{r.status.replace("_", " ")}</td>
                  <td className="pr-3">
                    {r.asking_price != null
                      ? `$${Math.round(r.asking_price).toLocaleString()}`
                      : r.asking_rate != null
                        ? `$${r.asking_rate}/SF${r.rate_basis ? ` ${r.rate_basis}` : ""}`
                        : "—"}
                    {r.asking_price != null && r.sf ? (
                      <span className="text-gray-500"> (${Math.round(r.asking_price / r.sf).toLocaleString()}/SF)</span>
                    ) : null}
                  </td>
                  <td className="pr-3">{[r.listing_broker, r.listing_firm].filter(Boolean).join(", ") || "—"}</td>
                  <td>{r.source ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {(refLinks ?? []).length > 0 && (
        <Section title="Reference links" count={refLinks!.length}>
          <ul className="text-sm space-y-1">
            {refLinks!.map((r) => (
              <li key={r.id}>
                {r.url ? (
                  <a href={r.url} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                    {r.label}
                  </a>
                ) : (
                  r.label
                )}
                {r.notes && <span className="text-gray-500"> · {r.notes}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Activity" count={activity?.length ?? 0}>
        <ActivityFeed rows={activity ?? []} hide="property" returnPath={here} contacts={allContacts} />
      </Section>
    </div>
  );
}
