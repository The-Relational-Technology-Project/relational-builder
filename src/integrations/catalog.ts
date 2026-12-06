import type { EnvVar } from '@/store/env-store';
import type { ServiceHome } from '@/regions/regions';

/**
 * Integration catalog for the apps people build (not the builder itself).
 * Connecting a service writes its env vars through the existing Env plumbing:
 * public vars flow into the live preview and shared links, secret vars only
 * reach deploy platforms (Netlify/Vercel) as server-side environment variables.
 * The AI's system prompt is told which services are connected so generated
 * code uses them correctly.
 */

export interface IntegrationField {
  envKey: string;
  label: string;
  placeholder: string;
  isSecret: boolean;
}

export interface IntegrationDef {
  id: string;
  name: string;
  tagline: string;
  /** Where to create an account / get credentials */
  keysUrl: string;
  keysLabel: string;
  fields: IntegrationField[];
  /** Injected into the AI system prompt when this service is connected */
  aiGuidance: string;
  /** Shown in the panel under the fields */
  setupHint: string;
  /**
   * Alternate connected signals: when ANY one of these env keys is set the
   * service counts as connected even without its `fields` keys. Used by
   * capability-proxy connections (e.g. Resend vaulted server-side sets
   * COMMUNITY_EMAIL instead of RESEND_API_KEY; Claude on the community plan
   * sets COMMUNITY_AI_PLAN instead of a vaulted key).
   */
  altConnectedKeys?: string[];
  /**
   * Who runs the service and where its data can live — what regional modes
   * rank by (src/regions). Every entry carries one, so the Services tab can
   * be honest about each service in EU mode.
   */
  home: ServiceHome;
}

/**
 * Env marker: this app's AI features run on the builder's community plan
 * (RTP's shared Claude key, Opus, metered against their weekly budget) — no
 * key of their own. Set by the Services tab; read by the chat prompt.
 */
export const COMMUNITY_AI_PLAN_KEY = 'COMMUNITY_AI_PLAN';

