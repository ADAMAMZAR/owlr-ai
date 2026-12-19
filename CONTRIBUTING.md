# Contributing to Owlr AI

A small reproduction, a correction to the setup instructions or a test for
an editor you use can all help. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Where to start

- [Search existing issues](https://github.com/JJordan0C/owlr-ai/issues) for
  the same behavior. If you find a match, add any new steps or environments
  that help reproduce it.
- [Report a bug or suggest a feature](https://github.com/JJordan0C/owlr-ai/issues/new/choose).
  For a larger change, describe the workflow first so others can discuss it.
- For a suspected vulnerability, follow the [security policy](SECURITY.md)
  before posting anything publicly.

Looking for a first task? These lists show open issues that nobody is assigned to:

- [Good first issues](https://github.com/JJordan0C/owlr-ai/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22)
- [Help wanted](https://github.com/JJordan0C/owlr-ai/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22help%20wanted%22)

To narrow a list to one area, add an area label such as `label:rust`,
`label:typescript` or `label:project-map` to the search, for example
[good first TypeScript issues](https://github.com/JJordan0C/owlr-ai/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22%20label%3Atypescript).
Read the discussion before you start and leave a comment, in case someone is
already working on it. [Make and test a change](#make-and-test-a-change)
covers the checks to run. To explore the editor views without a private
repository, [try a temporary two-folder workspace](docs/project-map.md#try-a-temporary-two-folder-workspace).

Use a small example project you can share. Remove credentials, listener
keys, private paths, prompts and proprietary code from examples and images.

## Start a branch

Every change to `main` goes through a pull request, including changes by
maintainers. Start each change from the latest `main`. Use a short branch
name such as `fix/replay-focus`, `feat/agent-filter` or `docs/windows-setup`.

**Contributors without write access** can [fork Owlr AI](https://github.com/JJordan0C/owlr-ai/fork)
and clone the fork. Replace `YOUR-USERNAME` with your GitHub username.

```sh
git clone https://github.com/YOUR-USERNAME/owlr-ai.git
cd owlr-ai
git remote add upstream https://github.com/JJordan0C/owlr-ai.git
git fetch upstream
git switch --no-track -c fix/replay-focus upstream/main
```

**Maintainers** can work in their clone of `JJordan0C/owlr-ai` directly.

```sh
git fetch origin
git switch --no-track -c fix/replay-focus origin/main
```

## Make and test a change

See [Build from source](docs/development.md#build-from-source) for prerequisites and
installation. You can run the tests without installing hooks in your account.
Use stable Rust and Node.js 22 to match the release checks.

For the CLI, hooks or listener, run from the repository root:

```sh
cargo test --locked
```

For the VS Code extension, run from the repository root:

```sh
cd vscode
npm ci
npm test
```

If a change crosses the [CLI and editor boundary](docs/architecture.md#how-the-two-halves-talk),
run both suites and try the affected workflow in a trusted local test
workspace. Record the editor, operating system and CLI and extension versions.
An installed CLI and extension can be on different releases.

Keep the change focused. Include a regression test for a bug when possible
and update the relevant instructions if the workflow changes. Edit the Rust
or TypeScript sources directly and leave generated builds and packages out
of the pull request.

## Write the changelog entry

If users will notice the change, add a short English bullet under
[Unreleased](vscode/CHANGELOG.md#unreleased) in the same pull request.
Describe the result for someone using Owlr. For example, “Opening a replay
keeps focus in the code editor when the Owlr panel is open.” For internal
work such as CI or test maintenance, explain in the PR why no entry is needed.
Leave version numbers and release dates for the release PR.

## Open a pull request

1. Review the diff and stage the relevant files. Use a short English commit
   subject with a prefix such as `fix:`, `feat:`, `docs:`, `test:` or `ci:`.
   For example, `git commit -m "fix: keep replay focus in the code editor"`.
2. Push the branch with `git push -u origin HEAD`. Open a pull request from
   that branch to `JJordan0C/owlr-ai:main`. Use the same convention for the
   PR title. Fill in the template with the reason, changelog decision,
   test results and any gaps. Link the issue if there is one.
3. Check the **PR tests** results for Linux, Windows, macOS ARM64 and macOS
   Intel. Each runs both suites. Push fixes to the same branch. If `main`
   advances, merge the latest `upstream/main` (or `origin/main` for maintainers)
   into your branch after fetching and push again to rerun the checks.
4. A maintainer checks the diff and changelog, then merges once the branch
   is up to date and all four checks pass. Maintainers can merge their own
   PRs without a second approver. Prefer **Squash and merge** with the PR
   title so each change is easy to find in the release history.

Merging a PR does not publish a release. Maintainers prepare a separate
[release PR](docs/development.md#marketplace-packages) and tag its merged commit.
