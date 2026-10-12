# SkyRing: model guidance and run findings

Written 2026-10-11 from the first SkyRing run (daemon pid 64328, started 15:42, harness 53c7846).
Everything here was checked against logs, attempt records or code. Line numbers are as of 53c7846.

## What the models are taught, and where

Implementers see the repository's playbook (`swarm/state/SkyRing-24c77a/learn.json`, rendered by
`learn.format_playbook`). Up to three **pinned** lessons always appear first. The remaining slots, up
to six in total, go to the best-ranked earned lessons. Lessons shown in an attempt share that
attempt's reward, so their value is measured. Reviewers and judges never see the playbook.

Playbook as of 16:50 (revision 2; revision 1 was installed at about 16:30). Backups:
`learn.json.before-20261011-guidance`, `GOAL.md.before-20261011-guidance` in the state directory.

| id | pinned | axis | text (abridged) | evidence |
|---|---|---|---|---|
| Lcfabe00a | ★ | speed, cost | Don't re-read files shown in full; for "definitions only" files read just the needed ranges (`read_file` offset/limit, `read_files`). Write the target file by round 3 (no edit by round 8 stops the turn); batch fixes into one `write_file` | 7 ir-validator attempts read files the prompt already held and died with no edits. Rev 1 said "never re-read", which is wrong for outline-only files: hit-arbitration (1105-line `player.rs` given as definitions only) spent 5 of 8 rounds on `search`. The evidence task spent 5 rounds on single `edit_file` calls and ran out of rounds |
| Lfc9fb101 | ★ | speed, cost | Narrow SkyRing test commands; ignore `tests.test_table_games`; the supervisor runs verify.py | `prompts.py:118` example module doesn't exist here; cargo is not on PATH. Both commands verified; `core/Cargo.lock` stays clean |
| L15a58b3b | ★ | accuracy | Test every rule in the task detail, not only the acceptance list; compute expected values (`hashlib`) from the bytes the test wrote | The accepted IR validator accepts `source: "owner"` with a null fingerprint (`tools/combat_ir.py:47`), which the spec forbids. The evidence test hard-coded the SHA-256 of `"Hello, World!"` and failed gate 1 |
| L7be56758 |   | accuracy | ABI changes are append-only, mirrored in `er_combat.h` | Unpinned in rev 2: both stamina packets spell this out in their detail. It still shows through ranking |
| La0e70e7c |   | accuracy | Run deterministic traces from fresh ErCombat instances | Restored from the first task's lost judge reply (bug 3) |
| L66c5b893 |   | — | Earned by the swarm from the ir-validator judge | — |

Lcfabe00a's stats were reset (mean 0.7, n 0) when its text changed, so its record measures the
current wording only.

### Reviewers and judges: the goal text

Reviewers and judges don't see the playbook, but all 7 prompt templates include `{goal}`, read
for each task from `swarm/state/SkyRing-24c77a/GOAL.md`. An "Answer discipline" section was
appended there (1332 characters in total). It contains no heading containing "priorities" or
"work on now", so `task_rules.goal_items` still returns `[]`. It covers:
- **Consistency:** exactly the requested JSON, with every bracket closed.
- **Review format:** findings hold defects only; severity must be blocker, major or minor.
- **Accuracy:** reviewers check every rule in the detail.
- **Follow-up quality:** judges put files and a runnable check in the follow-up's detail.
- **Honesty:** don't claim to have run commands you didn't run.

To inspect: `python3 -c 'import json;print(json.dumps(json.load(open("swarm/state/SkyRing-24c77a/learn.json"))["lessons"],indent=1))'`.
To change one, edit that file while holding `learn.lock`, or go through `learn.Ledger`.
The lowercase identity `skyRing-988b86` has no ledger, so running there starts without these lessons.

## Run so far (15:42–16:30)

- **Landed:** `tecd4b3f26215` byte-stable trace test, 22 requests, about 6 min. Independently re-run on
  `swarm/trunk` (5311b95): `cargo test --test determinism` passes.
- **Stalled:** `t8f534e27a14d` ir-validator, 8 attempts, no edits yet. The implementer role is
  limited to dots and laguna (`role_models.implementer`). Laguna was rate-limited upstream on every
  one of its turns; dots failed mid-reply twice and is resting until 17:23. Meanwhile
  nemotron-3.5-lightning and nemotron-3-super answered all three of their review/judge calls with
  exit 0 (nemotron-3-ultra was never called), but no nemotron model may implement. That split is
  the largest throughput loss in the run.

## Run, 16:30–16:55

- 16:31: Flint's code changed on disk (the fix commits below). The daemon drained, then restarted
  into the new code at 16:43. Laguna's in-flight attempt (878 s, 10 requests, gate failed) was
  dropped; it predates the bug 4 fix.
- **Landed:** `t8f534e27a14d` ir-validator, implemented by nemotron-3-super in 60 s on 13 requests,
  reviewed by nemotron-3-ultra, reward 0.91. Independently checked: 7 tests pass and 13 of 14 spec
  rules hold. The miss is that owner provenance with a null fingerprint is accepted. The error says
  "Absolute damage…" (capital A); the tests compare in lowercase.
