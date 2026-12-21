"use strict";

const $ = selector => document.querySelector(selector);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const ist = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const time = iso => `${ist.format(new Date(iso))} IST`;

function updateNavigation() {
  const target = document.getElementById(location.hash.slice(1));
  document.querySelectorAll("nav a").forEach(link => {
    const section = document.getElementById(link.hash.slice(1));
    if (target && section?.contains(target)) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}
window.addEventListener("hashchange", updateNavigation);
updateNavigation();

function focusDemo() {
  const demo = $("#first-tab");
  const key = $("#tab-key");
  const modes = [...demo.querySelectorAll("[data-version]")];
  const destination = $("#focus-destination");
  const explanation = $("#focus-explanation");
  let timer;
  let frame;

  const outcomes = {
    before: ["Submit", "Before the fix, Tab skipped the contact-method group."],
    after: ["Email", "After the fix, Tab reached the first radio option."],
  };

  function settle() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    const [target, result] = outcomes[demo.dataset.mode];
    demo.dataset.phase = "settled";
    destination.textContent = target;
    explanation.textContent = result;
  }

  function replay(mode) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    demo.dataset.mode = mode;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.version === mode));
    if (reducedMotion.matches) {
      settle();
      return;
    }
    demo.dataset.phase = "ready";
    destination.textContent = "Name";
    explanation.textContent = "Following the first Tab from Name.";
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        demo.dataset.phase = "tracing";
        timer = setTimeout(settle, 590);
      });
    });
  }

  for (const button of modes) button.addEventListener("click", () => replay(button.dataset.version));
  key.addEventListener("click", () => replay(demo.dataset.mode));
  reducedMotion.addEventListener("change", settle);
  $(".scope-modes").hidden = $("#key-hint").hidden = key.hidden = false;
}
focusDemo();

function playback(control, count, seek, opts) {
  let timer = null;
  let cursor = -1;

  function clear() {
    clearInterval(timer);
    timer = null;
  }

  function reset() {
    clear();
    cursor = -1;
    control.textContent = opts.label;
  }

  control.addEventListener("click", () => {
    if (timer !== null) {
      clear();
      control.textContent = "Resume replay";
      return;
    }
    if (cursor < 0) {
      cursor = 0;
      seek(cursor);
    }
    control.textContent = "Pause replay";
    timer = setInterval(() => {
      cursor += 1;
      seek(cursor);
      if (cursor === count - 1) reset();
    }, opts.cadence);
  });

  return reset;
}

const stages = [
  ["Save the failure", "Omega coordinates the browser probe and persists the evidence before the repair worker runs.", "#restart", "Open the restart drill"],
  ["Write a scoped patch", "Tirion used Qwen3:4b through local Ollama to add the missing Tab entry in the radio group.", "./repair/candidate.diff", "Read the candidate patch"],
  ["Rerun the unchanged verifier", "The same browser test verified keyboard focus, selection, and form submission. The pointer controls passed on both revisions.", "#verification", "Compare the browser tests"],
  ["Match the commit", "SonarQube Cloud passed for the exact GitHub candidate e41e59f. The coordinator checks both the SHA and the result.", "https://github.com/apexxx01/tab-shift/runs/155630342366", "See the exact-commit check"],
  ["Hand off to a maintainer", "The watch completed with one repair ready for review. The diff and check history are attached to draft PR #10.", "https://github.com/apexxx01/tab-shift/pull/10", "Open draft PR #10"],
];
const flow = $("#flow");
const nodes = [...flow.querySelectorAll("button")];
const flowPlay = $("#flow-play");

function selectStage(index) {
  const [title, text, href, link] = stages[index];
  flow.dataset.step = index;
  flow.style.setProperty("--progress", `${index * 25}%`);
  nodes.forEach((node, step) => node.setAttribute("aria-pressed", String(step === index)));
  $("#flow-title").textContent = title;
  $("#flow-copy").textContent = text;
  $("#flow-link").href = href;
  $("#flow-link").textContent = link;
}

const stopFlow = playback(flowPlay, stages.length, selectStage, { label: "Replay handoff", cadence: 1550 });
nodes.forEach((node, index) => node.addEventListener("click", () => {
  stopFlow();
  selectStage(index);
}));
flowPlay.hidden = false;

function keyboardLab() {
  const form = $("#keyboard-lab");
  const modes = $("#lab-modes");
  const name = $("#person-name");
  const result = $("#lab-result");
  const choices = [...form.querySelectorAll('[name="method"]')];
  let current = "before";

  function updateTabEntry() {
    const selected = choices.find(choice => choice.checked);
    choices.forEach((choice, index) => {
      choice.tabIndex = choice === selected || (!selected && current === "after" && index === 0) ? 0 : -1;
    });
  }

  modes.addEventListener("change", event => {
    current = event.target.value;
    for (const choice of choices) choice.checked = false;
    updateTabEntry();
    result.textContent = `${current === "before" ? "Baseline" : "Candidate"} loaded. Focus Name and press Tab.`;
  });

  $(".methods").addEventListener("change", updateTabEntry);
  $("#lab-focus").addEventListener("click", () => name.focus());
  form.addEventListener("focusin", event => {
    if (event.target === name) result.textContent = "Focus: Name. Press Tab to see where it lands.";
    if (choices.includes(event.target)) result.textContent = `Focus: ${event.target.value}. Use the arrow keys to change options.`;
    if (event.target.id === "lab-submit") result.textContent = choices.some(choice => choice.checked)
      ? "Focus: Submit. A contact method is selected."
      : "Focus: Submit. No contact method is selected.";
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const selected = choices.find(choice => choice.checked);
    result.textContent = selected ? `Sample submitted with ${selected.value}.` : "Pick a contact method to submit the sample.";
  });
  form.hidden = modes.hidden = $("#lab-output").hidden = false;
}
keyboardLab();

