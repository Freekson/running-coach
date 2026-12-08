# Dark theme and design tokens

The app uses a dark theme from first paint. `src/app/globals.css` is the source of truth for colors. It sets `color-scheme: dark` and the page background on the root element, so routes and states inside the root layout inherit the same canvas. `global-error.tsx` replaces that layout and imports the stylesheet and shared fonts itself. Keep the 404 and error screens on the same tokens. Do not add a light default or duplicate palette values in components.

## Color roles

| Token                                                                | Purpose                                                                       |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `--color-bg`                                                         | Page canvas (`#101417`)                                                       |
| `--color-surface`, `--color-surface-raised`, `--color-surface-hover` | Cards, controls, and interactive surfaces                                     |
| `--color-border`                                                     | Decorative dividers and card edges                                            |
| `--color-border-strong`                                              | Input and secondary button boundaries that must be distinguishable            |
| `--color-text`, `--color-text-muted`                                 | Primary and supporting copy                                                   |
| `--color-primary`, `--color-primary-hover`, `--color-primary-active` | Links, primary actions, and active accents                                    |
| `--color-primary-foreground`                                         | Text and icons on a primary fill                                              |
| `--color-focus`                                                      | Keyboard focus outline                                                        |
| `--color-success`, `--color-warning`, `--color-error`                | Status text and badges, accompanied by words or icons; error red is `#ff6b6b` |
| `--color-info`                                                       | Informational status text and badges, including active goals (`#8ab4f8`)      |
| `--color-admin`, `--color-admin-surface`                             | Administrator role badge text and surface                                     |
| `--color-sleep-deep`                                                 | Deep sleep (`#568E9A`)                                                        |
| `--color-sleep-light`                                                | Light sleep (`#88BDB0`)                                                       |
| `--color-sleep-rem`                                                  | REM sleep (`#A29CCC`)                                                         |
| `--color-sleep-awake`                                                | Awake time (`#C4A073`)                                                        |

Use the role that matches the element, rather than copying a hex value. Add a new semantic token to the root palette when a genuinely new role is needed.

`--color-workout-skipped` marks manually skipped workouts. Calendar cards use semantic left borders for status: info for planned/proposed, success for completed, warning for missed, muted text for canceled, and the skipped token for skipped. Visible status badges belong in workout details; card status remains available through accessible descriptions and hover titles.

Floating surfaces use `--shadow-overlay`: a short, low-opacity shadow shared by select menus, date popovers, tooltips, dialogs and toasts. Keep their existing border for separation instead of adding a wide, opaque halo.

## Icons

Use `lucide-react` as the default icon library. Use 20px icons for toast status, 18px for actions, and 16px where space is tight, all with `strokeWidth={2}`. Icon and label spacing uses `--icon-gap` (8px); icons inherit text color or use the semantic success, warning, error, or primary token. Avoid hard-coded icon colors and glyph substitutes for UI actions.

Icons next to visible text are decorative: set `aria-hidden="true"` and `focusable="false"`. Give every icon-only button an accessible `aria-label` describing its action. Use the existing `Button` or native button pattern; no separate icon wrapper is needed. Toast success, error, warning, and info icons accompany readable message text, and the close control is labeled.

## Typography

The root layout loads variable Manrope and Inter through `next/font/google` with `display: 'swap'`, Latin and Cyrillic subsets, and metric-adjusted system fallbacks. Next.js self-hosts the generated font files, so browsers do not contact a third-party font server. Keep to these two custom families in the MVP; the Cyrillic subset is available if localization is requested later.

| Token                                                                                           | Use                                                         |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `--font-heading`                                                                                | Manrope for hero, page, and section headings                |
| `--font-body`                                                                                   | Inter for body copy, controls, navigation, labels, and data |
| `--font-mono`                                                                                   | System monospace for code samples only                      |
| `--type-size-hero`, `--type-size-page`, `--type-size-card`                                      | Display, page, and card headings                            |
| `--type-size-body`, `--type-size-body-large`                                                    | Standard and prominent paragraphs                           |
| `--type-size-table-primary`, `--type-size-filter`                                               | Compact table names and table filters                       |
| `--type-size-label`, `--type-size-caption`                                                      | Navigation, labels, badges, and compact notes               |
| `--type-weight-regular`, `--type-weight-medium`, `--type-weight-semibold`, `--type-weight-bold` | Text emphasis without thin weights                          |
| `--type-leading-tight`, `--type-leading-body`, `--type-leading-compact`                         | Heading, paragraph, and compact line heights                |

