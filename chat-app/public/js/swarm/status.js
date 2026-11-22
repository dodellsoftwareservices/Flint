/* ============================================================
   Swarm Mode — status strip tiles, overview headline/why,
   config warnings, and the "Start a shift" command card.
   ============================================================ */
import { state } from '../../state.js';
import { $ } from '../../util.js';
import { api } from '../../api.js';
import { currentRepo } from '../swarm.js';

function pick(obj, keys) {
  if (obj == null) return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

export function rawStatusEl() {
  return $('sw-raw');
}

export function renderStatusStrip() {
  const s = state.swarmStatus || {};
  const daemon = s.daemon_running;
  const daemonEl = $('sw-daemon');
  daemonEl.textContent = daemon === undefined ? '—' : (daemon ? 'Running' : 'Stopped');
  const reasonEl = $('sw-daemon-reason');
  const stopReason = (s.run && s.run.stop_reason) || '';
  if (daemon === false && stopReason) {
    reasonEl.textContent = stopReason;
    reasonEl.classList.remove('hidden');
  } else {
    reasonEl.classList.add('hidden');
    reasonEl.textContent = '';
  }

  const queue = (s.queue && Array.isArray(s.queue)) ? s.queue.length : s.queue;
  const maxQueue = s.max_queue;
  $('sw-queue').textContent = (queue === undefined ? '—' : String(queue)) + (maxQueue ? ' / ' + maxQueue : '');

  const budget = s.budget || {};
  const remaining = budget.remaining;
  $('sw-requests').textContent = remaining === undefined ? '—' : String(remaining);
  const resetEl = $('sw-requests-reset');
  if (budget.resets_local) {
    resetEl.textContent = 'resets ' + budget.resets_local;
    resetEl.classList.remove('hidden');
  } else {
    resetEl.classList.add('hidden');
    resetEl.textContent = '';
  }

  const spend = s.spend || {};
  const spent = spend.used;
  $('sw-spend').textContent = spent === undefined ? '—' : ('$' + Number(spent).toFixed(4) + (spend.cap ? ' / $' + Number(spend.cap).toFixed(2) : ''));

  $('sw-landed').textContent = s.landed === undefined ? '—' : String(s.landed);
  $('sw-parked').textContent = s.parked === undefined ? '—' : String(s.parked);

  const pacing = s.pacing || {};
  const pacingVal = pacing.allowed_now === false ? 'paused' : (pacing.allowed_now === true ? 'ok' : undefined);
  $('sw-pacing').textContent = pacingVal === undefined ? '—' : pacingVal;
}

export function renderOverview() {
  const s = state.swarmStatus || {};
  const ov = s.overview || {};
  $('sw-headline').textContent = ov.headline || '—';
  $('sw-why').textContent = ov.why || '';

  const warnEl = $('sw-warnings');
  const warnings = Array.isArray(s.config_warnings) ? s.config_warnings : [];
  if (warnings.length) {
    warnEl.classList.remove('hidden');
    warnEl.textContent = warnings.join(' · ');
  } else {
    warnEl.classList.add('hidden');
    warnEl.textContent = '';
  }
}

export async function loadShiftCard() {
  const repo = currentRepo();
  if (!repo) return;
  try {
    const data = await api('/api/swarm/grind-cmd?repo=' + encodeURIComponent(repo.repo));
    if (data && data.command) {
      $('sw-grind-cmd').textContent = data.command;
    } else {
      $('sw-grind-cmd').textContent = '';
    }
    const stopEl = $('sw-stop-cmd');
    stopEl.textContent = 'swarm stop --repo ' + repo.repo + ' --drain';
  } catch (e) {
    $('sw-grind-cmd').textContent = '';
    // non-fatal: the card just stays empty
  }
}
