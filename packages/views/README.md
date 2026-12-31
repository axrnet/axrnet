# @axrnet/views

A small logic-light HTML template engine with escaped variables and explicit trusted HTML values.

## Installation

```bash
pnpm add @axrnet/views
```

Requires Node.js 22.16.0 or later.

## Usage

```ts
import {
  TemplateEngine,
  safeHtml
} from '@axrnet/views';

const views = new TemplateEngine();

views.register(
  'welcome',
  '<h1>Hello {{user.name}}</h1><p>{{message}}</p>'
);

const html = views.render('welcome', {
  user: { name: 'Ada' },
  message: '<not trusted>'
});

console.log(html);
```

Normal variables are HTML-escaped.

## Conditionals and loops

```ts
views.register(
  'users',
  '{{#if users}}<ul>{{#each users}}<li>{{this.name}} #{{@index}}</li>{{/each}}</ul>{{/if}}'
);

const html = views.render('users', {
  users: [
    { name: 'Ada' },
    { name: 'Grace' }
  ]
});
```

The template engine supports:

- `{{value}}` for escaped variables.
- `{{#if path}}...{{/if}}` for truthy values.
- `{{#each path}}...{{/each}}` for arrays.
- `{{> partial-name}}` for registered partials.
- `{{{value}}}` for explicitly trusted `SafeHtml`.

Inside a loop, `this` refers to the current item and `@index` to its zero-based index.

## Trusted HTML

```ts
views.register('trusted', '<section>{{{content}}}</section>');

const html = views.render('trusted', {
  content: safeHtml('<strong>Trusted markup</strong>')
});
```

The triple-brace form requires a `SafeHtml` value.

Important: `safeHtml()` does not sanitize or validate HTML. It marks content as trusted. Never wrap user-controlled or otherwise untrusted content with `safeHtml()`.

A `SafeHtml` value is also rendered as raw HTML when used in the normal double-brace form.

## Options

- `cache`: enables compiled-template caching; defaults to `true`.
- `maxDepth`: maximum nested rendering depth; defaults to `12`.

Template names are validated when registered. Partials must already be registered before they are rendered.

## Limitations

This is a small template engine. It does not provide a filesystem loader, template inheritance, a component system, streaming output or arbitrary code execution.

Use React, Vue or Svelte integrations when you need a component-based rendering model.

## Public exports

`TemplateEngine`, `TemplateOptions`, `SafeHtml`, `safeHtml` and `escapeHtml`.