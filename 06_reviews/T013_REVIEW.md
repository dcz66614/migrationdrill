# P041-T013 独立审查报告

- **TASK_ID:** P041-T013
- **PROJECT_ID:** P041 MigrationDrill
- **FREEZE_CANDIDATE_COMMIT:** 3486b98（`3486b98614b42bcacabe331e3eba570951180c2b`，审查开始时 `git rev-parse HEAD` 核实一致；审查结束时 HEAD 未变，无新 commit）
- **MODEL_ROLE:** 独立审查（全新独立会话，与构建者不同；只读审查，未改任何产品代码）
- **DATE:** 2026-12-07 00:0x–00:4x GMT
- **RESULT: FAIL — 0 P0 / 1 P1 / 7 P2 / 5 P3**（P1 阻断，须 FIX-R1 修复后重审）
- **NEW_COMMIT:** NONE

> 方法：先通读项目书（PROJECT_BOOK.md）、实施计划（IMPLEMENTATION_PLAN.md）、立项回复原文，再逐文件读源码（`src/core`、`src/worker`、`src/fixtures`、`src/ui`、`src/app`、`tests`），然后亲自跑验收命令，并对关键断言写独立探针复现（探针源码在 `/tmp/t013-probe*.ts`，工作目录外，不提交）。结论一律以亲自读的代码与亲自跑的命令为准，未采信协调员日志自述。

---

## 1. 验收命令（全部在工作目录运行，退出码用 `echo $?` 取真实值）

| 命令 | exit | 结果 | 日志 |
|---|---|---|---|
| `npm run typecheck` | 0 | PASS | `T013_LOGS/typecheck.log` |
| `npm run test` | 0 | PASS — 15 个 vitest 套件，**494 测试全过，0 失败**；另 S0 `allPass: true`，worker harness `RESULT: PASS` | `T013_LOGS/test.log` |
| `npm run test:e2e` | 0 | PASS — **43/43**（fixtures.spec 31 = oracle 清单 1 + 30 场景，interactions 8，offline 3，privacy 1；日志末行 `43 passed (2.1m)`） | `T013_LOGS/test-e2e.log` |
| `npm run verify:fixtures` | 0 | PASS — 30/30 fixtures，15 risk / 15 safe，892 checks | `T013_LOGS/verify-fixtures.log` |
| 隔离重跑 `npm run test:partial-failure` | 0 | PASS — 5/5（本轮全量未见 flake，仍按任务要求隔离重跑一次确认） | `T013_LOGS/test-partial-failure-isolated.log` |
| 隔离重跑 `npm run test:worker` | 0 | PASS — 10/10 RESULTs、instanceIds 严格递增、每次销毁后 live DBs 0、取消分支与超大 SQL 分支均 PASS | `T013_LOGS/test-worker-isolated.log` |

补充：跑测试改动的生成文件（`evidence/s0/logs/*`、`evidence/s0/screenshots/*`、`evidence/tests/*`、`tests/integration/worker-test.log`）已于审查结束前全部 `git checkout --` 恢复；`git status` 确认除本任务两个文件外无任何已追踪文件修改。残留的 vite dev（5199，pid 47861）与 vite preview（4173，pid 48073）已按 PID kill，端口已清。测试期间工作树干净，无 commit。

---

## 2. 逐项审查结论（计划 §5 T013 卡 8 个重点 + 附加核对）

### 2.1 事务失败路径：失败时同连接先取证后回滚、不加外层事务 — 通过（P1 除外，见 §3.1 的危险 SQL 旁路不属于本项）

- `src/worker/sql-runner.ts:1056–1072`：语句循环失败后，先 `readTransactionState`（同连接 C API，`db-factory.ts` 的 `sqlite3_get_autocommit` / `sqlite3_txn_state`），再 `captureState`（after 取证），`return finish()` 触发 `finally` 才清 progress handler、ROLLBACK、取 `afterRollback`、销毁 DB（`sql-runner.ts:1095–1125`）。顺序与项目书 §9.1 步骤 6–7、10 一致。
- 无外层事务：`runMigration` 只按 `splitStatements` 顺序 `db.exec`，无任何 `BEGIN` 注入（`sql-runner.ts` 全文检索无 `BEGIN` 包装）；显式 `BEGIN/COMMIT` 原样保留。
- 独立验证：MDD-25（无显式事务部分失败）与 MDD-26（显式事务失败）见 §5 golden 抽查：MDD-26 `transactionOpenAfterError=true`、committed 行数 3、failure-time 快照 `new_items:0`，与 expected.json 逐项一致；`tests/integration/partial-failure.test.ts` 5/5 与 S0 D 项亦通过。

### 2.2 部分提交状态：部分失败保留已提交、显式事务失败识别未提交 — 通过

