import { Component, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { AuthService } from '../../core/auth.service';
import { FinanceService } from '../../core/finance.service';
import { ReportMonth, ReportSummary } from '../../core/report.types';
import { ReportsPageComponent } from './reports-page.component';
import { ReportChartsComponent } from './report-charts.component';

@Component({ selector: 'gst-report-charts', template: '' })
class ChartsStubComponent { @Input() months: ReportMonth[] = []; }

const totals = {
  effective_income: '100.00', everyday_expenses: '90.00', installments_due: '20.00',
  total_expenses: '110.00', result: '-10.00', margin_percent: '-10.00',
  expense_count: 1, average_everyday_expense: '90.00',
};
const summary: ReportSummary = {
  period: 'last_6_months', start: '2026-05-01', end: '2026-10-31', as_of: '2026-10-20',
  currency: 'ARS', totals,
  monthly: [{ ...totals, month: '2026-10', is_partial: true }],
  categories: [], funds_flow: { effective_income: '100.00', everyday_expenses: '90.00', installment_payments: '0.00', opening_balances: '0.00', net: '10.00' },
};
const home = { id: 'a', name: 'Hogar A', role: 'owner' };

describe('ReportsPageComponent', () => {
  let auth: { activeHousehold: ReturnType<typeof signal<typeof home | null>> };
  let finance: { read: ReturnType<typeof vi.fn>; changed: ReturnType<typeof signal<number>> };

  beforeEach(() => {
    auth = { activeHousehold: signal({ ...home }) };
    finance = { read: vi.fn().mockResolvedValue(summary), changed: signal(0) };
    TestBed.overrideComponent(ReportsPageComponent, { remove: { imports: [ReportChartsComponent] }, add: { imports: [ChartsStubComponent] } });
    TestBed.configureTestingModule({ providers: [
      { provide: AuthService, useValue: auth }, { provide: FinanceService, useValue: finance },
    ] });
  });

  it('loads six months and renders server totals, negative values and incomplete months', async () => {
    const fixture = TestBed.createComponent(ReportsPageComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(finance.read).toHaveBeenCalledWith('reports/summary/', { period: 'last_6_months' });
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('01/05/2026');
    expect(text).toContain('2026-10');
    expect(text).toContain('−$');
    expect(text).toContain('-10,00 %');
    expect(text).toContain('Cotidianos');
  });

  it('requests the selected period and a custom inclusive range', async () => {
    const fixture = TestBed.createComponent(ReportsPageComponent);
    fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    component.changePeriod('previous_month'); fixture.detectChanges(); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/summary/', { period: 'previous_month' });
    component.changePeriod('custom'); fixture.detectChanges();
    component.start = '2026-01-01'; component.end = '2026-03-31'; component.applyCustom();
    await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/summary/', { period: 'custom', start: '2026-01-01', end: '2026-03-31' });
  });

  it('ignores responses from a previous period and household', async () => {
    let finish!: (value: ReportSummary) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const fixture = TestBed.createComponent(ReportsPageComponent);
    fixture.detectChanges();
    auth.activeHousehold.set({ id: 'b', name: 'Hogar B', role: 'owner' });
    fixture.detectChanges(); await fixture.whenStable();
    expect(finance.read).toHaveBeenCalledTimes(2);
    finish({ ...summary, totals: { ...totals, effective_income: '999.00' } });
    await Promise.resolve(); fixture.detectChanges();
    expect(fixture.componentInstance.report()?.totals.effective_income).toBe('100.00');
    let finishPeriod!: (value: ReportSummary) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finishPeriod = resolve; }));
    fixture.componentInstance.changePeriod('last_3_months'); fixture.detectChanges();
    fixture.componentInstance.changePeriod('current_month'); fixture.detectChanges(); await fixture.whenStable();
    finishPeriod({ ...summary, totals: { ...totals, effective_income: '888.00' } });
    await Promise.resolve();
    expect(fixture.componentInstance.report()?.totals.effective_income).toBe('100.00');
  });

  it('shows empty and null states, and prevents requests for limited-entry members', async () => {
    const zero = { ...totals, effective_income: '0.00', total_expenses: '0.00', result: '0.00', margin_percent: null };
    finance.read.mockResolvedValue({ ...summary, totals: zero });
    const fixture = TestBed.createComponent(ReportsPageComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No hay ingresos ni gastos');
    expect(fixture.nativeElement.textContent).toContain('No calculable sin ingresos');
    auth.activeHousehold.set({ ...home, role: 'limited_entry' });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tu rol no permite consultar reportes');
    expect(fixture.componentInstance.report()).toBeNull();
    expect(finance.read).toHaveBeenCalledTimes(1);
  });

  it('shows errors and retries', async () => {
    finance.read.mockRejectedValueOnce(new Error('offline'));
    const fixture = TestBed.createComponent(ReportsPageComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No se pudo completar');
    await fixture.componentInstance.load();
    expect(fixture.componentInstance.report()).toEqual(summary);
  });
});