- **Exploration exhausted:** `t2eede859fa24` hit-arbitration, 8 rounds of search/read, no edit (bug 10).
- **Evidence tool:** implementer and repair both hit their round limits, gate 2 passed, and laguna was
  reviewing at 16:51.
- **Auto-queued:** `t0b288a52e583` "Integrate combat_ir validation into local verification pipeline"
  (judge follow-up, priority 0, no acceptance, no path scope; bugs 11 and 12). It would edit
  `tools/verify.py` and `verification/contract.json`, both of which have uncommitted changes in
  the SkyRing checkout.
- **All turns so far:** 18 turns, 101 requests, 41 of them on successful turns. Seconds per round:
  laguna 68.8, dots 18.0, nemotron-3-super 8.1. Laguna was rate-limited on 5 of its 6 turns;
  nemotron models hit no provider errors.

## Run, 16:55–17:10

- **Landed:** `tce1353d548e0` evidence tool (3 of 6 wave tasks done).
- **Packet defect, so I put it on hold:** `t76a32b90af3a` host-stamina-pool failed `tests_failed` after 26 requests
  (implementer plus 2 repairs). The packet can't pass as written. Appending `stamina_current` and
  `stamina_max` makes `sizeof(ErWorld)` 44, and `tools/verify.py:197` hard-codes
  `static_assert(sizeof(ErWorld) == 36)`, but `tools/verify.py` isn't in the packet's
  `allowed_paths`. The model fixed the Rust twin (`ffi.rs:652`, in scope) by candidate 2; the C
  check failed on all 3 candidates with "44 == 36". `t40eb13efcf88` stamina-spent-report has the
  same defect (`sizeof(ErOutput) == 224`) and depends on it. At 17:08 I held `t76a32b90af3a` for 24 h
  (`not_before`, with a note saying why); `t40eb13efcf88` is blocked behind it. Release with
  `TaskQueue.retry_now('t76a32b90af3a')` after choosing a fix. Either add `tools/verify.py` to both
  packets' `allowed_paths` and acceptance (this changes wave 1, so record it as wave 1b), or
  pre-commit the new expected sizes on SkyRing `main` yourself.
- **Lesson L7be56758 rewritten (rev 3):** update every size check, and stop and say so if one is
  outside allowed_paths. Stats reset.
- `skyRing-988b86.json` got `follow_ups: false` to match.
- Bug 10's fix (79cb823) was checked by tracing the new branch order at a 10-round budget: the
  70% mark gives one edit-only round; no edit in it stops the turn after round 8; an edit restores
  all tools for rounds 9–10.

## Bugs found in Flint

1. **Provider failures aren't charged to the task.** `swarm/worker.py:197-198`: the `ProviderDown`
   handler calls `q.release()` without `requests=`, `turn_seconds=` or `role_turns=`, and writes no
   `task` journal row. The ir-validator task shows `requests_spent: 0` after at least 16 started
   requests, so `task_request_cap` can't bound it and `bench/scorecard.py` can't see these attempts.
   The daily cap is unaffected because it uses a separate counter.
2. **Waiting is reported as working.** `metrics.PROVIDER_BACKOFF` is never entered. During an
   "every model is resting" wait (`worker.py:199-207`) the worker keeps its task, `started` and
   state, so `reporting.report_progress` prints "still on … (12m): implementer with laguna" while
   nothing runs, and `now.json` records the wait as `active_model` (1069 s at 16:04).
3. **Judge failure blames the wrong model.** `attempt_runner.py:149` logs the model that was
   requested, not the one that answered after the handoff (laguna was named, nemotron-3.5-lightning
   answered). That reply was missing its final `}`, so `learn.parse_scores` rightly rejected it.
   The result: no scores, no lesson, and a default reward of 0.7 sent to the bandit.
4. **Interrupted edits are only reused after a restart.** `swarmd.note_interrupted`
   (`swarmd.py:977`) runs once at daemon start. A turn killed by a provider error leaves its edits
   on a branch that later attempts in the same run never use.
5. **Deferred attempts keep their worktrees.** There are 8 worktrees for one unfinished task, and
   attempts that made zero edits still keep theirs.
6. **Outage noise in the retry prompt.** "WHAT EARLIER ATTEMPTS AT THIS TASK HIT" lists provider
   deferrals as `deferred on ?: harness — attempt interrupted before completion`: `?` for the model,
   and an outage labelled as a harness fault. That gives the next model nothing to act on.
7. **Reviewer format waste.** The first adversary filed a finding with `severity: "info"` and no
   `verification` field. `workflow.py:181-185` rejects the whole review, which cost 5 requests and
   39 s. The prompt (`workflow.py:282`) doesn't say to leave non-defects out of `findings`.
8. **Repo identity is case-sensitive.** `swarmd.repo_slug` hashes the path as typed, so
   `.../SkyRing` and `.../skyRing` are two swarms. Both now have free-only configs.
9. **Tests write to the real receipt ledger.** `~/.albatross/routes.jsonl` contains fixture rows
   (`test:free`, round costs, millisecond-apart timestamps) dated today, so it can't be used for
   accounting.