- MDD-25：`FAILED / DATA_LOSS`，`rowsDeleted=2`，已提交的 `DROP`/`CREATE` 状态保留（§5 实测一致）。
- MDD-26：`FAILED / NO_KNOWN_DAMAGE`，报告按 committed 状态（`afterRollback`）判定，`snapshot.ts:committedAfterCapture`（`result.afterRollback ?? result.after`）；未提交 preview 只在 `limitations` 以 `preview:` 标注（`report.ts`），不进入 diff/oracle（`relationship-check.ts`、`invariant-check.ts` 均以 `committedAfterCapture` 为准，且 preview 无 committed capture 时直接 `complete=false`）。
- 唯一瑕疵见 P2-1（超时/取消路径下 after-capture 可能被仍在装的 progress handler 打断）与 P2-3（ResultSummary 的未提交提示措辞）。

### 2.3 FK 被删除后的关系检查：空 foreign_key_check 不当作安全 — 通过

- 双源并行（`relationship-check.ts`）：源 1 为 `PRAGMA foreign_key_check` 行；源 2 为 fixture relationship contract 的 `contractChecks`（runner 在 `captureState` 中采集，`sql-runner.ts` 的 contract orphan 查询，表不存在时 `orphanCount=null`，不报 0）。
- MDD-07 实测（§5）：`foreign_key_check` 为空但 contract 检出 2 个 orphan（`members.user_id -> users`），`impact=RELATIONSHIP_BREAK`，witness `members:org_001,user_001`。符合项目书 §10.4。
- 表被删导致 contract 不可查时：发 `RELATIONSHIP_UNPROVABLE`（`IDENTITY_MAPPING_UNCERTAIN` kind，`relationship-check.ts:271`），且**仅在无 damage 时才迫使 UNPROVABLE**（`report.ts:deriveImpactStatus`；MDD-01 实测：两个 `RELATIONSHIP_UNPROVABLE` finding 与 `impact=DATA_LOSS` 共存，见 §5 探针 4 输出）。已知项证实。

### 2.4 主键映射：不确定时 fail-closed（IDENTITY_MAPPING_UNCERTAIN）— 通过，1 个 P3 残留

- PK 变更：`schema-diff.ts` 的 `primaryKeyChanged` → `IDENTITY_MAPPING_UNCERTAIN:<table>:primary-key-changed`，row-diff 将行报为 deleted/inserted（`row-diff.ts` 的 `tableIdentityUsable` 分支）；表/列 rename 嫌疑：dropped/added 表共享 PK 值、或 removed/added 列对同一 PK 行携带相同值时发 uncertainty finding 且不推断 rename（`schema-diff.ts` 表 rename 段、`row-diff.ts` 的 `renamedColumns` 段，后者同时抑制 `COLUMN_VALUE_DROPPED` 的误报）。
- MDD-07 的 moved 语义证实：`users.user_001` 删除后 PK 在 `people` 表以同名 PK 列重现，`witness.ts:514 rowMoved` 判为 moved，不发删除 witness（§5 实测 witness 仅 `members:org_001,user_001`）。
- P3-1：PK 被整体移除（CREATE TABLE 无 PK）时，`effectivePrimaryKey`（`schema-diff.ts:273–288`）回落到 fixture 声明 PK，`primaryKeyChanged` 不触发；无 fixture 覆盖，schema 仍报 `TABLE_CHANGED`。见 §4 P3-1。

### 2.5 最小见证：最小且来自真实采集行 — 通过，1 个 P2 边界（UNIQUE 组键语义）

- witness 规则与项目书 §10.5 一致：单行删除 1 条、表删除 1 条代表 + 总行数、列值丢失 1 条非空行、orphan 1 条 child + 缺失 parent key（contract 源）、UNIQUE 冲突 2 条、值改写 before/after、级联 1 对 parent+child（`witness.ts` 步骤 1–9）。排序确定（表名、规范 PK、canonical values），`witness-determinism` 测试通过；无法最小时发 `WITNESS_NOT_MINIMAL` 并给出全部候选，不谎称 minimal。
- fk-check 的 rowid 识别问题已诚实处理：finding 本身无行 witness，在 `limitations` 说明，T009 用 after CREATE TABLE 的 FK 定义（fkid 按 SQLite 倒序映射，`witness.ts:resolveFkCheckRow`）解析出一行；解析失败时 flag 不 minimal。
- 见证均来自 runner 真实采集行（`normalizeSnapshot` 的 capture），无编造；`report.test.ts` 断言“每个 flat witness 都是某 finding 的 witness”。
- P2-2：UNIQUE 回归按**重复组键**（duplicate key）判新旧，新增行加入**已存在的重复组**时漏检（§3.2 实测：第三行重复 → `SUCCEEDED / NO_KNOWN_DAMAGE`，0 finding）。

