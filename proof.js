"use strict";

const find = id => document.getElementById(id);
const repository = "https://github.com/apexxx01/tab-shift";
const clock = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function element(tag, text, options = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (options.className) node.className = options.className;
  return node;
}

function suiteEvidence(ci) {
  const list = find("suite-list");
  for (const suite of ci.groups) {
    const detail = element("details");
    const summary = element("summary", `${suite.title} · ${suite.tests.length}/${suite.tests.length} passed`);
    const items = element("ol");
    for (const test of suite.tests) items.append(element("li", test));
    const link = element("a", "Open suite source");
    link.href = `${repository}/blob/${ci.pinnedCoordinator}/${suite.source}`;
    detail.append(summary, items, link);
    list.append(detail);
  }
}

function harnessEvidence(data) {
  find("proof-fixture").textContent = data.fixtureRevision;
  find("proof-candidate").textContent = data.candidate;
  find("proof-check").textContent = data.gate.checkHeadSha;
  const list = find("proof-hashes");
  for (const [path, sha] of Object.entries(data.browser.harness)) {
    const row = element("div");
    const code = element("code", sha);
    const value = element("dd");
    value.append(code);
    row.append(element("dt", path), value);
    list.append(row);
  }
  find("proof-hash-list").hidden = false;
  const gap = Date.parse(data.restart.resumedAt) - Date.parse(data.restart.killedAt);
  find("restart-gap").textContent = `${gap} ms between the logged kill and resume.`;
}

const reasonText = {
  "incomplete-window": "The watch did not meet the uninterrupted coverage requirement",
  "schedule-drift": "The check missed its scheduled observation slot",
  "browser-command-failed": "The browser verifier could not complete",
  "cloud-receipt-unavailable": "The SonarQube receipt could not be obtained",
};

function describe(test) {
  const focus = test.focus ? `, focus: ${test.focus.activeText}, tabIndex [${test.focus.radioTabIndices.join(", ")}]` : "";
  return `${test.status} (${test.durationMs} ms${focus})`;
}

function score(tests) {
  return `${tests.filter(test => test.status === "passed").length}/${tests.length} passed`;
}

function measuredResults(record) {
  const table = element("table", undefined, { className: "audit-scores" });
  const head = table.createTHead().insertRow();
  for (const label of ["Locked test", "Pinned baseline", "Candidate"]) {
    const cell = element("th", label);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  const details = element("details", undefined, { className: "audit-tests" });
  details.append(element("summary", "Open all 12 executions and report hashes"));
  for (const [key, label] of [["keyboard", "Keyboard journey"], ["pointer", "Pointer control"]]) {
    const row = body.insertRow();
    const heading = element("th", label);
    heading.scope = "row";
    row.append(heading, element("td", score(record.baseline[key])), element("td", score(record.candidate[key])));
    for (const [variant, title] of [["baseline", "Pinned baseline"], ["candidate", "Candidate"]]) {
      const output = record[variant][key].map((test, index) => `#${index + 1} ${describe(test)}`).join(" · ");
      details.append(element("p", `${title} ${label.toLowerCase()}: ${output}`));
    }
  }
  details.append(
    element("p", `Baseline report SHA-256: ${record.baselineReportSha256}`),
    element("p", `Candidate report SHA-256: ${record.candidateReportSha256}`)
  );
  return [table, details];
}

function summarizeExecutions(slots) {
  const totals = slots.reduce((counts, slot) => {
    counts.baseline += slot.baseline.keyboard.filter(test => test.status === "failed").length;
    counts.candidate += slot.candidate.keyboard.filter(test => test.status === "passed").length;
    counts.pointer += [...slot.baseline.pointer, ...slot.candidate.pointer].filter(test => test.status === "passed").length;
    return counts;
  }, { baseline: 0, candidate: 0, pointer: 0 });
  find("baseline-total").textContent = totals.baseline;
  find("candidate-total").textContent = totals.candidate;
  find("pointer-total").textContent = totals.pointer;
  const section = find("execution-splits");
  section.style.setProperty("--breakdown", Object.values(totals).map(value => `${value}fr`).join(" "));
  section.hidden = false;
}

function runComparison(data) {
  const rows = find("audit-rows");
  const results = find("audit-results");
  let selected;
  function select(button, record, row) {
    if (selected) selected.setAttribute("aria-pressed", "false");
    selected = button;
    button.setAttribute("aria-pressed", "true");

    const number = record.index + 1;
    find("audit-slot-meta").textContent = `${row.label} / ${clock.format(new Date(record.startedAt))} IST`;
    const title = find("audit-slot-title");
    const copy = find("audit-slot-copy");
    if (row.qualified) {
      title.textContent = `Observation ${number} · Stable`;
      copy.textContent = `Observation took ${(record.durationMs / 1000).toFixed(1)} s. SonarQube remained ${record.gate} on the exact candidate.`;
      results.replaceChildren(...measuredResults(record));
      results.hidden = false;
    } else {
      const held = record.reasons.length > 0;
      title.textContent = `Observation ${number} · ${held ? "Held" : "Stable"}`;
      copy.textContent = held ? record.reasons.map(reason => reasonText[reason] || reason).join(". ") + "." :
        "This observation passed. The attempt was later held when the proof window was interrupted.";
      results.replaceChildren();
      results.hidden = true;
    }
  }

  const runs = [
    { label: "Attempt 1 · Held", run: data.first, qualified: false },
    { label: "Attempt 2 · Qualified", run: data.qualifying, qualified: true },
  ];
  for (const row of runs) {
    const wrapper = element("div", undefined, { className: "audit-row" });
    const heading = element("div", undefined, { className: "audit-row-heading" });
    heading.append(
      element("strong", row.label),
      element("span", `${row.run.counts.stable} stable / ${row.run.counts.held} held`)
    );
    const track = element("div", undefined, { className: "audit-track" });
    track.setAttribute("role", "group");
    track.setAttribute("aria-label", row.label);
    const initial = row.qualified ? row.run.slots.length - 1 : row.run.slots.findIndex(record => record.reasons.length > 0);
    const buttons = row.run.slots.map((record, index) => {
      const number = String(record.index + 1).padStart(2, "0");
      const held = (record.reasons || []).length > 0;
      const button = element("button", number, { className: held ? "held" : "" });
      button.type = "button";
      button.tabIndex = index === initial ? 0 : -1;
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", `${row.label}, observation ${number}: ${held ? "held" : "stable"}`);
      track.append(button);
      return button;
    });
    function go(index, focus) {
      buttons.forEach((button, target) => button.tabIndex = target === index ? 0 : -1);
      select(buttons[index], row.run.slots[index], row);
      if (focus) buttons[index].focus();
    }
    buttons.forEach((button, index) => {
      button.addEventListener("click", () => go(index, false));
      button.addEventListener("keydown", event => {
        const destination = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (destination === undefined) return;
        event.preventDefault();
        go(Math.min(Math.max(0, destination), buttons.length - 1), true);
      });
    });
    wrapper.append(heading, track);
    rows.append(wrapper);
    if (row.qualified) go(initial, false);
  }
  find("run-comparison").hidden = false;
  find("audit-fallback").hidden = true;
}

fetch("./evidence/run-proof.json")
  .then(response => {
    if (!response.ok) throw new Error(`Proof record HTTP ${response.status}`);
    return response.json();
  })
  .then(data => {
    summarizeExecutions(data.qualifying.slots);
    runComparison(data);
    suiteEvidence(data.ci);
    harnessEvidence(data);
  })
  .catch(() => {
    find("audit-fallback").textContent = "The interactive comparison could not load. The exported record contains all of the checks.";
  });