export const INTEGRATIONS: IntegrationDef[] = [
  {
    id: 'supabase',
    name: 'Supabase',
    tagline: 'Database, auth, storage, and realtime for your app',
    keysUrl: 'https://supabase.com/dashboard/project/_/settings/api-keys',
    keysLabel: 'Project settings → API Keys',
    fields: [
      { envKey: 'SUPABASE_URL', label: 'Project URL', placeholder: 'https://xyz.supabase.co', isSecret: false },
      { envKey: 'SUPABASE_ANON_KEY', label: 'Anon (public) key', placeholder: 'eyJ...', isSecret: false },
    ],
    aiGuidance: [
      '- **Supabase is connected.** Generate code that creates a client with `createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY)` from `@supabase/supabase-js` (import from "https://esm.sh/@supabase/supabase-js@2" in vanilla apps, or as a package import in React apps).',
      '  When the app needs tables, include the schema as a `supabase-schema.sql` file with CREATE TABLE statements and row-level-security policies, and tell the user to run it in the Supabase SQL editor.',
      '  **RLS rules — this is where AI-generated apps most often leak data, so follow them strictly:**',
      '  1. `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on EVERY table, no exceptions — a table without RLS is fully readable and writable by anyone with the anon key.',
      '  2. Write a separate policy per action (SELECT, INSERT, UPDATE, DELETE) — never one FOR ALL policy.',
      '  3. `USING (true)` is acceptable ONLY on SELECT for genuinely public data. Never on UPDATE or DELETE — that lets anyone modify anyone\'s rows. For anonymous community apps without auth, prefer insert-only designs (no update/delete policies at all) and moderate via the Supabase dashboard.',
      '  4. When the app has Supabase auth, scope writes with `auth.uid()` (e.g. `USING (auth.uid() = owner_id)` and matching `WITH CHECK`).',
      '  5. Never put the service_role key in app code, and add a comment block at the top of supabase-schema.sql summarizing in plain language who can read and write each table, so the builder can sanity-check it.',
    ].join('\n'),
    setupHint: 'The URL and anon key are safe for the browser when your tables use row-level security. The AI will generate a supabase-schema.sql for you to run in the Supabase SQL editor.',
    home: {
      company: 'US',
      euData: 'optional',
      note: 'Pick an EU region (Frankfurt, Paris, Stockholm) when you create the project and the data stays in the EU; the company is American. A self-hosted Supabase connects the same way and is entirely yours.',
    },
  },
  {
    id: 'pocketbase',
    name: 'PocketBase',
    tagline: 'Open-source backend in one file — database, auth, files — on a server you run',
    keysUrl: 'https://github.com/The-Relational-Technology-Project/relational-builder/blob/main/docs/POCKETBASE-ON-HETZNER.md',
    keysLabel: 'Twenty-minute setup on a Hetzner server (our runbook)',
    fields: [
      { envKey: 'POCKETBASE_URL', label: 'Server URL', placeholder: 'https://data.ourneighborhood.eu', isSecret: false },
    ],
    aiGuidance: [
      '- **PocketBase is connected** at `env.POCKETBASE_URL` — the builder runs it on their own server. Use the official JS SDK: `import PocketBase from "pocketbase"` (React apps) or `import PocketBase from "https://esm.sh/pocketbase"` (vanilla), then `const pb = new PocketBase(env.POCKETBASE_URL)`.',
      '  Data lives in collections: `pb.collection("offers").getList(1, 50, { sort: "-created" })`, `.create(data)`, `.update(id, data)`, `.delete(id)`. Realtime: `pb.collection("offers").subscribe("*", cb)`. Files: upload with `FormData` and read with `pb.files.getURL(record, record.photo)`.',
      '  Sign-in is built in: `pb.collection("users").authWithPassword(email, password)` or `.requestOTP(email)` + `.authWithOTP(otpId, code)` for a code-by-email flow; `pb.authStore.isValid` and `pb.authStore.record` say who is signed in. Prefer the OTP flow for neighbours — no passwords to forget.',
      '  **Collections and API rules are the security model — this is where generated apps leak data, so follow it strictly.** Write every collection the app needs as `pocketbase-schema.json` (the shape the Admin UI\'s Import collections accepts: `[{ "name", "type": "base", "fields": [...], "listRule", "viewRule", "createRule", "updateRule", "deleteRule" }]`) and tell the builder to import it in the Admin UI (Settings → Import collections). Rules: `""` (empty string) means anyone; `null` means admins only; scope updates and deletes to the owner with `@request.auth.id != "" && owner = @request.auth.id`, and set `createRule` to `@request.auth.id != ""` unless the app is deliberately open. Never leave updateRule or deleteRule open to anyone. Add a comment block at the top of the file saying in plain words who can read and write each collection.',
      '  Say clearly that the builder needs to import the schema once before the app works, and that the server URL must serve https.',
    ].join('\n'),
    setupHint: 'Runs anywhere you can run one binary: a small Hetzner, Scaleway or OVH server, a box in the community centre. The URL is public; the collections\' API rules are what keep data safe. The AI generates a pocketbase-schema.json you import once in the Admin UI.',
    home: {
      company: 'self',
      euData: 'yes',
      note: 'Open source, you run it. Put it on an EU host (Hetzner, Scaleway, OVH) and it depends on no outside company at all.',
    },
  },
  {
    id: 'neon',
    name: 'Neon',
    tagline: 'Serverless Postgres for server-side data',
    keysUrl: 'https://console.neon.tech',
    keysLabel: 'Neon console → Connection details',
    fields: [
      { envKey: 'DATABASE_URL', label: 'Connection string', placeholder: 'postgresql://user:pass@...neon.tech/db', isSecret: true },
    ],
    aiGuidance: [
      '- **Neon (serverless Postgres) is connected.** The connection string lives in the secret env var `DATABASE_URL` — it must NEVER appear in browser code.',
      '  Use it only inside serverless functions (`api/*.ts` — Publish → Vercel deploys these; Netlify publishes are static-only, so `netlify/functions/*.mts` runs only when Netlify builds a GitHub-synced repo) with the `@neondatabase/serverless` driver, and have the browser call those functions with `fetch`.',
      '  Include the SQL schema as a `neon-schema.sql` file and tell the user to run it in the Neon SQL editor.',
    ].join('\n'),
    setupHint: 'Stored as a secret — never included in previews or shared links, only sent to Vercel at deploy time for serverless functions.',
    home: {
      company: 'US',
      euData: 'optional',
      note: 'Frankfurt region available; the company is American. Needs serverless functions, which no EU publish target runs yet.',
    },
  },
  {
    id: 'railway',
    name: 'Railway',
    tagline: 'A real server for your app: its own API, scheduled jobs, long-running work',
    keysUrl: 'https://railway.com/dashboard',
    keysLabel: 'Railway → your service → Settings → Networking → Generate Domain',
    fields: [
      { envKey: 'RAILWAY_URL', label: 'Your service’s public address', placeholder: 'https://my-app-production.up.railway.app', isSecret: false },
    ],
    aiGuidance: [
      '- **Railway is connected**: this project has a real, always-on server at `env.RAILWAY_URL` (public). Railway builds and runs it from the project\'s GitHub repo, so the Builder\'s part is writing the server code; every push from the Builder redeploys it. Use it for what a static site and `api/*` functions cannot do: an API of the app\'s own, scheduled jobs, long-running work, webhooks, anything that must hold a secret.',
      '  **Where the server lives:** a `/server` folder with its own `package.json`, separate from the browser app, so the preview never tries to bundle it. Plain Node with Hono or Express, ESM, no build step unless one is needed. Rules Railway depends on:',
      '  1. Listen on `process.env.PORT` and host `0.0.0.0` (Railway picks the port; a hard-coded one fails its health check).',
      '  2. `"scripts": {"start": "node index.js"}` in `/server/package.json` and an `"engines": {"node": ">=20"}` line. Railway detects Node and runs `npm start`.',
      '  3. A `GET /health` route that returns `{ok: true}`, and a `/server/railway.json` naming it: `{"$schema": "https://railway.com/railway.schema.json", "deploy": {"startCommand": "npm start", "healthcheckPath": "/health", "restartPolicyType": "ON_FAILURE"}}`.',
      '  4. CORS: allow the site\'s own origin (read it from a `ALLOWED_ORIGIN` variable, comma-separated, set in Railway) rather than `*` on anything that changes data.',
      '  5. Secrets (database URLs, API keys, a Supabase service_role key) are read from `process.env` and set in Railway → the service → Variables. They never go in the Builder\'s Env tab, in browser code, or in the repo. Name each one the person must add, in plain words, at the end of your reply.',
      '  6. **The server decides who someone is; the browser only asks.** Check the caller on every route that reads or changes anything private: with Supabase auth, the browser sends its session as `Authorization: Bearer <access_token>` and the server confirms it with `supabase.auth.getUser(token)` before acting. Never accept a user id, email, role or "isAdmin" from the request body.',
      '  The browser calls it with `fetch(`${env.RAILWAY_URL}/...`)`. The server does not run in the preview: until it is deployed, calls fail, so show a plain "the server isn\'t reachable yet" state instead of a crash, and say so once in your reply.',
      '  **One-time setup the person does in Railway** (walk them through it the first time): New Project → Deploy from GitHub repo → pick this project\'s repo → in the service\'s Settings set Root Directory to `/server` → add the Variables → Networking → Generate Domain. That address is what they pasted into the Services tab.',
      '  Railway can also host the site itself as a second service on the same repo (root directory `/`, build `npm run build`, serve `dist`). Offer that only when the person asks for it: the Publish button already hosts the site, and a server on Railway works with any of those hosts.',
    ].join('\n'),
    setupHint: 'Railway runs your server from your GitHub repo, so connect a repo first (the GitHub button). Paste the public address Railway gives the service. Secrets stay in Railway’s Variables, never here.',
    home: {
      company: 'US',
      euData: 'optional',
      note: 'Pick the EU West (Amsterdam) region for the service and it runs in the EU; the company is American.',
    },
  },
  {
    id: 'resend',
    name: 'Resend',
    tagline: 'Transactional email (invites, notifications, digests)',
    keysUrl: 'https://resend.com/api-keys',
    keysLabel: 'resend.com → API Keys',
    fields: [
      { envKey: 'RESEND_API_KEY', label: 'API key', placeholder: 're_...', isSecret: true },
    ],
    aiGuidance: [
      '- **Resend (email) is connected.** The API key lives in the secret env var `RESEND_API_KEY` — never call Resend from the browser.',
      '  Generate a serverless function (`api/send-email.ts` — Publish → Vercel deploys it; Netlify publishes are static-only and can\'t run functions) that POSTs to `https://api.resend.com/emails` with the `Authorization: Bearer` header, and have the browser call it with `fetch`.',
      '  Until the user verifies their own domain in Resend, use `onboarding@resend.dev` as the from address and mention that limitation.',
    ].join('\n'),
    setupHint: 'With Community Cloud on, your key is vaulted server-side and email works everywhere — the preview, your community-hosted site, any deploy. Without it, the key is stored as a secret and works once deployed to Vercel.',
    altConnectedKeys: ['COMMUNITY_EMAIL'],
    home: {
      company: 'US',
      euData: 'optional',
      note: 'An EU sending region can be chosen per domain; the company is American. Through Community Cloud the key is vaulted in the US.',
    },
  },
  {
    id: 'brevo',
    name: 'Brevo',
    tagline: 'Transactional email from France (invites, notifications, digests)',
    keysUrl: 'https://app.brevo.com/settings/keys/api',
    keysLabel: 'app.brevo.com → SMTP & API → API keys',
    fields: [
      { envKey: 'BREVO_API_KEY', label: 'API key', placeholder: 'xkeysib-...', isSecret: true },
    ],
    aiGuidance: [
      '- **Brevo (email) is connected.** The API key lives in the secret env var `BREVO_API_KEY` — never call Brevo from the browser.',
      '  Send from server-side code only: POST `https://api.brevo.com/v3/smtp/email` with headers `api-key: <key>`, `content-type: application/json`, `accept: application/json`, and body `{ sender: { name, email }, to: [{ email, name }], subject, htmlContent, textContent, replyTo? }`. Up to 300 emails a day on the free plan.',
      '  Where that code runs depends on the deploy: Publish → Vercel compiles `api/send-email.ts`; on an EU host (Bunny, Codeberg Pages) there are no serverless functions, so the sender has to be a PocketBase hook (`pb_hooks/*.pb.js` with `$http.send`), a Supabase Edge Function in the builder\'s EU project, or a small server they run — say which one fits their stack and write it for that. The from address must be a sender verified in Brevo; say so.',
    ].join('\n'),
    setupHint: 'Stored as a secret — never in previews or shared links. Sending needs server-side code; on EU hosts that is a PocketBase hook or a Supabase Edge Function in your EU project, which the Builder writes for you.',
    home: { company: 'FR', euData: 'yes', note: 'French company, EU data centres.' },
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    tagline: 'Scrape community calendars and websites into your app',
    keysUrl: 'https://www.firecrawl.dev/app/api-keys',
    keysLabel: 'firecrawl.dev → API Keys',
    fields: [
      { envKey: 'FIRECRAWL_API_KEY', label: 'API key', placeholder: 'fc-...', isSecret: true },
    ],
    aiGuidance: [
      '- **Firecrawl (web scraping) is connected.** The API key lives in the secret env var `FIRECRAWL_API_KEY` — never call Firecrawl from the browser.',
      '  Generate a serverless function (`api/scrape.ts` — Publish → Vercel deploys it; Netlify publishes are static-only and can\'t run functions) that POSTs to `https://api.firecrawl.dev/v2/scrape` with the `Authorization: Bearer` header, passing the target URL and `formats: ["markdown"]`, and have the browser call it with `fetch`. Say clearly that scraping works once the app is published to Vercel — not in the preview.',
      '  Be respectful: scrape public community pages (calendars, org sites), cache results, and avoid tight polling loops.',
    ].join('\n'),
    setupHint: 'With Community Cloud on, your key is vaulted server-side and scraping works everywhere — the preview, your community-hosted site, any deploy. Without it, the key is stored as a secret and works once deployed to Vercel.',
    altConnectedKeys: ['COMMUNITY_SCRAPE'],
    home: { company: 'US', euData: 'no', note: 'No EU option; pages it reads are public anyway, but the key and logs sit in the US.' },
  },
  {
    id: 'claude',
    name: 'Claude (Anthropic)',
    tagline: 'AI features inside your app — summaries, drafting, Q&A',
    keysUrl: 'https://platform.claude.com/settings/keys',
    keysLabel: 'platform.claude.com → API Keys',
    fields: [
      { envKey: 'ANTHROPIC_API_KEY', label: 'API key', placeholder: 'sk-ant-...', isSecret: true },
    ],
    aiGuidance: [
      '- **Claude (Anthropic) is connected** for AI features inside the app. The key lives in the secret env var `ANTHROPIC_API_KEY` — it must NEVER appear in browser code or be sent to the browser.',
      '  Generate a serverless function (`api/ai.ts` — Publish → Vercel deploys it; Netlify publishes are static-only and can\'t run functions) that POSTs to `https://api.anthropic.com/v1/messages` with headers `x-api-key: <key>`, `anthropic-version: 2023-06-01`, `content-type: application/json`, and body `{ model, max_tokens, system, messages }`. The browser calls that function with `fetch` — never Anthropic directly.',
      '  Model choice: `claude-haiku-4-5` for everyday in-app features (summaries, rewording, simple Q&A — fast and cheap); `claude-sonnet-5` when the feature needs real reasoning or longer writing.',
      '  Keep max_tokens modest (500–2000) for app features, pass user content in `messages` (never concatenated into the system prompt), and show a friendly loading state — responses take a few seconds.',
      '  Say clearly: AI features run once the app is deployed to Vercel (which carries the secret); they will not work in the builder preview.',
    ].join('\n'),
    setupHint: 'With Community Cloud on, your key is vaulted server-side and AI features work everywhere — the preview included. Without it, the key is a secret that works once deployed to Vercel.',
    altConnectedKeys: ['COMMUNITY_AI_ANTHROPIC', COMMUNITY_AI_PLAN_KEY],
    home: { company: 'US', euData: 'no', note: 'Prompts and the text your neighbours type are processed in the US.' },
  },
  {
    id: 'mistral',
    name: 'Mistral',
    tagline: 'AI features inside your app, from France — summaries, drafting, Q&A',
    keysUrl: 'https://console.mistral.ai/api-keys',
    keysLabel: 'console.mistral.ai → API keys',
    fields: [
      { envKey: 'MISTRAL_API_KEY', label: 'API key', placeholder: '...', isSecret: true },
    ],
    aiGuidance: [
      '- **Mistral is connected** for AI features inside the app. The key lives in the secret env var `MISTRAL_API_KEY` — it must NEVER appear in browser code.',
      '  Server-side only: POST `https://api.mistral.ai/v1/chat/completions` with `Authorization: Bearer <key>` and an OpenAI-shaped body `{ model, messages, max_tokens }`. Model choice: `mistral-small-latest` for everyday features (fast, cheap); `mistral-large-latest` when the feature needs real reasoning or longer writing. Pass user content in `messages`, instructions as the system message, keep max_tokens modest (500–2000), and show a friendly loading state.',
      '  Where that code runs: Publish → Vercel compiles `api/ai.ts`; on an EU host there are no serverless functions, so put the call in a PocketBase hook, a Supabase Edge Function in the builder\'s EU project, or a small server they run — say which, and say that AI features will not work in the builder preview.',
    ].join('\n'),
    setupHint: 'Stored as a secret — never in previews or shared links. AI calls need server-side code; on EU hosts that is a PocketBase hook or a Supabase Edge Function, which the Builder writes for you.',
    home: { company: 'FR', euData: 'yes', note: 'French company; the API runs in the EU.' },
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    tagline: 'AI text + image generation for your app',
    keysUrl: 'https://aistudio.google.com/apikey',
    keysLabel: 'aistudio.google.com → Get API key',
    fields: [
      { envKey: 'GEMINI_API_KEY', label: 'API key', placeholder: 'AIza...', isSecret: true },
    ],
    aiGuidance: [
      '- **Google Gemini is connected** for AI features inside the app. The key lives in the secret env var `GEMINI_API_KEY` — it must NEVER appear in browser code.',
      '  Generate a serverless function (`api/ai.ts` — Publish → Vercel deploys it; Netlify publishes are static-only and can\'t run functions) that POSTs to `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` with the `x-goog-api-key` header. The browser calls that function with `fetch` — never Google directly.',
      '  Use a current Gemini Flash model for text features; Gemini also generates and edits images (useful for flyers and artwork) via its image-capable models — return the base64 image data from the function.',
      '  Say clearly: AI features run once the app is deployed to Vercel (which carries the secret); they will not work in the builder preview.',
    ].join('\n'),
    setupHint: 'With Community Cloud on, your key is vaulted server-side and AI features work everywhere — the preview included. Without it, the key is a secret that works once deployed to Vercel.',
    altConnectedKeys: ['COMMUNITY_AI_GEMINI'],
    home: { company: 'US', euData: 'no', note: 'Prompts and the text your neighbours type are processed in the US.' },
  },
  {
    id: 'openai',
    name: 'OpenAI',
    tagline: 'AI text + image generation for your app',
    keysUrl: 'https://platform.openai.com/api-keys',
    keysLabel: 'platform.openai.com → API keys',
    fields: [
      { envKey: 'OPENAI_API_KEY', label: 'API key', placeholder: 'sk-...', isSecret: true },
    ],
    aiGuidance: [
      '- **OpenAI is connected** for AI features inside the app. The key lives in the secret env var `OPENAI_API_KEY` — it must NEVER appear in browser code.',
      '  Generate a serverless function (`api/ai.ts` — Publish → Vercel deploys it; Netlify publishes are static-only and can\'t run functions) that calls `https://api.openai.com/v1/chat/completions` (text) or `https://api.openai.com/v1/images/generations` (images) with the `Authorization: Bearer` header. The browser calls that function with `fetch` — never OpenAI directly.',
      '  Say clearly: AI features run once the app is deployed to Vercel (which carries the secret); they will not work in the builder preview.',
    ].join('\n'),
    setupHint: 'With Community Cloud on, your key is vaulted server-side and AI features work everywhere — the preview included. Without it, the key is a secret that works once deployed to Vercel.',
    altConnectedKeys: ['COMMUNITY_AI_OPENAI'],
    home: { company: 'US', euData: 'no', note: 'Prompts and the text your neighbours type are processed in the US.' },
  },
];

