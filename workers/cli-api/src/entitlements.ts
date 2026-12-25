export interface Entitlement {
  code_hash: string;
  tier: "annual" | "lifetime";
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
  expires_at: string | null;
  revoked_at: string | null;
  synced_at: string;
}
export interface EntitlementStore {
  find(hash: string): Promise<Entitlement | null>;
}
export interface ProjectionKV {
  get(key: string): Promise<string | null>;
}
export function projection(kv: ProjectionKV): EntitlementStore {
  return {
    async find(hash) {
      const raw = await kv.get("membership:" + hash);
      return raw === null ? null : JSON.parse(raw);
    },
  };
}
// Optional read-only adapter for a separate projection database.
export function selectOnly(db: Pick<D1Database, "prepare">): EntitlementStore {
  return {
    find: (hash) =>
      db
        .prepare(
          "SELECT code_hash,tier,status,expires_at,revoked_at,synced_at FROM pro_entitlements WHERE code_hash = ? LIMIT 1",
        )
        .bind(hash)
        .first<Entitlement>(),
  };
}
export class Failure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function verify(store: EntitlementStore, hash: string) {
  const row = await store.find(hash);
  if (!row) throw new Failure(401, "invalid_credentials");
  const age = Date.now() - Date.parse(row.synced_at);
  if (
    row.code_hash !== hash ||
    !Number.isFinite(age) ||
    age < -30000 ||
    age > 300000
  )
    throw new Failure(503, "projection_unavailable");
  if (row.revoked_at !== null || row.status === "REVOKED")
    throw new Failure(403, "revoked");
  if (row.status !== "ACTIVE" || !["annual", "lifetime"].includes(row.tier))
    throw new Failure(403, "inactive");
  if (
    !(row.tier === "lifetime" && row.expires_at === null) &&
    !(
      typeof row.expires_at === "string" &&
      Date.parse(row.expires_at) > Date.now()
    )
  )
    throw new Failure(403, "expired");
  return row;
}
