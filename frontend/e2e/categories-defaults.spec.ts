import { expect, test } from '@playwright/test';
import { isolateHousehold } from './household';

test('las categorías nuevas aparecen en gastos y la transferencia interna sigue separada', async ({ page }) => {
  await isolateHousehold(page, 'Categorías de prueba');
  await page.goto('/app/quick');
  const category = page.getByLabel('Categoría', { exact: true });
  for (const name of ['Transferencia', 'Kiosco', 'Verdulería', 'Panadería', 'Carnicería', 'Supermercado', 'Limpieza', 'Indumentaria', 'Mascotas', 'Ferretería', 'Combustible', 'Suscripciones']) {
    await expect(category.locator('option').filter({ hasText: name })).toHaveCount(1);
  }
  await category.selectOption({ label: 'Transferencia' });
  await page.getByLabel('Importe · ARS').fill('10');
  await page.getByRole('button', { name: 'Guardar gasto' }).click();
  await expect(page.getByRole('status')).toContainText('Movimiento guardado');
  await page.goto('/app/transactions');
  await expect(page.locator('article').filter({ has: page.getByRole('heading', { name: 'Transferencia' }) })).toContainText('Gasto');
  await page.getByRole('button', { name: 'Registrar movimiento' }).click();
  await expect(page.getByRole('button', { name: 'Kiosco', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Operación' }).selectOption('transfer');
  await expect(page.getByRole('button', { name: 'Kiosco', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Cuenta de destino' })).toBeVisible();
});
