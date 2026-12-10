import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getConfig } from '../config';
import { errorMessage } from '../lib/aws';
import { backupNow, isBackupConfigured, lastBackupAt } from '../lib/backup';
import { run, type Entry } from '../lib/db';
import { fetchDedupeReport, runDedupe, type DedupeGroup, type DedupeMember, type DedupeReport } from '../lib/dedupe';
import { moveToTrash } from '../lib/trash';
import { TRASH_DAYS, sameAsReport, type Fingerprint } from '../lib/trashPlan';
import './DedupePanel.css';

const when = (t: number) => new Date(t).toLocaleString('ja-JP', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const whenBackup = (t: number) => new Date(t).toLocaleString('ja-JP');
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

interface Local { photos: number; unhashed: number; latestAt: number }
async function localState(): Promise<Local> {
  const all = await run<Entry[]>('entries', 'readonly', (s) => s.getAll());
  const ph = all.filter((e) => e.kind === 'photo' && e.photo);
  return { photos: ph.length, unhashed: ph.filter((e) => !e.hash).length, latestAt: ph.reduce((m, e) => Math.max(m, e.at), 0) };
}

/** Error text for the report screen: no backup / offline / 403 / Lambda error are told apart in Japanese. */
function failText(err: unknown): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'オフラインです。ネットワークにつながってから、もう一度お試しください。';
  return errorMessage(err);
}

function Member({ m, keep, url, missing, changed, frozen, selected, lastLeft, onToggle }: { m: DedupeMember; keep: boolean; url?: string; missing: boolean; changed: boolean; frozen: boolean; selected: boolean; lastLeft: boolean; onToggle: (v: boolean) => void }) {
  const time = when(m.takenAt ?? m.at);
  return (
    <li className="dd-member" data-keep={keep} data-testid={`dd-member-${m.id}`}>
      {url ? <img className="dd-thumb" src={url} alt={`${time} の写真`} loading="lazy" decoding="async" /> : (
        <span className="dd-missing" data-testid={`dd-missing-${m.id}`}><Text size="sm" color="secondary">{missing ? 'この端末にありません' : '読み込み中'}</Text></span>
      )}
      <Text size="sm" color="secondary">{`${time} ・ ${kb(m.size)}`}</Text>
      {keep && <Badge label="残す候補" variant="success" />}
      {changed && <Text size="sm" color="secondary" data-testid={`dd-changed-${m.id}`}>報告のあとで変わったため、選べません</Text>}
      <CheckboxInput
        label={selected ? '選択中' : '選ぶ'}
        value={selected}
        isDisabled={missing || changed || frozen || (lastLeft && !selected)}
        onChange={onToggle}
        data-testid={`dd-check-${m.id}`}
      />
    </li>
  );
}

