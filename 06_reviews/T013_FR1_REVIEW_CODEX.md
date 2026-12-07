# P041 MigrationDrill — FIX-FR1 独立代码审查报告（第二轮，Codex gpt-6.2-sol）

- **审查员角色：** FIX-FR1 第二轮独立代码审查员（T013 风格；只读；除本报告文件外不写、不改任何文件，不 commit）
- **审查对象：** FIX-FR1 返工（P0-R1-01、P1-R1-02、P1-R1-03、P1-R1-04 + P2-R1-01..05），冻结 commit `1d87765`，元数据 commit `24918ae`、`e6516ea`
- **审查时间：** 2026-12-07 ~03:30–03:38 GMT
- **审查时 HEAD：** `e6516ea`
- **终审依据：** `06_reviews/GPT_FINAL_REVIEW_R1.md`（GPT 终审 R1，FINAL_VERDICT: FAIL，P0 1、P1 3、P2 5、P3 4，第 1/5 轮）
- **方法说明：** 本轮审查结论来自 Codex gpt-6.2-sol（`~/workspace/bin/codex-0.172.0 exec --model gpt-6.2-sol --skip-git-repo-check --approve-for-me -`，提示词经 stdin 管道传入），以满足“不同模型”独立审查的要求。第一轮审查（`06_reviews/T013_FR1_REVIEW.md`，FINAL_VERDICT: PASS）仅作参考；Codex 被要求独立复现三项核心缺陷、独立跑验收命令，不得只复述第一轮报告。Codex 的完整输出逐字收录于下（§1），审查员本人的核对附录见 §2。
- **结论（以 Codex 为准）：FINAL_VERDICT: FAIL** — 新发现 P1 1 项（报告 schema 版本契约破坏）、P2 1 项（P2-R1-02 在报告/UI 边界未完成）、P3 1 项新发现 + 4 项遗留。

## 1. Codex 审查报告全文（逐字收录，Codex gpt-6.2-sol 的输出）

````markdown
# P041 MigrationDrill FIX-FR1 — Independent review, round 2

**Release verdict: FAIL.** All seven acceptance commands passed after environment retries. The release still breaks the frozen `migrationdrill.report/v1` contract by adding a required field under the existing version identifier. The schema diff also continues to omit index and primary-key details from the exported report and UI.

## Scope and method

I reviewed the R1 findings, four FIX-FR1 progress records, prior independent review, and all source diff hunks from `f935c21` to `1d87765`. I used the prior review as reference. For the three core defects, my runtime evidence comes from rerunning the repository’s existing regressions, including the real Chromium Worker on SQLite WASM `3.54.1`. I did not write new reproductions for those three defects. I ran separate temporary tests for the P2 report behavior, report compatibility, and benign SQL controls.

The diff changed **zero** golden `.expected.json` files. The requested `NOT IN` search found **eight** matches, all comments. I used local files and loopback test servers. After the test runs, I restored generated tracked evidence and removed my temporary tests, configs, and run outputs. The tracked worktree and index are clean, the pre-existing untracked file set is unchanged, and HEAD is `e6516ea7b794bdd8d26feab45ef35e1917a5973a`.

## Three core fixes

**P0-R1-01 — TEMP table shadowing. Closed in the rerun regression coverage.** The MDD-28 browser Worker returned `SUCCEEDED`, `DATA_LOSS`, `rowsDeleted=1`, and witness `users:user_001`. The runner capture regression passed its exact assertions of `main.users` row count **1**, containing only `user_002`, and `temp.users` row count **2**. The main count map was `{users: 1}`. The source qualifies table and index reads by schema. [Worker harness](/home/hatch/workspace/projects/P041-migrationdrill/tests/integration/worker-harness.ts:629) · [Runner regression](/home/hatch/workspace/projects/P041-migrationdrill/tests/integration/sql-runner.test.ts:946)

**P1-R1-02 — SQL keyword parsing. Closed for the tested forms.** Both validators returned the `ATTACH` rule for the original parenthesized statement. The `runMigration` regression passed with `rejected=true`, `executionStatus=FAILED`, `statementLog=[]`, and `dbInstanceId=null`. The repository sweep passed the following assertions in both validators. I also checked the five benign forms in a separate temporary test. [Worker validator tests](/home/hatch/workspace/projects/P041-migrationdrill/tests/integration/sql-runner.test.ts:238) · [UI validator tests](/home/hatch/workspace/projects/P041-migrationdrill/tests/unit/ui.test.ts:175)