/** Which integrations are fully connected, given the current env vars */
export function getConnectedIntegrations(vars: EnvVar[]): IntegrationDef[] {
  const keys = new Set(vars.filter(v => v.value.trim()).map(v => v.key));
  return INTEGRATIONS.filter(def =>
    def.fields.every(f => keys.has(f.envKey)) ||
    (def.altConnectedKeys?.some(k => keys.has(k)) ?? false),
  );
}

// ── Guided services (no Connect button — the Builder walks you through) ──

/**
 * Services without a credentials-based integration the panel can hold —
 * either the credentials don't fit the env-var model (Twilio needs a phone
 * number purchase, Stripe wants webhooks eventually) or the simplest good
 * path doesn't need keys at all (Payment Links, OpenStreetMap embeds).
 * The panel links to them and hands off to chat; `aiSetup` is always in the
 * system prompt, so the chat handoff genuinely works.
 */
export interface GuidedServiceDef {
  id: string;
  name: string;
  tagline: string;
  /** Service landing page */
  url: string;
  /** Prefilled chat message for the "Set up in chat" button */
  chatPrompt: string;
  /** Injected into the base system prompt so the AI can actually walk through setup */
  aiSetup: string;
  /** Who runs it and where data can live — see IntegrationDef.home */
  home: ServiceHome;
}

