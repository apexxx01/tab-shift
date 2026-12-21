# Public run evidence

The qualifying watch in [2026-12-19-qualifying](./2026-12-19-qualifying) ran from 09:11:19 to 15:26:39 IST. Its last observation started 6 hours and 15 minutes after the first. The crew recorded 26 stable observations and zero holds. The watch kept [draft PR #10](https://github.com/apexxx01/tab-shift/pull/10) at the same independently verified candidate commit.

| File | What it shows |
| --- | --- |
| [Launch log](./2026-12-19-qualifying/launch.jsonl) | Live Omega crew, verified Tirion candidate, draft creation, exact-commit gate and start of the watch. |
| [Watch log](./2026-12-19-qualifying/watch.jsonl) | Start and end of each observation, the exact candidate and gate, browser receipt hashes, and the final decision. |
| [Restart drill log](./2026-12-19-qualifying/restart-drill.jsonl) | A separate live run on Dec 18. The worker stopped with SIGKILL after saving the repair checkpoint. Omega resumed with verification, then reviewed the result. |
| [Tirion and SonarQube during the build](./2026-12-19-qualifying/build-time-sonar.json) | A recorded SonarQube rejection, the Tirion proposal for safer browser setup, and the subsequent passing check on the exact CI-hardening commit. |
| [Judge-controlled restart recheck](./2026-12-19-qualifying/judge-drill-recheck.json) | Tested the new manual-kill mode with a real live candidate and a different resumed worker. |
| [Live gate recheck](./2026-12-19-qualifying/live-gate-recheck.json) | The coordinator held a different draft with a different head, then accepted the correct exact-head check for PR #10. |
| [Archived repair for rehearsal](./2026-12-19-qualifying/rehearsal-repair.json) | Public copy of the verified repair receipt for running fresh observations against the exact historical draft. See the [rehearsal setup](../shift/README.md#short-live-rehearsal). |
| [Structured evidence](./2026-12-19-qualifying/run-proof.json) | Before and after Playwright outcomes for each of the 26 checks, matched verifier hashes, and the earlier attempt with 10 held slots. |

These are public copies of the run receipts. They retain timestamps, outcomes, commit identifiers and hashes. Local artifact paths, process identifiers, and model reasoning are omitted.

From a fresh clone with Node.js installed:

```sh
node runs/verify.mjs
```

This checks the recorded evidence locally. The [live crew instructions](../README.md#run-the-live-crew) and [overnight watch instructions](../shift/README.md) run the tools again.

## Coordinator restart rehearsal

In a fresh live [three-slot rehearsal](./2026-12-21-watch-rehearsal.json), the coordinator received SIGKILL after slot 1. Its replacement retained that slot and ran slots 2 and 3 on the original one-minute cadence. The original journal remained byte-for-byte unchanged. All three slots were stable and the resumed rehearsal remained held. The December 19 qualifying watch above is the evidence of uninterrupted coverage.
