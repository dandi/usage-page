# Agent instructions

- Always run `pre-commit` before committing and pushing changes
- Always bump the version in `package.json` appropriately when any file under `src/`, or `package.json` itself, is changed
- Leave a short description of the change or addition in the top `# Upcoming` section of the `CHANGELOG.md`; include the GitHub PR link at the end of each entry in the format `([#N](https://github.com/dandi/usage-page/pull/N))`
- Keep changelog entries concise: one sentence each, two at the very most. Say what changed and, where it is not obvious, why; leave implementation details, reasoning, and exhaustive lists of options or labels to the PR description
- PR titles should be human-readable and in the past tense; they should NOT use conventional commit style
- Use American English spelling everywhere (code, comments, UI text, changelog entries, and PR descriptions): "normalize" not "normalise", "color" not "colour", "behavior" not "behaviour"

## Skills

- `setup-chromatic` is installed from [con/skills](https://github.com/con/skills): `apm.yml` names its version and `apm.lock.yaml` pins the commit
- A fresh clone does not have it until `apm install --frozen` restores it into `.agents/skills/` and `.claude/skills/` (APM is the `apm-cli` package on PyPI); if that fails, report it rather than working as if the skill were loaded
- The skill's setup steps are already done here, but before changing `stories/`, `tests/chromatic/`, `configs/storybook/` or the Chromatic workflows, read its `templates/AGENTS-visual-snapshots.md` and `references/troubleshooting.md`; some names in them differ here (there is no `forEachViewport` or `configs/pages.ts`, and the Storybook workflow is `chromatic.yml`)
- The installed copies are generated and ignored by git: fix a skill in con/skills, then move the `ref` of `setup-chromatic` in `apm.yml` to a version or full commit SHA that includes the fix, run `apm install`, and commit both files; `analyze-duplicates` and `con-skill-conventions` come with it from the same commit and have no `ref` of their own
- All of `.claude/` is ignored, so to share a file from there, such as project settings, first replace `/.claude/` in `.gitignore` with `/.claude/*` and add an exception below it, such as `!/.claude/settings.json`
