/**
 * Supabase Edge Function: remix-project
 *
 * A collaborator takes their own copy of a project, and the owner is told.
 *
 * Those two things are one step on purpose. Anyone invited to a project can
 * already read all of it, so a copy was always possible by hand; what was
 * missing was a door that makes it easy AND keeps the original's owner in
 * the picture. The copy and its record are written together by
 * remix_project() (callable by the service role only, so this function is
 * the only way in), and then the owner is emailed with the remixer's note.
 *
 * If the email can't be sent the remix still stands: the record is visible
 * to the owner in the project's Collaborate dialog, and the response says
 * `notified: false` so the remixer knows to tell them in person.
 *
 * POST JSON: { project_id, name?, note? }
 *   - Requires a signed-in Builder session
 *   - The caller must own the project or be invited to it
 *   - The owner copying their own project is allowed and mails nobody
 *
 * Deploy: supabase functions deploy remix-project --no-verify-jwt
 * Secrets:
 *   RESEND_API_KEY — Resend key for the relationalbuilder.org domain
 *   APP_URL        — link target (default https://relationalbuilder.org)
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const MAX_REMIXES_PER_USER_PER_DAY = 20;
const remixCounts = new Map<string, { day: string; count: number }>();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function svc(): Record<string, string> {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

function rest(path: string): string {
  return `${Deno.env.get('SUPABASE_URL')}/rest/v1${path}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The note that opens the remix's chat: read by the person and the model */
function welcomeMessage(sourceName: string, isOwnCopy: boolean): string {
  return [
    isOwnCopy
      ? `This is a copy of **${sourceName}**. The code and the conversation above came with it.`
      : `This is a remix of **${sourceName}**. The code and the conversation above came with it. The original's owner is told about every remix, this one included.`,
    '',
    'What did not come along, so this copy stands on its own:',
    '- **Backend and data.** Nothing is connected. Anything that saves or loads data needs a backend of your own (Services tab), and the original\'s data stays with the original.',
    '- **Hosting.** It is not published anywhere. Publish it under your own name when it is ready.',
    '- **Code sync and keys.** No repo is connected, and no API keys or env vars carried over.',
    '- **Place and people.** Set the area it serves, and invite your own collaborators.',
    '',
    'A good first step: ask me to check the code for anything still pointing at the original (a backend address, a site name, contact details) and tell you what needs replacing.',
  ].join('\n');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (!userRes.ok) return json({ error: 'Sign in required' }, 401);
    const user = await userRes.json();
    const actorId = String(user.id ?? '');
    const actorEmail = String(user.email ?? '').trim().toLowerCase();
    if (!UUID_RE.test(actorId) || !actorEmail) return json({ error: 'Sign in required' }, 401);

    const today = new Date().toISOString().slice(0, 10);
    const bucket = remixCounts.get(actorId);
    if (bucket && bucket.day === today && bucket.count >= MAX_REMIXES_PER_USER_PER_DAY) {
      return json({ error: 'Daily remix limit reached' }, 429);
    }

    const body = await req.json().catch(() => ({}));
    const projectId = String(body.project_id ?? '');
    if (!UUID_RE.test(projectId)) return json({ error: 'project_id required' }, 400);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 600) : '';

    // Who owns it: decides the wording, and whether anyone is mailed.
    // (Membership is checked inside remix_project, next to the copy.)
    const projRes = await fetch(rest(`/projects?id=eq.${projectId}&select=name,owner_id`), { headers: svc() });
    const projRows = projRes.ok ? await projRes.json() : [];
    if (projRows.length === 0) return json({ error: 'Project not found' }, 404);
    const sourceName = String(projRows[0].name ?? 'a project');
    const ownerId = String(projRows[0].owner_id ?? '');
    const isOwnCopy = ownerId === actorId;

    const rpcRes = await fetch(rest('/rpc/remix_project'), {
      method: 'POST',
      headers: svc(),
      body: JSON.stringify({
        p_actor: actorId,
        p_source: projectId,
        p_name: name,
        p_note: isOwnCopy ? '' : note,
        p_welcome: welcomeMessage(sourceName, isOwnCopy),
      }),
    });
    if (!rpcRes.ok) {
      const detail = await rpcRes.text().catch(() => '');
      if (detail.includes('not_a_member')) {
        return json({ error: 'Only people invited to a project can remix it' }, 403);
      }
      if (detail.includes('not_found')) return json({ error: 'Project not found' }, 404);
      return json({ error: `Remix failed: ${detail.slice(0, 200)}` }, 500);
    }
    const rows = await rpcRes.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    const remixId = String(row?.remix_id ?? '');
    const newProjectId = String(row?.project_id ?? '');
    if (!UUID_RE.test(newProjectId)) return json({ error: 'Remix failed' }, 500);

    remixCounts.set(actorId, { day: today, count: bucket?.day === today ? bucket.count + 1 : 1 });

    if (isOwnCopy) return json({ ok: true, project_id: newProjectId, notified: null });

    // The notice. From here on nothing fails the remix: it exists, and the
    // record is there for the owner either way.
    let notified = false;
    try {
      const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
      const ownerRes = await fetch(rest(`/profiles?id=eq.${ownerId}&select=email`), { headers: svc() });
      const ownerRows = ownerRes.ok ? await ownerRes.json() : [];
      const ownerEmail = String(ownerRows[0]?.email ?? '');
      const remixRes = await fetch(rest(`/project_remixes?id=eq.${remixId}&select=remix_name`), { headers: svc() });
      const remixRows = remixRes.ok ? await remixRes.json() : [];
      const remixName = String(remixRows[0]?.remix_name ?? name ?? '');
      const actorNameRes = await fetch(rest(`/profiles?id=eq.${actorId}&select=display_name`), { headers: svc() });
      const actorRows = actorNameRes.ok ? await actorNameRes.json() : [];
      const actorName = String(actorRows[0]?.display_name ?? '').trim();

      if (resendKey && ownerEmail) {
        const appUrl = (Deno.env.get('APP_URL') ?? 'https://relationalbuilder.org').replace(/\/$/, '');
        const who = actorName ? `${actorName} (${actorEmail})` : actorEmail;
        const sendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'Relational Builder <invites@relationalbuilder.org>',
            to: [ownerEmail],
            reply_to: actorEmail,
            subject: `${actorName || actorEmail} remixed "${sourceName}"`,
            html: renderEmail({ who, sourceName, remixName, note, appUrl }),
          }),
        });
        notified = sendRes.ok;
        if (notified) {
          await fetch(rest(`/project_remixes?id=eq.${remixId}`), {
            method: 'PATCH',
            headers: { ...svc(), Prefer: 'return=minimal' },
            body: JSON.stringify({ notified_at: new Date().toISOString() }),
          });
        }
      }
    } catch {
      notified = false;
    }

    return json({ ok: true, project_id: newProjectId, notified });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Internal error' }, 500);
  }
});

