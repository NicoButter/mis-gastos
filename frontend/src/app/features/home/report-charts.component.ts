import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Input, OnChanges, OnDestroy, ViewChild } from '@angular/core';
import { BarController, BarElement, CategoryScale, Chart, ChartConfiguration, LinearScale, Tooltip } from 'chart.js';

import { money } from '../../core/finance.service';
import { ReportMonth } from '../../core/report.types';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

@Component({
  selector: 'gst-report-charts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="charts" aria-label="Evolución financiera mensual">
      <article class="finance-card chart-card">
        <h2>Ingresos y gastos</h2>
        <p>Ingresos efectivos y gastos totales por mes.</p>
        <div class="legend" aria-label="Series visibles">
          <button type="button" [attr.aria-pressed]="incomeVisible" (click)="toggleSeries(0)"><span class="dot income"></span>Ingresos {{ incomeVisible ? 'visibles' : 'ocultos' }}</button>
          <button type="button" [attr.aria-pressed]="expenseVisible" (click)="toggleSeries(1)"><span class="dot expense"></span>Gastos {{ expenseVisible ? 'visibles' : 'ocultos' }}</button>
        </div>
        <div class="chart-area"><canvas #comparison aria-hidden="true"></canvas></div>
      </article>
      <article class="finance-card chart-card">
        <h2>Composición del gasto mensual</h2>
        <p>Gastos cotidianos y cuotas por vencimiento.</p>
        <div class="legend"><span><i class="dot everyday"></i>Cotidianos</span><span><i class="dot installments"></i>Cuotas</span></div>
        <div class="chart-area"><canvas #composition aria-hidden="true"></canvas></div>
      </article>
      <article class="finance-card chart-card wide">
        <h2>Resultado financiero mensual</h2>
        <p>Ingresos efectivos menos gastos del período. Las barras bajo cero indican un resultado negativo.</p>
        <div class="chart-area"><canvas #result aria-hidden="true"></canvas></div>
      </article>
    </section>
    <p class="chart-note">* Mes parcial, en curso o recortado por el período elegido.</p>
    <details class="finance-card text-details">
      <summary>Ver datos mensuales</summary>
      @for (month of months; track month.month) {
        <div class="text-month">
          <h3>{{ month.month }}{{ month.is_partial ? ' · mes parcial' : '' }}</h3>
          <p>Ingresos {{ money(month.effective_income) }} · Gastos {{ money(month.total_expenses) }}</p>
          <p>Gastos cotidianos {{ money(month.everyday_expenses) }} · Cuotas {{ money(month.installments_due) }}</p>
          <p>Resultado financiero {{ money(month.result) }}</p>
        </div>
      } @empty { <p>Sin meses para mostrar.</p> }
    </details>
  `,
  styles: `
    .charts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; margin-top: 1rem; }
    .chart-card { min-width: 0; }
    .chart-card h2 { font-size: 1.05rem; font-weight: 800; }
    .chart-card p, .chart-note { color: light-dark(#64748b, #94a3b8); font-size: .8rem; margin-top: .4rem; }
    .wide { grid-column: 1 / -1; }
    .legend { display: flex; flex-wrap: wrap; gap: .8rem; margin: .8rem 0 .2rem; font-size: .75rem; color: light-dark(#475569, #cbd5e1); }
    .legend button, .legend span { display: inline-flex; gap: .4rem; align-items: center; min-height: 2rem; }
    .legend button[aria-pressed="false"] { text-decoration: line-through; opacity: .6; }
    .legend button:focus-visible { outline: 2px solid #0d9488; outline-offset: 3px; }
    .dot { display: inline-block; width: .65rem; height: .65rem; border-radius: 2px; }
    .income { background: #0d9488; } .expense { background: #d97961; }
    .everyday { background: #467c9b; } .installments { background: #bd9652; }
    .chart-area { height: 260px; position: relative; min-width: 0; }
    .chart-note { margin: 1rem 0; }
    summary { cursor: pointer; font-weight: 700; }
    .text-month { border-top: 1px solid light-dark(#e2e8f0, #334155); padding: .8rem 0; font-size: .85rem; }
    .text-month h3 { font-weight: 700; margin-bottom: .25rem; }
    @media (max-width: 1023px) { .charts { grid-template-columns: minmax(0, 1fr); } .wide { grid-column: auto; } }
    @media (max-width: 420px) { .chart-area { height: 230px; } }
  `,
})
export class ReportChartsComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) months: ReportMonth[] = [];
  @ViewChild('comparison') comparison!: ElementRef<HTMLCanvasElement>;
  @ViewChild('composition') composition!: ElementRef<HTMLCanvasElement>;
  @ViewChild('result') result!: ElementRef<HTMLCanvasElement>;
  readonly money = money;
  incomeVisible = true;
  expenseVisible = true;
  private charts: Chart<'bar'>[] = [];
  private theme?: MediaQueryList;
  private motion?: MediaQueryList;
  private ready = false;
  private readonly onPreferencesChanged = () => this.render();

  ngAfterViewInit(): void {
    this.ready = true;
    this.theme = window.matchMedia('(prefers-color-scheme: dark)');
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.theme.addEventListener('change', this.onPreferencesChanged);
    this.motion.addEventListener('change', this.onPreferencesChanged);
    this.render();
  }

  ngOnChanges(): void { if (this.ready) this.render(); }

  toggleSeries(index: number): void {
    if (index === 0) this.incomeVisible = !this.incomeVisible;
    else this.expenseVisible = !this.expenseVisible;
    this.charts[0]?.setDatasetVisibility(index, index === 0 ? this.incomeVisible : this.expenseVisible);
    this.charts[0]?.update();
  }

  private render(): void {
    this.charts.forEach(chart => chart.destroy());
    const dark = this.theme?.matches ?? false;
    const text = dark ? '#cbd5e1' : '#475569';
    const grid = dark ? '#334155' : '#e2e8f0';
    const labels = this.months.map(month => month.month + (month.is_partial ? ' *' : ''));
    const configuration = (stacked: boolean, keys: (keyof ReportMonth)[]): ChartConfiguration<'bar'>['options'] => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: this.motion?.matches ? 0 : 250 },
      scales: {
        x: { stacked, grid: { display: false }, ticks: { color: text, maxRotation: 0, autoSkip: true } },
        y: { stacked, beginAtZero: true, grid: { color: grid }, ticks: { color: text, maxTicksLimit: 5, callback: value => new Intl.NumberFormat('es-AR', { notation: 'compact', style: 'currency', currency: 'ARS', maximumFractionDigits: 1 }).format(Number(value)) } },
      },
      plugins: {
        tooltip: {
          callbacks: {
            label: context => `${context.dataset.label}: ${money(String(this.months[context.dataIndex][keys[context.datasetIndex]]))}`,
          },
        },
      },
    });
    this.charts = [
      new Chart(this.comparison.nativeElement, {
        type: 'bar',
        data: { labels, datasets: [
          { label: 'Ingresos efectivos', data: this.months.map(row => Number(row.effective_income)), backgroundColor: '#0d9488', borderRadius: 4, hidden: !this.incomeVisible },
          { label: 'Gastos totales', data: this.months.map(row => Number(row.total_expenses)), backgroundColor: '#d97961', borderRadius: 4, hidden: !this.expenseVisible },
        ] },
        options: configuration(false, ['effective_income', 'total_expenses']),
      }),
      new Chart(this.composition.nativeElement, {
        type: 'bar',
        data: { labels, datasets: [
          { label: 'Gastos cotidianos', data: this.months.map(row => Number(row.everyday_expenses)), backgroundColor: '#467c9b', borderRadius: 3 },
          { label: 'Cuotas por vencimiento', data: this.months.map(row => Number(row.installments_due)), backgroundColor: '#bd9652', borderRadius: 3 },
        ] },
        options: configuration(true, ['everyday_expenses', 'installments_due']),
      }),
      new Chart(this.result.nativeElement, {
        type: 'bar',
        data: { labels, datasets: [
          { label: 'Resultado financiero', data: this.months.map(row => Number(row.result)), backgroundColor: this.months.map(row => row.result.startsWith('-') ? '#d97961' : '#0d9488'), borderRadius: 4 },
        ] },
        options: configuration(false, ['result']),
      }),
    ];
  }

  ngOnDestroy(): void {
    this.theme?.removeEventListener('change', this.onPreferencesChanged);
    this.motion?.removeEventListener('change', this.onPreferencesChanged);
    this.charts.forEach(chart => chart.destroy());
  }
}
