// The retranslate2 theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in retranslate2.settings.json and the generated retranslate2.settings.ts;
// change them with `astryx experimental theme editor set retranslate2 ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {retranslate2Settings} from './retranslate2.settings';

export const retranslate2Theme = defineTheme({
  extends: retranslate2Settings,
  name: 'retranslate2',
});
