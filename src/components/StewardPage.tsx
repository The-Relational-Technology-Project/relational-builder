import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  adminListRequests,
  adminDecideRequest,
  isSuperAdmin,
  type AccountRequest,
} from '@/cloud/account-requests';
import { useAuthStore } from '@/store/auth-store';
import { adminListAccounts, type StewardAccount } from '@/cloud/steward-accounts';
import {
  adminListContributions,
  adminReviewContribution,
  type CommonsContribution,
} from '@/cloud/commons-admin';
import {
  fetchGalleryLinks,
  adminAddGalleryLink,
  adminRemoveGalleryLink,
  type GalleryLink,
} from '@/cloud/gallery-links';
import {
  adminCommunityUsage,
  type CommunityUsageReport,
  type MemberUsage,
} from '@/cloud/community-usage';
import { listAllStudios, DEFAULT_STUDIO_SLUG, type StudioContext } from '@/knowledge/studio-context';
import {
  fetchStudioAccessMap,
  listStudioMembers,
  stewardSetStudioAccess,
  stewardSetStudioAdmin,
  type StudioAccess,
  type StudioMemberRow,
} from '@/cloud/studios';
import {
  adminListEventCodes,
  adminCreateEventCode,
  adminSetEventCodeActive,
  adminSetEventCodeArchived,
  adminSetEventCodeDate,
  adminSetEventCodeLocation,
  adminPromoteEventToStudio,
  studioSlugFrom,
  adminSetEventAdmin,
  adminReferralStats,
  eventInviteLink,
  type EventCode,
  type ReferralStat,
} from '@/cloud/event-codes';
import { openRoomKey } from '@/project/room-key';
import { eventShowLink } from '@/cloud/event-join';
import { useKnowledgeStore } from '@/store/knowledge-store';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Check, X, Loader2, ChevronDown, ChevronRight, ShieldCheck, KeyRound, Lock, LockOpen, Ticket, Copy, Printer, Trophy, Presentation, Archive, ArchiveRestore, CalendarDays, UserPlus, MapPin, Sprout } from 'lucide-react';
import { locationFromPlace } from '@/knowledge/geo';
import { planOfModel } from '@/cloud/community-plans';

/**
 * The Steward page — every steward task in one full-width space (these
 * queues outgrew a dialog):
 *  - Accounts: every builder, their place, and their cloud project count
 *  - Plan usage: the community plan cost leaderboard — who's building on the
 *    subsidized plan and what it's costing, today and all-time
 *  - Account requests: pending requests, one-tap approve/decline
 *  - Commons review: the RT Commons contribution review queue (absorbed
 *    from RT Studio; decisions flow through the commons' review function)
 *  - Studio gallery: which Commons Gallery tools belong to which studios,
 *    powering studio-scoped highlighting
 *  - Studio access: which studios are gated (members need approval) and who
 *    holds each studio's admin role — the role that approves members and
 *    tends the studio's private library
 * Visibility is gated by email client-side for convenience; the
 * admin-requests edge function is the real boundary. The gate lives here as
 * well as on the menu item that opens it — the page has an address now, and
 * an address can be typed by anyone.
 */
