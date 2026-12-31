# @axrnet/ui

Framework-neutral design tokens, typed light/dark themes and accessible browser DOM primitives for AXRNET. This package does not depend on React, Vue or Svelte.

## Stylesheets

```css
@import "@axrnet/ui/tokens.css";
@import "@axrnet/ui/components.css";
```

## Typed theme tokens

```ts
import { getThemeTokens, toCssVariables } from '@axrnet/ui';
const tokens = getThemeTokens('dark');
const variables = toCssVariables(tokens);
for (const [key, value] of Object.entries(variables)) {
  document.documentElement.style.setProperty(key, value);
}
```

## Accessible DOM helpers

```ts
import { createButtonElement, createInputField, showToast } from '@axrnet/ui';
const save = createButtonElement(document, { label: 'Save', variant: 'primary' });
const email = createInputField(document, { label: 'Email', name: 'email', type: 'email', required: true });
document.body.append(save, email);
save.addEventListener('click', () => showToast(document, { message: 'Saved', tone: 'success' }));
```

The primitives create real semantic DOM elements and use the bundled `components.css` classes. They are not yet React component wrappers; framework-specific adapters remain planned.
