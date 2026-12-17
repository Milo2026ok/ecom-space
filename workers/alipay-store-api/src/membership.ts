/**
 * 主站会员激活卡密（D1 持久化）
 * ---------------------------------------------------------------------------
 * 职责：
 *  - 会员订单自动签发：CSPRNG 生成高熵唯一卡密（ECOM-PRO-XXXX-XXXX-XXXX-XXXX），
 *    按 order_id 幂等落库 membership_codes；重复通知 / 并发查单只返回同一张卡密。
 *  - 兼容人工预导入 KV 库存：若 stock:<skuId> 中已有卡密，优先消费并登记到 D1。
 *  - 全额退款自动撤销：订单全额退款后将对应 D1 卡密置为 REVOKED（记录时间与原因）。
 *  - 线上兑换 POST /api/redeem：校验 D1 卡密存在且有效（未撤销 / 未过期），
 *    记录首次 redeemed_at、递增 redeem_count（重复兑换幂等回显），返回主站解锁页契约字段。
 *
 * 说明：
 *  - 会员订单沿用旧版 KV 订单（order:<orderNo>），不写入 store_orders；
 *    membership_codes 独立建表（迁移 0003），不改动既有 store_* 表。
 *  - 未绑定 D1（STORE_DB）时：自动签发 / 线上兑换 / 退款撤销不可用，
 *    保留旧版 KV 库存发码逻辑（self-test 无 D1 场景）。
 */

import type { D1Database, D1PreparedStatement, D1Result, Env, OrderRecord } from './types.ts';
import { ApiError } from './errors.ts';
import { withKeyLock } from './locks.ts';

export type MembershipTier = 'annual' | 'lifetime';
export type MembershipCodeStatus = 'ACTIVE' | 'REVOKED' | 'EXPIRED';
export type MembershipCodeSource = 'auto' | 'kv_stock';

