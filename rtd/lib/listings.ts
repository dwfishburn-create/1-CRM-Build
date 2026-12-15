// RTD Shared Listings (migration 053, 12/15/2026). A listing Dan co-lists with
// a colleague shows here to its co-brokers only (and Dan). The card carries
// public marketing facts only; the prospect list is the listing's Prospect
// Checklist from the CRM, same permanent #s. Adds and logged touches go
// straight into the CRM — no review step (Dan, 12/15/2026).
//
// Plain constants and formatters only: safe to import anywhere.

export type Touch = { at: string; type: string; who: string | null; summary: string | null };

export type ListingProspect = {
  id: string;
  prospect_no: number | null;
  name: string;
  has_person: boolean;
  title: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  stage: string | null;
  source: string | null;
  first_contact_date: string | null;
  working_by: string | null;
  next_step: string | null;
  note: string | null;
  added_by: string | null;
  ca_signed_on: string | null;
  package_sent: boolean;
  offer_made: boolean;
  last_touch: Touch | null;
};

export type ListingCard = {
  id: string;
  project_code: string;
  project_type: string;
  status: string;
  shared_at: string | null;
  address: string | null;
  city: string | null;
  property_type: string | null;
  building_sf: number | null;
  land_acres: number | null;
  photo_url: string | null;
  market_status: string | null;
  lat: number | null;
  lng: number | null;
  listing_type: string | null;
  asking_price: number | null;
  asking_rate: number | null;
  rate_basis: string | null;
  listing_sf: number | null;
  flyer_label: string | null;
  flyer_url: string | null;
  la_executed_on?: string | null; // migration 056
  la_expires_on?: string | null; // migration 056
  prospect_list_due_on?: string | null; // migration 057
};

export type ListingSummary = ListingCard & {
  prospects: number;
  active_prospects: number;
  last_touch_at: string | null;
  team?: string[]; // migration 054; absent before it is applied
};

export type RecentTouch = Touch & { next_step: string | null; prospect_no: number | null; name: string | null };

export type ListingDetail = ListingCard & {
  me: { display_name: string; is_admin: boolean };
  team: string[];
  prospects: ListingProspect[];
  recent: RecentTouch[];
};

export const STAGES = [
  { value: "cold", label: "Cold" },
  { value: "contacted", label: "Contacted" },
  { value: "brochure_sent", label: "Brochure sent" },
  { value: "ca_pending", label: "CA pending" },
  { value: "ca_signed", label: "CA signed" },
  { value: "package_sent", label: "Package sent" },
  { value: "touring", label: "Touring" },
  { value: "offer", label: "Offer" },
  { value: "under_contract", label: "Under contract" },
  { value: "on_hold", label: "On hold / timing" },
  { value: "passed", label: "Passed" },
] as const;

export const SOURCES = [
  { value: "prospect_sheet", label: "Prospect sheet" },
  { value: "inbound_call", label: "Inbound call" },
  { value: "inbound_email", label: "Inbound email" },
  { value: "sign_call", label: "Sign call" },
  { value: "broker", label: "Broker" },
  { value: "referral", label: "Referral" },
  { value: "loopnet", label: "LoopNet" },
  { value: "crexi", label: "Crexi" },
  { value: "costar", label: "CoStar" },
  { value: "other", label: "Other" },
] as const;

/** activity_type values written by rtd_listing_log_touch (same names as the CRM's quick-log). */
export const TOUCH_TYPES = [
  "Call – talked",
  "Call – left message",
  "Call – no answer",
  "Text",
  "Email sent",
  "Meeting",
  "Tour",
  "Package sent",
  "Note",
] as const;

export const stageLabel = (v: string | null) => STAGES.find((s) => s.value === v)?.label ?? (v || "No stage");

const TYPE_LABEL: Record<string, string> = { CL: "Lease listing", CS: "Sale listing", L: "Land listing", SL: "Sublease listing" };
export const listingKind = (t: string) => TYPE_LABEL[t.split("/")[0].toUpperCase()] ?? "Listing";

const money = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 2)}M` : `$${Math.round(n).toLocaleString("en-US")}`;

export function askingLabel(c: ListingCard): string {
  if (c.asking_price != null) return money(Number(c.asking_price));
  if (c.asking_rate != null) return `$${Number(c.asking_rate).toFixed(2)}${c.rate_basis ? ` ${c.rate_basis}` : " /SF"}`;
  return "Not posted";
}

export function sizeLabel(c: ListingCard): string {
  const parts: string[] = [];
  if (c.land_acres != null) parts.push(`${Number(c.land_acres).toLocaleString("en-US", { maximumFractionDigits: 2 })} AC`);
  const sf = c.listing_sf ?? c.building_sf;
  if (sf != null) parts.push(`${Math.round(Number(sf)).toLocaleString("en-US")} SF`);
  return parts.join(" · ") || "—";
}

export function titleOf(c: ListingCard): string {
  return c.address ? `${c.address}${c.city ? `, ${c.city}` : ""}` : c.project_code;
}

export function mapLink(c: ListingCard): string | null {
  return c.lat != null && c.lng != null ? `https://www.google.com/maps?q=${c.lat},${c.lng}` : null;
}

/** "Jami Heidemann" → "Jami". */
export const firstName = (n: string | null) => (n ? n.split(" ")[0] : "");
