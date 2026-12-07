# migrationdrill.report/v1 — JSON Schema 说明

**状态：** T002 冻结（P041 SPEC 1.0.0）

**权威来源：** `PROJECT_BOOK.md` §11.4（字段清单）、§6.1（两个状态轴）、§10.5（最小见证）、§12（样例）；`IMPLEMENTATION_PLAN.md` §6.2（Worker 消息）。

**实现对照：** `src/core/types.ts`（`MigrationDrillReport` 等）与 `src/worker/protocol.ts`（`RunResponse`）。本文档与这两个文件逐项一致；三者不一致时以 `src/core/types.ts` 为准并开 ADR 修正，任何一方不得私自扩展。

## 1. 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schemaVersion` | string，字面量 `"migrationdrill.report/v1"` | 是 | 唯一 schema 版本；不兼容变更不得改此值，需新版本 + ADR（T010 卡） |
| `runId` | string | 是 | 本次演练的唯一标识，与 Worker `RUN` / `RESULT` 消息的 `runId` 相同 |
| `fixtureId` | string | 是 | 固定场景 ID，如 `"MDD-01"` |
| `sqliteVersion` | string | 是 | SQLite WASM 报告的引擎版本 |
| `migrationSha256` | string | 是 | 用户迁移 SQL 的 SHA-256（十六进制）；默认**不**导出完整 SQL 文本 |
| `startedAt` | string（ISO 8601） | 是 | 演练开始时间 |
| `durationMs` | number | 是 | 演练耗时（毫秒） |
| `executionStatus` | `"SUCCEEDED" \| "FAILED" \| "INCOMPLETE"` | 是 | 执行轴（见 §2） |
| `sqliteError` | string \| null | 是 | SQLite 错误信息；未发生 SQLite 错误时为 `null` |
| `transactionOpenAfterError` | boolean | 是 | 仅当迁移失败且显式事务仍打开时为 `true`；此时快照描述的是**未提交**事务内状态，清理时回滚，不得称为已持久化 |
| `impactStatus` | 见 §2 | 是 | 数据影响轴 |
| `tableDiffs` | `TableDiff[]` | 是 | 每表一项，见 §3 |
| `rowDiffSummary` | `RowDiffSummary` | 是 | 行级差异汇总，见 §3 |
| `relationshipFindings` | `Finding[]` | 是 | 外键 / 关系类 findings（`Finding.kind` 为 `ORPHAN_REFERENCE` 等关系类） |
| `constraintFindings` | `Finding[]` | 是 | 约束类 findings（`UNIQUE_VIOLATION`、`INVARIANT_FAILED` 等） |
| `findings` | `Finding[]` | 是 | 全部 findings（含上述两类） |
| `witnesses` | `WitnessRecord[]` | 是 | 全部 findings 的见证记录的平铺集合 |
| `limitations` | string[] | 是 | 已知限制说明；至少包含 `SYNTHETIC PREVIEW — NOT A PRODUCTION SAFETY CERTIFICATION` |

## 2. 两个独立状态轴（不得合并）

执行轴 `executionStatus`（项目书 §6.1）：

- `SUCCEEDED` — 迁移 SQL 全部执行成功。
- `FAILED` — 迁移 SQL 执行失败。失败不代表先前语句已回滚。
- `INCOMPLETE` — 超时、Worker 被取消/崩溃、数据库状态无法读取、oracle 缺失。fail-closed 值，不得默认为无损。

数据影响轴 `impactStatus`（项目书 §6.1）：

- `NO_KNOWN_DAMAGE` — 未发现已知数据损失。不得在 UI 上显示为 `SAFE`。
- `DATA_LOSS` — 数据丢失（行/表/列值丢失）。
- `RELATIONSHIP_BREAK` — 关系断裂（孤立引用等）。
- `CONSTRAINT_REGRESSION` — 约束回归（唯一性/非空/CHECK 违反）。
- `MIXED` — 多类影响并存。
- `UNPROVABLE` — 无法证明（身份映射不确定、oracle 不完整等）。fail-closed 值。

示例组合：`SUCCEEDED` + `DATA_LOSS`（`DROP TABLE users` 成功但级联删除子表记录，项目书 §12.1）；`FAILED` + `DATA_LOSS`（§12.2 部分失败）；`INCOMPLETE` + `UNPROVABLE`（超时）。

## 3. 子结构

### 3.1 TableDiff

| 字段 | 类型 | 说明 |
|---|---|---|
| `table` | string | 表名 |
| `change` | `"TABLE_ADDED" \| "TABLE_DROPPED" \| "TABLE_CHANGED" \| "TABLE_UNCHANGED"` | 表级变化 |
| `columnsAdded` | string[] | 新增列名 |
| `columnsRemoved` | string[] | 删除列名 |

