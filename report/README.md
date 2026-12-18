# Morning report

Run `TAB_SHIFT_REPORT_DIR=/path/to/run node report/render.mjs` with Node.js. The renderer reads
`morning-report.json` from the run directory and writes a self-contained,
printable `morning-report.html` beside it.

The JSON contains the following fields. Leave unavailable evidence out.

| Field | Shape |
| --- | --- |
| `shift` | `{id, startedAt, finishedAt, log}` for the unattended run. Times use ISO 8601 with a timezone and display in IST. |
| `drill` | `{id, log, savedProbe, resumedReviewer, probeExecutions, reviewExecutions}` for the restart drill. Omit observations or counts the drill did not record. |
| `mainGate` | `{sha, status, href}` for the separate main-branch analysis. |
| `cases` | Array of case records with the fields below. |

Each case has a `name` and a requested `decision` of `ready`, `held`, or
`healthy`. A held decision can supply the observed `reason` and `nextAction`.

| Case evidence | Shape |
| --- | --- |
| `before`, `after` | `{focus, trace, status}`. Record the observed focus chain and link its browser trace. A passing candidate uses `after.status: "passed"`. |
| `pointer` | `{before, after}` with the observed results `passed` or `failed`. |
| `verifier` | `passed` when the unchanged verifier passed. |
| `eventCheck` | `{status, href}` with `status: "passed"` and a receipt for a passing check. |
| `tirion` | `{provider, href}` for the repair receipt. |
| `candidate` | `{sha, diff}` for the full candidate SHA and scoped diff. |
| `cloud` | Evidence returned by `verifyCloudGate` in `cloud/check-gate.mjs`. |

The renderer holds a requested Ready decision if required evidence is missing,
the pointer result has regressed, or the Cloud check lacks a passing result
for the exact candidate SHA. Healthy controls require passing browser and
event-check evidence. Links accept HTTPS or simple paths within the run directory
such as `browser/before.zip`. Keep run evidence together so local links work
when the directory is moved.

Run `node --test report/render.test.mjs` to check decisions, link handling, and
the CLI file output.
