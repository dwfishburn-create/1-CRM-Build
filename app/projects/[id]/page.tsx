import Link from "next/link";
import { notFound } from "next/navigation";
import { supabase } from "@/lib/supabase";
import {
  addCandidateProperty,
  removeCandidateProperty,
  updateCandidateStatus,
  addProjectContact,
  addProjectCollaboratorEntity,
  removeProjectContact,
  addReferenceLink,
  removeReferenceLink,
} from "./actions";
import { setProjectClient } from "./deadline-actions";
import DeadlinesSection from "./DeadlinesSection";
import PipelineSection from "./PipelineSection";
import ArchiveSection from "./ArchiveSection";
import { setRtdSharedAction } from "./rtd-share-actions";
import { LogActivityForm } from "@/app/_components/LogActivityForm";
import {
  ActivityFeed,
  ACTIVITY_SELECT,
  Section,
  TASK_SELECT,
  TaskList,
  type ActivityLite,
  type TaskLite,
} from "@/app/_components/RecordParts";
import { contactOptions } from "@/lib/contactOptions";
import { isBuyerProspect } from "@/lib/prospectChecklist";

export const dynamic = "force-dynamic";

type Project = {
  id: string;
  project_code: string;
  project_type: string;
  client_name: string;
  status: string;
  start_date: string | null;
  target_close_date: string | null;
  notes: string | null;
  deal_price: number | null;
  commission_rate: number | null;
  deal_value: number | null;
  probability_pct: number | null;
  expected_value: number | null;
  strategic_weight_note: string | null;
  client_entity_id: string | null;
  result: string | null;
  archived_at: string | null;
  archived_note: string | null;
  rtd_shared_at: string | null;
};

type CandidateRow = {
  id: string;
  status: string;
  notes: string | null;
  survey_status: string | null;
  property:
    | {
        id: string;
        display_code: string | null;
        address: string;
        suite_number: string | null;
      }
    | {
        id: string;
        display_code: string | null;
        address: string;
        suite_number: string | null;
      }[]
    | null;
};

type PropertyOption = {
  id: string;
  display_code: string | null;
  address: string;
  suite_number: string | null;
};

type NamedContact = { id: string; first_name: string | null; last_name: string | null };
type NamedEntity = { id: string; display_code: string | null; name: string };

type ProjectContactRow = {
  id: string;
  role: string | null;
  split_pct: number | null;
  party_side: string | null;
  notes: string | null;
  contact: NamedContact | NamedContact[] | null;
  entity: NamedEntity | NamedEntity[] | null;
};

type ReferenceLinkRow = {
  id: string;
  label: string;
  url: string | null;
  link_type: string | null;
  notes: string | null;
};

const STATUS_OPTIONS = [
  { value: "candidate", label: "Candidate" },
  { value: "toured", label: "Toured" },
  { value: "selected", label: "Selected" },
  { value: "rejected", label: "Rejected" },
];

const PROJECT_STATUS_LABEL: Record<string, string> = {
  active: "Active",
  on_hold: "On Hold",
  closed_won: "Closed — Won",
  closed_lost: "Closed — Lost",
};

function propertyLabel(p: PropertyOption): string {
  const base = p.suite_number ? `${p.address}, Suite ${p.suite_number}` : p.address;
  return p.display_code ? `${p.display_code} — ${base}` : base;
}

function oneProperty(
  p: CandidateRow["property"]
): PropertyOption | null {
  if (!p) return null;
  return Array.isArray(p) ? p[0] ?? null : p;
}

function one<T>(v: T | T[] | null): T | null {
  if (!v) return null;
  return Array.isArray(v) ? v[0] ?? null : v;
}

function contactName(c: NamedContact | null): string {
  if (!c) return "Unknown contact";
  return [c.first_name, c.last_name].filter(Boolean).join(" ") || "Unnamed contact";
}

function entityLabel(e: NamedEntity | null): string {
  if (!e) return "Unknown entity";
  return e.display_code ? `${e.display_code} — ${e.name}` : e.name;
}

