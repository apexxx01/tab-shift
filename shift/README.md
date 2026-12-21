# Overnight watch

Run from the integrated entry checkout after a completed live repair. The candidate SHA must match the verified commit in the existing live run and the PR's current head. Choose a new watch directory within the same artifact root as the completed run.

```sh
export TAB_SHIFT_ARTIFACT_ROOT=/path/to/transaction
export TAB_SHIFT_WATCH_LIVE_DIR="$TAB_SHIFT_ARTIFACT_ROOT/live"
export TAB_SHIFT_WATCH_OUTPUT_DIR="$TAB_SHIFT_ARTIFACT_ROOT/watch"
node shift/watch.mjs "$TAB_SHIFT_WATCH_LIVE_DIR" "$TAB_SHIFT_WATCH_OUTPUT_DIR" PR_NUMBER CANDIDATE_SHA
```

The watch starts an observation immediately and every 15 minutes through the 6-hour, 15-minute mark. Each of the 26 observations reruns the baseline and candidate through the live Omega crew, then checks the exact PR head against SonarQube Cloud. A missing or failed observation holds the candidate, even if a later check passes.

The new directory contains an append-only `events.jsonl`, a separate receipt per observation, and `morning-report.json` and `morning-report.md` when the watch ends. A graceful interrupt writes a final held report. If the coordinator is killed before it can finalize, the journal contains the last durable observation. Start a fresh watch to establish a new qualifying window.

## Continue a watch after a crash

Use the same verified repair receipt, PR number, candidate SHA, and schedule mode. Confirm the old coordinator has exited, then choose a fresh sibling output directory. A source journal written by an older version without schedule identity cannot be resumed.

```sh
export TAB_SHIFT_WATCH_RESUME_DIR="$TAB_SHIFT_WATCH_OUTPUT_DIR"
export TAB_SHIFT_WATCH_OUTPUT_DIR="$TAB_SHIFT_ARTIFACT_ROOT/watch-continuation"
node shift/watch.mjs "$TAB_SHIFT_WATCH_LIVE_DIR" "$TAB_SHIFT_WATCH_OUTPUT_DIR" PR_NUMBER CANDIDATE_SHA --resume
```

The continuation retains the old journal's completed observations and records the SHA-256 of its source. It checks upcoming slots on the original cadence. A started slot without a durable finish is marked interrupted, and slots whose start windows already passed are marked missed. The coordinator skips both types. The original journal stays unchanged. One continuation can claim a source, and finalized sources stay closed. In the resumed report, `browser.receiptOrigin` names the sibling folder that contains a carried-forward receipt.

A resumed watch always has a held decision. A process restart prevents it from establishing continuous six-hour coverage. The original qualifying watch is archived separately under [`runs/`](../runs/README.md).

## Short live rehearsal

To rehearse against the archived PR #10 candidate without publishing a new branch or draft, set up the [runtime dependencies](../README.md#run-the-live-crew) and sign into the GitHub CLI. The commands below unwrap the public copy of the verified local repair receipt and clone the draft branch. The runner checks the exact candidate, its parent, the patch scope, and the candidate bytes during every observation.

```sh
export TAB_SHIFT_ARTIFACT_ROOT="$(mktemp -d)"
export TAB_SHIFT_WATCH_LIVE_DIR="$TAB_SHIFT_ARTIFACT_ROOT/live"
export TAB_SHIFT_WATCH_OUTPUT_DIR="$TAB_SHIFT_ARTIFACT_ROOT/watch"
mkdir "$TAB_SHIFT_WATCH_LIVE_DIR"
cp runs/2026-12-19-qualifying/rehearsal-repair.json "$TAB_SHIFT_WATCH_LIVE_DIR/report.json"
candidate_dir="$(node -p "require('./runs/2026-12-19-qualifying/rehearsal-repair.json').verifier.candidate")"
git clone --single-branch --branch repair/overnight-e41e59ff8ffb https://github.com/apexxx01/tab-shift.git "$TAB_SHIFT_WATCH_LIVE_DIR/$candidate_dir"
node shift/watch.mjs "$TAB_SHIFT_WATCH_LIVE_DIR" "$TAB_SHIFT_WATCH_OUTPUT_DIR" 10 e41e59ff8ffb2de34db3de40de3c344db93098dc --rehearsal
```

Add `--rehearsal` for three real Omega and SonarQube observations on a one-minute cadence. This mode never qualifies. It is useful for stopping the coordinator once the first observation finishes, then continuing with both `--rehearsal` and `--resume`.

Add `--smoke` for one live observation. It produces a non-qualifying report. The focused tests run the schedule with a simulated clock and child commands.

```sh
node --test shift/watch.test.mjs
```
