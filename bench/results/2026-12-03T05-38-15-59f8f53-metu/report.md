# Model bench — 2026-12-03T05-38-15-59f8f53-metu

- **Tasks:** hs-community-fridge, hs-listening-wall, mutual-aid-board (harness 1.2.0, commit `59f8f53`)
- **Date:** 2026-12-03T06:00:57.998Z
- **Trials per model per task:** 2
- **Import guard:** on (static import check feeds the fix pass)
- **Human review:** _pending_

> Cost and token figures are **estimates** (chars ÷ 4 × list prices) — directional, not billing-grade.
> Mechanical columns are medians across trials. Total = plan + build wall time.
> **Bundle** = final compile success; **First try** = compiled without the auto-fix; **Renders** = opened in a browser after bundling, visible page and no uncaught errors (n/a before Oct 30, 2026); **Fail kind** = what the first-try bundle error was (missing-file, bad-import, unknown-package, syntax); **Lint/100** = eslint findings per 100 lines with the app's own config; **tsc errors** = type errors in the model's files with the kit merged and uninstalled packages untyped, counted only on builds that bundled, syntax errors kept apart (n/a before Nov 1, 2026); **Largest file**, **any**, **Kit files** (files importing the RB kit over code files) and **tok/s** come from the files the model wrote (n/a before Oct 31, 2026); **Fix time** = the auto-fix pass's own wall time; **Fix** = of the builds that first failed, how many the single auto-fix pass solved. **~$** includes the fix pass when one ran.

### Task: hs-community-fridge (exp-v1)

| Model | Bundle | First try | Renders | Fix | Fail kind | Files | Failed edits | Truncated | Checks | Sec flags | Lint/100 | tsc errors | Largest file | any | Kit files | tok/s | TTFT | Build time | Fix time | Total | ~$ | |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| opus-5-5 | 2/2 ✓ | 2/2 | 1/2 clean, 1 blank | — | — | 10 | 0 | no | 5/5 | 0 | 0 | 0 | 173.5 lines | 0 | 4.5/8 | 40.599999999999994 | 89s | 174s | — | 174s | 0.23 |
| gemini-4-neon-direct | 2/2 ✓ | 2/2 | 2/2 clean | — | — | 8.5 | 0 | no | 4/5 | 0 | 0 | 0 | 443.5 lines | 0 | 3.5/6.5 | 84.55 | 57s | 165s | — | 165s | 0.31 |

### Task: hs-listening-wall (exp-v1)

| Model | Bundle | First try | Renders | Fix | Fail kind | Files | Failed edits | Truncated | Checks | Sec flags | Lint/100 | tsc errors | Largest file | any | Kit files | tok/s | TTFT | Build time | Fix time | Total | ~$ | |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| gemini-4-neon-direct | 2/2 ✓ | 2/2 | 2/2 clean | — | — | 11.5 | 0 | no | 4/5 | 0 | 0.1 | 0 | 376.5 lines | 0 | 5.5/9.5 | 73.6 | 60s | 257s | — | 257s | 0.46 |
| opus-5-5 | 2/2 ✓ | 2/2 | 2/2 clean | — | — | 10 | 0 | no | 4.5/5 | 0 | 0 | 0 | 164.5 lines | 0 | 4.5/8 | 42.599999999999994 | 93s | 177s | — | 177s | 0.24 |

### Task: mutual-aid-board (v1)

| Model | Bundle | First try | Renders | Fix | Fail kind | Files | Failed edits | Truncated | Checks | Sec flags | Lint/100 | tsc errors | Largest file | any | Kit files | tok/s | TTFT | Build time | Fix time | Total | ~$ | |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| gemini-4-neon-direct | 2/2 ✓ | 2/2 | 2/2 clean | — | — | 9.5 | 0 | no | 5/5 | 0 | 0.05 | 0 | 313 lines | 0 | 4/7.5 | 78.75 | 44s | 139s | — | 139s | 0.26 |
| opus-5-5 | 2/2 ✓ | 0/2 | 2/2 clean | 2/2 solved | bad-import | 10.5 | 0 | no | 5/5 | 0 | 0.15000000000000002 | 0.5 | 202.5 lines | 0 | 3.5/7.5 | 39.150000000000006 | 108s | 221s | 15s | 221s | 0.41 |

## Human review

_Not scored yet — open review/index.html, score, export, save as review/scores.json, re-run report._

## Which model for what

_Maintainer's call, informed by the tables above — the report feeds the decision, it doesn't make it._

## Served as (provider-reported)

- **opus-5-5**: anthropic/claude-opus-5.5, via Claude Platform on AWS
- **gemini-4-neon-direct**: gemini-4-neon

## In the browser (bundled, but)

- **opus-5-5** · hs-community-fridge t2: BLANK PAGE
  - console: TypeError: b.at.localeCompare is not a function at file:///home/user/relational-builder/bench/results/2026-12-03T05-38-15-59f8f53-metu/artifacts/hs-community-fridge/opus-5-5-t2/preview.html:706:51 at Array.sort (<anonymo
  - pageerror: b.at.localeCompare is not a function

## Fix passes (how solves went)

- **opus-5-5** · mutual-aid-board t1: build failed to bundle → auto-fix solved in one pass (19s, ~$0.11)
  - triggered by: `vfs:/src/data/seed.ts: The requested module 'lucide-react' does not provide an export named 'LucideIcon'`
- **opus-5-5** · mutual-aid-board t2: build failed to bundle → auto-fix solved in one pass (11s, ~$0.10)
  - triggered by: `vfs:/src/data/board.ts: The requested module 'lucide-react' does not provide an export named 'LucideIcon'`


## Previews

### hs-community-fridge — opus-5-5 (trial 1)

![opus-5-5](shots/hs-community-fridge--opus-5-5-t1.png)

### hs-community-fridge — gemini-4-neon-direct (trial 1)

![gemini-4-neon-direct](shots/hs-community-fridge--gemini-4-neon-direct-t1.png)

### hs-community-fridge — gemini-4-neon-direct (trial 2)

![gemini-4-neon-direct](shots/hs-community-fridge--gemini-4-neon-direct-t2.png)

### hs-community-fridge — opus-5-5 (trial 2)

![opus-5-5](shots/hs-community-fridge--opus-5-5-t2.png)

### hs-listening-wall — gemini-4-neon-direct (trial 1)

![gemini-4-neon-direct](shots/hs-listening-wall--gemini-4-neon-direct-t1.png)

### hs-listening-wall — opus-5-5 (trial 1)

![opus-5-5](shots/hs-listening-wall--opus-5-5-t1.png)

### hs-listening-wall — opus-5-5 (trial 2)

![opus-5-5](shots/hs-listening-wall--opus-5-5-t2.png)

### hs-listening-wall — gemini-4-neon-direct (trial 2)

![gemini-4-neon-direct](shots/hs-listening-wall--gemini-4-neon-direct-t2.png)

### mutual-aid-board — gemini-4-neon-direct (trial 1)

![gemini-4-neon-direct](shots/mutual-aid-board--gemini-4-neon-direct-t1.png)

### mutual-aid-board — opus-5-5 (trial 1)

![opus-5-5](shots/mutual-aid-board--opus-5-5-t1.png)

### mutual-aid-board — gemini-4-neon-direct (trial 2)

![gemini-4-neon-direct](shots/mutual-aid-board--gemini-4-neon-direct-t2.png)

### mutual-aid-board — opus-5-5 (trial 2)

![opus-5-5](shots/mutual-aid-board--opus-5-5-t2.png)
