// Entry of re:Voice (/voice/), the voice-only PWA. Same bootstrap as src/main.tsx so the Cognito
// session (Amplify tokens in localStorage) and IndexedDB 'retranslate' are shared on this origin.
import { Banner } from '@astryxdesign/core/Banner';
import '@aws-amplify/ui-react/styles.css';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../styles.css';
import { translations } from '@aws-amplify/ui-react';
import { Amplify } from 'aws-amplify';
import { I18n } from 'aws-amplify/utils';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { themes, defaultThemeSlug, themeModes } from '../astryx-themes';
import { loadConfig } from '../config';
import { VoiceApp } from './VoiceApp';

I18n.putVocabularies(translations);
I18n.setLanguage('ja');

const root = createRoot(document.getElementById('root')!);
const mode = themeModes[defaultThemeSlug] ?? 'dark';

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
    root.render(<Theme theme={themes[defaultThemeSlug]} mode={mode}><VoiceApp /></Theme>);
  })
  .catch((err: Error) => root.render(<Theme theme={themes[defaultThemeSlug]} mode={mode}><Banner status="error" title="re:Voice を起動できません" description={err.message} collapsible={false} /></Theme>));
