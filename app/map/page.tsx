import { supabase } from "@/lib/supabase";
import MapClient from "./MapClient";
import { layersForProperty, type DealLink, type LayerKey } from "@/lib/mapLayers";
import { DF_PROJECT_CODE, dealFlowCategory, type DealFlowInfo, type DealFlowSend } from "@/lib/dealFlow";

export const dynamic = "force-dynamic";

export type MapProperty = {
  id: string;
  display_code: string | null;
  address: string;
  city: string | null;
  state: string | null;
  property_type: string | null;
  building_sf: number | null;
  land_acres: number | null;
  research_status: string | null;
  market_status: string | null;
  priority: string | null;
  notes: string | null;
  latitude: number | null;
  longitude: number | null;
  parent_property_id?: string | null;
  suite_number?: string | null;
  source_system?: string | null;
  photo_url?: string | null; // migration 035; null → satellite crop in the card
  price_line?: string | null; // migration 036: latest asking + change since first listed
  // Derived server-side for the 11/10/2026 map hub (lib/mapLayers.ts).
  layers?: LayerKey[];
  deals?: DealLink[];
  owners?: { id: string; name: string; is_current: boolean }[];
  // 12/11/2026: buyer/seller/landlord stay as typed on the comp; the popup
  // hyperlinks any name that matches a CRM entity/contact tied to the property.
  comps?: {
    kind: "sale" | "lease";
    date: string | null;
    summary: string;
    // entity_id (migration 052, 12/15/2026) links the party straight to its
    // Entities record; without it the popup falls back to the name match.
    parties: { label: string; name: string; entity_id?: string | null }[];
  }[];
  // People tied to the property in the CRM: owner entities' contacts
  // (contact_entities) and property_contacts (buyer/seller/broker, any role).
  people?: { kind: "contact" | "entity"; id: string; name: string; role: string | null; via: string | null }[];
  links?: { label: string; url: string | null }[];
  // Deal Flow view (12/10/2026): set only for properties linked to DF-Deal Flow.
  deal_flow?: DealFlowInfo | null;
};

type PriceSummaryRow = {
  property_id: string;
  listing_type: string;
  status: string;
  asking_price: number | null;
  asking_rate: number | null;
  rate_basis: string | null;
  first_seen_on: string;
  days_observed: number;
  pct_change_since_first: number | null;
};

export type SavedPolygonRow = {
  id: string;
  name: string;
  geojson: { type: "Polygon"; coordinates: [number, number][][] };
  project_id: string | null;
  notes: string | null;
  project: { project_code: string; client_name: string } | { project_code: string; client_name: string }[] | null;
};

export type ProjectOption = {
  id: string;
  project_code: string;
  client_name: string;
};

// Live in-app map screen — roadmap item 7 (research-status markers +
// polygon/territory tool). See CRM_Requirements_and_Decisions_Log.md,
// 8/20/2026 decisions and the 8/26/2026 "Property map feature split"
// (this is a live screen, not a one-off Claude-built file — see the
// Property Survey — HTML Map Standard for that other, client-facing kind
// of map). Server component fetches everything once; MapClient (a client
// component) owns the Leaflet map, the draw tool, and all filtering.
// PostgREST caps a select at 1,000 rows; the map needs every touched
// property (RealNex adds ~3,000), so page through.
async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[]; error: string | null }> {
  const pageSize = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) return { data: out, error: error.message };
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return { data: out, error: null };
}

type DealRow = {
  property_id: string;
  status: string | null;
  notes: string | null;
  project: { id: string; project_code: string; project_type: string | null; client_name: string | null; status: string | null } | null;
};
type OwnerRow = { property_id: string; is_current: boolean; entity: { id: string; name: string } | null };
type PersonRef = { id: string; first_name: string | null; last_name: string | null };
type PropContactRow = {
  property_id: string;
  role: string | null;
  is_current: boolean;
  contact: PersonRef | PersonRef[] | null;
  entity: { id: string; name: string } | { id: string; name: string }[] | null;
};
type ContactEntityRow = { entity_id: string; role: string | null; contact: PersonRef | PersonRef[] | null };
type SaleCompRow = {
  property_id: string;
  sale_date: string | null;
  sale_price: number | null;
  price_per_sf: number | null;
  cap_rate: number | null;
  buyer: string | null;
  seller: string | null;
  buyer_entity_id: string | null;
  seller_entity_id: string | null;
};
type LeaseCompRow = {
  property_id: string;
  lease_date: string | null;
  tenant: string | null;
  sf: number | null;
  final_rent: number | null;
  asking_rent: number | null;
  landlord: string | null;
  landlord_entity_id: string | null;
};
type SendRow = {
  display_code: string | null;
  requirement_id: string;
  property_id: string;
  sent_on: string | null;
  response: string | null;
  requirement: { display_code: string | null } | { display_code: string | null }[] | null;
  contact: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null;
};
type ReqPartyRow = {
  requirement_id: string;
  entity: { name: string } | { name: string }[] | null;
  contact: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null;
};
const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));
const personName = (c: { first_name: string | null; last_name: string | null } | null) =>
  c ? [c.first_name, c.last_name].filter(Boolean).join(" ") || null : null;

