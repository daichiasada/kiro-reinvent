import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { errorMessage } from '../lib/aws';
import { photoSize, rotateCaptionPhoto, rotateJpeg, undoRotation, type RotationUndo } from '../lib/captionPhoto';
import { listReports, listEntries } from '../lib/db';
import { toJpeg } from '../lib/image';
import { isPortrait, RANGES, rangeSince } from '../lib/rotateMath';
import { iconEl } from '../ui/icons';
import './talk.css';

interface Cand { id: string; at: number; title: string; now: string; turned: Record<'90' | '-90', string | undefined> }

const when = (at: number) => new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Issue #37: 横向きの写真をまとめて直す. Lists the saved photos that are taller than wide (optionally within a time range) as a
 * thumbnail grid with checkboxes. Nothing is selected by default and nothing is changed until the user picks photos, picks
 * the direction, looks at the preview and confirms. The app does not decide which photos are really sideways: tall pictures
 * are only candidates, the user chooses. Each fixed photo keeps its original (元に戻す); the whole batch can be undone while this
 * screen is open.
 */
export function RotateBatch({ onClose }: { onClose: () => void }) {
  const [range, setRange] = useState<string>('all');
  const [dir, setDir] = useState<'90' | '-90'>('90');
  const [view, setView] = useState<'now' | 'after'>('now');
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [scan, setScan] = useState({ done: 0, total: 0 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [phase, setPhase] = useState<'pick' | 'confirm' | 'running' | 'done'>('pick');
  const [undo, setUndo] = useState<RotationUndo[]>([]);
  const [failed, setFailed] = useState<Cand[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const urls = useRef<string[]>([]);
  const gen = useRef(0);

  // The bottom tab bar would cover the buttons at the bottom; hide it while this screen is open (as the crop screen does).
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.cropOpen = '1';
    return () => { delete root.dataset.cropOpen; };
  }, []);

  const scanPhotos = useCallback(async () => {
    const my = ++gen.current;
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current = [];
    setCands(null);
    setPicked(new Set());
    try {
      const since = rangeSince(range, Date.now());
      const reports = await listReports();
      const all = (await Promise.all(reports.map(async (r) => (await listEntries(r.id)).map((e) => ({ e, title: r.title }))))).flat()
        .filter(({ e }) => e.kind === 'photo' && e.photo && (since === undefined || e.at >= since))
        .sort((a, b) => b.e.at - a.e.at);
      setScan({ done: 0, total: all.length });
      const out: Cand[] = [];
      let done = 0;
      for (const { e, title } of all) {
        if (my !== gen.current) return;
        try {
          const s = await photoSize(e.photo!);
          if (isPortrait(s.w, s.h)) {
            const small = await toJpeg(e.photo!, 240, 0.7);
            const mk = async (turn: 90 | -90) => { const u = URL.createObjectURL(await rotateJpeg(small, turn, 0.7)); urls.current.push(u); return u; };
            const now = URL.createObjectURL(small);
            urls.current.push(now);
            out.push({ id: e.id, at: e.at, title, now, turned: { '90': await mk(90), '-90': await mk(-90) } });
          }
        } catch { /* a photo that cannot be decoded is simply not offered */ }
        setScan({ done: ++done, total: all.length });
      }
      if (my === gen.current) setCands(out);
    } catch (err) {
      if (my === gen.current) { setMsg(errorMessage(err)); setCands([]); }
    }
  }, [range]);
  useEffect(() => { void scanPhotos(); }, [scanPhotos]);
  useEffect(() => () => { gen.current++; urls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const toggle = (id: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });
  const chosen = (cands ?? []).filter((c) => picked.has(c.id));
  const dirLabel = dir === '90' ? '右 (時計回り)' : '左 (反時計回り)';

  const apply = async () => {
    setPhase('running');
    const done: RotationUndo[] = [];
    const bad: Cand[] = [];
    for (const c of chosen) {
      try { done.push(await rotateCaptionPhoto(c.id, dir === '90' ? 90 : -90)); } catch { bad.push(c); }
    }
    setUndo(done);
    setFailed(bad);
    setPhase('done');
  };
  const undoAll = async () => {
    setPhase('running');
    let kept = 0;
    for (const u of [...undo].reverse()) { try { if (!(await undoRotation(u))) kept++; } catch { kept++; } }
    setUndo([]);
    setMsg(kept ? `${kept} 枚は、回転のあとに別の変更があったため、そのままにしました (写真ごとの「元に戻す」で戻せます)` : 'まとめて元に戻しました');
    await scanPhotos();
    setPhase('pick');
  };

  return (
    <VStack className="crop-later-overlay rb-root" gap={3} padding={3} data-testid="rb-root" role="dialog" aria-label="横向きの写真をまとめて直す">
      <HStack align="center" gap={2}>
        <IconButton label="閉じる" icon={iconEl('back')} isDisabled={phase === 'running'} onClick={() => { if (phase !== 'running') onClose(); }} data-testid="rb-close" />
        <Heading level={3}>横向きの写真をまとめて直す</Heading>
      </HStack>
      <VStack className="rb-scroll" gap={3}>
        <Text size="sm" color="secondary" textWrap="pretty">縦長の写真を一覧にしています。向きは自動では判定しません。横向きになっている写真を自分で選んでください。選ぶまで、何も変わりません。</Text>
        {phase === 'done' ? (
          <VStack gap={3}>
            <Banner status={failed.length ? "warning" : "success"} collapsible={false} title={`${undo.length} 枚を回転しました${failed.length ? ` (${failed.length} 枚は回転できませんでした)` : ''}`} data-testid="rb-done" />
            {failed.length > 0 && (
              <VStack gap={1} data-testid="rb-failed">
                <Text size="sm" textWrap="pretty">回転できなかった写真 (別の変更があった可能性があります):</Text>
                <ul className="rb-grid">
                  {failed.map((c) => (
                    <li key={c.id} className="rb-cell" data-testid="rb-failed-cell" data-photo-id={c.id}>
                      <img className="rb-img" src={c.now} alt={`${when(c.at)} の写真 (${c.title})`} draggable={false} />
                      <Text size="sm" color="secondary" hasTabularNumbers>{when(c.at)}</Text>
                    </li>
                  ))}
                </ul>
              </VStack>
            )}
            <Text size="sm" color="secondary" textWrap="pretty">1 枚ずつ戻すときは、メモの写真の「元に戻す」を使います。</Text>
            <HStack gap={2} wrap="wrap">
              {undo.length > 0 && <Button label="まとめて元に戻す" icon={iconEl('undo')} onClick={() => void undoAll()} data-testid="rb-undo-all" />}
              <Button label="閉じる" variant="primary" onClick={onClose} data-testid="rb-done-close" />
            </HStack>
          </VStack>
        ) : (
          <>
            {msg && <Banner status="info" collapsible={false} title={msg} data-testid="rb-msg" />}
            <SegmentedControl label="期間" size="lg" layout="fill" value={range} onChange={(v) => { setMsg(null); setRange(String(v)); }}>
              {RANGES.map((r) => <SegmentedControlItem key={r.key} value={r.key} label={r.key === 'all' ? 'すべての期間' : `直近 ${r.label}`} data-testid={`rb-range-${r.key}`} />)}
            </SegmentedControl>
            <SegmentedControl label="回す向き" size="lg" layout="fill" value={dir} onChange={(v) => setDir(v as '90' | '-90')}>
              <SegmentedControlItem value="90" label="右に回す" icon={iconEl('rotate', 16)} data-testid="rb-dir-right" />
              <SegmentedControlItem value="-90" label="左に回す" icon={iconEl('rotateLeft', 16)} data-testid="rb-dir-left" />
            </SegmentedControl>
            <SegmentedControl label="表示" size="lg" layout="fill" value={view} onChange={(v) => setView(v as 'now' | 'after')}>
              <SegmentedControlItem value="now" label="いまの向き" data-testid="rb-view-now" />
              <SegmentedControlItem value="after" label="回した後 (プレビュー)" data-testid="rb-view-after" />
            </SegmentedControl>
            {!cands && <Spinner label={`写真を調べています ${scan.done}/${scan.total}`} />}
            {cands && cands.length === 0 && <Text color="secondary" data-testid="rb-empty">縦長の写真はありません。</Text>}
            {cands && cands.length > 0 && (
              <>
                <HStack gap={2} align="center" wrap="wrap">
                  <Text size="sm" data-testid="rb-count">{`縦長の写真 ${cands.length} 枚中 ${chosen.length} 枚を選択`}</Text>
                  <Button label="すべて選ぶ" size="sm" variant="secondary" onClick={() => setPicked(new Set(cands.map((c) => c.id)))} data-testid="rb-all" />
                  <Button label="選択を外す" size="sm" variant="secondary" onClick={() => setPicked(new Set())} data-testid="rb-none" />
                </HStack>
                <ul className="rb-grid" data-testid="rb-grid">
                  {cands.map((c) => (
                    <li key={c.id} className="rb-cell" data-testid="rb-cell" data-photo-id={c.id}>
                      <img className="rb-img" src={view === 'after' ? c.turned[dir] : c.now} alt={`${when(c.at)} の写真 (${c.title})`} draggable={false} />
                      <Text size="sm" color="secondary" hasTabularNumbers>{when(c.at)}</Text>
                      <Button label={picked.has(c.id) ? '選択中' : '選ぶ'} icon={picked.has(c.id) ? iconEl('check') : undefined} variant={picked.has(c.id) ? 'primary' : 'secondary'} aria-pressed={picked.has(c.id)} onClick={() => toggle(c.id, !picked.has(c.id))} data-testid="rb-check" />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {phase === 'confirm' && (
              <Banner status="warning" collapsible={false} title={`選んだ ${chosen.length} 枚を${dirLabel}に 90 度回します`} data-testid="rb-confirm">
                <Text size="sm" textWrap="pretty">元の写真は残るので、写真ごとの「元に戻す」で戻せます。選んでいない写真は変わりません。</Text>
                <HStack gap={2} wrap="wrap">
                  <Button label={`${chosen.length} 枚を回す`} variant="primary" onClick={() => void apply()} data-testid="rb-apply" />
                  <Button label="やめる" variant="secondary" onClick={() => setPhase('pick')} data-testid="rb-cancel" />
                </HStack>
              </Banner>
            )}
            {phase === 'running' && <Spinner label="回転しています" />}
          </>
        )}
      </VStack>
      {phase === 'pick' && cands && cands.length > 0 && (
        <Button label={chosen.length ? `選んだ ${chosen.length} 枚を回す…` : '写真を選んでください'} variant="primary" width="100%" isDisabled={!chosen.length} onClick={() => setPhase('confirm')} data-testid="rb-go" />
      )}
    </VStack>
  );
}
