import { useCallback, useEffect, useMemo, useState } from 'react';
import { communityOpenBuildModel, communityOpenBuilds, openModelBuildPath } from '@/human-scale/open-build';
import { REFERENCE_SCREEN_COUNT, pickReferenceScreens, referenceDataUrl, referenceScreensNote } from '@/human-scale/reference-screens';
import { runawayReason } from '@/human-scale/runaway';
import { extractOperations } from '@/project/code-extractor';
import { ensureProfileDataFile } from '@/project/builder-profile';
import { RotateCcw, X, Undo2, Check } from 'lucide-react';
import { useChatStore } from '@/store/chat-store';
import { usePreviewHealthStore } from '@/store/preview-health-store';
import { useProviderStore } from '@/store/provider-store';
import { useProjectStore } from '@/store/project-store';
import { useKnowledgeStore } from '@/store/knowledge-store';
import { buildPromptContext, TURN_BREAK, type PromptVersion } from '@/knowledge/context-builder';
import { isHumanScale } from '@/human-scale/flag';
import { effectiveRuntime } from '@/human-scale/runtime';
import { humanScaleAiGuidance } from '@/human-scale/prompt';
import { recordBuilderCall } from '@/human-scale/provenance-store';
import { OPEN_BUILDER_MODELS, acceptsImages, isOpenBuilderModel } from '@/human-scale/builder-model';
import { armAfterReply } from '@/human-scale/fix-passes';
import type { StreamMeta } from '@/providers/types';
import { registry } from '@/providers/registry';
import type { StreamCallbacks, ThinkingEffort } from '@/providers/types';
import { addPhotoAssetFromDataUrl, attachedPhotosNote, type AddedAsset } from '@/project/assets';
import type { QueuedPhoto } from '@/store/chat-store';

/** Extras a send can carry beyond its text and reference images */
interface SendOptions {
  /** Photos marked "In the app": stored as project assets as the message sends */
  photos?: QueuedPhoto[];
  /** A retry of a message whose photos were already stored: the note that names them */
  photoNote?: string;
}
import { CLAUDE_MODELS } from '@/providers/claude';
import { communityPlan, communityPlanChoice, planModelNote } from '@/cloud/community-plans';
import { currentCommunityPlan } from '@/store/community-plan-store';
import { shortModelName } from '@/providers/model-label';
import { useEnvStore } from '@/store/env-store';
import { useRegionStore } from '@/store/region-store';
import {
  getConnectedIntegrations,
  communityCloudConnected,
  COMMUNITY_CLOUD_GUIDANCE,
  RESEND_CLOUD_GUIDANCE,
  AI_CLOUD_GUIDANCE,
  AI_PLAN_GUIDANCE,
  AI_PLAN_AVAILABLE_GUIDANCE,
  COMMUNITY_AI_PLAN_KEY,
  SCRAPE_CLOUD_GUIDANCE,
} from '@/integrations/catalog';
import { reconcileCloudSchema } from '@/cloud/schema-sync';
import { applySupabaseChanges, supabaseManaged } from '@/cloud/supabase-admin';
import { SUPABASE_MANAGED_GUIDANCE } from '@/integrations/supabase-managed-guidance';
import {
  useCommunityStore,
  resolveCommunityModelDefault,
  COMMUNITY_EDIT_MODEL,
  COMMUNITY_FIRST_BUILD_MODEL,
  COMMUNITY_PLAN_MODEL,
  type CommunityModelStage,
} from '@/store/community-store';
import { useStudioStore, approvedMemberships } from '@/store/studio-store';
import { useAuthStore } from '@/store/auth-store';
import { useCloudStore, useRemoteBuilder } from '@/store/cloud-store';
import { retrieveCommonsContext, findMentionedResults, slugForMention } from '@/knowledge/retrieval';
import { loadGalleryReferences } from '@/cloud/gallery-references';
import { detectFrames, framesFromSlugs } from '@/knowledge/frames';
import { buildMentionContext } from '@/knowledge/mentions';
import { isPlacePack, retrieveCivicDataContext, retrievePlaceBrief, toMcpServers } from '@/knowledge/civic-data';
import { PlaceInviteCard } from './PlaceInviteCard';
import { runQualityReview, messageProducedFiles } from '@/knowledge/review-pass';
import { assessNoChange } from '@/project/no-change';
import { versionRef } from '@/project/version-pointer';
import { requestBuildNotifyPermission, notifyBuildReady } from '@/notify/build-ready';
import { adoptDraftedProjectName } from '@/project/drafted-name';
import { recordBuildEvent, useBuildLogStore } from '@/report/build-log';
import { resetSubmitTracking } from '@/report/friction';
import { BuildReportCard } from './BuildReportCard';
import { StudioBriefShareCard } from './StudioBriefShareCard';
import { MessageList } from './MessageList';
import { HistoryPanel } from './HistoryPanel';
import { useHistoryStore, currentCheckpointId, formatVersionTime } from '@/store/history-store';
import { MessageInput } from './MessageInput';
import { CHUNK_MARKER, FILE_REQUEST_MARKER } from './display';
import { buildPlanPrompt, isPlanApproval, shouldOfferBuild } from './plan-approval';
import { cheerMicrograntBuild } from '@/report/microgrant-cheer';
import { noticeBuildDayPlan } from '@/report/build-day-notice';
import { heldPhotosNote } from '@/project/photo-intent';
import { markFilesRequested } from '@/knowledge/snapshot-split';
import { markReferenceDocsRequested } from '@/knowledge/references-prompt';
import { useReferencesStore, findReferenceByPath, referencePath } from '@/store/references-store';
import { useNeedsKey, NeedsKeyHint } from './composer-gate';
import { Button } from '@/components/ui/button';
import { HomeDashboard } from '@/components/HomeDashboard';
import { RemoteChangesBanner } from '@/components/RemoteChangesBanner';
import { CommunityBudgetBanner } from '@/components/CommunityBudgetBanner';

/** An unterminated fence means the reply was cut off mid-file */
function endsInsideCodeFence(content: string): boolean {
  return content.split('\n').filter(l => l.startsWith('```')).length % 2 === 1;
}

/** How many automatic continuations a single build may chain. Deliberately
 *  chunked builds (NEXT-FILES) trade longer chains for never dying mid-file —
 *  at ~350–400 lines per chunk a 24-file build legitimately needs 5+ passes;
 *  the cap only exists so a pathological reply can't spend money forever. */
const MAX_CONTINUATIONS = 6;

/** A stream that goes completely silent for this long is dead — abort it and
 *  route through the truncation machinery instead of leaving the builder
 *  staring at a stuck spinner (a real build once sat 12 minutes like that). */
const STALL_TIMEOUT_MS = 150_000;

/** Thinking effort per pass. A fresh ask gets full design and architecture
 *  deliberation. A continuation types out files the model already planned,
 *  and a fix pass acts on one concrete error — neither needs first-build
 *  depth, and on the proxy's ~400s wall clock the depth is what kills them:
 *  a real continuation sat "thinking it through" for five minutes at xhigh,
 *  then died mid-file with the clock spent. Only Claude adaptive-thinking
 *  models honor this; other providers ignore it. */
const BUILD_EFFORT: ThinkingEffort = 'xhigh';
const CONTINUATION_EFFORT: ThinkingEffort = 'medium';
const FIX_EFFORT: ThinkingEffort = 'high';

/** Opus 5.5 thinks much longer per rung than Opus 5 — Anthropic's own
 *  guidance is that its `medium` beats Opus 5's `high` on coding and that
 *  `xhigh` is for a measured gain only. Measured here: the Sept 23 bench put
 *  its first output token at 193–254s at xhigh on a 12k-token task (Opus 5 on
 *  the same task: 87s), and a real 110k-token first build then sat past the
 *  thinking budget at xhigh AND at the high retry — the person saw "nothing
 *  arrived" twice. So on 5.5 every pass runs two rungs below the ladder
 *  above (a first build at `medium`, a fix at `low`). Measured on the same
 *  task the same day (bench/results/2026-09-23T22-23-*-effort-*): high 128s
 *  and medium 127s to first token, both bundling first try — the rung buys
 *  nothing in latency between those two, so medium is the cheaper one. */
function effortFor(model: string, base: ThinkingEffort): ThinkingEffort {
  if (/opus-5-5/.test(model)) return lowerEffort(lowerEffort(base));
  // Fable 5.2: Anthropic says start at `high` — gains above it are uneven —
  // so the whole ladder runs one rung down (a plan or first build at `high`).
  if (/fable-5-2|mythos-5-2/.test(model)) return lowerEffort(base);
  return base;
}

/** How long a reply may think before its first output token. Thinking deltas
 *  count as activity for the stall watchdog, so a reply that deliberates for
 *  five minutes and then streams a 400-line file into the wall clock never
 *  looked stuck. Past this budget the attempt is aborted and re-sent once
 *  at a lower effort while there is still time to stream the reply. */
const THINKING_BUDGET_MS = 180_000;

function lowerEffort(effort: ThinkingEffort): ThinkingEffort {
  return effort === 'xhigh' ? 'high' : effort === 'high' ? 'medium' : 'low';
}

