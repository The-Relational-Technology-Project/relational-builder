/**
 * Supabase Edge Function: LLM Proxy
 *
 * Accepts OpenAI-compatible /v1/chat/completions requests and routes them
 * to the appropriate upstream LLM provider. Eliminates CORS issues and
 * keeps API keys server-side.
 *
 * Supported providers (via `x-llm-provider` header):
 *   - "anthropic" → Anthropic Messages API (translates format)
 *   - "openai"    → OpenAI API (pass-through)
 *   - "gemini"    → Google Gemini via its OpenAI-compatibility layer (pass-through)
 *   - "openrouter"→ OpenRouter (pass-through)
 *   - "rtp"       → RTP-hosted vLLM (pass-through, no key needed)
 *
 * For BYOK: client sends their API key in the Authorization header.
 * For Tier 1 (RTP): no key required — the function uses RTP_MODEL_URL.
 *
 * Deploy:
 *   supabase functions deploy llm-proxy --no-verify-jwt
 */

// Restrict CORS in production by setting ALLOWED_ORIGINS as a comma-separated
// list of origins. List every origin the app is served from, including the
// canonical apex domain (e.g.
// "https://relationalbuilder.org,https://relational-builder.vercel.app,http://localhost:5173").
// Entries may contain a "*" wildcard to cover preview deploys
// (e.g. "https://*.vercel.app"). Unset = allow all (development default).
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// An origin is allowed if it matches an allowlist entry exactly, or matches a
// wildcard entry where "*" stands in for any run of characters.
function originAllowed(origin: string): boolean {
  return ALLOWED_ORIGINS.some((allowed) => {
    if (!allowed.includes('*')) return allowed === origin;
    const pattern = new RegExp(
      '^' + allowed.split('*').map(escapeRegExp).join('.*') + '$',
    );
    return pattern.test(origin);
  });
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-llm-provider, x-community-token',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.length === 0) {
    // Development default: reflect all origins.
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (origin && originAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  // A disallowed origin gets no Access-Control-Allow-Origin header at all, so
  // the browser blocks it with a clear "no 'Access-Control-Allow-Origin'
  // header is present" error — rather than a misleading mismatch against some
  // other allowed origin, which is easy to misread as a server bug.
  return headers;
}

// Best-effort rate limit (per warm isolate). A determined abuser can still
// rotate IPs or hit cold starts — this guards against accidental loops and
// casual abuse, which is the realistic threat for a BYOK proxy.
//
// Keyed per credential, not per IP: a workshop room shares one NAT'd IP, so
// an IP-keyed limit makes fifty phones on venue WiFi collectively throttle
// each other. Requests that carry a community token or a BYOK key get their
// own bucket; a much looser per-IP bucket remains as a backstop against
// credential-less floods and rotated fake tokens.
const RATE_LIMIT = Number(Deno.env.get('RATE_LIMIT_PER_MIN') ?? '30');
const IP_RATE_LIMIT = Number(
  Deno.env.get('RATE_LIMIT_PER_MIN_PER_IP') ?? String(RATE_LIMIT * 20),
);
const rateBuckets = new Map<string, { count: number; windowStart: number }>();

function bumpBucket(key: string, limit: number, now: number): boolean {
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.windowStart > 60_000) {
    rateBuckets.set(key, { count: 1, windowStart: now });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function isRateLimited(req: Request): boolean {
  const now = Date.now();
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const credential =
    req.headers.get('x-community-token') ?? req.headers.get('Authorization') ?? '';
  if (credential) {
    return (
      bumpBucket(`cred:${credential}`, RATE_LIMIT, now) ||
      bumpBucket(`ip:${ip}`, IP_RATE_LIMIT, now)
    );
  }
  return bumpBucket(`ip:${ip}`, RATE_LIMIT, now);
}

Deno.serve(async (req: Request) => {
  const CORS_HEADERS = corsHeaders(req);

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: CORS_HEADERS });
  }

  if (isRateLimited(req)) {
    return new Response(JSON.stringify({ error: 'Rate limit exceeded — try again in a minute' }), {
      status: 429,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Retry-After': '60' },
    });
  }

  try {
    const provider = req.headers.get('x-llm-provider') ?? 'anthropic';
    const authHeader = req.headers.get('Authorization') ?? '';
    const body = await req.json();

    if (provider === 'anthropic') {
      const communityToken = req.headers.get('x-community-token');
      return await proxyAnthropic(body, authHeader, CORS_HEADERS, communityToken);
    } else if (provider === 'gemini-image') {
      const communityToken = req.headers.get('x-community-token');
      return await proxyGeminiImage(body, authHeader, CORS_HEADERS, communityToken);
    } else if (provider === 'rtp') {
      return await proxyRTP(body, CORS_HEADERS);
    } else if (provider === 'openrouter-community') {
      const communityToken = req.headers.get('x-community-token');
      return await proxyOpenRouterCommunity(body, CORS_HEADERS, communityToken);
    } else {
      // Generic OpenAI-compatible pass-through (openai, gemini, openrouter, etc.)
      return await proxyOpenAI(body, authHeader, getChatCompletionsUrl(provider), CORS_HEADERS);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal proxy error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
});

// ── Community access (Tier 3 — RTP-subsidized key for invited builders) ──
//
// When a signed-in Builder user has no personal key, the client sends their
// Supabase access token in x-community-token. The proxy verifies identity,
// checks the community_members allowlist + weekly token budget, and forwards
// the request using the ANTHROPIC_COMMUNITY_KEY secret. The shared key never
// leaves the server. Usage is metered per email per day and budgeted per
// UTC calendar week (Monday start).

const COMMUNITY_MODELS = (
  Deno.env.get('COMMUNITY_MODELS') ??
  // Canonical covered set (mirrored in the client's community-store). The
  // env secret exists to narrow or extend this in an emergency without a
  // deploy; when it's unset, this list is the source of truth.
  // Fable 5 and 5.1 stay covered for clients that haven't picked up the v6/v9
  // store migrations (Fable 5 → 5.1 → 5.2) yet; neither is in the picker.
  'claude-opus-5-5,claude-fable-5-2,claude-fable-5-1,claude-opus-5,claude-fable-5,claude-opus-4-8,claude-sonnet-5,claude-haiku-4-5'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// If a headline model is retired upstream (e.g. Claude Fable 5's API access
// sunsetting), requests retry once on the mapped fallback so community
// building never breaks on a model sunset. Format: 'model:fallback,...'.
const MODEL_FALLBACKS: Record<string, string> = Object.fromEntries(
  (Deno.env.get('MODEL_FALLBACKS') ??
    'claude-opus-5-5:claude-opus-5,claude-fable-5-2:claude-opus-5-5,claude-fable-5-1:claude-opus-5-5,claude-fable-5:claude-opus-4-8,claude-opus-5:claude-opus-4-8')
    .split(',')
    .map((pair) => pair.split(':').map((s) => s.trim()))
    .filter((p) => p.length === 2 && p[0] && p[1]),
);

// ── Cross-provider outage failover (community chat) ──────────────────
//
// July 29, 2026: Anthropic went down mid-workshop and every community build
// died with it — community access only spoke Anthropic. When Claude is
// unreachable (network error, or 5xx even after one quick retry), community
// requests re-run on the first configured non-Anthropic fallback whose
// community key secret exists. BYOK requests never fail over — a personal
// Claude key must not silently spend the community's Gemini/OpenAI budget.
//
// COMMUNITY_OUTAGE_FALLBACKS reorders/replaces the chain without a deploy
// ('provider:model,…' in priority order); OUTAGE_PROVIDER pins one provider
// to the front and skips the failed-Anthropic-call wait entirely — the
// confirmed-outage lever. Set it while Claude is down, delete it after.

const FALLBACK_KEY_ENVS: Record<string, string> = {
  openai: 'OPENAI_COMMUNITY_KEY',
  gemini: 'GEMINI_COMMUNITY_KEY',
  openrouter: 'OPENROUTER_COMMUNITY_KEY',
  together: 'TOGETHER_COMMUNITY_KEY',
};

// Friendlier names for the in-chat notice; unknown ids show as-is
const FALLBACK_MODEL_NAMES: Record<string, string> = {
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gemini-3.5-flash': 'Gemini 3.5 Flash',
};

interface OutageFallback {
  provider: string;
  model: string;
  apiKey: string;
}

function outageFallbackChain(): OutageFallback[] {
  const chain = (
    Deno.env.get('COMMUNITY_OUTAGE_FALLBACKS') ??
    // Default order: OpenAI's top model, then Gemini's. Entries without a
    // provisioned community key drop out, so the chain is exactly the
    // providers RTP has actually funded.
    'openai:gpt-5.6-sol,gemini:gemini-3.5-flash'
  )
    .split(',')
    .map((pair) => pair.split(':').map((s) => s.trim()))
    .filter((p) => p.length === 2 && p[0] && p[1])
    .map(([provider, model]) => ({
      provider,
      model,
      apiKey: Deno.env.get(FALLBACK_KEY_ENVS[provider] ?? '') ?? '',
    }))
    .filter((f) => !!f.apiKey);

  const forced = Deno.env.get('OUTAGE_PROVIDER');
  if (forced) {
    chain.sort((a, b) => Number(b.provider === forced) - Number(a.provider === forced));
  }
  return chain;
}

/** The original request minus everything Claude-specific: cache markers mean
 *  nothing elsewhere, web_tools is an Anthropic server-side feature, and
 *  Claude's 128k max_tokens can exceed other providers' caps — their own
 *  defaults apply instead. */
function fallbackChatBody(
  body: Record<string, unknown>,
  model: string,
  provider: string,
): Record<string, unknown> {
  // Both Anthropic cache markers: the system-segment boundaries and the
  // turn-context boundary at the end of the final user message.
  const stripMarkers = (t: string) =>
    t.replaceAll('<<<RB_CACHE_BREAK>>>', '\n').replaceAll('<<<RB_TURN_BREAK>>>', '\n');
  type Part = { type?: string; text?: string };
  type Msg = { role: string; content: unknown };
  const messages = ((body.messages as Msg[]) ?? []).map((m) => {
    if (typeof m.content === 'string') return { ...m, content: stripMarkers(m.content) };
    if (Array.isArray(m.content)) {
      return {
        ...m,
        content: (m.content as Part[]).map((p) =>
          p?.type === 'text' && typeof p.text === 'string'
            ? { ...p, text: stripMarkers(p.text) }
            : p,
        ),
      };
    }
    return m;
  });
  const stream = body.stream ?? true;
  return {
    model,
    messages,
    stream,
    // Usage on the final chunk, for community metering. Gemini's
    // compatibility layer reports usage without being asked, so it skips
    // the flag rather than risk an unknown-parameter rejection.
    ...(stream && provider !== 'gemini' ? { stream_options: { include_usage: true } } : {}),
  };
}

/** Try each configured fallback in order; null means none worked and the
 *  caller should surface the original Anthropic failure. */
async function communityOutageFallback(
  body: Record<string, unknown>,
  communityEmail: string,
  CORS_HEADERS: Record<string, string>,
  profile = false,
): Promise<Response | null> {
  for (const fb of outageFallbackChain()) {
    let upstream: Response;
    try {
      upstream = await fetch(getChatCompletionsUrl(fb.provider), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fb.apiKey}`,
        },
        body: JSON.stringify(fallbackChatBody(body, fb.model, fb.provider)),
      });
    } catch {
      continue; // provider unreachable — try the next one
    }
    if (!upstream.ok || !upstream.body) {
      await upstream.text().catch(() => {});
      continue;
    }
    return fallbackResponse(upstream, fb, communityEmail, CORS_HEADERS, body.stream !== false, profile);
  }
  return null;
}

async function fallbackResponse(
  upstream: Response,
  fb: OutageFallback,
  communityEmail: string,
  CORS_HEADERS: Record<string, string>,
  streaming: boolean,
  profile = false,
): Promise<Response> {
  if (!streaming) {
    // Already OpenAI format — meter and pass through
    const data = await upstream.json();
    recordCommunityUsage(
      communityEmail,
      Number(data.usage?.prompt_tokens ?? 0),
      Number(data.usage?.completion_tokens ?? 0),
      0,
      0,
      meterModel(fb.model, profile),
    );
    return new Response(JSON.stringify(data), {
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Streaming: the upstream is already OpenAI-format SSE, so bytes pass
  // through untouched. A notice rides the reasoning channel first (it's a
  // progress signal in the client, never part of the reply), and a scan of
  // the passing chunks picks up usage for metering.
  const reader = upstream.body!.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const modelName = FALLBACK_MODEL_NAMES[fb.model] ?? fb.model;
  const notice = `\n[Claude is unreachable right now — this build is running on ${modelName} instead]\n`;

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: notice } }] })}\n\n`,
        ),
      );
      let scan = '';
      let promptTokens = 0;
      let completionTokens = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
          scan += decoder.decode(value, { stream: true });
          const lines = scan.split('\n');
          scan = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data: ')) continue;
            try {
              const parsed = JSON.parse(trimmed.slice(6));
              if (parsed.usage) {
                promptTokens = Number(parsed.usage.prompt_tokens ?? promptTokens);
                completionTokens = Number(parsed.usage.completion_tokens ?? completionTokens);
              }
            } catch {
              // not JSON ([DONE], keep-alives) — passed through above anyway
            }
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        if (promptTokens > 0 || completionTokens > 0) {
          recordCommunityUsage(communityEmail, promptTokens, completionTokens, 0, 0, meterModel(fb.model, profile));
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

type CommunityGate =
  | { email: string; /** Metered outside the weekly budget (a builder-page request) */ profile: boolean }
  | { error: string; status: number };

// ── Public builder pages: free to build, bounded by construction ─────
//
// A builder's public page (docs/BUILDER-PROFILES.md) builds outside the
// weekly token budget. The client sends `project_id`; the exemption holds
// only when that row is the caller's own project with lineage
// `builder-profile` — and the database allows one such project per
// builder. Profile requests are metered under `<model>:profile` (same
// per-model table, prices at the model's own rates in community-monitor),
// excluded from the weekly sum, and capped on their own by request count.
const PROFILE_REQUESTS_PER_WEEK = Number(Deno.env.get('PROFILE_REQUESTS_PER_WEEK') ?? '300');
const PROFILE_METER_SUFFIX = ':profile';

/** The model id to meter under: profile requests carry the suffix */
function meterModel(model: string, profile: boolean): string {
  return profile && model && !model.endsWith(PROFILE_METER_SUFFIX) ? `${model}${PROFILE_METER_SUFFIX}` : model;
}

async function isOwnProfileProject(
  supabaseUrl: string,
  svc: Record<string, string>,
  userId: string,
  projectId: string,
): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return false;
  const res = await fetch(
    `${supabaseUrl}/rest/v1/projects?id=eq.${encodeURIComponent(projectId)}&owner_id=eq.${encodeURIComponent(userId)}&lineage->>source=eq.builder-profile&select=id`,
    { headers: svc },
  );
  const rows = res.ok ? await res.json() : [];
  return Array.isArray(rows) && rows.length === 1;
}

async function checkCommunityAccess(
  token: string,
  model: string,
  opts: { requiredKeyEnv?: string; skipModelCheck?: boolean; projectId?: string; followUp?: boolean } = {},
): Promise<CommunityGate> {
  const requiredKeyEnv = opts.requiredKeyEnv ?? 'ANTHROPIC_COMMUNITY_KEY';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!supabaseUrl || !serviceKey || !Deno.env.get(requiredKeyEnv)) {
    return { error: 'Community access is not configured on this server', status: 503 };
  }

  // Who is asking? Verify the Supabase access token.
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
  });
  if (!userRes.ok) return { error: 'Sign in to use community access', status: 401 };
  const user = await userRes.json();
  const email = String(user.email ?? '').toLowerCase();
  if (!email) return { error: 'Sign in to use community access', status: 401 };

  if (!opts.skipModelCheck && !COMMUNITY_MODELS.includes(String(model))) {
    return {
      error: `Community access covers ${COMMUNITY_MODELS.join(' and ')} — switch to one of those models, or add your own API key in Settings to use ${model}.`,
      status: 403,
    };
  }

  const svc = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };

  const memberRes = await fetch(
    `${supabaseUrl}/rest/v1/community_members?email=eq.${encodeURIComponent(email)}&select=*`,
    { headers: svc },
  );
  const members = memberRes.ok ? await memberRes.json() : [];
  if (!Array.isArray(members) || members.length === 0) {
    return {
      error: "This email isn't part of the community building pilot yet — reach out to the Relational Tech Project to join, or add your own API key in Settings.",
      status: 403,
    };
  }
  // Generous by design: early adopters deserve great experiences. The DB row
  // can still lower (or raise) any individual member's budget.
  const budget = Number(members[0].weekly_token_budget ?? 20000000);
  // A daily budget sits inside the weekly one (Nov 2026): a heavy day pauses
  // until midnight UTC instead of spending the whole week by Tuesday.
  const dailyBudget = Number(members[0].daily_token_budget ?? 5000000);

  // The gate counts ALL token traffic — input, output, and cache writes/reads
  // (Aug 19 2026; previously input+output only). Cache tokens were ~78% of
  // the heaviest observed day's traffic, so a gate that ignored them capped
  // dollars only in theory (~$187/day at Opus rates vs ~$42 all-inclusive).
  // Cache reads bill at just 0.1x but count fully here — the cap is a blunt
  // token meter, and the community-monitor's per-model estimate stays the
  // honest dollar picture.
  //
  // The budget is weekly (since Sept 2026): usage rows stay per-day, and the
  // gate sums every day since Monday 00:00 UTC.
  const tokensOf = (rows: unknown, day?: string) =>
    Array.isArray(rows)
      ? rows
          .filter((row: Record<string, unknown>) => !day || row.day === day)
          .reduce(
          (sum: number, row: Record<string, unknown>) =>
            sum +
            Number(row.input_tokens ?? 0) +
            Number(row.output_tokens ?? 0) +
            Number(row.cache_creation_tokens ?? 0) +
            Number(row.cache_read_tokens ?? 0),
          0,
        )
      : 0;
  const weekStart = weekStartUtc();
  const [usageRes, profileRes] = await Promise.all([
    fetch(
      `${supabaseUrl}/rest/v1/community_usage?email=eq.${encodeURIComponent(email)}&day=gte.${weekStart}&select=day,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens`,
      { headers: svc },
    ),
    // Builder-page traffic is in the aggregate too; it comes back out here
    fetch(
      `${supabaseUrl}/rest/v1/community_usage_models?email=eq.${encodeURIComponent(email)}&day=gte.${weekStart}&model=like.${encodeURIComponent('*' + PROFILE_METER_SUFFIX)}&select=day,requests,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens`,
      { headers: svc },
    ),
  ]);
  const usage = usageRes.ok ? await usageRes.json() : [];
  const profileUsage = profileRes.ok ? await profileRes.json() : [];
  const used = tokensOf(usage) - tokensOf(profileUsage);
  const today = new Date().toISOString().slice(0, 10);
  const usedToday = tokensOf(usage, today) - tokensOf(profileUsage, today);

  // The builder's own page: outside the weekly budget, under its own cap
  const projectId = String(opts.projectId ?? '');
  if (projectId && (await isOwnProfileProject(supabaseUrl, svc, String(user.id ?? ''), projectId))) {
    const profileRequests = Array.isArray(profileUsage)
      ? profileUsage.reduce((sum: number, row: Record<string, unknown>) => sum + Number(row.requests ?? 0), 0)
      : 0;
    if (profileRequests >= PROFILE_REQUESTS_PER_WEEK) {
      return {
        error: `Your builder page has had ${PROFILE_REQUESTS_PER_WEEK} free builds and edits this week — it resets Monday at midnight UTC. Everything else keeps working as usual.`,
        status: 429,
      };
    }
    return { email, profile: true };
  }

  // A turn under way gets to finish. The Builder marks its own follow-ups
  // to an ask (a continuation, files the model asked for, an automatic
  // fix), and those pass a spent budget until the allowance below is used
  // too. A new ask waits for the reset. The flag comes from the browser, so
  // the allowance is the bound on anyone setting it by hand.
  const grace = opts.followUp ? FOLLOW_UP_GRACE_TOKENS : 0;

  if (used >= budget + grace) {
    return {
      error: "You've reached this week's community building budget — it resets Monday at midnight UTC (Sunday evening in the Americas). Thanks for building!",
      status: 429,
    };
  }

  // Checked after the week, so a spent week gets the weekly words. These
  // words reach the chat as written, including in a browser still running
  // an older Builder, so they carry the whole message on their own.
  if (dailyBudget > 0 && usedToday >= dailyBudget + grace) {
    return {
      error:
        "You've used today's free community building. It resets at midnight UTC (late afternoon or evening in the Americas), and your project is safe. " +
        'To keep building here today, add your own API key in Settings and build with any model it covers (Claude, OpenAI, or many others through OpenRouter; you pay them directly), or run a model on your own computer. ' +
        "If this is a big project, or you're making lots of changes every day, consider using the Builder for design inspiration and first versions, and doing the day-to-day coding elsewhere: connect a code repository and your work goes with you.",
      status: 429,
    };
  }

  return { email, profile: false };
}

