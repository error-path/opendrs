---
title: "LLM judge: an optional semantic risk signal for PRs"
description: "The optional LLM judge adds an incident probability that can only raise the PR risk score. Setup for Anthropic, OpenAI, Gemini or Ollama."
---

# LLM judge (optional)

This page explains what the optional LLM judge adds to the opendrs risk score, how to configure it, and how its hunk categories rank and gate pull requests, for anyone deciding whether to turn it on.

## How the judge enters the score

opendrs works without an LLM. With one, a prompted model reads the title and diff and returns a
probability of incident `p`; it enters the model as one more signal (`llm.semantic`, prior weight
0.8) with the value `max(0, logit(p) − logit(0.2))`. The judge can only add risk above a 0.2
baseline: an answer of 0.2 or less adds nothing, and no answer can lower the score. A diff that
someone talks the judge into calling safe therefore scores exactly as it would without an LLM.
The reply must contain exactly one JSON object. When the diff exceeds `maxDiffChars`, every file
first gets its first hunk and only then do larger files get more, and truncated files are marked.

## Configuration

```yaml
llm:
  enabled: true
  provider: anthropic        # reads ANTHROPIC_API_KEY
  model: claude-sonnet-5
  requireSafe: true          # optional: RADAR-style gate, see below
  minConfidence: 8
```

## Hunk categories: ranking and gate

The judge also classifies every hunk it sees, marked `[hunk N]` in the diff, into one category,
following Meta's RADAR reviewer. The safe categories are `refactor`, `dead_code`, `defensive`,
`logging`, `formatting`, `docs`, `imports`, `tests` and `static_resources`. The risk categories
are `logic_bug`, `security`, `performance`, `structural` and `complex`. Each verdict carries a 0-10
confidence. The categories are used twice:

- **Ranking.** Each risk category is a signal (`llm.risk.logic_bug` and so on, 0 or 1) with a
  positive weight. `calibrate` never lets an `llm.*` weight turn negative, so no answer lowers a score.
- **Gate.** With `requireSafe: true`, a PR is auto-approved only if the judge called every hunk
  it saw safe with at least `minConfidence`, classified all of them, and saw the whole diff (no
  truncation). Otherwise it goes to a human, and the comment names the hunks. Like RADAR, this is
  a necessary condition, never a sufficient one: every other rule still applies.

Whether the category is safe is decided by opendrs from the category name, not by the model.

## Providers

For OpenAI or any OpenAI-compatible server (Azure OpenAI, a gateway), set `provider: openai`,
`model`, and `baseUrl`; the key is read from `OPENAI_API_KEY`, or from the variable named in
`apiKeyEnv`.

The quickest setup is `opendrs init --llm auto` with one provider's key exported (or
`--llm <provider>`). It writes `llm.enabled: true` and the provider, and passes that key in the
workflow; add a repository secret with the same name. It writes nothing if either file exists, unless you add `--force`.

A local provider (`ollama`, `lmstudio`, `vllm`) works in the Action only on a self-hosted runner that
can reach the server: GitHub-hosted runners cannot reach your `localhost`.

These providers have built in endpoints, so you only set `provider` and export the key. When `model`
is unset, opendrs uses the default below (not with a custom `baseUrl`). Set `model` to use any other
model the provider serves, or for a provider not listed here. Vendors retire models, so pin one if
you need the same behaviour over time.

