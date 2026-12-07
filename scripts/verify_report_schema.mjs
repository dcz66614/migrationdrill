// P041-T010 — `npm run verify:report-schema`.
//
// Standalone Node verification of the 30 golden reports:
//   1. esbuild-bundles scripts/report-pipeline-entry.ts (plain Node
//      cannot import the TS sources: invariant-check.ts uses TS
//      parameter properties, which type-stripping rejects, and the
//      sources use extensionless relative imports) and runs it in a
//      child node process — all 30 formal fixtures through the REAL
//      pipeline (T006 runner on live SQLite WASM → T007 diffs → T008
//      oracles → T009 witnesses → T010 assembly);
//   2. validates every assembled report against the frozen JSON
//      Schema below (a verbatim copy of docs/REPORT_SCHEMA.md §4 —
//      if the doc changes, copy the new §4 here and say so in the
//      log; the two must never drift silently);
//   3. compares executionStatus / impactStatus / witness ids against
//      the hand-computed expected.json oracle (T005);
//   4. checks the report JSON contains no full migration SQL text.
//
// Pure Node, no new dependencies: esbuild is already in
// node_modules (pinned via vite). Exit 0 only when all 30 fixtures
// pass every check; otherwise exit 1 with the failures listed.
//
// Output: one `ok:` line per fixture plus a summary — this IS the
// verification log (save the command's stdout as the evidence log).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = join(ROOT, "scripts", "report-pipeline-entry.ts");

// --- Embedded JSON Schema: verbatim docs/REPORT_SCHEMA.md §4 ---------
const REPORT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://migrationdrill.local/schemas/migrationdrill.report/v1.json",
  title: "migrationdrill.report/v1",
  type: "object",
  required: [
    "schemaVersion", "runId", "fixtureId", "sqliteVersion",
    "migrationSha256", "startedAt", "durationMs", "executionStatus",
    "sqliteError", "transactionOpenAfterError", "impactStatus",
    "tableDiffs", "rowDiffSummary", "relationshipFindings",
    "constraintFindings", "findings", "witnesses", "limitations",
  ],
  additionalProperties: false,
  properties: {
    schemaVersion: { const: "migrationdrill.report/v1" },
    runId: { type: "string", minLength: 1 },
    fixtureId: { type: "string", minLength: 1 },
    sqliteVersion: { type: "string", minLength: 1 },
    migrationSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    startedAt: { type: "string", format: "date-time" },
    durationMs: { type: "number", minimum: 0 },
    executionStatus: { enum: ["SUCCEEDED", "FAILED", "INCOMPLETE"] },
    sqliteError: { type: ["string", "null"] },
    transactionOpenAfterError: { type: "boolean" },
    impactStatus: {
      enum: [
        "NO_KNOWN_DAMAGE", "DATA_LOSS", "RELATIONSHIP_BREAK",
        "CONSTRAINT_REGRESSION", "MIXED", "UNPROVABLE",
      ],
    },
    tableDiffs: {
      type: "array",
      items: {
        type: "object",
        required: ["table", "change", "columnsAdded", "columnsRemoved"],
        additionalProperties: false,
        properties: {
          table: { type: "string" },
          change: {
            enum: ["TABLE_ADDED", "TABLE_DROPPED", "TABLE_CHANGED", "TABLE_UNCHANGED"],
          },
          columnsAdded: { type: "array", items: { type: "string" } },
          columnsRemoved: { type: "array", items: { type: "string" } },
        },
      },
    },
    rowDiffSummary: {
      type: "object",
      required: ["rowsDeleted", "rowsInserted", "rowsChanged", "orphanReferences"],
      additionalProperties: false,
      properties: {
        rowsDeleted: { type: "integer", minimum: 0 },
        rowsInserted: { type: "integer", minimum: 0 },
        rowsChanged: { type: "integer", minimum: 0 },
        orphanReferences: { type: "integer", minimum: 0 },
      },
    },
    relationshipFindings: { type: "array", items: { $ref: "#/$defs/finding" } },
    constraintFindings: { type: "array", items: { $ref: "#/$defs/finding" } },
    findings: { type: "array", items: { $ref: "#/$defs/finding" } },
    witnesses: { type: "array", items: { $ref: "#/$defs/witnessRecord" } },
    limitations: { type: "array", items: { type: "string" } },
  },
  $defs: {
    witnessRecord: {
      type: "object",
      required: ["table", "pk"],
      additionalProperties: false,
      properties: {
        table: { type: "string" },
        pk: {
          type: "object",
          additionalProperties: { type: ["string", "number", "null"] },
        },
        before: {
          type: "object",
          additionalProperties: { type: ["string", "number", "null", "boolean"] },
        },
        after: {
          type: "object",
          additionalProperties: { type: ["string", "number", "null", "boolean"] },
        },
      },
    },
    finding: {
      type: "object",
      required: ["findingId", "kind", "severity", "table", "summary", "witness"],
      additionalProperties: false,
      properties: {
        findingId: { type: "string", minLength: 1 },
        kind: {
          enum: [
            "TABLE_DATA_DROPPED", "ROW_DELETED", "COLUMN_VALUE_DROPPED",
            "ROW_VALUE_CHANGED", "ORPHAN_REFERENCE", "UNIQUE_VIOLATION",
            "INVARIANT_FAILED", "IDENTITY_MAPPING_UNCERTAIN",
          ],
        },
        severity: { enum: ["critical", "high", "medium", "info"] },
        table: { type: "string" },
        summary: { type: "string" },
        beforeCount: { type: "integer", minimum: 0 },
        afterCount: { type: "integer", minimum: 0 },
        witness: { type: "array", items: { $ref: "#/$defs/witnessRecord" } },
      },
    },
  },
};

