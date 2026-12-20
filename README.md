# Tab Shift

A keyboard user should be able to choose a contact method and submit a form. Tab Shift is an overnight repair crew for regressions that break that journey.

Built for [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift). Omega keeps the browser evidence through a restart, then hands a bounded repair to Tirion. The candidate can move to human review after the unchanged keyboard test and the SonarQube Cloud gate pass for its exact commit.

## Live qualifying run

Tab Shift completed a 6-hour-15-minute unattended watch on December 19, 2026. All 26 checks passed with zero holds. The unchanged Playwright keyboard test and SonarQube Cloud passed on the exact commit in the draft repair PR.

[Morning report and run receipts](https://apexxx01.github.io/tab-shift/) · [Live Tirion repair PR #10](https://github.com/apexxx01/tab-shift/pull/10) · [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=apexxx01_tab-shift)

## Reproduce the baseline

Use Node.js 22.18 or later. The historical fixture has a known keyboard regression. The unchanged verifier should record three keyboard failures and three passing pointer controls.

```sh
cd verification
npm ci
npm exec -- playwright install chromium
bash run-case.sh ../fixtures/apg-react baseline
```

In the keyboard test, pressing Tab from the name field skips the radio group and lands on Submit. The result includes a Playwright trace and the verifier file hashes under `verification/receipts/baseline`.

## Run the live crew

Install [Tirion](https://www.tirioncode.com/) and [Ollama](https://ollama.com/). Use `TIRION_BIN` if Tirion is outside your PATH. Local model responses use Qwen3:4b. Run from the root of a clean checkout.

```sh
ollama pull qwen3:4b
npm ci --ignore-scripts --prefix crew
npm ci --ignore-scripts --prefix verification
(cd verification && ./node_modules/.bin/playwright install chromium)
export TAB_SHIFT_ARTIFACT_ROOT="$(mktemp -d)"
export TAB_SHIFT_CREW_RUN_DIR="$TAB_SHIFT_ARTIFACT_ROOT/live"
node crew/run.mjs run --live
```

The output directory holds the browser evidence, scoped candidate, and review decision. A verified candidate is held pending its exact GitHub commit and SonarQube result. To bind that result after opening the draft PR, use `node cloud/check-gate.mjs <pr> <sha>` and save its JSON as a receipt. Save the gate receipt inside `TAB_SHIFT_ARTIFACT_ROOT`, set `TAB_SHIFT_CREW_GATE_FILE` to its path, and run `node crew/run.mjs gate`.

Set `TAB_SHIFT_CREW_RUN_DIR` to a fresh child of the artifact root and use `node crew/run.mjs drill --live` to kill the repair worker at the saved checkpoint and resume verification. This is a separate restart drill. Omitting `--live` selects a labeled scripted exercise with no live repair credit.

See [the overnight watch](shift/README.md) for the 6-hour qualifying run and [the morning report guide](report/README.md) for the browser-readable handoff.

## Tools and attribution

Tirion, Future AGI Omega, and SonarQube are the entry's sponsor tools. Tirion was used to author repair, Omega workflow support, and Cloud-check code through local Ollama. Codex also assisted with research, the independent browser verifier, implementation, testing, and integration. The upstream sample and its license are in `fixtures/apg-react`.
