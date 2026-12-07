# P041-T001 S0 报告 — 环境与 SQLite WASM 技术可行性验证

- 任务：P041-T001
- 日期：2026-12-06 21:25–21:31 UTC
- 工作目录：`/home/hatch/workspace/projects/P041-migrationdrill/`
- 结论：**S0_STATUS = PASS（A–G 全部真实运行通过）**
- Windows：WINDOWS_NOT_TESTED

## 1. S0 逐项结论

| 项 | 结论 | 关键证据 |
|---|---|---|
| A. `@sqlite.org/sqlite-wasm` 经当前 Vite 构建正常加载 | PASS | Worker 内 `sqlite3InitModule` 成功；engine **3.54.1**（libVersionNumber 3054001，sourceId `2026-10-16 14:45:20 555e07ef…`）；capi `sqlite3_libversion()` 与 `version.libVersion` 一致 |
| B. `:memory:` 建父表、子表与 ON DELETE CASCADE | PASS | `PRAGMA foreign_key_list(sessions)` 含 `on_delete=CASCADE`；删除 `users.user_001` 后 users 1→0、sessions 1→0 |
| C. 多语句失败后可采集前序已提交状态 | PASS | 项目书 §12.2 脚本原文：失败 `no such table: missing_source`；失败后 autocommit=1，`legacy_items` 已删（已提交）、`new_items` 已建且 0 行、users/sessions 各 1 行 |
| D. 显式 BEGIN 失败：识别事务仍打开/未提交，采集后回滚 | PASS | 项目书 §12.3 脚本原文：失败后 autocommit=0、txn_state=WRITE；同连接快照显示 `legacy_items` 已删（未提交预览）；ROLLBACK 后 `legacy_items` 恢复 2 行、autocommit=1 |
| E. `PRAGMA foreign_key_check` 返回预期违规行 | PASS | 恰好 1 行：`sessions, rowid 2, parent users, fkid 0`；对应行确为 `session_002 → user_999`（不存在的父键）；`foreign_key_check(sessions)` 同样 1 行 |
| F. Worker 可取消/终止，UI 不冻结 | PASS | LONG 查询进行中主线程 tick 在 400 ms 内前进 8 次；`terminate()` 无异常；新 Worker 立即 READY 且 `SELECT 1` 正确 |
| G. 数据库无宿主文件/远端 URL/生产数据源 | PASS | `PRAGMA database_list` 的 main file 为空（`:memory:`）；8 个网络请求全部是 `127.0.0.1:4173` 同源（页面/JS/Worker/wasm）；localStorage 长度 0；IndexedDB 0 个库；Worker 执行的 SQL 中无 ATTACH/DETACH |

两个必需失败案例均已覆盖：无显式事务的部分失败（C，§12.2）与显式事务失败（D，§12.3），脚本原文见 `evidence/s0/case-partial-failure.sql` 与 `evidence/s0/case-explicit-txn-failure.sql`（Worker 以 `?raw` 导入这两个文件运行，脚本即证据，无副本漂移）。

## 2. 一个已纠正的断言（非产品问题）

第一轮 test:s0 中 D 项 FAIL，原因是我的断言写错，不是 SQLite 行为问题：§12.3 脚本
`INSERT INTO new_items(id) SELECT id FROM missing_source;` 中 SQLite 先解析 INSERT
目标表，报错是 `no such table: new_items`（`new_items` 从未建过），而非
`no such table: missing_source`。原生 sqlite3 CLI 3.45.1 对同一脚本报完全相同的错
（见 `evidence/s0/logs/sqlite3-cli-crosscheck.log`）。已把断言改为接受任一缺失表
（`no such table: (new_items|missing_source)`），事务状态本身的证据全程正确；
重跑后 D PASS，A–G 全绿。未删减任何事务证据功能。

## 3. 独立对照（计划 §7.2）

