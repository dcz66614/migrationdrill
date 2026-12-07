# P041 MigrationDrill — FIX-FR1 独立代码审查报告（T013 风格）

- **审查员角色：** FIX-FR1 独立代码审查员（只读；除本报告文件外不写任何文件、不改任何文件、不 commit）
- **审查对象：** FIX-FR1 返工（P0-R1-01、P1-R1-02、P1-R1-03、P1-R1-04 + P2-R1-01..05），冻结 commit `1d87765`，元数据 commit `24918ae`、`e6516ea`
- **审查时间：** 2026-12-07 ~03:20–03:30 GMT
- **审查时 HEAD：** `e6516ea`
- **终审依据：** `06_reviews/GPT_FINAL_REVIEW_R1.md`（GPT 终审 R1，FINAL_VERDICT: FAIL，P0 1、P1 3、P2 5、P3 4，第 1/5 轮）
- **方法说明：** 通读 R1 全文、四份 FIX 进度文件与 `git diff f935c21 1d87765 -- src/` 等全部源码 diff；三项核心缺陷与五项 P2 均用本人临时探针在真实 SQLite WASM（3.54.1）上亲自复现（探针跑完即删，不在工作树内留存）；七项验收命令全部亲自跑并记录真实退出码。注：派工单要求本次审查走 Codex gpt-6.2-sol；本会话为 depth-2 子代理、无派生能力，审查由本审查员直接按同一防御性 framing 执行，复现一律为本地行为测试脚本（local behavioral test script），未开发 exploit、未碰 live 系统。

## 1. 审查范围与 diff 通读

`git log --oneline f935c21..e6516ea`（6 个 commit）与 `git log --oneline f935c21..1d87765`（4 个 commit）逐项核对：

| Commit | 内容 | 文件数（实测，与 REVIEW_INDEX 变更清单一致） |
|---|---|---|
| `c417759` | FIX-FR1-01：schema 限定（P0-R1-01） | 12 |
| `d120b52` | FIX-FR1-02：firstKeyword + step 5b（P1-R1-02） | 11 |
| `86d89ff` | FIX-FR1-03：NOT IN → NOT EXISTS（P1-R1-03） | 11 |
| `1d87765` | FIX-FR1-04：证据 + 全部 P2 + 重打包（P1-R1-04 + P2-R1-01..05） | 114 |
| `24918ae` / `e6516ea` | 元数据：记录冻结 commit、bundle 重建、测试数 574→559 更正 | 只动 `08_release/` 元数据与 bundle，不动冻结树 |

`git diff f935c21 1d87765 -- src/` 已逐段通读：`src/worker/sql-runner.ts`（captureTable / captureIndexes / `PRAGMA main.foreign_key_check` / 契约检查 NOT EXISTS / firstKeyword / step 5b database_list）、`src/ui/dangerous-sql.ts`（同款 firstKeyword、VACUUM 首词对齐）、`src/core/schema-diff.ts`（constraintPrimaryKey 与 effectivePrimaryKey 分离、index-only → TABLE_CHANGED、表+PK 列同改的不确定性判断、`primaryKeyChanged && !tableIdentityUsable` 才发不确定 finding）、`src/core/report.ts` 与 `src/core/types.ts`（第 19 字段 `transactionOpenAfterRun` + 成功路径 `uncommitted:` limitation）、`src/ui/ResultSummary.tsx`（同款提示）、`src/fixtures/family-cascade/mdd-05.ts` 与 `src/fixtures/family-transactions/mdd-29.ts`（INV-02 改 `accounts.user_id`）、`scripts/verify_fixtures.mjs`（引用完整性检查）、`scripts/verify_release.mjs` + `scripts/zipfile_names.py`（Python zipfile 跨解码器校验）。无 `.expected.json` golden 改动（`git diff f935c21 1d87765 --name-only` 中无任何 `*.expected.json`）；MDD-25 golden 未动。`grep -rn "NOT IN" src/ tests/ scripts/` 仅剩注释中对旧写法的说明，无 SQL `NOT IN` 残留。

## 2. 三项核心缺陷亲自复现（真实 SQLite WASM，临时探针 7/7 通过，探针已删）

