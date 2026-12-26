---
title: "GitHub Action to risk-score and auto-approve PRs"
description: "Comment a 0-1 risk score on every PR, label it green, yellow or red, and auto-approve low-risk PRs. Workflow YAML, inputs and permissions."
---

# The opendrs GitHub Action

The Action is free and needs no LLM or API key (the [LLM judge](llm-judge.md) is optional). It
scores each pull request, upserts one PR comment, sets a `risk:green`,
`risk:yellow` or `risk:red` label, writes the job summary, and sets the outputs `score`, `tier`
and `decision`. When you enable it, it also approves low-risk PRs and turns on auto-merge or adds
them to the merge queue.

## Minimal workflow (comment-only)

{% raw %}
```yaml
name: opendrs
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]
concurrency:
  group: opendrs-${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: read
  pull-requests: write
  checks: read
jobs:
  opendrs:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: error-path/opendrs@70d3c9b72360269a05715d53aa490770773134bd # v0.8.2
        id: opendrs
```
{% endraw %}

Both actions are pinned to a release commit, with the version in a comment, as in every example on
this page; Dependabot can keep the pins current. `@v0` also works, but it is a moving tag that
follows the latest 0.x release, so whoever can move it decides what runs with your token: pin a
commit for any workflow that approves or merges.

