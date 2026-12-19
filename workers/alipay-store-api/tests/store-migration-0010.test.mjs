#!/usr/bin/env node
/**
 * 0010_store_accounts_cart.sql 迁移专项自测：
 * - 0001–0010 全量迁移在全新库顺序执行成功
 * - 新表 / 新列 / 索引 / 默认设置齐全
 * - 0001–0009 存量库原地升级 0010 后数据无损、新列默认值正确、已有设置不被覆盖
 * - 非 ALTER 语句可重复执行（幂等），ALTER 重复执行报错（D1 每迁移仅执行一次）
 * - 关键 CHECK / UNIQUE / PRIMARY KEY 约束生效
 */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  MIGRATIONS,
  PRE_0010_SQL,
  FULL_SQL,
  SqliteD1,
  makeEnv,
  seedOnlineProduct,
  createAndPayOnline,
} from './store-v2-test-helpers.mjs';

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 10).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

section('1. 全新库 0001–0010 全量迁移');

await test('0001–0010 顺序执行成功且无破坏性 DROP/DELETE/TRUNCATE', async () => {
  assert.doesNotMatch(MIGRATIONS['0010'], /\b(DROP|DELETE|TRUNCATE)\b/i);
  const db = new SqliteD1(FULL_SQL);
  const tables = db.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
  for (const expected of [
    'store_users',
    'store_sessions',
    'store_auth_events',
    'store_email_codes',
    'store_cart_items',
    'store_order_items',
    'store_product_content',
    'store_tutorials',
  ]) {
    assert.ok(tables.includes(expected), `缺少表 ${expected}`);
  }
});

await test('0010 新增列存在：store_products / store_order_access / store_orders', async () => {
  const db = new SqliteD1(FULL_SQL);
  const productCols = db.rows('PRAGMA table_info(store_products)').map((r) => r.name);
  for (const col of ['purchase_mode', 'delivery_label', 'tutorial_slug']) {
    assert.ok(productCols.includes(col), `store_products 缺少 ${col}`);
  }
  const accessCols = db.rows('PRAGMA table_info(store_order_access)').map((r) => r.name);
  for (const col of ['user_id', 'claim_source', 'claimed_at']) {
    assert.ok(accessCols.includes(col), `store_order_access 缺少 ${col}`);
  }
  const orderCols = db.rows('PRAGMA table_info(store_orders)').map((r) => r.name);
  for (const col of ['item_count', 'checkout_source']) {
    assert.ok(orderCols.includes(col), `store_orders 缺少 ${col}`);
  }
});