/** 重複した写真を探す (Issue #39 step 7): asks the Lambda to check the latest cloud backup, then shows the candidates. Nothing is deleted or changed. */
export function DedupePanel({ onTrashed }: { onTrashed?: () => void } = {}) {
  const [local, setLocal] = useState<Local | null>(null);
  const [busy, setBusy] = useState<'search' | 'backup' | null>(null);
  const [report, setReport] = useState<DedupeReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noBackup, setNoBackup] = useState(false);
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [sizes, setSizes] = useState<Record<string, Fingerprint>>({});
  const [confirm, setConfirm] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [last, setLast] = useState(lastBackupAt);
  const urlRef = useRef<string[]>([]);
  const showToast = useToast();
  const ok = !!getConfig().dedupeUrl && isBackupConfigured();

  const refresh = useCallback(() => localState().then(setLocal).catch(() => setLocal({ photos: 0, unhashed: 0, latestAt: 0 })), []);
  useEffect(() => void refresh(), [refresh]);
  useEffect(() => () => urlRef.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const loadThumbs = async (rep: DedupeReport) => {
    urlRef.current.forEach((u) => URL.revokeObjectURL(u));
    urlRef.current = [];
    const ids = new Set<string>();
    rep.groups.forEach((g) => g.members.forEach((m) => ids.add(m.id)));
    rep.nearCaption.forEach((g) => g.members.forEach((m) => ids.add(m.id)));
    const out: Record<string, string | null> = {};
    const sz: Record<string, Fingerprint> = {};
    for (const id of ids) {
      const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(id)).catch(() => undefined);
      if (e?.photo) { const u = URL.createObjectURL(e.photo); urlRef.current.push(u); out[id] = u; sz[id] = { size: e.photo.size, sha256: e.hash?.sha256 }; } else out[id] = null;
    }
    setUrls(out);
    setSizes(sz);
    return { out, sz };
  };

  const search = async () => {
    setBusy('search');
    setError(null);
    setNoBackup(false);
    setReport(null);
    setDeleted(false);
    try {
      const r = await runDedupe();
      if (r.status === 'no_backup' || !r.reportKey) {
        setNoBackup(true);
      } else {
        const rep = await fetchDedupeReport(r.reportKey);
        await refresh();
        const { out: have, sz } = await loadThumbs(rep);
        // Preselect the non-kept copies, but only those that are on this device and still the photo the report described.
        setSel(new Set(rep.groups.flatMap((g) => g.members.filter((m) => m.id !== g.keep && have[m.id] && sameAsReport(m, sz[m.id])).map((m) => m.id))));
        setReport(rep);
      }
    } catch (e) {
      setError(failText(e));
    }
    setBusy(null);
  };

  const doBackup = async () => {
    setBusy('backup');
    try {
      const r = await backupNow();
      setLast(r.at);
      showToast({ body: 'バックアップしました。もう一度「重複した写真を探す」を押してください', isAutoHide: true });
      setNoBackup(false);
    } catch (e) {
      showToast({ body: failText(e), type: 'error', isAutoHide: true });
    }
    setBusy(null);
    await refresh();
  };

  if (!ok) return <Text color="secondary" size="sm">この環境では重複写真の検出を使えません。</Text>;

  const allGroups = report ? [...report.groups.map((x) => x.members), ...report.nearCaption.map((x) => x.members)] : [];
  const doTrash = async () => {
    setConfirm(false);
    if (!report) return;
    const expect = Object.fromEntries(allGroups.flat().map((m) => [m.id, { size: m.size, sha256: m.sha256 }]));
    try {
      const r = await moveToTrash(allGroups.map((g) => g.map((m) => m.id)), [...sel], expect);
      setDeleted(true);
      setSel(new Set());
      const skipped = r.blockedGroups + r.changed.length;
      showToast({ body: `${r.moved.length} 枚をごみ箱に移しました。${TRASH_DAYS} 日間は戻せます${skipped ? `(${skipped} 件は安全のため移していません)` : ''}`, isAutoHide: true });
    } catch (e) {
      showToast({ body: failText(e), type: 'error', isAutoHide: true });
    }
    await refresh();
    onTrashed?.();
  };
  const stale = !deleted && !!report && !!local && (local.latestAt > report.backupCreatedAt || local.photos !== report.stats.photos);
  const toggle = (id: string, v: boolean) => setSel((p) => { const n = new Set(p); if (v) n.add(id); else n.delete(id); return n; });
  const renderGroup = (members: DedupeMember[], keep: string | null, key: string, label: string) => {
    // Only copies that are on this device count as left: a copy that exists only in the cloud cannot be kept here.
    const left = members.filter((m) => !sel.has(m.id) && urls[m.id] !== null).length;
    return (
      <VStack gap={1} key={key} data-testid={key}>
        <Heading level={4}>{`${label} (${members.length} 枚)`}</Heading>
        <ul className="dd-members" aria-label={label}>
          {members.map((m) => (
            <Member key={m.id} m={m} keep={m.id === keep} url={urls[m.id] ?? undefined} missing={urls[m.id] === null} changed={m.id in sizes && !sameAsReport(m, sizes[m.id])} frozen={deleted} selected={sel.has(m.id)} lastLeft={left <= 1} onToggle={(v) => toggle(m.id, v)} />
          ))}
        </ul>
      </VStack>
    );
  };
  const g = (x: DedupeGroup, i: number) => renderGroup(x.members, x.keep, `dd-group-${x.kind}-${i}`, x.kind === 'exact' ? '完全に同じ写真' : 'よく似た写真');

  return (
    <VStack gap={2} paddingInline={1} className="dd-root" data-testid="dd-panel">
      <Text size="sm" color="secondary" textWrap="pretty">
        最新のクラウドバックアップを調べて、同じ写真や、よく似た写真を見つけます。選んだ写真は、確認のあと「ごみ箱」に移ります。ごみ箱には 7 日間残り、戻せます。
      </Text>
      {local && local.unhashed > 0 && (
        <Text size="sm" textWrap="pretty" data-testid="dd-unhashed">{`照合データのない写真が ${local.unhashed} 枚あります。先に上の「写真の照合データを作る」を実行し、そのあと「今すぐバックアップ」を押してください。バックアップが照合データを含んでいないと、その写真は調べられません。`}</Text>
      )}
      <Text size="sm" color="secondary" data-testid="dd-last">この端末の最終バックアップ: {last ? whenBackup(last) : 'まだありません'}</Text>
      <HStack gap={2} wrap="wrap">
        <Button label={busy === 'search' ? '調べています…' : '重複した写真を探す'} isDisabled={!!busy} onClick={() => void search()} data-testid="dd-search" />
        {(noBackup || stale) && <Button label={busy === 'backup' ? 'バックアップ中…' : '今すぐバックアップ'} variant="secondary" isDisabled={!!busy} onClick={() => void doBackup()} data-testid="dd-backup" />}
      </HStack>
      {busy === 'search' && <Text size="sm" role="status" data-testid="dd-loading">クラウドのバックアップを調べています。少しお待ちください。</Text>}
      {noBackup && <Text size="sm" role="alert" data-testid="dd-nobackup" textWrap="pretty">クラウドにバックアップがありません。先に「今すぐバックアップ」を押してから、もう一度探してください。</Text>}
      {error && <Text size="sm" role="alert" data-testid="dd-error" textWrap="pretty">{error}</Text>}
      {report && (
        <VStack gap={3} data-testid="dd-report">
          <Text size="sm" data-testid="dd-backup-time" textWrap="pretty">{`調べたバックアップ: ${whenBackup(report.backupCreatedAt)} (写真 ${report.stats.photos} 枚、うち照合データあり ${report.stats.hashed} 枚)`}</Text>
          {stale && <Text size="sm" role="status" data-testid="dd-stale" textWrap="pretty">このバックアップより後に、写真が変わっています。「今すぐバックアップ」を押してから、もう一度探すと最新の結果になります。</Text>}
          {report.stats.unhashed > 0 && <Text size="sm" color="secondary" data-testid="dd-report-unhashed">{`照合データがなく調べられなかった写真: ${report.stats.unhashed} 枚`}</Text>}
          <Text data-testid="dd-counts">{`完全に同じ ${report.stats.exactGroups} 組、よく似た ${report.stats.similarGroups} 組、近い時間に撮った字幕の写真 ${report.stats.nearCaptionGroups} 組`}</Text>
          {!report.groups.length && !report.nearCaption.length && <Text color="secondary" data-testid="dd-none">重複した写真は見つかりませんでした。</Text>}
          {report.groups.map(g)}
          {report.nearCaption.length > 0 && (
            <VStack gap={2} data-testid="dd-near">
              <Heading level={3}>近い時間に撮った字幕の写真</Heading>
              <Text size="sm" color="secondary" textWrap="pretty">続けて撮った別の瞬間かもしれないので、何も選んでいません。見比べて、必要なら選んでください。</Text>
              {report.nearCaption.map((x, i) => renderGroup(x.members, null, `dd-near-${i}`, '近い写真'))}
            </VStack>
          )}
          {deleted && <Text size="sm" role="status" data-testid="dd-stale-deleted" textWrap="pretty">写真を移したので、この結果は古くなりました。もう一度「重複した写真を探す」を押してください。</Text>}
          <Text role="status" data-testid="dd-selected">{`選択中: ${sel.size} 枚`}</Text>
          <Button label="選んだ写真をごみ箱へ移す" variant="destructive" isDisabled={!sel.size || deleted || !!busy} onClick={() => setConfirm(true)} data-testid="dd-trash" />
        </VStack>
      )}
      <AlertDialog
        isOpen={confirm}
        onOpenChange={(o) => !o && setConfirm(false)}
        title={`選んだ ${sel.size} 枚をごみ箱に移しますか?`}
        description={`ごみ箱に ${TRASH_DAYS} 日間残り、データ管理の「ごみ箱」から戻せます。${TRASH_DAYS} 日たち、バックアップ済みのときだけ、アプリを開いたときに完全に消えます。同じ組の写真は、少なくとも 1 枚が必ず残ります。`}
        actionLabel="ごみ箱へ移す"
        cancelLabel="キャンセル"
        onAction={() => void doTrash()}
      />
    </VStack>
  );
}
