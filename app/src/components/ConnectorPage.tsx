import { TOOLS } from "@/lib/connector/mcp";
import { ConnectorSessions, ConnectorUrl, type ConnectorSessionView } from "@/components/ConnectorClient";

// The body of Admin → Claude connector, shared by the real page and the
// guide's demo screen so the screenshot is faithful.

const h2 = { margin: "0 0 6px", fontSize: "1.1rem", fontWeight: 600 } as const;
const sub = { margin: "0 0 14px", color: "var(--paper-dim)", fontSize: "0.9rem", lineHeight: 1.6, maxWidth: 760 } as const;

export function ConnectorPageBody({
  url,
  sessions,
  showPerson,
  demo = false,
}: {
  url: string;
  sessions: ConnectorSessionView[];
  showPerson: boolean;
  demo?: boolean;
}) {
  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: "0 0 6px", fontSize: "1.6rem", fontWeight: 600 }}>Claude connector</h1>
        <p style={{ margin: 0, color: "var(--paper-dim)", maxWidth: 760, lineHeight: 1.6 }}>
          Connect Claude to UnyBase once, and Claude can look up IDs with the keys in the vault while you build, without
          the keys ever leaving UnyBase. Claude connects to UnyBase only, never to a client&apos;s own accounts.
        </p>
      </div>

      <section className="card" data-guide="connector-setup" style={{ marginBottom: 20 }}>
        <h2 style={h2}>Connect Claude</h2>
        <p style={sub}>Each admin connects with their own UnyBase login. This is the connector&apos;s address:</p>
        <ConnectorUrl url={url} />
        <ol style={{ margin: "16px 0 0", paddingLeft: 22, lineHeight: 1.65, fontSize: "0.92rem", listStyleType: "decimal" }}>
          <li>
            In Claude, open <strong>Customize → Connectors</strong> and choose <strong>Add custom connector</strong>. On
            a Team or Enterprise plan, an Owner adds it first under <strong>Organization settings → Connectors → Add →
            Custom</strong>.
          </li>
          <li>Paste the address above and add it. Leave the sign-in settings as they are.</li>
          <li>
            Press <strong>Connect</strong>. Claude opens UnyBase: sign in if asked, check the screen, and press{" "}
            <strong>Approve</strong>.
          </li>
          <li>
            In a chat, turn UnyBase on from the <strong>+</strong> menu → <strong>Connectors</strong>, then ask, for
            example, &ldquo;Get the ClickUp list IDs for Acme from UnyBase.&rdquo;
          </li>
        </ol>
      </section>

      <section className="card" data-guide="connector-tools" style={{ marginBottom: 20 }}>
        <h2 style={h2}>What Claude can do</h2>
        <p style={sub}>
          Only read. It sees the same credentials you can see in the vault (for a technical admin, the clients who granted
          you access), and every lookup is added to that credential&apos;s history with &ldquo;via Claude&rdquo;.
        </p>
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
          {TOOLS.map((t) => (
            <div key={t.name} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px" }}>
              <div style={{ fontWeight: 600, fontSize: "0.92rem" }}>{t.title}</div>
              <div className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)", margin: "2px 0 6px" }}>
                {t.name}
              </div>
              <div style={{ fontSize: "0.82rem", color: "var(--paper-dim)", lineHeight: 1.5 }}>{t.description}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="card" data-guide="connector-connections">
        <h2 style={h2}>{showPerson ? "Connections" : "Your connections"}</h2>
        <p style={sub}>
          A connection stays signed in while it&apos;s used, and ends after 30 days without use. Disconnect it here at any
          time; Claude will ask you to approve again next time.
        </p>
        <ConnectorSessions sessions={sessions} showPerson={showPerson} demo={demo} />
      </section>
    </>
  );
}
