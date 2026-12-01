import { NextResponse, type NextRequest } from "next/server";

/**
 * Enforce permanent HTTPS (308) when a reverse proxy forwards plain HTTP
 * (`x-forwarded-proto: http`) for public hosts. Exempts internal healthchecks
 * and local development hostnames.
 */
export function middleware(req: NextRequest) {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const rawHost = (
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim() ||
    ""
  );
  const hostname = rawHost.split(":")[0].toLowerCase();

  if (
    proto === "http" &&
    hostname &&
    hostname !== "localhost" &&
    hostname !== "127.0.0.1" &&
    !hostname.endsWith(".local") &&
    req.nextUrl.pathname !== "/api/health"
  ) {
    const dest = `https://${rawHost}${req.nextUrl.pathname}${req.nextUrl.search}`;
    return NextResponse.redirect(dest, 308);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
