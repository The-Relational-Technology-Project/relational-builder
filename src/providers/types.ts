import type { McpServerRef } from './web-tools';

/** OpenAI-style multimodal content parts (all providers speak this shape;
 *  the llm-proxy translates to Anthropic image blocks server-side) */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

/** The text portion of a message's content */
export function contentToText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text')
    .map(p => p.text)
    .join('\n');
}

/** What the provider says actually served a request — the model id it
 *  reports back and, through a router such as OpenRouter, the upstream host
 *  and any system fingerprint. A model can change under the same name; this
 *  is how a run shows that it did. */
export interface StreamMeta {
  model?: string;
  provider?: string;
  systemFingerprint?: string;
}

export interface StreamCallbacks {
  onToken: (token: string) => void;
  /** Fired once, from the first chunk that names the serving model */
  onMeta?: (meta: StreamMeta) => void;
  /** Summarized model reasoning streamed while it thinks — a progress
   *  signal for the UI, never part of the reply content */
  onReasoning?: (text: string) => void;
  /** Why generation stopped; "length" means it hit the output cap mid-reply */
  onFinishReason?: (reason: string) => void;
  /** A transient upstream failure (rate limit, overload) is being retried
   *  automatically — a chance to tell the person the wait is deliberate */
  onRetry?: (attempt: number, maxAttempts: number) => void;
  onComplete: (fullText: string) => void;
  onError: (error: Error) => void;
}

/** How hard the model deliberates before (and while) it writes — Anthropic's
 *  `output_config.effort` ladder. The Builder picks per pass: a fresh ask gets
 *  the top rung, a continuation or fix pass a lower one (see ChatPanel). */
export type ThinkingEffort = 'low' | 'medium' | 'high' | 'xhigh';

export interface ChatOptions {
  /** Thinking effort for this reply. Claude adaptive-thinking models only —
   *  other providers ignore it. Unset means the provider's default (xhigh). */
  effort?: ThinkingEffort;
  /** Attach Anthropic's server-side web tools (web search + web fetch) so the
   *  model can read linked pages and search for current info. Claude-only —
   *  other providers ignore it. Off by default so internal calls (quality
   *  review, summaries) can never spend money searching the web. */
  webTools?: boolean;
  /** Remote MCP servers (live civic-data endpoints) the model may query
   *  through Anthropic's server-side MCP connector this turn. Claude-only —
   *  other providers ignore it. Empty/unset attaches nothing. */
  mcpServers?: McpServerRef[];
  /** The Builder's own follow-up to an ask already under way (a continuation,
   *  files the model asked for, an automatic fix). On the community plan the
   *  proxy lets these finish a turn that crossed the daily or weekly budget,
   *  within a bounded allowance; a new ask waits for the reset. */
  followUp?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  apiKey?: string;
  baseUrl?: string;
  isDefault?: boolean;
}

export interface LLMProvider {
  readonly id: string;
  readonly name: string;

  /** Whether this provider is ready to use (has required config) */
  isConfigured(): boolean;

  /** List available models */
  getModels(): Promise<ModelInfo[]>;

  /** Send a chat completion request with streaming */
  chat(
    messages: ChatMessage[],
    model: string,
    callbacks: StreamCallbacks,
    signal?: AbortSignal,
    opts?: ChatOptions,
  ): Promise<void>;
}