await test('0010 索引齐全', async () => {
  const db = new SqliteD1(FULL_SQL);
  const indexes = db.rows("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name);
  for (const idx of [
    'idx_store_users_status',
    'idx_store_sessions_user',
    'idx_store_sessions_expires',
    'idx_store_auth_events_created',
    'idx_store_auth_events_email',
    'idx_store_email_codes_lookup',
    'idx_store_cart_items_user',
    'idx_store_order_items_sku',
    'idx_store_order_items_order',
    'idx_store_tutorials_active',
    'idx_store_order_access_user',
  ]) {
    assert.ok(indexes.includes(idx), `缺少索引 ${idx}`);
  }
});

await test('默认设置齐全（6 项）', async () => {
  const db = new SqliteD1(FULL_SQL);
  const map = Object.fromEntries(db.rows('SELECT key, value_json FROM store_settings').map((r) => [r.key, r.value_json]));
  assert.equal(map.store_accounts_enabled, 'true');
  assert.equal(map.guest_checkout_enabled, 'true');
  assert.equal(map.cart_max_skus, '20');
  assert.equal(map.cart_max_qty_per_sku, '20');
  assert.equal(map.store_tutorials_enabled, 'true');
  assert.equal(map.member_quota_count_mode, '"order"');
});

section('2. 存量库 0001–0009 原地升级 0010');

await test('存量商品/订单/查单凭据保留，新列取默认值，已有设置不被覆盖', async () => {
  const db = new SqliteD1(PRE_0010_SQL);
  // 商家自定义设置 + 预先存在的同名设置
  db.db
    .prepare('INSERT INTO store_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run('store_accounts_enabled', 'false', '2026-01-01T00:00:00.000Z');
  const env = makeEnv({ STORE_DB: db });
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  const { created, paid } = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'legacy@example.com',
    queryPin: 'L3g4',
  });
  assert.equal(paid.status, 'PAID');

  const beforeProduct = db.row("SELECT * FROM store_products WHERE sku_id = 'chatgpt-plus'");
  const beforeOrder = db.row('SELECT * FROM store_orders WHERE order_id = ?', created.orderNo);
  const beforeAccess = db.row('SELECT * FROM store_order_access WHERE order_id = ?', created.orderNo);
  assert.ok(beforeProduct && beforeOrder && beforeAccess);

  // 原地执行 0010
  await db.exec(MIGRATIONS['0010']);

  const afterProduct = db.row("SELECT * FROM store_products WHERE sku_id = 'chatgpt-plus'");
  assert.equal(afterProduct.price_cents, beforeProduct.price_cents);
  assert.equal(afterProduct.member_price_cents, beforeProduct.member_price_cents);
  assert.equal(afterProduct.purchase_mode, 'guest');
  assert.equal(afterProduct.delivery_label, '');
  assert.equal(afterProduct.tutorial_slug, null);

  const afterOrder = db.row('SELECT * FROM store_orders WHERE order_id = ?', created.orderNo);
  assert.equal(afterOrder.status, 'PAID');
  assert.equal(afterOrder.amount_cents, beforeOrder.amount_cents);
  assert.equal(afterOrder.item_count, 1);
  assert.equal(afterOrder.checkout_source, 'single');

  const afterAccess = db.row('SELECT * FROM store_order_access WHERE order_id = ?', created.orderNo);
  assert.equal(afterAccess.buyer_contact_norm, beforeAccess.buyer_contact_norm);
  assert.equal(afterAccess.user_id, null);
  assert.equal(afterAccess.claim_source, null);
  assert.equal(afterAccess.claimed_at, null);

  // 已有 store_accounts_enabled=false 不被 INSERT OR IGNORE 覆盖，缺失项补默认
  const setting = db.row("SELECT value_json FROM store_settings WHERE key = 'store_accounts_enabled'");
  assert.equal(setting.value_json, 'false');
  const guestSetting = db.row("SELECT value_json FROM store_settings WHERE key = 'guest_checkout_enabled'");
  assert.equal(guestSetting.value_json, 'true');
});

await test('非 ALTER 语句重复执行幂等；完整 0010 重复执行因 ALTER 报 duplicate column（D1 仅执行一次）', async () => {
  const db = new SqliteD1(FULL_SQL);
  const idempotentSql = MIGRATIONS['0010']
    .split('\n')
    .filter((line) => !/^\s*ALTER\s+TABLE\b/i.test(line))
    .join('\n');
  await db.exec(idempotentSql);
  await db.exec(idempotentSql);
  assert.equal(db.rows('SELECT * FROM store_settings').length >= 6, true);

  assert.throws(() => {
    db.db.exec(MIGRATIONS['0010']);
  }, /duplicate column/i);
});

section('3. CHECK / UNIQUE / PRIMARY KEY 约束');

