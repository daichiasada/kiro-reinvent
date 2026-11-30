import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import { captionTextEnabled, oplogEnabled, setCaptionTextEnabled, setOplogEnabled } from '../lib/oplog/settings';
import { AppIcon } from './icons';
import '../views/place.css'; // .switch-row padding

/**
 * Switches for the operation log (default ON). The first records captions, translate mode, voice commands, AI plans
 * and reports as timeline items; the second also keeps the caption text. Both stay on this device.
 */
export function OplogSwitch() {
  const [on, setOn] = useState(oplogEnabled);
  const [text, setText] = useState(captionTextEnabled);
  return (
    <div className="rec-box" data-testid="oplog-box">
      <div className="switch-row">
        <Switch label="使った機能をタイムラインに残す" value={on} onChange={(v) => { setOn(v); setOplogEnabled(v); }} labelIcon="history" data-testid="oplog-toggle" />
      </div>
      <div className="switch-row">
        <Switch label="字幕の本文も残す" value={text} isDisabled={!on} onChange={(v) => { setText(v); setCaptionTextEnabled(v); }} labelIcon="captions" data-testid="oplog-text-toggle" />
      </div>
      <span className="with-icon">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">
          字幕・翻訳モード・音声操作・おすすめ・報告書を使った時刻と内容の要約を、このスマホの中にだけ残します。音声は保存しません。サーバーやチームには送りません。字幕の本文には周りの人の発言も含まれます。不要なら「字幕の本文も残す」をオフにしてください。オフにすると以後は記録せず(実行中の字幕・翻訳も止まります)、すでにある記録はそのまま残ります。
        </Text>
      </span>
    </div>
  );
}
