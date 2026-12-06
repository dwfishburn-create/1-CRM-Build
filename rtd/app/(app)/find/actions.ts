"use server";

import { quickSearch, type QuickResults } from "@/lib/quickSearch";
import { scopeForKind } from "@/lib/searchScope";

// The search box in the app shell calls this as you type (12/6/2026). A server
// action, like the CRM's box: it runs as the signed-in person, and
// rtd_quick_search refuses anyone not on the RTD access list.
//
// `only` scopes the search to one record type — the page you're on. Scoped
// results show 10 instead of 5, since there is only one group.
export async function quickSearchAction(q: string, only?: string | null): Promise<QuickResults> {
  const scope = scopeForKind(only);
  return quickSearch(typeof q === "string" ? q : "", { group: scope?.kind ?? null, limit: scope ? 10 : 5 });
}
