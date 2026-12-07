// P041-T005 — fixture manifest + golden oracle static verification.
//
// `npm run verify:fixtures` — pure Node, no dependencies. Checks, without
// running SQLite:
//   - exactly 30 formal scenarios (MDD-01..MDD-30), six per family,
//     15 risk / 15 safe对照, on top of the 4 T004 base templates;
//   - every MDD fixture file + sibling .expected.json exists;
//   - the .expected.json agrees with the FixtureSpec in the .ts file
//     (fixtureId, family, expectedExecution, expectedImpact, witness ids);
//   - seed sizes stay within the FR-14 limit (<= 2000 rows per fixture);
//   - all seed data is synthetic (only .example.invalid addresses);
//   - docs/FIXTURE_CATALOG.md lists all 30 scenarios;
//   - package.json carries the verify:fixtures / test:fixtures scripts.
//
// Live execution against the real SQLite WASM adapter is the job of
// `npm run test:fixtures` (tests/unit/fixtures.test.ts); this script is
// the cheap static gate that runs first.

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX_DIR = join(ROOT, "src", "fixtures");

const FAMILIES = {
  cascade: "family-cascade",
  many_to_many: "family-many-to-many",
  rebuild: "family-rebuild",
  constraints: "family-constraints",
  transactions: "family-transactions",
};

