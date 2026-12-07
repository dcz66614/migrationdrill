# Third-Party Notices — MigrationDrill (P041)

- **Project:** MigrationDrill (P041), SPEC 1.0.0
- **Project license:** MIT — see `LICENSE`.
- **Generated:** 2026-12-07, FIX-FR1-04 re-freeze (supersedes the T014 freeze,
  base commit `e227e66`). License content unchanged from T014: the SBOM
  regeneration for this freeze reproduces the same 149 components.
- **Source of truth for versions:** `package-lock.json` (lockfileVersion 3, 150 packages
  including the project root). License fields below were read from each installed
  package's own `package.json` in `node_modules/` after `npm ci`.
- **Complete machine-readable list:** `08_release/SBOM.json` (CycloneDX 1.5, all 150
  lockfile packages, including optional platform packages).

No dependency with an unknown or missing license is shipped in the installed tree:
every installed package declares one of MIT, Apache-2.0, ISC, BSD-3-Clause or
CC-BY-4.0. No GPL/LGPL/AGPL-licensed dependency is present in the installed tree.

## 1. Direct dependencies (runtime)

| Package | Version | License | Notes |
|---|---|---|---|
| `@sqlite.org/sqlite-wasm` | 3.54.1-build1 | **Apache-2.0** | Official SQLite WASM/JS build. See §3 — this is **not** the same license as the SQLite library itself. |
| `react` | 19.3.1 | MIT | UI runtime. |
| `react-dom` | 19.3.1 | MIT | UI runtime. |

## 2. Direct dependencies (development / test only)

| Package | Version | License | Notes |
|---|---|---|---|
| `@playwright/test` | ^1.65.2 (locked 1.65.2) | Apache-2.0 | Browser end-to-end tests. |
| `@types/react` | 19.3.3 | MIT | Type declarations. |
| `@types/react-dom` | 19.3.0 | MIT | Type declarations. |
| `@vitejs/plugin-react` | 5.1.0 | MIT | Vite React plugin. |
| `playwright` | 1.65.2 | Apache-2.0 | Browser automation (test only). |
| `typescript` | 5.9.3 | Apache-2.0 | Type checker / compiler. |
| `vite` | 7.3.8 | MIT | Dev server and production bundler. |
| `vitest` | ^4.1.12 (locked 4.1.12) | MIT | Unit / integration test runner. |

## 3. SQLite licensing — read this carefully

Two different things are easily confused; they have different licenses:

- **The SQLite library itself is public domain.** SQLite's authors have dedicated
  the library source code to the public domain (see https://sqlite.org/copyright.html).
  The SQL engine running inside MigrationDrill is that public-domain library.
- **The `@sqlite.org/sqlite-wasm` npm package is Apache-2.0.** The package's own
  `package.json` declares `"license": "Apache-2.0"`. That license covers the
  package's JavaScript/WASM wrapper, build and distribution files — the packaging
  around the public-domain library — not the SQLite library itself.

Earlier drafts of this project's README wrote only "SQLite is public domain".
That sentence was incomplete: it described the library correctly but omitted the
Apache-2.0 license of the npm package actually distributed and used. The README
has been corrected in T014 to state both facts.

## 4. Transitive dependencies (installed tree)

99 packages are installed on linux-x64 (the rest of the 150 lockfile entries are
optional platform-specific binaries, see §5). License totals across the installed
tree, read from each package's `package.json`:

| License | Installed packages |
|---|---:|
| MIT | 84 |
| Apache-2.0 | 7 (`@playwright/test`, `@sqlite.org/sqlite-wasm`, `baseline-browser-mapping`, `expect-type`, `playwright`, `playwright-core`, `typescript`) |
| ISC | 6 (`electron-to-chromium`, `lru-cache`, `picocolors`, `semver`, `siginfo`, `yallist`) |
| CC-BY-4.0 | 1 (`caniuse-lite` — data only) |
| BSD-3-Clause | 1 (`source-map-js`) |

The full per-package list (name, version, license, scope) is in `08_release/SBOM.json`.

## 5. Optional platform packages (in the lockfile, not installed here)

50 lockfile entries are optional platform-specific binaries (esbuild and Rollup
per-OS/per-architecture builds, plus `fsevents` for macOS). They are not installed
on this linux-x64 machine and are not part of the installed tree, the build output,
or the release ZIP's runnable code. Their licenses were therefore **not** read from
local disk; they are listed in `SBOM.json` with license marked as not locally
verified. They are not executed on this platform. If the project is installed on
another platform, `npm ci` will install only that platform's binaries, and the
license of any newly installed package should be re-checked from its own
`package.json` before redistribution.

## 6. No other third-party material

- No fonts, icons, images, code snippets or fixture data from third parties are
  included in the release package. All 30 fixtures are synthetic data written for
  this project (see `docs/FIXTURE_CATALOG.md`).
- No telemetry, analytics or advertising SDK is included (see `docs/LIMITATIONS.md`).
