import { useState } from 'react';
import { Check, Copy, Plug } from 'lucide-react';
import { roomMcpUrl } from '@/project/mcp-config';

/**
 * The second door into a room: its address on the Relational Tech MCP
 * server, for builders who work in Claude Code, Cursor, or any other AI
 * tool. Shown to hosts and Studio Admins beside the Builder's own links,
 * so one room has two doors and both get handed out.
 */
export function RoomMcpAddress({ roomKey, children }: { roomKey: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const url = roomMcpUrl(roomKey);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard (an insecure context): the address is on screen to select
    }
  }

  return (
    <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5">
      <p className="text-xs font-medium flex items-center gap-1.5">
        <Plug className="size-3.5 text-muted-foreground" /> For builders with their own AI tools
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="text-xs break-all select-all">{url}</code>
        <button
          onClick={() => { void copy(); }}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground shrink-0"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">{children}</p>
    </div>
  );
}
