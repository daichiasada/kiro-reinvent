import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';

/** Wordmark: two overlapping speech bubbles (JA / EN) drawn as SVG, no emoji. */
export function Mark({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="re:Translate" className="brand-mark">
      <rect width="64" height="64" rx="16" fill="var(--color-background-surface)" />
      <path d="M12 14h28a6 6 0 0 1 6 6v14a6 6 0 0 1-6 6H24l-8 7v-7h-4a6 6 0 0 1-6-6V20a6 6 0 0 1 6-6z" fill="var(--color-accent)" />
      <path d="M52 26h0a6 6 0 0 1 6 6v14a6 6 0 0 1-6 6h-4v7l-8-7H26a6 6 0 0 1-6-6v-1h20a8 8 0 0 0 8-8V26z" fill="none" stroke="var(--color-text-primary)" strokeWidth="3" strokeLinejoin="round" />
      <path d="M17 24h18M26 24v10M20 32l12-6" stroke="var(--color-on-accent)" strokeWidth="3" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function Header() {
  return (
    <div className="auth-brand">
      <Mark />
      <Heading level={1} weight="semibold">re:Translate</Heading>
      <Text color="secondary">re:Invent 現地で使うリアルタイム翻訳</Text>
    </div>
  );
}

export const authComponents = { Header };
