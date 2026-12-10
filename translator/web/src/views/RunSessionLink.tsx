import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { listUserEvents, loadBundled, startMs, endMs, type AppEvent } from '../lib/events';
import { patchOverride } from '../lib/timeline/actions';
import { listOverrides } from '../lib/timeline/locLog';
import { resolveLink, suggestEvents } from '../lib/timeline/sessionLink';
import { loadTitlesJa } from '../lib/timeline/sessions';
import { fmtTime } from '../lib/timeline/time';
import { iconEl } from '../ui/icons';

/**
 * Issue #38 item 5b: the session a captions run belongs to. Shows the automatic guess (labelled 推定) or the owner's
 * choice, and lets the owner pick another session, say "no session", or go back to the guess. The choice is stored as
 * Override.linkEvent on the run's timeline item (`op:<record id>`).
 */
export function RunSessionLink({ runId, start, end, onChanged }: { runId: string; start: number; end: number; onChanged?: () => void | Promise<void> }) {
  const overrideId = `op:${runId}`;
  const [events, setEvents] = useState<AppEvent[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [link, setLink] = useState<string | null | undefined>(undefined);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');

  const reload = useCallback(async () => {
    const [b, u, t, ovs] = await Promise.all([loadBundled(), listUserEvents(), loadTitlesJa(), listOverrides()]);
    setEvents([...b.events, ...u]);
    setTitles(t);
    setLink(ovs.find((o) => o.id === overrideId)?.linkEvent);
    setHidden(new Set(ovs.filter((o) => o.hidden && o.id.startsWith('session:')).map((o) => o.id.slice('session:'.length))));
  }, [overrideId]);
  useEffect(() => { void reload().catch(() => setEvents([])); }, [reload]);

  const run = useMemo(() => ({ start, end }), [start, end]);
  const nameOf = (e: AppEvent) => e.titleJa ?? titles[e.id] ?? e.title;
  const resolved = useMemo(() => (events ? resolveLink(run, link, events, hidden) : null), [events, run, link, hidden]);
  const cands = useMemo(() => (events ? suggestEvents(run, events, q, titles) : []), [events, run, q, titles]);

  const set = async (v: string | null | undefined) => {
    await patchOverride(overrideId, { linkEvent: v });
    setOpen(false);
    setQ('');
    await reload();
    await onChanged?.();
  };
  if (!resolved) return null;
  const e = resolved.event;
  return (
    <section className="tl-section run-link" aria-label="関連付けたセッション" data-testid="run-link">
      <Text size="sm" color="secondary">この字幕のセッション</Text>
      <Text weight="semibold" textWrap="pretty" data-testid="run-link-title">
        {e ? nameOf(e) : link === null ? 'セッションなし' : '見つかりませんでした'}
      </Text>
      {e && resolved.guess && <Text size="sm" color="secondary" data-testid="run-link-guess">推定 (時間の重なりから自動で選んだもの)</Text>}
      {e && <Text size="sm" color="secondary">{`${fmtTime(startMs(e))} - ${fmtTime(endMs(e))}${e.code ? ` / ${e.code}` : ''}`}</Text>}
      <div className="sheet-actions">
        <Button label="セッションを選ぶ" icon={iconEl('search')} onClick={() => setOpen((o) => !o)} data-testid="run-link-pick" />
        {link !== undefined && <Button label="推定に戻す" icon={iconEl('undo')} onClick={() => void set(undefined)} data-testid="run-link-clear" />}
      </div>
      {open && (
        <div className="tl-section" data-testid="run-link-panel">
          <TextInput label="セッションを検索" value={q} onChange={setQ} placeholder="題名またはコード (この日のセッション)" width="100%" data-testid="run-link-search" />
          {cands.map((c) => (
            <Button key={c.id} label={`${fmtTime(startMs(c))} ${nameOf(c)}`} variant={c.id === e?.id ? 'primary' : 'secondary'} onClick={() => void set(c.id)} data-testid="run-link-cand" data-event-id={c.id} />
          ))}
          {cands.length === 0 && <Text size="sm" color="secondary" data-testid="run-link-none">該当するセッションがありません。</Text>}
          <Button label="どのセッションにも付けない" icon={iconEl('eyeOff')} onClick={() => void set(null)} data-testid="run-link-null" />
        </div>
      )}
    </section>
  );
}