/** Sent whenever a build reply was cut off — by the output cap or a dropped
 *  stream. Asks for the files, not a post-mortem: continuation replies used
 *  to open with paragraphs of diagnosis the person had to watch stream by.
 *  Grounded in the project's actual state: "which files are done" can't ride
 *  on the model's memory of its own truncated reply — a real build once
 *  skipped App.tsx that way and spent an extra fix pass recovering it. */
function continuePrompt(planned = false): string {
  const base = planned
    ? 'Continue the build with the remaining files you listed. Do not repeat files that are already complete. Skip any preamble: one short line saying you\'re continuing, then the files.'
    : 'Your previous reply was interrupted mid-stream, likely mid-file. Continue the build: first re-output the file that was cut off — complete, from its first line — then every file you had planned but not yet written. Do not repeat files that were already complete. Skip any explanation of the interruption: one short line saying you\'re continuing, then the files.';
  const applied = useProjectStore.getState().getAllFiles().map(f => f.path);
  if (applied.length === 0) return base;
  return `${base}\n\nThese files are already complete in the project (do not re-output them): ${applied.join(', ')}. Every other file your plan calls for${planned ? '' : ' — including the one that was cut off —'} is NOT in the project yet and must be written now.`;
}

/** A clean reply that ended by asking to SEE files (NEED-FILES: …) — the
 *  snapshot omits long-untouched contents, and the answer must come from the
 *  Builder, never from the person copy-pasting code out of the Files tab.
 *  Resolves the asked paths against the project (the model writes them with
 *  a leading slash, but tolerate its absence). */