/** How far past a spent budget the Builder's own follow-ups may run, so the
 *  turn in progress finishes: about four passes on a very large project. */
const FOLLOW_UP_GRACE_TOKENS = 2_000_000;

/** The UTC date (YYYY-MM-DD) of the Monday that starts the current budget week */
function weekStartUtc(now = new Date()): string {
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - sinceMonday))
    .toISOString()
    .slice(0, 10);
}

function recordCommunityUsage(
  email: string,
  inputTokens: number,
  outputTokens: number,
  cacheWriteTokens = 0,
  cacheReadTokens = 0,
  model = '',
): void {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!supabaseUrl || !serviceKey) return;
  // Metering must not block or fail the response, but it must land: the
  // write is handed to the runtime (keepAlive) so a worker that goes idle
  // the moment the stream ends still finishes it. Un-awaited, about a
  // quarter of calls were never recorded (Nov 2026).
  // The model is the one that actually served (which can differ from the
  // request on a retirement or outage fallback) — community-monitor prices
  // each model at its own rates, so Fable sessions project at Fable prices.
  const write = fetch(`${supabaseUrl}/rest/v1/rpc/increment_community_usage`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      p_email: email,
      p_input: inputTokens,
      p_output: outputTokens,
      p_cache_write: cacheWriteTokens,
      p_cache_read: cacheReadTokens,
      p_model: model || null,
    }),
  })
    .then(() => {})
    .catch(() => {});
  keepAlive(write);
}

