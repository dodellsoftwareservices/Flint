/* ============================================================
   Swarm Mode — "Describe a change" interview flow.
   POST /api/swarm/interview → editable work order →
   POST /api/swarm/interview-queue.
   ============================================================ */
import { $, toast, el } from '../../util.js';
import { api, jsonOpts } from '../../api.js';

let currentDraft = null; // { repo, tasks } ready for interview-queue

export async function runInterview(repo, wish, answers) {
  const body = { repo, request: wish };
  if (answers && answers.length) body.answers = answers;
  return api('/api/swarm/interview', jsonOpts('POST', body));
}

export function renderInterview(data, repoPath) {
  const host = $('sw-draft');
  host.textContent = '';
  host.classList.remove('hidden');
  $('sw-interview-error').classList.add('hidden');
  currentDraft = { repo: repoPath, tasks: [] };

  // summary
  if (data.summary) {
    const sum = document.createElement('div');
    sum.className = 'sw-draft-summary';
    sum.textContent = 'I understood: ' + data.summary;
    host.appendChild(sum);
  }

  // clarifying questions with inputs
  const questions = Array.isArray(data.questions) ? data.questions : [];
  if (questions.length) {
    const qbox = document.createElement('div');
    qbox.className = 'sw-draft-questions';
    const h = document.createElement('h4');
    h.textContent = 'A few questions before this can be queued';
    qbox.appendChild(h);
    const inputs = [];
    questions.forEach((q, i) => {
      const row = document.createElement('div');
      row.className = 'sw-question-row';
      const label = document.createElement('label');
      label.textContent = String(q.ask || ('Question ' + (i + 1)));
      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = 'Your answer';
      input.autocomplete = 'off';
      if (Array.isArray(q.options) && q.options.length) input.placeholder = q.options.join(' / ');
      inputs.push(input);
      row.appendChild(label);
      row.appendChild(input);
      qbox.appendChild(row);
    });
    const askBtn = document.createElement('button');
    askBtn.type = 'button';
    askBtn.className = 'small-btn';
    askBtn.textContent = 'Answer and re-draft';
    askBtn.addEventListener('click', async () => {
      const answers = questions.map((q, i) => [q.ask, inputs[i].value.trim()]);
      askBtn.disabled = true;
      try {
        const d = await runInterview(repoPath, currentWish(), answers);
        renderInterview(d, repoPath);
      } catch (e) {
        showErr(e, 'Draft failed');
      } finally {
        askBtn.disabled = false;
      }
    });
    qbox.appendChild(askBtn);
    host.appendChild(qbox);
  }

  // work-order tasks (editable)
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  if (!tasks.length && !questions.length) {
    host.appendChild(el('div', { class: 'dim', text: 'The swarm could not draft a work order from that. Try being more specific about the outcome.' }));
    return;
  }
  const taskBox = document.createElement('div');
  taskBox.className = 'sw-draft-tasks';
  const many = tasks.length > 1;
  tasks.forEach((t, i) => taskBox.appendChild(renderDraftTask(t, i, many)));

  const notes = Array.isArray(data.notes) ? data.notes : [];
  if (notes.length) {
    const n = document.createElement('div');
    n.className = 'sw-draft-notes';
    n.textContent = notes.map((x) => '• ' + x).join('\n');
    taskBox.appendChild(n);
  }
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  if (warnings.length) {
    const w = document.createElement('div');
    w.className = 'sw-draft-warnings';
    w.textContent = warnings.map((x) => '• ' + x).join('\n');
    taskBox.appendChild(w);
  }
  host.appendChild(taskBox);

  const queueBtn = document.createElement('button');
  queueBtn.type = 'button';
  queueBtn.className = 'primary-btn';
  queueBtn.textContent = 'Queue these tasks';
  queueBtn.addEventListener('click', async () => {
    queueBtn.disabled = true;
    try {
      const ok = await queueDraft(repoPath);
      if (!ok) queueBtn.disabled = false;
    } catch (e) {
      showErr(e, 'Queue failed');
      queueBtn.disabled = false;
    }
  });
  host.appendChild(queueBtn);
}

