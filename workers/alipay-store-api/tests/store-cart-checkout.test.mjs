#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  makeEnv, call, registerUser, seedOnlineProduct,
} from './store-v2-test-helpers.mjs';

const env = makeEnv();
await seedOnlineProduct(env, 'chatgpt-plus');
const user = await registerUser(env, 'cart@example.com');
assert.equal(user.res.status, 200, user.res.text);
const auth = { cookie: user.cookie };

let res = await call(env, 'GET', '/api/store/cart', auth);
assert.equal(res.status, 200, res.text);
assert.deepEqual(res.json.items, []);

res = await call(env, 'POST', '/api/store/cart/items', {
  ...auth,
  body: { skuId: 'chatgpt-plus', quantity: 2 },
});
assert.equal(res.status, 200, res.text);
assert.equal(res.json.items[0].skuId, 'chatgpt-plus');
assert.equal(res.json.items[0].quantity, 2);

res = await call(env, 'PATCH', '/api/store/cart/items/chatgpt-plus', {
  ...auth,
  body: { quantity: 3 },
});
assert.equal(res.status, 200, res.text);
assert.equal(res.json.items[0].quantity, 3);

res = await call(env, 'POST', '/api/store/checkout/quote', {
  ...auth,
  body: { items: [{ skuId: 'chatgpt-plus', quantity: 3 }] },
});
assert.equal(res.status, 200, res.text);
assert.equal(res.json.ok, true);
assert.equal(res.json.quote.items.length, 1);
assert.equal(res.json.quote.items[0].quantity, 3);
assert.equal(typeof res.json.quote.totalCents, 'number');

const total = res.json.quote.totalCents;
res = await call(env, 'POST', '/api/orders/create', {
  ...auth,
  body: {
    items: [{ skuId: 'chatgpt-plus', quantity: 3 }],
    expectedTotalCents: total + 1,
    includeMembership: false,
    requestId: 'cart-mismatch-1',
  },
});
assert.equal(res.status, 409, res.text);
assert.equal(res.json.code, 'EXPECTED_AMOUNT_MISMATCH');
assert.equal(res.json.totalCents, total);
assert.equal(res.json.quote.totalCents, total);

res = await call(env, 'DELETE', '/api/store/cart/items/chatgpt-plus', auth);
assert.equal(res.status, 200, res.text);
res = await call(env, 'GET', '/api/store/cart', auth);
assert.deepEqual(res.json.items, []);

console.log('store-cart-checkout.test: 8 assertions passed');
