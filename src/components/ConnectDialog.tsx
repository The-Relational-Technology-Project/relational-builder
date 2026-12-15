import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useProjectStore } from '@/store/project-store';
import { useSyncStore } from '@/store/sync-store';
import { useCloudStore } from '@/store/cloud-store';
import { useLocalProjects } from '@/project/local-projects';
import {
  CONNECT_LIMITS,
  CONNECT_OPEN_TO,
  applyConnectToManifest,
  normalizeConnect,
  reachKind,
  type ProjectConnect,
} from '@/project/connect';
import { Handshake } from 'lucide-react';

const MANIFEST_PATH = '/.reltech.yml';

/**
 * Be reachable by other builders.
 *
 * The one place a builder says "people making similar things may write to
 * me, here". It becomes the connect: block in the repo's .reltech.yml,
 * which the network's watcher lists and the Relational Tech MCP server's
 * find-builders hands to a builder who asks who else is doing this.
 *
 * Three things the dialog must never do: fill the address in for them
 * (an account email is not an offer), leave any doubt that the address
 * becomes public, or imply the network passes messages along. People write
 * directly. Taking it back is the same dialog, one button.
 */
export function ConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const lineage = useProjectStore(s => s.lineage);
  const setLineage = useProjectStore(s => s.setLineage);
  const cloudProjectId = useCloudStore(s => s.currentProjectId);
  const localId = useLocalProjects(s => s.currentId);
  const repo = useSyncStore(s => s.repos[cloudProjectId ?? localId ?? 'local'] ?? null);
  const existing = lineage?.connect;

  const [reach, setReach] = useState('');
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [openTo, setOpenTo] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReach(existing?.reach ?? '');
    setName(existing?.name ?? '');
    setAbout(existing?.about ?? '');
    setOpenTo(existing?.openTo ?? []);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed on open only
  }, [open]);

  /** A repo that brought its own manifest keeps it, so the block is written into that file */
  function syncOwnManifest(connect: ProjectConnect | undefined) {
    const { getFile, writeFile } = useProjectStore.getState();
    const own = getFile(MANIFEST_PATH);
    if (!own) return;
    const next = applyConnectToManifest(own.content, connect);
    if (next !== own.content) writeFile(MANIFEST_PATH, next, 'yaml');
  }

  function save() {
    const connect = normalizeConnect({ reach, name, about, openTo });
    if (!connect) {
      setError('That needs to be an email address or a link starting with https://');
      return;
    }
    setLineage({ ...(lineage ?? { source: null }), connect });
    syncOwnManifest(connect);
    onOpenChange(false);
  }

  function remove() {
    if (lineage) {
      const { connect: _gone, ...rest } = lineage;
      void _gone;
      setLineage(rest);
    }
    syncOwnManifest(undefined);
    onOpenChange(false);
  }

  const kind = reachKind(reach);
  const toggle = (tag: string) =>
    setOpenTo(list => (list.includes(tag) ? list.filter(t => t !== tag) : [...list, tag]));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Handshake className="size-4" />
            Be reachable by other builders
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground text-xs leading-relaxed">
            Someone in another neighborhood may be building something close to this. If you'd be glad to hear
            from them, say how. They write to you directly. Nothing is passed along for you, and nobody is
            listed unless they fill this in.
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="connect-reach" className="text-xs">How to reach you</Label>
            <Input
              id="connect-reach"
              value={reach}
              onChange={e => { setReach(e.target.value); setError(null); }}
              placeholder="An email address or a link"
              maxLength={CONNECT_LIMITS.reach}
              autoComplete="off"
            />
            <p className="text-[11px] text-muted-foreground">
              This will be public: it is written into the project's code repo, where anyone can read it.
              A shared or group address works well.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="connect-name" className="text-xs">
              Who they'd be writing to <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Input
              id="connect-name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="A first name or a group"
              maxLength={CONNECT_LIMITS.name}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="connect-about" className="text-xs">
              What you'd be glad to hear about <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Input
              id="connect-about"
              value={about}
              onChange={e => setAbout(e.target.value)}
              placeholder="Anyone running a tool library on their block"
              maxLength={CONNECT_LIMITS.about}
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium">Open to</span>
            <div className="flex flex-wrap gap-1.5">
              {CONNECT_OPEN_TO.map(tag => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggle(tag)}
                  aria-pressed={openTo.includes(tag)}
                  className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                    openTo.includes(tag)
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          <p className="rounded-md border border-dashed px-3 py-2 text-[11px] text-muted-foreground leading-relaxed">
            {repo
              ? `This goes to ${repo.fullName} with your next sync. `
              : 'This takes effect once the project is connected to a code repo. Until then it stays here. '}
            The network's project list picks it up when the repo is public on GitHub and carries the
            relational-tech topic. It reads repos twice a day, so allow a day in either direction.
          </p>

          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}

          <div className="flex items-center gap-2">
            <Button size="sm" onClick={save} disabled={!reach.trim() || (reach.trim().length > 5 && !kind)}>
              {existing ? 'Save' : 'Make me reachable'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {existing && (
              <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground" onClick={remove}>
                Stop being reachable
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