原生 SQLite CLI 3.45.1（仅对照，非产品依赖）对同一 setup/案例脚本逐项复核，
结果与浏览器 WASM 3.54.1 逐项一致：C 的失败后表清单与行数、D 的事务内表清单与
ROLLBACK 后恢复、B 的级联 0/0、E 的 `sessions|2|users|0` 与孤立行
`session_002/user_999`。完整输出见 `evidence/s0/logs/sqlite3-cli-crosscheck.log`。

## 4. PoC 与最小 Vite 骨架的关系

- **PoC（本任务的验证主体）**在 `evidence/s0/poc/`：`sqlite.worker.ts`（Worker：oo1
  API + capi `sqlite3_get_autocommit` / `sqlite3_txn_state` / `sqlite3_libversion`）、
  `run-poc.ts`（主线程 A–G 汇总）、`types.ts`（PoC 内部类型，非产品契约）。
  每个 case 用全新 `:memory:` DB，跑完即 `close()`。
- **最小 Vite 骨架（供后续任务沿用）**：`package.json`、`tsconfig.json`、
  `vite.config.ts`、`index.html`、`src/main.tsx`、`src/App.tsx`。`src/App.tsx`
  只是挂载 PoC 并渲染 A–G 结果表的临时壳，不是产品 UI（正式 UI 属 T011），
  不含任何正式 `src/core/` 模块、fixture 设计或产品页面。
- **WASM 加载方式**：单线程 sqlite-wasm 构建，无需 COOP/COEP；Vite 把
  `sqlite3.wasm` 打包为 hashed asset，Worker 以 `locateFile: () => wasmUrl`
 （`?url` 导入）指向它；默认 `locateFile("sqlite3.wasm")` 会 404，已验证此点。
- **test:s0 的真实性**：`evidence/s0/run-s0.mjs` 先 `npm run build`，再起
  `vite preview`，用 Playwright 打开真实 headless Chromium
  （Google Chrome for Testing 159.0.8154.6），等 `window.__S0_DONE__` 后读取
  Worker 运行结果；Node/sqlite3 CLI 从未参与结果生成，只作 §3 的独立对照。

## 5. 锁定版本

Node v24.22.1、npm 10.9.4、TypeScript 5.9.3、Vite 7.3.8、React 19.3.1、
`@sqlite.org/sqlite-wasm` 3.54.1-build1、Playwright 1.65.2（Chromium 1255）。
唯一锁文件 `package-lock.json`。注：`@vitejs/plugin-react` 6.3.1 要求 Vite 8，
与锁定 Vite 7.x 冲突，故用 5.1.0（支持 Vite ^7）。

## 6. 验收命令（2026-12-06 21:31 UTC 全绿）

```text
node -v                         → v24.22.1
npm -v                          → 10.9.4
npm run typecheck               → exit 0
npm run test:s0                 → exit 0（A–G 全 PASS，见下）
npm run build                   → exit 0（vite v7.3.8，29 modules，built in 3.33s）
```

`test:s0` 末轮：durationMs 1542；8 个请求全同源；console errors 0；page errors 0。

## 7. 证据清单

- 环境盘点：`evidence/environment/T001_ENVIRONMENT.md`（§1.1 全量输出）
- 本报告：`evidence/s0/S0_REPORT.md`
- 进度检查点：`evidence/s0/T001_PROGRESS.md`
- PoC 源码：`evidence/s0/poc/`（`sqlite.worker.ts`、`run-poc.ts`、`types.ts`）
- 案例脚本：`evidence/s0/setup.sql`、`case-partial-failure.sql`、`case-explicit-txn-failure.sql`、`case-fk-check-setup.sql`
- 运行器：`evidence/s0/run-s0.mjs`
- 日志：`evidence/s0/logs/s0-test.log`、`s0-results.json`、`build.log`、`build-standalone.log`、`preview.log`、`sqlite3-cli-crosscheck.log`、`t001-env-raw.txt`
- 截图：`evidence/s0/screenshots/s0-results.png`（全页，真实浏览器）、`s0-running.png`
