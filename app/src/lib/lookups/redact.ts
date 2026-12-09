// Hides anything that looks like a key, token or password before a
// lookup or explorer answer leaves the server, and again before
// "Copy for chat" puts it on the clipboard. Lookups only ask for names
// and IDs, so this is a second line of defence, not the first.
//
// Pure functions, safe in the browser.

export const HIDDEN = "[hidden]";

// Field names whose string values are never shown.
const SECRET_FIELD =
  /(secret|token|password|passwd|passphrase|api[-_]?key|apikey|private[-_]?key|authorization|cookie|credential|signing[-_]?key|session[-_]?key|access[-_]?key|refresh)/i;

// Strings that look like a known kind of key wherever they appear.
const TOKEN_PATTERNS: RegExp[] = [
  /\bunyc_(at|rt|code)_[A-Za-z0-9_-]{20,}/g, // UnyBase connector tokens
  /\bpk_\d+_[A-Za-z0-9]{16,}\b/g, // ClickUp personal token
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsb_(secret|publishable)_[A-Za-z0-9_-]{10,}/g, // Supabase keys
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWTs
  /\b[sr]k_(live|test)_[A-Za-z0-9]{10,}\b/g, // Stripe-style
  /\bre_[A-Za-z0-9_]{20,}\b/g, // Resend
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/g,
  /\/integrations\/deploy\/[^/\s"']+\/[^/\s"'?]+/g, // Vercel deploy hook URLs
];

// Secret-looking query parameters inside URLs: keep the name, hide the value.
const URL_SECRET_PARAM = /([?&](?:access_token|token|api_key|apikey|key|secret|signature|sig|password)=)[^&\s"'#]+/gi;

const JSON_SECRET_FIELD =
  /("[^"\n]*?(?:secret|token|password|passwd|passphrase|api[-_]?key|apikey|private[-_]?key|authorization|cookie|credential)[^"\n]*"\s*:\s*)"(?:[^"\\\n]|\\.)+"/gi;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactText(text: string, secrets: Array<string | null | undefined> = []): { text: string; hidden: number } {
  let hidden = 0;
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 8) continue;
    for (const form of new Set([s, encodeURIComponent(s)])) {
      const re = new RegExp(escapeRe(form), "g");
      out = out.replace(re, () => {
        hidden++;
        return HIDDEN;
      });
    }
  }
  for (const re of TOKEN_PATTERNS) {
    out = out.replace(re, () => {
      hidden++;
      return HIDDEN;
    });
  }
  out = out.replace(URL_SECRET_PARAM, (_m, keep: string) => {
    hidden++;
    return `${keep}${HIDDEN}`;
  });
  out = out.replace(CONN_PASSWORD, (_m, keep: string) => {
    hidden++;
    return `${keep}${HIDDEN}@`;
  });
  // "secret_field": "value" inside text that isn't parsed as JSON.
  out = out.replace(JSON_SECRET_FIELD, (m, keep: string) => {
    if (m.endsWith(`"${HIDDEN}"`)) return m;
    hidden++;
    return `${keep}"${HIDDEN}"`;
  });
  return { text: out, hidden };
}

// postgres://user:PASSWORD@host → postgres://user:[hidden]@host
const CONN_PASSWORD = /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?):\/\/[^:@\/\s]+:)[^@\/\s]+@/gi;

export function redactJson(value: unknown, secrets: Array<string | null | undefined> = []): { value: unknown; hidden: number } {
  let hidden = 0;

  function walk(v: unknown, fieldName: string | null): unknown {
    if (typeof v === "string") {
      if (fieldName && SECRET_FIELD.test(fieldName) && v.length > 0) {
        hidden++;
        return HIDDEN;
      }
      const r = redactText(v, secrets);
      hidden += r.hidden;
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, fieldName));
    if (v && typeof v === "object") {
      const obj = v as Record<string, unknown>;
      // Environment-variable shaped objects ({ key, value, ... }), as
      // Vercel returns inside project data: the value is the secret.
      const envShaped = typeof obj.key === "string" && "value" in obj;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(obj)) {
        if (envShaped && (k === "value" || k === "vsmValue" || k === "legacyValue") && x !== null && x !== "") {
          hidden++;
          out[k] = HIDDEN;
          continue;
        }
        out[k] = walk(x, k);
      }
      return out;
    }
    return v;
  }

  return { value: walk(value, null), hidden };
}