Use the heading family for headings and the body family for UI text. Keep headings at semibold or bold, body text at regular or medium, and compact UI at medium or semibold. Use `.metric-value` or `font-variant-numeric: tabular-nums` for pace, distance, counters, and aligned columns; right-align comparable values when their labels are separate. Use the body font for units. Let long values wrap instead of clipping them.

Keep source copy and Storybook examples in English unless an issue explicitly requests localization. Check actual headings and controls, including apostrophes, en/em dashes, and values such as `1,234.56 km` and `12:34 /km`. Review 320–375px widths and 200% zoom with realistic labels and metric values.

## Reusable patterns

Action groups use `--action-gap` (12px) for space between controls and wrap onto new rows when needed.

Settings cards use `--card-padding` (18–24px at the default font size, scaling with text) for interior padding and `--card-gap` (1rem) for content spacing. Preserve these in narrow and zoomed layouts; cards do not receive padding from the base `.card` class.

Use `Button variant="destructive"` for permanent deletion and other destructive actions. It uses the semantic error color with dark text, preserves focus styling, and shares the standard disabled and loading states. Keep downloads and cancel actions secondary.

### Dialogs

Use shared `Dialog` for modal content and `ConfirmDialog` for explicit neutral or destructive decisions. Both use the browser's modal `<dialog>` behavior for focus trapping and focus restoration. Provide a clear title, optional description, and an `onClose` handler that clears sensitive one-time content. Set `pending` during mutations to disable confirmation and prevent Escape, backdrop, or close-button dismissal until the response resolves. Keep primary and cancel actions labeled with concrete verbs.

For long previews, use `scroll="body"` and the `actions` slot. The bounded dialog
keeps its header and actions visible and scrolls only the body. Avoid nested
scroll containers inside that body.

### Notifications and copy fields

Mount `ToastProvider` once in the root layout. Client components call `useToast()(tone, message)` with `tone` set to `success`, `error`, `warning`, or `info`; messages dismiss automatically or through their keyboard-accessible close button. Pass the same optional third `key` to replace an earlier notification for one action, such as copying and then revoking an invite. Server and client redirects can import `toastRedirectPath('/destination', 'missing-invite')` from `src/components/ui/Toast/toast-redirect.ts`. The provider consumes the `notice` query parameter once, removes it from the URL, and displays only allowlisted copy. Never put free-form or private content into a redirect notice code.

Use `CopyableField` with `id`, `label`, and the complete `value`. Its read-only input stays selectable and its embedded button copies the full value. `disabled` also disables the action; `onCopyError` and `onCopySuccess` can trigger a Toast where useful.

Use `Checkbox` for labeled independent choices. It retains native checked/disabled
and keyboard behavior, associates optional hint text with the input and provides
a full-label target of at least 44px with semantic focus and contrast tokens.

Shared primitives live in `src/components/ui/<Component>/`: `Button`/`ButtonLink`, `Input`/`FormField`, `Select`, `DateField`, `Card`, `SectionHeading`, `Badge`, `EmptyState`/`LoadingState`, `Dialog`/`ConfirmDialog`, `ToastProvider`/`ToastViewport`, and `CopyableField`. Each React component exports from `index.tsx`; its stylesheet, `*.stories.tsx`, and tests live beside it where needed. Import through `@/components/ui/<Component>` and keep feature-only compositions with the feature. Storybook's `src/**/*.stories.@(ts|tsx)` glob finds both shared and feature stories. Run `pnpm storybook` for the local workbench at port 6006 and `pnpm build-storybook` for a static verification build. Storybook imports `src/app/globals.css` and local Manrope/Inter font files, so it needs no database, session, or secrets. The static output is ignored by Git.

Use `SectionHeading` for card and section titles in the app: the icon sits on a raised surface, the title uses primary text, and the optional subtitle uses muted text. Choose the correct heading level with `level`; page titles remain `h1`.
Use `iconVariant="plain"` for compact card headings that place a bare semantic icon beside the title. The default remains `tile`.

