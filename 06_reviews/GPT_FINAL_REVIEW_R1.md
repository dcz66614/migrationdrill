# P041 MigrationDrill — GPT 终审 R1 回复全文（逐字存档）

- 终审对话：https://chatgpt.com/g/g-p-6ade5013e8ec8191b55dca46c27772e1-agent-project-automatic/c/6b0c1e85-d0c0-83ed-87e6-d6300f05c39c（立项对话，名 P041 MigrationDrill）
- 模型：GPT-6.2 + Extra High（发送前目视核对：菜单显示“6.2 极高”，思考强度最高档 4/4）
- 发送：2026-12-07 ~01:4x GMT，云端浏览器（factory-reviews profile）；Sam 01:38 亲登后恢复登录才发出
- GPT 思考：6m 47s，回复完成
- 结论：FINAL_VERDICT: FAIL（P0 1、P1 3、P2 5、遗留 P3 4；终审进度第 1/5 轮）
- 申报冻结：commit f935c21（base e227e66），ZIP SHA-256 e7a317366343d668731cae2dc5d3d2793a9e11fe306e403ae186b485a1ef19db
- 说明：以下为浏览器任务回执中的 GPT 回复全文逐字复制；核实结论以主聊独立核实为准。

---

P041 MigrationDrill — 独立终审 R1

审查对象：MigrationDrill_RC.zip，SPEC 1.0.0
审查日期：2026-12-07
申报冻结版本：f935c21，base e227e66

本轮已实际通过 Google Drive 下载发布 ZIP、两份冻结 Markdown 规格、清单、SBOM、审查索引、两份审查包、两份 T013 原始报告及七份验收日志，并解压读取实际源码。

已经发现可复现的核心数据损失漏报，以及危险 SQL 拦截缺陷。因此，本轮不能以施工方的 513 项测试通过或 T013 R2 PASS 直接放行。

一、发布包身份与完整性

核查项目 / 实际核查结果 / 判定：ZIP 字节数 39,066,290 PASS；ZIP SHA-256 与申报完全一致 PASS；ZIP 文件数量 282 PASS；SOURCE_MANIFEST.csv 282 条文件记录 PASS；ZIP CRC 完整性 全部通过 PASS；重复文件路径 0 PASS；文件名逐字一致 281/282 FAIL；SBOM 组件数量 149 PASS；冻结 commit 对应关系 缺少可独立重建的 Git 对象证据 未充分证明。

实际重新计算得到的发布包 SHA-256：
e7a317366343d668731cae2dc5d3d2793a9e11fe306e403ae186b485a1ef19db

两个冻结 Markdown 规格的实际 SHA-256 也与本立项对话生成时的记录完全一致：
PROJECT_BOOK.md e7a32f851be2910315c914efa43c2726bc7928d5efb06f550615346a0b2d4f6e
IMPLEMENTATION_PLAN.md 620a8fbcd947e4ecdc5d297debaeefeac1fae08314861aeb4978b0fec503ca8c

这确认了本轮使用的规格确实是原始 SPEC 1.0.0，而非施工过程中另行调整的验收口径。

1.1 文件名编码缺陷
P2-R1-01：ZIP 中存在一处跨平台文件名编码不一致。
SOURCE_MANIFEST.csv:131 记录的路径包含：-orker-—-recorded-limitation-chromium/trace.zip
使用 Python 标准 ZIP 解码器读取，实际路径包含：-orker-ΓÇö-recorded-limitation-chromium/trace.zip
原因是该 ZIP 条目使用了 UTF-8 文件名原始字节，但未设置 UTF-8 文件名标志，导致标准解码器按 CP437 解读。
受影响文件：字节数 543,335；SHA-256：d2439dc7dc1e8b167212d3cc0ed77b6ad227274fa3fe07da3f822b157869180f
修正这一处文件名编码解释后，282/282 个文件的内容哈希与字节数全部一致，不存在内容丢失或损坏。
我也独立运行了 node scripts/verify_release.mjs，结果为 PASS。该脚本使用当前 Linux 环境的 unzip 工具，其文件名解码行为与 Python 标准 ZIP 解码器不同，因此未发现这个问题。
定级为 P2，不单独阻止产品验收，但应在下一次重新冻结时修复。