function parseFileRequest(
  content: string,
): { found: string[]; foundDocs: string[]; unknown: string[] } | null {
  const match = FILE_REQUEST_MARKER.exec(content);
  if (!match) return null;
  const projectPaths = new Set(useProjectStore.getState().getAllFiles().map(f => f.path));
  const docs = useReferencesStore.getState().docs;
  const found: string[] = [];
  // Reference documents answer to the same marker (their /references/…
  // paths are virtual — see references-store) so the model has one way
  // to ask for anything it can't see in full
  const foundDocs: string[] = [];
  const unknown: string[] = [];
  for (const raw of match[1].split(',')) {
    const token = raw.trim().replace(/^[`'"]+|[`'"]+$/g, '');
    if (!token) continue;
    const path = token.startsWith('/') ? token : `/${token}`;
    const doc = findReferenceByPath(docs, path);
    if (projectPaths.has(path)) {
      if (!found.includes(path)) found.push(path);
    } else if (doc) {
      if (!foundDocs.includes(path)) foundDocs.push(referencePath(doc));
    } else if (!unknown.includes(token)) {
      unknown.push(token);
    }
  }
  return found.length + foundDocs.length + unknown.length > 0 ? { found, foundDocs, unknown } : null;
}

/** History as the person sees it, for the model to point into */
function promptVersions(): PromptVersion[] {
  const { checkpoints, activeCheckpointId } = useProjectStore.getState();
  const currentId = currentCheckpointId(checkpoints, activeCheckpointId);
  return [...checkpoints].reverse().map(c => ({
    ref: versionRef(c),
    label: c.label,
    when: formatVersionTime(c.timestamp),
    current: c.id === currentId,
  }));
}

/** Sent to answer a NEED-FILES request. The contents themselves ride in the
 *  volatile turn context (snapshot-split pins them there), not in this stored
 *  message — history stays lean and the cached prefix stays byte-stable. */
function fileRequestPrompt(found: string[], foundDocs: string[], unknown: string[]): string {
  const parts: string[] = [];
  if (found.length > 0) {
    parts.push(
      `Here are the files you asked for — the full current contents of ${found.join(', ')} are in the "Files changed since this snapshot" section of this message's context. Continue the change you were making; use targeted edit blocks where they fit, and do not re-output a file you are not changing.`,
    );
  }
  if (foundDocs.length > 0) {
    parts.push(
      `The full text of ${foundDocs.join(', ')} is now in the "Reference Documents the Builder Shared" section of your instructions. Continue with what you were doing.`,
    );
  }
  if (unknown.length > 0) {
    parts.push(
      `Not in the project: ${unknown.join(', ')} — the file list in your snapshot has every real path. Ask again with a corrected NEED-FILES line if something is still missing, or continue without it.`,
    );
  }
  return parts.join('\n\n');
}


/** Shown whenever free community building changes the model automatically —
 *  the model picker must never change behind anyone's back. The copy has to
 *  match what actually happened: a plan switch means the strategy default
 *  (Fable) took over for plan-mode turns, a first-build switch means the
 *  community default took over from an unpinned leftover model (so it names
 *  that model and the way back to it), while an edit switch is the step-down
 *  after a finished build. The "pick the bigger model" suggestion only appears when
 *  the two stage models actually differ — with both slots on Opus 5 it once
 *  told people "edits run on Opus 5 — making a bigger change? Pick Opus 5."
 *
 *  All model names are DERIVED, never written out here. This note previously
 *  hardcoded "Claude Opus 4.8" and went on claiming it long after the code had
 *  moved to Opus 5 — a sentence that only appears when a constant changes is
 *  exactly the sentence that will be stale when it finally shows up. */
function communityModelNote(stage: CommunityModelStage, movedOff: string): string {
  // Named the way the model menu names them — "Opus 5", not "Claude Opus 5"
  const name = (id: string) =>
    shortModelName(
      CLAUDE_MODELS.find(m => m.id === id)?.name ?? OPEN_BUILDER_MODELS.find(m => m.id === id)?.name ?? id,
    );
  // With the plan choice on, the note names the plan and what kind of
  // model it is: the two plans teach the difference as they go
  if (communityPlanChoice()) {
    const plan = communityPlan(currentCommunityPlan());
    return planModelNote(plan, stage, name(plan.stages[stage].model));
  }
  // Behind the flag, builds and edits run on an open model the community
  // could host itself; the note says so and where the evidence is
  if (communityOpenBuilds() && stage !== 'plan') {
    const open = OPEN_BUILDER_MODELS.find(m => m.id === communityOpenBuildModel()) ?? OPEN_BUILDER_MODELS[0];
    return `This ${stage === 'first-build' ? 'build' : 'change'} runs on **${open.name}**, an open model a community can host itself, chosen from the bench board (${open.evidence}). It says which host served it in the build report. Rather use ${name(movedOff)}? Pick it in the model menu and it will stick for this project.`;
  }
  if (stage === 'plan') {
    return `Planning runs on **${name(COMMUNITY_PLAN_MODEL)}** — the community default for shaping a project: exploring the idea, drawing on the commons, and drafting the plan. Builds themselves run on ${name(COMMUNITY_FIRST_BUILD_MODEL)}. Rather plan with ${name(movedOff)}? Pick it in the model menu and it will stick for this project.`;
  }
  if (stage === 'first-build') {
    return `This build runs on **${name(COMMUNITY_FIRST_BUILD_MODEL)}** — the community default for first builds, chosen for the most complete first version. Rather build with ${name(movedOff)}? Pick it in the model menu and it will stick for this project.`;
  }
  const stepUp =
    COMMUNITY_FIRST_BUILD_MODEL === COMMUNITY_EDIT_MODEL
      ? ''
      : ` Making a bigger change? Pick ${name(COMMUNITY_FIRST_BUILD_MODEL)} in the model menu and it will stick for this project.`;
  return `Edits and fixes now run on **${name(COMMUNITY_EDIT_MODEL)}** — quick, dependable for day-to-day changes, and it keeps the shared community budget stretching further for everyone.${stepUp}`;
}
const MODEL_NOTE_LABEL = 'Model note · from Relational Builder';

/**
 * A build reply whose files never reached the project — the tab reloaded or
 * the network dropped mid-generation, so the extraction in onComplete never
 * ran. The chat text survives (it persists per-token); the files don't. Offer
 * one tap to recover them instead of leaving a finished-looking reply next to
 * an empty preview.
 */
function BuildRecovery() {
  const messages = useChatStore(s => s.messages);
  const checkpoints = useProjectStore(s => s.checkpoints);
  const version = useProjectStore(s => s.version);
  const [dismissedId, setDismissedId] = useState<string | null>(
    () => localStorage.getItem('rb-recovery-dismissed'),
  );

  const last = messages[messages.length - 1];
  const candidate = useMemo(() => {
    if (!last || last.role !== 'assistant' || last.isStreaming || last.isPlan) return null;
    if (dismissedId === last.id) return null;
    // Applied builds leave a checkpoint stamped with the message id
    if (checkpoints.some(c => c.msgId === last.id)) return null;
    const { writes } = extractOperations(last.content);
    if (writes.length === 0) return null;
    // Cloud-synced projects carry files but not checkpoints — if every file
    // already matches the project, there is nothing to recover
    const fs = useProjectStore.getState().fs;
    const missing = writes.filter(w => fs.getFile(w.path)?.content !== w.content);
    if (missing.length === 0) return null;
    return { msgId: last.id, content: last.content, fileCount: writes.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, checkpoints, dismissedId, version]);

  if (!candidate) return null;

  const recover = () => {
    useProjectStore.getState().applyMessageFiles(candidate.content, candidate.msgId);
    if (endsInsideCodeFence(candidate.content)) {
      // The reply was also cut off mid-file — finish it through the
      // continuation channel (bounded by MAX_CONTINUATIONS, so it can't loop)
      useChatStore.getState().queueContinuation(continuePrompt(), 'Finishing the build');
    }
  };

  const dismiss = () => {
    localStorage.setItem('rb-recovery-dismissed', candidate.msgId);
    setDismissedId(candidate.msgId);
  };

  return (
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
      <p className="text-sm flex-1">
        That build was interrupted before its files reached your project.
      </p>
      <Button size="sm" variant="outline" onClick={recover} className="shrink-0">
        <RotateCcw className="size-3.5 mr-1.5" />
        Recover {candidate.fileCount} {candidate.fileCount === 1 ? 'file' : 'files'}
      </Button>
      <button
        onClick={dismiss}
        className="text-muted-foreground hover:text-foreground shrink-0"
        title="Dismiss"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * A reply that ended in an error — a network drop, a provider hiccup — used
 * to just sit there as "**Error:** …" and quietly eat the person's ask (a
 * real build lost "add an app icon" that way). The errored reply never had
 * its files applied, so retrying loses nothing: remove the failed attempt
 * and resend the same ask. When the reply DID stream recoverable files,
 * BuildRecovery is the better offer, so this banner stands down.
 */
function RetryBanner({
  onRetry,
  remoteBusy,
}: {
  onRetry: (content: string, attachments?: string[], opts?: SendOptions) => void;
  /** A teammate is generating: their ask is waiting on THEIR reply */
  remoteBusy: boolean;
}) {
  const messages = useChatStore(s => s.messages);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  const last = messages[messages.length - 1];
  const ask = messages[messages.length - 2];
  const candidate = useMemo(() => {
    // An ask with no reply at all: the page went away mid-send (a deploy's
    // stale-chunk reload, a closed tab) after the ask was saved but before
    // a reply existed. Nothing in flight can answer it now, so it would
    // otherwise sit there looking like the Builder is still thinking.
    if (
      last && last.role === 'user' && !last.isAuto && !last.isCollabNote && !last.isSync &&
      !remoteBusy && dismissedId !== last.id
    ) {
      return {
        failedId: last.id,
        askId: last.id,
        content: last.content,
        attachments: last.attachments,
        photoNote: last.photoNote,
        orphan: true,
      };
    }
    if (!last || last.role !== 'assistant' || !last.errored || last.isStreaming) return null;
    if (dismissedId === last.id) return null;
    // Only retry a person's own ask — auto sends (fixes, continuations) have
    // their own machinery and shouldn't re-run as a plain chat bubble
    if (!ask || ask.role !== 'user' || ask.isAuto) return null;
    // Recoverable files streamed before the error → BuildRecovery's territory
    if (extractOperations(last.content).writes.length > 0) return null;
    return {
      failedId: last.id,
      askId: ask.id,
      content: ask.content,
      attachments: ask.attachments,
      photoNote: ask.photoNote,
      orphan: false,
    };
  }, [last, ask, dismissedId, remoteBusy]);

  if (!candidate) return null;

  const retry = () => {
    // Drop the failed attempt AND its ask — resending restores the ask, so
    // history doesn't carry a duplicate user turn
    useChatStore.setState(state => ({
      messages: state.messages.filter(
        m => m.id !== candidate.failedId && m.id !== candidate.askId,
      ),
    }));
    // The photos themselves were stored on the first try — only the note
    // that names them needs to ride again
    onRetry(candidate.content, candidate.attachments, { photoNote: candidate.photoNote });
  };

  return (
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
      <p className="text-sm flex-1">
        {candidate.orphan
          ? "This didn't get a reply. The page reloaded before it went out."
          : "That reply didn't make it through — usually just a network hiccup."}
      </p>
      <Button size="sm" variant="outline" onClick={retry} className="shrink-0">
        <RotateCcw className="size-3.5 mr-1.5" />
        Try again
      </Button>
      <button
        onClick={() => setDismissedId(candidate.failedId)}
        className="text-muted-foreground hover:text-foreground shrink-0"
        title="Dismiss"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * Undo, where the thing being undone is still on screen.
 *
 * This lived in the header strip, which made it ambient and context-free —
 * "undo last change" in the far corner, with no sight of what the last change
 * was. Sitting under the conversation it reads as what it actually does: put
 * the files back the way they were before that reply. The confirmation lands
 * where the eye already is, too, instead of in the opposite corner.
 *
 * Quiet by construction: one muted line, and only when there's something to
 * go back to.
 */
function UndoLastChange() {
  const checkpoints = useProjectStore(s => s.checkpoints);
  const activeCheckpointId = useProjectStore(s => s.activeCheckpointId);
  const undoLastChange = useProjectStore(s => s.undoLastChange);
  const [undone, setUndone] = useState<string | null>(null);

  useEffect(() => {
    if (!undone) return;
    const t = setTimeout(() => setUndone(null), 4000);
    return () => clearTimeout(t);
  }, [undone]);

  // A stale activeCheckpointId (checkpoints are trimmed past MAX_CHECKPOINTS,
  // and it also survives a reload) resolves to findIndex === -1, which would
  // silently remove the undo affordance — the reassurance vanishing exactly
  // when someone has made enough changes to want it. Fall back to the newest.
  const foundIdx = activeCheckpointId
    ? checkpoints.findIndex(c => c.id === activeCheckpointId)
    : -1;
  const currentIdx = foundIdx >= 0 ? foundIdx : checkpoints.length - 1;
  const canUndo = currentIdx > 0;

  if (undone) {
    return (
      <div className="px-4 pb-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <Check className="size-3 text-green-600 shrink-0" />
          <span className="truncate">Put back {undone}</span>
        </span>
      </div>
    );
  }

  if (!canUndo) return null;

  return (
    <div className="px-4 pb-1.5">
      <button
        onClick={() => {
          const label = undoLastChange();
          if (label) setUndone(label);
        }}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline decoration-dotted"
        title="Put the files back the way they were before the last change"
      >
        <Undo2 className="size-3" />
        Undo last change
      </button>
    </div>
  );
}

export function ChatPanel() {
  const messages = useChatStore(s => s.messages);
  const isGenerating = useChatStore(s => s.isGenerating);
  const addUserMessage = useChatStore(s => s.addUserMessage);
  const startAssistantMessage = useChatStore(s => s.startAssistantMessage);
  const appendToMessage = useChatStore(s => s.appendToMessage);
  const finalizeMessage = useChatStore(s => s.finalizeMessage);
  const setIsGenerating = useChatStore(s => s.setIsGenerating);
  const setAbortController = useChatStore(s => s.setAbortController);
  const toChatMessages = useChatStore(s => s.toChatMessages);

  const activeProviderId = useProviderStore(s => s.activeProviderId);
  const activeModelId = useProviderStore(s => s.activeModelId);

  const applyMessageFiles = useProjectStore(s => s.applyMessageFiles);
  const getRelevantContext = useKnowledgeStore(s => s.getRelevantContext);
  const setSystemPrompt = useChatStore(s => s.setSystemPrompt);
  const mode = useChatStore(s => s.mode);
  const setMode = useChatStore(s => s.setMode);

  const provider = registry.getProvider(activeProviderId);
  // One shared answer to "can this composer reach a model" — the home hero
  // asks the same question through the same hook (composer-gate.tsx)
  const needsKey = useNeedsKey();

  const handleSend = useCallback(async (content: string, attachments?: string[], opts?: SendOptions) => {
    // Mode is read fresh from the store: "Build this plan" flips it right before sending
    const currentMode = useChatStore.getState().mode;
    // Message mode is human-to-human: the note joins the conversation (and
    // syncs to collaborators with it) but no model is called — ever. Before
    // the provider guard on purpose: a note needs no provider.
    if (currentMode === 'message') {
      useChatStore.getState().addCollabNote(content, attachments);
      return;
    }

    if (!provider) return;

    // "approved" / "build this plan" typed into plan mode IS the Build button.
    // A real builder typed exactly that, got a plan-mode reply about where the
    // button might be, and lost a day. Only when there's a plan to build and
    // the words are the whole message — a sentence that also asks for a
    // change is a refinement and goes to the model as typed.
    if (
      currentMode === 'plan' &&
      !attachments?.length &&
      isPlanApproval(content) &&
      shouldOfferBuild(useChatStore.getState().messages, useProjectStore.getState().getAppFileCount() > 0)
    ) {
      cheerMicrograntBuild();
      noticeBuildDayPlan();
      setMode('build');
      recordBuildEvent('typed_approval', content.trim().slice(0, 60));
      return handleSend(buildPlanPrompt(useProjectStore.getState().getAppFileCount() > 0));
    }
    // Fix requests (auto or manual) never re-arm the automatic pass. They ride
    // as a user turn so the model acts on them, but render as a Builder note —
    // not the person's own chat bubble — via the captured label.
    const wasFix = useChatStore.getState().pendingFixSend;
    const fixLabel = useChatStore.getState().pendingFixLabel;
    const wasContinuation = useChatStore.getState().pendingContinuationSend;
    useChatStore.setState({
      pendingFixSend: false,
      pendingFixLabel: null,
      pendingContinuationSend: false,
    });
    // A fresh ask from the person starts a fresh chain — and a fresh
    // error-fix attempt count (their change resets the diagnosis)
    if (!wasFix) {
      useChatStore.setState({
        continuationCount: 0,
        chainFirstBuildAsk: null,
        lastFixSignature: null,
        fixAttempts: 0,
      });
    }

    // First build of a project: ask (once) to notify when it's ready — long
    // builds shouldn't require babysitting a spinner
    const isFirstBuild =
      currentMode === 'build' && useProjectStore.getState().getAppFileCount() === 0;
    if (isFirstBuild) requestBuildNotifyPermission();

    // A first build "cooks": the chat hides its churn (streaming files,
    // cut-off notes, continuation and fix sends) behind one calm status line
    // until the whole chain lands and the preview stands. A person's own
    // fresh ask mid-cook opts back into the normal live view — their reply
    // must not vanish into the pot.
    if (!wasFix) {
      if (isFirstBuild) useChatStore.getState().startCooking();
      else useChatStore.getState().endCooking();
    }

    // Free community building: Fable 5.2 does the plan-mode strategy work,
    // Opus 5.5 does builds and edits — unless the person picked a model
    // themselves. Fix sends stay on whatever model is active (a continuation
    // must finish what it started).
    let modelForSend = activeModelId;
    if (!wasFix) {
      const autoDefault = resolveCommunityModelDefault(
        useProjectStore.getState().getAppFileCount(),
        currentMode,
      );
      if (autoDefault) {
        modelForSend = autoDefault.model;
        if (useProviderStore.getState().activeProviderId !== autoDefault.providerId) {
          useProviderStore.getState().setActiveProvider(autoDefault.providerId);
        }
        useProviderStore.getState().setActiveModel(autoDefault.model);
        // Every automatic switch is announced, with copy that matches its
        // stage: first-build (the default taking over from an unpinned
        // leftover) or edit (a step-down landing at send time because the
        // post-build switch couldn't — e.g. a truncated first build that
        // finished via continuation)
        useChatStore
          .getState()
          .addSyncMessage(communityModelNote(autoDefault.stage, activeModelId), MODEL_NOTE_LABEL);
      }
    }

    // A project's initial build starts a fresh build log — the timeline that
    // becomes a shareable report if the builder opts in when it's done. The
    // knowledge already gathered while planning carries over: the commons
    // shapes the plan more than the build, so wiping it here would erase the
    // influence from the very report meant to show it.
    if (isFirstBuild && !wasFix) {
      // Fresh project: the previous one's last submit must not read as a
      // duplicate here.
      resetSubmitTracking();
      useBuildLogStore.getState().startFirstBuild();
      recordBuildEvent(
        'build_start',
        `${useProviderStore.getState().activeProviderId} · ${modelForSend}`,
      );
    }

    // The person's message renders NOW — before retrieval. The searches
    // below can take seconds, and a send that doesn't appear until they
    // finish looks dropped. History is snapshotted first so retrieval and
    // the provider payload both see the conversation as it was.
    const priorMessages = useChatStore.getState().messages;
    // Photos the person marked "In the app" become project files right now,
    // before the snapshot is built, so this very turn sees them in the file
    // list — and the note tells the model which attached image is which
    // asset, and how to reference it. Their own words say where it goes.
    // Photos for the app attached while PLANNING wait in the store (no
    // project exists yet to hold an asset) and the message tells the model
    // they're real; the build send that follows stores them and carries
    // the same note a build-mode attachment would.
    let photoNote = opts?.photoNote;
    if (opts?.photos?.length && currentMode === 'plan') {
      useChatStore.getState().holdPhotos(opts.photos);
      photoNote = heldPhotosNote(opts.photos.map(p => p.name));
    }
    const photosToStore =
      currentMode === 'build' && !wasFix
        ? [...useChatStore.getState().takeHeldPhotos(), ...(opts?.photos ?? [])]
        : (opts?.photos ?? []);
    if (photosToStore.length > 0 && currentMode === 'build') {
      const stored: AddedAsset[] = [];
      for (const photo of photosToStore) {
        try {
          stored.push(addPhotoAssetFromDataUrl(photo.dataUrl, photo.name));
        } catch (e) {
          useChatStore.getState().addSyncMessage(
            `Couldn't add **${photo.name}** to the project — ${e instanceof Error ? e.message : 'unknown error'}`,
            'Photo',
          );
        }
      }
      if (stored.length > 0) {
        photoNote = attachedPhotosNote(stored, useProjectStore.getState().getAllFiles());
      }
    }
    // Behind the human-scale flag: an open model's first build sees one
    // reference screen of a DIFFERENT well-made app, shown in the person's
    // own message so they see what context travels, and removable next
    // time by attaching their own image (src/human-scale/reference-screens.ts).
    // Only for models that read images: GLM 4.5 Air and GPT-OSS are
    // text-only, and an image would fail their whole request (Nov 13)
    let sendAttachments = attachments;
    if (isFirstBuild && !wasFix && !attachments?.length && isOpenBuilderModel(modelForSend)) {
      const askedFor = [...priorMessages.filter(m => m.role === 'user').map(m => m.content), content].join('\n');
      const screens = pickReferenceScreens(askedFor, REFERENCE_SCREEN_COUNT);
      if (acceptsImages(modelForSend)) {
        const urls = (await Promise.all(screens.map(referenceDataUrl))).filter((u): u is string => !!u);
        if (urls.length) {
          const shown = screens.slice(0, urls.length);
          sendAttachments = urls;
          photoNote = [photoNote, referenceScreensNote(shown, true)].filter(Boolean).join('\n\n');
          recordBuildEvent('reference_screen', shown.map(sc => sc.id).join(', '));
        }
      } else {
        // Text-only models get the same screens in words
        photoNote = [photoNote, referenceScreensNote(screens, false)].filter(Boolean).join('\n\n');
        recordBuildEvent('reference_screen', `${screens.map(sc => sc.id).join(', ')} (in words)`);
      }
    }
    addUserMessage(
      content,
      sendAttachments,
      wasFix ? { label: fixLabel ?? 'Automatic fix' } : undefined,
      photoNote,
    );
    setIsGenerating(true);
    useChatStore.getState().beginProgress();

    // Retrieval: hybrid semantic+text search against the RT Commons (the
    // canonical knowledge base), governed by the policy in
    // knowledge/retrieval.ts — fix sends and preview-machinery turns skip
    // it, follow-up turns search the project's topic blended with the
    // message, and a measured relevance floor keeps noise out of the prompt.
    // Context enriches the send; it must never break one. The person's
    // message is already on screen — a retrieval failure falls back to an
    // uninformed send instead of stranding the composer mid-generation.
    const [retrieval, references, galleryReferences, civicData] = await Promise.all([
      retrieveCommonsContext({
        message: content,
        mode: currentMode === 'plan' ? 'plan' : 'build',
        isFixSend: wasFix,
        messages: priorMessages,
      }).catch((err: unknown) => ({
        results: [],
        query: null,
        dropped: 0,
        failure: err instanceof Error ? err.message : 'retrieval threw',
      })),
      buildMentionContext(content).catch(() => []),
      // Connections between entries — cached for the session; lets the AI
      // say where else a surfaced tool or practice showed up
      loadGalleryReferences(),
      // Live civic data endpoints (Responsive Cities Network): matched when
      // the build's city shows up in the conversation or the builder's place
      retrieveCivicDataContext([
        content,
        ...priorMessages.slice(-10).map(m => m.content.slice(0, 2000)),
        useAuthStore.getState().profile?.neighborhood,
        useAuthStore.getState().profile?.neighborhood_description,
        // The project's own place is the strongest signal of all
        useProjectStore.getState().lineage?.place?.label,
      ], useProjectStore.getState().lineage?.place),
    ]);
    if (civicData.length > 0) {
      recordBuildEvent('civic-data', `live city data in context: ${civicData.map(e => e.city).join(', ')}`);
    }
    // The place's own brief on this idea, asked for here so it reaches every
    // model (the MCP connector only rides Claude chats). The idea is what the
    // project set out to be, so the brief is fetched once and then reused.
    const projectPlace = useProjectStore.getState().lineage?.place;
    const placePack = wasFix ? undefined : civicData.find(isPlacePack);
    const placeBrief = placePack
      ? await retrievePlaceBrief(
          placePack,
          priorMessages.find(m => m.role === 'user' && !m.isAuto)?.content ?? content,
          projectPlace?.catchment?.source === 'block' ? projectPlace.catchment.ref : undefined,
        ).catch(() => null)
      : null;
    if (placeBrief) {
      recordBuildEvent('civic-data', `design brief from ${placePack!.city}${placeBrief.where ? ` for block ${placeBrief.where}` : ''}`);
    }
    const commonsResults = retrieval.results;
    if (retrieval.query !== null) {
      // The eval trail: what was searched, what survived the floor. A
      // deliberate empty ("kept 0/8") is a finding, not a failure — and a
      // failed search says so, instead of posing as "kept 0/0": one builder's
      // log showed five of ten searches empty on a slow connection, and the
      // report couldn't tell an unreachable commons from an irrelevant one.
      // Every kept entry, not just the top few — the report's provenance
      // section can only credit what the log names.
      const q = `"${retrieval.query.replace(/\s+/g, ' ').slice(0, 60)}"`;
      recordBuildEvent(
        'retrieval',
        retrieval.failure
          ? `${q} · search failed — ${retrieval.failure}`
          : `${q} · kept ${commonsResults.length}/${commonsResults.length + retrieval.dropped}` +
            (commonsResults.length > 0
              ? ` (${commonsResults.map(r => `${r.slug}${r.similarity ? ` ${r.similarity.toFixed(2)}` : ''}`).join(', ')})`
              : ''),
      );
    }
    // Local TF-IDF over the Studio KB is the fallback for an UNREACHABLE
    // commons (the search failed, or returned no candidates at all — the
    // live search always returns some). A reachable search whose hits all
    // fell below the relevance floor is a deliberate empty: injecting TF-IDF
    // noise instead would undo the floor.
    const relevant =
      retrieval.query !== null && commonsResults.length === 0 && retrieval.dropped === 0
        ? getRelevantContext(content)
        : null;
    const envVars = useEnvStore.getState().vars;
    const connectedServices = getConnectedIntegrations(envVars);
    // Resend / Firecrawl via the Community Cloud vault (COMMUNITY_EMAIL /
    // COMMUNITY_SCRAPE markers) swap the serverless-function guidance for
    // the capability-endpoint pattern
    const emailViaCloud = envVars.some(v => v.key === 'COMMUNITY_EMAIL' && v.value.trim());
    const scrapeViaCloud = envVars.some(v => v.key === 'COMMUNITY_SCRAPE' && v.value.trim());
    // Managed Supabase swaps the paste-this-SQL guidance for the
    // migrations-directory convention the auto-apply flow understands
    const sbManaged = supabaseManaged().managed;
    const aiMarkers: Record<string, string> = {
      claude: 'COMMUNITY_AI_ANTHROPIC', gemini: 'COMMUNITY_AI_GEMINI', openai: 'COMMUNITY_AI_OPENAI',
    };
    // AI on the community plan: same ai_chat capability, no key, on the
    // model of the builder's plan (open-weight or Claude Opus) against their
    // weekly budget
    const aiViaPlan = envVars.some(v => v.key === COMMUNITY_AI_PLAN_KEY && v.value.trim());
    const serviceGuidance = connectedServices.map(s =>
      s.id === 'resend' && emailViaCloud ? RESEND_CLOUD_GUIDANCE :
      s.id === 'firecrawl' && scrapeViaCloud ? SCRAPE_CLOUD_GUIDANCE :
      s.id === 'supabase' && sbManaged ? SUPABASE_MANAGED_GUIDANCE :
      aiMarkers[s.id] && envVars.some(v => v.key === aiMarkers[s.id] && v.value.trim()) ? AI_CLOUD_GUIDANCE :
      s.id === 'claude' && aiViaPlan ? AI_PLAN_GUIDANCE :
      s.aiGuidance,
    );
    const cloudAttached = communityCloudConnected(envVars);
    if (cloudAttached) serviceGuidance.unshift(COMMUNITY_CLOUD_GUIDANCE);
    // A plan member with Community Cloud on and no AI connected at all: the
    // model should point at the one-click switch, not write serverless code
    const anyAiConnected = connectedServices.some(s => s.id in aiMarkers);
    if (cloudAttached && !anyAiConnected && useCommunityStore.getState().active) {
      serviceGuidance.push(AI_PLAN_AVAILABLE_GUIDANCE);
    }
    // Human-scale branch: AI in built apps goes through the kit helper over
    // the project's runtime setting; bounded jobs, sources, where it ran.
    // Last, so it overrides the askAI snippets above.
    if (isHumanScale()) serviceGuidance.push(humanScaleAiGuidance(effectiveRuntime(envVars)));
    // Least-recently-touched first, not alphabetical: the snapshot is a
    // prompt-cache segment and caching matches on prefix, so whatever changed
    // this turn must sort last (see getFilesForPrompt). updatedAt rides along
    // so the content budget can keep the file they're working on.
    // A builder page's data file is born the moment building starts
    if (currentMode === 'build') ensureProfileDataFile();
    const projectFiles = useProjectStore.getState().getFilesForPrompt()
      .map(f => ({ path: f.path, content: f.content, updatedAt: f.updatedAt }));
    const activeStudio = useStudioStore.getState().activeStudio;
    // The active studio's approved shelf — RLS already scoped the loaded
    // library to what this builder may see; pending offers stay out of the
    // AI's context until an admin approves them
    const studioLibraryItems = activeStudio
      ? useStudioStore.getState().library
          .filter(i => i.studio_slug === activeStudio.slug && i.status === 'approved')
          // Stable AND intentional. This section sits in the cached prompt
          // prefix, so load-sequence-dependent ordering would silently
          // invalidate it — but the prompt only carries the first
          // STUDIO_ITEM_LIMIT non-principle items, so whatever sorts first
          // is what the AI gets to build from. Sorting by id was stable and
          // arbitrary: a random 24 of the shelf reached the model and the
          // rest were invisible. Mirror the curated order the query asks for
          // (sort_order, then oldest first), with id only as a final
          // tie-break so the result is still fully deterministic.
          .sort((a, b) =>
            a.sort_order - b.sort_order
            || a.created_at.localeCompare(b.created_at)
            || a.id.localeCompare(b.id),
          )
      : [];
    const builderProfile = useAuthStore.getState().profile;

    // Domain frames: the project's own (stamped at remix or on a prior turn)
    // plus any sensed from what retrieval just surfaced — no mode switch,
    // the commons answering with civic media entries is the signal itself
    const lineageFrameSlugs = useProjectStore.getState().lineage?.frames ?? [];
    const sensedFrames = detectFrames(commonsResults, content);
    // A studio can carry frames of its own (BLOOM carries the deliberative
    // frame): they ride for approved members building inside that studio,
    // and persist in lineage like any other frame
    const studioFrameSlugs =
      activeStudio?.frames && approvedMemberships(useStudioStore.getState().memberships)
        .some(m => m.studio_slug === activeStudio.slug)
        ? activeStudio.frames
        : [];
    const frameSlugs = [...new Set([...lineageFrameSlugs, ...studioFrameSlugs, ...sensedFrames.map(f => f.slug)])];
    const frames = framesFromSlugs(frameSlugs);

    // Anthropic server-side web tools ride Claude chats only — the model can
    // read pages the person links and search for current info
    const webTools = useProviderStore.getState().activeProviderId === 'claude';
    // Live civic-data endpoints ride the same way, through Anthropic's MCP
    // connector — so a plan can stand on real fields and dates, not guesses
    const mcpServers = webTools ? toMcpServers(civicData) : [];

    // Two halves: the system prompt is fully cacheable (stable instructions +
    // the frozen snapshot base), while this turn's volatile context (files
    // changed since the snapshot fold, retrieval, frames, civic data) rides
    // at the end of the outgoing user message after TURN_BREAK — past every
    // cache breakpoint, and never stored in history. See context-builder.
    const { system: updatedPrompt, turnContext } = buildPromptContext({
      commonsResults,
      tools: relevant?.tools,
      stories: relevant?.stories,
      networkEntries: relevant?.networkEntries,
      mode: currentMode,
      versions: promptVersions(),
      builderProfilePage: useProjectStore.getState().lineage?.source === 'builder-profile',
      builderProfileSeed: useProjectStore.getState().lineage?.profileSeed,
      connectedServiceGuidance: serviceGuidance,
      projectFiles,
      referenceDocs: useReferencesStore.getState().docs,
      studio: activeStudio,
      studioLibraryItems,
      frames,
      builderProfile,
      references,
      galleryReferences,
      webTools,
      civicData,
      civicDataQueryable: mcpServers.length > 0,
      regionMode: useRegionStore.getState().mode,
      place: projectPlace,
      placeBrief,
      askForPlace:
        !projectPlace &&
        !useProjectStore.getState().lineage?.placeSkipped &&
        currentMode === 'plan' &&
        projectFiles.length === 0 &&
        !priorMessages.some(m => m.role === 'user'),
    });
    setSystemPrompt(updatedPrompt);

    // The studio frame travels with the project — record it in lineage,
    // along with any newly sensed domain frames so they persist across turns
    {
      const { lineage, setLineage } = useProjectStore.getState();
      const studioChanged = activeStudio && lineage?.studioSlug !== activeStudio.slug;
      const framesChanged = frameSlugs.length !== lineageFrameSlugs.length;
      if (studioChanged || framesChanged) {
        setLineage({
          ...(lineage ?? { source: null }),
          ...(activeStudio ? { studioSlug: activeStudio.slug, studioLabel: activeStudio.label } : {}),
          ...(frameSlugs.length > 0 ? { frames: frameSlugs } : {}),
        });
      }
    }

    // The provider payload: fresh system prompt plus the window of history —
    // which already ends with the user message (and attachments) added above.
    // A Builder's own send (continuation, fix) keeps the window the person's
    // request used, so a build's later passes still see the mockups and
    // instructions the first pass did.
    const chatMessages = toChatMessages(wasFix);

    // Attach the volatile turn context to the OUTGOING copy of the final user
    // message only — chat history in the store never carries it, so the
    // cached conversation prefix stays byte-stable across turns. With
    // attachments it goes as a trailing text part, keeping the marker after
    // the image blocks (the breakpoint lands on the last persistent block).
    if (turnContext) {
      const last = chatMessages[chatMessages.length - 1];
      if (last?.role === 'user') {
        if (typeof last.content === 'string') {
          last.content = `${last.content}\n${TURN_BREAK}\n${turnContext}`;
        } else {
          last.content = [...last.content, { type: 'text', text: `${TURN_BREAK}\n${turnContext}` }];
        }
      }
    }

    const msgId = startAssistantMessage(currentMode === 'plan');
    let controller = new AbortController();
    setAbortController(controller);
    let finishReason: string | null = null;
    let sawToken = false;

    // Bracket every generation in the build log — kind · provider · model on
    // the way in, kind · duration · outcome on the way out — so cut-offs,
    // errors, and fixes in the timeline are attributable to a specific reply
    const genKind = wasContinuation
      ? 'continuation'
      : wasFix
        ? (fixLabel === 'Quality review' ? 'quality fix' : 'error fix')
        : currentMode === 'plan' ? 'plan' : 'build';
    const genStartAt = Date.now();
    let genEnded = false;
    const endGen = (outcome: string) => {
      if (genEnded) return;
      genEnded = true;
      recordBuildEvent(
        'gen_end',
        `${genKind} · ${Math.round((Date.now() - genStartAt) / 1000)}s · ${outcome}`,
      );
      // Human-scale branch: one provenance row per reply (tokens estimated
      // from text length; the build report shows the project's footprint)
      if (isHumanScale()) {
        const reply = useChatStore.getState().messages.find(m => m.id === msgId)?.content ?? '';
        const history = useChatStore.getState().messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
        const meta: StreamMeta | null = served;
        recordBuilderCall({
          providerId: useProviderStore.getState().activeProviderId,
          model: modelForSend,
          promptChars: updatedPrompt.length + Math.max(0, history - reply.length),
          replyChars: reply.length,
          projectId: useCloudStore.getState().currentProjectId ?? null,
          servedBy: meta?.provider,
          servedModel: meta?.model,
        });
      }
    };
    recordBuildEvent(
      'gen_start',
      `${genKind} · ${useProviderStore.getState().activeProviderId} · ${modelForSend}`,
    );

    let lastActivity = Date.now();
    let stalledAbort = false;
    let served: StreamMeta | null = null;

    const callbacks: StreamCallbacks = {
      onMeta: (meta) => {
        served = meta;
      },
      onToken: (token) => {
        lastActivity = Date.now();
        if (!sawToken) {
          sawToken = true;
          useChatStore.getState().progressWriting();
        }
        appendToMessage(msgId, token);
      },
      onReasoning: () => {
        lastActivity = Date.now();
        useChatStore.getState().progressReasoning();
      },
      onRetry: () => {
        lastActivity = Date.now();
        useChatStore.getState().progressNotice(
          'Lots of building happening right now — retrying automatically, hang tight…',
        );
      },
      onFinishReason: (reason) => { finishReason = reason; },
      onComplete: () => {
        useChatStore.getState().endProgress();
        finalizeMessage(msgId);
        const done = useChatStore.getState().messages.find(m => m.id === msgId);
        // A stream that "completes" with nothing (a reply that silently
        // never came through): say so instead of leaving an empty bubble
        // the person has to ask about.
        if (done && !done.content.trim()) {
          useChatStore.getState().endCooking();
          appendToMessage(
            msgId,
            "**The reply didn't come through** — the stream ended without content. This is usually a hiccup upstream; please send that message again.",
          );
          endGen('empty — stream ended without content');
          recordBuildEvent('reply_cut_off', 'empty reply (stream ended without content)');
          setIsGenerating(false);
          setAbortController(null);
          if (useCommunityStore.getState().active) void useCommunityStore.getState().check();
          return;
        }
        // The model drafts the project's name in its first build or plan
        // reply (PROJECT-NAME marker) — adopt it here, where the reply is
        // final. Guarded inside: a name a person typed is never replaced.
        if (done) adoptDraftedProjectName(done.content);
        // Close the commons loop: which surfaced entries did this reply
        // actually draw on? Chips make it visible; the log makes it
        // measurable alongside the 'retrieval' event that offered them.
        if (done && commonsResults.length > 0) {
          const drawnOn = findMentionedResults(done.content, commonsResults);
          if (drawnOn.length > 0) {
            useChatStore.getState().setCommonsRefs(
              msgId,
              drawnOn.map(r => ({ slug: r.slug, title: r.title, kind: r.kind })),
            );
            recordBuildEvent('commons_mentions', drawnOn.map(r => r.slug).join(', '));
          }
        }
        // The studio's shelf is the other half of what a reply draws on —
        // the prompt asks the model to say which studio principles and
        // examples shaped the build, so credit them the same visible way.
        if (done && studioLibraryItems.length > 0) {
          const drawnOn = findMentionedResults(
            done.content,
            studioLibraryItems.map(i => ({ ...i, slug: slugForMention(i.title) })),
          );
          if (drawnOn.length > 0) {
            useChatStore.getState().setStudioRefs(
              msgId,
              drawnOn.map(i => ({ id: i.id, title: i.title, kind: i.kind })),
            );
            recordBuildEvent('studio_mentions', drawnOn.map(i => i.title).join(', '));
          }
        }
        // Extract code blocks into the virtual file system (build mode only)
        if (currentMode === 'build') {
          const msg = done;
          if (msg) {
            // Cut off — by the output cap (finish_reason "length") or by a
            // stream that died mid-file (proxy wall-clock limit, network
            // drop). A killed stream never reports a finish reason at all,
            // so the unterminated code fence is the tell.
            const truncated =
              finishReason === 'length' || endsInsideCodeFence(msg.content);
            // A deliberate chunk boundary: the reply ended cleanly but
            // declared remaining files (NEXT-FILES: …) — continue the
            // chain on purpose instead of treating the build as done
            const chunked = !truncated && CHUNK_MARKER.test(msg.content);
            // A request to see files the snapshot omitted (NEED-FILES: …)
            // — pin them into the turn context and continue automatically
            const fileRequest =
              !truncated && !chunked ? parseFileRequest(msg.content) : null;
            if (fileRequest) {
              markFilesRequested(fileRequest.found);
              markReferenceDocsRequested(fileRequest.foundDocs);
            }
            if (truncated) {
              recordBuildEvent(
                'reply_cut_off',
                finishReason === 'length'
                  ? 'output length cap'
                  : 'stream died mid-file (no finish signal)',
              );
            }
            endGen(
              truncated
                ? finishReason === 'length'
                  ? 'cut off — output length cap'
                  : 'cut off mid-file — stream died with no finish signal'
                : chunked
                  ? 'clean chunk boundary — more files declared'
                  : fileRequest
                    ? 'clean — asked to see files'
                    : 'clean',
            );
            // The person's own ask names the restore point. Auto sends
            // (fixes, continuations) carry Builder text, not theirs — pass
            // nothing and let it fall back to a version number rather than
            // labelling their history with our machinery.
            applyMessageFiles(msg.content, msgId, wasFix ? undefined : content);
            // An unfinished first build isn't "ready" — hold its
            // notification and quality review until the chain lands
            if ((truncated || chunked) && isFirstBuild && messageProducedFiles(msg.content)) {
              useChatStore.setState({ chainFirstBuildAsk: content });
            }
            // Surface edits that couldn't be applied cleanly
            const warnings = useProjectStore.getState().lastApplyWarnings;
            if (warnings.length > 0) {
              appendToMessage(msgId, `\n\n> ⚠️ ${warnings.join(' ')}`);
              recordBuildEvent('apply_warnings', warnings.join(' '));
            }
            // A reply that says "done" while the project stays as it was:
            // say so on the reply, and where the cause is mechanical ask
            // once more (src/project/no-change.ts)
            const noChange =
              currentMode === 'build' && !truncated && !chunked && !fileRequest
                ? assessNoChange(
                    msg.content,
                    { ...useProjectStore.getState().lastApply, warnings },
                    !wasContinuation && !wasFix,
                  )
                : null;
            if (noChange) {
              appendToMessage(msgId, `\n\n> ⚠️ ${noChange.note}`);
              recordBuildEvent('no_change_reply', `${noChange.kind}${noChange.retryPrompt ? ' · asked again' : ''}`);
            }
            // A build that touched cloud-schema.json syncs the collection
            // schemas to Community Cloud (destructive changes confirm first)
            if (msg.content.includes('cloud-schema.json')) {
              void reconcileCloudSchema().then(({ note }) => {
                if (note) appendToMessage(msgId, `\n\n> ${note}`);
              });
            }
            // Managed Supabase: builds that touch supabase/ get their
            // migrations linted + applied and functions deployed (with
            // the builder's confirmation) via the vaulted PAT
            if (/supabase\/(migrations|functions)\//.test(msg.content)) {
              void applySupabaseChanges(msg.content).then(({ note }) => {
                if (note) appendToMessage(msgId, `\n\n> ${note}`);
              });
            }
            // Behind the human-scale flag: a chain that only rewrites files it
            // already wrote, or keeps writing past the cap, has stopped making
            // progress; stop it rather than spend the remaining continuations
            // (src/human-scale/runaway.ts; Mistral, Nov 13: 175 writes)
            const chainTexts = openModelBuildPath() && (truncated || chunked)
              ? useChatStore.getState().messages
                  .filter(m => m.role === 'assistant')
                  .slice(-(useChatStore.getState().continuationCount + 1))
                  .map(m => m.content)
              : [];
            const stalled = chainTexts.length ? runawayReason(chainTexts, 0) : null;
            if (stalled) {
              appendToMessage(msgId, `\n\n> Stopped asking for more: ${stalled}. The files so far are applied; say what is missing to continue.`);
              recordBuildEvent('continuation_cap', `stalled: ${stalled}`);
            }
            if (!stalled && (truncated || chunked || fileRequest) && useChatStore.getState().continuationCount < MAX_CONTINUATIONS) {
              // Continue through the fix channel. Truncated continuations
              // keep chaining (big builds routinely need more than one
              // extra reply); MAX_CONTINUATIONS bounds the spend.
              if (truncated) {
                appendToMessage(msgId, '\n\n> ⚠️ That reply was cut off mid-file — asking for the rest automatically.');
              }
              if (fileRequest) {
                useChatStore.getState().queueContinuation(
                  fileRequestPrompt(fileRequest.found, fileRequest.foundDocs, fileRequest.unknown),
                  'Sending the files it asked for',
                );
                recordBuildEvent(
                  'files_requested',
                  [...fileRequest.found, ...fileRequest.foundDocs, ...fileRequest.unknown.map(p => `${p} (unknown)`)].join(', '),
                );
              } else {
                useChatStore.getState().queueContinuation(continuePrompt(chunked), 'Finishing the build');
              }
              recordBuildEvent(
                'auto_continuation',
                `${chunked ? 'planned chunk — ' : fileRequest ? 'requested files — ' : ''}pass ${useChatStore.getState().continuationCount} of ${MAX_CONTINUATIONS}`,
              );
            } else if (noChange?.retryPrompt) {
              useChatStore.getState().queueContinuation(noChange.retryPrompt, 'Trying that change again');
            } else if (truncated || chunked || fileRequest) {
              // Requested files were still pinned above — a manual
              // "continue" carries their contents even past the cap.
              appendToMessage(
                msgId,
                fileRequest
                  ? '\n\n> ⚠️ More files were requested but the automatic chain is at its limit — say "continue" to keep going.'
                  : chunked
                    ? '\n\n> ⚠️ This build is unusually large — say "continue" for the remaining files.'
                    : '\n\n> ⚠️ Cut off again — this build is unusually large. Say "continue" to keep it going.',
              );
              recordBuildEvent('continuation_cap');
            } else {
              // This reply finished clean — the build (or its chain) is done.
              const chainAsk = useChatStore.getState().chainFirstBuildAsk;
              // Arm exactly one automatic error→fix pass after normal
              // builds and completed continuation chains — never after an
              // error fix itself, so error→fix can't loop
              const fixArm = armAfterReply({
                wasFix,
                wasContinuation,
                lastFixWasAuto: useChatStore.getState().lastFixWasAuto,
                passesUsed: useChatStore.getState().autoFixPassesUsed,
                humanScale: isHumanScale(),
              });
              useChatStore.setState({
                autoFixArmed: fixArm.armed,
                autoFixPassesUsed: fixArm.passesUsed,
                continuationCount: 0,
                chainFirstBuildAsk: null,
              });
              // The ask this reply completes, when it's a project's first
              // build — directly, or via the chain that started as one
              const firstBuildAsk =
                !wasFix && isFirstBuild ? content : wasContinuation ? chainAsk : null;
              if (firstBuildAsk && messageProducedFiles(msg.content)) {
                recordBuildEvent('build_ready');
                // The initial build is done — arm the once-per-project
                // offer to share its story with the stewards. The card
                // itself waits for a calm moment (build settled, nothing
                // fixing or reviewing) before it appears; consent-first
                // either way — the report is only assembled on yes.
                useBuildLogStore.getState().setOffer('armed');
                // The one notification we ever send: first build ready, tab hidden
                notifyBuildReady(useCloudStore.getState().currentProjectName ?? undefined);
                // One background quality review, ONLY on the first build:
                // that's where a whole-codebase review matches the request.
                // Later builds are incremental, and reviewing everything
                // against a small ask re-surfaces pre-existing issues.
                // (Thrown errors win the race; fix sends are never
                // reviewed, so neither can loop.)
                runQualityReview(firstBuildAsk);
                // First build landed on the community key: step the
                // default down to the edit model for the changes ahead —
                // visibly, with a note, so the model picker never changes
                // behind anyone's back. (No-op while both stage models
                // are the same, since there's nothing to step down to.)
                const autoDefault = resolveCommunityModelDefault(
                  useProjectStore.getState().getAppFileCount(),
                  useChatStore.getState().mode,
                );
                if (autoDefault?.stage === 'edit') {
                  const movedOff = useProviderStore.getState().activeModelId;
                  if (useProviderStore.getState().activeProviderId !== autoDefault.providerId) {
                    useProviderStore.getState().setActiveProvider(autoDefault.providerId);
                  }
                  useProviderStore.getState().setActiveModel(autoDefault.model);
                  useChatStore
                    .getState()
                    .addSyncMessage(communityModelNote('edit', movedOff), MODEL_NOTE_LABEL);
                }
              }
            }
          }
        }
        // Plan mode can ask to see omitted files too — a plan scoped
        // against what's actually built needs the real contents just as
        // much as an edit does. Same marker, same automatic answer.
        if (currentMode === 'plan' && done) {
          const request = parseFileRequest(done.content);
          if (request && useChatStore.getState().continuationCount < MAX_CONTINUATIONS) {
            markFilesRequested(request.found);
            markReferenceDocsRequested(request.foundDocs);
            useChatStore.getState().queueContinuation(
              fileRequestPrompt(request.found, request.foundDocs, request.unknown),
              'Sending the files it asked for',
            );
            recordBuildEvent(
              'files_requested',
              [...request.found, ...request.foundDocs, ...request.unknown.map(p => `${p} (unknown)`)].join(', '),
            );
          }
        }
        setIsGenerating(false);
        setAbortController(null);
        // Keep the budget picture honest after every generation
        if (useCommunityStore.getState().active) void useCommunityStore.getState().check();
      },
      onError: (error) => {
        useChatStore.getState().endProgress();
        // An errored reply must surface right away — with its retry offer
        // — not sit hidden behind the cooking line
        useChatStore.getState().endCooking();
        endGen(`error — ${error.message.slice(0, 120)}`);
        appendToMessage(msgId, `\n\n**Hit a snag** — ${error.message}`);
        finalizeMessage(msgId);
        useChatStore.getState().markErrored(msgId);
        setIsGenerating(false);
        setAbortController(null);
        if (useCommunityStore.getState().active) void useCommunityStore.getState().check();
      },
    };

    let effort: ThinkingEffort = effortFor(
      modelForSend,
      wasContinuation ? CONTINUATION_EFFORT : wasFix ? FIX_EFFORT : BUILD_EFFORT,
    );
    let effortRetried = false;
    let thinkingStalled = false;

    // At most two attempts: the second only when the first spent its whole
    // thinking budget without a single output token.
    for (;;) {
      const attemptStartAt = Date.now();
      lastActivity = attemptStartAt;
      let thinkingAbort = false;
      // Watchdog, two clocks. Thinking budget: no output token yet and the
      // budget is spent — abort and retry once at lower effort (a second
      // silent attempt counts as a stall instead). Stall: nothing at all,
      // thinking included, for STALL_TIMEOUT_MS — the stream is dead; the
      // post-stream handling below salvages what streamed and continues.
      const attemptController = controller;
      const watchdog = setInterval(() => {
        if (!sawToken && Date.now() - attemptStartAt > THINKING_BUDGET_MS) {
          if (effortRetried) {
            stalledAbort = true;
            thinkingStalled = true;
          } else thinkingAbort = true;
          attemptController.abort();
        } else if (Date.now() - lastActivity > STALL_TIMEOUT_MS) {
          stalledAbort = true;
          attemptController.abort();
        }
      }, 10_000);

      try {
        await provider.chat(chatMessages, modelForSend, callbacks, controller.signal, {
          webTools,
          effort,
          mcpServers,
          // Lets a turn that crossed the community budget finish its own
          // follow-ups; the person's next ask is what waits for the reset
          followUp: wasContinuation || wasFix,
        });
      } catch (err) {
        useChatStore.getState().endProgress();
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          useChatStore.getState().endCooking();
          endGen(`error — ${msg.slice(0, 120)}`);
          appendToMessage(msgId, `\n\n**Hit a snag** — ${msg}`);
          finalizeMessage(msgId);
          useChatStore.getState().markErrored(msgId);
          setIsGenerating(false);
          setAbortController(null);
        }
      } finally {
        clearInterval(watchdog);
      }

      if (!thinkingAbort) break;
      // The reply never started. Nothing streamed, so nothing is lost by
      // asking again — with less deliberation, so the wall clock is spent
      // on the files this time.
      effortRetried = true;
      const from = effort;
      effort = lowerEffort(effort);
      const minutes = Math.round(THINKING_BUDGET_MS / 60_000);
      recordBuildEvent(
        'thinking_timeout',
        `${genKind} · no output after ${minutes} min at ${from} effort — retrying at ${effort}`,
      );
      useChatStore
        .getState()
        .progressNotice(
          `Still thinking after ${minutes} minutes — asking again with less deliberation so the reply gets written…`,
        );
      controller = new AbortController();
      setAbortController(controller);
    }

    // A watchdog abort fires no callbacks (aborted streams return silently) —
    // salvage whatever streamed and route through the truncation machinery.
    if (stalledAbort) {
      useChatStore.getState().endProgress();
      finalizeMessage(msgId);
      const stalledMsg = useChatStore.getState().messages.find(m => m.id === msgId);
      const got = stalledMsg?.content.trim() ?? '';
      const budgetMinutes = Math.round(THINKING_BUDGET_MS / 60_000);
      endGen(
        thinkingStalled
          ? `no output after ${budgetMinutes} min of thinking, twice`
          : `stalled — no data for ${Math.round(STALL_TIMEOUT_MS / 60_000)}+ minutes`,
      );
      recordBuildEvent(
        thinkingStalled ? 'thinking_timeout' : 'reply_cut_off',
        thinkingStalled
          ? `${genKind} · still no output after ${budgetMinutes} min at ${effort} effort — giving up`
          : `stream stalled (no data for ${Math.round(STALL_TIMEOUT_MS / 60_000)}+ minutes)`,
      );
      if (currentMode === 'build' && got && stalledMsg) {
        applyMessageFiles(stalledMsg.content, msgId);
        if (isFirstBuild && messageProducedFiles(stalledMsg.content)) {
          useChatStore.setState({ chainFirstBuildAsk: content });
        }
        if (useChatStore.getState().continuationCount < MAX_CONTINUATIONS) {
          appendToMessage(msgId, '\n\n> ⚠️ The stream went quiet mid-reply — asking for the rest automatically.');
          useChatStore.getState().queueContinuation(continuePrompt(), 'Finishing the build');
          recordBuildEvent(
            'auto_continuation',
            `pass ${useChatStore.getState().continuationCount} of ${MAX_CONTINUATIONS}`,
          );
        } else {
          appendToMessage(msgId, '\n\n> ⚠️ The stream stalled again — say "continue" to keep the build going.');
          recordBuildEvent('continuation_cap');
        }
      } else if (!got && thinkingStalled) {
        // Not a dead connection: the model was deliberating the whole time
        // and never got to the files — even after the retry with less
        // deliberation. Say so, so the person doesn't just resend the same
        // ask into the same wall.
        appendToMessage(
          msgId,
          `**Still thinking after ${budgetMinutes} minutes, twice** — the model spent its whole time budget deliberating and never started writing, even when asked again with less deliberation. Sending again may hit the same wall; try trimming the ask, or pick a different model in the model menu.`,
        );
      } else if (!got) {
        appendToMessage(
          msgId,
          '**Nothing arrived from the model** — the connection stalled before the reply started. This is usually a hiccup upstream; please send that again.',
        );
      } else {
        appendToMessage(msgId, '\n\n> ⚠️ The reply stalled mid-stream and was cut off here.');
      }
      setIsGenerating(false);
      setAbortController(null);
      if (useCommunityStore.getState().active) void useCommunityStore.getState().check();
    }

    // A manual stop aborts with no callbacks at all — close the bracket so
    // every gen_start has its gen_end
    if (!genEnded && controller.signal.aborted) endGen('stopped by the builder');
  }, [
    provider, activeModelId, addUserMessage, toChatMessages, setMode,
    startAssistantMessage, appendToMessage, finalizeMessage,
    setIsGenerating, setAbortController, applyMessageFiles,
    getRelevantContext, setSystemPrompt,
  ]);

  // While a first build cooks, the chat shows one calm line instead of the
  // build's churn. This watcher ends the cooking — revealing the finished
  // result all at once — when everything has settled: nothing generating,
  // nothing queued, and the preview standing rather than mid-bundle. The
  // quiet must hold for a few seconds so the deferred machinery (the
  // FixBanner's 2.5s auto-fix, the bundler's debounce) gets its claim in
  // first — and so a standing error that nothing is going to fix reveals the
  // build anyway instead of cooking forever.
  const cooking = useChatStore(s => s.cookingSince !== null);
  useEffect(() => {
    if (!cooking) return;
    let quietFor = 0;
    const t = setInterval(() => {
      const chat = useChatStore.getState();
      const health = usePreviewHealthStore.getState().health;
      const quiet =
        !chat.isGenerating && !chat.queuedMessage && !chat.pendingFixSend && health !== 'building';
      quietFor = quiet ? quietFor + 1 : 0;
      if (quietFor >= 4) chat.endCooking();
    }, 1000);
    return () => clearInterval(t);
  }, [cooking]);

  // Messages queued while the AI was busy: error fixes always run in build
  // mode; a person's queued follow-up keeps whatever mode they were in.
  const queuedMessage = useChatStore(s => s.queuedMessage);
  // One build at a time across the team: a prompt queued behind a teammate's
  // build sends once their flag drops — after a beat, so their saved row has
  // had time to arrive and the next build starts from their files
  const remoteBuilder = useRemoteBuilder();
  const [remoteSettled, setRemoteSettled] = useState(remoteBuilder === null);
  useEffect(() => {
    if (remoteBuilder) { setRemoteSettled(false); return; }
    const t = setTimeout(() => setRemoteSettled(true), 1500);
    return () => clearTimeout(t);
  }, [remoteBuilder]);
  useEffect(() => {
    if (!queuedMessage || isGenerating || !remoteSettled) return;
    // Claim the queue from the store, not the render closure: a mount-time
    // queue (home composer, prompt deep link) runs this effect twice under
    // StrictMode with the same stale `queuedMessage`, and the second run
    // must see that the first already took it — or the message sends twice.
    if (!useChatStore.getState().queuedMessage) return;
    const wasFix = useChatStore.getState().pendingFixSend;
    const attachments = useChatStore.getState().queuedAttachments;
    const photos = useChatStore.getState().queuedPhotos;
    useChatStore.getState().clearQueuedMessage();
    if (wasFix) setMode('build');
    handleSend(
      queuedMessage,
      attachments.length > 0 ? attachments : undefined,
      photos.length > 0 ? { photos } : undefined,
    );
  }, [queuedMessage, isGenerating, remoteSettled, setMode, handleSend]);

  const handleBuildPlan = useCallback(() => {
    // A gathering fund's first build is worth a cheer to its commons stewards;
    // a build day's first build is the stewards' heads-up to mint the code
    cheerMicrograntBuild();
    noticeBuildDayPlan();
    setMode('build');
    // On an existing project the plan is a delta — build only it. From
    // scratch, the plan is the whole first build.
    handleSend(buildPlanPrompt(useProjectStore.getState().getAppFileCount() > 0));
  }, [setMode, handleSend]);

  const handleStop = useCallback(() => {
    const controller = useChatStore.getState().abortController;
    controller?.abort();
    useChatStore.getState().endProgress();
    // Stopping is opting out of the wait — show whatever has landed
    useChatStore.getState().endCooking();
    setIsGenerating(false);
    setAbortController(null);
    // Finalize any streaming message
    const msgs = useChatStore.getState().messages;
    const streaming = msgs.find(m => m.isStreaming);
    if (streaming) finalizeMessage(streaming.id);
  }, [setIsGenerating, setAbortController, finalizeMessage]);

  const composerProps = {
    onSend: handleSend,
    onStop: handleStop,
    isGenerating,
    // A note to collaborators involves no model — a missing API key must
    // not silence the humans on a shared project
    disabled: needsKey && mode !== 'message',
    mode,
    onModeChange: setMode,
  };

  // Home: the composer is the hero, embedded in the dashboard.
  // Building: it's the chat input, pinned below the conversation.
  // A project opened with files but no chat yet is still "building".
  const fileCount = useProjectStore(s => s.getAppFileCount());
  const historyOpen = useHistoryStore(s => s.open);

  if (messages.length === 0 && fileCount === 0) {
    return (
      <div className="flex flex-col h-full">
        <HomeDashboard
          composer={
            <div className="space-y-2">
              <CommunityBudgetBanner />
              <PlaceInviteCard variant="hero" />
              <MessageInput {...composerProps} variant="hero" />
              <NeedsKeyHint needsKey={needsKey} />
            </div>
          }
        />
      </div>
    );
  }

  // History takes the chat's place (header toggle). The conversation and
  // its composer step aside; a queued or streaming reply keeps running
  // underneath — the effects above don't depend on what's rendered.
  if (historyOpen) {
    return <HistoryPanel />;
  }

  return (
    <div className="flex flex-col h-full">
      <MessageList messages={messages} onBuildPlan={handleBuildPlan} isGenerating={isGenerating} />
      {/* While a first build cooks, the quiet gaps between its passes must
          not flash banners — the cooking line is the only thing happening */}
      {!isGenerating && !cooking && <RemoteChangesBanner />}
      {!isGenerating && !cooking && <BuildRecovery />}
      {!isGenerating && !cooking && <RetryBanner onRetry={handleSend} remoteBusy={remoteBuilder !== null} />}
      {/* Always mounted: the card itself picks its calm moment to appear
          (and retires the ask if the person builds on past it) */}
      <BuildReportCard />
      {/* A studio being designed: once its brief exists, the door to send it to RTP */}
      <StudioBriefShareCard />
      {!isGenerating && !cooking && <CommunityBudgetBanner />}
      {/* Still planning: the area this serves can be set or changed right here */}
      {!isGenerating && !cooking && <PlaceInviteCard />}
      {!isGenerating && !cooking && <UndoLastChange />}
      {needsKey && (
        <div className="px-4 py-2 text-xs text-center bg-muted/50 border-t">
          <NeedsKeyHint needsKey={needsKey} />
        </div>
      )}
      <MessageInput {...composerProps} />
    </div>
  );
}
