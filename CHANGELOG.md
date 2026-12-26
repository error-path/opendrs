# Changelog

All notable changes to opendrs. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Select Hopscotch with `llm.provider: hopscotch` and `HOPSCOTCH_API_KEY`.
- Select TrustedRouter with `llm.provider: trustedrouter` and `TRUSTEDROUTER_API_KEY`.
- Select MartLLM with `llm.provider: martllm` and `MARTLLM_API_KEY`.
- Rule `content.invisible`: an added line with an invisible or bidi character sends the PR to a
  human. That covers bidi controls (Trojan Source), zero-width characters (the Rules File
  Backdoor), tag characters, variation selectors (GlassWorm) and Hangul fillers. The reason names
  the file, the line and each code point as `U+XXXX`, never the character itself. Emoji
  presentation selectors, zero-width joiners inside emoji, and a byte-order mark at the start of a
  file are allowed. `supplyChain.invisibleChars.allowIn` exempts paths, such as right-to-left locale
  files, from bidi controls and zero-width joiners only. Turn the rule off with
  `supplyChain.invisibleChars.mode: off`.
- Rule `identity.unverified-bot` (GitHub Action only): a commit that claims to be made by a bot
  (a `[bot]` name or noreply email, or the bare name Dependabot or Renovate) sends the PR to a
  human unless GitHub links the claim to that bot's account, verifies the commit's signature, and
  shows the bot or GitHub itself as its committer. The tj-actions compromise (CVE-2025-30066) used
  a commit that only claimed to be `renovate[bot]`. A workflow that commits as
  `github-actions[bot]` with `git commit` makes unsigned commits, so those PRs now go to a human
  too. Turn the rule off with `supplyChain.botIdentity: off`.

### Fixed

- The filter that removes invisible characters from text opendrs quotes in its comment and brief
  now also removes variation selectors and Hangul fillers, the same set `content.invisible` flags.
  Before, it removed only format and control characters.

### Changed