export const GUIDED_SERVICES: GuidedServiceDef[] = [
  {
    id: 'twilio',
    name: 'Twilio',
    tagline: 'Text-message and WhatsApp alerts and reminders',
    url: 'https://www.twilio.com',
    chatPrompt: 'I’d like my app to send text messages with Twilio. Can you walk me through setting up an account and wiring it into this project?',
    aiSetup: '- **Twilio** (SMS/WhatsApp): walk them through signing up at twilio.com, getting a phone number, and finding the Account SID + Auth Token on the console home. Env vars: `TWILIO_ACCOUNT_SID` (secret), `TWILIO_AUTH_TOKEN` (secret), `TWILIO_FROM_NUMBER` (public). Send only from a serverless function: POST form-encoded `To`/`From`/`Body` to `https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json` with HTTP Basic auth (SID as user, token as password). Trial accounts can only text verified numbers — always mention that.',
    home: { company: 'US', euData: 'no', note: 'Messages and numbers are handled in the US. 46elks (Sweden) is the EU option.' },
  },
  {
    id: '46elks',
    name: '46elks',
    tagline: 'Text-message alerts and reminders, from Sweden',
    url: 'https://46elks.com',
    chatPrompt: 'I’d like my app to send text messages with 46elks. Can you walk me through setting up an account and wiring it into this project?',
    aiSetup: '- **46elks** (SMS, Sweden): walk them through signing up at 46elks.com and finding the API username + password on the dashboard. Env vars: `ELKS_API_USER` (secret), `ELKS_API_PASSWORD` (secret). Send only from server-side code: POST form-encoded `from` (an alphanumeric sender name like "Nabolag", or a number they rent), `to` (E.164, e.g. +4670...), `message` to `https://api.46elks.com/a1/sms` with HTTP Basic auth. Pay-as-you-go; new accounts get a small test credit — mention that.',
    home: { company: 'SE', euData: 'yes', note: 'Swedish company, EU servers.' },
  },
  {
    id: 'stripe',
    name: 'Stripe',
    tagline: 'Payments and donations',
    url: 'https://stripe.com',
    chatPrompt: 'I want to take payments or donations in this app with Stripe. What’s the simplest way to set that up?',
    aiSetup: '- **Stripe** (payments/donations): for donations and simple payments, prefer a **Payment Link** created in the Stripe dashboard — it’s just a URL to put on a button, needs no keys, no code, no webhooks. Only for real in-app checkout: `STRIPE_SECRET_KEY` (secret) creating Checkout Sessions in a serverless function, `STRIPE_PUBLISHABLE_KEY` (public). Never collect card details directly.',
    home: { company: 'US', euData: 'optional', note: 'EU merchants contract with Stripe Payments Europe (Ireland); the parent company is American. Mollie (Netherlands) is the EU option.' },
  },
  {
    id: 'mollie',
    name: 'Mollie',
    tagline: 'Payments and donations, from the Netherlands (iDEAL, Bancontact, SEPA, cards)',
    url: 'https://www.mollie.com',
    chatPrompt: 'I want to take payments or donations in this app with Mollie. What’s the simplest way to set that up?',
    aiSetup: '- **Mollie** (payments/donations, Netherlands): for donations and simple payments, prefer a **Payment Link** created in the Mollie dashboard (Payment links → Create) — a URL to put on a button, no keys, no code. Only for real in-app checkout: `MOLLIE_API_KEY` (secret, `live_...` or `test_...`) creating payments server-side with POST `https://api.mollie.com/v2/payments` (`Authorization: Bearer`, body `{ amount: { currency: "EUR", value: "10.00" }, description, redirectUrl, webhookUrl? }`) and sending the person to `_links.checkout.href`. Local methods (iDEAL, Bancontact, SEPA) come included. Never collect card details directly.',
    home: { company: 'NL', euData: 'yes', note: 'Dutch company, EU servers, EU payment methods built in.' },
  },
  {
    id: 'google-maps',
    name: 'Google Maps',
    tagline: 'Interactive maps of your neighborhood',
    url: 'https://developers.google.com/maps',
    chatPrompt: 'I’d like a map in my app. Can you walk me through the options and set one up?',
    aiSetup: '- **Maps**: for "show a place or a few pins," prefer Leaflet + OpenStreetMap — no account, no key (`https://esm.sh/leaflet` or the Leaflet CDN + its CSS). Offer Google Maps when they specifically want it: env var `GOOGLE_MAPS_API_KEY` (public — it’s a browser key; tell them to restrict it to their site’s domain in the Google Cloud console), loaded via the Maps JavaScript API script tag.',
    home: { company: 'US', euData: 'no', note: 'Leaflet + OpenStreetMap needs no account and no US company; it is the default anyway.' },
  },
  {
    id: 'airtable',
    name: 'Airtable',
    tagline: 'Spreadsheet-style database your group already uses',
    url: 'https://airtable.com',
    chatPrompt: 'My group keeps data in Airtable. Can you connect my app to read from (or write to) our base?',
    aiSetup: '- **Airtable**: env vars `AIRTABLE_TOKEN` (secret — a personal access token starting `pat`, created at airtable.com/create/tokens with data.records scopes) and `AIRTABLE_BASE_ID` (public, starts `app`). Call `https://api.airtable.com/v0/{baseId}/{tableName}` with `Authorization: Bearer` from a serverless function only — the token grants write access to the whole base.',
    home: { company: 'US', euData: 'no', note: 'Data lives in the US. Baserow (Netherlands) is the EU option, and can be self-hosted.' },
  },
  {
    id: 'baserow',
    name: 'Baserow',
    tagline: 'Spreadsheet-style database from the Netherlands — hosted or on your own server',
    url: 'https://baserow.io',
    chatPrompt: 'My group keeps data in Baserow. Can you connect my app to read from (or write to) our table?',
    aiSetup: '- **Baserow** (Netherlands, open source): env vars `BASEROW_URL` (public — `https://api.baserow.io` for the hosted service, or their own server), `BASEROW_TOKEN` (secret — a database token from Settings → Database tokens, scoped to read or read+write per table), `BASEROW_TABLE_ID` (public, a number from the table URL). Call `{BASEROW_URL}/api/database/rows/table/{tableId}/?user_field_names=true` with `Authorization: Token <token>` from server-side code only — the token grants whatever it was scoped to. For a public read-only board, a read-only token in a public env var is an acceptable trade-off; say so and let the builder decide.',
    home: { company: 'NL', euData: 'yes', note: 'Dutch company, EU servers; open source, so it can also run on your own box.' },
  },
];

