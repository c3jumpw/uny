// The prompt shown on Admin → Backend map ("Update this map with an AI").
// Paste it into Claude (or any AI that can read the repo) after a change
// to how UnyBase is wired: it re-checks the code and the live setup and
// edits src/lib/backendMap.json, then the build check confirms the routes
// and settings still match. Keep it in step with scripts/check-backend-map.mjs.
//
// Written without backticks or a dollar-brace so it can live in a
// template literal.

export function buildUpdatePrompt(meta: { checkedOn: string; commit: string }): string {
  return `# Update the UnyBase backend map

The page Admin > Backend map draws one file: app/src/lib/backendMap.json, in the repo c3jumpw/uny (UnyBase is the folder app/). It was last checked on ${meta.checkedOn} at commit ${meta.commit}. Bring that file back in line with what the code and the live setup do now. Change only that file, plus the change log entry in step 6.

## 1. Read the map

Open app/src/lib/backendMap.json. It holds:
- meta: title, summary, checkedOn (YYYY-MM-DD) and commit (short hash of main when you checked).
- zones and nodes: the boxes. Each has an id and x, y, w, h in canvas units (the canvas is 1920 wide). A node also has a kind (plain, vercel, supabase or outside), a title and a short text.
- edges: arrows between box ids, with the side each one leaves and enters (top, right, bottom, left), an optional label, and dashed: true for anything that runs on a schedule.
- notes: the "Good to know" box.
- routes: one line for every file at app/src/app/api/**/route.ts (who may call it, what it uses, what it calls out to).
- settings: every setting NAME the app reads, with its state in Vercel. Never a value.

## 2. Check it against the code

From the repo root, compare the JSON with:
- Every route: find app/src/app/api -name route.ts. For each one, who may call it (app/src/middleware.ts public paths, getUserRole checks, CRON_SECRET, tokens, keys), which tables and functions it uses (.from(" and .rpc(") and what it calls out to (fetch, Resend, systeme.io).
- Settings: grep -rhoE "process\\.env\\.[A-Z0-9_]+" app/src, plus the emailsFromEnv("...") calls in app/src/lib/admin.ts. Ignore NODE_ENV and the sample code inside app/src/lib/builderPrompt.ts.
- Scheduling and routing: app/vercel.json (crons) and app/src/middleware.ts.
- Database: app/supabase/migrations, for new tables, functions, triggers and policies.
- The other projects in the repo that share the Supabase project: unywebs-main-site, unywebs-admin and unybase (the product site). What do they read, write and link to?

## 3. Check the live setup, if your tools can reach it

- Vercel (team c3-jumpw): the projects, their domains, the latest production deployment, and the NAMES of the settings on unybase-app-v2. Never read or write a value.
- Supabase (project uwomibcrrrahucqtsvte, named uny-tools): tables, functions and who can run them, triggers, storage buckets, edge functions and extensions (is pg_cron installed?).
- systeme.io, Resend and the Supabase Auth email settings can only be seen in their dashboards. If you cannot open them, leave those lines alone and say so.

Do not guess. If you could not check something, keep the old line and add "not checked on <date>" to its text.

## 4. Edit the file

- Keep every existing id. Add a box only for a real new part, and delete one only when the part is gone, together with its arrows.
- One or two sentences per box. Names only, never secrets: no keys, tokens, passwords, customer names or customer email addresses.
- Keep the layout tidy. Boxes must not overlap. Leave 24 units between neighbours and about 64 where an arrow runs between two boxes. If a box needs more room, make it bigger and move what is beside it.
- Make routes and settings match step 2 exactly. The build checks this.
- Set meta.checkedOn to today's date and meta.commit to the short hash of main.

## 5. Check your work

From app/: run npm run check:map and fix everything it reports. Then run npm run check:guide.

## 6. Log it

Append one entry at the end of app/src/lib/changelog.json (never edit past entries): id YYYY-MM-DD-backend-map-refresh, type "improved", area "Admin", audiences ["internal"], title "Backend map refreshed", and a summary, in plain words, of what changed on the map.

When you are done, tell me what changed and anything you could not check.
`;
}
