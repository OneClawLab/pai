/**
 * Core type definitions for PAI - shared between CLI and LIB interfaces
 */

// ============================================================================
// Configuration Types
// ============================================================================

export interface ProviderConfig {
  name: string;
  apiKey?: string;
  models?: string[];
  defaultModel?: string;
  temperature?: number;
  maxTokens?: number;
  /** pi-ai API type, e.g. 'openai-responses', 'azure-openai-responses', 'anthropic-messages' */
  api?: string;
  /** Base URL for custom/self-hosted endpoints */
  baseUrl?: string;
  /** Whether the model supports reasoning/thinking */
  reasoning?: boolean;
  /** Input modalities: ['text'] or ['text', 'image'] */
  input?: string[];
  /** Context window size in tokens */
  contextWindow?: number;
  /** Provider-specific options (e.g. azureApiVersion, azureDeploymentName) */
  providerOptions?: Record<string, unknown>;
  /** OAuth credentials (for OAuth-based providers like github-copilot, anthropic, etc.) */
  oauth?: OAuthCredentialStore;
}

export interface OAuthCredentialStore {
  refresh: string;
  access: string;
  expires: number;
  /** Extra provider-specific fields (e.g. enterpriseUrl, projectId, accountId) */
  [key: string]: unknown;
}

export interface PAIConfig {
  schema_version: string;
  defaultProvider?: string;
  defaultEmbedProvider?: string;
  defaultEmbedModel?: string;
  defaultImageProvider?: string;
  defaultImageModel?: string;
  defaultTtsProvider?: string;
  defaultTtsModel?: string;
  providers: ProviderConfig[];
}

// ============================================================================
// Message Types (Session File)
// ============================================================================

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export type ToolResultContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export type MessageContent = string | object | unknown[];

export interface Message {
  role: MessageRole;
  content: MessageContent;
  name?: string; // For tool messages
  tool_call_id?: string; // For tool responses
  /** Durable result associated with native tool content. */
  result?: unknown;
  /** Whether a native tool result represents an error. */
  isError?: boolean;
  timestamp?: string | null; // ISO8601 timestamp
  id?: string; // Optional message ID
  /**
   * pi-ai native assistant content blocks (text/thinking/toolCall) with signatures.
   * Preserved verbatim so reasoning models (e.g. azure-openai-responses) can
   * round-trip the required reasoning item across multi-turn tool calls.
   * Set on assistant messages produced by the chat loop; JSON-serializable
   * (thinkingSignature is an opaque string) so it survives session persistence.
   */
  providerContent?: unknown;
}

// ============================================================================
// Tool Types
// ============================================================================

const nativeToolResultBrand: unique symbol = Symbol('pai.nativeToolResult');

/** Tool result content passed directly to pi-ai. */
export type NativeToolResultInput = {
  content: ToolResultContentBlock[];
  result: unknown;
  isError?: boolean;
};

/** Branded envelope for native multimodal tool results. */
export interface NativeToolResult extends NativeToolResultInput {
  readonly type: 'native_tool_result';
  readonly [nativeToolResultBrand]: true;
}

/** Creates a native tool result without changing the return contract of Tool.handler. */
export function nativeToolResult(input: NativeToolResultInput): NativeToolResult {
  return {
    ...input,
    type: 'native_tool_result',
    [nativeToolResultBrand]: true,
  };
}

/** Internal runtime guard; the private symbol prevents collisions with ordinary objects. */
export function isNativeToolResult(value: unknown): value is NativeToolResult {
  return typeof value === 'object'
    && value !== null
    && (value as NativeToolResult)[nativeToolResultBrand] === true;
}

export interface Tool {
  name: string;
  description: string;
  parameters: object; // JSON Schema
  handler: (args: unknown, signal?: AbortSignal) => Promise<unknown>;
}

/**
 * Type-safe tool factory. Provides typed args/return inside the handler while
 * producing a plain `Tool` compatible with `Tool[]` arrays in chat().
 */
