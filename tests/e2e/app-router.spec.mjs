import { test, expect } from '@playwright/test';

test('real Vite + React app hydrates, navigates client-side and serves dynamic/API routes', async ({ page, request }) => {
  let documentNavigations = 0;
  page.on('request', (req) => {
    if (req.isNavigationRequest() && req.resourceType() === 'document') documentNavigations += 1;
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET App Router');
  await expect(page.locator('#__AXRNET_DATA__')).toBeAttached();

  // A state update proves that the React client entry hydrated the server HTML.
  await page.getByRole('button', { name: 'Increment: 0' }).click();
  await expect(page.getByRole('button', { name: 'Increment: 1' })).toBeVisible();

  const documentCountBeforeClientNavigation = documentNavigations;
  await page.getByRole('link', { name: 'About', exact: true }).first().click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('About AXRNET');
  expect(documentNavigations).toBe(documentCountBeforeClientNavigation);

  await page.getByRole('link', { name: 'Blog', exact: true }).click();
  await expect(page).toHaveURL(/\/blog\/hello-world$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET Blog Article');
  await expect(page.getByTestId('slug')).toContainText('hello-world');

  const response = await request.get('/api/health');
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toMatchObject({ status: 'ok', framework: 'AXRNET', version: '0.9.7' });
});
