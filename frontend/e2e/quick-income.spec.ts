import { expect, test } from '@playwright/test';
import { isolateHousehold } from './household';

test('el ingreso rápido actualiza fondos y reportes sin acreditar el sueldo', async ({ page }) => {
  await isolateHousehold(page, 'Ingreso extraordinario E2E');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const { month, date } = await (await page.request.get('/api/v1/dashboard/current-income/')).json();
  const account = await page.request.post('/api/v1/accounts/', {
    headers: { 'X-CSRFToken': csrfToken, 'Idempotency-Key': crypto.randomUUID() },
    data: { name: 'Banco', kind: 'bank', opening_balance: '100', recurring_income_month: month, recurring_income_amount: '500' },
  });
  expect(account.status()).toBe(201);
  const categories = await (await page.request.get('/api/v1/categories/?type=expense')).json();
  const purchase = await page.request.post('/api/v1/card-purchases/', {
    headers: { 'X-CSRFToken': csrfToken, 'Idempotency-Key': crypto.randomUUID() },
    data: { description: 'Compra pendiente', creditor: 'Tienda', amount: '40', installments_count: 1, first_due_date: date, category_id: categories.results[0].id },
  });
  expect(purchase.status()).toBe(201);
  const projectionUrl = '/api/v1/reports/projection/?horizon=3';
  const before = await (await page.request.get(projectionUrl)).json();

  if (page.viewportSize()?.width === 360) await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/app');
  await page.getByLabel('Mes', { exact: true }).fill(month);
  const available = page.getByTestId('available-balance');
  await expect(available.locator('.available-amount')).toContainText('60,00');
  const actions = page.getByRole('navigation', { name: 'Acciones rápidas' });
  await expect(actions).toBeVisible();
  expect(await actions.evaluate(node => node.previousElementSibling?.getAttribute('data-testid'))).toBe('available-balance');
  await expect(page.getByRole('link', { name: '+ Gasto rápido', exact: true })).toHaveCount(0);
  const expense = actions.getByRole('link', { name: /Registrar gasto/ });
  const income = actions.getByRole('button', { name: /Registrar ingreso/ });
  await expense.click();
  await expect(page.getByRole('heading', { name: 'Registrar un gasto' })).toBeVisible();
  await page.goBack();
  await expect(actions).toBeVisible();
  const [left, right] = await Promise.all([expense.boundingBox(), income.boundingBox()]);
  expect(left).not.toBeNull();
  expect(right).not.toBeNull();
  expect(left!.y).toBeCloseTo(right!.y, 0);
  expect(left!.width).toBeCloseTo(right!.width, 0);
  expect(left!.height).toBeCloseTo(right!.height, 0);
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await income.evaluate(node => getComputedStyle(node).backgroundColor);
  const dialog = page.getByRole('dialog', { name: 'Registrar ingreso' });
  await income.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(income).toBeFocused();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => income.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(light);

  await income.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(dialog.getByLabel('Conciliación de ingreso')).toHaveCount(0);
  await dialog.getByText('Fecha y nota').click();
  await expect(dialog.getByLabel('Fecha', { exact: true })).toHaveValue(date);
  await dialog.getByLabel('Descripción opcional').fill('Venta extraordinaria');
  await dialog.getByLabel('Importe · ARS').fill('75,50');
  await dialog.getByLabel('Categoría', { exact: true }).selectOption({ label: 'Otros ingresos' });
  await expect(dialog.getByRole('button', { name: 'Guardar ingreso' })).toBeDisabled();
  await dialog.getByLabel('Cuenta de destino').selectOption({ label: 'Banco' });
  let writes = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/transactions/')) writes++;
  });
  await dialog.locator('form').evaluate(node => {
    const form = node as HTMLFormElement;
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(dialog.getByRole('status')).toContainText('Movimiento guardado');
  expect(writes).toBe(1);
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await expect(available.locator('.available-amount')).toContainText('135,50');
  await expect(available).toContainText('175,50');
  await expect(available).toContainText('40,00');
  await expect(page.getByTestId('monthly-income')).toContainText('575,50');
  await expect(page.getByRole('region', { name: 'Cobros de este mes' })).toContainText('Banco · Pendiente');
  const after = await (await page.request.get(projectionUrl)).json();
  expect(after.monthly).toEqual(before.monthly);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.goto('/app/reports');
  const effectiveIncome = () => page.locator('article').filter({ has: page.getByRole('heading', { name: 'Ingresos efectivos', exact: true }) });
  await expect(effectiveIncome()).toContainText('75,50');
  await page.getByRole('navigation', { name: 'Vistas de reportes' }).getByRole('button', { name: 'Ahorro' }).click();
  await expect(effectiveIncome()).toContainText('75,50');
  const savings = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Ahorro efectivo del período' }) });
  await expect(savings).toContainText('75,50');
});
