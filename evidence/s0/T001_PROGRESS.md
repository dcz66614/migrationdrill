# P041-T001 进度检查点（断点续跑用）

- 任务：P041-T001（S0 环境与 SQLite WASM PoC）
- 工作目录：`/home/hatch/workspace/projects/P041-migrationdrill/`
- 输入版本：PROJECT_BOOK.md 1.0.0（34,858 B，SHA-256 `e7a32f85…`）、IMPLEMENTATION_PLAN.md 1.0.0（32,854 B，SHA-256 `620a8fbc…`）、GPT_ESTABLISHMENT_REPLY.md（GO）
- 最后更新：2026-12-06 21:32 UTC

## 已完成

1. 读完三份权威规格（计划 §1 S0 门槛、§2 技术栈、§3 布局、§5 T001 任务卡；项目书 §12.2/§12.3 样例 SQL）。
2. 环境盘点完成：Node v24.22.1、npm 10.9.4、linux x64、Git 2.43.0、Python 3.12.3、SQLite CLI 3.45.1、Ubuntu 24.04.5 LTS、4 核、内存 free 285 MiB / available 1.2 GiB、磁盘可用 57G；浏览器 Google Chrome for Testing 159.0.8154.6（Playwright 1.65.2，chromium-1255 缓存就绪，无需下载）。
   - 输出：`evidence/environment/T001_ENVIRONMENT.md`；原始输出 `evidence/s0/logs/t001-env-raw.txt`。
3. 本地 git 仓库已初始化（`main` 分支，空目录起步）。
4. 依赖已锁定安装：vite 7.3.8、typescript 5.9.3、react 19.3.1、@sqlite.org/sqlite-wasm 3.54.1-build1、playwright 1.65.2（`npm install` 71 packages，0 错误；注：@vitejs/plugin-react 6.3.1 要求 Vite 8，与锁定 Vite 7.x 冲突，改用 5.1.0）。
   - 输出：`package.json`、`package-lock.json`。
5. 最小 Vite 骨架已写：`tsconfig.json`、`vite.config.ts`、`index.html`、`src/main.tsx`、`src/App.tsx`、`README.md`、`LICENSE`、`.gitignore`。
6. PoC 已写：`evidence/s0/setup.sql`、`case-partial-failure.sql`（项目书 §12.2 原文）、`case-explicit-txn-failure.sql`（§12.3 原文）、`case-fk-check-setup.sql`、`evidence/s0/poc/sqlite.worker.ts`（Worker：oo1 API + capi get_autocommit/txn_state + libversion）、`evidence/s0/poc/run-poc.ts`（主线程 A–G 汇总）、`evidence/s0/poc/types.ts`。
7. `test:s0` Playwright 运行器已写：`evidence/s0/run-s0.mjs`（内部先 build → vite preview → 真实 headless Chromium → 等 `window.__S0_DONE__` → 截图 + 日志 + 退出码）。
8. 第一轮 test:s0：A/B/C/E/F/G PASS，D FAIL——断言写错（§12.3 脚本报错是 `no such table: new_items` 而非 `missing_source`，SQLite 先解析 INSERT 目标表）；原生 CLI 对照证实同一报错，断言改为接受任一缺失表，重跑后 D PASS。
9. 验收全绿（2026-12-06 21:31 UTC）：`node -v` v24.22.1、`npm -v` 10.9.4、`typecheck` exit 0、`test:s0` exit 0（A–G 全 PASS，SQLite 3.54.1，1542 ms，8 请求全同源，0 console/page error）、`build` exit 0（独立再跑一次亦 exit 0）。
10. SQLite CLI 独立对照完成，与 WASM 语义逐项一致：`evidence/s0/logs/sqlite3-cli-crosscheck.log`。
11. S0 报告已写：`evidence/s0/S0_REPORT.md`（含 PoC 与骨架关系说明、D 断言纠正记录）。

## 下一步

12. 最终一个干净 T001 commit（不含 COORDINATOR_LOG.md——那是父协调员预置文件，不属本任务；不含 node_modules/、dist/——已 gitignore）。

## 约束提醒

- PoC 代码只放 `evidence/s0/poc/`，不建正式 `src/core/`、不做 30-fixture 设计、不做 UI 正式页面。
- `npm run test:s0` 必须用真实浏览器 Worker，不许用 Node 直连 sqlite3 冒充；Node/SQLite CLI 只作对照。
- Windows：WINDOWS_NOT_TESTED。
- 内存紧张：单 Chromium、及时关闭、不并行。
