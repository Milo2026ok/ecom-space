import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtures, validateV1 } from "../../../src/data/v1/index";
test("public registry, copy, attribution and refunds", () => {
  assert.deepEqual(validateV1(), []);
  const { days, returns, diagnosis } = fixtures[108];
  assert.equal(days.length, 7);
  for (const day of days) {
    for (const k of ["sales", "visitors", "orders", "adSpend"] as const)
      assert.equal(
        day.links.reduce((a, l) => a + l[k], 0),
        day[k],
      );
    assert.equal(returns.filter((r) => r.date === day.date).length, 3);
  }
  const [a, b] = days.slice(-2);
  assert.equal(((b.sales - a.sales) * 100) / a.sales, diagnosis.salesChangePct);
  assert.equal(
    ((a.links[0].sales +
      a.links[1].sales -
      b.links[0].sales -
      b.links[1].sales) *
      100) /
      (a.sales - b.sales),
    80,
  );
  assert.equal(
    ((b.links[0].searchVisitors - a.links[0].searchVisitors) * 100) /
      a.links[0].searchVisitors,
    -31,
  );
});
test("margin and remaining fixtures", () => {
  const { skus, defaults } = fixtures[109];
  assert.equal(skus.length, 12);
  assert.ok(
    skus.filter((s) => {
      const net =
        (s.price - defaults.fullReduction - defaults.categoryCoupon) *
          (1 - s.platformRate - s.commissionRate) -
        s.cost -
        s.packaging -
        s.shippingInsurance;
      return net <= -3 && net >= -6;
    }).length >= 2,
  );
  assert.equal(
    fixtures[110].clusters.reduce((n, c) => n + c.count, 0),
    320,
  );
  assert.deepEqual(
    fixtures[110].tickets.map((t) => t.owner),
    ["仓库", "美工", "客服"],
  );
  assert.equal(Object.keys(fixtures[111].raw).length, 3);
  assert.equal(fixtures[111].summary.length, 5);
  for (const r of fixtures[111].weekly) assert.equal(r.net, r.gross - r.refund);
  assert.ok(
    fixtures[112].skus.every(
      (s) => s.stock > 0 && s.addOnPrice && s.directPrice && s.giftPerOrder,
    ),
  );
  assert.equal(fixtures[113].before.length, 3);
  assert.equal(fixtures[113].after.length, 3);
  assert.equal(fixtures[114].handcard.length, 10);
  assert.equal(Object.keys(fixtures[114].responses).length, 3);
});
