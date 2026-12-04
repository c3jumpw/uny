import Link from "next/link";

// Shown across the dashboard while a cancelled customer is inside the
// access window (CANCEL_ACCESS_DAYS after cancelling).
export function CancelNotice({ until, daysLeft }: { until: string; daysLeft: number }) {
  const date = new Date(until).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  return (
    <div
      className="card"
      role="status"
      data-guide="cancel-notice"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        flexWrap: "wrap",
        marginBottom: 24,
        borderColor: "color-mix(in srgb, var(--amber) 55%, var(--line))",
        background: "color-mix(in srgb, var(--amber) 8%, var(--surface))",
      }}
    >
      <div style={{ minWidth: 0, flex: "1 1 320px" }}>
        <div style={{ fontWeight: 600, marginBottom: 2 }}>
          Your subscription is cancelled. You can use UnyBase until {date}
          {daysLeft > 0 ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}.
        </div>
        <div style={{ fontSize: "0.85rem", color: "var(--paper-dim)" }}>
          Nothing is deleted. Choose a plan any time to keep everything running.
        </div>
      </div>
      <Link href="/plans" className="btn btn-amber" style={{ padding: "8px 16px", whiteSpace: "nowrap" }}>
        Resubscribe
      </Link>
    </div>
  );
}