export function StewardPage() {
  const user = useAuthStore(s => s.user);
  if (!isSuperAdmin(user?.email)) {
    return (
      <div className="flex-1 overflow-y-auto h-full">
        <div className="max-w-lg mx-auto px-4 py-16 text-center space-y-2">
          <ShieldCheck className="size-6 text-muted-foreground mx-auto" />
          <p className="text-sm text-muted-foreground">
            This page is for RTP stewards.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto h-full">
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 md:py-12 space-y-8">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="size-6 text-primary shrink-0" />
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Steward</h1>
        </div>
        <Tabs defaultValue="accounts">
          {/* Four labels don't fit a phone width — the strip scrolls edge-to-edge
              instead of clipping (justify-center inside an overflowing list cuts
              off both ends) */}
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <TabsList className="w-max">
              <TabsTrigger value="accounts" className="text-xs px-3 sm:px-4">Accounts</TabsTrigger>
              <TabsTrigger value="usage" className="text-xs px-3 sm:px-4">Plan usage</TabsTrigger>
              <TabsTrigger value="door" className="text-xs px-3 sm:px-4">Account requests</TabsTrigger>
              <TabsTrigger value="events" className="text-xs px-3 sm:px-4">Codes</TabsTrigger>
              <TabsTrigger value="commons" className="text-xs px-3 sm:px-4">Commons review</TabsTrigger>
              <TabsTrigger value="gallery" className="text-xs px-3 sm:px-4">Studio gallery</TabsTrigger>
              <TabsTrigger value="access" className="text-xs px-3 sm:px-4">Studio access</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="accounts" className="pt-4">
            <AccountsTab />
          </TabsContent>
          <TabsContent value="usage" className="pt-4">
            <UsageTab />
          </TabsContent>
          <TabsContent value="door" className="pt-4">
            <RequestsTab active />
          </TabsContent>
          <TabsContent value="events" className="pt-4">
            <EventsTab />
          </TabsContent>
          <TabsContent value="commons" className="pt-4">
            <CommonsTab />
          </TabsContent>
          <TabsContent value="gallery" className="pt-4">
            <GalleryTab />
          </TabsContent>
          <TabsContent value="access" className="pt-4">
            <StudioAccessTab />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

// --- Accounts: every builder, their place, their projects ---

function AccountsTab() {
  const [accounts, setAccounts] = useState<StewardAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminListAccounts()
      .then(setAccounts)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load accounts'))
      .finally(() => setLoading(false));
  }, []);

  const totalProjects = useMemo(
    () => accounts.reduce((sum, a) => sum + a.project_count, 0),
    [accounts],
  );

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading accounts…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {error && <p className="text-xs text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">
        {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'} ·{' '}
        {totalProjects} cloud {totalProjects === 1 ? 'project' : 'projects'} — builds kept
        only on someone's local shelf aren't counted.
      </p>
      <div className="space-y-1.5">
        {accounts.map(a => (
          <div key={a.id} className="rounded-lg border px-3 py-2 flex items-center gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="text-sm font-medium truncate">{a.name || a.email}</span>
                {a.name && (
                  <span className="text-xs text-muted-foreground truncate">{a.email}</span>
                )}
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {a.neighborhood || (a.profile_completed ? 'No neighborhood given' : 'Profile not completed yet')}
              </p>
            </div>
            <Badge variant="outline" className="shrink-0 tabular-nums">
              {a.project_count} {a.project_count === 1 ? 'project' : 'projects'}
            </Badge>
            <span className="text-xs text-muted-foreground/60 shrink-0 w-16 text-right">
              {new Date(a.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </span>
          </div>
        ))}
        {accounts.length === 0 && !error && (
          <p className="text-sm text-muted-foreground">No accounts yet.</p>
        )}
      </div>
    </div>
  );
}

// --- Plan usage: the community plan cost leaderboard ---

/** 1_234_567 → "1.2M", 45_600 → "46k" — tokens at a glance */
function fmtTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 10e6 ? 0 : 1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function fmtUsd(n: number): string {
  return n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`;
}

/** All-time spend by the kind of model that ran, across every member */
function spendByPlan(members: MemberUsage[]): { open: number; frontier: number } {
  const totals = { open: 0, frontier: 0 };
  for (const m of members) {
    for (const row of m.models) {
      const plan = planOfModel(row.model);
      if (plan === 'open-weight') totals.open += row.usd;
      else if (plan === 'frontier') totals.frontier += row.usd;
    }
  }
  return totals;
}

/** "claude-fable-5 $6.10 · claude-opus-5 $3.20" → "fable-5 $6.10 · opus-5 $3.20" */
function modelMix(models: MemberUsage['models']): string {
  return models
    .filter(m => m.usd >= 0.005)
    .slice(0, 3)
    .map(m => `${m.model.replace(/^claude-/, '')} ${fmtUsd(m.usd)}`)
    .join(' · ');
}

function UsageTab() {
  const [report, setReport] = useState<CommunityUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'today' | 'week' | 'all'>('week');

  useEffect(() => {
    adminCommunityUsage()
      .then(setReport)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load plan usage'))
      .finally(() => setLoading(false));
  }, []);

  const ranked = useMemo(() => {
    if (!report) return [];
    const pick = (m: (typeof report.members)[number]) =>
      view === 'today' ? m.today : view === 'week' ? m.week : m.all_time;
    const list = report.members.filter(m => pick(m).tokens > 0);
    return [...list].sort((a, b) => pick(b).usd - pick(a).usd);
  }, [report, view]);

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading plan usage…
      </p>
    );
  }
  if (error || !report) {
    return <p className="text-xs text-destructive">{error ?? 'Could not load plan usage'}</p>;
  }

  const maxDayUsd = Math.max(...report.recent_days.map(d => d.usd), 0.01);
  const medals = ['🥇', '🥈', '🥉'];

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Estimated subsidized spend on the community plan, priced per model at
        the same rates as the monitor's alerts (cache traffic included). Days
        roll over at midnight UTC.
      </p>

      {/* The headline numbers */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border px-3 py-2.5">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Today</p>
          <p className="text-xl font-semibold tabular-nums">{fmtUsd(report.totals.today.usd)}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {fmtTokens(report.totals.today.tokens)} tokens ·{' '}
            {report.members.filter(m => m.today.tokens > 0).length} building
          </p>
        </div>
        <div className="rounded-lg border px-3 py-2.5">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">All time</p>
          <p className="text-xl font-semibold tabular-nums">{fmtUsd(report.totals.all_time.usd)}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {fmtTokens(report.totals.all_time.tokens)} tokens · {report.members.length} {report.members.length === 1 ? 'builder' : 'builders'}
          </p>
        </div>
      </div>

      {/* The two kinds of model, side by side: what each has cost so far */}
      {(() => {
        const byPlan = spendByPlan(report.members);
        return (
          <p className="text-xs text-muted-foreground tabular-nums">
            All time by kind of model: open-weight {fmtUsd(byPlan.open)} · frontier {fmtUsd(byPlan.frontier)}
          </p>
        );
      })()}

      {/* Two weeks of daily spend, oldest first — the pulse */}
      <div className="rounded-lg border px-3 py-2.5 space-y-1.5">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Last 14 days</p>
        <div className="flex items-end gap-1 h-12">
          {report.recent_days.map(d => (
            <div
              key={d.day}
              className="flex-1 rounded-sm bg-primary/70 min-h-[2px]"
              style={{ height: `${Math.max(4, (d.usd / maxDayUsd) * 100)}%` }}
              title={`${d.day}: ${fmtUsd(d.usd)} · ${fmtTokens(d.tokens)} tokens`}
            />
          ))}
        </div>
        <div className="flex justify-between text-[10px] text-muted-foreground/70 tabular-nums">
          <span>{report.recent_days[0]?.day.slice(5)}</span>
          <span>today</span>
        </div>
      </div>

      {/* The leaderboard */}
      <div className="flex items-center gap-1.5">
        <Trophy className="size-3.5 text-muted-foreground" />
        {(['today', 'week', 'all'] as const).map(v => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs transition-colors ${
              view === v
                ? 'bg-foreground text-background border-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {v === 'today' ? 'Today' : v === 'week' ? 'This week' : 'All time'}
          </button>
        ))}
      </div>

      {ranked.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {view === 'today'
            ? 'Nobody has built on the plan yet today.'
            : view === 'week'
              ? 'Nobody has built on the plan yet this week.'
              : 'No plan usage recorded yet.'}
        </p>
      ) : (
        <div className="space-y-1.5">
          {ranked.map((m, i) => {
            const t = view === 'today' ? m.today : view === 'week' ? m.week : m.all_time;
            // The budget is weekly, so the share only means something on the week view
            const budgetShare =
              view === 'week' && m.weekly_budget
                ? Math.round((t.tokens / m.weekly_budget) * 100)
                : null;
            return (
              <div key={m.email} className="rounded-lg border px-3 py-2 flex items-center gap-2.5">
                <span className="w-6 text-center shrink-0 text-sm tabular-nums text-muted-foreground">
                  {i < 3 ? medals[i] : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-sm font-medium truncate">{m.name || m.email}</span>
                    {m.name && (
                      <span className="text-xs text-muted-foreground truncate">{m.email}</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate tabular-nums">
                    {fmtTokens(t.tokens)} tokens · {t.requests} {t.requests === 1 ? 'request' : 'requests'}
                    {view === 'all' && ` · ${m.all_time.days_active} ${m.all_time.days_active === 1 ? 'day' : 'days'}`}
                    {budgetShare !== null && ` · ${budgetShare}% of this week's budget`}
                    {view === 'all' && m.models.length > 0 && ` — ${modelMix(m.models)}`}
                  </p>
                </div>
                <Badge variant="outline" className="shrink-0 tabular-nums">
                  {fmtUsd(t.usd)}
                </Badge>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// --- Door: account requests ---

function RequestsTab({ active }: { active: boolean }) {
  const [requests, setRequests] = useState<AccountRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRequests(await adminListRequests());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load requests');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  async function decide(id: string, action: 'approve' | 'decline') {
    setBusyId(id);
    setError(null);
    try {
      await adminDecideRequest(id, action);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That decision did not save');
    } finally {
      setBusyId(null);
    }
  }

  const pending = requests.filter(r => r.status === 'pending');
  const decided = requests.filter(r => r.status !== 'pending').slice(0, 10);

  return (
    <div className="space-y-4">
      {error && <p className="text-xs text-destructive">{error}</p>}

      {loading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="size-3.5 animate-spin" /> Loading…
        </p>
      ) : pending.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No pending requests — the door is quiet.
        </p>
      ) : (
        <div className="space-y-3">
          {pending.map(r => (
            <div key={r.id} className="rounded-lg border p-3 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium truncate">{r.name || r.email}</span>
                {r.name && (
                  <span className="text-xs text-muted-foreground truncate">{r.email}</span>
                )}
                {r.studio_label && (
                  <Badge variant="outline" className="text-[10px] shrink-0">
                    via {r.studio_label}
                  </Badge>
                )}
                {/* An existing builder already vouched for this person by
                    inviting them to something they own — the most useful
                    single fact on this screen, so it gets the loud badge */}
                {r.invited_by_email && (
                  <Badge className="text-[10px] shrink-0">invited</Badge>
                )}
                <span className="ml-auto text-xs text-muted-foreground/70 shrink-0">
                  {new Date(r.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </span>
              </div>
              {r.invited_by_email && (
                <p className="text-xs text-muted-foreground">
                  Invited by <strong className="font-medium">{r.invited_by_email}</strong>
                  {r.invited_project_name && <> to collaborate on “{r.invited_project_name}”</>}
                </p>
              )}
              {r.neighborhood && (
                <p className="text-xs text-muted-foreground">From {r.neighborhood}</p>
              )}
              {r.reason && (
                <p className="text-xs text-muted-foreground whitespace-pre-wrap">{r.reason}</p>
              )}
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={busyId !== null}
                  onClick={() => decide(r.id, 'approve')}
                >
                  {busyId === r.id ? (
                    <Loader2 className="size-3 mr-1 animate-spin" />
                  ) : (
                    <Check className="size-3 mr-1" />
                  )}
                  Approve — sends welcome email
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={busyId !== null}
                  onClick={() => decide(r.id, 'decline')}
                >
                  <X className="size-3 mr-1" />
                  Decline
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {decided.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Recent decisions</p>
          {decided.map(r => (
            <div key={r.id} className="flex items-center gap-2 text-xs">
              <Badge
                variant="outline"
                className={r.status === 'approved' ? 'text-green-600 border-green-600/40' : 'text-muted-foreground'}
              >
                {r.status}
              </Badge>
              <span className="truncate">{r.name || r.email}</span>
              {/* Referred joins settle themselves — this badge is how the
                  steward keeps an eye on the self-serve door */}
              {r.referral_code && (
                <Badge variant="outline" className="text-[10px] shrink-0">
                  code {r.referral_code}
                </Badge>
              )}
              {r.event_code && (
                <Badge variant="outline" className="text-[10px] shrink-0">
                  event {r.event_code}
                </Badge>
              )}
              {r.decided_at && (
                <span className="ml-auto text-muted-foreground/60 shrink-0">
                  {new Date(r.decided_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Commons: the contribution review queue ---

function CommonsTab() {
  const [contributions, setContributions] = useState<CommonsContribution[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setContributions(await adminListContributions());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the review queue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function review(id: string, decision: 'approve' | 'reject') {
    setBusyId(id);
    setError(null);
    try {
      await adminReviewContribution(id, decision, notes.trim() || undefined);
      setNotes('');
      setOpenId(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That review did not save');
    } finally {
      setBusyId(null);
    }
  }

  const pending = contributions.filter(
    c => c.status === 'pending' || c.status === 'changes_requested',
  );
  const decided = contributions.filter(
    c => c.status === 'approved' || c.status === 'rejected',
  );

  return (
    <div className="space-y-4">
      {error && <p className="text-xs text-destructive">{error}</p>}

      {loading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="size-3.5 animate-spin" /> Loading the queue…
        </p>
      ) : pending.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing waiting for review — the commons is tended.
        </p>
      ) : (
        <div className="space-y-3">
          {pending.map(c => {
            const isOpen = openId === c.id;
            const from = c.proposed_attribution?.name;
            return (
              <div key={c.id} className="rounded-lg border p-3 space-y-1.5">
                <button
                  className="w-full flex items-center gap-2 text-left"
                  onClick={() => { setOpenId(isOpen ? null : c.id); setNotes(''); }}
                >
                  {isOpen ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
                  <span className="text-sm font-medium truncate">{c.proposed_title}</span>
                  <Badge variant="outline" className="text-[10px] shrink-0">{c.proposed_kind}</Badge>
                  <span className="ml-auto text-xs text-muted-foreground/70 shrink-0">
                    {new Date(c.submitted_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  </span>
                </button>
                <p className="text-xs text-muted-foreground">
                  {from ? `From ${from} — ` : ''}via {c.source_studio_slug}
                </p>
                {c.proposed_summary && (
                  <p className="text-xs text-muted-foreground line-clamp-3">{c.proposed_summary}</p>
                )}
                {isOpen && (
                  <div className="space-y-2 pt-1">
                    {c.proposed_body && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap max-h-48 overflow-y-auto rounded bg-muted/50 p-2">
                        {c.proposed_body}
                      </p>
                    )}
                    {(c.proposed_tags?.length ?? 0) > 0 && (
                      <p className="text-xs text-muted-foreground">Tags: {c.proposed_tags!.join(', ')}</p>
                    )}
                    <textarea
                      value={notes}
                      onChange={e => setNotes(e.target.value)}
                      placeholder="Steward notes (optional — saved with the decision)"
                      rows={2}
                      className="w-full resize-none rounded-md border bg-background px-2.5 py-1.5 text-base sm:text-xs placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="h-7 text-xs"
                        disabled={busyId !== null}
                        onClick={() => review(c.id, 'approve')}
                      >
                        {busyId === c.id ? (
                          <Loader2 className="size-3 mr-1 animate-spin" />
                        ) : (
                          <Check className="size-3 mr-1" />
                        )}
                        Approve — publishes to the commons
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={busyId !== null}
                        onClick={() => review(c.id, 'reject')}
                      >
                        <X className="size-3 mr-1" />
                        Reject
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {decided.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Recent decisions</p>
          {decided.map(c => (
            <div key={c.id} className="flex items-center gap-2 text-xs">
              <Badge
                variant="outline"
                className={c.status === 'approved' ? 'text-green-600 border-green-600/40' : 'text-muted-foreground'}
              >
                {c.status}
              </Badge>
              <span className="truncate">{c.proposed_title}</span>
              {c.reviewed_at && (
                <span className="ml-auto text-muted-foreground/60 shrink-0">
                  {new Date(c.reviewed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Gallery: studio ↔ tool curation ---

function GalleryTab() {
  const tools = useKnowledgeStore(s => s.tools);
  const toolsLoaded = useKnowledgeStore(s => s.loaded);
  const loadAll = useKnowledgeStore(s => s.loadAll);
  const [studios, setStudios] = useState<StudioContext[]>([]);
  const [links, setLinks] = useState<GalleryLink[]>([]);
  const [studioSlug, setStudioSlug] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadAll();
    Promise.all([listAllStudios(), fetchGalleryLinks()])
      .then(([allStudios, allLinks]) => {
        setStudios(allStudios);
        setLinks(allLinks);
        setStudioSlug(slug => slug || allStudios[0]?.slug || '');
      })
      .catch(() => setError('Could not load studios'))
      .finally(() => setLoading(false));
  }, [loadAll]);

  const linked = useMemo(
    () => new Set(links.filter(l => l.studio_slug === studioSlug).map(l => l.tool_id)),
    [links, studioSlug],
  );

  async function toggle(toolId: string, toolName: string) {
    if (!studioSlug) return;
    setBusyId(toolId);
    setError(null);
    try {
      if (linked.has(toolId)) {
        await adminRemoveGalleryLink(studioSlug, toolId);
        setLinks(ls => ls.filter(l => !(l.studio_slug === studioSlug && l.tool_id === toolId)));
      } else {
        await adminAddGalleryLink(studioSlug, toolId, toolName);
        setLinks(ls => [...ls, { studio_slug: studioSlug, tool_id: toolId }]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyId(null);
    }
  }

  if (loading || !toolsLoaded) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Mark which gallery tools belong to each studio — members see their
        studios' tools highlighted (and sorted first) in the Commons Gallery.
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}

      <div className="flex flex-wrap gap-1">
        {studios.map(s => (
          <button
            key={s.slug}
            onClick={() => setStudioSlug(s.slug)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors ${
              studioSlug === s.slug
                ? 'bg-foreground text-background border-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <span
              className="size-1.5 rounded-full shrink-0"
              style={{ background: s.color ?? 'hsl(var(--muted-foreground))' }}
            />
            {s.label}
          </button>
        ))}
      </div>

      <div className="space-y-1 max-h-72 overflow-y-auto pr-1">
        {tools.map(t => {
          const isLinked = linked.has(t.id);
          return (
            <button
              key={t.id}
              disabled={busyId !== null}
              onClick={() => toggle(t.id, t.name)}
              className={`w-full flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs text-left transition-colors ${
                isLinked ? 'border-foreground/40 bg-muted/60' : 'hover:bg-muted/40'
              }`}
            >
              <span
                className={`size-3.5 rounded border flex items-center justify-center shrink-0 ${
                  isLinked ? 'bg-foreground text-background border-foreground' : ''
                }`}
              >
                {busyId === t.id ? (
                  <Loader2 className="size-2.5 animate-spin" />
                ) : isLinked ? (
                  <Check className="size-2.5" />
                ) : null}
              </span>
              <span className="truncate font-medium">{t.name}</span>
              <span className="ml-auto text-muted-foreground/60 shrink-0">{t.tool_category}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// --- Events: room keys + who's opening the door ---

function EventsTab() {
  const [codes, setCodes] = useState<EventCode[]>([]);
  const [stats, setStats] = useState<ReferralStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  // Which code's date is being edited inline, and the draft value
  const [dateEdit, setDateEdit] = useState<{ code: string; value: string } | null>(null);
  // Which code's place is being edited inline — where the event is, so its
  // wall reads as Nearby there in the gallery
  const [placeEdit, setPlaceEdit] = useState<{ code: string; value: string } | null>(null);
  const [grow, setGrow] = useState<{ code: string; label: string; slug: string; access: 'open' | 'gated' } | null>(null);
  const [grown, setGrown] = useState<string | null>(null);
  // Which code is getting a new Event Admin, and the address being typed
  const [adminEdit, setAdminEdit] = useState<{ code: string; value: string } | null>(null);
  // The studio the event lives in ('' = none): joiners become members on
  // the spot, gated studio or not — the code is the stewards' invitation
  const [studioSlug, setStudioSlug] = useState('');
  const [studios, setStudios] = useState<StudioContext[]>([]);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [codeList, statList, studioList] = await Promise.all([
        adminListEventCodes(),
        adminReferralStats(),
        listAllStudios(),
      ]);
      setCodes(codeList);
      setStats(statList);
      setStudios(studioList.filter(st => st.slug !== DEFAULT_STUDIO_SLUG));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load event codes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function create() {
    if (!name.trim()) return;
    setBusyKey('create');
    setError(null);
    try {
      const studio = studios.find(st => st.slug === studioSlug);
      const created = await adminCreateEventCode({
        name: name.trim(),
        code: customCode.trim() || undefined,
        eventDate: eventDate || undefined,
        ...(studio ? { studioSlug: studio.slug, studioLabel: studio.label } : {}),
      });
      setCodes(list => [created, ...list]);
      setName('');
      setCustomCode('');
      setEventDate('');
      setStudioSlug('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the code');
    } finally {
      setBusyKey(null);
    }
  }

  async function setActive(code: EventCode, active: boolean) {
    setBusyKey(`active-${code.code}`);
    setError(null);
    try {
      await adminSetEventCodeActive(code.code, active);
      setCodes(list => list.map(c => (c.code === code.code ? { ...c, active } : c)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function setArchived(code: EventCode, archived: boolean) {
    setBusyKey(`archive-${code.code}`);
    setError(null);
    try {
      await adminSetEventCodeArchived(code.code, archived);
      setCodes(list =>
        list.map(c =>
          c.code === code.code
            ? { ...c, archived_at: archived ? new Date().toISOString() : null, active: archived ? false : c.active }
            : c,
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveDate(code: EventCode, value: string) {
    setBusyKey(`date-${code.code}`);
    setError(null);
    try {
      await adminSetEventCodeDate(code.code, value || null);
      // Mirror the server's rule so the row reads right without a refetch
      const expiresAt = value ? new Date(Date.parse(`${value}T00:00:00Z`) + 61 * 86400_000).toISOString() : null;
      setCodes(list =>
        list.map(c => (c.code === code.code ? { ...c, event_date: value || null, expires_at: expiresAt } : c)),
      );
      setDateEdit(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function growIntoStudio() {
    if (!grow) return;
    setBusyKey(`grow-${grow.code}`);
    setError(null);
    try {
      const made = await adminPromoteEventToStudio(grow);
      const waiting = made.admins_without_account;
      setGrown(
        `${made.studio_label} is a studio now: ${made.admins} admin${made.admins === 1 ? '' : 's'}, ` +
          `${made.members} member${made.members === 1 ? '' : 's'}, ${made.shelf_items} shelf item${made.shelf_items === 1 ? '' : 's'}.` +
          (waiting.length
            ? ` ${waiting.join(', ')} ${waiting.length === 1 ? 'has' : 'have'} no Builder account yet; add them under Studio access once they sign in.`
            : ''),
      );
      setGrow(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the studio');
    } finally {
      setBusyKey(null);
    }
  }

  async function savePlace(code: EventCode, value: string) {
    setBusyKey(`place-${code.code}`);
    setError(null);
    try {
      const place = value.trim();
      const parts = place.split(',').filter(p => p.trim()).length;
      const location = place
        ? await locationFromPlace(place, parts >= 3 ? 'neighborhood' : parts === 2 ? 'city' : 'region')
        : null;
      if (place && !location) {
        setError(`Couldn't find "${place}" on the map. Try a neighborhood, town and state.`);
        return;
      }
      await adminSetEventCodeLocation(code.code, location);
      setCodes(list => list.map(c => (c.code === code.code ? { ...c, location } : c)));
      setPlaceEdit(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function setAdmin(code: EventCode, email: string, remove: boolean) {
    const addr = email.trim().toLowerCase();
    if (!addr) return;
    setBusyKey(`admin-${code.code}`);
    setError(null);
    try {
      await adminSetEventAdmin(code.code, addr, remove);
      setCodes(list =>
        list.map(c =>
          c.code === code.code
            ? { ...c, admins: remove ? c.admins.filter(a => a !== addr) : [...c.admins.filter(a => a !== addr), addr] }
            : c,
        ),
      );
      setAdminEdit(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function copyLink(code: EventCode) {
    try {
      await navigator.clipboard.writeText(eventInviteLink(code));
      setCopiedCode(code.code);
      setTimeout(() => setCopiedCode(current => (current === code.code ? null : current)), 2000);
    } catch {
      setError('Could not copy — the link is ' + eventInviteLink(code));
    }
  }

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading event codes…
      </p>
    );
  }

  const working = codes.filter(c => !c.archived_at);
  const archived = codes.filter(c => c.archived_at);
  const fmtDay = (iso: string) =>
    new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const expired = (c: EventCode) =>
    c.expires_at !== null && Date.parse(c.expires_at) < Date.now();

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          An event code is a room key: everyone who joins with it gets in on the
          spot — no waiting on you — and their profile carries the event, so the
          Builder knows who was in the room together. Share the link, or put the
          code on a slide. Give the code a studio and the room lands inside it:
          every joiner is a member from their first sign-in, no Studio Admin
          approval needed, gated or not. The date is context for the room; a
          dated code stays open for 60 days past it, and an undated one until
          you turn it off. Archive a code once its event is done. Name an Event
          Admin by email and they get the Event admin page for that event: the
          room key and presentation links, who's joined, add or remove people,
          take decks down, and the key's on/off switch — no steward needed on
          the day.
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}

        <div className="rounded-lg border p-3 space-y-2">
          <p className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
            <Ticket className="size-3" /> New event code
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Event name — e.g. Oakland Community Build Day"
              className="h-7 text-xs flex-1 min-w-40"
              maxLength={80}
            />
            <Input
              value={customCode}
              onChange={e => setCustomCode(e.target.value.toUpperCase())}
              placeholder="Code (blank = generated)"
              className="h-7 text-xs w-44 font-mono"
              maxLength={12}
            />
            <Input
              type="date"
              value={eventDate}
              onChange={e => setEventDate(e.target.value)}
              title="The day of the event (optional) — the code stays open 60 days past it"
              className="h-7 text-xs w-36"
            />
            <select
              value={studioSlug}
              onChange={e => setStudioSlug(e.target.value)}
              title="The studio the event lives in — joiners become members on the spot (optional)"
              className="h-7 rounded-md border bg-background px-2 text-xs w-48"
            >
              <option value="">No studio</option>
              {studios.map(st => (
                <option key={st.slug} value={st.slug}>{st.label}</option>
              ))}
            </select>
            <Button
              size="sm"
              className="h-7 text-xs shrink-0"
              disabled={busyKey !== null || !name.trim()}
              onClick={create}
            >
              {busyKey === 'create' ? (
                <Loader2 className="size-3 mr-1 animate-spin" />
              ) : (
                <Ticket className="size-3 mr-1" />
              )}
              Create
            </Button>
          </div>
        </div>

        {grown && (
          <p className="text-xs text-foreground rounded-md border px-3 py-2" role="status">
            {grown}
          </p>
        )}
        {working.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {codes.length === 0 ? 'No event codes yet.' : 'Every event code is archived.'}
          </p>
        ) : (
          <div className="space-y-1.5">
            {working.map(c => (
              <div key={c.code} className="rounded-lg border px-3 py-2 flex items-center gap-2.5 flex-wrap">
                <span className="font-mono text-sm font-semibold tracking-wide">{c.code}</span>
                <span className="text-sm truncate">{c.name}</span>
                {c.studio_slug && (
                  <Badge
                    variant="outline"
                    className="text-[10px] shrink-0"
                    title="Joiners become members of this studio on the spot"
                  >
                    {c.studio_label ?? c.studio_slug}
                  </Badge>
                )}
                <Badge variant="outline" className="shrink-0 tabular-nums">
                  {c.joined} joined
                </Badge>
                {!c.active ? (
                  <Badge variant="outline" className="text-[10px] text-muted-foreground shrink-0">off</Badge>
                ) : expired(c) ? (
                  <Badge variant="outline" className="text-[10px] text-muted-foreground shrink-0">expired</Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] text-green-600 border-green-600/40 shrink-0">live</Badge>
                )}
                {dateEdit?.code === c.code ? (
                  <span className="inline-flex items-center gap-1 shrink-0">
                    <Input
                      type="date"
                      value={dateEdit.value}
                      onChange={e => setDateEdit({ code: c.code, value: e.target.value })}
                      className="h-6 text-xs w-32"
                      autoFocus
                    />
                    <button
                      onClick={() => void saveDate(c, dateEdit.value)}
                      disabled={busyKey !== null}
                      className="text-xs text-primary hover:underline"
                    >
                      {busyKey === `date-${c.code}` ? <Loader2 className="size-3 animate-spin" /> : 'save'}
                    </button>
                    <button onClick={() => setDateEdit(null)} className="text-xs text-muted-foreground hover:text-foreground">
                      cancel
                    </button>
                  </span>
                ) : (
                  <button
                    onClick={() => setDateEdit({ code: c.code, value: c.event_date ?? '' })}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground/70 hover:text-foreground shrink-0"
                    title={c.event_date ? 'Change the event day (clear it for no expiry)' : 'Set the event day — the code stays open 60 days past it'}
                  >
                    <CalendarDays className="size-3" />
                    {c.event_date
                      ? <>{fmtDay(c.event_date)}{c.expires_at ? ` · open until ${fmtDay(c.expires_at)}` : ''}</>
                      : 'no date'}
                  </button>
                )}
                {placeEdit?.code === c.code ? (
                  <span className="inline-flex items-center gap-1 shrink-0">
                    <Input
                      value={placeEdit.value}
                      onChange={e => setPlaceEdit({ code: c.code, value: e.target.value })}
                      onKeyDown={e => { if (e.key === 'Enter') void savePlace(c, placeEdit.value); }}
                      placeholder="Neighborhood, town, state"
                      className="h-6 w-52 text-xs"
                      autoFocus
                    />
                    <button
                      onClick={() => void savePlace(c, placeEdit.value)}
                      disabled={busyKey === `place-${c.code}`}
                      className="text-xs text-primary hover:underline"
                    >
                      {busyKey === `place-${c.code}` ? <Loader2 className="size-3 animate-spin" /> : 'save'}
                    </button>
                    <button onClick={() => setPlaceEdit(null)} className="text-xs text-muted-foreground hover:text-foreground">
                      cancel
                    </button>
                  </span>
                ) : (
                  <button
                    onClick={() => setPlaceEdit({ code: c.code, value: c.location?.label ?? '' })}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground/70 hover:text-foreground shrink-0"
                    title={c.location ? 'Change where the event is (clear it for no place)' : 'Place the event — its wall shows up in the gallery\'s Nearby filter there'}
                  >
                    <MapPin className="size-3" />
                    {c.location ? c.location.label : 'no place'}
                  </button>
                )}
                <div className="ml-auto flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => copyLink(c)}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    title={eventInviteLink(c)}
                  >
                    {copiedCode === c.code ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copiedCode === c.code ? 'Copied' : 'Copy link'}
                  </button>
                  {/* The room key: a full-page QR + code for the projector,
                      the door, or a stack on the welcome table */}
                  <button
                    onClick={() => {
                      if (!openRoomKey({ name: c.name, code: c.code, link: eventInviteLink(c) })) {
                        setError('The room key opens in a new tab — allow pop-ups for this site');
                      }
                    }}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    title="Open a printable page: big QR code + the code itself"
                  >
                    <Printer className="size-3" />
                    Room key
                  </button>
                  {/* The running order for demo time: every deck pinned to
                      this event, oldest first, with a Present mode */}
                  <a
                    href={eventShowLink(c.code)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    title="Every Share Live deck pinned to this event, in the order they were shared"
                  >
                    <Presentation className="size-3" />
                    Presentation
                  </a>
                  <button
                    onClick={() => setActive(c, !c.active)}
                    disabled={busyKey !== null}
                    className="text-xs text-muted-foreground hover:text-foreground underline decoration-dotted"
                  >
                    {busyKey === `active-${c.code}` ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : c.active ? (
                      'turn off'
                    ) : (
                      'turn on'
                    )}
                  </button>
                  {!c.studio_slug && (
                    <button
                      onClick={() =>
                        setGrow({ code: c.code, label: c.name, slug: studioSlugFrom(c.name), access: 'open' })
                      }
                      disabled={busyKey !== null}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                      title="Grow this build day into a studio: its admins, joiners, and shelf come along; the wall and the code stay"
                    >
                      <Sprout className="size-3" />
                      make a studio
                    </button>
                  )}
                  <button
                    onClick={() => void setArchived(c, true)}
                    disabled={busyKey !== null}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    title="Take this event off the working list — the code turns off; its shelf and joiners stay"
                  >
                    {busyKey === `archive-${c.code}` ? <Loader2 className="size-3 animate-spin" /> : <Archive className="size-3" />}
                    archive
                  </button>
                </div>
                {grow?.code === c.code && (
                  <div className="basis-full rounded-md border border-dashed px-3 py-2 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      The event's admins become Studio Admins, everyone who joined becomes a member, and the
                      shelf is copied in. The wall and the code stay as they are. A studio can't be turned
                      back into a build day from here.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={grow.label}
                        onChange={e => setGrow({ ...grow, label: e.target.value })}
                        placeholder="Studio name"
                        aria-label="Studio name"
                        className="h-7 w-56 text-xs"
                      />
                      <Input
                        value={grow.slug}
                        onChange={e => setGrow({ ...grow, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
                        placeholder="studio-address"
                        aria-label="Studio address"
                        className="h-7 w-44 text-xs font-mono"
                      />
                      <select
                        value={grow.access}
                        onChange={e => setGrow({ ...grow, access: e.target.value === 'gated' ? 'gated' : 'open' })}
                        aria-label="Studio door"
                        className="h-7 rounded-md border bg-background px-2 text-xs"
                      >
                        <option value="open">Open door</option>
                        <option value="gated">Gated (admins approve)</option>
                      </select>
                      <Button
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => void growIntoStudio()}
                        disabled={busyKey !== null || !grow.label.trim() || grow.slug.length < 2}
                      >
                        {busyKey === `grow-${c.code}` ? <Loader2 className="size-3 mr-1 animate-spin" /> : <Sprout className="size-3 mr-1" />}
                        Make the studio
                      </Button>
                      <button onClick={() => setGrow(null)} className="text-xs text-muted-foreground hover:text-foreground">
                        cancel
                      </button>
                    </div>
                  </div>
                )}
                {/* Event Admins: the hosts who run the room from the Event
                    admin page. Named by email so a steward can set them up
                    before they have an account. */}
                <div className="basis-full flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground pl-0.5">
                  <span className="uppercase tracking-wide text-[10px]">Admins</span>
                  {c.admins.length === 0 && adminEdit?.code !== c.code && <span>none</span>}
                  {c.admins.map(a => (
                    <span key={a} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
                      {a}
                      <button
                        onClick={() => void setAdmin(c, a, true)}
                        disabled={busyKey !== null}
                        className="hover:text-destructive"
                        title="Remove this Event Admin"
                        aria-label={`Remove ${a}`}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  {adminEdit?.code === c.code ? (
                    <form
                      onSubmit={e => { e.preventDefault(); void setAdmin(c, adminEdit.value, false); }}
                      className="inline-flex items-center gap-1"
                    >
                      <Input
                        type="email"
                        value={adminEdit.value}
                        onChange={e => setAdminEdit({ code: c.code, value: e.target.value })}
                        placeholder="email"
                        className="h-6 text-xs w-52"
                        autoFocus
                      />
                      <button type="submit" disabled={busyKey !== null || !adminEdit.value.trim()} className="text-primary hover:underline">
                        {busyKey === `admin-${c.code}` ? <Loader2 className="size-3 animate-spin" /> : 'add'}
                      </button>
                      <button type="button" onClick={() => setAdminEdit(null)} className="hover:text-foreground">cancel</button>
                    </form>
                  ) : (
                    <button
                      onClick={() => setAdminEdit({ code: c.code, value: '' })}
                      className="inline-flex items-center gap-1 hover:text-foreground"
                    >
                      <UserPlus className="size-3" /> add admin
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {archived.length > 0 && (
          <div className="space-y-1.5">
            <button
              onClick={() => setShowArchived(v => !v)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {showArchived ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              Archived ({archived.length})
            </button>
            {showArchived && archived.map(c => (
              <div key={c.code} className="rounded-lg border border-dashed px-3 py-2 flex items-center gap-2.5 flex-wrap text-muted-foreground">
                <span className="font-mono text-sm font-semibold tracking-wide">{c.code}</span>
                <span className="text-sm truncate">{c.name}</span>
                {c.event_date && <span className="text-xs">{fmtDay(c.event_date)}</span>}
                <Badge variant="outline" className="shrink-0 tabular-nums">{c.joined} joined</Badge>
                <div className="ml-auto flex items-center gap-3 shrink-0">
                  <a
                    href={eventShowLink(c.code)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs hover:text-foreground"
                  >
                    <Presentation className="size-3" /> Presentation
                  </a>
                  <button
                    onClick={() => void setArchived(c, false)}
                    disabled={busyKey !== null}
                    className="inline-flex items-center gap-1 text-xs hover:text-foreground"
                    title="Back to the working list (still off until you turn it on)"
                  >
                    {busyKey === `archive-${c.code}` ? <Loader2 className="size-3 animate-spin" /> : <ArchiveRestore className="size-3" />}
                    restore
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Builders opening the door
        </p>
        <p className="text-xs text-muted-foreground">
          Everyone a builder has brought in — through their personal invite code
          or by inviting a collaborator to a project.
        </p>
        {stats.length === 0 ? (
          <p className="text-sm text-muted-foreground">No referred joins yet.</p>
        ) : (
          stats.map(s => (
            <div key={s.code} className="flex items-center gap-2 text-xs rounded-lg border px-3 py-2">
              <span className="text-sm font-medium truncate">{s.name || s.email}</span>
              {s.name && <span className="text-muted-foreground truncate">{s.email}</span>}
              <Badge variant="outline" className="text-[10px] shrink-0 font-mono">{s.code}</Badge>
              <Badge variant="outline" className="ml-auto shrink-0 tabular-nums">
                {s.joined} joined
              </Badge>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// --- Studio access: gated studios + Studio Admin grants ---

function StudioAccessTab() {
  const [studios, setStudios] = useState<StudioContext[]>([]);
  const [accessMap, setAccessMap] = useState<Map<string, StudioAccess>>(new Map());
  const [admins, setAdmins] = useState<Map<string, StudioMemberRow[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      // The default Relational Tech studio isn't a door anyone stands at —
      // its frame and principles are standard for every builder out of the
      // box, so there's nothing to gate and no admins to grant. Only real
      // studios (a distinct community with its own shelf) are managed here.
      const [fetched, access] = await Promise.all([listAllStudios(), fetchStudioAccessMap()]);
      const allStudios = fetched.filter(s => s.slug !== DEFAULT_STUDIO_SLUG);
      setStudios(allStudios);
      setAccessMap(access);
      const adminLists = await Promise.all(
        allStudios.map(async s => {
          const members = await listStudioMembers(s.slug);
          return [s.slug, members.filter(m => m.role === 'admin' && m.status === 'approved')] as const;
        }),
      );
      setAdmins(new Map(adminLists));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load studio access');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function toggleAccess(studio: StudioContext) {
    const current = accessMap.get(studio.slug) ?? 'open';
    const next: StudioAccess = current === 'gated' ? 'open' : 'gated';
    setBusyKey(`access-${studio.slug}`);
    setError(null);
    try {
      await stewardSetStudioAccess(studio.slug, next);
      setAccessMap(m => new Map(m).set(studio.slug, next));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  async function setAdmin(studio: StudioContext, email: string, grant: boolean) {
    if (!email.trim()) return;
    setBusyKey(`admin-${studio.slug}`);
    setError(null);
    try {
      await stewardSetStudioAdmin(studio.slug, studio.label, email.trim(), grant);
      setEmails(e => ({ ...e, [studio.slug]: '' }));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That change did not save');
    } finally {
      setBusyKey(null);
    }
  }

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading studios…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        A gated studio approves its members: joining files a request that its
        Studio Admins decide. Admins also tend the studio's private library —
        what approved members see in the gallery and in the AI's context.
        Granting admin is yours alone.
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}

      {studios.map(studio => {
        const gated = (accessMap.get(studio.slug) ?? 'open') === 'gated';
        const studioAdmins = admins.get(studio.slug) ?? [];
        return (
          <div key={studio.slug} className="rounded-lg border p-3 space-y-2.5">
            <div className="flex items-center gap-2">
              <span
                className="size-2 rounded-full shrink-0"
                style={{ background: studio.color ?? 'hsl(var(--muted-foreground))' }}
              />
              <span className="text-sm font-medium">{studio.label}</span>
              <Badge variant="outline" className="text-[10px]">
                {gated ? 'gated' : 'open'}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs ml-auto"
                disabled={busyKey !== null}
                onClick={() => toggleAccess(studio)}
              >
                {busyKey === `access-${studio.slug}` ? (
                  <Loader2 className="size-3 mr-1 animate-spin" />
                ) : gated ? (
                  <LockOpen className="size-3 mr-1" />
                ) : (
                  <Lock className="size-3 mr-1" />
                )}
                {gated ? 'Open it up' : 'Gate it'}
              </Button>
            </div>

            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                <KeyRound className="size-3" /> Studio admins
              </p>
              {studioAdmins.length === 0 ? (
                <p className="text-xs text-muted-foreground">None yet.</p>
              ) : (
                studioAdmins.map(a => (
                  <div key={a.user_id} className="flex items-center gap-2 text-xs">
                    <span className="truncate">{a.display_name || 'A builder'}</span>
                    <button
                      className="text-muted-foreground hover:text-foreground underline decoration-dotted ml-auto"
                      disabled={busyKey !== null}
                      onClick={() => {
                        const email = window.prompt(
                          `Revoke ${a.display_name || 'this admin'}'s role — confirm their account email:`,
                        );
                        if (email) void setAdmin(studio, email, false);
                      }}
                    >
                      revoke
                    </button>
                  </div>
                ))
              )}
              <div className="flex gap-1.5">
                <Input
                  value={emails[studio.slug] ?? ''}
                  onChange={e => setEmails(v => ({ ...v, [studio.slug]: e.target.value }))}
                  onKeyDown={e =>
                    e.key === 'Enter' && setAdmin(studio, emails[studio.slug] ?? '', true)
                  }
                  placeholder="builder@example.org"
                  className="h-7 text-xs flex-1"
                />
                <Button
                  size="sm"
                  className="h-7 text-xs shrink-0"
                  disabled={busyKey !== null || !(emails[studio.slug] ?? '').trim()}
                  onClick={() => setAdmin(studio, emails[studio.slug] ?? '', true)}
                >
                  {busyKey === `admin-${studio.slug}` ? (
                    <Loader2 className="size-3 mr-1 animate-spin" />
                  ) : (
                    <KeyRound className="size-3 mr-1" />
                  )}
                  Grant admin
                </Button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
