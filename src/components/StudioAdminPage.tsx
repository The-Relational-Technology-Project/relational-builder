import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { RoomMcpAddress } from '@/components/RoomMcpAddress';
import { locationFromPlace, type GeoLocation, type GeoPrecision } from '@/knowledge/geo';
import { useStudioStore, adminMemberships } from '@/store/studio-store';
import {
  listStudioMembers,
  approveStudioMember,
  removeStudioMember,
  listStudioInvites,
  inviteStudioMember,
  withdrawStudioInvite,
  listStudioCohort,
  type StudioMemberRow,
  type StudioInviteRow,
  type StudioCohortRow,
} from '@/cloud/studios';
import {
  createStudioItem,
  updateStudioItem,
  deleteStudioItem,
  approveStudioItem,
  setStudioItemVisibility,
  shareStudioItemToCommons,
  STUDIO_ITEM_KINDS,
  type StudioLibraryItem,
  type StudioItemKind,
} from '@/cloud/studio-library';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select';
import { StudioPrinciplesPanel } from '@/components/StudioPrinciplesPanel';
import {
  Check, X, Loader2, Plus, Pencil, Trash2, Share2, Lock, KeyRound, Users, BookOpen, Mail, Table2, ExternalLink,
} from 'lucide-react';

/**
 * The Studio Admin console — the door and the shelf of a gated studio, run
 * by its own admins (a role the steward grants). Two jobs:
 *  - Members: approve or decline builders asking to join, add people by
 *    email (they're in as soon as they're signed in), and tend the roster
 *  - Library: the studio's private principles, examples, and materials —
 *    what approved members see in the gallery and what the AI draws on
 *    while they build. Items stay studio-private until shared, explicitly.
 * RLS is the real boundary for everything here; this page is just its hands.
 */
