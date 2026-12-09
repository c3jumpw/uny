import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { IntegrationRequestsClient, RequestsHeader } from "@/components/IntegrationRequestsClient";
import type { IntegrationRequest } from "@/lib/integrationRequests";

// Admin → Integration requests: lookups and actions people have asked
// UnyBase to support. Super admins see all of them and decide;
// technical admins see their own.

export const metadata = { title: "Integration requests — UnyBase admin" };
export const dynamic = "force-dynamic";

export default async function RequestsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const role = getUserRole(user?.email);
  if (!user || !canAccessAdmin(role)) {
    return (
      <div className="card">
        <p style={{ margin: 0, color: "var(--paper-dim)" }}>Only super admins and technical admins can see integration requests.</p>
      </div>
    );
  }
  const isSuper = role === "super_admin";

  let requests: IntegrationRequest[] = [];
  if (hasServiceRole()) {
    let q = serviceClient().from("integration_requests").select("*").order("created_at", { ascending: false }).limit(300);
    if (!isSuper) q = q.eq("requested_by", user.id);
    const { data } = await q;
    requests = (data as IntegrationRequest[] | null) ?? [];
  }

  return (
    <>
      <RequestsHeader isSuper={isSuper} />
      <IntegrationRequestsClient requests={requests} isSuper={isSuper} />
    </>
  );
}
