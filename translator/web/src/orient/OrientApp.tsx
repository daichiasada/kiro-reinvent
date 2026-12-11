// TEMPORARY tool (re:Orient, /orient/): finds photos that are sideways or upside down, lets the user fix the verdicts by hand, and
// rotates only the chosen ones through the main app's rotateCaptionPhoto. See translator/PHOTO_ORIENT_TOOL.md (also how to remove it).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { errorMessage } from '../lib/aws';
import { loadPhotoEntry, photoSize, rotateCaptionPhoto, rotateJpeg, undoRotation, type RotationUndo } from '../lib/captionPhoto';
import { listEntries, listReports } from '../lib/db';
import { toJpeg } from '../lib/image';
import { isPortrait, type Turn } from '../lib/rotateMath';
import { askOrientation } from './orientAi';
import { applyRotations, undoBatch, previewStep, CACHE_KEY, defaultSelected, defaultTurn, isUnsure, MAX_PARALLEL, MAX_PER_RUN, pruneCache, readCache, runLimited, turnLeft, turnRight, isFresh, parseRoute, photoHref, neighbors, expectedFor, summarizeSelfCheck, SELF_CHECK_MAX, SELF_CHECK_TURNS, type ScanCache, type ScanRecord } from './orientLogic';
import './orient.css';

interface Item { id: string; rev: number; at: number; portrait: boolean }
type Filter = 'fix' | 'unsure' | 'ok' | 'all';

const when = (at: number) => new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const turnLabel = (t: Turn) => (t === 90 ? '右に90度' : t === 270 ? '左に90度' : t === 180 ? '180度' : '回さない');
const whenFull = (at: number) => new Date(at).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** What the two passes said, in words. No percentage: the confidence is derived from agreement, not reported by the model. */
const verdictText = (r: ScanRecord): string => (isUnsure(r)
  ? (r.passes.includes(null) ? '自信なし (判定できず)' : '自信なし (判定が割れた)')
  : r.turn === 0 ? '問題なし (2回一致)' : `AI: ${turnLabel(r.turn!)} (2回一致)`);
const passLine = (r: ScanRecord, p: number): string => {
  const t = r.passes[p];
  const reason = r.reasons[p] ? ` (${r.reasons[p]})` : '';
  return `${p + 1}回目: ${t === null || t === undefined ? '判定できず' : turnLabel(t)}${reason}`;
};
interface CheckRow { id: string; at: number; applied: Turn; got: Turn | null; failed?: boolean }
const saveCache = (c: ScanCache) => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* storage full: verdicts are simply asked again */ } };

