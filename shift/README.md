# Overnight watch

Run from the integrated entry checkout after a completed live repair. The candidate SHA must match the verified commit in the existing live run and the PR's current head. Choose a new watch directory within the same artifact root as the completed run.

```sh
export TAB_SHIFT_ARTIFACT_ROOT=/path/to/transaction
export TAB_SHIFT_WATCH_LIVE_DIR="$TAB_SHIFT_ARTIFACT_ROOT/live"
export TAB_SHIFT_WATCH_OUTPUT_DIR="$TAB_SHIFT_ARTIFACT_ROOT/watch"
node shift/watch.mjs "$TAB_SHIFT_WATCH_LIVE_DIR" "$TAB_SHIFT_WATCH_OUTPUT_DIR" PR_NUMBER CANDIDATE_SHA
```

The watch starts an observation immediately and every 15 minutes through the 6-hour, 15-minute mark. Each of the 26 observations reruns the baseline and candidate through the live Omega crew, then checks the exact PR head against SonarQube Cloud. A missing or failed observation holds the candidate, even if a later check passes.

The new directory contains an append-only `events.jsonl`, a separate receipt per observation, and `morning-report.json` and `morning-report.md` when the watch ends. A graceful interrupt writes a held report. If a process is killed before it can finalize, the journal contains the last recorded observation and lacks a finish event. Restart into a fresh directory for a fresh qualifying window.

Add `--smoke` for one live observation. It produces a non-qualifying report. The focused tests run the schedule with a simulated clock and child commands.

```sh
node --test shift/watch.test.mjs
```