export default async function ProjectDetailPage(
  props: PageProps<"/projects/[id]">
) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const openLog = sp?.log === "1";
  const archiveError = typeof sp?.archive_error === "string" ? sp.archive_error : undefined;
  const here = `/projects/${id}`;

  const [
    { data: project },
    { data: candidates },
    { data: allProperties },
    { data: projectContacts },
    { data: allContacts },
    { data: allEntities },
    { data: referenceLinks },
    { data: laDates },
  ] = await Promise.all([
    supabase
      .from("projects")
      .select(
        "id, project_code, project_type, client_name, status, start_date, target_close_date, notes, deal_price, commission_rate, deal_value, probability_pct, expected_value, strategic_weight_note, client_entity_id, result, archived_at, archived_note, rtd_shared_at"
      )
      .eq("id", id)
      .maybeSingle()
      .returns<Project | null>(),
    supabase
      .from("project_properties")
      .select(
        "id, status, notes, survey_status, property:properties!property_id(id, display_code, address, suite_number)"
      )
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .returns<CandidateRow[]>(),
    supabase
      .from("properties")
      .select("id, display_code, address, suite_number")
      .order("address", { ascending: true })
      .returns<PropertyOption[]>(),
    supabase
      .from("project_contacts")
      .select(
        "id, role, split_pct, party_side, notes, contact:contacts!contact_id(id, first_name, last_name), entity:entities!entity_id(id, display_code, name)"
      )
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .returns<ProjectContactRow[]>(),
    supabase
      .from("contacts")
      .select("id, first_name, last_name")
      .order("first_name", { ascending: true })
      .returns<{ id: string; first_name: string | null; last_name: string | null }[]>(),
    supabase
      .from("entities")
      .select("id, display_code, name")
      .order("name", { ascending: true })
      .returns<NamedEntity[]>(),
    supabase
      .from("reference_links")
      .select("id, label, url, link_type, notes")
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .returns<ReferenceLinkRow[]>(),
    // Listing agreement executed / expires (migration 056) — shown under the header.
    supabase
      .from("project_deadlines")
      .select("deadline_type, deadline_date")
      .eq("project_id", id)
      .in("deadline_type", ["la_executed", "la_expiration"])
      .not("deadline_date", "is", null)
      .returns<{ deadline_type: string; deadline_date: string }[]>(),
  ]);

  if (!project) notFound();

  // Log activity, open tasks and the activity history on the deal page
  // (10/5/2026). The Dashboard's link for a deal's tasks pointed here, but the
  // page had no way to log anything — Dan was left looking for where notes go.
  const [{ data: tasks }, { data: activity }, contactOpts] = await Promise.all([
    supabase
      .from("tasks")
      .select(TASK_SELECT)
      .eq("status", "open")
      .eq("project_id", id)
      .order("due_date", { ascending: true, nullsFirst: false })
      .returns<TaskLite[]>(),
    supabase
      .from("activity_log")
      .select(ACTIVITY_SELECT)
      .eq("project_id", id)
      .order("activity_date", { ascending: false })
      .limit(100)
      .returns<ActivityLite[]>(),
    contactOptions(),
  ]);

  const linkedIds = new Set((candidates ?? []).map((c) => oneProperty(c.property)?.id));
  const availableProperties = (allProperties ?? []).filter(
    (p) => !linkedIds.has(p.id)
  );

  const linkedContactIds = new Set(
    (projectContacts ?? []).map((pc) => one(pc.contact)?.id).filter(Boolean)
  );
  const availableContacts = (allContacts ?? []).filter(
    (c) => !linkedContactIds.has(c.id)
  );

  const linkedEntityIds = new Set(
    (projectContacts ?? []).map((pc) => one(pc.entity)?.id).filter(Boolean)
  );
  const availableEntities = (allEntities ?? []).filter(
    (e) => !linkedEntityIds.has(e.id)
  );

  // Prospect Checklist (11/18/2026): shown on sale/lease/land/sublease
  // listings, and on any deal that already has buyer prospects linked.
  const prospectCount = (projectContacts ?? []).filter((pc) =>
    isBuyerProspect(pc.party_side, pc.role)
  ).length;
  const isListing = /^(CS|CL|L|SL)\b/.test(project.project_type ?? "");
  const laExecuted = (laDates ?? []).filter((d) => d.deadline_type === "la_executed").map((d) => d.deadline_date).sort()[0];
  const laExpires = (laDates ?? []).filter((d) => d.deadline_type === "la_expiration").map((d) => d.deadline_date).sort().at(-1);
  const mdy = (d: string) => { const [y, m, dd] = d.split("-"); return `${Number(m)}/${Number(dd)}/${y.slice(2)}`; };

  // Property Survey (11/29/2026, migration 042): shown on occupier searches
  // (TR, BR, LRT — the Search SOP's Load/Adapt cells) and on any deal that
  // already has survey candidates.
  const surveyCount = (candidates ?? []).filter((c) => c.survey_status).length;
  const isOccupierSearch = /^(TR|BR|LRT)\b/.test(project.project_type ?? "") || /^(TR|BR|LRT)-/.test(project.project_code ?? "");

  return (
    <div className="p-8 max-w-5xl mx-auto">
      <Link href="/projects" className="text-sm text-blue-600 underline">
        ← All projects
      </Link>

      <h1 className="text-2xl font-semibold mt-2 mb-1">
        {project.project_code}
        <span className="text-gray-400 font-normal"> — {project.project_type}</span>
      </h1>
      <p className="text-gray-500 mb-6">
        {project.client_name} · {PROJECT_STATUS_LABEL[project.status] ?? project.status}
        {project.result && project.result !== "active" && <> · result {project.result}</>}
        {project.archived_at && <> · archived</>}
        {project.start_date && <> · started {project.start_date}</>}
        {project.target_close_date && (
          <> · target close {project.target_close_date}</>
        )}
      </p>
      {isListing && (
        <p className="text-sm mb-6 -mt-4">
          <span className="text-gray-500">Listing agreement:</span>{" "}
          executed {laExecuted ? <b>{mdy(laExecuted)}</b> : <span className="text-gray-400">not on file</span>}
          {" · "}expires {laExpires ? <b>{mdy(laExpires)}</b> : <span className="text-gray-400">not on file</span>}
          <span className="text-gray-400"> (from Deadlines below)</span>
        </p>
      )}
      <ArchiveSection project={project} archiveError={archiveError} />

      {project.notes && (
        <p className="text-sm text-gray-600 mb-6 border border-gray-200 rounded-lg p-3">
          {project.notes}
        </p>
      )}

      {(prospectCount > 0 || isListing) && (
        <Link
          href={`/projects/${project.id}/prospects`}
          className="inline-block mb-6 px-3 py-1.5 rounded border border-blue-600 text-blue-700 text-sm"
        >
          Prospect Checklist ({prospectCount} buyer prospect{prospectCount === 1 ? "" : "s"}) →
        </Link>
      )}

      {isListing && (
        <form action={setRtdSharedAction} className="inline-flex items-center gap-2 mb-6 ml-2 text-sm">
          <input type="hidden" name="project_id" value={project.id} />
          <input type="hidden" name="share" value={project.rtd_shared_at ? "0" : "1"} />
          {project.rtd_shared_at ? (
            <span
              className="px-2 py-1 rounded bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200"
              title="Its co-brokers see this listing and its prospects in the RTD (migration 053)."
            >
              Shared in the RTD with co-brokers
            </span>
          ) : (
            <span className="text-gray-500">Not shared in the RTD</span>
          )}
          <button className="underline text-blue-600">{project.rtd_shared_at ? "Unshare" : "Share"}</button>
        </form>
      )}

      {(surveyCount > 0 || isOccupierSearch) && (
        <Link
          href={`/projects/${project.id}/survey`}
          className="inline-block mb-6 ml-2 px-3 py-1.5 rounded border border-teal-600 text-teal-700 dark:text-teal-300 text-sm"
        >
          Property Survey ({surveyCount} candidate{surveyCount === 1 ? "" : "s"}) →
        </Link>
      )}

      <PipelineSection projectId={project.id} variant="prompt" />

      <LogActivityForm
        defaultOpen={openLog}
        returnPath={here}
        projectId={project.id}
        preferredContacts={contactOpts.filter((c) => linkedContactIds.has(c.id))}
        allContacts={contactOpts}
      />

      <Section title="Open tasks" count={tasks?.length ?? 0}>
        <TaskList tasks={tasks ?? []} returnPath={here} contacts={contactOpts} />
      </Section>

      <Section title="Activity" count={activity?.length ?? 0}>
        <ActivityFeed rows={activity ?? []} hide="project" returnPath={here} contacts={contactOpts} />
      </Section>

      <form action={setProjectClient} className="flex flex-wrap items-end gap-3 mb-8 text-sm">
        <input type="hidden" name="project_id" value={project.id} />
        <label>
          Client record
          <select
            name="client_entity_id"
            defaultValue={project.client_entity_id ?? ""}
            className="border border-gray-300 rounded px-3 py-2 mt-1 block min-w-72"
          >
            <option value="">Not linked</option>
            {(allEntities ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {entityLabel(e)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="border border-gray-300 rounded px-3 py-2">
          Save client
        </button>
        <span className="text-gray-500 basis-full">
          The client&apos;s leases get lease-date warnings on the Dashboard.
        </span>
      </form>

      <DeadlinesSection projectId={project.id} />

      <PipelineSection projectId={project.id} variant="section" />

      <h2 className="text-lg font-semibold mb-3">Candidate properties</h2>

      <form
        action={addCandidateProperty}
        className="grid grid-cols-3 gap-3 mb-6 border border-gray-200 rounded-lg p-4"
      >
        <input type="hidden" name="project_id" value={project.id} />
        <select
          name="property_id"
          defaultValue=""
          required
          className="border border-gray-300 rounded px-3 py-2 col-span-2"
        >
          <option value="" disabled>
            Select a property…
          </option>
          {availableProperties.map((p) => (
            <option key={p.id} value={p.id}>
              {propertyLabel(p)}
            </option>
          ))}
        </select>
        <select
          name="status"
          defaultValue="candidate"
          className="border border-gray-300 rounded px-3 py-2"
        >
          {STATUS_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <textarea
          name="notes"
          placeholder="Notes (optional)"
          rows={2}
          className="border border-gray-300 rounded px-3 py-2 col-span-2"
        />
        <button
          type="submit"
          className="bg-black text-white rounded px-4 py-2 justify-self-start h-fit"
        >
          Add candidate
        </button>
      </form>

      <table className="w-full text-sm border-collapse mb-10">
        <thead>
          <tr className="text-left border-b border-gray-300">
            <th className="py-2 pr-3">Property</th>
            <th className="py-2 pr-3">Status</th>
            <th className="py-2 pr-3">Notes</th>
            <th className="py-2 pr-3"></th>
          </tr>
        </thead>
        <tbody>
          {candidates?.map((c) => {
            const property = oneProperty(c.property);
            return (
              <tr key={c.id} className="border-b border-gray-100">
                <td className="py-2 pr-3">
                  {property ? (
                    <Link
                      href={`/properties/${property.id}`}
                      className="text-blue-600 underline"
                    >
                      {propertyLabel(property)}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="py-2 pr-3">
                  <form
                    action={updateCandidateStatus}
                    className="flex items-center gap-2"
                  >
                    <input type="hidden" name="id" value={c.id} />
                    <input
                      type="hidden"
                      name="project_id"
                      value={project.id}
                    />
                    <select
                      name="status"
                      defaultValue={c.status}
                      className="border border-gray-300 rounded px-2 py-1"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="text-xs border border-gray-300 rounded px-2 py-1 hover:bg-gray-50"
                    >
                      Update
                    </button>
                  </form>
                </td>
                <td className="py-2 pr-3 text-gray-500">{c.notes ?? "—"}</td>
                <td className="py-2 pr-3">
                  <form action={removeCandidateProperty}>
                    <input type="hidden" name="id" value={c.id} />
                    <input
                      type="hidden"
                      name="project_id"
                      value={project.id}
                    />
                    <button
                      type="submit"
                      className="text-xs text-red-600 hover:underline"
                    >
                      Remove
                    </button>
                  </form>
                </td>
              </tr>
            );
          })}
          {candidates?.length === 0 && (
            <tr>
              <td colSpan={4} className="py-4 text-gray-400">
                No candidate properties linked yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h2 className="text-lg font-semibold mb-1">
        Linked contacts &amp; collaborators
      </h2>
      <p className="text-gray-500 mb-4 text-sm">
        Decision-makers, co-brokers, referral sources, or other parties on
        this deal, and which side each is on — your client&apos;s side, the
        counterparty (the other side of the deal), or a third party (title,
        contractor, lender). Fee splits are recorded in the Pipeline section
        above, not here. Link a specific person below, or a company directly
        (e.g. before you have a contact there) in the second form.
      </p>

      <form
        action={addProjectContact}
        className="grid grid-cols-4 gap-3 mb-3 border border-gray-200 rounded-lg p-4"
      >
        <input type="hidden" name="project_id" value={project.id} />
        <select
          name="contact_id"
          defaultValue=""
          required
          className="border border-gray-300 rounded px-3 py-2"
        >
          <option value="" disabled>
            Select a contact…
          </option>
          {availableContacts.map((c) => (
            <option key={c.id} value={c.id}>
              {[c.first_name, c.last_name].filter(Boolean).join(" ") || "Unnamed contact"}
            </option>
          ))}
        </select>
        <input
          name="role"
          placeholder="Role (e.g. co-broker, referral) — optional"
          className="border border-gray-300 rounded px-3 py-2"
        />
        <select
          name="party_side"
          defaultValue=""
          aria-label="Side"
          className="border border-gray-300 rounded px-3 py-2"
        >
          <option value="">Side — optional</option>
          <option value="client">Client side</option>
          <option value="counterparty">Counterparty</option>
          <option value="other">Third party</option>
        </select>
        <button
          type="submit"
          className="bg-black text-white rounded px-4 py-2 justify-self-start h-fit"
        >
          Link contact
        </button>
      </form>

      <form
        action={addProjectCollaboratorEntity}
        className="grid grid-cols-4 gap-3 mb-6 border border-gray-200 rounded-lg p-4"
      >
        <input type="hidden" name="project_id" value={project.id} />
        <select
          name="entity_id"
          defaultValue=""
          required
          className="border border-gray-300 rounded px-3 py-2"
        >
          <option value="" disabled>
            Select an entity (brokerage, company)…
          </option>
          {availableEntities.map((e) => (
            <option key={e.id} value={e.id}>
              {entityLabel(e)}
            </option>
          ))}
        </select>
        <input
          name="role"
          placeholder="Role (e.g. co-broker, referral) — optional"
          className="border border-gray-300 rounded px-3 py-2"
        />
        <select
          name="party_side"
          defaultValue=""
          aria-label="Side"
          className="border border-gray-300 rounded px-3 py-2"
        >
          <option value="">Side — optional</option>
          <option value="client">Client side</option>
          <option value="counterparty">Counterparty</option>
          <option value="other">Third party</option>
        </select>
        <button
          type="submit"
          className="bg-black text-white rounded px-4 py-2 justify-self-start h-fit"
        >
          Link entity
        </button>
      </form>

      <table className="w-full text-sm border-collapse mb-10">
        <thead>
          <tr className="text-left border-b border-gray-300">
            <th className="py-2 pr-3">Contact / Entity</th>
            <th className="py-2 pr-3">Role</th>
            <th className="py-2 pr-3">Side</th>
            <th className="py-2 pr-3">Notes</th>
            <th className="py-2 pr-3"></th>
          </tr>
        </thead>
        <tbody>
          {projectContacts?.map((pc) => {
            const contact = one(pc.contact);
            const entity = one(pc.entity);
            return (
              <tr key={pc.id} className="border-b border-gray-100">
                <td className="py-2 pr-3">
                  {contact ? (
                    <Link href={`/contacts/${contact.id}`} className="text-blue-600 underline">
                      {contactName(contact)}
                    </Link>
                  ) : entity ? (
                    <Link href={`/entities/${entity.id}`} className="text-blue-600 underline">
                      {entityLabel(entity)}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="py-2 pr-3 text-gray-500">{pc.role ?? "—"}</td>
                <td className="py-2 pr-3 text-gray-500">
                  {pc.party_side === "client"
                    ? "Client side"
                    : pc.party_side === "counterparty"
                      ? "Counterparty"
                      : pc.party_side === "other"
                        ? "Third party"
                        : "—"}
                </td>
                <td className="py-2 pr-3 text-gray-500">{pc.notes ?? "—"}</td>
                <td className="py-2 pr-3">
                  <form action={removeProjectContact}>
                    <input type="hidden" name="id" value={pc.id} />
                    <input type="hidden" name="project_id" value={project.id} />
                    <button
                      type="submit"
                      className="text-xs text-red-600 hover:underline"
                    >
                      Remove
                    </button>
                  </form>
                </td>
              </tr>
            );
          })}
          {projectContacts?.length === 0 && (
            <tr>
              <td colSpan={5} className="py-4 text-gray-400">
                No contacts or collaborators linked yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h2 className="text-lg font-semibold mb-3">Reference links</h2>
      <p className="text-gray-500 mb-4 text-sm">
        Standing deal-terms answers and shareable links (marketing package,
        due diligence, etc.) for this project — a structured alternative to
        logging them as activity notes.
      </p>

      <form
        action={addReferenceLink}
        className="grid grid-cols-4 gap-3 mb-6 border border-gray-200 rounded-lg p-4"
      >
        <input type="hidden" name="project_id" value={project.id} />
        <input
          name="label"
          placeholder="Label (e.g. Marketing Package)"
          required
          className="border border-gray-300 rounded px-3 py-2"
        />
        <input
          name="url"
          placeholder="URL (optional)"
          className="border border-gray-300 rounded px-3 py-2"
        />
        <input
          name="link_type"
          placeholder="Type (e.g. marketing_package) — optional"
          className="border border-gray-300 rounded px-3 py-2"
        />
        <textarea
          name="notes"
          placeholder="Notes / standing answer text — optional"
          rows={1}
          className="border border-gray-300 rounded px-3 py-2 col-span-3"
        />
        <button
          type="submit"
          className="bg-black text-white rounded px-4 py-2 justify-self-start h-fit"
        >
          Add link
        </button>
      </form>

      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left border-b border-gray-300">
            <th className="py-2 pr-3">Label</th>
            <th className="py-2 pr-3">Link</th>
            <th className="py-2 pr-3">Notes</th>
            <th className="py-2 pr-3"></th>
          </tr>
        </thead>
        <tbody>
          {referenceLinks?.map((rl) => (
            <tr key={rl.id} className="border-b border-gray-100">
              <td className="py-2 pr-3">
                {rl.label}
                {rl.link_type && (
                  <span className="text-gray-400"> · {rl.link_type}</span>
                )}
              </td>
              <td className="py-2 pr-3">
                {rl.url ? (
                  <a
                    href={rl.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-600 underline"
                  >
                    Open
                  </a>
                ) : (
                  "—"
                )}
              </td>
              <td className="py-2 pr-3 text-gray-500">{rl.notes ?? "—"}</td>
              <td className="py-2 pr-3">
                <form action={removeReferenceLink}>
                  <input type="hidden" name="id" value={rl.id} />
                  <input type="hidden" name="project_id" value={project.id} />
                  <button
                    type="submit"
                    className="text-xs text-red-600 hover:underline"
                  >
                    Remove
                  </button>
                </form>
              </td>
            </tr>
          ))}
          {referenceLinks?.length === 0 && (
            <tr>
              <td colSpan={4} className="py-4 text-gray-400">
                No reference links yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
