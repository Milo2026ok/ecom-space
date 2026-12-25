import { test } from "node:test";
import assert from "node:assert/strict";
import api, { digest, Guard } from "../src/index";
import type { Entitlement } from "../src/entitlements";
const code = "ECOM-PRO-ABCD-EFGH-JKLM-NPQR";
async function setup() {
  const kv = new Map<string, string>();
  const hash = await digest(code);
  const row: Entitlement = {
    code_hash: hash,
    tier: "annual",
    status: "ACTIVE",
    expires_at: new Date(Date.now() + 172800000).toISOString(),
    revoked_at: null,
    synced_at: new Date().toISOString(),
  };
  const guards = new Map<string, Guard>();
  const files = new Set(
    Array.from({ length: 7 }, (_, i) => "v1/" + (108 + i) + ".zip"),
  );
  const env = {
    TICKET_SIGNING_SECRET: crypto.randomUUID(),
    PRO_ENTITLEMENTS: {
      get: async (k: string) =>
        k === "membership:" + hash ? JSON.stringify(row) : null,
    },
    QUCEKU_CLI_KV: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => {
        kv.set(k, v);
      },
    },
    GUARDS: {
      idFromName: (k: string) => k,
      get: (k: string) => {
        if (!guards.has(k)) {
          let n = 0;
          let chain = Promise.resolve();
          const state = {
            storage: {
              get: async () => n,
              put: async (_: string, v: number) => {
                n = v;
              },
              setAlarm: async () => {},
            },
            blockConcurrencyWhile: (fn: () => Promise<void>) =>
              (chain = chain.then(fn)),
          };
          guards.set(k, new Guard(state as unknown as DurableObjectState));
        }
        return guards.get(k);
      },
    },
    QUCEKU_PRO_BUCKET: {
      head: async (k: string) =>
        files.has(k)
          ? {
              customMetadata: { version: "1.2.0" },
              checksums: { sha256: new ArrayBuffer(32) },
            }
          : null,
      get: async (k: string) =>
        files.has(k) ? { body: new Response("zip:" + k).body } : null,
    },
  } as unknown as Parameters<typeof api.fetch>[1];
  const call = (
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ) =>
    api.fetch(
      new Request("https://api.test/v1/" + path, {
        method: body !== undefined ? "POST" : "GET",
        headers,
        body,
      }),
      env,
    );
  const login = (c = code, ip = "local") =>
    call(
      "auth/login",
      { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      JSON.stringify({ code: c }),
    );
  async function bearer() {
    const res = await login(" " + code.toLowerCase() + " ");
    assert.equal(res.status, 200);
    const data = await res.json<{
      token: string;
      tail: string;
      tokenExpiresAt: string;
    }>();
    assert.equal(data.tail, "****NPQR");
    assert.ok(Date.parse(data.tokenExpiresAt) <= Date.now() + 86400000);
    return { Authorization: "Bearer " + data.token };
  }
  return { call, login, bearer, row, kv, files };
}
test("health, origin allowlist, JSON only and no credentials in URL", async () => {
  const { call } = await setup();
  const res = await call("health", { Origin: "https://quceku.app" });
  assert.equal(
    res.headers.get("access-control-allow-origin"),
    "https://quceku.app",
  );
  assert.deepEqual(await res.json(), { ok: true, version: "1.0.0" });
  assert.equal(
    (await call("health", { Origin: "https://shop.quceku.app" })).status,
    403,
  );
  assert.equal((await call("auth/login?code=bad", {}, "")).status, 400);
  assert.equal((await call("auth/login", {}, code)).status, 415);
  assert.equal(
    (await call("auth/login", { "Content-Type": "application/json" }, "{"))
      .status,
    400,
  );
});
for (const tier of ["annual", "lifetime"] as const)
  test(tier + " status, manifest and redacted session/audit", async () => {
    const { call, row, bearer, kv, files } = await setup();
    row.tier = tier;
    if (tier === "lifetime") row.expires_at = null;
    const auth = await bearer();
    const status = await call("auth/status", auth);
    assert.equal(status.headers.get("cache-control"), "no-store");
    assert.equal((await status.json<{ tier: string }>()).tier, tier);
    const manifest = await call("pro/manifest", auth);
    const { packages } = await manifest.json<{
      packages: { cliSkill: number | null; sha256: string }[];
    }>();
    assert.deepEqual(
      packages.map((p) => p.cliSkill),
      [1, 2, 3, null, null, null, null],
    );
    assert.ok(packages.every((p) => p.sha256.length === 64));
    files.clear();
    assert.equal((await call("pro/manifest", auth)).status, 503);
    assert.ok([...kv.keys()].some((k) => k.startsWith("audit:")));
    assert.doesNotMatch(JSON.stringify([...kv]), /ECOM-PRO/i);
    assert.ok(!JSON.stringify([...kv]).includes(auth.Authorization.slice(7)));
  });
