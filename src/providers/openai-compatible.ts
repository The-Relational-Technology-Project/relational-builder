import type { LLMProvider, ChatMessage, StreamCallbacks, ModelInfo, ChatOptions } from './types';
import { communityOpenRoute } from '@/cloud/community-plans';
import { isHumanScale } from '@/human-scale/flag';
import { OPEN_BUILDER_MODELS, isOpenBuilderModel, openRouterRoutingBody } from '@/human-scale/builder-model';

/**
 * Community route: a signed-in builder with no personal key can reach an
 * OpenAI-compatible provider through the LLM proxy, which holds the
 * community's key and meters the call. The session token comes from the
 * community store, which registers itself here at load (no import, so the
 * provider layer stays free of store cycles). Null until registered.
 */
let communityTokenSource: (() => Promise<string | null>) | null = null;
export function setCommunityTokenSource(fn: () => Promise<string | null>): void {
  communityTokenSource = fn;
}
const PROXY_URL: string = import.meta.env.VITE_LLM_PROXY_URL ?? '';

/**
 * OpenAI-compatible provider.
 * Works with: RTP-hosted vLLM, OpenAI API, OpenRouter, any OpenAI-compatible endpoint.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;
  private baseUrl: string;
  private apiKey: string;
  /** Extra fields merged into every chat request body (a router's routing
   *  preferences, for example). Set by the caller that knows the provider. */
  private extraBody: Record<string, unknown> = {};
  private extraBodyFor: ((model: string) => Record<string, unknown>) | null = null;
  private defaultModels: ModelInfo[];
  // Path segment between baseUrl and /chat/completions. Most providers use
  // '/v1'; Google's OpenAI-compatibility layer already includes the version
  // in its base URL, so it passes ''.
  private apiPath: string;
  // BYOK providers aren't configured until a key exists — prevents pointless
  // 401-spamming model fetches on load
  private requiresKey: boolean;
  /** When set, a keyless call goes through the proxy under this
   *  `x-llm-provider` value with the community session token */
  private communityRoute: string | null = null;
  // Optional output cap. When unset, requests omit max_tokens and the
  // endpoint applies its own default — some (OpenRouter) pre-authorize that
  // default against remaining credit, so a cap also keeps low-balance
  // accounts usable.
  private maxTokens?: number;

  constructor(config: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    defaultModels?: ModelInfo[];
    apiPath?: string;
    requiresKey?: boolean;
    maxTokens?: number;
    /** Proxy provider name for keyless community calls (see setCommunityTokenSource) */
    communityRoute?: string;
  }) {
    this.id = config.id;
    this.name = config.name;
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.apiKey = config.apiKey ?? '';
    this.defaultModels = config.defaultModels ?? [];
    this.apiPath = config.apiPath ?? '/v1';
    this.requiresKey = config.requiresKey ?? true;
    this.communityRoute = config.communityRoute ?? null;
    this.maxTokens = config.maxTokens;
  }

  setMaxTokens(n: number | undefined) {
    this.maxTokens = n;
  }

  isConfigured(): boolean {
    if (this.communityRoute && PROXY_URL && !this.apiKey) return true;
    return !!this.baseUrl && (!this.requiresKey || !!this.apiKey);
  }

  /** True when the next call would go through the proxy on the community's key */
  onCommunityRoute(): boolean {
    return !!this.communityRoute && !!PROXY_URL && !this.apiKey;
  }

  setExtraBody(fields: Record<string, unknown>): void {
    this.extraBody = { ...fields };
  }

  /** Like setExtraBody, but computed for each request's model (routing
   *  preferences that differ by model) */
  setExtraBodyForModel(fn: (model: string) => Record<string, unknown>): void {
    this.extraBodyFor = fn;
  }

  setApiKey(key: string) {
    this.apiKey = key;
  }

  setBaseUrl(url: string) {
    this.baseUrl = url.replace(/\/$/, '');
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /** Return hardcoded default models (sync, no API calls) */
  getDefaultModelsList(): ModelInfo[] {
    return this.defaultModels;
  }

  async getModels(): Promise<ModelInfo[]> {
    if (!this.isConfigured()) return this.defaultModels;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;

      const res = await fetch(`${this.baseUrl}${this.apiPath}/models`, { headers });
      if (!res.ok) return this.defaultModels;

      const data = await res.json();
      return (data.data ?? []).map((m: { id: string }) => ({
        id: m.id,
        name: m.id,
        provider: this.id,
      }));
    } catch {
      return this.defaultModels;
    }
  }

  async chat(
    messages: ChatMessage[],
    model: string,
    callbacks: StreamCallbacks,
    signal?: AbortSignal,
    opts?: ChatOptions,
  ): Promise<void> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
    let url = `${this.baseUrl}${this.apiPath}/chat/completions`;
    if (this.onCommunityRoute()) {
      const token = communityTokenSource ? await communityTokenSource() : null;
      if (!token) {
        throw new Error(`Sign in (top right) to build on the community's open model, or add your own ${this.name} key in Settings.`);
      }
      headers['x-llm-provider'] = this.communityRoute!;
      headers['x-community-token'] = token;
      url = PROXY_URL;
    }

    // The prompt carries Anthropic cache-boundary markers (context-builder's
    // CACHE_BREAK in the system prompt, TURN_BREAK at the end of the final
    // user message) — meaningless here, so strip them everywhere
    const stripMarkers = (t: string) =>
      t.replaceAll('<<<RB_CACHE_BREAK>>>', '\n').replaceAll('<<<RB_TURN_BREAK>>>', '\n');
    const cleaned = messages.map(m => {
      if (typeof m.content === 'string') return { ...m, content: stripMarkers(m.content) };
      return {
        ...m,
        content: m.content.map(p =>
          p.type === 'text' ? { ...p, text: stripMarkers(p.text) } : p,
        ),
      };
    });

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: cleaned,
        stream: true,
        // Only the Builder's own proxy knows this flag (see ChatOptions)
        ...(opts?.followUp && url === PROXY_URL ? { follow_up: true } : {}),
        ...(this.maxTokens ? { max_tokens: this.maxTokens } : {}),
        ...this.extraBody,
        ...(this.extraBodyFor ? this.extraBodyFor(model) : {}),
      }),
      signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw new Error(`${this.name} API error (${res.status}): ${text}`);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let fullText = '';
    let buffer = '';
    let metaSent = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6);
          if (data === '[DONE]') continue;

          try {
            const parsed = JSON.parse(data);
            if (!metaSent && (parsed.model || parsed.provider || parsed.system_fingerprint)) {
              metaSent = true;
              callbacks.onMeta?.({
                ...(parsed.model ? { model: String(parsed.model) } : {}),
                ...(parsed.provider ? { provider: String(parsed.provider) } : {}),
                ...(parsed.system_fingerprint ? { systemFingerprint: String(parsed.system_fingerprint) } : {}),
              });
            }
            const choice = parsed.choices?.[0];
            const token = choice?.delta?.content;
            if (token) {
              fullText += token;
              callbacks.onToken(token);
            }
            // Reasoning-capable providers (DeepSeek et al.) stream thinking here
            const reasoning = choice?.delta?.reasoning_content;
            if (reasoning) {
              callbacks.onReasoning?.(reasoning);
            }
            if (choice?.finish_reason) {
              callbacks.onFinishReason?.(choice.finish_reason);
            }
          } catch {
            // skip malformed JSON chunks
          }
        }
      }
      callbacks.onComplete(fullText);
    } catch (err) {
      if (signal?.aborted) return;
      callbacks.onError(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

/**
 * Pre-configured: RTP-hosted open-source model (Tier 1 -- free, no API key).
 * Returns null until VITE_RTP_MODEL_URL is set — the vLLM endpoint isn't
 * live yet, and offering a dead "Free" provider is a trap (people pick it
 * over community access and get "Failed to fetch").
 */
export function createRTPProvider(): OpenAICompatibleProvider | null {
  const baseUrl = import.meta.env.VITE_RTP_MODEL_URL;
  if (!baseUrl) return null;
  return new OpenAICompatibleProvider({
    id: 'rtp-hosted',
    name: 'RTP Community Model',
    baseUrl,
    requiresKey: false,
    defaultModels: [
      { id: 'qwen2.5-coder-32b', name: 'Qwen 2.5 Coder 32B', provider: 'rtp-hosted' },
    ],
  });
}

/** Where Ollama listens out of the box; LM Studio uses :1234, llama.cpp :8080 */
export const LOCAL_MODEL_DEFAULT_URL = 'http://localhost:11434';

/**
 * Pre-configured: a model running on this computer or a box on the same
 * network (Ollama, LM Studio, llama.cpp, vLLM — anything that speaks the
 * OpenAI protocol). No key, no cloud: the sovereignty and outage backstop.
 *
 * The browser calls the endpoint directly, so two things have to hold:
 *  - CORS: Ollama allows localhost origins by default; a hosted Builder
 *    origin needs `OLLAMA_ORIGINS=https://relationalbuilder.org`.
 *  - Mixed content: an https page may call http://localhost (browsers exempt
 *    it) but not http://<LAN IP>. For a shared box in a room, serve the
 *    Builder from that box too, or put https in front of the model.
 * Settings surfaces both when a check fails. See docs/LOCAL-MODEL.md.
 *
 * Expectations are set honestly in the UI: a model that fits on one machine
 * keeps simple tools and edits working; it will not match the cloud default
 * on a full multi-file build.
 */
export function createLocalProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'local',
    name: 'Local model (Ollama)',
    baseUrl: LOCAL_MODEL_DEFAULT_URL,
    requiresKey: false,
    // Curated, not exhaustive: a few coder models that fit on one machine.
    // Once the endpoint answers, its real installed list replaces these.
    defaultModels: [
      { id: 'qwen3-coder:30b', name: 'Qwen3 Coder 30B', provider: 'local' },
      { id: 'qwen2.5-coder:14b', name: 'Qwen 2.5 Coder 14B', provider: 'local' },
      { id: 'qwen2.5-coder:7b', name: 'Qwen 2.5 Coder 7B', provider: 'local' },
      { id: 'gemma3:12b', name: 'Gemma 3 12B', provider: 'local' },
    ],
  });
}

