import { Layout, LayoutContent, LayoutPanel } from '@astryxdesign/core/Layout';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

/** Desktop master-detail inside a sheet: list on the left, selected item on the right, each scrolls on its own. */
export function SplitPane(p: { list: ReactNode; detail: ReactNode | null; placeholder: string; listLabel: string; testId: string }) {
  return (
    <VStack height="min(70dvh, 52rem)" data-testid={p.testId}>
      <Layout
        start={<LayoutPanel width={360} hasDivider padding={2} label={p.listLabel}>{p.list}</LayoutPanel>}
        content={
          <LayoutContent padding={3}>
            {p.detail ?? <VStack height="100%" align="center" justify="center" data-testid={`${p.testId}-empty`}><Text color="secondary" textWrap="balance">{p.placeholder}</Text></VStack>}
          </LayoutContent>
        }
      />
    </VStack>
  );
}