### 2.6 危险 SQL 拦截：执行前拦截、字符串内关键字不触发不隐藏 — **FAIL（P1，见 §3.1）**

- 通过的部分：`ATTACH`/`DETACH`（首词检查）、`load_extension(`（全语句 code 扫描，字符串/注释已剥离）、`VACUUM INTO`、`PRAGMA writable_schema=ON`（未加引号的常规写法）、PRAGMA 单引号文件路径，均有测试覆盖且通过；字符串内关键字不触发（`INSERT ... VALUES ('ATTACH')` 允许，`sql-runner.test.ts:275–277`）；触发器体内 `ATTACH`/`PRAGMA`/`VACUUM` 在 SQLite 层即语法错误（本人用系统 sqlite3 3.45.1 实测），触发器体内 `load_extension` 可解析但 runner 的全语句扫描能拦住（探针 1：`REJECTED LOAD_EXTENSION`）；`VACUUM "INTO"` 加引号后 SQLite 即语法错误，无旁路。
- **失败的部分（P1）**：`PRAGMA writable_schema` 可通过**加引号的 pragma 名**（`"writable_schema"` / `[writable_schema]` / `` `writable_schema` `` / `main."writable_schema"`）、**非 1 的非零整数值**（`=2`）、以及 PRAGMA 文件路径用**双引号字面量**（`PRAGMA temp_store_directory="/tmp"`）绕过拦截，并在真实 WASM 内核中实际生效。详见 §3.1。

### 2.7 隐私：全程零外部请求、零 localStorage/IndexedDB — 通过

- 源码 grep：`src/` 内无 `fetch(` / `XMLHttpRequest` / `WebSocket` / `localStorage` / `sessionStorage` / `indexedDB` 调用（仅注释提及与 `new Worker`）；`vite.config.ts` 无 service worker/workbox；`package.json` 无遥测依赖。
- 实测：e2e `privacy.spec.ts` 与 `offline.spec.ts` 通过（43 e2e 内含）；`npm test` 的 S0 G 项：0 外部请求、localStorage/IndexedDB 为空；worker harness 第 6 项“no-persistence”PASS。
- 冷加载离线无法服务（无 service worker）属实（e2e test 42 明确断言为 recorded limitation），但记录位置只有 `T012_PROGRESS.md`（untracked 进度文件）与测试注释，`docs/LIMITATIONS.md`（计划 §3 布局列出）不存在，README 也未提及。见 P2-6。

### 2.8 许可证 — 部分通过（P2，归 T014）

- 项目 MIT：`LICENSE` 存在（MIT 全文），`package.json` `"license": "MIT"`。
- 第三方许可**不清楚**：`THIRD_PARTY_NOTICES.md`、`SBOM`、`SOURCE_MANIFEST.csv`、`SHA256SUMS.txt` 均不存在（属 T014 交付，本轮不视为 T013 冻结候选的缺失功能，但须在 T014 补齐）；README.md:35 只写“SQLite is public domain”，未提及 `@sqlite.org/sqlite-wasm` npm 包自身的许可——其实测 `node_modules/@sqlite.org/sqlite-wasm/package.json` 的 `"license"` 字段为 **`Apache-2.0`**（SQLite 库本身 public domain，但该分发包的 JS/WASM 包装代码为 Apache-2.0）。README.md:8 状态行亦过期（“S0 PoC only (T001). No product features implemented yet.”，与 T012 已完成不符）。见 P2-5。

### 2.9 附加核对

- **30 fixture golden 真实性（抽查 ≥3 个）**：本人独立跑真实 pipeline（`runMigration` + `assembleReportForSql`，探针 2），MDD-01、MDD-07、MDD-26 的 execution / impact / witness ids / `transactionOpenAfterError` / `rowDiffSummary` / SQL SHA-256（与 Node crypto 对照）/ 18 字段 / 报告 JSON 不含完整 SQL 文本 / committed rowCounts / MDD-26 的 `rowCountsAtFailure` **逐项与 expected.json 一致**（§5 表）。另：`tests/unit/fixtures.test.ts` 是独立 oracle（自写 snapshot/rowDiff，不复用产品 diff 代码，直接对 WASM 跑 SQL 再对照手算 expected.json），`report.test.ts` 跑全量 30 个 golden report 对照；两者均通过。expected.json 无索引字段属实——golden 只断言 index coverage 全满（`index-diff.test.ts` 多处 `indexCoverage == "full"`；`verify_fixtures.mjs` 为静态检查，不含索引字段）。
- **报告 18 字段与 SQL hash**：实测字段数 18、顺序与冻结 schema 一致（`report.test.ts` 逐字段断言亦通过）；SHA-256 与 Node `crypto` 计算值逐字节一致；报告 JSON 不含完整 SQL 文本。
- **Worker 接线真实（非 stub）**：`src/worker/sqlite.worker.ts` 头注“T003 adapter stub is gone”；`src/` 内无 stub/TODO/FIXME（除该注释）；worker harness 10/10 真实 RUN（instanceIds 严格递增、每次销毁后 live DBs 0、MDD-01 端到端与 expected.json 一致）；e2e 30 个 fixture 全部走真实浏览器 UI + Worker；`startRun` 每次运行新建 Worker。
- **UI**：无真实数据库连接输入框（`src/app`、`src/ui` grep 无 connection string / DB URL / host / password 相关输入）；结果区两轴分开显示，无“生产安全”措辞（`ResultSummary.tsx`、`result-helpers.ts` 明确“NO_KNOWN_DAMAGE 不是安全结论”）；免责声明固定出现在 header、footer 与结果区。措辞问题见 P2-3。