const failures = [];
const notes = [];
function check(ok, message) {
  if (ok) notes.push(`ok: ${message}`);
  else failures.push(message);
}
function read(path) {
  return readFileSync(path, "utf8");
}
/** Extract a double-quoted string field from a fixture .ts file. */
function tsString(src, field) {
  const m = src.match(new RegExp(`${field}:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  return m ? JSON.parse(`"${m[1]}"`) : undefined;
}
/** Extract a string array field from a fixture .ts file. */
function tsStringArray(src, field) {
  const m = src.match(new RegExp(`${field}:\\s*\\[([^\\]]*)\\]`, "s"));
  if (!m) return undefined;
  return [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => JSON.parse(`"${x[1]}"`));
}
/** Extract a SQL string-array field (schemaSql / seedSql / migrationSql). */
function tsSql(src, field) {
  const m = src.match(new RegExp(`${field}:\\s*\\[([\\s\\S]*?)\\n  \\]\\.join`, "s"));
  if (!m) return undefined;
  return [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map((x) => JSON.parse(`"${x[1]}"`))
    .join("\n");
}
/** Split a comma list at depth 0, respecting parens and quotes. */
function splitTopLevel(body) {
  const out = [];
  let depth = 0;
  let current = "";
  let quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current.trim());
  return out;
}
/**
 * Parse CREATE TABLE statements out of a schema SQL string into
 * { tableName: [column, ...] }. Table-level constraints (PRIMARY KEY
 * / FOREIGN KEY / UNIQUE / CHECK / CONSTRAINT ...) are skipped — only
 * real column definitions contribute a name. Column names are
 * unquoted; comparison is case-insensitive at the call site.
 */
function parseSchemaTables(schemaSql) {
  const tables = {};
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))\s*\(/gi;
  let m;
  while ((m = re.exec(schemaSql)) !== null) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4];
    let depth = 1;
    let i = re.lastIndex;
    let quote = null;
    for (; i < schemaSql.length; i += 1) {
      const ch = schemaSql[i];
      if (quote !== null) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth += 1;
      if (ch === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const body = schemaSql.slice(re.lastIndex, i);
    const columns = [];
    for (const part of splitTopLevel(body)) {
      if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(part)) continue;
      const cm = /^("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))/.exec(part);
      if (cm !== null) columns.push(cm[2] ?? cm[3] ?? cm[4] ?? cm[5]);
    }
    tables[name.toLowerCase()] = columns.map((c) => c.toLowerCase());
  }
  return tables;
}
/** Extract the quoted string list inside `field: [...]`. */
function quotedList(text) {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => JSON.parse(`"${x[1]}"`));
}

// --- Manifest ---------------------------------------------------------------
// The manifest itself names families, not individual MDD ids (the ids live
// in the family index files); the vitest suite asserts the manifest holds
// exactly 34 specs with ids BASE-* x4 + MDD-01..MDD-30. Here we check the
// manifest wires the five family arrays into FORMAL_FIXTURES, and the
// per-file loop below proves each MDD-01..MDD-30 file exists once.
const manifest = read(join(FIX_DIR, "manifest.ts"));
for (const arr of ["CASCADE_FIXTURES", "MANY_TO_MANY_FIXTURES", "REBUILD_FIXTURES", "CONSTRAINTS_FIXTURES", "TRANSACTIONS_FIXTURES"]) {
  check(manifest.includes(arr), `manifest imports and spreads ${arr}`);
}
for (const base of ["CASCADE_TEMPLATE", "RESTRICT_TEMPLATE", "SET_NULL_TEMPLATE", "MANY_TO_MANY_TEMPLATE"]) {
  check(manifest.includes(base), `manifest still registers base template ${base}`);
}
check(manifest.includes("FORMAL_FIXTURES"), "manifest exports FORMAL_FIXTURES");
check(
  manifest.includes("...BASE_FIXTURES,") && manifest.includes("...FORMAL_FIXTURES,"),
  "FIXTURE_MANIFEST = base templates + formal scenarios",
);

// --- Per-fixture checks ------------------------------------------------------
let risk = 0;
let safe = 0;
const perFamily = Object.fromEntries(Object.keys(FAMILIES).map((f) => [f, 0]));
for (let n = 1; n <= 30; n += 1) {
  const id = `MDD-${String(n).padStart(2, "0")}`;
  const slug = id.toLowerCase();
  const family = Object.keys(FAMILIES).find((f) => {
    const dir = join(FIX_DIR, FAMILIES[f], `${slug}.ts`);
    return existsSync(dir);
  });
  check(family !== undefined, `${id}: fixture file exists in exactly one family dir`);
  if (!family) continue;
  perFamily[family] += 1;
  const dir = FAMILIES[family];
  const tsPath = join(FIX_DIR, dir, `${slug}.ts`);
  const jsonPath = join(FIX_DIR, dir, `${slug}.expected.json`);
  const src = read(tsPath);
  check(existsSync(jsonPath), `${id}: sibling .expected.json exists`);
  if (!existsSync(jsonPath)) continue;
  const expected = JSON.parse(read(jsonPath));
  check(tsString(src, "fixtureId") === id, `${id}: ts fixtureId matches`);
  check(tsString(src, "family") === family, `${id}: ts family is ${family}`);
  check(expected.fixtureId === id, `${id}: expected.json fixtureId matches`);
  check(expected.family === family, `${id}: expected.json family matches`);
  check(
    tsString(src, "expectedExecution") === expected.expectedExecution,
    `${id}: expectedExecution agrees (ts vs json: ${expected.expectedExecution})`,
  );
  check(
    tsString(src, "expectedImpact") === expected.expectedImpact,
    `${id}: expectedImpact agrees (ts vs json: ${expected.expectedImpact})`,
  );
  const tsWitness = tsStringArray(src, "expectedWitnessIds") ?? [];
  check(
    JSON.stringify(tsWitness) === JSON.stringify(expected.expectedWitnessIds),
    `${id}: expectedWitnessIds agree (ts vs json)`,
  );
  check(
    ["SUCCEEDED", "FAILED"].includes(expected.expectedExecution),
    `${id}: expectedExecution is SUCCEEDED or FAILED`,
  );
  check(
    ["NO_KNOWN_DAMAGE", "DATA_LOSS", "RELATIONSHIP_BREAK", "CONSTRAINT_REGRESSION", "MIXED", "UNPROVABLE"].includes(
      expected.expectedImpact,
    ),
    `${id}: expectedImpact is a frozen ImpactStatus`,
  );
  if (expected.expectedImpact === "NO_KNOWN_DAMAGE") safe += 1;
  else risk += 1;
  check(expected.risk === (expected.expectedImpact === "NO_KNOWN_DAMAGE" ? "safe" : "risk"),
    `${id}: risk/safe label matches expectedImpact`);
  // Seed size (FR-14: <= 2000 rows per fixture).
  const seed = tsSql(src, "seedSql") ?? "";
  const seedRows = (seed.match(/INSERT INTO/g) ?? []).length;
  const beforeTotal = Object.values(expected.rowCountsBefore).reduce((a, b) => a + b, 0);
  check(seedRows === beforeTotal, `${id}: seed INSERT count (${seedRows}) equals rowCountsBefore total (${beforeTotal})`);
  check(beforeTotal <= 2000, `${id}: seed rows ${beforeTotal} <= 2000 (FR-14)`);
  check(
    Object.values(expected.rowCountsBefore).every((c) => Number.isInteger(c) && c >= 0),
    `${id}: rowCountsBefore are non-negative integers`,
  );
  check(
    Object.values(expected.rowCountsAfter).every((c) => Number.isInteger(c) && c >= 0),
    `${id}: rowCountsAfter are non-negative integers`,
  );
  for (const f of ["rowsDeleted", "rowsInserted", "rowsChanged", "foreignKeyViolations", "orphanReferences"]) {
    check(Number.isInteger(expected[f]) && expected[f] >= 0, `${id}: ${f} is a non-negative integer`);
  }
  check(typeof expected.transactionOpenAfterError === "boolean", `${id}: transactionOpenAfterError is boolean`);
  check(typeof expected.notes === "string" && expected.notes.length > 0, `${id}: expected.json carries a hand-computation note`);
  // Synthetic data only.
  const allSql = `${tsSql(src, "schemaSql") ?? ""}\n${seed}\n${tsSql(src, "migrationSql") ?? ""}`;
  check(!/@(gmail|outlook|hotmail|yahoo|icloud)\.com/i.test(allSql), `${id}: no real email domains in SQL`);
  check(!allSql.includes("example.com"), `${id}: no example.com addresses (only .example.invalid)`);
  check(/@example\.invalid/.test(seed) || !seed.includes("@"), `${id}: seed emails (if any) use .example.invalid`);
  check((tsSql(src, "migrationSql") ?? "").trim().length > 0, `${id}: migrationSql is non-empty`);
  check((tsSql(src, "schemaSql") ?? "").trim().length > 0, `${id}: schemaSql is non-empty`);
  // FIX-FR1-04 (P2-R1-05): reference integrity — every invariant and
  // relationshipContract must name a table and columns that exist in
  // this fixture's own schema. A dangling reference used to be
  // silently SKIPPED by invariant-check.ts (table-missing /
  // column-missing), so the test suite passed without the invariant
  // ever executing (MDD-05 / MDD-29 INV-02 pointed at a sessions
  // table these fixtures never create). A dangling reference is a
  // fixture bug, not a skipped check — FAIL here.
  const schemaTables = parseSchemaTables(tsSql(src, "schemaSql") ?? "");
  const tableExists = (t) => Object.prototype.hasOwnProperty.call(schemaTables, t.toLowerCase());
  const columnExists = (t, c) =>
    tableExists(t) && schemaTables[t.toLowerCase()].includes(c.toLowerCase());
  for (const inv of src.matchAll(
    /"invariantId":\s*"([^"]+)",\s*"kind":\s*"([^"]+)",\s*"table":\s*"([^"]+)",\s*"columns":\s*\[([^\]]*)\]/g,
  )) {
    const [, invId, , table, colsRaw] = inv;
    const cols = quotedList(colsRaw);
    check(tableExists(table), `${id}: ${invId} table ${table} exists in schema`);
    for (const c of cols) {
      check(columnExists(table, c), `${id}: ${invId} column ${table}.${c} exists in schema`);
    }
  }
  for (const ct of src.matchAll(
    /"childTable":\s*"([^"]+)",\s*"childColumns":\s*\[([^\]]*)\],\s*"parentTable":\s*"([^"]+)",\s*"parentColumns":\s*\[([^\]]*)\]/g,
  )) {
    const [, childTable, childColsRaw, parentTable, parentColsRaw] = ct;
    check(tableExists(childTable), `${id}: contract child table ${childTable} exists in schema`);
    for (const c of quotedList(childColsRaw)) {
      check(columnExists(childTable, c), `${id}: contract child column ${childTable}.${c} exists in schema`);
    }
    check(tableExists(parentTable), `${id}: contract parent table ${parentTable} exists in schema`);
    for (const c of quotedList(parentColsRaw)) {
      check(columnExists(parentTable, c), `${id}: contract parent column ${parentTable}.${c} exists in schema`);
    }
  }
}

for (const [family, count] of Object.entries(perFamily)) {
  check(count === 6, `family ${family} has exactly 6 scenarios (got ${count})`);
}
check(risk === 15, `risk scenarios total 15 (got ${risk})`);
check(safe === 15, `safe对照 scenarios total 15 (got ${safe})`);

// --- Catalog -----------------------------------------------------------------
const catalog = read(join(ROOT, "docs", "FIXTURE_CATALOG.md"));
for (let n = 1; n <= 30; n += 1) {
  const id = `MDD-${String(n).padStart(2, "0")}`;
  check(catalog.includes(id), `catalog lists ${id}`);
}
check(catalog.includes("Prisma issue #29968"), "catalog notes the Prisma #29968 analogy");
check(catalog.includes("Drizzle"), "catalog notes the Drizzle #5469 pattern");

// --- package.json scripts ------------------------------------------------------
const pkg = JSON.parse(read(join(ROOT, "package.json")));
check(pkg.scripts["verify:fixtures"] === "node scripts/verify_fixtures.mjs", "package.json has verify:fixtures script");
check(pkg.scripts["test:fixtures"] === "vitest run tests/unit/fixtures.test.ts", "package.json has test:fixtures script");

for (const note of notes) console.log(note);
if (failures.length > 0) {
  console.error(`\nverify:fixtures FAILED: ${failures.length} check(s)`);
  for (const f of failures) console.error(`  FAIL: ${f}`);
  process.exit(1);
}
console.log(`\nverify:fixtures PASS: 30/30 fixtures, 15 risk / 15 safe, ${notes.length} checks`);
