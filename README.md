# CircuitVerse Issue Check

A static, browser-based community tool adapted from [issue-tracker-json](https://github.com/HarshPopat23/issue-tracker-json) to search related issues and pull requests across `CircuitVerse/CircuitVerse` and `CircuitVerse/cv-frontend-vue` (or any repository in `CircuitVerse`) before opening a new one.

> **Disclaimer:** This is an independent community tool, not an official CircuitVerse service. It performs lexical similarity ranking and cross-reference detection over GitHub REST API results; it can miss duplicates and cannot decide whether a change is appropriate.

## Features

- **Dual-repo default scope:** Searches both `CircuitVerse/CircuitVerse` (main Rails app & simulator) and `CircuitVerse/cv-frontend-vue` (Vue frontend simulator) together by default, so issues and PRs from either repo are detected in one check.
- **Improved candidate retrieval & synonym expansion:** Generates up to 3 focused GitHub Search queries per submission, normalizing singular/plural forms and expanding CircuitVerse / digital-logic synonyms (`MUX` ↔ `multiplexer`, `DEMUX` ↔ `demultiplexer`, `FF`/`flip-flop` ↔ `flipflop`, `HDL` ↔ `verilog`, `slow`/`lag` ↔ `performance`, `sub-circuit` ↔ `subcircuit`).
- **Configurable multi-signal ranking:** Scores candidates using `DEFAULT_RANKING_WEIGHTS` in `src/search.js`:
  - Title similarity: `40%`
  - Description similarity: `25%`
  - Technical keyword & synonym overlap: `20%`
  - Labels/component context: `10%`
  - Repository context: `5%`
  Generic domain words (`circuit`, `simulator`, `button`, `duplicate`, etc.) are down-weighted so they do not dominate the score.
- **Issue-to-PR relationship detection:** Connects issues and PRs using:
  1. GitHub Issue Timeline API `cross-referenced` events (`Explicitly linked (GitHub cross-reference)`), bounded to the top 3 unlinked issues per search and cached in memory.
  2. Explicit closing references (`Fixes #123`, `Closes #123`, `Resolves #123`) in PR titles/bodies.
  3. General `#123` mentions (marked as requiring verification).
  4. Inferred same-repo title similarity (clearly labeled as uncertain).
  Displays clear implementation status for Open Issues, Closed Issues, Open PRs, Merged PRs, and Closed Unmerged PRs.
- **Read-only browser client & memory-only token:** No backend, database, analytics, or AI service. Anonymous access works by default; an optional fine-grained read-only token can be entered in-memory for the current tab session and is never stored in `localStorage` or `sessionStorage`.

## Local Setup

```bash
npm install
npm run serve
```

Then open `http://127.0.0.1:4173/`.

## Tests & Historical Evaluation

```bash
# Syntax checks
npm run check

# Pure logic, relationship detection, and mocked API unit tests
npm run test:unit

# Historical accuracy evaluation (Precision@3, Recall@3, MRR, false-positive checks)
npm run eval

# Browser integration tests (Playwright with mocked GitHub API)
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npm run test:e2e
```

Historical evaluation uses verified public issues and PRs from `CircuitVerse/CircuitVerse` and `CircuitVerse/cv-frontend-vue` stored in `tests/fixtures/historical-eval.json`.

## Refreshing the Fallback Repository Snapshot

```bash
node scripts/update-repositories.mjs
```

## Known Limitations & API Rate Limits

- GitHub Search API is lexical, not semantic, and anonymous search is subject to GitHub’s public rate limits (10 search requests/minute; 60 core REST requests/hour).
- Search queries are bounded to 3 requests per check (up to 30 items per query), and timeline enrichment is bounded to the top 3 unlinked issues per check, so results are not exhaustive.
- Timeline enrichment is best-effort: if rate-limited or unavailable, primary search results still render normally.
