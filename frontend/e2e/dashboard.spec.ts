import { expect, test } from '@playwright/test';
import { isolateHousehold } from './household';

test('avisa cobros recurrentes desde el panel', async ({ page }) => {
  await isolateHousehold(page, 'Cobros del panel');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const headers = { 'X-CSRFToken': csrfToken };
  const current = await (await page.request.get('/api/v1/dashboard/current-income/')).json();
  for (const [name, amount] of [['Cámara', '1000'], ['Gremio', '500']]) {
    const response = await page.request.post('/api/v1/accounts/', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: { name, kind: 'bank', recurring_income_month: current.month, recurring_income_amount: amount },
    });
    expect(response.status()).toBe(201);
  }
  await page.goto('/app');
  const status = page.getByRole('region', { name: 'Cobros de este mes' });
  await expect(status).toContainText('0 de 2 ingresos confirmados');
  for (const [name, amount] of [['Cámara', '1.000,00'], ['Gremio', '500,00']]) {
    await page.getByRole('button', { name: 'Acreditación' }).click();
    const form = page.getByRole('region', { name: 'Acreditación' });
    await form.getByLabel('Cuenta').selectOption({ label: name });
    await expect(form).toContainText(amount);
    await expect(form).toContainText(current.date);
    await form.getByRole('button', { name: 'Confirmar cobro' }).click();
    await expect(status).toContainText(name + ' · Cobrado');
  }
  await expect(status).toContainText('2 de 2 ingresos confirmados');
  await expect(status).toContainText('Cobros completados');
  await expect(page.getByRole('button', { name: 'Acreditación' })).toHaveCount(0);
  await expect(page.getByTestId('available-balance')).toContainText('1.500,00');
  await expect(page.getByTestId('monthly-income')).toContainText('1.500,00');
  const activity = page.getByRole('region', { name: 'Actividad entre cobros' });
  await activity.getByRole('button', { name: 'Ver detalle' }).click();
  const intervals = page.getByRole('dialog', { name: 'Actividad entre cobros' });
  await expect(intervals.getByTestId('financial-interval')).toHaveCount(2);
  await expect(intervals).toContainText('Cámara · Gremio');
  await expect(intervals).toContainText('1.500,00');
  await intervals.getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(status).toContainText('2 de 2 ingresos confirmados');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('panel muestra ingresos y gastos del período en escritorio y móvil', async ({ page }) => {
  await isolateHousehold(page, 'Panel visual');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const headers = { 'X-CSRFToken': csrfToken };
  const categories = await (await page.request.get('/api/v1/categories/')).json();
  const category = categories.results.find((item: { type: string }) => item.type === 'expense');
  for (const [name, amount] of [['Cámara', '1200'], ['Gremio', '800']]) {
    const response = await page.request.post('/api/v1/accounts/', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { name, kind: 'bank', recurring_income_month: '2026-12', recurring_income_amount: amount } });
    expect(response.status()).toBe(201);
  }
  await page.goto('/app');
  const expenses = page.getByTestId('monthly-expense');
  await expect(expenses).toContainText('No hay gastos registrados');
  await expect(page.getByTestId('account-income')).toHaveCount(2);
  await expect(page.getByTestId('monthly-income')).toContainText('2.000,00');
  for (let i = 1; i <= 6; i++) {
    const response = await page.request.post('/api/v1/transactions/', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { type: 'expense', amount: String(i), category_id: category.id, effective_date: `2026-12-0${i}`, description: `Gasto ${i}` } });
    expect(response.status()).toBe(201);
    if (i === 2) {
      await page.reload();
      await expect(page.getByTestId('recent-expense')).toHaveCount(2);
    }
  }
  await page.reload();
  await expect(page.getByTestId('recent-expense')).toHaveCount(5);
  await expect(page.getByTestId('recent-expense').first()).toContainText('Gasto 6');
  await expect(page.getByTestId('recent-expense').last()).toContainText('Gasto 2');
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.classList.toggle('dark', value === 'dark'), theme);
      await expect(page.getByTestId('available-balance')).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const available = document.querySelector('[data-testid="available-balance"]')!.getBoundingClientRect();
        const income = document.querySelector('[data-testid="monthly-income"]')!.getBoundingClientRect();
        return available.bottom <= income.top;
      })).toBe(true);
      await expenses.getByRole('button', { name: 'Ver todos' }).click();
      const dialog = page.getByRole('dialog', { name: 'Gastos del mes' });
      await expect(dialog.getByTestId('expense-detail')).toHaveCount(6);
      await expect(dialog).toContainText('Sin asignar');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await dialog.getByRole('button', { name: 'Cerrar' }).click();
    }
  }
  await page.getByLabel('Mes', { exact: true }).fill('2026-11');
  await expect(expenses).toContainText('No hay gastos registrados');
  await expect(page.getByTestId('recent-expense')).toHaveCount(0);
});

