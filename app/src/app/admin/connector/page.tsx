import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { originFromHeaders, resourceUrl } from "@/lib/connector/oauth";
import { ConnectorPageBody } from "@/components/ConnectorPage";
import type { ConnectorSessionView } from "@/components/ConnectorClient";

// Admin → Claude connector: how to connect Claude to UnyBase, what it
// can do, and the connected sessions. Super admins see everyone's
// connections; technical admins see their own.

export const metadata = { title: "Claude connector — UnyBase admin" };
export const dynamic = "force-dynamic";

export default async function ConnectorAdminPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const role = getUserRole(user?.email);
  if (!user || !canAccessAdmin(role)) {
    return (
      <div className="card">
        <h1 style={{ margin: "0 0 6px", fontSize: "1.3rem" }}>Claude connector</h1>
        <p style={{ margin: 0, color: "var(--paper-dim)" }}>Only super admins and technical admins can use the Claude connector.</p>
      </div>
    );
  }

  let sessions: ConnectorSessionView[] = [];
  if (hasServiceRole()) {
    let q = serviceClient()
      .from("connector_sessions")
      .select("id, user_email, client_name, created_at, last_used_at, refresh_expires_at, revoked_at, revoked_reason")
      .order("created_at", { ascending: false })
      .limit(50);
    if (role !== "super_admin") q = q.eq("user_id", user.id);
    const { data } = await q;
    sessions = (data as ConnectorSessionView[] | null) ?? [];
  }

  return (
    <ConnectorPageBody
      url={resourceUrl(originFromHeaders(await headers()))}
      sessions={sessions}
      showPerson={role === "super_admin"}
    />
  );
}