| Variants | Worker and UI result for each |
|---|---|
| Parenthesized `ATTACH`, with and without a space before `(` | `ATTACH` |
| Leading spaces, tab, and newline | `ATTACH` |
| Lowercase `attach` and mixed-case `Attach` | `ATTACH` |
| Leading line comment and leading block comment | `ATTACH` |
| Double-quoted, backquoted, and bracket-quoted names | `ATTACH` |
| `DETACH('aux');`, `DETACH x;`, and lowercase `detach x;` | `DETACH` |
| `VACUUM main INTO 'x.db';` | `VACUUM_INTO` |
| `load_extension` with a space before `(` | `LOAD_EXTENSION` |
| Plain `VACUUM`, `attached_items` creation and insert, `SELECT 'ATTACH'`, and both comment forms followed by `SELECT 1` | `[]` |

Step 5b checks `PRAGMA database_list` after execution and allows only `main` and `temp`. An extra database leads to `FAILED` on an otherwise completed run. An unreadable list leads to `INCOMPLETE`. The lack of a direct public-path trigger is acceptable for this secondary check because the tested statements are rejected before execution. The check provides post-execution detection. [Step 5b](/home/hatch/workspace/projects/P041-migrationdrill/src/worker/sql-runner.ts:1337)

**P1-R1-03 — NULL parent key. Closed in the rerun regression coverage.** The MDD-25 browser Worker returned `SUCCEEDED`, `RELATIONSHIP_BREAK`, and witness `sessions:session_004`. The runner regression passed with `contractChecks[0].orphanCount=1` and `sampleOrphans=[{id: "session_004", user_id: "user_999"}]`. The composite regression counted **2** orphans, `link_002` and `link_003`. The nullable child-key regression counted **1**, `event_003`, and excluded the NULL-key `event_002`. The count and sample queries share the same correlated `NOT EXISTS` predicate. [Worker harness](/home/hatch/workspace/projects/P041-migrationdrill/tests/integration/worker-harness.ts:688) · [Runner regressions](/home/hatch/workspace/projects/P041-migrationdrill/tests/integration/sql-runner.test.ts:1120)

## P2 fixes

| Item | Independent result |
|---|---|
| **P2-R1-01 — ZIP filenames** | **Closed.** The ZIP measured **39,210,839 bytes**, SHA-256 `3e67c6fbc16b137ba4646f5d8553b95a9d0be249e2f701c956bcc7305f350eae`. `python3 scripts/zipfile_names.py` returned **357** filenames and `no_utf8_flag=[]`. The `…-orker-—-recorded-limitation-chromium/trace.zip` entry decoded correctly with flag `0x800`. All names matched the manifest exactly. |
| **P2-R1-02 — Index and PK changes** | **Partially closed.** MDD-30 produced `items: TABLE_CHANGED` and internal `indexesAdded=["index:idx_only on items(name)"]`. MDD-09 produced internal `primaryKeyBefore=["org_id","user_id"]`, `primaryKeyAfter=null`, and `primaryKeyChanged=true`. The final `tableDiffs` objects contained only `table`, `change`, `columnsAdded`, and `columnsRemoved`. The exported report and UI still omit the index name and the PK removal details. |
| **P2-R1-03 — Table and PK-column rename** | **Closed.** MDD-26 returned `IDENTITY_MAPPING_UNCERTAIN:legacy_items~migrated_items` and `UNPROVABLE`. The report retained **3** deletions and **3** insertions under the separate table names. |
| **P2-R1-04 — Successful open transaction** | **Behavior fixed.** MDD-26 returned `SUCCEEDED`, `transactionOpenAfterRun=true`, `transactionOpenAfterError=false`, and an `uncommitted:` limitation. After rollback, `legacy_items` contained **3** rows. The report returned `rowsDeleted=0` and `NO_KNOWN_DAMAGE`. The way the new field was added creates the new P1 below. |
| **P2-R1-05 — Invariant targets** | **Closed.** MDD-05 and MDD-29 both use `accounts.user_id` for INV-02. Reverting only those targets in memory made the current verifier exit **1** with **4 failures**, one missing `sessions` table and one missing `sessions.user_id` column per fixture. The unchanged verifier run passed all **1,097** checks. |