`tableDiffs` 只按列列出 `columnsAdded` 和 `columnsRemoved`。新增索引和移除主键会反映在内部差异计算和表级 `change` 状态中（仅新增索引时为 `TABLE_CHANGED`）。导出的报告和 UI 不按名称列出这些索引或主键，属于 v1 契约的明确边界：`TableDiff` 条目设置 `additionalProperties: false`，`Finding.kind` 也仅允许 8 个固定值。

### 3.2 RowDiffSummary

| 字段 | 类型 | 说明 |
|---|---|---|
| `rowsDeleted` | number | 按主键匹配后消失的行数 |
| `rowsInserted` | number | 新增行数 |
| `rowsChanged` | number | 同主键、共有列值变化的行数 |
| `orphanReferences` | number | 孤立引用数 |

### 3.3 Finding

字段与项目书 §11.3 逐字一致：

| 字段 | 类型 | 说明 |
|---|---|---|
| `findingId` | string | finding 稳定 ID |
| `kind` | 见下 | finding 类型 |
| `severity` | `"critical" \| "high" \| "medium" \| "info"` | 严重程度 |
| `table` | string | 相关表 |
| `summary` | string | 人类可读摘要 |
| `beforeCount` | number（可选） | 表级 finding 的迁移前行数（如 `TABLE_DATA_DROPPED`） |
| `afterCount` | number（可选） | 表级 finding 的迁移后行数 |
| `witness` | `WitnessRecord[]` | 该 finding 的最小见证记录 |

`kind` 枚举（8 个，一个不差）：`TABLE_DATA_DROPPED`、`ROW_DELETED`、`COLUMN_VALUE_DROPPED`、`ROW_VALUE_CHANGED`、`ORPHAN_REFERENCE`、`UNIQUE_VIOLATION`、`INVARIANT_FAILED`、`IDENTITY_MAPPING_UNCERTAIN`。

### 3.4 WitnessRecord

| 字段 | 类型 | 说明 |
|---|---|---|
| `table` | string | 记录所在表 |
| `pk` | object（列名 → string \| number \| null） | 规范主键值（复合主键为有序 tuple 的对象形式） |
| `before` | object（可选） | 迁移前行版本；`ROW_VALUE_CHANGED` 必填，`COLUMN_VALUE_DROPPED` 含迁移前非空值 |
| `after` | object（可选） | 迁移后行版本；`ROW_VALUE_CHANGED` 必填 |

最小见证规则（项目书 §10.5）：单行删除一条记录；表删除一条代表性记录 + `Finding.beforeCount` 总行数；列值丢失一条迁移前非空记录；外键孤立一条 child 记录（其外键列值即缺失的 parent key）；唯一性冲突两条记录；值被改写同一主键的 before/after 两个版本；级联删除一条 parent + 一条 child 记录。候选按（表名，主键规范化 JSON）字典序排序取第一组，保证确定性。无法证明时输出 `UNPROVABLE`，不制造证据。

