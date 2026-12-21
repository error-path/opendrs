# Supply-chain hard rules: invisible characters and unverified bot identities

Status: **decided 2026-12-21** for R1 and R7; the other rules in the proposal (R2 instruction
files first) come in later changes. User-facing description: `docs/policy.md`, "Safety rails", and
`docs/configuration.md`. This spec records the interfaces and the reasons.

## 1. Problem

Two documented attacks produce a diff that opendrs can score green today:

- **Invisible characters.** Bidi controls reorder code on screen (Trojan Source, CVE-2021-42574),
  zero-width characters hid instructions in agent rule files (the Rules File Backdoor, March 2025),
  and variation selectors hid a whole program in JavaScript (GlassWorm, October 2025). The reviewer,
  the diff view and the LLM judge's rendered diff show nothing.
- **A commit that only claims to be a bot.** In the tj-actions compromise (CVE-2025-30066), a
  commit authored as `renovate[bot]` retargeted every tag. A commit's author and committer are
  whatever its maker typed, and GitHub links the `[bot]` noreply email to the bot's account
  whoever typed it.

Both are hard rules in `decide()` step 1b, next to `control-chars`: they send the PR to
`human-review` and never change the score, so no recalibration is needed.

## 2. Configuration

A new `supplyChain` section, read like the rest of `.opendrs.yml`: by default the Action reads it
from the base commit; with `base-config: false` it reads it from the PR's checkout (a PR that changes
`.opendrs.yml` is still never auto-approved), and the CLI and MCP server read the working tree. It is a
strict object: a misspelt key is an error, so a typo cannot leave a rule on that a user meant to
turn off.

```yaml
supplyChain:
  invisibleChars: { mode: block, allowIn: [] }   # R1: block | off
  botIdentity: block                             # R7: block | off
```

The proposal also names a `fact` mode (a captain fact instead of a block). It is not accepted yet:
a config that says `fact` fails, rather than silently blocking or doing nothing.

## 3. R1 `content.invisible`

- **Code.** `src/signals/invisible.ts` holds the character table (`INVISIBLE_RANGES`) and the
  scanner (`findInvisible`). It is not a signal: nothing enters the score.
- **Scope.** Every added line of every non-binary file, ignored files (lockfiles, vendored and
  generated code) included. Binary files are already `unread-files`.
- **Characters.** Bidi controls U+061C, U+200E–200F, U+202A–202E, U+2066–2069; zero-width
  non-joiner and joiner U+200C–200D; zero-width space U+200B, U+2060–2064 and U+FEFF; tag
  characters U+E0000–E007F; variation selectors U+FE00–FE0F and U+E0100–E01EF; Hangul fillers
  U+115F–1160, U+3164 and U+FFA0.
- **Always allowed**, because ordinary text needs them:
  - U+FE0E or U+FE0F right after an emoji code point (`\p{Emoji}`, which includes keycap digits);
  - U+200D between two pictographs (`\p{Extended_Pictographic}`), where the first may be followed by
    U+FE0F or a skin-tone modifier: emoji ZWJ sequences such as a family or a profession. A keycap
    digit or a lone modifier before the joiner is no pictograph, so that joiner is flagged;
  - U+FEFF as the first character of line 1 (a byte-order mark).
- **`allowIn`.** Globs of files where bidi controls and U+200C/U+200D are allowed. The proposal
  exempted bidi controls only; the joiners are added because Persian and Indic scripts cannot be
  written without them, so a locale file in those scripts would fire even when listed. Tag
  characters, variation selectors, U+200B, the invisible operators and Hangul fillers are flagged
  in every path.
- **Evidence.** `file:line U+XXXX ×count`, at most three locations plus a count of the rest, and the
  total number of characters. The characters themselves are never echoed.
- **Output filter.** `stripInvisible` in `src/report/escape.ts` removes `\p{Cf}`, C0 controls, DEL
  and the same table from the untrusted text it is given. Before, variation selectors and Hangul
  fillers passed through: they are not format characters. The escaping that runs after it adds two
  characters of its own on purpose: a zero-width space after `@` (so a quoted name cannot mention
  anyone) and a zero-width non-joiner inside `~~~` and `<!--`.
- **Paths in the reason.** A flagged character in the file's own path is written as `<U+XXXX>`, not
  removed, so two paths that differ by one character stay distinct.
- **Not in this change.** The proposal's softer check for mixed-script identifiers (a fact, not a
  block) needs the fact mode, so it is left for later.

## 4. R7 `identity.unverified-bot`

- **Code.** `src/git/identities.ts` reads every commit the PR adds, merges included, with its
  author and committer (`git log base..head`). `src/policy/bot-identity.ts` decides which of them
  claim a bot that GitHub does not confirm. The Action combines the two in `src/action/run.ts` and
  passes the result to `scoreDiff` as `unverifiedBotCommits`, which hands it to `decide()`.
- **A claim.** An author or committer whose name ends in `[bot]`, whose email is a
  `[bot]@users.noreply.github.com` address, or whose name is exactly `dependabot` or `renovate`.
  "Renovate Bot" (self-hosted Renovate's default name) is not a claim.
- **Confirmed** when GitHub's `GET /pulls/{n}/commits` entry for that sha:
  1. links each claimed role (author, committer) to the claimed bot's login;
  2. has `commit.verification.verified` true; and
  3. shows the bot itself or `web-flow` (GitHub's own signing identity) as the committer.

  Point 3 is not in the proposal. GitHub verifies a signature against the committer's account, so
  a person who signs a commit with their own key under a bot's author name gets `verified: true`.
  Requiring the committer to be the bot or GitHub closes that.
- **Unconfirmed** in every other case, including a commit that names two different bots, a commit
  GitHub's list leaves out (the list stops at 250, so the claims are read from git, not from that
  list), and a list that could not be read (403). A commit that claims no bot needs no list.
- **No extra API call.** The list is the one `prAuthor()` already reads.
- **Where it runs.** Only the Action's full mode. The CLI and MCP server cannot ask GitHub, and the
  fork flow does not read the PR's commits and never approves; there `unverifiedBotCommits` is
  absent and the rule does not run.
- **Evidence.** The short sha, the claimed login when it is a well-formed bot login (else "a bot"),
  and opendrs's own reason. No commit text is echoed.
- **Known cost.** A workflow that commits as `github-actions[bot]` with `git commit` makes unsigned
  commits, so its PRs now go to a human. Users can sign those commits (commit through the API) or
  set `botIdentity: off`.

## 5. Interface changes

- `PolicyRule` gains `"content.invisible"` and `"identity.unverified-bot"`. Both are in the brief's
  "needs a human" list (review-brief spec §5.7) and among the rules that make the captain priority
  `careful` (captain spec §7.1).
- `GateInput.unverifiedBotCommits?` and `ScoreOptions.unverifiedBotCommits?`: absent means the rule
  does not run.
- `PullCommit` in `src/action/github.ts` reads two more fields GitHub already returns:
  `committer.login` and `commit.verification.verified`.

## 6. Defaults and measurement

Both rules default to `block`, as the proposal recommends for R1 and R7. The proposal's §8 study
(the cost per rule in extra human reviews on ordinary PRs) has not been run; if it finds that a rule
fires on more than 0.5 percentage points of otherwise eligible PRs, that rule moves to the fact mode
by default.
