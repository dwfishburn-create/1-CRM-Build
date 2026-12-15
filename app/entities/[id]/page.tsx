import Link from "next/link";
import { CopyEmail } from "@/app/_components/CopyEmail";
import { notFound } from "next/navigation";
import { supabase } from "@/lib/supabase";
import {
  contactHref,
  money,
  one,
  personName,
  projectHref,
  propertyHref,
  propertyLabel,
  requirementHref,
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
import { listCategories } from "@/lib/retailBrands";
import { BrandProfile, type BrandPerson, type BrandRow } from "./BrandProfile";
import { LicensePanel } from "../../liquor-licenses/LicensePanel";

export const dynamic = "force-dynamic";

// Entity (company / owner LLC) detail page (9/24/2026). Roles are shown as
// they are recorded on the relationships — owner here, tenant there, landlord
// on a sublease — rather than as a declared type, per the 9/22/2026 principle
// that roles belong on relationships, not on the record. This is the first
// cut of the "company roll-up page" from the Palm Beach Tan multi-role work.

type Entity = {
  id: string;
  display_code: string | null;
  name: string;
  trade_name: string | null;
  entity_type: string | null;
  industry: string | null;
  website: string | null;
  notes: string | null;
  primary_contact: { id: string; first_name: string | null; last_name: string | null } | { id: string; first_name: string | null; last_name: string | null }[] | null;
};

type ConBrief = { id: string; display_code: string | null; first_name: string | null; last_name: string | null; title: string | null; email: string | null; phone: string | null };
type Alias = { id: string; alias: string; source: string | null };
type Affil = { id: string; role: string | null; is_current: boolean; started_on: string | null; ended_on: string | null; contact: ConBrief | ConBrief[] | null };
type PropLite = { id: string; display_code: string | null; address: string; suite_number: string | null; city: string | null };
type OwnerRow = { id: string; is_current: boolean; is_headquarters: boolean; ownership_start_date: string | null; property: PropLite | PropLite[] | null };
type TenantRow = { id: string; is_current: boolean; lease_end_date: string | null; property: PropLite | PropLite[] | null };
type ProjectLink = { id: string; role: string | null; split_pct: number | null; project: { id: string; project_code: string; project_type: string; client_name: string; status: string } | { id: string; project_code: string; project_type: string; client_name: string; status: string }[] | null };
type ReqBrief = { id: string; display_code: string | null; deal_type: string | null; property_type: string | null; status: string | null; target_location: string | null; size_min: number | null; size_max: number | null; target_markets: string[] | null; confidence: string | null; reconfirm_date: string | null };
type ReqLink = { id: string; requirement: ReqBrief | ReqBrief[] | null };
// Comps where this company was a party (migration 052, 12/15/2026).
type SaleCompLite = { id: string; property_address: string; sale_date: string | null; sale_price: number | null; price_per_sf: number | null; cap_rate: number | null; buyer_entity_id: string | null; seller_entity_id: string | null; property: PropLite | PropLite[] | null };
type LeaseCompLite = { id: string; property_address: string; lease_date: string | null; sf: number | null; final_rent: number | null; asking_rent: number | null; tenant: string | null; landlord_entity_id: string | null; tenant_entity_id: string | null; property: PropLite | PropLite[] | null };
type SignalRow = { id: string; signal_date: string; signal_type: string; indicated_price: number | null; indicated_rent: number | null; indicated_rent_basis: string | null; property: PropLite | PropLite[] | null };

export default async function EntityDetailPage(props: PageProps<"/entities/[id]">) {
  const { id } = await props.params;
  const openLog = (await props.searchParams)?.log === "1";

  const results = await Promise.all([
    supabase
      .from("entities")
      .select("id, display_code, name, trade_name, entity_type, industry, website, notes, primary_contact:contacts!primary_contact_id(id, first_name, last_name)")
      .eq("id", id)
      .maybeSingle()
      .returns<Entity | null>(),
    supabase.from("entity_aliases").select("id, alias, source").eq("entity_id", id).returns<Alias[]>(),
    supabase
      .from("contacts")
      .select("id, display_code, first_name, last_name, title, email, phone")
      .eq("entity_id", id)
      .order("last_name", { ascending: true })
      .returns<ConBrief[]>(),
    supabase
      .from("contact_entities")
      .select("id, role, is_current, started_on, ended_on, contact:contacts!contact_id(id, display_code, first_name, last_name, title, email, phone)")
      .eq("entity_id", id)
      .returns<Affil[]>(),
    supabase
      .from("property_owner")
      .select("id, is_current, is_headquarters, ownership_start_date, property:properties!property_id(id, display_code, address, suite_number, city)")
      .eq("entity_id", id)
      .returns<OwnerRow[]>(),
    supabase
      .from("property_tenant")
      .select("id, is_current, lease_end_date, property:properties!property_id(id, display_code, address, suite_number, city)")
      .eq("entity_id", id)
      .returns<TenantRow[]>(),
    supabase.from("leases").select(LEASE_SELECT).eq("tenant_entity_id", id).returns<LeaseLite[]>(),
    supabase.from("leases").select(LEASE_SELECT).eq("landlord_entity_id", id).returns<LeaseLite[]>(),
    supabase
      .from("project_contacts")
      .select("id, role, split_pct, project:projects!project_id(id, project_code, project_type, client_name, status)")
      .eq("entity_id", id)
      .returns<ProjectLink[]>(),
    supabase
      .from("requirement_parties")
      .select("id, requirement:requirements!requirement_id(id, display_code, deal_type, property_type, status, target_location, size_min, size_max, target_markets, confidence, reconfirm_date)")
      .eq("entity_id", id)
      .returns<ReqLink[]>(),
    supabase
      .from("owner_signals")
      .select("id, signal_date, signal_type, indicated_price, indicated_rent, indicated_rent_basis, property:properties!property_id(id, display_code, address, suite_number, city)")
      .eq("entity_id", id)
      .order("signal_date", { ascending: false })
      .returns<SignalRow[]>(),
    supabase
      .from("tasks")
      .select(TASK_SELECT)
      .eq("status", "open")
      .eq("entity_id", id)
      .order("due_date", { ascending: true, nullsFirst: false })
      .returns<TaskLite[]>(),
    supabase
      .from("activity_log")
      .select(ACTIVITY_SELECT)
      .eq("entity_id", id)
      .order("activity_date", { ascending: false })
      .limit(100)
      .returns<ActivityLite[]>(),
    supabase
      .from("sale_comps")
      .select("id, property_address, sale_date, sale_price, price_per_sf, cap_rate, buyer_entity_id, seller_entity_id, property:properties!property_id(id, display_code, address, suite_number, city)")
      .or(`buyer_entity_id.eq.${id},seller_entity_id.eq.${id}`)
      .order("sale_date", { ascending: false, nullsFirst: false })
      .returns<SaleCompLite[]>(),
    supabase
      .from("lease_comps")
      .select("id, property_address, lease_date, sf, final_rent, asking_rent, tenant, landlord_entity_id, tenant_entity_id, property:properties!property_id(id, display_code, address, suite_number, city)")
      .or(`landlord_entity_id.eq.${id},tenant_entity_id.eq.${id}`)
      .order("lease_date", { ascending: false, nullsFirst: false })
      .returns<LeaseCompLite[]>(),
    // Retail Tenant Directory (10/13/2026): the brand profile, if any, and the
    // view row for its derived metro-location count.
    supabase.from("retail_brands").select("*").eq("entity_id", id).maybeSingle<BrandRow>(),
    supabase
      .from("retail_brand_directory")
      .select("metro_locations")
      .eq("entity_id", id)
      .maybeSingle<{ metro_locations: number }>(),
  ]);
  const [
    { data: entity },
    { data: aliases },
    { data: employees },
    { data: affiliations },
    { data: owned },
    { data: tenancies },
    { data: leasesAsTenant },
    { data: leasesAsLandlord },
    { data: projectLinks },
    { data: reqLinks },
    { data: signals },
    { data: tasks },
    { data: activity },
    { data: saleComps },
    { data: leaseComps },
    { data: brand },
    { data: brandView },
  ] = results;
  // Surface any failed query rather than rendering an empty section —
  // an empty list and a broken query otherwise look identical.
  const loadErrors = results
    .map((r) => r.error?.message)
    .filter((m): m is string => !!m);

  if (!entity) notFound();

  // People: primary employer rows plus contact_entities affiliations, deduped.
  const people = new Map<string, { contact: ConBrief; role: string | null }>();
  for (const c of employees ?? []) people.set(c.id, { contact: c, role: null });
  for (const a of affiliations ?? []) {
    const c = one(a.contact);
    if (!c) continue;
    const existing = people.get(c.id);
    people.set(c.id, {
      contact: c,
      role: [a.role ?? existing?.role ?? null, a.is_current === false ? "former" : null].filter(Boolean).join(" · ") || null,
    });
  }
  const primary = one(entity.primary_contact);

  const [allContacts, categories] = await Promise.all([contactOptions(), listCategories(true)]);

  // Brand contacts: every contact_entities link (current and former, with
  // dates), plus primary-employer contacts not also linked, shown as current.
  const brandPeople: BrandPerson[] = [];
  const linkedIds = new Set<string>();
  for (const a of affiliations ?? []) {
    const c = one(a.contact);
    if (!c) continue;
    linkedIds.add(c.id);
    brandPeople.push({ link_id: a.id, contact: c, role: a.role, is_current: a.is_current, started_on: a.started_on, ended_on: a.ended_on });
  }
  for (const c of employees ?? []) {
    if (!linkedIds.has(c.id)) {
      brandPeople.push({ link_id: null, contact: c, role: null, is_current: true, started_on: null, ended_on: null });
    }
  }
  const brandRequirements = (reqLinks ?? [])
    .map((rl) => one(rl.requirement))
    .filter((r): r is ReqBrief => !!r && r.status === "active")
    .sort((a, b) => (a.reconfirm_date ?? "9999").localeCompare(b.reconfirm_date ?? "9999"));
  const here = `/entities/${id}`;

  // Roles derived from the relationships actually on file.
  const roles: string[] = [];
  if ((owned ?? []).some((o) => o.is_current)) roles.push("Owner");
  if ((leasesAsTenant ?? []).some((l) => l.is_current) || (tenancies ?? []).some((t) => t.is_current)) roles.push("Tenant");
  if ((leasesAsLandlord ?? []).some((l) => l.is_current)) roles.push("Landlord");
  if ((projectLinks ?? []).length > 0) roles.push("Deal party");
  if ((reqLinks ?? []).length > 0) roles.push("Requirement");

  return (
    <div className="p-8 max-w-5xl mx-auto">
      <Link href="/entities" className="text-sm text-blue-600 underline">
        ← All entities
      </Link>

      {loadErrors.length > 0 && (
        <div className="mt-3 border border-red-300 bg-red-50 rounded-lg p-3 text-sm text-red-700">
          Some sections failed to load: {loadErrors.join(" | ")}
        </div>
      )}

      <h1 className="text-2xl font-semibold mt-2 mb-1">
        {entity.name}
        {entity.display_code && <span className="text-gray-400 font-normal"> — {entity.display_code}</span>}
      </h1>
      <p className="text-gray-500 mb-2">
        {entity.trade_name && <>d/b/a {entity.trade_name} · </>}
        {[entity.entity_type, entity.industry].filter(Boolean).join(" · ")}
      </p>
      {roles.length > 0 && (
        <p className="mb-6 flex gap-2 flex-wrap">
          {roles.map((r) => (
            <span key={r} className="text-xs border border-gray-300 rounded px-2 py-0.5 text-gray-700">
              {r}
            </span>
          ))}
        </p>
      )}

      <div className="grid grid-cols-3 gap-4 mb-6 border border-gray-200 rounded-lg p-4">
        <Field label="Primary contact">
          {primary ? (
            <Link href={contactHref(primary.id)} className="text-blue-600 underline">
              {personName(primary)}
            </Link>
          ) : (
            "—"
          )}
        </Field>
        <Field label="Website">
          {entity.website ? (
            <a href={entity.website.startsWith("http") ? entity.website : `https://${entity.website}`} target="_blank" rel="noreferrer" className="text-blue-600 underline">
              {entity.website}
            </a>
          ) : (
            "—"
          )}
        </Field>
        <Field label="Also known as">
          {(aliases ?? []).length ? (aliases ?? []).map((a) => a.alias).join("; ") : "—"}
        </Field>
      </div>

      <NotesBox text={entity.notes} />

      <LogActivityForm
        defaultOpen={openLog}
        returnPath={here}
        entityId={entity.id}
        projects={(projectLinks ?? [])
          .map((pl) => one(pl.project))
          .filter((p): p is NonNullable<typeof p> => !!p)
          .map((p) => ({ id: p.id, label: `${p.project_code} — ${p.client_name}` }))}
        preferredContacts={allContacts.filter((c) => people.has(c.id))}
        allContacts={allContacts}
      />

      <BrandProfile
        entityId={entity.id}
        brand={brand ?? null}
        categories={categories}
        people={brandPeople}
        requirements={brandRequirements}
        metroLocations={Number(brandView?.metro_locations ?? 0)}
      />

      <Section title="Open tasks" count={tasks?.length ?? 0}>
        <TaskList tasks={tasks ?? []} returnPath={here} contacts={allContacts} />
      </Section>

      <LicensePanel entityId={entity.id} />

      <Section title="People" count={people.size}>
        {people.size === 0 ? (
          <Empty>No contacts on file for this company.</Empty>
        ) : (
          <ul className="text-sm space-y-1">
            {Array.from(people.values()).map(({ contact: c, role }) => (
              <li key={c.id}>
                <Link href={contactHref(c.id)} className="text-blue-600 underline">
                  {personName(c)}
                </Link>
                <span className="text-gray-500">
                  {c.title && <> · {c.title}</>}
                  {role && <> · {role}</>}
                  {c.phone && <> · {c.phone}</>}
                  {c.email && <> · <CopyEmail email={c.email} /></>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Properties owned" count={owned?.length ?? 0}>
        {(owned ?? []).length === 0 ? (
          <Empty>No ownership on file.</Empty>
        ) : (
          <ul className="text-sm space-y-1">
            {(owned ?? []).map((o) => {
              const p = one(o.property);
              if (!p) return null;
              return (
                <li key={o.id}>
                  <Link href={propertyHref(p.id)} className="text-blue-600 underline">
                    {propertyLabel(p)}
                  </Link>
                  <span className="text-gray-500">
                    {o.is_current ? " · current" : " · former"}
                    {o.is_headquarters && " · HQ"}
                    {o.ownership_start_date && <> · since {o.ownership_start_date}</>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {(saleComps ?? []).length + (leaseComps ?? []).length > 0 && (
        <Section title="Comps" count={(saleComps ?? []).length + (leaseComps ?? []).length}>
          <ul className="text-sm space-y-1">
            {(saleComps ?? []).map((c) => {
              const p = one(c.property);
              const role = [c.buyer_entity_id === id ? "Bought" : null, c.seller_entity_id === id ? "Sold" : null]
                .filter(Boolean)
                .join(" / ");
              return (
                <li key={c.id}>
                  <b>{role}</b> {c.sale_date ?? "date unknown"} ·{" "}
                  {p ? (
                    <Link href={propertyHref(p.id)} className="text-blue-600 underline">
                      {propertyLabel(p)}
                    </Link>
                  ) : (
                    c.property_address
                  )}
                  <span className="text-gray-500">
                    {c.sale_price != null && <> · {money(c.sale_price)}</>}
                    {c.price_per_sf != null && <> · ${c.price_per_sf}/SF</>}
                    {c.cap_rate != null && <> · {c.cap_rate}% cap</>}
                  </span>
                </li>
              );
            })}
            {(leaseComps ?? []).map((c) => {
              const p = one(c.property);
              const role = [c.landlord_entity_id === id ? "Landlord" : null, c.tenant_entity_id === id ? "Tenant" : null]
                .filter(Boolean)
                .join(" / ");
              const rent = c.final_rent ?? c.asking_rent;
              return (
                <li key={c.id}>
                  <b>Lease ({role})</b> {c.lease_date ?? "date unknown"} ·{" "}
                  {p ? (
                    <Link href={propertyHref(p.id)} className="text-blue-600 underline">
                      {propertyLabel(p)}
                    </Link>
                  ) : (
                    c.property_address
                  )}
                  <span className="text-gray-500">
                    {c.tenant && c.tenant_entity_id !== id && <> · {c.tenant}</>}
                    {c.sf != null && <> · {c.sf.toLocaleString()} SF</>}
                    {rent != null && <> · ${rent}/SF</>}
                  </span>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Leases as tenant" count={leasesAsTenant?.length ?? 0}>
        <LeaseList leases={leasesAsTenant ?? []} hide="tenant" />
      </Section>

      {(leasesAsLandlord ?? []).length > 0 && (
        <Section title="Leases as landlord" count={leasesAsLandlord!.length}>
          <LeaseList leases={leasesAsLandlord!} hide="landlord" />
        </Section>
      )}

      {(tenancies ?? []).length > 0 && (
        <Section title="Tenancy links (legacy)" count={tenancies!.length}>
          <ul className="text-sm space-y-1">
            {tenancies!.map((t) => {
              const p = one(t.property);
              if (!p) return null;
              return (
                <li key={t.id}>
                  <Link href={propertyHref(p.id)} className="text-blue-600 underline">
                    {propertyLabel(p)}
                  </Link>
                  <span className="text-gray-500">
                    {t.is_current ? " · current" : " · former"}
                    {t.lease_end_date && <> · ends {t.lease_end_date}</>}
                  </span>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Deals" count={projectLinks?.length ?? 0}>
        {(projectLinks ?? []).length === 0 ? (
          <Empty>Not linked to any project.</Empty>
        ) : (
          <ul className="text-sm space-y-1">
            {(projectLinks ?? []).map((pl) => {
              const p = one(pl.project);
              if (!p) return null;
              return (
                <li key={pl.id}>
                  <Link href={projectHref(p.id)} className="text-blue-600 underline">
                    {p.project_code}
                  </Link>
                  <span className="text-gray-500">
                    {" "}
                    {p.project_type} · {p.client_name} · {p.status}
                    {pl.role && <> · {pl.role}</>}
                    {pl.split_pct != null && <> · split {pl.split_pct}%</>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {(reqLinks ?? []).length > 0 && (
        <Section title="Requirements" count={reqLinks!.length}>
          <ul className="text-sm space-y-1">
            {reqLinks!.map((rl) => {
              const r = one(rl.requirement);
              if (!r) return null;
              return (
                <li key={rl.id}>
                  <Link href={requirementHref(r.id)} className="text-blue-600 underline">
                    {r.display_code ?? "Requirement"}
                  </Link>{" "}
                  <span className="text-gray-500">
                    {[r.deal_type, r.property_type, r.target_location, r.status].filter(Boolean).join(" · ")}
                  </span>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {(signals ?? []).length > 0 && (
        <Section title="Owner signals" count={signals!.length}>
          <p className="text-xs text-amber-700 mb-2">Confidential — not client-facing.</p>
          <ul className="text-sm space-y-1">
            {signals!.map((s) => {
              const p = one(s.property);
              return (
                <li key={s.id}>
                  {s.signal_date} · {s.signal_type}
                  {s.indicated_price != null && <> · {money(s.indicated_price)}</>}
                  {s.indicated_rent != null && <> · {money(s.indicated_rent)} {s.indicated_rent_basis ?? ""}</>}
                  {p && (
                    <>
                      {" · "}
                      <Link href={propertyHref(p.id)} className="text-blue-600 underline">
                        {propertyLabel(p)}
                      </Link>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Activity" count={activity?.length ?? 0}>
        <ActivityFeed rows={activity ?? []} hide="entity" returnPath={here} contacts={allContacts} />
      </Section>
    </div>
  );
}
