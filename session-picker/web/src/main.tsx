import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { themes, defaultThemeSlug, themeModes } from './astryx-themes';

createRoot(document.getElementById('root')!).render(
  <Theme theme={themes[defaultThemeSlug]} mode={themeModes[defaultThemeSlug]}>
    <App />
  </Theme>,
);
