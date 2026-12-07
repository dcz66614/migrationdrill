// P041 MigrationDrill — scenario gallery (T011).
//
// Browses exactly the 30 formal scenarios (FORMAL_FIXTURES,
// MDD-01..MDD-30), grouped by the five families, with search and a
// risk / safe-control / failed-scenario filter. Each card shows the
// scenario name, family, expected execution and expected impact.
// Selecting a card hands the FixtureSpec to the app; the gallery
// never runs SQL itself.

import { useMemo, useState } from "react";
import { FORMAL_FIXTURES } from "../fixtures/manifest";
import type { FixtureFamily, FixtureSpec } from "../core/types";
import {
  FAMILY_LABELS,
  countByFilter,
  filterFixtures,
  fixtureRiskClass,
  type GalleryFilter,
} from "./fixture-filter";

const FAMILY_ORDER: FixtureFamily[] = [
  "cascade",
  "many_to_many",
  "rebuild",
  "constraints",
  "transactions",
];

const FILTER_LABELS: Record<GalleryFilter, string> = {
  all: "All scenarios",
  risk: "Risk scenarios",
  safe: "Safe controls",
  failed: "Expected FAILED",
};

export function FixtureGallery(props: {
  selectedFixtureId: string | null;
  onSelect: (spec: FixtureSpec) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const counts = useMemo(() => countByFilter(FORMAL_FIXTURES), []);
  const visible = useMemo(
    () => filterFixtures(FORMAL_FIXTURES, query, filter),
    [query, filter],
  );

  return (
    <section aria-label="Choose a rehearsal scenario">
      <h2>Choose a rehearsal scenario</h2>
      <p>
        30 fixed synthetic scenarios, five families. Each one runs on a
        fresh in-memory SQLite database — no real database is involved.
      </p>
      <div className="gallery-controls">
        <label>
          Search scenarios{" "}
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by id or title, e.g. MDD-01 or cascade"
            aria-label="Search scenarios"
          />
        </label>
        <fieldset className="gallery-filters">
          <legend>Filter</legend>
          {(Object.keys(FILTER_LABELS) as GalleryFilter[]).map((key) => (
            <label key={key} className="filter-chip">
              <input
                type="radio"
                name="gallery-filter"
                checked={filter === key}
                onChange={() => setFilter(key)}
              />
              {FILTER_LABELS[key]} ({counts[key]})
            </label>
          ))}
        </fieldset>
      </div>
      <p aria-live="polite">
        Showing {visible.length} of {FORMAL_FIXTURES.length} scenarios.
      </p>
      {visible.length === 0 && (
        <p>No scenario matches this search and filter.</p>
      )}
      {FAMILY_ORDER.map((family) => {
        const items = visible.filter((s) => s.family === family);
        if (items.length === 0) return null;
        return (
          <section key={family} aria-label={FAMILY_LABELS[family]}>
            <h3>
              {FAMILY_LABELS[family]} ({items.length})
            </h3>
            <ul className="gallery-list">
              {items.map((spec) => {
                const risk = fixtureRiskClass(spec);
                const selected = props.selectedFixtureId === spec.fixtureId;
                return (
                  <li key={spec.fixtureId}>
                    <button
                      type="button"
                      className={`gallery-card${selected ? " selected" : ""}`}
                      aria-pressed={selected}
                      onClick={() => props.onSelect(spec)}
                    >
                      <span className="gallery-card-id">{spec.fixtureId}</span>
                      <span className="gallery-card-title">{spec.title}</span>
                      <span className="gallery-card-meta">
                        <span className={`tag tag-${risk}`}>
                          {risk === "risk" ? "risk" : "safe control"}
                        </span>{" "}
                        <span>
                          Expected: {spec.expectedExecution} /{" "}
                          {spec.expectedImpact}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
