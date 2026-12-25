# 本机私人档案契约（`~/.quceku/`）

所有店铺表格解析、红线校准与历史快照都在你的电脑本机完成，**不会上传任何原始店铺数据**。

## 目录结构

| 路径 | 用途 | 隐私与保护规则 |
|---|---|---|
| `~/.quceku/config.json` | 默认视角、公开内参地址、版本号 | 不保存任何明文卡密 |
| `~/.quceku/auth.json` | Pro 短期访问令牌、到期时间与脱敏尾号 | 仅本机用户可读（权限 `0600`），不保存明文卡密 |
| `~/.quceku/profile/column-maps.json` | 你保存过的表格列名映射记忆 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/profile/thresholds.json` | 毛利底线、退货红线、体验分提醒线、单 SKU 控价底线 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/profile/preferences.json` | 降噪取舍（跟我有关/对我没用）、收藏件与备选方向 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/snapshots/` | 历史单文件离线 HTML 看板与脱敏摘要 JSON | 双击断网可开，升级或会员到期绝不删除 |
| `~/.quceku/pro-packages/` | 已拉取的 Pro 扩展包本机缓存 | 到期后仅停止新同步，已保存内容不删 |

## 到期守信承诺

如果 Pro 会员到期或令牌失效，CLI 会明确提示续费或重新登录，并停止同步新的 Pro 更新。你的 `~/.quceku/` 目录、个人红线、列名记忆与全部历史快照都会完整保留在本机。

## 导出复盘摘要

- 运行 `quceku archive summary --mode boss` 生成给老板看的复盘汇总。
- 运行 `quceku archive summary --mode portable` 生成个人可带走脱敏版，自动剔除店铺名、真实 SKU 编码、原始金额与手机号。