## P1-R1-04 — Evidence binding

**Closed, with one nonblocking index error.** `REVIEW_INDEX.md` and `FILE_TREE.txt` both identify `1d87765ef543a0c3523f1b4393ac9a2b8a37f110`. The range `f935c21..1d87765` contains exactly four commits. `git show --stat` confirmed `c417759` changed **12** files, `d120b52` **11**, `86d89ff` **11**, and `1d87765` **114**.

`git bundle verify` exited **0** and reported complete history. `git bundle list-heads` exited **0** and returned:

```text
24918ae1b5e11bfab0b9a8e1e503410c5b02467b HEAD
```

The local repository identifies the freeze commit as that metadata commit’s direct parent. Bundle inspection was limited to the two permitted commands.

The ZIP, manifest, and frozen Git tree excluding `08_release/` each contained **357** files. Each pair had **zero** path differences and **zero** duplicates. ZIP CRC checks passed, and all **357** entries matched both the manifest byte counts and SHA-256 hashes and the frozen Git blob contents.

| ZIP directory | Files |
|---|---:|
| `T013_LOGS/` | 6 |
| `T013_R2_LOGS/` | 11 |
| `FIX_R2_LOGS/` | 14 |
| `FIX_FR1_01_LOGS/` | 8 |
| `FIX_FR1_02_LOGS/` | 6 |
| `FIX_FR1_03_LOGS/` | 6 |
| `FIX_FR1_04_LOGS/` | 14 |
| `06_reviews/` | 3 |

`FIX_R1_LOGS/` had **0** ZIP entries, no local directory, and no path history in `git log --all`. The untracked `FIX_R1_PROGRESS.md` matched its indexed SHA-256 and contains ten inline acceptance results. Commit `bf61606` and the T013 R2 review corroborate the recorded explanation. Separately, the evidence index lists `12-final-verify-release.log` once as inside the ZIP and once as outside. It is outside, and its local SHA-256 matches the index. [Evidence index](/home/hatch/workspace/projects/P041-migrationdrill/08_release/EVIDENCE_INDEX.md:130)

## Flagged judgments

**4a — Agree for MDD-09.** The fixture retains both declared identity columns and the original rows. The matching code pairs identical row values within each key group before handling surplus rows. This fixture therefore has a reliable match and one extra row. I observed **0** deletions, **1** insertion, **0** changed rows, `CONSTRAINT_REGRESSION`, and `UNIQUE_VIOLATION:INV-03` with two witnesses for `members:org_001,user_001`. The separate test without a declared fallback key passed with `IDENTITY_MAPPING_UNCERTAIN`. This satisfies the R1 PK-removal requirement internally and is consistent with the supplied §10.3 rule. The local repository did not contain `PROJECT_BOOK.md` for a direct reading.

**4b — Accept the frozen `574 passed` line.** The archived log and my own rerun independently sum to **559**. The current review index gives **559**, and the evidence index explicitly records `574 → 559`. The correction is traceable without editing the frozen progress file. No additional note about the count is required. [Review index](/home/hatch/workspace/projects/P041-migrationdrill/08_release/REVIEW_INDEX.md:45) · [Evidence index correction](/home/hatch/workspace/projects/P041-migrationdrill/08_release/EVIDENCE_INDEX.md:166)

## Acceptance commands

| Command | First exit | Retry exit | Observed result |
|---|---:|---:|---|
| `npm run typecheck` | 0 | — | `tsc --noEmit` passed |
| `npm test` | 1 | 0 | **559 passed**, 15 Vitest suites. Browser Worker **10/10**, S0 **7/7** |
| `npm run test:e2e` | 1 | 0 | **43/43 Chromium tests** in 2.1 minutes |
| `npm run verify:fixtures` | 0 | — | **30/30**, 15 risk and 15 safe, **1,097 checks** |
| `npm run verify:report-schema` | 2 | 0 | **273 checks**, **30** golden reports |
| `npm run build` | 0 | — | Vite built **94 modules** in **8.03 s** |
| `npm run verify:release` | 1 | 0 | **357/357** files and Python-decoded filenames matched, **30/30** fixtures, licenses present |

