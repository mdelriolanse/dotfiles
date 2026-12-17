---
name: review
description: Orchestrate Bugbot and a code review of the current diff, plus a security review when the change needs hardening or sits on a critical path. Use when the user types /review.
disable-model-invocation: true
---

# review

This session orchestrates. It does not review the diff and it does not fix anything. Do not write a report file. Do not ask which review to run.

## omp harness

This copy runs in omp (Oh My Pi). Map Claude Code terms as follows:

| Claude Code | omp |
|---|---|
| `Agent` tool | `omp -p --no-session` backgrounded with `&`, then `wait` the PIDs |
| `model: opus` | omit `--model` unless the user named one |
| `subagent_type: bugbot` | one Bugbot child |
| code review | one quality child. Cursor's `/code-review` is a built-in command, not a subagent type |
| `subagent_type: security-review` | one security child, only when the gate below fires |
| harness re-invokes you when done | `wait` the PIDs, then read the output files |

## Scope

Default: branch changes against the merge-base with the repo's default branch, including committed, staged, and unstaged. Resolve the default branch with `git symbolic-ref --short refs/remotes/origin/HEAD` (else `main`, else `master`), then:

```bash
mb=$(git merge-base HEAD "$BASE")
git diff --name-only "$mb"
```

If the user asks for uncommitted, dirty, or not-yet-committed only:

```bash
git diff --name-only HEAD
```

Empty name list: one sentence, then stop. Do not launch.

## Security gate

You decide. No classifier agent. Launch security only when the change needs hardening or sits on a critical path: auth, persistence, money, untrusted input, or a failure there would be severe. Use the name list plus a short name/hunk scan (classification only — do not record findings). If the list is ambiguous, launch security.

## Launch

Always two reviewers, in parallel:

- **Bugbot** — logic and correctness bugs.
- **Code review** — quality of the diff. Do not edit. Leave security findings to the security reviewer.

Launch the security reviewer in parallel only when the gate fires. Children must not edit files.

Each child starts cold. The prompt includes the absolute repo path, the diff scope, which role it is, the order to return a markdown table with columns Severity, Location (`file:line`), Finding — or one line if there is nothing — and the order not to edit files.

### omp

Omit `--model` unless the user named one. Do not substitute a model.

```bash
REPO=$(git rev-parse --show-toplevel)
omp -p --no-session --cwd "$REPO" "$BUGBOT_PROMPT" > /tmp/review-bugbot.out 2>&1 &
PID_B=$!
omp -p --no-session --cwd "$REPO" "$CODE_REVIEW_PROMPT" > /tmp/review-code.out 2>&1 &
PID_R=$!
# only when the gate fires
omp -p --no-session --cwd "$REPO" "$SECURITY_PROMPT" > /tmp/review-security.out 2>&1 &
PID_S=$!
wait "$PID_B" "$PID_R" ${PID_S:+"$PID_S"}
```

Read the output files only after `wait` returns.

### Cursor

Launch `bugbot` when that `subagent_type` exists. Code review has no subagent type: launch one `generalPurpose` subagent with the code-review brief above. Launch `security-review` only when the gate fires and that type exists. If this run is already one of those reviewers, do not launch another of the same kind.

Parallel, same gate, same merge. Prompt shape for Bugbot and Security Review:

```text
Full Repository Path: <absolute repository path>
Diff: branch changes
```

Use `Diff: uncommitted changes` when the user asked for uncommitted only. Add `Custom Instructions:` only when the user gave review instructions.

## Merge

Merge the tables. Drop duplicates (same `file:line` and the same issue). Sort by severity, highest first. Print one table.

No issues: one sentence.