Use `SegmentedControl` for mutually exclusive views such as Week/Month. It follows the existing inset segmented input colors and spacing, with one keyboard tab stop, Arrow navigation and Home/End selection. Supply a visible-purpose accessible label and a controlled value; disabled controls retain their selected state.

Training schedule presentation lives in `src/components/training/TrainingCalendar/`. `ScheduleCalendar` renders concise day/session summaries and a shared details dialog. `ReadOnlyTrainingCalendar` provides local Week/Month navigation for proposed and saved schedules without mutation callbacks. Keep move actions in the main calendar feature; date arithmetic and timezone resolution stay in the existing calendar helpers.

Before adding UI, search this catalog and feature components. Compose existing primitives and tokens. Extend the shared library only for a missing pattern with clear reuse, keep variants narrow and typed, and update its stories when behavior changes. Feature-specific compositions can remain local. Check focus, labels, error text, contrast, 320–375px widths, and 200% zoom.

### Loading content

Use `Skeleton`, `SkeletonFields`, `ChartSkeleton` and `SkeletonRegion` from
`@/components/ui/Skeleton` to compose large loading layouts with the feature's
existing grid, card and spacing styles. `SkeletonRegion` accepts `as="main"` for a
page and exposes a hidden status, `aria-busy`, decorative content and an explicit
reload after a stalled read. Keep links, inputs and buttons out of its decorative
children. Loading announcements and recovery controls remain outside the busy
subtree; the delayed recovery status has a persistent live region. Set
`showRecovery={false}` for a decorative layout nested inside another skeleton.
Use `InlineSkeleton` for a small value awaiting local-time hydration.
Keep useful saved content during background refreshes and put compact progress in
an existing header or action slot to avoid moving the content. `Button loading`
and compact `LoadingState` share the same progress icon; their reduced-motion
variant is static. See [the route audit](loading-state-audit.md) and Storybook's
`App/Loading states` for the current compositions.

- Primary action: `.button`; secondary action: `.button.button--secondary`. Default buttons share `--control-height` (40px) with fields, selects and date triggers; compact buttons use `--control-height-compact` (36px). Both minimums become 44px for coarse pointers. Vertical padding and line height use the shared control tokens, so icons and text controls stay aligned. These work on buttons and links. Use the native `disabled` attribute on buttons. `ButtonLink disabled` renders an inert link-like element without an `href` or click handler and adds `aria-disabled="true"`.
- Text links use the global link colors. Navigation links use the header's navigation styling. Do not remove the global `:focus-visible` outline.
- Text inputs, textareas, and selects use `.field` with a visible label and the shared `--control-height` minimum. Let controls grow for wrapped or zoomed text; do not fix their height. `aria-invalid="true"` adds an error border; pair it with an error message, since color alone does not explain a problem.
- Cards use `.card`; badges use `.badge` with `.badge--success`, `.badge--warning`, or `.badge--error` when appropriate. Include status text so meaning does not depend on color.
- Use `--color-text-muted` for supporting copy and placeholders, never opacity on text. Keep `--color-border` for decorative edges; controls use `--color-border-strong` or the focus outline.

The base palette's contrast ratios on the page background are 16.79:1 for primary text, 8.15:1 for muted text, and 9.36:1 for the primary accent. On the card surface they are 14.47:1, 7.02:1, and 8.07:1 respectively. The strong border is 4.64:1 against a card surface. When adding colors or compositing overlays, check the resulting contrast against WCAG AA: 4.5:1 for normal text and 3:1 for non-text control boundaries and focus indicators.

The shared `Select` follows the existing training-experience dropdown: raised trigger, mint selected option, optional descriptions, Arrow/Home/End navigation and Escape/focus restoration. Its popover stays within the viewport, including bottom pagination controls.

## Return navigation

Use `BackLink` from `@/components/ui/BackLink` for navigation to a parent page and `BackButton` from the same module for previous wizard steps. Both compose the shared button primitives with a decorative 16px left arrow and a visible label, using muted text, a transparent surface and no border. Preserve the destination, disabled state and keyboard focus; long labels wrap at narrow widths.