/** Pre-configured: Together AI (Tier 2 -- BYOK, serverless open-source models) */
export function createTogetherProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz',
    defaultModels: [
      { id: 'Qwen/Qwen3-Coder-Next-FP8', name: 'Qwen3 Coder Next', provider: 'together' },
      { id: 'deepseek-ai/DeepSeek-V3.1', name: 'DeepSeek V3.1', provider: 'together' },
      { id: 'Qwen/Qwen3.5-397B-A17B', name: 'Qwen 3.5 397B', provider: 'together' },
      { id: 'MiniMaxAI/MiniMax-M2.7', name: 'MiniMax M2.7', provider: 'together' },
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', name: 'Llama 3.3 70B', provider: 'together' },
      { id: 'google/gemma-4-31B-it', name: 'Gemma 4 31B', provider: 'together' },
    ],
  });
}

/** Pre-configured: Moonshot AI direct (Kimi models, international platform) */
export function createMoonshotProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'moonshot',
    name: 'Moonshot AI',
    baseUrl: 'https://api.moonshot.ai',
    defaultModels: [
      { id: 'kimi-k3', name: 'Kimi K3', provider: 'moonshot' },
    ],
  });
}

/** Pre-configured: DeepSeek direct (open-weight MIT models, lowest frontier prices) */
export function createDeepSeekProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModels: [
      // Stable aliases that track the current release (V4 line)
      { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', provider: 'deepseek' },
    ],
  });
}

