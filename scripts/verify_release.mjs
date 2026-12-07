// P041-T014 — release package verifier (packaging tool, not product code).
//
// Verifies the frozen release package in 08_release/:
//   1. SOURCE_MANIFEST.csv lists every file inside MigrationDrill_RC.zip,
//      with matching SHA-256 and byte size (recomputed from the ZIP entries).
//   2. The ZIP contains no file outside the manifest, and no manifest entry
//      is missing from the ZIP (no absolute paths, no ".." entries).
//   3. SHA256SUMS.txt agrees with the manifest for every file.
//   4. All 30 fixtures (MDD-01..MDD-30 expected.json) are inside the package.
//   5. MIT LICENSE, THIRD_PARTY_NOTICES.md and the SBOM are present, and the
//      third-party notice states the Apache-2.0 license of
//      `@sqlite.org/sqlite-wasm` (distinct from SQLite's public-domain library).
//   6. FIX-FR1-04 (P2-R1-01): the ZIP filenames are read a second time
//      through PYTHON's standard zipfile decoder and compared verbatim
//      against the manifest. The T014 ZIP passed this script yet failed
//      GPT R1's filename check 281/282: one entry stored UTF-8 filename
//      bytes WITHOUT the UTF-8 flag (bit 11), so `unzip` decoded it
//      correctly while Python's zipfile read CP437 ("-orker-ΓÇö-").
//      Both decoders must now agree, and every non-ASCII entry must
//      carry the UTF-8 flag.
//
// Usage: `npm run verify:release` (must be run after the release package is
// built; see T014_PROGRESS.md). Requires `unzip` AND `python3` on PATH.
// Exit 0 = PASS.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_DIR = path.join(ROOT, "08_release");
const ZIP = path.join(RELEASE_DIR, "MigrationDrill_RC.zip");
const MANIFEST = path.join(RELEASE_DIR, "SOURCE_MANIFEST.csv");
const SUMS = path.join(RELEASE_DIR, "SHA256SUMS.txt");
const SBOM = path.join(RELEASE_DIR, "SBOM.json");

const failures = [];
const notes = [];
function fail(msg) {
  failures.push(msg);
}
function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}
function zipNames() {
  const out = execFileSync("unzip", ["-Z1", ZIP], { encoding: "utf8" });
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}
function zipEntryBytes(name) {
  return execFileSync("unzip", ["-p", ZIP, name], { maxBuffer: 1024 * 1024 * 200 });
}

// --- 1+2. Manifest vs ZIP -------------------------------------------------
if (!existsSync(ZIP)) fail(`missing release ZIP: ${ZIP}`);
if (!existsSync(MANIFEST)) fail(`missing manifest: ${MANIFEST}`);

let manifest = [];
if (existsSync(MANIFEST)) {
  const lines = readFileSync(MANIFEST, "utf8").split("\n").filter((l) => l.trim() !== "");
  const header = lines.shift();
  if (header !== "path,sha256,bytes") fail(`manifest header is not "path,sha256,bytes": ${JSON.stringify(header)}`);
  for (const line of lines) {
    const [p, hash, bytes] = line.split(",");
    if (!p || !/^[0-9a-f]{64}$/.test(hash || "") || !/^\d+$/.test(bytes || "")) {
      fail(`malformed manifest line: ${line}`);
      continue;
    }
    manifest.push({ path: p, sha256: hash, bytes: Number(bytes) });
  }
  const dupes = manifest.map((m) => m.path).filter((p, i, a) => a.indexOf(p) !== i);
  if (dupes.length) fail(`duplicate manifest entries: ${[...new Set(dupes)].join(", ")}`);
}

let zipSet = new Set();
if (existsSync(ZIP)) {
  try {
    const names = zipNames();
    zipSet = new Set(names);
    for (const n of names) {
      if (n.startsWith("/") || n.includes("..")) fail(`unsafe ZIP entry: ${n}`);
      if (n.endsWith("/")) fail(`unexpected directory entry in ZIP: ${n}`);
    }
    const manifestPaths = new Set(manifest.map((m) => m.path));
    for (const n of names) if (!manifestPaths.has(n)) fail(`file in ZIP but not in manifest: ${n}`);
    for (const m of manifest) if (!zipSet.has(m.path)) fail(`file in manifest but not in ZIP: ${m.path}`);
    for (const m of manifest) {
      if (!zipSet.has(m.path)) continue;
      const buf = zipEntryBytes(m.path);
      if (buf.length !== m.bytes) {
        fail(`byte size mismatch for ${m.path}: manifest ${m.bytes}, ZIP ${buf.length}`);
      }
      const h = sha256(buf);
      if (h !== m.sha256) fail(`SHA-256 mismatch for ${m.path}: manifest ${m.sha256}, ZIP ${h}`);
    }
    notes.push(`${names.length} files checked in ZIP, SHA-256 + byte size all match manifest`);
  } catch (e) {
    fail(`could not read ZIP (${e.message})`);
  }
}