export function StudioAdminPage() {
  const memberships = useStudioStore(s => s.memberships);
  const myAdminStudios = useMemo(() => adminMemberships(memberships), [memberships]);
  // Derived selection: the first admin studio until one is picked
  const [picked, setPicked] = useState<string>('');
  const slug = picked || myAdminStudios[0]?.studio_slug || '';
  const current = myAdminStudios.find(m => m.studio_slug === slug);

  if (myAdminStudios.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto h-full">
        <div className="max-w-3xl mx-auto px-4 md:px-8 py-12">
          <p className="text-sm text-muted-foreground">
            You're not a Studio Admin yet — the steward grants that role.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto h-full">
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 md:py-12 space-y-6">
        <div className="flex flex-wrap items-center gap-3">
          <KeyRound className="size-6 text-primary shrink-0" />
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Studio Admin</h1>
          {myAdminStudios.length > 1 && (
            <Select value={slug} onValueChange={v => { if (v) setPicked(v); }}>
              <SelectTrigger className="h-8 w-auto gap-1.5 text-xs px-2.5 ml-auto">
                {current?.studio_label ?? slug}
              </SelectTrigger>
              <SelectContent>
                {myAdminStudios.map(m => (
                  <SelectItem key={m.studio_slug} value={m.studio_slug}>
                    {m.studio_label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {myAdminStudios.length === 1 && (
            <Badge variant="outline" className="ml-auto">{current?.studio_label}</Badge>
          )}
        </div>

        {current && (
          <RoomMcpAddress roomKey={current.studio_slug}>
            Hand this address to builders who work in their own tools. It carries{' '}
            {current.studio_label}'s principles and whatever you have shared beyond your members,
            and what they offer lands in your "Offered by members" list for you to decide on. The
            private shelf stays with members. To open that too, hand out a build day's address
            instead: it is on that event's admin page, and it works while its key is on.
          </RoomMcpAddress>
        )}

        {current && (
          <Tabs defaultValue="members">
            <TabsList>
              <TabsTrigger value="members" className="text-xs px-3 sm:px-4 gap-1.5">
                <Users className="size-3.5" /> Members
              </TabsTrigger>
              <TabsTrigger value="library" className="text-xs px-3 sm:px-4 gap-1.5">
                <BookOpen className="size-3.5" /> Library
              </TabsTrigger>
              <TabsTrigger value="cohort" className="text-xs px-3 sm:px-4 gap-1.5">
                <Table2 className="size-3.5" /> Cohort
              </TabsTrigger>
            </TabsList>
            <TabsContent value="members" className="pt-4">
              <MembersTab slug={current.studio_slug} label={current.studio_label} />
            </TabsContent>
            <TabsContent value="library" className="pt-4">
              <LibraryTab slug={current.studio_slug} label={current.studio_label} />
            </TabsContent>
            <TabsContent value="cohort" className="pt-4">
              <CohortTab slug={current.studio_slug} label={current.studio_label} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}

// --- Cohort: who built what, from which shelf item, and where it lives ---

const SITE_ORIGIN = (import.meta.env.VITE_SITE_URL as string | undefined)?.replace(/\/$/, '') || 'https://relationalbuilder.org';

function CohortTab({ slug, label }: { slug: string; label: string }) {
  const [rows, setRows] = useState<StudioCohortRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listStudioCohort(slug));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the cohort');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading the cohort…
      </p>
    );
  }
  if (error) return <p className="text-xs text-destructive">{error}</p>;

  const approved = rows.filter(r => r.status === 'approved');
  const people = new Set(approved.map(r => r.user_id)).size;
  const builds = approved.filter(r => r.project_id).length;
  const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Everyone building in {label}: {people} {people === 1 ? 'member' : 'members'}, {builds} {builds === 1 ? 'build' : 'builds'} inside
        the studio frame. One row per build; a member with nothing built yet still has a row.
      </p>
      {approved.length === 0 ? (
        <p className="text-sm text-muted-foreground">No approved members yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Member</th>
                <th className="px-3 py-2 font-medium">Place</th>
                <th className="px-3 py-2 font-medium">Built</th>
                <th className="px-3 py-2 font-medium">Grew from</th>
                <th className="px-3 py-2 font-medium">Published</th>
                <th className="px-3 py-2 font-medium">Pending offers</th>
              </tr>
            </thead>
            <tbody>
              {approved.map(r => (
                <tr key={`${r.user_id}-${r.project_id ?? 'none'}`} className="border-t align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium">{r.display_name ?? 'A builder'}</div>
                    <div className="text-muted-foreground">{r.email ?? ''}</div>
                    {r.role === 'admin' && <Badge variant="outline" className="text-[9px] mt-0.5">admin</Badge>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{r.place ?? '—'}</td>
                  <td className="px-3 py-2">
                    {r.project_name ? (
                      <>
                        <div>{r.project_name}</div>
                        <div className="text-muted-foreground">{date(r.project_updated_at)}</div>
                      </>
                    ) : (
                      <span className="text-muted-foreground">nothing yet</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{r.grew_from_title ?? (r.project_name ? 'a blank start' : '—')}</td>
                  <td className="px-3 py-2">
                    {r.published_slug ? (
                      <a
                        href={`${SITE_ORIGIN}/s/${r.published_slug}/`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline decoration-dotted hover:text-primary"
                      >
                        /s/{r.published_slug}/ <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">{r.project_name ? 'not yet' : '—'}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {r.pending_offers > 0 ? (
                      <Badge variant="outline" className="text-[9px] text-amber-600 border-amber-600/40">
                        {r.pending_offers} waiting
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">none</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// --- Members: the studio's door ---

function MembersTab({ slug, label }: { slug: string; label: string }) {
  const [members, setMembers] = useState<StudioMemberRow[]>([]);
  const [invites, setInvites] = useState<StudioInviteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteNote, setInviteNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, i] = await Promise.all([listStudioMembers(slug), listStudioInvites(slug)]);
      setMembers(m);
      setInvites(i);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load members');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function decide(userId: string, approve: boolean) {
    setBusyId(userId);
    setError(null);
    const ok = approve
      ? await approveStudioMember(slug, userId)
      : await removeStudioMember(slug, userId);
    if (!ok) setError('That decision did not save');
    await refresh();
    setBusyId(null);
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    const target = email.trim();
    if (!target) return;
    setInviting(true);
    setInviteNote(null);
    const err = await inviteStudioMember(slug, label, target);
    if (err) {
      setInviteNote(err);
    } else {
      setEmail('');
      await refresh();
      const seated = (await listStudioInvites(slug)).find(
        i => i.email === target.toLowerCase() && i.claimed_at,
      );
      setInviteNote(
        seated
          ? `${target.toLowerCase()} is in — they already had a Builder account.`
          : `${target.toLowerCase()} will be in the moment they sign in to the Builder.`,
      );
    }
    setInviting(false);
  }

  async function withdraw(id: string) {
    setBusyId(id);
    setError(null);
    const ok = await withdrawStudioInvite(id);
    if (!ok) setError('That invite did not go away');
    await refresh();
    setBusyId(null);
  }

  const pending = members.filter(m => m.status === 'pending');
  const approved = members.filter(m => m.status === 'approved');
  const waiting = invites.filter(i => !i.claimed_at);

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" /> Loading members…
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {error && <p className="text-xs text-destructive">{error}</p>}

      <div className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Add by email</p>
        <form onSubmit={invite} className="flex flex-wrap gap-2">
          <Input
            type="email"
            value={email}
            onChange={e => { setEmail(e.target.value); setInviteNote(null); }}
            placeholder="name@example.org"
            className="h-8 text-sm flex-1 min-w-[12rem]"
            disabled={inviting}
            aria-label="Email address to add"
          />
          <Button type="submit" size="sm" className="h-8 text-xs" disabled={inviting || !email.trim()}>
            {inviting ? <Loader2 className="size-3 mr-1 animate-spin" /> : <Plus className="size-3 mr-1" />}
            Add to {label}
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          If they already have a Builder account they're in right away. Otherwise
          they join the studio the first time they sign in with this email.
        </p>
        {inviteNote && <p className="text-xs text-foreground/80">{inviteNote}</p>}
      </div>

      {waiting.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Added, not signed in yet ({waiting.length})
          </p>
          {waiting.map(i => (
            <div key={i.id} className="rounded-lg border px-3 py-2 flex items-center gap-2.5">
              <Mail className="size-3.5 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <span className="text-sm truncate">{i.email}</span>
                {i.invited_by_name && (
                  <span className="text-xs text-muted-foreground ml-2">added by {i.invited_by_name}</span>
                )}
              </div>
              <span className="text-xs text-muted-foreground/60 shrink-0">
                {new Date(i.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-muted-foreground"
                disabled={busyId !== null}
                onClick={() => withdraw(i.id)}
              >
                {busyId === i.id ? <Loader2 className="size-3 animate-spin" /> : 'Withdraw'}
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Waiting at the door {pending.length > 0 && `(${pending.length})`}
        </p>
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pending requests.</p>
        ) : (
          pending.map(m => (
            <div key={m.user_id} className="rounded-lg border p-3 flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{m.display_name || m.email || 'A builder'}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {m.display_name && m.email && <>{m.email} · </>}
                  Asked to join {new Date(m.joined_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </p>
              </div>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={busyId !== null}
                onClick={() => decide(m.user_id, true)}
              >
                {busyId === m.user_id ? (
                  <Loader2 className="size-3 mr-1 animate-spin" />
                ) : (
                  <Check className="size-3 mr-1" />
                )}
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={busyId !== null}
                onClick={() => decide(m.user_id, false)}
              >
                <X className="size-3 mr-1" />
                Decline
              </Button>
            </div>
          ))
        )}
      </div>

      <div className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Members ({approved.length})
        </p>
        {approved.map(m => (
          <div key={m.user_id} className="rounded-lg border px-3 py-2 flex items-center gap-2.5">
            <div className="min-w-0 flex-1">
              <span className="text-sm truncate">{m.display_name || m.email || 'A builder'}</span>
              {m.role === 'admin' && (
                <Badge variant="outline" className="ml-2 text-[10px]">admin</Badge>
              )}
              {m.display_name && m.email && (
                <p className="text-xs text-muted-foreground truncate">{m.email}</p>
              )}
            </div>
            <span className="text-xs text-muted-foreground/60 shrink-0">
              {new Date(m.joined_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </span>
            {m.role !== 'admin' && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-muted-foreground"
                disabled={busyId !== null}
                onClick={() => decide(m.user_id, false)}
              >
                Remove
              </Button>
            )}
          </div>
        ))}
        {approved.length === 0 && (
          <p className="text-sm text-muted-foreground">No members yet.</p>
        )}
      </div>
    </div>
  );
}

// --- Library: the studio's shelf ---

/** Three parts reads as a neighborhood, two as a town, one as a region */
function placePrecision(place: string): GeoPrecision {
  const parts = place.split(',').filter(p => p.trim()).length;
  return parts >= 3 ? 'neighborhood' : parts === 2 ? 'city' : 'region';
}

const EMPTY_DRAFT = {
  kind: 'principle' as StudioItemKind,
  title: '',
  summary: '',
  body: '',
  url: '',
  image_url: '',
  attribution: '',
  place: '',
  tags: '',
};

function LibraryTab({ slug, label }: { slug: string; label: string }) {
  const library = useStudioStore(s => s.library);
  const loadLibrary = useStudioStore(s => s.loadLibrary);
  const items = useMemo(
    () => library.filter(i => i.studio_slug === slug),
    [library, slug],
  );
  const [editing, setEditing] = useState<StudioLibraryItem | 'new' | null>(null);
  const [sharing, setSharing] = useState<StudioLibraryItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(item: StudioLibraryItem) {
    if (!window.confirm(`Delete "${item.title}" from the ${label} library?`)) return;
    setBusyId(item.id);
    setError(null);
    try {
      await deleteStudioItem(item.id);
      await loadLibrary();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete that item');
    } finally {
      setBusyId(null);
    }
  }

  async function makePrivate(item: StudioLibraryItem) {
    setBusyId(item.id);
    setError(null);
    try {
      await setStudioItemVisibility(item.id, 'studio');
      await loadLibrary();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change visibility');
    } finally {
      setBusyId(null);
    }
  }

  // Member offers waiting for review lead; the approved shelf follows
  const pendingItems = useMemo(() => items.filter(i => i.status === 'pending'), [items]);
  const shelfItems = useMemo(() => items.filter(i => i.status === 'approved'), [items]);

  async function decideOffer(item: StudioLibraryItem, approve: boolean) {
    setBusyId(item.id);
    setError(null);
    try {
      if (approve) await approveStudioItem(item.id);
      else await deleteStudioItem(item.id);
      await loadLibrary();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That decision did not save');
    } finally {
      setBusyId(null);
    }
  }

  const byKind = useMemo(() => {
    const groups = new Map<StudioItemKind, StudioLibraryItem[]>();
    for (const { key } of STUDIO_ITEM_KINDS) groups.set(key, []);
    for (const item of shelfItems) groups.get(item.kind)?.push(item);
    return groups;
  }, [shelfItems]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted-foreground flex-1">
          Only approved {label} members see these — in the gallery, and woven
          into the AI's context while they build. Sharing an item is explicit
          and per-item.
        </p>
        <Button size="sm" className="h-7 text-xs shrink-0" onClick={() => setEditing('new')}>
          <Plus className="size-3 mr-1" /> Add item
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}

      {/* What every member build carries. Lives here, with the people who
          tend it, rather than at the top of the members' gallery */}
      <StudioPrinciplesPanel
        studioLabel={label}
        principles={items.filter(i => i.kind === 'principle' && i.status === 'approved')}
      />

      {pendingItems.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Offered by members ({pendingItems.length})
          </p>
          {pendingItems.map(item => (
            <div key={item.id} className="rounded-lg border border-amber-600/40 bg-amber-600/5 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium truncate">{item.title}</span>
                <Badge variant="outline" className="text-[9px] shrink-0">{item.kind}</Badge>
                {item.remix_of && (
                  <Badge variant="outline" className="text-[9px] shrink-0">
                    remix of "{items.find(x => x.id === item.remix_of)?.title ?? 'a shelf item'}"
                  </Badge>
                )}
                {item.offer_to_commons && (
                  <Badge variant="outline" className="text-[9px] shrink-0 border-primary/50 text-primary">
                    asked for the commons
                  </Badge>
                )}
              </div>
              {/* The contributor's own answer to "should this travel?".
                  Approving puts it on the shelf and nothing more — carrying
                  it to the commons is still a separate, deliberate act, so
                  say which way they asked rather than leaving it to guesswork. */}
              {item.offer_to_commons && (
                <p className="text-xs text-primary/90">
                  They asked for this to be offered to the broader RT Commons.
                  Approving adds it to the {label} gallery only — use Share to
                  the commons below once it is on the shelf.
                </p>
              )}
              {item.attribution && (
                <p className="text-xs text-muted-foreground">From {item.attribution}</p>
              )}
              {item.summary && (
                <p className="text-xs text-muted-foreground line-clamp-3">{item.summary}</p>
              )}
              {item.url && (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs underline decoration-dotted hover:text-primary"
                >
                  {item.url}
                </a>
              )}
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={busyId !== null}
                  onClick={() => decideOffer(item, true)}
                >
                  {busyId === item.id ? (
                    <Loader2 className="size-3 mr-1 animate-spin" />
                  ) : (
                    <Check className="size-3 mr-1" />
                  )}
                  Approve — joins the {label} gallery
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={busyId !== null}
                  onClick={() => decideOffer(item, false)}
                >
                  <X className="size-3 mr-1" />
                  Decline
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {shelfItems.length === 0 && pendingItems.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          The shelf is empty — add the studio's first principle or example.
        </p>
      ) : (
        [...byKind.entries()]
          .filter(([, group]) => group.length > 0)
          .map(([kind, group]) => (
            <div key={kind} className="space-y-1.5">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                {STUDIO_ITEM_KINDS.find(k => k.key === kind)?.label ?? kind}s ({group.length})
              </p>
              {group.map(item => (
                <div key={item.id} className="rounded-lg border px-3 py-2 flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium truncate">{item.title}</span>
                      {item.visibility === 'shared' ? (
                        <Badge variant="outline" className="text-[9px] text-green-600 border-green-600/40 shrink-0">
                          shared
                        </Badge>
                      ) : (
                        <Lock className="size-3 text-muted-foreground/50 shrink-0" />
                      )}
                    </div>
                    {item.summary && (
                      <p className="text-xs text-muted-foreground truncate">{item.summary}</p>
                    )}
                  </div>
                  {busyId === item.id ? (
                    <Loader2 className="size-3.5 animate-spin text-muted-foreground shrink-0" />
                  ) : (
                    <div className="flex gap-0.5 shrink-0">
                      <Button
                        size="sm" variant="ghost" className="h-7 w-7 p-0"
                        title="Edit"
                        onClick={() => setEditing(item)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      {item.visibility === 'shared' ? (
                        <Button
                          size="sm" variant="ghost" className="h-7 w-7 p-0"
                          title="Make studio-private again"
                          onClick={() => makePrivate(item)}
                        >
                          <Lock className="size-3.5" />
                        </Button>
                      ) : (
                        <Button
                          size="sm" variant="ghost" className="h-7 w-7 p-0"
                          title="Share beyond the studio"
                          onClick={() => setSharing(item)}
                        >
                          <Share2 className="size-3.5" />
                        </Button>
                      )}
                      <Button
                        size="sm" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground"
                        title="Delete"
                        onClick={() => remove(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))
      )}

      {editing && (
        <ItemEditorDialog
          slug={slug}
          label={label}
          item={editing === 'new' ? null : editing}
          onClose={async saved => {
            setEditing(null);
            if (saved) await loadLibrary();
          }}
        />
      )}
      {sharing && (
        <ShareDialog
          item={sharing}
          label={label}
          onClose={async shared => {
            setSharing(null);
            if (shared) await loadLibrary();
          }}
        />
      )}
    </div>
  );
}

function ItemEditorDialog({
  slug, label, item, onClose,
}: {
  slug: string;
  label: string;
  item: StudioLibraryItem | null;
  onClose: (saved: boolean) => void;
}) {
  const [draft, setDraft] = useState(() =>
    item
      ? {
          kind: item.kind,
          title: item.title,
          summary: item.summary ?? '',
          body: item.body ?? '',
          url: item.url ?? '',
          image_url: item.image_url ?? '',
          attribution: item.attribution ?? '',
          place: item.location?.label ?? '',
          tags: item.tags.join(', '),
        }
      : EMPTY_DRAFT,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!draft.title.trim()) return;
    setSaving(true);
    setError(null);
    const payload = {
      studio_slug: slug,
      kind: draft.kind,
      title: draft.title.trim(),
      summary: draft.summary.trim() || null,
      body: draft.body.trim() || null,
      url: draft.url.trim() || null,
      image_url: draft.image_url.trim() || null,
      attribution: draft.attribution.trim() || null,
      tags: draft.tags.split(',').map(t => t.trim()).filter(Boolean),
    };
    // The place, looked up only when it changed: typed words become a point
    // the gallery's Nearby filter can measure to. A place that can't be
    // found stops the save with a message rather than saving nothing.
    const place = draft.place.trim();
    let location: GeoLocation | null | undefined;
    if (!place) location = null;
    else if (place !== (item?.location?.label ?? '')) {
      location = await locationFromPlace(place, placePrecision(place));
      if (!location) {
        setError(`Couldn't find "${place}" on the map. Try a town and state, or a city.`);
        setSaving(false);
        return;
      }
    }
    try {
      const withPlace = location === undefined ? payload : { ...payload, location };
      if (item) await updateStudioItem(item.id, withPlace);
      else await createStudioItem(withPlace);
      onClose(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the item');
      setSaving(false);
    }
  }

  const field = (key: keyof typeof EMPTY_DRAFT) => ({
    value: draft[key] as string,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(d => ({ ...d, [key]: e.target.value })),
  });

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(false); }}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{item ? 'Edit item' : `Add to the ${label} library`}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Kind</Label>
              <Select
                value={draft.kind}
                onValueChange={v => { if (v) setDraft(d => ({ ...d, kind: v as StudioItemKind })); }}
              >
                <SelectTrigger className="h-9 w-32 text-xs">
                  {STUDIO_ITEM_KINDS.find(k => k.key === draft.kind)?.label}
                </SelectTrigger>
                <SelectContent>
                  {STUDIO_ITEM_KINDS.map(k => (
                    <SelectItem key={k.key} value={k.key}>{k.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 flex-1">
              <Label className="text-xs">Title</Label>
              <Input {...field('title')} placeholder="e.g. Meet people where they are" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Summary — one or two sentences</Label>
            <Input {...field('summary')} placeholder="What this is, at a glance" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">
              Full text (markdown) — principles ride into the AI's context in full
            </Label>
            <textarea
              {...field('body')}
              rows={6}
              placeholder="The principle, example, or material itself"
              className="w-full resize-y rounded-md border bg-background px-2.5 py-1.5 text-base sm:text-xs placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <div className="flex gap-2">
            <div className="space-y-1.5 flex-1">
              <Label className="text-xs">Attribution (optional)</Label>
              <Input {...field('attribution')} placeholder="Who this comes from" />
            </div>
            <div className="space-y-1.5 flex-1">
              <Label className="text-xs">Link (optional)</Label>
              <Input {...field('url')} placeholder="https://…" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Place (optional) — where this is rooted, for the gallery's Nearby filter</Label>
            <Input {...field('place')} placeholder="Neighborhood, town, state" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Screenshot URL (optional) — shown on the gallery card</Label>
            <Input {...field('image_url')} placeholder="https://…/screenshot.png" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Tags — comma separated (optional)</Label>
            <Input {...field('tags')} placeholder="youth, mentorship, baltimore" />
          </div>
          {draft.kind === 'principle' && (
            <p className="text-xs text-muted-foreground">
              Principles don't appear as gallery cards — they're the studio's
              live frame, layered on the base principles in every member build.
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex gap-2 pt-1">
            <Button size="sm" disabled={saving || !draft.title.trim()} onClick={save}>
              {saving && <Loader2 className="size-3.5 mr-1.5 animate-spin" />}
              {item ? 'Save changes' : 'Add to library'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onClose(false)}>
              Cancel
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ShareDialog({
  item, label, onClose,
}: {
  item: StudioLibraryItem;
  label: string;
  onClose: (shared: boolean) => void;
}) {
  const [toCommons, setToCommons] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function share() {
    setSharing(true);
    setError(null);
    try {
      if (toCommons) {
        const result = await shareStudioItemToCommons(item, label);
        if (!result.ok) throw new Error(result.error ?? 'Sharing failed');
      } else {
        await setStudioItemVisibility(item.id, 'shared');
      }
      onClose(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sharing failed');
      setSharing(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(false); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Share "{item.title}"</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Right now only approved {label} members see this. Sharing makes it
          visible to every signed-in Relational Builder builder in the gallery
          — you can make it studio-private again anytime.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={toCommons}
            onChange={e => setToCommons(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Also submit it to the <strong>Civic Commons</strong> review queue, so
            it can join the canonical commons with {label}'s attribution.
          </span>
        </label>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex gap-2 pt-1">
          <Button size="sm" disabled={sharing} onClick={share}>
            {sharing ? (
              <Loader2 className="size-3.5 mr-1.5 animate-spin" />
            ) : (
              <Share2 className="size-3.5 mr-1.5" />
            )}
            Share it
          </Button>
          <Button size="sm" variant="outline" onClick={() => onClose(false)}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
