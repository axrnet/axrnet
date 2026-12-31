import test from 'node:test';
import assert from 'node:assert/strict';
import { darkTheme, getThemeTokens, lightTheme, toCssVariables } from '../packages/ui/dist/index.js';

test('UI theme exports consistent light and dark token sets', () => {
  assert.equal(getThemeTokens('light'), lightTheme);
  assert.equal(getThemeTokens('dark'), darkTheme);
  assert.equal(lightTheme.colors.accent, '#7757ee');
  assert.notEqual(lightTheme.colors.background, darkTheme.colors.background);
});

test('theme tokens map to CSS custom properties', () => {
  const variables = toCssVariables(lightTheme);
  assert.equal(variables['--accent'], '#7757ee');
  assert.equal(variables['--surface'], '#ffffff');
  assert.equal(variables['--radius-md'], '15px');
  assert.ok(Object.isFrozen(variables));
});

test('UI primitives expose consistent accessible class contracts', async () => {
  const { buttonClass, inputClass, badgeClass, classNames } = await import('../packages/ui/dist/index.js');
  assert.equal(buttonClass('primary', 'large'), 'axr-button axr-button--primary axr-button--large');
  assert.equal(inputClass(true), 'axr-input axr-input--error');
  assert.equal(badgeClass('success'), 'axr-badge axr-badge--success');
  assert.equal(classNames('base', false, 'active', null), 'base active');
});
