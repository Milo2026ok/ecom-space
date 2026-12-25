---
name: quceku-sku-margin
description: 暗号 109。多活动叠加后 SKU 真实毛利与越价/破价体检，自动读取 ~/.quceku/profile/thresholds.json 底线红线，输出红灯预警清单与单文件离线 HTML 测算板。
---

# SKU 真实毛利与越价/破价体检器（暗号 `109`）

避免大促满减、达人佣金、运费险与退货损耗叠加后越卖越亏或击穿控价底线。

## 确定性计算公式

```text
净毛利 = 实付价 − 平台扣点 − 达人佣金 − 运费险 − 退货损耗 − 商品成本 − 包材成本
```

## 执行步骤

1. **零数据体验脱敏样板**：
   ```bash
   quceku run sku-margin --sample
   ```
2. **传入本机核价表运行**（支持 `.csv` / `.xlsx`）：
   ```bash
   quceku run sku-margin --input "<SKU核价表>" [--out "<输出路径.html>"]
   ```
3. 自动读取 `~/.quceku/profile/thresholds.json` 中的 `min_margin_rate` 与 `sku_min_price` 红线，标记：
   - 单件净毛利 `< 0`（破价倒贴）；
   - 实付价低于控价底线（越价/破价）；
   - 毛利率低于本机保底红线。
4. 结果同步归档至 `~/.quceku/snapshots/`，原始表格全程不离本机。