## 4. JSON Schema（machine-readable）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://migrationdrill.local/schemas/migrationdrill.report/v1.json",
  "title": "migrationdrill.report/v1",
  "type": "object",
  "required": [
    "schemaVersion", "runId", "fixtureId", "sqliteVersion",
    "migrationSha256", "startedAt", "durationMs", "executionStatus",
    "sqliteError", "transactionOpenAfterError", "impactStatus",
    "tableDiffs", "rowDiffSummary", "relationshipFindings",
    "constraintFindings", "findings", "witnesses", "limitations"
  ],
  "additionalProperties": false,
  "properties": {
    "schemaVersion": { "const": "migrationdrill.report/v1" },
    "runId": { "type": "string", "minLength": 1 },
    "fixtureId": { "type": "string", "minLength": 1 },
    "sqliteVersion": { "type": "string", "minLength": 1 },
    "migrationSha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
    "startedAt": { "type": "string", "format": "date-time" },
    "durationMs": { "type": "number", "minimum": 0 },
    "executionStatus": { "enum": ["SUCCEEDED", "FAILED", "INCOMPLETE"] },
    "sqliteError": { "type": ["string", "null"] },
    "transactionOpenAfterError": { "type": "boolean" },
    "impactStatus": {
      "enum": [
        "NO_KNOWN_DAMAGE", "DATA_LOSS", "RELATIONSHIP_BREAK",
        "CONSTRAINT_REGRESSION", "MIXED", "UNPROVABLE"
      ]
    },
    "tableDiffs": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["table", "change", "columnsAdded", "columnsRemoved"],
        "additionalProperties": false,
        "properties": {
          "table": { "type": "string" },
          "change": {
            "enum": ["TABLE_ADDED", "TABLE_DROPPED", "TABLE_CHANGED", "TABLE_UNCHANGED"]
          },
          "columnsAdded": { "type": "array", "items": { "type": "string" } },
          "columnsRemoved": { "type": "array", "items": { "type": "string" } }
        }
      }
    },
    "rowDiffSummary": {
      "type": "object",
      "required": ["rowsDeleted", "rowsInserted", "rowsChanged", "orphanReferences"],
      "additionalProperties": false,
      "properties": {
        "rowsDeleted": { "type": "integer", "minimum": 0 },
        "rowsInserted": { "type": "integer", "minimum": 0 },
        "rowsChanged": { "type": "integer", "minimum": 0 },
        "orphanReferences": { "type": "integer", "minimum": 0 }
      }
    },
    "relationshipFindings": { "type": "array", "items": { "$ref": "#/$defs/finding" } },
    "constraintFindings": { "type": "array", "items": { "$ref": "#/$defs/finding" } },
    "findings": { "type": "array", "items": { "$ref": "#/$defs/finding" } },
    "witnesses": { "type": "array", "items": { "$ref": "#/$defs/witnessRecord" } },
    "limitations": { "type": "array", "items": { "type": "string" } }
  },
  "$defs": {
    "witnessRecord": {
      "type": "object",
      "required": ["table", "pk"],
      "additionalProperties": false,
      "properties": {
        "table": { "type": "string" },
        "pk": {
          "type": "object",
          "additionalProperties": { "type": ["string", "number", "null"] }
        },
        "before": {
          "type": "object",
          "additionalProperties": { "type": ["string", "number", "null", "boolean"] }
        },
        "after": {
          "type": "object",
          "additionalProperties": { "type": ["string", "number", "null", "boolean"] }
        }
      }
    },
    "finding": {
      "type": "object",
      "required": ["findingId", "kind", "severity", "table", "summary", "witness"],
      "additionalProperties": false,
      "properties": {
        "findingId": { "type": "string", "minLength": 1 },
        "kind": {
          "enum": [
            "TABLE_DATA_DROPPED", "ROW_DELETED", "COLUMN_VALUE_DROPPED",
            "ROW_VALUE_CHANGED", "ORPHAN_REFERENCE", "UNIQUE_VIOLATION",
            "INVARIANT_FAILED", "IDENTITY_MAPPING_UNCERTAIN"
          ]
        },
        "severity": { "enum": ["critical", "high", "medium", "info"] },
        "table": { "type": "string" },
        "summary": { "type": "string" },
        "beforeCount": { "type": "integer", "minimum": 0 },
        "afterCount": { "type": "integer", "minimum": 0 },
        "witness": { "type": "array", "items": { "$ref": "#/$defs/witnessRecord" } }
      }
    }
  }
}
```

## 5. 冻结决策记录（T002 明确裁决，供只读审查）

1. **`RunResponse.impactStatus` 的类型收窄。** 计划 §6.2 与项目书 §11.2 把它写作 `string`；T002 将其冻结为 `ImpactStatus` 六值枚举（项目书 §6.1）。这是收窄而非扩展：枚举值与 §6.1 一字不差，`string` 之外的任何值都非法。同样，`MigrationDrillReport.impactStatus` 冻结为该枚举。
2. **`FixtureSpec.expectedImpact` 保持 `string`。** 计划 §6.1 与项目书 §11.1 两处原文均为 `expectedImpact: string`，T002 逐字保留；T005 填写时取 `ImpactStatus` 的值。
3. **`RelationshipContract` / `InvariantSpec` 的字段。** 两处规格只给出类型名，未逐字段展开。T002 按项目书 §10.1（“预迁移外键关系”“唯一性、非空、范围等断言”）、§10.4（child table / child key / parent table / parent key；UNIQUE / NOT NULL / CHECK 仅按显式 invariant 检查）与计划 Day 3（记录外键 `CASCADE` / `RESTRICT` / `SET NULL`）取最小字段集；不含推断字段。
4. **`WitnessRecord` 的字段。** 规格只在 §12.1 示例中给出 `{table, pk}`。T002 保留该形状并加可选 `before` / `after`，因为 §10.5 的“值被改写提供 before/after”规则没有它们无法表达；孤立引用的缺失 parent key 由 child 记录的外键列值本身表达，不另设字段。
5. **`TableDiff` / `RowDiffSummary` 的字段。** 报告 §11.4 只列出字段名。T002 按 §10.3（表/列变化）与 §7.1 结果卡（删除行数、改变行数、孤立引用数）取最小字段集。
6. **`migrationSha256` 的格式。** JSON Schema 中约束为 64 位小写十六进制；`types.ts` 的运行时 guard 只校验 string 类型（哈希计算属 T010），格式约束由 T010 的报告生成器与测试保证。
7. **未提交事务提示（P2-R1-04）。** FIX-FR1-04 新增了 `transactionOpenAfterRun`，FIX-FR1-05 移除此字段以保留 v1 契约。未提交事务的提示仅通过 `limitations` 中以 `uncommitted:` 开头的条目传达。