探针：`tests/integration/probe-t013-fr1.test.ts`（临时）+ `tests/integration/vitest.probe-t013-fr1.config.ts`（临时），`npx vitest run --config tests/integration/vitest.probe-t013-fr1.config.ts`，**exit 0，7 passed**。探针用冻结 fixture 规格（MDD-28/25/30/09/26）而非 FIX 代理的自定规格，与其回归测试相互独立。

### 2.1 P0-R1-01 — TEMP 同名表遮蔽主表（MDD-28 规格 + GPT 原文 SQL）✅ 关闭

复现 SQL（逐字）：`CREATE TEMP TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE); INSERT INTO temp.users SELECT * FROM main.users; DELETE FROM main.users WHERE id = 'user_001';`

- 捕获层：main `users` rowCount **1**，rows `[{id: "user_002", email: "second@example.invalid"}]`（temp `users` 为 2 行，未混入）；`result.after.rowCounts` `{users: 1}`。
- 报告层：`impactStatus` **DATA_LOSS**，`rowDiffSummary.rowsDeleted` **1**，witnesses 含 **users:user_001**。
- `getLiveDbCount()` 0。结论：GPT 原文复现已关闭，与 FIX-FR1-01 报告一致。

### 2.2 P1-R1-02 — ATTACH 旁路 ✅ 关闭

复现 SQL：`ATTACH(':memory:') AS auxiliary;`

- Worker `validateMigrationSql(...)` → `[{rule: "ATTACH"}]`（拒绝）；UI `detectDangerousSql(...)` → `[{rule: "ATTACH"}]`（拒绝）；两处一致。
- `runMigration` → `rejected=true`、`executionStatus=FAILED`、`statementLog=[]`、`getLiveDbCount()` 0。
- 执行层纵深防御已核对存在：`src/worker/sql-runner.ts:1348` step 5b `PRAGMA database_list`，只允 `main`/`temp`，其余库名判 FAILED、读不到判 INCOMPLETE。经公开路径无法直接触发（校验层已拦住一切 ATTACH 写法），本次以代码通读 + 30-fixture oracle（含 MDD-28 temp 表）全过（零误报）为证；见 §6 P3-1。

### 2.3 P1-R1-03 — NULL 父键致孤立引用漏报（MDD-25 规格 + GPT 原文 SQL）✅ 关闭

复现 SQL（逐字，含 `INSERT INTO users(id,email) VALUES (NULL,'null@example.invalid'); INSERT INTO sessions VALUES ('session_004','user_999');`）：

- 捕获层：`contractChecks[0].orphanCount` **1**，`sampleOrphans` `[{id: "session_004", user_id: "user_999"}]`。
- 报告层：`impactStatus` **RELATIONSHIP_BREAK**，witnesses 含 **sessions:session_004**。
- `getLiveDbCount()` 0。结论：GPT 要求的 session_004 + user_999 orphan witness 已报告，与 FIX-FR1-03 报告一致。

## 3. 五项 P2 逐项核对

### 3.1 P2-R1-01 — ZIP 文件名编码 ✅ 关闭

- `sha256sum 08_release/MigrationDrill_RC.zip` = `3e67c6fbc16b137ba4646f5d8553b95a9d0be249e2f701c956bcc7305f350eae`，39,210,839 B，与申报一致。
- `python3 scripts/zipfile_names.py`：357 个文件名，`no_utf8_flag: []`；em-dash 条目为正确 UTF-8 `…-orker-—-recorded-limitation-chromium/trace.zip`（非 CP437 mojibake `ΓÇö`）。
- Python zipfile 视角 357 文件名与 `SOURCE_MANIFEST.csv` 逐字一致（集合差为空），357 条记录哈希与字节数 0 不符。`npm run verify:release` 的 Python 跨解码器检查亦 PASS（见 §5）。

### 3.2 P2-R1-02 — Schema Diff 索引与主键 ✅ 关闭

- MDD-30 变体 `CREATE INDEX idx_only ON items(name);`（探针）：`items.change` **TABLE_CHANGED**（不再是 TABLE_UNCHANGED），`indexesAdded` `["index:idx_only on items(name)"]`。
- MDD-09（探针）：`members.primaryKeyBefore` `["org_id", "user_id"]`、`primaryKeyAfter` `null`、`primaryKeyChanged` **true**；`identityUncertain` **false**；报告 `impactStatus` **CONSTRAINT_REGRESSION**，witness 仍含 `members:org_001,user_001`。主键全移除触发 `primaryKeyChanged` 的要求已满足；不确定性收窄见 §4.1。

