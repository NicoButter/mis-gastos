import { Component, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { FinanceService } from '../../core/finance.service';
import { SavingsMonth, SavingsReport } from '../../core/report.types';
import { SavingsChartComponent } from './savings-chart.component';
import { SavingsReportComponent } from './savings-report.component';

@Component({ selector: 'gst-savings-chart', template: '' })
class ChartStub { @Input() months: SavingsMonth[] = []; }

const month: SavingsMonth = { month: '2026-09', is_partial: false, effective_income: '100.00', everyday_expenses: '70.00', installment_payments: '40.00', effective_outflows: '110.00', effective_savings: '-10.00', savings_rate_percent: '-10.00', cumulative_savings: '-10.00', financial_result: '20.00' };
const report: SavingsReport = {
  period: 'last_3_months', start: '2026-07-01', end: '2026-09-30', as_of: '2026-10-20', currency: 'ARS',
  totals: { effective_income: '100.00', effective_outflows: '110.00', effective_savings: '-10.00', financial_result: '20.00', savings_rate_percent: null, average_monthly_savings: null, positive_months: 0, negative_months: 1, neutral_months: 0, complete_months: 0, partial_months: 1, best_complete_month: null, worst_complete_month: null },
  monthly: [month], comparison: { previous_month: '2026-07', current_month: '2026-08', effective_income: { difference: '20.00', percent: null }, effective_outflows: { difference: '-10.00', percent: '-10.00' }, effective_savings: { difference: '-30.00', percent: null }, savings_rate_difference_pp: null },
  current_funds: { as_of: '2026-10-20', accumulated_funds: '-20.00', pending_current_month: '30.00', pending_overdue: '40.00', spendable: '-90.00' },
};
describe('SavingsReportComponent', () => {
  const household = signal({ id: 'a', name: 'A', role: 'owner' });
  let read: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    household.set({ id: 'a', name: 'A', role: 'owner' }); read = vi.fn().mockResolvedValue(report);
    TestBed.overrideComponent(SavingsReportComponent, { remove: { imports: [SavingsChartComponent] }, add: { imports: [ChartStub] } });
    TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: { activeHousehold: household } }, { provide: FinanceService, useValue: { read } }] });
  });
  it('uses backend nulls, comparisons and current funds independently', async () => {
    const fixture = TestBed.createComponent(SavingsReportComponent);
    fixture.componentRef.setInput('filters', { period: 'last_3_months' }); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.textContent).toContain('No calculable sin ingresos');
    expect(fixture.nativeElement.textContent).toContain('Solo meses completos');
    expect(fixture.nativeElement.textContent).toContain('variación no calculable');
    expect(fixture.nativeElement.textContent).toContain('independientemente del período');
    expect(fixture.nativeElement.textContent).toContain('90,00');
    expect(fixture.nativeElement.textContent).toContain('sin ajuste por inflación');
  });
  it('discards old responses on period and household change', async () => {
    let finish!: (value: SavingsReport) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const fixture = TestBed.createComponent(SavingsReportComponent);
    fixture.componentRef.setInput('filters', { period: 'last_6_months' }); fixture.detectChanges();
    fixture.componentRef.setInput('filters', { period: 'last_3_months' }); fixture.detectChanges(); await fixture.whenStable();
    finish({ ...report, totals: { ...report.totals, effective_savings: '999.00' } }); await Promise.resolve();
    expect(fixture.componentInstance.data()?.totals.effective_savings).toBe('-10.00');
    household.set({ id: 'b', name: 'B', role: 'owner' }); fixture.detectChanges();
    expect(fixture.componentInstance.data()).toBeNull();
  });
});