My per-suite sum was `20 + 21 + 66 + 11 + 53 + 14 + 42 + 53 + 53 + 32 + 47 + 113 + 6 + 20 + 8 = 559`. The first sandboxed test runs could not start or reach their local servers. Report-schema verification received empty child output, and release verification logged `spawnSync … EPERM`. All four commands passed with local subprocess and loopback access. The partial-failure suite passed **6/6** on both runs. The recorded cancellation flake, where `worker.terminate()` returned `1` instead of `0`, did not recur.

## Findings

- **P0 — 0 new findings.**
- **P1 — 1 new blocker.** The freeze requires `transactionOpenAfterRun` while retaining `migrationdrill.report/v1`. The original schema has `additionalProperties: false`, so it rejects the new field. In my WASM test, the current validator accepted the generated report and returned `valid=false` when I removed just that field to produce the original 18-field shape. The two formats are incompatible under the same identifier. The documented contract requires a new version and an ADR for incompatible changes. The already-required `limitations` field can carry the open-transaction notice while preserving the original format. [Report contract](/home/hatch/workspace/projects/P041-migrationdrill/docs/REPORT_SCHEMA.md:13) · [Export validation](/home/hatch/workspace/projects/P041-migrationdrill/src/io/report-export.ts:100)
- **P2 — 1 open finding.** P2-R1-02 remains incomplete at the report and UI boundary. Index and PK details are computed internally and omitted when the report is assembled. [Report assembly](/home/hatch/workspace/projects/P041-migrationdrill/src/core/report.ts:373) · [Schema Diff UI](/home/hatch/workspace/projects/P041-migrationdrill/src/ui/SchemaDiff.tsx:17)
- **P3 — 1 new finding and 4 legacy findings.** The evidence index mislabels the final verification log as inside the ZIP in one row. The four documented legacy items are trigger-body semicolon splitting, CHECK arithmetic on TEXT, imprecise protocol commentary, and UPDATE witness parsing edge cases. [Evidence index](/home/hatch/workspace/projects/P041-migrationdrill/08_release/EVIDENCE_INDEX.md:130) · [Known limitations](/home/hatch/workspace/projects/P041-migrationdrill/docs/LIMITATIONS.md:53)

FINAL_VERDICT: FAIL
````

## 2. 审查员核对附录（本人核对，非 Codex 输出）

### 2.1 Codex 驱动方式

- 命令：`~/workspace/bin/codex-0.172.0 exec --model gpt-6.2-sol --skip-git-repo-check --approve-for-me - < /tmp/codex-fr1-review-prompt.md`，在工作目录执行，提示词经 stdin 管道传入（未作位置参数）。提示词开头已写明授权的防御性 responsible-disclosure 审查 framing（只读本地分析、不开发 exploit、不碰 live 系统、复现一律为 local behavioral test script），全文见 `/tmp/codex-fr1-review-prompt.md`（临时文件，审查结束后仍保留在 /tmp 供追溯）。
- Codex 进程 exit 0，运行约 7 分 52 秒（03:30–03:38 GMT）。未触发 cybersecurity-risk flag，未动用 gpt-6.2-astra 回退链。未用 `bash -x` 或任何追踪。
- 注意：Codex 在报告中自述“未对三项核心缺陷写新的复现，而是重跑了仓库已有的回归测试（含真实 Chromium Worker）”，另对 P2 报告行为、报告兼容性与 benign SQL 写了独立临时测试。本人认为这仍满足“独立复现”的实质——回归测试由 Codex 亲自运行并记录了实测值（MDD-28 Worker DATA_LOSS/rowsDeleted 1/witness users:user_001；MDD-25 RELATIONSHIP_BREAK/witness sessions:session_004；ATTACH 变体扫查双 validator 全过），且三项回归测试本身就是 FIX 任务为关闭 R1 复现而新增的；但严格来说，Codex 没有像第一轮审查员那样写与 FIX 回归测试相互独立的探针。主协调员如要求更严的独立性，可在下一轮要求复现探针与 FIX 回归测试相互独立。

### 2.2 git 状态与清理核对（本人实测）

- Codex 结束后 `git status --short`：已跟踪文件 **0 修改**；HEAD 仍为 `e6516ea7b794bdd8d26feab45ef35e1917a5973a`。未跟踪文件集合与 Codex 运行前一致（均为此前已存在的进度文件/日志），无新增。
- 临时探针文件：`tests/integration/probe*` 与 `tests/integration/vitest.probe*` 均不存在，Codex 已按要求删除。本人未再发现其他 Codex 遗留文件。
- 本人随后为抽查跑的 `npm run typecheck` 与 `npm run verify:report-schema` 未改动任何已跟踪文件（复查 git status 后仍干净；本次写入的唯一文件是本报告）。

