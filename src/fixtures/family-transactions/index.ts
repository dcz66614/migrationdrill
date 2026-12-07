// P041 MigrationDrill — F5 — Transactions and partial failure fixtures (T005).
//
// Six fixed scenarios, three risk and three safe对照, in ID order.
// Each file exports one FixtureSpec plus a sibling .expected.json
// with the hand-computed golden oracle (PROJECT_BOOK.md section 10,
// IMPLEMENTATION_PLAN.md section 7.2).

import type { FixtureSpec } from "../../core/types";
import { MDD_25 } from "./mdd-25";
import { MDD_26 } from "./mdd-26";
import { MDD_27 } from "./mdd-27";
import { MDD_28 } from "./mdd-28";
import { MDD_29 } from "./mdd-29";
import { MDD_30 } from "./mdd-30";

export const TRANSACTIONS_FIXTURES: readonly FixtureSpec[] = [
  MDD_25, MDD_26, MDD_27, MDD_28, MDD_29, MDD_30,
];
