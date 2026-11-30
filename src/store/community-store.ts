import { create } from 'zustand';
import { communityOpenBuildModel, communityOpenBuilds } from '@/human-scale/open-build';
import {
  COMMUNITY_EDIT_MODEL,
  COMMUNITY_FIRST_BUILD_MODEL,
  COMMUNITY_PLAN_MODEL,
  communityOpenRoute,
  communityPlan,
  communityPlanChoice,
  type CommunityModelStage,
  type CommunityPlanId,
} from '@/cloud/community-plans';
import { currentCommunityPlan, useCommunityPlanStore } from '@/store/community-plan-store';
import { builderClient } from '@/cloud/builder-client';
import { useAuthStore } from '@/store/auth-store';
import { useProviderStore } from '@/store/provider-store';
import { setCommunityTokenSource } from '@/providers/openai-compatible';
import { isOpenBuilderModel } from '@/human-scale/builder-model';

/**
 * Models covered by the RTP community key (mirror of the proxy's allowlist).
 * Fable 5.2 is the default for planning (project strategy, commons work); Opus
 * 5.5 for first builds AND edits (Sept 23 bench: 3/3 mutual-aid-board builds
 * compiled first try, matching Fable 5.1 at under half its cost — and cheaper
 * than Opus 5 at list, $4/$20 vs $5/$25). Opus 5 and Opus 4.8 stay covered
 * as manual picks; Sonnet 5 as the lighter pick.
 */
export const COMMUNITY_MODELS = ['claude-opus-5-5', 'claude-fable-5-2', 'claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5'];

/**
 * Community access (Tier 3): RTP-subsidized Claude for invited builders.
 * Membership lives in the Builder backend (community_members, RLS lets each
 * person see only their own row). The shared Anthropic key stays server-side
 * in the llm-proxy — the client only ever sends the user's session token.
 */

interface CommunityState {
  active: boolean;
  /** Tokens allowed per UTC calendar week (Monday start) */
  weeklyBudget: number;
  /** Tokens used since this week's Monday 00:00 UTC */
  usedThisWeek: number;
  /** Tokens allowed per UTC day, inside the weekly budget (0 = no daily cap known) */
  dailyBudget: number;
  /** Tokens used since 00:00 UTC today */
  usedToday: number;
  checked: boolean;

  check: () => Promise<void>;
  /** Re-read this week's usage only — cheap enough to run after every turn */
  refreshUsage: () => Promise<void>;
  init: () => void;
}

/** The UTC date (YYYY-MM-DD) of the Monday that starts the current budget week */
export function weekStartUtc(now = new Date()): string {
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - sinceMonday))
    .toISOString()
    .slice(0, 10);
}

/** This week's usage rows (one per day), summed the way the llm-proxy gate
 *  sums them: the week so far, and today on its own */