test('account editing updates the dashboard forecast by effective month', async ({ page }) => {
  await isolateHousehold(page, 'Ingresos previstos');
  await page.goto('/app/accounts');
  const period = page.getByLabel('Mes', { exact: true });
  await expect(period).toHaveValue(/^\d{4}-\d{2}$/);
  const currentMonth = await period.inputValue();
  await page.getByRole('button', { name: 'Agregar cuenta' }).click();
  await page.getByLabel('Nombre', { exact: true }).fill('Cuenta sueldo');
  await page.getByLabel('Configurar ingreso mensual recurrente').check();
  await page.getByLabel('Importe mensual · ARS').fill('1000,50');
  await expect(page.getByLabel('Vigente desde')).toHaveValue(currentMonth);
  await page.getByRole('button', { name: 'Guardar cuenta' }).click();
  await expect(page.getByText('Cuenta guardada.')).toBeVisible();
  await expect(page.getByText('Ingreso recurrente vigente')).toContainText('1.000,50');

  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByLabel('Nombre', { exact: true }).fill('Sueldo actualizado');
  await page.getByLabel('Actualizar ingreso mensual recurrente').check();
  await page.getByLabel('Importe mensual · ARS').fill('1200');
  await page.getByRole('button', { name: 'Guardar cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Sueldo actualizado' })).toBeVisible();

  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(period).not.toHaveValue(currentMonth);
  const nextMonth = await period.inputValue();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByLabel('Actualizar ingreso mensual recurrente').check();
  await expect(page.getByLabel('Vigente desde')).toHaveValue(nextMonth);
  await page.getByLabel('Importe mensual · ARS').fill('1450');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Guardar cuenta' }).click();
  await expect(page.getByText('Ingreso recurrente vigente')).toContainText('1.450,00');

  await page.goto('/app');
  const income = page.getByTestId('monthly-income');
  await expect(income.locator('.kpi-amount')).toContainText('1.200,00');
  await expect(income).toContainText('Ingresos totales');
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(income.locator('.kpi-amount')).toContainText('0,00');
  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(period).toHaveValue(currentMonth);
  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(income.getByTestId('account-income')).toContainText('1.450,00');
  await expect(page.getByTestId('available-balance')).toContainText('0,00');

  await page.goto('/app/transactions');
  for (const [amount, description, reconciliation] of [
    ['100', 'Bono', ''], ['300', 'Adelanto de sueldo', 'partial'], ['850', 'Saldo de sueldo', 'final'],
  ]) {
    await page.getByRole('button', { name: 'Registrar movimiento' }).click();
    await page.getByRole('combobox', { name: 'Operación', exact: true }).selectOption('income');
    await page.getByLabel('Importe · ARS').fill(amount);
    await page.getByRole('button', { name: 'Sueldo', exact: true }).click();
    await page.getByRole('combobox', { name: 'Cuenta de destino' }).selectOption({ label: 'Sueldo actualizado' });
    if (reconciliation) {
      await page.getByRole('combobox', { name: 'Conciliación de ingreso' }).selectOption(reconciliation);
    }
    if (reconciliation) await expect(page.getByLabel('Mes del ingreso previsto')).toHaveValue(currentMonth);
    await page.getByLabel('Descripción opcional').fill(description);
    await page.getByRole('button', { name: 'Guardar ingreso' }).click();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    if (reconciliation === 'partial') {
      await page.goto('/app');
      await expect(income.locator('.kpi-amount')).toContainText('1.300,00');
      await expect(income.getByTestId('account-income')).toContainText('1.300,00');
      await page.goto('/app/transactions');
    }
  }
  await page.goto('/app');
  await expect(income.locator('.kpi-amount')).toContainText('1.250,00');
  await expect(income.getByTestId('account-income')).toContainText('1.250,00');
});

