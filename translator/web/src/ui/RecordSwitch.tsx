import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import { setTimelineRecording, useGeoShare } from '../lib/geoShare';
import { isRecording } from '../lib/timeline/locLog';
import { AppIcon } from './icons';
import '../views/place.css'; // .switch-row padding: the Data tab loads without MapView/TimelineView

const ACK = 'timelineRecAck';

/**
 * Opt-in switch for the timeline location log (default OFF). The first time it is turned on, a dialog explains
 * what is recorded and the limits. Used in イベント/タイムライン and データ管理.
 */
export function RecordSwitch() {
  useGeoShare(); // re-render when recording changes
  const on = isRecording();
  const [ask, setAsk] = useState(false);
  const toggle = (v: boolean) => {
    if (v && localStorage.getItem(ACK) !== 'yes') return setAsk(true);
    setTimelineRecording(v);
  };
  return (
    <div className="rec-box" data-testid="rec-box">
      <div className="switch-row"><Switch label="位置を記録して滞在を残す" value={on} onChange={toggle} labelIcon="pin" data-testid="rec-toggle" /></div>
      <span className="with-icon">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">
          {on ? '記録中。画面が点いている間だけ、約 110 m の精度でこのスマホの中にだけ残ります。' : 'オフです。オンにしなくても、メモ・写真・スタンプからタイムラインは作られます。'}
        </Text>
      </span>
      <AlertDialog
        isOpen={ask}
        onOpenChange={setAsk}
        title="位置の記録をオンにしますか?"
        description={'いつどこにいたかを、タイムラインに残すための機能です。 ・アプリを開いて画面が点いている間だけ記録します。画面を消すと記録は止まり、その時間は「不明」になります。 ・位置は約 110 m に丸めて、このスマホの中にだけ保存します。サーバーやチームには送りません。 ・電池を少し多く使います。 ・いつでもオフにでき、データ管理から全部消せます。'}
        actionLabel="オンにする"
        cancelLabel="やめる"
        onAction={() => { localStorage.setItem(ACK, 'yes'); setAsk(false); setTimelineRecording(true); }}
      />
    </div>
  );
}
