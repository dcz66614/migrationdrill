# P041-T001 环境盘点（计划 §1.1）

- 任务：P041-T001（S0 环境与 SQLite WASM PoC）
- 盘点时间：2026-12-06 21:25:36 UTC
- 实际工作区绝对路径：`/home/hatch/workspace/projects/P041-migrationdrill/`
- 规格输入（只读，未修改）：
  - `/home/hatch/workspace/verify/p041/PROJECT_BOOK.md` — 34,858 B，SHA-256 `e7a32f851be2910315c914efa43c2726bc7928d5efb06f550615346a0b2d4f6e`
  - `/home/hatch/workspace/verify/p041/IMPLEMENTATION_PLAN.md` — 32,854 B，SHA-256 `620a8fbcd947e4ecdc5d297debaeefeac1fae08314861aeb4978b0fec503ca8c`
  - `/home/hatch/workspace/verify/p041/GPT_ESTABLISHMENT_REPLY.md`（立项回复，GO）

## 1. 盘点结论（摘要）

| 项目 | 实测值 |
|---|---|
| OS | Ubuntu 24.04.5 LTS（`Linux htch-runtime 7.0.0-44-generic x86_64`，镜像 hatch-image 0.1.46） |
| CPU | 4 核，AMD EPYC 9D25 126-Core Processor |
| 内存 | 总 7.7 GiB；盘点时 free 285 MiB / available 1.2 GiB（VM 内存紧张，见备注） |
| 磁盘 | `/home/hatch` 150G，可用 57G（63% 已用）；`/tmp` tmpfs 512M，可用 503M |
| Node.js | v24.22.1（计划要求 24.x，符合） |
| npm | 10.9.4 |
| 平台/架构 | linux x64 |
| Git | 2.43.0 |
| Python | Python 3.12.3（存在，仅作对照参考，非产品依赖） |
| SQLite CLI | 3.45.1 2024-01-30（存在，仅作对照参考，非产品依赖） |
| 浏览器 | Google Chrome for Testing 159.0.8154.6（Playwright chromium-1255 / chromium_headless_shell-1255） |
| Playwright | npx playwright 1.65.2；浏览器缓存已就绪（含 chromium-1228/1248/1254/1255 与 headless shell），无需下载 |
| Windows | WINDOWS_NOT_TESTED（本任务未在 Windows 实跑） |

备注：VM 内存紧张（盘点时 free 约 285 MiB，available 约 1.2 GiB）。S0 浏览器验证按任务包要求用最小 worker 数、单 Chromium 实例、及时关闭浏览器。

## 2. 计划 §1.1 命令完整输出

以下为 2026-12-06 21:25:36 UTC 在工作目录实际运行的逐字输出（另存原始文本于 `evidence/s0/logs/t001-env-raw.txt`）：

```text
=== date ===
2026-12-06 21:25:36 UTC
=== node -v ===
v24.22.1
=== npm -v ===
10.9.4
=== platform/arch ===
linux x64
=== git --version ===
git version 2.43.0
=== python3 --version ===
Python 3.12.3
=== sqlite3 --version ===
3.45.1 2024-01-30 16:01:20 e876e51a0ed5c5b3126f52e532044363a014bc594cfefa87ffb5b82257ccalt1 (64-bit)
=== OS ===
PRETTY_NAME="Ubuntu 24.04.5 LTS"
NAME="Ubuntu"
VERSION_ID="24.04"
VERSION="24.04.5 LTS (Noble Numbat)"
VERSION_CODENAME=noble
ID=ubuntu
ID_LIKE=debian
HOME_URL="https://www.ubuntu.com/"
SUPPORT_URL="https://help.ubuntu.com/"
BUG_REPORT_URL="https://bugs.launchpad.net/ubuntu/"
PRIVACY_POLICY_URL="https://www.ubuntu.com/legal/terms-and-policies/privacy-policy"
UBUNTU_CODENAME=noble
LOGO=ubuntu-logo
IMAGE_ID="hatch-image"
IMAGE_VERSION="0.1.46"
=== uname ===
Linux htch-runtime 7.0.0-44-generic #1 SMP PREEMPT_DYNAMIC Fri Nov  6 01:23:31 UTC 2026 x86_64 x86_64 GNU/Linux
=== CPU ===
4
model name	: AMD EPYC 9D25 126-Core Processor
=== memory ===
               total        used        free      shared  buff/cache   available
Mem:           7.7Gi       6.6Gi       285Mi        88Mi       1.3Gi       1.2Gi
Swap:           1.0Gi       433Mi       590Mi
=== disk ===
Filesystem      Size  Used  Avail Use% Mounted on
/dev/mapper/rv  150G   93G   57G  63% /home/hatch
Filesystem      Size  Used  Avail Use% Mounted on
tmpfs           512M  9.5M  503M  2% /tmp
=== workdir ===
/home/hatch/workspace/projects/P041-migrationdrill
=== playwright ===
Version 1.65.2
=== playwright cache ===
chromium-1228
chromium-1248
chromium-1254
chromium-1255
ffmpeg-1011
ffmpeg-1013
=== chromium binary check ===
DEPENDENCIES_VALIDATED
INSTALLATION_COMPLETE
chrome-linux64
DEPENDENCIES_VALIDATED
INSTALLATION_COMPLETE
chrome-headless-shell-linux64
```

## 3. 浏览器版本（单独核实）

```text
$ ~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome --version
Google Chrome for Testing 159.0.8154.6
$ ~/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell --version
Google Chrome for Testing 159.0.8154.6
```

## 4. Python / SQLite CLI 定位

- Python 3.12.3 与 SQLite CLI 3.45.1 均已存在，仅供 S0 对照参考（独立差分核验，计划 §7.2），不是产品运行依赖。
- 产品运行完全不依赖二者；浏览器内 SQLite 由官方 `@sqlite.org/sqlite-wasm` 提供（版本见 S0 报告与 `package-lock.json`）。
