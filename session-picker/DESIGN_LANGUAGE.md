# Design language

Theme: `retranslate2` (Astryx theme editor, dark only). It replaces the earlier `retranslate` theme, which only changed the accent and control heights. Source of truth: `web/themes/retranslate2/retranslate2.settings.json` (edit with `npx astryx experimental theme editor set retranslate2 ...`). The built copy is `web/src/themes/retranslate2/` and is registered in `web/src/astryx-themes.ts` and used in `web/src/main.tsx`.

Settings made in the editor: accent `#2dd4bf` (teal), neutral `#64748b` (slate), corners `large`, surfaces `outlined`, headings `semibold`, mode `dark-only`, button and input height 48px, `--color-border-emphasized` `#74839a`, progress track `#2b3646`, font stack `'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Meiryo', system-ui, sans-serif`.

## Color roles and contrast

Ratios were measured in the running page (`qa/contrast.mjs` resolves each token and applies the WCAG formula). Text needs 4.5:1, UI components and graphics 3:1.

| Role | Foreground | Background | Use | Ratio | Result |
|---|---|---|---|---|---|
| text-primary | #ffffff | background-body #151c26 | body text | 17.13 | pass |
| text-primary | #ffffff | background-surface #1e2632 | text on cards, sheets | 15.23 | pass |
| text-secondary | #8f9eb3 | background-body #151c26 | secondary text | 6.29 | pass |
| text-secondary | #8f9eb3 | background-surface #1e2632 | secondary text on surface | 5.59 | pass |
| text-accent | #2dd4bf | background-body #151c26 | links, accent text | 9.20 | pass |
| text-accent | #2dd4bf | background-surface #1e2632 | accent text on surface | 8.18 | pass |
| text-accent | #2dd4bf | accent-muted #00534a | active tab label | 4.83 | pass |
| text-primary | #ffffff | accent-muted #00534a | selected row text | 8.99 | pass |
| on-accent | #0c1119 | accent #2dd4bf | primary button label | 10.16 | pass |
| text-error | #ffaea7 | background-surface #1e2632 | error text | 8.61 | pass |
| accent | #2dd4bf | background-surface #1e2632 | focus ring, active indicator (UI) | 8.18 | pass 3:1 |
| border-emphasized | #74839a | background-surface #1e2632 | input borders (UI) | 3.96 | pass 3:1 |
| icon-secondary | #8f9eb3 | background-surface #1e2632 | inactive icons (UI) | 5.59 | pass 3:1 |
| error / info / success / warning | #ff705d / #6d9cfe / #64af4c / #ffce2f | background-surface | status marks (UI) | 5.61 / 5.68 / 5.64 / 10.24 | pass 3:1 |

Found and fixed while measuring: Astryx's default `--color-border-emphasized` (#455265) was 1.92:1 on the surface, below the 3:1 needed for input borders. It was raised to #74839a. That in turn made the progress track too close to the teal fill (2.07:1), so the track was set to #2b3646.

Not covered yet: text-disabled (#455265, 1.92:1) is exempt under WCAG for disabled controls. The view-level CSS in `styles.css` (bubbles, AR labels, map labels) still holds some hand-written colors; FEAT-002 and FEAT-003 replace them with tokens.

## Spacing, radius, elevation

| Token | Value | Use |
|---|---|---|
| `--spacing-0-5` / 1 / 2 / 4 / 6 | 0.125, 0.25, 0.5, 1, 1.5 rem | gaps inside controls, tab bar padding, row gaps, page padding |
| `--radius-element` | 12px | buttons, inputs, tab items use `--radius-container` |
| `--radius-container` | 14px | cards, sheets, dialogs |
| `--radius-page` | 34px | top corners of bottom sheets |
| `--radius-full` | 9999px | chips, active-tab indicator |
| `--shadow-low / med / high` | Astryx defaults | only floating layers (sheet, dialog, toast); resting surfaces are outlined, not shadowed |
| `--target` (app token) | 44px | minimum touch target (WCAG 2.5.5), used by the tab bar and Amplify fields |

## Typography

Fonts are system fonts only, so there is no font download. Stack: Hiragino Sans, Hiragino Kaku Gothic ProN, Meiryo, then `system-ui` and `sans-serif` (Android and Linux resolve these to Noto Sans CJK JP). `Noto Sans JP` and `Yu Gothic UI` were dropped from the stack because `astryx doctor` fails a named family that the app does not load.

| Role | Size token | Size | Weight | Line height |
|---|---|---|---|---|
| Heading 1 | `--font-size-2xl` | 24px | 600 | Astryx heading default, `text-wrap: balance` |
| Heading 2 | `--font-size-xl` | 20px | 600 | Astryx default |
| Heading 3 | `--font-size-lg` | 17px | 600 | Astryx default |
| Body | `--font-size-base` | 14px | 400 | Astryx default |
| Supporting, tab labels | `--font-size-sm` | 12px | 500 | Astryx default |

Known limit: on touch screens below 1024px wide Astryx ignores the theme's `text-size` dial, so body text stays at 14px. A larger size for outdoor reading would need an app-level override and is not done.

## Motion

| Use | Duration | Easing |
|---|---|---|
| Tab color and background | 150ms | `--ease-standard` |
| Tab view cross-fade (View Transitions) | 150ms | browser default |
| Astryx sheets, dialogs | Astryx duration tokens (fast 175ms, medium 410ms) | `--ease-entrance`, `--ease-exit` |

Reduced motion: `switchTab` skips `startViewTransition` when `prefers-reduced-motion: reduce` matches, the tab bar transition is removed, and a global rule in `styles.css` cuts animation and transition durations to 0.01ms.

## Icon policy

- One set: Lucide (ISC license), outline style, through `web/src/ui/icons.tsx`. Astryx's own `Icon` component renders it, so sizing and color follow Astryx. The official neutral theme also uses Lucide.
- Stroke width 1.75 for every icon (`STROKE` in `icons.tsx`). Sizes 16, 20 and 24px (`sm`, `md`, `lg`). Color is `currentColor`, set by the parent text color or the `color` prop.
- No emoji in UI chrome (navigation, buttons, headings, badges, toasts, empty states). User-typed text and AI-generated text are left as they are.
- Icons are decorative by default (`aria-hidden`). A standalone meaningful icon passes `label`.
- Status of the policy: the shell, sheet, dialog and sign-in screen follow it. Views still contain emoji until FEAT-002 and FEAT-003 replace them.

## Navigation information architecture

Bottom bar, five equal columns at 412px (79px wide, 56px high each, 44px minimum target).

| Position | Item | testid | Reason |
|---|---|---|---|
| 1 | 位置 (map) | `nav-map` | the main on-site use, finding teammates and venues |
| 2 | イベント | `nav-events` | schedule, stamps, recommendations |
| 3 | 会話 | `nav-conv` | default tab, most used |
| 4 | カメラ | `nav-cam` | sign translation |
| 5 | その他 | `nav-more` | opens a bottom sheet with 字幕 (`nav-subs`), 質問 (`nav-ask`), メモ (`nav-memo`), データ管理 (`nav-data`) and the account row with サインアウト (`nav-signout`, confirmed by an alert dialog) |

When the active view lives under その他, the その他 item shows the current state (`aria-current="page"` and a label like `その他 (字幕)`) and a title header with the view's icon and name appears above the view. Only the active view is mounted, so leaving a tab releases the microphone and camera.

The previous layout had seven tabs plus a sign-out button in a 412px bar, and sign-out was clipped off screen (`qa/before/shots/00-shell-412.png`).
