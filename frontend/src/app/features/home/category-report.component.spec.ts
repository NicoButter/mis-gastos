import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { ReportCategory, ReportSummary } from '../../core/report.types';
import { CategoryReportComponent } from './category-report.component';

const mocks = vi.hoisted(() => ({ charts: [] as { config: any; destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; toggleDataVisibility: ReturnType<typeof vi.fn> }[] }));
vi.mock('chart.js', () => {
  class Chart {
    static register = vi.fn();
    destroy = vi.fn(); update = vi.fn(); toggleDataVisibility = vi.fn();
    constructor(_canvas: unknown, public config: unknown) { mocks.charts.push(this); }
  }
  return { Chart, ArcElement: {}, CategoryScale: {}, DoughnutController: {}, LineController: {}, LineElement: {}, LinearScale: {}, PointElement: {}, Tooltip: {} };
});

const total = { effective_income: '0.00', everyday_expenses: '150.00', installments_due: '50.00', total_expenses: '200.00', result: '-200.00', margin_percent: null, expense_count: 2, average_everyday_expense: '75.00' };
const category: ReportCategory = { category_id: 'a', name: 'Alimentos', amount: '150.00', percent_of_expenses: '75.00', count: 3, average: '50.00', monthly: [{ month: '2026-01', amount: '50.00', count: 1, average: '50.00' }, { month: '2026-02', amount: '100.00', count: 2, average: '50.00' }] };
const other: ReportCategory = { category_id: null, name: 'Sin categoría', amount: '50.00', percent_of_expenses: '25.00', count: 1, average: '50.00', monthly: [{ month: '2026-01', amount: '0.00', count: 0, average: '0.00' }, { month: '2026-02', amount: '50.00', count: 1, average: '50.00' }] };
const report: ReportSummary = { period: 'custom', start: '2026-01-01', end: '2026-02-28', as_of: '2026-03-01', currency: 'ARS', totals: total, monthly: [{ ...total, month: '2026-01', is_partial: false }, { ...total, month: '2026-02', is_partial: false }], categories: [category, other], funds_flow: { effective_income: '0.00', everyday_expenses: '0.00', installment_payments: '0.00', opening_balances: '0.00', net: '0.00' } };

describe('CategoryReportComponent', () => {
  let listeners: Map<string, () => void>;
  beforeEach(() => {
    mocks.charts.length = 0;
    listeners = new Map();
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: vi.fn((_event, callback) => listeners.set(query, callback)), removeEventListener: vi.fn() })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses backend distribution and monthly values, with stable percentages on selection', () => {
    const fixture = TestBed.createComponent(CategoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(mocks.charts).toHaveLength(2);
    expect(mocks.charts[0].config.data.datasets[0].data).toEqual([150, 50]);
    expect(mocks.charts[1].config.data.datasets[0].data).toEqual([50, 100]);
    expect(component.donutRows[0].percent).toBe('75,00 %');
    expect(component.variation(category)).toBe('+100,00 %');
    expect(component.variation(other)).toBe('—');
    expect(component.monthlyAverage(category)).toContain('75,00');
    component.toggleCategory(category);
    expect(component.donutRows[0].percent).toBe('75,00 %');
    expect(mocks.charts.slice(0, 2).every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
    fixture.destroy();
    expect(mocks.charts.every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
  });

  it('avoids comparisons with partial months and sorts categories', () => {
    const fixture = TestBed.createComponent(CategoryReportComponent);
    fixture.componentRef.setInput('report', { ...report, monthly: [report.monthly[0], { ...report.monthly[1], is_partial: true }] });
    fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(component.variation(category)).toBe('—');
    expect(mocks.charts[1].config.data.labels[1]).toBe('2026-02 *');
    component.sortBy('name');
    expect(component.sortedCategories.map(row => row.name)).toEqual(['Alimentos', 'Sin categoría']);
    component.sortBy('count'); component.sortBy('count');
    expect(component.sortedCategories[0].name).toBe('Sin categoría');
    fixture.destroy();
  });

  it('groups smaller categories while keeping each available in the table', () => {
    const fixture = TestBed.createComponent(CategoryReportComponent);
    const categories = Array.from({ length: 9 }, (_, index) => ({ ...category, category_id: String(index), name: 'Categoría ' + index, amount: '10.00', percent_of_expenses: '5.00' }));
    fixture.componentRef.setInput('report', { ...report, categories }); fixture.detectChanges();
    expect(fixture.componentInstance.donutRows).toHaveLength(7);
    expect(fixture.componentInstance.donutRows[6].amount).toBe('30.00');
    expect(fixture.componentInstance.donutRows[6].percent).toBe('15,00 %');
    expect(fixture.nativeElement.querySelectorAll('tbody tr')).toHaveLength(9);
    fixture.destroy();
  });

  it('shows the empty state without creating charts', () => {
    const fixture = TestBed.createComponent(CategoryReportComponent);
    fixture.componentRef.setInput('report', { ...report, categories: [] }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No hay gastos por categoría');
    expect(mocks.charts).toHaveLength(0);
    fixture.destroy();
  });
});