| provider | Default model |
| :--- | :--- |
| anthropic | `claude-sonnet-5` |
| bedrock | `us.anthropic.claude-sonnet-5-5` |
| openai | `gpt-6.2-sol` |
| gemini | `gemini-4-hydrogen` |
| deepseek | `deepseek-v4-pro` |
| xai | `grok-4.7` |
| mistral | `mistral-small-latest` |
| groq | `openai/gpt-oss-120b` |
| openrouter | `openai/gpt-6.2-sol` |
| together | `deepseek-ai/DeepSeek-V4.1-Flash` |
| fireworks | `accounts/fireworks/models/glm-5p3-flash` |
| qwen | `qwen3.7-plus` |
| moonshot | `kimi-k3.1-pro` |
| cohere | `command-a-plus-05-2026` |
| cerebras | `gpt-oss-120b` |
| huggingface | `deepseek-ai/DeepSeek-V4.1-Flash` |
| nvidia | `openai/gpt-oss-120b` |
| deepinfra | `deepseek-ai/DeepSeek-V4-Flash-0731` |
| minimax | `MiniMax-M3.1-Flash` |
| siliconflow | `zai-org/GLM-5.1` |
| novita | `deepseek/deepseek-v4.1-flash` |
| lunomi | `qwen4-35b-a3b-uncensored-nothink` |
| hopscotch | `z-ai/glm-5.3` |
| trustedrouter | `deepseek/deepseek-v4-flash` |
| martllm | `deepseek/deepseek-v4-flash` |
| aiapi-network | `gpt-6.1-terra` |
| baseten | `zai-org/GLM-5.3` |

