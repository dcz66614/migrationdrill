# FIX-FR1-02 进度 — 修复危险 SQL 关键字解析（P1-R1-02）

任务：GPT 终审 R1 §三 P1 — `ATTACH(':memory:')` 被空白切分取首词解析为 `ATTACH(` 而放行。
基线：c417759（FIX-FR1-01 已合入）。目标 commit：`P041-FIX-FR1-02: fix dangerous-SQL keyword parsing (P1-R1-02)`。

## 1. 复现（亲自跑，临时探针，跑完即删）

探针：`tests/integration/probe-attach.test.ts`（临时）+ `vitest.probe.config.ts`（临时），
真实 SQLite WASM（`@sqlite.org/sqlite-wasm`），复现 SQL：`ATTACH(':memory:') AS auxiliary;`

修复前（2026-12-07 ~02:10 GMT，探针 4/4 通过，即复现成功，与 GPT 自述一致）：
- Worker `validateMigrationSql(...)` → `[]`（放行）
- UI `detectDangerousSql(...)` → `[]`（放行）
- 真实 WASM 直接执行：`PRAGMA database_list` →
  `[{"seq":0,"name":"main","file":""},{"seq":2,"name":"auxiliary","file":""}]`（auxiliary 已附加）
- `runMigration`：`rejected=false`、`executionStatus=SUCCEEDED`、`statementLog=[{index:0, status:"OK"}]`

根因确认：`codeOnly` 把 `':memory:'` 抹成空格后剩下 `ATTACH( ... )`，
`code.trim().split(/\s+/)[0]` 取到 `ATTACH(` ≠ `ATTACH`，故 ATTACH 规则不触发。
（GPT 引用的 `src/core/dangerous-sql.ts` 不存在，实际校验在 `src/worker/sql-runner.ts`；
UI 副本在 `src/ui/dangerous-sql.ts`，同款空白切分。）

修复后（同探针重跑，3/4 按预期翻转——探针断言的是修复前行为）：
- Worker → `[{statementIndex:0, rule:"ATTACH", message:"statement 1 rejected: ATTACH is forbidden (book §9.2)"}]`
- UI → `[{statementIndex:1, rule:"ATTACH", reason:"Statement 1 rejected: ATTACH is forbidden (book §9.2)"}]`
- `runMigration` → `rejected=true`、`executionStatus=FAILED`、`statementLog=[]`
- 对照项（真实 WASM 直接执行，无校验层）仍能 ATTACH——证明语法本身有效，拦住它的是校验层。
探针文件已删除（`rm tests/integration/probe-attach.test.ts vitest.probe.config.ts`）。

## 2. 修复

### 2.1 首关键字提取（Worker + UI 同步）

两处各加同一 `firstKeyword(code)`（小 helper，未做大重构；两文件原先就各自复制了
splitStatements / codeOnly / scanPragma，本次沿用同一结构）：
跳过前导空白（注释与字符串字面量已被 `codeOnly` 抹成空格），取一个完整裸标识符
`[A-Za-z_][A-Za-z0-9_$]*`，大写后比对。`ATTACH(` 读到 `ATTACH`；
`ATTACH2` / `attached_items` 读到完整标识符，不等于 `ATTACH`，不误拒。
- `src/worker/sql-runner.ts`：`validateMigrationSql` 内 `code.trim().split(/\s+/)[0]` → `firstKeyword(code)`。
- `src/ui/dangerous-sql.ts`：`detectDangerousSql` 内同款切分 → `firstKeyword(code)`。

### 2.2 UI 的 VACUUM 检查与 Worker 对齐

UI 原先是 `/\bVACUUM\b/ && /\bINTO\b/`（语句内任意位置），Worker 是首词 `VACUUM`。
本次把 UI 改为 `firstWord === "VACUUM" && /\bINTO\b/i.test(code)`，与 Worker 完全一致。
（触发器体内等非首词 VACUUM，Worker 本来就放行、SQLite 执行时自己报错；UI 不再多报。）

### 2.3 纵深防御：执行层 database_list 检查（已加）

在 `runMigration` step 5 之后（step 5b）、step 6 之前加只读检查：
执行后 `PRAGMA database_list` 只应有 `main` 与 `temp`（探针证实：未使用 temp 对象时
database_list 不含 temp 行；MDD-28 用 temp 表时含 temp 行——故 allowlist 为 `{main, temp}`）。
- 出现其他库名 → 该次运行判 FAILED，`sqliteError = "unexpected attached database(s) after migration: <names> (book §9.2)"`
  （已有 statement 错误时保留原错误；after-capture 照常跑，失败时证据保留）。
- 清单本身读不到 → INCOMPLETE（`database-list-unreadable`），与 step 6 的 fail-closed 模式一致。
- 不改变正常执行语义：不拦截、不回滚、不改 statementLog；仅改 verdict。
- 加的理由：预执行校验是唯一关卡，万一将来校验再被绕过（本次就是一例），执行层仍能把
  SUCCEEDED 拦成 FAILED；成本是一次 PRAGMA 读查询；30 个 fixture 均无 ATTACH，
  故零误报（由全量测试 + MDD-28 覆盖）。
- 该检查经公开路径无法直接触发（修复后校验层已拦住一切 ATTACH 写法），属安全网；
  其不误报由 30-fixture oracle（含 MDD-28 temp 表）全过证明。

## 3. 变体扫查（全部进测试，Worker 与 UI 各一套）

