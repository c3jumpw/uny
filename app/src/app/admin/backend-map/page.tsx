import { createClient } from "@/lib/supabase/server";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import backendMap from "@/lib/backendMap.json";
import type { BackendMap } from "@/lib/backendMapRender";
import { buildUpdatePrompt } from "@/lib/backendMapPrompt";
import { BackendMapView, UpdatePromptPanel } from "@/components/BackendMap";

// Admin → Backend map: how UnyBase's parts connect, for development and
// diagnosis. Open to super admins and technical admins (the admin layout
// already turns everyone else away; this checks again so the page is safe
// on its own). Everything on it comes from src/lib/backendMap.json, which
// scripts/check-backend-map.mjs keeps in step with the code on every build.

export const metadata = { title: "Backend map — UnyBase admin" };

const map = backendMap as unknown as BackendMap;

const cell = { padding: "8px 10px", borderTop: "1px solid var(--line)", verticalAlign: "top" } as const;
const head = {
  padding: "8px 10px",
  textAlign: "left",
  fontSize: "0.78rem",
  fontWeight: 500,
  color: "var(--muted)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
} as const;

export default async function BackendMapPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!canAccessAdmin(getUserRole(user?.email))) {
    return (
      <div className="card">
        <h1 style={{ margin: "0 0 6px", fontSize: "1.3rem" }}>Backend map</h1>
        <p style={{ margin: 0, color: "var(--paper-dim)" }}>Only super admins and technical admins can see the backend map.</p>
      </div>
    );
  }

  const prompt = buildUpdatePrompt(map.meta);

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: "0 0 6px", fontSize: "1.6rem", fontWeight: 600 }}>Backend map</h1>
        <p style={{ margin: 0, color: "var(--paper-dim)", maxWidth: 760, lineHeight: 1.6 }}>
          How the app, the database, payments and email connect. Use it to find where something runs before you change
          it, or to trace a problem from the screen back to its source. Never shows keys or customer data.
        </p>
      </div>

      <BackendMapView map={map} />
      <UpdatePromptPanel prompt={prompt} />

      <section className="card" style={{ marginTop: 24, padding: 0, overflow: "hidden" }}>
        <h2 style={{ margin: 0, padding: "16px 20px 4px", fontSize: "1.1rem", fontWeight: 600 }}>API routes</h2>
        <p style={{ margin: 0, padding: "0 20px 12px", color: "var(--paper-dim)", fontSize: "0.88rem" }}>
          Every route under <span className="mono">/api</span>, who can call it, and what it touches.
        </p>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.86rem", minWidth: 760 }}>
            <thead>
              <tr>
                <th style={head}>Route</th>
                <th style={head}>Who can call it</th>
                <th style={head}>Reads and writes</th>
                <th style={head}>Calls out to</th>
              </tr>
            </thead>
            <tbody>
              {map.routes.map((r) => (
                <tr key={r.path}>
                  <td style={cell} className="mono">
                    /api/{r.path}
                  </td>
                  <td style={cell}>{r.who}</td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{r.uses}</td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{r.callsOut || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" style={{ marginTop: 24, padding: 0, overflow: "hidden" }}>
        <h2 style={{ margin: 0, padding: "16px 20px 4px", fontSize: "1.1rem", fontWeight: 600 }}>Settings</h2>
        <p style={{ margin: 0, padding: "0 20px 12px", color: "var(--paper-dim)", fontSize: "0.88rem" }}>
          The names of the settings the app reads, and whether each is set on the Vercel project. Values are never shown.
        </p>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.86rem", minWidth: 760 }}>
            <thead>
              <tr>
                <th style={head}>Setting</th>
                <th style={head}>What it does</th>
                <th style={head}>On Vercel</th>
              </tr>
            </thead>
            <tbody>
              {map.settings.map((s) => (
                <tr key={s.name}>
                  <td style={cell} className="mono">
                    {s.name}
                  </td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{s.what}</td>
                  <td style={cell}>
                    <span className={`pill ${s.readByApp === false ? "pill-warn" : s.state.startsWith("set") ? "pill-good" : ""}`}>
                      {s.state}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
