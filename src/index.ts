export { createBashExecTool, BASH_EXEC_TOOL_DESC } from './tools/bash-exec.js';
export type { BashExecOutputCallback, BashExecToolOptions } from './tools/bash-exec.js';
export { detectDangers, PRESET_RULES } from './tools/bash-danger.js';
export type {
  DangerDetectionOptions,
  DangerRule,
  DangerSeverity,
  DangerContext,
  Violation,
  DetectResult,
} from './tools/bash-danger.js';
export {
  processCapture,
  resolveStreamBudget,
  captureFromString,
  StreamCapture,
  DEFAULT_OUTPUT_CAP,
} from './tools/bash-output.js';
export type { OutputCapConfig, ProcessedStream, CapturedStream } from './tools/bash-output.js';
export { analyzeOutputIntent } from './tools/bash-output-intent.js';
export type { OutputIntent } from './tools/bash-output-intent.js';
export { checkPathPolicy, extractFileOps, resolveTarget, matchPattern } from './tools/bash-path-policy.js';
export type { PathPolicy, PathPolicyRule, PathAccess, FileOp } from './tools/bash-path-policy.js';
export { createFileWriteTool } from './tools/file-write.js';
export type { FileWriteArgs, FileWriteResult } from './tools/file-write.js';
export { initPai } from './lib/pai-instance.js';
export { defineTool, nativeToolResult } from './lib/types.js';
export { ImageClient } from './image-client.js';
export type { ImageClientConfig, ImageGenerationRequest, ImageEditRequest, ImageGenerationResponse, GeneratedImage } from './image-client.js';
export { TtsClient } from './tts-client.js';
export type {
  TtsAudioFormat,
  TtsClientConfig,
  TtsGenerationResponse,
  TtsRequest,
  TtsSentenceAlignment,
  TtsWordAlignment,
} from './tts-client.js';
export type { Pai, ChatOptions as PaiChatOptions, ProviderInfo, TtsCallOptions } from './lib/pai-instance.js';
export type {
  ChatInput,
  ChatEvent,
  ChatHooks,
  Message,
  MessageContent,
  NativeToolResult,
  ToolResultContentBlock,
  Tool,
  Usage,
} from './lib/types.js';
