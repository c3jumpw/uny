"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { type UserRole, roleLabel } from "@/lib/admin";
import { ThemeToggle } from "@/components/ThemeToggle";

const LINKS = [
  { href: "/dashboard", label: "Overview" },
  { href: "/dashboard/domains", label: "Domains" },
  { href: "/dashboard/team", label: "Team" },
  { href: "/dashboard/vault", label: "Vault" },
  { href: "/dashboard/systems-map", label: "Systems map" },
  { href: "/dashboard/changes", label: "Changes" },
  { href: "/dashboard/settings", label: "Settings" },
  { href: "/dashboard/tour", label: "Help" },
];

export function DashboardNav({
  role,
  email,
}: {
  role: UserRole;
  email: string | null;
}) {
  const pathname = usePathname();
  const router = useRouter();

  async function signOut() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  const isAdmin = role === "super_admin" || role === "technical_admin";

  return (
    <header
      style={{
        position: "sticky",
        top: 0,
        zIndex: 40,
        // Follows the theme: a fixed dark bar left the menu unreadable in light mode.
        background: "color-mix(in srgb, var(--ink) 92%, transparent)",
        backdropFilter: "saturate(140%) blur(10px)",
        borderBottom: "1px solid var(--line)",
      }}
    >
      <div
        className="wrap dash-head"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: 64,
        }}
      >
        <Link
          href="/dashboard"
          style={{ display: "flex", alignItems: "center", gap: 12 }}
        >
          <Image src="/logo.png" alt="UnyBase" width={120} height={24} priority />
        </Link>

        <nav className="dash-links" style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {LINKS.map((l) => {
            const active =
              l.href === "/dashboard" ? pathname === "/dashboard" : pathname.startsWith(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  fontSize: "0.9rem",
                  color: active ? "var(--paper)" : "var(--paper-dim)",
                  background: active ? "var(--surface)" : "transparent",
                  border: `1px solid ${active ? "var(--line)" : "transparent"}`,
                }}
              >
                {l.label}
              </Link>
            );
          })}
          {isAdmin ? (
            <Link
              href="/admin"
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                fontSize: "0.9rem",
                color: "var(--amber)",
                border: "1px solid rgba(242,169,59,.35)",
                marginLeft: 8,
              }}
            >
              Admin
            </Link>
          ) : null}
        </nav>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <ThemeToggle compact />
          {email ? (
            <div className="dash-user" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", lineHeight: 1.2 }}>
              <span style={{ color: "var(--paper)", fontSize: "0.85rem" }}>{email}</span>
              <span style={{ color: "var(--muted)", fontSize: "0.75rem" }}>{roleLabel(role)}</span>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={signOut}
            style={{ padding: "6px 14px", fontSize: "0.85rem" }}
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
