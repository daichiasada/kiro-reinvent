import { Banner } from '@astryxdesign/core/Banner';
import '@aws-amplify/ui-react/styles.css';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './styles.css';
import { translations } from '@aws-amplify/ui-react';
import { Amplify } from 'aws-amplify';
import { I18n } from 'aws-amplify/utils';
import { Theme } from '@astryxdesign/core/theme';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { themes, defaultThemeSlug, themeModes } from './astryx-themes';
import { loadConfig } from './config';
import { installGlobalHandlers } from './lib/chunkReload';
import { setReadOnlyMode } from './lib/readonly';
import { legacyRefHash, parseSharedHash } from './lib/shareSync/readonlySource';
import { ErrorBoundary } from './ui/ErrorBoundary';

installGlobalHandlers();

I18n.putVocabularies(translations);
I18n.setLanguage('ja');

const root = createRoot(document.getElementById('root')!);
const theme = (children: ReactNode) => <Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug] ?? 'dark'}>{children}</Theme>;

// 共有リンクの入口の切り替え: 共有の画面と通常のアプリは別の起動経路で、同じページの中では行き来しない。
const legacy = legacyRefHash(location.pathname, location.hash);
if (legacy) location.replace(`/#/shared/${legacy}`);
const enteredId = parseSharedHash(location.hash);
const enteredShared = enteredId !== null;
// 共有に入る、出る、別の共有に移るときは、読み直して起動経路を選び直す。
window.addEventListener('hashchange', () => { if (parseSharedHash(location.hash) !== enteredId) location.reload(); });

if (legacy) {
  // 移動中。何も読み込まない。
} else if (enteredShared) {
  // 閲覧専用: 先に保護を入れる。App.tsx、Amplify、Cognito、設定の読み込みは経路に入れない (動的 import で SharedApp だけ読む)。
  setReadOnlyMode();
  import('./views/SharedApp')
    .then((m) => root.render(theme(<ErrorBoundary><m.default /></ErrorBoundary>)))
    .catch((err: Error) => root.render(theme(<Banner status="error" title="共有を開けません" description={err.message} collapsible={false} />)));
} else loadConfig()
  .then(async (c) => {
    const { App } = await import('./App');
    Amplify.configure({
      Auth: {
        Cognito: {
          userPoolId: c.userPoolId,
          userPoolClientId: c.userPoolClientId,
          identityPoolId: c.identityPoolId,
          loginWith: { email: true },
        },
      },
    });
    root.render(<Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug] ?? 'dark'}><ErrorBoundary><App /></ErrorBoundary></Theme>);
  })
  .catch((err: Error) => root.render(<Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug] ?? 'dark'}><Banner status="error" title="アプリを起動できません" description={err.message} collapsible={false} /></Theme>));