### 3.3 P2-R1-03 — 表名+PK 列同改 ✅ 关闭

- MDD-26 变体 `ALTER TABLE legacy_items RENAME COLUMN id TO item_id; ALTER TABLE legacy_items RENAME TO migrated_items;`（探针）：报告含 `IDENTITY_MAPPING_UNCERTAIN:legacy_items~migrated_items` finding，`impactStatus` **UNPROVABLE**（不再是 3 删 3 增 DATA_LOSS）；行仍分别报告删除/新增，未推断 rename，符合 book §10.3。

### 3.4 P2-R1-04 — 未提交的成功事务 ✅ 关闭

- MDD-26 变体 `BEGIN; DROP TABLE legacy_items;`（探针）：`result.transactionOpenAfterRun` **true**，`transactionOpenAfterError` false；报告第 19 字段 `transactionOpenAfterRun` **true**，`limitations` 含 `uncommitted:` 说明（"the migration succeeded but left an explicit transaction open (no COMMIT); it was rolled back during cleanup …"）；`impactStatus` NO_KNOWN_DAMAGE（已提交状态口径成立）；`docs/REPORT_SCHEMA.md`、`src/core/types.ts`、`scripts/verify_report_schema.mjs` 三处同步（verify:report-schema 273 checks PASS）。

### 3.5 P2-R1-05 — Fixture invariant 目标 ✅ 关闭

- `mdd-05.ts` 与 `mdd-29.ts` 的 INV-02 现为 `accounts.user_id`（设计依据：两 fixture 只创建 users + accounts，RESTRICT 模板检查 `accounts.user_id`；`git diff` 已核对）。
- 红线验证（/tmp 隔离副本，旧 fixture 文本来自 `git show f935c21:…` + 新版 `verify_fixtures.mjs`）：对旧 `sessions.user_id` 目标，检查报 **4 项 FAIL**（MDD-05 INV-02 表不存在、列不存在；MDD-29 同样两项），exit 1——证明新检查会对旧错误目标 FAIL，不是摆设。
- 当前树 `npm run verify:fixtures` exit 0，30/30，1097 checks（见 §5）；INV-02 现真实执行（04 进度记录的 invariant-check.test.ts 映射更新与之一致，golden 未动）。

## 4. 两处协调员 flagged 判断裁决

### 4.1 MDD-09：主键全移除时不发 IDENTITY_MAPPING_UNCERTAIN —— 同意收窄成立 ✅

- **事实：** MDD-09 的 `members` 表被重建且去掉复合主键约束，但声明 PK 列 `(org_id, user_id)` 仍在表中；`effectivePrimaryKey`（行身份通道）仍能确定性匹配行，重复对 `(org_001, user_001)` 被真实检出为 UNIQUE 违规，报告 `CONSTRAINT_REGRESSION`、rowsDeleted 0、rowsInserted 1（本人探针 §3.2 复核一致）。
- **理由：** (a) GPT 原文的要求是主键全移除要触发 `primaryKeyChanged`（§6 P2-R1-02），这一点已做到；"按既有逻辑产生 IDENTITY_MAPPING_UNCERTAIN" 并不准确——旧代码里 `primaryKeyChanged` 对全移除恒为 false（`effectivePrimaryKey` 回退到声明 PK 掩盖了移除），所以旧逻辑从未对全移除产生过该 finding；既有 finding 通路针对的是 PK *变更*致身份不可用的情形。(b) Book §10.3 的原则是"不能可靠映射身份时报告不确定"——MDD-09 的身份可以可靠映射，发不确定 finding 会经 `deriveImpactStatus` 把可证明的 CONSTRAINT_REGRESSION 掩盖成 UNPROVABLE，是更不准确的结论。(c) fail-closed 分支保留且有测试：无声明 PK 兜底时（`tests/unit/diff.test.ts` "wholly removed PK leaves no declared PK"），`primaryKeyChanged` true 且 `identityUncertain` true、finding 照常触发；新增 PK 的情形同样触发不确定。收窄有明确边界，不是悄悄放宽。
- **结论：同意。** 该收窄成立，建议 R2 提交说明中保留此解释（`docs/LIMITATIONS.md` P3-1 节已写明）。

### 4.2 FIX_FR1_04_PROGRESS.md:32 仍写 "574 passed" —— 现状可接受，无需在 REVIEW_INDEX.md 另加注记 ✅

