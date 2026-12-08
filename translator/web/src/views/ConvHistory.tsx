import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { generateTitle } from '../lib/convTitle';
import { ensureCurrentReport, newId, saveEntry } from '../lib/db';
import { CONV_MAX_SESSIONS, deleteConvSession, getConvSession, saveConvSession, searchConv, when, type ConvSession } from '../lib/history';
import type { Lang } from '../lib/transcribe';
import { other } from '../lib/translate';
import { speak, stopSpeaking } from '../lib/tts';
import { AppIcon, iconEl } from '../ui/icons';
import { SplitPane } from '../ui/SplitPane';
import { useDesktop } from '../lib/useDesktop';

const LANG_NAME: Record<Lang, string> = { 'ja-JP': '日本語', 'en-US': '英語' };
export const sessionName = (c: ConvSession) => c.title || (c.partner ? `${c.partner} さんとの会話` : `会話 ${when(c.startedAt)}`);

/** 会話 history: saved sessions (final utterances, text only), searchable, re-openable. */
export function ConvHistory(props: { isOpen: boolean; onOpenChange: (o: boolean) => void; onNew: () => void; onDeleted: (id: string) => void }) {
  const desktop = useDesktop();
  const [openId, setOpenId] = useState<string | null>(null);
  // Each opening remounts the list, so titles made in the background and new sessions show up (the sheet stays mounted while closed).
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (props.isOpen) {
      setOpenId(null);
      setOpened((n) => n + 1);
    }
  }, [props.isOpen]);
  const close = (o: boolean) => {
    if (!o) stopSpeaking();
    props.onOpenChange(o);
  };
  return (
    <BottomSheet isOpen={props.isOpen} onOpenChange={close} label="会話の履歴" height="tall">
      {desktop ? (
        <SplitPane
          testId="conv-hist-split"
          listLabel="会話の履歴の一覧"
          placeholder="左の一覧から会話を選ぶと、ここに内容が出ます。"
          list={<SessionList key={opened} selectedId={openId ?? undefined} onOpen={setOpenId} onNew={() => { props.onNew(); close(false); }} />}
          detail={openId ? <SessionDetail key={openId} id={openId} onSaved={() => setOpened((n) => n + 1)} onBack={() => setOpenId(null)} onDeleted={(id) => { setOpenId(null); setOpened((n) => n + 1); props.onDeleted(id); }} /> : null}
        />
      ) : openId ? (
        <SessionDetail id={openId} onBack={() => setOpenId(null)} onDeleted={(id) => { setOpenId(null); props.onDeleted(id); }} />
      ) : (
        <SessionList key={opened} onOpen={setOpenId} onNew={() => { props.onNew(); close(false); }} />
      )}
    </BottomSheet>
  );
}

function SessionList({ onOpen, onNew, selectedId }: { onOpen: (id: string) => void; onNew: () => void; selectedId?: string }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<ConvSession[] | null>(null);
  useEffect(() => {
    let stale = false;
    void searchConv(q).then((l) => !stale && setList(l));
    return () => { stale = true; };
  }, [q]);
  return (
    <div className="sheet-col" data-testid="conv-history">
      <div className="sheet-head">
        <Heading level={3}><span className="with-icon"><AppIcon name="history" size={20} color="accent" />会話の履歴</span></Heading>
        <Button label="新しい会話" icon={iconEl('plus')} onClick={onNew} data-testid="conv-new" />
      </div>
      <span className="with-icon note-lock">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">
          確定した文字だけを、このスマホの中に保存します (音声は保存しません。最新 {CONV_MAX_SESSIONS} 件まで)。
        </Text>
      </span>
      <TextInput type="search" label="会話を検索" isLabelHidden width="100%" value={q} onChange={setQ} placeholder="言葉で検索 (日本語・英語)" startIcon="search" hasClear enterKeyHint="search" data-testid="conv-history-search" />
      {!list && <Spinner label="読み込み中" />}
      {list?.length === 0 && (
        <div className="empty-note" data-testid="conv-history-empty"><Text color="secondary">{q ? '見つかりませんでした。' : '保存された会話はまだありません。'}</Text></div>
      )}
      {!!list?.length && (
        <List hasDividers aria-label="保存した会話">
          {list.map((c) => (
            <ListItem
              key={c.id}
              label={sessionName(c)}
              description={[when(c.startedAt), c.langs.map((l) => LANG_NAME[l]).join('・'), `${c.items.length} 件`, c.items[0]?.original].filter(Boolean).join(' ・ ')}
              startContent={<AppIcon name="chat" size={24} />}
              isSelected={selectedId === c.id}
              onClick={() => onOpen(c.id)}
              data-testid="conv-session"
            />
          ))}
        </List>
      )}
    </div>
  );
}