10. **The exploration guard never gives the edit-only round.** `flint.py:1612-1630`, with an
    implementer budget of 10: round 7 takes the `left == 3` branch, so the 70% check is skipped
    and fires at round 8. In that same iteration the guard sets edit-only tools and then raises
    `ExplorationExhausted`. The model never gets the round where only edit tools remain; a
    simulation of the branch order reproduces the "Stopped after 8 rounds" message exactly.
11. **Follow-ups lose their acceptance criteria.** The judge prompt asks only for title and detail
    (`prompts.py:199`), and `learn.parse_scores` keeps only those (`learn.py:222-225`). The first
    judge reply today included `acceptance_criteria`, which were dropped. `attempt_runner.follow_up`
    adds the task with no `acceptance` or `allowed_paths`, and `task_rules.scope_gap` passes a task
    whose acceptance is missing entirely (`task_rules.py:136-140`). Only `roadmap_file` disables
    follow-ups, so a run goal of "work only on the queued packets" can't stop them.
12. **The scorecard counts follow-ups as splits.** `bench/scorecard.py:56` gathers every row with
    `root == tid`. Follow-ups inherit the parent's root (`t0b288a52e583` has root `t8f534e27a14d`),
    so their attempts and requests are added to the parent's benchmark row as "split_into".

## Status (updated 2026-10-11 16:40)

- **Applied:** `nvidia/nemotron-3-super-120b-a12b:free` added to `role_models.implementer` and
  `role_models.repair` in `swarm/configs/SkyRing-24c77a.json`. Measure it on this wave before keeping it.
- **Fixed, with regression tests in `tests/test_live_run_regressions.py`:** bug 1 (6e824f0, ca65382:
  deferred attempts charge requests, turn time and role turns, and journal `attempt_deferred`, which
  `bench/scorecard.py` now counts), bug 2 (6e824f0: the wait is reported as waiting and banked as
  `provider_backoff`), bug 4 (6e824f0: a deferred attempt's branch work is banked for the task's next
  claim in the same run, and it was not offered even after a restart before, because `finish()` marks
  deferred attempts finished).
- Attempts made before 6e824f0 wrote no `attempt_deferred` row, so the scorecard undercounts this
  run's earlier outages.
- Still open: bugs 3, 5–12, and the review-prompt line below. The goal-text guidance works around
  bug 7 and part of bug 11 for this repository only.

## Status (updated 2026-10-11 18:10, after the run stopped at 17:12)

A second pass over the whole run found more bugs, numbered N1–N7, and eight stalls, S1–S8.
Each fix has a regression test in `tests/test_live_run_regressions.py` (or `test_context_pack.py`
for N1). The suite was at 1067 passing. Nothing has been committed yet.

- **N1, the root cause of S4. Rust files got a useless outline.** The outline pattern only knew
  Python and JS, so Rust files were outlined as their `let` lines: `player.rs` showed 69 `let`
  lines and none of its 61 items, and `receive_hit` wasn't in it. Both hit-arbitration attempts
  (15 requests, 0 edits) spent their rounds searching for it. Fixed: there are now Rust and C/C++
  outline patterns, and when a file is outlined, any definition the task names as code
  (`ErCombat::receive_hit`) is also shown in full. `.h`, `.c` and `.cpp` paths now count as named
  paths too.
- **Bug 1 was only partly fixed.** The stop, quota-pause, no-credits and error paths now charge
  requests, turn time and role turns, like the outage path does. `attempt_stopped` and
  `attempt_error` journal rows are written, and the scorecard counts them.
- **Bug 3 fixed.** The judge log names the model that answered.
- **Bug 5 fixed.** With `keep_worktrees: true`, only worktrees whose branch holds unlanded work
  are kept; `"all"` keeps every one. Branches are still deleted only under `false`.
- **Bug 6 and N2 fixed.** Failure notes are condensed to the lines that name the failure
  (`task_rules.condense`) instead of being cut by head or tail. The stamina note now reads
  `abi.cpp:4:31: note: expression evaluates to '44 == 36'`, not `Bundling source/chr/…`.
- **Bug 7 and S7 fixed.** "info", "note" and "nit" findings are filed as minor, and only blocker
  and major findings need a verification. The review prompt says only defects go in findings.
- **Bug 8 fixed.** Repo identity now uses the filesystem's spelling (`F_GETPATH`). A swarm that
  already has a journal under another spelling keeps its name, so `SkyRing` and `skyRing` both
  map to `SkyRing-24c77a`.
- **Bug 9 fixed.** `tests/conftest.py` sends test receipts to a temp file.
- **N3 fixed.** `other_unattributed` is computed against the local count, and `provider_at_stop`
  is re-read at stop.
- **N4 and S3 fixed.** A drain now ends the worker's backoff, idle and error sleeps
  (`Worker.rest`).
- **N5 and S6 fixed.** Judge replies go through the reviewer's `salvaged_object`. Both lost
  replies from this run now give scores, and `acceptance_criteria` is accepted for `acceptance`.
- **N7 fixed.** `pytest.ini` keeps collection to `tests/`.
- **S1 fixed.** The log and journal (`role_starved`) name idle models that `role_models` keeps
  out of a role. The worker waits for the first model that may implement. An opt-in
  `role_fallback: true` lets a model kept out of a role stand in for it. The SkyRing config
  doesn't set it.
