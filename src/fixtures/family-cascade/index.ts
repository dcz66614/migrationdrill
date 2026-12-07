// P041 MigrationDrill — F1 — Parent/child relationships and cascading fixtures (T005).
//
// Six fixed scenarios, three risk and three safe对照, in ID order.
// Each file exports one FixtureSpec plus a sibling .expected.json
// with the hand-computed golden oracle (PROJECT_BOOK.md section 10,
// IMPLEMENTATION_PLAN.md section 7.2).

import type { FixtureSpec } from "../../core/types";
import { MDD_01 } from "./mdd-01";
import { MDD_02 } from "./mdd-02";
import { MDD_03 } from "./mdd-03";
import { MDD_04 } from "./mdd-04";
import { MDD_05 } from "./mdd-05";
import { MDD_06 } from "./mdd-06";

export const CASCADE_FIXTURES: readonly FixtureSpec[] = [
  MDD_01, MDD_02, MDD_03, MDD_04, MDD_05, MDD_06,
];
