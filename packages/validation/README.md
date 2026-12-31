# @axrnet/validation

A framework-neutral adapter for validating input with external schema libraries.

## Installation

```bash
pnpm add @axrnet/validation
```

Requires Node.js 22.16.0 or later.

## Usage

```ts
import {
  validate,
  ValidationError,
  type SchemaLike
} from '@axrnet/validation';

const userSchema: SchemaLike<{ name: string }> = {
  safeParse(input) {
    if (
      typeof input === 'object' &&
      input !== null &&
      'name' in input &&
      typeof input.name === 'string'
    ) {
      return {
        success: true,
        data: { name: input.name.trim() }
      };
    }

    return {
      success: false,
      error: {
        issues: [
          {
            path: ['name'],
            code: 'invalid_type',
            message: 'Expected a string name'
          }
        ]
      }
    };
  }
};

try {
  const user = validate(userSchema, { name: ' Ada ' });
  console.log(user.name);
} catch (error) {
  if (error instanceof ValidationError) {
    console.error(error.issues);
  }
}
```

## Schema contract

A compatible schema exposes `parse(input)` and may optionally expose `safeParse(input)`.

When `safeParse` exists, AXRNET uses it. Otherwise, AXRNET calls `parse` and converts thrown errors into `ValidationError`.

A schema may be implemented by Zod, Valibot, ArkType or your own validation code, provided it follows the structural contract.

## Error formatting

`ValidationError` exposes an `issues` array.

`formatValidationIssues(issues)` converts issue paths into dot-separated strings and returns their codes and messages.

## Limitations

This package does not build schemas, define validation rules, ship a form validation system or include a validation library.

Install your chosen schema provider separately. Review provider-specific errors and transformations when integrating it.

## Public exports

`validate`, `ValidationError`, `formatValidationIssues`, `SchemaLike` and the associated issue/result types.