- **S2 fixed.** A model rate-limited 3 times in the hour is passed over while a calmer model is
  free (`Ledger.busy_at`). Round lines carry the clock time.
- **S5 fixed.** The repeat check hashes only a gate failure's failing lines, so the stamina
  failures now match. A failure that repeats after a repair, and whose compiler-reported source
  line exists only outside `allowed_paths`, parks as `out_of_scope` ("packet defect") without
  blaming the model. On this run's evidence it names `plugin/src/Bridge.cpp:8` and
  `tools/verify.py:197`. So the stamina packets need **both** files in scope (or both changed on
  `main`), not only `verify.py`.
- **S8 fixed.** A signal stop records `stop_reason: "Stopped (SIGTERM)"`.
- **Stamina packets repaired (wave 1b, 18:30).** `bench/skyring/wave1b.json` adds
  `plugin/src/Bridge.cpp` and `tools/verify.py` to both packets' `allowed_paths`. The new detail
  names all three copies of each size check (ErWorld 36 → 44, ErOutput 224 → 228), and a fifth
  acceptance criterion checks them. `bench/enqueue.py` applied the wave in place through
  `TaskQueue.edit`, which can now change `allowed_paths`. The task ids are unchanged and the hold
  on `t76a32b90af3a` is lifted. The bridge still zero-initialises ErWorld, so stamina_max stays 0
  there until a later packet reads Skyrim's actor value.
- **swarm/wt leak fixed.** `workspace.cleanup` removes a repository's worktree folder once its
  last worktree is gone, and `test_attempt_stages.RepoCase` puts worktrees in its temp dir. The
  157 empty folders and 2 orphaned test worktrees from Oct 10 were removed.
- **N6 is an A/B test now.** `unscored_reward` takes `neutral` (default), `floor`, `impute`, `skip`
  or `ab` (`unscored_ab_arms`, split by task id). Each reward row records `unscored_policy`.
  `bench/unscored_ab.py` replays the policies on all journals: 45 judged and 9 unscored
  landings, with calibration plus a seeded paired Thompson replay.
  - First result: impute is calibrated (bias +0.002 vs −0.143 for neutral). It is never worse
    than neutral in 6 scenarios, and better in 5, with up to 20% less regret.
  - The pre-registered rule (v1) picked skip. Skip's win came from flaky judging landing on
    weaker models; with the rates on the strongest models, it is 18% worse. Rule v2 (written
    after seeing the data, and labelled so) picks impute.
  - Both are in `bench/history/unscored_ab.jsonl`. The owner adopted impute: it is the default
    now. `unscored_reward: "neutral"` restores the old credit.

## Recommended next changes (as originally written)

- Let at least `nvidia/nemotron-3-super-120b-a12b:free` implement (`role_models.implementer`,
  hot-reloadable). Measure it on the next wave before keeping it.
- Fix bugs 1, 2 and 4 in that order. Bug 1 distorts every benchmark number, bug 2 hides stalls, and
  bug 4 is lost work.
- Add one line to the review prompt: "Only defects go in findings; omit observations."

## Night run on `skyRing-988b86`: limitations, fixes, and what to install (2026-10-11, 21:26–23:50 EDT)

