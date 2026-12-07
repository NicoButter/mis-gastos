import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { FinanceService, FinancialAccount, Operation, Summary } from '../../core/finance.service';
import { OperationFormComponent } from './operation-form.component';
import { TransactionsPageComponent } from './transactions-page.component';
import { AccountsPageComponent } from './accounts-page.component';
import { DashboardPageComponent } from '../home/dashboard-page.component';

const account: FinancialAccount = { id: 'account-a', name: 'Efectivo', kind: 'cash', currency: 'ARS', description: '', is_active: true, balance: '0.00' };
const operation: Operation = { id: 'operation-a', type: 'expense', amount: '10.25', currency: 'ARS', effective_date: '2026-10-09', description: '', account_id: account.id, destination_id: null, category_id: 'expense-a', account_name: account.name, destination_name: null, category_name: 'Alimentos', creator_name: 'Persona', status: 'posted', revision: 1, can_edit: true };
const emptySummary: Summary = { general_available: '0.00', funds_as_of: '2026-10-01', pending_current_month: '0.00', pending_overdue: '0.00', spendable: '0.00', selected_month_installments: [], available_balances: [{ currency: 'ARS', amount: '0.00' }], currency: 'ARS', month: '2026-10', balance: '0.00', income: '0.00', expense: '0.00', net: '0.00', count: 0, accounts: [], recent: [], distribution: [] };

