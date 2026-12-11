import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, HeartHandshake, Loader2, Undo2, X } from 'lucide-react';
import { useChatStore } from '@/store/chat-store';
import { useProjectStore } from '@/store/project-store';
import { useAuthStore } from '@/store/auth-store';
import { useBuildLogStore, KNOWLEDGE_EVENTS, type BuildEvent, type BuildEventType } from '@/report/build-log';
import {
  assembleReport,
  generateBuildSummary,
  sendBuildReport,
  type ReportFeedback,
} from '@/report/build-report';
import { capturePreviewScreenshot, usePreviewSnapshotStore } from '@/preview/screenshot';
import { Button } from '@/components/ui/button';
import { isHumanScale } from '@/human-scale/flag';
import { FootprintLine } from '@/human-scale/FootprintLine';
import { useCloudStore } from '@/store/cloud-store';

/**
 * The opt-in ask, shown once per project when its initial build lands.
 *
 * Consent design, deliberately:
 * - Asked AFTER the build, at a CALM moment: the offer arms when the build
 *   lands but the card only appears once things have settled — nothing
 *   generating, no fix queued or review running, and a quiet stretch since
 *   the last activity. Never in the middle of error churn.
 * - Asked ONCE. Declining, dismissing (X), or simply building on past the
 *   card all retire it for good — it never re-surfaces after the next
 *   answer. (Feedback someone started typing keeps it alive.)
 * - "See exactly what we'd send" shows the real payload — the same object
 *   that ships — and any chat message can be struck before sending.
 * - Decline is a first-class button, visually equal to accept.
 * - Attribution is offered, not extracted: a signed-in builder's name and
 *   email start filled in from their profile (clearing a box is the opt-out);
 *   anyone else sees a plain ask, and the share button says "anonymously"
 *   when it would go out without a name.
 * - Nothing is assembled, generated, or transmitted until the yes.
 */

/** Quiet time after the last build/fix/review activity before the ask appears */
const SETTLE_MS = 60_000;

const EVENT_LABELS: Record<BuildEventType, string> = {
  build_start: 'Build started',
  reference_screen: 'Reference screen shown to the open model',
  gen_start: 'Generation started',
  gen_end: 'Generation ended',
  reply_cut_off: 'Reply cut off',
  thinking_timeout: 'Thinking ran long — retried with less deliberation',
  auto_continuation: 'Automatic continuation',
  continuation_cap: 'Continuation limit reached',
  files_requested: 'Assistant asked to see files',
  apply_warnings: "Some edits didn't apply",
  no_change_reply: 'A reply changed nothing',
  preview_error: 'Preview error',
  preview_recovered: 'Preview recovered',
  preview_resources_failed: 'Pictures did not load in the preview',
  auto_error_fix: 'Automatic error fix',
  manual_error_fix: 'Fix requested by hand',
  quality_review_fix: 'Quality review queued a fix',
  build_ready: 'Build ready',
  typed_approval: 'Build approved by typing it',
  retrieval: 'Commons knowledge searched',
  commons_mentions: 'Reply drew on the commons',
  studio_mentions: 'Reply drew on the studio library',
  'civic-data': 'Live city data in context',
  context_trimmed: 'Earlier conversation left the model\'s view',
};

