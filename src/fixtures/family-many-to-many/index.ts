// P041 MigrationDrill — F2 — Many-to-many relationships fixtures (T005).
//
// Six fixed scenarios, three risk and three safe对照, in ID order.
// Each file exports one FixtureSpec plus a sibling .expected.json
// with the hand-computed golden oracle (PROJECT_BOOK.md section 10,
// IMPLEMENTATION_PLAN.md section 7.2).

import type { FixtureSpec } from "../../core/types";
import { MDD_07 } from "./mdd-07";
import { MDD_08 } from "./mdd-08";
import { MDD_09 } from "./mdd-09";
import { MDD_10 } from "./mdd-10";
import { MDD_11 } from "./mdd-11";
import { MDD_12 } from "./mdd-12";

export const MANY_TO_MANY_FIXTURES: readonly FixtureSpec[] = [
  MDD_07, MDD_08, MDD_09, MDD_10, MDD_11, MDD_12,
];