// ── Community Cloud (zero-setup, RTP-hosted — not BYOK) ─────────────

export const COMMUNITY_CLOUD_KEYS = ['COMMUNITY_CLOUD_URL', 'APP_ID', 'APP_KEY'];

export function communityCloudConnected(vars: EnvVar[]): boolean {
  const keys = new Set(vars.filter(v => v.value.trim()).map(v => v.key));
  return COMMUNITY_CLOUD_KEYS.every(k => keys.has(k));
}

export const COMMUNITY_CLOUD_GUIDANCE = [
  '- **Community Cloud is connected** — zero-setup shared storage hosted by the Relational Tech Project. The app stores JSON documents in named collections via POST requests (get `env` per the Environment Variables rules — `import { env } from "./env.js"` in plain HTML, `from "./env"` in React):',
  '  ```javascript',
  '  async function cloudRequest(action, collection, extra = {}) {',
  '    const res = await fetch(env.COMMUNITY_CLOUD_URL, {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ app_id: env.APP_ID, app_key: env.APP_KEY, action, collection, ...extra }),',
  '    });',
  '    return res.json();',
  '  }',
  '  // list:   await cloudRequest("list", "offers")            → {documents: [{id, data, member_id, member_name, by_keeper, created_at}]} newest first',
  '  // create: await cloudRequest("create", "offers", {data})  → {document}',
  '  // update: await cloudRequest("update", "offers", {id, data})',
  '  // delete: await cloudRequest("delete", "offers", {id})',
  '  ```',
  '  Documents are JSON objects up to 32KB; lists return up to 100; each app backend holds up to 5000 documents, with 200MB of storage shared across all of a builder\'s backends on the free community tier. Prefer this over asking the user to set up Supabase for simple shared data (boards, calendars, signups, RSVPs). The builder can browse and moderate everything stored here in the Cloud tab.',
  '',
  '- **Files (built into Community Cloud): voice recordings, photos, PDFs.** Anything bigger than a paragraph of text is a FILE, not a document. Never put base64 audio or images inside a document, and never cut a recording into pieces across documents: upload it once, keep the returned `file.id` in the document that refers to it, and ask for a link when it is time to play or show it.',
  '  ```javascript',
  '  // Upload: a form, not JSON. `blob` is a recording (MediaRecorder), a photo (<input type="file">), or a PDF.',
  '  async function uploadFile(blob, { visibility = "public", name } = {}) {',
  '    const form = new FormData();',
  '    form.append("action", "file_put");',
  '    form.append("app_id", env.APP_ID);',
  '    form.append("app_key", env.APP_KEY);',
  '    form.append("visibility", visibility);            // "members" needs member_token',
  '    const token = localStorage.getItem("member_token");',
  '    if (token) form.append("member_token", token);',
  '    form.append("file", blob, name || "recording");',
  '    const res = await fetch(env.COMMUNITY_CLOUD_URL, { method: "POST", body: form });   // no Content-Type header: the browser sets it',
  '    const out = await res.json();',
  '    if (!res.ok || out.error) throw new Error(out.error || "Upload failed");',
  '    return out.file;                                  // {id, name, type, bytes, visibility, member_name, created_at}',
  '  }',
  '  // Play or show: links last an hour, so ask when needed and never save a link in a document',
  '  const { url } = await cloudRequest("file_url", "any", { id: fileId, member_token });        // one',
  '  const { urls } = await cloudRequest("file_url", "any", { ids: [a, b, c], member_token });   // up to 50 → {id: url}',
  '  // <audio controls src={url} />  ·  <img src={url} />  — the link streams, so long recordings start right away and can be scrubbed',
  '  // Remove: await cloudRequest("file_delete", "any", { id: fileId, member_token });',
  '  ```',
  '  Up to 10MB per file: audio of any kind, PNG/JPEG/WebP/GIF photos, PDFs. Files follow the same rules as documents: one added while signed in carries `member_name` and only that person can remove it; `visibility: "members"` means only signed-in people can get a link. Record voice with `MediaRecorder` at its default settings (a three-minute recording is well under 1MB) and upload the blob as it is. Downscale photos in the browser (longest side about 1600px, JPEG) before uploading. Save the file first, then the document that points to it; when a story or post is deleted, delete its files too. Show progress while uploading and a plain message from `{error}` if it fails. Files share the builder\'s 200MB storage, and the builder can listen to, open and remove them in the Cloud tab.',
  '',
  '- **Photos and files: say the ceiling out loud before building.** Community Cloud stores JSON only — there is no file or image upload yet — so a photo can travel only inside a document, as base64 text. Base64 inflates binary by a third, so a 32KB document holds roughly 20KB of actual image: a small, soft picture, around 300–400 pixels on its long edge at moderate JPEG quality — a thumbnail, not a photograph. No cleverness in the browser changes that arithmetic, and chunking a photo across documents multiplies the requests, not the quality. When someone wants photos, tell them this plainly up front so they can choose (small photos are fine for many things; a link to a photo hosted elsewhere is another). Then shrink by MEASURING, never by theory: draw to a canvas, encode to JPEG, check the result\'s byte length, step the dimensions down and encode again until it fits, and store the pixel size you landed on with the document. Keep that code free of per-browser assumptions — what a phone\'s encoder does with the quality parameter is not yours to know, and a loop that measures does not need to.',
  '',
  '- **Neighbor sign-in (built into Community Cloud).** When the app needs people to have identities — RSVP with a name, edit your own posts, members-only content — use the email-code sign-in. No OAuth, no configuration:',
  '  ```javascript',
  '  // 1) Ask for email (+ optional name), send a 6-digit code:',
  '  await cloudRequest("auth_request", "any", { email, name });',
  '  // 2) They type the code from their email:',
  '  const { member_token, member } = await cloudRequest("auth_verify", "any", { email, code });',
  '  localStorage.setItem("member_token", member_token);   // lasts 30 days',
  '  // 3) Who am I? (member is null when signed out/expired)',
  '  const { member: me } = await cloudRequest("auth_me", "any", { member_token });',
  '  // 4) Sign out: await cloudRequest("auth_signout", "any", { member_token });',
  '  ```',
  '  Pass `member_token` with create/update/delete and the platform enforces the rules for you:',
  '  - Documents created while signed in are stamped by the platform with who made them: every document comes back with `member_id` and `member_name` beside `data`. `member_id` equals `member.id` from auth_me',
  '  - **Who wrote a document is `doc.member_id`, never a field inside `data`.** Anything in `data` is whatever that person\'s browser sent, so a signed-in person can write any `authorId`, `email`, `role` or `by` they like. Do not store an author id, email or role in `data` and then trust it: "mine" is `doc.member_id === me.id`, a person\'s own profile is the profile document whose `member_id` is theirs, and a reply, RSVP or vote belongs to `doc.member_id`. If `data` must carry a person reference (a denormalized id), drop any document where it disagrees with `doc.member_id` before showing it',
  '  - Member-created documents can ONLY be updated/deleted by their creator — do not build your own permission checks on top',
  '  - `create` with `{visibility: "members"}` makes a document visible only to signed-in members (lists hide it from everyone else)',
  '  Build sign-in as a small inline flow (email → "check your email" → 6-digit code input), not a separate page. Keep reading open to everyone unless the person asks for members-only.',
  '',
  '  IMPORTANT: public documents are community-public — anyone using the app can read them, and anonymous writes stay open. Members-only visibility and creator-owned edits are real access control; everything else is openly shared neighborhood info. Add gentle norms in the UI for the open parts, never store secrets, and say this to the user when you first use it.',
  '',
  '- **Someone lets people in (optional).** When the person says a named someone approves who can see things ("Diamond lets people in", "only people our coordinator knows"), do NOT build that as a screen on top of members-only data: anyone who signed in could still read it. Turn it on in the platform by adding an `access` block to `/cloud-schema.json` (next to `collections`, which may be empty):',
  '  ```json',
  '  {"access": {"approval": true, "keepers": ["diamond@example.org"]}, "collections": {}}',
  '  ```',
  '  The Builder syncs it after the build and asks the builder to confirm. From then on `visibility: "members"` documents and files are only for people a keeper let in; a signed-in person who is still waiting gets empty lists and a friendly `{error}`. Keepers are named by email, are always in, and can delete any document or file (never edit someone else\'s). Ask the person for the keeper\'s real email; never invent one.',
  '  ```javascript',
  '  // auth_verify and auth_me return member = {id, email, name, approved, keeper, request}',
  '  // Someone new: after auth_verify, save what they said when asking (a few short strings). Keepers get one email about it.',
  '  await cloudRequest("member_update", "any", { member_token, name, request: { role: "volunteer", note: "Jaylen\'s mentor since spring" } });',
  '  // Keeper only:',
  '  const { members } = await cloudRequest("members_list", "any", { member_token });   // [{id, email, name, approved, keeper, request, created_at}]',
  '  await cloudRequest("member_approve", "any", { member_token, id });   // lets them in, and emails them that they are in',
  '  await cloudRequest("member_remove", "any", { member_token, id });    // takes it back',
  '  ```',
  '  Three screens follow from `member`: signed out → sign in; `approved: false` → a calm "you\'re on the list" page (nothing else loads); `approved: true` → the app, plus a requests view when `keeper` is true. Never hard-code the keeper\'s email in app code to decide who is in charge: read `member.keeper`. Create everything private with `visibility: "members"`.',
  '  **Roles come from the platform, in two places only:** `member.keeper` for the person signed in on this device, and `doc.by_keeper` (true on any listed document whose author is a keeper) for everyone else\'s documents. Never work out who is a keeper, admin or approved from an email, role or flag stored in a document: someone could post a profile carrying the keeper\'s email and be shown the keeper\'s screens. Anything only a keeper may say (an announcement, a schedule, a pinned note, a decision) counts only when `doc.by_keeper` is true: filter on it when reading. To take something down a keeper simply deletes it (the platform allows that); do not build "hidden" or "approved" marker documents that other browsers then obey.',
  '',
  '- **Typed collections (optional, for data with real shape).** When a collection has a clear structure — applications, RSVPs, listings with amounts and statuses — declare it in a project file `/cloud-schema.json` and the platform validates every write server-side and enables filtered queries. Collections you don\'t declare stay schemaless and work as before.',
  '  ```json',
  '  {"collections": {',
  '    "offers": {"fields": {',
  '      "title":  {"type": "string", "required": true, "maxLength": 120},',
  '      "amount": {"type": "number"},',
  '      "email":  {"type": "string", "unique": true},',
  '      "done":   {"type": "boolean"}',
  '    }}',
  '  }}',
  '  ```',
  '  Field types: string | number | boolean | array | object; options: required, unique, maxLength. The Builder syncs this file to the cloud automatically after each build — write it once and edit it as the app grows. Rejected writes come back as `{error}` with a friendly message (422 invalid, 409 duplicate) — surface them next to the form field, not as a crash.',
  '  Declared collections can be queried with filters instead of fetching everything:',
  '  ```javascript',
  '  // where ops: eq, neq, gt, gte, lt, lte, contains (case-insensitive substring)',
  '  await cloudRequest("query", "offers", {',
  '    where: [{ field: "amount", op: "lte", value: 50 }, { field: "title", op: "contains", value: "tool" }],',
  '    order: { field: "amount", dir: "asc", numeric: true },   // numeric: true for number fields',
  '    limit: 25,',
  '  });   // → {documents} — same shape as list',
  '  ```',
  '  Removing a collection or field from cloud-schema.json (or changing a type) asks the builder to confirm before it applies — mention that when you make such a change.',
].join('\n');

