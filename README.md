# Tab Shift

A keyboard-only visitor presses Tab to choose a contact method. Focus skips every option and lands on Submit. Tab Shift catches that regression in Chromium and hands a verified draft repair to a maintainer.

Built for [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift). Omega records the failure, hands a bounded repair to Tirion, and resumes at independent verification if its worker stops after the repair checkpoint. The candidate can move to human review after the unchanged keyboard test and the SonarQube Cloud gate pass for its exact commit.

## For judges

[Watch the submission demo](https://apexxx01.github.io/tab-shift/demo.html) · [Try the keyboard failure and fix](https://apexxx01.github.io/tab-shift/#overview) · [Morning handoff](https://apexxx01.github.io/tab-shift/morning-report.html) · [Draft repair #10](https://github.com/apexxx01/tab-shift/pull/10)

| Criterion | Start here |
| --- | --- |
| Tirion and SonarQube | [Build-time Sonar failure and Tirion-assisted fix](runs/2026-12-19-qualifying/build-time-sonar.json). [Current main gate](https://sonarcloud.io/project/overview?id=apexxx01_tab-shift). |
| Omega, durability, and unattended execution | [Qualifying launch and watch logs](runs/README.md) and the [independent worker restart](runs/2026-12-19-qualifying/restart-drill.jsonl). |
| The two tools working together | [Live candidate and both exact-commit checks](https://github.com/apexxx01/tab-shift/pull/10/checks). [Proof of the handoff](https://apexxx01.github.io/tab-shift/#pipeline). |
| Trust in the repair | [Browser data and acceptance tests](https://apexxx01.github.io/tab-shift/#proof). The same keyboard verification went from failure to pass and pointer behavior stayed green. |

The qualifying watch completed 6h 15m with 26 stable observations and zero holds. From a clone, run `node runs/verify.mjs` to check consistency across the committed evidence. To personally interrupt a live repair, use the [judge-controlled restart drill](#interrupt-and-resume-a-live-worker). The [separate watch restart rehearsal](runs/2026-12-21-watch-rehearsal.json) shows the coordinator retaining slot 1 after SIGKILL and running only the two remaining checks.

## Reproduce the baseline

Use Node.js 22.18 or later on macOS or Linux. Use an install whose `npm` is available at `/usr/local/bin`, `/opt/homebrew/bin`, or `/usr/bin` so Chromium can start the fixture server in the restricted browser runner. The historical fixture has a known keyboard regression. The unchanged verifier should record three keyboard failures and three passing pointer controls.

```sh
cd verification
npm ci
npm exec -- playwright install chromium
bash run-case.sh ../fixtures/apg-react baseline
```

In the keyboard test, pressing Tab from the name field skips the radio group and lands on Submit. The result includes a Playwright trace and the verifier file hashes under `verification/receipts/baseline`.

## Run the live crew

Install [Tirion](https://www.tirioncode.com/) and [Ollama](https://ollama.com/), then start Ollama. The recorded run used [Tirion 0.5.0.983](https://github.com/tirioncode/tirion/releases/tag/v0.5.0.983) with local Qwen3:4b. Run from the root of a clean checkout. Set `TIRION_BIN` to an absolute executable path.

```sh
ollama pull qwen3:4b
export TIRION_BIN="$(command -v tirion)"
npm ci --ignore-scripts --prefix crew
npm ci --ignore-scripts --prefix verification
(cd verification && ./node_modules/.bin/playwright install chromium)
export TAB_SHIFT_ARTIFACT_ROOT="$(mktemp -d)"
export TAB_SHIFT_CREW_RUN_DIR="$TAB_SHIFT_ARTIFACT_ROOT/live"
node crew/run.mjs run --live
```

The output directory holds the browser evidence, scoped candidate, and review decision. After publishing the exact candidate as a draft with branch `repair/overnight-<first 12 SHA characters>`, run the gate against its PR number with an authenticated GitHub CLI:

```sh
node crew/run.mjs gate --pr PR_NUMBER
```

The coordinator takes the expected SHA from the verified local receipt, reads the GitHub and SonarQube results, and writes `live-gate.json` and the review decision. A mismatched, unavailable, or unsuccessful check returns a nonzero exit and leaves the candidate held. The gate fetch targets this entry's GitHub repository and SonarQube Cloud project.

### Interrupt and resume a live worker

With the live setup above, use a fresh run directory:

```sh
export TAB_SHIFT_CREW_RUN_DIR="$TAB_SHIFT_ARTIFACT_ROOT/judge-drill"
node crew/run.mjs drill --live --manual-kill
```

Once it prints `Checkpoint saved`, run the printed `kill -KILL` command in a second terminal. The supervisor waits for that exact worker to exit from SIGKILL, then launches a new worker. The new worker starts with verification and does not repeat the probe or the repair. The run writes `drill.json` with the stage counts and `report.json` with the repair and verifier outcomes. A successful live check shows `mode: live`, repair `patched`, and verifier `verified`.

Use `drill --live` for the automated version. The restart drill is separate from the qualifying watch.

See [the overnight watch](shift/README.md) for the 6-hour run, a short live rehearsal, and coordinator crash recovery. The [morning report guide](report/README.md) documents the browser-readable handoff.

## Tools and attribution

Tirion, Future AGI Omega, and SonarQube are the entry's sponsor tools. Tirion was used to author repair, Omega workflow support, and Cloud-check code through local Ollama. Codex also assisted with research, the independent browser verifier, implementation, testing, and integration. The upstream sample and its license are in `fixtures/apg-react`.
