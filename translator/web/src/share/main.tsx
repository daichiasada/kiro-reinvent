// Entry of the 共有リンク viewer (/share/), GitHub Issue #4. No Amplify, no Cognito: this page never signs in,
// it only calls the public /share-api/<id> endpoint (same origin, AWS_IAM Function URL behind CloudFront OAC).
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../styles.css';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { themes, defaultThemeSlug, themeModes } from '../astryx-themes';
import { ShareApp } from './ShareApp';

const root = createRoot(document.getElementById('root')!);
root.render(<Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug] ?? 'dark'}><ShareApp /></Theme>);