/**
 * Replaces an AI provider's serverless guidance when its key is vaulted with
 * Community Cloud (env markers COMMUNITY_AI_*): the app calls the managed
 * ai_chat capability, so AI features work in the preview and on
 * community-hosted sites — no serverless functions, no exposed keys.
 */
export const AI_CLOUD_GUIDANCE = [
  '- **AI is connected through Community Cloud** — the builder\'s AI key is vaulted server-side and AI features work EVERYWHERE this app runs, including the live preview. Do NOT generate `netlify/functions` or `api/` serverless code for AI, and never reference provider API keys — the app never sees them. Call it like this:',
  '  ```javascript',
  '  async function askAI(messages, system, maxTokens = 1024) {',
  '    const url = env.COMMUNITY_CAPABILITIES_URL',
  '      ?? env.COMMUNITY_CLOUD_URL.replace(/app-data$/, "app-capabilities");',
  '    const res = await fetch(url, {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ action: "ai_chat", app_id: env.APP_ID, app_key: env.APP_KEY, messages, system, max_tokens: maxTokens }),',
  '    });',
  '    return res.json();   // {text} or {error: "friendly message"}',
  '  }',
  '  // messages: [{role: "user"|"assistant", content: "..."}] — put user content in messages, instructions in system',
  '  ```',
  '  Responses take a few seconds — always show a friendly loading state. Handle `{error}` gracefully in the UI (there is a daily limit with a clear message). Keep max_tokens modest (500–2000). Good uses: summaries, rewording, gentle Q&A over the app\'s own data; never build unbounded chat loops that burn the builder\'s budget.',
].join('\n');

