# flisk-sh/code
Lean local coding agent. Plan: docs/plans/code-plan-v0.4.md. Run `bun test` and `node scripts/check-budget.mjs`. What is tested by hand is ticked in docs/test-matrix.md: pick boxes there, run them, tick only what you ran.
Hard budgets (budget/budget.json): <=3 package.json, 0 patches, no native code except 2 files under mac/ (FliskCode.swift, icon/render-icon.swift), 2 workflows. Do not raise without an ADR.
