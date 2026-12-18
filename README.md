# Tab Shift

A keyboard user should be able to choose a contact method and submit a form. Tab Shift is an overnight repair crew for regressions that break that journey.

This repository is being built for [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift). The first milestone is a reproducible keyboard regression from an MIT-licensed upstream project. The live workflow and its evidence will be added as they are verified.

## Reproduce the baseline

Use Node.js 22.18 or later. The historical fixture has a known keyboard regression. The unchanged verifier should record three keyboard failures and three passing pointer controls.

```sh
cd verification
npm ci
npm exec -- playwright install chromium
bash run-case.sh ../fixtures/apg-react baseline
```

In the keyboard test, pressing Tab from the name field skips the radio group and lands on Submit. The result includes a Playwright trace and the verifier file hashes under `verification/receipts/baseline`.

## Tools and attribution

Tirion, Future AGI Omega, and SonarQube are the entry's sponsor tools. Codex assisted with research and the independent browser verifier. The upstream sample and its license are in `fixtures/apg-react`.
