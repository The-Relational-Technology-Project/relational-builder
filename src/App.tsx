import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ProviderSettings } from '@/components/ProviderSettings';
import { ChatPanel } from '@/components/Chat/ChatPanel';
import { ResizableLayout } from '@/components/ResizableLayout';
import { ShareMenu } from '@/components/ShareMenu';
import { ContributeButton } from '@/components/ContributeDialog';
import { CodeSync } from '@/components/CodeSync';
import { useProviderStore } from '@/store/provider-store';
import { useProjectStore } from '@/store/project-store';
import { useChatStore } from '@/store/chat-store';
import { useKnowledgeStore } from '@/store/knowledge-store';
import { useAuthStore, cloudEnabled } from '@/store/auth-store';
import { useCommunityStore } from '@/store/community-store';
import { useStudioStore } from '@/store/studio-store';
import { useUIStore, initRouting } from '@/store/ui-store';
import { BuilderOnboarding } from '@/components/BuilderOnboarding';
import { initCloudSync } from '@/cloud/sync';
import { AccountMenu, SignInDialogHost } from '@/components/AccountMenu';
import { handlePromptDeepLink } from '@/cloud/prompts';
import { initLocalAutosave } from '@/project/local-projects';
import { initAutoSync } from '@/project/auto-sync';
import { ThemeToggle } from '@/components/ThemeToggle';
import { RBMark } from '@/components/RBMark';
import { MainNav } from '@/components/MainNav';
import { useCurrentProjectName } from '@/lib/use-project-name';
import { ProjectMenu } from '@/components/ProjectMenu';
import { HistoryToggle } from '@/components/HistoryToggle';
import { InviteBanner } from '@/components/InviteBanner';
import { EventJoinBanner } from '@/components/EventJoinBanner';

import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import { Home, MessageSquare, PanelsTopLeft, Menu, X, ArrowLeft, FolderOpen, LayoutGrid } from 'lucide-react';

// The full-width pages and the workspace panel load on demand — the builder
// shell (chat, header, nav) stays in the initial chunk, everything else
// splits out. RightPanel matters most: it carries both preview engines
// (Sandpack and the esbuild bundler), which nobody needs to download to
// read the landing page or send a first message.
const RightPanel = lazy(() => import('@/components/RightPanel').then(m => ({ default: m.RightPanel })));
const HomePage = lazy(() => import('@/components/HomePage').then(m => ({ default: m.HomePage })));
const ProjectsPage = lazy(() => import('@/components/ProjectsPage').then(m => ({ default: m.ProjectsPage })));
const ConnectionsPage = lazy(() => import('@/components/ConnectionsPage').then(m => ({ default: m.ConnectionsPage })));
const ProfilePage = lazy(() => import('@/components/ProfilePage').then(m => ({ default: m.ProfilePage })));
const StewardPage = lazy(() => import('@/components/StewardPage').then(m => ({ default: m.StewardPage })));
const StudioAdminPage = lazy(() => import('@/components/StudioAdminPage').then(m => ({ default: m.StudioAdminPage })));
const EventAdminPage = lazy(() => import('@/components/EventAdminPage').then(m => ({ default: m.EventAdminPage })));
const CommonsGallery = lazy(() => import('@/components/CommonsGallery').then(m => ({ default: m.CommonsGallery })));
const DreamRecorderPage = lazy(() => import('@/components/DreamRecorderPage').then(m => ({ default: m.DreamRecorderPage })));

/** Calm centered loader for a lazy page or panel arriving */
function LazyFallback() {
  return (
    <div className="h-full flex items-center justify-center text-muted-foreground">
      <Loader2 className="size-5 animate-spin" />
    </div>
  );
}

/** True below the md breakpoint — drives the stacked mobile layout */
/**
 * The landing footer's essentials, inside the app for signed-in builders —
 * Privacy & Terms and Contact stay one tap away (the #privacy / #contact
 * pages win over the app shell, signed in or not).
 */
