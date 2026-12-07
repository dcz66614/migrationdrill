// P041 MigrationDrill — fixture registry (T004 skeleton, T005 extended).
//
// The manifest is the single lookup point for fixtures: a flat list, a
// per-family grouping, and a `getFixtureSpec` query. T004 registered the
// four base templates from src/fixtures/templates/ (parent/child CASCADE /
// RESTRICT / SET NULL and the many-to-many join table); T005 appends the
// 30 formal scenarios (MDD-01..MDD-30, six per family) after them. The
// base templates stay registered in place — T005 does not replace the
// skeleton.
//
// Every registered spec must pass the frozen T002 guard `isFixtureSpec`
// (stable PK per table, composite PKs expressible, relationship contracts
// machine-readable). `validateManifest` enforces that plus unique ids;
// callers that load a fixture through this module fail closed on a bad
// registry instead of running a malformed spec.

import {
  FIXTURE_FAMILIES,
  isFixtureSpec,
  type FixtureFamily,
  type FixtureSpec,
} from "../core/types";
import { CASCADE_FIXTURES } from "./family-cascade";
import { CONSTRAINTS_FIXTURES } from "./family-constraints";
import { MANY_TO_MANY_FIXTURES } from "./family-many-to-many";
import { REBUILD_FIXTURES } from "./family-rebuild";
import { TRANSACTIONS_FIXTURES } from "./family-transactions";
import { MANY_TO_MANY_TEMPLATE } from "./templates/many-to-many";
import {
  CASCADE_TEMPLATE,
  RESTRICT_TEMPLATE,
  SET_NULL_TEMPLATE,
} from "./templates/parent-child";

/**
 * Base templates registered by T004, in declaration order.
 * T005 appends the 30 formal scenarios after these four entries.
 */
export const BASE_FIXTURES: readonly FixtureSpec[] = [
  CASCADE_TEMPLATE,
  RESTRICT_TEMPLATE,
  SET_NULL_TEMPLATE,
  MANY_TO_MANY_TEMPLATE,
];

/**
 * The 30 formal scenarios registered by T005 (MDD-01..MDD-30), in ID
 * order: six per family, three risk and three safe对照 per family.
 */
export const FORMAL_FIXTURES: readonly FixtureSpec[] = [
  ...CASCADE_FIXTURES,
  ...MANY_TO_MANY_FIXTURES,
  ...REBUILD_FIXTURES,
  ...CONSTRAINTS_FIXTURES,
  ...TRANSACTIONS_FIXTURES,
];

/** The full fixture list: 4 base templates + 30 formal scenarios = 34. */
export const FIXTURE_MANIFEST: readonly FixtureSpec[] = [
  ...BASE_FIXTURES,
  ...FORMAL_FIXTURES,
];

/** Fixtures grouped by family (book §10.2: five families). */
export const FIXTURES_BY_FAMILY: Readonly<Record<FixtureFamily, readonly FixtureSpec[]>> = (() => {
  const grouped: Record<FixtureFamily, FixtureSpec[]> = {
    cascade: [],
    many_to_many: [],
    rebuild: [],
    constraints: [],
    transactions: [],
  };
  for (const spec of FIXTURE_MANIFEST) {
    grouped[spec.family].push(spec);
  }
  return grouped;
})();

/** Stable fixture ids in manifest order. */
export function listFixtureIds(): string[] {
  return FIXTURE_MANIFEST.map((spec) => spec.fixtureId);
}

/**
 * Look up one fixture by its stable id. Returns `undefined` for an
 * unknown id — callers must treat that as "no such fixture", never as a
 * default fixture.
 */
export function getFixtureSpec(fixtureId: string): FixtureSpec | undefined {
  return FIXTURE_MANIFEST.find((spec) => spec.fixtureId === fixtureId);
}

/** All fixtures of one family, in manifest order (empty when none yet). */
export function getFixturesByFamily(family: FixtureFamily): readonly FixtureSpec[] {
  return FIXTURES_BY_FAMILY[family];
}

/** Families that currently have at least one registered fixture. */
export function getFixtureFamiliesPresent(): FixtureFamily[] {
  return FIXTURE_FAMILIES.filter(
    (family) => FIXTURES_BY_FAMILY[family].length > 0,
  );
}

/**
 * Registry self-check: every spec passes the frozen `isFixtureSpec`
 * guard, ids are unique, and every family is one of the five frozen
 * families. Throws on the first violation with a message naming it.
 */
export function validateManifest(): void {
  const seen = new Set<string>();
  for (const spec of FIXTURE_MANIFEST) {
    // Guard takes `unknown`: spec is already typed FixtureSpec, so
    // passing it directly would narrow the false branch to `never`.
    const candidate: unknown = spec;
    if (!isFixtureSpec(candidate)) {
      throw new Error(
        `fixture manifest: spec ${JSON.stringify(spec.fixtureId)} fails isFixtureSpec`,
      );
    }
    if (seen.has(spec.fixtureId)) {
      throw new Error(
        `fixture manifest: duplicate fixtureId ${JSON.stringify(spec.fixtureId)}`,
      );
    }
    seen.add(spec.fixtureId);
    for (const table of Object.keys(spec.primaryKeys)) {
      if (spec.primaryKeys[table].length === 0) {
        throw new Error(
          `fixture manifest: ${spec.fixtureId} table ${JSON.stringify(table)} has an empty primary key`,
        );
      }
    }
  }
}
