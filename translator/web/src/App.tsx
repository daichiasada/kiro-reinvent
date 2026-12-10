import { maybeAutoBackup } from './lib/backup';
import { purgeExpired } from './lib/trash';
import { RELOAD_MESSAGE } from './lib/db';
import { Authenticator } from '@aws-amplify/ui-react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { lazy, Suspense, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { resumeSharing } from './lib/geoShare';
import { ConversationView } from './views/ConversationView';
import { GOTO_EVENT, setFloorRequest } from './lib/events';
import { VENUES } from './lib/venues';
import { AppIcon, type IconKey } from './ui/icons';
import { authComponents } from './ui/AuthBrand';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { DesktopShell } from './ui/DesktopShell';
import { useDesktop } from './lib/useDesktop';
import { VStack } from '@astryxdesign/core/Stack';

// Only the conversation tab is needed for first paint. Every other view loads when its tab opens
// (MapLibre and the Astryx pieces used only there stay out of the initial download).
const MapView = lazy(() => import('./views/MapView').then((m) => ({ default: m.MapView })));
const EventsView = lazy(() => import('./views/EventsView').then((m) => ({ default: m.EventsView })));
const CameraView = lazy(() => import('./views/CameraView').then((m) => ({ default: m.CameraView })));
const CaptionsView = lazy(() => import('./views/CaptionsView').then((m) => ({ default: m.CaptionsView })));
const AskView = lazy(() => import('./views/AskView').then((m) => ({ default: m.AskView })));
const MemoView = lazy(() => import('./views/MemoView').then((m) => ({ default: m.MemoView })));
const TimelineView = lazy(() => import('./views/TimelineView').then((m) => ({ default: m.TimelineView })));
const HandsOnView = lazy(() => import('./views/HandsOnView').then((m) => ({ default: m.HandsOnView })));
const DataView = lazy(() => import('./views/DataView').then((m) => ({ default: m.DataView })));

// Primary tabs sit in the bottom bar; "more" tabs open from the その他 sheet.
const TABS = [
  { id: 'events', icon: 'ticket', label: 'イベント', group: 'primary', View: EventsView },
  { id: 'conv', icon: 'chat', label: '会話', group: 'primary', View: ConversationView },
  { id: 'cam', icon: 'camera', label: 'カメラ', group: 'primary', View: CameraView },
  { id: 'memo', icon: 'notebook', label: 'メモ', group: 'primary', View: MemoView },
  { id: 'map', icon: 'pin', label: '位置', group: 'more', View: MapView },
  { id: 'timeline', icon: 'timeline', label: 'タイムライン', group: 'more', View: TimelineView },
  { id: 'subs', icon: 'captions', label: '字幕', group: 'more', View: CaptionsView },
  { id: 'ask', icon: 'search', label: '質問', group: 'more', View: AskView },
  { id: 'handson', icon: 'monitor', label: 'ハンズオン', group: 'more', View: HandsOnView },
  { id: 'data', icon: 'database', label: 'データ管理', group: 'more', View: DataView },
] as const satisfies ReadonlyArray<{ id: string; icon: IconKey; label: string; group: 'primary' | 'more'; View: unknown }>;

type TabId = (typeof TABS)[number]['id'];
const PRIMARY = TABS.filter((t) => t.group === 'primary');
const MORE = TABS.filter((t) => t.group === 'more');

export function App() {
  return (
    <Authenticator hideSignUp components={authComponents}>
      {({ signOut, user }) => <Shell onSignOut={signOut} account={user?.signInDetails?.loginId} />}
    </Authenticator>
  );
}

/**
 * Optional deep link, e.g. from re:Voice: /?tab=map&venue=venetian&floor=2. Read once; without
 * a known tab the app starts on 会話 as always. A floor request goes through the same
 * sessionStorage hand-off the イベント tab uses.
 */
function initialTab(): TabId {
  const q = new URLSearchParams(location.search);
  const tab = q.get('tab');
  if (!tab || !TABS.some((t) => t.id === tab)) return 'conv';
  const venue = q.get('venue');
  const floor = q.get('floor');
  if (tab === 'map' && venue && VENUES.some((v) => v.id === venue)) {
    setFloorRequest(venue, floor && /^-?\d{1,2}$/.test(floor) ? Number(floor) : undefined);
  }
  return tab as TabId;
}