test('dashboard hierarchy, current balance, monthly navigation and account flows', async ({ page }, testInfo) => {
  await isolateHousehold(page, 'Dashboard E2E');
  await page.goto('/app/accounts');
  for (const [name, opening] of [['Efectivo panel', '100,25'], ['Banco panel', '0']]) {
    await page.getByRole('button', { name: 'Agregar cuenta' }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Saldo inicial').fill(opening);
    await page.getByLabel('Fecha de apertura').fill('2026-09-01');
    await page.getByRole('button', { name: 'Guardar cuenta' }).click();
    await expect(page.getByText('Cuenta guardada.')).toBeVisible();
  }
  await page.goto('/app/transactions');
  for (const [kind, amount] of [['income', '120,10'], ['expense', '50,05'], ['transfer', '30']]) {
    await page.getByRole('button', { name: 'Registrar movimiento' }).click();
    await page.getByRole('combobox', { name: 'Operación', exact: true }).selectOption(kind);
    await page.getByLabel('Importe · ARS').fill(amount);
    await page.getByLabel('Fecha', { exact: true }).fill('2026-10-10');
    if (kind !== 'transfer') await page.locator('fieldset button[aria-pressed]').first().click();
    await page.getByRole('combobox', { name: kind === 'income' ? 'Cuenta de destino' : 'Cuenta de origen', exact: true }).selectOption({ label: 'Efectivo panel' });
    if (kind === 'transfer') await page.getByRole('combobox', { name: 'Cuenta de destino', exact: true }).selectOption({ label: 'Banco panel' });
    await page.getByLabel('Descripción opcional').fill(`Panel ${kind}`);
    await page.getByRole('button', { name: kind === 'income' ? 'Guardar ingreso' : kind === 'expense' ? 'Guardar gasto' : 'Guardar transferencia' }).click();
    await expect(page.getByRole('heading', { name: `Panel ${kind}`, exact: true })).toBeVisible();
  }
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const categories = await (await page.request.get('/api/v1/categories/?type=expense')).json();
  const purchase = await page.request.post('/api/v1/card-purchases/', {
    headers: { 'X-CSRFToken': csrfToken, 'Idempotency-Key': crypto.randomUUID() },
    data: { description: 'Bicicleta panel', amount: '90.00', installments_count: 3, creditor: 'Bicicletería', first_due_date: '2026-11-10', category_id: categories.results[0].id },
  });
  expect(purchase.status()).toBe(201);
  await page.goto('/app');
  await page.getByLabel('Mes', { exact: true }).fill('2026-10');
  await expect(page.getByTestId('available-balance')).toContainText('170,30');
  await expect(page.getByTestId('monthly-income')).toContainText('120,10');
  await expect(page.getByTestId('monthly-expense')).toContainText('50,05');
  await expect(page.locator('.dashboard-kpis > article')).toHaveCount(3);
  await expect(page.getByTestId('monthly-income').getByTestId('account-income')).toHaveCount(1);
  await expect(page.getByTestId('monthly-income')).toContainText('Efectivo panel');
  await expect(page.getByTestId('monthly-income')).not.toContainText('Banco panel');
  await expect(page.getByRole('heading', { name: 'Compras en cuotas', exact: true })).toBeVisible();
  const purchaseRow = page.getByTestId('installment-purchase');
  await expect(purchaseRow).toHaveCount(1);
  await expect(purchaseRow).toContainText('Bicicleta panel');
  await expect(purchaseRow).toContainText('0 de 3 cuotas pagadas · 3 pendientes');
  await expect(purchaseRow).toContainText('Total de la compra$ 90,00');
  await expect(purchaseRow).toContainText('Total pagado$ 0,00');
  await expect(purchaseRow).toContainText('Total pendiente$ 90,00');
  await expect(page.getByRole('heading', { name: 'Cuentas y saldos' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Gastos por categoría' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('dashboard.png'), fullPage: true });
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(page.getByLabel('Mes', { exact: true })).toHaveValue('2026-09');
  await expect(page.getByTestId('monthly-income').locator('.kpi-amount')).toContainText('0,00');
  await expect(page.getByTestId('monthly-income')).not.toContainText('Saldos iniciales del mes');
  await expect(page.getByTestId('monthly-expense')).toContainText('0,00');
  await expect(page.getByTestId('available-balance')).toContainText('170,30');
  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(page.getByTestId('monthly-income')).toContainText('120,10');
  await page.goto('/app/accounts');
  await page.getByLabel('Mes', { exact: true }).fill('2026-10');
  await page.getByLabel('Consultar cuenta').selectOption({ label: 'Banco panel' });
  const bank = page.locator('article');
  await expect(bank).toHaveCount(1);
  await expect(bank).toContainText('Saldo actual');
  await expect(bank.locator('dl').first()).toContainText('Entradas del mes$ 30,00');
  await expect(bank.locator('dl').first()).toContainText('Ingresos del mes$ 0,00');
  await bank.locator('summary').click();
  await expect(bank).toContainText('Transferencias recibidas');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('account-summary.png'), fullPage: true });
});


test('dashboard shows account openings separately and preserves available balance', async ({ page }) => {
  await isolateHousehold(page, 'Dashboard aperturas');
  const { csrfToken } = await (await page.request.get('/api/v1/auth/csrf/')).json();
  const headers = { 'X-CSRFToken': csrfToken };
  const created = [];
  for (const [name, amount] of [['Sueldo', '1798000.00'], ['Gremio Judiciales', '345000.00']]) {
    const response = await page.request.post('/api/v1/accounts/', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: { name, kind: 'bank', opening_balance: amount, opening_date: '2026-10-10' },
    });
    expect(response.status()).toBe(201);
    created.push(await response.json());
  }
  const categories = await (await page.request.get('/api/v1/categories/')).json();
  const expenseCategory = categories.results.find((category: { type: string }) => category.type === 'expense');
  const expense = await page.request.post('/api/v1/transactions/', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { type: 'expense', account_id: created[0].id, category_id: expenseCategory.id, amount: '45000.00', effective_date: '2026-10-11' },
  });
  expect(expense.status()).toBe(201);
  await page.goto('/app');
  await page.getByLabel('Mes', { exact: true }).fill('2026-10');
  await expect(page.getByTestId('monthly-income').locator('.kpi-amount')).toContainText('0,00');
  await expect(page.getByTestId('monthly-income')).not.toContainText('Saldos iniciales del mes');
  await expect(page.getByTestId('account-income')).toHaveCount(0);
  await expect(page.getByTestId('monthly-expense')).toContainText('45.000,00');
  await expect(page.getByTestId('available-balance')).toContainText('2.098.000,00');
  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(page.getByTestId('monthly-income')).not.toContainText('Saldos iniciales del mes');
  await expect(page.getByTestId('monthly-income').locator('.kpi-amount')).toContainText('0,00');
  await expect(page.getByTestId('available-balance')).toContainText('2.098.000,00');
});