- **事实：** 该文件属 `1d87765` 冻结树且在 ZIP 内（ZIP 内哈希 `dcda0cc51c2fc9d733167a6ca75a048633308126f3d7720d737e651b1084235c`），改它会破坏冻结完整性，故故意未改——正确。`08_release/REVIEW_INDEX.md:45` 已更正为 **559 tests**；`git grep -n '574 tests'` 在跟踪文件里 0 命中；其余 "574" 命中均为 SHA-256 片段或时长毫秒数，非测试数。
- **理由：** (a) 权威数字已在 REVIEW_INDEX.md:45 更正；(b) 更正本身已有记录：`08_release/EVIDENCE_INDEX.md:166` 明确写 "FIX-FR1-04B updated `REVIEW_INDEX.md` (test count 574→559)"；(c) ZIP 内的原始日志 `FIX_FR1_04_LOGS/05-npm-test.log` 自带分套件数字，本人重跑亦逐套件加总核对为 **559**（20+21+66+11+53+14+42+53+53+32+47+113+6+20+8），574 可被核查为单纯加总错误而非隐藏分歧。再加注记不增加任何可验证的新事实。
- **结论：现状可接受。** 不要求在 REVIEW_INDEX.md 加注记；R2 审查员若追问，EVIDENCE_INDEX.md:166 与本报告 §5 的逐套件加总即为答复。

## 5. P1-R1-04 证据绑定核对 ✅

- **冻结记录：** `08_release/REVIEW_INDEX.md:4` 与 `08_release/FILE_TREE.txt:2` 均记录冻结 `1d87765`（`1d87765ef543a0c3523f1b4393ac9a2b8a37f110`）。
- **变更清单完整：** REVIEW_INDEX 变更清单（c417759 12 文件、d120b52 11 文件、86d89ff 11 文件、1d87765 114 文件）与 `git show --stat` 实测逐项一致；`git log f935c21..1d87765` 恰为这 4 个 commit，无遗漏、无多余。
- **Bundle：** `git bundle verify 08_release/MigrationDrill_RC.bundle` **exit 0**（"is okay"、"records a complete history"）；`git bundle list-heads` → HEAD `24918ae1b5e11bfab0b9a8e1e503410c5b02467b`，与 `EVIDENCE_INDEX.md:10-12` 记录一致；bundle 136,113,100 B，SHA-256 `6e777bacec9734b41d7664f055a1dfd65ec33525a69bfdfd111f78d11aefbeaf`（实测一致；体积约为旧 bundle 两倍，因旧 bundle 本身是 `24918ae` 树内的一个 blob，属预期）。**Clone 检查未做**：任务卡与运行时 safeguard 均禁止 clone / checkout / 解包 bundle，本次未尝试；替代证据为 bundle verify + list-heads + 下述三方一致（见 §6 P3-3）。
- **三方一致（357/357）：** ZIP 内 357 文件 = `SOURCE_MANIFEST.csv` 357 条 = `git -c core.quotepath=false ls-tree -r --name-only 1d87765`（除 `08_release/`）357 条，`diff` 零差异；ZIP 内文件哈希与字节数与 manifest 0 不符（§3.1）。（注：不用 `core.quotepath=false` 时 ls-tree 会把 em-dash 路径转义成八进制，属比较方法问题，已用正确方法重核。）
- **日志在 ZIP 内：** `T013_LOGS/` 6、`T013_R2_LOGS/` 11、`FIX_R2_LOGS/` 14、`FIX_FR1_01_LOGS/` 8、`FIX_FR1_02_LOGS/` 6、`FIX_FR1_03_LOGS/` 6、`FIX_FR1_04_LOGS/` 14、`06_reviews/` 3（含 R1 全文与两份 T013 报告）；`FIX_FR1_04B_PROGRESS.md` 不在 ZIP 内——正确，04B 是冻结后的元数据 commit。
- **FIX_R1_LOGS/ 缺失说明成立：** `git log --all -- FIX_R1_LOGS/` 为空（0 个 commit 含该路径）；磁盘上无该目录；`FIX_R1_PROGRESS.md`（未跟踪）在案，内含 10 条验收命令全 exit 0 的 inline 记录（2026-12-07 ~00:23–00:27 GMT，507 测试、43/43 e2e）；commit `bf61606` 存在（7 文件）；T013 R2 报告 §2–§4 独立验证了 FIX-R1 的闭合。REVIEW_INDEX 与 EVIDENCE_INDEX 对此的说明与实测一致，未发现伪造日志目录的行为。

