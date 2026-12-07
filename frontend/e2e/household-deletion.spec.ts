import { expect, test } from '@playwright/test';
import { isolateHousehold } from './household';

test.use({
  storageState: async ({}, use, testInfo) => {
    await use(`e2e/.auth/${testInfo.project.name}-deletion.json`);
  },
});

test('el titular elimina un hogar y puede crear uno nuevo', async ({ page }, testInfo) => {
  await isolateHousehold(page, 'Hogar temporal');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const created = await page.request.post('/api/v1/accounts/', {
    headers: { 'X-CSRFToken': csrfToken, 'Idempotency-Key': crypto.randomUUID() },
    data: { name: 'Cuenta temporal', kind: 'bank', opening_balance: '100' },
  });
  expect(created.status()).toBe(201);
  await page.goto('/app/households');
  await page.getByRole('button', { name: 'Eliminar hogar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Eliminar hogar' });
  await expect(dialog).toContainText('irreversible');
  const confirmation = dialog.getByRole('textbox');
  await confirmation.fill('Hogar temporal ');
  await expect(dialog.getByRole('button', { name: 'Eliminar definitivamente' })).toBeDisabled();
  await confirmation.fill('Hogar temporal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Eliminar definitivamente' }).click();
  await expect(page.getByRole('status')).toContainText('Hogar eliminado');
  await expect(page.getByText('Hogar temporal', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Seleccionar', exact: true }).click();
  const name = `E2E ${testInfo.project.name}-deletion`;
  await expect(page.getByText(`${name} · Activo`)).toBeVisible();
  await page.getByRole('button', { name: 'Eliminar hogar', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(name);
  await page.getByRole('button', { name: 'Eliminar definitivamente' }).click();
  await expect(page).toHaveURL(/\/onboarding/);
  await expect(page.getByRole('status')).toContainText('Hogar eliminado');
  await page.getByLabel('Nombre del hogar').fill('Hogar nuevo');
  await page.getByRole('button', { name: 'Crear hogar' }).click();
  await expect(page).toHaveURL(/\/app/);
  await expect(page.getByRole('heading', { name: 'Panel financiero' })).toBeVisible();
});