await test('store_users 约束：email_norm 唯一、status/email_verified 取值受限', async () => {
  const db = new SqliteD1(FULL_SQL);
  const insert = db.db.prepare(
    `INSERT INTO store_users
      (user_id, email_norm, email_raw, password_salt, password_hash, status, email_verified, created_at, updated_at)
     VALUES (?, ?, ?, 's', 'h', ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
  );
  insert.run('u1', 'a@example.com', 'a@example.com', 'active', 0);
  assert.throws(() => insert.run('u2', 'a@example.com', 'a@example.com', 'active', 0), /UNIQUE/i);
  assert.throws(() => insert.run('u3', 'b@example.com', 'b@example.com', 'blocked', 0), /CHECK/i);
  assert.throws(() => insert.run('u4', 'c@example.com', 'c@example.com', 'active', 2), /CHECK/i);
});

await test('store_cart_items 约束：数量 1–20、(user_id, sku_id) 唯一', async () => {
  const db = new SqliteD1(FULL_SQL);
  db.db
    .prepare(
      `INSERT INTO store_users (user_id, email_norm, email_raw, password_salt, password_hash, created_at, updated_at)
       VALUES ('u1', 'cart@example.com', 'cart@example.com', 's', 'h', 'now', 'now')`
    )
    .run();
  const insert = db.db.prepare(
    `INSERT INTO store_cart_items (id, user_id, sku_id, quantity, created_at, updated_at)
     VALUES (?, 'u1', ?, ?, 'now', 'now')`
  );
  insert.run('c1', 'sku-a', 1);
  assert.throws(() => insert.run('c2', 'sku-a', 2), /UNIQUE/i);
  assert.throws(() => insert.run('c3', 'sku-b', 0), /CHECK/i);
  assert.throws(() => insert.run('c4', 'sku-c', 21), /CHECK/i);
});

await test('store_order_items 约束：复合主键、数量与履约状态枚举受限', async () => {
  const db = new SqliteD1(FULL_SQL);
  db.db
    .prepare(
      `INSERT INTO store_orders
        (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents,
         kind, mode, status, fulfillment_status, fulfillment_kind, created_at, updated_at)
       VALUES ('EC1', 'tok', 'sku-a', '商品', 1, 100, 100,
         'online', 'demo', 'PAID', 'UNFULFILLED', 'instant_code', 'now', 'now')`
    )
    .run();
  const insert = db.db.prepare(
    `INSERT INTO store_order_items
      (order_id, line_no, sku_id, sku_name, quantity, unit_price_cents, line_subtotal_cents, line_amount_cents, fulfillment_status, created_at)
     VALUES ('EC1', ?, 'sku-a', '商品', ?, 100, 100, 100, ?, 'now')`
  );
  insert.run(1, 1, 'COMPLETED');
  assert.throws(() => insert.run(1, 1, 'COMPLETED'), /UNIQUE|PRIMARY/i);
  assert.throws(() => insert.run(2, 0, 'COMPLETED'), /CHECK/i);
  assert.throws(() => insert.run(3, 1, 'UNKNOWN'), /CHECK/i);
  // 全部合法枚举
  for (const [idx, status] of ['UNFULFILLED', 'WAIT_RESTOCK', 'PENDING_FULFILLMENT', 'IN_PROGRESS', 'AFTER_SALE', 'REVOKED'].entries()) {
    insert.run(10 + idx, 1, status);
  }
});

await test('store_email_codes / store_tutorials 约束：purpose 与 active 枚举受限', async () => {
  const db = new SqliteD1(FULL_SQL);
  const insertCode = db.db.prepare(
    `INSERT INTO store_email_codes (id, email_norm, purpose, code_hash, salt, expires_at, created_at)
     VALUES (?, 'a@example.com', ?, 'h', 's', 'later', 'now')`
  );
  insertCode.run('e1', 'register');
  assert.throws(() => insertCode.run('e2', 'other'), /CHECK/i);

  const insertTutorial = db.db.prepare(
    `INSERT INTO store_tutorials (slug, title, active, created_at, updated_at) VALUES (?, 't', ?, 'now', 'now')`
  );
  insertTutorial.run('how-to-use', 1);
  assert.throws(() => insertTutorial.run('how-to-use', 1), /UNIQUE|PRIMARY/i);
  assert.throws(() => insertTutorial.run('bad-active', 2), /CHECK/i);
});

/* -------------------------------------------------------------------------- */

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) {
  for (const { name, error } of failures) {
    console.error(`- ${name}: ${error && error.message ? error.message : error}`);
  }
  process.exitCode = 1;
}