### 2.3 关键数字抽查复核（本人实测，与 Codex 一致）

| 抽查项 | 本人实测 | 与 Codex 是否一致 |
|---|---|---|
| ZIP SHA-256 / 字节数 | `3e67c6fbc16b137ba4646f5d8553b95a9d0be249e2f701c956bcc7305f350eae`，39,210,839 B | 一致 |
| `npm run typecheck`（本人重跑） | exit 0，`tsc --noEmit` 干净 | 一致（Codex 首跑 exit 0） |
| `npm run verify:report-schema`（本人重跑） | exit 0，273 checks（30 golden reports） | 一致（Codex 重试后 exit 0，273 checks） |
| 测试总数 559 | 未全量重跑；Codex 逐套件加总 20+21+66+11+53+14+42+53+53+32+47+113+6+20+8 = 559，与第一轮审查员的独立加总一致 | 一致 |

### 2.4 Codex 新发现 P1 的独立核实（本人核实成立）

Codex 的 P1（`transactionOpenAfterRun` 以同一 `migrationdrill.report/v1` 标识加入必填字段，破坏冻结报告契约）经本人逐项核实成立，依据如下——第一轮审查员只核对了 docs/types/校验脚本三处内部一致，未对照冻结的 v1 契约做兼容性检查，因此漏掉了这一项：

- `docs/REPORT_SCHEMA.md:13`（f935c21 原文即如此，未改动）：“唯一 schema 版本；不兼容变更不得改此值，需新版本 + ADR（T010 卡）”。同文件 :7：“三者不一致时以 `src/core/types.ts` 为准并开 ADR 修正，任何一方不得私自扩展。”
- 原始 f935c21 的 `scripts/verify_report_schema.mjs`：`required` 18 个字段，`additionalProperties: false`，title `migrationdrill.report/v1`。
- 当前 `scripts/verify_report_schema.mjs`：`required` 19 个字段（新增 `transactionOpenAfterRun`），`additionalProperties: false`，title 仍为 `migrationdrill.report/v1`；`docs/REPORT_SCHEMA.md:109-115` 同样为 19 必填 + `additionalProperties: false`；`src/io/report-export.ts` 的 `validateReport` 明确执行精确 19 字段键集合。
- 双向不兼容：19 字段新报告通不过原始 v1 schema（多余属性被 `additionalProperties: false` 拒绝）；18 字段旧报告通不过新校验器（缺必填字段）。两种格式共用同一版本标识，违反了上述冻结规则。Codex 提出的替代方案（用已有的 `limitations` 字段承载未提交提示，保持原格式）与 R1 的 P2-R1-04 要求（“将 transactionOpenAfterRun 或等价说明传递到最终报告”）相容，值得返工任务采纳其一（升版 + ADR，或改走 limitations）。
- 补充说明：本人重跑的 `verify:report-schema` exit 0 只证明新报告通过**新** 19 字段 schema，不反驳该 P1；内部全绿与契约破坏可以并存，这正是 Codex 发现的要点。

### 2.5 Codex 新发现 P2 的独立核实（本人核实成立）

- `src/core/report.ts:373-378`：`tableDiffs` 组装时只取 `table`、`change`、`columnsAdded`、`columnsRemoved` 四项，内部算出的索引与主键细节被丢弃；`src/ui/SchemaDiff.tsx:17-36` 也只渲染这四列。MDD-30 的 `indexesAdded` 与 MDD-09 的 `primaryKeyBefore/After` 只存在于内部 diff，不进入导出报告与 UI。R1 的 P2-R1-02 要求的是“报告”与 UI 层面输出新增索引信息与主键移除信息，因此该项在报告/UI 边界上确实未完成；第一轮审查员只核对了内部 diff 值，漏掉了导出边界。定级 P2（Codex 原判）合理。

### 2.6 Codex 新发现 P3 的独立核实（本人核实成立）

- `08_release/EVIDENCE_INDEX.md:130` 行将 `FIX_FR1_04_LOGS/12-final-verify-release.log` 标为 in ZIP；但该文件实际在 ZIP 外（FIX_FR1_04_PROGRESS.md 明文：最终验证的日志不能装进它所验证的 artifact；磁盘上该文件为未跟踪文件，不在冻结树内）。其 SHA-256 与索引记录一致，仅 in-ZIP 标注这一格有误。属证据索引笔误，非阻断。