`persist-credentials: false` keeps the job's token out of `.git/config`. opendrs needs no stored
git credentials: it calls the GitHub API with the `github-token` input, and its own git fetches
send that token too. Those are the drift check's fetch of an earlier scored head after a
force-push, and the [sweep](#deferred-review-and-landing-delay)'s fetch of each PR, so both work
in a private repository. Releases up to 0.8.1 do not send the token with these fetches: with
them, keep the checkout's stored credentials in a private repository, or the drift check is
skipped after a force-push and the sweep fails.

`fetch-depth: 0` is required. opendrs reads past commits (authors, earlier fixes and reverts),
computes the merge-base of the PR, and reads the config from the base commit. With a shallow clone
the job fails with "Base commit ... is not in the checkout".

The comment now leads with a **Review focus** summary (at most 3 bullets) and a collapsed
"Review brief for AI reviewers" section; the signal table, unknowns, policy reasons and LLM block
move into a collapsed "Score details" section. If you scrape the table, expand that section or use
the outputs instead; `brief: false` keeps the old layout exactly.

Keep the `concurrency` block. A push cancels the run still scoring the previous head, so an old
run cannot approve or merge a commit it did not score. The Action also re-reads the PR head before
approving, and passes the scored commit as `expectedHeadOid` when it enables auto-merge or
enqueues, so GitHub refuses to enable either if the head already moved. Neither stops a commit
pushed after the approval from merging on it; that needs the branch ruleset described in
[Required: dismiss stale approvals on push](#required-dismiss-stale-approvals-on-push).

Run it on `pull_request`, never on `pull_request_target`. A `pull_request_target` run uses the
base branch's workflow with a write token and the repository's secrets, even for fork PRs, and
opendrs checks out and reads the PR's code. opendrs scores on events that carry a
`pull_request` payload, and sweeps delayed PRs on `schedule` and `workflow_dispatch` (see
[Deferred review and landing delay](#deferred-review-and-landing-delay)); do not add
`merge_group` or `push` triggers to this workflow. To comment on fork PRs, add the separate
opt-in workflow in [Fork pull requests](#fork-pull-requests); it does not use `pull_request_target`
either.

## Inputs and outputs

| Input | Default | Meaning |
|---|---|---|
| `github-token` | {% raw %}`${{ github.token }}`{% endraw %} | Token for the REST and GraphQL APIs. |
| `base-config` | `true` | Read `.opendrs.yml` and the model from the PR's base commit. Leave it on. When `false`, the `llm` and `aiReviewFindings` sections, the `model` path and the model file itself still come from the base commit, so a PR cannot send the LLM key to its own `llm.baseUrl` or export another secret through `llm.apiKeyEnv`. |
| `llm-api-key` | empty | Exported as `llm.apiKeyEnv`, or the [provider's own variable](llm-judge.md#providers) such as `ANTHROPIC_API_KEY` or `GEMINI_API_KEY`. Used only when `llm.enabled`. |
| `comment` | `true` | Create or update the PR comment (found by the `<!-- opendrs -->` marker). A landing delay needs it: the comment records when the head commit became eligible. |
| `labels` | `true` | Set the risk label, and (when `captain.enabled`) one of `captain:careful`, `captain:standard` or `captain:quick`, and remove stale ones. opendrs creates its labels (`risk:*`, `captain:*`, `opendrs:landing`, `opendrs:hold`, `opendrs:review-after-merge`) with their own colours and descriptions, and recolours one GitHub auto-created in default grey; a colour you chose is kept. |
| `sample-salt` | empty | **Set it when auto-approval is on**, to a secret such as {% raw %}`${{ secrets.OPENDRS_SAMPLE_SALT }}`{% endraw %}. Without it, sampling is predictable: see [Set sample-salt](#set-sample-salt). The drift sample (`autoApprove.sampleRate`) is keyed by repository, PR number and this salt, so pushing another commit does not re-roll it. |
| `brief` | `true` | Build the review brief and fold it into the PR comment (a **Review focus** summary plus a collapsed "Review brief for AI reviewers" section), the `brief`/`brief-file` outputs, and the job summary. `false` restores today's comment layout byte for byte, leaves `brief`/`brief-file` empty, and omits the hidden state marker, the re-score line and the change notice: see [Re-scoring on new commits](#re-scoring-on-new-commits). |
| `mode` | `full` | `full` is everything on this page: score, comment, label and reconcile the approval on a `pull_request` event. `fork-comment` and `fork-failure` are the jobs of the opt-in [fork workflow](#opt-in-comment-the-score-on-fork-prs) and run on a `workflow_run` event only; none can approve or merge. `score-only` is internal: the first job of that workflow, which only feeds `fork-comment`. Set it only as the example workflow does, never on its own. |
| `result` | empty | `fork-comment` mode only: the `result` output of the `score-only` job. It is validated as untrusted input before anything is written. |
| `notify-changes` | `every-push` | After each push, post a one-line comment with the new score at that commit and a link to the updated report. `on-change` posts it only when the tier or the decision changed (the earlier behaviour). `false` keeps the re-score line in the main comment but skips the extra comment; `true` means `every-push`. Needs `brief` and `comment` to both be true. |

| Output | Values |
|---|---|
| `score` | 0 to 1, four decimals |
| `tier` | `green`, `yellow`, `red` |
| `decision` | `auto-approve`, `deferred-review`, `waiting-ai-review`, `human-review` (the policy decision, even when approval is disabled or a landing delay is still running) |
| `approved` | `true` when opendrs approved the head commit in this run (every safety rail passed), otherwise `false`. Gate your own merge step on this, not on `decision`. Empty when nothing was scored. |
| `captain` | `careful`, `standard` or `quick`: how much attention the captain brief says this PR needs. Empty when `captain.enabled` is false or `brief: false`. See [the captain brief](captain.md). |
| `brief` | The review brief as Markdown (empty when `brief: false`) |
| `brief-file` | Path to the review brief as JSON, under `$RUNNER_TEMP` (empty when `brief: false`) |
| `result` | `score-only` mode only: the fork PR's score as one line of JSON for the `fork-comment` job. Not set when there is no fork PR to score. |

In `score-only` and `fork-comment` mode only `score`, `tier` and (for `score-only`) `result` are
set.

Use the outputs in later steps, for example to request a reviewer on red PRs:

{% raw %}
```yaml
      - if: steps.opendrs.outputs.tier == 'red'
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
        run: gh pr edit "$PR" --add-reviewer my-org/oncall
```
{% endraw %}

## Permissions

| Permission | Needed for |
|---|---|
| `contents: read` | checkout |
| `pull-requests: write` | comment, labels, approve, dismiss, and reading review threads (`aiReviewFindings`, for which `read` is enough) |
| `checks: read` | reading which AI-review checks passed (`autoApprove.requireAiReview.checks`) |
| `contents: write` | enabling auto-merge or adding to the merge queue |
| `issues: write` | only if the `risk:*` labels do not exist yet and label creation fails with 403 |

When a call returns 403 the Action logs a `::warning::` with the cause and carries on; it fails
the job only on operational errors (scoring, git, invalid config, non-permission API errors).
Before it fails, it dismisses its own approval on the PR and disables auto-merge and the merge queue
entry, so an error never leaves an earlier approval in force.

## Repository settings for auto-approval

1. **Settings > Actions > General > Workflow permissions:** enable *Allow GitHub Actions to create
   and approve pull requests*. Without it the approval returns 403 and the Action logs a warning.
2. **Settings > General > Pull Requests:** enable *Allow auto-merge* if you use
   `mergeMethod: auto-merge`, or as the fallback for `queue`.
3. **A branch ruleset on the base branch that requires one approval and dismisses stale
   approvals (required).** See below. opendrs checks it before every approval and does not
   approve without it. opendrs's approval counts as the required approval.
4. **Recommended:** in the same ruleset, require the status checks you trust (tests, your AI
   review). opendrs cannot verify which checks you require, because a job's check name depends on
   your workflow. You can also require the opendrs job's check, but know what it proves: the job
   succeeds whatever the decision, including `human-review` on a red PR, and fails only when
   opendrs itself errors. So a green opendrs check means opendrs ran, not that the PR was eligible
   for auto-approval. What keeps an ineligible PR from merging without a person is the required
   approval in step 3, because opendrs approves only eligible PRs.

If you require review from code owners, opendrs cannot satisfy it, because the bot is not a code
owner. For this and the other reasons GitHub ignores a bot's approval, see
[Why a bot approval does not count as a required review](bot-approval-required-reviews.md).

### Set sample-salt

`autoApprove.sampleRate` sends a share of the PRs that would be approved to a human anyway. Which
PRs is decided by a hash of the repository, the PR number and the `sample-salt` input. **With the
default empty salt, anyone can compute it**: for example, that `acme/app#107` is sampled and
`#108` is not, and so open a risky PR when the next number is one that will not be sampled. Store
a random secret and pass it:

{% raw %}
```yaml
      - uses: error-path/opendrs@70d3c9b72360269a05715d53aa490770773134bd # v0.8.2
        with:
          sample-salt: ${{ secrets.OPENDRS_SAMPLE_SALT }}
```
{% endraw %}

While `autoApprove.enabled` is true, `sampleRate` is above 0 and no salt is set, every run logs the
warning "sampling is predictable; set sample-salt to a secret" and repeats it in the PR comment.

### Required: dismiss stale approvals on push

An approval belongs to a commit, but GitHub keeps it in force after a new push unless the branch
dismisses it. Without that, someone with write access can get commit A approved with auto-merge
on, push commit B, and cancel the opendrs run for B (or merge before it ends): B then merges on
A's approval. The `concurrency` block and the head check do not prevent this, because the run that
would withdraw the approval never finishes.

So before approving, opendrs reads the base branch's rules (`GET /repos/{owner}/{repo}/rules/branches/{branch}`)
and approves only when an active `pull_request` rule requires at least one approval and dismisses
stale approvals on push. Failing that, it accepts classic branch protection with the same two
settings (`GET /repos/{owner}/{repo}/branches/{branch}/protection`). Reading classic protection
needs *Administration: read*, which the default `GITHUB_TOKEN` does not have, so with the default
token only a ruleset can be verified. When neither confirms it, opendrs does not approve, logs a
`::warning::` naming the settings, and says so in the PR comment. A 403 or 404 counts as not
verified.

To set it up:

1. Open **Settings > Rules > Rulesets** and choose **New ruleset > New branch ruleset**.
2. Name it, for example `default branch`, and set **Enforcement status** to **Active**.
3. Under **Target branches**, choose **Add target > Include default branch** (or the branch your
   PRs merge into).
4. Leave **Bypass list** empty, or add only people you would trust to merge without review.
5. Enable **Require a pull request before merging**, and in its options:
   - set **Required approvals** to at least `1`;
   - enable **Dismiss stale pull request approvals when new commits are pushed**.
6. Recommended: enable **Require status checks to pass**, and add your test and AI-review checks
   and the opendrs job's check (named after the job, for example `opendrs`).
7. Click **Create**.

Then re-run the opendrs job or push a commit. The job log line `Not approving: could not confirm that ...`
means the ruleset is missing, inactive, does not target the base branch, or lacks one of the two
settings in step 5.

Events caused by `GITHUB_TOKEN` do not start new workflow runs. If the merge must trigger
workflows (for example a deploy on push to `main`), pass a GitHub App token as `github-token`.

## Merge queue

With `mergeMethod: queue` the Action calls `enqueuePullRequest` when the base branch has a merge
queue, and falls back to `enablePullRequestAutoMerge` (with a notice) when it does not.

To set up a queue: add a branch ruleset for the default branch with *Require merge queue*, and add
`merge_group` to the triggers of the workflows that run your required checks (your CI, not the
opendrs workflow). Give the opendrs job `contents: write`.

GitHub's docs say the built-in `GITHUB_TOKEN` cannot add pull requests to a merge queue
([GitHub](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/automating-dependabot-with-github-actions)).
To enqueue, pass a GitHub App token or a personal access token with merge permission as the
`github-token` input, as opendrs's own workflow does with a GitHub App
([`opendrs.yml`](https://github.com/error-path/opendrs/blob/main/.github/workflows/opendrs.yml)).
With the default token, the approval stays and the Action logs a warning when enqueueing fails.

If enabling auto-merge or enqueueing fails (for example "Pull request is in clean status", or
auto-merge is not allowed), the approval stays and the Action logs a warning.

## What the Action will never approve

Approval needs all of these:

- `autoApprove.enabled: true` in `.opendrs.yml` **on the base commit**;
- the policy decision is `auto-approve` or `deferred-review`, and any landing delay has run
  (see [Deferred review and landing delay](#deferred-review-and-landing-delay));
- the PR does not add, change, delete or rename `.opendrs.yml`, `.opendrs/**`, `.github/**`,
  `action.yml`, `action.yaml`, `action/**`, or the configured model file. This guard is in code
  and no configuration turns it off;
- the PR is not from a fork;
- the base branch requires an approval and dismisses stale approvals on push (see
  [Required: dismiss stale approvals on push](#required-dismiss-stale-approvals-on-push)).

When any of these stop holding on a later push, the Action dismisses its own earlier approval and
also disables auto-merge and removes the PR from the merge queue. It identifies its approvals by
the `<!-- opendrs-approval -->` marker and the token's own user (`github-actions` and
`github-actions[bot]` count as the same account; when the token cannot read its own login, only
`github-actions[bot]` with the marker counts), and never touches anyone else's review. Auto-merge is only
turned off when opendrs had an approval to withdraw, so auto-merge a person enabled stays on. A
PR that changes the opendrs config, the model or the workflows always needs a human.

### Author identity

The author email on a commit is whatever the PR author typed, so opendrs does not take it on
trust. The Action lists the PR's commits (`GET /pulls/{n}/commits`) and treats the head commit's
author as verified only when GitHub maps its email to the account that opened the PR. Otherwise,
and also when the clone is shallow, the author-expertise signals count as unknown, which usually
routes the PR to a human. Suggested reviewers leave out the emails GitHub has verified for the
PR's author, not the email the head commit claims.

## Pairing with an AI reviewer

opendrs measures risk; it does not review the code. The intended setup is: an AI reviewer checks
correctness, and opendrs decides whether a human must look too. Tell opendrs which check runs
mean "the AI review passed":

```yaml
# .opendrs.yml on the default branch
autoApprove:
  enabled: true
  requireAiReview:
    checks: [{ name: "claude-review", app: "github-actions" }]
```

If the AI review has not finished when opendrs runs, the decision is `waiting-ai-review`. The
simplest way to avoid that race is one workflow where opendrs runs after the review job, whose
check run is named after the job:

{% raw %}
```yaml
name: review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]
concurrency:
  group: opendrs-${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: write
  pull-requests: write
  checks: read
jobs:
  claude-review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      # Your AI review, for example anthropics/claude-code-action with a review prompt.
      # The job must FAIL when the review finds a blocking problem, so that a
      # successful "claude-review" check means the review passed.
      - run: ./scripts/ai-review.sh
  opendrs:
    needs: claude-review
    if: ${{ !cancelled() }}   # still comment when the review fails
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: error-path/opendrs@70d3c9b72360269a05715d53aa490770773134bd # v0.8.2
```
{% endraw %}

A check that merely ran is not a passed review: make the review job fail when it finds a blocking
issue. opendrs counts a check when the latest check run with that exact name concluded `success`
on the PR's head commit; runs on earlier commits never count. It never counts its own job: the
names of the opendrs workflow run's unfinished jobs, the opendrs job among them, are left out, so
do not list the opendrs job's name, and run the review in an earlier job (`needs:`) as above.

Only check runs count. A check run belongs to one commit, so a new push starts without it. PR
labels are not supported: a label is not tied to a commit, stays on the PR across pushes, and
anyone with triage access can add one. `requireAiReview.labels` was removed in 0.1.1, and a config
that still lists it fails with an error; make your AI reviewer report a check run instead.

### Pin a check to the app that publishes it

A check is matched by name, and any workflow or GitHub App with `checks: write` can publish a check
run under any name. When your reviewer is a GitHub App, pin the check to it with `{ name, app }`,
where `app` is the app's slug (the `app.slug` of its check runs, as in `github.com/apps/<slug>`):

```yaml
autoApprove:
  requireAiReview:
    checks:
      - { name: "ai-review", app: "my-review-app" }   # published by your GitHub App
      - { name: "claude-review", app: "github-actions" }
      - security-review          # a plain name still matches a check from any app
```

A pinned check counts only when a check run with that name, from that app, concluded `success` on
the head commit; a same-named check from another app is ignored.

For a check produced by a GitHub Actions job (`app: github-actions`), the pin cannot tell one
workflow from another. A PR cannot add its own fake reviewer workflow: a PR that changes
`.github/**` is never auto-approved. The remaining risk is a job with the same name in another
workflow that already exists on the base branch, so give the reviewer job a name no other job uses,
such as `claude-review`, not `review` or `test`.

### Count an AI reviewer's unresolved findings

`requireAiReview` asks whether a review passed, not what it found. To let open findings raise the
score, name the reviewers on the default branch:

```yaml
# .opendrs.yml on the default branch
aiReviewFindings:
  reviewers: ["coderabbitai"]   # GitHub App slugs, as in github.com/apps/<slug>
```

It is off by default: with no reviewer named, opendrs makes no extra API call and the score does not
change. With one named, the Action lists the PR's review threads and adds the signal
`ai_review.unresolved`, `log1p` of the number that count. The signal can only raise the score. It
never approves a PR, and `requireAiReview` and every other approval rule apply as before. A PR with a
thread that counts is never landed by [deferred review](#deferred-review-and-landing-delay).

**Which threads count.** A thread counts when GitHub reports that a bot account with that slug wrote
its first comment. A person's account never matches, whatever its name, and neither does a reviewer
that posts through a normal user account. opendrs does not request the text of any comment.

**When a thread stops counting.** Only when a person other than the PR's author resolves it. GitHub
lets authors resolve threads on their own PR, so a thread the author resolved still counts. So does
one a bot resolved, the reviewer itself included: an author can ask some reviewers to resolve their
threads (CodeRabbit has a `resolve` command), and anyone with write access can run a workflow that
resolves them. A finding the author fixed therefore keeps counting until someone else resolves it.

**When the threads cannot be read** (an API error, a missing permission, an incomplete or unexpected
reply, a thread opened by a deleted account, more than 1000 threads), the signal is `unknown`. It
then counts as one thread in the score, and the PR always goes to a human. `opendrs score`, the MCP
server and the fork workflow's `score-only` mode do not read threads, so with a reviewer named they
always report it as unknown.

**When findings are picked up.** Once per run, just before scoring. A review that finishes later does
not start opendrs; its findings count on the next run: a push, a label change, a re-run of the job,
or the sweep while the PR waits out a landing delay. Without `requireAiReview`, opendrs can approve a
PR before the review arrives. Use both, and run opendrs after the review where you can, as in the
workflow above.

What it does not cover:

- Every thread weighs the same. opendrs does not read severity.
- Findings outside review threads are not counted: a review's summary text, a normal PR comment, or
  a check run's annotations.
- Anyone with write access can delete a reviewer's comment, and the thread goes with it. opendrs
  cannot see that it existed. Opening a new PR for the same change also starts with no threads.
- When a bot or an agent opened the PR, the person who drove it is not its author on GitHub, so a
  thread that person resolves stops counting. The same goes for an author's second account, if it
  has write access.
- The weight, 0.5, is set by hand and has not been backtested: git history does not record review
  threads. One thread moves a score of 0.20 to about 0.26, three to about 0.33.

## Author self-check (advisory)

When the PR author (human or agent) followed [the self-check recipe](llm-reviewers.md#self-check-before-you-open-the-pr)
and left a `<!-- opendrs-self-check:v1 ... -->` block in the head commit's own message, opendrs
reads it from that exact commit, rebuilds the brief fresh as if the record did not exist, and adds
one line next to the captain line:

```
author agent self-checked: 4 facts addressed, 1 explained, 1 flagged as still needing a fix · not part of the review decision
```

No block on the head commit → no line (never shown as "0 addressed"). Because the record lives
inside the commit message, it is sha-pinned by construction: editing the diff or the record changes
the sha, and a later push that drops the block simply has no record on its new head. This is purely
advisory — it is never read by the gate or the captain's priority (`captain:*` label, auto-approve,
tier). A self-check entry claiming a fact was fixed when it is still present in the fresh brief
renders as "claimed fixed but still present" rather than counting as addressed. A `needs-fix` entry
still present in the fresh brief renders as "flagged as still needing a fix"; absent, it is dropped
silently, same as a stale `explained` entry.

## Deferred review and landing delay

Both are off by default; see the config reference for `autoApprove.deferredReview` and
`autoApprove.landingDelayMinutes` (and `sources.<kind>.landingDelayMinutes`).

**Deferred review** lands a PR whose score is just above green now and asks for a human review
after merge. The decision is `deferred-review`; the Action approves it like `auto-approve`, says
so in the approval, requests the suggested reviewers when they map to GitHub logins, and adds the
label `opendrs:review-after-merge`. A PR with an `unknown` signal that could add risk goes to a human
instead, for example when the import graph is off or does not support a changed file's language.

**Landing delay** holds the approval of an eligible PR for `landingDelayMinutes` after its head
commit became eligible, so a person can still veto it. While the delay runs the PR carries the
label `opendrs:landing`, the comment says when opendrs will approve, and the clock is kept in the
comment as `<!-- opendrs-eligible: <head sha> <time> -->`. Only opendrs's own comment counts, and
only for the current head: a push restarts the delay. To veto, do any of these before it ends:

- request changes (the decision becomes `human-review`);
- push a commit (the new head is scored and delayed again);
- add the label `opendrs:hold` (the PR stays on hold, and any earlier approval is withdrawn,
  until the label is removed).

Nothing runs when the delay ends unless something re-runs the Action, so add a scheduled sweep to
the same workflow. On `schedule` and `workflow_dispatch` events the Action lists the open PRs
labelled `opendrs:landing`, fetches `refs/pull/<n>/head` and the base branch for each into the
checkout and runs the same per-PR flow (score, comment, labels, approval). A PR that also carries
`opendrs:hold` is skipped, not re-scored every sweep; removing the label resumes it through the
`unlabeled` event. One PR's error is logged as `::error::` and the sweep goes on to the next; the
job fails at the end if any PR failed. The checkout must be the default branch with
`fetch-depth: 0`, so the base commit and the history are present:

{% raw %}
```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]
  schedule:
    - cron: "*/15 * * * *"
  workflow_dispatch:
concurrency:
  group: opendrs-${{ github.event.pull_request.number }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  opendrs:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: error-path/opendrs@70d3c9b72360269a05715d53aa490770773134bd # v0.8.2
```
{% endraw %}

The same `concurrency` block serves both: a sweep has no PR number, so sweeps share the group
`opendrs-`, and the next one queues behind a running one instead of cancelling it, so a long sweep
still finishes. The sweep needs the same permissions as a PR run, plus `contents: write` when it merges, and it
uses the sweep run's `github-token`, so it cannot run on fork PRs (which are never approved anyway).
On a sweep the `score`, `tier` and `decision` outputs are those of the last PR swept.

## Re-scoring on new commits

Every run that updates the comment also writes a hidden machine marker into it, for example
`<!-- opendrs-state: v1 head=<sha> first=<sha> firstRun=1 score=0.76 tier=yellow decision=human-review run=2 -->`,
recording this run's result. `first=` is the head of opendrs's first run on this PR and `firstRun=`
that run's number, which the [captain brief](captain.md)'s drift detector compares against: both
are written from a run's own head and number on the first run, and kept unchanged on every later
run, so the drift text keeps saying "since run `firstRun`" instead of resetting to "run 1" once a
later run writes the marker. They are optional only when reading, so a marker written by 0.3.x (no
`first=`) still parses, as does one written before `firstRun=` existed; either present but
malformed rejects the whole marker, the same as any other malformed field.

The next run reads that marker from opendrs's own comment (never from
another comment or the PR body, and never a forged or malformed one: anything that does not match
the fixed shape exactly counts as no marker, i.e. a first run) and, when one is found:

- adds one line under the heading: `` Re-scored for `<head7>` (run N) · was 0.76 yellow → now 0.46
  yellow ``, where `N` is the previous run's number plus one. A push restarts nothing here; even a
  re-run on the same commit still bumps `N` and shows the line.
- after every push, also posts one short **new** comment, with no table and nothing the PR controls,
  for example: "opendrs: re-scored at abc1234 · 0.18 green · auto-approve · see the updated report",
  where "see the updated report" is a link. The link points at the main comment. A push runs the
  workflow once however many commits it carries, so a push gets one line, not one per commit. A
  re-run on the same commit (a label added, the PR reopened) posts no line unless the tier or the
  decision changed. The line never carries the `<!-- opendrs -->` marker, so it is never mistaken
  for the main comment. Set `notify-changes: on-change` to post it only when the tier or the
  decision changed, or `notify-changes: false` to keep the re-score line but skip this extra
  comment.

The first run on a PR has no previous marker, so it shows no re-score line and posts no notice; the
marker it writes starts `run=1`. Both the marker and the re-score line need the `brief` input:
`brief: false` keeps the comment byte-equal to today's output, with none of the three added.

## Rollout

1. **Comment-only (default).** Install the workflow with `autoApprove.enabled: false`. For two to
   four weeks, compare the scores with what reviewers actually found and with what was reverted.
2. **Measure.** Run `opendrs backtest`, then `opendrs calibrate` and `backtest` again. Pick
   thresholds from the capture rates (see [calibration.md](calibration.md)), and commit the model
   through a normal reviewed PR.
3. **Approve without merging.** Set `enabled: true`, `mergeMethod: none` and `sampleRate: 0.2`.
   Approvals now appear, people still press merge, and one in five eligible PRs still gets a human.
4. **Merge.** Switch to `mergeMethod: queue` (or `auto-merge`) and lower `sampleRate`, but keep it
   above zero so you keep measuring what the gate lets through.

To roll back, set `autoApprove.enabled: false` on the default branch. On the next run for each
open PR, opendrs dismisses its earlier approval.

## Fork pull requests

On `pull_request` events from forks, GitHub gives the job a read-only token. opendrs still scores
the PR and writes the job summary; the comment and labels fail with 403 and are logged as
warnings. Fork PRs are never approved, whatever the token can do. Do not switch to
`pull_request_target` to get a write token for forks.

So by default the score of a fork PR is only in the job summary, where the contributor and most
maintainers never look. To show it on the PR, add the second workflow below. It is opt-in.

### Opt-in: comment the score on fork PRs

Add this as a separate file, for example `.github/workflows/opendrs-fork.yml`, on your default
branch. Leave your normal `pull_request` workflow as it is.

{% raw %}
```yaml
name: opendrs fork comments
on:
  workflow_run:
    workflows: [opendrs]   # the `name:` of your pull_request workflow that runs opendrs
    types: [completed]
permissions: {}
concurrency:
  group: opendrs-fork-${{ github.event.workflow_run.head_repository.full_name }}-${{ github.event.workflow_run.head_branch }}-${{ github.event.workflow_run.head_sha }}
  cancel-in-progress: true
jobs:
  score:
    name: Score the fork pull request
    if: >-
      github.event.workflow_run.event == 'pull_request' &&
      github.event.workflow_run.head_repository.full_name != github.repository &&
      (github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure')
    runs-on: ubuntu-latest
    timeout-minutes: 15
    permissions:
      contents: read
      pull-requests: read
    outputs:
      result: ${{ steps.opendrs.outputs.result }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      # TODO: replace REPLACE_WITH_RELEASE_COMMIT_SHA with the full commit SHA of the opendrs release you use.
      - uses: error-path/opendrs@REPLACE_WITH_RELEASE_COMMIT_SHA
        id: opendrs
        with:
          mode: score-only   # internal mode: only feeds the comment job below
  comment:
    name: Comment the score
    needs: score
    if: needs.score.outputs.result != ''
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      pull-requests: write
      issues: write
    steps:
      # TODO: the same commit SHA as in the score job.
      - uses: error-path/opendrs@REPLACE_WITH_RELEASE_COMMIT_SHA
        with:
          mode: fork-comment
          result: ${{ needs.score.outputs.result }}
  failure:
    name: Report a failed score
    needs: score
    if: >-
      always() && needs.score.result == 'failure' &&
      (github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure')
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      pull-requests: write
      issues: write
    steps:
      # TODO: the same commit SHA as in the score job.
      - uses: error-path/opendrs@REPLACE_WITH_RELEASE_COMMIT_SHA
        with:
          mode: fork-failure
```
{% endraw %}

Before you commit it:

- **Set `workflows:`** to the `name:` of the workflow that runs opendrs on `pull_request`. The
  workflow from `opendrs init` and the minimal workflow above are both named `opendrs`.
- **Pin opendrs to a commit.** Replace `REPLACE_WITH_RELEASE_COMMIT_SHA` (three times) with the full
  commit SHA of an opendrs release that has the `mode` input, and note the version in a comment.
  The workflow does not run until you do. A tag such as `@v0` can be moved; this workflow holds a
  write token, so pin it. `actions/checkout` is already pinned to the commit of v7.0.1.
- **Keep `fetch-depth: 0`.** The score job needs the base branch's history and the commit where
  the PR branched off. Without them it fails with "Merge-base commit ... is not in the checkout".
- **Do not add steps** to any of the jobs: no cache, no `npm install`, no artifact download, no
  secret.

What it posts: one comment that starts with `<!-- opendrs-fork -->`, updated in place on later
pushes, and one `risk:green`, `risk:yellow` or `risk:red` label. The comment has the layout of the
main comment: the score, the tier and "human review", the size of the diff and the commits scored,
the captain priority, the review focus, and a "Score details" fold with the top signals, the
unknowns and the policy reasons. It ends by saying opendrs did not approve it. Unlike the main
comment, it names no file and quotes no commit message: a file is named by its language ("1
TypeScript file"), each summary and reason is printed from opendrs's own fixed wording, and one
that has no fixed wording reads "not shown for a fork pull request". It has no review brief for
AI reviewers and no suggested reviewers. `comment: false` or `labels: false` on the comment job
turns one of them off.

A PR over a size limit gets a comment that says it was too large to score, and no risk label. The
limits are 2000 changed files, 20 MB of patch text and 1000 commits. The same comment, with the
reason, goes on a PR whose list of changed files GitHub did not return in full or returned with an
entry opendrs cannot read.

When the score job fails, the `failure` job replaces the comment with "not scored: the scoring job
failed for" the short commit hash, and removes the `risk:*` label, so an older score never stays on
the PR looking current. It writes nothing else; the job log says why the score failed. When the
comment or label job cannot write (a missing permission, an error from GitHub), it fails with
GitHub's message instead of passing quietly.

The score can differ from the one a branch of your own repository would get, because the score job
works from less:

- no LLM judge, even when `llm.enabled` is true, and a review brief built without it;
- the brief's import-graph check (new edges and cycles between modules) does not run, because the
  fork's commits are not in the checkout;
- the PR's commits are not read, so author expertise counts as unknown, the source (human, bot
  or agent) comes from the account type alone, and the `identity.unverified-bot` rule does not run;
- a file for which GitHub sends no patch and no changed lines (binary, or a rename without changes)
  counts as binary;
- a file with changed lines but no readable patch (GitHub leaves out the patch of a very large
  file) counts with GitHub's line numbers, and `complexity.touched`, `tests.missing` and
  `tests.deleted` count as unknown, not as zero;
- `complexity.touched` reads at most 30 changed code files of at most 1 MB each (8 MB in total);
  past any of those it counts as unknown, not as zero.

`.opendrs.yml` and the calibrated model come from the PR's base commit. When the base commit has
no valid model, the score uses the built-in weights and says "default model", even if the checkout
holds a model file.

### How it stays safe

`workflow_run` starts when your `pull_request` workflow finishes, and it runs the workflow file
from your default branch with a token of its own. A fork cannot change that file. Everything the
fork does control is treated as follows.

- **Nothing from the fork's run is used.** In a `pull_request` run the fork controls the workflow
  file, so its outputs, artifacts, conclusion and logs can say anything. This workflow downloads no
  artifact and reads no output of that run. It takes facts that GitHub records about the run (head
  commit, head repository, head branch, and whether it finished) and finds the PR itself: it lists your repository's
  open PRs for that owner and branch, and continues only when exactly one has that head commit,
  that head repository, and your repository as its base. Otherwise it stops without commenting.
  GitHub leaves the run's own `pull_requests` list empty for forks, so it is not used either.
- **The fork's code is never checked out, fetched or run.** The score job checks out your
  repository only. It reads the PR's diff and the changed code files through GitHub's REST API as
  data, and reads history from your checkout. It runs no install, build, test or script.
  `actions/checkout` v7 refuses to check out a fork PR's commits under `workflow_run`; fetching
  them with `git fetch` in a `run:` step would only step around that guard, so the workflow does
  not.
- **The score job cannot write.** Its token has `contents: read` and `pull-requests: read`, and in
  `score-only` mode the Action can only make five read calls. It gets no secret and makes no LLM
  call.
- **The comment job never sees the fork's data.** It does not check anything out. It receives one
  small JSON result from the score job and treats it as hostile: at most 16 KB, a fixed set of
  keys, a score between 0 and 1, a tier of green, yellow or red, signal ids, rule ids, fact ids,
  language families and wordings from opendrs's own lists, numbers written as digits, and nothing
  else. A summary or reason crosses only as one of those wordings and its numbers, never as text. A result with any other key, or for another commit than
  the run's head commit, fails the job. It then finds the PR again by itself, as above.
- **The comment is a fixed template.** It is filled with those validated numbers, and with words
  the comment job looks up in its own tables by those ids and wordings. No PR title, body, branch
  name, file name, commit message or author reaches it, so it cannot mention people, link
  anywhere, carry HTML, or put a fork's own words, such as instructions aimed at an AI reviewer
  that reads the comment, in a comment your repository's bot posts.
- **The comment job cannot approve or merge.** Its token has `pull-requests: write` and
  `issues: write` (to create a missing label). In `fork-comment` mode the Action is handed a client
  that can list PRs, write its own comment and set `risk:*` labels, and nothing else: the calls
  that approve, dismiss, enable auto-merge or use the merge queue are not on it. The `failure` job
  runs in `fork-failure` mode with the same client and reads no result at all.
- **A run that did not finish is not acted on.** The score job runs only when the `pull_request`
  run ended with `success` or `failure`, and the Action checks the same again. A fork's run that
  waits for a maintainer's approval does not hold this workflow back: GitHub records it as
  completed with the conclusion `action_required` and starts `workflow_run` at once. The conclusion
  check is what keeps an unapproved run from being scored.

A fork can make this workflow run: any PR starts your `pull_request` workflow, and a fork could
also add a workflow of its own with the same `name:`. That gains nothing. The run only says "a
workflow finished for this commit"; the PR, the diff and the score are worked out again from your
repository and GitHub's API.

Why not `pull_request_target`: it runs for every fork PR at once, with your secrets in reach, and
GitHub's approval setting for first-time contributors does not hold it back ("workflows triggered
by these events will always run, regardless of approval settings", GitHub's settings page).
From 2 December 2026 GitHub blocks `pull_request_target` in public repositories unless an Actions
event policy allows it. `workflow_run` starts when the `pull_request` run completes. When your
repository requires approval for the contributor, that run completes as `action_required` without
running, and this workflow's conclusion check skips it; after approval, the `pull_request` run
completes again with `success` or `failure`, and the PR is scored then.

If you scan your workflows with [zizmor](https://docs.zizmor.sh/audits/#dangerous-triggers), its
`dangerous-triggers` audit reports `workflow_run`, as it does `pull_request_target`. The finding is
about workflows that go on to run or trust what the triggering run produced. This one does
neither, for the reasons above; suppress the finding for this file with a comment that says so.

### What can still go wrong

| Risk | Worst case | Why not worse |
|---|---|---|
| A bug in how opendrs parses the diff or a file, reached by a crafted PR | A wrong score, or a failed score job | The score job has a read-only token and no secret. Its only output is the JSON result, which the comment job validates. |
| The score job is compromised and sends a false result | A wrong score, tier, wording or captain priority in the comment, a wrong `risk:*` label | The result has no free text: every word comes from the comment job's own tables. The PR and commit come from the comment job's own lookup. |
| Many pushes or many fork PRs | Many runs; one comment per PR, updated in place | `concurrency` cancels an older run for the same head commit, and a run for an older commit stops when it finds the PR's head moved; every job has a timeout. The group includes the commit so that a run a fork starts for another commit cannot cancel this one. |
| The score job fails | A "not scored: the scoring job failed" comment and no risk label | The `failure` job writes fixed text only; the log says why. |
| A huge PR | A "too large to score" comment | The size limits end the job early. |
| A push while the workflow runs | No comment from this run | Each job stops when the PR's head is no longer the run's commit; the run for the new head comments. |
| A compromised action pinned in the workflow | Whatever that job's token allows: reading the repository, or writing comments and labels | Both actions are pinned to commits; no job holds `contents: write` or a secret. |

In no case can a fork PR push to your repository, read a secret, approve, or merge through this
workflow. The risk labels it sets are advice; if your own automation acts on `risk:green`, treat a
fork PR's label as you would any label a bot can set.

For defence in depth you can add an egress filter such as
[step-security/harden-runner](https://github.com/step-security/harden-runner) as the first step of
every job, pinned to a commit (v2.22.4 is `1d88384fd173af6ecb012dfd0264a306b711241a`), allowing
only `api.github.com` and `github.com`. opendrs does not need it.

Limits of the opt-in workflow:

- When two open PRs have the same fork branch and head commit (one branch opened against two base
  branches), opendrs comments on neither.
- It is built for public repositories and has not been tested on a private repository with
  private forks.

## Troubleshooting

| Message | Fix |
|---|---|
| `Base commit ... is not in the checkout` | Set `fetch-depth: 0` on `actions/checkout`. |
| `GitHub refused the approval (403)` | Enable *Allow GitHub Actions to create and approve pull requests*, and grant `pull-requests: write`. |
| `Could not read check runs (403)` | Add `checks: read`. Until then, required AI-review checks count as missing. |
| `Could not read the PR's review threads` | Grant `pull-requests: read` or `write`. Until the threads can be read, a PR in a repository that names an `aiReviewFindings` reviewer goes to a human. |
| `Could not write the PR comment (403)` | Add `pull-requests: write`. Expected on fork PRs; to comment on them, see [Fork pull requests](#fork-pull-requests). |
| `need a workflow_run event` | `mode: score-only` and `mode: fork-comment` run only in the [fork workflow](#opt-in-comment-the-score-on-fork-prs), which is triggered by `workflow_run`. |
| `Merge-base commit ... is not in the checkout` | In the fork workflow's score job, check out your repository with `fetch-depth: 0`. If the base branch moved after the checkout, re-run the job. |
| `The result input is not a valid opendrs fork result` | Pass the score job's `result` output to the comment job unchanged, and pin every job to the same opendrs commit. |
| `sampling is predictable; set sample-salt to a secret` | Pass a secret as `sample-salt`; see [Set sample-salt](#set-sample-salt). |
| `could not confirm that ... dismisses it when new commits are pushed` | Add the branch ruleset from [Required: dismiss stale approvals on push](#required-dismiss-stale-approvals-on-push). |
| `enabling auto-merge failed` | Enable *Allow auto-merge*, grant `contents: write`, or check the branch's merge queue. |
| `opendrs needs a pull_request event` | Run the workflow on `pull_request` (and `schedule` / `workflow_dispatch` for the sweep) only. |
| `approves at ... UTC unless ...` in the comment, but nothing happens then | Add the `schedule` trigger from [Deferred review and landing delay](#deferred-review-and-landing-delay); only the sweep re-runs the Action when the delay ends. |
| `sweep: N of M PR(s) failed` | Each failed PR has an `::error::PR #n:` line above it in the log; the other PRs were processed. |
