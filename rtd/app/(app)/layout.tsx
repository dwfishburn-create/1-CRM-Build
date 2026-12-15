import Link from "next/link";
import { db, getMe } from "@/lib/supabase";
import { reviewCount } from "@/lib/rtd";
import { NavLinks } from "./NavLinks";
import { QuickSearch } from "./QuickSearch";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const me = await getMe();

  if (!me) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="brandmark"><span className="logo">RTD</span><span className="brandname">Retail Tenant<br />Directory</span></div>
          <h1>No access yet</h1>
          <p className="muted">You&apos;re signed in, but this email isn&apos;t on the RTD access list. Ask Dan Fishburn to add you.</p>
          <form action="/auth/signout" method="post"><button className="btn btn-outline">Sign out</button></form>
        </div>
      </div>
    );
  }

  const pending = me.is_admin ? await reviewCount() : 0;
  // Shared listings (053): the nav link appears only when something is shared with you.
  const { data: listings } = await (await db()).rpc("rtd_shared_listings");
  const sharedListings = Array.isArray(listings) ? listings.length : 0;

  return (
    <div className="shell">
      <nav className="nav" aria-label="RTD">
        <Link href="/" className="brandmark">
          <span className="logo">RTD</span>
          <span className="brandname">Retail Tenant<br />Directory</span>
        </Link>
        <NavLinks isAdmin={me.is_admin} reviewCount={pending} sharedListings={sharedListings} />
        <div className="navfoot">
          <span>Signed in as {me.display_name}</span>
          <form action="/auth/signout" method="post"><button>Sign out</button></form>
        </div>
      </nav>
      <main className="main">
        {/* Quick search (12/6/2026) on every page, scoped to the page's list
            where it has one. / or Ctrl+K jumps here. */}
        <QuickSearch />
        {children}
      </main>
    </div>
  );
}