async function readEvents(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Receipt HTTP ${response.status}`);
  return (await response.text()).trim().split("\n").map(line => JSON.parse(line));
}

const durationOf = event => (event.finishedElapsedMs - event.startedElapsedMs) / 1000;

async function watch() {
  const events = await readEvents("./watch/events.jsonl");
  const observations = events.filter(event => event.kind === "observation-finished");
  if (observations.length < 2) throw new Error("Missing observations");
  const ceiling = Math.ceil(Math.max(...observations.map(durationOf)) / 5) * 5;
  const bars = $("#bars");
  const slider = $("#watch-position");
  const control = $("#watch-play");
  const marks = observations.map(event => {
    const bar = document.createElement("div");
    bar.className = event.reasons.length ? "bar is-held" : "bar";
    bar.style.setProperty("--ratio", durationOf(event) / ceiling);
    bars.append(bar);
    return bar;
  });

  function select(index) {
    const event = observations[index];
    const minute = Math.floor(event.startedElapsedMs / 60000);
    const completed = observations.slice(0, index + 1).filter(item => item.reasons.length === 0).length;
    marks.forEach((bar, step) => {
      bar.classList.toggle("is-current", index === step);
      bar.classList.toggle("is-future", step > index);
    });
    slider.value = index + 1;
    slider.setAttribute("aria-valuetext", `Observation ${index + 1} of ${observations.length}, ${time(event.startedAtUtc)}`);
    $("#watch-total").textContent = `${completed} / ${observations.length}`;
    $("#watch-time").textContent = time(event.startedAtUtc);
    $("#watch-elapsed").textContent = `${Math.floor(minute / 60)}h ${String(minute % 60).padStart(2, "0")}m`;
    $("#watch-duration").textContent = `${durationOf(event).toFixed(1)} s`;
    $("#watch-browser").textContent = event.browser?.candidateReportSha256 ? "Receipt recorded" : "Unavailable";
    $("#watch-gate").textContent = event.gate?.qualityGateStatus === "OK" ? "Passed" : event.gate?.qualityGateStatus || "Unavailable";
    $("#watch-disposition").textContent = event.reasons.length ? event.reasons.join(", ") : "Stable";
    $("#watch-state").textContent = `Observation ${index + 1} of ${observations.length} · Replay of recorded data`;
  }

  const stop = playback(control, observations.length, select, { label: "Play recorded run", cadence: 340 });
  slider.max = observations.length;
  slider.addEventListener("input", () => {
    stop();
    select(Number(slider.value) - 1);
  });
  $("#plot-top").textContent = `${ceiling} s`;
  select(observations.length - 1);
  $("#watch-load").hidden = true;
  $("#watch-app").hidden = false;
}

async function drill() {
  const events = await readEvents("./drill/events.jsonl");
  const beats = [
    [events.find(event => event.kind === "checkpoint.saved" && event.next?.includes("verifier")), "Checkpoint", "Repair saved to disk", "The browser probe and repair were already complete. The next task was verification."],
    [events.find(event => event.kind === "worker.killed"), "SIGKILL", "Worker stopped", "The original worker was terminated after the checkpoint."],
    [events.find(event => event.kind === "worker.resumed"), "Resume", "New worker resumed", "Omega loaded the checkpoint and dispatched the verifier."],
    [events.find(event => event.kind === "stage.finished" && event.stage === "verifier"), "Verify", "Candidate verified", "The resumed worker verified the candidate using the saved run."],
    [events.find(event => event.kind === "stage.finished" && event.stage === "local-review"), "Review", "Review finished", "The reviewer ran once. The earlier browser probe was preserved."],
  ];
  if (beats.some(([event]) => !event)) throw new Error("Incomplete restart log");

  const control = $("#drill-play");
  const points = $("#drill-points");
  const buttons = beats.map(([, label], index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const number = document.createElement("span");
    number.textContent = String(index + 1).padStart(2, "0");
    button.type = "button";
    button.append(number, label);
    item.append(button);
    points.append(item);
    return button;
  });

  function select(index) {
    const [event, , title, text] = beats[index];
    buttons.forEach((button, step) => button.setAttribute("aria-pressed", String(step === index)));
    $("#drill-time").textContent = time(event.at);
    $("#drill-title").textContent = title;
    $("#drill-copy").textContent = text;
  }

  const stop = playback(control, beats.length, select, { label: "Replay restart", cadence: 1500 });
  buttons.forEach((button, index) => button.addEventListener("click", () => {
    stop();
    select(index);
  }));
  select(beats.length - 1);
  $("#drill-load").hidden = true;
  $("#drill-app").hidden = false;
}

watch().catch(() => {
  $("#watch-load").textContent = "The replay could not load. The raw watch log above contains each observation.";
});
drill().catch(() => {
  $("#drill-load").textContent = "The replay could not load. The restart log above contains the checkpoint, kill, and resume.";
});
