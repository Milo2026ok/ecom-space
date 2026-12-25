import { Failure, projection, verify, type ProjectionKV } from "./entitlements";

interface Env {
  TICKET_SIGNING_SECRET: string;
  QUCEKU_CLI_KV: ProjectionKV & {
    put(
      key: string,
      value: string,
      options: { expirationTtl: number },
    ): Promise<void>;
  };
  PRO_ENTITLEMENTS: ProjectionKV;
  QUCEKU_PRO_BUCKET: Pick<R2Bucket, "head" | "get">;
  GUARDS: Pick<DurableObjectNamespace, "idFromName" | "get">;
}
const ids = ["108", "109", "110", "111", "112", "113", "114"];
const origins = new Set([
  "https://quceku.app",
  "http://localhost:4321",
  "http://127.0.0.1:4321",
  "http://localhost:8787",
  "http://127.0.0.1:8787",
]);
const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
export async function digest(value: string) {
  return hex(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

// KV is eventually consistent. Serialize increments and ticket consumption per key.
export class Guard {
  constructor(private state: DurableObjectState) {}
  async fetch() {
    return this.state.blockConcurrencyWhile(async () => {
      const storage = this.state.storage;
      const value = ((await storage.get<number>("count")) ?? 0) + 1;
      if (value === 1) await storage.setAlarm(Date.now() + 1800000);
      await storage.put("count", value);
      return Response.json(value);
    });
  }
  async alarm() {
    await this.state.storage.deleteAll();
  }
}
async function count(env: Env, key: string) {
  const stub = env.GUARDS.get(env.GUARDS.idFromName(key));
  const res = await stub.fetch("https://guard/count");
  const n = await res.json<number>();
  if (!res.ok || !Number.isSafeInteger(n) || n < 1)
    throw new Failure(503, "guard_unavailable");
  return n;
}
async function limit(env: Env, key: string, max: number) {
  const bucket = "rate:" + key + ":" + Math.floor(Date.now() / 60000);
  const n = await count(env, bucket);
  if (n > max) throw new Failure(429, "rate_limited");
  await env.QUCEKU_CLI_KV.put(bucket + ":" + n, String(n), {
    expirationTtl: 120,
  });
}
type Grant = { hash: string; tail: string; until: number; weaponId?: string };
async function signingKey(env: Env) {
  if (!env.TICKET_SIGNING_SECRET || env.TICKET_SIGNING_SECRET.length < 32)
    throw new Failure(503, "signing_unavailable");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.TICKET_SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
function signedData(nonce: string, raw: string) {
  return new TextEncoder().encode(nonce + "." + raw);
}
async function issue(env: Env, grant: Grant) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const k = (grant.weaponId ? "ticket:" : "session:") + (await digest(token));
  const raw = JSON.stringify(grant);
  const suffix = grant.weaponId
    ? "." +
      hex(
        await crypto.subtle.sign(
          "HMAC",
          await signingKey(env),
          signedData(token, raw),
        ),
      )
    : "";
  await env.QUCEKU_CLI_KV.put(k, raw, {
    expirationTtl: grant.weaponId ? 900 : 86400,
  });
  return token + suffix;
}
async function authenticate(req: Request, env: Env, id?: string) {
  const auth = req.headers.get("Authorization") ?? "";
  const match = /^(Bearer|Ticket) ([a-f0-9]{64})(?:\.([a-f0-9]{64}))?$/.exec(
    auth,
  );
  if (!match) throw new Failure(401, "unauthorized");
  const ticket = match[1] === "Ticket";
  if (ticket !== Boolean(match[3])) throw new Failure(401, "invalid_token");
  const key = (ticket ? "ticket:" : "session:") + (await digest(match[2]));
  const raw = await env.QUCEKU_CLI_KV.get(key);
  if (ticket && raw) {
    const signature = Uint8Array.from(match[3].match(/../g)!, (v) =>
      parseInt(v, 16),
    );
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        await signingKey(env),
        signature,
        signedData(match[2], raw),
      ))
    )
      throw new Failure(401, "invalid_signature");
  }
  const grant: Grant | null = raw ? JSON.parse(raw) : null;
  if (
    !grant ||
    !(grant.until > Date.now()) ||
    (ticket && (!id || grant.weaponId !== id))
  )
    throw new Failure(401, "invalid_token");
  const row = await verify(projection(env.PRO_ENTITLEMENTS), grant.hash);
  if (ticket && (await count(env, key)) !== 1)
    throw new Failure(401, "ticket_used");
  return { grant, row };
}
async function login(req: Request, env: Env) {
  if (
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new Failure(415, "json_required");
  const reader = req.body?.getReader();
  if (!reader) throw new Failure(400, "invalid_body");
  const decoder = new TextDecoder();
  let text = "",
    size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024) {
      await reader.cancel();
      throw new Failure(413, "body_too_large");
    }
    text += decoder.decode(value, { stream: true });
  }
  let data;
  try {
    data = JSON.parse(text + decoder.decode());
  } catch {
    throw new Failure(400, "invalid_json");
  }
  if (typeof data?.code !== "string" || Object.keys(data).length !== 1)
    throw new Failure(400, "code_required");
  const code = data.code.trim().toUpperCase();
  const hash = await digest(code);
  await limit(env, "code:" + hash, 5);
  if (!/^[A-Z0-9][A-Z0-9._:-]{2,127}$/.test(code) || code === "DEMO-ECOM-2026")
    throw new Failure(401, "invalid_credentials");
  const row = await verify(projection(env.PRO_ENTITLEMENTS), hash);
  const until = Math.min(
    Date.now() + 86400000,
    row.expires_at ? Date.parse(row.expires_at) : Infinity,
  );
  const tail = "****" + (code.length >= 8 ? code.slice(-4) : "");
  const token = await issue(env, { hash, tail, until });
  return Response.json({
    token,
    tokenExpiresAt: new Date(until).toISOString(),
    tail,
    tier: row.tier,
    expiresAt: row.expires_at,
  });
}
const objectKey = (id: string) => "v1/" + id + ".zip";
async function route(req: Request, env: Env, ip: string) {
  const { pathname, search } = new URL(req.url);
  if (search) throw new Failure(400, "query_not_allowed");
  const path = req.method + " " + pathname;
  if (path === "GET /v1/health")
    return Response.json({ ok: true, version: "1.0.0" });
  const isLogin = path === "POST /v1/auth/login";
  await limit(env, (isLogin ? "login:" : "read:") + ip, isLogin ? 12 : 90);
  if (isLogin) return login(req, env);
  const download = /^GET \/v1\/pro\/download\/(\d{3})$/.exec(path)?.[1];
  const ticket = /^POST \/v1\/pro\/ticket\/(\d{3})$/.exec(path)?.[1];
  if (
    !download &&
    !ticket &&
    path !== "GET /v1/auth/status" &&
    path !== "GET /v1/pro/manifest"
  )
    throw new Failure(404, "not_found");
  const { row, grant } = await authenticate(req, env, download);
  if (path === "GET /v1/auth/status")
    return Response.json({
      active: true,
      tier: row.tier,
      expiresAt: row.expires_at,
      tail: grant.tail,
      tokenExpiresAt: new Date(grant.until).toISOString(),
    });
  if (path === "GET /v1/pro/manifest") {
    const packages = await Promise.all(
      ids.map(async (weaponId, i) => {
        const file = await env.QUCEKU_PRO_BUCKET.head(objectKey(weaponId));
        const version = file?.customMetadata?.version;
        const checksum = file?.checksums.sha256;
        if (
          !version ||
          !/^\d+\.\d+\.\d+$/.test(version) ||
          checksum?.byteLength !== 32
        )
          throw new Failure(503, "release_incomplete");
        return {
          weaponId,
          version,
          sha256: hex(checksum),
          cliSkill: i < 3 ? i + 1 : null,
        };
      }),
    );
    return Response.json({ packages });
  }
  const id = (ticket ?? download)!;
  if (!ids.includes(id)) throw new Failure(404, "unknown_weapon");
  if (ticket) {
    const until = Math.min(grant.until, Date.now() + 900000);
    return Response.json({
      ticket: await issue(env, { ...grant, weaponId: id, until }),
      expiresAt: new Date(until).toISOString(),
    });
  }
  const file = await env.QUCEKU_PRO_BUCKET.get(objectKey(id));
  if (!file) throw new Failure(404, "package_missing");
  return new Response(file.body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="quceku-' + id + '.zip"',
    },
  });
}
export default {
  async fetch(req: Request, env: Env) {
    const origin = req.headers.get("Origin");
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      Vary: "Origin",
    });
    if (origin && !origins.has(origin))
      return Response.json(
        { error: "origin_denied" },
        { status: 403, headers },
      );
    if (origin) headers.set("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS") {
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type",
      );
      return new Response(null, { status: 204, headers });
    }
    const ip = await digest(
      (req.headers.get("CF-Connecting-IP") ?? "local") +
        ":" +
        Math.floor(Date.now() / 86400000),
    );
    let res: Response;
    try {
      res = await route(req, env, ip);
    } catch (e) {
      const err = e instanceof Failure ? e : new Failure(503, "unavailable");
      res = Response.json({ error: err.message }, { status: err.status });
    }
    headers.forEach((v, k) => res.headers.set(k, v));
    if (res.status === 429) res.headers.set("Retry-After", "60");
    if (new URL(req.url).pathname !== "/v1/health") {
      await env.QUCEKU_CLI_KV.put(
        "audit:" + crypto.randomUUID(),
        JSON.stringify({
          at: Date.now(),
          ip: ip.slice(0, 12),
          status: res.status,
        }),
        { expirationTtl: 604800 },
      ).catch(() => {});
    }
    return res;
  },
};