export function OrientApp() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [scope, setScope] = useState<'portrait' | 'all'>('portrait');
  const [filter, setFilter] = useState<Filter>('fix');
  const [cache, setCache] = useState<ScanCache>({});
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [manual, setManual] = useState<Record<string, Turn>>({});
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState(0);
  const [phase, setPhase] = useState<'pick' | 'confirm' | 'running' | 'done'>('pick');
  const [undo, setUndo] = useState<RotationUndo[]>([]);
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const stop = useRef(false);
  const cacheRef = useRef<ScanCache>({});
  const blobsMade = useRef<Set<string>>(new Set());
  const urls = useRef<string[]>([]);
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const scrollY = useRef(0);
  const navIds = useRef<string[] | null>(null);
  const [checkRows, setCheckRows] = useState<CheckRow[] | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // Back to the list: the state above never unmounts, only the scroll position needs putting back.
  useEffect(() => {
    if (route.name !== 'list') return;
    const y = scrollY.current;
    const f = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(f);
  }, [route.name]);

  const load = useCallback(async () => {
    setItems(null);
    try {
      const reports = await listReports();
      const all = (await Promise.all(reports.map((r) => listEntries(r.id)))).flat()
        .filter((e) => e.kind === 'photo' && e.photo)
        .sort((a, b) => b.at - a.at);
      const out: Item[] = [];
      for (const e of all) {
        try { const s = await photoSize(e.photo!); out.push({ id: e.id, rev: e.rev ?? 0, at: e.at, portrait: isPortrait(s.w, s.h) }); } catch { /* not decodable: not offered */ }
      }
      const c = pruneCache(readCache(localStorage.getItem(CACHE_KEY)), out.map((i) => i.id));
      cacheRef.current = c;
      saveCache(c);
      setCache(c);
      setItems(out);
    } catch (err) { setMsg(errorMessage(err)); setItems([]); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => { stop.current = true; urls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const inScope = useMemo(() => (items ?? []).filter((i) => scope === 'all' || i.portrait), [items, scope]);
  const judged = useMemo(() => inScope.filter((i) => isFresh(cache[i.id], i.rev)), [inScope, cache]);
  const pending = inScope.length - judged.length;

  const chosenOf = useCallback((i: Item): Turn => manual[i.id] ?? defaultTurn(cache[i.id]), [manual, cache]);
  const selectedOf = useCallback((i: Item): boolean => sel[i.id] ?? defaultSelected(cache[i.id]), [sel, cache]);
  const shown = useMemo(() => judged.filter((i) => {
    const r = cache[i.id];
    const t = chosenOf(i);
    return filter === 'all' || (filter === 'fix' && t !== 0) || (filter === 'unsure' && isUnsure(r)) || (filter === 'ok' && !isUnsure(r) && t === 0);
  }), [judged, cache, filter, chosenOf]);
  const chosen = judged.filter((i) => selectedOf(i) && chosenOf(i) !== 0);

  const scan = async () => {
    stop.current = false;
    setMsg(null);
    setFailures(0);
    const todo = inScope.filter((i) => !isFresh(cacheRef.current[i.id], i.rev)).length;
    let done = 0;
    let bad = 0;
    setProgress({ done: 0, total: Math.min(todo, MAX_PER_RUN) });
    await runLimited(inScope, cacheRef.current, async (it) => {
      try {
        const e = await loadPhotoEntry(it.id);
        if (!e?.photo) throw new Error('no photo');
        const v = await askOrientation(e.photo);
        cacheRef.current = { ...cacheRef.current, [it.id]: { rev: it.rev, turn: v.turn, confidence: v.confidence, passes: v.passes, reasons: v.reasons } };
        saveCache(cacheRef.current);
        setCache(cacheRef.current);
      } catch { bad++; setFailures(bad); }
      setProgress({ done: ++done, total: Math.min(todo, MAX_PER_RUN) });
    }, MAX_PARALLEL, () => stop.current);
    setProgress(null);
  };

  // Thumbnails of the CURRENT picture for the cells on screen, made one at a time.
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const i of shown) {
        const k = `${i.id}:${i.rev}`;
        if (!live) return;
        if (blobsMade.current.has(k)) continue;
        blobsMade.current.add(k);
        try {
          const e = await loadPhotoEntry(i.id);
          const u = URL.createObjectURL(await toJpeg(e!.photo!, 240, 0.7));
          urls.current.push(u);
          setThumbs((t) => ({ ...t, [k]: u }));
        } catch { /* the cell shows no picture */ }
      }
    })();
    return () => { live = false; };
  }, [shown]);

  // Preview of the corrected result: the thumbnail turned by the chosen turn.
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const i of shown) {
        const t = chosenOf(i);
        const k = `${i.id}:${i.rev}:${t}`;
        const src = thumbs[`${i.id}:${i.rev}`];
        if (!live || t === 0 || !src || previews[k] || blobsMade.current.has(k)) continue;
        blobsMade.current.add(k);
        try {
          const u = URL.createObjectURL(await rotateJpeg(await (await fetch(src)).blob(), previewStep(t), 0.7));
          urls.current.push(u);
          setPreviews((p) => ({ ...p, [k]: u }));
        } catch { /* no preview */ }
      }
    })();
    return () => { live = false; };
  }, [shown, thumbs, chosenOf, previews]);

  const setTurn = (i: Item, t: Turn) => {
    setManual((m) => ({ ...m, [i.id]: t }));
    setSel((s) => ({ ...s, [i.id]: t !== 0 }));
  };

  const apply = async () => {
    setPhase('running');
    const { done, failed: bad } = await applyRotations<RotationUndo>(
      chosen.map((i) => ({ id: i.id, rev: i.rev, turn: chosenOf(i) })),
      { currentRev: async (id) => { const e = await loadPhotoEntry(id); return e ? (e.rev ?? 0) : undefined; }, rotate: rotateCaptionPhoto },
    );
    // Rotated photos are judged again only when asked: their verdicts are dropped.
    const next = { ...cacheRef.current };
    for (const u of done) delete next[u.id];
    cacheRef.current = next;
    saveCache(next);
    setUndo(done);
    setFailedIds(bad);
    setManual({});
    setSel({});
    setPhase('done');
  };
  const undoAll = async () => {
    setPhase('running');
    const kept = await undoBatch(undo, undoRotation);
    setUndo([]);
    setMsg(kept ? `${kept} 枚は、回転のあとに別の変更があったため、そのままにしました (メインのアプリの写真ごとの「元に戻す」で戻せます)` : 'まとめて元に戻しました');
    await load();
    setPhase('pick');
  };
  const backToList = async () => { setPhase('pick'); await load(); };

  // Self-check: known-upright photos are turned by known amounts and judged again. Nothing is written to the photos.
  const eligible = useMemo(() => (items ?? []).filter((i) => { const r = cache[i.id]; return isFresh(r, i.rev) && !isUnsure(r) && r.turn === 0; }).slice(0, SELF_CHECK_MAX), [items, cache]);
  const selfCheck = async () => {
    setChecking(true);
    setCheckRows([]);
    const rows: CheckRow[] = [];
    for (let k = 0; k < eligible.length; k++) {
      const i = eligible[k];
      const applied = SELF_CHECK_TURNS[k % SELF_CHECK_TURNS.length];
      try {
        const e = await loadPhotoEntry(i.id);
        const small = await toJpeg(e!.photo!, 768, 0.7);
        const v = await askOrientation(await rotateJpeg(small, previewStep(applied), 0.7));
        rows.push({ id: i.id, at: i.at, applied, got: isUnsure(v) ? null : v.turn });
      } catch { rows.push({ id: i.id, at: i.at, applied, got: null, failed: true }); }
      setCheckRows([...rows]);
    }
    setChecking(false);
  };
  const summary = checkRows ? summarizeSelfCheck(checkRows) : null;

  return (
    <VStack className="ori-root" gap={3} padding={3} data-testid="ori-root">
      <Heading level={3}>re:Orient (一時ツール)</Heading>
      <Text size="sm" color="secondary" textWrap="pretty" data-testid="ori-note">
        写真の向きを AI で調べて、直すための一時的なツールです。読むのは、このブラウザの IndexedDB「retranslate」の entries にある写真 (kind が photo のもの) だけです。ごみ箱とカメラの撮影履歴は読みません。選んで適用するまで、写真は何も変わりません。
      </Text>
      {route.name === 'photo' ? (
        <OrientDetail
          id={route.id}
          items={items}
          record={(() => { const it = items?.find((x) => x.id === route.id); return it && isFresh(cache[it.id], it.rev) ? cache[it.id] : undefined; })()}
          ids={navIds.current && navIds.current.includes(route.id) ? navIds.current : shown.some((x) => x.id === route.id) ? shown.map((x) => x.id) : [route.id]}
          chosen={(() => { const it = items?.find((x) => x.id === route.id); return manual[route.id] ?? (it && isFresh(cache[it.id], it.rev) ? defaultTurn(cache[it.id]) : 0); })()}
          selected={(() => { const it = items?.find((x) => x.id === route.id); return sel[route.id] ?? (it && isFresh(cache[it.id], it.rev) ? defaultSelected(cache[it.id]) : false); })()}
          onTurn={(t) => { const it = items?.find((x) => x.id === route.id); if (it) setTurn(it, t); }}
          onSelect={(v) => setSel((s) => ({ ...s, [route.id]: v }))}
        />
      ) : phase === 'done' ? (
        <VStack gap={3}>
          <Banner status={failedIds.length ? 'warning' : 'success'} collapsible={false} title={`${undo.length} 枚を回転しました${failedIds.length ? ` (${failedIds.length} 枚は回転できませんでした。読み込み後に変わった写真は回していません)` : ''}`} data-testid="ori-done" />
          <Text size="sm" color="secondary" textWrap="pretty">「まとめて元に戻す」は、この画面を開いている間だけ使えます。閉じたあとは、メインのアプリの写真ごとの「元に戻す」で戻します。</Text>
          <HStack gap={2} wrap="wrap">
            {undo.length > 0 && <Button label="まとめて元に戻す" onClick={() => void undoAll()} data-testid="ori-undo-all" />}
            <Button label="一覧にもどる" variant="primary" onClick={() => void backToList()} data-testid="ori-back" />
          </HStack>
        </VStack>
      ) : (
        <>
          {msg && <Banner status="info" collapsible={false} title={msg} data-testid="ori-msg" />}
          <SegmentedControl label="対象" size="lg" layout="fill" value={scope} onChange={(v) => setScope(v as 'portrait' | 'all')}>
            <SegmentedControlItem value="portrait" label="縦長のみ" data-testid="ori-scope-portrait" />
            <SegmentedControlItem value="all" label="すべての写真" data-testid="ori-scope-all" />
          </SegmentedControl>
          {!items && <Spinner label="写真を読み込んでいます" />}
          {items && (
            <HStack gap={2} align="center" wrap="wrap">
              <Text size="sm" data-testid="ori-counts" hasTabularNumbers>{`対象 ${inScope.length} 枚 / 調べ済み ${judged.length} 枚`}</Text>
              {!progress && <Button label={pending > 0 && judged.length > 0 ? '続きを調べる' : '向きを調べる'} variant="primary" isDisabled={pending === 0 || phase !== 'pick'} onClick={() => void scan()} data-testid="ori-scan" />}
              {progress && <Button label="止める" variant="secondary" onClick={() => { stop.current = true; }} data-testid="ori-stop" />}
              {progress && <Text size="sm" hasTabularNumbers data-testid="ori-progress">{`${progress.done}/${progress.total}`}</Text>}
              {failures > 0 && <Text size="sm" color="secondary" data-testid="ori-failures">{`${failures} 枚は調べられませんでした`}</Text>}
            </HStack>
          )}
          {items && (
            <VStack gap={1} data-testid="ori-selfcheck-box">
              <HStack gap={2} align="center" wrap="wrap">
                <Button label="精度を試す" variant="secondary" isDisabled={!!progress || checking || eligible.length < 1 || phase !== 'pick'} onClick={() => void selfCheck()} data-testid="ori-selfcheck" />
                {checking && <Spinner label="試しています" />}
              </HStack>
              <Text size="sm" color="secondary" textWrap="pretty">{`「問題なし」と判定済みの写真を最大 ${SELF_CHECK_MAX} 枚、わざと回してから AI に判定させ、当たるかを見ます (調べ済みの写真が必要です)。約 12 回 Bedrock を呼びます。選んだ写真が本当に正しい向きであることが前提です。写真は書き換えません。`}</Text>
              {checkRows && checkRows.length > 0 && (
                <table className="ori-table" data-testid="ori-selfcheck-table">
                  <thead><tr><th>日時</th><th>回した向き</th><th>正解</th><th>AI</th><th>結果</th></tr></thead>
                  <tbody>
                    {checkRows.map((x) => (
                      <tr key={x.id}>
                        <td>{when(x.at)}</td><td>{turnLabel(x.applied)}</td><td>{turnLabel(expectedFor(x.applied))}</td>
                        <td>{x.failed ? '失敗' : x.got === null ? '自信なし' : turnLabel(x.got)}</td>
                        <td>{x.got !== null && x.got === expectedFor(x.applied) ? 'OK' : 'NG'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {summary && !checking && <Text size="sm" hasTabularNumbers data-testid="ori-selfcheck-result">{`${summary.right}/${summary.total} 正解 (間違い ${summary.wrong}、自信なし ${summary.unsure})`}</Text>}
            </VStack>
          )}
          {items && pending > MAX_PER_RUN && <Text size="sm" color="secondary">{`1 回に調べるのは最大 ${MAX_PER_RUN} 枚です。残りは「続きを調べる」で調べます。`}</Text>}
          {judged.length > 0 && (
            <>
              <SegmentedControl label="表示" size="lg" layout="fill" value={filter} onChange={(v) => setFilter(v as Filter)}>
                <SegmentedControlItem value="fix" label="要修正" data-testid="ori-tab-fix" />
                <SegmentedControlItem value="unsure" label="自信なし" data-testid="ori-tab-unsure" />
                <SegmentedControlItem value="ok" label="問題なし" data-testid="ori-tab-ok" />
                <SegmentedControlItem value="all" label="すべて" data-testid="ori-tab-all" />
              </SegmentedControl>
              {shown.length === 0 && <Text color="secondary" data-testid="ori-empty">この表示に当てはまる写真はありません。</Text>}
              <ul className="ori-grid" data-testid="ori-grid">
                {shown.map((i) => {
                  const r = cache[i.id];
                  const t = chosenOf(i);
                  const on = selectedOf(i);
                  const cur = thumbs[`${i.id}:${i.rev}`];
                  const after = t === 0 ? cur : previews[`${i.id}:${i.rev}:${t}`];
                  const verdict = verdictText(r);
                  return (
                    <li key={i.id} className="ori-cell" data-testid="ori-cell" data-photo-id={i.id}>
                      <a className="ori-link" href={photoHref(i.id)} aria-label={`${when(i.at)} の写真の詳細を開く`} data-testid="ori-open" onClick={() => { scrollY.current = window.scrollY; navIds.current = shown.map((x) => x.id); }}>
                      <HStack gap={1} className="ori-pair">
                        {cur ? <img className="ori-img" src={cur} alt={`${when(i.at)} の写真 (いま)`} draggable={false} data-testid="ori-now" /> : <Spinner label="読み込み中" />}
                        {after ? <img className="ori-img" src={after} alt={`${when(i.at)} の写真 (直したあと)`} draggable={false} data-testid="ori-after" /> : <Spinner label="準備中" />}
                      </HStack>
                      </a>
                      <Text size="sm" color="secondary" hasTabularNumbers>{`${when(i.at)} ${verdict}`}</Text>
                      <Text size="sm" data-testid="ori-chosen">{`適用: ${turnLabel(t)}`}</Text>
                      <HStack gap={1} wrap="wrap">
                        <Button label="左に回す" size="sm" variant="secondary" onClick={() => setTurn(i, turnLeft(t))} data-testid="ori-left" />
                        <Button label="回さない" size="sm" variant="secondary" onClick={() => setTurn(i, 0)} data-testid="ori-none" />
                        <Button label="右に回す" size="sm" variant="secondary" onClick={() => setTurn(i, turnRight(t))} data-testid="ori-right" />
                        <Button label="180度" size="sm" variant="secondary" onClick={() => setTurn(i, 180)} data-testid="ori-180" />
                      </HStack>
                      <Button label={on ? '選択中' : '選ぶ'} size="sm" variant={on ? 'primary' : 'secondary'} aria-pressed={on} onClick={() => setSel((s) => ({ ...s, [i.id]: !on }))} data-testid="ori-check" />
                    </li>
                  );
                })}
              </ul>
              {phase === 'confirm' && (
                <Banner status="warning" collapsible={false} title={`選んだ ${chosen.length} 枚を、それぞれ表示の向きに回します`} data-testid="ori-confirm">
                  <Text size="sm" textWrap="pretty">元の写真は残るので、メインのアプリの写真ごとの「元に戻す」で戻せます。選んでいない写真は変わりません。</Text>
                  <HStack gap={2} wrap="wrap">
                    <Button label={`${chosen.length} 枚を回す`} variant="primary" onClick={() => void apply()} data-testid="ori-apply" />
                    <Button label="やめる" variant="secondary" onClick={() => setPhase('pick')} data-testid="ori-cancel" />
                  </HStack>
                </Banner>
              )}
              {phase === 'running' && <Spinner label="回転しています" />}
              {phase === 'pick' && (
                <Button label={chosen.length ? `選んだ ${chosen.length} 枚に適用…` : '回す写真を選んでください'} variant="primary" width="100%" isDisabled={!chosen.length || !!progress} onClick={() => setPhase('confirm')} data-testid="ori-go" />
              )}
            </>
          )}
        </>
      )}
    </VStack>
  );
}

interface DetailProps {
  id: string;
  items: Item[] | null;
  record: ScanRecord | undefined;
  ids: string[];
  chosen: Turn;
  selected: boolean;
  onTurn: (t: Turn) => void;
  onSelect: (v: boolean) => void;
}

/** Detail page (#/photo/<id>): the large photo, the large corrected preview (same step as apply), the verdict with both passes' reasons, manual turns. */
function OrientDetail({ id, items, record, ids, chosen, selected, onTurn, onSelect }: DetailProps) {
  const item = items?.find((x) => x.id === id);
  const [big, setBig] = useState<Blob | null>(null);
  const [nowUrl, setNowUrl] = useState<string | null>(null);
  const [afterUrl, setAfterUrl] = useState<string | null>(null);
  const rev = item?.rev;
  useEffect(() => {
    let live = true;
    setBig(null);
    if (rev === undefined) return;
    void (async () => {
      try { const e = await loadPhotoEntry(id); const b = await toJpeg(e!.photo!, 1200, 0.85); if (live) setBig(b); } catch { /* no picture */ }
    })();
    return () => { live = false; };
  }, [id, rev]);
  useEffect(() => {
    if (!big) { setNowUrl(null); return; }
    const u = URL.createObjectURL(big);
    setNowUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [big]);
  useEffect(() => {
    if (!big || chosen === 0) { setAfterUrl(null); return; }
    let live = true;
    let u: string | null = null;
    void (async () => {
      try { const b = await rotateJpeg(big, previewStep(chosen), 0.85); if (!live) return; u = URL.createObjectURL(b); setAfterUrl(u); } catch { /* no preview */ }
    })();
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [big, chosen]);

  const back = <a className="ori-link" href="#/" data-testid="ori-d-back">← 一覧にもどる</a>;
  if (!items) return <VStack gap={2}>{back}<Spinner label="写真を読み込んでいます" /></VStack>;
  if (!item) return <VStack gap={2}>{back}<Text data-testid="ori-d-missing">この写真は見つかりません</Text></VStack>;
  const n = neighbors(ids, id);
  return (
    <VStack gap={3} data-testid="ori-detail" data-photo-id={id}>
      <HStack gap={3} align="center" wrap="wrap">
        {back}
        {n.prev ? <a className="ori-link" href={photoHref(n.prev)} data-testid="ori-d-prev">← 前の写真</a> : <Text size="sm" color="secondary">← 前の写真</Text>}
        {n.next ? <a className="ori-link" href={photoHref(n.next)} data-testid="ori-d-next">次の写真 →</a> : <Text size="sm" color="secondary">次の写真 →</Text>}
        {n.index >= 0 && <Text size="sm" color="secondary" hasTabularNumbers>{`${n.index + 1}/${n.total}`}</Text>}
      </HStack>
      <Text data-testid="ori-d-date" hasTabularNumbers>{whenFull(item.at)}</Text>
      <div className="ori-detail-grid">
        <VStack gap={1}>
          <Text size="sm" color="secondary">いま</Text>
          {nowUrl ? <img className="ori-big" src={nowUrl} alt={`${whenFull(item.at)} の写真 (いま)`} draggable={false} data-testid="ori-d-now" /> : <Spinner label="読み込み中" />}
        </VStack>
        <VStack gap={1}>
          <Text size="sm" color="secondary">直したあと</Text>
          {chosen === 0 ? <Text data-testid="ori-d-same">そのまま</Text> : afterUrl ? <img className="ori-big" src={afterUrl} alt={`${whenFull(item.at)} の写真 (直したあと)`} draggable={false} data-testid="ori-d-after" /> : <Spinner label="準備中" />}
        </VStack>
      </div>
      {record ? (
        <VStack gap={1} data-testid="ori-d-verdict">
          <Text>{verdictText(record)}</Text>
          <Text size="sm" color="secondary">{`AI の判定: ${record.turn === null ? '決められず' : turnLabel(record.turn)}`}</Text>
          {record.passes.map((_, p) => <Text key={p} size="sm" color="secondary" textWrap="pretty">{passLine(record, p)}</Text>)}
        </VStack>
      ) : <Text color="secondary" data-testid="ori-d-nojudge">まだ調べていません</Text>}
      <Text data-testid="ori-d-chosen">{`適用: ${turnLabel(chosen)}`}</Text>
      <HStack gap={1} wrap="wrap">
        <Button label="左に回す" variant="secondary" onClick={() => onTurn(turnLeft(chosen))} data-testid="ori-d-left" />
        <Button label="回さない" variant="secondary" onClick={() => onTurn(0)} data-testid="ori-d-none" />
        <Button label="右に回す" variant="secondary" onClick={() => onTurn(turnRight(chosen))} data-testid="ori-d-right" />
        <Button label="180度回す" variant="secondary" onClick={() => onTurn(180)} data-testid="ori-d-180" />
      </HStack>
      <Button label={selected ? '選択中' : '選ぶ'} variant={selected ? 'primary' : 'secondary'} aria-pressed={selected} onClick={() => onSelect(!selected)} data-testid="ori-d-check" />
    </VStack>
  );
}
