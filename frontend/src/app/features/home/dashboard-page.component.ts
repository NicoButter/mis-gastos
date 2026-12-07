import { ChangeDetectionStrategy, Component, effect, inject, NgZone, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { FinanceService, FinancialAccount, MonthlyInstallment, Operation, Summary, cents, financeError, localDate, money } from '../../core/finance.service';

import { PeriodSelectorComponent } from '../../shared/period-selector.component';

type ExpenseItem =
  | { type: 'expense'; date: string; id: string; amount: string; operation: Operation }
  | { type: 'installment'; date: string; id: string; amount: string; installment: MonthlyInstallment };

@Component({
  imports: [PeriodSelectorComponent, RouterLink, FormsModule],
  template: `
    <header class="flex flex-wrap justify-between gap-4"><div><p class="text-sm font-semibold text-brand-700">{{ auth.activeHousehold()?.name || 'Seleccioná un hogar' }}</p><h1 class="text-3xl font-black mt-1">Panel financiero</h1></div><div class="flex flex-wrap gap-3">@if (pendingAccounts().length) { <button class="btn-primary" (click)="openIncome()">Acreditación</button> }<a routerLink="/app/quick" class="btn-primary">+ Gasto rápido</a></div></header>
    @if (incomeForm()) {
      @if (currentIncome(); as current) {
        <section class="finance-card mt-4 max-w-md" aria-label="Acreditación">
          <div class="grid gap-3">
            <label>Cuenta<select class="form-input" [(ngModel)]="selectedIncome"><option value="">Seleccioná una cuenta</option>@for (account of pendingAccounts(); track account.id) { <option [value]="account.id">{{ account.name }}</option> }</select></label>
            @if (selectedAccount(); as account) { <p>Importe pendiente · <strong>{{ money(account.pending_recurring_income ?? '0', account.currency) }}</strong></p><p class="text-sm text-slate-500">Fecha de cobro · {{ current.date }}</p> }
            @if (incomeError()) { <p class="notice-error" role="alert">{{ incomeError() }}</p> }
            <div class="flex flex-wrap gap-3"><button class="btn-primary" [disabled]="!selectedAccount() || incomeBusy()" (click)="confirmIncome()">{{ incomeBusy() ? 'Guardando…' : 'Confirmar cobro' }}</button><button [disabled]="incomeBusy()" (click)="incomeForm.set(false)">Cancelar</button></div>
          </div>
        </section>
      }
    }
    <div class="mt-6"><gst-period-selector [month]="month" (monthChange)="changePeriod($event)" /></div>
    @if (error()) { <p class="notice-error" role="alert">{{ error() }}</p><button class="underline" (click)="load()">Reintentar</button> }
    @if (loading()) { <p class="mt-6" role="status">Cargando resumen…</p> }
    @if (summary(); as data) {
      <section class="dashboard-kpis mt-6" aria-label="Resumen financiero">
        <article class="available-card" data-testid="available-balance">
          <h2 class="text-base font-semibold text-teal-100">Disponible para gastar</h2>
          <p class="kpi-amount available-amount">{{ money(data.spendable, data.currency) }}</p>
          <dl class="mt-4 grid gap-2 text-sm text-teal-100">
            <div class="flex flex-wrap justify-between gap-x-3"><dt>Fondos reales actuales</dt><dd>{{ money(data.general_available, data.currency) }}</dd></div>
            <div class="flex flex-wrap justify-between gap-x-3"><dt>Cuotas pendientes del mes actual</dt><dd>{{ money(data.pending_current_month, data.currency) }}</dd></div>
            @if (hasOverdue(data)) { <div class="flex flex-wrap justify-between gap-x-3"><dt>Cuotas vencidas anteriores</dt><dd>{{ money(data.pending_overdue, data.currency) }}</dd></div> }
          </dl>
          @if (data.month !== data.funds_as_of.slice(0, 7)) { <p class="mt-3 text-xs text-teal-100">Disponible actual al {{ data.funds_as_of }}.</p> }
        </article>
        <article class="finance-card" data-testid="monthly-income">
          <h2 class="text-sm font-semibold text-slate-500">Ingresos totales</h2>
          <p class="kpi-amount text-brand-700 dark:text-teal-300">{{ projectedIncome(data) }}</p>
          <dl class="mt-4 text-sm">
            @for (account of incomeAccounts(data); track account.id) {
              <div class="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2" data-testid="account-income"><dt class="min-w-0 break-words">{{ account.name }}</dt><dd class="font-semibold">{{ accountIncome(account) }}</dd></div>
            } @empty { <div class="text-slate-500">No hay ingresos para este mes.</div> }
          </dl>
        </article>
        <article class="finance-card" data-testid="monthly-expense">
          <h2 class="text-sm font-semibold text-slate-500">Gastos de este mes</h2>
          <p class="kpi-amount">{{ money(data.expense, data.currency) }}</p>
          <p class="mt-3 text-sm text-slate-500">Resultado mensual · {{ money(data.net, data.currency) }}</p>
          @for (item of expenseItems(data).slice(0, 5); track item.type + item.id) { <div class="flex justify-between gap-3 py-2 text-sm" data-testid="recent-expense"><span class="min-w-0 break-words">@if (item.type === 'installment') { {{ item.installment.description }} · Cuota {{ item.installment.number }}/{{ item.installment.installments_count }}<span class="block text-xs text-slate-500">{{ installmentStatus(item.installment) }}</span> } @else { {{ item.operation.description || item.operation.category_name }} }</span><strong class="shrink-0">{{ money(item.amount, data.currency) }}</strong></div> } @empty { <p class="mt-3 text-sm text-slate-500">No hay gastos registrados este mes.</p> }
          @if (expenseItems(data).length) { <button class="mt-3 underline text-sm" (click)="showExpenses.set(true)">Ver todos</button> }
        </article>
      </section>
      <section class="finance-card mt-6" aria-label="Actividad entre cobros">
        <h2 class="text-lg font-bold">Actividad entre cobros</h2>
        @if ((data.financial_intervals ?? []).length) {
          <p class="mt-2 text-sm text-slate-500">{{ data.financial_intervals!.length }} intervalos · gastos por fecha efectiva</p>
          <button class="mt-2 text-sm underline" (click)="showIntervals.set(true)">Ver detalle</button>
        } @else { <p class="mt-2 text-sm text-slate-500">Todavía no hay actividad para este período.</p> }
      </section>
      @if (showIntervals()) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" (click)="showIntervals.set(false)" (keydown.escape)="showIntervals.set(false)">
          <section role="dialog" aria-modal="true" aria-labelledby="intervals-title" class="finance-card w-full max-w-2xl max-h-[85vh] overflow-auto" (click)="$event.stopPropagation()">
            <div class="flex justify-between gap-3"><h2 id="intervals-title" class="text-xl font-bold">Actividad entre cobros</h2><button autofocus (click)="showIntervals.set(false)">Cerrar</button></div>
            <p class="mt-2 text-sm text-slate-500">Las cuotas afectan estos fondos cuando se pagan. El gasto mensual incluye las cuotas por vencimiento.</p>
            @for (interval of data.financial_intervals ?? []; track $index) {
              <article class="border-b border-slate-200 dark:border-slate-700 py-4" data-testid="financial-interval">
                <h3 class="font-semibold">{{ interval.before_first_receipt ? 'Fondos acumulados antes del primer cobro' : interval.sources.join(' · ') }}</h3>
                <p class="mt-1 text-sm text-slate-500">{{ interval.start }} · {{ interval.empty_before_receipt ? 'Antes de los cobros de ese día' : interval.end }}</p>
                <dl class="account-totals"><div><dt>Fondos al comienzo</dt><dd>{{ money(interval.opening, data.currency) }}</dd></div><div><dt>Ingresos efectivos</dt><dd>{{ money(interval.income, data.currency) }}</dd></div><div><dt>Gastos registrados</dt><dd>{{ money(interval.expense, data.currency) }}</dd></div>@if (interval.other !== '0.00') { <div><dt>Otros movimientos</dt><dd>{{ money(interval.other, data.currency) }}</dd></div> }<div><dt>Disponible al finalizar</dt><dd>{{ money(interval.closing, data.currency) }}</dd></div></dl>
              </article>
            }
          </section>
        </div>
      }
      @if (currentIncome(); as current) {
        @if (recurringAccounts().length) {
          <section class="finance-card mt-6" aria-label="Cobros de este mes">
            <h2 class="font-bold">Cobros de {{ current.month }}</h2>
            <ul class="mt-2 text-sm">
              @for (account of recurringAccounts(); track account.id) {
                <li class="py-1">{{ account.name }} · {{ isPending(account) ? 'Pendiente' : 'Cobrado' }}</li>
              }
            </ul>
            <p class="mt-2 text-sm text-slate-500">{{ recurringAccounts().length - pendingAccounts().length }} de {{ recurringAccounts().length }} ingresos confirmados</p>
            @if (!pendingAccounts().length) { <p class="mt-2 text-sm text-brand-700">Cobros completados</p> }
          </section>
        }
      }
      @if (showExpenses()) { <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" (click)="showExpenses.set(false)" (keydown.escape)="showExpenses.set(false)"><section role="dialog" aria-modal="true" aria-labelledby="expenses-title" class="finance-card w-full max-w-2xl max-h-[85vh] overflow-auto" (click)="$event.stopPropagation()"><div class="flex justify-between gap-3"><h2 id="expenses-title" class="text-xl font-bold">Gastos del mes</h2><button autofocus (click)="showExpenses.set(false)">Cerrar</button></div>@if (data.month !== data.funds_as_of.slice(0, 7) && data.selected_month_installments.length) { <p class="mt-2 text-xs text-slate-500">El estado de las cuotas corresponde al {{ data.funds_as_of }}.</p> }@for (item of expenseItems(data); track item.type + item.id) { <div data-testid="expense-detail" class="border-b border-slate-200 dark:border-slate-700 py-3 flex justify-between gap-3"><div class="min-w-0 break-words">@if (item.type === 'installment') { <p>{{ item.installment.description }} · Cuota {{ item.installment.number }}/{{ item.installment.installments_count }}</p><p class="text-sm text-slate-500">{{ item.date }} · {{ installmentStatus(item.installment) }}</p> } @else { <p>{{ item.operation.description || item.operation.category_name }}</p><p class="text-sm text-slate-500">{{ item.date }} · {{ item.operation.category_name }} · {{ item.operation.account_name || 'Sin asignar' }}</p> }</div><strong class="shrink-0">{{ money(item.amount, data.currency) }}</strong></div> }</section></div> }
      <section class="finance-card mt-6 mb-20" aria-label="Resumen de compras en cuotas">
        <h2 class="text-xl font-bold">Compras en cuotas</h2>
        @for (purchase of data.installment_purchases ?? []; track purchase.id) {
          <article class="border-b border-slate-200 py-5 dark:border-slate-800" data-testid="installment-purchase">
            <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-semibold break-words min-w-0">{{ purchase.description }}</h3><span class="text-sm text-slate-500">{{ purchase.card_name || purchase.creditor || 'Sin tarjeta' }}</span></div>
            <p class="mt-2 text-sm">{{ purchase.paid_installments }} de {{ purchase.installments_count }} cuotas pagadas · {{ purchase.remaining_installments }} pendientes</p>
            <dl class="account-totals">
              <div><dt>Total de la compra</dt><dd>{{ money(purchase.amount, data.currency) }}</dd></div>
              <div><dt>Total pagado</dt><dd>{{ money(purchase.paid_amount, data.currency) }}</dd></div>
              <div><dt>Total pendiente</dt><dd>{{ money(purchase.pending_amount, data.currency) }}</dd></div>
            </dl>
          </article>
        } @empty { <p class="mt-4 text-sm text-slate-500">No tenés compras en cuotas.</p> }
      </section>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardPageComponent {
  readonly auth = inject(AuthService); private readonly finance = inject(FinanceService); readonly summary = signal<Summary | null>(null); readonly loading = signal(false); readonly error = signal(''); readonly money = money;
  private readonly zone = inject(NgZone);
  readonly expenses = signal<Operation[]>([]); readonly showExpenses = signal(false); readonly showIntervals = signal(false);
  readonly currentIncome = signal<{ month: string; date: string; accounts: FinancialAccount[] } | null>(null);
  readonly incomeForm = signal(false); readonly incomeBusy = signal(false); readonly incomeError = signal('');
  selectedIncome = ''; private incomeKey = ''; private incomeFingerprint = '';
  month = localDate().slice(0, 7); private version = 0;
  constructor() {
    effect(() => { const household = this.auth.activeHousehold()?.id; this.finance.changed(); ++this.version; this.summary.set(null); this.currentIncome.set(null); this.incomeForm.set(false); this.error.set(''); if (household) void this.load(); });
    effect(onCleanup => {
      const household = this.auth.activeHousehold()?.id;
      if (!household) return;
      const timer = this.zone.runOutsideAngular(() => setInterval(() => void this.refreshIncomeMonth(household), 60_000));
      onCleanup(() => clearInterval(timer));
    });
  }
  private async refreshIncomeMonth(household: string): Promise<void> {
    try {
      const current = await this.finance.read<{ month: string; date: string; accounts: FinancialAccount[] }>('dashboard/current-income/');
      if (household === this.auth.activeHousehold()?.id && this.currentIncome() && current.month !== this.currentIncome()?.month) {
        this.currentIncome.set(current);
        this.incomeForm.set(false);
        this.incomeFingerprint = '';
      }
    } catch { /* The next refresh or dashboard load will retry. */ }
  }
  recurringAccounts(): FinancialAccount[] { return (this.currentIncome()?.accounts ?? []).filter(account => cents(account.recurring_income_amount ?? '0') > 0n); }
  isPending(account: FinancialAccount): boolean { return cents(account.pending_recurring_income ?? '0') > 0n; }
  pendingAccounts(): FinancialAccount[] { return this.recurringAccounts().filter(account => this.isPending(account)); }
  selectedAccount(): FinancialAccount | undefined { return this.pendingAccounts().find(account => account.id === this.selectedIncome); }
  openIncome(): void { this.selectedIncome = ''; this.incomeError.set(''); this.incomeForm.set(true); }
  async confirmIncome(): Promise<void> {
    const current = this.currentIncome(); const household = this.auth.activeHousehold()?.id;
    if (!current || !this.selectedAccount() || this.incomeBusy()) return;
    const payload = { account_id: this.selectedIncome, month: current.month };
    const fingerprint = JSON.stringify({ payload, household });
    if (fingerprint !== this.incomeFingerprint) { this.incomeFingerprint = fingerprint; this.incomeKey = crypto.randomUUID(); }
    this.incomeBusy.set(true); this.incomeError.set('');
    try { await this.finance.write('dashboard/current-income/', payload, this.incomeKey); if (household === this.auth.activeHousehold()?.id) { this.incomeForm.set(false); this.incomeFingerprint = ''; await this.load(); } }
    catch (error) { if (household === this.auth.activeHousehold()?.id) this.incomeError.set(financeError(error)); }
    finally { this.incomeBusy.set(false); }
  }
  projectedIncome(data: Summary): string {
    return money(data.projected_income ?? this.sumAmounts([data.income, data.pending_recurring_income ?? '0']), data.currency);
  }
  accountIncome(account: FinancialAccount): string {
    return money(this.sumAmounts([
      account.monthly_income ?? '0', account.pending_recurring_income ?? '0',
    ]), account.currency);
  }
  incomeAccounts(data: Summary): FinancialAccount[] { return data.accounts.filter(account => cents(account.monthly_income ?? '0') !== 0n || account.recurring_income_amount != null); }
  hasOverdue(data: Summary): boolean { return cents(data.pending_overdue) !== 0n; }
  expenseItems(data: Summary): ExpenseItem[] {
    const expenses: ExpenseItem[] = this.expenses().map(operation => ({ type: 'expense', date: operation.effective_date, id: operation.id, amount: operation.amount, operation }));
    const installments: ExpenseItem[] = data.selected_month_installments.map(installment => ({ type: 'installment', date: installment.due_date, id: installment.id, amount: installment.amount, installment }));
    return [...expenses, ...installments].sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
  }
  installmentStatus(installment: MonthlyInstallment): string {
    return ({ pending: 'Pendiente', partial: 'Parcialmente pagada', paid: 'Pagada' } as const)[installment.status];
  }
  private sumAmounts(amounts: string[]): string {
    const total = amounts.reduce((sum, amount) => sum + cents(amount), 0n);
    const absolute = total < 0n ? -total : total;
    return `${total < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
  }
  changePeriod(value: string): void { this.month = value; this.showIntervals.set(false); void this.load(); }
  async load(): Promise<void> { const version = ++this.version; this.loading.set(true); this.error.set(''); this.summary.set(null); this.expenses.set([]); this.showExpenses.set(false); const month = this.month; const [year, part] = month.split('-').map(Number); const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0); const end = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][part - 1]; try { const [data, expenses, current] = await Promise.all([this.finance.read<Summary>('dashboard/summary/', { month }), this.finance.all<Operation>('transactions', { from: `${month}-01`, to: `${month}-${String(end).padStart(2, '0')}`, type: 'expense', status: 'posted', ordering: '-effective_date' }), this.finance.read<{ month: string; date: string; accounts: FinancialAccount[] }>('dashboard/current-income/')]); if (version === this.version) { this.summary.set(data); this.expenses.set(expenses); this.currentIncome.set(current); } } catch (error) { if (version === this.version) this.error.set(financeError(error)); } finally { if (version === this.version) this.loading.set(false); } }
}