function renderEmail(opts: {
  who: string;
  sourceName: string;
  remixName: string;
  note: string;
  appUrl: string;
}): string {
  const { who, sourceName, remixName, note, appUrl } = opts;
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#F5F5F4;font-family:Georgia,'Times New Roman',serif;color:#292524;">
    <div style="max-width:520px;margin:0 auto;padding:40px 24px;">
      <div style="background:#FFFFFF;border-radius:14px;padding:36px 32px;border:1px solid #E7E5E4;">
        <div style="font-size:28px;line-height:1;margin-bottom:20px;">
          <span style="color:#E86F4E;">&#9679;</span><span style="color:#3D8B6D;">&#9679;</span><span style="color:#E8B84E;">&#9679;</span>
        </div>
        <h1 style="font-size:22px;font-weight:600;margin:0 0 14px;">Your project was remixed</h1>
        <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">
          <strong>${escapeHtml(who)}</strong>, who you invited to
          <strong>&ldquo;${escapeHtml(sourceName)}&rdquo;</strong>, has started their own copy of it${remixName ? ` called <strong>&ldquo;${escapeHtml(remixName)}&rdquo;</strong>` : ''}.
        </p>
        ${note ? `<blockquote style="margin:0 0 20px;padding:12px 16px;border-left:3px solid #E86F4E;background:#FDF6F3;font-size:15px;line-height:1.6;font-style:italic;">${escapeHtml(note)}</blockquote>` : ''}
        <p style="font-size:15px;line-height:1.6;margin:0 0 12px;">
          Nothing about your project has changed. Their copy has the code and the
          conversation as they stood today. It does not have your backend, your data,
          your published site or your keys: they set those up for themselves.
        </p>
        <p style="font-size:15px;line-height:1.6;margin:0 0 24px;">
          Reply to this email to reach them. Every remix of your project is also listed
          under Share &rarr; Collaborate.
        </p>
        <a href="${appUrl}/projects" style="display:inline-block;background:#292524;color:#FAFAF9;text-decoration:none;font-size:15px;padding:12px 22px;border-radius:8px;">
          Open Relational Builder
        </a>
      </div>
      <p style="font-size:12px;color:#A8A29E;text-align:center;margin:20px 0 0;line-height:1.6;">
        Sent by Relational Builder, a project of
        <a href="https://relationaltechproject.org" style="color:#A8A29E;">The Relational Technology Project</a>.<br/>
        Owners are always told when a project they shared is remixed.
      </p>
    </div>
  </body>
</html>`;
}
