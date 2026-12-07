import { expect, test } from '@playwright/test';
import { isolateHousehold } from './household';

test('panel reúne cuotas, gastos y reservas actuales', async ({ page }) => {
  await isolateHousehold(page, 'Cuotas del panel');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const headers = { 'X-CSRFToken': csrfToken };
  const current = await (await page.request.get('/api/v1/dashboard/current-income/')).json();
  const [year, month] = current.month.split('-').map(Number);
  const previousDate = new Date(Date.UTC(year, month - 2, 10)).toISOString().slice(0, 10);
  const account = await page.request.post('/api/v1/accounts/', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { name: 'Banco cuotas', kind: 'bank', opening_balance: '200', opening_date: previousDate },
  });
  const accountData = await account.json();
  const categories = await (await page.request.get('/api/v1/categories/?type=expense')).json();
  const category = categories.results[0];
  const purchase = await page.request.post('/api/v1/card-purchases/', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { description: 'Bicicleta', amount: '120', installments_count: 3, creditor: 'Tienda', first_due_date: previousDate, category_id: category.id },
  });
  expect(purchase.status()).toBe(201);
  const purchaseData = await purchase.json();
  const pay = await page.request.post(`/api/v1/card-installments/${purchaseData.installments[1].id}/pay/`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { account_id: accountData.id, amount: '10', effective_date: current.date },
  });
  expect(pay.status()).toBe(200);
  const expense = await page.request.post('/api/v1/transactions/', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { type: 'expense', amount: '5', category_id: category.id, effective_date: current.date, description: 'Almuerzo' },
  });
  expect(expense.status()).toBe(201);
  await page.goto('/app');
  const available = page.getByTestId('available-balance');
  await expect(available.locator('.kpi-amount')).toContainText('115,00');
  await expect(available).toContainText('Fondos reales actuales$ 185,00');
  await expect(available).toContainText('Cuotas pendientes del mes actual$ 30,00');
  await expect(available).toContainText('Cuotas vencidas anteriores$ 40,00');
  const expenses = page.getByTestId('monthly-expense');
  await expect(expenses.locator('.kpi-amount')).toContainText('45,00');
  await expect(expenses).toContainText('Bicicleta · Cuota 2/3');
  await expect(expenses).toContainText('Parcialmente pagada');
  await expenses.getByRole('button', { name: 'Ver todos' }).click();
  const dialog = page.getByRole('dialog', { name: 'Gastos del mes' });
  await expect(dialog.getByTestId('expense-detail')).toHaveCount(2);
  await expect(dialog).toContainText('Almuerzo');
  await expect(dialog).toContainText('Bicicleta · Cuota 2/3');
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await page.goto('/app/installments');
  await page.getByRole('button', { name: 'Pagar cuota' }).nth(1).click();
  await page.getByRole('combobox', { name: 'Cuenta de origen' }).selectOption({ index: 1 });
  await page.getByLabel('Fecha de pago').fill(current.date);
  await page.getByRole('button', { name: 'Registrar pago' }).click();
  await expect(page.getByText('Pago efectuado', { exact: false }).first()).toBeVisible();
  await page.goto('/app');
  await expect(available.locator('.kpi-amount')).toContainText('115,00');
  await expect(available).toContainText('Fondos reales actuales$ 155,00');
  await expect(available).toContainText('Cuotas pendientes del mes actual$ 0,00');
  await expect(page.getByTestId('monthly-expense')).toContainText('Pagada');
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(available).toContainText('Disponible actual al');
  await expect(page.getByTestId('monthly-expense')).toContainText('Bicicleta · Cuota 1/3');
  await page.getByTestId('monthly-expense').getByRole('button', { name: 'Ver todos' }).click();
  await expect(dialog).toContainText('El estado de las cuotas corresponde al');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
