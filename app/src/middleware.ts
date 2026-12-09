import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Paths that don't require an auth session. Anything else redirects to /login.
const PUBLIC_PATHS = [
  "/login",
  "/signup",
  "/start",
  "/auth/callback",
  "/forgot-password",
  "/reset-password",
  "/guide",
];

// Paths where a logged-in user should be sent to /dashboard instead.
// /reset-password is deliberately absent: the recovery link signs
// the user in before they set a new password, so redirecting authed
// users away from it would break the entire flow.
const REDIRECT_IF_AUTHED = ["/login", "/signup", "/start"];

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic =
    pathname === "/" ||
    PUBLIC_PATHS.some((p) => pathname.startsWith(p)) ||
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/cron/");

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    if (pathname.startsWith("/connect/")) {
      // The Claude connector's approve link carries the whole OAuth
      // request in its query, so it has to survive the trip through login.
      url.search = "";
      url.searchParams.set("next", pathname + request.nextUrl.search);
    } else {
      url.searchParams.set("next", pathname);
    }
    return NextResponse.redirect(url);
  }

  if (user && REDIRECT_IF_AUTHED.some((p) => pathname === p)) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except static assets, the image optimizer, the
    // licence check client apps call (public, high-volume, no session),
    // and the Claude connector's endpoints, which use their own OAuth
    // tokens rather than a browser session.
    "/((?!_next/static|_next/image|favicon.ico|api/license/|api/mcp|api/oauth/|\\.well-known/|license\\.js$|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)",
  ],
};
