# pai Usage Guide

pai is a Unix-style command-line tool for interacting with Large Language Models (LLMs), and also a TypeScript library for programmatic access.

## Table of Contents

- [CLI Installation](#cli-installation)
- [Library Installation](#library-installation)
- [CLI Quick Start](#cli-quick-start)
- [Library Quick Start](#library-quick-start)
- [Provider Configuration](#provider-configuration)
- [CLI Commands](#cli-commands)
- [Library API](#library-api)

---

## CLI Installation

```bash
npm install
npm run build
npm link  # or use: node dist/cli.js
```

## Library Installation

```bash
npm install @theclawlab/pai
```

---

## CLI Quick Start

### 1. Configure a Provider

pai supports many providers via `@mariozechner/pi-ai`. Different providers use different authentication methods.

```bash
# API Key providers (e.g. OpenAI)
pai model config --add --name openai --provider openai --set apiKey=sk-...

# OAuth providers (e.g. GitHub Copilot) — interactive browser login
pai model login --name github-copilot
```

### 2. List Available Providers

```bash
# List configured providers
pai model list

# List all supported providers
pai model list --all
```

### 3. Set a Default Provider

```bash
# Set default provider (so you don't need --provider every time)
pai model default --name openai

# Or set it when adding a provider
pai model config --add --name openai --provider openai --set apiKey=sk-... --default

# View current default
pai model default
```

### 4. Chat with an LLM

```bash
# Simple chat
pai chat "Hello, how are you?" --provider openai --model gpt-4o-mini

# Using stdin
echo "Explain quantum computing" | pai chat --provider openai --model gpt-4o-mini

# With streaming output
pai chat "Write a story" --stream --provider openai --model gpt-4o
```

---

## Library Quick Start

### Basic Chat

```typescript
import { chat, loadConfig, resolveProvider } from '@theclawlab/pai';

// Load configuration
const config = await loadConfig();
const { provider, apiKey } = await resolveProvider(config, 'openai');

// Build chat config
const chatConfig = {
  provider: provider.name,
  model: 'gpt-4o-mini',
  apiKey,
};

// Chat with streaming events
for await (const event of chat(
  { userMessage: 'Hello!' },
  chatConfig,
  process.stdout,  // streaming chunks written here
  [],              // tools (empty for no tools)
  new AbortController().signal,
)) {
  switch (event.type) {
    case 'start':
      console.error(`Starting chat with ${event.model}`);
      break;
    case 'complete':
      console.error(`Finished: ${event.finishReason}`);
      break;
    case 'chat_end':
      console.error(`Generated ${event.newMessages.length} new messages`);
      break;
  }
}
```

### Chat with System Prompt and History

```typescript
import { chat, loadConfig, resolveProvider } from '@theclawlab/pai';

const config = await loadConfig();
const { provider, apiKey } = await resolveProvider(config);

const chatConfig = {
  provider: provider.name,
  model: provider.defaultModel || 'gpt-4o-mini',
  apiKey,
};

// Chat with system prompt and history
for await (const event of chat(
  {
    system: 'You are a helpful assistant.',
    history: [
      { role: 'user', content: 'My name is Alice' },
      { role: 'assistant', content: 'Nice to meet you, Alice!' },
    ],
    userMessage: "What's my name?",
  },
  chatConfig,
  null,  // no streaming chunks
  [],
  new AbortController().signal,
)) {
  if (event.type === 'chat_end') {
    // event.newMessages contains the assistant's response
    const assistantMsg = event.newMessages.find(m => m.role === 'assistant');
    console.log('Assistant:', assistantMsg?.content);
  }
}
```

### Chat with Tools

```typescript
import { chat, createBashExecTool, loadConfig, resolveProvider } from '@theclawlab/pai';

const config = await loadConfig();
const { provider, apiKey } = await resolveProvider(config);

const chatConfig = {
  provider: provider.name,
  model: provider.defaultModel || 'gpt-4o',
  apiKey,
};

// Use bash_exec tool
const tools = [createBashExecTool()];

for await (const event of chat(
  { userMessage: 'What files are in the current directory?' },
  chatConfig,
  process.stdout,
  tools,
  new AbortController().signal,
)) {
  switch (event.type) {
    case 'tool_call':
      console.error(`Tool: ${event.name}(${JSON.stringify(event.args)})`);
      break;
    case 'tool_result':
      console.error(`Result: ${JSON.stringify(event.result)}`);
      break;
  }
}
```

#### Configuring `bash_exec`

`createBashExecTool(options)` accepts:

```typescript
const tool = createBashExecTool({
  // Output truncation (see the bash_exec tool section for behavior).
  // Pass `false` to disable capping entirely, or a partial config to tune:
  outputCap: { defaultReturnBytes: 64 * 1024, hardCeilingBytes: 256 * 1024 },

  // AST danger detection (on by default).
  dangerDetection: {
    // mode: 'warn-only',          // never block, only flag
    // disabledCodes: ['GIT_DESTRUCTIVE'],
    pathPolicy: {
      rules: [
        { pattern: '~/projects/**', allow: ['read', 'write', 'create', 'overwrite', 'delete'] },
        { pattern: '~/.ssh',        deny:  ['write', 'create', 'overwrite', 'delete'], allow: ['read'] },
      ],
      default: 'warn',             // verdict for paths matched by no rule
    },
  },

  lowerPriority: true,             // run subprocess at lowered CPU priority (default)
});
```

### Error Handling

```typescript
import { chat, loadConfig, resolveProvider } from '@theclawlab/pai';
import { PAIError } from '@theclawlab/pai';

try {
  const config = await loadConfig();
  const { provider, apiKey } = await resolveProvider(config, 'nonexistent');
} catch (err) {
  if (err instanceof PAIError) {
    console.error(`Error (exit code ${err.exitCode}): ${err.message}`);
  } else {
    console.error('Unexpected error:', err);
  }
}
```

---

### TTS from the Library

`initPai()` returns a `Pai` facade with `synthesizeTts()`. It uses the configured TTS provider credentials and returns the aggregated audio bytes together with sentence/word timings.

```typescript
import { writeFile } from 'node:fs/promises';
import { initPai } from '@theclawlab/pai';

const pai = await initPai();
const result = await pai.synthesizeTts({
  text: '你好，欢迎使用语音合成服务。',
  speaker: 'multi_female_vv_v3_uranus_bigtts',
  format: 'mp3',
}, {
  provider: 'volcengine-tts',
  model: 'doubao-seed-tts-3.0',
});

await writeFile('speech.mp3', result.audio);
console.log(result.sentences);
```

Configure `defaultTtsProvider`/`defaultTtsModel` with `pai model default` to omit the options argument. `sentences` contains the TTS 3.0 alignment text segments and per-word `startTime`/`endTime` values in seconds; the provider may normalize text. `TtsCallOptions`, `TtsRequest`, and `TtsGenerationResponse` are exported from the package root.

---

## Provider Configuration

PAI providers fall into several authentication categories. All configuration is done through `pai` CLI commands — no external config files needed.

### Category 1: API Key Providers

These providers require a simple API key. Configure with `--set apiKey=<key>`.

#### OpenAI

```bash
pai model config --add --name openai --provider openai \
  --set apiKey=sk-... \
  --set defaultModel=gpt-4o-mini
```

Environment variable alternative: `OPENAI_API_KEY`

#### Anthropic (API Key)

```bash
pai model config --add --name anthropic --provider anthropic \
  --set apiKey=sk-ant-... \
  --set defaultModel=claude-sonnet-4-20250514
```

Environment variable alternative: `ANTHROPIC_API_KEY`

#### Google Gemini (API Key)

```bash
pai model config --add --name google --provider google \
  --set apiKey=AIza... \
  --set defaultModel=gemini-2.5-flash
```

Environment variable alternative: `GEMINI_API_KEY`

#### Groq

```bash
pai model config --add --name groq --provider groq \
  --set apiKey=gsk_... \
  --set defaultModel=llama-3.3-70b-versatile
```

Environment variable alternative: `GROQ_API_KEY`

#### xAI (Grok)

```bash
pai model config --add --name xai --provider xai \
  --set apiKey=xai-... \
  --set defaultModel=grok-3-mini
```

Environment variable alternative: `XAI_API_KEY`

#### Cerebras

```bash
pai model config --add --name cerebras --provider cerebras \
  --set apiKey=csk-...
```

Environment variable alternative: `CEREBRAS_API_KEY`

#### Mistral

```bash
pai model config --add --name mistral --provider mistral \
  --set apiKey=... \
  --set defaultModel=mistral-large-latest
```

Environment variable alternative: `MISTRAL_API_KEY`

#### OpenRouter

```bash
pai model config --add --name openrouter --provider openrouter \
  --set apiKey=sk-or-... \
  --set defaultModel=anthropic/claude-sonnet-4
```

Environment variable alternative: `OPENROUTER_API_KEY`

#### HuggingFace

```bash
pai model config --add --name huggingface --provider huggingface \
  --set apiKey=hf_...
```

Environment variable alternative: `HF_TOKEN`

#### Dashscope（阿里百炼 / qwen-image-2.0-pro）

Dashscope 提供百炼/阿里云的 AIGC 接口，可用于调用 `qwen-image-2.0-pro` 模型进行图生（text->image）生成。

示例：通过 API Key 配置一个名为 `dashscope` 的 provider，并设置默认图片模型为 `qwen-image-2.0-pro`：

```bash
pai model config --add --name dashscope --provider dashscope \
  --set apiKey=$DASHSCOPE_API_KEY \
  --set defaultImageModel=qwen-image-2.0-pro
```

运行时可以通过环境变量 `DASHSCOPE_API_KEY` 提供密钥（该 CLI 也会从配置文件读取）。

示例配置片段（`~/.config/pai/default.json`）：

```json
{
  "schema_version": "1.0.0",
  "providers": [
    {
      "name": "dashscope",
      "provider": "dashscope",
      "apiKey": "<your-dashscope-api-key>",
      "defaultImageModel": "qwen-image-2.0-pro",
      "baseUrl": "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    }
  ]
}
```

注意：当前 `dashscope` 适配器在 `pai image` 中只支持文本生图（text->image），不自动上传本地图片；如需编辑/替换本地图片请先上传到可访问的 URL 或使用支持 edit 模式的 provider。


#### MiniMax / MiniMax CN

```bash
pai model config --add --name minimax --provider minimax \
  --set apiKey=...

pai model config --add --name minimax-cn --provider minimax-cn \
  --set apiKey=...
```

Environment variable alternatives: `MINIMAX_API_KEY` / `MINIMAX_CN_API_KEY`

#### Kimi Coding

```bash
pai model config --add --name kimi-coding --provider kimi-coding \
  --set apiKey=...
```

Environment variable alternative: `KIMI_API_KEY`

---

### Category 2: OAuth Providers (Interactive Login)

These providers use OAuth device code or browser-based login flows. Use `pai model login` to authenticate interactively. Credentials (refresh token, access token, expiry) are stored in the PAI config file and automatically refreshed when expired.

#### GitHub Copilot

Requires a GitHub Copilot subscription. Uses OAuth device code flow — a browser window opens for GitHub authorization.

```bash
# Step 1: Login (interactive — opens browser)
pai model login --name github-copilot

# The flow will:
#   1. Ask for GitHub Enterprise URL (press Enter for github.com)
#   2. Open a browser URL for device code authorization
#   3. Display a user code to enter in the browser
#   4. After authorization, save credentials to PAI config

# Step 2: Chat
pai chat "Hello" --provider github-copilot --model gpt-4o
```

After login, the config file will contain the OAuth credentials under the `github-copilot` provider:

```json
{
  "schema_version": "1.0.0",
  "providers": [
    {
      "name": "github-copilot",
      "oauth": {
        "refresh": "ghu_...",
        "access": "tid=...;exp=...;proxy-ep=...",
        "expires": 1773219099000
      }
    }
  ]
}
```

For GitHub Enterprise:

```bash
pai model login --name github-copilot
# When prompted for "GitHub Enterprise URL/domain", enter: company.ghe.com
```

Environment variable alternative: `COPILOT_GITHUB_TOKEN` or `GH_TOKEN` or `GITHUB_TOKEN`

#### Anthropic (Claude Pro/Max via OAuth)

For Claude Pro/Max subscription users. Uses PKCE OAuth flow — opens a browser for Anthropic authorization, then you paste the authorization code back.

```bash
# Step 1: Login (interactive — opens browser)
pai model login --name anthropic

# The flow will:
#   1. Open a browser URL for Anthropic OAuth authorization
#   2. After authorizing, you'll get a code (format: code#state)
#   3. Paste the code back into the terminal
#   4. Credentials saved to PAI config

# Step 2: Chat
pai chat "Hello" --provider anthropic --model claude-sonnet-4-20250514
```

Note: If you have an Anthropic API key (not a subscription), use the API Key method instead:

```bash
pai model config --add --name anthropic --provider anthropic --set apiKey=sk-ant-...
```

Environment variable alternative: `ANTHROPIC_OAUTH_TOKEN` (takes precedence over `ANTHROPIC_API_KEY`)

#### Google Gemini CLI (Google Cloud Code Assist)

Free tier available. Uses Google OAuth with a local callback server — a browser window opens for Google account authorization.

```bash
# Step 1: Login (interactive — opens browser)
pai model login --name google-gemini-cli

# The flow will:
#   1. Start a local server on port 8085 for OAuth callback
#   2. Open a browser URL for Google account authorization
#   3. After authorization, automatically discover/provision a Cloud project
#   4. Credentials (including projectId) saved to PAI config

# Step 2: Chat
pai chat "Hello" --provider google-gemini-cli --model gemini-2.5-flash
```

For workspace/enterprise users, set the project ID via environment variable before login:

```bash
export GOOGLE_CLOUD_PROJECT=my-project-id
pai model login --name google-gemini-cli
```

#### Google Antigravity (Gemini 3, Claude, GPT-OSS via Google Cloud)

Access to additional models (Gemini 3, Claude, GPT-OSS) through Google Cloud. Uses a different OAuth flow than google-gemini-cli.

```bash
# Step 1: Login (interactive — opens browser)
pai model login --name google-antigravity

# The flow will:
#   1. Start a local server on port 51121 for OAuth callback
#   2. Open a browser URL for Google account authorization
#   3. Discover/provision a Cloud project
#   4. Credentials saved to PAI config

# Step 2: Chat
pai chat "Hello" --provider google-antigravity --model <model-id>
```

#### OpenAI Codex (ChatGPT Plus/Pro Subscription)

For ChatGPT Plus/Pro subscribers. Uses PKCE OAuth with a local callback server.

```bash
# Step 1: Login (interactive — opens browser)
pai model login --name openai-codex

# The flow will:
#   1. Start a local server on port 1455 for OAuth callback
#   2. Open a browser URL for OpenAI authorization
#   3. After authorization, extract accountId from JWT token
#   4. Credentials saved to PAI config

# Step 2: Chat
pai chat "Hello" --provider openai-codex --model codex-mini
```

#### List All OAuth Providers

```bash
# See which providers support OAuth login
pai model login --name help
# Supported: github-copilot, anthropic, google-gemini-cli, google-antigravity, openai-codex
```

---

### Category 3: Azure OpenAI (API Key + Endpoint Configuration)

Azure OpenAI requires an API key plus Azure-specific endpoint configuration (resource name or base URL, deployment name, API version).

```bash
# Method 1: Using azureBaseUrl (recommended)
pai model config --add --name my-azure --provider azure-openai-responses \
  --set apiKey=your-azure-api-key \
  --set defaultModel=gpt-4o \
  --set api=azure-openai-responses \
  --set baseUrl=https://my-resource.openai.azure.com/openai/v1 \
  --set "providerOptions.azureApiVersion=v1" \
  --set "providerOptions.azureDeploymentName=gpt-4o"

# Method 2: Using environment variables
export AZURE_OPENAI_API_KEY=your-azure-api-key
export AZURE_OPENAI_BASE_URL=https://my-resource.openai.azure.com/openai/v1
export AZURE_OPENAI_API_VERSION=v1

pai model config --add --name my-azure --provider azure-openai-responses \
  --set defaultModel=gpt-4o \
  --set api=azure-openai-responses \
  --set "providerOptions.azureDeploymentName=gpt-4o"

# Chat
pai chat "Hello" --provider my-azure --model gpt-4o
```

Full Azure config file example:

```json
{
  "schema_version": "1.0.0",
  "defaultProvider": "my-azure",
  "providers": [
    {
      "name": "my-azure",
      "defaultModel": "gpt-4o",
      "apiKey": "your-azure-api-key",
      "api": "azure-openai-responses",
      "baseUrl": "https://my-resource.openai.azure.com/openai/v1",
      "reasoning": false,
      "input": ["text", "image"],
      "contextWindow": 128000,
      "maxTokens": 16384,
      "providerOptions": {
        "azureApiVersion": "v1",
        "azureDeploymentName": "gpt-4o"
      }
    }
  ]
}
```

Azure-specific environment variables:
- `AZURE_OPENAI_API_KEY` — API key
- `AZURE_OPENAI_BASE_URL` — Full base URL (e.g. `https://my-resource.openai.azure.com/openai/v1`)
- `AZURE_OPENAI_RESOURCE_NAME` — Resource name (alternative to base URL, constructs `https://<name>.openai.azure.com/openai/v1`)
- `AZURE_OPENAI_API_VERSION` — API version (default: `v1`)
- `AZURE_OPENAI_DEPLOYMENT_NAME_MAP` — Comma-separated model-to-deployment mapping (e.g. `gpt-4o=my-gpt4o-deployment,gpt-4o-mini=my-mini-deployment`)

---

### Category 4: Amazon Bedrock (AWS Credentials)

Amazon Bedrock uses AWS IAM credentials instead of API keys. No `apiKey` is needed — authentication is handled through standard AWS credential mechanisms.

```bash
# Method 1: AWS Profile
export AWS_PROFILE=my-profile
export AWS_REGION=us-east-1
pai model config --add --name bedrock --provider amazon-bedrock \
  --set defaultModel=anthropic.claude-sonnet-4-20250514-v1:0

# Method 2: IAM Access Keys
export AWS_ACCESS_KEY_ID=AKIA...
export AWS_SECRET_ACCESS_KEY=...
export AWS_REGION=us-east-1
pai model config --add --name bedrock --provider amazon-bedrock \
  --set defaultModel=anthropic.claude-sonnet-4-20250514-v1:0

# Method 3: Bedrock API Keys (Bearer Token)
export AWS_BEARER_TOKEN_BEDROCK=...
pai model config --add --name bedrock --provider amazon-bedrock \
  --set defaultModel=anthropic.claude-sonnet-4-20250514-v1:0

# Chat
pai chat "Hello" --provider bedrock --model anthropic.claude-sonnet-4-20250514-v1:0
```

Supported AWS credential sources (checked in order):
1. `AWS_PROFILE` — Named profile from `~/.aws/credentials`
2. `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` — Standard IAM keys
3. `AWS_BEARER_TOKEN_BEDROCK` — Bedrock API keys (bearer token)
4. `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` — ECS task roles
5. `AWS_CONTAINER_CREDENTIALS_FULL_URI` — ECS task roles (full URI)
6. `AWS_WEB_IDENTITY_TOKEN_FILE` — IRSA (IAM Roles for Service Accounts)

---

### Category 5: Google Vertex AI (Application Default Credentials)

Google Vertex AI uses Google Cloud Application Default Credentials (ADC) instead of API keys.

```bash
# Step 1: Set up ADC (one-time)
gcloud auth application-default login

# Step 2: Set required environment variables
export GOOGLE_CLOUD_PROJECT=my-project-id
export GOOGLE_CLOUD_LOCATION=us-central1

# Step 3: Configure provider
pai model config --add --name vertex --provider google-vertex \
  --set defaultModel=gemini-2.5-flash

# Chat
pai chat "Hello" --provider vertex --model gemini-2.5-flash
```

Alternatively, use a service account key file:

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account-key.json
export GOOGLE_CLOUD_PROJECT=my-project-id
export GOOGLE_CLOUD_LOCATION=us-central1
pai model config --add --name vertex --provider google-vertex
```

Required environment variables:
- `GOOGLE_CLOUD_PROJECT` or `GCLOUD_PROJECT` — GCP project ID
- `GOOGLE_CLOUD_LOCATION` — GCP region (e.g. `us-central1`)
- ADC credentials via `gcloud auth application-default login` or `GOOGLE_APPLICATION_CREDENTIALS`

---

### Provider Authentication Summary

| Provider | Auth Type | Config Method |
|---|---|---|
| `openai` | API Key | `--set apiKey=sk-...` |
| `volcengine-tts` | API Key | `--set apiKey=...` or `PAI_VOLCENGINE_TTS_API_KEY` |
| `anthropic` | API Key or OAuth | `--set apiKey=...` or `pai model login` |
| `google` | API Key | `--set apiKey=AIza...` |
| `github-copilot` | OAuth | `pai model login --name github-copilot` |
| `google-gemini-cli` | OAuth | `pai model login --name google-gemini-cli` |
| `google-antigravity` | OAuth | `pai model login --name google-antigravity` |
| `openai-codex` | OAuth | `pai model login --name openai-codex` |
| `azure-openai-responses` | API Key + Endpoint | `--set apiKey=... --set baseUrl=...` |
| `amazon-bedrock` | AWS Credentials | AWS env vars (`AWS_PROFILE`, etc.) |
| `google-vertex` | ADC | `gcloud auth` + env vars |
| `groq` | API Key | `--set apiKey=gsk_...` |
| `cerebras` | API Key | `--set apiKey=csk-...` |
| `xai` | API Key | `--set apiKey=xai-...` |
| `mistral` | API Key | `--set apiKey=...` |
| `openrouter` | API Key | `--set apiKey=sk-or-...` |
| `huggingface` | API Key | `--set apiKey=hf_...` |
| `minimax` | API Key | `--set apiKey=...` |
| `minimax-cn` | API Key | `--set apiKey=...` |
| `kimi-coding` | API Key | `--set apiKey=...` |
| `opencode` | API Key | `--set apiKey=...` |
| `opencode-go` | API Key | `--set apiKey=...` |
| `vercel-ai-gateway` | API Key | `--set apiKey=...` |
| `zai` | API Key | `--set apiKey=...` |

## Commands

### `pai chat`

Chat with an LLM. Supports tool calling (bash_exec is built-in).

**Options:**
- `--config <path>` - Config file path (default: ~/.config/pai/default.json)
- `--session <path>` - Session file for conversation history (JSONL format)
- `--system <text>` - System instruction
- `--system-file <path>` - System instruction from file
- `--input-file <path>` - User input from file
- `--image <path...>` - Image file(s) to include
- `--provider <name>` - Provider name
- `--model <name>` - Model name
- `--temperature <number>` - Temperature (0-2)
- `--max-tokens <number>` - Max tokens
- `--stream` - Enable streaming output
- `--no-append` - Do not append to session file
- `--json` - Output progress as NDJSON
- `--quiet` - Suppress progress output
- `--log <path>` - Log file path (Markdown)
- `--dry-run` - Show resolved config (provider, model, etc.) without calling LLM

### `pai embed`

Generate text embeddings using a provider's embedding API. Supports single and batch input, with plain text or JSON output.

**Options:**
- `--provider <name>` - Provider name
- `--model <name>` - Embedding model name
- `--config <path>` - Config file path
- `--json` - Output as JSON (includes model and usage metadata)
- `--quiet` - Suppress progress output
- `--batch` - Batch mode (input is a JSON string array)
- `--input-file <path>` - Read input from file

**Input sources** (mutually exclusive — use only one):
1. Positional argument: `pai embed "hello world"`
2. stdin: `echo "hello" | pai embed`
3. File: `pai embed --input-file document.txt`

**Examples:**

```bash
# Single text embedding
pai embed "hello world" --provider openai --model text-embedding-3-small

# From stdin
echo "hello world" | pai embed --provider openai --model text-embedding-3-small

# From file
pai embed --input-file document.txt --provider openai --model text-embedding-3-small

# Batch mode (JSON string array)
pai embed --batch '["hello","world","foo"]' --provider openai --model text-embedding-3-small

# JSON output (includes model and usage info)
pai embed "hello" --json --provider openai --model text-embedding-3-small

# Using default embed provider/model (after configuring)
pai model default --embed-provider openai --embed-model text-embedding-3-small
pai embed "hello world"
```

**Output formats:**

Plain text (default) — one JSON array per line:
```
[0.0023064255,-0.009327292,0.015797347,...]
```

JSON mode (`--json`) — single:
```json
{"embedding":[0.0023,-0.0094,...],"model":"text-embedding-3-small","usage":{"prompt_tokens":2,"total_tokens":2}}
```

JSON mode (`--json`) — batch:
```json
{"embeddings":[[0.0023,...],[0.0112,...]],"model":"text-embedding-3-small","usage":{"prompt_tokens":4,"total_tokens":4}}
```

**Text truncation:** If input text exceeds the model's token limit, it is automatically truncated with a warning on stderr.

### `pai image`

Generate or edit images using OpenAI or Azure OpenAI image models.

Supported models: `gpt-image-2`, `gpt-image-1.5`, `gpt-image-1`, `gpt-image-1-mini`. All share the same API format; differences are in capability and cost.

When `--image` is provided, switches to **edit mode** (calls `/images/edits` with multipart upload). Otherwise uses **generation mode** (`/images/generations`).

**Provider/model resolution priority** (high → low):
1. CLI `--provider` / `--model`
2. Config `defaultImageProvider` / `defaultImageModel`
3. Config `defaultProvider` (provider only; model must be specified)

**Options:**
- `--provider <name>` - Provider name
- `--model <name>` - Image model name (e.g. `gpt-image-2`)
- `--config <path>` - Config file path
- `--size <WxH>` - Image size: `1024x1024` (default), `1024x1536`, `1536x1024`, `auto`
- `--quality <level>` - Quality: `low`, `medium`, `high` (default), `auto`
- `-n <number>` - Number of images to generate, 1-10 (default: 1)
- `--output <path>` - Output file path (omit for base64 to stdout)
- `--output-format <fmt>` - Output format: `png` (default), `jpeg`, `webp` (generation only)
- `--background <type>` - Background: `auto` (default), `transparent` (generation only, PNG)
- `--image <path...>` - Input image(s) for editing (switches to edit mode)
- `--mask <path>` - Mask image for inpainting (edit mode only; PNG, transparent areas = edit region)
- `--input-file <path>` - Read prompt from file
- `--json` - Output as JSON
- `--quiet` - Suppress progress output

**Input sources** (mutually exclusive — use only one):
1. Positional argument: `pai image "a cat wearing a top hat"`
2. stdin: `echo "a futuristic city" | pai image`
3. File: `pai image --input-file prompt.txt`

**Generation examples:**

```bash
# Basic image generation, save to file
pai image "a cat wearing a top hat" --output cat.png

# High quality wide image
pai image "sunset over mountains" --size 1536x1024 --quality high --output sunset.png

# From stdin
echo "a futuristic city" | pai image --output city.png

# Generate multiple images
pai image "abstract art" -n 3 --output art.png
# Saves: art_1.png, art_2.png, art_3.png

# Transparent background (PNG only)
pai image "icon of a rocket" --background transparent --output rocket.png

# Using default image provider/model
pai model default --image-provider my-azure --image-model gpt-image-2
pai image "a cat" --output cat.png
```

**Edit examples:**

```bash
# Edit an existing image (add a hat to the cat)
pai image "add a top hat to the cat" --image cat.png --output cat_hat.png

# Edit with multiple reference images
pai image "combine these into a collage" --image photo1.png --image photo2.png --output collage.png

# Inpainting with a mask (transparent areas in mask = regions to edit)
pai image "replace the sky with a sunset" --image photo.png --mask sky_mask.png --output sunset.png

# Edit with specific quality and size
pai image "make it look like a watercolor painting" --image photo.png --quality high --size 1536x1024 --output watercolor.png

# Edit without --output (base64 to stdout, same as generation mode)
pai image "add a frame" --image photo.png | base64 -d > framed.png
```

**Output behavior:**

With `--output <path>`:
- Single image: writes to the exact path
- Multiple images (`-n > 1`): appends `_1`, `_2`, ... before the extension (e.g. `art_1.png`, `art_2.png`)
- stdout outputs the file path(s), one per line

Without `--output`:
- stdout outputs base64-encoded image data, one per line (one line per image)
- This applies to both generation and edit modes

JSON mode (`--json`) with `--output`:
```json
{"images":[{"path":"cat.png","revisedPrompt":"a cute cat wearing a top hat"}],"created":1698435368}
```

JSON mode (`--json`) without `--output`:
```json
{"images":[{"b64_json":"...","revised_prompt":"a cute cat wearing a top hat"}],"created":1698435368}
```

**Edit mode notes:**
- Input images must be PNG, JPG, or WebP, under 50 MB each
- The mask is optional; without it, the model decides what to edit based on the prompt
- `--mask` is only used in edit mode (ignored without `--image`)
- `--output-format` and `--background` are ignored in edit mode (API limitation)

**Exit codes:**

| Code | Meaning |
|------|---------|
| `0` | Success |
| `2` | Argument error (invalid size, quality, missing prompt, etc.) |
| `3` | API error (provider returned an error, e.g. content filter, 429 rate limit) |
| `4` | IO error (file not found, write failure) |

### `pai tts`

Synthesize speech with Doubao TTS 3.0 and return text-to-audio alignment. The CLI submits the full text through the [HTTP single-direction streaming API](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming?lang=zh), aggregates JSONL audio chunks internally, then returns the completed audio and alignment. It does not expose real-time streaming.

#### Configure

```bash
export PAI_VOLCENGINE_TTS_API_KEY="your-tts-api-key"
pai model config --add --name volcengine-tts --provider volcengine-tts
pai model default --tts-provider volcengine-tts --tts-model doubao-seed-tts-3.0
```

`--provider` refers to the credential profile name. Instead of storing the key in the config, set `PAI_VOLCENGINE_TTS_API_KEY`.

The client targets `https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming` and sends `X-Api-Key`. Use a key authorized for Doubao TTS 3.0. The Agent Plan `/plan/tts/...` API is separate; see the [Agent Plan voice model guide](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-voice-model).

#### Options

- `--provider <name>` - TTS credential profile (or configure `defaultTtsProvider`)
- `--model <model-id>` - TTS model ID; defaults to `doubao-seed-tts-3.0`
- `--voice <id>` - TTS 3.0 voice ID; defaults to `multi_female_vv_v3_uranus_bigtts`
- `--format <format>` - `mp3` (default), `ogg_opus`, or `pcm`
- `--sample-rate <number>` - Sample rate; defaults to `24000`; `ogg_opus` requires `48000`
- `--speech-rate <number>` - Legacy adjustment from `-50` to `100`, mapped to the TTS 3.0 speed multiplier
- `--loudness-rate <number>` - Legacy adjustment from `-50` to `100`, mapped to the TTS 3.0 volume multiplier
- `--emotion <name>`, `--emotion-scale <1-5>`, and `--context-text <text>` - Mapped to TTS 3.0 voice instructions
- `--output <path>` - Write audio to a file; without it, non-JSON mode writes audio bytes to stdout
- `--alignment-output <path>` - Write sentence and word timing data to a JSON file
- `--input-file <path>` - Read text from a file
- `--json` - Return audio metadata and aligned text as JSON; without `--output`, audio is Base64-encoded in the JSON
- `--quiet` - Suppress progress output

**Examples:**

```bash
# Write the audio and aligned words to JSON output
pai tts "你好，欢迎使用语音合成服务。" --output speech.mp3 --json

# Save the alignment separately
pai tts --input-file script.txt --output narration.mp3 --alignment-output narration.alignment.json

# Use as a binary pipeline
cat script.txt | pai tts --format mp3 > narration.mp3
```

With `enable_subtitle` enabled, 3.0 returns `alignment` events containing text and word timestamps for supported languages. PAI maps these into sentence groups with `word`, `startTime`, and `endTime`; timestamps are seconds. The supported language list is documented in the [TTS 3.0 language guide](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-language-support).

### `pai model list`

List providers and models.

**Options:**
- `--all` - Show all supported providers
- `--json` - Output as JSON (includes `contextWindow`, `maxTokens`, `temperature`, `defaultModel` per provider)

### `pai model config`

Configure providers (add/update/delete/show).

**Options:**
- `--add` - Add or replace a provider (requires `--provider`)
- `--update` - Update fields on an existing provider (no `--provider` needed)
- `--delete` - Delete provider
- `--show` - Show provider configuration (sensitive fields masked)
- `--name <name>` - Provider name
- `--provider <type>` - Provider type (required for `--add`)
- `--set <key=value...>` - Set configuration values (known keys: apiKey, defaultModel, models, temperature, maxTokens, api, baseUrl, reasoning, input, contextWindow, providerOptions)
- `--default` - Set as default provider (used with `--add` or `--update`)
- `--json` - Output as JSON (for --show)

**Examples:**

```bash
# Add a new provider
pai model config --add --name openai --provider openai --set apiKey=sk-...

# Update an existing provider's default model
pai model config --update --name openai --set defaultModel=gpt-4o

# Update multiple fields at once
pai model config --update --name openai --set defaultModel=gpt-4o --set temperature=0.5

# Update and set as default provider
pai model config --update --name openai --set defaultModel=gpt-4o --default
```

### `pai model default`

View or set the default provider, embedding model, image model, and TTS model. When no options are given, shows the current defaults. When `--name` is provided, sets that provider as the default chat provider.

```bash
# View current defaults (provider + embed + image)
pai model default

# Set default provider
pai model default --name openai

# Set default embedding provider and model
pai model default --embed-provider openai --embed-model text-embedding-3-small

# Set default image provider and model
pai model default --image-provider my-azure --image-model gpt-image-1

# Set default TTS provider and model ID
pai model default --tts-provider volcengine-tts --tts-model doubao-seed-tts-3.0

# Set all at once
pai model default --name openai \
  --embed-provider openai --embed-model text-embedding-3-small \
  --image-provider my-azure --image-model gpt-image-1 \
  --tts-provider volcengine-tts --tts-model doubao-seed-tts-3.0

# Output as JSON
pai model default --json
```

**Options:**
- `--name <name>` - Provider name to set as default (must already be configured)
- `--embed-provider <name>` - Set default embedding provider
- `--embed-model <model>` - Set default embedding model
- `--image-provider <name>` - Set default image provider
- `--image-model <model>` - Set default image model
- `--tts-provider <name>` - Set default TTS provider
- `--tts-model <model-id>` - Set default TTS model ID
- `--json` - Output as JSON
- `--config <path>` - Config file path

### `pai model resolve`

Show the effective provider/model that would be used, with all resolved runtime settings. Always outputs JSON. Useful for downstream tools (e.g. `agent`) to get deterministic startup configuration.

```bash
# Resolve using default provider
pai model resolve

# Resolve a specific provider
pai model resolve --provider openai

# Override model
pai model resolve --provider openai --model gpt-4o
```

**Output:**

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "modelSource": "providerDefault",
  "contextWindow": 128000,
  "maxTokens": 16384,
  "temperature": 0.7,
  "configured": {
    "defaultProvider": "openai",
    "providerDefaultModel": "gpt-4o-mini",
    "providerModels": ["gpt-4o-mini", "gpt-4o"],
    "embed": { "provider": "openai", "model": "text-embedding-3-small" }
  },
  "availableModels": {
    "source": "pi-ai",
    "models": ["gpt-4o-mini", "gpt-4o", "o1-mini", "..."]
  }
}
```

`modelSource` indicates how the model was resolved:
- `cli` — from `--model` flag
- `providerDefault` — from provider config `defaultModel`
- `providerModels` — from provider config `models[0]`
- `registry` — from pi-ai registry fallback

**Options:**
- `--provider <name>` - Provider name (uses default if omitted)
- `--model <name>` - Model override
- `--config <path>` - Config file path



**Options:**
- `--name <name>` - Provider name (required)
- `--config <path>` - Config file path

**Supported providers:** `github-copilot`, `anthropic`, `google-gemini-cli`, `google-antigravity`, `openai-codex`

## Configuration

### Config File

Default location: `~/.config/pai/default.json`

```json
{
  "schema_version": "1.0.0",
  "defaultProvider": "openai",
  "defaultEmbedProvider": "openai",
  "defaultEmbedModel": "text-embedding-3-small",
  "defaultImageProvider": "my-azure",
  "defaultImageModel": "gpt-image-1",
  "providers": [
    {
      "name": "openai",
      "apiKey": "sk-...",
      "models": ["gpt-4o", "gpt-4o-mini"],
      "defaultModel": "gpt-4o-mini",
      "temperature": 0.7,
      "maxTokens": 2000
    }
  ]
}
```

### Provider Config Fields

| Field | Type | Description |
|---|---|---|
| `name` | string | Provider name (used with `--provider`) |
| `apiKey` | string | API key (for API key providers) |
| `oauth` | object | OAuth credentials (for OAuth providers, managed by `pai model login`) |
| `defaultModel` | string | Default model when `--model` is not specified |
| `models` | string[] | List of available models |
| `temperature` | number | Default temperature (0-2) |
| `maxTokens` | number | Default max tokens |
| `api` | string | pi-ai API type (e.g. `azure-openai-responses`) |
| `baseUrl` | string | Base URL for custom/self-hosted endpoints |
| `reasoning` | boolean | Whether the model supports reasoning/thinking |
| `input` | string[] | Input modalities: `["text"]` or `["text", "image"]` |
| `contextWindow` | number | Context window size in tokens |
| `providerOptions` | object | Provider-specific options (e.g. Azure deployment config) |

### Authentication Priority

Credentials are resolved in this order (highest priority first):

1. CLI parameters
2. Environment variables (`PAI_<PROVIDER>_API_KEY` or provider-specific env vars)
3. Config file (`apiKey` field or `oauth` credentials)

Provider-specific environment variables:

| Provider | Environment Variable |
|---|---|
| `openai` | `OPENAI_API_KEY` |
| `anthropic` | `ANTHROPIC_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` |
| `google` | `GEMINI_API_KEY` |
| `github-copilot` | `COPILOT_GITHUB_TOKEN` or `GH_TOKEN` or `GITHUB_TOKEN` |
| `azure-openai-responses` | `AZURE_OPENAI_API_KEY` |
| `groq` | `GROQ_API_KEY` |
| `cerebras` | `CEREBRAS_API_KEY` |
| `xai` | `XAI_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |
| `mistral` | `MISTRAL_API_KEY` |
| `huggingface` | `HF_TOKEN` |
| `vercel-ai-gateway` | `AI_GATEWAY_API_KEY` |
| `zai` | `ZAI_API_KEY` |
| `minimax` | `MINIMAX_API_KEY` |
| `minimax-cn` | `MINIMAX_CN_API_KEY` |
| `kimi-coding` | `KIMI_API_KEY` |
| `opencode` / `opencode-go` | `OPENCODE_API_KEY` |

### Session Files

Session files use JSONL format (one JSON object per line):

```jsonl
{"role":"system","content":"You are helpful","timestamp":"2024-01-01T00:00:00Z"}
{"role":"user","content":"Hello","timestamp":"2024-01-01T00:00:01Z"}
{"role":"assistant","content":"Hi there!","timestamp":"2024-01-01T00:00:02Z"}
```

## Built-in Tools

### bash_exec

The LLM can execute shell commands using the `bash_exec` tool.

```bash
pai chat "What files are in the current directory?" --provider openai --model gpt-4o
```

The LLM will use `bash_exec` to run `ls` and return the results.

**Parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `command` | yes | The shell command to run (full bash syntax). |
| `comment` | yes | Short briefing on why/how, for the audit trail. |
| `cwd` | no | Working directory. Also used to resolve relative paths for the path policy. |
| `timeout_seconds` | no | Per-call timeout. Default 60, max 3600. |
| `max_stdout_bytes` | no | Max stdout bytes returned inline. Unset → 64KB default; `0` suppresses stdout (still spilled). Clamped to a 256KB hard ceiling. |
| `max_stderr_bytes` | no | Max stderr bytes returned inline. Same semantics as `max_stdout_bytes`. |

**Output truncation + spill:** Output above the per-stream budget (default ~64KB) is replaced with a head+tail summary; the captured output is written to a temp spill file whose path is returned in `result.output.stdoutSpillPath` / `stderrSpillPath`. The LLM is told to `grep`/`sed`/`head` that file instead of re-running the command. Self-bounded reads (`head -n N`, `tail -c N`, `sed -n '1,800p'`, `grep -m N`, `… | head -N`) automatically get a budget sized to the request (up to the 256KB ceiling), so they are not clipped to the small default.

**Danger detection (AST-based):** Each command is parsed into a bash AST before running. Never-legitimate, irreversible commands are **refused before spawning** (`rm -rf /`, `rm -rf ~`, deleting system dirs, `mkfs`, writing a raw disk device, fork bombs). Risky-but-legitimate commands run normally but are flagged in `result.violations` (`git reset --hard`, `git clean -fd`, `find -delete`, `curl … | bash`, outbound uploads). Detection fails open — anything unparseable or with unresolved targets is allowed.

**Path policy (optional, app-injected):** The host application can inject a `pathPolicy` (via `createBashExecTool({ dangerDetection: { pathPolicy } })`) that maps each command's `(operation, target)` pairs — read / write / create / overwrite / delete — to `allow` / `warn` / `deny` per path pattern, with a default verdict. This layers on top of the built-in presets (catastrophic denies always win).

**Subprocess priority:** Spawned processes are run at lowered priority by default so the host's interactive work always wins CPU contention (`lowerPriority: false` to disable).

> **Security note:** These mechanisms target a single-owner, non-adversarial setup. They are precision/safety nets (make mistakes recoverable and visible), **not** an adversarial sandbox — a determined command can still evade AST analysis. Do not rely on `bash_exec` as an isolation boundary for untrusted input.

## Output Modes

### Human-Readable (Default)

```bash
pai chat "Hello"
# Output: Hi there! How can I help you today?
```

### JSON Mode

```bash
pai chat "Hello" --json
# stderr: {"type":"start","data":{},"timestamp":1234567890}
# stdout: Hi there! How can I help you today?
# stderr: {"type":"complete","data":{},"timestamp":1234567891}
```

### Streaming Mode

```bash
pai chat "Write a story" --stream
# Output appears incrementally as the model generates it
```

## Examples

### Simple Q&A

```bash
pai chat "What is the capital of France?" --provider openai --model gpt-4o-mini
```

### Multi-turn Conversation

```bash
pai chat "My name is Alice" --session chat.jsonl --provider openai --model gpt-4o
pai chat "What's my name?" --session chat.jsonl --provider openai --model gpt-4o
```

### Code Generation with Execution

```bash
pai chat "Write a Python script to calculate fibonacci numbers and run it" \
  --provider openai --model gpt-4o
```

### Image Analysis

```bash
pai chat "Describe this image in detail" \
  --image photo.jpg \
  --provider openai --model gpt-4o
```

### Piping Input

```bash
cat document.txt | pai chat "Summarize this document" \
  --provider openai --model gpt-4o-mini
```

### System Instructions

```bash
pai chat "What is 2+2?" \
  --system "You are a math tutor. Explain your reasoning step by step." \
  --provider openai --model gpt-4o
```

## Exit Codes

- `0` - Success
- `1` - Parameter or usage error
- `2` - Local runtime error
- `3` - External API/provider error
- `4` - IO/file error

## Troubleshooting

### "No credentials found"

Make sure you've configured authentication for your provider:

```bash
# For API Key providers
pai model config --add --name openai --provider openai --set apiKey=sk-...

# For OAuth providers
pai model login --name github-copilot

# Or use environment variables
export OPENAI_API_KEY=sk-...
```

### "Provider not found"

List available providers and configure one:

```bash
pai model list --all
pai model config --add --name <provider> --provider <provider> --set apiKey=...

# Set as default to avoid specifying --provider every time
pai model default --name <provider>
```

### "Model not specified"

Specify the model explicitly or set a default:

```bash
pai chat "Hello" --provider openai --model gpt-4o-mini

# Or set a default model on an existing provider
pai model config --update --name openai --set defaultModel=gpt-4o-mini
```

Note: If no `defaultModel` is configured, PAI will automatically use the first model known for that provider.

### OAuth token expired

Re-login to refresh credentials:

```bash
pai model login --name github-copilot
```

PAI will also attempt to automatically refresh expired OAuth tokens using the stored refresh token.

## Advanced Usage

### Custom Config Location

```bash
pai chat "Hello" --config /path/to/config.json --provider openai --model gpt-4o
```

Or use environment variable:

```bash
export PAI_CONFIG=/path/to/config.json
```

### Logging

```bash
pai chat "Hello" --log conversation.md --provider openai --model gpt-4o
```

### Quiet Mode

```bash
pai chat "Hello" --quiet --provider openai --model gpt-4o
```

### JSON Output for Scripting

```bash
pai chat "Hello" --json --provider openai --model gpt-4o 2>progress.jsonl 1>response.txt
```

## Supported Providers

Use `pai model list --all` to see the complete list. PAI supports all providers from `@mariozechner/pi-ai`:

- OpenAI, Anthropic, Google (Gemini), GitHub Copilot, Azure OpenAI
- Amazon Bedrock, Google Vertex AI, Google Gemini CLI, Google Antigravity
- OpenAI Codex (ChatGPT Plus/Pro)
- Groq, Cerebras, xAI, Mistral, OpenRouter, Vercel AI Gateway
- MiniMax, HuggingFace, OpenCode, Kimi Coding, ZAI