1.2 清单及发布证据身份
SOURCE_MANIFEST.csv 282 条记录，内容全部核对；SHA256SUMS.txt 282 项，与 Manifest 一致；FILE_TREE.txt 已读取，记录基准版本 e227e66；REVIEW_INDEX.md 已读取，记录冻结版本 e227e66；REVIEW_PACK_01.md 已读取；REVIEW_PACK_02.md 已读取；SBOM.json 149 个依赖组件，与锁文件核对一致。
其中：SOURCE_MANIFEST.csv SHA-256 3f38f22576f744eb60eefa3f75f82d2705baaab8efae4a5ed792181cd0efd1ac
本轮 ZIP 本身的身份已经确认，但 ZIP 与 Git commit f935c21 的对应关系仍需要补证，详见下文 P1-R1-04。

二、验收日志与实际复核
2.1 七项发布验收（依据 IMPLEMENTATION_PLAN.md §5 T012、T014，以及 §14 发布清单）
npm ci 安装 99 个包，日志内容一致；npm run typecheck tsc --noEmit，无错误输出，日志内容一致；npm run test 15 套件，513 项通过，数量逐套件复核一致；npm run test:e2e 43 项通过，与 Playwright JSON 核对一致；npm run build Vite 构建成功，5.14 秒，日志内容一致；npm run verify:fixtures 30/30，892 checks，独立重跑 PASS；npm run verify:release 282 文件，清单一致，独立重跑 PASS，另发现编码问题。
513 项测试的分套件数量实际为：20 + 21 + 66 + 11 + 48 + 14 + 42 + 53 + 53 + 32 + 47 + 75 + 6 + 17 + 8 = 513
需要区别两类证据：verify:fixtures 的 892 项检查主要是静态 fixture 与契约检查，不能将其表述为 892 次真实 SQLite 迁移执行。Playwright 的 43 项测试以及 S0 浏览器证据，才提供真实浏览器执行路径的验证支持。
我的独立运行环境限制：当前审查容器未缓存完整 npm 依赖，离线安装出现 ENOTCACHED。因此，我没有亲自重跑全部 513 项冻结 WASM 测试和 43 项 Playwright 测试。
以下新发现的独立复现采用冻结 TypeScript 源码、实际执行与报告逻辑，以及 Node 原生 SQLite 3.49.1 适配器。适配器不用于证明浏览器 API、超时性能或 WASM 运行行为；施工方的 WASM 版本为 SQLite 3.54.1。
这一限制不会使既有测试日志自动失效，也不能消除已发现的 SQL 查询逻辑缺陷。

2.2 S0 门禁（依据 PROJECT_BOOK.md §9.1，以及 IMPLEMENTATION_PLAN.md §1.2）
实际读取了 ZIP 内的 evidence/s0/logs/s0-test.log、S0 结果 JSON、PoC 源码及运行证据、test.log 中再次执行 S0 的记录。
A：SQLite WASM 正常初始化 PASS；B：内存数据库与级联删除 PASS；C：无显式事务的部分失败 PASS，前序提交可观察；D：显式事务失败 PASS，未提交状态可识别，回滚恢复记录；E：foreign_key_check PASS，发现预设孤立引用；F：Worker 终止及 UI 响应 PASS；G：已测试控制路径的本地隔离 PASS。
S0 技术路线门禁成立。但 S0 的 PASS 仅证明所测试的控制路径可行，不代表最终 SQL 拦截器和数据快照算法不存在缺陷。

三、本轮独立发现的阻断问题
P0 核心缺陷 1；P1 实现缺陷 2；P1 证据缺口 1