type LinkRow = { property_id: string; label: string; url: string | null };

function money(n: number | null | undefined) {
  return n == null ? null : `$${Math.round(n).toLocaleString()}`;
}

export default async function MapPage({ searchParams }: PageProps<"/map">) {
  const sp = await searchParams;
  const initialView = (Array.isArray(sp.view) ? sp.view[0] : sp.view) === "dealflow" ? "dealflow" : "all";
  // Listing price summary (migration 036) — small table, one row per listing.
  const { data: priceSummary } = await supabase
    .from("listing_price_summary")
    .select("property_id, listing_type, status, asking_price, asking_rate, rate_basis, first_seen_on, days_observed, pct_change_since_first")
    .returns<PriceSummaryRow[]>();
  const priceBy = new Map<string, string>();
  for (const r of priceSummary ?? []) {
    const ask =
      r.asking_price != null
        ? money(r.asking_price)
        : r.asking_rate != null
          ? `$${r.asking_rate}/SF${r.rate_basis ? ` ${r.rate_basis}` : ""}`
          : "price n/a";
    const kind = r.listing_type === "sale" || r.listing_type === "land" ? "For sale" : r.listing_type === "sublease" ? "Sublease" : "For lease";
    const chg =
      r.pct_change_since_first != null && r.pct_change_since_first !== 0
        ? ` · ${r.pct_change_since_first > 0 ? "+" : ""}${r.pct_change_since_first}% since ${r.first_seen_on}`
        : "";
    const st = ["sold", "leased", "under_contract", "withdrawn", "expired"].includes(r.status) ? ` · ${r.status.replace("_", " ")}` : "";
    const line = `${kind} ${ask}${chg}${st}`;
    priceBy.set(r.property_id, priceBy.has(r.property_id) ? `${priceBy.get(r.property_id)} | ${line}` : line);
  }

  const [props, deals, owners, saleComps, leaseComps, links, { data: savedPolygons }, { data: projects }, sends, reqParties, propContacts, contactEntities] =
    await Promise.all([
      fetchAll<MapProperty>((a, b) =>
        supabase
          .from("properties")
          .select(
            "id, display_code, address, city, state, property_type, building_sf, land_acres, research_status, market_status, priority, notes, latitude, longitude, parent_property_id, suite_number, source_system, photo_url"
          )
          .order("address", { ascending: true })
          .range(a, b)
          .returns<MapProperty[]>()
      ),
      fetchAll<DealRow>((a, b) =>
        supabase
          .from("project_properties")
          .select("property_id, status, notes, project:projects(id, project_code, project_type, client_name, status)")
          .range(a, b)
          .returns<DealRow[]>()
      ),
      fetchAll<OwnerRow>((a, b) =>
        supabase
          .from("property_owner")
          .select("property_id, is_current, entity:entities(id, name)")
          .range(a, b)
          .returns<OwnerRow[]>()
      ),
      fetchAll<SaleCompRow>((a, b) =>
        supabase
          .from("sale_comps")
          .select("property_id, sale_date, sale_price, price_per_sf, cap_rate, buyer, seller, buyer_entity_id, seller_entity_id")
          .not("property_id", "is", null)
          .range(a, b)
          .returns<SaleCompRow[]>()
      ),
      fetchAll<LeaseCompRow>((a, b) =>
        supabase
          .from("lease_comps")
          .select("property_id, lease_date, tenant, sf, final_rent, asking_rent, landlord, landlord_entity_id")
          .not("property_id", "is", null)
          .range(a, b)
          .returns<LeaseCompRow[]>()
      ),
      fetchAll<LinkRow>((a, b) =>
        supabase
          .from("reference_links")
          .select("property_id, label, url")
          .not("property_id", "is", null)
          .range(a, b)
          .returns<LinkRow[]>()
      ),
      supabase
        .from("saved_polygons")
        .select("id, name, geojson, project_id, notes, project:projects(project_code, client_name)")
        .order("name", { ascending: true })
        .returns<SavedPolygonRow[]>(),
      supabase
        .from("projects")
        .select("id, project_code, client_name")
        .is("archived_at", null)
        .order("project_code", { ascending: true })
        .returns<ProjectOption[]>(),
      // Deal Flow view: offerings sent to buyers (internal only).
      fetchAll<SendRow>((a, b) =>
        supabase
          .from("requirement_match_sends")
          .select(
            "display_code, requirement_id, property_id, sent_on, response, requirement:requirements!requirement_id(display_code), contact:contacts!contact_id(first_name, last_name)"
          )
          .not("property_id", "is", null)
          .order("sent_on", { ascending: false })
          .range(a, b)
          .returns<SendRow[]>()
      ),
      fetchAll<ReqPartyRow>((a, b) =>
        supabase
          .from("requirement_parties")
          .select("requirement_id, entity:entities(name), contact:contacts(first_name, last_name)")
          .range(a, b)
          .returns<ReqPartyRow[]>()
      ),
      fetchAll<PropContactRow>((a, b) =>
        supabase
          .from("property_contacts")
          .select("property_id, role, is_current, contact:contacts(id, first_name, last_name), entity:entities(id, name)")
          .range(a, b)
          .returns<PropContactRow[]>()
      ),
      fetchAll<ContactEntityRow>((a, b) =>
        supabase
          .from("contact_entities")
          .select("entity_id, role, contact:contacts(id, first_name, last_name)")
          .range(a, b)
          .returns<ContactEntityRow[]>()
      ),
    ]);

  const group = <T extends { property_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const list = m.get(r.property_id) ?? [];
      list.push(r);
      m.set(r.property_id, list);
    }
    return m;
  };
  const dealsBy = group(deals.data);
  const ownersBy = group(owners.data);
  const saleBy = group(saleComps.data);
  const leaseBy = group(leaseComps.data);
  const linksBy = group(links.data);
  const sendsBy = group(sends.data);
  const propContactsBy = group(propContacts.data);
  const contactsByEntity = new Map<string, ContactEntityRow[]>();
  for (const r of contactEntities.data) {
    const list = contactsByEntity.get(r.entity_id) ?? [];
    list.push(r);
    contactsByEntity.set(r.entity_id, list);
  }
  // A requirement's buyer = its first linked entity, else its first person.
  const buyerByReq = new Map<string, string>();
  for (const r of reqParties.data) {
    const ent = one(r.entity)?.name;
    if (ent && !buyerByReq.has(`e:${r.requirement_id}`)) buyerByReq.set(`e:${r.requirement_id}`, ent);
    const person = personName(one(r.contact));
    if (person && !buyerByReq.has(`c:${r.requirement_id}`)) buyerByReq.set(`c:${r.requirement_id}`, person);
  }
  const buyerFor = (reqId: string) => buyerByReq.get(`e:${reqId}`) ?? buyerByReq.get(`c:${reqId}`) ?? null;

  // A space (suite) inherits its parent building's pin when it has none of
  // its own, and its deals also show on the parent so nothing hides behind a
  // missing geocode.
  const byId = new Map(props.data.map((p) => [p.id, p]));

  const properties: MapProperty[] = props.data.map((p) => {
    const parent = p.parent_property_id ? byId.get(p.parent_property_id) : undefined;
    const d: DealLink[] = (dealsBy.get(p.id) ?? [])
      .filter((r) => r.project)
      .map((r) => ({
        project_id: r.project!.id,
        project_code: r.project!.project_code,
        project_type: r.project!.project_type,
        client_name: r.project!.client_name,
        project_status: r.project!.status,
        link_status: r.status,
      }));
    const dfLink = (dealsBy.get(p.id) ?? []).find((r) => r.project?.project_code === DF_PROJECT_CODE);
    const dfSends: DealFlowSend[] = (sendsBy.get(p.id) ?? []).map((s) => ({
      code: s.display_code,
      requirement: one(s.requirement)?.display_code ?? null,
      buyer: buyerFor(s.requirement_id) ?? personName(one(s.contact)),
      sent_on: s.sent_on,
      response: s.response,
    }));
    const deal_flow: DealFlowInfo | null = dfLink
      ? { category: dealFlowCategory(dfLink.notes, dfSends.length), note: dfLink.notes, sends: dfSends }
      : null;
    const comps = [
      ...(saleBy.get(p.id) ?? []).map((c) => ({
        kind: "sale" as const,
        date: c.sale_date,
        summary: [money(c.sale_price), c.price_per_sf ? `$${c.price_per_sf}/SF` : null, c.cap_rate ? `${c.cap_rate}% cap` : null]
          .filter(Boolean)
          .join(" · ") || "Sale (price unknown)",
        parties: [
          c.buyer ? { label: "Buyer", name: c.buyer, entity_id: c.buyer_entity_id } : null,
          c.seller ? { label: "Seller", name: c.seller, entity_id: c.seller_entity_id } : null,
        ].filter((x): x is { label: string; name: string; entity_id: string | null } => x != null),
      })),
      ...(leaseBy.get(p.id) ?? []).map((c) => ({
        kind: "lease" as const,
        date: c.lease_date,
        summary: [c.tenant, c.sf ? `${c.sf.toLocaleString()} SF` : null, c.final_rent ?? c.asking_rent ? `$${c.final_rent ?? c.asking_rent}/SF` : null]
          .filter(Boolean)
          .join(" · ") || "Lease",
        parties: c.landlord ? [{ label: "Landlord", name: c.landlord, entity_id: c.landlord_entity_id }] : [],
      })),
    ];
    return {
      ...p,
      // Cards show ~160 chars; don't ship RealNex's long notes for ~4,000 pins.
      notes: p.notes ? p.notes.slice(0, 240) : null,
      latitude: p.latitude ?? parent?.latitude ?? null,
      longitude: p.longitude ?? parent?.longitude ?? null,
      photo_url: p.photo_url ?? parent?.photo_url ?? null,
      price_line: priceBy.get(p.id) ?? null,
      deals: d,
      owners: (ownersBy.get(p.id) ?? [])
        .filter((o) => o.entity)
        .map((o) => ({ id: o.entity!.id, name: o.entity!.name, is_current: o.is_current })),
      people: peopleFor(p.id),
      comps,
      links: (linksBy.get(p.id) ?? []).map((l) => ({ label: l.label, url: l.url })),
      deal_flow,
      layers: layersForProperty({ deals: d, market_status: p.market_status, hasSaleComp: comps.some((c) => c.kind === "sale"), hasLeaseComp: comps.some((c) => c.kind === "lease"), source_system: p.source_system }),
    };
  });

  function peopleFor(propertyId: string): NonNullable<MapProperty["people"]> {
    const out: NonNullable<MapProperty["people"]> = [];
    const seen = new Set<string>();
    const add = (x: NonNullable<MapProperty["people"]>[number]) => {
      const k = `${x.kind}:${x.id}:${x.via ?? ""}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(x);
    };
    for (const r of propContactsBy.get(propertyId) ?? []) {
      const c = one(r.contact);
      const e = one(r.entity);
      const role = r.role ? `${r.role}${r.is_current ? "" : " (former)"}` : null;
      if (c) add({ kind: "contact", id: c.id, name: personName(c) ?? "—", role, via: e?.name ?? null });
      else if (e) add({ kind: "entity", id: e.id, name: e.name, role, via: null });
    }
    for (const o of ownersBy.get(propertyId) ?? []) {
      if (!o.entity) continue;
      for (const ce of contactsByEntity.get(o.entity.id) ?? []) {
        const c = one(ce.contact);
        if (c) add({ kind: "contact", id: c.id, name: personName(c) ?? "—", role: ce.role, via: o.entity.name });
      }
    }
    return out;
  }

  const ownerLinkedPropertyIds = Array.from(new Set(owners.data.map((r) => r.property_id)));
  const loadError =
    [props, deals, owners, saleComps, leaseComps, links, sends, reqParties, propContacts, contactEntities].map((r) => r.error).find(Boolean) ?? null;

  return (
    <MapClient
      properties={properties}
      loadError={loadError}
      savedPolygons={savedPolygons ?? []}
      projects={projects ?? []}
      ownerLinkedPropertyIds={ownerLinkedPropertyIds}
      initialView={initialView}
    />
  );
}