/** Ask the edge runtime to keep this worker up until the promise settles */
function keepAlive(work: Promise<unknown>): void {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  try {
    rt?.waitUntil?.(work);
  } catch {
    // no runtime hook (local serve, tests): the write still runs
  }
}

// ── Gemini image generation (flyer art, icons, imagery for apps) ─────
//
// Not a chat: one prompt in, one image out as a data URL. BYOK Gemini keys
// pass straight through; community members draw on the GEMINI_COMMUNITY_KEY
// secret under the same allowlist and weekly budget as chat. Image output
// meters as output tokens (Gemini bills ~1290 tokens per generated image).

const IMAGE_MODEL = Deno.env.get('COMMUNITY_IMAGE_MODEL') ?? 'gemini-3.1-flash-image';

async function proxyGeminiImage(
  body: Record<string, unknown>,
  authHeader: string,
  CORS_HEADERS: Record<string, string>,
  communityToken: string | null,
): Promise<Response> {
  const jsonHeaders = { ...CORS_HEADERS, 'Content-Type': 'application/json' };

  let apiKey = authHeader.replace(/^Bearer\s+/i, '');
  let communityEmail: string | null = null;
  if (!apiKey && communityToken) {
    const gate = await checkCommunityAccess(communityToken, IMAGE_MODEL, {
      requiredKeyEnv: 'GEMINI_COMMUNITY_KEY',
      skipModelCheck: true,
    });
    if ('error' in gate) {
      return new Response(JSON.stringify({ error: gate.error }), {
        status: gate.status,
        headers: jsonHeaders,
      });
    }
    communityEmail = gate.email;
    apiKey = Deno.env.get('GEMINI_COMMUNITY_KEY') ?? '';
  }
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Missing API key' }), {
      status: 401,
      headers: jsonHeaders,
    });
  }

  const prompt = String(body.prompt ?? '').trim();
  if (!prompt) {
    return new Response(JSON.stringify({ error: 'Missing prompt' }), {
      status: 400,
      headers: jsonHeaders,
    });
  }

  const upstream = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    },
  );
  if (!upstream.ok) {
    const text = await upstream.text();
    let friendly = `Image generation failed (${upstream.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error?.message) friendly = String(parsed.error.message);
    } catch { /* keep the fallback */ }
    return new Response(JSON.stringify({ error: friendly }), {
      status: upstream.status,
      headers: jsonHeaders,
    });
  }

  const data = await upstream.json();
  type GeminiPart = { text?: string; inlineData?: { mimeType?: string; data?: string } };
  const parts: GeminiPart[] = data?.candidates?.[0]?.content?.parts ?? [];
  const img = parts.find((p) => p?.inlineData?.data);
  if (!img?.inlineData?.data) {
    return new Response(
      JSON.stringify({ error: 'The model returned no image — try rephrasing the prompt' }),
      { status: 502, headers: jsonHeaders },
    );
  }

  if (communityEmail) {
    const usage = data?.usageMetadata ?? {};
    recordCommunityUsage(
      communityEmail,
      Number(usage.promptTokenCount ?? 0),
      Number(usage.candidatesTokenCount ?? 1290),
      0,
      0,
      IMAGE_MODEL,
    );
  }

  const note = parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('\n') || null;
  return new Response(
    JSON.stringify({
      image: `data:${img.inlineData.mimeType ?? 'image/png'};base64,${img.inlineData.data}`,
      note,
    }),
    { headers: jsonHeaders },
  );
}

// ── Anthropic (translate OpenAI format → Anthropic Messages API) ─────

// Models on the adaptive-thinking API surface (Opus 4.7+, Sonnet 5, Fable;
// `opus-5` also matches Opus 5.5, which can't turn thinking off and defaults
// to medium effort — the explicit effort below is what keeps builds at xhigh).
// On Sonnet 5 adaptive thinking runs even when the field is omitted — set it
// explicitly with display: "summarized" so the reasoning streams back as a
// progress signal instead of a silent stall.
const ADAPTIVE_THINKING_RE = /opus-(4-[78]|5)|sonnet-5|fable/;

// Models whose classifier declines should re-run server-side on Anthropic's
// recommended fallback (beta: server-side-fallback-2026-07-01).
const REFUSAL_FALLBACK_RE = /opus-5|fable/;

// Thinking effort a client may ask for on an adaptive-thinking model. The
// ladder is Anthropic's `output_config.effort`; `max` is deliberately left
// out (nothing in the Builder should spend that on a shared key).
const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh']);
function effortFor(requested: unknown): string {
  return typeof requested === 'string' && EFFORT_LEVELS.has(requested) ? requested : 'xhigh';
}

// Anthropic server-side web tools — attached when the client sends
// `web_tools: true` (chat turns only; the Builder's internal calls never set
// it). Lets the model read pages the builder links and search for current
// info without any scraping service. The _20260209 variants require the
// adaptive-thinking model set; max_uses bounds per-turn spend since web
// search bills per search.
const WEB_TOOLS = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
  { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 6 },
];

// Anthropic's server-side MCP connector — attached when the client sends
// `mcp_servers: [{name, url, label}]` (chat turns in/near a city with a live
// open-data endpoint; see src/knowledge/civic-data.ts). Anthropic holds the
// MCP session and runs tools/list + tools/call itself, so the model can read
// real civic data mid-turn — during planning, not only inside a built app.
// Mirrors src/providers/web-tools.ts: only public TLS servers with
// slug-shaped names, at most four, and every server needs its own
// mcp_toolset entry or the request is rejected.
const MCP_CONNECTOR_BETA = 'mcp-client-2025-11-20';
type McpServerRef = { name: string; url: string; label: string };
function sanitizeMcpServers(input: unknown): McpServerRef[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: McpServerRef[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const { name, url, label } = raw as Record<string, unknown>;
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) continue;
    if (typeof url !== 'string' || !/^https:\/\/[^\s"'<>]+$/.test(url)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, url, label: typeof label === 'string' && label.trim() ? label.trim() : name });
    if (out.length === 4) break;
  }
  return out;
}

// Output ceiling when the client doesn't say: real multi-file builds need far
// more than the old 8192, and adaptive thinking at xhigh effort spends from
// the same budget — Opus/Sonnet/Fable stream up to 128k. Haiku 4.5 caps at
// 64k total output.
function defaultMaxTokens(model: string): number {
  return /haiku/.test(model) ? 32000 : 128000;
}

async function proxyAnthropic(
  body: Record<string, unknown>,
  authHeader: string,
  CORS_HEADERS: Record<string, string>,
  communityToken: string | null = null,
): Promise<Response> {
  let apiKey = authHeader.replace(/^Bearer\s+/i, '');
  let communityEmail: string | null = null;
  let communityProfile = false;

  if (!apiKey && communityToken) {
    const gate = await checkCommunityAccess(communityToken, String(body.model ?? ''), {
      projectId: typeof body.project_id === 'string' ? body.project_id : undefined,
      followUp: body.follow_up === true,
    });
    if ('error' in gate) {
      return new Response(JSON.stringify({ error: gate.error }), {
        status: gate.status,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
    communityEmail = gate.email;
    communityProfile = gate.profile;
    apiKey = Deno.env.get('ANTHROPIC_COMMUNITY_KEY') ?? '';
  }

  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Missing API key' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // The confirmed-outage lever: when OUTAGE_PROVIDER is set, community chat
  // (still gated and budgeted above) skips Anthropic entirely — an operator
  // set it because Claude is down, so don't make every build wait out a
  // doomed call first. If no fallback key is usable, fall through and try
  // Claude anyway.
  if (communityEmail && Deno.env.get('OUTAGE_PROVIDER')) {
    const fallback = await communityOutageFallback(body, communityEmail, CORS_HEADERS, communityProfile);
    if (fallback) return fallback;
  }

  // Translate OpenAI messages format to Anthropic format.
  // Content may be a string or OpenAI-style parts (text / image_url) —
  // image data URLs become Anthropic base64 image blocks.
  type OpenAIPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url?: { url?: string } };
  type OpenAIMessage = { role: string; content: string | OpenAIPart[] };

  function toAnthropicContent(content: string | OpenAIPart[]): unknown {
    if (typeof content === 'string') return content;
    return content
      .map((part) => {
        if (part.type === 'text') return { type: 'text', text: part.text };
        if (part.type === 'image_url') {
          const url = part.image_url?.url ?? '';
          const dataMatch = url.match(/^data:(image\/[\w+.-]+);base64,(.+)$/s);
          if (dataMatch) {
            return {
              type: 'image',
              source: { type: 'base64', media_type: dataMatch[1], data: dataMatch[2] },
            };
          }
          if (url) return { type: 'image', source: { type: 'url', url } };
        }
        return null;
      })
      .filter(Boolean);
  }

  function contentText(content: string | OpenAIPart[]): string {
    if (typeof content === 'string') return content;
    return content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
  }

  const messages = (body.messages as OpenAIMessage[]) ?? [];
  const systemMsg = messages.find((m) => m.role === 'system');
  const conversationMsgs = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: toAnthropicContent(m.content) }));

  const model = String(body.model ?? '');
  const mcpServers = sanitizeMcpServers(body.mcp_servers);
  const anthropicBody: Record<string, unknown> = {
    model: body.model,
    max_tokens: (body.max_tokens as number) ?? defaultMaxTokens(model),
    stream: body.stream ?? true,
    messages: conversationMsgs,
  };
  if (ADAPTIVE_THINKING_RE.test(model)) {
    anthropicBody.thinking = { type: 'adaptive', display: 'summarized' };
    // xhigh is the documented sweet spot for coding/agentic work on these
    // models — it buys real design and architecture thinking on first builds.
    // Effort errors on Haiku, so it stays gated on the same model set. The
    // client lowers it per pass (`effort`, non-standard flag): continuation
    // and fix passes don't need first-build deliberation, and at xhigh a
    // continuation once thought for five minutes and then died at this
    // function's wall clock mid-file. Unknown values fall back to xhigh.
    anthropicBody.output_config = { effort: effortFor(body.effort) };
    const tools: Record<string, unknown>[] = [];
    if (body.web_tools === true) tools.push(...WEB_TOOLS);
    if (mcpServers.length > 0) {
      anthropicBody.mcp_servers = mcpServers.map((s) => ({ type: 'url', url: s.url, name: s.name }));
      tools.push(...mcpServers.map((s) => ({ type: 'mcp_toolset', mcp_server_name: s.name })));
    }
    if (tools.length > 0) anthropicBody.tools = tools;
  }
  // Opus 5 and Fable 5.x run safety classifiers that can decline a request
  // (stop_reason "refusal") — rare false positives happen on benign builds.
  // The server-side fallback re-runs a declined request on Anthropic's
  // recommended substitute (Opus 4.8 for cyber-category declines) inside the
  // same call, so a community builder sees a working build instead of a
  // silent dead stream. Anthropic's stated default for these models.
  if (REFUSAL_FALLBACK_RE.test(model)) {
    anthropicBody.fallbacks = 'default';
  }
  // The Builder marks stability boundaries in its system prompt; each
  // boundary becomes a prompt-cache breakpoint (stable instructions and
  // the project-files snapshot base cache at ~0.1× on repeat sends, which
  // is most of a build conversation's input). Max 4 breakpoints per
  // request; the client uses at most 3 (two system + the history one).
  //
  // 1-hour TTL, not the 5-minute default. A builder reads the reply, looks
  // at the preview, thinks, and types — the gap between turns is routinely
  // longer than five minutes, so every turn was expiring and re-writing the
  // whole prompt at 1.25× and never reading it back. One real editing day
  // ran 15 requests for 1.8M tokens at a $6.06/MTok blended rate, which is
  // above the plain input rate and just under the cache-WRITE rate: the
  // signature of a cache that is written every turn and read never. A 1h
  // write costs 2× instead of 1.25×, so this is a loss on a one-shot
  // conversation and a large win from the third turn on.
  const CACHE_BREAK = '<<<RB_CACHE_BREAK>>>';
  const cachedBlock = (p: string) => ({
    type: 'text',
    text: p,
    cache_control: { type: 'ephemeral', ttl: '1h' },
  });
  // Fully-cacheable protocol (clients since 2026-08-19): a TRAILING marker
  // says every system segment — including the last — is stable, because the
  // volatile per-turn context moved to the end of the user message (see
  // TURN_BREAK below). Older clients (no trailing marker) still carry the
  // volatile tail as the last system segment: all-but-last cached, and no
  // history breakpoint — their system changes every turn, so caching the
  // history would write at 2× and never read.
  let fullyCacheableSystem = false;
  if (systemMsg) {
    const rawParts = contentText(systemMsg.content)
      .split(CACHE_BREAK)
      .map((p) => p.trim());
    fullyCacheableSystem = rawParts.length > 1 && rawParts[rawParts.length - 1] === '';
    const parts = rawParts.filter(Boolean);
    anthropicBody.system =
      parts.length === 0
        ? ''
        : fullyCacheableSystem
          ? parts.map(cachedBlock)
          : parts.length > 1
            ? parts.map((p, i) => (i < parts.length - 1 ? cachedBlock(p) : { type: 'text', text: p }))
            : parts[0];
  }

  // The volatile per-turn context (changed files, retrieval results) arrives
  // after TURN_BREAK at the end of the final user message. Split it out: the
  // text BEFORE the marker is the persistent message — the exact bytes that
  // reappear in history next turn — so the history cache breakpoint lands on
  // its last block, and the context after the marker rides as a final
  // uncached block. Next turn reads the whole conversation back at ~0.1×.
  const TURN_BREAK = '<<<RB_TURN_BREAK>>>';
  const lastMsg = conversationMsgs[conversationMsgs.length - 1];
  if (lastMsg && lastMsg.role === 'user') {
    type Block = { type: string; text?: string; cache_control?: unknown };
    let blocks: Block[] =
      typeof lastMsg.content === 'string'
        ? [{ type: 'text', text: lastMsg.content }]
        : [...(lastMsg.content as Block[])];
    let turnContext: string | null = null;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'text' && typeof b.text === 'string' && b.text.includes(TURN_BREAK)) {
        const at = b.text.indexOf(TURN_BREAK);
        // Strip exactly the one '\n' the client added before the marker —
        // never more. The same message reappears verbatim in history next
        // turn, and any byte difference here would miss the cache forever.
        let pre = b.text.slice(0, at);
        if (pre.endsWith('\n')) pre = pre.slice(0, -1);
        turnContext = b.text.slice(at + TURN_BREAK.length).trim();
        if (pre) blocks[i] = { ...b, text: pre };
        else blocks.splice(i, 1);
        break;
      }
    }
    if (fullyCacheableSystem || turnContext !== null) {
      if (fullyCacheableSystem && blocks.length > 0) {
        blocks = [
          ...blocks.slice(0, -1),
          { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral', ttl: '1h' } },
        ];
      }
      if (turnContext) blocks.push({ type: 'text', text: turnContext });
      lastMsg.content = blocks;
    }
  }

  const callAnthropic = (payload: Record<string, unknown>) => {
    const betas = [
      ...(payload.fallbacks ? ['server-side-fallback-2026-07-01'] : []),
      ...(payload.mcp_servers ? [MCP_CONNECTOR_BETA] : []),
    ];
    return fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        ...(betas.length > 0 ? { 'anthropic-beta': betas.join(',') } : {}),
      },
      body: JSON.stringify(payload),
    });
  };

  let upstream: Response | null = null;
  try {
    upstream = await callAnthropic(anthropicBody);
  } catch (err) {
    // Network-level failure reaching Anthropic. BYOK: surface it — the
    // person owns the key and picked the provider. Community: treat it as
    // an outage and let the failover below take a shot.
    if (!communityEmail) throw err;
  }

  // A 404 for a mapped model means it was retired upstream — retry once with
  // the fallback. Nothing has streamed yet, so the retry is invisible; the
  // fallback (Opus-class) sits on the same adaptive-thinking surface, so the
  // already-built request body stays valid.
  if (upstream && !upstream.ok && upstream.status === 404 && MODEL_FALLBACKS[model]) {
    await upstream.text(); // drain the error body before refetching
    anthropicBody.model = MODEL_FALLBACKS[model];
    // The refusal-fallback param rides only on models in the refusal set
    if (!REFUSAL_FALLBACK_RE.test(MODEL_FALLBACKS[model])) {
      delete anthropicBody.fallbacks;
    }
    upstream = await callAnthropic(anthropicBody);
  }

  // Outage failover — community chat only. One quick same-provider retry
  // first: a lone 529 on a busy evening shouldn't switch providers, but a
  // dead API shouldn't strand a workshop either (July 29). Nothing has
  // streamed yet on any of these paths, so the switch is invisible except
  // for the notice the fallback stream carries.
  if (communityEmail && (!upstream || upstream.status >= 500)) {
    if (upstream) await upstream.text().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      upstream = await callAnthropic(anthropicBody);
    } catch {
      upstream = null;
    }
    if (!upstream || upstream.status >= 500) {
      const fallback = await communityOutageFallback(body, communityEmail, CORS_HEADERS, communityProfile);
      if (fallback) {
        if (upstream) await upstream.text().catch(() => {});
        return fallback;
      }
    }
  }

  if (!upstream) {
    return new Response(
      JSON.stringify({
        error: 'Claude is unreachable right now and no fallback provider answered — try again in a few minutes.',
      }),
      { status: 503, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } },
    );
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  if (!body.stream) {
    // Non-streaming: translate Anthropic response to OpenAI format.
    // Thinking blocks can precede the text block — find the text explicitly.
    const data = await upstream.json();
    const content =
      data.content?.find((b: { type?: string }) => b.type === 'text')?.text ?? '';
    if (communityEmail) {
      recordCommunityUsage(
        communityEmail,
        Number(data.usage?.input_tokens ?? 0),
        Number(data.usage?.output_tokens ?? 0),
        Number(data.usage?.cache_creation_input_tokens ?? 0),
        Number(data.usage?.cache_read_input_tokens ?? 0),
        meterModel(String(data.model ?? anthropicBody.model ?? ''), communityProfile),
      );
    }
    const openaiResponse = {
      id: data.id,
      object: 'chat.completion',
      model: data.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: data.stop_reason ?? 'stop' }],
      usage: data.usage,
    };
    return new Response(JSON.stringify(openaiResponse), {
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Streaming: translate Anthropic SSE events to OpenAI SSE format
  const reader = upstream.body?.getReader();
  if (!reader) throw new Error('No response body from Anthropic');

  // Held open until the pump's finally block has metered the turn, so a
  // browser that goes away mid-reply doesn't take the usage record with it.
  let pumpDone: () => void = () => {};
  keepAlive(new Promise<void>((resolve) => { pumpDone = resolve; }));

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let buffer = '';
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheWriteTokens = 0;
      let cacheReadTokens = 0;
      // The model that actually serves (message_start reports it) — after a
      // retirement fallback this differs from the client's request, and the
      // metering row should price at the serving model's rates.
      let servedModel = String(anthropicBody.model ?? '');
      // Streamed server_tool_use blocks (web search / fetch): accumulate the
      // tool input as it arrives so a human progress line ("Searching the
      // web: …") can ride the reasoning channel when the call fires.
      const toolBlocks = new Map<number, { name: string; json: string; server?: string }>();
      // How many times the model searched, read a page or called city data
      // this turn: each one is another full read of the prompt. Logged
      // (counts only, never content) so a costly turn can be explained.
      const toolCalls: Record<string, number> = {};
      const mcpLabels = new Map(mcpServers.map((s) => [s.name, s.label]));

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data: ')) continue;
            const data = trimmed.slice(6);

            try {
              const parsed = JSON.parse(data);
              if (parsed.type === 'message_start' && parsed.message?.usage) {
                inputTokens = Number(parsed.message.usage.input_tokens ?? 0);
                cacheWriteTokens = Number(parsed.message.usage.cache_creation_input_tokens ?? 0);
                cacheReadTokens = Number(parsed.message.usage.cache_read_input_tokens ?? 0);
                if (parsed.message.model) servedModel = String(parsed.message.model);
              } else if (parsed.type === 'message_delta') {
                if (parsed.usage) {
                  // The closing usage is the whole turn. When the model
                  // searched, read a page or called city data, every round
                  // re-read the prompt, and message_start only carried the
                  // first round, so input was undercounted about 2.5x.
                  // Never go below what message_start reported.
                  const u = parsed.usage;
                  outputTokens = Math.max(outputTokens, Number(u.output_tokens ?? 0));
                  inputTokens = Math.max(inputTokens, Number(u.input_tokens ?? 0));
                  cacheWriteTokens = Math.max(cacheWriteTokens, Number(u.cache_creation_input_tokens ?? 0));
                  cacheReadTokens = Math.max(cacheReadTokens, Number(u.cache_read_input_tokens ?? 0));
                }
                // Tell the client WHY generation stopped — "length" means the
                // reply was cut off at max_tokens and may end mid-file
                if (parsed.delta?.stop_reason) {
                  const finish =
                    parsed.delta.stop_reason === 'max_tokens' ? 'length' : 'stop';
                  const chunk = {
                    choices: [{ index: 0, delta: {}, finish_reason: finish }],
                  };
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
                }
              } else if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
                // Emit as OpenAI-format SSE
                const chunk = {
                  choices: [{ index: 0, delta: { content: parsed.delta.text } }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              } else if (
                parsed.type === 'content_block_delta' &&
                parsed.delta?.type === 'thinking_delta' &&
                parsed.delta?.thinking
              ) {
                // Summarized reasoning → progress signal for the client UI
                // (reasoning_content is the de-facto OpenAI-format field)
                const chunk = {
                  choices: [{ index: 0, delta: { reasoning_content: parsed.delta.thinking } }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              } else if (
                parsed.type === 'content_block_start' &&
                parsed.content_block?.type === 'server_tool_use'
              ) {
                toolBlocks.set(Number(parsed.index), {
                  name: String(parsed.content_block.name ?? ''),
                  json: '',
                });
              } else if (
                parsed.type === 'content_block_start' &&
                parsed.content_block?.type === 'mcp_tool_use'
              ) {
                toolBlocks.set(Number(parsed.index), {
                  name: String(parsed.content_block.name ?? ''),
                  json: '',
                  server: String(parsed.content_block.server_name ?? ''),
                });
              } else if (
                parsed.type === 'content_block_start' &&
                parsed.content_block?.type === 'mcp_tool_result' &&
                parsed.content_block?.is_error
              ) {
                // A failed civic-data call is worth a line; a good one is
                // just the reply continuing
                const chunk = {
                  choices: [{ index: 0, delta: { reasoning_content: '\n[The city data endpoint returned an error]\n' } }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              } else if (
                parsed.type === 'content_block_delta' &&
                parsed.delta?.type === 'input_json_delta' &&
                toolBlocks.has(Number(parsed.index))
              ) {
                toolBlocks.get(Number(parsed.index))!.json += String(parsed.delta.partial_json ?? '');
              } else if (
                parsed.type === 'content_block_stop' &&
                toolBlocks.has(Number(parsed.index))
              ) {
                const block = toolBlocks.get(Number(parsed.index))!;
                toolBlocks.delete(Number(parsed.index));
                const kind = block.server !== undefined ? 'mcp' : block.name || 'tool';
                toolCalls[kind] = (toolCalls[kind] ?? 0) + 1;
                let note = block.name === 'web_fetch' ? '\n[Reading a web page]\n' : '\n[Searching the web]\n';
                if (block.server !== undefined) {
                  // "arcgis__query_data" → "query data", against the city's name
                  const where = mcpLabels.get(block.server) ?? block.server ?? 'the city';
                  const what = block.name.replace(/^[a-z0-9]+__/, '').replace(/_/g, ' ');
                  note = `\n[Asking ${where} open data: ${what || 'query'}]\n`;
                }
                try {
                  const input = JSON.parse(block.json || '{}') as { query?: string; url?: string };
                  if (block.name === 'web_search' && input.query) note = `\n[Searching the web: "${input.query}"]\n`;
                  if (block.name === 'web_fetch' && input.url) note = `\n[Reading ${input.url}]\n`;
                } catch { /* keep the generic note */ }
                const chunk = {
                  choices: [{ index: 0, delta: { reasoning_content: note } }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              }
            } catch {
              // skip non-JSON lines
            }
          }
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        if (communityEmail && (inputTokens > 0 || outputTokens > 0)) {
          recordCommunityUsage(
            communityEmail,
            inputTokens,
            outputTokens,
            cacheWriteTokens,
            cacheReadTokens,
            meterModel(servedModel, communityProfile),
          );
          console.log(
            'turn-usage ' +
              JSON.stringify({
                model: servedModel,
                project: typeof body.project_id === 'string' ? body.project_id.slice(0, 8) : null,
                input: inputTokens,
                output: outputTokens,
                cache_write: cacheWriteTokens,
                cache_read: cacheReadTokens,
                tools: toolCalls,
              }),
          );
        }
        pumpDone();
      }
    },
  });

  return new Response(stream, {
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

// ── RTP Community Model (Tier 1 — no key required) ───────────────────

async function proxyRTP(
  body: Record<string, unknown>,
  CORS_HEADERS: Record<string, string>,
): Promise<Response> {
  const rtpUrl = Deno.env.get('RTP_MODEL_URL') ?? 'https://api.relationaltech.org';
  return proxyOpenAI(body, '', `${rtpUrl}/v1/chat/completions`, CORS_HEADERS);
}

// ── Generic OpenAI-compatible pass-through ───────────────────────────

async function proxyOpenAI(
  body: Record<string, unknown>,
  authHeader: string,
  endpointUrl: string,
  CORS_HEADERS: Record<string, string>,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authHeader) headers['Authorization'] = authHeader;

  const upstream = await fetch(endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  // Stream the response back with CORS headers
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': upstream.headers.get('Content-Type') ?? 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
  });
}

// ── Community access on open models (the human-scale branch) ─────────
//
// A signed-in community member with no personal key can build on an open
// model through OpenRouter, on the OPENROUTER_COMMUNITY_KEY secret, under
// the same allowlist and weekly budget as Claude. Only the models in
// COMMUNITY_OPEN_MODELS are covered (the bench's picks; the client mirrors
// the list in src/human-scale/builder-model.ts). COMMUNITY_OPEN_IGNORE_HOSTS
// keeps named upstream hosts out of the rotation, since one model name is
// served by several hosts and a host can serve it broken. The serving host
// comes back in the stream as OpenRouter sends it, so the client can record
// it. Usage is metered from the stream's final usage chunk when OpenRouter
// sends one, else estimated from characters (chars/4) and said so in the log.

const COMMUNITY_OPEN_MODELS = (
  Deno.env.get('COMMUNITY_OPEN_MODELS') ??
  'google/gemma-4-31b-it,z-ai/glm-4.5-air,google/gemma-4-26b-a4b-it,openai/gpt-oss-120b'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const COMMUNITY_OPEN_IGNORE_HOSTS = (Deno.env.get('COMMUNITY_OPEN_IGNORE_HOSTS') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

async function proxyOpenRouterCommunity(
  body: Record<string, unknown>,
  CORS_HEADERS: Record<string, string>,
  communityToken: string | null,
): Promise<Response> {
  const jsonHeaders = { ...CORS_HEADERS, 'Content-Type': 'application/json' };
  if (!communityToken) {
    return new Response(JSON.stringify({ error: 'Sign in to build on the community open model, or add your own key in Settings.' }), {
      status: 401,
      headers: jsonHeaders,
    });
  }
  const model = String(body.model ?? '');
  if (!COMMUNITY_OPEN_MODELS.includes(model)) {
    return new Response(
      JSON.stringify({
        error: `Community access covers these open models: ${COMMUNITY_OPEN_MODELS.join(', ')} — pick one of those, or add your own OpenRouter key in Settings to use ${model}.`,
      }),
      { status: 403, headers: jsonHeaders },
    );
  }
  const gate = await checkCommunityAccess(communityToken, model, {
    requiredKeyEnv: 'OPENROUTER_COMMUNITY_KEY',
    skipModelCheck: true,
    followUp: body.follow_up === true,
  });
  if ('error' in gate) {
    return new Response(JSON.stringify({ error: gate.error }), { status: gate.status, headers: jsonHeaders });
  }
  const apiKey = Deno.env.get('OPENROUTER_COMMUNITY_KEY') ?? '';

  // The request goes up as the client wrote it, minus anything that is not
  // the chat itself, plus the host exclusion and a usage chunk at the end
  const chat: Record<string, unknown> = { ...body };
  for (const k of ['project_id', 'web_tools', 'mcp_servers', 'effort', 'provider', 'follow_up']) delete chat[k];
  const upstreamBody = {
    ...chat,
    ...(COMMUNITY_OPEN_IGNORE_HOSTS.length ? { provider: { ignore: COMMUNITY_OPEN_IGNORE_HOSTS } } : {}),
    ...(body.stream ? { stream_options: { include_usage: true } } : {}),
  };
  const upstream = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': Deno.env.get('APP_URL') ?? 'https://builder.relationaltechproject.org',
      'X-Title': 'Relational Builder (community, open model)',
    },
    body: JSON.stringify(upstreamBody),
  });

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    console.error('community open-model upstream error', upstream.status, text.slice(0, 500));
    return new Response(
      JSON.stringify({
        error:
          upstream.status === 429
            ? 'The open model is busy right now — try again in a moment'
            : 'The open model is unavailable right now — try again shortly',
      }),
      { status: upstream.status === 429 ? 429 : 502, headers: jsonHeaders },
    );
  }

  const email = gate.email;
  const sentChars = JSON.stringify(chat.messages ?? '').length;

  if (!body.stream) {
    const data = await upstream.json();
    const u = (data?.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    const outChars = String(data?.choices?.[0]?.message?.content ?? '').length;
    recordCommunityUsage(
      email,
      Number(u.prompt_tokens ?? Math.round(sentChars / 4)),
      Number(u.completion_tokens ?? Math.round(outChars / 4)),
      0,
      Number(u.prompt_tokens_details?.cached_tokens ?? 0),
      `open:${String(data?.model ?? model)}`,
    );
    return new Response(JSON.stringify(data), { status: 200, headers: jsonHeaders });
  }

  // Stream through, watching for the usage chunk; fall back to a character
  // estimate when the stream ends without one
  let outChars = 0;
  let usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null = null;
  let servedModel = model;
  let buffer = '';
  const decoder = new TextDecoder();
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data: ') || t === 'data: [DONE]') continue;
        try {
          const parsed = JSON.parse(t.slice(6));
          if (parsed.model) servedModel = String(parsed.model);
          const token = parsed.choices?.[0]?.delta?.content;
          if (typeof token === 'string') outChars += token.length;
          if (parsed.usage) usage = parsed.usage;
        } catch {
          // partial or non-JSON line: ignore
        }
      }
    },
    flush() {
      const u = usage ?? {};
      recordCommunityUsage(
        email,
        Number(u.prompt_tokens ?? Math.round(sentChars / 4)),
        Number(u.completion_tokens ?? Math.round(outChars / 4)),
        0,
        Number(u.prompt_tokens_details?.cached_tokens ?? 0),
        `open:${servedModel}`,
      );
    },
  });

  return new Response(upstream.body?.pipeThrough(meter) ?? null, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': upstream.headers.get('Content-Type') ?? 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
  });
}

// ── Helpers ──────────────────────────────────────────────────────────

function getChatCompletionsUrl(provider: string): string {
  switch (provider) {
    case 'openai':
      return 'https://api.openai.com/v1/chat/completions';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1/chat/completions';
    case 'together':
      return 'https://api.together.xyz/v1/chat/completions';
    case 'gemini':
      // Google's OpenAI-compatibility layer includes the version in its path
      return 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
    default:
      return 'https://api.openai.com/v1/chat/completions';
  }
}
