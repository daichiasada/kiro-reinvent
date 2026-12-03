import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useState } from 'react';
import { iconEl } from './ui/icons';

/** After this many seconds the quick default-model button appears. */
export const QUICK_AFTER_S = 25;
/** After this many seconds the wait text says it can take up to about a minute (the server answers within 58 s). */
export const LONG_AFTER_S = 40;

/** Inline waiting card for an ERGO request: elapsed seconds, cancel, and (after 25 s) a quick default-model result. Not a modal. */
export function ErgoWait({ onCancel, onQuick }: { onCancel: () => void; onQuick: () => void }) {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => setSec(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <Card padding={6}>
      <Stack align="center" gap={3} data-testid="ergo-wait">
        <Spinner size="lg" label="ERGOで考え中" />
        <Text data-testid="ergo-wait-text">{sec >= LONG_AFTER_S ? 'ERGOで考え中… 時間がかかっています (最長 約1分)' : 'ERGOで考え中… 通常 20〜40秒かかります'}</Text>
        <Text type="supporting" role="status" aria-live="polite" data-testid="ergo-elapsed">
          {sec} 秒経過
        </Text>
        <Stack direction="horizontal" gap={2} wrap="wrap" justify="center">
          <Button label="キャンセル" variant="secondary" icon={iconEl('stop')} onClick={onCancel} data-testid="ergo-cancel" />
          {sec >= QUICK_AFTER_S ? <Button label="通常モードで今すぐ作る" variant="primary" icon={iconEl('sparkles')} onClick={onQuick} data-testid="ergo-quick" /> : null}
        </Stack>
      </Stack>
    </Card>
  );
}
