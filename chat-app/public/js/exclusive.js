/* ============================================================
   Flint Chat — one pane, one popover.

   Pages (chat, project, skills, connectors, compare, usage,
   settings, swarm) and popovers (model picker, context,
   parameters, attach menu, mic menu) are each shown by their own
   module by removing the `hidden` class. Rather than trusting
   every caller to hide all the others first, this module enforces
   the invariant in one place: when one becomes visible, the rest
   of its group is hidden. The most recently shown one wins.
   ============================================================ */

const PANES = ['pane-chat', 'pane-project', 'pane-skills', 'pane-connectors', 'pane-compare', 'pane-usage', 'pane-settings', 'pane-swarm'];
const POPOVERS = ['model-popover', 'context-popover', 'params-popover', 'attach-menu', 'mic-menu'];

function enforce(ids) {
  const els = ids.map((id) => document.getElementById(id)).filter(Boolean);
  const visible = new Set(els.filter((e) => !e.classList.contains('hidden')));
  let applying = false;
  const observer = new MutationObserver((records) => {
    if (applying) return;
    // The element that just lost `hidden` is the one the user asked for.
    let shown = null;
    for (const r of records) {
      const e = r.target;
      const isVisible = !e.classList.contains('hidden');
      if (isVisible && !visible.has(e)) shown = e;
      if (isVisible) visible.add(e); else visible.delete(e);
    }
    if (!shown) return;
    applying = true;
    for (const e of els) {
      if (e !== shown && !e.classList.contains('hidden')) {
        e.classList.add('hidden');
        visible.delete(e);
      }
    }
    applying = false;
    // Drop the records our own changes just queued.
    observer.takeRecords();
  });
  els.forEach((e) => observer.observe(e, { attributes: true, attributeFilter: ['class'] }));
}

export function setupExclusiveViews() {
  enforce(PANES);
  enforce(POPOVERS);
}