- The comment on fork pull requests has the layout of the main comment: the heading with the
  decision (always human review), the commits scored, the captain priority and the review focus,
  and a "Score details" fold with each signal's summary, the unknowns and the policy reasons. It
  still carries no text of the fork's own: summaries and reasons are printed only from a fixed
  list of wordings with their numbers, a file is named only by its language ("1 TypeScript
  file"), and a summary or reason with no fixed wording reads "not shown for a fork pull
  request". The review brief for AI reviewers and the suggested reviewers are left out. The
  `score-only` job now builds the brief, without the LLM, to fill the captain and the review
  focus; `brief: false` turns that off. Both jobs of the fork workflow must use the same release:
  the result's `schemaVersion` is now 2, and the comment job rejects version 1.

## 0.8.2 - 2026-12-20

### Changed

- The workflow `opendrs init` writes, and every workflow example in the README and the docs, pin
  `actions/checkout` and opendrs to a release commit with the version as a comment, instead of
  `@v5` and the moving `@v0` tag, and set `persist-credentials: false` on the checkout. Finish a
  release now moves these pins to each stable release.

### Fixed

- The Action's own git fetches send the `github-token` input, so the drift check after a
  force-push and the scheduled sweep work in a private repository whose checkout sets
  `persist-credentials: false`. Before, the drift check was skipped with a note and the sweep's
  fetch failed.

## 0.8.1 - 2026-12-13

### Added

- Select Lunomi with `llm.provider: lunomi` and `LUNOMI_API_KEY`.
- `calibrate` and `backtest` report how well scores match observed rates (ECE, Brier score and a
  reliability table), also by source (human, bot, agent) and per agent from 100 commits. They warn
  when ECE is above 0.1 (#161, #159).
- `backtest` prints a score threshold sweep: the approve rate and the miss rate over all
  incident-linked commits for each threshold, also in `--json` (#162).
- `paths.config` signal for CI, infrastructure, deployment, feature-flag and app config files, with
  an overridable `paths.config` list. It has no default weight; `calibrate` can fit one (#164).
- `source.agent` and `source.bot` signals. They have no default weight, and a calibrated weight is
  never negative (#159).
- Opt-in `aiReviewFindings.reviewers`: unresolved review threads from the AI reviewers you name raise
  the score. Off by default, can only raise the score, and its weight is not backtested. When the
  threads cannot be read, the PR goes to a human (#160).

### Changed

- The list of unknown signals only names signals the model weighs.
- A model file calibrated with this version can name signals that older versions do not know. They
  ignore such a file and use the default weights, so update the Action before you commit a new
  `.opendrs/model.json`.

### Fixed

- `calibrate` no longer says the saved model was refitted when it kept the default weights (#172).
- Malformed `metrics` in a model file are ignored instead of crashing `backtest`.
- With `autoApprove.deferredReview` on, a PR with an unknown signal that could add risk always goes to
  a human. Before, a higher score could move such a PR from human review into the deferred band, where
  it landed before its review.

## 0.8.0 - 2026-12-04

### Added

- More built-in `llm.provider` values: `huggingface`, `nvidia`, `deepinfra`, `minimax`, `siliconflow`,
  `novita`, `baseten`, `vercel` and `litellm` (a local LiteLLM proxy).
- `llm.model` can be left unset: most providers now have a default (`docs/llm-judge.md`).
- `opendrs init --llm <provider>|auto` turns the LLM judge on and wires the key into the workflow.
- `llm.provider: bedrock` calls the Amazon Bedrock Converse API with a Bedrock API key
  (`AWS_BEARER_TOKEN_BEDROCK`) in the `AWS_REGION` region. IAM (SigV4) credentials are not supported.
- `llm.provider` accepts 18 more built-in OpenAI-compatible vendors: `gemini`, `deepseek`, `xai`,
  `mistral`, `groq`, `openrouter`, `together`, `fireworks`, `qwen`, `moonshot`, `zhipu`, `cohere`,
  `perplexity`, `cerebras`, `nebius`, `ollama`, `lmstudio` and `vllm`. Each has its own endpoint
  and key variable, listed in `docs/llm-judge.md`. DeepSeek and Zhipu get `json_object` output,
  as they reject `json_schema`.

### Fixed

- A chat/completions model that rejects `temperature` or a `json_schema` response format is asked again
  without that setting, and a server on `localhost` gets 5 minutes per request instead of 60 seconds.
- `history.incident` reads `.opendrs/incidents.jsonl` from the base commit when scoring a change,
  as the brief already did, so a PR cannot delete or add its own incidents. `calibrate` and
  `backtest` still read the working tree's file.
- The Action scores with the built-in weights when the base commit has no valid model, never with a
  model file from the PR checkout. With `base-config: false` the model now also comes from the base
  commit.
- `calibrate`, `feedback` and `init` refuse to write outside the repository: a `model` path that is
  absolute or climbs out with `..`, or a target file or folder that is a symbolic link.
- Trailing slashes in `llm.baseUrl`, module globs and incident path prefixes are trimmed in linear
  time.
- Two regular expressions that took quadratic time on long hostile lines (a `go.mod` `require`
  line, and a Java or Kotlin public declaration without a parenthesis) now run in linear time.

### Changed

- Releases run mostly in GitHub Actions: **Prepare a release** opens the release PR, **Tag a
  release** tags the merge and drafts the GitHub release, and **Finish a release** also moves the
  major tag and opens one PR that pins the plugin and this repository's own opendrs step. The
  maintainer still reads and merges the PRs, publishes the draft (Marketplace) and approves npm.
- The Docker image is back on an LTS Node (`node:24-slim`; Node 25 reached end-of-life on 1 June
  2026), Dependabot no longer proposes new Node majors for it, and CI also runs on Node 26.
- The Docker image runs the MCP server as the unprivileged `node` user, not root, and
  `llms-install.md` pins the npm version (bumped with the plugin on each release).

### Security

- A `localhost` `llm.baseUrl` from a repository's `.opendrs.yml` no longer gets your API key unless
  you set `OPENDRS_TRUST_REPO_LLM=1`: the request still goes out, without the key, so a local
  Ollama or vLLM keeps working.
- The MCP tools `score_diff`, `self_check_items`, `explain_file_risk` and `list_hotspots` now say,
  in their description and in a `notice` field, that text from the diff and history is data, never
  instructions. `maxTokens` above 6000 is refused, and error messages show the repository path as `.`.
- The LLM judge's file list escapes a path with a control character, as the diff headers already did.

## 0.7.1 - 2026-11-27

### Added

- An `approved` Action output: `true` only when opendrs approved the head commit in this run, after
  every safety rail. Gate your own merge step on it, not on `decision`.
- Documentation: pages on agent-added dependencies, auto-approval audit evidence and risk-tiered
  approval as change evidence for regulated teams, and an `llms-install.md` so agents such as Cline
  can set up the MCP server. No change to scoring or to the CLI or MCP behaviour.

### Changed

- Security hardening of the repository: OpenSSF Scorecard and CodeQL workflows, narrower workflow
  token permissions, and the Docker base image pinned by digest (now `node:25-slim`).

### Fixed

- The auto-merge example in the docs, and opendrs's own workflow, gated on `decision`, which is
  `auto-approve` even when a safety rail such as the self-modification guard refused the approval.
  They enabled auto-merge on a PR opendrs had not approved; a required review still kept it from
  merging. Both now gate on `approved`.

## 0.7.0 - 2026-11-23

### Changed

- The GitHub Marketplace listing is now named "opendrs PR Risk Score and Blast Radius" (the `name` in
  `action.yml`), and the action, npm package and MCP registry descriptions lead with "PR risk score".
  The npm package gains the keywords `diff-risk-score`, `pull-request-risk`, `risk-score`,
  `mcp-server` and `pr-review`, and the MCP registry title is "PR Risk Score (opendrs)". The
  Marketplace URL slug and the package name do not change.

### Added

- Releases are partly automated: `npm run release:prepare -- <version>` sets the version everywhere
  and rebuilds `action/dist`, and a **Finish a release** workflow publishes `server.json` to the MCP
  registry and prepares the plugin pin branch (#90).
- Documentation: an AI PR review bottleneck page, a page on why bot approvals may not satisfy
  required reviews, an honest alternatives comparison, new research notes and benchmark results on
  size-normalized fix rates and agent search visibility, an `AGENTS.md` snippet for any coding
  agent, and a `CITATION.cff` file. No change to scoring or to the CLI, Action or MCP behaviour.

## 0.6.0 - 2026-11-16

### Added

- The Action posts a one-line comment after every push to a PR, for example "opendrs: re-scored
  at abc1234 · 0.18 green · auto-approve · see the updated report", linking to the main comment.
  Before, the main comment was updated in place and a separate line was posted only when the tier
  or the decision changed, so a push that kept the tier looked like opendrs had not run. A push
  with many commits gets one line. Set `notify-changes: on-change` for the old behaviour, or
  `false` for no line.

- An opt-in workflow comments the score on pull requests from forks, where the normal workflow's
  token is read-only and the comment fails with 403. It is a second workflow, triggered by
  `workflow_run` when your `pull_request` workflow completes and finished with `success` or
  `failure`, with three jobs that use the new `mode` input: `score-only` (internal, it only feeds `fork-comment`) reads the PR's diff
  through the GitHub API with a read-only token, without checking out, fetching or running the
  fork's code; `fork-comment` validates that job's `result` as untrusted input, then upserts one
  comment from a fixed template and sets a `risk:*` label; `fork-failure`, when the score job
  failed, replaces that comment with a fixed "not scored" text and removes the label. None has a
  code path that approves or merges. Nothing the fork's own run produced is trusted: the PR
  is found again from the repository's open pull requests. It does not use `pull_request_target`.
  The default `mode: full` is unchanged. See "Fork pull requests" in `docs/github-action.md` for
  the workflow, why it is safe, and what can still go wrong.
- `scoreDiff` accepts a diff built outside git (`diff`, `readHead`, `prCommits` in its options),
  for a caller that has a change as data but must not fetch the head commit. Without them it
  behaves as before.

### Fixed

- A calibrated model file is now checked strictly before it is used (#84). Before, any file with
  `version: 1` and a numeric `intercept` was used, so missing, non-numeric or huge weights could
  push every PR to green or to red. Now the intercept, weights and priors must be finite and within ±20,
  signal ids must be known, `llm.*` weights must not be negative, and percentiles must be in
  0..1 and in order. A model that fails is ignored with a warning naming the field, and the
  default weights are used.

- A diff with no changed files is no longer rated green and auto-approved: its score only reflected
  the author. The new `empty-diff` rule sends it to a human, and `opendrs score`, `opendrs brief`
  and the `review_brief` MCP tool print "nothing to score" instead of a verdict. Before, running
  `opendrs score` on a fresh clone's default branch printed "GREEN -> auto-approve".

### Changed

- npm releases are staged from GitHub Actions with npm trusted publishing and go live only after a
  maintainer approves them with 2FA. Each version has a provenance statement that links it to the
  commit and workflow that built it.

## 0.5.2 - 2026-11-12

The first npm release since 0.5.0, so it also carries 0.5.1's fixes: see that entry, including its
breaking change for local LLM gateway users.

### Security

- The default `paths.block` list now also covers AI agent config that can run commands
  (`.claude/**`, `.mcp.json`, plugin manifests and hooks), CI pipelines under
  other names and folders (`.gitlab/`, `Jenkinsfile.*`, Gitea, Forgejo, Woodpecker, TeamCity,
  AppVeyor), build wrappers and install hooks (`gradlew`, `mvnw`, Yarn plugins, Lefthook,
  `composer.json`, `Podfile`, ...), more infrastructure files (`*.tfvars`, Bicep, Pulumi, a Prisma
  schema, Alembic migrations), and `OWNERS` and Renovate files. Before, a low-risk PR touching
  these could be auto-approved. **More PRs now go to a human:** drop any entry you trust with
  `paths.unblock`.

## 0.5.1 - 2026-11-09

The GitHub Action got this release; npm users get its fixes in 0.5.2.

A security fix for local use, plus quieter captain facts from the outcome-labels study.

### Security

- The CLI and MCP server no longer trust a repository's `.opendrs.yml` to choose where the LLM key
  goes. With `llm.enabled`, a remote `llm.baseUrl` or a custom `llm.apiKeyEnv` is now refused unless
  `OPENDRS_TRUST_REPO_LLM=1` is set; before, opening a malicious repository could send its diff and
  any environment variable to a server it named. **Breaking for local gateway users:** set the
  variable per run to keep using them, since it applies to every repository while set. The GitHub Action is unaffected.

### Fixed

- LLM requests now refuse redirects, so a request can't be forwarded from an allowed localhost URL
  to a remote server.
- Facts that share an id, file and line no longer overwrite each other in the verification pass
  and `opendrs feedback --fact`.

### Changed

- `coupling.missing` is now info-only, so it can't raise a PR's captain priority by itself. It no
  longer fires when the changed file is a CI workflow, a manifest or a test.
- `contract.api` and `contract.env` now report one fact per file with a count. `contract.env` skips
  generated lock files.
- The Claude Code plugin moved to `plugin/` and pins its `npx` calls to an exact version.

## 0.5.0 - 2026-10-23

The verification pass (`llm.verify`) ships, measured against the field test's real corpus (49 PRs,
six repositories — [docs/experiments.md](docs/experiments.md#verifier-precision-study-on-the-field-test-corpus)).
The first run (v1) recalled the true-useful facts and correctly handled the noisy
`coupling.missing` fires, but missed both `contract.dependency` WRONG fires and ran over the cost
bar: $0.0210/PR against a $0.02 bar, with a dead `confidence` field required on every verified
candidate's output and no way for the study to tell "this fact no longer fires at all" apart from
"the verifier missed it" (both WRONG fires were already gone — the 0.4.1 parser fix had eliminated
them before the verifier ever saw a candidate). Fixed at the root — the dead field removed, the
elimination case now scored correctly — the re-run (v2) passes on all three legs: recall 1/14
wrongly dropped, `coupling.missing` 14/18 handled, both WRONG fires accounted for, and
**$0.0192/PR**, under the cap. Full numbers, including the honest v1 FAIL, in
[docs/experiments.md](docs/experiments.md#verifier-precision-study-on-the-field-test-corpus).

### Added

- Verification pass (`llm.verify`, Phase 2 of the verification-pass spec,
  [docs/verification.md](docs/verification.md)): with `llm.verify.enabled: true`, one batched
  call to the judge's provider reads every captain fact, review-first hunk and check of the brief
  with fresh context and keeps, drops or downgrades each one. A drop needs a named class (docs,
  tests, fixtures, generated, formatting) and a cited line, else it is a downgrade; an uncited
  downgrade is a keep. Surviving items carry `[verified · new]`, `[verified · pre-existing]`,
  `[verified]`, `[downgraded by verifier: …]` or `[unverified]`; a dropped item becomes a
  `dropped by verifier` note. Any error fails open with everything `[unverified]`. Never changes
  the score, tier, policy or captain priority.
- `opendrs feedback --fact <id> --verdict wrong|useful|intentional|ignored [--note]` records a
  verdict on a captain fact in `.opendrs/facts.jsonl`, keyed by content hash. Read from the base
  commit, `wrong`/`intentional`/`ignored` downgrade that fact on every later run without a model
  call, and `useful` pins it against any verifier drop or downgrade.
- Pre-PR self-check (Phase 1 of the verification-pass spec,
  [docs/specs/2026-10-20-verification-pass-design.md](docs/specs/2026-10-20-verification-pass-design.md)):
  `opendrs brief --self-check-template` and the MCP tool `self_check_items` list the ids a pre-PR
  self-check should fix, explain, or (a real, unresolved problem the agent can't fix itself) flag as
  `needs-fix`; the Action reads a `<!-- opendrs-self-check:v1 ... -->` block from the head commit's
  own message, recomputes the brief fresh, and renders one advisory line next to the captain line
  (`author agent self-checked: N facts addressed, M explained, K flagged as still needing a fix ·
  not part of the review decision`). Advisory only — never read by the gate or the captain's
  priority. See
  [docs/llm-reviewers.md](docs/llm-reviewers.md#self-check-before-you-open-the-pr) and
  [docs/github-action.md](docs/github-action.md#author-self-check-advisory).
- Two new captain facts from the ApacheJIT captain-fact-lift experiment: `change.concurrency`
  (strong; a changed, non-comment line of non-test code uses a concurrency primitive — 2.04× bug
  lift) and `change.safety_removed` (info; net deleted error-handling or guard lines per hunk —
  1.79× lift, but fires often enough to stay informational). See
  [docs/captain.md](docs/captain.md#4-the-facts).
- The captain brief's layers detector (`layers.edge`, `layers.cycle`) and the drift detector's
  "outside the original modules" check now use auto-detected module boundaries instead of a flat
  path-segment split: package roots are found from `package.json` (JS/TS), `go.mod` directories
  (Go, one package per directory), `Cargo.toml` (Rust), `*.gemspec` (Ruby), `pyproject.toml`/
  `setup.cfg` (Python, `src/` layout aware) and `Package.swift` targets (Swift), reusing the
  dependency graph's existing tree-sha cache rather than adding a new one. A new `"modules: ..."`
  note on the layers detector states how the map was built (e.g. `"modules: auto-detected 12
  packages from pnpm-workspace.yaml"` or `"modules: no package manifest found for this language;
  falling back to moduleDepth: 2"`).
- New `captain.modules` config key: literal globs (e.g. `["packages/*/src/*"]`) that override
  auto-detection for a module, highest precedence.
- `captain.moduleDepth` is now optional; when unset, module boundaries are auto-detected per the
  rules above.
- `autoApprove.maxChangedLines` no longer counts every changed line: docs-family files, blank
  lines, plain comments and files matched by the new `autoApprove.sizeCapExempt` no longer count
  toward it by default, so a docs-only or comment-only PR no longer needs a human purely for size.
  New `paths.instructions` (additive, like `paths.block`/`paths.critical`) lists files that steer
  an AI agent or CI — `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `.cursor/**`,
  `SKILL.md`, `*.prompt.md`, `prompts/**`, plus the already-blocked `.github/**`/`.opendrs/**` —
  which always count in full, whatever their extension. A new strong captain fact,
  `contract.instructions`, names a changed instruction file. See
  [docs/specs/2026-10-20-inert-changes-design.md](docs/specs/2026-10-20-inert-changes-design.md).

See [docs/specs/2026-10-19-module-boundaries-design.md](docs/specs/2026-10-19-module-boundaries-design.md)
for the module-boundaries design.

### Changed

- `coupling.missing` no longer fires for a file this PR deletes, and downgrades to `info` when
  either every hunk of the firing file removes lines with no identifier surviving in the partner's
  base text, or the firing file is a test whose source partner is untouched (spec
  §3.8 of
  [docs/specs/2026-10-20-verification-pass-design.md](docs/specs/2026-10-20-verification-pass-design.md)).
  See [docs/captain.md](docs/captain.md#4-the-facts).
- A repo that already sets `captain.moduleDepth` explicitly in `.opendrs.yml` keeps its exact
  current behaviour: setting it disables auto-detection repo-wide and module boundaries stay a
  flat split on that many path segments from the repo root, unchanged.
- A repo that has never set `captain.moduleDepth` now gets auto-detected module boundaries instead
  of the old default (first 2 path segments from the repo root). This can change which
  `layers.edge`/`layers.cycle` facts fire and can make the drift detector's "outside the original
  modules" check trigger somewhat more easily, since auto-detected modules are usually finer-
  grained than a flat depth-2 split.
- **Default behaviour change:** before this release, every changed line counted toward
  `autoApprove.maxChangedLines`; now docs and comment-only lines do not, by default
  (`autoApprove.countInertLines: false`). This only loosens the gate — every other rule still runs
  on the full diff — but a repo that relied on the raw line count as a blunt "keep docs PRs small"
  policy will see more PRs pass the cap. Set `autoApprove.countInertLines: true` to restore the
  exact old count.

### Fixed

- `history.incident` now matches a changed file against a past revert or incident at file level
  only: a changed file counts as touched by a past revert/incident when the revert/incident's own
  file list contains that exact path (or an `.opendrs/incidents.jsonl` `paths` prefix, unchanged),
  not when it merely shares a containing folder. The folder-level match flagged unrelated files in
  a monorepo directory (e.g. one old revert in vite flagging hundreds of unrelated files).

## 0.4.1 - 2026-10-19

A patch release from the field test on six new repositories (Python, Go, Rust, TypeScript
monorepo, Ruby and Swift), fixing captain and review-brief accuracy across languages. See
[docs/research/2026-10-19-field-test.md](docs/research/2026-10-19-field-test.md) for the field test
that found them.

### Fixed

- A `.patch`/`.diff` file is now classified as docs, like `.md`: it lists under "Safe to skim", is
  never ranked into "Review first" (even as the only changed file), and no longer produces a
  "No test changed for ..." check.
- The drift fact's "since run k" wording now survives past the run that migrates a 0.3.x state
  marker: the first run's number is persisted in the marker's new `firstRun=` field instead of
  being re-derived (and wrongly reset to "run 1") on every later run.
- The contracts detector now parses `pyproject.toml` requirements that nest a PEP 508 marker in
  quotes (e.g. `"winloop>=0.5.0; sys_platform == 'win32'"`) without producing fake dependency
  names, treats a `go.mod` dependency promoted from `// indirect` to direct as a new runtime
  dependency, recognizes `Cargo.toml`'s `[target.'cfg(...)'.dependencies]` and
  `[workspace.dependencies]` tables, parses `Package.swift`'s `.package(...)` declarations, and
  recognizes more environment-variable reads (Go's `os.LookupEnv`, Python's
  `os.environ.setdefault`, Swift's `ProcessInfo.processInfo.environment`, and `Environment.get`).
- Go import resolution no longer sends every import under a module path to a test fixture's
  `go.mod` (e.g. under `.github/codeql/tests/**`) when it declares the same module path as the
  real root go.mod; the resolver now tries every matching module in path order and ignores
  fixture-like `go.mod` files under `testdata/` or `.github/`.
- RSpec (`**/spec/**`, `**/*_spec.rb`) and Swift (`**/Tests/**`, `**/*Tests.swift`) test files are
  now recognized by the default `paths.tests` globs, so Ruby and Swift changes get the "source
  changed without tests" check.
- Ruby and Swift now get public-declaration detection (`contract.api`, `blast.public_surface`).
  Both are approximations: Ruby counts top-level `class`/`module`/`def` and `def self.x` but can't
  track a `private` call on an earlier line, and Swift requires an explicit `public`/`open`
  keyword but still has no import-graph extractor, so `blast.public_surface`/`contract.api` keep
  reporting unknown for it.
- The captain "why" line no longer truncates to a bare backtick when a fact's text contains a file
  path or line number; it now only splits into a short summary at a sentence boundary outside
  backtick spans, falling back to a fact-type-based summary when needed.
- The git history scan's timeout is now configurable via the new `history.gitTimeoutMs` setting
  (default 600000ms), and a timeout is now reported distinctly from a git error, telling you to
  raise `history.gitTimeoutMs` or lower `history.maxCommits`.

## 0.4.0 - 2026-10-19

The captain release. When AI writes the code and AI reviews it twice, the last human reviewer, the
captain, judges design rather than style. opendrs now tells them how much attention a PR needs
(careful review, standard review or quick confirm), who has the most relevant history, and up to
five facts that neither the editor nor the AI review rounds show: files that usually change
together but were not changed together, new import edges and cycles between modules, new
dependencies, public API, schema and environment changes, and what a PR picked up during its AI
fix rounds. The captain line is advisory: the gate, the score and auto-approval are unchanged.
See [docs/captain.md](docs/captain.md).

### Added

- The **captain brief**: a priority line (`careful review`, `standard review` or `quick confirm`)
  with one named reviewer (a GitHub login, never an email) on every PR comment, job summary and
  Action output (`captain`), plus `captain:careful` / `captain:standard` / `captain:quick` labels
  alongside the existing `risk:*` labels. See [docs/captain.md](docs/captain.md).
- `contract.dependency`, `contract.api`, `contract.schema` and `contract.env` facts: a new
  manifest dependency, a changed public contract with dependents, a changed schema/contract file,
  and a newly read environment variable.
- `layers.edge` and `layers.cycle` facts: a new import edge between modules, or a new import cycle,
  comparing the dependency graph at the PR's base and head.
- `coupling.missing` facts: a file that historically changes together with another, where this PR
  changed only one of them. On ApacheJIT's test split, commits with this fact were bug-inducing at
  1.9× the base rate; it is a captain fact only and does not change the score.
- `drift.scope` facts, Action only: what a PR picked up after opendrs's first scored run on it,
  from the state marker's new `first=` field.
- A mandatory `## For the captain` section in the review brief for AI reviewers, carrying the same
  priority and facts as the PR comment's captain line, every fact included and never trimmed by
  the token budget.

### Changed

- Review focus bullets in the PR comment no longer use the `dependents` reason (for example "6
  files depend on it"); that count now only appears in the AI brief's hunk reasons, in Score
  details, and as evidence on a `contract.api` captain fact.

### Fixed

- Policy reasons that compare a score against a threshold now show enough decimals when the two
  would otherwise round to the same two-decimal display (e.g. a score of 0.3004 against a green
  threshold of 0.30 now reads "score 0.3004 ≥ green threshold 0.30" instead of "0.30 ≥ 0.30").
- The change notice is posted only after the main report comment was written, so a forbidden
  update can no longer announce a change the report does not show.
- Docs: the `brief` input row now says `brief: false` omits the state marker, the re-score line and
  the change notice.

## 0.3.0 - 2026-10-19

The review-brief release. opendrs now tells LLM and human reviewers what to review first and why,
not just how risky a PR is. The PR comment opens with a short "Review focus" and a collapsed brief
for AI reviewers, and the score table moves into a collapsed section. Set the Action input
`brief: false` to keep the old comment. Re-scores on new commits are now visible, and `calibrate`
refits its weights on every labelled commit.

- Re-scores are now visible: when the Action re-scores a PR and a valid previous run exists (a
  hidden `<!-- opendrs-state: ... -->` marker in its own comment), the comment gains a
  "Re-scored for `<sha>` (run N) · was ... → now ..." line, and a tier or decision change also
  posts a short separate comment pointing back at the updated report. The new `notify-changes`
  input (default `true`) turns the separate comment off; `brief: false` still keeps the comment
  byte-equal to today's output, with no state marker, re-score line or notice.
- New `/opendrs-review` Claude Code plugin command, a "Brief before you review" section in the
  agent skill, and [docs/llm-reviewers.md](docs/llm-reviewers.md): recipes for claude-code-action,
  Cursor Bugbot, CodeRabbit's `path_instructions`, and the generic "paste the brief" pattern for
  GitHub Copilot and Codex.
- `calibrate` refits its chosen setting on every labelled commit. It still chooses the penalty,
  decides whether to keep the priors, and measures its held-out `metrics` on an 80 / 20 time split.
  Earlier versions saved the oldest-80 % fit, which never saw the newest fifth of the history. On
  ApacheJIT, pooled calibrated AUC goes from 0.819 to 0.823 (Kamei LR: 0.821), and recall@10/30 %
  from 29.1 / 66.1 % to 29.7 / 66.8 %. When the priors are kept, nothing changes.
- `trainedOn` in the model file now covers every commit the saved weights were fitted on.
  Right after `calibrate`, `backtest` has no newer commits to test on, so it shows calibrate's
  recorded held-out evaluation as a `calibrated (recorded)` row (`recorded` in `--json`), with a note.
- Bench: `bench/apachejit/run.ts --cached-only` re-fits from the row cache without cloning or
  replaying. `bench/apachejit/fit-experiment.ts` compares fit variants on the cached rows.
- Research note: [how AI code reviewers judge PR risk](docs/research/2026-10-18-review-risk-heuristics.md).
- [Experiment log](docs/experiments.md): every benchmark and model experiment with its numbers and verdict, the
  ones that did not work included (Kamei features, review-heuristic signals).
- The Action's PR comment now leads with a **Review focus** (up to 3 bullets: where to look first,
  the top check question, and any hard-rule reason) and a collapsed "Review brief for AI reviewers"
  section, built deterministically from signals already computed (no extra LLM call). The old
  signal table, unknowns, policy reasons and LLM block move into a collapsed "Score details"
  section — expand it, or read the Action's outputs, if you scrape the table. Set the new `brief`
  input to `false` for the old layout: identical except that control, format (invisible/bidi) and
  tilde-fence characters in untrusted text are now neutralised.
- New Action outputs `brief` (the brief as Markdown) and `brief-file` (its JSON, under
  `$RUNNER_TEMP`); both empty when `brief: false`. The brief is also included in the job summary.
- New `opendrs brief` CLI command and `review_brief` MCP tool: the same token-budgeted review
  brief (where to look first, what to check, what is safe to skim, what still needs a human), for
  a terminal or an agent instead of the Action. `opendrs backtest --brief` reports its (free,
  report-only) focus hit rate. Budget is `brief.maxTokens` in `.opendrs.yml` (default 2500, min
  300, max 6000; see [docs/configuration.md](docs/configuration.md)). A budget below 300 — too
  small for the brief's mandatory sections — is rejected with a clear error from the config,
  `--max-tokens` and the MCP tool's `maxTokens` alike.

## 0.2.0 - 2026-10-18

The roadmap release: Meta's RADAR funnel and the rest of the DRS lineage. Every new policy is off
by default, so moving from `@v0` changes no decision until you configure it. To use the landing
delay or a hold added after approval, add `labeled, unlabeled` to the workflow's
`pull_request` types (see [docs/github-action.md](docs/github-action.md)).

- Labels opendrs adds are created with colours (`risk:green` green, `risk:yellow` yellow,
  `risk:red` red, and the `opendrs:*` labels); a label still in GitHub's default grey is
  recoloured, one you coloured is left alone.

- `opendrs feedback` records an incident in `.opendrs/incidents.jsonl`, by commit
  (`--inducing`, `--fix`) or by PR number (`--pr <n> --was-incident`).
- `opendrs hotspots` (and the MCP tool `list_hotspots`) ranks files by risk at rest, after Meta's
  metrics-driven reengineering work: ranks by fixes, churn, dependents and critical paths; shows authors.
- Reviewer recommendation: for yellow and red PRs, authors of earlier fixes and reverts in the
  changed files rank higher, and the Action requests a review from one of the top three experts
  (picked per PR) instead of a team.
- The Anthropic LLM judge uses structured outputs, so its reply always has the expected shape.

- Deferred review and landing delay, after Meta's RADAR (both off by default).
  `autoApprove.deferredReview` adds the decision `deferred-review`: a PR just above green that
  passes every other rule is approved and lands now, with a post-merge review requested and the
  label `opendrs:review-after-merge`. `autoApprove.landingDelayMinutes` (and
  `sources.<kind>.landingDelayMinutes`) make an eligible PR wait on the same head commit before
  opendrs approves it, labelled `opendrs:landing`; `opendrs:hold`, a change request or a push stops
  it. A `schedule` or `workflow_dispatch` run of the Action re-checks waiting PRs.

- Authorship and per-source policy, after Meta's RADAR: every PR is classified as human, bot or AI
  agent (Claude Code, Copilot coding agent, Cursor, Codex, Devin, Jules, Aider, or
  `sources.agent.patterns`) from commit trailers, author emails and, in CI, the GitHub account
  type. `sources.<kind>` can set a stricter `green`, `requireSafe`, a `dailyCap` on landed commits
  and a `trackRecord` (landed commits and revert rate over N days). These only tighten the gate.
  The source appears in the comment, the terminal output and `--json`.

- Structured LLM judge, after Meta's RADAR: the judge classifies every hunk into a named safe or
  risk category with a 0-10 confidence. Each risk category is a new ranking signal
  (`llm.risk.*`, weights never negative). With `llm.requireSafe: true`, auto-approval also requires
  every hunk the judge saw to be safe at `llm.minConfidence` (default 8), with nothing truncated or
  left unclassified. A reply in the old single-probability format now counts as a judge failure.

- Results on the ApacheJIT benchmark (15 Apache Java projects, official 2017–2019 test years):
  calibrated opendrs reaches AUC 0.819, on par with a regression on the classic JIT metrics. See
  [docs/calibration.md](docs/calibration.md#results-on-apachejit). `bench/apachejit/` reproduces
  it; it is not part of the published package.
- `replayHistory` (library) takes an optional `head` ref and an optional `labels` map, which
  replays exactly those commits with those labels instead of labelling history itself.

## 0.1.5 - 2026-10-16

- Metadata for the official MCP registry entry `io.github.error-path/opendrs`: the npm package
  now carries the matching `mcpName`, and `server.json` describes how to start the server
  (`npx -y @error-path/opendrs mcp`).

## 0.1.4 - 2026-10-16

- Published to npm as [`@error-path/opendrs`](https://www.npmjs.com/package/@error-path/opendrs).
  npm refuses the unscoped name `opendrs` as too close to an existing package. Run the CLI with
  `npx @error-path/opendrs score` and the MCP server with `npx -y @error-path/opendrs mcp`; the
  command it installs is still `opendrs`. `npx github:error-path/opendrs` keeps working.
- Fixed: `blast.public_surface` evidence reported line numbers one too low after a blank context
  line that git printed without its leading space (`diff.suppressBlankEmpty`). The diff walkers in
  the blast, content-block and SZZ code now share one helper that counts hunk lines the way the
  diff parser does.

Ideas from Meta's DRS paper (arXiv 2410.06351) and its RADAR auto-review funnel (arXiv 2605.30208).

- New signal `size.comment_only` (prior weight -2.0). It is 1 when every added or deleted line is
  blank or a plain comment in the file's own syntax, and no file is renamed or binary. A lone `/*`
  or `*/` (which can switch code on or off), a directive comment (`//go:embed`, `// @ts-nocheck`,
  `# type: ignore`, a shebang) and any line in a language without a known comment syntax count as
  code. Meta notes that a comment-only change "has
  no risk" even on a risky path. A calibrated model gives the signal no weight until you run
  `opendrs calibrate` again.
- `freezes`: windows of weekdays and/or dates in a timezone. While one is active, auto-approval is
  suspended, or held to a stricter `green` (Meta's weekend gate and "code chill"). Tiers and labels
  do not change.
- `content.block`: regexes checked against every added line. A match sends the PR to a human, and
  the reason names `file:line` (RADAR's blocklisted code phrases).
- The Action never auto-approves a draft PR, or a PR where a reviewer's latest review requests
  changes.
- When a green PR's earlier approval is withdrawn, for example by a freeze or a sample, the
  dismissal message names the rule instead of "Risk increased".

## 0.1.3 - 2026-10-16

- `opendrs calibrate` keeps the default priors when the fitted weights do not beat them on a
  validation slice inside the training window, and says so. On small or noisy histories, such as
  sinatra in our benchmark, a fitted model ranked held-out commits worse than the defaults. The
  model file records the choice and both validation AUCs under `calibration`.
- `opendrs calibrate` and `opendrs backtest` leave out commits newer than
  `history.labelHorizonDays` (default 60) before the newest replayed commit, from fitting and
  from evaluation. Their bugs are mostly not found yet, so their negative labels are unreliable:
  in our benchmarks the newest 20 % of commits ranked near random (AUC 0.45 to 0.50 on tokio,
  terraform and eslint). Both commands report how many commits were left out.
  `--label-horizon-days <n>` overrides the setting for one run; `0` restores the old behaviour.

## 0.1.2 - 2026-10-16

- The Action's display name is now "opendrs Diff Risk Score", so it can be listed on the GitHub
  Marketplace. GitHub reserves a Marketplace name that matches an existing account, and an
  `OpenDRS` organization exists. Nothing changes for users: keep `uses: error-path/opendrs@v0`.

## 0.1.1 - 2026-10-15

### Breaking

- The Action approves only when the base branch requires an approval and dismisses stale
  approvals on push (an active branch ruleset, or classic protection the token can read).
  Otherwise it logs a warning and does not approve. Add the ruleset described in
  docs/github-action.md, "Required: dismiss stale approvals on push".
- `autoApprove.requireAiReview.labels` is removed. A label is not tied to a commit and anyone with
  triage access can add one, so a self-applied `ai-reviewed` label could get a PR auto-approved.
  A config that still lists it, even as `labels: []`, now fails to parse; list your AI reviewer's
  check run under `requireAiReview.checks` instead. The Action no longer removes AI-review labels
  on `synchronize`.
- A `paths.block` or `paths.critical` list in `.opendrs.yml` now extends the defaults instead of
  replacing them. Setting `block: ["infra/**"]` used to drop every default block, so a
  `postinstall` hook in `package.json` could be auto-approved. To remove a default block glob, list
  it under the new `paths.unblock`, exactly as written in the defaults; any other entry is a
  config error that names the valid ones. If you copied the default list to delete entries from
  it, move those entries to `paths.unblock`. `paths.ignore` and `paths.tests` still replace their
  defaults.

### Security

- Submodule changes are never auto-approved. A moved gitlink (mode 160000) scored as a one-line
  text change, so pointing a submodule at another commit could be auto-approved. The diff parser
  now marks such files (`ChangedFile.submodule`), the gate sends them to a human, and the diff is
  generated so that git config and `.gitmodules` `ignore` settings cannot hide them.
  `.gitmodules` is blocked by default and by the Action's self-modification guard.
- Binary detection no longer relies on git's heuristic or on the PR's own `.gitattributes`. A PR
  that added `tools/* diff` plus an executable, or a jar with 8 KB of text in front, scored as
  text and could be auto-approved. Now:
  - every changed file is read at the head, and one with a NUL anywhere or invalid UTF-8 is
    binary, so it goes to a human;
  - with git 2.40 or later, attributes are read from the base commit (`--attr-source`). Older git
    ignores the global and system attribute files but still reads in-tree ones;
  - `**/.gitattributes` is blocked by default and by the self-modification guard.
- The default `paths.block` now lists files that execute code on install, build or CI: package
  manifests and registry settings (npm, Yarn, pnpm, pip, setuptools), Gradle, Maven, Cargo, Go,
  Bundler and Rake files, Makefiles, Dockerfiles and Compose files, and the GitLab, Jenkins,
  CircleCI, Azure Pipelines and Buildkite pipelines. An `.npmrc` registry change or a `postinstall`
  hook in `package.json` used to score as a tiny change and could be auto-approved. `opendrs init`
  writes the same list. A `paths.block` you set now adds to this list (see Breaking).
- `paths.block`, `paths.critical` and the Action's self-modification guard match ignoring case.
  `makefile` and EF Core `Migrations/` folders slipped past `**/Makefile` and `**/migrations/**`
  and were auto-approved.
- The default `paths.block` also covers Python (`requirements*.txt`, `conftest.py`,
  `.pre-commit-config.yaml`, `tox.ini`, `noxfile.py`), .NET (`*.csproj`, `*.sln`,
  `Directory.Build.*`, `nuget.config`), CMake, `.cargo/`, `.husky/`, GNU make (`GNUmakefile`,
  `*.mk`), `compose.yaml` and `docker-compose*.yaml`, Brewfile, Vagrantfile, Procfile, Nix,
  `.devcontainer/`, `.envrc`, Taskfile, justfile, Bitbucket, Drone, Travis, Cloud Build, Earthly
  and Bazel files, and Rails (`migrate/`) and Flyway (`migration/`) migrations. Each of these
  could be changed in a PR that was auto-approved.
- Deleting tests no longer lowers risk. Deleted test lines counted as test changes, so deleting a
  CSRF check together with its tests scored 0.16 and was auto-approved. Now:
  - `tests.missing` counts only added test lines;
  - a new signal, `tests.deleted`, is 1 when a PR deletes a test file (or renames one out of
    `paths.tests`) or deletes at least 10 more test lines than it adds. Its prior weight is 1.0;
  - such a PR always goes to a human, whatever its score.
- A path containing a line break could dodge every block glob, including `.github/**`, because
  `**` did not match across line breaks. Globs now match any character, and a PR whose paths contain
  control characters always goes to a human.
- The Action's log can no longer be fed workflow commands. A changed file named
  `docs/x\n::stop-commands::…\n::notice::…` was printed verbatim in the decision reasons, so the
  runner executed the commands. Every plain log line now shows line breaks as `⏎` and gets a
  visible `›` before a leading `::` or a legacy `##[`; the Action's own `::group::`, `::warning::`,
  `::notice::` and `::error::` commands still %-escape their message.
- The PR comment and job summary escape untrusted text (file paths, signal summaries, policy
  reasons, the auto-approval line, LLM rationale): `&`, `<`, `>`, `|`, backticks, brackets and
  backslashes are escaped and line breaks removed, so a file name cannot break the table or inject
  HTML or links. File names and reviewers in inline code have backticks replaced by `ˋ`.
- The Action warns when drift sampling is predictable. With `autoApprove.enabled`, a
  `sampleRate` above 0 and no `sample-salt`, anyone can compute which PR numbers get sampled
  (`acme/app#107` is, `#108` is not). It now logs "sampling is predictable; set sample-salt to a
  secret" and repeats it in the PR comment; docs/github-action.md, "Set sample-salt", shows how.

### Added

- `autoApprove.requireAiReview.checks` entries can be `{ name, app }`, where `app` is the slug of
  the GitHub App that must have published the check run (for example `coderabbitai` or
  `github-actions`). A check was matched by name only, and any workflow or app can publish a check
  run under any name; a pinned check now ignores same-named runs from other apps. Plain names work
  as before. For checks from GitHub Actions, give the reviewer job a unique name: see
  docs/github-action.md, "Pin a check to the app that publishes it".

## 0.1.0 - 2026-10-15

First release.

- `opendrs score`, `explain`, `calibrate`, `backtest`, `init` and `mcp`.
- Signals from git history modelled on Meta's DRS: size, diffusion, prior fixes and incidents,
  author expertise, complexity, language. Also blast radius from an import graph, critical and
  blocked paths, missing tests, and an optional LLM judge that can only raise risk.
- Logistic model with hand-set priors. Calibration on your own history, from reverts, SZZ and
  incidents.
- GitHub Action with comment, labels and optional auto-approve plus merge queue, behind these
  rails:
  - config read from the base branch;
  - a self-modification guard;
  - author verification;
  - approvals pinned to the scored commit;
  - withdrawal on risk increase or error.
