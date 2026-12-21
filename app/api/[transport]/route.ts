import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  agentApiGet,
  agentApiPost,
  agentApiPatch,
  agentApiDelete,
  type AgentApiResult,
} from "@/lib/agentApiClient";
import { getSopChecklist } from "@/lib/sopMatrix";

// MCP connector for the CRM's Agent API — added 8/27/2026 (see
// CRM_Requirements_and_Decisions_Log.md, "standing MCP connector" entry).
//
// Why this file exists: every prior session that wanted to write to the CRM
// needed Dan to paste a fresh AGENT_API_TOKEN into the conversation, because
// that token is a write-only Vercel Secret with no durable way for a Claude
// session to hold it across conversations. This route lets Dan instead add
// ONE custom connector in Claude's own settings (Customize -> Connectors ->
// Add custom connector), using Claude's Static API Key auth mode: a header
// value entered once there, then attached automatically by Claude on every
// future request, from any session. That header is checked below against
// MCP_API_TOKEN — a separate secret from AGENT_API_TOKEN, so this connector
// can be rotated or revoked independently of direct Agent API/curl access.
//
// Every tool here is a thin pass-through to the matching existing
// /api/agent/* Route Handler (see lib/agentApiClient.ts) rather than a
// second copy of its insert/validation logic — deliberately, so there is
// exactly one place each table's field handling lives.
//
// Scope (v1): the eight resources actually used for "get a new listing/deal
// into the CRM" (entities, contacts, properties, projects, and the four
// link/log tables) — the workflow this was built to remove the token-paste
// step from. tasks/sale-comps/lease-comps were not wrapped at first; tasks
// and sale-comps have since been (sale comps 12/14/2026, connector 1.28.0,
// with the commission-payment voucher fields and update/delete reference
// links). lease-comps is still unwrapped.
//
// contact_entities added 8/31/2026 (migration 009) — a contact<->entity
// many-to-many link, for when one person is a principal of more than one
// company. See the "Contact<->Entity relationship is 1:1" decision in
// CRM_Requirements_and_Decisions_Log.md.
//
// requirements/requirement_parties added 9/3/2026 — the `requirements` and
// `requirement_parties` tables and their /api/agent/* routes already
// existed (built 8/25/2026, see CRM_Requirements_and_Decisions_Log.md) but
// were never wrapped as MCP tools, so every requirement had to go in via
// the web form. Wrapped the same way as everything else here: a thin
// pass-through to the existing routes, no new insert/validation logic.
//
// spaces/leases added 9/8/2026 — the Space/Lease data model (migration 011,
// Phase 1) was built the same day but shipped schema-only, with the first
// real data (The Shoppes at Lexington rent roll) loaded directly via the
// Supabase REST API rather than through any Agent API route or MCP tool.
// This closes that gap — see CRM_Requirements_and_Decisions_Log.md.
//
// lease-events/property-expenses added — Phase 2 of the Space/Lease data
// model (migration 012), closing the two items deliberately parked at
// Phase 1 (9/8/2026) until that core was proven against real rent-roll
// data. Same thin-pass-through convention as everything else here.
//
// update_requirement added 9/13/2026 — the 9/3/2026 Requirements build
// shipped create/list/link but no way to edit an existing requirement
// afterward (flagged 9/11/2026 — see CRM_Requirements_and_Decisions_Log.md).
// Same thin-pass-through convention, now against a new PATCH handler on
// the existing /api/agent/requirements route.
//
// get_sop_matrix / update_sop_matrix added 9/14/2026, and get_sop_checklist
// became async in the same pass — migration 013 moved the companion-SOP
// routing matrix out of a hardcoded copy in lib/sopMatrix and into the
// sop_matrix table. See CRM_Requirements_and_Decisions_Log.md, 9/14/2026:
// the old static copy was never actually WRONG, but re-syncing it meant a
// code change plus a deploy, so it sat at 2026-08-26 while the SOP doc moved
// to 2026-09-05 and nobody reconciled it. It also could not report a gap for
// an SOP that had no row at all, which is how the missing Due Diligence
// Documents SOP stayed invisible on a live BR deal. Both are now data
// problems rather than code problems.
//
// get_sop_checklist stays a direct lib call rather than a pass-through,
// which is how it has always worked — it does its own shaping and has no
// insert/validation logic to duplicate. The two new tools follow the normal
// pass-through convention against /api/agent/sop-matrix.
//
// find_contact / merge_contacts / delete_contact added 9/15/2026, and
// list_contacts / list_entities gained search, offset and field selection in
// the same pass — findings #1, #2 and #4 in
// CRM_Findings_2026-09-15_BR-HyVee.md, from running the BR-Hy-Vee 108th &
// Hwy 370 title commitment through the CRM.
//
// The short version of why all of this shipped together: list_contacts had
// no lookup and returned every column of every row, so checking whether a
// person already existed meant dumping all 64 records (over the tool
// response cap, twice) and grepping the dump. Without that check a duplicate
// got created — CON-0068, which was already on file as Daniel E. Moore
// (CON-0058) — and with no merge or delete, the fix could only be a
// permanent tombstone row. No lookup creates duplicates; no merge makes them
// permanent. Fixing either alone leaves half the problem, so neither shipped
// alone.
//
// Note on naming: find_contact is a thin wrapper over the same search
// parameter list_contacts now accepts, and that redundancy is deliberate.
// Tools get reached for by name. A session hunting "does this person exist"
// will find find_contact immediately; it may never notice that list_contacts
// grew a search parameter.
//
// find_entity / merge_entities / delete_entity / find_property /
// merge_properties / delete_property / add_entity_alias /
// list_entity_aliases / delete_entity_alias added 9/24/2026 (migration 016),
// and list_properties gained search, offset and field selection in the same
// pass. This is the second half of the duplicate-prevention work 014 started,
// and the gate on the RealNex import (Dan's call, 9/22/2026).
//
// The audit that prompted it: 014 fixed contacts and left the other two core
// tables where contacts had been. Entities had no alias list, no near-match
// check and no merge — list_entities' own description admitted that a
// duplicate entity "becomes permanent." Properties had no lookup at all.
// And create_contact, though find_contact now sat beside it, still checked
// nothing itself; its description told the caller to remember, which is the
// discipline that failed four times in three days.
//
// So the check moved into the write path. create_contact, create_entity and
// create_property now run a near-match query server-side and REFUSE a create
// that looks like an existing record, returning the candidates so the caller
// can link to it instead. allow_duplicate overrides, deliberately, for the
// real two-people-same-name case. 26,156 contacts are waiting to import,
// 13,642 of them in exact duplicate triples: a rule the caller has to
// remember is a rule that breaks at that volume.
//
// Retail Tenant Directory added 10/13/2026 (migration 026, connector 1.17.0):
// create_retail_brand / update_retail_brand / find_retail_brands /
// mark_retail_brand_verified / list_retail_categories, plus
// update_contact_entity. create_requirement / update_requirement gained
// confidence, source_date, reconfirm_date and target_markets, and
// link_contact_entity gained job history (is_current, started_on, ended_on).
// Same thin-pass-through convention: the validation lives once, in
// lib/retailBrands.ts and lib/requirementReconfirm.ts, shared with the web
// screens.
//
// Nebraska liquor licenses added 10/26/2026 (migration 032, connector 1.18.0):
// find_liquor_licenses / list_liquor_operators / list_liquor_license_changes /
// get_liquor_license_status / link_liquor_license / list_liquor_brand_matches /
// decide_liquor_brand_match. The roster is a reference dataset, not CRM
// records; the validation lives once, in lib/liquorLicenses.ts.

function toolResult(result: AgentApiResult) {
  if (!result.ok) {
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: `Agent API error (HTTP ${result.status}): ${JSON.stringify(result.body)}`,
        },
      ],
    };
  }
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result.body, null, 2) }],
  };
}

const limitArg = { limit: z.number().int().min(1).max(200).optional() };

// Provenance (migration 018, wired through 9/24/2026). Optional on every
// create tool whose table carries the columns. source_record_id is the foreign
// system's own key (e.g. a RealNex space GUID); (source_system,
// source_record_id) is unique per table, so loading the same foreign record
// twice is refused rather than duplicated. source_batch_id groups one load run
// so it can be reversed.
const provenanceArgs = {
  source_system: z.string().optional(),
  source_record_id: z.string().optional(),
  source_batch_id: z.string().optional(),
};

// Retail Tenant Directory closed lists (migration 026). These mirror the CHECK
// constraints and lib/retailBrands.ts; the descriptions below spell them out
// because a schema enum is not always shown to the model.
const TARGET_MARKET_VALUES = ["omaha_metro", "lincoln", "greater_nebraska", "cb_western_iowa"] as const;
const FACILITY_TYPE_VALUES = [
  "free_standing",
  "end_cap",
  "neighborhood_strip",
  "regional_strip",
  "power_center",
  "lifestyle_center",
  "regional_mall",
  "outlet_mall",
  "downtown",
  "kiosk",
] as const;
const EXPANSION_STATUS_VALUES = ["expanding", "selective", "not_expanding", "contracting", "unknown"] as const;
const MARKETS_TEXT =
  "omaha_metro (Omaha Metro), lincoln (Lincoln), greater_nebraska (Greater Nebraska), " +
  "cb_western_iowa (Council Bluffs / Western Iowa)";
const FACILITY_TEXT =
  "free_standing, end_cap, neighborhood_strip, regional_strip, power_center, lifestyle_center, " +
  "regional_mall, outlet_mall, downtown, kiosk";
const EXPANSION_TEXT = "expanding, selective, not_expanding, contracting, unknown";

// Requirement expansion-signal fields (migration 026), shared by
// create_requirement and update_requirement.
const requirementSignalArgs = {
  confidence: z.enum(["high", "medium", "low"]).nullable().optional(),
  source_date: z.string().optional(),
  reconfirm_date: z.string().optional(),
  target_markets: z.array(z.enum(TARGET_MARKET_VALUES)).optional(),
};
const requirementCriteriaArgs = {
  sides: z.array(z.enum(["tenant", "buyer", "investor", "developer"])).optional(),
  asset_classes: z
    .array(z.enum(["retail", "land", "industrial", "flex", "office", "multifamily", "hospitality", "mixed_use", "special_purpose"]))
    .optional(),
  acres_min: z.number().nullable().optional(),
  acres_max: z.number().nullable().optional(),
  cap_rate_min: z.number().nullable().optional(),
  tenancy_types: z
    .array(z.enum(["single_tenant_nnn", "multi_tenant", "vacant", "value_add", "owner_user", "ground_lease"]))
    .optional(),
  credit_floor: z.enum(["investment_grade", "national", "regional", "local"]).nullable().optional(),
  min_term_years: z.number().nullable().optional(),
  exchange_1031: z.boolean().optional(),
  exchange_identify_by: z.string().optional(),
  exchange_close_by: z.string().optional(),
  outside_markets: z.boolean().optional(),
  // migration 044 (12/5/2026, Investment Sales Matching)
  retail_subtypes: z
    .array(z.enum(["anchored_center", "unanchored_strip", "single_tenant_nnn", "pad", "freestanding", "mixed_use_retail"]))
    .optional(),
  investment_profile: z.array(z.enum(["stabilized", "value_add", "redevelopment"])).optional(),
  price_basis_note: z.string().optional(),
};
const REQUIREMENT_CRITERIA_TEXT =
  "MATCHING CRITERIA (migration 037, 11/14/2026) — what find_requirement_matches scores against: " +
  "sides (tenant | buyer = owner-user | investor | developer; decides whether sale/land or " +
  "lease/sublease listings are matched), asset_classes (retail, land, industrial, flex, office, " +
  "multifamily, hospitality, mixed_use, special_purpose — property_type stays free-text " +
  "description), target_markets, size_min/size_max (building SF), acres_min/acres_max (land), " +
  "budget_min/budget_max (price for buyers; annual rent $ for tenants), cap_rate_min (percent, 6.5 " +
  "= 6.5%), tenancy_types, credit_floor (investment_grade > national > regional > local), " +
  "min_term_years (remaining lease term), exchange_1031 + exchange_identify_by / " +
  "exchange_close_by (YYYY-MM-DD), outside_markets (true = the party wants markets outside " +
  "Dan's four, e.g. Des Moines or national; market then scores as a miss on properties inside " +
  "them — migration 038). A requirement that states acres_min/acres_max is only a strong match " +
  "when the listing's acres are known and in range. INVESTOR CRITERIA (migration 044, 12/5/2026): " +
  "retail_subtypes (anchored_center, unanchored_strip, single_tenant_nnn, pad, freestanding, mixed_use_retail — " +
  "scored against the property's retail_subtype, or read from its property_type text), investment_profile " +
  "(stabilized, value_add, redevelopment — scored against the listing: vacant/value-add tenancy reads as " +
  "value_add, leased with a cap rate or NOI as stabilized), price_basis_note (free text, not scored). An " +
  "investor-only requirement is never strong on a VACANT listing unless investment_profile includes value_add " +
  "or redevelopment, and its off-market fits are watch-list properties only (set_sale_watch). Setting " +
  "exchange_1031 with exchange_identify_by / exchange_close_by on an active requirement keeps one dated task " +
  "per date (category exchange_1031; the response reports exchange_tasks). Set only what the party actually " +
  "said — a blank criterion is not scored; record an inferred number in details, not in a criterion. Always " +
  "set sides, asset_classes and target_markets on a new requirement.";

const REQUIREMENT_SIGNAL_TEXT =
  "Expansion-signal fields (10/13/2026): confidence — exactly one of high, medium, low — how " +
  "firm the signal is (a brand's published requirement is high; \"heard they might look at " +
  "Lincoln\" is low); source_date — YYYY-MM-DD, when Dan heard it, not when it was entered; " +
  "reconfirm_date — YYYY-MM-DD, when to check it is still real; target_markets — an array " +
  "using ONLY these codes: " + MARKETS_TEXT + ". " +
  "RE-CONFIRM TASK: while status is active and reconfirm_date is set, the CRM keeps exactly one " +
  "open task (category 'reconfirm', title 'Re-confirm: <brand>') due on reconfirm_date, so it " +
  "surfaces on the Dashboard — moving the date re-dates that task; clearing the date or moving " +
  "the requirement out of active cancels it. Do not create that task yourself with create_task. " +
  "The response includes reconfirm_task (what happened to it) or reconfirm_warning.";

// Brand profile fields shared by create_retail_brand and update_retail_brand.
// nullable() so an update can clear a field with null.
const retailBrandArgs = {
  category: z.string().nullable().optional(),
  category_detail: z.string().nullable().optional(),
  size_min_sf: z.number().nullable().optional(),
  size_max_sf: z.number().nullable().optional(),
  frontage_min_ft: z.number().nullable().optional(),
  drive_thru: z.enum(["required", "preferred", "no"]).nullable().optional(),
  facility_types: z.array(z.enum(FACILITY_TYPE_VALUES)).optional(),
  site_criteria: z.string().nullable().optional(),
  operating_model: z.enum(["corporate", "franchise", "both"]).nullable().optional(),
  expansion_status: z.enum(EXPANSION_STATUS_VALUES).optional(),
  target_markets: z.array(z.enum(TARGET_MARKET_VALUES)).optional(),
  needs_verification: z.boolean().optional(),
  last_verified_on: z.string().nullable().optional(),
  verification_note: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
};
const RETAIL_BRAND_FIELDS_TEXT =
  "Fields: category — a retail_categories code from list_retail_categories (e.g. " +
  "restaurant_qsr, coffee_bakery_dessert, grocery, fitness, medical_dental); the label is also " +
  "accepted. category_detail — the finer label as given, free text (\"Restaurant (w/ " +
  "Liquor)\"). size_min_sf / size_max_sf — the brand's typical space range in square feet; " +
  "frontage_min_ft — minimum frontage in feet. drive_thru — exactly one of required, " +
  "preferred, no. facility_types — an array using ONLY these codes: " + FACILITY_TEXT + ". " +
  "site_criteria — free text by design (demographics, co-tenancy, corner/signal, parking). " +
  "operating_model — exactly one of corporate, franchise, both. expansion_status — exactly " +
  "one of " + EXPANSION_TEXT + " (defaults to unknown). target_markets — an array using ONLY " +
  "these codes: " + MARKETS_TEXT + " — Dan's four territories, where the brand is looking. " +
  "needs_verification — defaults to true on create; use mark_retail_brand_verified rather " +
  "than setting it false by hand. notes — free text. Any value outside a closed list is " +
  "refused with a 400 naming the allowed values. Metro locations are NOT a field: they are " +
  "derived from the brand's tenancies (link_property_tenant), never typed.";

// Args for the searchable, paginated list endpoints (contacts, entities).
// limit maxes at 100 rather than 200 — the server caps it there anyway as of
// 9/15/2026, and a schema that advertises a limit the server will silently
// reduce is worse than one that says the real number.
const searchableListArgs = {
  search: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
  fields: z.string().optional(),
};

