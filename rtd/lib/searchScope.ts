// Search-box page scope (12/6/2026), as the CRM's lib/searchScope.ts.
// Client-safe: no server imports, so the box in the app shell can read it
// (lib/quickSearch is server-only).
//
// A page that lists one record type starts the box scoped to that type; any
// other page searches everything. No page lists people on their own (they
// live on brand pages), so there is no People scope.

export type ScopeKind = "brand" | "requirement" | "liquor";

export const PAGE_SCOPES: { prefix: string; kind: ScopeKind; label: string }[] = [
  { prefix: "/brands", kind: "brand", label: "Brands" },
  { prefix: "/requirements", kind: "requirement", label: "Requirements" },
  { prefix: "/liquor", kind: "liquor", label: "Liquor licenses" },
];

export function scopeForPath(pathname: string | null | undefined) {
  if (!pathname) return null;
  return PAGE_SCOPES.find((s) => pathname === s.prefix || pathname.startsWith(s.prefix + "/")) ?? null;
}

export function scopeForKind(kind: string | null | undefined) {
  return PAGE_SCOPES.find((s) => s.kind === kind) ?? null;
}
