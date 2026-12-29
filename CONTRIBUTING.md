# Contributing to Flisk Code

Thanks for helping make Flisk Code better. The [roadmap](https://github.com/flisk-sh/code/issues/744) explains the work that is open, and the [good first issues](https://github.com/flisk-sh/code/issues?q=is%3Aopen+label%3A%22good+first+issue%22) are a good place to start.

## 1. Choose an issue

Check the issue's comments, assignees and existing pull requests before starting. Comment on the issue to say what you plan to tackle, so two people do not work on the same fix. For a bigger change or an unclear requirement, discuss the approach there first. Open an issue for a new bug and include reproduction steps.

## 2. Set up a checkout

Use macOS or Linux, Git, Node.js for the repository scripts, and Bun. Use the same **Bun 1.4.5** as [CI](.github/workflows/ci.yml): a different Bun version can produce different web bundles even when the source is unchanged. Install Bun from [its official site](https://bun.sh/docs/installation) and verify the version before building.

```sh
git --version
node --version
bun --version
git clone https://github.com/flisk-sh/code.git
cd code
git switch -c your-topic-branch
bun install --frozen-lockfile --ignore-scripts
bun test
```

The launcher runs on Bun; you need the development dependencies for the tests and web build. The install above matches CI and will fail if the lockfile is out of sync. Do not regenerate the lockfile as a workaround. The suite takes a few minutes; to focus on one test file while developing, for example:

```sh
bun test bin/args.test.ts
```

## 3. Try your change locally

Use a throwaway project and separate app data rather than a real repository or your existing Flisk Code data. From the checkout root:

```sh
project_dir="$(mktemp -d)"
data_dir="$(mktemp -d)"
FLISK_CODE_DATA_DIR="$data_dir" bun bin/flisk-code.ts --no-open "$project_dir"
```

Open the one-time launch link from your own terminal, not just the bare server URL. Keep the launch and approval links private. Check the part of the UI you changed; stop the launcher with Ctrl-C. No provider key is needed just to start the app. For an unattended local test of the agent and approval flow without a live provider, run:

```sh
bun bin/smoke.ts --mock
```

The mock smoke creates its own temporary project and removes it when it ends. See the [quickstart](docs/quickstart.md) for more about launching. Only mark real checks as passed in the [test matrix](docs/test-matrix.md) if you actually ran them; distinguish mock coverage from live tests.

## 4. Run the pull request checks

Before opening a PR, run these from the checkout root with the pinned Bun version. Fetch the default branch to obtain the current budget.

```sh
git fetch origin main
bun test
bun run typecheck
bun run budget
node scripts/check-budget.mjs --base origin/main
node scripts/check-invariants.mjs
bun scripts/build-astryx.mjs
git diff --exit-code -- app/web
```

- **Tests:** zero failures. If a test fails, run the failing file and reproduce the problem before changing the implementation. If a test times out on a busy machine, retry that file on its own; report the timeout and the retry result rather than ignoring it.
- **Typecheck:** TypeScript should exit without errors; address the reported diagnostics.
- **Budget:** every row should be `ok`. The base-branch version of the check uses the default branch's caps, as CI does.
- **Invariants:** fix any reported inconsistent source or decision-record references rather than removing the checks.
- **Web build:** if the rebuild changes committed web assets, review the diff and include the intended rebuilt files in the PR. Edit sources in `app/astryx/`, not their generated bundles. After staging the source and intended build results, rerun the build and diff check; there should be no unstaged differences under `app/web`.

The [CI workflow](.github/workflows/ci.yml) is the source of truth for the full set of hosted checks, including GEL's change-verification check and the conditional macOS build and test job. Do not claim a hosted or macOS check passed if you only ran the Linux checks.

## 5. Keep the project lean

The [budget file](budget/budget.json) sets hard limits on things like dependencies, source files and lines of code. Read the output of `bun run budget` before adding a dependency or growing a module. Prefer reusing existing code and APIs over introducing a runtime package.

A PR cannot raise its own cap to pass CI. Per [ADR-102](docs/adr/0102-budgets-in-budget-json.md), a cap rises only with an ADR accepted by the owner, in a separate PR that changes nothing else. That PR must be merged before work depending on the additional room can pass. Discuss any needed increase rather than weakening the checker.

## 6. Open your pull request

Follow the [organization's contributing guidelines](https://github.com/flisk-sh/.github/blob/main/CONTRIBUTING.md). Keep one topic per PR. Review and stage the intended files, then sign off your commit for the Developer Certificate of Origin:

```sh
git diff --check
git diff
# Stage just the files you changed with git add.
git diff --cached
git commit -s -m "Describe the change"
```

If you have permission to push branches in the upstream repository, push your topic branch with `git push -u origin your-topic-branch`. Otherwise follow the organization's fork workflow and push to your fork, keeping the upstream default branch available for the base-budget check. Never push a proposed fix straight to the default branch.

On GitHub, open a pull request from your topic branch into `flisk-sh/code:main`.

- Link the issue and explain what changed and why. Use a closing keyword only when you address the whole issue.
- Add or update regression tests for behavior changes.
- State the exact commands you ran and their results. Include screenshots for visible changes where useful, and say which checks were not run.
- Review your diff for unrelated edits, keys, private code and private links before pushing.

Wait for review and the required checks. Address review feedback on the topic branch; maintainers merge when the change is ready.

If you discover a vulnerability, follow [SECURITY.md](SECURITY.md) rather than opening a public report.
