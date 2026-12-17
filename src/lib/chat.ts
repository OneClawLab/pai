import type { Writable } from 'node:stream';
import type { ChatInput, ChatConfig, ChatEvent, Message, Tool, ChatHooks } from './types.js';
import { PAIError, ExitCode, isNativeToolResult } from './types.js';
import { LLMClient } from './llm-client.js';

const DEFAULT_MAX_TURNS = 100;

/**
 * Core chat function - implements multi-turn LLM conversation with tool calling.
 * Returns an AsyncGenerator of ChatEvent for progress tracking.
 * Streaming chunks are written to chunkWriter (if non-null).
 */
export async function* chat(
  input: ChatInput,
  config: ChatConfig,
  chunkWriter: Writable | null,
  tools: Tool[],
  signal: AbortSignal,
  maxTurns?: number,
  hooks?: ChatHooks,
): AsyncGenerator<ChatEvent> {
  // Build initial messages array: system + history + userMessage
  const messages: Message[] = [];

  if (input.system) {
    messages.push({ role: 'system', content: input.system });
  }

  if (input.history && input.history.length > 0) {
    messages.push(...input.history);
  }

  messages.push({ role: 'user', content: input.userMessage });

  // Create LLMClient from config, filtering out null values
  const llmClient = new LLMClient({
    provider: config.provider,
    model: config.model,
    apiKey: config.apiKey,
    ...(config.stream !== null && config.stream !== undefined && { stream: config.stream }),
    ...(config.temperature !== null && config.temperature !== undefined && { temperature: config.temperature }),
    ...(config.maxTokens !== null && config.maxTokens !== undefined && { maxTokens: config.maxTokens }),
    ...(config.api !== null && config.api !== undefined && { api: config.api }),
    ...(config.baseUrl !== null && config.baseUrl !== undefined && { baseUrl: config.baseUrl }),
    ...(config.reasoning !== null && config.reasoning !== undefined && { reasoning: config.reasoning }),
    ...(config.input !== null && config.input !== undefined && { input: config.input }),
    ...(config.contextWindow !== null && config.contextWindow !== undefined && { contextWindow: config.contextWindow }),
    ...(config.providerOptions !== null && config.providerOptions !== undefined && { providerOptions: config.providerOptions }),
  });

  // Track new messages produced in this chat session
  const newMessages: Message[] = [];

  let turnsLeft = maxTurns ?? DEFAULT_MAX_TURNS;
  let continueLoop = true;

  try {
    while (continueLoop && turnsLeft > 0) {
      turnsLeft--;

      // Check abort before each LLM call
      if (signal.aborted) {
        throw new PAIError('Chat aborted by signal', ExitCode.RUNTIME_ERROR);
      }

      // Apply caller-supplied message transform (e.g. tool result truncation)
      // before sending to the LLM. The internal messages array is not mutated —
      // only the slice sent to this HTTP call is affected.
      const messagesForCall = hooks?.transformMessagesBeforeCall
        ? hooks.transformMessagesBeforeCall(messages)
        : messages;

      // Yield start event
      yield {
        type: 'start',
        provider: config.provider,
        model: config.model,
        messageCount: messagesForCall.length,
        toolCount: tools.length,
      };

      let assistantMessage: Message;
      let finishReason = 'unknown';
      let usage: { input: number; output: number; cost?: { total: number } } | undefined;
      let errorMessage: string | undefined;
      const toolCallsCollected: Array<{ id: string; name: string; arguments: unknown }> = [];

      if (config.stream) {
        // Streaming mode
        let fullContent = '';
        let providerContent: unknown;

        for await (const response of llmClient.chat(messagesForCall, tools, signal)) {
          if (response.thinkingEvent) {
            yield response.thinkingEvent;
          } else if (response.finishReason === 'streaming') {
            // Streaming text chunk
            if (response.content && chunkWriter !== null) {
              chunkWriter.write(response.content);
            }
            fullContent += response.content;
          } else {
            // Final response
            finishReason = response.finishReason;
            usage = response.usage;
            if (response.errorMessage) errorMessage = response.errorMessage;
            if (response.toolCalls) {
              toolCallsCollected.push(...response.toolCalls);
            }
            if (response.providerContent) providerContent = response.providerContent;
          }
        }

        const streamMsg: Message & { tool_calls?: typeof toolCallsCollected } =
          { role: 'assistant', content: fullContent };
        if (toolCallsCollected.length > 0) streamMsg.tool_calls = toolCallsCollected;
        if (providerContent) streamMsg.providerContent = providerContent;
        assistantMessage = streamMsg;
      } else {
        // Non-streaming mode
        const response = await llmClient.chatComplete(messagesForCall, tools, signal);
        finishReason = response.finishReason;
        usage = response.usage;
        if (response.errorMessage) errorMessage = response.errorMessage;

        if (chunkWriter !== null && response.content) {
          chunkWriter.write(response.content);
        }

        if (response.toolCalls) {
          toolCallsCollected.push(...response.toolCalls);
        }

        const nonStreamMsg: Message & { tool_calls?: typeof toolCallsCollected } =
          { role: 'assistant', content: response.content };
        if (toolCallsCollected.length > 0) nonStreamMsg.tool_calls = toolCallsCollected;
        if (response.providerContent) nonStreamMsg.providerContent = response.providerContent;
        assistantMessage = nonStreamMsg;
      }

      messages.push(assistantMessage);
      newMessages.push(assistantMessage);

      // Yield complete event
      const completeEvent: ChatEvent = {
        type: 'complete',
        finishReason,
        ...(usage ? { usage } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };
      yield completeEvent;

      // Handle tool calls
      if (toolCallsCollected.length > 0) {
        for (const toolCall of toolCallsCollected) {
          yield {
            type: 'tool_call',
            callId: toolCall.id,
            name: toolCall.name,
            args: toolCall.arguments,
          };

          let result: unknown;
          try {
            // Check abort before executing tool
            if (signal.aborted) {
              throw new PAIError('Chat aborted by signal', ExitCode.RUNTIME_ERROR);
            }

            const tool = tools.find(t => t.name === toolCall.name);
            if (!tool) {
              result = { error: `Error: Tool '${toolCall.name}' not found` };
            } else {
              result = await tool.handler(toolCall.arguments, signal);
            }
          } catch (err) {
            if (err instanceof PAIError) throw err;
            result = { error: err instanceof Error ? err.message : String(err) };
          }

          const nativeResult = isNativeToolResult(result) ? result : undefined;

          yield {
            type: 'tool_result',
            callId: toolCall.id,
            name: toolCall.name,
            result: nativeResult ? nativeResult.result : result,
          };

          const toolResultMessage: Message = nativeResult
            ? {
                role: 'tool',
                name: toolCall.name,
                tool_call_id: toolCall.id,
                content: nativeResult.content,
                result: nativeResult.result,
                isError: nativeResult.isError ?? false,
              }
            : {
                role: 'tool',
                name: toolCall.name,
                tool_call_id: toolCall.id,
                content: JSON.stringify(result),
              };
          messages.push(toolResultMessage);
          newMessages.push(toolResultMessage);
        }

        // Allow caller to inject messages (e.g. mid-turn user updates) before next LLM call
        if (hooks?.onBeforeNextTurn) {
          const injected = await hooks.onBeforeNextTurn(messages)
          if (injected.length > 0) {
            messages.push(...injected)
            newMessages.push(...injected)
          }
        }

        // Continue loop to get model response after tool execution
        continueLoop = true;
      } else {        // No tool calls - conversation complete
        continueLoop = false;
      }
    }
  } catch (err) {
    if (err instanceof PAIError) throw err;
    throw new PAIError(
      err instanceof Error ? err.message : String(err),
      ExitCode.API_ERROR,
      { originalError: String(err) },
      err,
    );
  }

  yield { type: 'chat_end', newMessages };
}
