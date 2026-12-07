import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { SavingsMonth } from '../../core/report.types';
import { SavingsChartComponent } from './savings-chart.component';

const mocks = vi.hoisted(() => ({ charts: [] as { config: any; destroy: ReturnType<typeof vi.fn> }[] }));
vi.mock('chart.js', () => {
  class Chart { static register = vi.fn(); destroy = vi.fn(); constructor(_canvas: unknown, public config: unknown) { mocks.charts.push(this); } }
  return { Chart, BarController: {}, BarElement: {}, CategoryScale: {}, LineController: {}, LineElement: {}, LinearScale: {}, PointElement: {}, Tooltip: {} };
});
const month: SavingsMonth = { month: '2026-10', is_partial: true, effective_income: '0.00', everyday_expenses: '10.00', installment_payments: '0.00', effective_outflows: '10.00', effective_savings: '-10.00', savings_rate_percent: null, cumulative_savings: '-15.00', financial_result: '-10.00' };

describe('SavingsChartComponent', () => {
  beforeEach(() => {
    mocks.charts.length = 0;
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  });
  afterEach(() => vi.unstubAllGlobals());
  it('uses monthly and accumulated series and releases charts', () => {
    const fixture = TestBed.createComponent(SavingsChartComponent);
    fixture.componentRef.setInput('months', [month]); fixture.detectChanges();
    expect(mocks.charts[0].config.type).toBe('bar');
    expect(mocks.charts[0].config.data.labels).toEqual(['2026-10 *']);
    expect(mocks.charts[0].config.data.datasets[0].data).toEqual([-10]);
    expect(mocks.charts[0].config.options.animation.duration).toBe(0);
    fixture.componentInstance.setMode('cumulative');
    expect(mocks.charts[1].config.type).toBe('line');
    expect(mocks.charts[1].config.data.datasets[0].data).toEqual([-15]);
    expect(mocks.charts[1].config.options.plugins.tooltip.callbacks.label({ dataIndex: 0 })).toContain('15,00');
    fixture.destroy();
    expect(mocks.charts.every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
  });
});
