import dns from "node:dns";
import net from "node:net";

export type UnsafeUrlCode =
  | "BAD_SCHEME"
  | "BAD_CREDENTIALS"
  | "PRIVATE_HOST"
  | "PRIVATE_IP"
  | "DNS_FAILED";

/**
 * Thrown for any URL that must not be fetched. Messages are safe to show users;
 * never surface stack traces or resolved internals to the client.
 */
export class UnsafeUrlError extends Error {
  readonly code: UnsafeUrlCode;

  constructor(code: UnsafeUrlCode, message: string) {
    super(message);
    this.name = "UnsafeUrlError";
    this.code = code;
  }
}

export type GuardedUrl = {
  /** Fully normalized URL (fragment stripped, credentials rejected). */
  normalized: string;
  /** Lowercased hostname without IPv6 brackets or trailing dot. */
  host: string;
  /** Every resolved address; connection layers pin to these (DNS-rebinding mitigation). */
  resolvedIps: string[];
  /** Effective port ("80" / "443" when defaulted). */
  port: string;
};

const SAFE_MESSAGES: Record<UnsafeUrlCode, string> = {
  BAD_SCHEME: "Only http:// and https:// URLs are allowed.",
  BAD_CREDENTIALS: "URLs with embedded credentials are not allowed.",
  PRIVATE_HOST: "Private or internal hostnames are not allowed.",
  PRIVATE_IP: "Private/internal IP addresses are not allowed.",
  DNS_FAILED: "Could not resolve the hostname.",
};

const PRIVATE_HOSTNAMES = new Set(["localhost", "metadata"]);
const PRIVATE_HOST_SUFFIXES = [".localhost", ".local", ".internal"];

function stripHostDecorations(rawHostname: string): string {
  return rawHostname
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
}

function isBlockedHostname(host: string): boolean {
  if (!host) return true;
  if (PRIVATE_HOSTNAMES.has(host)) return true;
  return PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** RFC1918 + loopback + link-local + metadata + CGNAT + multicast/reserved/doc ranges. */
function isBlockedIpv4(ip: string): boolean {
  const octets = ip.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true; // unparseable → treat as blocked
  }
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 (wildcard / this-network)
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local + 169.254.169.254 metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast (224/4) + reserved (240/4) + broadcast 255.255.255.255
  return false;
}

/** Parse an IPv6 literal into a 128-bit BigInt, or null when unparseable. */
function ipv6ToBigInt(raw: string): bigint | null {
  let ip = stripHostDecorations(raw);
  const zoneIndex = ip.indexOf("%");
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);
  if (net.isIP(ip) !== 6) return null;

  // Fold an embedded IPv4 tail (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) into two hex groups.
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = tail.split(".").map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tailGroups = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tailGroups.length;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [
    ...head,
    ...(halves.length === 2 ? Array<string>(missing).fill("0") : []),
    ...tailGroups,
  ];
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const group of groups) {
    const n = parseInt(group, 16);
    if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
    value = (value << 16n) | BigInt(n);
  }
  return value;
}

function isBlockedIpv6(raw: string): boolean {
  const value = ipv6ToBigInt(raw);
  if (value === null) return true; // unparseable → treat as blocked
  if (value === 0n) return true; // :: unspecified
  if (value === 1n) return true; // ::1 loopback

  const top96 = value >> 32n;
  if (top96 === 0xffffn) {
    // ::ffff:a.b.c.d — judge the embedded IPv4
    const v4 = Number(value & 0xffffffffn);
    return isBlockedIpv4(
      `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`,
    );
  }
  if (top96 === 0x64ff9bn) return true; // 64:ff9b::/96 NAT64
  if (top96 === 0n) {
    // IPv4-compatible ::a.b.c.d — judge the embedded IPv4
    const v4 = Number(value & 0xffffffffn);
    return isBlockedIpv4(
      `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`,
    );
  }
  if (value >> 118n === 0x3fan) return true; // fe80::/10 link-local
  if (value >> 121n === 0x7en) return true; // fc00::/7 ULA
  if (value >> 120n === 0xffn) return true; // ff00::/8 multicast
  return false;
}

/**
 * Validate and normalize a URL that the app is about to fetch.
 * Throws `UnsafeUrlError` for any scheme, host, or resolved address that must not be reached.
 */
export async function guardUrl(input: string): Promise<GuardedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new UnsafeUrlError(
      "BAD_SCHEME",
      "Enter a valid absolute URL (including http:// or https://).",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError("BAD_SCHEME", SAFE_MESSAGES.BAD_SCHEME);
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError("BAD_CREDENTIALS", SAFE_MESSAGES.BAD_CREDENTIALS);
  }
  parsed.hash = "";

  const host = stripHostDecorations(parsed.hostname);
  if (!host) {
    throw new UnsafeUrlError("PRIVATE_HOST", "The URL has no hostname.");
  }

  const resolvedIps: string[] = [];
  const ipVersion = net.isIP(host);

  if (ipVersion === 4) {
    if (isBlockedIpv4(host)) {
      throw new UnsafeUrlError("PRIVATE_IP", SAFE_MESSAGES.PRIVATE_IP);
    }
    resolvedIps.push(host);
  } else if (ipVersion === 6) {
    if (isBlockedIpv6(host)) {
      throw new UnsafeUrlError("PRIVATE_IP", SAFE_MESSAGES.PRIVATE_IP);
    }
    resolvedIps.push(host);
  } else {
    if (isBlockedHostname(host)) {
      throw new UnsafeUrlError("PRIVATE_HOST", SAFE_MESSAGES.PRIVATE_HOST);
    }
    let addresses: dns.LookupAddress[];
    try {
      addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new UnsafeUrlError("DNS_FAILED", SAFE_MESSAGES.DNS_FAILED);
    }
    if (addresses.length === 0) {
      throw new UnsafeUrlError("DNS_FAILED", SAFE_MESSAGES.DNS_FAILED);
    }
    for (const addr of addresses) {
      const blocked =
        addr.family === 4
          ? isBlockedIpv4(addr.address)
          : isBlockedIpv6(addr.address);
      if (blocked) {
        throw new UnsafeUrlError("PRIVATE_IP", SAFE_MESSAGES.PRIVATE_IP);
      }
      resolvedIps.push(addr.address);
    }
  }

  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return { normalized: parsed.href, host, resolvedIps, port };
}

/** Cheap synchronous pre-check for UI hints — no DNS, no network. */
export function isGuardableHttpUrl(input: string): boolean {
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = stripHostDecorations(parsed.hostname);
    if (!host) return false;
    const ipVersion = net.isIP(host);
    if (ipVersion === 4) return !isBlockedIpv4(host);
    if (ipVersion === 6) return !isBlockedIpv6(host);
    return !isBlockedHostname(host);
  } catch {
    return false;
  }
}
