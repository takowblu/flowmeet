# Repository workflow

## Issue intake and prioritization

- Work on one GitHub issue per run. Inspect the open issues and have the coordinator and relevant specialists assess user impact, urgency, evidence, effort, and dependencies.
- Prioritize issues that strengthen Flowmeet as a trustworthy personal work memory: help a person capture what was said, retain what was decided, or identify content that needs confirmation.
- Record the priority rationale in the pull request. If the leading issue is ambiguous, blocked, or lacks a testable outcome, report that and stop instead of silently choosing another task.

## Branch and worktree safety

- Treat any pre-existing edits in the user's checkout as user work. Never discard, reset, stash, or include them by accident.
- Use a clean, isolated worktree for each issue. Create the issue branch from `develop`, named `codex/issue-<number>-<short-slug>`.
- Never commit to, push to, or merge into `main`. Open pull requests with `develop` as the base only.
- Do not start work unless the `develop` branch is available and the GitHub credentials support the required remote actions.

## GitHub connection method

- This repository's only supported development network path is `exec_command` with `sandbox_permissions: "require_escalated"`, using the credentials already configured in the ignored project `.env` file (`GIT_KEY` and `GIT_REPO_URL`). Check this configuration before reporting GitHub access as unavailable.
- Do not use sandbox network attempts as a fallback. If the outside-sandbox request is unavailable or blocked, stop and report the exact blocker.
- Load credentials into the process environment only. Never print, commit, place in command arguments, or persist the token in Git configuration, a remote URL, scripts, logs, or issue/PR text.
- Use the configured repository URL as the target; do not silently substitute another repository.

## Test-first implementation

- Before changing production code, add or update a focused test that captures the issue's expected behavior.
- Run that test and record that it fails for the expected reason. Then implement the smallest change that makes it pass.
- Run `npm test` before opening or updating a pull request. Add tests for regressions and preserve existing behavior unless the issue says otherwise.
- Use specialist agents only when their expertise materially helps; keep the team small and assign bounded review or implementation tasks.

## Pull request and integration

- Open a pull request from the issue branch to `develop`, link the issue, summarize the change, and include test results.
- Wait for the required CI checks. Inspect failures and fix them on the issue branch; do not merge while checks are failing, pending, or missing.
- After CI passes, merge the pull request into `develop`, as authorized by the project owner. Never change the pull request base to `main`.
- If CI, credentials, branch protection, or remote access is unavailable, stop before merging and report the exact blocker.

## CI

- Every pull request to `develop` or `main` must run `npm test` using the supported Node version.
- Keep workflow permissions read-only unless a documented requirement needs more.
