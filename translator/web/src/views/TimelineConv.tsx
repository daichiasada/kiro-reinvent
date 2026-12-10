import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import type { ConvSession } from '../lib/history';
import { fmtTime } from '../lib/timeline/time';

/** Utterances shown at first and added by each "さらに表示" (long conversations stay light). */
export const CONV_PAGE = 200;

/** Issue #38 item 5: the utterances of one conversation (both languages, who spoke, when). Read-only. */
function ConvUtterances({ conv }: { conv: ConvSession }) {
  const [shown, setShown] = useState(CONV_PAGE);
  const items = conv.items.slice(0, shown);
  return (
    <div className="tl-conv" data-testid="tl-conv">
      <Text size="sm" color="secondary" hasTabularNumbers>{`${fmtTime(conv.startedAt)} から ${conv.items.length} 発話${conv.partner ? ` / 相手: ${conv.partner}` : ''}`}</Text>
      {conv.items.length === 0 && <Text size="sm" color="secondary" data-testid="tl-conv-empty">発話の記録はありません。</Text>}
      <ol className="tl-conv-list">
        {items.map((u, i) => {
          const me = u.lang === 'ja-JP';
          return (
            <li key={`${u.at}-${i}`} className={`tl-utt ${me ? 'me' : 'them'}`} data-testid="tl-utt" data-who={me ? 'me' : 'them'}>
              <Text size="sm" color="secondary" hasTabularNumbers className="tl-utt-meta">{`${fmtTime(u.at)} ${me ? 'あなた (日本語)' : `${conv.partner || '相手'} (英語)`}`}</Text>
              <Text weight="semibold" textWrap="pretty" className="tl-utt-orig">{u.original}</Text>
              <Text size="sm" color="secondary" textWrap="pretty" className="tl-utt-tr">{u.translated || '(翻訳できませんでした)'}</Text>
            </li>
          );
        })}
      </ol>
      {conv.items.length > shown && (
        <Button label={`さらに表示 (残り ${conv.items.length - shown} 件)`} onClick={() => setShown((n) => n + CONV_PAGE)} data-testid="tl-conv-more" />
      )}
    </div>
  );
}

/** Detail body for a conversation item, or a translate-mode item (its conversations in time order). */
export function ConvBody({ convIds, convs }: { convIds: string[]; convs: Map<string, ConvSession> }) {
  const list = convIds.map((id) => convs.get(id)).filter((c): c is ConvSession => !!c).toSorted((a, b) => a.startedAt - b.startedAt);
  if (list.length === 0) return null;
  return (
    <section className="tl-section" aria-label="会話の内容" data-testid="tl-conv-body">
      <Heading level={4}>会話の内容</Heading>
      {list.map((c) => <ConvUtterances key={c.id} conv={c} />)}
    </section>
  );
}