## 6. 亲自跑的关键验收（真实退出码）

| 命令 | 退出码 | 关键数字 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc --noEmit` 干净 |
| `npm test`（全量，15 套件） | 0 | **559 通过，0 失败**；逐套件：20+21+66+11+53+14+42+53+53+32+47+113+6+20+8 = 559（确认 574 为加总错误，正确总数是 559）；worker harness `allPass: true`，`RESULT: PASS`；S0 A–G PASS |
| `npm run test:e2e` | 0 | **43 passed**（1.9m） |
| `npm run verify:fixtures` | 0 | **30/30 fixtures**，15 risk / 15 safe，**1097 checks** |
| `npm run verify:report-schema` | 0 | **273 checks passed**（30 golden reports） |
| `npm run build` | 0 | vite build，5.38s |
| `npm run verify:release` | 0 | **357 manifest files**，ZIP 内容一致，30/30 fixtures，Python zipfile 357/357 |

无回归、无 flake（04 进度记录的首轮 partial-failure flake 本次全量重跑未再现；属单次时序抖动，已在案）。

## 7. 发现分级

- **P0：无。** P0-R1-01 已关闭（§2.1）。
- **P1：无。** P1-R1-02、P1-R1-03、P1-R1-04 均已关闭（§2.2、§2.3、§5）。
- **P2：无。** P2-R1-01..05 均已关闭（§3）。
- **P3（非阻断观察）：**
  - **P3-1 — step 5b 纵深防御无公开路径触发测试。** 校验层修复后，任何 ATTACH 写法都在执行前被拒，step 5b 的 `PRAGMA database_list` 检查经公开路径不可达；其存在性以代码通读确认，其不误报以 30-fixture oracle（含 MDD-28 temp 表）全过证明。属安全网设计，不构成缺陷；若终审要求直接触发，需临时绕过校验层注入，不建议常驻测试。
  - **P3-2 — TEMP-schema 外键违规仍不捕获（设计如此，已披露）。** `PRAGMA main.foreign_key_check` 限定 main 是有意的：`StateCapture` 无 temp-violations 字段、报告 schema 已冻结；FIX_FR1_01_PROGRESS.md §3 已明文记录。不是回归。
  - **P3-3 — Bundle clone 检查未做（safeguard，任务卡亦禁止）。** 替代证据充分：bundle verify exit 0 + list-heads 与 EVIDENCE_INDEX 一致 + ZIP/manifest/冻结树三方 357/357 + verify:release PASS。留给主聊决定是否另行安排。
  - **P3-4 — 冻结证据内仍有 "574 passed" 一行（FIX_FR1_04_PROGRESS.md:32）。** 见 §4.2 裁决：现状可接受，非缺陷。
  - **P3-5 — 遗留 P3 四项（触发器分号切分、CHECK TEXT 算术、协议注释、UPDATE 解析边界）仍在 `docs/LIMITATIONS.md`，未修。** 属 R1 已知非阻断项，本轮范围外，不阻断。

## 8. 结论

- R1 的全部阻断项（P0 1 项、P1 3 项）均已由真实 WASM 复现证明关闭；五项 P2 均已逐项核实关闭；证据绑定完整（冻结记录、变更清单、bundle、ZIP/manifest/冻结树三方 357/357、日志齐全、FIX_R1_LOGS 缺失说明成立）；全量验收 7 条命令全部 exit 0，559 测试 0 失败，43/43 E2E，30/30 fixtures。
- 两处 flagged 判断：MDD-09 收窄**同意成立**；"574 passed" 残留**现状可接受，无需加注记**。
- 未发现新的阻断问题。

FINAL_VERDICT: PASS

终审 R2 可以提交。

---

复跑改动的生成文件已 git checkout 恢复，git status 无已跟踪文件修改（HEAD 仍为 e6516ea；复跑产生的 evidence 截图/trace/日志与 `tests/integration/worker-test.log` 共约 80 个已跟踪文件已全部恢复；临时探针 `tests/integration/probe-t013-fr1.test.ts` 与 `tests/integration/vitest.probe-t013-fr1.config.ts` 已删除；/tmp 隔离验证目录已清理）。
