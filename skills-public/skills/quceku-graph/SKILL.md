---
name: quceku-graph
description: 趣策库本机个人认知积累与方向图谱技能。当用户想回顾近期收藏与个人文章沉淀出的主题脉络、生成离线可查的交互式知识图谱、导出/导入本机记忆备份，或调用内置纯计算小工具时触发。
---

# 个人知识积累与方向图谱（`quceku-graph`）

基于你保存在本机 `~/.quceku/library/` 与 `~/.quceku/pm/store/` 中的文章、笔记和工具使用轨迹，自然梳理已沉淀主题与延伸方向——不设打卡、不打焦虑分、数据永驻本机。

## 常用操作流程

### 1. 生成离线交互式单文件 HTML 图谱
```bash
quceku graph --weeks 12 --out ./my-knowledge-graph.html
```
- 零外部 CDN 依赖，暖纸 + 陶土克制排版，断网双击即可打开。
- 点击任意主题或文章节点可反查本机关联资料与近 N 周沉淀节奏。
- 明确区分从本机文章提炼的「客观观察」与用户主动声明的「显式偏好」。

### 2. 本机记忆导入与导出（PM v1 兼容子集）
```bash
quceku pm export --format json --out ./pm-backup.json
quceku pm export --format md --out ./pm-summary.md
quceku pm import ./pm-backup.json
```
导入时自动校验 `format_version === 1`、重映射冲突 ID，且全部条目默认私有。

### 3. 调用内置实用小工具与白名单工具
```bash
quceku tools list
quceku tools run roi-calculator --input '{"price":129,"cost":48,"feeRate":0.05,"commissionRate":0.1}'
quceku tools run clearance --input '{"stock":300,"unitCost":28,"retailPrice":69}'
```
如需登记本机只读开源小工具，必须由用户显式确认参数白名单：
```bash
quceku tools allow <工具名> --command <本机绝对路径> --pattern "<允许参数正则>" --confirm
```

### 4. 通过本机 MCP 查询图谱与运行工具
- `quceku_query_graph`：查询沉淀主题权重、周度趋势、关联主题与延伸方向
- `quceku_list_tools`：查看内置 5 个纯计算工具与已确认本机工具
- `quceku_run_tool`：运行内置纯计算工具或经确认的只读本机工具