---

## 3. P1 清单（阻断，须修复后重审）

### P1-1 — 危险 SQL 拦截可被绕过：加引号的 `PRAGMA writable_schema`、非 1 真值与双引号文件路径均放行且实际生效

- **规格依据：** 项目书 §9.2（“Worker 内拒绝 ATTACH / DETACH、扩展加载、`PRAGMA writable_schema=ON` 和任何可能逃逸到文件路径的操作”）、计划 §5 T006 验收（“拒绝 ATTACH/DETACH、扩展加载和危险 PRAGMA”）、计划 §9 P1（“危险 SQL 可访问宿主文件”）。
- **根因：** `src/worker/sql-runner.ts:433` 的 `TRUTHY_PRAGMA_VALUE = /^(on|1|true|yes)$/i` 只认 4 个真值拼写；`:486` 的 PRAGMA 正则要求 pragma 名为**不带引号**的标识符（`([A-Za-z_][\w$]*)`），且 `codeOnly()` 会把双引号/反引号/`[]` 内的内容替换为空格，导致加引号的 pragma 名根本匹配不到正则；`stringLiterals()`（`:~400`）只收集**单引号**字面量，双引号路径不在 `PRAGMA_FILE_PATH` 检查范围内。
- **复现（本人探针 1、2，真实 WASM 3.54.1；另用系统 sqlite3 3.45.1 交叉确认 SQLite 语义）：**

  | 输入 | `validateMigrationSql` | 实际效果 |
  |---|---|---|
  | `PRAGMA writable_schema = ON;` | REJECTED | —（对照组） |
  | `PRAGMA "writable_schema"=ON;` | **ALLOWED** | WASM 内 `PRAGMA writable_schema` 读回 **1**；`runMigration` 返回 **SUCCEEDED** |
  | `PRAGMA [writable_schema]=ON;` | **ALLOWED** | 同上（python 交叉：flag=1） |
  | `` PRAGMA `writable_schema`=ON; `` | **ALLOWED** | 同上 |
  | `PRAGMA main."writable_schema"=ON;` | **ALLOWED** | 同上 |
  | `PRAGMA writable_schema=0x1;` | **ALLOWED** | WASM 内 flag=1 |
  | `PRAGMA writable_schema=2;` | **ALLOWED** | python 交叉：flag=1（SQLite 视任意非零整数为真） |
  | `PRAGMA temp_store_directory="/tmp";` | **ALLOWED** | python 交叉：`temp_store_directory` 被置为 `'/tmp'`（双引号 DQS 回退按字符串处理） |

  对照：`PRAGMA writable_schema=0;`、`PRAGMA writable_schema=OFF;`、裸读 `PRAGMA writable_schema;` 仍为 ALLOWED（正确，不应拦截）。
- **影响：** `writable_schema=ON` 后用户 SQL 可直接写 `sqlite_master`，绕过外键/约束结构；文件路径 pragma 可指向宿主路径。实际 blast radius 受限（数据库是 `:memory:`、运行后销毁、SQL 作者即用户本人、无真实文件系统挂载），故定 P1 而非 P0；但它直接违反 T006 的明文验收与 §9.2 边界，且现有测试只覆盖不带引号的写法（`tests/integration/sql-runner.test.ts:235–238`），属于“门禁声称已拦截、实则放行”。
- **不成立的旁路（已排除，不列为问题）：** `ATTACH`/`DETACH`/`VACUUM INTO` 加引号关键字——SQLite 对其报语法错误；`EXPLAIN ATTACH`——不执行（`database_list` 不变）；触发器体内 `ATTACH`/`PRAGMA`/`VACUUM`——SQLite 语法错误；触发器体内 `load_extension`——可解析但 runner 全语句扫描已拦截。
- **FIX 任务包：** 见 §6 FIX-R1（只写任务包，不执行修复）。

---

## 4. P2 清单（列明影响；P1 修复后由 FIX 会话一并评估是否同批处理）

### P2-1 — 超时/取消后 after-capture 会被仍在装的 progress handler 打断（大表）；超时预算计入 fixture 搭建，原因可能误标

