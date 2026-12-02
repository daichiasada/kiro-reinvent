import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Component, type ReactNode } from 'react';
import { isChunkError, reloadOnceForChunkError } from '../lib/chunkReload';

interface Props {
  children: ReactNode;
  /** Shows a button that clears the error and mounts the children again (not for stale chunks: React caches the rejected lazy import, so only a page reload helps). */
  canRetry?: boolean;
}

/** Keeps a render failure from unmounting the whole app (an empty dark page). */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[ErrorBoundary]', error);
    if (isChunkError(error)) reloadOnceForChunkError();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isChunkError(error);
    return (
      <Banner
        status="error"
        title={stale ? '画面を読み込めませんでした' : '画面の表示中に問題が起きました'}
        description={stale ? 'アプリが更新された可能性があります。再読み込みしてください。' : '再読み込みしてもう一度お試しください。'}
        collapsible={false}
        data-testid="error-fallback"
        endContent={
          <>
            {this.props.canRetry && !stale && (
              <Button label="このタブを開き直す" variant="ghost" onClick={() => this.setState({ error: null })} data-testid="error-retry" />
            )}
            <Button label="再読み込み" variant="primary" onClick={() => location.reload()} data-testid="error-reload" />
          </>
        }
      />
    );
  }
}
