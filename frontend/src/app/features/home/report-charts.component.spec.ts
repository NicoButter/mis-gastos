import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ReportMonth } from '../../core/report.types';
import { ReportChartsComponent } from './report-charts.component';

const mocks = vi.hoisted(() => ({ instances: [] as { config: any; destroy: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; setDatasetVisibility: ReturnType<typeof vi.fn> }[] }));
vi.mock('chart.js', () => {
  class MockChart {
    static register = vi.fn();
    destroy = vi.fn();
    update = vi.fn();
    setDatasetVisibility = vi.fn();
    constructor(_canvas: unknown, public config: unknown) { mocks.instances.push(this); }
  }
  return { Chart: MockChart, BarController: {}, BarElement: {}, CategoryScale: {}, LinearScale: {}, Tooltip: {} };
});

const month: ReportMonth = {
  month: '2026-10', is_partial: true, effective_income: '100.00', everyday_expenses: '40.00',
  installments_due: '80.00', total_expenses: '120.00', result: '-20.00',
  margin_percent: '-20.00', expense_count: 1, average_everyday_expense: '40.00',
};

describe('ReportChartsComponent', () => {
  let listeners: Map<string, () => void>;
  let theme: { matches: boolean; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    mocks.instances.length = 0;
    listeners = new Map();
    theme = {
      matches: false,
      addEventListener: vi.fn((_event, handler) => listeners.set('theme', handler)),
      removeEventListener: vi.fn(),
    };
    const motion = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('matchMedia', vi.fn((query: string) => query.includes('color-scheme') ? theme : motion));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('renders backend series, precise tooltips and accessible monthly details', () => {
    const fixture = TestBed.createComponent(ReportChartsComponent);
    fixture.componentRef.setInput('months', [month]);
    fixture.detectChanges();
    expect(mocks.instances).toHaveLength(3);
    expect(mocks.instances[0].config.data.labels).toEqual(['2026-10 *']);
    expect(mocks.instances[0].config.data.datasets.map((set: any) => set.data)).toEqual([[100], [120]]);
    expect(mocks.instances[1].config.data.datasets.map((set: any) => set.data)).toEqual([[40], [80]]);
    expect(mocks.instances[2].config.data.datasets[0].data).toEqual([-20]);
    expect(mocks.instances[0].config.options.animation.duration).toBe(0);
    expect(mocks.instances[0].config.options.plugins.tooltip.callbacks.label({ dataset: { label: 'Ingresos' }, dataIndex: 0, datasetIndex: 0 })).toContain('100,00');
    expect(fixture.nativeElement.textContent).toContain('mes parcial');
    expect(fixture.nativeElement.textContent).toContain('Resultado financiero');
    fixture.componentInstance.toggleSeries(0);
    expect(mocks.instances[0].setDatasetVisibility).toHaveBeenCalledWith(0, false);
    fixture.destroy();
    expect(mocks.instances.slice(0, 3).every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
    expect(theme.removeEventListener).toHaveBeenCalled();
  });

  it.each([1, 3, 6, 12])('includes all %i months, including empty and positive results', count => {
    const fixture = TestBed.createComponent(ReportChartsComponent);
    const months = Array.from({ length: count }, (_, index) => ({
      ...month,
      month: `2026-${String(index + 1).padStart(2, '0')}`,
      effective_income: index === 0 ? '0.00' : '100.00',
      everyday_expenses: '0.00',
      installments_due: '0.00',
      total_expenses: '0.00',
      result: index === 0 ? '0.00' : '100.00',
      is_partial: index === count - 1,
    }));
    fixture.componentRef.setInput('months', months); fixture.detectChanges();
    expect(mocks.instances[0].config.data.labels).toHaveLength(count);
    expect(mocks.instances[2].config.data.datasets[0].data[0]).toBe(0);
    expect(mocks.instances[0].config.data.labels[count - 1]).toContain('*');
    fixture.destroy();
  });

  it('recreates charts on data and theme changes and releases old instances', () => {
    const fixture = TestBed.createComponent(ReportChartsComponent);
    fixture.componentRef.setInput('months', [month]); fixture.detectChanges();
    fixture.componentRef.setInput('months', [{ ...month, month: '2026-11', result: '0.00' }]); fixture.detectChanges();
    expect(mocks.instances).toHaveLength(6);
    expect(mocks.instances.slice(0, 3).every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
    expect(mocks.instances[5].config.data.datasets[0].data).toEqual([0]);
    theme.matches = true;
    listeners.get('theme')?.();
    expect(mocks.instances).toHaveLength(9);
    expect(mocks.instances[6].config.options.scales.x.ticks.color).toBe('#cbd5e1');
    fixture.destroy();
    expect(mocks.instances.every(chart => chart.destroy.mock.calls.length === 1)).toBe(true);
  });
});