/** Pre-configured: Z.ai (GLM open-weight models via the OpenAI-compatible endpoint) */
export function createZaiProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'zai',
    name: 'Z.ai (GLM)',
    baseUrl: 'https://api.z.ai/api/paas',
    apiPath: '/v4',
    defaultModels: [
      { id: 'glm-5.2', name: 'GLM-5.2', provider: 'zai' },
      { id: 'glm-4.7', name: 'GLM-4.7', provider: 'zai' },
      { id: 'glm-4.7-flash', name: 'GLM-4.7 Flash', provider: 'zai' },
    ],
  });
}

/** Pre-configured: Mistral (Devstral open-weight coding line, European provider) */
export function createMistralProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai',
    defaultModels: [
      { id: 'devstral-medium-latest', name: 'Devstral 2', provider: 'mistral' },
      { id: 'devstral-small-latest', name: 'Devstral Small 2', provider: 'mistral' },
      { id: 'mistral-large-latest', name: 'Mistral Large', provider: 'mistral' },
    ],
  });
}

/** Pre-configured: Unbiased (Pareto, via api.unbiased.ai's OpenAI-compatible endpoint) */
export function createUnbiasedProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'unbiased',
    name: 'Unbiased (Pareto)',
    baseUrl: 'https://api.unbiased.ai',
    defaultModels: [
      // 'pareto' tracks the current release; /v1/models replaces this list once a key is set
      { id: 'pareto', name: 'Pareto', provider: 'unbiased' },
    ],
  });
}

