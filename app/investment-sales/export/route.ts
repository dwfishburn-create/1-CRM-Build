import ExcelJS from "exceljs";
import { investorRoster, ROSTER_COLUMNS } from "@/lib/investorRoster";
import { listSends } from "@/lib/matchSends";
import { todayCentral } from "@/lib/centralDate";

export const dynamic = "force-dynamic";

// GET /investment-sales/export — the investor buyer roster as .xlsx (migration
// 044, 12/5/2026). Sheet 1 uses the same column names as the import template
// (Investor_Buyer_Roster_Template.xlsx) so it can be marked up and loaded back
// with bulk_create_requirements — but day-to-day changes go through the CRM.
// Sheet 2 lists every send and response. Behind the CRM sign-in (proxy.ts).

const HEAD = { argb: "FF1F3A5F" };

function sheet(ws: ExcelJS.Worksheet, headers: string[], rows: unknown[][]) {
  const h = ws.addRow(headers);
  h.font = { bold: true, color: { argb: "FFFFFFFF" } };
  h.eachCell((c) => {
    c.fill = { type: "pattern", pattern: "solid", fgColor: HEAD };
  });
  for (const r of rows) ws.addRow(r);
  headers.forEach((_, i) => {
    ws.getColumn(i + 1).width = Math.min(40, Math.max(12, headers[i].length + 2));
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

const cell = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : v);

export async function GET() {
  const [roster, sends] = await Promise.all([investorRoster({ includeClosed: true }), listSends({ limit: 500 })]);
  const wb = new ExcelJS.Workbook();
  wb.creator = "CRM - Dan Fishburn";
  sheet(
    wb.addWorksheet("Investor Roster"),
    [...ROSTER_COLUMNS],
    roster.map((r) => ROSTER_COLUMNS.map((k) => cell(r[k])))
  );
  const one = (x: unknown) => (Array.isArray(x) ? x[0] : x) as Record<string, string | null> | null;
  sheet(
    wb.addWorksheet("Sends"),
    ["send", "requirement", "offering", "recipient", "sent_on", "sent_by", "channel", "response", "response_on", "pass_reason", "response_note"],
    (sends as unknown as Record<string, unknown>[]).map((s) => {
      const p = one(s.property);
      const c = one(s.contact);
      return [
        s.display_code,
        one(s.requirement)?.display_code ?? "",
        p ? [p.address, p.city].filter(Boolean).join(", ") : s.offering_label,
        c ? [c.first_name, c.last_name].filter(Boolean).join(" ") : "",
        s.sent_on,
        s.sent_by,
        s.channel,
        s.response,
        s.response_on,
        s.pass_reason,
        s.response_note,
      ].map(cell);
    })
  );
  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="Investor_Roster_${todayCentral()}.xlsx"`,
    },
  });
}
