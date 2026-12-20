import ImportClient from "./ImportClient";
import { importStatus } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function RealnexFullImportPage() {
  const status = await importStatus();
  return (
    <div className="max-w-4xl mx-auto p-6 space-y-4">
      <h1 className="text-xl font-semibold">RealNex full import</h1>
      <p className="text-sm text-gray-500">
        Migration 059 (12/20/2026). Six phases, loaded in order: companies, contacts, projects, leads,
        history, comps/spaces. Add a phase&apos;s file(s), run a 50-row pilot, check it, roll it back,
        then run the full phase. Every write is in the ledger; rolling back a phase undoes exactly its rows.
      </p>
      <ImportClient initialStatus={status} />
    </div>
  );
}