/** Pre-configured: Google Gemini (Tier 2 -- BYOK, via Google's OpenAI-compatibility layer) */
export function createGeminiProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiPath: '',
    defaultModels: [
      { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'gemini' },
      { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (Preview)', provider: 'gemini' },
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', provider: 'gemini' },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', provider: 'gemini' },
    ],
  });
}

/** Pre-configured: OpenAI (Tier 2 -- BYOK) */
export function createOpenAIProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    defaultModels: [
      { id: 'gpt-5.5', name: 'GPT-5.5', provider: 'openai' },
      { id: 'gpt-5.2', name: 'GPT-5.2', provider: 'openai' },
    ],
  });
}

/** Pre-configured: OpenRouter (Tier 2 -- BYOK, access to many models) */
export function createOpenRouterProvider(): OpenAICompatibleProvider {
  const communityOpen = communityOpenRoute();
  const openModels = OPEN_BUILDER_MODELS.map(m => ({ id: m.id, name: m.name, provider: 'openrouter' }));
  const p = new OpenAICompatibleProvider({
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    defaultModels: [
      // The open models the bench vouches for, Gemma first: anyone with an
      // OpenRouter key can build with them (BYOK). When community builds
      // switch to an open model, the community route lets a signed-in
      // builder use them with no key (src/human-scale/open-build.ts)
      // Listed first (so picked by default) only when open models are the
      // community path or the flag is on; otherwise Claude stays first and
      // the open models follow as choices
      ...(communityOpen || isHumanScale() ? openModels : []),
      { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5', provider: 'openrouter' },
      { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'openrouter' },
      ...(communityOpen || isHumanScale() ? [] : openModels),
    ],
    ...(communityOpen ? { communityRoute: 'openrouter-community' } : {}),
  });
  // Hosts the board has shown serving a model broken stay out of every call
  // to an open builder model, flag or not (Gemma 26B on an fp4 host built
  // 1 working app in 7; docs/human-scale/BENCH-BOARD.md). Behind the flag
  // the exclusion covers every model, as before.
  p.setExtraBodyForModel(model =>
    isHumanScale() || isOpenBuilderModel(model) ? openRouterRoutingBody(undefined, model) : {},
  );
  return p;
}