test("expired, revoked and stale projections fail closed on login and subsequent requests", async () => {
  const { call, row, login, bearer } = await setup();
  const auth = await bearer();
  row.status = "REVOKED";
  assert.equal((await login()).status, 403);
  row.status = "ACTIVE";
  row.revoked_at = new Date().toISOString();
  for (const path of ["auth/status", "pro/manifest", "pro/download/108"])
    assert.equal((await call(path, auth)).status, 403);
  row.revoked_at = null;
  row.expires_at = new Date(Date.now() - 1).toISOString();
  assert.equal((await login()).status, 403);
  row.synced_at = new Date(Date.now() - 301000).toISOString();
  assert.equal((await login()).status, 503);
  assert.equal((await call("pro/download/108", auth)).status, 503);
});
test("unregistered, demo, stock, query, store session, AI and admin credentials", async () => {
  const { login, call } = await setup();
  for (const c of [
    code.replace("ABCD", "AAAA"),
    "DEMO-ECOM-2026",
    "store_stock_codes-123",
    "query_token_abc",
    "store_sessions_abc",
    "ai_scoped_tokens_abc",
    "admin_token_abc",
  ]) {
    assert.equal((await login(c)).status, 401);
    assert.equal(
      (await call("pro/download/108", { Authorization: "Bearer " + c })).status,
      401,
    );
  }
});
test("per-IP and per-credential limits", async () => {
  const { login } = await setup();
  for (let i = 0; i < 5; i++) await login("fake", String(i));
  assert.equal((await login("FAKE", "other")).status, 429);
  for (let i = 0; i < 12; i++) await login("fake" + i);
  assert.equal((await login()).status, 429);
});
test("private stream, missing package, one-use ticket scoped to weapon and revocation", async () => {
  const { call, bearer, row, files } = await setup();
  const auth = await bearer();
  const path = "pro/download/108";
  assert.equal((await call(path)).status, 401);
  const res = await call(path, auth);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await res.text(), "zip:v1/108.zip");
  async function ticket() {
    const r = await call("pro/ticket/108", auth, "");
    const t = await r.json<{ ticket: string; expiresAt: string }>();
    assert.ok(Date.parse(t.expiresAt) <= Date.now() + 900000);
    return { Authorization: "Ticket " + t.ticket };
  }
  const one = await ticket();
  const forged =
    one.Authorization.slice(0, -1) +
    (one.Authorization.endsWith("a") ? "b" : "a");
  assert.equal((await call(path, { Authorization: forged })).status, 401);
  assert.equal((await call("pro/download/109", one)).status, 401);
  const pair = await Promise.all([call(path, one), call(path, one)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 401]);
  files.clear();
  assert.equal((await call(path, auth)).status, 404);
  const two = await ticket();
  row.status = "REVOKED";
  assert.equal((await call(path, two)).status, 403);
});
