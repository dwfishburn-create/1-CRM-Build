"use client";

import { useRef, useState } from "react";
import { importStatus, loadChunk, rollbackPhase } from "./actions";

const PHASES = [
  { n: 1, label: "Companies", file: "p1_companies" },
  { n: 2, label: "Contacts", file: "p2_contacts" },
  { n: 3, label: "Projects", file: "p3_projects" },
  { n: 4, label: "Leads", file: "p4_leads" },
  { n: 5, label: "History", file: "p5_history" },
  { n: 6, label: "Comps, spaces, leases", file: "p6_comps_spaces" },
];

const MAX_ROWS = 250;
const MAX_BYTES = 350_000; // server action bodies stay well under Next's 1 MB limit

function chunks(rows: unknown[]): unknown[][] {
  const out: unknown[][] = [];
  let cur: unknown[] = [];
  let bytes = 0;
  for (const r of rows) {
    const b = JSON.stringify(r).length;
    if (cur.length && (cur.length >= MAX_ROWS || bytes + b > MAX_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}

function add(t: Record<string, unknown>, d: Record<string, unknown>) {
  for (const [k, v] of Object.entries(d)) {
    if (v && typeof v === "object") add((t[k] ??= {}) as Record<string, unknown>, v as Record<string, unknown>);
    else t[k] = Number(t[k] ?? 0) + Number(v ?? 0);
  }
}

export default function ImportClient({ initialStatus }: { initialStatus: unknown }) {
  const [rows, setRows] = useState<Record<number, unknown[]>>({});
  const [files, setFiles] = useState<Record<number, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<string>("—");
  const [status, setStatus] = useState<unknown>(initialStatus);
  const inputs = useRef<Record<number, HTMLInputElement | null>>({});

  async function onFiles(phase: number, list: FileList | null) {
    if (!list) return;
    const added: unknown[] = [];
    const names: string[] = [];
    for (const f of Array.from(list)) {
      const parsed = JSON.parse(await f.text());
      if (!Array.isArray(parsed)) throw new Error(`${f.name} is not a JSON array`);
      added.push(...parsed);
      names.push(`${f.name} (${parsed.length})`);
    }
    setRows((r) => ({ ...r, [phase]: [...(r[phase] ?? []), ...added] }));
    setFiles((f) => ({ ...f, [phase]: [...(f[phase] ?? []), ...names] }));
    const el = inputs.current[phase];
    if (el) el.value = "";
  }

  async function run(phase: number, pilot: boolean) {
    const all = rows[phase] ?? [];
    if (!all.length) return setOut(`Phase ${phase}: add its file first.`);
    setBusy(true);
    const parts = chunks(pilot ? all.slice(0, 50) : all);
    const totals: Record<string, unknown> = {};
    const started = Date.now();
    for (let i = 0; i < parts.length; i++) {
      const r = await loadChunk(phase, parts[i]);
      if (!r.ok) {
        setOut(`Phase ${phase} STOPPED at chunk ${i + 1}/${parts.length}: ${r.error}\nLoaded so far: ${JSON.stringify(totals)}`);
        setBusy(false);
        setStatus(await importStatus());
        return;
      }
      add(totals, r.counts);
      setOut(`Phase ${phase}${pilot ? " pilot" : ""}: chunk ${i + 1}/${parts.length}…\n${JSON.stringify(totals, null, 2)}`);
    }
    setOut(
      `Phase ${phase}${pilot ? " pilot" : ""} DONE — ${parts.length} chunks, ${Math.round((Date.now() - started) / 1000)}s\n` +
        JSON.stringify(totals, null, 2)
    );
    setStatus(await importStatus());
    setBusy(false);
  }

  async function rollback(phase: number) {
    setBusy(true);
    let done = 0;
    for (;;) {
      const r = await rollbackPhase(phase);
      if (!r.ok) {
        setOut(`Rollback of phase ${phase} STOPPED: ${r.error}`);
        break;
      }
      done += Number(r.result.rows_deleted ?? 0) + Number(r.result.rows_restored ?? 0);
      setOut(`Rolling back phase ${phase}… ${done} rows undone, ${r.result.remaining} left`);
      if (r.result.remaining === 0) {
        setOut(`Rollback of phase ${phase} DONE — ${done} rows undone.`);
        break;
      }
    }
    setStatus(await importStatus());
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <table className="w-full text-sm">
        <tbody>
          {PHASES.map((p) => (
            <tr key={p.n} className="border-b border-gray-700 align-top">
              <td className="py-2 pr-3 font-medium whitespace-nowrap">
                {p.n}. {p.label}
              </td>
              <td className="py-2 pr-3">
                <input
                  type="file"
                  accept=".json"
                  multiple
                  data-phase={p.n}
                  aria-label={`Phase ${p.n} file`}
                  ref={(el) => {
                    inputs.current[p.n] = el;
                  }}
                  onChange={(e) => onFiles(p.n, e.target.files).catch((err) => setOut(String(err)))}
                  className="text-xs"
                />
                <div className="text-xs text-gray-500 mt-1">
                  {(files[p.n] ?? []).join(", ") || `expects ${p.file}*.json`} — {(rows[p.n] ?? []).length} rows
                </div>
              </td>
              <td className="py-2 whitespace-nowrap space-x-2">
                <button disabled={busy} onClick={() => run(p.n, true)} className="border rounded px-2 py-1 disabled:opacity-40">
                  Pilot 50
                </button>
                <button disabled={busy} onClick={() => run(p.n, false)} className="bg-blue-700 text-white rounded px-2 py-1 disabled:opacity-40">
                  Run phase {p.n}
                </button>
                <button disabled={busy} onClick={() => rollback(p.n)} className="bg-red-800 text-white rounded px-2 py-1 disabled:opacity-40">
                  Roll back {p.n}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <div className="font-medium text-sm">Last action</div>
        <pre id="import-output" className="text-xs bg-gray-100 text-gray-900 rounded p-3 overflow-x-auto max-h-96 whitespace-pre-wrap">
          {out}
        </pre>
      </div>
      <div>
        <div className="font-medium text-sm flex items-center gap-2">
          Import status
          <button disabled={busy} onClick={async () => setStatus(await importStatus())} className="border rounded px-2 py-0.5 text-xs">
            Refresh
          </button>
        </div>
        <pre id="import-status" className="text-xs bg-gray-100 text-gray-900 rounded p-3 overflow-x-auto">
          {JSON.stringify(status, null, 2)}
        </pre>
      </div>
    </div>
  );
}
