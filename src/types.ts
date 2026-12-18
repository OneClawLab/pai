/**
 * Core type definitions for PAI CLI tool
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
  providerOptions?: Record<string, any>;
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

export type MessageContent = string | object | any[];

export interface Message {
  role: MessageRole;
  content: MessageContent;
  name?: string; // For tool messages
  tool_call_id?: string; // For tool responses
  timestamp?: string; // ISO8601 timestamp
  id?: string; // Optional message ID
}

// ============================================================================
// Tool Types
// ============================================================================

export interface Tool {
  name: string;
  description: string;
  parameters: object; // JSON Schema
  handler: (args: any, signal?: AbortSignal) => Promise<any>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: any;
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
  providerOptions?: Record<string, any> | undefined;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
  finishReason: string;
  usage?: {
    input: number;
    output: number;
    cost?: { total: number };
  };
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

export interface TtsOptions extends CLIOptions {
  provider?: string;
  model?: string;
  voice?: string;
  format?: string;
  sampleRate?: number;
  speechRate?: number;
  loudnessRate?: number;
  emotion?: string;
  emotionScale?: number;
  contextText?: string;
  output?: string;
  alignmentOutput?: string;
  inputFile?: string;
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
  ttsProvider?: string;
  ttsModel?: string;
}

// ============================================================================
// bash_exec Tool Types
// ============================================================================

export interface BashExecArgs {
  command: string;
  cwd?: string;
  /** Timeout in seconds for this invocation. Default: 60. Max: 3600. */
  timeout_seconds?: number;
  /** Short briefing on why/how, for the audit trail. */
  comment?: string;
  /**
   * Max bytes of stdout to return inline. 0 suppresses stdout (still spilled).
   * Unset → tool default (~64KB). Clamped to the hard ceiling (~256KB).
   */
  max_stdout_bytes?: number;
  /** Max bytes of stderr to return inline. Same semantics as max_stdout_bytes. */
  max_stderr_bytes?: number;
}

/** Per-stream truncation metadata when output exceeds the return budget. */
export interface BashExecOutputInfo {
  /** True when stdout and/or stderr were truncated before returning. */
  truncated: boolean;
  /** Spill file holding the captured stdout (only when stdout was truncated). */
  stdoutSpillPath?: string;
  /** Spill file holding the captured stderr (only when stderr was truncated). */
  stderrSpillPath?: string;
  /** Total bytes produced on stdout before truncation. */
  stdoutTotalBytes: number;
  /** Total bytes produced on stderr before truncation. */
  stderrTotalBytes: number;
  /** True when output exceeded the capture ceiling and middle bytes were lost. */
  capExceeded?: boolean;
}

export interface BashExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Present only when output was truncated/spilled (see BashExecOutputInfo). */
  output?: BashExecOutputInfo;
  /** Danger-detection findings (warn-level matches; deny matches block the run). */
  violations?: Array<{ code: string; severity: 'deny' | 'warn'; message: string }>;
}

// ============================================================================
// file_write Tool Types
// ============================================================================

export interface FileWriteArgs {
  path: string;
  content: string;
  mode: 'write' | 'append';
  cwd?: string;
  encoding?: 'utf-8';
  comment: string;
}

export interface FileWriteResult {
  path: string;
  mode: 'write' | 'append';
  bytesWritten: number;
  totalLines: number;
  tail: string;
  tailMode: 'last3lines' | 'last50chars';
}

// ============================================================================
// Output Formatter Types
// ============================================================================

export interface OutputEvent {
  type: 'start' | 'chunk' | 'tool_call' | 'tool_result' | 'complete' | 'error';
  data: any;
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
    public context?: Record<string, any>
  ) {
    super(message);
    this.name = 'PAIError';
  }
}
