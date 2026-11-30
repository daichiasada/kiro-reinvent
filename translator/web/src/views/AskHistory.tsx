import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useState } from 'react';
import { ASK_MAX_THREADS, listAskThreads, when, type AskThread } from '../lib/history';
import { AppIcon, iconEl } from '../ui/icons';

/**
 * 質問 history: threads saved on this device. Opening one continues it with its memory;
 * the open thread is deleted from the 質問 toolbar (no nested buttons inside list rows).
 */
export function AskHistory(props: { isOpen: boolean; onOpenChange: (o: boolean) => void; onResume: (t: AskThread) => void; onNew: () => void }) {
  const [list, setList] = useState<AskThread[] | null>(null);
  useEffect(() => {
    if (!props.isOpen) return;
    let stale = false;
    setList(null);
    void listAskThreads().then((l) => !stale && setList(l));
    return () => { stale = true; };
  }, [props.isOpen]);

  return (
    <BottomSheet isOpen={props.isOpen} onOpenChange={props.onOpenChange} label="質問の履歴" height="tall">
      <div className="sheet-col" data-testid="ask-history">
        <div className="sheet-head">
          <Heading level={3}><span className="with-icon"><AppIcon name="history" size={20} color="accent" />質問の履歴</span></Heading>
          <Button label="新しい質問" icon={iconEl('plus')} onClick={() => { props.onNew(); props.onOpenChange(false); }} data-testid="ask-history-new" />
        </div>
        <span className="with-icon note-lock">
          <AppIcon name="lock" size={16} />
          <Text size="sm" color="secondary" textWrap="pretty">
            質問と確認済みの回答を、このスマホの中に保存します (最新 {ASK_MAX_THREADS} 件まで)。開くと、前の会話を覚えたまま続きを質問できます。
          </Text>
        </span>
        {!list && <Spinner label="読み込み中" />}
        {list?.length === 0 && (
          <div className="empty-note" data-testid="ask-history-empty"><Text color="secondary">保存された質問はまだありません。</Text></div>
        )}
        {!!list?.length && (
          <List hasDividers aria-label="保存した質問">
            {list.map((t) => (
              <ListItem
                key={t.id}
                label={t.title}
                description={`${when(t.updatedAt)} ・ ${t.turns.length} 件`}
                startContent={<AppIcon name="chat" size={24} />}
                onClick={() => { props.onResume(t); props.onOpenChange(false); }}
                data-testid="ask-thread"
              />
            ))}
          </List>
        )}
      </div>
    </BottomSheet>
  );
}
