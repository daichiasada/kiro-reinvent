// TEMPORARY tool (re:Orient, /orient/). Same bootstrap as src/voice/main.tsx but NO Authenticator: the session of the main app
// (Amplify tokens in localStorage on this origin) is reused; when there is none, a message asks to sign in at the main app.
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../styles.css';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession } from 'aws-amplify/auth';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { themes, defaultThemeSlug, themeModes } from '../astryx-themes';
import { loadConfig } from '../config';
import { OrientApp } from './OrientApp';

const root = createRoot(document.getElementById('root')!);
const mode = themeModes[defaultThemeSlug] ?? 'dark';
const wrap = (el: React.ReactNode) => root.render(<Theme theme={themes[defaultThemeSlug]} mode={mode}>{el}</Theme>);

loadConfig()
  .then(async (c) => {
    Amplify.configure({
      Auth: { Cognito: { userPoolId: c.userPoolId, userPoolClientId: c.userPoolClientId, identityPoolId: c.identityPoolId, loginWith: { email: true } } },
    });
    const session = await fetchAuthSession().catch(() => undefined);
    if (!session?.credentials) {
      wrap(<Banner status="warning" collapsible={false} title="サインインが必要です" description="先にメインのアプリでサインインしてから、このページを再読み込みしてください。" data-testid="ori-signin">
        <Button label="メインのアプリを開く" variant="primary" href="/" data-testid="ori-signin-link" />
      </Banner>);
      return;
    }
    wrap(<OrientApp />);
  })
  .catch((err: Error) => wrap(<Banner status="error" title="re:Orient を起動できません" description={err.message} collapsible={false} />));
