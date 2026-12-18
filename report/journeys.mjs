export function renderJourneys(item, escape, link) {
  const before = item.before || {};
  const after = item.after || {};

  const beforeFocus = before.focus ? escape(before.focus) : 'No observation';
  const afterFocus = after.focus ? escape(after.focus) : 'No observation';

  const beforeTraceLink = link('Before browser trace', before.trace);
  const afterTraceLink = link('After browser trace', after.trace);

  function pointerStatus(status) {
    if (status === 'passed') return 'Passed';
    if (status === 'failed') return 'Failed';
    return 'Unrecorded';
  }

  return `
    <section class="journeys">
      <h4>Keyboard focus</h4>
      <div class="focus-pair">
        <div>
          <h5>Before</h5>
          <p>${beforeFocus}</p>
          ${beforeTraceLink}
        </div>
        <div>
          <h5>After</h5>
          <p>${afterFocus}</p>
          ${afterTraceLink}
        </div>
      </div>
      <p class="pointer"><strong>Pointer control</strong> · Before ${pointerStatus(item.pointer?.before)} · After ${pointerStatus(item.pointer?.after)}</p>
    </section>
  `;
}
