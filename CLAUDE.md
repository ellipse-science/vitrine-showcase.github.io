# vitrine-showcase.github.io — CLAUDE.md

**Start with [`AGENTS.md`](./AGENTS.md).** It holds the universal rules: stack, commands, branches/PRs, the non-negotiable hard rules, module naming + signalement labels, and the multi-repo map. This file adds Claude-specific guidance and a just-in-time index so the working context stays small.

## How to work in this repo (context engineering)

- **Progressive disclosure.** Load a reference file only when the task needs it — don't read everything up front. The index below maps needs → files.
- **Prefer skills.** The repeatable procedures in [`docs/reference/procedures.md`](./docs/reference/procedures.md) are being converted into triggerable skills under `.claude/skills/` (NordAI agentic plan, step 4). When a matching skill exists, use it.
- **Multi-agent git discipline.** Human+agent pairs follow [`llm_context/protocole_collaboration_agents.md`](./llm_context/protocole_collaboration_agents.md): pull/review before, atomic commit + PR + assignment after.
- **Verify before you ship.** CI runs type-check + build on every PR. Treat a green CI as the minimum bar; for data logic, run the loaders' tests (see `.claude/skills/` and `tests/` as they grow).

## Reference index (read on demand)

| Need | File |
|------|------|
| Directory tree, data flow, what-to-edit map | [`docs/reference/architecture.md`](./docs/reference/architecture.md) |
| Data schemas: `issues_score_day`, `headline_events_4h`, ISSUE_KEYS | [`docs/reference/data-schemas.md`](./docs/reference/data-schemas.md) |
| Reference data registry: single source per concept (deputies, parties, media, issues, promises) across the 3 repos, known duplication debt | [`docs/reference/donnees-de-reference.md`](./docs/reference/donnees-de-reference.md) |
| AWS backend: refiner lifecycle, deploy, schedules, active refiners, Athena | [`docs/reference/aws-backend.md`](./docs/reference/aws-backend.md) |
| Deputy trading cards (`scripts/social/cartes-deputes.ts`): every methodological choice — numbering, salary, functions, vis-à-vis, rarity | [`docs/reference/cartes-deputes.md`](./docs/reference/cartes-deputes.md) |
| Deputy trading cards handoff: what remains for perfect cards, data-at-the-source first (infra, refiners, pplmatch) | [`docs/reference/cartes-deputes-passation.md`](./docs/reference/cartes-deputes-passation.md) |
| Procedures (skill candidates): add a section, diagnose stale data, modify/schedule a refiner, edit static HTML | [`docs/reference/procedures.md`](./docs/reference/procedures.md) |
| Automated guardrails: the `PreToolUse` hook (`.claude/hooks/guard.py`) that blocks `public/data/` edits + AWS deploy paths | [`docs/reference/guardrails.md`](./docs/reference/guardrails.md) |
| Visual / editorial design language | [`design_language.md`](./design_language.md) |
| Long-form vision & architecture references | [`llm_context/`](./llm_context/) |
| Design specs (constitution-style decisions, alternatives rejected, acceptance criteria) | [`docs/superpowers/specs/`](./docs/superpowers/specs/) |

## Quick reminders (the rules most often missed)

- **Never hand-edit `public/data/`** — it is overwritten by `scripts/fetch_data.R`.
- **Schedule times are Montreal local**, not UTC.
- **Deux environnements, et un seul miroir dev.** Production =
  `vitrinedemocratique.com` (branche `main`). Travail =
  `dev.vitrinedemocratique.com` (branche `develop`, derrière Cloudflare Access).
  L'ancien miroir GitHub Pages est **débranché depuis le 2026-08-30** : ne le
  cherche plus, ne t'y réfère plus.
  ⚠️ **Avant d'affirmer que quelque chose est « en dev »**, vérifie que
  l'intégration Git de Cloudflare a bâti la tête de `develop` — elle s'arrête sans
  prévenir (gel du 30-08) :
  `gh api repos/ellipse-science/vitrine-showcase.github.io/commits/$(git rev-parse origin/develop)/check-runs --jq '[.check_runs[]|select(.name|test("Cloudflare";"i"))|.conclusion]'`
  Vide = le site ne l'a pas. Remède : `gh workflow run deploy-dev-cloudflare.yml --ref develop`.
  ⚠️ Le code fusionné dans `develop` n'est PAS en production : `main` n'avance que
  par une fusion délibérée, qui exige une vérification préalable sur dev
  déclarée dans la PR (check `garde-promotion`, règle dure #10).
  Détail : [`docs/reference/environnements.md`](./docs/reference/environnements.md).
- **Les données sont lues AU BUILD**, jamais par le navigateur. Ne jamais
  appeler `api.vitrinedemocratique.com` depuis un composant client : c'est ce
  qui permet au site d'encaisser un afflux à coût nul.
- **Prouver, pas décrire.** Chaque bogue sérieux de ce projet a été trouvé en
  exécutant quelque chose, jamais en relisant. Une PR qui dit « vérifié » sans
  chiffre ni sortie de commande n'est pas vérifiée — et dire ce qui n'a PAS été
  vérifié est la section la plus utile.
  Guide : [`docs/reference/travail-avec-agents.md`](./docs/reference/travail-avec-agents.md).
- **No AI *authorship* on commits, but provenance is welcome** — never add `Co-Authored-By: Claude …` trailers or set an AI author/committer (that would credit a co-author in the Contributors graph). Documenting the tool is fine and encouraged via a provenance trailer **in French** `Assisté par : Claude Code (Opus 4.8)` (never the English `Assisted-by` default), which GitHub does not count as co-authorship. Hard rule #8; `includeCoAuthoredBy` is off in `.claude/settings.json`, and `garde-attribution` blocks authorship but lets provenance through on every PR.

- **A PR body reads in one minute** — 3 to 5 bullets, template sections answered in one line each; measurements, tables, test output and the investigation story go in the **linked issue**, not in the PR body (issues themselves stay as detailed as needed). This is gitflow *security*, not style: on 2026-08-12 a long PR was approved with « J'approuve mais j'ai pas lu. Trop long et incompréhensible » — the only human safeguard in the chain became decorative. An AI alone never reviews a PR either. Hard rule #9; no CI check enforces it.

  Three ways this rule gets missed even when you have read it:
  - **Editing an existing body does not inherit its length.** Answering a review or resolving conflicts means rewriting the body to format, not appending to what was there — a body that was already too long stays too long unless you cut it.
  - **No linked issue is not a licence to expand.** Some work has no issue (asked for out loud). The overflow then goes in a **PR comment**, never in the body — that is where a reviewer who asked for numbers looks, and it does not stand between the next reviewer and the diff.
  - **Check it, don't estimate it.** Before `gh pr create` / `gh pr edit`, run `gh pr view <n> --json body -q .body | wc -l`. Over ~50 lines including template headings, cut before publishing.

Full detail and rationale: [`AGENTS.md`](./AGENTS.md). To inspect Athena directly (read-only), see the R snippet in [`docs/reference/aws-backend.md`](./docs/reference/aws-backend.md).
