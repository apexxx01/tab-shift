"use strict";

const stages = [
  ["Omega · Observe", "Omega coordinates the crew, saves browser evidence, and checkpoints progress to disk.", "#restart", "See the restart drill →"],
  ["Tirion · Repair", "Tirion used Qwen3:4b through local Ollama to propose a scoped patch for the radio-group tab entry.", "./repair/candidate.diff", "Inspect the patch ↗"],
  ["Playwright · Verify", "The independent verifier ran the same keyboard journey on both revisions. Pointer controls also passed on both.", "#verification", "Compare the two runs →"],
  ["SonarQube · Gate", "The quality gate passed for the same candidate SHA GitHub checked. The crew holds review when evidence is missing or a gate fails.", "https://github.com/apexxx01/tab-shift/runs/155630342366", "Open the exact-commit check ↗"],
  ["Maintainer · Review", "The overnight run finished with one draft ready for review. A maintainer can inspect the patch and decide whether to merge.", "https://github.com/apexxx01/tab-shift/pull/10", "Open draft PR #10 ↗"],
];

const stageButtons = document.querySelectorAll(".stage");
const replay = document.querySelector("#replay");
const readout = document.querySelector(".stage-detail");
let replayTimer;

function selectStage(index) {
  const [title, copy, url, label] = stages[index];
  stageButtons.forEach((button, step) => button.setAttribute("aria-pressed", String(step === index)));
  document.querySelector("#stage-title").textContent = title;
  document.querySelector("#stage-copy").textContent = copy;
  const link = document.querySelector("#stage-link");
  link.href = url;
  link.textContent = label;
  readout.classList.remove("flash");
  requestAnimationFrame(() => requestAnimationFrame(() => readout.classList.add("flash")));
}

function stopReplay() {
  window.clearInterval(replayTimer);
  replayTimer = undefined;
  replay.textContent = "▷ Replay handoff";
}

for (const button of stageButtons) {
  button.addEventListener("click", () => {
    stopReplay();
    selectStage(Number(button.dataset.step));
  });
}

replay.hidden = false;
replay.addEventListener("click", () => {
  if (replayTimer !== undefined) {
    stopReplay();
    return;
  }
  let step = 0;
  selectStage(step);
  replay.textContent = "■ Stop replay";
  replayTimer = window.setInterval(() => {
    step += 1;
    selectStage(step);
    if (step === stages.length - 1) stopReplay();
  }, 1400);
});

const navigation = document.querySelectorAll("nav a");
function updateNavigation() {
  for (const link of navigation) {
    const active = link.hash === (window.location.hash || "#overview");
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", updateNavigation);
updateNavigation();

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const grid = document.querySelector("#slots");
const status = document.querySelector("#watch-status");
const prior = document.querySelector("#prior");
const next = document.querySelector("#next");
const duration = event => (event.finishedElapsedMs - event.startedElapsedMs) / 1000;

function showObservation(observation, button, total) {
  for (const slot of grid.children) slot.setAttribute("aria-pressed", String(slot === button));
  document.querySelector("#slot-index").textContent = `${observation.index + 1} of ${total}`;
  document.querySelector("#slot-time").textContent = `${timeFormat.format(new Date(observation.startedAtUtc))} IST`;
  document.querySelector("#slot-browser").textContent = observation.browser?.reason || (observation.browser?.candidateReportSha256 ? "Receipt recorded" : "Receipt unavailable");
  document.querySelector("#slot-duration").textContent = `${duration(observation).toFixed(1)} s`;
  prior.disabled = observation.index === 0;
  next.disabled = observation.index === total - 1;
  document.querySelector("#slot-gate").textContent = observation.gate?.qualityGateStatus === "OK" ? "Passed" : (observation.gate?.qualityGateStatus || "Unavailable");
  status.hidden = observation.reasons.length === 0;
  status.textContent = observation.reasons.join(" · ");
  document.querySelector("#watch-detail").hidden = false;
}

async function loadWatch() {
  const response = await fetch("./watch/events.jsonl");
  if (!response.ok) throw new Error(`Watch log HTTP ${response.status}`);
  const observations = (await response.text()).trim().split("\n").map(line => JSON.parse(line))
    .filter(event => event.kind === "observation-finished");
  if (!observations.length) throw new Error("No observations found");

  const durations = observations.map(duration);
  const longest = Math.max(...durations);
  const limit = Math.ceil(longest / 10) * 10;
  document.querySelector("#chart-range").textContent = `${Math.min(...durations).toFixed(1)}–${longest.toFixed(1)} s observed`;
  const scale = document.querySelector("#chart-scale");
  for (const seconds of [limit, limit / 2, 0]) {
    const label = document.createElement("span");
    label.textContent = `${seconds}s`;
    scale.append(label);
  }

  let selected = observations.length - 1;
  function select(index) {
    selected = index;
    showObservation(observations[index], grid.children[index], observations.length);
  }

  for (const [index, observation] of observations.entries()) {
    const number = String(observation.index + 1).padStart(2, "0");
    const held = observation.reasons.length > 0;
    const button = document.createElement("button");
    button.type = "button";
    button.className = held ? "slot held" : "slot";
    const label = document.createElement("span");
    label.textContent = number;
    label.setAttribute("aria-hidden", "true");
    button.append(label);
    button.style.setProperty("--bar", `${duration(observation) / limit}`);
    button.title = `Check ${number} · ${duration(observation).toFixed(1)} s`;
    button.setAttribute("aria-label", `Observation ${number}, ${held ? "held" : "stable"}`);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => select(index));
    grid.append(button);
  }
  prior.addEventListener("click", () => select(selected - 1));
  next.addEventListener("click", () => select(selected + 1));
  document.querySelector("#chart").hidden = false;
  select(selected);
}

loadWatch().catch(() => {
  status.textContent = "The observation list could not load. Open the raw log to see the recorded checks.";
});