export function defineTool<TInput, TOutput>(tool: {
  name: string
  description: string
  parameters: object
  handler: (args: TInput, signal?: AbortSignal) => Promise<TOutput>
}): Tool {
  return tool as unknown as Tool
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

// ============================================================================
// LLM Client Types
// ============================================================================

export interface LLMClientConfig {
  provider: string;
  model: string;
  apiKey: string;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  stream?: boolean | undefined;
  /** pi-ai API type for custom models */
  api?: string | undefined;
  /** Base URL for custom/self-hosted endpoints */
  baseUrl?: string | undefined;
  /** Whether the model supports reasoning */
  reasoning?: boolean | undefined;
  /** Input modalities */
  input?: string[] | undefined;
  /** Context window size */
  contextWindow?: number | undefined;
  /** Provider-specific options passed through to pi-ai */
  providerOptions?: Record<string, unknown> | undefined;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
  finishReason: string;
  /** 提供方拒绝请求时的说明；finishReason 为 error 时使用。 */
  errorMessage?: string;
  usage?: {
    input: number;
    output: number;
    cost?: { total: number };
  };
  /** 流式推理进度；正文仍通过 content/chunkWriter 传递。 */
  thinkingEvent?:
    | { type: 'thinking_start' }
    | { type: 'thinking_delta'; delta: string }
    | { type: 'thinking_end'; thinking: string };
  /** pi-ai native content blocks from the completed turn (text/thinking/toolCall + signatures). */
  providerContent?: unknown;
}

// ============================================================================
// CLI Option Types
// ============================================================================

export interface CLIOptions {
  config?: string;
  json?: boolean;
  quiet?: boolean;
}

export interface EmbedOptions extends CLIOptions {
  provider?: string;
  model?: string;
  inputFile?: string;
  batch?: boolean;
}

export interface ChatOptions extends CLIOptions {
  session?: string;
  system?: string;
  systemFile?: string;
  inputFile?: string;
  image?: string[];
  provider?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  log?: string;
  append?: boolean; // Commander.js: --no-append sets this to false
  dryRun?: boolean;
  maxTurns?: number; // Max tool-call turns
}

export interface ImageOptions extends CLIOptions {
  provider?: string;
  model?: string;
  size?: string;
  quality?: string;
  n?: number;
  output?: string;
  outputFormat?: string;
  background?: string;
  inputFile?: string;
  image?: string[];
  mask?: string;
}

export interface ModelConfigOptions extends CLIOptions {
  add?: boolean;
  update?: boolean;
  delete?: boolean;
  show?: boolean;
  all?: boolean;
  name?: string;
  provider?: string;
  set?: string[];
  default?: boolean;
  embedProvider?: string;
  embedModel?: string;
  imageProvider?: string;
  imageModel?: string;
}

// ============================================================================
// bash_exec Tool Types
// ============================================================================

export interface BashExecArgs {
  command: string;
  cwd?: string;
  /** Timeout in seconds for this invocation. Default: 600. Max: 3600. */
  timeout_seconds?: number;
}

export interface BashExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

// ============================================================================
// Output Formatter Types
// ============================================================================

export interface OutputEvent {
  type: 'start' | 'chunk' | 'tool_call' | 'tool_result' | 'complete' | 'error';
  data: unknown;
  timestamp?: number;
}

// ============================================================================
// Input Resolver Types
// ============================================================================

export interface InputSource {
  message?: string | undefined; // CLI argument
  stdin?: boolean | undefined;
  file?: string | undefined;
  images?: string[] | undefined;
}

// ============================================================================
// Error Types
// ============================================================================

export enum ExitCode {
  SUCCESS = 0,
  RUNTIME_ERROR = 1,
  ARGUMENT_ERROR = 2,
  API_ERROR = 3,
  IO_ERROR = 4,
}

export class PAIError extends Error {
  constructor(
    message: string,
    public exitCode: ExitCode,
    public context?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PAIError';
  }
}

// ============================================================================
// LIB Interface Types (new)
// ============================================================================

export interface ChatInput {
  system?: string | null;
  userMessage: MessageContent;
  history?: Message[] | null;
}

export interface ChatConfig {
  provider: string;
  model: string;
  apiKey: string;
  stream?: boolean | null;
  temperature?: number | null;
  maxTokens?: number | null;
  api?: string | null;
  baseUrl?: string | null;
  reasoning?: boolean | null;
  /** Input modalities: ['text'] or ['text', 'image'] */
  input?: string[] | null;
  contextWindow?: number | null;
  providerOptions?: Record<string, unknown> | null;
}

export interface Usage {
  input: number;
  output: number;
  cost?: { total: number };
}

export type ChatEvent =
  | { type: 'start'; provider: string; model: string; messageCount: number; toolCount: number }
  | { type: 'thinking_start' }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'thinking_end'; thinking: string }
  | { type: 'tool_call'; callId: string; name: string; args: unknown }
  | { type: 'tool_output'; callId: string; name: string; stream: 'stdout' | 'stderr'; chunk: string }
  | { type: 'tool_result'; callId: string; name: string; result: unknown }
  | { type: 'complete'; finishReason: string; usage?: Usage; errorMessage?: string }
  | { type: 'chat_end'; newMessages: Message[] };

/**
 * Hooks for intercepting the chat loop at well-defined points.
 */
export interface ChatHooks {
  /**
   * Called after all tool results in a turn are appended to messages,
   * immediately before the next LLM HTTP call is made.
   * Return additional messages to inject (e.g. mid-turn user updates), or [] to skip.
   * Injected messages are appended to the conversation and included in newMessages.
   */
  onBeforeNextTurn?: (messages: readonly Message[]) => Promise<Message[]>

  /**
   * Called immediately before each LLM HTTP call (including the very first one).
   * Receives the full messages array about to be sent and may return a transformed
   * copy. Use this for context-window management: truncating large tool results,
   * dropping stale messages, etc.
   *
   * The returned array replaces the messages sent to the LLM for this call only —
   * the internal messages array (used for newMessages tracking and subsequent turns)
   * is NOT mutated. This keeps the hook side-effect-free with respect to the loop.
   *
   * Return the same array (or a copy with no changes) to leave messages unchanged.
   */
  transformMessagesBeforeCall?: (messages: readonly Message[]) => Message[]
}
