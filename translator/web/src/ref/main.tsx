// Entry of the ReadOnly viewer for synced shares (/ref/). No Amplify, no Cognito, no IndexedDB: it never signs in and only
// calls the public same-origin /share-sync-api/ (see src/ref/data.ts).
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../styles.css';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { themes, defaultThemeSlug, themeModes } from '../astryx-themes';
import { RefApp } from './RefApp';

const root = createRoot(document.getElementById('root')!);
root.render(<Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug] ?? 'dark'}><RefApp /></Theme>);
