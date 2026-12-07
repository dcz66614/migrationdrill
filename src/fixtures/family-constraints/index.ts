// P041 MigrationDrill — F4 — Constraints and data dependencies fixtures (T005).
//
// Six fixed scenarios, three risk and three safe对照, in ID order.
// Each file exports one FixtureSpec plus a sibling .expected.json
// with the hand-computed golden oracle (PROJECT_BOOK.md section 10,
// IMPLEMENTATION_PLAN.md section 7.2).

import type { FixtureSpec } from "../../core/types";
import { MDD_19 } from "./mdd-19";
import { MDD_20 } from "./mdd-20";
import { MDD_21 } from "./mdd-21";
import { MDD_22 } from "./mdd-22";
import { MDD_23 } from "./mdd-23";
import { MDD_24 } from "./mdd-24";

export const CONSTRAINTS_FIXTURES: readonly FixtureSpec[] = [
  MDD_19, MDD_20, MDD_21, MDD_22, MDD_23, MDD_24,
];
