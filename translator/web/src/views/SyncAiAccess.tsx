import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { AI_LABEL_MAX, aiIndexUrl, claudeCommand, isAiConfigured, kiroConfig, listAiTokens, mcpShareEndpoint, mintAiToken, revokeAiToken, type AiToken } from '../lib/shareSync/aiToken';

const when = (t?: number | null) => (t ? new Date(t).toLocaleString('ja-JP') : 'なし');

/**
 * AI用アクセス of one synced share: tokens separate from the human passcode, revocable and expirable on their own. The raw token
 * is shown once, right after minting. The AI URL contains the token, so it is a secret (AI_ACCESS.md).
 */
export function SyncAiAccess({ shareId }: { shareId: string }) {
  const [tokens, setTokens] = useState<AiToken[] | null>(null);
  const [label, setLabel] = useState('');
  const [expiry, setExpiry] = useState<'7' | '30' | 'none'>('30');
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const showToast = useToast();
  const refresh = useCallback(() => { listAiTokens(shareId).then(setTokens, (e) => { setTokens([]); setErr(errorMessage(e)); }); }, [shareId]);
  useEffect(() => { refresh(); }, [refresh]);
  if (!isAiConfigured()) return null;

  const mint = async () => {
    setBusy(true);
    setErr(null);
    try {
      setFresh(await mintAiToken(shareId, label, expiry === 'none' ? undefined : Number(expiry)));
      setLabel('');
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); refresh(); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast({ body: 'コピーしました', isAutoHide: true }); } catch { setErr('コピーできませんでした'); }
  };
  const revoke = async (t: AiToken) => {
    try { await revokeAiToken(t.tokenId); showToast({ body: 'AI 用のトークンを取り消しました。共有は残ります', isAutoHide: true }); } catch (e) { setErr(errorMessage(e)); }
    refresh();
  };
  const endpoint = mcpShareEndpoint();

  return (
    <section data-testid="tl-sync-ai">
      <Heading level={5}>AI用アクセス</Heading>
      <Text size="sm" color="secondary" textWrap="pretty">人間の共有のパスコードとは別の、AI 専用のトークンです。AI は共有と同じ内容 (最後の同期時点、非表示とごみ箱を除く) を読み取り専用で読めます。Markdown に画像は含まれません。MCP では get_photo で、縮小した写真を1枚ずつ取得できます。</Text>
      {err && <Banner status="error" title={err} collapsible={false} />}
      <TextInput label={`名前 (例: Kiro。${AI_LABEL_MAX} 文字まで)`} value={label} onChange={setLabel} width="100%" data-testid="tl-sync-ai-label" />
      <SegmentedControl label="有効期限" value={expiry} onChange={(v) => setExpiry(v as typeof expiry)}>
        <SegmentedControlItem value="7" label="7 日" />
        <SegmentedControlItem value="30" label="30 日" />
        <SegmentedControlItem value="none" label="なし" />
      </SegmentedControl>
      <Button label={busy ? '発行中…' : 'AI用トークンを発行'} isDisabled={busy} onClick={mint} data-testid="tl-sync-ai-mint" />
      {fresh && (
        <div data-testid="tl-sync-ai-fresh">
          <Banner status="warning" title="この URL とトークンは今しか表示されません" description="人に見せず、バージョン管理にコミットしないでください。AI 用 URL 自体が認証情報です。紛失したら取り消して発行し直します。" collapsible={false} />
          <Text size="sm" weight="semibold">AI 用 URL (llms.txt)</Text>
          <Text size="sm" textWrap="pretty" data-testid="tl-sync-ai-url">{aiIndexUrl(location.origin, fresh)}</Text>
          <Button label="URLをコピー" size="sm" onClick={() => void copy(aiIndexUrl(location.origin, fresh))} />
          <Text size="sm" weight="semibold">MCP: Kiro (.kiro/settings/mcp.json)</Text>
          <pre data-testid="tl-sync-ai-kiro">{kiroConfig(endpoint, fresh)}</pre>
          <Button label="Kiro の設定をコピー" size="sm" onClick={() => void copy(kiroConfig(endpoint, fresh))} />
          <Text size="sm" weight="semibold">MCP: Claude Code</Text>
          <pre data-testid="tl-sync-ai-claude">{claudeCommand(endpoint, fresh)}</pre>
          <Button label="コマンドをコピー" size="sm" onClick={() => void copy(claudeCommand(endpoint, fresh))} />
          <Button label="閉じる (再表示できません)" size="sm" variant="secondary" onClick={() => setFresh(null)} />
        </div>
      )}
      {tokens?.map((t) => {
        const expired = t.expiresAt !== null && t.expiresAt <= Date.now();
        return (
          <div key={t.tokenId} data-testid="tl-sync-ai-row">
            <Text weight="semibold">{t.label}</Text>
            <Text size="sm" color="secondary">{`${t.revoked ? '取り消し済み' : expired ? '期限切れ' : '有効'} ・ 期限 ${when(t.expiresAt)} ・ 最終利用 ${when(t.lastUsedAt)}`}</Text>
            {!t.revoked && !expired && <Button label="取り消す" size="sm" variant="secondary" onClick={() => void revoke(t)} data-testid="tl-sync-ai-revoke" />}
          </div>
        );
      })}
      {tokens && tokens.length === 0 && <Text size="sm" color="secondary">AI 用のトークンはまだありません。</Text>}
    </section>
  );
}
