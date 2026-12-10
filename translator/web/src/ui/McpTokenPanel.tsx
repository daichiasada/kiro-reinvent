import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { useToast } from '@astryxdesign/core/Toast';
import { useCallback, useEffect, useState } from 'react';
import { getConfig } from '../config';
import { errorMessage } from '../lib/aws';
import { deleteToken, listTokens, mintToken, type McpToken } from '../lib/mcpToken';

const fmt = (t: number) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const expiryText = (t: McpToken) => (t.expiresAt === null ? '期限なし' : t.expiresAt <= Date.now() ? `期限切れ (${fmt(t.expiresAt)})` : `${fmt(t.expiresAt)} まで`);

/** AIツール(MCP)用のトークンの発行・一覧・取り消し。生のトークンは state にだけ置き、保存もログ出力もしない。 */
export function McpTokenPanel() {
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('30');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [confirm, setConfirm] = useState<McpToken | null>(null);
  const showToast = useToast();
  const refresh = useCallback(() => listTokens().then(setTokens).catch((e) => showToast({ body: errorMessage(e), type: 'error', isAutoHide: true })), [showToast]);
  useEffect(() => void refresh(), [refresh]);

  const mint = async () => {
    setBusy(true);
    try {
      setFresh(await mintToken(label, days === 'none' ? undefined : Number(days)));
      setLabel('');
      await refresh();
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (t: McpToken) => {
    setConfirm(null);
    try {
      await deleteToken(t.tokenId);
      showToast({ body: `「${t.label}」を取り消しました`, isAutoHide: true });
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
    await refresh();
  };

  const url = getConfig().mcpUrl!;
  const kiro = fresh ? JSON.stringify({ mcpServers: { retranslate: { url, headers: { Authorization: `Bearer ${fresh}` } } } }, null, 2) : '';
  const claude = fresh ? `claude mcp add --transport http retranslate ${url} --header "Authorization: Bearer ${fresh}"` : '';

  return (
    <>
      <Heading level={3}>AIツール(MCP)用のトークンを発行</Heading>
      <Banner
        status="warning"
        title="旧MCP (バックアップ全体を読む)"
        description="このトークンは最後のクラウドバックアップを直接読むため、非表示にした項目やごみ箱の項目が含まれることがあります。新しい AI 共有 (共有画面の「同期するReadOnly共有(新)」の「AI用アクセス」) は、非表示とごみ箱を除いた共有用データだけを読みます。移行したら、AI ツールの設定からこの旧 MCP を削除してください。"
        collapsible={false}
        data-testid="mcp-legacy-warning"
      />
      <Text color="secondary" textWrap="pretty">Kiro や Claude などの AI ツールから、バックアップした記録を読み取り専用で参照できます。トークンは持っている人なら誰でも読めるので、人に見せないでください。</Text>
      <Banner status="info" title="読み取れる範囲" description="読めるのは最後にとったクラウドバックアップだけで、古いことがあります (自動バックアップは初期設定ではオフです)。「共有に出さない」にした項目や非表示の項目も含みます。写真は文字情報だけで、画像そのものは返しません。なお AWS Quick から使うには、別途 Enterprise のサブスクリプションが必要です。" />
      <TextInput label="名前 (どの AI ツールか)" value={label} onChange={setLabel} width="100%" autoComplete="off" data-testid="mcp-label" />
      <SegmentedControl label="有効期限" layout="fill" value={days} onChange={setDays} data-testid="mcp-expiry">
        <SegmentedControlItem value="30" label="30日" />
        <SegmentedControlItem value="90" label="90日" />
        <SegmentedControlItem value="none" label="期限なし" />
      </SegmentedControl>
      <Button label="トークンを発行" variant="primary" isDisabled={busy} onClick={() => void mint()} data-testid="mcp-mint" />
      {fresh && (
        <VStack gap={2} data-testid="mcp-fresh">
          <Banner status="warning" title="このトークンは今だけ表示されます" description="画面を閉じたり開き直したりすると二度と見られません。下のコピーボタンで、使う AI ツールに貼り付けてください。" />
          <Text weight="bold">トークン</Text>
          <CodeBlock code={fresh} hasLanguageLabel={false} isWrapped width="100%" data-testid="mcp-token" />
          <Text weight="bold">Kiro (.kiro/settings/mcp.json)</Text>
          <CodeBlock code={kiro} language="json" isWrapped width="100%" data-testid="mcp-kiro" />
          <Text weight="bold">Claude Code (ターミナル)</Text>
          <CodeBlock code={claude} language="bash" isWrapped width="100%" data-testid="mcp-claude" />
          <Text size="sm" color="secondary" textWrap="pretty">Claude Desktop や claude.ai のリモートコネクタは、カスタムヘッダーを付けられない版があります。付けられる場合は、URL に {url} を、ヘッダー Authorization に Bearer とトークンを入れてください。</Text>
          <Button label="閉じる (二度と表示されません)" onClick={() => setFresh(null)} data-testid="mcp-fresh-close" />
        </VStack>
      )}
      {tokens && tokens.length > 0 && (
        <List hasDividers aria-label="発行したトークン" data-testid="mcp-list">
          {tokens.map((t) => (
            <ListItem
              key={t.tokenId}
              label={t.label}
              description={<Text size="sm" color="secondary" textWrap="pretty">{`発行 ${fmt(t.createdAt)} ・ ${expiryText(t)} ・ ${t.lastUsedAt ? `最終利用 ${fmt(t.lastUsedAt)}` : '未使用'}`}</Text>}
              endContent={<Button label="取り消す" variant="destructive" onClick={() => setConfirm(t)} data-testid="mcp-revoke" />}
              data-testid="mcp-row"
            />
          ))}
        </List>
      )}
      <AlertDialog
        isOpen={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? `「${confirm.label}」を取り消しますか?` : ''}
        description="このトークンは、すぐに使えなくなります。元に戻せません。"
        actionLabel="取り消す"
        cancelLabel="キャンセル"
        onAction={() => confirm && void revoke(confirm)}
      />
    </>
  );
}
