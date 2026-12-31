# @axrnet/i18n

Basic locale negotiation and translation interpolation for AXRNET applications.

## Installation

```bash
pnpm add @axrnet/i18n
```

Requires Node.js 22.16.0 or later.

## Translation catalogs

```ts
import { Translator } from '@axrnet/i18n';

const translator = new Translator({
  locale: 'fa',
  fallbackLocale: 'en',
  catalogs: {
    en: {
      welcome: 'Hello {name}'
    },
    fa: {
      welcome: 'Salam {name}'
    }
  }
});

console.log(translator.t('welcome', { name: 'AXRNET' }));
```

The translator normalizes locale identifiers by trimming whitespace, replacing underscores with hyphens and converting them to lowercase.

## Fallback behavior

For a missing translation key, the translator:

1. Looks in the active locale catalog.
2. Looks in the fallback locale catalog.
3. Returns the key itself if neither catalog contains it.

Placeholders such as `{name}` are replaced when the corresponding variable is supplied. Unresolved placeholders remain unchanged.

## Locale negotiation

```ts
import { negotiateLocale } from '@axrnet/i18n';

const locale = negotiateLocale(
  'fr-CA,fa;q=0.9,en;q=0.8',
  ['fa', 'en'],
  'en'
);

console.log(locale);
```

Negotiation checks language identifiers in header order. It first looks for an exact supported locale and then a supported locale with the same primary language.

## Limitations

The current negotiation helper does not sort languages by their HTTP `q` weights. It does not implement full RFC language negotiation or ICU MessageFormat.

Plural rules, number/date formatting, catalog extraction and translation file loading are application responsibilities.

## Public exports

`Translator`, `negotiateLocale`, `TranslationCatalog` and `I18nOptions`.