function SessionDetail({ id, onBack, onDeleted, onSaved }: { id: string; onBack: () => void; onDeleted: (id: string) => void; onSaved?: () => void }) {
  const [c, setC] = useState<ConvSession | null>(null);
  const [naming, setNaming] = useState(false);
  const [title, setTitle] = useState('');
  const [partner, setPartner] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [making, setMaking] = useState(false);
  const showToast = useToast();
  useEffect(() => void getConvSession(id).then((s) => {
    setC(s ?? null);
    setTitle(s?.title ?? '');
    setPartner(s?.partner ?? '');
  }), [id]);

  const saveName = async () => {
    // Re-read so utterances appended while the sheet was open are kept.
    const cur = await getConvSession(id);
    if (!cur) return;
    const t = title.trim() || undefined;
    const next: ConvSession = { ...cur, title: t, titleSource: t ? (t === cur.title ? cur.titleSource : 'user') : undefined, partner: partner.trim() || undefined };
    await saveConvSession(next);
    setC(next);
    setNaming(false);
    onSaved?.();
  };

  // Fills the title field with a fresh summary. Nothing is saved until 名前を保存, so a typed title is never lost silently.
  const remake = async () => {
    if (!c) return;
    setMaking(true);
    try {
      const t = await generateTitle(c.items);
      if (t) setTitle(t);
      else showToast({ body: 'タイトルを作れませんでした。手で入力してください', type: 'error', isAutoHide: true });
    } catch (err) {
      console.warn('title failed', err);
      showToast({ body: 'タイトルを作れませんでした。手で入力してください', type: 'error', isAutoHide: true });
    } finally {
      setMaking(false);
    }
  };

  const toMemo = async () => {
    if (!c) return;
    try {
      const r = await ensureCurrentReport();
      const lines = c.items.map((i) => `${i.lang === 'ja-JP' ? 'あなた' : c.partner || '相手'}: ${i.original}\n(${i.translated || '翻訳できませんでした'})`);
      await saveEntry({ id: newId(), reportId: r.id, at: Date.now(), kind: 'text', text: `[会話] ${sessionName(c)}\n${lines.join('\n')}` });
      showToast({ body: `「${r.title}」に保存しました`, isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
  };

  const remove = async () => {
    setConfirm(false);
    await deleteConvSession(id);
    showToast({ body: '会話を削除しました', isAutoHide: true });
    onDeleted(id);
  };

  return (
    <div className="sheet-col" data-testid="conv-detail">
      <div className="sheet-head">
        <span className="with-icon">
          <IconButton label="一覧に戻る" icon={iconEl('back')} onClick={onBack} data-testid="conv-history-back" />
          <Heading level={3}>{c ? sessionName(c) : '読み込み中'}</Heading>
        </span>
      </div>
      {c && <Text size="sm" color="secondary">{`${when(c.startedAt)} から ${c.items.length} 件`}</Text>}
      {c && (
        <div className="sheet-actions">
          <Button label={c.title ? '名前を変える' : '名前を付ける'} icon={iconEl('edit')} onClick={() => setNaming(!naming)} data-testid="conv-name" />
          <Button label="メモに送る" icon={iconEl('notebook')} onClick={toMemo} data-testid="conv-to-memo" />
          <Button label="削除" icon={iconEl('trash')} variant="destructive" onClick={() => setConfirm(true)} data-testid="conv-delete" />
        </div>
      )}
      {naming && (
        <form className="sheet-col" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
          <TextInput label="相手の名前" width="100%" value={partner} onChange={setPartner} placeholder="例: AWS の Sarah" data-testid="conv-partner" />
          <TextInput label="タイトル" width="100%" value={title} onChange={setTitle} placeholder="例: EXPO の商談" data-testid="conv-title" />
          <Button label={making ? '作成中…' : '要約からタイトルを作る'} icon={iconEl('edit')} onClick={() => void remake()} isDisabled={making} data-testid="conv-title-remake" />
          <Button label="名前を保存" variant="primary" type="submit" data-testid="conv-name-save" />
        </form>
      )}
      {c && (
        <List hasDividers aria-label="会話の内容">
          {c.items.map((i, n) => (
            <ListItem
              key={n}
              align="first-line"
              label={<Text textWrap="pretty">{i.original}</Text>}
              description={<Text size="sm" color="secondary" textWrap="pretty">{`${new Date(i.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} ・ ${i.translated || '(翻訳できませんでした)'}`}</Text>}
              startContent={<AppIcon name={i.lang === 'ja-JP' ? 'mic' : 'users'} size={20} label={i.lang === 'ja-JP' ? 'あなた' : '相手'} />}
              endContent={i.translated ? <IconButton label="読み上げ" icon={iconEl('volume')} onClick={() => speak(i.translated, other(i.lang))} data-testid="conv-line-speak" /> : undefined}
              data-testid="conv-line"
            />
          ))}
        </List>
      )}
      <AlertDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title="この会話を削除しますか?"
        description="履歴からこの会話のすべての文を削除します。メモに送った内容は残ります。"
        actionLabel="削除"
        cancelLabel="キャンセル"
        onAction={remove}
      />
    </div>
  );
}