Written during the run by Claude from `swarm/state/skyRing-988b86/` (journal, done.jsonl, attempts/*),
the landed commits on `swarm/trunk`, and an independent integration of those commits against the
owner's uncommitted tree (branch `claude/integration` in the SkyRing repo). Nothing in this section
has been applied to the live swarm. Read-only observation, so the run stays a clean experiment.

### Scoreboard

| | |
|---|---|
| Landed on `swarm/trunk` | 13 tasks in about 2.4 h; 424 requests, **32.6 requests per landed task** |
| Owner-queued packets | 10 queued, **5 landed**. Parked: `owner-dump-ingress-rehearsal`, `reproducible-builds`, `ingress-windows-plan-tests`; blocked behind `reproducible-builds`: `runtime-evidence-harness`, `input-world-adapters` |
| Planner-invented tasks | 8 of the 13 landings. All priority 0, 7 of 8 with no acceptance criteria |
| Roadmap progress | None on the vertical slice. Nothing landed that the Charter order (AGENTS.md) ranks above step 1 |
| Cost | $0 for the swarm (every model `:free`). The driver session (`albatross`, `z-ai/glm-5.3-flash`) is not free: at least $0.05 recorded in `.albatross/routes.jsonl` |

Per-implementer outcomes (attempts): apodex-mini 3/3 landed; dots-3-note 3/3; nemotron-3-super 2 landed,
1 exploration-exhausted, 1 stuck in review; nemotron-ultra 1 landed, 1 conflict; cohere 1 landed, 1 tests
failed; gemma-26b 1 landed, 1 timeout, 1 no_change; nemotron-nano 1 landed, 1 no_change; laguna-s 1/1;
laguna-xs, gemma-31b, nemotron-3.5-lightning: 1 no_change each; ling-3.0-flash-fin: 5 errors (the config
bug, F8, not the model). Small samples. The pattern is task shape, not model (F2, F3).

### What worked, so it is kept

- **The supervisor does not believe the model.** Both "I added the tests" replies with no edit call
  were classed `no_change` and nothing was committed. Every landed commit passed the gate on a clean
  worktree and carried review.
- **Fully specified test tasks land first time on the smallest models.** `ingress-reimport-tamper-tests`
  (exact builder to reuse, exact assertions, "do NOT modify tools/owner_data.py") landed on apodex-mini
  with zero repairs. `ingress-windows-discovery-tests` likewise on dots.
- **Reviewer format failures cost nothing.** `attempt_runner.reviewed` retries another reviewer on
  malformed JSON. Four attempts logged `invalid review`; three of them still landed and the fourth is in review.
- **Cooldowns and circuit breakers behaved.** A 403 model (`inkling-small`) was parked for the day, a
  rate-limited model rested, and a failing pairing was excluded for the task.

### Findings (F1–F9). Numbering continues the bugs above; the F series is about the run's setup and task shape

**F1. The move to `~/Desktop/Flint` created a fresh swarm and dropped the tuned state.** The live
identity is `skyRing-988b86`; the tuned one was `SkyRing-24c77a` under `~/Desktop/OpenRouterSwarm`.
The new state has no `GOAL.md` (every prompt says "(no GOAL.md: infer the project's purpose from its
README and code, then improve it)"), an **empty `lessons` list** in `learn.json` (the pinned lessons
above exist only in the old state), and no AGENTS.md. So the models were never told: Skyrim owns damage,
no stat/skill gates, ABI changes are append-only, synthetic results never claim source/release, don't
modify the tool a test is about. Evidence: `contract.json` of every attempt, `prompt-01-implementer.txt`.

**F2. The old tuned config was replaced by a minimal one, silently re-enabling self-directed work.**
`configs/skyRing-988b86.json` lacks keys the old file had. Unset keys take code defaults, so:
`auto_plan` and `idle_improvement` default **on** (the planner ran twice, persona `hardener`,
`priorities: 0`, adding 5 tasks each time), `follow_ups` default on, `max_repairs` 1 instead of 2,
no `task_request_cap` / `run_request_cap` (45 / 300), no `role_models`, `role_timeouts`,
`validation_commands`, `max_queue`, `max_depth`. `allow_paid` is unset, which the code treats as false
(`agent_turn.py:41`), so the daemon is still free-only, but the explicit `allow_paid: false`,
`paid_models: []`, `monthly_usd: 0` and `editor_wallet.enabled: false` should be written back.
The gate also changed from `python3 tools/verify.py --profile local` to `python3 -m pytest tools/tests -q`.

**F3. Acceptance criteria that already pass cannot drive work.** Two `reproducible-builds`
attempts that got as far as a reply answered "All acceptance criteria already pass without changes"
(gemma-31b) or listed what to do but had no edit rounds left (laguna-xs). They were right: C1
("`verify.py --profile local` exits 0") and C3 ("pytest passes") are true at baseline, and C2
("`swarm_sandbox.py check <task> <worktree>` passes") **cannot be run as written**, since `check`
needs `--base` or prepared metadata and exits 1 with "check requires --base or prepared workspace
metadata". A model that can only check green gates will conclude there is nothing to do. The same
packets are pointers ("Render the task prompt first: python3 tools/swarm_sandbox.py prompt X") rather
than specs, and the implementer prompt framing is "Perform this small, fully specified edit".

**F4. Models narrate edits instead of making them.** gemma-26b and nemotron-nano each replied "Added five
new pytest methods in tools/tests/test_owner_data.py..." with no `edit_file`/`write_file` call. The
supervisor caught both (`no_change`). It still cost the attempt, and the failure is recorded against
the task, which then parks after repeated failures even though the task was fine.

**F5. The gate does not cover what the tasks change, and scope is not enforced.**
- `deterministic-traces` (Rust: `core/src/trace.rs`, a new integration test) was gated by pytest only
  (`attempt.json` gates: `python3 -m pytest tools/tests -q`). `cargo test` never ran in the supervisor.
  It happens to compile and pass (checked independently); that was luck.
- Every contract has `allowed_paths: []` and `verification_commands: []`, so the "work only inside
  allowed_paths" line in the task text is not enforced. The swarm edited `tools/verify.py` and
  `verification/contract.json`, the files that judge it, to add a `pytest_suite` gate (ad870f2). That
  gate is redundant (`owner_data_tool` already runs the same directory with `unittest discover`) and
  makes `pytest` a hard dependency of the local profile that nothing pins.

**F6. The swarm works from committed code, so the owner's uncommitted work is invisible to it.**
At the time of the run the owner had uncommitted changes to `owner_data.py`, `evidence.py`,
`verify.py`, `ffi.rs`, `er_combat.h`, `BridgePlan.*`, `contract.json` and an untracked `trace.rs`.
Consequences, all verified on merge: the same Windows-discovery tests now exist three times (the parked
`ingress-windows-plan-tests` packet never landed; a re-queued variant did, 5fdb09c; and the owner-side
run wrote them by hand); `trace.rs` was implemented twice with different APIs
(the swarm's 160 lines against the owner's 27 KB), so the swarm's `perspective.rs` test no longer
compiled after merging; `create_bundle` and the import directory keying differ (schema 2, Steam build
id, receipts), so four merged swarm tests failed until patched; and `evidence.py` got a `validate()`
for a manifest shape (`git_commit`, `data_fingerprint`, `profile`, `checks`) that nothing produces or
consumes, while the real consumer, `verify.check_runtime_evidence`, reads a different schema and
compared the wrong hashes (a release run could never pass). Later swarm commits (`ad870f2`, the pytest gate; `5fdb09c`, the discovery tests) conflict with the
integration in `verify.py` and `test_owner_data.py`, and two more harden that same dead `validate()`. This is the largest source of waste: hardening code that is about to be
replaced.

**F7. Planner-invented work is low value and unsupervised.** 8 of 13 landings. Titles: "Harden
combat_ir.py ...", "Reject non-lowercase hex in evidence fingerprints". They had no acceptance
criteria (7 of 8), no scope and priority 0, but they consumed the same
requests as roadmap packets and produced the merge conflicts in F6. The planner said `priorities: 0`
because the goal text has no "priorities" heading (`task_rules.goal_items`).

**F8. Config crash on a missing `steps` key.** The first five attempts (21:26–21:29) died with
`KeyError: 'steps'` in `worker.py:195` before any model ran: no requests were spent, but five attempts
across three tasks were consumed in 3 minutes. The driver fixed it by adding `steps`. Flint should default the key rather than
crash; `config_warnings` should name missing recommended keys (see F2) when a per-repo file is loaded.

**F9. The driver burns steps polling.** The `albatross` session hit its 20-step limit twice
(`turnSummary.hitStepLimit`), spending 515 s in tools of a 652 s turn, mostly `sleep 280` loops. It
also edited the per-repo config during the run. Not a swarm defect, but it is a paid model watching a
free one.

### Fixes, in the order that pays back most

Apply **after the daemon stops** (about 03:24 EDT, `run.json.deadline`) unless noted; config keys are
hot-reloaded (`config_reload`), so they could be applied sooner, but doing so mid-run muddies what is
being measured.

1. **Restore the tuned config (F2).** Write these keys back into `configs/skyRing-988b86.json`:
   `auto_plan: false`, `idle_improvement: false`, `follow_ups: false`, `allow_paid: false`,
   `paid_models: []`, `monthly_usd: 0`, `editor_wallet: {"enabled": false}`, `max_repairs: 2`,
   `task_request_cap: 45`, `run_request_cap: 300`, `max_queue: 20`, `max_depth: 1`,
   `shutdown_on_quota_exhausted: "wait"`, `role_timeouts` and `turn_timeout` as in the old file.
   Keep the new `prov` (the `PATH` fix is right, and `hooks` builds core/ once). Set
   `validation_commands` to cover what the tasks change: `["cd core && cargo test --all-targets",
   "python3 -m pytest tools/tests -q"]`, which fixes F5's missing Rust gate. Prefer
   `test_cmd: "python3 tools/verify.py --profile local"` (as before), which runs cargo, the C++
   geometry tests and the tool tests.
2. **Restore the goal text and playbook (F1).** Write `swarm/state/skyRing-988b86/GOAL.md` with
   the old text plus a `## Priorities (work on now)` list taken from AGENTS.md's mandatory order,
   so the planner stops saying `priorities: 0`; copy the pinned lessons from the old `learn.json`
   through `learn.Ledger` (not by hand); add the new lessons below.
3. **Rewrite parked packets as specs (F3), and make C2 runnable.** A packet that can land:
   names the file(s) to create or change, names one observable outcome, has an acceptance line
   that **fails at baseline** (a new test name that does not exist yet, a command that errors today),
   lists `allowed_paths`, and gives `verification_commands` for its language. Do not put "Render the
   task prompt first" in `detail`; paste the relevant subtask text. `swarm_sandbox.py check` should
   default `--base` to the merge-base with `swarm/trunk` so C2 is runnable by the worker (a 3-line
   change in `tools/swarm_sandbox.py:379` area; SkyRing-side, not Flint).
4. **Protect the judge (F5).** Always give planner and follow-up tasks a non-empty `allowed_paths`
   (`scope_gate` exists: `swarmd.py:369`) and treat `tools/verify.py`, `verification/contract.json`,
   `swarm/tasks.json`, `AGENTS.md`, `docs/Charter.md` as owner-only: a task may touch them only if
   its packet lists them. Until Flint has a protected-path list, enforce it per packet.
5. **Give the swarm the owner's base (F6).** Before a run, commit the owner's work to a branch and
   point `base_branch` at it, or at minimum run `git status --porcelain` and refuse tasks whose
   `allowed_paths` overlap dirty files. A proper Flint fix: at claim time compare the task's
   `allowed_paths` with uncommitted paths in the owner's checkout and park the task with a
   "dirty overlap" note instead of starting it.
6. **Flint code (F8, F4).** Default `steps` instead of raising `KeyError`; add recommended-key
   warnings to `config_warnings`; give `no_change` after a narrated claim ("I added…") a distinct
   failure class so it does not count toward parking a task.
7. **Reconcile, don't re-merge twice (F6).** The integration reference is SkyRing branch
   `claude/integration`. When the swarm stops, merge `swarm/trunk` into it and resolve the two
   known conflicts (`tools/verify.py`, `tools/tests/test_owner_data.py`); drop `pytest_suite` from
   `verify.py` unless the owner wants it (and then pin `pytest` in `tools/requirements`).

### Lessons to install (pinned unless noted; implementers only see these)

1. *Your reply is not the edit.* "If you did not call an edit or write tool, nothing changed. Never say
   'added' or 'fixed' unless a tool call did it; say what you will edit and then edit." (F4)
2. *Already-passing criteria are not a finish line.* "If every acceptance check already passes, the
   task is asking for something that does not exist yet. Find the named file, function or test that
   is missing and create it. Only stop with no change when the exact deliverable already exists, and
   name the file and line." (F3)
3. *Stay in scope.* "Never edit tools/verify.py, verification/contract.json, swarm/tasks.json,
   AGENTS.md or docs/Charter.md unless the task names them. A task that needs a new gate is a packet
   defect: stop and say so." (F5)
4. *Rust and C++ need their own check.* "After changing anything under core/ or plugin/, run
   `cd core && cargo test --all-targets` (cargo is at ~/.rustup/toolchains/stable-aarch64-apple-darwin/bin)
   or the C++ test named in the packet, not only pytest." (F5)
5. *Do not harden code nothing calls.* "Before adding validation to a function, grep for its callers.
   If there are none, say so instead of extending it; the real consumer's schema wins over a schema
   you inferred." (F6/F7)
6. *Match the existing schema.* "Test builders in tools/tests take the Steam build id (schema 2) and
   the private root is keyed by source_fingerprint; reuse `OwnerDataTests.make_fixture` and the
   calls the neighbouring tests make instead of recalling an older signature." (F6)

### Check list for a good packet

- [ ] One observable outcome, in one or two named files.
- [ ] At least one acceptance line that fails on the base commit.
- [ ] `allowed_paths` non-empty; `verification_commands` run the language's own tests.
- [ ] The base branch contains the owner's current work, or the files do not overlap it.
- [ ] Says what **not** to change, and what to do if a test exposes a defect in it (stop and report).
- [ ] Pastes the needed contract text; does not point at a command to render it.

### Open questions

- Whether the live daemon runs the code in this working tree or the last commit: `swarm/*.py` and
  four test files in `~/Desktop/Flint` are modified (the fixes listed under "Status" above). The
  daemon was started at 23:24; I did not check its code version.
- Whether `bench/scorecard.py` should score the planner-invented landings (F7) against the
  roadmap, or exclude them as non-benchmark work.

### Applied 2026-10-12 (swarm stopped 23:57; nothing was changed while it ran)

Backups next to each file: `configs/skyRing-988b86.json.before-20261011-hardening`,
`state/skyRing-988b86/learn.json.before-20261012-hardening`.

| Finding | What was done | Where |
|---|---|---|
| F1 goal and playbook | `GOAL.md` written (project, 9 priorities from AGENTS.md's mandatory order under a "Priorities (work on now)" heading, rules, owner-only files, answer discipline). 9 lessons installed through `Ledger.add_lesson`: 3 pinned (a reply is not an edit; already-passing criteria are not a finish line; stay in scope), 6 ranked (Rust/C++ checks, no hardening of uncalled code, ABI append-only, `extracted.rs` is Rust not JSON, Skyrim-to-sim rotation, narrow test commands) | `state/skyRing-988b86/` |
| F2 config | Restored `allow_paid: false`, `paid_models: []`, `monthly_usd: 0`, `editor_wallet` off, `auto_plan`/`idle_improvement`/`follow_ups` false, `max_repairs 2`, `task_request_cap 45`, `run_request_cap 300`, `max_queue`, `max_depth`, `role_timeouts`, `turn_timeout`, `test_timeout`, `steps` (judge 2, planner 8). Gate is `python3 tools/verify.py --profile local` plus the old `unittest discover`. Dropped the 403 model `inkling-small`. `role_models` was not restored: the evidence (apodex-mini and dots 3/3) says the wide pool works | `configs/skyRing-988b86.json` |
| F5 scope and gates | New config keys `protected_paths`, `require_scope`, `dirty_overlap_gate`, with checks in `task_rules.py` (`protected_gap`, `scope_required_gap`, `dirty_overlap_gap`) run before the worktree in `attempt_runner._attempt`. `touches_protected` can be set only by a person (`task_queue.add`). Protected: `tools/verify.py`, `tools/swarm_sandbox.py`, `verification/`, `swarm/`, `AGENTS.md`, `docs/Charter.md`, `.github/` | `swarm/*.py`, `tests/test_scope_gates.py` |
| F6 base | `base_branch` is now SkyRing `claude/integration` (the owner's snapshot + the swarm's trunk + the five parked tasks), and `swarm/trunk` was fast-forwarded to it. `dirty_overlap_gate` holds a packet whose files in the owner's checkout differ from that base (content comparison, so a base that already has the work holds nothing back) | config; `AttemptRunner.owner_changes` |
| F3 packets | `bench/packets.py` refuses a packet before queueing when its acceptance is only repo-wide gates, `allowed_paths` is empty or a glob, the detail is a "render the prompt" pointer, an owner-only file is in scope, or Rust/C++ scope has no `verification_commands`; it warns when the detail names no boundary. `bench/enqueue.py` now uses it and passes `verification_commands` and `touches_protected` through | `bench/packets.py`, `tests/test_bench_packets.py` |
| F3 C2 unrunnable | `tools/swarm_sandbox.py check` defaults `--base` to the merge-base with `swarm/trunk`, else `main`, and puts a rustup cargo's directory on PATH (SkyRing branch `claude/integration`) | SkyRing |
| F8 steps | `swarmd.DEFAULT_STEPS` / `with_default_steps`, applied on load and on hot reload, per role; plus a warning when a per-repo config omits the guard keys | `swarm/swarmd.py`, `tests/test_config_hardening.py` |

Not done, deliberately:
- **F4** (narrated edits counting toward parking): needs a Flint failure-class change; the pinned lesson
  is the interim fix. **F9** (the driver's polling) is the owner's choice: the driver is meant to be a
  paid model.
- **Dirty-overlap parks the task** (stage `out_of_scope`, which counts as a task failure). Release it with
  `TaskQueue.retry_now(<id>)` once the files are committed; a dedicated non-blaming stage is still open.
- Flint's own suite: 1167 pass, 2 fail (`test_context_pack.GameLanguageTests`), and those two fail the
  same way without these changes.
- `python` in the config still names `~/Desktop/OpenRouterSwarm/.venv/bin/python`; Flint has its own `.venv`.

Reviewing the swarm's last landings while merging them into `claude/integration` found a defect the gate
could not catch: `5929d8d` ("wire action validation into the bundle path") parsed
`core/src/sim/extracted.rs` as JSON on create and import. That file is generated Rust, so every real
bundle would have been refused; its tests passed only because the fixture was rewritten to JSON. It was
dropped in the merge (with the redundant `pytest_suite` gate and the duplicate discovery tests) and is now
a lesson. Budget on restart: 458 of 600 free requests were already used today (reset 20:00 EDT).

### First night-two run (2026-10-12 01:12), Rust test packets: what failed and what changed

Evidence: `swarm/state/skyRing-988b86/attempts/*-20261012-*`.

- **`use core::...` (F10).** Two models wrote `use core::{ErCombat, ...}`; `core` is Rust's standard
  library, the crate is `er_combat_core`. The packets said "core/src/ffi.rs", which reads as a module path.
- **Private items (F11).** One model reached for `HurtLevel`, which is not public (E0603).
- **"cargo is not available" (F12).** One model gave up because the agent shell has no rustup toolchain
  on PATH and it only found wasm binaries under `~/.cargo/bin`; it then wrote tests blind. The supervisor's
  gate has the PATH (config `prov.env`), the agent shell does not.
- **Decomposer made it worse (F13).** After two failed attempts the decomposer split a one-file test
  packet into three children with no `allowed_paths`, one of them "Inspect repository structure".
  `max_depth` is now 0 for this repository.
- **Fixes applied:** a Rust checklist now opens the details of the four Rust packets (waves 2b, 3b, 4):
  crate name, public API only, copy `core/tests/host_stamina.rs`, the full cargo command, "no pass claim
  without `test result: ok`". A lesson says the same. `max_depth: 0`. The hit-stop packet could not be
  amended while its attempt was running; amend it after.
- **Lesson for packets:** for a language with a toolchain the agent shell lacks, put the exact command
  with its PATH in the task detail, not only in `verification_commands`, which only the supervisor runs.

### Small models write tests that cannot fail (F14), found on 2026-10-12 with a different agent

Evidence: the `albatross` agent (GLM 5.3 flash, a paid model, outside the swarm) wrote nine
deterministic property tests for the magic core and reported "all pass, no findings". Breaking the
library on purpose (mutation testing, `scratchpad/tools/mutate_magic.py`: one-line bugs applied to a
scratch copy) left **6 of 8 bugs undetected**: a dead actor being struck, duplicate resolutions, an
unbounded release table, an unbounded damage multiplier, event ticks running backwards, a replay
that ignores kills. The properties were not wrong; their random generators never built the situation
(impacts were never aimed at a real release id, the table never held 64 releases, no case reached the
cap), so they passed vacuously. The same agent's first job, the spell matrix, was good, and its design
review found a real defect in the lead agent's code (passives stacking), so the pattern is
"good at code, weak at proving its own tests bite".

What this means for the swarm, whose accepted work is mostly tests:
- A landed test packet has proved only that the code compiles and passes. Treat "landed" as
  "unreviewed" for test files until a mutation check has failed on at least one deliberate bug.
- Put the mutation requirement into the packet: name two or three one-line bugs, and make "the test
  fails when this line is changed" an acceptance line. The model can check it itself.
- Require coverage assertions in generated-input tests (counters for how many cases reached each
  branch, with minimums), so a property cannot pass vacuously.
- Flint could run a cheap mutation pass as a supervisor gate on `kind: test` packets (change one
  operator in the code under test; the new test must fail). Not built.
