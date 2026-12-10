import { builderClient } from '@/cloud/builder-client';
import { useCloudStore } from '@/store/cloud-store';

/**
 * Remix a Builder project you own or were invited to: a new project of your
 * own, carrying the code and the conversation, with everything that ties
 * the original to its community (backend, data, hosting, repo, keys, place)
 * left behind for you to set up yourself.
 *
 * The copy is made by the `remix-project` function, not here, because the
 * owner's notice is part of the act: the server writes the copy and its
 * record together and then emails the owner. There is deliberately no
 * client-side path that copies without telling them.
 *
 * (Not to be confused with remix.ts, which forks a public GitHub repo.)
 */

export interface ProjectRemix {
  id: string;
  remix_name: string;
  remixer_email: string;
  note: string | null;
  created_at: string;
}

export interface RemixOutcome {
  error: string | null;
  /** true: the owner was emailed. false: the email didn't go out (the remix
   *  is still on record for them). null: your own project, nobody to tell. */
  notified?: boolean | null;
}

export async function remixCurrentProject(opts: { name: string; note?: string }): Promise<RemixOutcome> {
  const cloud = useCloudStore.getState();
  const sourceId = cloud.currentProjectId;
  if (!builderClient || !sourceId) return { error: 'Save this project to your account first' };

  // The copy is taken from the row, not this screen
  await cloud.saveNow();

  const { data: session } = await builderClient.auth.getSession();
  const token = session.session?.access_token;
  const url = import.meta.env.VITE_BUILDER_SUPABASE_URL;
  if (!token || !url) return { error: 'Sign in first' };

  let body: { project_id?: string; notified?: boolean | null; error?: string };
  try {
    const res = await fetch(`${url}/functions/v1/remix-project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        project_id: sourceId,
        name: opts.name.trim(),
        note: opts.note?.trim() || undefined,
      }),
    });
    body = await res.json().catch(() => ({}));
    if (!res.ok || !body.project_id) return { error: body.error ?? 'Remix failed' };
  } catch {
    return { error: "Couldn't reach the Builder. Check your connection and try again." };
  }

  // Opening it by id is what gives the remix a clean slate on this device:
  // env vars, the repo connection and the published name are all keyed by
  // project id, so none of the original's follow.
  const opened = await useCloudStore.getState().openProject(body.project_id);
  await useCloudStore.getState().refreshProjects();
  if (opened.error) return { error: `The remix was made, but didn't open: ${opened.error}. Find it in Projects.` };
  return { error: null, notified: body.notified ?? null };
}

/** Remixes made of a project, newest first: for the owner and their circle */
export async function listRemixesOf(projectId: string): Promise<ProjectRemix[]> {
  if (!builderClient) return [];
  const { data, error } = await builderClient
    .from('project_remixes')
    .select('id, remix_name, remixer_email, note, created_at')
    .eq('source_project_id', projectId)
    .order('created_at', { ascending: false });
  if (error || !data) return [];
  return data as ProjectRemix[];
}
