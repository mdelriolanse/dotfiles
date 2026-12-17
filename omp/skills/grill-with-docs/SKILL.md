---
name: grill-with-docs
description: Grilling session that challenges your plan against the repo wiki, sharpens terminology, and updates the wiki inline as decisions crystallise. Use when the user wants to stress-test a plan against their project's language and documented decisions, get grilled on a design, or says "grill me".
---

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one-by-one. For each question, provide your recommended answer.

Ask the questions one at a time, waiting for feedback on each question before continuing.

If a question can be answered by exploring the codebase or the wiki, do that instead of asking.

## Wiki

The repo wiki, when it exists, is plain markdown next to the code:

- `docs/INDEX.md` — one line per page. Read it first when it exists. Do not create it.
- `CONTEXT.md` — glossary only. No implementation, no spec, no scratch notes.
- `docs/adr/NNNN-<slug>.md` — a hard-to-reverse decision.
- `CLAUDE.md` — a gotcha or a short incident.
- `docs/incidents/YYYY-MM-DD-<slug>.md` — an incident that doesn't fit in `CLAUDE.md`.
- `docs/` — how something works.

No `docs/INDEX.md` means there is no wiki yet. Use whatever docs exist. Offer once to start one. Do not scaffold it.

When you add, rename, or delete a page and `docs/INDEX.md` already exists, update its line in the same change.

## During the session

When the user uses a term that conflicts with `CONTEXT.md`, call it out immediately and ask which meaning stands.

When a term is vague or overloaded, propose one canonical word and the words to avoid.

When a relationship is on the table, stress-test it with one concrete scenario that forces the boundary.

When the user states how something works, check the code. If they disagree, surface it before writing.

When a term is resolved, update `CONTEXT.md` immediately. Format: [CONTEXT-FORMAT.md](./CONTEXT-FORMAT.md).

A gotcha or a short incident learned in the session goes to `CLAUDE.md`. A long incident goes to `docs/incidents/`.

Offer an ADR only when all three are true: hard to reverse, surprising without the context, and a real tradeoff. Format: [ADR-FORMAT.md](./ADR-FORMAT.md). A superseded ADR gets `Status: superseded by NNNN`. Do not edit it silently.