describe('financial screens', () => {
  let auth: { activeHousehold: ReturnType<typeof signal<{id: string; name: string} | null>> };
  let finance: { list: ReturnType<typeof vi.fn>; all: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn>; read: ReturnType<typeof vi.fn>; changed: ReturnType<typeof signal<number>> };
  beforeEach(() => {
    auth = { activeHousehold: signal({ id: 'home-a', name: 'Hogar A' }) };
    finance = { list: vi.fn(async () => ({count: 0, next: null, previous: null, results: []})), all: vi.fn(async (resource: string) => resource === 'transactions' ? [] : resource === 'accounts' ? [account, { ...account, id: 'account-b', name: 'Banco' }] : [{ id: 'expense-a', name: 'Alimentos', type: 'expense', is_active: true }, { id: 'income-a', name: 'Sueldo', type: 'income', is_active: true }]), write: vi.fn(async () => operation), read: vi.fn(async () => emptySummary), changed: signal(0) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: AuthService, useValue: auth }, { provide: FinanceService, useValue: finance }] });
  });

  it('creates an account with a decimal opening balance', async () => {
    const fixture = TestBed.createComponent(AccountsPageComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.edit(); component.draft.name = 'Banco'; component.draft.opening_balance = '100,25'; await component.save();
    expect(finance.write).toHaveBeenCalledWith('accounts/', expect.objectContaining({ opening_balance: '100.25', name: 'Banco' }), expect.any(String), false);
  });

  it.each(['expense', 'income', 'transfer'])('registers a real %s request', async type => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.draft = { type, amount: '10,25', account_id: account.id, category_id: type === 'income' ? 'income-a' : 'expense-a', destination_id: 'account-b', effective_date: '2026-10-09', description: 'Real' };
    await component.save();
    expect(finance.write).toHaveBeenCalledWith(type === 'transfer' ? 'transfers/' : 'transactions/', expect.objectContaining({ amount: '10.25', type, destination_id: type === 'transfer' ? 'account-b' : null }), expect.any(String), false);
  });

  it('rejects zero, excessive precision and transfers to the same account', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.draft.account_id = account.id; component.draft.category_id = 'expense-a';
    for (const amount of ['0', '-1', '1.001']) { component.draft.amount = amount; await component.save(); }
    component.draft.amount = '10'; component.draft.type = 'transfer'; component.draft.destination_id = account.id; await component.save();
    expect(finance.write).not.toHaveBeenCalled();
  });

  it('blocks double submission and retains its key for an identical retry', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.draft.amount = '10'; component.draft.account_id = account.id; component.draft.category_id = 'expense-a';
    let fail!: (reason: Error) => void; finance.write.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = component.save(); await component.save(); expect(finance.write).toHaveBeenCalledTimes(1); const key = finance.write.mock.calls[0][2];
    fail(new Error('Offline')); await first; expect(component.error()).toContain('reintentá'); await component.save(); expect(finance.write.mock.calls[1][2]).toBe(key);
  });

  it('quick mode shows the expense flow and confirmation without navigating', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.componentRef.setInput('quick', true); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Guardar gasto'); expect(fixture.nativeElement.querySelector('select[name="type"]')).toBeNull();
    const component = fixture.componentInstance; component.draft.amount = '10'; component.draft.account_id = account.id; component.draft.category_id = 'expense-a'; await component.save();
    expect(component.success()).toContain('Podés registrar otro'); expect(component.draft.amount).toBe('');
  });

  it('quick mode defaults to no account, accepts an optional account and resets', async () => {
    const options = [{ id: 'expense-a', name: 'Alimentos', type: 'expense', is_active: true }, { id: 'income-a', name: 'Sueldo', type: 'income', is_active: true }];
    finance.all.mockImplementation(async (resource: string) => resource === 'accounts' ? [
      { ...account, usage_count: 2 },
      { ...account, id: 'archived', is_active: false, usage_count: 100 },
      { ...account, id: 'account-b', name: 'Banco', usage_count: 8 },
    ] : options);
    const fixture = TestBed.createComponent(OperationFormComponent);
    fixture.componentRef.setInput('quick', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(component.draft.account_id).toBe('');
    const category = fixture.nativeElement.querySelector('select[name="category"]') as HTMLSelectElement;
    expect(Array.from(category.options, option => option.text)).toEqual(['Elegí una categoría', 'Alimentos']);
    expect(fixture.nativeElement.querySelector('details').open).toBe(false);
    component.draft.amount = '12,50';
    category.value = 'expense-a'; category.dispatchEvent(new Event('change'));
    const accountSelect = fixture.nativeElement.querySelector('select[name="account"]') as HTMLSelectElement;
    accountSelect.value = account.id; accountSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    await component.save();
    expect(finance.write).toHaveBeenCalledWith('transactions/', expect.objectContaining({ amount: '12.50', account_id: account.id, category_id: 'expense-a', effective_date: component.today() }), expect.any(String), false);
    expect(component.draft.account_id).toBe('');
    expect(component.draft.category_id).toBe('');
    expect(component.draft.amount).toBe('');
  });

  it('saves a quick expense without accounts and allows later account corrections', async () => {
    finance.all.mockImplementation(async (resource: string) => resource === 'accounts' ? [] : [{ id: 'expense-a', name: 'Alimentos', type: 'expense', is_active: true }]);
    const fixture = TestBed.createComponent(OperationFormComponent);
    fixture.componentRef.setInput('quick', true); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(fixture.nativeElement.textContent).not.toContain('Necesitás una cuenta activa');
    component.draft.amount = '20'; component.draft.category_id = 'expense-a';
    await component.save();
    expect(finance.write).toHaveBeenCalledWith('transactions/', expect.objectContaining({ account_id: null, amount: '20', effective_date: component.today() }), expect.any(String), false);
    expect(component.draft.account_id).toBe('');
    expect(component.draft.category_id).toBe('');
    finance.all.mockImplementation(async (resource: string) => resource === 'accounts' ? [account] : [{ id: 'expense-a', name: 'Alimentos', type: 'expense', is_active: true }]);
    fixture.componentRef.setInput('quick', false);
    fixture.componentRef.setInput('operation', { ...operation, account_id: null, account_name: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.draft.account_id).toBe('');
    component.draft.account_id = account.id; await component.save();
    expect(finance.write).toHaveBeenLastCalledWith('transactions/operation-a/', expect.objectContaining({ account_id: account.id, expected_revision: 1 }), expect.any(String), true);
    component.draft.account_id = ''; await component.save();
    expect(finance.write).toHaveBeenLastCalledWith('transactions/operation-a/', expect.objectContaining({ account_id: null, expected_revision: 1 }), expect.any(String), true);
  });

  it('displays an empty dashboard with actual zeros and refreshes after writes', async () => {
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No hay ingresos para este mes'); expect(fixture.nativeElement.textContent).toContain('$ 0,00');
    finance.read.mockResolvedValue({ ...emptySummary, income: '250.00' }); finance.changed.update(n => n + 1); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.summary()?.income).toBe('250.00');
  });

  it('clears financial data and resets form context on household change', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.componentInstance.draft.account_id = account.id;
    finance.all.mockResolvedValue([]); auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.accounts()).toEqual([]); expect(fixture.componentInstance.draft.account_id).toBe('');
  });
  it('locks inputs while saving and ignores an old household completion', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.draft.amount = '10'; component.draft.account_id = account.id; component.draft.category_id = 'expense-a';
    let finish!: (value: Operation) => void;
    finance.write.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const request = component.save(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('fieldset').disabled).toBe(true);
    auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    component.draft.amount = '42'; finish(operation); await request;
    expect(component.draft.amount).toBe('42'); expect(component.success()).toBe('');
  });

  it('rejects stale account and category selections', async () => {
    const fixture = TestBed.createComponent(OperationFormComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.draft.amount = '10'; component.draft.account_id = 'archived'; component.draft.category_id = 'expense-a';
    await component.save(); component.draft.account_id = account.id; component.draft.category_id = 'inactive'; await component.save();
    expect(finance.write).not.toHaveBeenCalled();
  });

  it('keeps a new household account form intact after an old write completes', async () => {
    const fixture = TestBed.createComponent(AccountsPageComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance; component.edit(); component.draft.name = 'Old';
    let finish!: (value: Operation) => void; finance.write.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const request = component.save(); auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    component.edit(); component.draft.name = 'New'; finish(operation); await request;
    expect(component.showForm()).toBe(true); expect(component.draft.name).toBe('New'); expect(component.success()).toBe('');
  });

  it('discards a pending audit history after switching households', async () => {
    const fixture = TestBed.createComponent(TransactionsPageComponent); fixture.detectChanges(); await fixture.whenStable();
    let finish!: (value: unknown) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const request = fixture.componentInstance.history(operation);
    auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    finish({ count: 1, next: null, previous: null, results: [{ action: 'old-home', created_at: '2026-10-01', actor_name: 'Old', before: {}, after: {} }] });
    await request; expect(fixture.componentInstance.events()).toBeNull();
  });

  it('renders only dashboard totals, income by account and purchase progress', async () => {
    finance.read.mockResolvedValue({ ...emptySummary, spendable: '123.45', general_available: '123.45', balance: '999.00', available_balances: [{ currency: 'ARS', amount: '123.45' }], income: '100.00', expense: '150.25', net: '-50.25', accounts: [{ ...account, name: 'Banco', monthly_income: '100.00' }], installment_purchases: [{ id: 'purchase-a', description: 'Heladera', card_name: 'Visa', creditor: '', amount: '600.00', installments_count: 6, paid_installments: 2, remaining_installments: 4, paid_amount: '225.00', pending_amount: '375.00' }] });
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('[data-testid="available-balance"]')?.textContent).toContain('123,45');
    expect(element.querySelector('[data-testid="available-balance"]')?.textContent).not.toContain('999,00');
    expect(element.querySelector('[data-testid="monthly-income"]')?.textContent).toContain('100,00');
    expect(element.querySelector('[data-testid="monthly-expense"]')?.textContent).toContain('150,25');
    expect(element.querySelector('[data-testid="account-income"]')?.textContent).toContain('Banco');
    expect(element.querySelector('[data-testid="account-income"]')?.textContent).toContain('100,00');
    const purchase = element.querySelector('[data-testid="installment-purchase"]')?.textContent;
    expect(purchase).toContain('2 de 6 cuotas pagadas · 4 pendientes');
    expect(purchase).toContain('600,00');
    expect(purchase).toContain('225,00');
    expect(purchase).toContain('375,00');
    expect(element.querySelectorAll('.dashboard-kpis > article')).toHaveLength(3);
    expect(element.querySelectorAll('section')).toHaveLength(3);
    for (const title of ['Resultado del mes', 'Cuentas y saldos', 'Gastos por categoría', 'Últimos movimientos', 'Próximos gastos recurrentes']) expect(element.textContent).not.toContain(title);
    expect(element.textContent).toContain('Fondos reales actuales');
  });

  it('combines installments and expenses while displaying current reservations', async () => {
    finance.read.mockResolvedValue({ ...emptySummary, month: '2026-09', funds_as_of: '2026-10-01',
      general_available: '30.00', spendable: '-10.00', pending_current_month: '25.00', pending_overdue: '15.00', expense: '75.00',
      selected_month_installments: [
        { id: 'i1', description: 'Compra', number: 1, installments_count: 3, due_date: '2026-09-20', amount: '40.00', paid_amount: '10.00', pending_amount: '30.00', status: 'partial', is_overdue: true },
        { id: 'i2', description: 'Otra compra', number: 2, installments_count: 3, due_date: '2026-09-10', amount: '20.00', paid_amount: '20.00', pending_amount: '0.00', status: 'paid', is_overdue: false },
      ],
    });
    finance.all.mockResolvedValue([{ ...operation, id: 'expense', description: 'Comida', amount: '15.00', effective_date: '2026-09-15', account_id: null, account_name: null }]);
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const available = element.querySelector('[data-testid="available-balance"]')!;
    expect(available.textContent).toContain('−$ 10,00');
    expect(available.textContent).toContain('Cuotas vencidas anteriores');
    expect(available.textContent).toContain('2026-10-01');
    const rows = Array.from(element.querySelectorAll('[data-testid="recent-expense"]'));
    expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('Compra · Cuota 1/3'), expect.stringContaining('Comida'), expect.stringContaining('Otra compra · Cuota 2/3')]);
    expect(rows[0].textContent).toContain('Parcialmente pagada');
    expect(rows[2].textContent).toContain('Pagada');
    expect(element.querySelector('[data-testid="monthly-expense"] .kpi-amount')?.textContent).toContain('75,00');
    fixture.componentInstance.showExpenses.set(true); fixture.detectChanges();
    expect(element.querySelectorAll('[data-testid="expense-detail"]')).toHaveLength(3);
    expect(element.querySelector('[role="dialog"]')?.textContent).toContain('El estado de las cuotas corresponde al 2026-10-01');
  });

  it('shows actual, pending and projected income separately from opening balances', async () => {
    finance.read.mockResolvedValue({ ...emptySummary, income: '150.25', pending_recurring_income: '50.00', projected_income: '200.25', accounts: [
      { ...account, name: 'Sueldo', monthly_income: '100.10', pending_recurring_income: '50.00', monthly_opening: '1798000.00', monthly_transfer_in: '300.00', balance: '1755000.00' },
      { ...account, id: 'account-b', name: 'Gremio Judiciales', monthly_income: '50.15', monthly_opening: '345000.00', balance: '345000.00' },
    ] });
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('[data-testid="monthly-income"] .kpi-amount')?.textContent).toContain('200,25');
    const rows = element.querySelectorAll('[data-testid="account-income"]');
    expect(rows[0].textContent).toContain('150,10');
    expect(rows[1].textContent).toContain('50,15');
    expect(element.textContent).not.toContain('Ingresos reales');
    expect(element.textContent).not.toContain('Ingresos previstos pendientes');
    expect(element.textContent).not.toContain('Saldos iniciales del mes');
    finance.read.mockResolvedValue({ ...emptySummary, month: '2026-11', accounts: [
      { ...account, name: 'Sueldo', monthly_income: '0.00', monthly_opening: '0.00', balance: '1755000.00' },
    ] });
    fixture.componentInstance.changePeriod('2026-11'); await fixture.whenStable(); fixture.detectChanges();
    expect(element.querySelector('[data-testid="monthly-income"] .kpi-amount')?.textContent).toContain('0,00');
    expect(element.textContent).not.toContain('Saldos iniciales del mes');
    expect(fixture.componentInstance.accountIncome({ ...account, monthly_income: '0.01', pending_recurring_income: '9999999999999999.99' })).toContain('10.000.000.000.000.000,00');
  });

  it('distinguishes an explicitly zero income from an unconfigured account', async () => {
    finance.read.mockResolvedValue({ ...emptySummary, accounts: [
      { ...account, name: 'Sin configurar', recurring_income_amount: null },
      { ...account, id: 'zero', name: 'Ingreso pausado', recurring_income_amount: '0.00' },
      { ...account, id: 'salary', name: 'Salario', recurring_income_amount: '100.00', pending_recurring_income: '100.00' },
    ] });
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const rows = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="account-income"]')) as HTMLElement[];
    expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('Ingreso pausado'), expect.stringContaining('Salario')]);
    expect(rows[0].textContent).toContain('0,00');
    expect(rows[1].textContent).toContain('100,00');
  });

  it('restores the accreditation action when the server reports a new month', async () => {
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    component.currentIncome.set({ month: '2026-12', date: '2026-12-31', accounts: [
      { ...account, recurring_income_amount: '100.00', pending_recurring_income: '0.00' },
    ] });
    expect(component.pendingAccounts()).toHaveLength(0);
    finance.read.mockResolvedValue({ month: '2027-01', date: '2027-01-01', accounts: [
      { ...account, recurring_income_amount: '100.00', pending_recurring_income: '100.00' },
    ] });
    await component['refreshIncomeMonth']('home-a');
    expect(component.pendingAccounts()).toHaveLength(1);
    expect(component.currentIncome()?.month).toBe('2027-01');
  });

  it('changes dashboard period and ignores an older response while preserving the current balance', async () => {
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable();
    let finish!: (value: Summary) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    finance.read.mockResolvedValue({ ...emptySummary, month: '2026-09', income: '42.10', available_balances: [{ currency: 'ARS', amount: '75.25' }] });
    fixture.componentInstance.month = '2026-09'; await fixture.componentInstance.load(); fixture.detectChanges();
    expect(finance.read).toHaveBeenCalledWith('dashboard/summary/', { month: '2026-09' });
    expect(fixture.componentInstance.summary()?.income).toBe('42.10');
    finish({ ...emptySummary, income: '999.00' }); await pending;
    expect(fixture.componentInstance.summary()?.income).toBe('42.10');
    finance.changed.update(value => value + 1); fixture.detectChanges(); await fixture.whenStable();
    expect(finance.read).toHaveBeenCalledWith('dashboard/summary/', { month: '2026-09' });
  });

  it('clears dashboard KPIs on household change and discards a stale response', async () => {
    const fixture = TestBed.createComponent(DashboardPageComponent); fixture.detectChanges(); await fixture.whenStable();
    let finish!: (value: Summary) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    finish({ ...emptySummary, available_balances: [{ currency: 'ARS', amount: '999.99' }] }); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.summary()?.available_balances[0].amount).toBe('0.00');
    expect(fixture.nativeElement.textContent).not.toContain('999,99');
  });

  it('shows account flows separately, selects one account and refreshes on month and writes', async () => {
    finance.all.mockResolvedValue([{ ...account, balance: '90.25', monthly_income: '100.00', monthly_expense: '10.00', monthly_inflow: '150.00', monthly_outflow: '60.00' }, { ...account, id: 'account-b', name: 'Banco' }]);
    const fixture = TestBed.createComponent(AccountsPageComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const component = fixture.componentInstance; const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement; select.value = account.id; select.dispatchEvent(new Event('change')); await fixture.whenStable(); fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Entradas del mes'); expect(text).toContain('150,00');
    expect(text).toContain('Ingresos del mes'); expect(text).toContain('100,00');
    expect(text).toContain('Salidas del mes'); expect(text).toContain('60,00');
    expect(text).toContain('Gastos del mes'); expect(text).toContain('10,00');
    expect(fixture.nativeElement.querySelectorAll('article')).toHaveLength(1);
    component.changePeriod('2026-09'); await fixture.whenStable();
    expect(finance.all).toHaveBeenLastCalledWith('accounts', { month: '2026-09' });
    finance.changed.update(value => value + 1); fixture.detectChanges(); await fixture.whenStable();
    expect(finance.all).toHaveBeenLastCalledWith('accounts', { month: '2026-09' });
    finance.all.mockResolvedValue([]); auth.activeHousehold.set({ id: 'home-b', name: 'Hogar B' }); fixture.detectChanges(); await fixture.whenStable();
    expect(component.accounts()).toEqual([]); expect(component.selectedAccountId).toBe('');
  });

  it('discards account summaries from an older period', async () => {
    const fixture = TestBed.createComponent(AccountsPageComponent); fixture.detectChanges(); await fixture.whenStable();
    let finish!: (value: FinancialAccount[]) => void;
    finance.all.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    finance.all.mockResolvedValue([{ ...account, monthly_income: '42.00' }]);
    fixture.componentInstance.changePeriod('2026-08'); await fixture.whenStable();
    finish([{ ...account, monthly_income: '999.00' }]); await pending;
    expect(fixture.componentInstance.accounts()[0].monthly_income).toBe('42.00');
  });

});
