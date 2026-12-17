---
name: review
description: Orchestrate a correctness review of the current diff, plus a security review when the change touches auth, persistence, money, or untrusted input. Use when the user types /review.
disable-model-invocation: true
---

# review

This session orchestrates. It does not review the diff and it does not fix anything. Do not write a report file. Do not call `resolve-review` or `deep-review`.

## omp harness

This copy runs in omp (Oh My Pi). Map Claude Code terms as follows:

| Claude Code | omp |
|---|---|
| `Agent` tool | `omp -p --no-session` backgrounded with `&`, then `wait` the PIDs |
| `model: opus` | omit `--model` unless the user named one |
| `subagent_type: bugbot` | one correctness child (default agent) |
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

You decide. No classifier agent. Launch security only when the change touches auth, persistence, money, or untrusted input. Use the name list plus a short name/hunk scan (classification only — do not record findings). If the list is ambiguous, launch security.

## Launch

Always exactly one correctness reviewer (logic and correctness bugs). It returns findings only. Launch the security reviewer in parallel only when the gate fires. One of each. Children must not edit files.

Each child starts cold. The prompt includes the absolute repo path, the diff scope, the order to return a markdown table with columns Severity, Location (`file:line`), Finding — or one line if there is nothing — and the order not to edit files.

### omp

Omit `--model` unless the user named one. Do not substitute a model.

```bash
REPO=$(git rev-parse --show-toplevel)
omp -p --no-session --cwd "$REPO" "$CORRECTNESS_PROMPT" > /tmp/review-correctness.out 2>&1 &
PID_C=$!
# only when the gate fires
omp -p --no-session --cwd "$REPO" "$SECURITY_PROMPT" > /tmp/review-security.out 2>&1 &
PID_S=$!
wait "$PID_C" ${PID_S:+"$PID_S"}
```

Read the output files only after `wait` returns.

### Cursor

Use this path only when the Task or Subagent tool's `subagent_type` enum includes both `bugbot` and `security-review`. Then launch those types instead of `omp -p`. If this run is already that reviewer (description `Bugbot` or `Security Review`, or the prompt already has `Full Repository Path:` and `Diff:`), do not launch.

One each, in parallel, same gate and same merge. Prompt shape:

```text
Full Repository Path: <absolute repository path>
Diff: branch changes
```

Use `Diff: uncommitted changes` when the user asked for uncommitted only. Add `Custom Instructions:` only when the user gave review instructions.

## Merge

Merge the tables. Drop duplicates (same `file:line` and the same issue). Sort by severity, highest first. Print one table.

No issues: one sentence.