function eventTime(e: BuildEvent, base: number): string {
  const s = Math.max(0, Math.round((e.at - base) / 1000));
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const inputClass =
  'w-full rounded-md border border-input bg-transparent px-2.5 py-1.5 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring';

export function BuildReportCard() {
  const offer = useBuildLogStore(s => s.offer);
  const events = useBuildLogStore(s => s.events);
  const messages = useChatStore(s => s.messages);
  const isGenerating = useChatStore(s => s.isGenerating);
  const reviewing = useChatStore(s => s.reviewing);
  const pendingFixSend = useChatStore(s => s.pendingFixSend);
  const queuedMessage = useChatStore(s => s.queuedMessage);
  const fileCount = useProjectStore(s => s.getFileCount());

  const [showPayload, setShowPayload] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [hopedFor, setHopedFor] = useState('');
  const [roughMoments, setRoughMoments] = useState('');
  const [surprises, setSurprises] = useState('');
  // Signed-in builders already told us who they are — start from the
  // profile so the report arrives with a name unless they clear it. Blank
  // fields are the opt-out; nothing here is sent until the yes.
  const user = useAuthStore(s => s.user);
  const profile = useAuthStore(s => s.profile);
  const profileName = (profile?.display_name ?? profile?.full_name ?? '').trim();
  const [builderName, setBuilderName] = useState(profileName);
  const [builderEmail, setBuilderEmail] = useState(user?.email ?? '');
  // A profile that loads after the card mounts still fills an untouched field
  const [nameTouched, setNameTouched] = useState(false);
  const [emailTouched, setEmailTouched] = useState(false);
  useEffect(() => {
    if (!nameTouched && profileName && !builderName) setBuilderName(profileName);
  }, [profileName, nameTouched, builderName]);
  useEffect(() => {
    if (!emailTouched && user?.email && !builderEmail) setBuilderEmail(user.email);
  }, [user?.email, emailTouched, builderEmail]);
  // The snapshot is captured on-device the moment the card appears, so the
  // checkbox and the payload preview show the REAL image — it never travels
  // unless the box stays ticked and the builder shares.
  const [liveScreenshot, setLiveScreenshot] = useState<string | null>(null);
  const [screenshotTries, setScreenshotTries] = useState(0);
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  // The preview engines remember a snapshot whenever the app stands (the
  // iframe is often unmounted while this card shows — other tab, phone
  // layout). One from this build is as good as a live capture; an older
  // one belongs to an earlier project and is ignored.
  const remembered = usePreviewSnapshotStore(s => s.dataUrl);
  const rememberedAt = usePreviewSnapshotStore(s => s.at);
  const buildStartAt = events.find(e => e.type === 'build_start')?.at ?? 0;
  const screenshot =
    liveScreenshot ??
    (remembered && rememberedAt !== null && rememberedAt >= buildStartAt ? remembered : null);
  const [phase, setPhase] = useState<'ask' | 'sending' | 'sent' | 'error'>('ask');

  const files = useMemo(
    () => useProjectStore.getState().getAllFiles().map(f => f.path),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fileCount, offer],
  );

  const cooking = useChatStore(s => s.cookingSince !== null);
  const busy = isGenerating || reviewing || pendingFixSend || Boolean(queuedMessage) || cooking;
  // Started feedback, struck a message, or is mid-send — the ask stays alive
  const engaged =
    phase !== 'ask' ||
    excluded.size > 0 ||
    Boolean(
      hopedFor.trim() || roughMoments.trim() || surprises.trim() ||
      (nameTouched && builderName.trim()) || (emailTouched && builderEmail.trim()),
    );

  // armed → pending: only after a quiet stretch. Any new activity re-runs
  // this effect and restarts the clock, so the ask lands when the build has
  // genuinely settled — never between error fixes or mid-review.
  useEffect(() => {
    if (offer !== 'armed' || busy) return;
    const t = setTimeout(() => {
      const chat = useChatStore.getState();
      const quiet =
        !chat.isGenerating && !chat.reviewing && !chat.pendingFixSend &&
        !chat.queuedMessage && !chat.cookingSince;
      if (quiet && useBuildLogStore.getState().offer === 'armed') {
        useBuildLogStore.getState().setOffer('pending');
      }
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [offer, busy]);

  // Ask once: building on past the visible card (a new send while it shows,
  // untouched) is an answer — retire it instead of re-surfacing later.
  useEffect(() => {
    if (offer === 'pending' && isGenerating && !engaged) {
      useBuildLogStore.getState().setOffer('declined');
    }
  }, [offer, isGenerating, engaged]);

  // Snapshot of the running app, captured locally once the card is up. The
  // preview may still be bundling when the card mounts (a reload with the
  // ask already pending), so a null capture retries a few times before the
  // card settles for offering no snapshot — the report ships without a
  // picture either way.
  useEffect(() => {
    if (offer !== 'pending' || busy || screenshot || screenshotTries >= 5) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const shot = await capturePreviewScreenshot();
      if (cancelled) return;
      setScreenshotTries(n => n + 1);
      if (shot) setLiveScreenshot(shot);
    }, screenshotTries === 0 ? 0 : 3000);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [offer, busy, screenshot, screenshotTries]);

  if (offer !== 'pending' && phase !== 'sent') return null;
  if (messages.length === 0) return null;
  // Never sit on screen while a reply streams (engaged cards come back after)
  if (busy && phase !== 'sent') return null;

  const decline = () => useBuildLogStore.getState().setOffer('declined');

  const toggleExcluded = (id: string) => {
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const share = async () => {
    setPhase('sending');
    try {
      // Consent granted just now — only now does anything get assembled
      const summary = await generateBuildSummary();
      const feedback: ReportFeedback = {};
      if (hopedFor.trim()) feedback.hopedFor = hopedFor.trim();
      if (roughMoments.trim()) feedback.roughMoments = roughMoments.trim();
      if (surprises.trim()) feedback.surprises = surprises.trim();
      const payload = assembleReport({
        excludedIds: excluded,
        feedback: Object.keys(feedback).length > 0 ? feedback : null,
        builderName: builderName.trim() || null,
        builderEmail: builderEmail.trim() || null,
        screenshot: includeScreenshot ? screenshot : null,
        summary,
      });
      await sendBuildReport(payload);
      useBuildLogStore.getState().setOffer('sent');
      setPhase('sent');
    } catch {
      setPhase('error');
    }
  };

  if (phase === 'sent') {
    return (
      <div className="mx-4 mb-2 flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
        <HeartHandshake className="size-4 text-primary shrink-0" />
        <p className="text-sm flex-1">
          Sent — thank you! Your build's story is on its way to Josh and Deb.
        </p>
        <button
          onClick={() => setPhase('ask')}
          className="text-muted-foreground hover:text-foreground shrink-0"
          title="Dismiss"
        >
          <X className="size-3.5" />
        </button>
      </div>
    );
  }

  // The preview must show what the report shows: provenance (what shaped the
  // build, gathered from planning onward) sits apart from the build's own
  // clock, which starts at the first generation event.
  const knowledge = events.filter(e => KNOWLEDGE_EVENTS.has(e.type));
  const timeline = events.filter(e => !KNOWLEDGE_EVENTS.has(e.type));
  const timelineBase = timeline[0]?.at ?? events[0]?.at ?? Date.now();

  return (
    // Capped and split in two: everything above the buttons scrolls, the
    // buttons never do. With the payload and the feedback fields both open
    // the card used to outgrow the chat column and push Share out of reach.
    <div className="mx-4 mb-2 flex max-h-[70dvh] shrink-0 flex-col gap-2.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-3">
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain pr-1">
      <div className="flex items-start gap-2.5">
        <HeartHandshake className="size-4 text-primary shrink-0 mt-0.5" />
        <div className="space-y-1.5 flex-1 min-w-0">
          <p className="text-sm font-medium">Thanks for trying Relational Builder!</p>
          {isHumanScale() && <FootprintLine projectId={useCloudStore.getState().currentProjectId ?? null} />}
          <p className="text-xs text-muted-foreground leading-relaxed">
            Would it be okay to share this build's log with the RTP stewards? Josh and Deb
            would see the chat log, any errors, a summary of what was created, and — if
            you leave the box ticked — a snapshot image of your app, for this
            project's first build only. Nothing is shared unless you say
            yes. If you do, it's stored in Builder's database and emailed to them; ask
            anytime and we'll delete it. Sharing these logs is a real help at this early
            phase.
          </p>
        </div>
        <button
          onClick={decline}
          disabled={phase === 'sending'}
          className="text-muted-foreground hover:text-foreground shrink-0"
          title="No thanks — don't ask again for this project"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="space-y-1.5 rounded-md border border-primary/20 bg-background/60 p-2.5">
        <p className="text-sm font-medium">Who's building? Add your name so we know who to thank.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            type="text"
            value={builderName}
            onChange={e => { setNameTouched(true); setBuilderName(e.target.value); }}
            placeholder="Your first name"
            aria-label="Your name"
            className={inputClass}
          />
          <input
            type="email"
            value={builderEmail}
            onChange={e => { setEmailTouched(true); setBuilderEmail(e.target.value); }}
            placeholder="Email (optional, so we can follow up)"
            aria-label="Your email"
            className={inputClass}
          />
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {builderName.trim()
            ? profileName && builderName.trim() === profileName
              ? 'Filled in from your profile. Clear the box to share without your name.'
              : 'Both travel with the report. Clear the boxes to share without them.'
            : 'Both optional. Left blank, the log arrives anonymously and Josh and Deb won\'t know who built this.'}
        </p>
      </div>

      {screenshot && (
        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={includeScreenshot}
            onChange={e => setIncludeScreenshot(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="text-muted-foreground leading-relaxed">
            Attach a snapshot image of the app as it looks right now — it's under
            "see exactly what we'd send" below
          </span>
        </label>
      )}
      {!screenshot && phase === 'ask' && (
        <p className="text-xs text-muted-foreground leading-relaxed">
          No snapshot of the app yet. Open the preview and come back — a picture of
          what you built gets added to the report, with a box to leave it out.
        </p>
      )}

      <button
        onClick={() => setShowPayload(v => !v)}
        className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        {showPayload ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        See exactly what we'd send
      </button>

      {showPayload && (
        <div className="space-y-3 rounded-md border bg-background/60 p-2.5 max-h-72 overflow-y-auto">
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              The conversation — strike anything you'd rather keep private
            </p>
            {messages.map(m => {
              const struck = excluded.has(m.id);
              const label = m.autoLabel ?? m.syncLabel ?? (m.isPlan ? 'Build plan' : m.role === 'user' ? 'You' : 'Builder AI');
              return (
                <div key={m.id} className="flex items-start gap-2 text-xs">
                  <button
                    onClick={() => toggleExcluded(m.id)}
                    className="shrink-0 mt-0.5 text-muted-foreground hover:text-foreground"
                    title={struck ? 'Include this message' : "Don't send this message"}
                  >
                    {struck ? <Undo2 className="size-3" /> : <X className="size-3" />}
                  </button>
                  <div className={`min-w-0 flex-1 ${struck ? 'opacity-40 line-through' : ''}`}>
                    <span className="font-medium">{label}:</span>{' '}
                    <span className="text-muted-foreground break-words">
                      {m.content.slice(0, 200)}
                      {m.content.length > 200 ? '…' : ''}
                    </span>
                    {m.attachments?.length ? (
                      <span className="text-muted-foreground italic">
                        {' '}({m.attachments.length} attached {m.attachments.length === 1 ? 'image stays' : 'images stay'} on your device — only the count travels)
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {knowledge.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                What shaped this build
              </p>
              {knowledge.map((e, i) => (
                <p key={i} className="text-xs text-muted-foreground break-words">
                  {EVENT_LABELS[e.type] ?? e.type}
                  {e.detail ? ` — ${e.detail}` : ''}
                </p>
              ))}
            </div>
          )}

          {timeline.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Build timeline
              </p>
              {timeline.map((e, i) => (
                <p key={i} className="text-xs text-muted-foreground">
                  <span className="font-mono">{eventTime(e, timelineBase)}</span>{' '}
                  {EVENT_LABELS[e.type] ?? e.type}
                  {e.detail ? ` — ${e.detail}` : ''}
                </p>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              What was created
            </p>
            <p className="text-xs text-muted-foreground break-words">
              {files.length} {files.length === 1 ? 'file' : 'files'}
              {files.length > 0 ? `: ${files.join(', ')}` : ''}
            </p>
            <p className="text-xs text-muted-foreground italic">
              Plus a short AI-written summary of what you built, generated when you share.
              File names and sizes travel — file contents don't.
            </p>
          </div>

          {screenshot && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                App snapshot
              </p>
              {includeScreenshot ? (
                <>
                  <img
                    src={screenshot}
                    alt="Snapshot of your app that would travel with the report"
                    className="max-h-44 w-auto rounded border"
                  />
                  <p className="text-xs text-muted-foreground italic">
                    This image travels with the report — untick the snapshot box above to
                    leave it out.
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground italic">
                  Not included — the snapshot box above is unticked.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <button
        onClick={() => setShowFeedback(v => !v)}
        className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        {showFeedback ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        Add a minute of feedback (optional)
      </button>

      {showFeedback && (
        <div className="space-y-2">
          <div className="space-y-1">
            <label className="text-xs font-medium">What were you hoping to build?</label>
            <textarea
              value={hopedFor}
              onChange={e => setHopedFor(e.target.value)}
              rows={2}
              className={inputClass}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">
              Was there a moment it felt broken, stuck, or confusing?
            </label>
            <textarea
              value={roughMoments}
              onChange={e => setRoughMoments(e.target.value)}
              rows={2}
              className={inputClass}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">What surprised you — good or bad?</label>
            <textarea
              value={surprises}
              onChange={e => setSurprises(e.target.value)}
              rows={2}
              className={inputClass}
            />
          </div>
        </div>
      )}
      </div>

      {phase === 'error' && (
        <p className="text-xs text-destructive">
          That didn't go through — nothing was shared. You can try again or say no thanks.
        </p>
      )}

      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" onClick={share} disabled={phase === 'sending'} className="flex-1 sm:flex-none sm:min-w-36">
          {phase === 'sending' ? (
            <>
              <Loader2 className="size-3.5 mr-1.5 animate-spin" />
              Sharing…
            </>
          ) : (
            builderName.trim() ? 'Share build log' : 'Share anonymously'
          )}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={decline}
          disabled={phase === 'sending'}
          className="flex-1 sm:flex-none sm:min-w-36"
        >
          No thanks
        </Button>
      </div>
    </div>
  );
}
