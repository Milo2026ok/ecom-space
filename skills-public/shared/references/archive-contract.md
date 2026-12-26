# 本机私人档案契约（`~/.quceku/`）

所有网页归档、个人文章索引、记忆图谱、实用工具白名单与店铺表格分析都在你的电脑本机完成，**绝不上传任何原始个人文档或店铺数据**。

## 目录结构

| 路径 | 用途 | 隐私与保护规则 |
|---|---|---|
| `~/.quceku/config.json` | 默认配置、公开内参地址与授权只读本机文章目录清单（`local_folders`） | 不保存任何明文卡密；目录仅只读扫描 |
| `~/.quceku/auth.json` | Pro 短期访问令牌、到期时间与脱敏尾号 | 仅本机用户可读（权限 `0600`），不保存明文卡密，MCP 工具严禁访问 |
| `~/.quceku/profile/column-maps.json` | 你保存过的表格列名映射记忆 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/profile/thresholds.json` | 毛利底线、退货红线、体验分提醒线、单 SKU 控价底线 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/profile/preferences.json` | 周期精选与偏好记录（跟我有关/对我没用）、我的工具夹收藏与备选方向 | 安装、重装或升级 Skill 时绝不覆盖 |
| `~/.quceku/library/` | 本机网页/文档归档目录（`<id>/{meta.json,article.md,article.html,article.pdf}`）与安全写入索引 `index.json` | 离线暖纸封面与排版，升级或到期绝不删除 |
| `~/.quceku/pm/store/` | 本机纯离线记忆引擎（`events.jsonl` 追加事件流、`memories.json` 与可重建 `graph-index.json`） | 写入保护锁与高版本格式保护，升级或到期绝不覆盖 |
| `~/.quceku/graphs/` | 离线单文件交互式个人知识积累与方向图谱 HTML 归档 | 断网双击可开的单文件 HTML |
| `~/.quceku/tools-whitelist.json` | 经用户显式确认的本机只读开源小工具白名单 | 仅允许显式 `confirmedByUser: true` 且符合参数正则的工具 |
| `~/.quceku/snapshots/` | 历史单文件离线 HTML 分析看板与脱敏摘要 JSON | 双击断网可开，升级或会员到期绝不删除 |
| `~/.quceku/pro-packages/` | 已拉取的 Pro 扩展包本机缓存 | 到期后仅停止新同步，已保存内容不删 |

## 升级与到期守信承诺

无论你重装/升级 Skill、更换 AI 办公助手，还是 Pro 会员到期或令牌失效，CLI 都只会停止同步新的云端 Pro 更新。你的 `~/.quceku/` 下全部配置、知识库归档、记忆图谱、红线阈值与历史快照都会完整保留在本机。

## 导出复盘与记忆备份

- 运行 `quceku archive summary --mode boss` 生成给老板看的复盘汇总。
- 运行 `quceku archive summary --mode portable` 生成个人可带走脱敏版，自动剔除店铺名、真实 SKU 编码、原始金额与手机号。
- 运行 `quceku pm export --format json --out ./pm-backup.json` 导出标准 `quceku-pm-v1` 本机记忆备份。