// --- Minimal JSON Schema validator (only the constructs used above) ---
function resolveRef(ref, rootSchema) {
  if (ref === "#") return rootSchema;
  const parts = ref.replace(/^#\//, "").split("/");
  let node = rootSchema;
  for (const part of parts) node = node?.[part];
  return node;
}

function typeMatches(type, value) {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && !Number.isNaN(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    default:
      return false;
  }
}

function validateAgainstSchema(schema, value, path, rootSchema, errors) {
  if (schema.$ref !== undefined) {
    const target = resolveRef(schema.$ref, rootSchema);
    if (target === undefined) {
      errors.push(`${path}: unresolvable $ref ${schema.$ref}`);
      return;
    }
    validateAgainstSchema(target, value, path, rootSchema, errors);
    return;
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, value))) {
      errors.push(`${path}: expected type ${types.join(" | ")}, got ${Array.isArray(value) ? "array" : value === null ? "null" : typeof value}`);
      return;
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: string shorter than minLength ${schema.minLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: ${JSON.stringify(value)} does not match pattern ${schema.pattern}`);
    }
    if (schema.format === "date-time") {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
        errors.push(`${path}: ${JSON.stringify(value)} is not an ISO 8601 date-time`);
      }
    }
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${path}: ${value} is below minimum ${schema.minimum}`);
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${path}: missing required property ${JSON.stringify(key)}`);
    }
    const allowed = schema.properties !== undefined ? new Set(Object.keys(schema.properties)) : null;
    for (const key of Object.keys(value)) {
      if (schema.additionalProperties === false && allowed !== null && !allowed.has(key)) {
        errors.push(`${path}: additional property ${JSON.stringify(key)} is not allowed`);
      }
      if (schema.properties?.[key] !== undefined) {
        validateAgainstSchema(schema.properties[key], value[key], `${path}.${key}`, rootSchema, errors);
      }
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, i) =>
      validateAgainstSchema(schema.items, item, `${path}[${i}]`, rootSchema, errors),
    );
  }
}

// --- Run the pipeline (bundled, in a child process) ----------------------
const failures = [];
const notes = [];
function check(ok, message) {
  if (ok) notes.push(`ok: ${message}`);
  else failures.push(message);
}

const requireFromRoot = createRequire(join(ROOT, "package.json"));
let esbuild;
try {
  esbuild = await import("esbuild");
} catch {
  console.error("FATAL: cannot import esbuild (expected in node_modules via vite). Run npm ci first.");
  process.exit(2);
}
const wasmPath = requireFromRoot.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm");

const tmpDir = mkdtempSync(join(tmpdir(), "verify-report-schema-"));
try {
  // sqlite-bootstrap.ts imports the .wasm via Vite's `?url` asset
  // syntax, which esbuild cannot load. The bundled run always
  // passes an explicit locateFile (SQLITE_WASM_PATH, resolved
  // above), so the bundled asset URL is never used — stub it.
  const wasmUrlStubPlugin = {
    name: "wasm-url-stub",
    setup(build) {
      build.onResolve({ filter: /\.wasm\?url$/ }, (args) => ({
        path: args.path,
        namespace: "wasm-url-stub",
      }));
      build.onLoad({ filter: /.*/, namespace: "wasm-url-stub" }, () => ({
        contents: `export default "";`,
        loader: "js",
      }));
    },
  };
  const bundlePath = join(tmpDir, "report-pipeline-bundle.mjs");
  await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: bundlePath,
    logLevel: "silent",
    plugins: [wasmUrlStubPlugin],
  });
  const runnerPath = join(tmpDir, "run-golden.mjs");
  writeFileSync(
    runnerPath,
    `import { runGoldenReports } from ${JSON.stringify(bundlePath)};\n` +
      `const entries = await runGoldenReports();\n` +
      `process.stdout.write(JSON.stringify(entries));\n`,
  );
  const run = spawnSync(process.execPath, [runnerPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      MIGRATIONDRILL_ROOT: ROOT,
      SQLITE_WASM_PATH: wasmPath,
    },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    console.error("FATAL: golden-report pipeline run failed:");
    console.error(run.stderr || run.stdout || `(exit ${run.status})`);
    process.exit(2);
  }
  let entries;
  try {
    entries = JSON.parse(run.stdout);
  } catch {
    console.error("FATAL: pipeline output is not JSON:");
    console.error(run.stdout.slice(0, 2000));
    process.exit(2);
  }

  check(Array.isArray(entries), "pipeline returned an array of golden reports");
  check(entries.length === 30, `exactly 30 golden reports (got ${entries.length})`);

  const witnessId = (w) =>
    `${w.table}:${Object.values(w.pk).map((v) => (v === null || v === undefined ? "null" : String(v))).join(",")}`;

  for (const entry of entries) {
    const { fixtureId, report } = entry;
    const tag = fixtureId;
    const errors = [];
    validateAgainstSchema(REPORT_JSON_SCHEMA, report, "$", REPORT_JSON_SCHEMA, errors);
    check(errors.length === 0, `${tag}: JSON schema valid${errors.length > 0 ? ` — ${errors.join("; ")}` : ""}`);
    check(
      report.schemaVersion === "migrationdrill.report/v1",
      `${tag}: schemaVersion is migrationdrill.report/v1`,
    );
    check(
      report.executionStatus === entry.expectedExecution,
      `${tag}: executionStatus ${report.executionStatus} matches expected ${entry.expectedExecution}`,
    );
    check(
      report.impactStatus === entry.expectedImpact,
      `${tag}: impactStatus ${report.impactStatus} matches expected ${entry.expectedImpact}`,
    );
    check(
      JSON.stringify([...new Set(report.witnesses.map(witnessId))]) === JSON.stringify(entry.expectedWitnessIds),
      `${tag}: witness ids ${JSON.stringify([...new Set(report.witnesses.map(witnessId))])} match expected ${JSON.stringify(entry.expectedWitnessIds)} (deduped by id: a UNIQUE pair shares one PK, MDD-09)`,
    );
    check(
      report.transactionOpenAfterError === entry.expectedTransactionOpenAfterError,
      `${tag}: transactionOpenAfterError ${report.transactionOpenAfterError} matches expected ${entry.expectedTransactionOpenAfterError}`,
    );
    // The frozen fixtures do not cover an open transaction on success.
    // The sql-runner MDD-26 variant covers its uncommitted: limitation.
    const serialized = JSON.stringify(report);
    check(
      !serialized.includes(entry.migrationSql),
      `${tag}: report JSON contains no full migration SQL text (hash only)`,
    );
    check(
      report.limitations.includes("SYNTHETIC PREVIEW — NOT A PRODUCTION SAFETY CERTIFICATION"),
      `${tag}: limitations carry the synthetic-preview disclaimer`,
    );
    if (report.transactionOpenAfterError) {
      check(
        report.limitations.some((l) => l.startsWith("preview:")),
        `${tag}: uncommitted-preview report is labelled with a preview: limitation`,
      );
    }
    if (report.executionStatus === "INCOMPLETE" || report.impactStatus === "UNPROVABLE") {
      check(
        report.impactStatus !== "NO_KNOWN_DAMAGE",
        `${tag}: INCOMPLETE/UNPROVABLE is explicit, never defaulted to NO_KNOWN_DAMAGE`,
      );
    }
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

for (const note of notes) console.log(note);
if (failures.length > 0) {
  console.error(`\nFAIL: ${failures.length} check(s) failed:`);
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  process.exit(1);
}
console.log(`\nPASS: ${notes.length} checks passed (30 golden reports, JSON schema valid, oracle对照 passed)`);
