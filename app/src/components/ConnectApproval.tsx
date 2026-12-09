import type { AuthorizeParams } from "@/lib/connector/authorize";

// The body of the approve screen on /connect/claude. A plain server
// component: the buttons post forms to server actions, which re-check
// everything before a code is issued. Also rendered on the guide demo.

export function ConnectApproval({
  params,
  allowed,
  returnHost,
  loopback,
  clientName,
  approve,
  deny,
}: {
  params: AuthorizeParams;
  allowed: boolean;
  returnHost: string;
  loopback: boolean;
  clientName: string | null;
  approve?: (fd: FormData) => Promise<void>;
  deny?: (fd: FormData) => Promise<void>;
}) {
  const hidden = Object.entries(params).map(([k, v]) => <input key={k} type="hidden" name={k} value={v ?? ""} />);
  const li = { margin: "0 0 6px" } as const;

  return (
    <div data-guide="connect-approval">
      <p style={{ margin: "0 0 14px", lineHeight: 1.6 }}>
        <strong>{clientName || "Claude"}</strong> wants to use UnyBase as you.
      </p>

      <div data-guide="connect-can" style={{ marginBottom: 14 }}>
        <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginBottom: 6 }}>It will be able to</div>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.9rem", lineHeight: 1.5, listStyleType: "disc" }}>
          <li style={li}>list the credentials you can see in the vault (names and providers, never keys)</li>
          <li style={li}>run read-only lookups with them, like your ClickUp list IDs or Vercel project IDs</li>
          <li style={li}>read the UnyBase backend map</li>
        </ul>
      </div>

      <div data-guide="connect-cannot" style={{ marginBottom: 14 }}>
        <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginBottom: 6 }}>It can&apos;t</div>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.9rem", lineHeight: 1.5, listStyleType: "disc" }}>
          <li style={li}>see or copy any key</li>
          <li style={li}>change anything in UnyBase or in the services</li>
        </ul>
      </div>

      <p style={{ margin: "0 0 16px", fontSize: "0.82rem", color: "var(--paper-dim)", lineHeight: 1.55 }}>
        Every lookup goes in that credential&apos;s history. You can disconnect at any time in Admin → Claude connector.
        After you approve, you&apos;ll go back to <strong>{returnHost}</strong>.
      </p>

      {loopback ? (
        <p
          style={{
            margin: "0 0 16px",
            padding: "8px 12px",
            fontSize: "0.82rem",
            borderRadius: 8,
            border: "1px solid rgba(242,169,59,.35)",
            background: "rgba(242,169,59,.1)",
            lineHeight: 1.5,
          }}
        >
          This connection is for Claude Code on a computer. Only approve if you started it yourself just now.
        </p>
      ) : (
        <p style={{ margin: "0 0 16px", fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.5 }}>
          Only approve if you started connecting UnyBase from Claude yourself, just now.
        </p>
      )}

      {allowed ? (
        <div data-guide="connect-buttons" style={{ display: "flex", gap: 8 }}>
          <form action={approve} style={{ flex: 1 }}>
            {hidden}
            <button type="submit" className="btn btn-amber" style={{ width: "100%" }}>
              Approve
            </button>
          </form>
          <form action={deny}>
            {hidden}
            <button type="submit" className="btn btn-ghost">
              Deny
            </button>
          </form>
        </div>
      ) : (
        <>
          <p style={{ margin: "0 0 12px", color: "#ffb3b3", fontSize: "0.9rem" }}>
            Only super admins and technical admins can connect Claude to UnyBase.
          </p>
          <form action={deny}>
            {hidden}
            <button type="submit" className="btn btn-ghost" style={{ width: "100%" }}>
              Go back to Claude
            </button>
          </form>
        </>
      )}
    </div>
  );
}