export interface MembershipCodeRow {
  code: string;
  order_id: string;
  sku_id: string;
  tier: MembershipTier;
  status: MembershipCodeStatus;
  source: MembershipCodeSource;
  issued_at: string;
  expires_at: string | null;
  redeemed_at: string | null;
  last_redeemed_at: string | null;
  redeem_count: number;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface IssueMembershipCodeOptions {
  orderId: string;
  skuId: string;
  issuedAt?: string;
  /** 人工预导入 KV 库存中的卡密：优先登记该卡密（规范化 trim + 大写） */
  preferredCode?: string;
  source?: MembershipCodeSource;
}

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

/** 32 字符无歧义字母表（排除 I / O / 0 / 1）；256 可被 32 整除，byte & 31 均匀分布 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_GROUPS = 4;
const CODE_GROUP_LEN = 4;
const CODE_PREFIX = 'ECOM-PRO';
/** 规范自动签发格式：ECOM-PRO-XXXX-XXXX-XXXX-XXXX（16 位随机字符 = 80 bit 熵） */
const CANONICAL_CODE_RE = /^ECOM-PRO(?:-[A-HJ-NP-Z2-9]{4}){4}$/;
const MAX_CODE_LENGTH = 128;
/** 宽松校验：允许人工预导入卡密的常见字符集，但拒绝空白 / 控制字符 / 超长输入 */
const ACCEPTABLE_CODE_RE = /^[A-Z0-9][A-Z0-9._:-]{2,127}$/;
const AUTO_ISSUE_MAX_ATTEMPTS = 8;
const DEFAULT_MEMBER_DURATION_DAYS = 365;
const DEMO_UNLOCK_CODE = 'DEMO-ECOM-2026';

/** 主站解锁页下载清单（与 src/data/site-config.ts DEMO_UNLOCK_MANIFEST 字段完全对齐，去除演示文案） */
const FORMAL_DOWNLOADS = [
  {
    id: 'job-hunter-ops-pkg',
    title: 'job-hunter-ops · 三平台求职巡检工程包',
    version: 'v1.0.0',
    roleLabel: '全 5 岗通用',
    filename: 'job-hunter-ops-v1.0.0.zip',
    sizeLabel: '会员资料包',
    note: '含 11 个本地脚本、8 份 SOP、onboarding.mjs --demo 与离线自检 self-test.mjs',
  },
  {
    id: 'five-roles-early-sync',
    title: '五大岗位后续新增工具与表格更新通道',
    version: '持续同步',
    roleLabel: '全 5 岗会员权益',
    filename: '',
    sizeLabel: '随更新同步',
    note: '有效期内五大岗位新增工具与表格更新，具体领取方式请核对订单',
  },
];

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

export function isMembershipDbEnabled(env: Env | null | undefined): boolean {
  return Boolean(env && env.STORE_DB && typeof env.STORE_DB.prepare === 'function');
}

function requireMembershipDb(env: Env): D1Database {
  if (!isMembershipDbEnabled(env)) {
    throw new ApiError(500, 'MEMBERSHIP_DB_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  return env.STORE_DB as D1Database;
}

/** 是否主站会员订单：优先信任 bizType，兼容旧订单仅凭 pro-* SKU 判断 */
export function isMembershipOrder(
  order: Pick<OrderRecord, 'bizType' | 'skuId'> | null | undefined
): boolean {
  if (!order) return false;
  if (order.bizType === 'membership') return true;
  return typeof order.skuId === 'string' && order.skuId.startsWith('pro-');
}

export function resolveMembershipTier(skuId: string): MembershipTier {
  return skuId === 'pro-annual' ? 'annual' : 'lifetime';
}

function getMemberDurationDays(env: Env): number {
  const parsed = Number.parseInt(String(env.STORE_MEMBER_DURATION_DAYS ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
    return DEFAULT_MEMBER_DURATION_DAYS;
  }
  return parsed;
}

function addDaysIso(startIso: string, days: number): string {
  const startMs = Date.parse(startIso);
  const base = Number.isFinite(startMs) ? startMs : Date.now();
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
}

function normalizeCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

function isUniqueConstraintError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /unique|constraint/i.test(text);
}

function changesOf(result: D1Result | undefined): number {
  return Number(result?.meta?.changes ?? 0);
}

function dbLogError(context: string, error: unknown): void {
  console.error(`membership_codes ${context}失败:`, error instanceof Error ? error.message : error);
}

function dbStmt(env: Env, sql: string, ...params: unknown[]): D1PreparedStatement {
  return requireMembershipDb(env)
    .prepare(sql)
    .bind(...params);
}

async function dbFirst<T>(env: Env, sql: string, ...params: unknown[]): Promise<T | null> {
  try {
    return (await dbStmt(env, sql, ...params).first<T>()) ?? null;
  } catch (error) {
    dbLogError('查询', error);
    throw new ApiError(500, 'MEMBERSHIP_DB_ERROR', '激活卡密服务暂不可用，请稍后重试');
  }
}

async function dbRun(env: Env, sql: string, ...params: unknown[]): Promise<D1Result> {
  try {
    return await dbStmt(env, sql, ...params).run();
  } catch (error) {
    dbLogError('写入', error);
    throw new ApiError(500, 'MEMBERSHIP_DB_ERROR', '激活卡密服务暂不可用，请稍后重试');
  }
}

async function getCodeByOrderRaw(env: Env, orderId: string): Promise<MembershipCodeRow | null> {
  return dbFirst<MembershipCodeRow>(
    env,
    'SELECT * FROM membership_codes WHERE order_id = ? LIMIT 1',
    orderId
  );
}

async function getCodeByCodeRaw(env: Env, code: string): Promise<MembershipCodeRow | null> {
  return dbFirst<MembershipCodeRow>(
    env,
    'SELECT * FROM membership_codes WHERE code = ? LIMIT 1',
    code
  );
}

/* -------------------------------------------------------------------------- */
/* 卡密生成 / 脱敏 / 展示                                                      */
/* -------------------------------------------------------------------------- */

/** CSPRNG 生成高熵卡密：ECOM-PRO-XXXX-XXXX-XXXX-XXXX（80 bit 熵，使用 crypto.getRandomValues） */
export function generateMembershipCode(): string {
  const groups: string[] = [];
  for (let g = 0; g < CODE_GROUPS; g += 1) {
    const bytes = new Uint8Array(CODE_GROUP_LEN);
    crypto.getRandomValues(bytes);
    let group = '';
    for (let i = 0; i < CODE_GROUP_LEN; i += 1) {
      // 256 / 32 = 8，低位 5 bit 均匀无偏
      group += CODE_ALPHABET[bytes[i] & 31];
    }
    groups.push(group);
  }
  return `${CODE_PREFIX}-${groups.join('-')}`;
}

export function maskMembershipCode(rawCode: string): string {
  const code = normalizeCode(rawCode);
  if (!code) return '****';
  if (CANONICAL_CODE_RE.test(code)) {
    const groups = code.split('-');
    const last = groups[groups.length - 1];
    return `${groups[0]}-${groups[1]}-****-****-****-${last}`;
  }
  if (code.length <= 4) return '****';
  return `${code.slice(0, 2)}****${code.slice(-2)}`;
}

function planLabelForTier(tier: MembershipTier): string {
  return tier === 'annual' ? '年度会员 · 五大岗位权益' : '永久买断 · 五大岗位权益';
}

function formatExpiresAtLabel(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效';
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return expiresAt;
  // 以北京时间（UTC+8）自然日展示到期日
  const beijing = new Date(ms + 8 * 60 * 60 * 1000);
  const y = beijing.getUTCFullYear();
  const m = String(beijing.getUTCMonth() + 1).padStart(2, '0');
  const d = String(beijing.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d} 到期`;
}

/* -------------------------------------------------------------------------- */
/* 签发（幂等：按 order_id）                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 为会员订单签发 / 读取唯一激活卡密。
 * 幂等保证：
 *  - 先按 order_id 查询，已签发直接返回；
 *  - 依赖 membership_codes.order_id 唯一索引兜底跨 isolate 并发：唯一冲突后回读既有行；
 *  - 自动生成最多重试 8 次（卡密空间 32^16 ≈ 1.2e24，碰撞可忽略）。
 */
export async function issueMembershipCodeForOrder(
  env: Env,
  options: IssueMembershipCodeOptions
): Promise<MembershipCodeRow> {
  const orderId = String(options?.orderId ?? '').trim();
  if (!orderId) {
    throw new ApiError(500, 'INVALID_ORDER_ID', '缺少订单号，无法签发激活卡密');
  }
  const skuId = String(options?.skuId ?? '').trim() || 'pro-lifetime';
  requireMembershipDb(env);

  return withKeyLock(`membership-code-order:${orderId}`, async () => {
    const existing = await getCodeByOrderRaw(env, orderId);
    if (existing) return existing;

    const issuedAt = options.issuedAt || new Date().toISOString();
    const tier = resolveMembershipTier(skuId);
    const expiresAt = tier === 'annual' ? addDaysIso(issuedAt, getMemberDurationDays(env)) : null;
    const nowIso = new Date().toISOString();

    const insert = async (
      code: string,
      source: MembershipCodeSource
    ): Promise<{ row: MembershipCodeRow; inserted: boolean }> => {
      const db = requireMembershipDb(env);
      try {
        await db
          .prepare(
            `INSERT INTO membership_codes
              (code, order_id, sku_id, tier, status, source, issued_at, expires_at, redeemed_at, last_redeemed_at, redeem_count, revoked_at, revoke_reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, NULL, NULL, 0, NULL, NULL, ?, ?)`
          )
          .bind(code, orderId, skuId, tier, source, issuedAt, expiresAt, nowIso, nowIso)
          .run();
        return {
          inserted: true,
          row: {
            code,
            order_id: orderId,
            sku_id: skuId,
            tier,
            status: 'ACTIVE',
            source,
            issued_at: issuedAt,
            expires_at: expiresAt,
            redeemed_at: null,
            last_redeemed_at: null,
            redeem_count: 0,
            revoked_at: null,
            revoke_reason: null,
            created_at: nowIso,
            updated_at: nowIso,
          },
        };
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          // 并发场景：同订单已被另一请求签发，或卡密字符串全局碰撞
          const raced = await getCodeByOrderRaw(env, orderId);
          if (raced) return { inserted: false, row: raced };
          return { inserted: false, row: null as unknown as MembershipCodeRow };
        }
        dbLogError('签发', error);
        throw new ApiError(500, 'MEMBERSHIP_CODE_ISSUE_FAILED', '激活卡密签发失败，请稍后重试');
      }
    };

    // 1) 优先消费人工预导入 KV 库存中的卡密（兼容旧流程）；绝不把演示码登记为真实卡密
    const preferred = normalizeCode(options.preferredCode);
    if (
      preferred &&
      preferred !== DEMO_UNLOCK_CODE &&
      ACCEPTABLE_CODE_RE.test(preferred)
    ) {
      const result = await insert(preferred, 'kv_stock');
      if (result.row) return result.row;
      // preferred 卡密与其他订单碰撞：回退自动签发，绝不抢占或复用他人卡密
    }

    // 2) CSPRNG 自动签发唯一卡密
    for (let attempt = 0; attempt < AUTO_ISSUE_MAX_ATTEMPTS; attempt += 1) {
      const candidate = generateMembershipCode();
      const result = await insert(candidate, 'auto');
      if (result.row) return result.row;
    }
    throw new ApiError(500, 'MEMBERSHIP_CODE_ISSUE_FAILED', '激活卡密签发失败，请稍后重试');
  });
}

export async function getMembershipCodeByOrder(
  env: Env,
  orderId: string
): Promise<MembershipCodeRow | null> {
  if (!isMembershipDbEnabled(env)) return null;
  const id = String(orderId ?? '').trim();
  if (!id) return null;
  return getCodeByOrderRaw(env, id);
}

export async function getMembershipCodeByCode(
  env: Env,
  rawCode: string
): Promise<MembershipCodeRow | null> {
  if (!isMembershipDbEnabled(env)) return null;
  const code = normalizeCode(rawCode);
  if (!code) return null;
  return getCodeByCodeRaw(env, code);
}

/* -------------------------------------------------------------------------- */
/* 撤销（全额退款）                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 全额退款时撤销该订单对应的 D1 激活卡密（置 REVOKED 并记录 revoked_at / revoke_reason）。
 * 幂等：已撤销的卡密保留首次撤销时间与原因，不重复覆盖。无对应卡密时返回 null。
 */
export async function revokeMembershipCodeForOrder(
  env: Env,
  options: { orderId: string; reason?: string; revokedAt?: string }
): Promise<MembershipCodeRow | null> {
  const orderId = String(options?.orderId ?? '').trim();
  if (!orderId || !isMembershipDbEnabled(env)) return null;
  const reason = String(options?.reason ?? '').trim().slice(0, 256) || '订单全额退款，自动撤销激活卡密';

  return withKeyLock(`membership-code-order:${orderId}`, async () => {
    const existing = await getCodeByOrderRaw(env, orderId);
    if (!existing) return null;
    if (existing.status === 'REVOKED') return existing;
    const nowIso = options.revokedAt || new Date().toISOString();
    await dbRun(
      env,
      `UPDATE membership_codes
          SET status = 'REVOKED',
              revoked_at = COALESCE(revoked_at, ?),
              revoke_reason = COALESCE(revoke_reason, ?),
              updated_at = ?
        WHERE order_id = ? AND status <> 'REVOKED'`,
      nowIso,
      reason,
      nowIso,
      orderId
    );
    const fresh = await getCodeByOrderRaw(env, orderId);
    return fresh ?? { ...existing, status: 'REVOKED', revoked_at: nowIso, revoke_reason: reason, updated_at: nowIso };
  });
}

/* -------------------------------------------------------------------------- */
/* 线上兑换 POST /api/redeem                                                    */
/* -------------------------------------------------------------------------- */

export interface RedeemResult {
  ok: true;
  maskedCode: string;
  planLabel: string;
  tier: MembershipTier;
  skuId: string;
  expiresAt: string;
  expiresAtIso: string | null;
  redeemedAt: string;
  redeemCount: number;
  downloads: typeof FORMAL_DOWNLOADS;
}

/**
 * 校验并兑换主站激活卡密。
 * - 卡密不存在 → 404 CODE_NOT_FOUND
 * - 已撤销（全额退款）→ 403 CODE_REVOKED
 * - 已过期 → 410 CODE_EXPIRED
 * - 演示卡密 DEMO-ECOM-2026 永不当作真实兑换 → 400 DEMO_CODE_NOT_ACCEPTED
 * - 有效：首次写入 redeemed_at，redeem_count + 1，重复兑换幂等回显同一权益
 */
export async function redeemMembershipCode(env: Env, rawCode: unknown): Promise<RedeemResult> {
  if (typeof rawCode !== 'string') {
    if (rawCode === undefined || rawCode === null) {
      throw new ApiError(400, 'MISSING_CODE', '请输入卡密后再提交校验。');
    }
    throw new ApiError(400, 'INVALID_CODE', '卡密格式不正确，请核对后重试。');
  }
  const normalized = normalizeCode(rawCode);
  if (!normalized) {
    throw new ApiError(400, 'MISSING_CODE', '请输入卡密后再提交校验。');
  }
  if (normalized === DEMO_UNLOCK_CODE) {
    throw new ApiError(400, 'DEMO_CODE_NOT_ACCEPTED', '演示卡密仅用于页面预览，不能用于正式兑换，请使用订单发放的激活卡密。');
  }
  if (normalized.length > MAX_CODE_LENGTH || !ACCEPTABLE_CODE_RE.test(normalized)) {
    throw new ApiError(400, 'INVALID_CODE', '卡密格式不正确，请核对后重试。');
  }
  if (!isMembershipDbEnabled(env)) {
    throw new ApiError(503, 'REDEEM_NOT_CONFIGURED', '兑换服务尚未配置，请联系管理员核对订单。');
  }

  return withKeyLock(`membership-redeem:${normalized}`, async () => {
    const row = await getCodeByCodeRaw(env, normalized);
    if (!row) {
      throw new ApiError(404, 'CODE_NOT_FOUND', '卡密不存在，请核对后重试。');
    }
    if (row.status === 'REVOKED') {
      throw new ApiError(403, 'CODE_REVOKED', '该卡密已因订单退款被撤销，无法继续兑换。');
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresMs = row.expires_at ? Date.parse(row.expires_at) : Number.NaN;
    const isExpired = row.status === 'EXPIRED' || (Number.isFinite(expiresMs) && expiresMs <= nowMs);
    if (isExpired) {
      if (row.status === 'ACTIVE') {
        await dbRun(
          env,
          `UPDATE membership_codes SET status = 'EXPIRED', updated_at = ? WHERE code = ? AND status = 'ACTIVE'`,
          nowIso,
          normalized
        );
      }
      throw new ApiError(410, 'CODE_EXPIRED', '该卡密已过期，无法继续兑换。');
    }

    // 原子条件更新：仅 ACTIVE 可兑换；跨 isolate 并发撤销 / 过期由 status 条件兜底
    const updateResult = await dbRun(
      env,
      `UPDATE membership_codes
          SET redeemed_at = COALESCE(redeemed_at, ?),
              last_redeemed_at = ?,
              redeem_count = redeem_count + 1,
              updated_at = ?
        WHERE code = ? AND status = 'ACTIVE'`,
      nowIso,
      nowIso,
      nowIso,
      normalized
    );
    if (changesOf(updateResult) === 0) {
      const latest = await getCodeByCodeRaw(env, normalized);
      if (!latest) {
        throw new ApiError(404, 'CODE_NOT_FOUND', '卡密不存在，请核对后重试。');
      }
      if (latest.status === 'REVOKED') {
        throw new ApiError(403, 'CODE_REVOKED', '该卡密已因订单退款被撤销，无法继续兑换。');
      }
      if (latest.status === 'EXPIRED') {
        throw new ApiError(410, 'CODE_EXPIRED', '该卡密已过期，无法继续兑换。');
      }
      throw new ApiError(409, 'REDEEM_CONFLICT', '兑换状态冲突，请稍后重试。');
    }

    const fresh = (await getCodeByCodeRaw(env, normalized)) ?? row;
    const tier: MembershipTier = fresh.tier === 'annual' ? 'annual' : 'lifetime';
    return {
      ok: true,
      maskedCode: maskMembershipCode(fresh.code),
      planLabel: planLabelForTier(tier),
      tier,
      skuId: fresh.sku_id,
      expiresAt: formatExpiresAtLabel(fresh.expires_at),
      expiresAtIso: fresh.expires_at || null,
      redeemedAt: fresh.redeemed_at || nowIso,
      redeemCount: Number(fresh.redeem_count) || 1,
      downloads: FORMAL_DOWNLOADS,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* 健康检查（无敏感信息）                                                       */
/* -------------------------------------------------------------------------- */

export function getMembershipHealthInfo(env: Env): Record<string, unknown> {
  const dbEnabled = isMembershipDbEnabled(env);
  return {
    dbConfigured: dbEnabled,
    autoIssue: dbEnabled,
    redeemEnabled: dbEnabled,
    redeemPath: '/api/redeem',
    codeFormat: 'ECOM-PRO-XXXX-XXXX-XXXX-XXXX',
    demoCodeAccepted: false,
    membershipSkus: ['pro-annual', 'pro-lifetime', 'pro-lifetime-regular'],
  };
}