| provider | Endpoint | Key variable | Notes |
| :--- | :--- | :--- | :--- |
| gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` | |
| deepseek | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | json_object mode |
| xai | `https://api.x.ai/v1` | `XAI_API_KEY` | |
| mistral | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` | |
| groq | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | |
| openrouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | |
| together | `https://api.together.xyz/v1` | `TOGETHER_API_KEY` | |
| fireworks | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | |
| qwen | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | international endpoint; China keys need `provider: openai` and `baseUrl` |
| moonshot | `https://api.moonshot.ai/v1` | `MOONSHOT_API_KEY` | international endpoint; China keys need `provider: openai` and `baseUrl` |
| zhipu | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY` | json_object mode; international endpoint |
| cohere | `https://api.cohere.ai/compatibility/v1` | `COHERE_API_KEY` | |
| perplexity | `https://api.perplexity.ai` | `PERPLEXITY_API_KEY` | |
| cerebras | `https://api.cerebras.ai/v1` | `CEREBRAS_API_KEY` | |
| nebius | `https://api.tokenfactory.nebius.com/v1` | `NEBIUS_API_KEY` | |
| huggingface | `https://router.huggingface.co/v1` | `HF_TOKEN` |  |
| nvidia | `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` |  |
| deepinfra | `https://api.deepinfra.com/v1/openai` | `DEEPINFRA_API_KEY` |  |
| minimax | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` |  |
| siliconflow | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` |  |
| novita | `https://api.novita.ai/openai/v1` | `NOVITA_API_KEY` |  |
| lunomi | `https://api.lunomi.io/v1` | `LUNOMI_API_KEY` | [Chat API](https://lunomi.io/docs#openai), direct-answer default |
| hopscotch | `https://api.hopscotchlabs.ai/v1` | `HOPSCOTCH_API_KEY` | [router docs](https://docs.hopscotchlabs.ai/integrations/overview), model ids are `provider/model` |
| trustedrouter | `https://api.trustedrouter.com/v1` | `TRUSTEDROUTER_API_KEY` | [docs](https://trustedrouter.com/docs?utm_source=opendrs), any id from the [public model list](https://api.trustedrouter.com/v1/models); requests carry `X-Title: opendrs` |
| martllm | `https://api.martllm.com/v1` | `MARTLLM_API_KEY` | [docs](https://martllm.com/docs), any id from the [public model list](https://api.martllm.com/v1/models); model ids are `provider/model` |
| aiapi-network | `https://api.aiapi.network/v1` | `AIAPI_NETWORK_API_KEY` | [AI API](https://aiapi.network/pricing.md), any text model id from that list; use one that supports structured output |
| baseten | `https://inference.baseten.co/v1` | `BASETEN_API_KEY` |  |
| vercel | `https://ai-gateway.vercel.sh/v1` | `AI_GATEWAY_API_KEY` |  |
| litellm | `http://localhost:4000` | `LITELLM_API_KEY` | local proxy, key optional |
| ollama | `http://localhost:11434/v1` | `OLLAMA_API_KEY` | local server, key optional |
| lmstudio | `http://localhost:1234/v1` | `LMSTUDIO_API_KEY` | local server, key optional |
| vllm | `http://localhost:8000/v1` | `VLLM_API_KEY` | local server, key optional |

**Amazon Bedrock** has its own protocol (Converse): set `provider: bedrock` (and `model` for another model
or inference-profile id) and export a Bedrock API key as
`AWS_BEARER_TOKEN_BEDROCK`. The region comes from `AWS_REGION` (default `us-east-1`). IAM access keys
(SigV4) are not supported. The default model follows the region: the `us.`
profile in US and Canada regions, `eu.` in EU regions and `au.` in Sydney and Melbourne. Elsewhere, set
`model`. This was not tested against a live account.

The default structured-output request is `json_schema`. DeepSeek and Zhipu only accept
`json_object`, so opendrs asks for that and checks the reply itself. Some providers support
`json_schema` only on certain models (Groq, for one), and some models reject `temperature`. When a
400 names one of these, opendrs repeats the request without that setting. Servers on `localhost` get
5 minutes per request instead of 60 seconds.

**Ollama context length.** Ollama's default context can be as small as 4k tokens, which is less than a
large diff, and the request can't raise it. Start the server with a larger one, for example
`OLLAMA_CONTEXT_LENGTH=32000 ollama serve`
([Ollama docs](https://docs.ollama.com/context-length)).
These endpoints were checked against each vendor's documentation but not against a live account. In the Action, pass the key as the `llm-api-key` input. The diff is sent to the
provider you configure. If the call fails, the signal is `unknown`, and the PR cannot be
auto-approved on that run.

`.opendrs.yml` comes with the repository, so outside the Action it can't decide where your key
goes. opendrs refuses a remote `baseUrl` or a custom `apiKeyEnv` unless you set
`OPENDRS_TRUST_REPO_LLM=1`. Without this check, a repository you cloned could send its diff and any
of your environment variables to its own server.

- A refused call counts as a failed call: the signal is `unknown`.
- Set the variable for one run, not in your shell profile. While it is set, it applies to every
  repository.
- You don't need it for a `localhost`, `127.0.0.1` or `[::1]` `baseUrl` with the default key
  variable, but without it opendrs sends that local server no API key: any process can listen on
  a port the repository picked. A local Ollama or vLLM works without a key. If your local gateway
  needs the key, set the variable.
- The Action doesn't need it. It reads the `llm` section from the base commit, which a PR can't change.

The same provider can also run the optional [verification pass](verification.md)
(`llm.verify.enabled: true`): a second, batched call that reads the review brief's facts, hunks
and checks with fresh context and keeps, drops or downgrades each one. Unlike the judge, it never
enters the score: it changes what the brief shows, never the gate or the captain priority.

The `llm.semantic` and `llm.risk.*` signals sit alongside the git-derived ones listed on
[Risk signals: what opendrs measures](signals.md). The other rules that apply before a PR is
auto-approved are on [Auto-approve low-risk pull requests](auto-approve.md), and the full
project is at the [README](https://github.com/error-path/opendrs).

### Azure OpenAI and Vertex AI

Both work with `provider: openai`, because each has an OpenAI-compatible endpoint of its own.

**Azure OpenAI** (the v1 API). `model` is your deployment name. Don't add an `api-version`.

```yaml
llm:
  enabled: true
  provider: openai
  model: YOUR-DEPLOYMENT
  baseUrl: https://YOUR-RESOURCE.openai.azure.com/openai/v1
  apiKeyEnv: AZURE_OPENAI_API_KEY
```

**Google Vertex AI**. `model` takes a `google/` prefix. The key is an access token from
`gcloud auth print-access-token`, which expires after about an hour.

```yaml
llm:
  enabled: true
  provider: openai
  model: google/gemini-2.5-flash
  baseUrl: https://aiplatform.googleapis.com/v1/projects/YOUR-PROJECT/locations/global/endpoints/openapi
  apiKeyEnv: VERTEX_ACCESS_TOKEN
```

Both set `baseUrl` and `apiKeyEnv`, so outside the Action they need `OPENDRS_TRUST_REPO_LLM=1`
(above). In the Action, pass the key or token as `llm-api-key`. Neither setup was tested against a
live account.
