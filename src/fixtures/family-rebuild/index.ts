// P041 MigrationDrill — F3 — Table/column rebuild and copy fixtures (T005).
//
// Six fixed scenarios, three risk and three safe对照, in ID order.
// Each file exports one FixtureSpec plus a sibling .expected.json
// with the hand-computed golden oracle (PROJECT_BOOK.md section 10,
// IMPLEMENTATION_PLAN.md section 7.2).

import type { FixtureSpec } from "../../core/types";
import { MDD_13 } from "./mdd-13";
import { MDD_14 } from "./mdd-14";
import { MDD_15 } from "./mdd-15";
import { MDD_16 } from "./mdd-16";
import { MDD_17 } from "./mdd-17";
import { MDD_18 } from "./mdd-18";

export const REBUILD_FIXTURES: readonly FixtureSpec[] = [
  MDD_13, MDD_14, MDD_15, MDD_16, MDD_17, MDD_18,
];
