import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useSyncExternalStore } from 'react';

const PHONE = '(max-width: 520px)';
/** True on phones. The segmented control cuts long labels there, so single choices become wrapping buttons. */
export function usePhone() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(PHONE);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/** One choice out of a few. Segmented control on wide screens, wrapping toggle buttons on phones. */
export function Choice<T extends string>({ label, items, value, onChange, hideLabel }: { label: string; items: { id: T; ja: string }[]; value: T; onChange: (id: T) => void; hideLabel?: boolean }) {
  const phone = usePhone();
  return (
    <Stack gap={1}>
      {hideLabel ? null : <Text type="label">{label}</Text>}
      {phone ? (
        <Stack direction="horizontal" gap={1} wrap="wrap" role="group" aria-label={label} className="choice">
          {items.map((it) => (
            <ToggleButton key={it.id} label={it.ja} size="sm" isPressed={value === it.id} onPressedChange={() => onChange(it.id)} data-testid={`choice-${it.id}`} />
          ))}
        </Stack>
      ) : (
        <SegmentedControl label={label} layout="fill" value={value} onChange={(v) => onChange(v as T)}>
          {items.map((it) => (
            <SegmentedControlItem key={it.id} value={it.id} label={it.ja} />
          ))}
        </SegmentedControl>
      )}
    </Stack>
  );
}

