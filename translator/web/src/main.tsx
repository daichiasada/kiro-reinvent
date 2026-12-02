import { Banner } from '@astryxdesign/core/Banner';
import '@aws-amplify/ui-react/styles.css';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './styles.css';
import { translations } from '@aws-amplify/ui-react';
import { Amplify } from 'aws-amplify';
import { I18n } from 'aws-amplify/utils';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { themes, defaultThemeSlug, themeModes } from './astryx-themes';
import { loadConfig } from './config';
import { installGlobalHandlers } from './lib/chunkReload';
import { ErrorBoundary } from './ui/ErrorBoundary';

installGlobalHandlers();

I18n.putVocabularies(translations);
I18n.setLanguage('ja');

const root = createRoot(document.getElementById('root')!);

loadConfig()
  .then((c) => {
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