function renderDraftTask(t, i, many) {
  const card = document.createElement('div');
  card.className = 'sw-item sw-draft-task';
  const prefix = many ? 'Step ' + (i + 1) + ' · ' : '';

  const titleLabel = document.createElement('label');
  titleLabel.textContent = prefix + 'Title';
  const titleInput = document.createElement('input');
  titleInput.type = 'text';
  titleInput.value = String(t.title || '');
  titleInput.autocomplete = 'off';
  card.appendChild(titleLabel);
  card.appendChild(titleInput);

  const detailLabel = document.createElement('label');
  detailLabel.textContent = 'Detail';
  const detailInput = document.createElement('textarea');
  detailInput.rows = 3;
  detailInput.value = String(t.detail || '');
  card.appendChild(detailLabel);
  card.appendChild(detailInput);

  const accLabel = document.createElement('label');
  accLabel.textContent = 'Acceptance criteria (one per line)';
  const accText = document.createElement('textarea');
  accText.rows = 2;
  accText.value = Array.isArray(t.acceptance) ? t.acceptance.join('\n') : String(t.acceptance || '');
  card.appendChild(accLabel);
  card.appendChild(accText);

  const kindRow = document.createElement('div');
  kindRow.className = 'nt-row nt-inline';
  const kindLabel = document.createElement('label');
  kindLabel.textContent = 'Kind';
  const kindSel = document.createElement('select');
  ['feature', 'bugfix', 'test', 'refactor'].forEach((k) => {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = k;
    if (k === (t.kind || 'feature')) o.selected = true;
    kindSel.appendChild(o);
  });
  kindRow.appendChild(kindLabel);
  kindRow.appendChild(kindSel);
  card.appendChild(kindRow);

  const pathsLabel = document.createElement('label');
  pathsLabel.textContent = 'Allowed paths (one per line)';
  const pathsText = document.createElement('textarea');
  pathsText.rows = 2;
  pathsText.value = Array.isArray(t.allowed_paths) ? t.allowed_paths.join('\n') : String(t.allowed_paths || '');
  card.appendChild(pathsLabel);
  card.appendChild(pathsText);

  card._inputs = { title: titleInput, detail: detailInput, acceptance: accText, kind: kindSel, allowed_paths: pathsText };
  return card;
}

function collectDraft() {
  const host = $('sw-draft');
  if (!host) return null;
  const cards = host.querySelectorAll('.sw-draft-task');
  const tasks = [];
  cards.forEach((card) => {
    const inp = card._inputs;
    const title = inp.title.value.trim();
    if (!title) return;
    const task = { title };
    if (inp.detail.value.trim()) task.detail = inp.detail.value.trim();
    const acceptance = inp.acceptance.value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (acceptance.length) task.acceptance = acceptance;
    task.kind = inp.kind.value || 'feature';
    const paths = inp.allowed_paths.value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (paths.length) task.allowed_paths = paths;
    tasks.push(task);
  });
  return { tasks };
}

function currentWish() {
  const w = $('sw-wish');
  return w ? w.value.trim() : '';
}

function showErr(e, prefix) {
  const err = $('sw-interview-error');
  err.classList.remove('hidden');
  err.textContent = prefix + ': ' + (e && e.message ? e.message : String(e));
  if (e && (e.stdout || e.stderr)) {
    const details = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = 'Bridge output';
    details.appendChild(sum);
    const pre = document.createElement('pre');
    pre.textContent = 'stdout:\n' + (e.stdout || '') + '\nstderr:\n' + (e.stderr || '');
    details.appendChild(pre);
    err.appendChild(details);
  }
}

export async function queueDraft(repoPath) {
  const draft = collectDraft();
  if (!draft || !draft.tasks.length) { toast('No tasks in the draft', true); return false; }
  const repo = repoPath || (currentDraft && currentDraft.repo);
  if (!repo) { toast('No repo selected', true); return false; }
  const out = await api('/api/swarm/interview-queue', jsonOpts('POST', { repo, tasks: draft.tasks }));
  toast('Queued ' + (out.queued != null ? out.queued : draft.tasks.length) + ' task(s)');
  currentDraft = null;
  const host = $('sw-draft');
  if (host) host.classList.add('hidden');
  const wish = $('sw-wish');
  if (wish) wish.value = '';
  return true;
}
