import { AppShell } from '@astryxdesign/core/AppShell';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isBackupConfigured } from '../lib/backup';
import { usage } from '../lib/history';
import { AppIcon, iconComponent, iconEl, type IconKey } from './icons';
import './desktop.css';

export interface DesktopTab { id: string; icon: IconKey; label: string; group: 'primary' | 'more' }

const EMPTY_DISMISSED = 'pcEmptyDismissed';

/** First run on a PC: the browser has no local data yet (memos, histories, timeline, captions). The op log is ignored on purpose. */
async function isLocalEmpty(): Promise<boolean> {
  const u = await usage();
  const k = u.kinds;
  return [k.memo, k.conv, k.cam, k.ask, k.timeline, k.captions].every((x) => x.count === 0);
}

/**
 * Issue #35: desktop app shell. A left sidebar with every tab (the same ids and nav-<id> test ids as the
 * phone's tab bar and その他 sheet), a header with the tab title, and a content frame with a maximum width.
 * Only mounted when useDesktop() is true; the phone UI never renders it.
 */
export function DesktopShell(p: {
  tabs: readonly DesktopTab[];
  tab: string;
  onTab: (id: string) => void;
  account?: string;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const current = p.tabs.find((t) => t.id === p.tab)!;
  const [showEmpty, setShowEmpty] = useState(false);
  const [wantRestore, setWantRestore] = useState(false);
  const known = useRef(false); // true once the store has been seen non-empty: no more scans

  // Re-check on every tab change, so the notice goes away after a restore.
  useEffect(() => {
    if (known.current || !isBackupConfigured() || localStorage.getItem(EMPTY_DISMISSED) === '1') return setShowEmpty(false);
    let alive = true;
    void isLocalEmpty().then((e) => { if (!e) known.current = true; if (alive) setShowEmpty(e); }).catch(() => alive && setShowEmpty(false));
    return () => { alive = false; };
  }, [p.tab]);

  // After the one-click jump, bring the restore button of データ管理 into view and focus it (the view loads lazily).
  useEffect(() => {
    if (!wantRestore || p.tab !== 'data') return;
    const find = () => document.querySelector<HTMLElement>('[data-testid="backup-restore"]');
    const done = (el: HTMLElement) => { el.scrollIntoView({ block: 'center' }); el.focus(); setWantRestore(false); };
    const now = find();
    if (now) return done(now);
    const mo = new MutationObserver(() => { const el = find(); if (el) { mo.disconnect(); done(el); } });
    mo.observe(document.body, { childList: true, subtree: true });
    const t = setTimeout(() => { mo.disconnect(); setWantRestore(false); }, 8000);
    return () => { mo.disconnect(); clearTimeout(t); };
  }, [wantRestore, p.tab]);

  // 1-9 and 0 switch tabs when no field has focus and no modifier key is held.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !/^[0-9]$/.test(e.key)) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest('dialog, [role="dialog"], [role="listbox"], [role="combobox"], [role="textbox"], [role="menu"], [role="slider"]'))) return;
      const t = p.tabs[(Number(e.key) + 9) % 10];
      if (t) p.onTab(t.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p]);

  const restore = () => { setWantRestore(true); p.onTab('data'); };
  const item = (t: DesktopTab) => (
    <SideNavItem
      key={t.id}
      label={t.label}
      size="lg"
      icon={iconComponent(t.icon)}
      isSelected={p.tab === t.id}
      onClick={() => p.onTab(t.id)}
      endContent={<Text size="xsm" color="secondary">{(p.tabs.indexOf(t) + 1) % 10}</Text>}
      data-testid={`nav-${t.id}`}
    />
  );

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          aria-label="メインメニュー"
          header={<SideNavHeading heading="re:Translate" subheading={p.account} icon={<AppIcon name="translate" size={20} color="accent" />} />}
          footer={
            <SideNavItem size="lg" label="サインアウト" icon={iconComponent('signOut')} onClick={p.onSignOut} data-testid="nav-signout" />
          }
        >
          <SideNavSection title="メイン">{p.tabs.filter((t) => t.group === 'primary').map(item)}</SideNavSection>
          <SideNavSection title="ツール">{p.tabs.filter((t) => t.group === 'more').map(item)}</SideNavSection>
        </SideNav>
      }
    >
      <VStack className="desk-frame" height="100%" data-testid="desk-shell">
        <HStack as="header" gap={2} paddingInline={5} paddingBlock={3} className="desk-head">
          <AppIcon name={current.icon} size={24} color="accent" />
          <Heading level={1} weight="semibold" data-testid="desk-title">{current.label}</Heading>
        </HStack>
        {showEmpty && p.tab !== 'data' && (
          <VStack paddingInline={5} paddingBlockEnd={3}>
            <Banner
              status="info"
              title="この PC にはまだデータがありません"
              description="スマホで残したメモ・写真・履歴は、「スマホのバックアップを復元」でこの PC のブラウザの中にコピーされます。スマホ側のデータは変わりません。復元はこの PC にないものを追加するだけで、今あるデータは消しません。先にスマホのデータ管理で「今すぐバックアップ」を実行してください。"
              collapsible={false}
              isDismissable
              dismissLabel="この案内を閉じる"
              onDismiss={() => { localStorage.setItem(EMPTY_DISMISSED, '1'); setShowEmpty(false); }}
              endContent={<Button label="スマホのバックアップを復元" icon={iconEl('database')} variant="primary" onClick={restore} data-testid="pc-empty-restore" />}
              data-testid="pc-empty"
            />
          </VStack>
        )}
        {p.children}
      </VStack>
    </AppShell>
  );
}