// --- 3. SHA256SUMS.txt agrees with the manifest ---------------------------
if (!existsSync(SUMS)) {
  fail(`missing SHA256SUMS.txt: ${SUMS}`);
} else {
  const sums = new Map();
  for (const line of readFileSync(SUMS, "utf8").split("\n").filter((l) => l.trim() !== "")) {
    const m = line.match(/^([0-9a-f]{64})  (.+)$/);
    if (!m) {
      fail(`malformed SHA256SUMS.txt line: ${line}`);
      continue;
    }
    sums.set(m[2], m[1]);
  }
  for (const m of manifest) {
    if (!sums.has(m.path)) fail(`SHA256SUMS.txt missing: ${m.path}`);
    else if (sums.get(m.path) !== m.sha256) fail(`SHA256SUMS.txt hash differs for ${m.path}`);
  }
  for (const p of sums.keys()) {
    if (!manifest.some((m) => m.path === p)) fail(`SHA256SUMS.txt entry not in manifest: ${p}`);
  }
  if (failures.length === 0) notes.push(`SHA256SUMS.txt covers all ${sums.size} manifest files`);
}

// --- 4. All 30 fixtures inside the package --------------------------------
const fixturePaths = manifest.filter((m) => /^src\/fixtures\/.*\.expected\.json$/.test(m.path));
const fixtureIds = new Set(fixturePaths.map((m) => path.basename(m.path, ".expected.json")));
const missingFixtures = [];
for (let i = 1; i <= 30; i++) {
  const id = `mdd-${String(i).padStart(2, "0")}`;
  if (!fixtureIds.has(id)) missingFixtures.push(id);
}
if (fixturePaths.length !== 30) {
  fail(`expected 30 fixture expected.json files in package, found ${fixturePaths.length}`);
}
if (missingFixtures.length) fail(`fixtures missing from package: ${missingFixtures.join(", ")}`);
else notes.push("30/30 fixtures (MDD-01..MDD-30) present in package");

// --- 5. Licenses ------------------------------------------------------------
for (const [label, p] of [
  ["LICENSE (MIT)", path.join(ROOT, "LICENSE")],
  ["THIRD_PARTY_NOTICES.md", path.join(ROOT, "THIRD_PARTY_NOTICES.md")],
  ["SBOM.json", SBOM],
]) {
  if (!existsSync(p)) {
    fail(`missing ${label}: ${p}`);
  } else if (label.startsWith("LICENSE")) {
    const text = readFileSync(p, "utf8");
    if (!text.includes("MIT License")) fail("LICENSE does not contain the MIT license text");
  }
}
const manifestPaths = new Set(manifest.map((m) => m.path));
for (const p of manifestPaths) {
  if (p.startsWith("08_release/")) {
    fail(`release metadata must live alongside the ZIP, not inside it: ${p}`);
  }
}
for (const p of ["LICENSE", "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json"]) {
  if (!manifestPaths.has(p)) fail(`license/source file missing from package manifest: ${p}`);
}
if (!manifestPaths.has("08_release/SBOM.json") && existsSync(SBOM)) {
  // SBOM lives in 08_release/ but is release metadata, not frozen source;
  // it is verified on disk, not required inside the source ZIP.
  notes.push("SBOM.json verified on disk in 08_release/ (release metadata, not inside source ZIP)");
}
if (existsSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"))) {
  const notices = readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
  if (!notices.includes("@sqlite.org/sqlite-wasm") || !notices.includes("Apache-2.0")) {
    fail("THIRD_PARTY_NOTICES.md does not state the Apache-2.0 license of @sqlite.org/sqlite-wasm");
  }
  if (!notices.includes("public domain")) {
    fail("THIRD_PARTY_NOTICES.md does not distinguish the SQLite library's public-domain status");
  }
}
try {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  if (pkg.license !== "MIT") fail(`package.json license is not MIT: ${JSON.stringify(pkg.license)}`);
} catch (e) {
  fail(`could not read package.json: ${e.message}`);
}

// --- 6. Cross-decoder filename check (FIX-FR1-04, P2-R1-01) -------------
// Read the ZIP a second time through Python's standard zipfile decoder
// and require its filenames to match the manifest verbatim. `unzip`
// and Python disagree on entries that store UTF-8 bytes without the
// UTF-8 flag (bit 11); the T014 package passed checks 1-2 yet failed
// GPT R1's Python-side filename check 281/282 for exactly that reason.
try {
  const pyOut = execFileSync(
    "python3",
    [path.join(ROOT, "scripts", "zipfile_names.py"), ZIP],
    { encoding: "utf8" },
  );
  const py = JSON.parse(pyOut);
  const manifestPaths = new Set(manifest.map((m) => m.path));
  const pyNames = new Set(py.names);
  for (const n of py.names) {
    if (!manifestPaths.has(n)) {
      fail(`Python zipfile sees file not in manifest: ${n}`);
    }
  }
  for (const m of manifest) {
    if (!pyNames.has(m.path)) {
      fail(`Python zipfile is missing manifest file: ${m.path}`);
    }
  }
  if (py.names.length !== manifest.length) {
    fail(
      `Python zipfile lists ${py.names.length} files, manifest has ${manifest.length}`,
    );
  }
  for (const n of py.no_utf8_flag) {
    fail(`ZIP entry has non-ASCII name without UTF-8 flag (bit 11): ${n}`);
  }
  if (failures.length === 0) {
    notes.push(
      `Python zipfile cross-check: ${py.names.length}/${manifest.length} filenames match manifest verbatim, UTF-8 flag set on all non-ASCII entries`,
    );
  }
} catch (e) {
  fail(`could not run Python zipfile filename check (${e.message})`);
}

// --- Verdict ---------------------------------------------------------------
for (const n of notes) console.log(`ok: ${n}`);
if (failures.length) {
  console.error(`\nverify:release FAIL (${failures.length} problem(s)):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\nverify:release PASS: ${manifest.length} manifest files, ZIP content identical, 30/30 fixtures, licenses present.`);