const handler = createMcpHandler(
  (server) => {
    // --- entities ---
server.registerTool(
  "list_owner_signals",
  {
    title: "List owner signals",
    description:
      "List owner signals — dated indications of what a property's owner would accept " +
      "(\"I'd sell at $2.4M\", \"I'd lease at $18 NNN\", \"not interested\"). Migration 015. " +
      "Sorted NEWEST SIGNAL_DATE FIRST: the current signal for a property is the most " +
      "recent row, and older rows are kept deliberately because the movement between an " +
      "owner's numbers is negotiating leverage. Optionally filter by property_id, " +
      "contact_id, entity_id or signal_type. CONFIDENTIAL — never put this in anything " +
      "client-facing unless Dan says so.",
    inputSchema: {
      limit: z.number().int().min(1).max(200).optional(),
      property_id: z.string().optional(),
      contact_id: z.string().optional(),
      entity_id: z.string().optional(),
      signal_type: z.string().optional(),
    },
  },
  async ({ limit, property_id, contact_id, entity_id, signal_type }) =>
    toolResult(
      await agentApiGet("owner-signals", {
        limit: limit?.toString(),
        property_id,
        contact_id,
        entity_id,
        signal_type,
      })
    )
);
server.registerTool(
  "create_owner_signal",
  {
    title: "Create owner signal",
    description:
      "Record what a property owner has indicated they'd accept. property_id and " +
      "signal_type are required; signal_date defaults to today. " +
      "A NEW CONVERSATION IS A NEW ROW — call this every time an owner says something " +
      "new, even about a property that already has signals. Never update an old signal " +
      "to a newer number; the history is the point. " +
      "This is NOT a Requirement (requirements are demand — 'find this for me' — and " +
      "have no property link) and NOT properties.market_status (how a property is " +
      "marketed and what its owner would accept are independent facts). If the owner " +
      "actually engages Dan to find a buyer, that's a project, not a signal. " +
      "signal_type is free text — suggested: Would Sell, Would Lease, Would Sell or " +
      "Lease, Not Interested, Other. source is free text — suggested: Direct " +
      "Conversation, Secondhand, Inferred ('Inferred' keeps a read-between-the-lines " +
      "read distinguishable from something the owner actually said). " +
      "contact_id (who said it) and entity_id (the owner entity) are independent — " +
      "either can be known without the other. indicated_rent_basis records the unit the " +
      "rent was quoted in, because owners quote rent every possible way. " +
      "CONFIDENTIAL by default — never client-facing unless Dan says so.",
    inputSchema: {
      property_id: z.string().min(1),
      signal_type: z.string().min(1),
      signal_date: z.string().optional(),
      contact_id: z.string().optional(),
      entity_id: z.string().optional(),
      source: z.string().optional(),
      indicated_price: z.number().optional(),
      indicated_rent: z.number().optional(),
      indicated_rent_basis: z.string().optional(),
      conditions: z.string().optional(),
      notes: z.string().optional(),
    },
  },
  async (args) => toolResult(await agentApiPost("owner-signals", args))
);
server.registerTool(
  "update_owner_signal",
  {
    title: "Update owner signal",
    description:
      "CORRECT an existing owner signal by id — a mistyped price, the wrong contact, a " +
      "date off by a day. THIS IS NOT HOW YOU RECORD A CHANGED NUMBER: if the owner said " +
      "something new, call create_owner_signal instead. Overwriting a signal destroys the " +
      "history this table exists to keep. " +
      "Only the fields provided are changed; omitted fields are left as-is. Pass a " +
      "clearable string field as an empty string to clear it. property_id, signal_date " +
      "and signal_type are required and cannot be cleared. At least one field besides id " +
      "is required.",
    inputSchema: {
      id: z.string().min(1),
      property_id: z.string().optional(),
      signal_type: z.string().optional(),
      signal_date: z.string().optional(),
      contact_id: z.string().optional(),
      entity_id: z.string().optional(),
      source: z.string().optional(),
      indicated_price: z.number().optional(),
      indicated_rent: z.number().optional(),
      indicated_rent_basis: z.string().optional(),
      conditions: z.string().optional(),
      notes: z.string().optional(),
    },
  },
  async (args) => toolResult(await agentApiPatch("owner-signals", args))
);    
server.registerTool(
      "list_entities",
      {
        title: "List or search entities",
        description:
          "List entities (owners, tenants, companies), most recently created first, or " +
          "search them by name. search matches legal name, trade name (d/b/a) and industry; " +
          "multiple words are ANDed, so 'moore trust' requires both. Returns count and " +
          "has_more alongside the rows, so an empty result means no such entity rather than " +
          "'not on this page'. Search also covers recorded aliases (other names the same " +
          "company is known by), so a d/b/a or an assessor spelling finds the real record, " +
          "and ignores punctuation and LLC/Inc/Corp/Trust (migration 017). " +
          "fields: 'summary' (default) or 'full' for notes and timestamps. Prefer find_entity " +
          "when the question is simply whether a company already exists.",
        inputSchema: searchableListArgs,
      },
      async ({ search, limit, offset, fields }) =>
        toolResult(
          await agentApiGet("entities", {
            search,
            limit: limit?.toString(),
            offset: offset?.toString(),
            fields,
          })
        )
    );
    server.registerTool(
      "create_entity",
      {
        title: "Create entity",
        description:
          "Create an entity — an owner LLC, a tenant company, a corporation, etc. REFUSES " +
          "with a 409 if the name matches a company already on file, and returns the " +
          "matches: comparison ignores punctuation and LLC/Inc/Corp/Trust, and covers " +
          "recorded aliases, so 'Ashley Lynns Inc' finds \"Ashley Lynn's Inc.\" and " +
          "'TitleCore National' finds 'TitleCore, LLC'. Use the id it hands back rather " +
          "than creating a second record; pass allow_duplicate: true only when it really " +
          "is a different company. aliases: other names this company is known by (the name " +
          "on the lease, the assessor's spelling, a d/b/a) — recording them here is what " +
          "stops the next session creating a duplicate under one of those names. A create " +
          "that succeeds can still return near_miss_warning — names that are similar but not " +
          "blocking, including ones sharing their first distinctive word (Kaizen / Kaizen " +
          "Submission Group). Read it: if it is the same company, merge_entities now.",
        inputSchema: {
          ...provenanceArgs,
          name: z.string().min(1),
          trade_name: z.string().optional(),
          entity_type: z.string().optional(),
          industry: z.string().optional(),
          website: z.string().optional(),
          primary_contact_id: z.string().optional(),
          notes: z.string().optional(),
          aliases: z.array(z.string()).optional(),
          allow_duplicate: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("entities", args))
    );
    server.registerTool(
      "find_entity",
      {
        title: "Find a company by name",
        description:
          "Look up whether a company is ALREADY in the CRM, by any name it might be under — " +
          "legal name, trade name, d/b/a, or a recorded alias. Call this before " +
          "create_entity. Matching ignores punctuation and entity suffixes, so " +
          "'buyers realty' finds \"Buyer's Realty, Inc.\" and 'ashley lynns' finds " +
          "\"Ashley Lynn's Inc.\" — it runs the same normalizer the duplicate check uses " +
          "(migration 017; before that, this tool claimed to do so and did not). Returns " +
          "count, so count: 0 means the company genuinely is not on file.",
        inputSchema: {
          query: z.string().min(1),
          limit: z.number().int().min(1).max(100).optional(),
          fields: z.string().optional(),
        },
      },
      async ({ query, limit, fields }) =>
        toolResult(
          await agentApiGet("entities", {
            search: query,
            limit: limit?.toString(),
            fields,
          })
        )
    );
    server.registerTool(
      "merge_entities",
      {
        title: "Merge a duplicate company",
        description:
          "Fold a duplicate entity into the record that should survive. keep_id stays; " +
          "merge_id is REMOVED. Every reference — property ownership, tenancies, leases as " +
          "tenant or landlord, contacts' employer, project roles, requirement parties, " +
          "activity, tasks, owner signals — is repointed onto the survivor first, in one " +
          "transaction. The survivor wins every populated field; the duplicate only fills " +
          "blanks, and its notes are appended with a provenance line. The duplicate's name " +
          "and trade name are KEPT as aliases on the survivor, so a later search for the " +
          "merged-away name still finds the right record. Use this, not delete_entity, for " +
          "a duplicate. Irreversible.",
        inputSchema: {
          keep_id: z.string().min(1),
          merge_id: z.string().min(1),
        },
      },
      async (args) => toolResult(await agentApiPost("entities/merge", args))
    );
    server.registerTool(
      "delete_entity",
      {
        title: "Delete an entity",
        description:
          "Permanently remove a company. Refuses, and reports what is still attached, if " +
          "anything references it — pass force: true to delete anyway and destroy those " +
          "links. If it is a DUPLICATE, use merge_entities instead. Use this only for a row " +
          "created in error. Irreversible.",
        inputSchema: {
          id: z.string().min(1),
          force: z.boolean().optional(),
        },
      },
      async ({ id, force }) =>
        toolResult(
          await agentApiDelete("entities", {
            id,
            force: force ? "true" : undefined,
          })
        )
    );
    server.registerTool(
      "add_entity_alias",
      {
        title: "Add an alias to a company",
        description:
          "Record another name a company is known by — the name on a lease, the assessor's " +
          "spelling, a d/b/a, a former name. Aliases feed both the entity search and the " +
          "duplicate check on create_entity, so adding one is how you stop a future session " +
          "creating a second record under that name. source: where the alias came from " +
          "('lease', 'assessor', 'secretary of state', free text).",
        inputSchema: {
          entity_id: z.string().min(1),
          alias: z.string().min(1),
          source: z.string().optional(),
          note: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("entity-aliases", args))
    );
    server.registerTool(
      "list_entity_aliases",
      {
        title: "List company aliases",
        description:
          "List recorded aliases, optionally for one entity (entity_id). Use it to see what " +
          "names an entity is already findable under before adding another.",
        inputSchema: {
          entity_id: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        },
      },
      async ({ entity_id, limit }) =>
        toolResult(
          await agentApiGet("entity-aliases", {
            entity_id,
            limit: limit?.toString(),
          })
        )
    );
    server.registerTool(
      "delete_entity_alias",
      {
        title: "Remove a company alias",
        description:
          "Remove one recorded alias by its id (from list_entity_aliases). Removing an alias " +
          "makes that name stop matching this entity in search and in the duplicate check.",
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => toolResult(await agentApiDelete("entity-aliases", { id }))
    );
    server.registerTool(
      "update_entity",
      {
        title: "Update entity",
        description:
          "Update one or more fields on an EXISTING entity by id — name, entity_type, industry, " +
          "website, primary_contact_id, notes. Only the fields provided are changed; omitted " +
          "fields are left as-is. Pass a field as an empty string to clear it. At least one field " +
          "besides id is required. Added 9/2/2026 to close the gap where an existing entity's " +
          "name/etc. could only be set at creation time — e.g. a spelling correction like Astlali " +
          "Concina->Cocina previously needed a raw SQL UPDATE. See CRM_Requirements_and_Decisions_Log.md. " +
          "do_not_solicit (true/false) + represented_by (migration 036, 11/14/2026): set do_not_solicit " +
          "when an owner is represented by a CBRE colleague (or Dan says hands off) — listing intake and " +
          "matching then create NO owner-outreach tasks for them.",
        inputSchema: {
          id: z.string().min(1),
          name: z.string().optional(),
          entity_type: z.string().optional(),
          industry: z.string().optional(),
          website: z.string().optional(),
          primary_contact_id: z.string().optional(),
          notes: z.string().optional(),
          do_not_solicit: z.boolean().optional(),
          represented_by: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("entities", args))
    );

    // --- contacts ---
    server.registerTool(
      "list_contacts",
      {
        title: "List or search contacts",
        description:
          "List contacts (people), most recently created first, or search them. search " +
          "matches first name, last name, email and title, ignoring punctuation so 'obrien' " +
          "finds \"O'Brien\"; multiple words are ANDed, so " +
          "'richard secor' requires both rather than matching every Richard. Set " +
          "needs_verification: true to list only records flagged as unconfirmed. Returns " +
          "count and has_more alongside the rows. fields: 'summary' (default) or 'full' " +
          "for notes and timestamps. Default page is 25 rows, max 100.",
        inputSchema: {
          ...searchableListArgs,
          needs_verification: z.boolean().optional(),
        },
      },
      async ({ search, limit, offset, fields, needs_verification }) =>
        toolResult(
          await agentApiGet("contacts", {
            search,
            limit: limit?.toString(),
            offset: offset?.toString(),
            fields,
            needs_verification:
              needs_verification === undefined ? undefined : String(needs_verification),
          })
        )
    );
    server.registerTool(
      "find_contact",
      {
        title: "Find a contact by name or email",
        description:
          "Look up whether a person is ALREADY in the CRM, by name or email address. Call " +
          "this before create_contact, every time — it is the cheapest way to avoid a " +
          "duplicate, and duplicates are expensive to undo. Matches first name, last name, " +
          "email and title, ignoring punctuation (so 'obrien' finds \"O'Brien\"); multiple " +
          "words are ANDed. Returns count, so count: 0 means the " +
          "person genuinely is not on file. Same search as list_contacts, named for the " +
          "question it answers.",
        inputSchema: {
          query: z.string().min(1),
          limit: z.number().int().min(1).max(100).optional(),
          fields: z.string().optional(),
        },
      },
      async ({ query, limit, fields }) =>
        toolResult(
          await agentApiGet("contacts", {
            search: query,
            limit: limit?.toString(),
            fields,
          })
        )
    );
    server.registerTool(
      "create_contact",
      {
        title: "Create contact",
        description:
          "Create a contact (a person). REFUSES with a 409 if the person looks like someone " +
          "already on file — same email, same first and last name, or same last name with " +
          "the same first initial (Mitch / Mitchell) — and returns the matching records. " +
          "Use the id it hands back instead of creating a second row; pass " +
          "allow_duplicate: true only when it genuinely is a different person with a " +
          "similar name. find_contact is still worth running first when you want to see " +
          "what is there before writing. " +
          "Provide entity_id to link to an existing entity by id (preferred), or " +
          "company_name to look up/create an entity by name. At least one of " +
          "first_name/last_name is required. Set needs_verification: true whenever any part " +
          "of the record is inferred rather than confirmed — a last name guessed from an " +
          "email handle, a person not yet identified behind a shared address — and say what " +
          "is unconfirmed in verification_note. That is a queryable flag; a sentence in " +
          "notes is not.",
        inputSchema: {
          ...provenanceArgs,
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          email: z.string().optional(),
          phone: z.string().optional(),
          mobile_phone: z.string().optional(),
          title: z.string().optional(),
          entity_id: z.string().optional(),
          company_name: z.string().optional(),
          notes: z.string().optional(),
          needs_verification: z.boolean().optional(),
          verification_note: z.string().optional(),
          allow_duplicate: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("contacts", args))
    );
    server.registerTool(
      "update_contact",
      {
        title: "Update contact",
        description:
          "Update one or more fields on an EXISTING contact by id — first_name, last_name, " +
          "email, phone, mobile_phone, title, entity_id, notes, needs_verification, " +
          "verification_note. Only the fields provided are changed; omitted fields are left " +
          "as-is. Pass a text field as an empty string to clear it (e.g. entity_id: \"\" to " +
          "unlink from its entity). Set needs_verification: false once a flagged record has " +
          "been confirmed against a source. At least one field besides id is required. Added " +
          "9/1/2026 to close the gap where an existing contact's email/phone/etc. could only " +
          "be set at creation time, not corrected or filled in afterward — see " +
          "CRM_Requirements_and_Decisions_Log.md.",
        inputSchema: {
          id: z.string().min(1),
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          email: z.string().optional(),
          phone: z.string().optional(),
          mobile_phone: z.string().optional(),
          title: z.string().optional(),
          entity_id: z.string().optional(),
          notes: z.string().optional(),
          needs_verification: z.boolean().optional(),
          verification_note: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("contacts", args))
    );
    server.registerTool(
      "merge_contacts",
      {
        title: "Merge a duplicate contact",
        description:
          "Fold a duplicate contact into the record that should survive. keep_id is the " +
          "contact that stays; merge_id is the duplicate, which is REMOVED. Every reference " +
          "to the duplicate — project links, entity affiliations, requirement parties, " +
          "activity log entries, tasks, tenancies and leases — is repointed onto the " +
          "surviving record first, in one transaction. The survivor wins every populated " +
          "field; the duplicate only fills blanks, and its notes are appended with a " +
          "provenance line rather than discarded. This is the right tool for a duplicate, " +
          "not delete_contact: delete destroys those links, merge keeps them. Irreversible.",
        inputSchema: {
          keep_id: z.string().min(1),
          merge_id: z.string().min(1),
        },
      },
      async (args) => toolResult(await agentApiPost("contacts/merge", args))
    );
    server.registerTool(
      "delete_contact",
      {
        title: "Delete a contact",
        description:
          "Permanently remove a contact. Refuses, and reports what is still attached, if " +
          "anything references it — pass force: true to delete anyway and destroy those " +
          "links. If the contact is a DUPLICATE, use merge_contacts instead; deleting a " +
          "duplicate throws away its project links, activity history and entity " +
          "affiliations rather than moving them to the surviving record. Use this only for " +
          "a row created in error. Irreversible.",
        inputSchema: {
          id: z.string().min(1),
          force: z.boolean().optional(),
        },
      },
      async ({ id, force }) =>
        toolResult(
          await agentApiDelete("contacts", {
            id,
            force: force ? "true" : undefined,
          })
        )
    );

    // --- contact_entities links ---
    server.registerTool(
      "list_contact_entities",
      {
        title: "List contact entity links",
        description:
          "List a contact's entity affiliations BEYOND their primary one (contacts.entity_id) — " +
          "e.g. a person who is a principal of more than one company. Optionally filter to one " +
          "contact or one entity.",
        inputSchema: {
          ...limitArg,
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
        },
      },
      async ({ limit, contact_id, entity_id }) =>
        toolResult(
          await agentApiGet("contact-entities", {
            limit: limit?.toString(),
            contact_id,
            entity_id,
          })
        )
    );
    server.registerTool(
      "link_contact_entity",
      {
        title: "Link contact to an additional entity",
        description:
          "Link a contact to an ADDITIONAL entity beyond their primary one (contacts.entity_id) " +
          "— use this when someone is a principal/owner/officer of more than one company (e.g. " +
          "the same person runs two separate businesses). Do not create a duplicate contact " +
          "record for the second affiliation — reuse the existing contact_id. Calling again with " +
          "the same contact_id+entity_id updates that link's role/notes instead of creating a " +
          "duplicate. " +
          "Also how a person is attached to a RETAIL BRAND in the Tenant Directory (10/13/2026): " +
          "role is free text; the usual brand roles are Real Estate Director, Real Estate " +
          "Manager, Franchise Development, Franchisee, Tenant Rep Broker, Other. Job history: " +
          "is_current (default true on a new link), started_on and ended_on (YYYY-MM-DD). " +
          "Sending ended_on without is_current marks the link former. These three are only " +
          "written when sent, so re-linking to change a role keeps the history. When someone " +
          "leaves a company, mark the link former (update_contact_entity) — never delete it.",
        inputSchema: {
          ...provenanceArgs,
          contact_id: z.string().min(1),
          entity_id: z.string().min(1),
          role: z.string().optional(),
          notes: z.string().optional(),
          is_current: z.boolean().optional(),
          started_on: z.string().optional(),
          ended_on: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("contact-entities", args))
    );
    server.registerTool(
      "update_contact_entity",
      {
        title: "Update contact entity link",
        description:
          "Update one contact<->entity link by its id (from list_contact_entities) — role, notes, " +
          "is_current, started_on, ended_on (YYYY-MM-DD). Only the fields provided are changed; " +
          "pass a string field as an empty string to clear it. The usual use: a brand's real " +
          "estate contact moved on — { id, is_current: false, ended_on } — so the link becomes " +
          "job history instead of disappearing. Sending ended_on without is_current also marks " +
          "the link former. At least one field besides id is required. Added 10/13/2026.",
        inputSchema: {
          id: z.string().min(1),
          role: z.string().optional(),
          notes: z.string().optional(),
          is_current: z.boolean().optional(),
          started_on: z.string().optional(),
          ended_on: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("contact-entities", args))
    );

    // --- properties ---
    server.registerTool(
      "list_properties",
      {
        title: "List or search properties",
        description:
          "List properties/spaces, most recently created first, or search them. search " +
          "matches address, suite, city, state, zip, parcel number and submarket, ignoring " +
          "directional and street-type spelling (S/South, Ave/Avenue); multiple " +
          "words are ANDed, so '3606 61st' requires both. Returns count and has_more " +
          "alongside the rows. fields: 'summary' (default) or 'full'. Default page is 25 " +
          "rows, max 100. Search and paging added 9/24/2026 — this tool previously took a " +
          "limit and nothing else.",
        inputSchema: searchableListArgs,
      },
      async ({ search, limit, offset, fields }) =>
        toolResult(
          await agentApiGet("properties", {
            search,
            limit: limit?.toString(),
            offset: offset?.toString(),
            fields,
          })
        )
    );
    server.registerTool(
      "find_property",
      {
        title: "Find a property by address or parcel",
        description:
          "Look up whether a property is ALREADY in the CRM, by address, suite, city or " +
          "parcel number. Call this before create_property. Matching runs the same address " +
          "normalizer the duplicate check uses (migration 017), so it works in both " +
          "directions: 'South 61st Avenue' finds a row stored as '3606 S 61st Ave Cir', and " +
          "'W Center Rd' finds '14126 West Center Road'. A parcel number matches with or " +
          "without dashes. Returns count, so count: 0 means it genuinely is not on file. " +
          "create_property also refuses an address that already exists — this is for looking " +
          "before writing.",
        inputSchema: {
          query: z.string().min(1),
          limit: z.number().int().min(1).max(100).optional(),
          fields: z.string().optional(),
        },
      },
      async ({ query, limit, fields }) =>
        toolResult(
          await agentApiGet("properties", {
            search: query,
            limit: limit?.toString(),
            fields,
          })
        )
    );
    server.registerTool(
      "create_property",
      {
        title: "Create property",
        description:
          "Create a property, or a leasable space/suite inside one (set parent_property_id). " +
          "REFUSES with a 409 if the address or parcel number matches a property already on " +
          "file, and returns the matches: comparison ignores punctuation, directionals and " +
          "street-suffix words, so '3606 South 61st Avenue Circle' finds '3606 S 61st Ave " +
          "Cir'. Use the id it hands back rather than creating a second record; pass " +
          "allow_duplicate: true only when it really is a separate property. The check is " +
          "skipped when parent_property_id is set, since a suite is supposed to share its " +
          "building's address. " +
          "market_status/research_status: omit to use the DB default (off_market/unresearched). " +
          "latitude/longitude: omit to auto-geocode the address (best-effort — a miss leaves " +
          "both null, it never blocks the create); pass explicit values to skip geocoding.",
        inputSchema: {
          ...provenanceArgs,
          address: z.string().min(1),
          city: z.string().optional(),
          state: z.string().optional(),
          zip: z.string().optional(),
          property_type: z.string().optional(),
          submarket: z.string().optional(),
          building_sf: z.number().optional(),
          land_acres: z.number().optional(),
          parent_property_id: z.string().optional(),
          suite_number: z.string().optional(),
          market_status: z.enum(["on_market", "off_market"]).optional(),
          research_status: z.string().optional(),
          latitude: z.number().optional(),
          longitude: z.number().optional(),
          priority: z.string().optional(),
          notes: z.string().optional(),
          allow_duplicate: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("properties", args))
    );
    server.registerTool(
      "geocode_property",
      {
        title: "Geocode property",
        description:
          "Backfill or correct a property's latitude/longitude. Pass action:\"geocode\" to look " +
          "up that property's own address and (re)geocode it — the backfill path: list_properties, " +
          "find rows where latitude/longitude are null, and call this for each by id, no need to " +
          "already know the address. Or pass explicit latitude/longitude to set coordinates " +
          "directly (a manual correction).",
        inputSchema: {
          id: z.string().min(1),
          action: z.literal("geocode").optional(),
          latitude: z.number().optional(),
          longitude: z.number().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("properties", args))
    );
    server.registerTool(
      "update_property",
      {
        title: "Update property",
        description:
          "Update one or more fields on an EXISTING property by id — address, city, state, zip, " +
          "county, parcel_number, property_type, submarket, building_sf, land_acres, year_built, " +
          "parent_property_id, suite_number, market_status, research_status, priority, notes, " +
          "latitude, longitude. Only the fields provided are changed; omitted fields are left " +
          "as-is. Pass a string field as an empty string to clear it. At least one field besides " +
          "id is required. For latitude/longitude specifically, prefer geocode_property unless " +
          "you already have the exact coordinates. Added 9/2/2026 to close the gap where a " +
          "confirmed data error (e.g. PROP-0003's building_sf) had no supported way to correct " +
          "it — see CRM_Requirements_and_Decisions_Log.md.",
        inputSchema: {
          id: z.string().min(1),
          address: z.string().optional(),
          city: z.string().optional(),
          state: z.string().optional(),
          zip: z.string().optional(),
          county: z.string().optional(),
          parcel_number: z.string().optional(),
          property_type: z.string().optional(),
          submarket: z.string().optional(),
          building_sf: z.number().optional(),
          land_acres: z.number().optional(),
          year_built: z.number().optional(),
          parent_property_id: z.string().optional(),
          suite_number: z.string().optional(),
          market_status: z.enum(["on_market", "off_market"]).optional(),
          research_status: z.string().optional(),
          priority: z.string().optional(),
          notes: z.string().optional(),
          latitude: z.number().optional(),
          longitude: z.number().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("properties", args))
    );
    server.registerTool(
      "merge_properties",
      {
        title: "Merge a duplicate property",
        description:
          "Fold a duplicate property into the record that should survive. keep_id stays; " +
          "merge_id is REMOVED. Spaces, leases, ownership and tenancy rows, project " +
          "candidates, comps, expenses, owner signals, activity, tasks and child " +
          "properties are all repointed onto the survivor first, in one transaction. The " +
          "survivor keeps its own address and wins every populated field; the duplicate " +
          "fills blanks (this is how a row created from a lease, with a parcel number, " +
          "improves one created from a drive-by). Always prefer this to delete_property " +
          "for a duplicate: deleting a property CASCADES to its spaces, their leases and " +
          "those leases' events. Irreversible.",
        inputSchema: {
          keep_id: z.string().min(1),
          merge_id: z.string().min(1),
        },
      },
      async (args) => toolResult(await agentApiPost("properties/merge", args))
    );
    server.registerTool(
      "delete_property",
      {
        title: "Delete a property",
        description:
          "Permanently remove a property. Refuses, and reports what is attached, if " +
          "anything references it — force: true overrides that. It will NOT delete a " +
          "property whose spaces carry leases at all, force or not, because that would " +
          "destroy executed-lease history and critical dates; merge_properties moves them " +
          "instead. Use this only for a row created in error. Irreversible.",
        inputSchema: {
          id: z.string().min(1),
          force: z.boolean().optional(),
        },
      },
      async ({ id, force }) =>
        toolResult(
          await agentApiDelete("properties", {
            id,
            force: force ? "true" : undefined,
          })
        )
    );

    // --- tasks ---
    //
    // Added 9/24/2026. The tasks table and its /api/agent/tasks route have
    // existed since 8/25/2026, but were never wrapped — so the Dashboard's
    // primary column, "Your move", was fed by a table no Claude session could
    // write to. Everything Dan was told to do landed either in a spreadsheet
    // or in activity_log.next_step, neither of which that screen reads.
    server.registerTool(
      "create_task",
      {
        title: "Create task",
        description:
          "Put something on Dan's plate. Tasks are what the Dashboard's \"Your move\" column " +
          "reads, so a follow-up that is not a task is a follow-up Dan will not see. Most " +
          "follow-ups should NOT be created here directly: log_activity with a next_step and " +
          "a next_step_due_date creates the task automatically AND keeps the history of what " +
          "was agreed. Use this tool for work that is not the consequence of a logged " +
          "interaction — a license renewal, a recurring admin item, a reminder to research " +
          "something. Set waiting_on_contact_id when the ball is in someone else's court; the " +
          "Dashboard splits on exactly that. recurrence_unit/recurrence_interval make it " +
          "repeat (completing it spawns the next occurrence). ALWAYS set title: a short " +
          "one-line label (roughly 40-70 characters, e.g. \"Krenzien — call Brad re $925K\") " +
          "that is all the Dashboard shows until the row is opened; description holds the " +
          "full detail.",
        inputSchema: {
          ...provenanceArgs,
          title: z.string().max(120).optional(),
          description: z.string().min(1),
          due_date: z.string().optional(),
          category: z.string().optional(),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          requirement_id: z.string().optional(),
          waiting_on_contact_id: z.string().optional(),
          recurrence_unit: z.enum(["none", "day", "week", "month", "year"]).optional(),
          recurrence_interval: z.number().int().min(1).optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("tasks", args))
    );
    server.registerTool(
      "list_tasks",
      {
        title: "List tasks",
        description:
          "List tasks, most recently created first. Filter by status (\"open\", \"done\", " +
          "\"cancelled\"), or by any of project_id / property_id / contact_id / entity_id / " +
          "requirement_id / waiting_on_contact_id. status: \"open\" is what the Dashboard " +
          "shows. Use this to answer \"what is on my plate\" and to find a task's id before " +
          "completing it.",
        inputSchema: {
          status: z.string().optional(),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          requirement_id: z.string().optional(),
          waiting_on_contact_id: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        },
      },
      async ({ limit, ...filters }) =>
        toolResult(
          await agentApiGet("tasks", {
            ...Object.fromEntries(
              Object.entries(filters).map(([k, v]) => [k, v as string | undefined])
            ),
            limit: limit?.toString(),
          })
        )
    );
    server.registerTool(
      "complete_task",
      {
        title: "Complete or cancel a task",
        description:
          "Close a task. action: \"complete\" for work that got done — a recurring task " +
          "spawns its next occurrence automatically. action: \"cancel\" for work that is no " +
          "longer wanted; it keeps the row and its history rather than deleting it, so the " +
          "record of what was once planned survives. id is the task's uuid or its TASK-#### " +
          "code. To close several at once use complete_tasks. When the task is closing because " +
          "a reply came in, prefer log_activity with closes_task_ids — it logs the reply and " +
          "closes the task in one call.",
        inputSchema: {
          id: z.string().min(1),
          action: z.enum(["complete", "cancel"]),
        },
      },
      async (args) => toolResult(await agentApiPatch("tasks", args))
    );
    server.registerTool(
      "complete_tasks",
      {
        title: "Complete or cancel several tasks",
        description:
          "Close up to 50 tasks in one call (11/29/2026). ids: uuids or TASK-#### codes. " +
          "action: complete (done; recurring tasks spawn their next occurrence) or cancel. Each " +
          "task is closed on its own and reported in closed / skipped (already closed, not " +
          "found), so one stale id never blocks the rest.",
        inputSchema: {
          ids: z.array(z.string().min(1)).min(1).max(50),
          action: z.enum(["complete", "cancel"]),
        },
      },
      async (args) => toolResult(await agentApiPatch("tasks", args))
    );
    server.registerTool(
      "update_task",
      {
        title: "Edit or re-date a task",
        description:
          "Change an OPEN task in place — it keeps its display code and its link to the " +
          "activity it came from, which cancelling and re-creating would lose. Only the " +
          "fields provided change; pass an empty string to clear one. The common moves: " +
          "re-date (due_date), hand the ball to someone (waiting_on_contact_id = their " +
          "contact id, which moves it to the Dashboard's Waiting On column), take it back " +
          "(waiting_on_contact_id: \"\"), or reword it. bump_days pushes the due date out " +
          "by that many days from the current due date, or from today if the task is " +
          "overdue; use it instead of due_date, not with it. Re-dating a task does not " +
          "rewrite the source activity's next_step_due_date — the activity records what " +
          "was agreed, the task is the live queue. Closed tasks can't be edited. Use " +
          "complete_task to finish or cancel one. title is the short Dashboard label; set one " +
          "on any task that lacks it.",
        inputSchema: {
          id: z.string().min(1),
          title: z.string().max(120).optional(),
          description: z.string().optional(),
          due_date: z.string().optional(),
          bump_days: z.number().int().min(1).max(365).optional(),
          category: z.string().optional(),
          waiting_on_contact_id: z.string().optional(),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          requirement_id: z.string().optional(),
        },
      },
      async ({ bump_days, ...fields }) => {
        if (bump_days !== undefined) {
          if (fields.due_date !== undefined) {
            return toolResult({
              ok: false,
              status: 400,
              body: { error: "Pass bump_days or due_date, not both." },
            });
          }
          const { id, ...rest } = fields;
          const bumped = await agentApiPatch("tasks", { id, action: "bump", days: bump_days });
          // Apply any other field changes in the same call, but only if the bump worked.
          if (!bumped.ok || Object.keys(rest).length === 0) return toolResult(bumped);
          return toolResult(await agentApiPatch("tasks", { id, action: "update", ...rest }));
        }
        return toolResult(await agentApiPatch("tasks", { ...fields, action: "update" }));
      }
    );

    // --- projects ---
    server.registerTool(
      "list_projects",
      {
        title: "List projects",
        description:
          "List projects (deals/engagements), most recently created first. Each row carries the " +
          "pipeline fields: fee_basis, deal_price (basis), commission_rate, deal_value (gross), " +
          "dan_share_pct, dan_share_value, probability_pct, expected_share_value, target_close_date " +
          "(expected close), result, pipeline_setup_at (null = Dan hasn't set this deal up yet). " +
          "Archived projects (migration 043, 12/5/2026) are HIDDEN by default — include_archived: true " +
          "adds them, archived_only: true lists only them; the response's archived_hidden says how many " +
          "were left out. Rows come back in SUMMARY mode: notes and strategic_weight_note are trimmed to " +
          "300 characters (notes_preview / strategic_weight_note_preview) so the list fits in one response. " +
          "Pass id or project_code for ONE project in full, with its status_history (every status / result / " +
          "archive change, oldest baseline 12/5/2026); full: true returns every row's full notes. Filters: " +
          "status (active / on_hold / closed_won / closed_lost), result (active / inactive / won / lost / " +
          "dropped), project_type (prefix: \"TR\" also finds \"TR/BR\").",
        inputSchema: {
          ...limitArg,
          id: z.string().optional(),
          project_code: z.string().optional(),
          include_archived: z.boolean().optional(),
          archived_only: z.boolean().optional(),
          status: z.string().optional(),
          result: z.enum(["active", "inactive", "won", "lost", "dropped"]).optional(),
          project_type: z.string().optional(),
          full: z.boolean().optional(),
        },
      },
      async ({ limit, id, project_code, include_archived, archived_only, status, result, project_type, full }) =>
        toolResult(
          await agentApiGet("projects", {
            limit: limit?.toString(),
            id,
            project_code,
            include_archived: include_archived ? "true" : undefined,
            archived_only: archived_only ? "true" : undefined,
            status,
            result,
            project_type,
            full: full ? "true" : undefined,
          })
        )
    );
    server.registerTool(
      "archive_projects",
      {
        title: "Archive (or unarchive) closed projects",
        description:
          "Archive one or more CLOSED projects (migration 043, 12/5/2026). Archiving hides a project from " +
          "list_projects, the Projects list, Pipeline, Dashboard deadlines and pick-lists by default; it never " +
          "changes status or result, so won / lost / dropped stay intact for win-rate stats. ids: uuids or " +
          "project codes, ≤50. DRY RUN BY DEFAULT — dry_run: true (the default) changes nothing and reports, per " +
          "project, the open tasks and deadlines archiving would cancel/close and any unpaid commission. Always " +
          "show Dan that report and get his OK before calling again with dry_run: false. A project is BLOCKED " +
          "(left alone; the rest of the batch still goes) when: it isn't closed (status closed_won/closed_lost or " +
          "result won/lost/dropped — close it with update_project first); commission is not yet received (Dan's " +
          "rule: an engagement isn't closed until the commission is received) unless allow_unpaid: true; or it " +
          "has open tasks/deadlines and close_open_items isn't true. close_open_items: true cancels open tasks " +
          "(a dated 'project archived' line is added to each) and marks open deadlines complete with " +
          "closed_reason 'project archived'. keep_task_ids (uuids or TASK-#### codes): open tasks to LEAVE OPEN — " +
          "e.g. a signature still being chased; they stay on the Dashboard. note: why it was archived (shown on " +
          "the deal page and in status_history). unarchive: true with one id clears the flag; cancelled tasks " +
          "and closed deadlines are NOT reopened (the result counts them).",
        inputSchema: {
          ids: z.array(z.string().min(1)).min(1).max(50),
          note: z.string().optional(),
          dry_run: z.boolean().optional(),
          close_open_items: z.boolean().optional(),
          keep_task_ids: z.array(z.string().min(1)).optional(),
          allow_unpaid: z.boolean().optional(),
          unarchive: z.boolean().optional(),
        },
      },
      async ({ ids, unarchive, note, ...rest }) =>
        toolResult(
          unarchive
            ? await agentApiPost("projects/archive", { unarchive: true, id: ids[0], note })
            : await agentApiPost("projects/archive", { ids, note, ...rest })
        )
    );
    server.registerTool(
      "create_project",
      {
        title: "Create project",
        description:
          "Create a project (a formal engagement). project_type is Dan's engagement taxonomy " +
          "(TR/BR/CL/CS/L/LRT/LRLL/SL/BOV) as free text. BOV (Broker Opinion of Value, added " +
          "11/9/2026) is advisory: no transaction, kept out of pipeline totals and the setup card. deal_price/commission_rate/probability_pct/ " +
          "strategic_weight_note are the Value/Probability/Expected-Value scoring fields (added " +
          "9/2/2026) — all optional at creation since deal terms are typically filled in later, " +
          "as Dan pulls deal documents into the project. deal_value and expected_value are " +
          "computed automatically and can never be set directly. client_entity_id: the client's " +
          "entity record (find_entity first) — set it whenever the client is on file; it is what " +
          "makes the client's leases get lease-date warnings. status is active, on_hold, " +
          "closed_won or closed_lost." + "Pipeline fields (migration 025, 10/10/2026): fee_basis (sale_price / base_rent_term / " +
          "sublease_consideration / savings_buyout / flat_fee / other) — deal_price is the BASIS AMOUNT " +
          "(sale price, total base rent over the primary term, sublease consideration, savings), or " +
          "the fee itself when fee_basis is flat_fee (commission_rate is then ignored). dan_share_pct " +
          "is Dan's % of the GROSS fee after deal-level splits and BEFORE CBRE's internal payout — " +
          "never assume it; ask Dan. target_close_date is the expected close. result is active / " +
          "inactive / won / lost / dropped, separate from status (a win rate is computed from it); " +
          "result_note says why a deal was lost or dropped. mark_setup_done: true when Dan has given " +
          "share, splits, probability and expected close for the deal — it retires the deal page's " +
          "first-open setup card. Generated, never set: deal_value (gross), expected_value (gross × " +
          "probability), dan_share_value, expected_share_value (share × probability). Splits go to " +
          "add_commission_participant, payments to create_commission_payment.",
        inputSchema: {
          project_code: z.string().min(1),
          project_type: z.string().min(1),
          client_name: z.string().min(1),
          client_entity_id: z.string().optional(),
          status: z.string().optional(),
          start_date: z.string().optional(),
          target_close_date: z.string().optional(),
          notes: z.string().optional(),
          deal_price: z.number().optional(),
          commission_rate: z.number().optional(),
          probability_pct: z.number().optional(),
          strategic_weight_note: z.string().optional(),
          result: z.enum(["active", "inactive", "won", "lost", "dropped"]).optional(),
          result_date: z.string().optional(),
          result_note: z.string().optional(),
          fee_basis: z
            .enum(["sale_price", "base_rent_term", "sublease_consideration", "savings_buyout", "flat_fee", "other", ""])
            .optional(),
          dan_share_pct: z.number().optional(),
          mark_setup_done: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("projects", args))
    );
    server.registerTool(
      "update_project",
      {
        title: "Update project",
        description:
          "Update one or more fields on an EXISTING project by id — project_code, project_type, " +
          "client_name, status, start_date, target_close_date, notes, deal_price, commission_rate, " +
          "probability_pct (0-100), strategic_weight_note. Only the fields provided are changed; " +
          "omitted fields are left as-is. Pass a field as an empty string (or, for a numeric field, " +
          "an empty value) to clear it. At least one field besides id is required. deal_value and " +
          "expected_value are computed automatically and can never be set directly. Added " +
          "9/2/2026 to close the gap where a spelling correction like Astlali Concina->Cocina " +
          "previously needed a raw SQL UPDATE; extended the same day for the Value/Probability/ " +
          "Expected-Value scoring fields — see CRM_Requirements_and_Decisions_Log.md. " +
          "client_entity_id links the client's entity record (drives client-lease warnings). " +
          "Setting status to closed_won on a TR or LRT project creates an 'enter the executed " +
          "lease' task automatically, and moves an Active result to won." + "Pipeline fields (migration 025, 10/10/2026): fee_basis (sale_price / base_rent_term / " +
          "sublease_consideration / savings_buyout / flat_fee / other) — deal_price is the BASIS AMOUNT " +
          "(sale price, total base rent over the primary term, sublease consideration, savings), or " +
          "the fee itself when fee_basis is flat_fee (commission_rate is then ignored). dan_share_pct " +
          "is Dan's % of the GROSS fee after deal-level splits and BEFORE CBRE's internal payout — " +
          "never assume it; ask Dan. target_close_date is the expected close. result is active / " +
          "inactive / won / lost / dropped, separate from status (a win rate is computed from it); " +
          "result_note says why a deal was lost or dropped. mark_setup_done: true when Dan has given " +
          "share, splits, probability and expected close for the deal — it retires the deal page's " +
          "first-open setup card. Generated, never set: deal_value (gross), expected_value (gross × " +
          "probability), dan_share_value, expected_share_value (share × probability). Splits go to " +
          "add_commission_participant, payments to create_commission_payment. " +
          "Occupier search assumptions (migration 042, the survey workbook's yellow cells): " +
          "survey_budget_annual (the client's annual all-in budget, $; null clears), " +
          "survey_opex_placeholder ($/SF added to NNN/TBD rents with no listed CAM, default 7), " +
          "survey_mg_addon ($/SF added to Modified Gross rents, default 2), " +
          "survey_budget_tolerance_pct (how far over budget still reads Close, default 15). " +
          "NOTES WITHOUT A FULL REWRITE (12/5/2026): append_note adds a dated paragraph (\"12/5/2026: …\") at the " +
          "end of notes; prepend_note puts text on top as written (a banner). Neither can be combined with " +
          "notes, which still replaces the whole field. Status, result and archive changes are logged " +
          "automatically in status_history (list_projects with id) — don't write status banners into notes. " +
          "id accepts the project_code too. To archive a closed project use archive_projects, not this tool.",
        inputSchema: {
          id: z.string().min(1),
          append_note: z.string().optional(),
          prepend_note: z.string().optional(),
          project_code: z.string().optional(),
          project_type: z.string().optional(),
          client_name: z.string().optional(),
          client_entity_id: z.string().optional(),
          status: z.string().optional(),
          start_date: z.string().optional(),
          target_close_date: z.string().optional(),
          notes: z.string().optional(),
          deal_price: z.number().optional(),
          commission_rate: z.number().optional(),
          probability_pct: z.number().optional(),
          strategic_weight_note: z.string().optional(),
          result: z.enum(["active", "inactive", "won", "lost", "dropped"]).optional(),
          result_date: z.string().optional(),
          result_note: z.string().optional(),
          fee_basis: z
            .enum(["sale_price", "base_rent_term", "sublease_consideration", "savings_buyout", "flat_fee", "other", ""])
            .optional(),
          dan_share_pct: z.number().optional(),
          mark_setup_done: z.boolean().optional(),
          survey_budget_annual: z.number().nullable().optional(),
          survey_opex_placeholder: z.number().optional(),
          survey_mg_addon: z.number().optional(),
          survey_budget_tolerance_pct: z.number().optional(),
          rtd_shared: z
            .boolean()
            .optional()
            .describe(
              "RTD Shared Listings (053): true shares this listing (CL/CS/L/SL) in the RTD with its co-brokers " +
                "(colleague/co_broker commission participants or client-side contacts who have RTD logins) and Dan; " +
                "false unshares. Adding an RTD colleague as co-broker on a listing shares it automatically."
            ),
        },
      },
      async (args) => toolResult(await agentApiPatch("projects", args))
    );
    server.registerTool(
      "get_sop_checklist",
      {
        title: "Get companion-SOP checklist for a project type",
        description:
          "Look up which companion SOPs to load into a new engagement's Claude Project " +
          "Knowledge base, and how (Load as-is / Adapt with judgment / Gap — no SOP exists yet), " +
          "per Section 4 of New_Project_Setup_and_Categorization_-_SOP.md. Added 9/1/2026 so this " +
          "doesn't need re-deriving from the SOP doc by hand every time a new engagement is set " +
          "up. project_type accepts a single code (\"TR\") or a compound/undecided value as " +
          "stored on a live project (\"TR/BR\") — unions the checklist across every code found. " +
          "Reads the sop_matrix table (migration 013, 9/14/2026), the machine-readable projection " +
          "of Section 4 — this is no longer a hardcoded copy in code. The result includes a " +
          "computed staleness verdict (CURRENT or STALE) comparing the SOP doc's own \"Last " +
          "updated\" date against the date this matrix was last reconciled against it, so no hand " +
          "cross-check is needed; if it reads STALE, re-read Section 4 and reconcile via " +
          "update_sop_matrix before relying on the result. A status of Gap means that SOP does " +
          "not exist yet — including ones tracked only on the SOP doc's Section 6 roadmap.",
        inputSchema: {
          project_type: z.string().min(1),
        },
      },
      async ({ project_type }) => ({
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(await getSopChecklist(project_type), null, 2),
          },
        ],
      })
    );
    server.registerTool(
      "get_sop_matrix",
      {
        title: "Get the full companion-SOP matrix",
        description:
          "Return the entire companion-SOP routing matrix — every SOP row across all nine " +
          "engagement-type codes — plus its staleness verdict and the exact sop_name values " +
          "needed to edit a cell with update_sop_matrix. Use get_sop_checklist instead when you " +
          "only need one engagement's checklist; use this when reconciling the matrix against " +
          "Section 4 of New_Project_Setup_and_Categorization_-_SOP.md, or to see which SOPs are " +
          "still unwritten across the board. Optional project_type narrows it to one code.",
        inputSchema: {
          project_type: z.string().optional(),
        },
      },
      async ({ project_type }) => toolResult(await agentApiGet("sop-matrix", { project_type }))
    );
    server.registerTool(
      "update_sop_matrix",
      {
        title: "Update a companion-SOP matrix cell or its sync metadata",
        description:
          "Reconcile the sop_matrix table with Section 4 of " +
          "New_Project_Setup_and_Categorization_-_SOP.md after an SOP is written or revised. " +
          "This is the reason the matrix lives in the database rather than in code: a re-sync is " +
          "a row edit, not a code change and a deploy. Two modes. (1) Update one cell: send " +
          "sop_name AND project_type plus any of status / note / sop_filename / sort_order — " +
          "only the fields present are written, and note: \"\" clears a note. Add mark_synced: " +
          "true to also stamp source_last_synced with today's date, which is normally what you " +
          "want after reconciling a change. (2) Update the metadata row: omit sop_name and send " +
          "source_doc_last_updated (whenever the SOP doc's own \"Last updated\" line moves — " +
          "that is what makes the staleness verdict meaningful) and/or source_last_synced. Call " +
          "get_sop_matrix first to get exact sop_name values. Adding a brand-new SOP row is a " +
          "POST to /api/agent/sop-matrix, not this tool.",
        inputSchema: {
          sop_name: z.string().optional(),
          project_type: z.string().optional(),
          status: z.enum(["Load", "Adapt", "Gap", "N/A"]).optional(),
          note: z.string().optional(),
          sop_filename: z.string().optional(),
          sort_order: z.number().optional(),
          mark_synced: z.boolean().optional(),
          source_doc_last_updated: z.string().optional(),
          source_last_synced: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("sop-matrix", args))
    );

    // --- property_owner links ---
    server.registerTool(
      "list_property_owners",
      {
        title: "List property owner links",
        description: "List property-owner ownership links, most recently created first.",
        inputSchema: limitArg,
      },
      async ({ limit }) =>
        toolResult(await agentApiGet("property-owners", { limit: limit?.toString() }))
    );
    server.registerTool(
      "link_property_owner",
      {
        title: "Link property owner",
        description: "Link an entity as the (current or past) owner of a property.",
        inputSchema: {
          property_id: z.string().min(1),
          entity_id: z.string().min(1),
          ownership_start_date: z.string().optional(),
          ownership_end_date: z.string().optional(),
          is_current: z.boolean().optional(),
          is_headquarters: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("property-owners", args))
    );

    // --- property_tenant links ---
    server.registerTool(
      "list_property_tenants",
      {
        title: "List property tenant links",
        description: "List property-tenant tenancy links, most recently created first.",
        inputSchema: limitArg,
      },
      async ({ limit }) =>
        toolResult(await agentApiGet("property-tenants", { limit: limit?.toString() }))
    );
    server.registerTool(
      "link_property_tenant",
      {
        title: "Link property tenant",
        description:
          "Link an entity and/or contact as a (current or past) tenant of a property. At least " +
          "one of entity_id/contact_id is required.",
        inputSchema: {
          property_id: z.string().min(1),
          entity_id: z.string().optional(),
          contact_id: z.string().optional(),
          lease_start_date: z.string().optional(),
          lease_end_date: z.string().optional(),
          is_current: z.boolean().optional(),
          is_headquarters: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("property-tenants", args))
    );

    // --- project_properties links ---
    server.registerTool(
      "list_project_properties",
      {
        title: "List project property links",
        description:
          "List project-property candidate links, most recently created first. Optionally " +
          "filter to one project.",
        inputSchema: { ...limitArg, project_id: z.string().optional() },
      },
      async ({ limit, project_id }) =>
        toolResult(
          await agentApiGet("project-properties", { limit: limit?.toString(), project_id })
        )
    );
    server.registerTool(
      "link_project_property",
      {
        title: "Link project property",
        description:
          "Link a property to a project as a candidate/toured/selected/rejected space. Calling " +
          "again with the same project_id+property_id updates that link's status/notes instead " +
          "of creating a duplicate.",
        inputSchema: {
          project_id: z.string().min(1),
          property_id: z.string().min(1),
          status: z.enum(["candidate", "toured", "selected", "rejected"]).optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("project-properties", args))
    );

    // --- occupier search: survey candidates + listing brokers (migration 042, 11/29/2026) ---
    const listingAgentArg = z
      .object({
        first_name: z.string().optional(),
        last_name: z.string().optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
        mobile_phone: z.string().optional(),
        title: z.string().optional(),
        company_name: z.string().optional(),
      })
      .optional();
    const surveyFieldArgs = {
      survey_status: z
        .enum(["candidate", "outreach_sent", "available", "not_available", "on_map", "removed"])
        .optional(),
      available_sf: z.number().nullable().optional(),
      asking_rate: z.number().nullable().optional(),
      rate_basis: z.string().nullable().optional(),
      listed_cam: z.number().nullable().optional(),
      est_annual_cost: z.number().nullable().optional(),
      status_note: z.string().optional(),
      notes: z.string().optional(),
      outreach_sent_on: z.string().optional(),
      reply_received_on: z.string().optional(),
      removed_reason: z.string().optional(),
      pin_no: z.number().int().min(1).optional(),
    };
    const SURVEY_FIELDS_TEXT =
      "Survey fields: survey_status — candidate → outreach_sent → available / not_available → " +
      "on_map; removed (dropped as not a fit — say why in removed_reason). ONLY agent-confirmed " +
      "available spaces go on_map. pin_no is assigned automatically the first time a row " +
      "reaches on_map, in confirmation order, and is NEVER reused or renumbered (a removed pin " +
      "leaves a gap); pass pin_no only to backfill a map that already exists. available_sf = the " +
      "SF being evaluated; asking_rate $/SF/yr (low end of a range); rate_basis fs / mg / nnn / " +
      "tbd (\"Full Service\", \"Plus Utilities\", \"Industrial Gross\", \"NNN\" are also " +
      "understood); listed_cam $/SF; est_annual_cost ONLY for an agent-confirmed all-in figure — " +
      "leave it out and the CRM estimates it from the project's survey assumptions (see " +
      "update_project). status_note = the one-line compact Status for the map popup. Dates " +
      "YYYY-MM-DD. listing_agent {first_name, last_name, email, phone, title, company_name}: " +
      "found by email or exact full name, else created with the brokerage, and tied to the property as " +
      "listing broker (property_contacts) — INTERNAL, never in a client-facing popup.";

    server.registerTool(
      "bulk_link_project_candidates",
      {
        title: "Bulk-link survey candidates to a project",
        description:
          "Put an occupier search's candidate spaces on the project in one call (up to 50) — " +
          "the CoStar pull, the Top 10, or a backfill of a finished survey. For each candidate " +
          "the property is FOUND OR CREATED by address + suite: reused only on the same " +
          "normalized address in the same city with the same suite; a new suite in a building " +
          "already on file is created under it; a same-street-different-city or fuzzy match is " +
          "NOT reused but reported in possible_duplicates (check and merge_properties if it's the " +
          "same place). Then it's linked to the project with its survey fields (an existing link " +
          "is updated, not duplicated). Run with dry_run: true first on a big batch to see what " +
          "would match vs. be created. project_id takes the uuid or the project code " +
          "(TR-Nebraska Table). " + SURVEY_FIELDS_TEXT + " Each candidate needs address; city, " +
          "state (default NE), zip, suite_number, property_type and building_sf are used when " +
          "creating the property.",
        inputSchema: {
          ...provenanceArgs,
          project_id: z.string().min(1),
          dry_run: z.boolean().optional(),
          candidates: z
            .array(
              z.object({
                address: z.string().min(1),
                suite_number: z.string().optional(),
                city: z.string().optional(),
                state: z.string().optional(),
                zip: z.string().optional(),
                property_type: z.string().optional(),
                building_sf: z.number().optional(),
                ...surveyFieldArgs,
                listing_agent: listingAgentArg,
              })
            )
            .min(1)
            .max(50),
        },
      },
      async (args) => toolResult(await agentApiPost("project-candidates", args))
    );
    server.registerTool(
      "list_project_candidates",
      {
        title: "List survey candidates on a project",
        description:
          "The occupier search for one project: every survey candidate in pin order, with the " +
          "property, the listing agent asked about it, outreach / reply dates, the compact " +
          "status, and cost — all_in_psf, est_annual_cost, cost_source (confirmed = the agent's " +
          "number, estimate = computed), placeholder (which assumption the estimate leaned on) " +
          "and budget_fit (under / close / over vs. survey_budget_annual). Also returns the " +
          "project's survey assumptions and a count by survey_status — use it as the Agent " +
          "Response Tracker. project_id takes the uuid or project code. all: true also returns " +
          "the project's non-survey property links.",
        inputSchema: { project_id: z.string().min(1), all: z.boolean().optional() },
      },
      async ({ project_id, all }) =>
        toolResult(await agentApiGet("project-candidates", { project_id, all: all ? "1" : undefined }))
    );
    server.registerTool(
      "update_project_candidate",
      {
        title: "Update a survey candidate",
        description:
          "Change one survey candidate — when an availability email goes out (survey_status " +
          "outreach_sent + outreach_sent_on), when the agent replies (available / not_available, " +
          "reply_received_on, the confirmed rate / basis / est_annual_cost, status_note), when it " +
          "goes on the map (on_map — assigns the next pin number), or when it's dropped (removed + " +
          "removed_reason; its pin, if any, is kept and never reused). Identify it by id (from " +
          "list_project_candidates) or by project_id + property_id (codes accepted). Only fields " +
          "given change; a number passed as null clears it. listing_agent records the agent who " +
          "replied (found or created, tied to the property as listing broker); listing_contact_id " +
          "points at an existing contact instead. When logging the reply itself, use log_activity " +
          "with closes_task_ids so its follow-up closes. " + SURVEY_FIELDS_TEXT,
        inputSchema: {
          id: z.string().optional(),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          listing_contact_id: z.string().optional(),
          listing_agent: listingAgentArg,
          ...surveyFieldArgs,
        },
      },
      async (args) => toolResult(await agentApiPatch("project-candidates", args))
    );
    server.registerTool(
      "link_property_contact",
      {
        title: "Link a person/company to a property (listing broker)",
        description:
          "Tie a person and/or brokerage to a property in a role — 'listing broker' by default " +
          "(role is free text: 'listing broker', 'property manager', 'leasing agent', " +
          "'owner rep', …). Give contact_id, or contact {first_name, last_name, email, phone, " +
          "title, company_name} to find-or-create the person (same email, or the same full name, " +
          "is reused; blanks on an existing contact are filled, nothing is overwritten), " +
          "and/or entity_id or company_name for the brokerage. One row per person per role per " +
          "property — calling again refreshes it (last_confirmed_on, notes). Codes accepted for " +
          "ids. INTERNAL: listing broker info never goes in anything client-facing.",
        inputSchema: {
          ...provenanceArgs,
          property_id: z.string().min(1),
          contact_id: z.string().optional(),
          contact: listingAgentArg,
          entity_id: z.string().optional(),
          company_name: z.string().optional(),
          role: z.string().optional(),
          notes: z.string().optional(),
          last_confirmed_on: z.string().optional(),
          is_current: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("property-contacts", args))
    );
    server.registerTool(
      "list_property_contacts",
      {
        title: "List property contacts (listing brokers)",
        description:
          "Who is tied to a property and how — listing brokers first. Filter by property_id " +
          "(who lists this?), contact_id (what does this agent list?) or entity_id (what does " +
          "this brokerage list?); codes accepted. current: true skips past brokers.",
        inputSchema: {
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          current: z.boolean().optional(),
        },
      },
      async ({ property_id, contact_id, entity_id, current }) =>
        toolResult(
          await agentApiGet("property-contacts", {
            property_id,
            contact_id,
            entity_id,
            current: current ? "1" : undefined,
          })
        )
    );
    server.registerTool(
      "update_property_contact",
      {
        title: "Update or remove a property contact link",
        description:
          "Change a property_contacts link by id (from list_property_contacts): role, notes, " +
          "last_confirmed_on, or is_current: false when the broker no longer represents the " +
          "property (keeps the history — the usual case). delete: true removes a link made in " +
          "error.",
        inputSchema: {
          id: z.string().min(1),
          role: z.string().optional(),
          notes: z.string().optional(),
          last_confirmed_on: z.string().optional(),
          is_current: z.boolean().optional(),
          delete: z.boolean().optional(),
        },
      },
      async ({ delete: del, ...rest }) =>
        toolResult(
          del
            ? await agentApiDelete("property-contacts", { id: rest.id })
            : await agentApiPatch("property-contacts", rest)
        )
    );
    server.registerTool(
      "add_sop_matrix_row",
      {
        title: "Add a new SOP row to the routing matrix",
        description:
          "Add a genuinely NEW SOP to the get_sop_checklist routing matrix (Section 4 of the " +
          "New Project Setup SOP) — one cell per engagement type in one call, so a new SOP " +
          "never needs the Agent API token or the SQL editor (11/29/2026). default_status " +
          "applies to every type; cells overrides individual types, e.g. {TR: {status: " +
          "\"Load\"}, BR: {status: \"Adapt\", note: \"price/cap, not rent\"}}. A variant of an " +
          "existing SOP is NOT a new row — use update_sop_matrix on its cell. After adding, set " +
          "source_doc_last_updated / mark_synced with update_sop_matrix.",
        inputSchema: {
          sop_name: z.string().min(1),
          sop_filename: z.string().optional(),
          sort_order: z.number().optional(),
          default_status: z.string().min(1),
          cells: z
            .record(z.string(), z.object({ status: z.string().optional(), note: z.string().optional() }))
            .optional(),
        },
      },
      async ({ sop_name, sop_filename, sort_order, default_status, cells }) => {
        const created = await agentApiPost("sop-matrix", {
          sop_name,
          sop_filename,
          sort_order,
          status: default_status,
          all_types: true,
        });
        if (!created.ok || !cells) return toolResult(created);
        const overrides: Record<string, unknown>[] = [];
        for (const [project_type, cell] of Object.entries(cells)) {
          const r = await agentApiPatch("sop-matrix", { sop_name, project_type, ...cell });
          overrides.push({ project_type, ok: r.ok, status: r.status, body: r.ok ? undefined : r.body });
        }
        return toolResult({ ...created, body: { created: created.body, overrides } });
      }
    );

    // --- activity_log ---
    server.registerTool(
      "list_activity_log",
      {
        title: "List activity log",
        description:
          "List activity log entries, most recent activity_date first. Optionally filter by " +
          "project/property/entity/contact.",
        inputSchema: {
          ...limitArg,
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          entity_id: z.string().optional(),
          contact_id: z.string().optional(),
        },
      },
      async ({ limit, project_id, property_id, entity_id, contact_id }) =>
        toolResult(
          await agentApiGet("activity-log", {
            limit: limit?.toString(),
            project_id,
            property_id,
            entity_id,
            contact_id,
          })
        )
    );
    server.registerTool(
      "log_activity",
      {
        title: "Log activity",
        description:
          "Log an activity (call/email/meeting/research/inquiry/etc. — free text, no fixed " +
          "list). All four link fields are optional and independent. IMPORTANT: giving both " +
          "next_step AND next_step_due_date also creates a task, which is what puts the " +
          "follow-up on the Dashboard's \"Your move\" column — a next step without a due date " +
          "stays a note and will NOT appear there. That is the intended distinction: a dated " +
          "commitment is queue work, an undated one is a remark. Set waiting_on_contact_id " +
          "when the ball is in someone else's court — the task then lands in the Dashboard's " +
          "Waiting On column instead of Your Move (added 9/24/2026). Pass " +
          "create_task_from_next_step: false to log the next step without queueing it. " +
          "LOGGING A REPLY (11/29/2026): pass closes_task_ids (uuids or TASK-#### codes) to " +
          "complete the follow-ups this reply answers, or close_waiting_tasks: true to complete " +
          "every open task waiting on contact_id (scoped to project_id when given). Both report " +
          "closed_tasks. A reply that leaves its follow-up open is how stale tasks pile up — " +
          "always close it in the same call. A bad task code refuses the whole call (nothing " +
          "logged).",
        inputSchema: {
          ...provenanceArgs,
          activity_type: z.string().min(1),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          activity_date: z.string().optional(),
          performed_by: z.string().optional(),
          summary: z.string().optional(),
          next_step: z.string().optional(),
          next_step_due_date: z.string().optional(),
          waiting_on_contact_id: z.string().optional(),
          create_task_from_next_step: z.boolean().optional(),
          client_visible: z.boolean().optional(),
          source: z.string().optional(),
          closes_task_ids: z.array(z.string().min(1)).max(50).optional(),
          close_waiting_tasks: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("activity-log", args))
    );
    server.registerTool(
      "update_activity",
      {
        title: "Correct an activity",
        description:
          "Correct an EXISTING activity log entry by id — the most common use is fixing a link " +
          "(add the contact_id/entity_id/project_id/property_id that was missed, so the entry " +
          "shows up in that record's history). Only the fields provided change; an empty " +
          "string clears one (activity_type and activity_date cannot be cleared). Every field " +
          "that actually changes is kept in an edit history with its old and new value, and " +
          "the entry is marked edited — the activity log is evidence (procuring cause, first " +
          "introduction), so rewrite a summary only to correct it, never to change what " +
          "happened. An existing follow-up task is NOT changed — use update_task to re-date " +
          "or reword it. If the edit gives an undated next step its first date, the follow-up " +
          "task is created then (waiting_on_contact_id applies to it). There is no delete: " +
          "void a mistaken entry by rewriting its summary as \"[VOID — reason] ...\" and " +
          "clearing its links. Get the id from list_activity_log.",
        inputSchema: {
          id: z.string().min(1),
          activity_type: z.string().optional(),
          activity_date: z.string().optional(),
          performed_by: z.string().optional(),
          summary: z.string().optional(),
          next_step: z.string().optional(),
          next_step_due_date: z.string().optional(),
          client_visible: z.boolean().optional(),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          project_id: z.string().optional(),
          property_id: z.string().optional(),
          waiting_on_contact_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("activity-log", args))
    );

    // --- project_contacts links ---
    server.registerTool(
      "list_project_contacts",
      {
        title: "List project contact links",
        description:
          "List contacts linked to projects, most recently created first. Optionally filter to " +
          "one project.",
        inputSchema: { ...limitArg, project_id: z.string().optional() },
      },
      async ({ limit, project_id }) =>
        toolResult(
          await agentApiGet("project-contacts", { limit: limit?.toString(), project_id })
        )
    );
    server.registerTool(
      "link_project_contact",
      {
        title: "Link project contact",
        description:
          "Link a contact and/or entity to a project (a decision-maker, the other side's broker, " +
          "title company, etc.). At least one of contact_id/entity_id is required. party_side: " +
          "client (Dan's client's side), counterparty (the other side of the deal) or other (third " +
          "party) — Tier B #4. Fee splits are NOT stored here any more (10/10/2026): sending " +
          "split_pct is refused; use add_commission_participant. Calling again with the same " +
          "project_id+contact_id (or project_id+entity_id) updates that link's role/party_side/notes " +
          "instead of creating a duplicate; party_side is left as-is when omitted.",
        inputSchema: {
          project_id: z.string().min(1),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          role: z.string().optional(),
          party_side: z.enum(["client", "counterparty", "other", ""]).optional(),
          notes: z.string().optional(),
          prospect_stage: z
            .enum(["cold", "contacted", "brochure_sent", "ca_pending", "ca_signed", "package_sent",
              "touring", "offer", "under_contract", "on_hold", "passed", ""])
            .optional()
            .describe("Prospect Checklist stage (buyer prospects only). Omit to leave as-is; empty clears."),
          prospect_source: z
            .enum(["loopnet", "crexi", "costar", "prospect_sheet", "inbound_email", "inbound_call",
              "sign_call", "broker", "referral", "other", ""])
            .optional()
            .describe("Where the prospect came from. Omit to leave as-is."),
          first_contact_date: z.string().optional().describe("YYYY-MM-DD. Defaults to the day a prospect is first linked."),
          company_note: z.string().optional().describe("Company/property as given, shown when no entity is linked."),
          ca_signed_on: z.string().optional().describe("YYYY-MM-DD the prospect's signed confidentiality agreement came back (teal CA tag on the checklist). Empty clears."),
          ca_note: z.string().optional().describe("Qualifies the signed CA, e.g. \"broker block only; buyer not named\"."),
          package_sent: z.boolean().optional().describe("Buyer package sent (purple Pkg tag). false clears the flag, its date and note. A package_sent_on date sets it automatically."),
          package_sent_on: z.string().optional().describe("YYYY-MM-DD the buyer package went out, when known. Empty clears the date only."),
          package_note: z.string().optional().describe("What went out, e.g. \"Buyer Package Dropbox link; 2026 YTD still owed\"."),
          offer_made: z.boolean().optional().describe("Prospect made an offer (coral Offer tag). false clears the flag, its date and note. An offer_made_on date sets it automatically."),
          offer_made_on: z.string().optional().describe("YYYY-MM-DD of the prospect's LATEST offer."),
          offer_note: z.string().optional().describe("Offer terms, e.g. \"$500K cash, 30-day close, $50K EM\"; keep earlier offers here too."),
        },
      },
      async (args) => toolResult(await agentApiPost("project-contacts", args))
    );

    // --- Prospect Checklist (migration 039, 11/18/2026) ---
    server.registerTool(
      "get_prospect_checklist",
      {
        title: "Get prospect checklist",
        description:
          "The Prospect Checklist for a listing: every buyer prospect (counterparty, role containing " +
          "\"prospect\" or \"buyer\"; never the seller) with a STABLE per-listing # (prospect_no), first " +
          "contact date, name/contact_id, company, email, phone, source, stage, ca_signed_on (signed CA), package_sent/package_sent_on (buyer package), " +
          "offer_made/offer_made_on/offer_note (offer), last action, called_on " +
          "(latest call/text on or after the newest campaign), next open task (overdue flag) and campaign " +
          "flags. Dan reports calls by number (\"#19 talked, wants tour\") — pass prospect_no to resolve " +
          "the number to a contact before logging with log_activity (project_id + contact_id). New prospects " +
          "linked with link_project_contact (party_side counterparty, role \"Buyer prospect\") get the next " +
          "number automatically. Filters: stage, not_called, milestone (ca | package | offer). Same rows as the web page " +
          "/projects/[id]/prospects and its .xlsx export (the Existing Prospects list).",
        inputSchema: {
          project_id: z.string().min(1),
          prospect_no: z.number().int().optional(),
          stage: z.string().optional(),
          not_called: z.boolean().optional(),
          milestone: z.enum(["ca", "package", "offer"]).optional().describe("Only prospects with a signed CA, a buyer package sent, or an offer made."),
        },
      },
      async ({ project_id, prospect_no, stage, not_called, milestone }) =>
        toolResult(
          await agentApiGet("prospect-checklist", {
            project_id,
            prospect_no: prospect_no?.toString(),
            stage,
            not_called: not_called ? "true" : undefined,
            milestone,
          })
        )
    );
    server.registerTool(
      "list_project_campaigns",
      {
        title: "List listing campaigns",
        description:
          "Campaigns on a listing — dated sends to its prospect list (e.g. \"$1.2M repricing email\", " +
          "11/13/26), each a column on the Prospect Checklist — with recipient counts by status.",
        inputSchema: { project_id: z.string().min(1) },
      },
      async ({ project_id }) => toolResult(await agentApiGet("project-campaigns", { project_id }))
    );
    server.registerTool(
      "create_project_campaign",
      {
        title: "Create listing campaign",
        description:
          "Add a campaign (a dated send to a listing's prospect list) — it becomes a column on the " +
          "Prospect Checklist and its sent_on date becomes the \"since\" for not-yet-called. Then mark who " +
          "got it with set_campaign_recipient.",
        inputSchema: {
          project_id: z.string().min(1),
          name: z.string().min(1),
          sent_on: z.string().optional().describe("YYYY-MM-DD"),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("project-campaigns", args))
    );
    server.registerTool(
      "set_campaign_recipient",
      {
        title: "Set campaign recipient",
        description:
          "Mark whether one prospect got a campaign: sent / told_other (told by call, text or in an intro " +
          "instead) / not_sent (e.g. no email) / bounced; empty status removes the flag. Identify the " +
          "prospect by project_contact_id or by the listing's prospect_no.",
        inputSchema: {
          campaign_id: z.string().min(1),
          status: z.enum(["sent", "told_other", "not_sent", "bounced", ""]),
          project_contact_id: z.string().optional(),
          prospect_no: z.number().int().optional(),
          note: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("project-campaigns", args))
    );

    // --- pipeline: commission participants and payments (migration 025, 10/10/2026) ---
    server.registerTool(
      "list_commission_participants",
      {
        title: "List commission participants",
        description:
          "List everyone besides Dan who shares a deal's fee (colleagues, co-brokers, referral " +
          "sources, outside brokers), with role, split_pct (% of gross) and off_the_top. Pass " +
          "project_id for one deal.",
        inputSchema: { ...limitArg, project_id: z.string().optional() },
      },
      async ({ limit, project_id }) =>
        toolResult(await agentApiGet("commission-participants", { limit: limit?.toString(), project_id }))
    );
    server.registerTool(
      "add_commission_participant",
      {
        title: "Add commission participant",
        description:
          "Record someone besides Dan who shares a deal's fee. Give the party as contact_id or " +
          "entity_id (find_contact / find_entity first), or party_name for someone not on file. " +
          "role: colleague (CBRE), co_broker, referral, outside_broker, other. split_pct is their " +
          "% of the GROSS fee; off_the_top: true for a referral taken before other splits. Splits " +
          "vary deal to deal — never assume a default; take them from Dan or the deal documents. " +
          "Dan's own share goes on the project (update_project dan_share_pct), not here.",
        inputSchema: {
          project_id: z.string().min(1),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          party_name: z.string().optional(),
          role: z.enum(["colleague", "co_broker", "referral", "outside_broker", "other"]).optional(),
          split_pct: z.number().optional(),
          off_the_top: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("commission-participants", args))
    );
    server.registerTool(
      "update_commission_participant",
      {
        title: "Update commission participant",
        description:
          "Change a commission participant by id — party, role, split_pct, off_the_top, notes. " +
          "Only the fields provided change.",
        inputSchema: {
          id: z.string().min(1),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
          party_name: z.string().optional(),
          role: z.enum(["colleague", "co_broker", "referral", "outside_broker", "other"]).optional(),
          split_pct: z.number().optional(),
          off_the_top: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("commission-participants", args))
    );
    server.registerTool(
      "remove_commission_participant",
      {
        title: "Remove commission participant",
        description: "Remove a commission participant by id (e.g. entered on the wrong deal).",
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => toolResult(await agentApiDelete("commission-participants", { id }))
    );
    server.registerTool(
      "list_commission_payments",
      {
        title: "List commission payments",
        description:
          "List commission payments — gross amount, earned_date or due_note, invoiced and " +
          "received dates, and dan_share_amount (amount × the deal's dan_share_pct). project_id " +
          "for one deal; unpaid: true for everything not yet received. A payment is OWED when " +
          "earned_date has passed and received_date is empty — those age in the Dashboard's " +
          "Waiting On. Owed money is a receivable, never probability-weighted. open_vouchers: " +
          "true lists payments with a CBRE voucher in progress (voucher_status set, not paid).",
        inputSchema: {
          ...limitArg,
          project_id: z.string().optional(),
          unpaid: z.boolean().optional(),
          open_vouchers: z.boolean().optional(),
        },
      },
      async ({ limit, project_id, unpaid, open_vouchers }) =>
        toolResult(
          await agentApiGet("commission-payments", {
            limit: limit?.toString(),
            project_id,
            unpaid: unpaid ? "true" : undefined,
            open_vouchers: open_vouchers ? "true" : undefined,
          })
        )
    );
    server.registerTool(
      "create_commission_payment",
      {
        title: "Create commission payment",
        description:
          "Add an expected commission payment to a deal. label e.g. \"Payment 1\"; amount is the " +
          "GROSS payment. Give earned_date (YYYY-MM-DD) when it's earned — usually execution for " +
          "a lease's first payment, closing for a sale — or due_note for one not yet earned (e.g. " +
          "\"Lease Year 6\"); set earned_date later with update_commission_payment. Leases " +
          "typically pay in two installments, sales once at closing, but take the split from the " +
          "commission agreement or Dan. " +
          "CBRE voucher fields (migration 051): voucher_status submitted → finops_confirmed → " +
          "deal_report_approved → invoiced → paid (\"\" clears; null = no voucher yet); " +
          "voucher_submitted_at and finops_received_at take YYYY-MM-DD or an ISO timestamp — " +
          "finops_received_at starts the 48-business-hour invoice clock; deal_iq_id; pursuit_id. " +
          "Each installment is its own payment and its own voucher. Follow the CBRE Voucher & " +
          "Invoice SOP.",
        inputSchema: {
          project_id: z.string().min(1),
          label: z.string().min(1),
          amount: z.number().optional(),
          earned_date: z.string().optional(),
          due_note: z.string().optional(),
          invoiced_date: z.string().optional(),
          notes: z.string().optional(),
          voucher_status: z.enum(["submitted", "finops_confirmed", "deal_report_approved", "invoiced", "paid", ""]).optional(),
          voucher_submitted_at: z.string().optional(),
          finops_received_at: z.string().optional(),
          deal_iq_id: z.string().optional(),
          pursuit_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("commission-payments", args))
    );
    server.registerTool(
      "update_commission_payment",
      {
        title: "Update commission payment",
        description:
          "Change a commission payment by id. To record a payment arriving, set received_date " +
          "(YYYY-MM-DD) and, if it differs from amount, received_amount — that drops it off the " +
          "Dashboard. Also: label, amount, earned_date, due_note, invoiced_date, notes. Pass an " +
          "empty string to clear a field. " +
          "CBRE voucher fields (migration 051): voucher_status submitted → finops_confirmed → " +
          "deal_report_approved → invoiced → paid (\"\" clears; null = no voucher yet); " +
          "voucher_submitted_at and finops_received_at take YYYY-MM-DD or an ISO timestamp — " +
          "finops_received_at starts the 48-business-hour invoice clock; deal_iq_id; pursuit_id. " +
          "Each installment is its own payment and its own voucher. Follow the CBRE Voucher & " +
          "Invoice SOP.",
        inputSchema: {
          id: z.string().min(1),
          label: z.string().optional(),
          amount: z.number().optional(),
          earned_date: z.string().optional(),
          due_note: z.string().optional(),
          invoiced_date: z.string().optional(),
          received_date: z.string().optional(),
          received_amount: z.number().optional(),
          notes: z.string().optional(),
          voucher_status: z.enum(["submitted", "finops_confirmed", "deal_report_approved", "invoiced", "paid", ""]).optional(),
          voucher_submitted_at: z.string().optional(),
          finops_received_at: z.string().optional(),
          deal_iq_id: z.string().optional(),
          pursuit_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("commission-payments", args))
    );
    server.registerTool(
      "delete_commission_payment",
      {
        title: "Delete commission payment",
        description: "Delete a commission payment by id (entered in error). A received payment should be kept.",
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => toolResult(await agentApiDelete("commission-payments", { id }))
    );

    server.registerTool(
      "run_voucher_job",
      {
        title: "Run CBRE voucher job",
        description:
          "Run the CBRE voucher job now (it also runs daily at ~5:20 a.m. Central and on Dashboard load). " +
          "Per commission payment it keeps one open task per step: \"Prep CBRE voucher\" (no voucher yet, earned " +
          "within 7 days or closing within 7 days), \"Approve CBRE deal report\" (voucher_status finops_confirmed), " +
          "\"Invoice check (48 business hrs)\" and \"Escalate voucher (5 business days)\" (counted from " +
          "finops_received_at, Mon–Fri, CBRE holidays skipped, until invoiced_date is set). Tasks close themselves " +
          "when the voucher moves past them. update_commission_payment already re-runs it for that payment; call " +
          "this for the whole book or with dry_run: true to preview. Tasks carry category voucher_prep / " +
          "voucher_deal_report / voucher_followup and source_system voucher_job.",
        inputSchema: { payment_id: z.string().optional(), dry_run: z.boolean().optional() },
      },
      async (args) => toolResult(await agentApiPost("voucher-job", args))
    );

    // --- reference_links ---
    server.registerTool(
      "list_reference_links",
      {
        title: "List reference links",
        description:
          "List reference links (standing deal-terms answers, shareable marketing-package/due-" +
          "diligence links), most recently created first. Optionally filter by property or project.",
        inputSchema: {
          ...limitArg,
          property_id: z.string().optional(),
          project_id: z.string().optional(),
        },
      },
      async ({ limit, property_id, project_id }) =>
        toolResult(
          await agentApiGet("reference-links", {
            limit: limit?.toString(),
            property_id,
            project_id,
          })
        )
    );
    server.registerTool(
      "create_reference_link",
      {
        title: "Create reference link",
        description:
          "Log a structured reference link or standing answer (e.g. a Dropbox marketing-package " +
          "link, or a standing NNN/CAM/tax figure) instead of an activity_log note. At least one " +
          "of property_id/project_id is required; url is optional (a text-only standing answer " +
          "can be logged via notes alone).",
        inputSchema: {
          label: z.string().min(1),
          property_id: z.string().optional(),
          project_id: z.string().optional(),
          entity_id: z.string().optional(),
          url: z.string().optional(),
          link_type: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("reference-links", args))
    );
    server.registerTool(
      "update_reference_link",
      {
        title: "Update reference link",
        description:
          "Edit a reference link by id (from list_reference_links) — e.g. repoint a Dropbox path " +
          "after a folder rename instead of leaving a stale link. Only the fields sent change; an " +
          "empty string clears one (label can't be cleared). property_id / project_id / entity_id " +
          "take a uuid or display code; the link must keep a property or a project.",
        inputSchema: {
          id: z.string().min(1),
          label: z.string().optional(),
          url: z.string().optional(),
          link_type: z.string().optional(),
          notes: z.string().optional(),
          property_id: z.string().optional(),
          project_id: z.string().optional(),
          entity_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("reference-links", args))
    );
    server.registerTool(
      "delete_reference_link",
      {
        title: "Delete reference link",
        description:
          "Delete a reference link by id (entered in error, or superseded and not worth keeping " +
          "as history). Prefer update_reference_link to fix a moved path.",
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => toolResult(await agentApiDelete("reference-links", { id }))
    );

    // --- sale_comps (12/14/2026) ---
    server.registerTool(
      "list_sale_comps",
      {
        title: "List sale comps",
        description:
          "List sale comps, most recent sale first. id for one comp; property_id (uuid or " +
          "PROP-####) for comps on one property; entity_id (uuid or ENT-####) for comps where that company was " +
          "the buyer or seller. Returns price_per_sf (generated), the linked property's display code and the " +
          "linked buyer/seller entities.",
        inputSchema: {
          ...limitArg,
          id: z.string().optional(),
          property_id: z.string().optional(),
          entity_id: z.string().optional(),
        },
      },
      async ({ limit, id, property_id, entity_id }) =>
        toolResult(await agentApiGet("sale-comps", { limit: limit?.toString(), id, property_id, entity_id }))
    );
    server.registerTool(
      "create_sale_comp",
      {
        title: "Create sale comp",
        description:
          "Add a sale comp (what /sale-comps does by hand). property_address is required; link it " +
          "with property_id (uuid or PROP-####) so it reaches the map. sale_date YYYY-MM-DD. " +
          "confidence_level: confirmed / broker_reported (default) / market_estimate / rumor. " +
          "cap_rate as a percent number (6.5). Never send price_per_sf (generated). buyer/seller " +
          "are what the source said — also set buyer_entity_id / seller_entity_id (uuid or ENT-####; " +
          "find_entity first, create_entity only if it's genuinely new) so the map popup links to the company and " +
          "the entity page lists the comp, and link the parties to the property (buyer = current owner, seller = " +
          "former owner, via link_property_owner). For Deal Flow, link the " +
          "property to DF-Deal Flow with a note starting \"Sale comp: …\".",
        inputSchema: {
          property_address: z.string().min(1),
          property_id: z.string().optional(),
          sale_date: z.string().optional(),
          sale_price: z.number().optional(),
          buyer: z.string().optional(),
          seller: z.string().optional(),
          buyer_entity_id: z.string().optional(),
          seller_entity_id: z.string().optional(),
          building_sf: z.number().optional(),
          land_acres: z.number().optional(),
          cap_rate: z.number().optional(),
          property_type: z.string().optional(),
          confidence_level: z.enum(["confirmed", "broker_reported", "market_estimate", "rumor"]).optional(),
          source: z.string().optional(),
          why_it_matters: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("sale-comps", args))
    );
    server.registerTool(
      "update_sale_comp",
      {
        title: "Update sale comp",
        description:
          "Edit a sale comp by id (from list_sale_comps). Only the fields sent change; an empty " +
          "string clears a field (property_address can't be cleared). Same fields and rules as " +
          "create_sale_comp.",
        inputSchema: {
          id: z.string().min(1),
          property_address: z.string().optional(),
          property_id: z.string().optional(),
          sale_date: z.string().optional(),
          sale_price: z.union([z.number(), z.literal("")]).optional(),
          buyer: z.string().optional(),
          seller: z.string().optional(),
          buyer_entity_id: z.string().optional(),
          seller_entity_id: z.string().optional(),
          building_sf: z.union([z.number(), z.literal("")]).optional(),
          land_acres: z.union([z.number(), z.literal("")]).optional(),
          cap_rate: z.union([z.number(), z.literal("")]).optional(),
          property_type: z.string().optional(),
          confidence_level: z.enum(["confirmed", "broker_reported", "market_estimate", "rumor"]).optional(),
          source: z.string().optional(),
          why_it_matters: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("sale-comps", args))
    );

    server.registerTool(
      "set_property_photo",
      {
        title: "Set property photo",
        description:
          "Set the thumbnail photo shown on a property's map card and property page (migration " +
          "035). property_id takes the uuid or display code (PROP-3515). Preferred: copy_from_url " +
          "(an https image, or a path on the CRM app such as /property-photos/x.jpg) — the server " +
          "fetches it and uploads it to the property-photos Storage bucket, so no image data passes " +
          "through the chat. copy_current: true does the same with the property's current photo_url " +
          "(moves a static or external photo into Storage). image_base64 (JPEG/PNG/WebP, ~480px " +
          "wide, max 2MB) uploads directly — only for small images. url points at an existing https " +
          "image without copying it. clear: true removes the photo (the map then falls back to a " +
          "Mapbox satellite crop). source " +
          "records where it came from: flyer, om, assessor, costar, dan, other. Listing intake: use " +
          "the flyer/OM cover photo first, the assessor photo second.",
        inputSchema: {
          property_id: z.string().min(1),
          image_base64: z.string().optional(),
          content_type: z.string().optional(),
          url: z.string().optional(),
          copy_from_url: z.string().optional(),
          copy_current: z.boolean().optional(),
          source: z.string().optional(),
          clear: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("property-photos", args))
    );

    // --- listing intake, Phase 3 (migration 036) ---
    server.registerTool(
      "record_listing_price",
      {
        title: "Record listing price observation",
        description:
          "Record one observation of a listing's terms in listing_price_history — every time intake " +
          "sees a listing (new flyer, CoStar report, price change, under contract, sold, withdrawn). " +
          "listing_type: sale | lease | sublease | land (default sale). status: active | price_change | " +
          "under_contract | sold | leased | withdrawn | expired | relisted (default active). Sale/land: " +
          "asking_price ($ total). Lease/sublease: asking_rate ($/SF/yr) + rate_basis (NNN, MG, Gross). " +
          "observed_on YYYY-MM-DD (default today) — use the flyer's date when known. listing_firm " +
          "containing CBRE sets is_cbre automatically; is_dan_listing for Dan's own. Also moves the " +
          "property's market_status to match unless update_market_status is false. Returns the " +
          "summary (first-seen date, prior ask, % change since first listed) and current_owners with " +
          "do_not_solicit flags — if any owner is do_not_solicit, or is_cbre is true on a listing that " +
          "is not Dan's, create NO owner-outreach task. Investment facts from the flyer/OM (037): " +
          "cap_rate (percent), noi ($/yr), tenancy_type (single_tenant_nnn | multi_tenant | vacant | " +
          "value_add | owner_user | ground_lease), tenant_credit (investment_grade | national | " +
          "regional | local), term_remaining_years, land_acres — record whatever the flyer states; " +
          "buyer matching scores against them. After recording, call find_requirement_matches.",
        inputSchema: {
          property_id: z.string().min(1),
          cap_rate: z.number().optional(),
          noi: z.number().optional(),
          tenancy_type: z
            .enum(["single_tenant_nnn", "multi_tenant", "vacant", "value_add", "owner_user", "ground_lease"])
            .optional(),
          tenant_credit: z.enum(["investment_grade", "national", "regional", "local"]).optional(),
          term_remaining_years: z.number().optional(),
          land_acres: z.number().optional(),
          listing_type: z.enum(["sale", "lease", "sublease", "land"]).optional(),
          status: z
            .enum(["active", "price_change", "under_contract", "sold", "leased", "withdrawn", "expired", "relisted"])
            .optional(),
          asking_price: z.number().optional(),
          asking_rate: z.number().optional(),
          rate_basis: z.string().optional(),
          sf: z.number().optional(),
          listing_broker: z.string().optional(),
          listing_firm: z.string().optional(),
          is_cbre: z.boolean().optional(),
          is_dan_listing: z.boolean().optional(),
          observed_on: z.string().optional(),
          source: z.string().optional(),
          source_ref: z.string().optional(),
          notes: z.string().optional(),
          source_batch_id: z.string().optional(),
          update_market_status: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("listing-prices", args))
    );
    server.registerTool(
      "list_listing_prices",
      {
        title: "List listing price history",
        description:
          "With property_id: that property's full price history (oldest first) plus a summary per " +
          "listing type (first seen, days observed, prior ask, % change since first listed). Without: " +
          "the most recently observed listings across the CRM; changed_since (YYYY-MM-DD) limits to " +
          "listings observed on/after that date — use it for 'what changed this week'.",
        inputSchema: {
          ...limitArg,
          property_id: z.string().optional(),
          changed_since: z.string().optional(),
        },
      },
      async ({ limit, property_id, changed_since }) =>
        toolResult(
          await agentApiGet("listing-prices", { limit: limit?.toString(), property_id, changed_since })
        )
    );
    server.registerTool(
      "find_requirement_matches",
      {
        title: "Find requirement matches (Who wants this?)",
        description:
          "Phase 4 buyer/tenant matching (migration 037; tuned 12/11/2026, migration 051). property_id / " +
          "requirement_id take the uuid or the display code (PROP-3515, REQ-0013). With property_id: " +
          "'Who wants this?' — every active and on-hold requirement scored against the property and its " +
          "latest listing: sale/land listings vs. buyer/investor/developer requirements (lane buyer), " +
          "lease/sublease vs. tenant requirements (lane tenant), no live listing = off_market. Score = " +
          "met / (met + missed) of the requirement's stated criteria; unstated ones are unknown, not misses. " +
          "KNOCKOUTS: a missed sale price (buy side), tenancy type or investment profile = no match whatever " +
          "the score (not_strong_reason 'knockout: …'). strong = 50%+ with at least 3 criteria known " +
          "(fewer = 'weak match – requirement incomplete'), no knockout, and neither property type nor " +
          "market missed; on-hold requirements come back paused, never strong. Set create_tasks: true " +
          "(property_id only) to alert new strong matches at 75%+: on one of Dan's own listings they go " +
          "into ONE rolled-up Your Move pitch task for the listing (appended if it's already open); on an " +
          "outside listing NO task is made — they come back in `report` for the daily sweep report. A " +
          "listing × requirement pair is alerted once, and again only if the asking price/rent or the " +
          "requirement's criteria change; dry_run previews. With requirement_id instead: the listed " +
          "properties scored against that requirement; include_off_market adds the top 25 strong " +
          "off-market fits (slower). Each match carries sent (null, or the latest send to that party) — " +
          "don't re-suggest a sent match as new. Report met/missed/unknown in Claude's words; never " +
          "message a party from here — log a send Dan made with log_match_send.",
        inputSchema: {
          property_id: z.string().optional(),
          requirement_id: z.string().optional(),
          include_off_market: z.boolean().optional(),
          create_tasks: z.boolean().optional(),
          dry_run: z.boolean().optional(),
        },
      },
      async ({ property_id, requirement_id, include_off_market, create_tasks, dry_run }) => {
        if (create_tasks && property_id) {
          return toolResult(await agentApiPost("requirement-matches", { property_id, dry_run }));
        }
        return toolResult(
          await agentApiGet("requirement-matches", {
            property_id,
            requirement_id,
            include_off_market: include_off_market ? "true" : undefined,
          })
        );
      }
    );
    server.registerTool(
      "list_listing_intake_backlog",
      {
        title: "List listing intake backlog",
        description:
          "On-market properties and Dan's active listings (L/SL/CL/CS projects) still missing price " +
          "history, an owner link, a photo or coordinates — the work list for reprocessing existing " +
          "listings. Dan's listings first, then oldest first. Flags per row: needs_price, needs_owner, " +
          "needs_photo, needs_geocode. Filter with needs (owner | price | photo | geocode) or " +
          "dan_only. Returns total so you can report how much is left.",
        inputSchema: {
          ...limitArg,
          needs: z.enum(["owner", "price", "photo", "geocode"]).optional(),
          dan_only: z.boolean().optional(),
        },
      },
      async ({ limit, needs, dan_only }) =>
        toolResult(
          await agentApiGet("listing-intake-backlog", {
            limit: limit?.toString(),
            needs,
            dan_only: dan_only ? "true" : undefined,
          })
        )
    );

    // --- saved_polygons (territories) ---
    server.registerTool(
      "list_territories",
      {
        title: "List territories",
        description:
          "List saved polygons (\"research zones\" / \"campaign territories\" drawn on the map's " +
          "polygon tool), most recently created first. Optionally filter to one project.",
        inputSchema: { ...limitArg, project_id: z.string().optional() },
      },
      async ({ limit, project_id }) =>
        toolResult(await agentApiGet("territories", { limit: limit?.toString(), project_id }))
    );
    server.registerTool(
      "save_territory",
      {
        title: "Save territory",
        description:
          "Save a polygon as a reusable research zone / campaign territory. geojson must be a " +
          "Polygon geometry, e.g. {\"type\":\"Polygon\",\"coordinates\":[[[lng,lat],...]]}, first " +
          "and last point equal to close the ring. Which properties fall inside it is always " +
          "computed live when the zone is reloaded, never stored here.",
        inputSchema: {
          name: z.string().min(1),
          geojson: z.object({
            type: z.literal("Polygon"),
            coordinates: z.array(z.array(z.tuple([z.number(), z.number()]))),
          }),
          project_id: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("territories", args))
    );

    // --- requirements ---
    server.registerTool(
      "list_requirements",
      {
        title: "List requirements",
        description:
          "List requirements — a standing, informal capture of what someone told Dan they need " +
          "(\"let me know if you find this for me\"), distinct from a formal project/assignment. " +
          "Most recently created first. Optionally filter by status (active/on_hold/fulfilled/dead).",
        inputSchema: { ...limitArg, status: z.string().optional() },
      },
      async ({ limit, status }) =>
        toolResult(await agentApiGet("requirements", { limit: limit?.toString(), status }))
    );
    server.registerTool(
      "create_requirement",
      {
        title: "Create requirement",
        description:
          "Create a requirement. deal_type/property_type/priority/source are free text, no fixed " +
          "list — use whatever term fits (e.g. deal_type: \"Lease\", \"Buy\", \"Sell\", " +
          "\"Build-to-suit\"). size_min/size_max are square feet, budget_min/budget_max are " +
          "dollars — any of the four can be omitted. status defaults to \"active\" if not set. " +
          "This only creates the requirement itself — call link_requirement_party separately to " +
          "attach the contact(s)/entity(ies) it belongs to (for a retail brand's expansion plan, " +
          "link the brand's entity so the re-confirm task and the Tenant Directory pick it up). " +
          REQUIREMENT_SIGNAL_TEXT + " " + REQUIREMENT_CRITERIA_TEXT,
        inputSchema: {
          ...requirementSignalArgs,
          ...requirementCriteriaArgs,
          deal_type: z.string().optional(),
          property_type: z.string().optional(),
          size_min: z.number().optional(),
          size_max: z.number().optional(),
          budget_min: z.number().optional(),
          budget_max: z.number().optional(),
          target_location: z.string().optional(),
          timeline: z.string().optional(),
          status: z.enum(["active", "on_hold", "fulfilled", "dead"]).optional(),
          priority: z.string().optional(),
          details: z.string().optional(),
          source: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("requirements", args))
    );

    // --- requirement_parties links ---
    server.registerTool(
      "list_requirement_parties",
      {
        title: "List requirement party links",
        description:
          "List the contacts/entities linked to requirements, most recently created first. " +
          "Optionally filter to one requirement.",
        inputSchema: { ...limitArg, requirement_id: z.string().optional() },
      },
      async ({ limit, requirement_id }) =>
        toolResult(
          await agentApiGet("requirement-parties", { limit: limit?.toString(), requirement_id })
        )
    );
    server.registerTool(
      "link_requirement_party",
      {
        title: "Link requirement party",
        description:
          "Link a contact and/or entity to a requirement — a single requirement can attach to " +
          "any combination of both at once (e.g. a decision-maker personally AND the company " +
          "itself; call this once per party to link). At least one of contact_id/entity_id is " +
          "required. Unlike the other link tools, this does not upsert — calling it again with " +
          "the same requirement_id+contact_id (or +entity_id) creates a second link row rather " +
          "than updating one, since there's nothing on the link itself to update.",
        inputSchema: {
          requirement_id: z.string().min(1),
          contact_id: z.string().optional(),
          entity_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("requirement-parties", args))
    );
    server.registerTool(
      "update_requirement",
      {
        title: "Update requirement",
        description:
          "Update one or more fields on an EXISTING requirement by id (uuid or REQ-####) — deal_type, " +
          "property_type, target_location, timeline, status (active/on_hold/fulfilled/dead), " +
          "priority, details, source (strings), and size_min, size_max, budget_min, budget_max " +
          "(numbers). Only the fields provided are changed; omitted fields are left as-is. Pass " +
          "a string field as an empty string to clear it. At least one field besides id is " +
          "required. Added 9/13/2026 to close the gap where an existing requirement (e.g. " +
          "REQ-0001, REQ-0002) had no supported way to be edited after creation — see " +
          "CRM_Requirements_and_Decisions_Log.md. Pass source_date / reconfirm_date as \"\" or " +
          "confidence as null to clear; target_markets: [] clears the markets. " +
          REQUIREMENT_SIGNAL_TEXT + " " + REQUIREMENT_CRITERIA_TEXT,
        inputSchema: {
          ...requirementSignalArgs,
          ...requirementCriteriaArgs,
          id: z.string().min(1),
          deal_type: z.string().optional(),
          property_type: z.string().optional(),
          size_min: z.number().optional(),
          size_max: z.number().optional(),
          budget_min: z.number().optional(),
          budget_max: z.number().optional(),
          target_location: z.string().optional(),
          timeline: z.string().optional(),
          status: z.enum(["active", "on_hold", "fulfilled", "dead"]).optional(),
          priority: z.string().optional(),
          details: z.string().optional(),
          source: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("requirements", args))
    );

    // --- investment sales (migration 044, 12/5/2026) ---
    server.registerTool(
      "bulk_create_requirements",
      {
        title: "Bulk create requirements (investor roster)",
        description:
          "Load up to 50 investor buyer requirements at once — one per investor or buyer group (Dan's 12/5/2026 " +
          "call: investor buyers live in Requirements). ALWAYS run dry_run: true first and show Dan the " +
          "results. Each row: first_name, last_name, email, phone, title (the person), group_name (the buyer " +
          "group / entity), plus any create_requirement field — sides defaults to [investor], asset_classes to " +
          "[retail], deal_type to 'Buy — investment'. A person is reused only on the same email or exact full " +
          "name, a group only on the exact name (the 12/1 PR #24 rule); after a real load check every " +
          "'matched' outcome. A party that already has an active/on-hold investor requirement is skipped " +
          "unless allow_duplicates. Set only criteria the buyer actually stated. " + REQUIREMENT_CRITERIA_TEXT,
        inputSchema: {
          rows: z
            .array(
              z
                .object({
                  row: z.union([z.number(), z.string()]).optional(),
                  first_name: z.string().optional(),
                  last_name: z.string().optional(),
                  email: z.string().optional(),
                  phone: z.string().optional(),
                  title: z.string().optional(),
                  group_name: z.string().optional(),
                  ...requirementSignalArgs,
                  ...requirementCriteriaArgs,
                  deal_type: z.string().optional(),
                  property_type: z.string().optional(),
                  budget_min: z.number().optional(),
                  budget_max: z.number().optional(),
                  size_min: z.number().optional(),
                  size_max: z.number().optional(),
                  target_location: z.string().optional(),
                  timeline: z.string().optional(),
                  status: z.enum(["active", "on_hold", "fulfilled", "dead"]).optional(),
                  priority: z.string().optional(),
                  details: z.string().optional(),
                  source: z.string().optional(),
                })
                .passthrough()
            )
            .min(1)
            .max(50),
          dry_run: z.boolean().optional(),
          allow_duplicates: z.boolean().optional(),
          source_system: z.string().optional(),
          source_batch_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("requirements/bulk", args))
    );
    server.registerTool(
      "list_investor_roster",
      {
        title: "List investor roster",
        description:
          "Every investor requirement (sides includes investor), active and on-hold by default, with its party " +
          "(group, person, email, phone), criteria, and send counts (sends, last_sent_on, responses). The same " +
          "rows as the Investment Sales page's roster export. include_closed adds fulfilled/dead.",
        inputSchema: { include_closed: z.boolean().optional() },
      },
      async ({ include_closed }) =>
        toolResult(await agentApiGet("requirements/bulk", { include_closed: include_closed ? "1" : undefined }))
    );
    server.registerTool(
      "log_match_send",
      {
        title: "Log a match send",
        description:
          "Record that an offering was sent to a requirement's party (migration 044). requirement_id (uuid or " +
          "REQ-####) plus property_id (uuid or PROP-####) — or offering_label for an offering not in the CRM " +
          "yet. contact_id = who received it. sent_by = who actually sent it: 'Dan', or a colleague such as " +
          "'Mark Seger (CBRE Capital Markets)' — record it truthfully, the relationship matters. sent_on " +
          "YYYY-MM-DD (default today, Central). channel: email, call, om_link, in_person, text, other. " +
          "response defaults to no_response (others: interested, requested_info, toured, offer, passed — with " +
          "pass_reason price, location, tenancy, size, timing, other). activity_id links the activity row " +
          "(uuid or LOG-####). The same requirement + offering + recipient again is a re-send (sent_on moves). " +
          "A no_response send to an active requirement gets ONE Waiting On task (category " +
          "match_send_followup) due 7 business days out; logging any other response completes it. Never " +
          "sends anything — it records what Dan or a colleague already sent. dry_run previews.",
        inputSchema: {
          requirement_id: z.string().min(1),
          property_id: z.string().optional(),
          offering_label: z.string().optional(),
          contact_id: z.string().optional(),
          sent_on: z.string().optional(),
          sent_by: z.string().optional(),
          channel: z.enum(["email", "call", "om_link", "in_person", "text", "other"]).optional(),
          response: z.enum(["no_response", "interested", "requested_info", "toured", "offer", "passed"]).optional(),
          response_on: z.string().optional(),
          response_note: z.string().optional(),
          pass_reason: z.enum(["price", "location", "tenancy", "size", "timing", "other"]).optional(),
          activity_id: z.string().optional(),
          dry_run: z.boolean().optional(),
          source_system: z.string().optional(),
          source_record_id: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("requirement-match-sends", args))
    );
    server.registerTool(
      "update_match_send",
      {
        title: "Update a match send (log the response)",
        description:
          "Log the buyer's answer on a send (id = uuid or SEND-####): response (no_response, interested, " +
          "requested_info, toured, offer, passed), response_on (default today), response_note, pass_reason " +
          "(price, location, tenancy, size, timing, other — when passed; use it to sharpen the requirement). " +
          "Also channel, sent_on, sent_by corrections. Any response other than no_response completes the " +
          "follow-up task.",
        inputSchema: {
          id: z.string().min(1),
          response: z.enum(["no_response", "interested", "requested_info", "toured", "offer", "passed"]).optional(),
          response_on: z.string().optional(),
          response_note: z.string().optional(),
          pass_reason: z.enum(["price", "location", "tenancy", "size", "timing", "other"]).nullable().optional(),
          channel: z.enum(["email", "call", "om_link", "in_person", "text", "other"]).optional(),
          sent_on: z.string().optional(),
          sent_by: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("requirement-match-sends", args))
    );
    server.registerTool(
      "list_match_sends",
      {
        title: "List match sends",
        description:
          "Offerings sent to requirement parties and their responses, newest first. Filter by requirement_id, " +
          "property_id, contact_id (uuids or display codes) or response.",
        inputSchema: {
          ...limitArg,
          requirement_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          response: z.enum(["no_response", "interested", "requested_info", "toured", "offer", "passed"]).optional(),
        },
      },
      async ({ limit, ...rest }) => toolResult(await agentApiGet("requirement-match-sends", { limit: limit?.toString(), ...rest }))
    );
    server.registerTool(
      "set_sale_watch",
      {
        title: "Set seller watch on a property",
        description:
          "Flag a property as a likely seller (migration 044; Dan's 12/5/2026 call — sellers are a watch flag " +
          "on the property, not a project). property_id = uuid or PROP-####. sale_watch: a (likely seller " +
          "within 12 months), b (worth a call), c (watching), or null to clear. sale_watch_reason: why " +
          "(holding period, loan maturity, estate, vacancy, what the owner said). sale_watch_review_on " +
          "YYYY-MM-DD: the CRM keeps ONE open review task (category sale_watch) due that day while the " +
          "property isn't in an active CS project — don't create it yourself. retail_subtype can be set here " +
          "too (anchored_center, unanchored_strip, single_tenant_nnn, pad, freestanding, mixed_use_retail). " +
          "What the owner actually says belongs in create_owner_signal, not the reason. Refused for an owner " +
          "marked do-not-solicit (a colleague's client). Only fields given are changed.",
        inputSchema: {
          property_id: z.string().min(1),
          sale_watch: z.enum(["a", "b", "c"]).nullable().optional(),
          sale_watch_reason: z.string().nullable().optional(),
          sale_watch_since: z.string().nullable().optional(),
          sale_watch_review_on: z.string().nullable().optional(),
          retail_subtype: z
            .enum(["anchored_center", "unanchored_strip", "single_tenant_nnn", "pad", "freestanding", "mixed_use_retail"])
            .nullable()
            .optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("sale-watch", args))
    );
    server.registerTool(
      "list_sale_watch",
      {
        title: "List seller watch",
        description:
          "Watch-list properties (likely sellers), tier A first, then by review date — each with its current " +
          "owner and latest owner signal. Filter by tier (a, b, c). Owner signals are confidential: never in " +
          "anything client-facing.",
        inputSchema: { ...limitArg, tier: z.enum(["a", "b", "c"]).optional() },
      },
      async ({ limit, tier }) => toolResult(await agentApiGet("sale-watch", { limit: limit?.toString(), tier }))
    );
    server.registerTool(
      "start_cs_pursuit",
      {
        title: "Start a CS pursuit from a watched property",
        description:
          "When there's a real seller conversation on a watch-list property, create its CS project at Pursuit " +
          "(10%): client = the current owner, the property linked, the watch review task closed. project_code " +
          "defaults to 'CS-<address>'. Refused if the owner is a colleague's client or the property is already " +
          "in an active CS project. Run dry_run: true first and confirm with Dan — it adds a deal to /pipeline.",
        inputSchema: {
          property_id: z.string().min(1),
          project_code: z.string().optional(),
          note: z.string().optional(),
          dry_run: z.boolean().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("sale-watch/pursuit", args))
    );

    // --- retail tenant directory (migration 026, 10/13/2026) ---
    server.registerTool(
      "list_retail_categories",
      {
        title: "List retail categories",
        description:
          "List the Retail Tenant Directory's category pick list — code and label, in display " +
          "order (restaurants first, then grocery/convenience, soft goods, services, " +
          "entertainment, other). retail_brands.category must be one of these codes. Call this " +
          "before create_retail_brand / update_retail_brand when unsure which code fits, and " +
          "before filtering find_retail_brands by category. The list is data, not a schema " +
          "constraint, so it can grow; do not assume it from memory.",
        inputSchema: { include_inactive: z.boolean().optional() },
      },
      async ({ include_inactive }) =>
        toolResult(
          await agentApiGet("retail-categories", {
            include_inactive: include_inactive ? "true" : undefined,
          })
        )
    );
    server.registerTool(
      "find_retail_brands",
      {
        title: "Find retail brands (Tenant Directory)",
        description:
          "Search the Retail Tenant Directory — retail/restaurant/service brands with their " +
          "space requirements, one row per brand with derived counts (current_contacts, " +
          "metro_locations from the brand's tenancies, active_requirements, next_reconfirm). " +
          "USE THIS TO BUILD PROSPECT LISTS for a vacancy or a listing: e.g. for a 2,400 SF end " +
          "cap in Lincoln, call with fits_sf: 2400, market: \"lincoln\" and, if the space suits " +
          "a use, a category such as restaurant_fast_casual. Filters (all optional, ANDed): q — " +
          "brand name or trade name contains; category — a code from list_retail_categories; " +
          "market — exactly one of " + MARKETS_TEXT + " (matches brands whose target_markets " +
          "include it); expansion_status — one of " + EXPANSION_TEXT + "; fits_sf — keeps brands " +
          "whose size_min_sf <= fits_sf <= size_max_sf, treating a missing bound as open, so a " +
          "brand with no size on file is INCLUDED (unknown, not excluded) — check size_min_sf / " +
          "size_max_sf before presenting it as a fit; needs_verification — true for only " +
          "unverified profiles, false for only verified. Sorted by name. Returns brands, count " +
          "(total matches), limit, offset, has_more — page with offset when has_more is true " +
          "rather than concluding a brand is absent. Default 25 rows, max 100. Most seeded " +
          "profiles are needs_verification: true (loaded from RealNex retail groups 10/13/2026); " +
          "say so when presenting them. To find a brand's entity record use entity_id with " +
          "find_entity / list_contact_entities / list_requirements.",
        inputSchema: {
          q: z.string().optional(),
          category: z.string().optional(),
          market: z.enum(TARGET_MARKET_VALUES).optional(),
          expansion_status: z.enum(EXPANSION_STATUS_VALUES).optional(),
          fits_sf: z.number().optional(),
          needs_verification: z.boolean().optional(),
          limit: z.number().int().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
        },
      },
      async ({ q, category, market, expansion_status, fits_sf, needs_verification, limit, offset }) =>
        toolResult(
          await agentApiGet("retail-brands", {
            q,
            category,
            market,
            expansion_status,
            fits_sf: fits_sf?.toString(),
            needs_verification: needs_verification === undefined ? undefined : String(needs_verification),
            limit: limit?.toString(),
            offset: offset?.toString(),
          })
        )
    );
    server.registerTool(
      "create_retail_brand",
      {
        title: "Create retail brand profile",
        description:
          "Add an EXISTING entity to the Retail Tenant Directory by giving it a brand profile. A " +
          "brand is an ordinary entity plus exactly one profile: find_entity first, and " +
          "create_entity (with the brand's legal name, trade_name for the d/b/a, website) only if " +
          "it is not on file. entity_id is required. Refused with 409 if the entity already has " +
          "a profile — the response carries existing_brand_id; use update_retail_brand instead. " +
          "A new profile is needs_verification: true unless set otherwise. " +
          RETAIL_BRAND_FIELDS_TEXT +
          " Expansion plans with a size, market and timing are requirements, not profile " +
          "fields: create_requirement, then link_requirement_party with this entity_id. People " +
          "attach with link_contact_entity (role e.g. Real Estate Director, Franchisee, Tenant " +
          "Rep Broker). Optional provenance: source_system, source_record_id, source_batch_id.",
        inputSchema: {
          ...provenanceArgs,
          entity_id: z.string().min(1),
          ...retailBrandArgs,
        },
      },
      async (args) => toolResult(await agentApiPost("retail-brands", args))
    );
    server.registerTool(
      "update_retail_brand",
      {
        title: "Update retail brand profile",
        description:
          "Update an EXISTING brand profile, identified by id (the profile id from " +
          "find_retail_brands' brand_id or create_retail_brand) OR entity_id. Only the fields " +
          "provided are changed; omitted fields are left as-is. Clear a field with null (or an " +
          "empty string); an array field with []; expansion_status cleared becomes unknown. " +
          "facility_types and target_markets REPLACE the whole list — send the full list you " +
          "want, not just the addition. At least one field besides id/entity_id is required. " +
          RETAIL_BRAND_FIELDS_TEXT +
          " To record that Dan confirmed the profile, use mark_retail_brand_verified, which " +
          "stamps today's date.",
        inputSchema: {
          id: z.string().optional(),
          entity_id: z.string().optional(),
          ...retailBrandArgs,
        },
      },
      async (args) => toolResult(await agentApiPatch("retail-brands", args))
    );
    server.registerTool(
      "mark_retail_brand_verified",
      {
        title: "Mark retail brand verified",
        description:
          "Record that a brand profile has been confirmed — by Dan, or from the brand's own " +
          "current published requirements — identified by id (profile id) or entity_id. Sets " +
          "needs_verification to false and last_verified_on to today (Central time, set by the " +
          "server). note, if given, replaces verification_note — say what was confirmed and how " +
          "(\"Sizes and markets confirmed with RE director by phone\"). Only call this when the " +
          "profile was actually checked; loading or editing data is not verification.",
        inputSchema: {
          id: z.string().optional(),
          entity_id: z.string().optional(),
          note: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("retail-brands/verify", args))
    );

    // --- spaces ---
    server.registerTool(
      "list_spaces",
      {
        title: "List spaces",
        description:
          "List spaces — a leasable unit within a property (or the whole property, for a " +
          "single-tenant building). Part of the Space/Lease data model (migration 011, Phase 1, " +
          "9/8/2026) — NOT the legacy parent_property_id child-property pattern used by " +
          "PROP-0002/0003 and PROP-0006/0007, which stays untouched. Most recently created first. " +
          "Optionally filter by property_id or space_status (occupied/vacant/owner_occupied).",
        inputSchema: {
          ...limitArg,
          property_id: z.string().optional(),
          space_status: z.string().optional(),
        },
      },
      async ({ limit, property_id, space_status }) =>
        toolResult(
          await agentApiGet("spaces", { limit: limit?.toString(), property_id, space_status })
        )
    );
    server.registerTool(
      "create_space",
      {
        title: "Create space",
        description:
          "Create a space (a suite/unit within a property). property_id is required — the " +
          "property this space belongs to. space_status: occupied, vacant, or owner_occupied — " +
          "omit to default to vacant. Vacant suites should be tracked, not just occupied ones.",
        inputSchema: {
          ...provenanceArgs,
          property_id: z.string().min(1),
          suite_number: z.string().optional(),
          building_sf: z.number().optional(),
          space_status: z.enum(["occupied", "vacant", "owner_occupied"]).optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("spaces", args))
    );
    server.registerTool(
      "update_space",
      {
        title: "Update space",
        description:
          "Update one or more fields on an EXISTING space by id — property_id, suite_number, " +
          "building_sf, space_status, notes. Only the fields provided are changed; omitted fields " +
          "are left as-is. Pass a string field as an empty string to clear it. At least one field " +
          "besides id is required.",
        inputSchema: {
          id: z.string().min(1),
          property_id: z.string().optional(),
          suite_number: z.string().optional(),
          building_sf: z.number().optional(),
          space_status: z.enum(["occupied", "vacant", "owner_occupied"]).optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("spaces", args))
    );

    // --- leases ---
    server.registerTool(
      "list_leases",
      {
        title: "List leases",
        description:
          "List leases — the join record carrying the tenant/landlord relationship plus every " +
          "economic term for one lease term. Part of the Space/Lease data model (migration 011, " +
          "Phase 1, 9/8/2026). A lease with master_lease_id null IS a Master Lease (landlord_" +
          "entity_id = Master Landlord); one with master_lease_id set is a Sublease (landlord_" +
          "entity_id = Sub Landlord, i.e. the master tenant one level down). Most recently created " +
          "first. Optionally filter by space_id, tenant_entity_id, landlord_entity_id, " +
          "master_lease_id, or is_current.",
        inputSchema: {
          ...limitArg,
          space_id: z.string().optional(),
          tenant_entity_id: z.string().optional(),
          landlord_entity_id: z.string().optional(),
          master_lease_id: z.string().optional(),
          is_current: z.boolean().optional(),
        },
      },
      async ({ limit, space_id, tenant_entity_id, landlord_entity_id, master_lease_id, is_current }) =>
        toolResult(
          await agentApiGet("leases", {
            limit: limit?.toString(),
            space_id,
            tenant_entity_id,
            landlord_entity_id,
            master_lease_id,
            is_current: is_current === undefined ? undefined : String(is_current),
          })
        )
    );
    server.registerTool(
      "create_lease",
      {
        title: "Create lease",
        description:
          "Create a lease. space_id is required. At least one of tenant_entity_id/" +
          "tenant_contact_id is required. To record a Sublease, set master_lease_id to the Master " +
          "Lease's id and landlord_entity_id to the Sub Landlord (the master tenant) — omit " +
          "master_lease_id for a Master Lease, whose landlord_entity_id is normally the property's " +
          "fee owner. is_current/comp_eligible default to true if not set. A renewal at new terms " +
          "should be a NEW row (not an update to the old one) — set the old row's is_current to " +
          "false via update_lease once the new one is created, so lease history is never " +
          "overwritten. base_rent_annual/base_rent_monthly/rent_psf/cam_payment_annual/cam_psf/ " +
          "ti_allowance are all optional numeric terms; cam_payment_annual is the tenant's billed " +
          "CAM/CAMIT reimbursement.",
        inputSchema: {
          ...provenanceArgs,
          space_id: z.string().min(1),
          tenant_entity_id: z.string().optional(),
          tenant_contact_id: z.string().optional(),
          landlord_entity_id: z.string().optional(),
          landlord_contact_id: z.string().optional(),
          master_lease_id: z.string().optional(),
          lease_start_date: z.string().optional(),
          lease_end_date: z.string().optional(),
          base_rent_annual: z.number().optional(),
          base_rent_monthly: z.number().optional(),
          rent_psf: z.number().optional(),
          cam_payment_annual: z.number().optional(),
          cam_psf: z.number().optional(),
          ti_allowance: z.number().optional(),
          is_current: z.boolean().optional(),
          as_of_date: z.string().optional(),
          comp_eligible: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("leases", args))
    );
    server.registerTool(
      "update_lease",
      {
        title: "Update lease",
        description:
          "Update one or more fields on an EXISTING lease by id — space_id, tenant_entity_id, " +
          "tenant_contact_id, landlord_entity_id, landlord_contact_id, master_lease_id, " +
          "lease_start_date, lease_end_date, as_of_date, base_rent_annual, base_rent_monthly, " +
          "rent_psf, cam_payment_annual, cam_psf, ti_allowance, is_current, comp_eligible, notes. " +
          "Only the fields provided are changed; omitted fields are left as-is. Pass a string/FK/" +
          "date field as an empty string to clear it. At least one field besides id is required. " +
          "Common use: setting is_current to false on a superseded lease once its renewal is " +
          "entered as a new row via create_lease, or correcting a term flagged as uncertain at " +
          "load time (e.g. a rent-roll date that didn't match its own renewal note).",
        inputSchema: {
          id: z.string().min(1),
          space_id: z.string().optional(),
          tenant_entity_id: z.string().optional(),
          tenant_contact_id: z.string().optional(),
          landlord_entity_id: z.string().optional(),
          landlord_contact_id: z.string().optional(),
          master_lease_id: z.string().optional(),
          lease_start_date: z.string().optional(),
          lease_end_date: z.string().optional(),
          as_of_date: z.string().optional(),
          base_rent_annual: z.number().optional(),
          base_rent_monthly: z.number().optional(),
          rent_psf: z.number().optional(),
          cam_payment_annual: z.number().optional(),
          cam_psf: z.number().optional(),
          ti_allowance: z.number().optional(),
          is_current: z.boolean().optional(),
          comp_eligible: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("leases", args))
    );

    // --- lease_events (Phase 2, migration 012) ---
    server.registerTool(
      "list_lease_events",
      {
        title: "List lease events",
        description:
          "List lease events — dated things tied to one specific lease: option/renewal " +
          "deadlines, scheduled rent bumps, rent commencement, TI disbursement, CAM " +
          "reconciliation, etc. Part of the Space/Lease data model, Phase 2 (migration 012). " +
          "Most recently created first. Optionally filter by lease_id, event_type, or " +
          "is_completed.",
        inputSchema: {
          ...limitArg,
          lease_id: z.string().optional(),
          event_type: z.string().optional(),
          is_completed: z.boolean().optional(),
        },
      },
      async ({ limit, lease_id, event_type, is_completed }) =>
        toolResult(
          await agentApiGet("lease-events", {
            limit: limit?.toString(),
            lease_id,
            event_type,
            is_completed: is_completed === undefined ? undefined : String(is_completed),
          })
        )
    );
    server.registerTool(
      "create_lease_event",
      {
        title: "Create lease event",
        description:
          "Create a lease event. lease_id and event_type are required. event_type is free " +
          "text — suggested vocabulary: Lease Expiration, Option Notice Deadline, Option " +
          "Exercise Deadline, Renewal Rent Step, Scheduled Rent Bump, Rent Commencement, " +
          "TI Disbursement, CAM Reconciliation, Other. event_date is optional — leave it unset " +
          "when the exact date isn't known yet (e.g. a renewal still being negotiated) and put " +
          "what's known in notes instead. amount is an optional dollar figure relevant to the " +
          "event (a rent-bump increase, a TI disbursement amount, etc.). is_completed defaults " +
          "to false.",
        inputSchema: {
          ...provenanceArgs,
          lease_id: z.string().min(1),
          event_type: z.string().min(1),
          event_date: z.string().optional(),
          amount: z.number().optional(),
          is_completed: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("lease-events", args))
    );
    server.registerTool(
      "update_lease_event",
      {
        title: "Update lease event",
        description:
          "Update one or more fields on an EXISTING lease event by id — lease_id, event_type, " +
          "event_date, amount, is_completed, notes. Only the fields provided are changed; " +
          "omitted fields are left as-is. Pass a string/date field as an empty string to clear " +
          "it. At least one field besides id is required. Common use: setting is_completed to " +
          "true once a TI disbursement goes out or an option notice is actually sent, or " +
          "correcting event_date/amount as a deal firms up.",
        inputSchema: {
          id: z.string().min(1),
          lease_id: z.string().optional(),
          event_type: z.string().optional(),
          event_date: z.string().optional(),
          amount: z.number().optional(),
          is_completed: z.boolean().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("lease-events", args))
    );

    // --- project deadlines + warnings (migration 022, 9/29/2026) ---
    server.registerTool(
      "list_deadlines",
      {
        title: "List project deadlines",
        description:
          "List project deadlines — the contract dates Dan's own agreements run on (listing " +
          "expiration, post-term tail, Existing Prospect List, PA effective, deposits, DD, " +
          "objections, closing, LOI, delivery, rent commencement, option notice). Sorted by " +
          "date, undated last. Filter by project_id, deadline_type, open (not completed), and " +
          "a from/to date range (YYYY-MM-DD). include_types: true also returns the deadline_types " +
          "vocabulary with each type's warning lead times — call it before create_deadline if " +
          "unsure of a code.",
        inputSchema: {
          ...limitArg,
          project_id: z.string().optional(),
          deadline_type: z.string().optional(),
          open: z.boolean().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          include_types: z.boolean().optional(),
        },
      },
      async ({ limit, project_id, deadline_type, open, from, to, include_types }) =>
        toolResult(
          await agentApiGet("deadlines", {
            limit: limit?.toString(),
            project_id,
            deadline_type,
            open: open === undefined ? undefined : String(open),
            from,
            to,
            include_types: include_types ? "true" : undefined,
          })
        )
    );
    server.registerTool(
      "create_deadline",
      {
        title: "Create project deadline",
        description:
          "Add a contract deadline to a project. project_id and deadline_type are required. " +
          "deadline_type is a CLOSED list (codes): la_executed, la_expiration, la_tail_end, prospect_list_due, " +
          "la_extension_due, pa_effective, deposit_due, dd_expiration, title_objection, " +
          "survey_objection, dd_status_report, financing_contingency, closing, outside_closing, " +
          "loi_expiration, security_deposit_due, first_rent_due, delivery, rent_commencement, " +
          "option_notice, other. " +
          "la_executed = the date the ORIGINAL listing agreement was signed: no warnings, load it " +
          "is_completed: true, never move it for an extension (extensions move la_expiration). " +
          "DERIVED DATES ARE AUTOMATIC — do not create them by hand: an la_expiration creates " +
          "la_tail_end (+120 days) and prospect_list_due (+15 business days); a pa_effective " +
          "creates deposit_due. For pa_effective, ASK DAN how many days the purchase agreement " +
          "gives for the deposit and pass it as deposit_offset_days (no default — if he doesn't " +
          "know, omit it and the deposit row is created undated). If a derived date in the " +
          "agreement differs from the rule, correct it with update_deadline. " +
          "deadline_date may be omitted when the date isn't known (e.g. an unreadable " +
          "extension) — say what's missing in notes and create a task to get it. Record where " +
          "the date came from in source_document (file name and section). Load a deadline that " +
          "has already passed and been handled with is_completed: true, or it will warn as " +
          "overdue. Warnings reach the Dashboard as tasks on their lead dates (daily cron).",
        inputSchema: {
          ...provenanceArgs,
          project_id: z.string().min(1),
          deadline_type: z.string().min(1),
          deadline_date: z.string().optional(),
          amount: z.number().optional(),
          deposit_offset_days: z.number().int().min(0).optional(),
          is_completed: z.boolean().optional(),
          source_document: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("deadlines", args))
    );
    server.registerTool(
      "update_deadline",
      {
        title: "Update project deadline",
        description:
          "Change a project deadline by id. Only the fields provided change; an empty string " +
          "clears notes/source_document/deadline_date. is_completed: true marks it handled and " +
          "closes its open warning task on the Dashboard. Setting deadline_date on a DERIVED " +
          "row (tail, prospect list, deposit) pins it, so later moves of its anchor no longer " +
          "rewrite it; setting offset_days on a derived row re-dates it from its anchor (use " +
          "this to date a deposit once Dan gives the days). Moving an anchor's date (e.g. an " +
          "la_expiration after an extension is signed) moves its derived dates automatically.",
        inputSchema: {
          id: z.string().min(1),
          deadline_type: z.string().optional(),
          deadline_date: z.string().optional(),
          amount: z.number().optional(),
          offset_days: z.number().int().min(0).optional(),
          is_completed: z.boolean().optional(),
          source_document: z.string().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("deadlines", args))
    );
    server.registerTool(
      "run_deadline_warnings",
      {
        title: "Run deadline warnings now",
        description:
          "Run the warning generator immediately instead of waiting for the daily 5 a.m. " +
          "Central run — e.g. right after loading deadlines. Issues a Your Move task for each " +
          "project deadline, and each lease date on a CLIENT lease (derived: tenant is a client " +
          "on an active or closed-won project, or landlord/building is on one of Dan's " +
          "listings), whose warning date has arrived. Idempotent: a second run the same day " +
          "issues 0. Returns { issued }.",
        inputSchema: {},
      },
      async () => toolResult(await agentApiPost("deadline-warnings", {}))
    );

    // --- property_expenses (Phase 2, migration 012) ---
    server.registerTool(
      "list_property_expenses",
      {
        title: "List property expenses",
        description:
          "List property expenses — CAM/tax/insurance category breakout and multi-year " +
          "expense history for a property. Part of the Space/Lease data model, Phase 2 " +
          "(migration 012). Most recently created first. Optionally filter by property_id, " +
          "year, or category.",
        inputSchema: {
          ...limitArg,
          property_id: z.string().optional(),
          year: z.number().int().optional(),
          category: z.string().optional(),
        },
      },
      async ({ limit, property_id, year, category }) =>
        toolResult(
          await agentApiGet("property-expenses", {
            limit: limit?.toString(),
            property_id,
            year: year?.toString(),
            category,
          })
        )
    );
    server.registerTool(
      "create_property_expense",
      {
        title: "Create property expense",
        description:
          "Create a property expense record. property_id, year, category, and amount are all " +
          "required. category is free text (CAM, Property Tax, Insurance, etc.) — no fixed " +
          "list. More than one row can exist for the same property/year/category (e.g. a " +
          "correction or a supplemental invoice) — there's no uniqueness constraint.",
        inputSchema: {
          property_id: z.string().min(1),
          year: z.number().int(),
          category: z.string().min(1),
          amount: z.number(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("property-expenses", args))
    );
    server.registerTool(
      "update_property_expense",
      {
        title: "Update property expense",
        description:
          "Update one or more fields on an EXISTING property expense by id — property_id, " +
          "year, category, amount, notes. Only the fields provided are changed; omitted fields " +
          "are left as-is. Pass a string field as an empty string to clear it. At least one " +
          "field besides id is required.",
        inputSchema: {
          id: z.string().min(1),
          property_id: z.string().optional(),
          year: z.number().int().optional(),
          category: z.string().optional(),
          amount: z.number().optional(),
          notes: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("property-expenses", args))
    );

    // -----------------------------------------------------------------------
    // Nebraska liquor licenses (10/26/2026, migration 032, connector 1.18.0).
    // A reference dataset refreshed from NLCC roster pulls — NOT contacts or
    // entities. Promote a licensee only when Dan works it: find_entity /
    // create_entity (or find_contact / create_contact for the manager), then
    // link_liquor_license. Thin pass-throughs to /api/agent/liquor-licenses*.
    // -----------------------------------------------------------------------
    server.registerTool(
      "find_liquor_licenses",
      {
        title: "Find Nebraska liquor licenses",
        description:
          "Search the Nebraska Liquor Control Commission roster (Nebraska retail + misc licenses; " +
          "out-of-state shippers are not loaded). USE IT FOR PROSPECT LISTS: restaurants and bars " +
          "(sale_types on_premise + both), c-stores / grocery / liquor stores (off_premise), " +
          "breweries / wineries / distilleries (maker) in a city or county, multi-unit operators " +
          "(min_operator: 3 = the licensee holds 3+ active licenses statewide), new licenses " +
          "since a roster date (openings), dropped licenses (closures — likely vacancies). Each " +
          "row carries trade name, premises address, licensee company, manager, phone, email, " +
          "class, operator_licenses, and any links: brand_entity_id (Tenant Directory brand), " +
          "licensee_entity_id (the operating company in the CRM), property_id (a CRM property " +
          "at the premises). link sources: 'auto' = exact name/address match, 'dan' = set by " +
          "Dan. q matches trade name, licensee, manager, email, license number, street or city. " +
          "entity_id returns licenses whose brand OR licensee company is that entity. Give " +
          "license_number alone to get one license with its change history. The roster is a " +
          "point-in-time NLCC pull — say its date (get_liquor_license_status) when presenting " +
          "contacts, and that data is unverified public record. Default 50 rows, max 1000; " +
          "page with offset when has_more is true.",
        inputSchema: {
          license_number: z.string().optional(),
          q: z.string().optional(),
          city: z.string().optional(),
          county: z.string().optional(),
          sale_types: z.array(z.enum(["on_premise", "both", "off_premise", "maker", "wholesale", "other"])).optional(),
          status: z.enum(["active", "dropped", "all"]).optional(),
          min_operator: z.number().int().min(1).optional(),
          new_since: z.string().optional(),
          dropped_since: z.string().optional(),
          entity_id: z.string().optional(),
          property_id: z.string().optional(),
          brand: z.enum(["any", "linked", "unlinked"]).optional(),
          sort: z.enum(["name", "operator", "newest", "city"]).optional(),
          limit: z.number().int().min(1).max(1000).optional(),
          offset: z.number().int().min(0).optional(),
        },
      },
      async ({ sale_types, min_operator, limit, offset, ...rest }) =>
        toolResult(
          await agentApiGet("liquor-licenses", {
            ...rest,
            sale_types: sale_types?.join(","),
            min_operator: min_operator?.toString(),
            limit: limit?.toString(),
            offset: offset?.toString(),
          })
        )
    );
    server.registerTool(
      "list_liquor_operators",
      {
        title: "List multi-unit liquor license operators",
        description:
          "Group the active Nebraska liquor licenses by operator (the licensee company, or the " +
          "licensee name when it isn't linked to a CRM entity): license_count statewide, " +
          "in_area_count inside the county / city / sale_types filter, cities, trade names, " +
          "linked brands, a sample email / phone and the corporate address. Sorted by licenses " +
          "in the area. This is the multi-unit restaurant / bar / c-store operator prospect list: " +
          "e.g. min_licenses 3, county \"Douglas\", sale_types [on_premise, both]. Default " +
          "min_licenses 2, 100 rows, max 1000.",
        inputSchema: {
          min_licenses: z.number().int().min(1).optional(),
          county: z.string().optional(),
          city: z.string().optional(),
          sale_types: z.array(z.enum(["on_premise", "both", "off_premise", "maker", "wholesale", "other"])).optional(),
          q: z.string().optional(),
          limit: z.number().int().min(1).max(1000).optional(),
          offset: z.number().int().min(0).optional(),
        },
      },
      async ({ min_licenses, sale_types, limit, offset, ...rest }) =>
        toolResult(
          await agentApiGet("liquor-licenses/operators", {
            ...rest,
            min_licenses: min_licenses?.toString(),
            sale_types: sale_types?.join(","),
            limit: limit?.toString(),
            offset: offset?.toString(),
          })
        )
    );
    server.registerTool(
      "list_liquor_license_changes",
      {
        title: "List liquor license changes between roster pulls",
        description:
          "What successive NLCC roster pulls say changed — the prospecting signal. types: new " +
          "(a license that wasn't on the previous roster: an opening or new operator), dropped " +
          "(on the previous roster, gone now: a closure or non-renewal — likely a vacancy), " +
          "returned, licensee (new licensee at the same license: a sale?), trade_name, manager, " +
          "class, address. The first roster ever loaded is the baseline and records no 'new'. " +
          "since = roster date (YYYY-MM-DD). Filter by county, city, sale_types. Newest first.",
        inputSchema: {
          since: z.string().optional(),
          types: z.array(z.enum(["new", "dropped", "returned", "licensee", "trade_name", "manager", "class", "address"])).optional(),
          county: z.string().optional(),
          city: z.string().optional(),
          sale_types: z.array(z.enum(["on_premise", "both", "off_premise", "maker", "wholesale", "other"])).optional(),
          limit: z.number().int().min(1).max(1000).optional(),
          offset: z.number().int().min(0).optional(),
        },
      },
      async ({ types, sale_types, limit, offset, ...rest }) =>
        toolResult(
          await agentApiGet("liquor-licenses/changes", {
            ...rest,
            types: types?.join(","),
            sale_types: sale_types?.join(","),
            limit: limit?.toString(),
            offset: offset?.toString(),
          })
        )
    );
    server.registerTool(
      "get_liquor_license_status",
      {
        title: "Liquor license roster status",
        description:
          "The roster's date and counts: latest_snapshot_date (the NLCC roster date the data is " +
          "as of — quote it), active / dropped on file, how many are linked to a brand, a " +
          "licensee company and a property, every roster pull with its new / dropped / changed " +
          "counts, the counties on file and the class codes with their sale types. New pulls are " +
          "loaded by Dan on the CRM's Liquor Licenses → Import roster page.",
        inputSchema: {},
      },
      async () => toolResult(await agentApiGet("liquor-licenses/meta", {}))
    );
    server.registerTool(
      "link_liquor_license",
      {
        title: "Link a liquor license to CRM records",
        description:
          "Set or clear one license's links by license_number: brand_entity_id (must be a Tenant " +
          "Directory brand — 409 otherwise), licensee_entity_id (the operating company / " +
          "franchisee — any entity), property_id (the CRM property at the premises), contact_id " +
          "(the manager, once promoted), notes (Dan's; never shown in the RTD). clear: list of " +
          "brand, licensee, property, contact — a cleared link goes back to automatic matching. " +
          "A link set here is Dan's and survives every later roster import. TO PROMOTE A " +
          "LICENSEE when Dan works it: find_entity on the licensee name; create_entity only if " +
          "not on file (its duplicate gate applies); the same for the manager with find_contact / " +
          "create_contact; then this tool. Never bulk-promote the roster into entities or contacts.",
        inputSchema: {
          license_number: z.string().min(1),
          brand_entity_id: z.string().optional(),
          licensee_entity_id: z.string().optional(),
          property_id: z.string().optional(),
          contact_id: z.string().optional(),
          notes: z.string().optional(),
          clear: z.array(z.enum(["brand", "licensee", "property", "contact"])).optional(),
        },
      },
      async (args) => toolResult(await agentApiPatch("liquor-licenses", args))
    );
    server.registerTool(
      "list_liquor_brand_matches",
      {
        title: "List liquor license brand near matches",
        description:
          "Near matches between license trade names and Tenant Directory brands, for Dan to " +
          "review (Dan, 10/26/2026: exact matches link automatically, near matches go to him as an " +
          "Excel sheet). One row per (brand_key, candidate brand), up to 3 candidates per key, " +
          "keys with the most licenses first. brand_key is the trade name without store numbers " +
          "and LLC/Inc. Build the Excel from this (brand_key, sample trade name, licenses, " +
          "cities, candidate, score, a Decision column) and apply Dan's answers with " +
          "decide_liquor_brand_match. Only keys with no link and no decision are listed.",
        inputSchema: {
          min_score: z.number().min(0.3).max(1).optional(),
          limit: z.number().int().min(1).max(5000).optional(),
        },
      },
      async ({ min_score, limit }) =>
        toolResult(
          await agentApiGet("liquor-licenses/brand-matches", {
            min_score: min_score?.toString(),
            limit: limit?.toString(),
          })
        )
    );
    server.registerTool(
      "decide_liquor_brand_match",
      {
        title: "Decide a liquor license brand match",
        description:
          "Record Dan's decision for one brand_key (from list_liquor_brand_matches): decision " +
          "'link' with entity_id (a Tenant Directory brand) links every license with that key, " +
          "now and in every later roster pull; 'not_a_match' stops suggesting it; 'clear' forgets " +
          "the decision and returns the key to automatic exact matching. Only Dan's own " +
          "decisions — never decide a match he hasn't confirmed.",
        inputSchema: {
          brand_key: z.string().min(1),
          decision: z.enum(["link", "not_a_match", "clear"]),
          entity_id: z.string().optional(),
          note: z.string().optional(),
        },
      },
      async (args) => toolResult(await agentApiPost("liquor-licenses/brand-matches", args))
    );
  },
  {
    // version bumped 9/3/2026 (was a static "1.0.0" since this connector was
    // first built on 8/27/2026, never changed across 6 tool-discovery-lag
    // recurrences — see CRM_Requirements_and_Decisions_Log.md). Some MCP
    // client implementations key tool-list caching off the (name, version)
    // pair and won't re-fetch a fresh tool list if the version looks
    // unchanged. BUMP THIS any time a tool is added, removed, or has its
    // input schema changed — treat it as a real cache-busting key, not a
    // cosmetic version number.
    serverInfo: { name: "dan-fishburn-crm", version: "1.32.0" },
    verboseLogs: true,
  }
);

// Next.js route-segment config: cap this route's execution time on Vercel.
// (mcp-handler v2's createMcpHandler no longer takes basePath/maxDuration —
// those are handled by Next.js itself and by where this file lives.)
export const maxDuration = 60;

// Force this route to be fully dynamic (no caching at the Next.js/Vercel
// layer) — added 9/3/2026 as a defensive measure alongside the version
// bump above, in case any HTTP-level caching was contributing to the
// tool-discovery-lag bug tracked in CRM_Requirements_and_Decisions_Log.md.
// Cheap and safe either way: this route's responses (tool lists, tool call
// results) should never be cached.
export const dynamic = "force-dynamic";

// Static-secret verification for Claude's "Static API Key" custom-connector
// auth mode: Dan enters MCP_API_TOKEN's value once when adding the
// connector in Claude's settings, and Claude attaches it as a bearer token
// on every request from then on, in any future session. Deliberately a
// separate secret from AGENT_API_TOKEN (see lib/agentApiClient.ts) so this
// connector can be rotated or revoked on its own.
const verifyToken = async (
  _req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> => {
  const expected = process.env.MCP_API_TOKEN;
  if (!expected || !bearerToken || bearerToken !== expected) return undefined;
  return {
    token: bearerToken,
    clientId: "dan-fishburn-crm-mcp",
    scopes: ["crm:read", "crm:write"],
  };
};

const authHandler = withMcpAuth(handler, verifyToken, { required: true });

export { authHandler as GET, authHandler as POST };