- **证据：** `sql-runner.ts:982` 安装 progress handler，`:1070` 的 after-capture 仍在其保护下，`:1104` 才在 `finally` 清除。探针 3（2000 行表 + 长递归 CTE，`timeoutMs=1000`，搭建可在预算内完成）：`executionStatus=INCOMPLETE, timedOut=true, incompleteReason=after-capture-incomplete, after.captured=false, sqliteError="SQLITE_INTERRUPT … SELECT * FROM \"t\" ORDER BY \"id\""`。小表探针（探针 1，`timeoutMs=50`）after-capture 侥幸成功（单条捕获查询不足 1000 条 VM 指令），故该缺陷与表大小相关。
- **影响：** 结论仍 fail-closed（INCOMPLETE/UNPROVABLE，无错误安全断言），但超时/取消路径下大表的 failure-time 状态证据丢失，且 `incompleteReason` 写的是捕获失败而非超时。另：`timeoutMs=50` 的极端探针显示预算从函数入口起算、含 fixture 搭建与 before-capture，搭建期内超时报 `before-capture-incomplete` 且 `timedOut=false`（原因误标）；真实 5000 ms 限额下 ≤2000 行搭建约百毫秒级，不会触发，仅为报告精度问题。
- **处置：** P2，延期至 FIX-R1 同批或其后 FIX-R2；修复方向：after-capture 前先清 handler（finally 已在回滚前清 handler，提前到捕获前即可；捕获查询受 `MAX_ROWS` 约束，无需超时保护）。

### P2-2 — UNIQUE 回归按重复组键判新旧：新增行加入已存在的重复组时漏检

- **证据：** `invariant-check.ts:839–840`：`newKeys = afterKeys.filter(k => !beforeKeySet.has(k))`，组键为重复列值的 canonical 形式。探针 3：seed 已有两行同 email，迁移再插入第三行同 email → 报告 `SUCCEEDED / NO_KNOWN_DAMAGE`，0 finding、0 witness。
- **影响：** 迁移引入的新违规行不可见。范围窄（须 seed 已含重复组；30 个 fixture 均不覆盖——MDD-20 是反向情形：既有重复 + 迁移失败，须保持 safe，组键语义正是为它设计的）。修复须保住 MDD-20（只比较新增**行身份**，而非组键存在性）。
- **处置：** P2，FIX-R2 候选。

### P2-3 — ResultSummary 的未提交状态提示措辞与报告的 committed 判定不一致

- **证据：** `src/ui/ResultSummary.tsx:85–89`：“The snapshot above contains uncommitted state from a transaction that was still open when the error occurred.” 但界面展示的 counts/diffs 来自 committed 状态（`afterRollback`），报告 `limitations` 的原文是准确的（“the failure-time snapshot describes uncommitted transaction state … this report judges committed state, not the preview”）。
- **影响：** 用户可能误以为所见结果是未提交快照（对 MDD-26，所见恰是回滚后的 committed 状态：3 行完整）。报告本身正确，属 UI 文案缺陷。
- **处置：** P2，一句话文案修复（改为与报告 limitation 一致的表述），可随 FIX-R1 同批。

### P2-4 — 浏览器内 CANCEL 的 flag 路径实际不可达；真正生效的是 worker terminate

- **证据：** `sqlite.worker.ts:17–18,181–185` 称 CANCEL 置同线程 flag、由 runner progress handler 轮询；但 `runMigration` 是同步执行，Worker 事件循环在运行期间无法派发 `onmessage`，flag 只能在运行结束后才被设置。真正生效的是 `worker-client.ts` 的 `cancel()`（先 post CANCEL 再 `worker.terminate()`），且 e2e/harness 均验证 terminate 路径有效（取消后 INCOMPLETE；harness “3-cancel-mid-run”两次均为 `completed-before-cancel` 分支，即 CANCEL 到达时运行已完成——该分支被显式记录，非 flake）。
- **影响：** 取消功能本身有效（terminate），无用户可见缺陷；仅 worker 注释与 `handleCancel` 的 `self.close()` 语义被夸大，且 Node worker_threads（SAB token）与浏览器两条路径的注释未区分。另：`worker-test.log` 的 ticks 探针与 CANCEL 测试在本轮全量 + 两次隔离重跑中均一次通过，未见历史 flake（已知项“隔离重跑通过”证实）。
- **处置：** P2，文档/注释修正，可随 FIX-R1 同批。

### P2-5 — 第三方许可未落实：无 THIRD_PARTY_NOTICES/SBOM，README 许可表述不准确且状态行过期