function AppFooter() {
  return (
    <footer className="shrink-0 border-t px-4 py-2 text-center text-xs text-muted-foreground">
      Made with care for neighbors everywhere ·{' '}
      <a href="#privacy" className="underline underline-offset-2 hover:text-foreground">
        Privacy &amp; Terms
      </a>
      {' '}·{' '}
      <a href="#contact" className="underline underline-offset-2 hover:text-foreground">
        Contact
      </a>
    </footer>
  );
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia('(max-width: 767px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

function App() {
  const refreshModels = useProviderStore(s => s.refreshModels);

  const loadKnowledge = useKnowledgeStore(s => s.loadAll);
  const initAuth = useAuthStore(s => s.init);

  useEffect(() => {
    refreshModels();
    loadKnowledge();
    initAuth();
    initCloudSync();
    useCommunityStore.getState().init();
    useStudioStore.getState().init();
    initLocalAutosave();
    // A connected repo keeps itself up to date — no push to remember
    initAutoSync();
    // The address bar decides which page is showing, and back/forward work
    initRouting();
    // Shared build prompts arrive by link, ready to send
    void handlePromptDeepLink();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A file dropped anywhere but a real drop target (the chat composer)
  // must never navigate the whole builder away to the image. Real targets
  // claim their events first (preventDefault marks them), so this only
  // catches the misses.
  useEffect(() => {
    function guard(e: DragEvent) {
      if (e.defaultPrevented) return;
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (e.type === 'dragover') e.dataTransfer.dropEffect = 'none';
    }
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
    };
  }, []);

  const setView = useUIStore(s => s.setView);

  // Focused building mode: start-from actions live on the home state,
  // ship actions appear once there's a project to ship
  // App files only: a data file attached on the empty home composer must not
  // swap the layout out from under the person typing
  const fileCount = useProjectStore(s => s.getAppFileCount());
  const messageCount = useChatStore(s => s.messages.length);
  const hasProject = fileCount > 0 || messageCount > 0;

  // The initial plan stays a full-width, focused conversation — clarifying
  // questions and the plan deserve attention, not an empty preview pane.
  // The split appears the moment building starts (mode flips to build /
  // first files land); after that, later plan chats keep the two panes.
  const chatMode = useChatStore(s => s.mode);
  const planFocus = messageCount > 0 && fileCount === 0 && chatMode === 'plan';

  // First sign-in → the place-grounded builder onboarding
  const authUser = useAuthStore(s => s.user);
  // Theme + model/key settings live in the account menu once someone's signed
  // in. Only when they aren't (or cloud is off) do they need standalone icons.
  const showStandaloneSettings = !(cloudEnabled && authUser);
  const profile = useAuthStore(s => s.profile);
  const profileLoaded = useAuthStore(s => s.profileLoaded);
  const needsOnboarding = !!authUser && profileLoaded && !profile?.profile_completed;
  // The overlay outlives needsOnboarding: saving the profile flips
  // profile_completed mid-flow, but the closing "your invite code" step
  // still deserves its moment — the wizard closes itself via onDone.
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  useEffect(() => {
    if (needsOnboarding) setOnboardingOpen(true);
  }, [needsOnboarding]);

  // Preview-forward split: the artifact being shaped gets the room, the
  // conversation keeps a comfortable reading column. A dragged split
  // persists (see ResizableLayout's storageKey) and wins over these.
  const panels = useMemo(() => [
    { content: <ChatPanel />, defaultSize: 38, minSize: 300 },
    // Its own Suspense boundary: the panel chunk arriving must not blank
    // the conversation next to it
    {
      content: <Suspense fallback={<LazyFallback />}><RightPanel /></Suspense>,
      defaultSize: 62,
      minSize: 350,
    },
  ], []);

  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState<'chat' | 'workspace'>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Which view fills the main area — the builder itself or one of the
  // full-width pages. The header stays put; leaving a page happens through
  // it (project name / wordmark), not per-page close buttons.
  const view = useUIStore(s => s.view);

  // "Project view": a project is open and in front of you. Sync and Share
  // only make sense here.
  const inProject = view === 'builder' && hasProject;
  const projectName = useCurrentProjectName();

  return (
    <div className="h-dvh flex flex-col overflow-x-hidden bg-background text-foreground">
      {onboardingOpen && <BuilderOnboarding onDone={() => setOnboardingOpen(false)} />}
      {/* One sign-in dialog for the whole app. Both headers are always
          mounted (one is CSS-hidden), and a portalled dialog inside each
          opened two stacked copies — so the close button appeared to do
          nothing. Every "Sign in" now just calls promptSignIn(). */}
      <SignInDialogHost />
      {/* An invite link that landed in the wrong account says so here — it
          used to be indistinguishable from a link that did nothing at all */}
      <InviteBanner />
      {/* A room key scanned by someone who already has an account joins
          the event here — the door only handles newcomers */}
      <EventJoinBanner />
      {/* Desktop toolbar */}
      <header className="hidden md:flex items-center justify-between gap-3 px-4 py-2 border-b shrink-0">
        {/* min-w-0 so a long project name compresses the left group instead of
            shoving the right one off the edge — the header used to be two
            shrink-0 groups inside an overflow-hidden parent, which clips
            rather than reflows. */}
        {/* In a project the left side is the project; on a page it's the way
            around. Both live in MainNav. */}
        <MainNav />
        <div className="flex items-center gap-2 shrink-0">
          {/* Sync and Share belong to the project in front of you — on the
              Gallery or your Projects there is nothing here to sync or
              share, so they step out of the way entirely. */}
          {inProject && <CodeSync />}
          {/* Publish, Prompt, preview links, and collaborators live behind
              one Share door — the header's single primary action.
              (Connections moved to the account menu.) */}
          {inProject && <ShareMenu />}
          {/* Giving back is always in reach — a story, a tool, an idea —
              not just at the end of a publish. Same front door as the
              Studio's Contribute button. */}
          <ContributeButton />
          <Separator orientation="vertical" className="h-5" />
          {showStandaloneSettings && <ThemeToggle />}
          <AccountMenu />
          {showStandaloneSettings && <ProviderSettings />}
        </div>
      </header>

      {/* Mobile toolbar: mark · centered project pill · menu (Lovable-calm).
          The action sheet stays mounted (hidden by class) so any dialog a
          row opens survives the sheet closing. */}
      <header className="flex md:hidden items-center gap-2 px-3 py-2 border-b shrink-0">
        {/* Same door as the desktop wordmark: the mark goes Home */}
        <button onClick={() => setView('home')} title="Home" className="shrink-0">
          <RBMark className="size-5" />
        </button>
        <div className="flex-1 flex justify-center min-w-0">
          {/* In the project, the pill is the project's own menu; from a page
              it's the way back to it. */}
          {inProject ? (
            <>
              <ProjectMenu />
              <HistoryToggle />
            </>
          ) : projectName !== null ? (
            <button
              onClick={() => setView('builder')}
              className="inline-flex items-center gap-1.5 max-w-full rounded-full border px-3 py-1 text-xs"
            >
              <ArrowLeft className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate font-medium">{projectName}</span>
            </button>
          ) : (
            <span className="truncate text-xs font-medium">Relational Builder</span>
          )}
        </div>
        <button
          onClick={() => setMobileMenuOpen(o => !o)}
          className="shrink-0 rounded-md p-2 -mr-1 text-muted-foreground hover:text-foreground"
          aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
        >
          {mobileMenuOpen ? <X className="size-4.5" /> : <Menu className="size-4.5" />}
        </button>
      </header>
      <div className={mobileMenuOpen ? 'md:hidden relative z-30' : 'hidden'}>
        <div
          className="fixed inset-0 bg-black/30"
          onClick={() => setMobileMenuOpen(false)}
        />
        <div
          className="absolute left-0 right-0 border-b bg-background shadow-lg px-3 py-3 space-y-3"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Home is where new projects start now — its composer is the door */}
            <Button variant="outline" size="sm" className="h-8 gap-1 text-xs" onClick={() => setView('home')}>
              <Home className="size-3" />
              Home
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => setView('projects')}
            >
              <FolderOpen className="size-3" />
              Your Projects
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => setView('gallery')}
            >
              <LayoutGrid className="size-3" />
              Gallery
            </Button>
            <ContributeButton mobile />
            {inProject && <ShareMenu mobile />}
            {inProject && <CodeSync />}
          </div>
          <div className="flex items-center gap-1.5 pt-1 border-t">
            {showStandaloneSettings && <ThemeToggle />}
            <AccountMenu />
            {showStandaloneSettings && <ProviderSettings />}
          </div>
        </div>
      </div>

      {/* Main content — home gets the full width (nothing to preview yet);
          building gets split panels on desktop, a tab-switched stack on mobile */}
      <main className="flex-1 min-h-0">
        <Suspense fallback={<LazyFallback />}>
        {view === 'home' ? (
          <div className="h-full flex flex-col">
            <div className="flex-1 min-h-0">
              <HomePage />
            </div>
            <AppFooter />
          </div>
        ) : view === 'steward' ? (
          <StewardPage />
        ) : view === 'studio-admin' ? (
          <StudioAdminPage />
        ) : view === 'event-admin' ? (
          <EventAdminPage />
        ) : view === 'connections' ? (
          <ConnectionsPage />
        ) : view === 'profile' ? (
          <ProfilePage />
        ) : view === 'projects' ? (
          <ProjectsPage />
        ) : view === 'gallery' ? (
          <CommonsGallery />
        ) : view === 'dream' ? (
          <DreamRecorderPage />
        ) : !hasProject ? (
          <div className="h-full flex flex-col">
            <div className="flex-1 min-h-0">
              <ChatPanel />
            </div>
            <AppFooter />
          </div>
        ) : planFocus ? (
          <div className="h-full w-full max-w-3xl mx-auto">
            <ChatPanel />
          </div>
        ) : isMobile ? (
          <div className="h-full flex flex-col">
            <div className="flex-1 min-h-0">
              {mobileTab === 'chat' ? (
                <ChatPanel />
              ) : (
                <Suspense fallback={<LazyFallback />}><RightPanel /></Suspense>
              )}
            </div>
            <nav className="flex border-t shrink-0 pb-[env(safe-area-inset-bottom)]" aria-label="Mobile panels">
              <button
                onClick={() => setMobileTab('chat')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors ${
                  mobileTab === 'chat' ? 'text-foreground bg-muted/60' : 'text-muted-foreground'
                }`}
              >
                <MessageSquare className="size-3.5" />
                Chat
              </button>
              <button
                onClick={() => setMobileTab('workspace')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors border-l ${
                  mobileTab === 'workspace' ? 'text-foreground bg-muted/60' : 'text-muted-foreground'
                }`}
              >
                <PanelsTopLeft className="size-3.5" />
                Preview & Files
              </button>
            </nav>
          </div>
        ) : (
          <ResizableLayout panels={panels} storageKey="rb-workspace-split" />
        )}
        </Suspense>
      </main>
    </div>
  );
}

export default App;
