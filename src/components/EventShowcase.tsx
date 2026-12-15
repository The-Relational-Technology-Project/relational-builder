import { useCallback, useEffect, useState, useRef } from 'react';
import { removeFromShowcase, isOutsideBuild, type ShowcaseEntry, OPEN_WALL_CODE } from '@/cloud/event-showcase';
import { fetchEventShow, eventShowLink } from '@/cloud/event-join';
import { contactHref } from '@/project/share-live';
import { useAuthStore } from '@/store/auth-store';
import { useCloudStore } from '@/store/cloud-store';
import { Presentation, ExternalLink, X, RefreshCw, Loader2, AtSign } from 'lucide-react';

/**
 * The way to reach a builder, as they offered it in Share Live: their label,
 * then the value — a link when a phone can act on it. Nothing when they
 * left it blank, which is the default.
 */
export function ShowcaseContact({ entry, className }: { entry: ShowcaseEntry; className?: string }) {
  const value = entry.contact_value?.trim();
  if (!value) return null;
  const label = entry.contact_label?.trim() || 'Contact';
  const href = contactHref({ label, value });
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className ?? ''}`}>
      <AtSign className="size-3 shrink-0" />
      <span className="shrink-0">{label}</span>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="truncate hover:underline underline-offset-4">
          {value}
        </a>
      ) : (
        <span className="truncate">{value}</span>
      )}
    </span>
  );
}

/**
 * An event's demo wall as a gallery shelf — what the room built, pinned by
 * the builders themselves via Share Live. Only the event's participants and
 * its admins have this shelf (RLS keeps the rows to them too). Newest first
 * here, the way a wall reads; the presentation page walks the same decks in
 * the order they were shared. An admin can take any deck down, the way the
 * delete policy already allows; everyone else only their own.
 */
export function EventShelf({
  code,
  name,
  admin = false,
  onCount,
}: {
  code: string;
  name: string;
  admin?: boolean;
  /** Reports how many entries are on the shelf, so a caller embedding this
   *  somewhere else can stay collapsed until there is something to show */
  onCount?: (count: number) => void;
}) {
  const user = useAuthStore(s => s.user);
  // Projects this person can open — a teammate's card is theirs to remove too
  const mine = useCloudStore(s => s.projectIds);
  const [entries, setEntries] = useState<ShowcaseEntry[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Held in a ref, not a dependency: callers pass an inline arrow, and a new
  // identity each render would make `load` new each render and refetch the
  // shelf on every parent render.
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const show = await fetchEventShow(code);
      setEntries([...show.entries].reverse());
      onCountRef.current?.(show.entries.length);
    } finally {
      setRefreshing(false);
    }
  }, [code]);

  useEffect(() => { void load(); }, [load]);

  async function remove(id: string) {
    setBusyId(id);
    try {
      await removeFromShowcase(id);
      setEntries(list => {
        const next = (list ?? []).filter(e => e.id !== id);
        onCountRef.current?.(next.length);
        return next;
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <a
          href={eventShowLink(code)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-primary hover:underline"
          title="Every deck on this shelf, back to back, in the order they were shared"
        >
          <Presentation className="size-3" /> Present the room's decks
        </a>
        <button
          onClick={() => { void load(); }}
          disabled={refreshing}
          className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        >
          {refreshing ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          Refresh
        </button>
      </div>

      {entries === null ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="size-3.5 animate-spin" /> Loading the shelf…
        </p>
      ) : entries.length === 0 && code === OPEN_WALL_CODE ? (
        <p className="text-sm text-muted-foreground">
          Nothing on the open wall yet. When someone building with their own
          AI tool shares what they made through the Relational Tech MCP
          server, it shows up here.
        </p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing on the {name} shelf yet. When someone at the event uses Share
          Live and pins their build, or shares it from their own AI tool, it
          shows up here for the whole room.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {entries.map(entry => (
            <div key={entry.id} className="rounded-lg border overflow-hidden flex flex-col bg-background">
              {entry.screenshot_url && (
                (entry.deck_url ?? entry.demo_url) ? (
                  <a href={entry.deck_url ?? entry.demo_url ?? undefined} target="_blank" rel="noreferrer" className="block">
                    <img
                      src={entry.screenshot_url}
                      alt={`${entry.project_name} screenshot`}
                      loading="lazy"
                      className="w-full h-32 object-cover object-top border-b"
                    />
                  </a>
                ) : (
                  <img
                    src={entry.screenshot_url}
                    alt={`${entry.project_name} screenshot`}
                    loading="lazy"
                    className="w-full h-32 object-cover object-top border-b"
                  />
                )
              )}
              <div className="p-3 space-y-1 flex-1 flex flex-col">
                <div className="flex items-start gap-2">
                  <span className="text-sm font-medium leading-snug">{entry.project_name}</span>
                  {(admin || user?.id === entry.owner_id || mine.has(entry.project_id ?? '')) && (
                    <button
                      onClick={() => void remove(entry.id)}
                      disabled={busyId !== null}
                      className="ml-auto text-muted-foreground hover:text-destructive shrink-0"
                      title={admin && user?.id !== entry.owner_id && !mine.has(entry.project_id ?? '') ? 'Take this project off the shelf' : 'Take your project off the shelf'}
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
                {entry.one_liner && (
                  <p className="text-xs text-muted-foreground leading-relaxed">{entry.one_liner}</p>
                )}
                {entry.builder_name && (
                  <p className="text-xs text-muted-foreground/70">
                    by {entry.builder_name}
                    {isOutsideBuild(entry) && <span> · built with their own tools</span>}
                  </p>
                )}
                {!entry.builder_name && isOutsideBuild(entry) && (
                  <p className="text-xs text-muted-foreground/70">built with their own tools</p>
                )}
                <ShowcaseContact entry={entry} className="text-xs text-muted-foreground max-w-full" />
                <div className="flex gap-3 pt-1.5 mt-auto">
                  {entry.deck_url && (
                    <a
                      href={entry.deck_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      <Presentation className="size-3" />
                      Slides
                    </a>
                  )}
                  {entry.demo_url && (
                    <a
                      href={entry.demo_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      Try it
                    </a>
                  )}
                  {entry.lapsed && (
                    <span className="text-xs text-muted-foreground/70">Links expired</span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