function Shell({ onSignOut, account }: { onSignOut?: () => void; account?: string }) {
  const [tab, setTab] = useState<TabId>(initialTab);
  // Drop the deep-link query so a reload or a shared URL does not repeat it.
  useEffect(() => {
    if (new URLSearchParams(location.search).has('tab')) history.replaceState(history.state, '', location.pathname + location.hash);
  }, []);
  const desktop = useDesktop();
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const [needReload, setNeedReload] = useState(false);
  useEffect(() => {
    const on = () => setNeedReload(true);
    window.addEventListener('db-reload-needed', on);
    return () => window.removeEventListener('db-reload-needed', on);
  }, []);
  const current = TABS.find((t) => t.id === tab)!;
  const { View } = current;
  const inMore = current.group === 'more';
  // Location sharing runs app-wide (any tab) once the user has turned it on.
  useEffect(() => resumeSharing(), []);
  // Opt-in cloud backup, at most every 12 hours; silent when off or when it fails.
  useEffect(() => { void maybeAutoBackup(); }, []);
  useEffect(() => { void purgeExpired(); }, []); // trash rows past their purge time (7 days); only here, never in the background
  // Other views (イベント) can ask to switch tabs, e.g. to open a venue's floor map.
  useEffect(() => {
    const go = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (TABS.some((t) => t.id === id)) setTab(id as TabId);
    };
    window.addEventListener(GOTO_EVENT, go);
    return () => window.removeEventListener(GOTO_EVENT, go);
  }, []);
  // View Transitions API with a plain fallback; skipped when the user prefers reduced motion.
  const switchTab = (id: TabId) => {
    setMoreOpen(false);
    const vt = document.startViewTransition?.bind(document);
    if (!vt || matchMedia('(prefers-reduced-motion: reduce)').matches) return setTab(id);
    vt(() => flushSync(() => setTab(id)));
  };
  const signOutDialog = (
    <>
    <AlertDialog
      isOpen={needReload}
      onOpenChange={() => undefined}
      title={RELOAD_MESSAGE}
      description="別のタブで新しい版が開かれました。このまま使うと保存できないことがあります。"
      actionLabel="再読み込み"
      cancelLabel="閉じる"
      onAction={() => location.reload()}
    />
    <AlertDialog
      isOpen={confirmOut}
      onOpenChange={setConfirmOut}
      title="サインアウトしますか?"
      description="このアカウントからサインアウトします。もう一度使うにはサインインが必要です。"
      actionLabel="サインアウト"
      cancelLabel="キャンセル"
      onAction={() => { setConfirmOut(false); onSignOut?.(); }}
    />
    </>
  );
  if (desktop) {
    return (
      <>
        <DesktopShell tabs={TABS} tab={tab} onTab={(id) => switchTab(id as TabId)} account={account} onSignOut={() => setConfirmOut(true)}>
          {/* Only the active view is mounted, as on the phone. */}
          <VStack as="section" className="view desk-view" aria-label={current.label}>
            <ErrorBoundary key={tab} canRetry>
              <Suspense fallback={<p className="empty"><Spinner label="読み込み中" /></p>}>
                <View />
              </Suspense>
            </ErrorBoundary>
          </VStack>
        </DesktopShell>
        {signOutDialog}
      </>
    );
  }
  return (
    <div className="app">
      {inMore && (
        <header className="page-title">
          <AppIcon name={current.icon} size={20} color="accent" />
          <Heading level={1} weight="semibold">{current.label}</Heading>
        </header>
      )}
      {/* Only the active view is mounted, so leaving a tab releases the mic/camera. */}
      <main className="view">
        <ErrorBoundary key={tab} canRetry>
          <Suspense fallback={<p className="empty"><Spinner label="読み込み中" /></p>}>
            <View />
          </Suspense>
        </ErrorBoundary>
      </main>
      <nav className="tabbar" aria-label="メインメニュー">
        {PRIMARY.map((t) => (
          <button
            key={t.id}
            type="button"
            className="tabbar-item"
            data-testid={`nav-${t.id}`}
            aria-label={t.label}
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => switchTab(t.id)}
          >
            <AppIcon name={t.icon} size={24} />
            <Text size="xsm" weight="medium" color="inherit">{t.label}</Text>
          </button>
        ))}
        <button
          type="button"
          className="tabbar-item"
          data-testid="nav-more"
          aria-label={inMore ? `その他 (${current.label})` : 'その他'}
          aria-current={inMore ? 'page' : undefined}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen(true)}
        >
          <AppIcon name="more" size={24} />
          <Text size="xsm" weight="medium" color="inherit">その他</Text>
        </button>
      </nav>
      <BottomSheet isOpen={moreOpen} onOpenChange={setMoreOpen} label="その他のメニュー" height="hug" padding={2}>
        <List density="spacious" hasDividers={false}>
          {MORE.map((t) => (
            <ListItem
              key={t.id}
              label={t.label}
              startContent={<AppIcon name={t.icon} size={24} />}
              isSelected={tab === t.id}
              onClick={() => switchTab(t.id)}
              data-testid={`nav-${t.id}`}
            />
          ))}
        </List>
        <Divider />
        <List density="spacious">
          <ListItem
            label="サインアウト"
            description={account}
            startContent={<AppIcon name="signOut" size={24} />}
            onClick={() => { setMoreOpen(false); setConfirmOut(true); }}
            data-testid="nav-signout"
          />
        </List>
      </BottomSheet>
      {signOutDialog}
    </div>
  );
}