P0-R1-01：同名 TEMP 表遮蔽主表，真实数据删除被报告为无损（P0 · 独立复现成立）
违反规格：PROJECT_BOOK.md §6 FR-07：基于记录身份检测删除、新增和变化。§9.1：准确采集迁移前后快照。§10.3：行级差异计算。IMPLEMENTATION_PLAN.md §9：数据损失被报告为无损属于 P0。
复现步骤：选择固定场景 MDD-28，将 SQL 替换为：
CREATE TEMP TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);
INSERT INTO temp.users SELECT * FROM main.users;
DELETE FROM main.users WHERE id = 'user_001';
这类临时表并非规格外的外部数据库操作，而是正常 SQLite 迁移中可能使用的中间数据结构。
独立复现结果：主表实际删除 1 行；MigrationDrill 报告删除 0 行；实际执行与影响状态 SUCCEEDED / NO_KNOWN_DAMAGE；正确结果应为 DATA_LOSS，并提供 user_001 删除见证。
独立执行冻结源码得到：{"executionStatus": "SUCCEEDED", "impactStatus": "NO_KNOWN_DAMAGE", "rowsDeleted": 0, "findings": [], "witnesses": []}
但独立查询 main.users 后，确认只剩下 user_002。临时表仍有两条记录。
根因定位：src/worker/sql-runner.ts:748–783 表信息、COUNT 和记录查询未限定所属 Schema；sql-runner.ts:800–861 部分索引查询同样未限定 Schema；sql-runner.ts:888–935 虽然区分了 main/temp 表目录，但快照采集没有始终保留这一身份；sql-runner.ts:937–974 原关系契约查询也存在未限定 Schema 的情况。
冻结文件 SHA-256：f277dd812e97c97b937550b549367cd770606a9f7dbdb0c09efb84d575d24afa
SQLite 会优先解析同名 TEMP 表。当前实现因此把临时副本误认为迁移后的主表，最终生成错误的无损结论。
要求修复：快照、主键、索引、关系检查必须保留数据库 Schema 身份，所有相关查询明确限定 main 或 temp。不能可靠解析时必须 fail-closed。必须新增真实 WASM Worker 回归测试，证明上述 SQL 能准确检测 main.users 中删除的 user_001，并输出相应 witness。

