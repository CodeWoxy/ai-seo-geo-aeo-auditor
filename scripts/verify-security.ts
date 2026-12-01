/**
 * Plan 03 acceptance smoke test: SSRF guard matrix + AES-256-GCM crypto.
 * Run with: npx -y tsx scripts/verify-security.ts
 */
import {
  guardUrl,
  isGuardableHttpUrl,
  UnsafeUrlError,
} from "../src/security/urlGuard";
import { decryptSecret, encryptSecret, maskKey } from "../src/security/crypto";

let failures = 0;

function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`PASS: ${msg}`);
  } else {
    failures += 1;
    console.error(`FAIL: ${msg}`);
  }
}

async function expectReject(input: string, expectedCode: string): Promise<void> {
  try {
    await guardUrl(input);
    check(false, `guardUrl rejects ${input} (${expectedCode}) — but it resolved`);
  } catch (err) {
    const ok = err instanceof UnsafeUrlError && err.code === expectedCode;
    check(
      ok,
      `guardUrl rejects ${input} (${expectedCode})${ok ? "" : ` — got ${String(err)}`}`,
    );
  }
}

async function main(): Promise<void> {
  // --- SSRF rejection matrix -------------------------------------------------
  await expectReject("http://127.0.0.1:3000", "PRIVATE_IP");
  await expectReject("http://localhost", "PRIVATE_HOST");
  await expectReject("http://169.254.169.254", "PRIVATE_IP"); // cloud metadata
  await expectReject("http://10.0.0.5", "PRIVATE_IP");
  await expectReject("http://192.168.1.1", "PRIVATE_IP");
  await expectReject("http://172.16.0.9", "PRIVATE_IP");
  await expectReject("http://[::1]/", "PRIVATE_IP");
  await expectReject("http://[fe80::1]/", "PRIVATE_IP");
  await expectReject("http://[fc00::1]/", "PRIVATE_IP");
  await expectReject("http://[::ffff:127.0.0.1]/", "PRIVATE_IP");
  await expectReject("ftp://example.com", "BAD_SCHEME");
  await expectReject("file:///etc/passwd", "BAD_SCHEME");
  await expectReject("https://user:pass@example.com", "BAD_CREDENTIALS");

  // --- Accepted public targets ----------------------------------------------
  const ipLiteral = await guardUrl("https://1.1.1.1/path#frag");
  check(
    ipLiteral.normalized === "https://1.1.1.1/path",
    "normalizes URL and strips the fragment",
  );
  check(
    ipLiteral.resolvedIps.length === 1 && ipLiteral.resolvedIps[0] === "1.1.1.1",
    "returns resolved IPs for connection pinning",
  );
  check(ipLiteral.port === "443", "defaults the port for https");

  try {
    const dnsGuarded = await guardUrl("https://example.com");
    check(
      dnsGuarded.resolvedIps.length >= 1,
      "guardUrl resolves a public hostname (example.com)",
    );
  } catch (err) {
    check(false, `guardUrl resolves a public hostname (example.com) — ${String(err)}`);
  }

  check(
    isGuardableHttpUrl("https://example.com"),
    "isGuardableHttpUrl accepts public https",
  );
  check(
    !isGuardableHttpUrl("http://localhost"),
    "isGuardableHttpUrl rejects localhost",
  );
  check(!isGuardableHttpUrl("ftp://example.com"), "isGuardableHttpUrl rejects ftp");

  // --- Crypto ---------------------------------------------------------------
  const secret = "sk-abc1234567890xyz9f2a";
  const payload = encryptSecret(secret);
  check(payload.split(":").length === 3, "payload has iv:authTag:ciphertext shape");
  check(decryptSecret(payload) === secret, "encrypt/decrypt round-trips");

  const payload2 = encryptSecret(secret);
  check(
    payload2 !== payload && decryptSecret(payload2) === secret,
    "uses a random IV per encryption",
  );

  const unicode = "ключ-🔑-secret";
  check(
    decryptSecret(encryptSecret(unicode)) === unicode,
    "unicode plaintext round-trips",
  );

  const parts = payload.split(":");
  const tamperedBytes = Buffer.from(parts[2], "base64url");
  tamperedBytes[0] = tamperedBytes[0] ^ 0xff;
  const tampered = `${parts[0]}:${parts[1]}:${tamperedBytes.toString("base64url")}`;
  let tamperThrew = false;
  try {
    decryptSecret(tampered);
  } catch {
    tamperThrew = true;
  }
  check(tamperThrew, "tampered ciphertext throws (GCM auth failure)");

  check(
    maskKey(secret) === "sk-…9f2a",
    `maskKey returns first3…last4 (got "${maskKey(secret)}")`,
  );

  if (failures > 0) {
    console.error(`\n${failures} check(s) FAILED.`);
    process.exit(1);
  }
  console.log("\nAll plan-03 security checks passed.");
}

void main();