- **证据：** `THIRD_PARTY_NOTICES.md`、`SBOM*`、`SOURCE_MANIFEST.csv`、`SHA256SUMS.txt` 均不存在；`README.md:35` 只写“SQLite is public domain”，但实测 `@sqlite.org/sqlite-wasm` 包的 `package.json` `"license"` 为 `Apache-2.0`（SQLite 库 public domain，分发包的 JS/WASM 包装代码 Apache-2.0）；`README.md:8` 状态行仍为“S0 PoC only (T001). No product features implemented yet.”。
- **影响：** 发布包的许可合规不完整；README 会误导读者对当前完成度的判断。属 T014 交付范围（计划 §14 发布清单），不在 T013 冻结候选的功能验收内。
- **处置：** P2，延期至 T014（须核对全部依赖许可并生成 THIRD_PARTY_NOTICES + SBOM，同时刷新 README 状态行与许可段）。

### P2-6 — 冷加载离线限制只记录在进度文件里，未进入用户可见文档

- **证据：** `tests/e2e/offline.spec.ts:19–21` 称冷加载离线“recorded in T012_PROGRESS.md as a known limitation”；`docs/LIMITATIONS.md`（计划 §3 布局列出）不存在，README 未提及；e2e test 42 断言“offline reload is not served (no service worker)”通过。
- **影响：** 限制本身属实且已测试，但只存在于 untracked 进度文件与测试注释中，发布时用户不可见。
- **处置：** P2，延期至 T014（写入 `docs/LIMITATIONS.md` 与 README）。

### P2-7 — UI 侧危险 SQL 检测器（dangerous-sql.ts）存在与 runner 相同的盲区，且漏掉 temp_store_directory

- **证据：** `src/ui/dangerous-sql.ts:146` 的真值正则同样只认 `^(1|on|true|yes)`，pragma 名正则同样不接受引号；`:85–89` 的 `PRAGMA_FILE_PATH_NAMES` 仅含 `database_list/journal_mode/wal_checkpoint`，`temp_store_directory` 不在其中（且 strip 后单引号路径也会使 `rawValue` 为空）。
- **影响：** 仅为提交入口的提示（runner 是权威），但 P1-1 修复后若 UI 不同步，粘贴绕过写法时用户得不到警告、却拿到 FAILED，体验不一致。
- **处置：** P2，纳入 FIX-R1 范围一并修复（见 §6）。

---

## 5. P3 清单（记录，不阻断）

- **P3-1 — PK 被整体移除时 `primaryKeyChanged` 不触发。** `schema-diff.ts:273–288`：`effectivePrimaryKey` 在解析无 PK 时回落到 fixture 声明 PK，故移除 PK 约束后前后 PK 仍“相等”。无 fixture 覆盖；schema 仍报 `TABLE_CHANGED`（normalizedSql 差异），行仍按声明 PK 列匹配（确定性未失）。修复方向：区分“解析出无 PK”与“解析失败”，仅前者参与比较。
- **P3-2 — 跨表移动且 PK 列改名时不发 uncertainty。** `witness.ts:514 rowMoved` 与 schema-diff 的表 rename 嫌疑均要求 PK 列名相同；表与 PK 列同时改名时，行按 deleted+inserted 报告（符合“不推断 rename”的 fail-closed 行为），只是不带 `IDENTITY_MAPPING_UNCERTAIN`，impact 为 DATA_LOSS 而非 UNPROVABLE。无 fixture 覆盖；修复需额外的重叠信号以避免无关表值巧合误报。
- **P3-3 — CHECK 求值器对 TEXT 的算术按 SQLite 语义有偏差。** `invariant-check.ts` 的 `arithmetic()` 对非数字操作数返回 null，而 SQLite 会把 TEXT 转数字（如 `'10' + 1 = 11`）。无 fixture CHECK 用到算术；其他不支持的构造已走 UNPROVABLE。低影响。
- **P3-4 — protocol.ts 注释不精确。** `RunResponse` 文档称 `transactionOpenAfterError` 时“snapshots describe uncommitted state”；实际报告按 committed 判定，preview 仅是 failure-time 快照。仅文档。
- **P3-5 — witness 的 UPDATE 语句解析边角。** `witness.ts:statementFacts` 按逗号切 SET 子句、按 `\bWHERE\b` 截断；SET 值含逗号的函数调用或含 WHERE 字样的字符串字面量可能解析不全；解析失败时记为空列集、按 fail-closed 判为 damage（注释 V5），fixtures 不受影响。低影响。

---

## 6. FIX 任务包（仅 P1；只写任务包，不执行修复）

### FIX-R1 — 封堵危险 SQL 拦截旁路（P1-1 + P2-7）

