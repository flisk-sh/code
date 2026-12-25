# flisk-sh/code
Lean local coding agent. Plan: docs/plans/code-plan-v0.4.md. Run `bun test` and `node scripts/check-budget.mjs`. What is tested by hand is ticked in docs/test-matrix.md: pick boxes there, run them, tick only what you ran.
Hard budgets (budget/budget.json): <=3 package.json, 0 patches, no native code except mac/FliskCode.swift (the budget allows 2 files), 2 workflows. A cap rises only with an ADR that the owner accepts, in a pull request of its own (ADR-102): CI reads the caps from the default branch.
