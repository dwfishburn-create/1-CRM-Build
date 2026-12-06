"use server";

import { quickSearch, type QuickResults } from "@/lib/quickSearch";

// The home-page search box calls this as you type (12/6/2026). A server action,
// like the CRM's box: it runs as the signed-in person, and rtd_quick_search
// refuses anyone not on the RTD access list. Five per group in the dropdown.
export async function quickSearchAction(q: string): Promise<QuickResults> {
  return quickSearch(typeof q === "string" ? q : "", { limit: 5 });
}