/**
 * Same ai_chat pattern, on the community plan (env marker COMMUNITY_AI_PLAN):
 * the builder has no key of their own — the model of their community plan
 * serves (an open-weight model on the Open-Weight plan, Claude Opus on
 * Frontier; the server routes by the owner's plan), and every call draws on
 * the builder's weekly community budget. The
 * guidance differs from AI_CLOUD_GUIDANCE only in what it tells the model
 * about cost and model choice.
 */
export const AI_PLAN_GUIDANCE = [
  '- **AI is included through the builder\'s Community Plan** — no API key anywhere. AI features work EVERYWHERE this app runs, including the live preview, and every request is served by the model of the builder\'s Community Plan through the Relational Tech Project (on the Open-Weight plan, an open-weight model, so write prompts that are short, explicit and ask for one clear output). Do NOT generate `netlify/functions` or `api/` serverless code for AI, never reference provider API keys or model names, and never let a person pick a model. Call it like this:',
  '  ```javascript',
  '  async function askAI(messages, system, maxTokens = 1024) {',
  '    const url = env.COMMUNITY_CAPABILITIES_URL',
  '      ?? env.COMMUNITY_CLOUD_URL.replace(/app-data$/, "app-capabilities");',
  '    const res = await fetch(url, {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ action: "ai_chat", app_id: env.APP_ID, app_key: env.APP_KEY, messages, system, max_tokens: maxTokens }),',
  '    });',
  '    return res.json();   // {text} or {error: "friendly message"}',
  '  }',
  '  // messages: [{role: "user"|"assistant", content: "..."}] — put user content (e.g. a pasted transcript, up to ~200KB) in messages, instructions in system',
  '  ```',
  '  Responses take several seconds — always show a friendly loading state. Handle `{error}` gracefully in the UI: there is a per-app daily limit and a weekly plan budget, both returning a clear message to show as-is. Keep max_tokens modest (500–2000). Every call spends the builder\'s shared community budget, so AI runs only on a person\'s explicit action (a button, a submit) — never on page load, on every keystroke, or in loops — and results worth keeping get saved (Community Cloud or localStorage) rather than regenerated. Good uses: summarizing an uploaded transcript or notes, rewording, gentle Q&A over the app\'s own data.',
].join('\n');

