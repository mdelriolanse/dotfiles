# Domain Docs

How the engineering skills should consume this repo's wiki when exploring the codebase.

## Before exploring, read these

- `docs/INDEX.md` when it exists. It is one line per page. Do not create it.
- `CONTEXT.md` at the repo root. Glossary only.
- `docs/adr/` for decisions that touch the area.
- `CLAUDE.md` for gotchas and short incidents.
- `docs/incidents/` for a long incident in the area.
- The closest page under `docs/` when the question is how something works.

If a page is missing, proceed silently. Don't flag the absence or scaffold a wiki. `/grill-with-docs` writes a page when a term or decision actually resolves, and updates `docs/INDEX.md` only when that file already exists.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/grill-with-docs`).

## Flag conflicts

If your output contradicts an ADR, a `CONTEXT.md` definition, or a recorded incident, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders) — but worth reopening because…_
