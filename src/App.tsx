// P041 MigrationDrill — app entry (T011).
//
// Thin re-export: the T001 temporary PoC shell that imported
// evidence/s0/poc/ is replaced by the formal UI in src/app/App.tsx.
// main.tsx is unchanged and keeps importing ./App.tsx.

export { default } from "./app/App.tsx";
export { default as App } from "./app/App.tsx";