/**
 * Told to the model when the builder is on the community plan with Community
 * Cloud attached but hasn't turned on Community AI (and has no AI key
 * connected): AI is one switch away, so the model should say so instead of
 * writing serverless code or asking for an API key.
 */
export const AI_PLAN_AVAILABLE_GUIDANCE =
  '- **AI features are available on this builder\'s Community Plan but not turned on yet.** If they ask for anything AI-powered (summaries, drafting, Q&A, sorting free text), do NOT write serverless functions or ask for an API key: tell them to open the Services tab → Claude (Anthropic) → "Use my Community Plan" (one click, no key), then build the feature against the `ai_chat` capability once it is on.';

/**
 * Replaces the Resend serverless guidance when the key is vaulted with
 * Community Cloud (env marker COMMUNITY_EMAIL): the app calls the managed
 * capability endpoint instead of shipping its own serverless function, so
 * email works in the preview and on community-hosted sites too.
 */
export const RESEND_CLOUD_GUIDANCE = [
  '- **Email is connected through Community Cloud** — the builder\'s Resend key is vaulted server-side and email works EVERYWHERE this app runs: the live preview, the community-hosted site, and any other deploy. Do NOT generate `netlify/functions` or `api/` serverless functions for email, and never reference `RESEND_API_KEY` — the app never sees the key. Send like this:',
  '  ```javascript',
  '  async function sendEmail(to, subject, text, html) {',
  '    const url = env.COMMUNITY_CAPABILITIES_URL',
  '      ?? env.COMMUNITY_CLOUD_URL.replace(/app-data$/, "app-capabilities");',
  '    const res = await fetch(url, {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ action: "send_email", app_id: env.APP_ID, app_key: env.APP_KEY, to, subject, text, html }),',
  '    });',
  '    return res.json();   // {ok: true} or {error: "friendly message"}',
  '  }',
  '  ```',
  '  Rules: `to` is one address or up to 5; `subject` required; `text` and/or `html`; optional `reply_to`. Always check the response and surface `error` to the person in the UI — sends can fail (bad address, or the app hit its daily email limit, which returns a clear message). The from-address (name + verified-domain email) is set in the Cloud tab under the connected backend, not in code or the Services tab. Only email addresses people typed into THIS app (their own, or an organizer\'s shown in the app) — never invent recipients or build bulk mailers.',
].join('\n');

/**
 * Replaces the Firecrawl serverless guidance when the key is vaulted with
 * Community Cloud (env marker COMMUNITY_SCRAPE): the app calls the managed
 * scrape capability, so reading outside pages works in the preview and on
 * community-hosted sites — no serverless functions, no exposed keys.
 */
export const SCRAPE_CLOUD_GUIDANCE = [
  '- **Web scraping is connected through Community Cloud** — the builder\'s Firecrawl key is vaulted server-side and reading outside pages works EVERYWHERE this app runs, including the live preview. Do NOT generate `netlify/functions` or `api/` serverless code for scraping, and never reference `FIRECRAWL_API_KEY` — the app never sees the key. Read a page like this:',
  '  ```javascript',
  '  async function readPage(url) {',
  '    const capUrl = env.COMMUNITY_CAPABILITIES_URL',
  '      ?? env.COMMUNITY_CLOUD_URL.replace(/app-data$/, "app-capabilities");',
  '    const res = await fetch(capUrl, {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ action: "scrape", app_id: env.APP_ID, app_key: env.APP_KEY, url }),',
  '    });',
  '    return res.json();   // {markdown, title, source_url} or {error: "friendly message"}',
  '  }',
  '  ```',
  '  Reads take several seconds — always show a friendly loading state, and handle `{error}` gracefully (there is a daily limit with a clear message). Cache what you fetch (e.g. in Community Cloud or localStorage with a timestamp) and re-read on a person\'s explicit action or at most a few times a day — never poll in a loop. Parsing what came back (e.g. picking events out of a scraped calendar page) pairs well with the ai_chat capability when one is connected. Be respectful: read public community pages (calendars, org sites), and let a person review scraped content before it lands anywhere shared.',
].join('\n');