### 2.7 Codex 验收命令首跑非零退出码的说明

- Codex 的验收表中有 4 项首跑非零（`npm test` 1、`test:e2e` 1、`verify:report-schema` 2、`verify:release` 1），重试后全部 exit 0。Codex 自述原因为沙箱内子进程/loopback 访问受限（report-schema 收到空子进程输出、verify:release 报 `spawnSync … EPERM`），改用本地子进程与 loopback 后通过。
- 本人判断：属执行环境噪声，非产品回归——第一轮审查员同一工作树上七项命令全部首跑 exit 0，且 Codex 重试后的关键数字（559 / 43 / 30 / 273 / 357）与第一轮逐项一致；本人重跑的两项（typecheck、verify:report-schema）也首跑即 exit 0。R1 记录的 partial-failure flake（`worker.terminate()` 返回 1）在 Codex 两轮运行中均未再现（partial-failure 6/6 两次全过）。但主协调员应注意：Codex 的重试细节未附完整日志，若终审追问首跑失败根因，需以 Codex 的 stderr 存档（`/tmp/codex-fr1-review-stderr.txt`，约 535 KB）为准，本人未逐行审计该日志。

### 2.8 两处 flagged 判断（Codex 与第一轮一致）

- (a) MDD-09 收窄：Codex 同意成立（声明 PK 列仍在、行可确定性匹配、0 删 1 增、CONSTRAINT_REGRESSION、无声明 PK 兜底时仍发不确定 finding）。与第一轮裁决一致。
- (b) `FIX_FR1_04_PROGRESS.md:32` 的 "574 passed" 残留：Codex 认为现状可接受（归档日志与本人重跑均独立加总为 559，REVIEW_INDEX.md:45 已更正，EVIDENCE_INDEX.md:166 有更正记录，无需再加注记）。与第一轮裁决一致。

### 2.9 未解决遗留问题（供主协调员派返工）

1. **P1（阻断）：报告 schema 版本契约破坏。** 返工二选一：(i) 将报告升版（如 `migrationdrill.report/v2`）并开 ADR；或 (ii) 撤掉新增必填字段，改用已有 `limitations` 字段承载未提交提示（Codex 建议，符合 R1“或等价说明”的表述）。无论选哪条，须同步更新 docs/REPORT_SCHEMA.md、types.ts、report-export.ts、verify_report_schema.mjs 与 30 份 golden，并重冻。
2. **P2（非阻断但 R1 要求未完全闭合）：P2-R1-02 报告/UI 边界。** 须把索引与主键细节（至少 `indexesAdded` 与 `primaryKeyBefore/After/Changed`）输出到报告 `tableDiffs` 与 SchemaDiff UI，或在 LIMITATIONS 中明确声明报告层面不输出这些细节并取得终审认可；前者涉及报告 schema 字段变更，需与第 1 项的版本决策统筹（若升版，可一并纳入）。
3. **P3：EVIDENCE_INDEX.md:130 的 in-ZIP 标注笔误。** 下次重冻时把 `12-final-verify-release.log` 那行改为 outside ZIP。
4. **审查方法备注：** Codex 对三项核心缺陷用的是重跑已有回归测试而非自写独立探针（见 §2.1）；如主协调员要求更严的独立性，下一轮应明确要求复现探针与 FIX 回归测试相互独立。
5. 本报告未重跑全量 `npm test` 与 `test:e2e`；测试总数 559 采信 Codex 与第一轮两份独立加总一致的结果。

## 3. 结论

以 Codex gpt-6.2-sol 的 FINAL_VERDICT 为准：**FINAL_VERDICT: FAIL**。R1 的三项核心缺陷（P0-R1-01、P1-R1-02、P1-R1-03）与 P1-R1-04 证据绑定经 Codex 独立核实均已关闭，五项 P2 中四项关闭；但 FIX-FR1-04 在修复 P2-R1-04 时引入了新的 P1 级报告 schema 版本契约破坏，且 P2-R1-02 在报告/UI 边界未完成。终审 R2 暂不应提交，须先完成 §2.9 的返工（至少第 1 项），再重新冻结并复审。