P1-R1-02：ATTACH 禁止规则可被正常 SQLite 语法绕过（P1 · 独立复现成立）
违反规格：PROJECT_BOOK.md §9.2；IMPLEMENTATION_PLAN.md §5 T006。规格明确要求拒绝 ATTACH / DETACH，而不是仅拒绝某一种带空格的写法。
复现 SQL：ATTACH(':memory:') AS auxiliary;
实际独立复核结果：Worker 危险 SQL 校验 未拒绝；UI 危险 SQL 校验 未拒绝；SQLite 实际执行 成功；PRAGMA database_list 出现 auxiliary 数据库；产品影响结果 NO_KNOWN_DAMAGE。
根因：src/worker/sql-runner.ts:626–655；src/core/dangerous-sql.ts:390–416。禁止规则使用了按空白字符提取首个单词的方式。因此，无空格的合法写法会被解析为 ATTACH(，无法与禁止关键字 ATTACH 匹配。这证明 T013 对原有危险 SQL 样例的修复没有覆盖完整的已声明禁止契约。
证据边界：本次只验证了额外内存数据库能够被附加，没有验证宿主文件访问、真实数据库访问或外部数据泄漏。不能把此发现夸大成已证实的宿主文件系统逃逸。但仅凭上述复现，已经足以判定明确的 ATTACH 拒绝要求没有满足。
要求修复关键字识别，在实际 SQLite 语义允许的情况下增加执行层授权或数据库清单检查，并保持 UI 与 Worker 判定一致。

P1-R1-03：外键被移除后，父表 NULL 值导致孤立引用漏报（P1 · 独立复现成立）
违反规格：PROJECT_BOOK.md §6 FR-08。§10.4：删除外键定义后仍必须执行原关系契约检查。IMPLEMENTATION_PLAN.md §7.3、§9。
选择 MDD-25，执行：
PRAGMA foreign_keys=OFF;
CREATE TABLE new_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
INSERT INTO new_sessions SELECT * FROM sessions;
DROP TABLE sessions;
ALTER TABLE new_sessions RENAME TO sessions;
INSERT INTO users(id,email) VALUES (NULL,'null@example.invalid');
INSERT INTO sessions VALUES ('session_004','user_999');
SQLite 的普通非整数主键在特定表定义下允许 NULL，这里并不是构造一个必然执行失败的非法输入。
实际结果：SQL 执行 SUCCEEDED；session_004 存在 是；被引用的 user_999 存在 否；父表含 NULL 主键 是；产品报告孤立引用数 0；产品数据影响结论 NO_KNOWN_DAMAGE；产品孤立引用见证 无。
根因：src/worker/sql-runner.ts:954–974 使用了 NOT IN 查询判断原关系契约的孤立引用。当父表查询结果包含 NULL 时，对不存在的目标键执行 NOT IN，结果可能为 SQL 三值逻辑中的 UNKNOWN，而不是 TRUE。该孤立记录因此被 WHERE 条件过滤。src/core/relationship-check.ts:286–331 随后接受错误的零计数。
这是固定关系模型上的可复现漏报，且恰好属于项目明确承诺覆盖的核心问题，不属于 PostgreSQL、复杂触发器或其他规格外功能。
要求修复：使用正确的相关 NOT EXISTS 查询或等价关系检查逻辑，明确处理 NULL 与复合键语义，并新增真实 WASM 回归。正确报告必须包含 session_004 和不存在的父键 user_999。

P1-R1-04：冻结 commit 与独立审查证据绑定不完整（P1 · 证据阻断）
依据 IMPLEMENTATION_PLAN.md §5 T013、T014 与 §14。
实际读取结果：本轮申报冻结 commit 为 f935c21。REVIEW_INDEX.md:4 记录的是 e227e66cb5ca99e3ca8e6df2770251ceec54d604。FILE_TREE.txt:2 同样记录 e227e66。审查索引提到的 T013_LOGS/ 和 T013_R2_LOGS/ 未出现在实际 ZIP 的 282 个文件中。两份 T013 审查报告确实存在于 Drive 的 06_reviews/，我已下载全文；缺失的是部分原始审查探针日志和版本对应证据，而不是报告正文。未提供可独立核验的 Git bundle 或其他足以重建冻结 Git 树的材料。e227e66 是基准版本、f935c21 是后续打包冻结版本，这一解释本身完全可能成立。我没有证据指控源码被替换或日志造假。但目前无法独立确认这两个 commit 之间究竟发生了哪些变化，也不能独立证明最终发布 ZIP 与申报冻结树完全对应。
下一轮应提供完整 commit ID、基准到冻结版本的变更清单、Git bundle 和原始审查日志，并将它们纳入统一的证据索引。

四、冻结规格逐项符合性审查（以下以原始 PROJECT_BOOK.md §6 的 FR-01 至 FR-14 为验收依据，而不是以施工方自行定义的测试通过数量代替需求覆盖）
FR-01 30 个固定合成场景 PASS；FR-02 SQL 粘贴、文件导入、256 KiB 限制 PASS；FR-03 SQLite WASM 内存数据库及 Worker PASS；FR-04 原样执行，不额外包裹事务 PASS；FR-05 失败后状态、事务取证 基础路径 PASS，另有 P2；FR-06 表、列、主键、索引及外键结构差异 部分不符合；FR-07 记录级删除、新增和变化检测 FAIL：P0-R1-01；FR-08 外键及原关系契约检查 FAIL：P1-R1-03；FR-09 固定 fixture 约束检查 部分不符合；FR-10 最小记录见证 已有样本通过，受核心漏报影响；FR-11 可视化及证据下钻 基础路径 PASS，结构展示不完整；FR-12 JSON 报告及 SQL 哈希 基础契约 PASS；FR-13 本地隐私、无持久化写入 已测试路径 PASS；FR-14 资源限制及不完整结果处理 已测试路径 PASS。

4.1 技术约束（依据项目书 §0.2、§4.2、§8、§9.2、§13）
SQLite-only 符合；WASM 内存数据库 符合正常创建路径；不连接真实数据库 未发现连接生产数据库的功能；不提供 ORM CLI 执行 符合；不接受生产数据库文件 符合；不自动添加外层事务 符合；ATTACH / DETACH 拒绝 不符合，存在 ATTACH 旁路；危险 PRAGMA 拒绝 T013 已知复现路径修复；不依赖 LLM 运行时 符合；不依赖收费 API 符合；合成数据、零真人验证 符合已交付验证方式；MIT 开源许可 符合；Windows 实测 WINDOWS_NOT_TESTED，已披露。
关键源码实际读取范围包括：src/worker/db-factory.ts:50–110；src/worker/sql-runner.ts；src/worker/sqlite.worker.ts:284–325；src/core/relationship-check.ts；src/core/invariant-check.ts；src/core/schema-diff.ts；src/core/witness.ts；src/core/report.ts；src/app/worker-client.ts；package.json、package-lock.json。

4.2 项目书 §14 验证指标
固定场景 30/30 PASS；固定危险场景检出率 100% 已交付测试通过；15 个安全对照零误报 已交付测试通过；已定义 witness 类型正确性 Golden 测试通过，不能覆盖新发现的漏报；固定失败场景事务状态正确 PASS；固定外键场景检测 已有用例通过，新组合复现失败；JSON Schema PASS；相同输入 100 次确定性 测试日志存在；浏览器端到端 43/43，日志与报告一致；本地隐私 已测试网络、存储路径通过。
我另外使用原生 SQLite 适配器核对了 30 个默认 fixture 的执行状态、影响状态、事务标志及主要记录统计，结果为 30/30 一致。这说明施工方的固定样本验收结果具有实际依据。但产品支持用户编辑 migration SQL，并非只能执行 30 份不可修改的脚本，因此固定样本通过不能豁免已经独立复现的核心漏报。

五、T013 两轮审查闭合情况
已实际读取两份完整审查报告：
T013_REVIEW.md SHA-256 474983c5595ce98705b73b236dd0e08da5d885074768c13eeec0bc85c8f9dae2
T013_REVIEW_R2.md SHA-256 7f9cd6a21f2b1815be0a7056cbc04a101e661f2a6db1e26e20a36bfa3da29163
第一轮 FAIL、第二轮 PASS 的报告内容，与本轮提交说明基本一致。

5.1 原有八项发现
P1-1：危险 SQL 拦截旁路——原有引号、PRAGMA 等复现路径修复；但另发现 ATTACH 旁路——原复现关闭，整体契约仍 FAIL
P2-1：超时后快照被 progress handler 打断——源码已在采集前解除相关 handler；R2 有复现通过记录——实现修复有效，原始计时日志待补
P2-2：UNIQUE 重复组新增行漏检——已改为比较违反约束的记录身份——CLOSED
P2-3：未提交状态提示错误——ResultSummary.tsx:83–89 已修正——CLOSED
P2-4：浏览器 CANCEL 路径说明不准确——已明确真正取消通过 Worker terminate 实现——CLOSED
P2-5：第三方许可证材料缺失——最终包已包含 NOTICE 和 SBOM——CLOSED
P2-6：冷加载离线限制未公开说明——README 与 LIMITATIONS 已记录——CLOSED
P2-7：UI 危险 SQL 检测盲区——原有复现路径修复；新 ATTACH 旁路仍同时影响 UI 和 Worker——原复现关闭，整体契约仍 FAIL
其中 P2-5、P2-6 是在 T014 最终交付中得到落实，并不是 T013 R2 本身已经完成相关文件。
对于原有危险 SQL 测试，我使用冻结校验器独立核对了八个应拒绝样例及四个应允许样例，结果与修复后的预期一致。
原有修复不是无效返工。本轮发现的是修复后仍存在的新路径，而不是简单重复提出已经关闭的旧问题。

六、非阻断发现与原 P3 定级调整
P2-R1-02：Schema Diff 没有完整报告索引变化（依据项目书 §6 FR-06、§10.3）
选择 MDD-30，执行：CREATE INDEX idx_only ON items(name);
独立执行发现，新索引确实创建，但报告仍将该表标记为 TABLE_UNCHANGED，且没有输出新增索引信息。
源码：src/core/schema-diff.ts:558–592；src/core/report.ts:361–366；src/ui/SchemaDiff.tsx:17–36。内部结构差异没有完整传递到最终报告和 UI。
同类问题还包括 T013 原 P3 中记录的主键约束完全移除未触发 primaryKeyChanged。由于主键和索引差异属于 FR-06 明文要求，建议将原主键问题升为 P2，而不是纯 P3。

P2-R1-03：表名与主键列同时重命名，未报告身份不确定
选择 MDD-26，执行：ALTER TABLE legacy_items RENAME COLUMN id TO item_id; ALTER TABLE legacy_items RENAME TO migrated_items;
独立查询确认三条记录全部保留，但产品报告三条删除、三条新增，并给出 DATA_LOSS，未输出 IDENTITY_MAPPING_UNCERTAIN。
这与 docs/LIMITATIONS.md:88–94 中的原 P3-2 一致。项目书 §10.3 已明确要求不能可靠映射身份时报告不确定。因此，这属于规格符合性问题，应升为 P2。无需开发复杂的通用重命名推断器，只需要准确声明不确定性。

P2-R1-04：执行成功但显式事务尚未提交，报告缺少提示
在 MDD-26 执行：BEGIN; DROP TABLE legacy_items;
实际执行逻辑会识别仍然打开的事务，并在清理过程中回滚，最终三条记录恢复。以已提交状态为口径报告 NO_KNOWN_DAMAGE，本身可以成立。但 src/core/report.ts:355–359 只针对 transactionOpenAfterError 生成未提交状态说明。上述 SQL 没有执行错误，因此最终报告未明确提示用户迁移没有提交、临时删除已经回滚。建议将 transactionOpenAfterRun 或等价说明传递到最终报告，而不是仅在失败路径提示未提交状态。

P2-R1-05：两个 fixture 的 invariant 指向不存在的表
src/fixtures/family-cascade/mdd-05.ts 56–60 行 INV-02 指向 sessions.user_id；src/fixtures/family-transactions/mdd-29.ts 59–63 行 同样指向 sessions.user_id。这两个 fixture 实际创建的是 accounts 表，而不是 sessions。src/core/invariant-check.ts:758–790 对不存在的目标存在跳过处理，因此测试通过并不证明这项 invariant 已被有效执行。要求核对 fixture 原始设计，修正关系约束目标，并增加 fixture 引用完整性检查。不能未经独立审查就修改 golden expected，以迁就现有实现。

6.1 原六项 P3 的定级
新 P3-1：CREATE TRIGGER 内部分号切分 P3，维持；旧 P3-1：主键完全移除未被识别 升为 P2；旧 P3-2：表名及 PK 列同时重命名 升为 P2；旧 P3-3：CHECK 的 TEXT 算术转换 P3，维持；旧 P3-4：协议注释不精确 P3，维持；旧 P3-5：UPDATE 解析边界 P3，维持。
特别是触发器问题，我不将其升级成阻断项。项目书 §4.2 明确未承诺完整触发器语义，当前已知结果为执行失败，而非错误声称触发器迁移安全。不过，今后可以直接明确拒绝不支持的触发器脚本，而不是让合法 SQL 被拆分后出现难以理解的错误。

七、真实 UI、隐私与开源合规证据
7.1 UI 证据
实际发布包包含 43 个 Playwright trace ZIP 和 37 张截图。本轮实际打开查看了代表性截图，其中：evidence/tests/screenshots/mdd-01-result.png：正确展示 SUCCEEDED / DATA_LOSS、7 条删除记录、SQLite 版本和合成数据免责声明。evidence/tests/screenshots/mdd-26-result.png：仍显示修复前关于未提交状态的旧提示措辞。后者与最终 ResultSummary.tsx:83–89 的实现不同。根据截图和测试记录的时间，属于较早阶段的 UI 证据，不足以证明最终源码仍有同一缺陷。下一轮只需刷新与修复有关的关键截图及运行证据，不需要为此重做所有视觉材料。

7.2 隐私与运行边界
实际源码与已交付浏览器测试支持：本地 SQLite WASM 执行。不提供真实数据库连接入口。不包含 LLM 运行时依赖。已测试路径无外部网络请求。已测试路径无 localStorage / IndexedDB 持久化。Worker 取消通过终止 Worker 完成。冷加载需要本地应用资源可用，以及 Playwright setOffline 不能代表所有操作系统级断网情况，均已在已知限制中披露。这些限制不构成新增阻断项。

7.3 开源许可
LICENSE、THIRD_PARTY_NOTICES.md、SBOM.json 均已读取。
项目许可证 MIT；@sqlite.org/sqlite-wasm 包 Apache-2.0 已区分记录；SQLite 本体 Public Domain 已区分记录；SBOM 依赖数 149；实际安装包数 99；未安装的可选平台依赖 50，许可核查限制已披露。
50 个未安装的可选平台依赖不应被表述为已完成全部许可证核查，但它们未进入本轮实际安装树和可运行构建内容。对于当前 Linux MVP，不将此列为阻断项。

八、Muse 的 R2 返工任务
本轮不要求改变产品方向、增加数据库方言、扩大为通用 SQL 安全沙箱，也不要求再制造大量相似测试。集中完成以下四张返工任务卡即可。
P041-FIX-FR1-01 修复 main/temp Schema 身份混淆——P0-R1-01 真实 WASM 复现关闭；准确输出删除见证
P041-FIX-FR1-02 修复危险 SQL 关键字拦截——ATTACH 旁路及原有八项禁止测试、四项允许测试全部符合预期
P041-FIX-FR1-03 修复 NULL 导致的孤立关系漏报——P1-R1-03 真实 WASM 复现关闭；准确输出 orphan witness
P041-FIX-FR1-04 补齐冻结证据并重新打包——Git 对应证明、原始日志、修复后截图、无乱码路径、完整哈希核对
P2 问题可归入对应任务，优先修复不涉及架构扩张的项目。
R2 硬性门槛：三项新核心复现必须在冻结的真实 SQLite WASM Worker 上关闭。原有 513 项测试及 43 项 E2E 不得发生未经解释的回归。30 个固定 fixture 必须继续通过。不得通过禁止所有 TEMP 表、删除相关 fixture、降低验收要求或修改预期答案来掩盖缺陷。修复后重新运行独立代码审查。冻结新版本，生成新的 ZIP、manifest、SHA-256 和 Git 对应证据。回到本对话提交终审 R2。

九、正式独立终审裁决
P041 · MigrationDrill · FINAL REVIEW R1
FAIL
P0 1
P1 3
P2 5
遗留 P3 4
ZIP 文件内容哈希核查 282/282
本轮阻断原因：核心记录删除漏报、ATTACH 禁止规则旁路、孤立关系漏报及冻结版本证据缺口。
本项目的技术路线成立，现有施工结果也具有较高完成度。30 个默认场景和 513 项测试的通过记录没有被本轮否定。
但 MigrationDrill 最重要的产品承诺就是准确发现迁移造成的数据损失。当前实现可以在主表实际删除记录的情况下返回 NO_KNOWN_DAMAGE，这直接违反原始立项的核心成功定义。
不允许带着这一问题发布。

FINAL_VERDICT: FAIL
PROJECT_ID: P041
RELEASE_SHA256_OR_COMMIT: e7a317366343d668731cae2dc5d3d2793a9e11fe306e403ae186b485a1ef19db；申报 commit f935c21，尚未独立验证对应关系
COVERAGE: 指定交付文件实读 19/19；ZIP 文件内容哈希核对 282/282；ZIP 文件名严格匹配 281/282；固定场景独立原生 SQLite 交叉核查 30/30；核心源码已实际读取和定向复现；全量 WASM 测试未由终审环境重新执行；Git 对应证明及部分原始审查日志缺失
BLOCKERS: P0-R1-01 TEMP 表遮蔽主表导致数据损失漏报；P1-R1-02 ATTACH 禁止规则旁路；P1-R1-03 NULL 导致孤立引用漏报；P1-R1-04 冻结版本及独立审查证据绑定不完整
NON_BLOCKING: P2-R1-01 至 P2-R1-05；四项维持 P3 的历史限制；WINDOWS_NOT_TESTED
ACCEPTANCE_EVIDENCE: 原始 SPEC 1.0.0 哈希一致；RC 整体 SHA-256 一致；282 文件内容哈希及字节数一致；S0 A–G 证据成立；513 项测试与 43 项 E2E 日志数字一致；verify:fixtures 独立重跑 PASS；verify:release 独立重跑 PASS；三项新核心缺陷独立定向复现
REQUIRED_NEXT_ACTIONS: 派发 P041-FIX-FR1-01 至 04；关闭全部 P0/P1；真实 WASM 回归及独立复审；重新冻结并补齐证据；在本立项对话提交 FINAL REVIEW R2
终审进度：第 1/5 轮。项目暂不得标记为 ACCEPTED，不得发送正式完成通知。