- **TASK_ID:** FIX-R1
- **PROJECT_ID:** P041
- **BASE_COMMIT:** 3486b98
- **MODEL_ROLE:** 修复（全新独立会话）
- **GOAL:** 使 `validateMigrationSql` 拒绝一切等价的 `PRAGMA writable_schema` 启用写法与一切 PRAGMA 文件路径写法（含引号变体），UI 检测器同步；现有允许项（`writable_schema=OFF/0`、裸读、`foreign_keys=ON/OFF`、字符串内关键字）保持放行。
- **根因：** 见 §3 P1-1：pragma 名正则不接受引号名；真值集合只认 `on/1/true/yes`，而 SQLite 视任意非零整数为真；文件路径检查只收集单引号字面量，双引号字面量（DQS 回退）漏网。UI 检测器另有 `PRAGMA_FILE_PATH_NAMES` 白名单缺失 `temp_store_directory`。
- **改动范围（只读下列文件，其余不动）：**
  - `src/worker/sql-runner.ts` — `validateMigrationSql`（及共用的 `codeOnly`/`stringLiterals`，如需）：pragma 名先去引号再匹配（`"`、`` ` ``、`[]`，含 `schema.` 前缀后的引号名）；`writable_schema` 的真值判定改为“除显式 `0`/`OFF`/`FALSE`/`NO`（不区分大小写、允许加引号）与无值裸读外一律拦截”，即拒绝 `2`、`0x1`、`'ON'` 等一切启用写法；文件路径检查同时收集双引号字面量（DQS 回退按字符串处理），或直接对 PRAGMA 语句的全部引号内容（含双引号）做 `/`、`\` 检查。
  - `src/ui/dangerous-sql.ts` — 同步上述三点；`PRAGMA_FILE_PATH_NAMES` 补 `temp_store_directory`（及任何接受路径的 pragma 名，或改为与 runner 一致的“任意 PRAGMA + 含路径分隔符的引号内容即拦截”）。
  - `tests/integration/sql-runner.test.ts` — 补拒绝用例：`"writable_schema"` / `[writable_schema]` / `` `writable_schema` `` / `main."writable_schema"` 各配 `=ON`；`=2`、`=0x1`；`PRAGMA temp_store_directory="/tmp"`（双引号）与 `='/tmp'`（单引号）；触发器体内 `SELECT load_extension`（已拦截，补断言防回归）；放行用例：`=0`、`=OFF`、裸读、`foreign_keys=ON`、字符串内 `'ATTACH'`。
  - `tests/unit/ui.test.ts` — 对 `detectDangerousSql` 补同样的引号/真值/路径用例。
- **禁止修改：** 其余源码、fixtures、expected.json、UI 文案（P2-3 另行处理）、`verify/` 下规格文件。
- **验收命令（工作目录，全部 exit 0；退出码用 `> log 2>&1; echo $?` 取真实值）：**
  ```bash
  npm run typecheck
  npm run test:sql-runner
  npm run test:ui
  npm run test:partial-failure
  ```
  另须用本报告 §3 的复现表逐项手工验证：8 个旁路输入全部 REJECTED 且对应 runner run 返回 FAILED、无 DB 创建；4 个放行输入仍 ALLOWED。验证方法：复用 T013 探针做法（esbuild 打包 `/tmp` 探针调 `validateMigrationSql` + `runMigration`，或等价的 vitest 用例），不许只凭正则推断。
- **完成定义：** 验收命令全过；复现表 8/8 拦截、放行项 0 误伤；修复后回 T013 新一轮独立复审。

---

## 7. 已知项逐项验证（协调员交代，本人独立验证，非采信）

| 已知项 | 结论 | 证据 |
|---|---|---|
| test:partial-failure 的 CANCEL 测试 timing 敏感（worker terminate exitCode 偶为 1 而非 0），隔离重跑通过 | **证实（本轮未复现 flake）**。本轮全量 + 隔离重跑各一次均 exit 0；CANCEL 测试 735ms 通过；worker harness 的 cancel-mid-run 两次均为 `completed-before-cancel` 分支（CANCEL 到达时运行已完成），属已处理的分支而非 flake | `T013_LOGS/test.log:276`、`T013_LOGS/test-partial-failure-isolated.log`、`T013_LOGS/test-worker-isolated.log` |
| test:worker 的 ticks 探针在高负载下曾走 0 步，隔离重跑通过 | **证实（本轮未复现）**。本轮全量：主线程 ticks 前进 8 步（S0 F）/ 5 步（harness 10-run）；隔离重跑：8 步；均 >0 | `T013_LOGS/test.log`、worker 隔离日志 |
| worker-test.log 的再生版曾被 commit 一次（自 T003 起为 tracked 文件） | **证实**。`git log -- tests/integration/worker-test.log`：`d00a56e`（T003）与 `8896e12`（T010-INT）两次 commit；本轮测试又改动了它，已 `git checkout --` 恢复 | git log 输出；审查后 `git status` 无已追踪修改 |
| 冷加载离线无法服务（无 service worker，记为 recorded limitation） | **证实内容，补充记录位置**。e2e test 42 通过（离线 reload 不被服务）；但“记录”仅见于 `T012_PROGRESS.md`（untracked）与测试注释，`docs/LIMITATIONS.md` 与 README 均无。见 P2-6 | `tests/e2e/offline.spec.ts:19–21,70` |
| expected.json 无索引字段，golden 只断言 coverage 全满 | **证实**。30 个 expected.json 均无索引字段；`index-diff.test.ts` 多处断言 `indexCoverage == "full"`；`verify_fixtures.mjs` 不含索引检查 | grep；`tests/unit/index-diff.test.ts:121,151,236,390,419` |
| MDD-07 删后 PK 在别表重现视为 moved | **证实**。`users.user_001` 删后 `people.user_001` 同名 PK 列重现，`rowMoved`（`witness.ts:514`）判 moved，witness 仅 `members:org_001,user_001`；§5 实测一致 | §5 MDD-07 行 |
| RELATIONSHIP_UNPROVABLE 仅在无 damage 时才迫使 UNPROVABLE | **证实**。探针 4：MDD-01 报告含两个 `RELATIONSHIP_UNPROVABLE` finding，同时 `impact=DATA_LOSS`；`report.ts:deriveImpactStatus` 先算 damage classes，damage 为空时才查 `unprovableContracts` | 探针 4 输出；`report.ts` |

---

## 8. 独立 golden 抽查（本人跑真实 pipeline，探针 2、4；expected.json 逐项比对）

| 场景 | execution | impact | witnessIds | txnOpenAfterErr | rowDiffSummary | SHA-256 | 字段数 | 备注 |
|---|---|---|---|---|---|---|---|---|
| MDD-01 | SUCCEEDED ✓ | DATA_LOSS ✓ | `users:user_001, sessions:session_001` ✓ | false ✓ | 7/0/0/0 ✓ | 与 Node crypto 一致 ✓ | 18 ✓ | 另含 2 个 `RELATIONSHIP_UNPROVABLE` finding，impact 仍为 DATA_LOSS（§7） |
| MDD-07 | SUCCEEDED ✓ | RELATIONSHIP_BREAK ✓ | `members:org_001,user_001` ✓ | false ✓ | 1/2/0/2 ✓ | 一致 ✓ | 18 ✓ | `foreign_key_check` 为空，contract 检出 2 orphan；`people` 表 moved 语义正确 |
| MDD-26 | FAILED ✓ | NO_KNOWN_DAMAGE ✓ | `[]` ✓ | **true** ✓ | 0/0/0/0 ✓ | 一致 ✓ | 18 ✓ | committed `legacy_items:3`；failure-time `new_items:0`；报告含 `preview:` limitation |

三场景报告 JSON 均不含完整 SQL 文本；SQLite 版本 3.54.1（与 S0 报告一致）。

---

## 9. 未验证项

无。8 个重点 + 附加核对（golden、报告字段/hash、Worker 接线、UI、隐私、许可）均已验证。Windows 未实测（`WINDOWS_NOT_TESTED`，属计划内已知边界，非本任务范围）。

---

## 10. 审查结论

- **0 P0 / 1 P1 / 7 P2 / 5 P3。RESULT: FAIL。** 唯一阻断项是 P1-1（危险 SQL 拦截旁路）；其余 8 个重点中 7 项通过、1 项（危险 SQL）部分通过。
- 须执行 FIX-R1（§6），修复后回 T013 新一轮独立复审；P2 可在 FIX-R1 同批或随后 FIX-R2 处理，其中 P2-5/P2-6 明确延期至 T014。
- 工作树：除 `06_reviews/T013_REVIEW.md`（本报告）、`T013_PROGRESS.md`、`T013_LOGS/`（untracked）外无任何修改，无 commit；HEAD 仍为 3486b98。

---

## 附：证据路径

- 本报告：`06_reviews/T013_REVIEW.md`
- 进度文件：`T013_PROGRESS.md`（untracked）
- 验收日志：`T013_LOGS/typecheck.log`、`T013_LOGS/test.log`、`T013_LOGS/test-e2e.log`、`T013_LOGS/verify-fixtures.log`、`T013_LOGS/test-partial-failure-isolated.log`、`T013_LOGS/test-worker-isolated.log`
- 独立探针（/tmp，不提交）：`/tmp/t013-probe.ts`（validator + WASM 直验 + 小表超时）、`/tmp/t013-probe2.ts`（ws=2 + 三场景 golden + 大表超时 50ms）、`/tmp/t013-probe3.ts`（大表超时 1000ms + UNIQUE 新行入旧组）、`/tmp/t013-probe4.ts`（MDD-01 findings）；系统 sqlite3 交叉探针见 shell 历史（触发器体、引号 pragma、`EXPLAIN ATTACH`、`VACUUM "INTO"`）
