import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCloudStore } from '@/store/cloud-store';
import { remixCurrentProject } from '@/project/remix-project';
import { Shuffle, Loader2 } from 'lucide-react';

/**
 * Remix the open project into one of your own.
 *
 * For the moment a project built with or for a group needs to become theirs:
 * the group's person is invited, remixes, and from then on holds a project
 * that depends on nobody else's account, backend or hosting.
 *
 * The owner is always told, and the dialog says so before the button is
 * pressed. A remix is a normal, welcome thing to do with shared work; doing
 * it quietly is what would make it feel otherwise.
 */
export function RemixProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const projectName = useCloudStore(s => s.currentProjectName);
  const isOwner = useCloudStore(s => s.isOwner);

  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set once the remix is open: the last thing said before closing */
  const [done, setDone] = useState<{ notified: boolean | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(`${projectName} (remix)`);
    setNote('');
    setError(null);
    setDone(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed on open only; the name changes once the remix opens
  }, [open]);

  async function handleRemix() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const result = await remixCurrentProject({ name, note: isOwner ? undefined : note });
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setDone({ notified: result.notified ?? null });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shuffle className="size-4" />
            {isOwner ? 'Make a copy of this project' : 'Remix this project'}
          </DialogTitle>
        </DialogHeader>

        {done ? (
          <div className="space-y-3">
            <p className="text-sm">
              You're now in your own copy. The original is untouched and still
              in your Projects list.
            </p>
            {done.notified === false && (
              <p className="text-sm text-muted-foreground">
                The email to the owner didn't go out. They can still see the
                remix listed on their project, and it's worth telling them
                yourself.
              </p>
            )}
            {done.notified === true && (
              <p className="text-sm text-muted-foreground">
                The owner has been emailed, and can reply straight to you.
              </p>
            )}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onOpenChange(false)}>Start building</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              You get a new project of your own, starting from{' '}
              <strong>{projectName}</strong> as it stands now. The original
              carries on unchanged.
            </p>
            <div className="space-y-1.5">
              <label className="text-xs font-medium" htmlFor="remix-name">Name for your project</label>
              <Input
                id="remix-name"
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={120}
                className="h-8 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <p className="font-medium">Comes with you</p>
                <ul className="mt-1 space-y-0.5 text-muted-foreground">
                  <li>The code</li>
                  <li>The conversation so far</li>
                  <li>Reference documents</li>
                  <li>Where it came from</li>
                </ul>
              </div>
              <div>
                <p className="font-medium">Yours to set up</p>
                <ul className="mt-1 space-y-0.5 text-muted-foreground">
                  <li>Backend and data</li>
                  <li>Hosting and web address</li>
                  <li>Code sync and API keys</li>
                  <li>Collaborators</li>
                </ul>
              </div>
            </div>
            {!isOwner && (
              <>
                <textarea
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  rows={2}
                  maxLength={600}
                  placeholder="Optional note to the owner: what you're hoping to do with it"
                  className="w-full resize-none rounded-md border bg-background px-2.5 py-1.5 text-sm placeholder:text-muted-foreground/70"
                />
                <p className="text-xs text-muted-foreground">
                  The project's owner is always emailed when it's remixed, with
                  your address and your note, so they know where their work is
                  travelling and can get in touch.
                </p>
              </>
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end">
              <Button size="sm" className="gap-1.5" disabled={!name.trim() || busy} onClick={handleRemix}>
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Shuffle className="size-3.5" />}
                {busy ? 'Copying…' : isOwner ? 'Make the copy' : 'Remix and tell the owner'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