async function fetchUsage(): Promise<{ usedThisWeek: number; usedToday: number }> {
  if (!builderClient) return { usedThisWeek: 0, usedToday: 0 };
  const tokensOf = (rows: Record<string, unknown>[] | null, day?: string) =>
    (rows ?? []).filter(row => !day || row.day === day).reduce(
      (sum, row) =>
        sum +
        Number(row.input_tokens ?? 0) +
        Number(row.output_tokens ?? 0) +
        Number(row.cache_creation_tokens ?? 0) +
        Number(row.cache_read_tokens ?? 0),
      0,
    );
  const [{ data: usage }, { data: profileUsage }] = await Promise.all([
    builderClient
      .from('community_usage')
      .select('day, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens')
      .gte('day', weekStartUtc()),
    // The builder's page builds outside the budget (metered as <model>:profile)
    builderClient
      .from('community_usage_models')
      .select('day, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens')
      .gte('day', weekStartUtc())
      .like('model', '%:profile'),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  return {
    usedThisWeek: Math.max(0, tokensOf(usage) - tokensOf(profileUsage)),
    usedToday: Math.max(0, tokensOf(usage, today) - tokensOf(profileUsage, today)),
  };
}

export const useCommunityStore = create<CommunityState>()((set) => ({
  active: false,
  weeklyBudget: 0,
  usedThisWeek: 0,
  dailyBudget: 0,
  usedToday: 0,
  checked: false,

  check: async () => {
    const user = useAuthStore.getState().user;
    const none = { active: false, weeklyBudget: 0, usedThisWeek: 0, dailyBudget: 0, usedToday: 0, checked: true };
    if (!builderClient || !user) {
      set(none);
      return;
    }

    // Membership is granted only by a steward approving an account request —
    // passcode self-enrollment is retired.
    const { data: member } = await builderClient
      .from('community_members')
      .select('*')
      .maybeSingle();

    if (!member) {
      set(none);
      return;
    }

    // Mirrors the llm-proxy gate: ALL token traffic counts against the weekly
    // budget — input, output, and cache writes/reads — so the banner's meter
    // and the server's 429 agree.
    set({
      active: true,
      weeklyBudget: Number(member.weekly_token_budget ?? 0),
      dailyBudget: Number(member.daily_token_budget ?? 0),
      ...(await fetchUsage()),
      checked: true,
    });

    // Community default: a member with no personal Claude key gets steered off
    // a model that would 403 — onto the stage-appropriate default (Fable 5.2
    // while planning, Opus 5.5 for builds and edits).
    const providers = useProviderStore.getState();
    if (
      providers.activeProviderId === 'claude' &&
      !providers.apiKeys['claude'] &&
      !communityCovers('claude', providers.activeModelId)
    ) {
      const [{ useProjectStore }, { useChatStore }] = await Promise.all([
        import('@/store/project-store'),
        import('@/store/chat-store'),
      ]);
      const d = communityDefaultModelFor(
        useChatStore.getState().mode,
        useProjectStore.getState().getFileCount(),
      );
      if (d.providerId !== providers.activeProviderId) providers.setActiveProvider(d.providerId);
      providers.setActiveModel(d.model);
    }
    // With the plan choice on, the model chip shows the person's plan from
    // the start, so the menu never says one plan while the chip shows the other
    if (communityPlanChoice() && onCommunityDefaults()) await applyCommunityDefault();
  },

  refreshUsage: async () => {
    if (!useCommunityStore.getState().active) return;
    try {
      set(await fetchUsage());
    } catch {
      // A missed refresh just leaves the last reading in place
    }
  },

  init: () => {
    // Re-check whenever the signed-in user changes
    let lastUserId: string | null = null;
    useAuthStore.subscribe((state) => {
      const id = state.user?.id ?? null;
      if (id !== lastUserId) {
        lastUserId = id;
        useCommunityStore.getState().check();
      }
    });
    useCommunityStore.getState().check();
  },
}));

/** Session token for the proxy's community gate (null when signed out) */
export async function getCommunitySessionToken(): Promise<string | null> {
  if (!builderClient) return null;
  const { data } = await builderClient.auth.getSession();
  return data.session?.access_token ?? null;
}

// Keyless OpenAI-compatible providers (the open models behind the flag) ask
// here for the community session token when they route through the proxy
setCommunityTokenSource(getCommunitySessionToken);

/** Non-React accessor for provider code */
export function communityAccessActive(): boolean {
  return useCommunityStore.getState().active;
}

/**
 * Called by the provider once a community turn has streamed to its end. The
 * proxy meters the turn fire-and-forget after the stream closes, so a short
 * beat before reading keeps the Settings meter and the budget banner within
 * one turn of the truth instead of frozen at sign-in.
 */
export function refreshCommunityUsageSoon(delayMs = 2500): void {
  if (!useCommunityStore.getState().active) return;
  setTimeout(() => { void useCommunityStore.getState().refreshUsage(); }, delayMs);
}

/**
 * Smart model defaults for free community building — one slot per stage of a
 * project's life.
 *
 * - **Planning — Fable 5.2.** The strategy phase: exploring the project,
 *   drawing on the commons, and drafting the build plan. Owner decision
 *   (2026-08-21, project-first shift): the plan shapes everything downstream
 *   of it, and plan turns are short prose — so the strongest reasoning model
 *   costs little here ($10/$50 per MTok vs Opus 5's $5/$25, on a fraction of
 *   a build's output tokens) while its judgment leverages the whole project.
 *   The stage now has its own bench — `npm run bench -- plan` (frozen
 *   scenarios, mechanical + judge + human 0–10 scoring) — which defaults to
 *   this constant; run it before revisiting the choice.
 *   2026-09-02: Fable 5 → Fable 5.1 (owner decision). Same $10/$50 per MTok,
 *   cache reads at a quarter of Fable 5's rate, stronger reasoning, and
 *   Anthropic says Fable 5 prompts carry over as-is. The build and edit
 *   slots stay on Opus 5: Fable 5.1's output price is double, and the
 *   first-build case needs the bench (three trials against Opus 5 on the
 *   mutual-aid-board task) before it's revisited.
 *   2026-11-12: Fable 5.1 → Fable 5.2 (owner decision). Its successor, at a
 *   lower price ($8/$40 vs $10/$50, cache reads $0.20). Anthropic's guidance
 *   is to start 5.2 at `high` effort rather than `xhigh`, so plan and build
 *   passes on it run one rung down (see `effortFor` in ChatPanel).
 * - **First build — Opus 5.** The moment the tool has to feel like magic.
 *   July 2026: matched-or-beat Fable 5 on completeness at half the cost, and
 *   clearly beat Opus 4.8 at the same cost (bench/results/2026-07-27T17-23-28db9a8).
 * - **Edits — Opus 5.** Briefly Sonnet 5 on the cost case, reverted the same
 *   day once the edit bench ran (bench/results/2026-08-02T15-33-48aa455).
 *   Sonnet is genuinely better on the common edits — identical output on a
 *   copy change, more surgical on a restyle, 41% cheaper and 30% faster — but
 *   it went 2/3 on threading a feature through two files, and the miss was
 *   the silent kind: it rendered `post.urgent` in the card and never added
 *   the field to the data, so the build bundles, renders, and the feature
 *   just never appears. Edits have no automated safety net (the quality
 *   review pass runs on first builds only), and the first real builders are
 *   arriving now. Reliability wins until n>3 says otherwise.
 *
 * Note for whoever revisits this: Opus 4.8 is NOT a cheaper edit model. It
 * lists at exactly Opus 5's price ($5/$25 per MTok). The saving that motivated
 * the Sonnet experiment is real, but it lives one tier down, not half a
 * version back.
 *
 * Only applies when the person is building on the community key AND hasn't
 * picked a model themselves (the picker pins their choice for the project).
 * BYOK and other providers are never touched.
 *
 * Returns the model to switch to AND which stage asked for it, or null when
 * no change is called for. The stage travels with the model because the
 * announcement in chat must tell the right story: a first-build switch is
 * the community default taking over from a leftover unpinned model, while
 * an edit switch is the step-down after a finished build — and with both
 * constants currently equal, comparing the returned model against
 * COMMUNITY_EDIT_MODEL cannot tell the two apart (that exact comparison once
 * showed an "edits and fixes" note to someone whose first build hadn't even
 * started).
 */
// The constants live with the plan table (src/cloud/community-plans.ts),
// where they are the Frontier plan's stages
export { COMMUNITY_PLAN_MODEL, COMMUNITY_FIRST_BUILD_MODEL, COMMUNITY_EDIT_MODEL };
export type { CommunityModelStage };

/** Stage → model, from what the person is doing right now. Plan mode is the
 *  plan stage whatever the file count — a rethink on a built project is
 *  still strategy work. 'message' never reaches a model, but typing the
 *  union here lets callers pass the chat mode straight through. */
export function communityDefaultModelFor(
  chatMode: 'plan' | 'build' | 'message',
  projectFileCount: number,
): { model: string; providerId: 'claude' | 'openrouter'; stage: CommunityModelStage } {
  const stage: CommunityModelStage =
    chatMode === 'plan' ? 'plan' : projectFileCount === 0 ? 'first-build' : 'edit';
  // With the plan choice on, the person's plan decides every stage
  if (communityPlanChoice()) {
    return { ...communityPlan(currentCommunityPlan()).stages[stage], stage };
  }
  // Behind the human-scale flag, builds and edits run on the open model the
  // bench vouches for (docs/human-scale/builder-model.ts), through the
  // community route; planning stays on Claude until an open model has
  // earned that stage too. Off the flag, nothing changes.
  if (communityOpenBuilds() && stage !== 'plan') {
    return { model: communityOpenBuildModel(), providerId: 'openrouter', stage };
  }
  const model =
    stage === 'plan'
      ? COMMUNITY_PLAN_MODEL
      : stage === 'first-build'
        ? COMMUNITY_FIRST_BUILD_MODEL
        : COMMUNITY_EDIT_MODEL;
  return { model, providerId: 'claude', stage };
}

/** The community's automatic default applies while the person builds on the
 *  community's keys (no personal key on the provider in use) and has not
 *  pinned a model. Behind the flag that includes the keyless open-model
 *  route on OpenRouter. */
function onCommunityDefaults(): boolean {
  const providers = useProviderStore.getState();
  if (!useCommunityStore.getState().active || providers.modelPinned) return false;
  if (providers.activeProviderId === 'claude') return !providers.apiKeys['claude'];
  if (communityOpenRoute() && providers.activeProviderId === 'openrouter') return !providers.apiKeys['openrouter'];
  return false;
}

export function resolveCommunityModelDefault(
  projectFileCount: number,
  chatMode: 'plan' | 'build' | 'message' = 'build',
): { model: string; providerId: 'claude' | 'openrouter'; stage: CommunityModelStage } | null {
  if (!onCommunityDefaults()) return null;
  const providers = useProviderStore.getState();
  const desired = communityDefaultModelFor(chatMode, projectFileCount);
  return providers.activeModelId === desired.model && providers.activeProviderId === desired.providerId
    ? null
    : desired;
}

/** Community-covered on the provider in use: Claude's covered list, or the
 *  open builder models behind the flag */
export function communityCovers(providerId: string, modelId: string): boolean {
  if (providerId === 'claude') return COMMUNITY_MODELS.includes(modelId);
  if (providerId === 'openrouter') return communityOpenRoute() && isOpenBuilderModel(modelId);
  return false;
}

/**
 * A person picked a community plan in Settings. The choice is
 * deliberate, so it replaces any single-model pin, takes effect on the
 * model chip right away (no note in chat: they just chose it), and is saved
 * to their profile so it follows them to another browser.
 */
export async function chooseCommunityPlan(plan: CommunityPlanId): Promise<void> {
  useCommunityPlanStore.getState().setPlan(plan);
  useProviderStore.getState().clearModelPin();
  await applyCommunityDefault();
  if (useAuthStore.getState().user) void useAuthStore.getState().saveProfile({ community_plan: plan });
}

/** Put the model chip on the community default for what the person is
 *  doing right now (their plan's model for this stage) */
export async function applyCommunityDefault(): Promise<void> {
  const [{ useProjectStore }, { useChatStore }] = await Promise.all([
    import('@/store/project-store'),
    import('@/store/chat-store'),
  ]);
  const providers = useProviderStore.getState();
  const d = communityDefaultModelFor(useChatStore.getState().mode, useProjectStore.getState().getFileCount());
  if (providers.activeProviderId !== d.providerId) providers.setActiveProvider(d.providerId);
  providers.setActiveModel(d.model);
}