拒绝变体（各一个断言，注明预期 rule）：
| 变体 | 预期 rule | Worker | UI |
|---|---|---|---|
| `ATTACH(':memory:') AS auxiliary;`（GPT 原 repro） | ATTACH | ✅ | ✅ |
| `ATTACH (':memory:') AS auxiliary;` | ATTACH | ✅ | ✅ |
| `attach(':memory:') AS auxiliary;` | ATTACH | ✅ | ✅ |
| `Attach(':memory:') AS auxiliary;` | ATTACH | ✅ | ✅ |
| `  ATTACH(':memory:') AS auxiliary;`（前导空格） | ATTACH | ✅ | ✅ |
| `\tATTACH(':memory:') AS auxiliary;`（前导制表符） | ATTACH | ✅ | ✅ |
| `\nATTACH(':memory:') AS auxiliary;`（前导换行） | ATTACH | ✅ | ✅ |
| `-- leading comment\nATTACH(':memory:') AS auxiliary;` | ATTACH | ✅ | ✅ |
| `/* leading comment */ ATTACH(':memory:') AS auxiliary;` | ATTACH | ✅ | ✅ |
| `ATTACH ":memory:" AS auxiliary;`（双引号） | ATTACH | ✅ | ✅ |
| ``ATTACH `x.db` AS aux;``（反引号） | ATTACH | ✅ | ✅ |
| `ATTACH [x.db] AS aux;`（方括号） | ATTACH | ✅ | ✅ |
| `DETACH('aux');` | DETACH | ✅ | ✅ |
| `DETACH x;` | DETACH | ✅ | ✅ |
| `detach x;` | DETACH | ✅ | ✅ |
| `VACUUM main INTO 'x.db';` | VACUUM_INTO | ✅ | ✅ |
| `vacuum into 'x.db';` | VACUUM_INTO | ✅ | ✅ |
| `SELECT load_extension ('./x.so');`（括号前空格） | LOAD_EXTENSION | ✅ | ✅ |

放行变体：
| 变体 | Worker | UI |
|---|---|---|
| `VACUUM;` | ✅ | ✅ |
| `VACUUM main;` | ✅ | ✅ |
| `CREATE TABLE attached_items (id TEXT PRIMARY KEY); INSERT INTO attached_items VALUES ('a');` | ✅ | ✅ |
| `SELECT 'ATTACH';` | ✅ | ✅ |
| `-- comment with ATTACH(':memory:')\nSELECT 1;` | ✅ | ✅ |
| `/* ATTACH(':memory:') */ SELECT 1;` | ✅ | ✅ |
| `SELECT 'attach(''x'')';` | ✅ | ✅ |
| `VACUUM('x');`（非法写法：无 INTO，校验不拒；SQLite 执行时报 syntax error，见 §4 专项用例） | ✅（validator `[]`） | ✅（`[]`） |

另：原有 8 项禁止样例 + 4 项允许样例（后扩至 18 项禁止 / 13 项允许，含 FIX-R1 的
quoted-pragma 等）全部保留并通过；`load_extension` 的 `\bload_extension\s*\(` 规则不受
首词修复影响（仍为 code 全文匹配，括号前空格变体已验证）。

## 4. 测试

- `tests/integration/sql-runner.test.ts`：拒绝表 +18 行、允许表 +7 行；新增两专项用例：
  - GPT repro 端到端级：`ATTACH(':memory:') AS auxiliary;` 经真实 WASM `runMigration`
    被拒（`rejected=true`、`executionStatus=FAILED`、`statementLog=[]`、
    `dbInstanceId=null`、`dbDestroyed=true`、live 0）。
  - `VACUUM('x');`：validator 放行（`[]`），`runMigration` 报 FAILED，`sqliteError` 含
    syntax error，`failedStatementIndex=0`（SQLite 自己拦住非法写法，校验不越权）。
- `tests/unit/ui.test.ts`：`detectDangerousSql` 新增两组平行断言（拒绝 18 / 放行 8），
  与 Worker 逐项一致。

## 5. 验收（见 FIX_FR1_02_LOGS/，真实退出码）

全部亲自跑，2026-12-07 ~02:13–02:18 GMT：

| 命令 | 退出码 | 关键数字 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc --noEmit` 干净 |
| `npm test`（全量 15 套件） | 0 | 545 通过（基线 516 + 本任务新增 29：sql-runner +27、ui +2），0 失败；各套件：20/21/66/11/48/14/42/53/53/32/47/105/6/19/8 |
| `npm run test:worker` | 0 | RESULT: PASS（0 console errors / 0 page errors） |
| `npm run test:e2e` | 0 | 43 passed（2.3m） |
| `npm run verify:fixtures` | 0 | 30/30 fixtures，15 risk / 15 safe，892 checks |
| `npm run verify:report-schema` | 0 | 243 checks passed（30 golden reports） |
| `npm run build` | 0 | built in 5.84s |

原有 516 测试无回归（545 = 516 + 29 新增）；43 E2E 全过；30 fixture 全过。
复跑改动的生成文件已用 `git checkout` 恢复：`evidence/` 下截图/trace/日志、
`tests/integration/worker-test.log`（另含被删的 `evidence/tests/test-results/.last-run.json` 已恢复），
未带进 commit。

## 6. 遗留问题

- 无。防御层检查（step 5b）经公开路径无法直接触发（修复后校验层已拦住一切 ATTACH 写法），
  属安全网；其不误报由 30-fixture oracle（含 MDD-28 temp 表）全过证明。
  若将来终审要求对该检查做直接触发测试，需临时绕过校验层注入 ATTACH，不建议常驻测试。
