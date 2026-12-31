# AXRNET Studio — UI, UX & Performance Foundation

**Status:** implemented as a browser-first admin dashboard example in AXRNET `0.4.2`.

This document turns the supplied visual reference into a reusable interface direction for future AXRNET administration surfaces. It records both what exists in the demo and what still requires production integrations.

## 1. Visual direction

The reference is interpreted as a calm, high-contrast workspace rather than a literal copy:

- Deep navy sidebar with a subtle violet ambient gradient.
- Light lavender-gray workspace canvas.
- White, softly elevated cards with restrained borders and rounded corners.
- Violet as the primary action/selection color, with blue for secondary data visualization.
- Green, amber and rose are reserved for status and priority semantics.
- Compact typography, clear hierarchy, generous whitespace and predictable alignment.
- A dark theme reuses the same tokens rather than creating a separate visual system.

The interface must remain readable and functional without gradients, shadows or motion. Decoration never carries meaning on its own.

## 2. UX structure

The admin example includes:

- Persistent workspace navigation: Dashboard, Projects, My tasks, Analytics and Settings.
- A contextual page heading and primary action.
- Summary metric cards, a lightweight SVG progress chart, a task table, project progress, activity and quick actions.
- Global search for tasks and projects.
- Task filtering, task creation and status changes.
- Notification and profile popovers.
- Light/dark themes and a collapsible desktop sidebar.
- Mobile navigation drawer and responsive table overflow treatment.
- Keyboard shortcut `/` to focus search, Escape to dismiss popovers, a skip link and visible focus styles.
- Toast feedback and loading/error states.

Navigation is deliberately kept shallow. Important actions are available from the page where the user needs them; destructive actions are not included in this demo.

## 3. Design tokens

The source of truth is `packages/ui/styles/tokens.css`; the typed theme contract and CSS-variable mapper are in `packages/ui/src/theme.ts`. The dashboard consumes the shared token stylesheet before its component styles.

| Token family | Purpose |
|---|---|
| `--bg`, `--bg-soft` | Workspace surfaces |
| `--surface`, `--surface-muted` | Cards, menus and form controls |
| `--text`, `--text-soft`, `--text-faint` | Text hierarchy |
| `--line`, `--line-strong` | Dividers and control boundaries |
| `--sidebar`, `--sidebar-soft` | Navigation shell |
| `--accent`, `--accent-strong`, `--accent-soft` | Brand and selected state |
| `--success`, `--warning`, `--danger` | Semantic status colors |
| `--radius-*`, `--shadow-*` | Shared geometry and elevation |

New admin surfaces should consume these tokens rather than adding one-off colors or arbitrary spacing values. Components should expose semantic variants (primary, secondary, success, warning, danger), not page-specific styling hooks.

## 4. Accessibility requirements

The demo includes semantic landmarks, labelled controls, accessible names for icon-only buttons, `aria-current`, `aria-expanded`, switch roles, a status live region, a task live update region, keyboard dismissal and visible focus indication.

The following remain release requirements for every future component:

- Meet WCAG 2.2 AA contrast for text and interactive controls; the light semantic text colors and muted text tokens are selected to improve contrast, but the full interface still requires an accessibility audit.
- Never encode status by color alone; pair color with a text label or icon.
- Keep all keyboard-operable controls reachable and in a logical order.
- Respect `prefers-reduced-motion` and user motion preferences.
- Ensure dialogs trap focus, return focus to the trigger and close with Escape.
- Test at 200% zoom and narrow mobile widths.
- Validate with automated accessibility checks and manual keyboard/screen-reader review.

## 5. Performance decisions in the demo

- No external fonts, icon libraries, charting libraries or remote images.
- Icons are small inline SVGs; the trend chart is generated with native SVG.
- JavaScript is a single deferred file and the page uses a small static asset set.
- The page shell is served with `no-cache`; static CSS/JS use versioned URLs, a short cache lifetime, `Vary: Accept-Encoding`, and Brotli/gzip compression cached by the demo server.
- The browser only renders the active view, avoiding a large hidden component tree.
- Search filters an already-loaded local data set; it does not call the API on every keystroke.
- CSS uses shared variables and responsive breakpoints; reduced-motion styles are included.
- API reads that provide demo data are in-memory and do not imply database persistence.

This demo has no benchmark claim. Before production, collect baseline and regression metrics for JavaScript transfer/parse time, Largest Contentful Paint, Interaction to Next Paint, Cumulative Layout Shift, API P50/P95/P99 latency, server CPU and memory.

## 6. Running the demo

From the repository root:

```bash
pnpm build
pnpm dev:admin
```

Open `http://127.0.0.1:4173`.

The optional convenience script is:

```bash
pnpm dev:admin
```

The server binds to localhost by default. Its sample API stores tasks in memory, has no authentication, and loses changes when the process restarts. It must not be exposed to a public network or used as a production admin panel.

## 7. Next implementation steps

1. Extract reusable primitives into `@axrnet/ui`: Button, IconButton, Card, Badge, Input, Select, Dialog, Menu, Tabs, Table, Switch, Toast and Skeleton.
2. Add CSS token versioning and design-token compatibility rules.
3. Replace demo API state with the AXRNET database, authentication, authorization and audit-log modules when those modules exist.
4. Add server-driven pagination/filtering for large datasets; keep client-side filtering for small lists only.
5. Add React integration and SSR through the planned Vite/React adapter; the current example is intentionally dependency-free so it can be run and inspected without fetching packages.
6. Add visual regression, accessibility and performance budgets to CI.
