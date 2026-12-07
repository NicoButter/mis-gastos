import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Input, OnChanges, OnDestroy, ViewChild } from '@angular/core';
import { BarController, BarElement, CategoryScale, Chart, LinearScale, Tooltip } from 'chart.js';
import { money } from '../../core/finance.service';
import { ProjectionMonth } from '../../core/report.types';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

@Component({
  selector: 'gst-projection-charts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="charts">
      <article class="finance-card chart"><div class="heading"><div><h3>Compromisos futuros</h3><p>Cuotas pendientes por vencimiento</p></div>
        <div class="mode" role="group" aria-label="Modalidad de compromisos">
          <button type="button" [attr.aria-pressed]="mode === 'amount'" (click)="setMode('amount')">Importe</button><button type="button" [attr.aria-pressed]="mode === 'percent'" (click)="setMode('percent')">Porcentaje</button>
        </div></div>
        @if (mode === 'percent') { <p>Sin barra cuando no hay ingresos previstos positivos.</p> }
        <div class="canvas"><canvas #commitments aria-hidden="true"></canvas></div>
      </article>
      <article class="finance-card chart"><h3>Ingresos previstos y compromisos</h3><p>Ingresos recurrentes previstos · Cuotas pendientes</p>
        <div class="legend"><span><i class="dot income"></i>Ingresos previstos</span><span><i class="dot expense"></i>Cuotas pendientes</span></div>
        <div class="canvas"><canvas #comparison aria-hidden="true"></canvas></div>
      </article>
    </section>
    <details class="finance-card text"><summary>Ver datos mensuales de los gráficos</summary>
      @for (month of months; track month.month) {
        <p>{{ month.month }} · Ingresos previstos {{ money(month.projected_income) }} · Cuotas {{ money(month.pending_installments) }} · Comprometido {{ month.commitment_percent === null ? 'No calculable' : month.commitment_percent.replace('.', ',') + ' %' }}</p>
      }
    </details>
  `,
  styles: `
    .charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem;margin-top:1rem}.chart{min-width:0}.heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.6rem}h3{font-size:1rem;font-weight:800}p{font-size:.8rem;color:light-dark(#64748b,#94a3b8);margin:.4rem 0}.mode{display:flex;flex-wrap:wrap;gap:.3rem}.mode button{border:1px solid light-dark(#cbd5e1,#475569);border-radius:.6rem;min-height:44px;padding:.45rem .8rem;font-size:.8rem;font-weight:700}.mode button[aria-pressed="true"]{color:light-dark(#0f766e,#5eead4);border-color:#0d9488}.legend{display:flex;gap:1rem;flex-wrap:wrap;font-size:.8rem;margin-top:1rem}.dot{display:inline-block;width:.65rem;height:.65rem;border-radius:2px;margin-right:.3rem}.income{background:#0d9488}.expense{background:#d97961}.canvas{height:260px;position:relative;margin-top:1rem}.text{margin-top:1rem}.text summary{cursor:pointer;font-weight:700}@media(max-width:1023px){.charts{grid-template-columns:minmax(0,1fr)}}@media(max-width:420px){.canvas{height:230px}}
  `,
})
export class ProjectionChartsComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) months: ProjectionMonth[] = [];
  @ViewChild('commitments') commitments!: ElementRef<HTMLCanvasElement>;
  @ViewChild('comparison') comparison!: ElementRef<HTMLCanvasElement>;
  readonly money = money;
  mode: 'amount' | 'percent' = 'amount';
  private charts: Chart<'bar'>[] = [];
  private ready = false;
  private theme?: MediaQueryList;
  private motion?: MediaQueryList;
  private readonly preferenceChanged = () => this.render();

  ngAfterViewInit(): void {
    this.ready = true;
    this.theme = window.matchMedia('(prefers-color-scheme: dark)');
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.theme.addEventListener('change', this.preferenceChanged);
    this.motion.addEventListener('change', this.preferenceChanged);
    this.render();
  }
  ngOnChanges(): void { if (this.ready) this.render(); }
  setMode(mode: 'amount' | 'percent'): void { if (this.mode !== mode) { this.mode = mode; this.render(); } }
  private render(): void {
    this.charts.forEach(chart => chart.destroy());
    const labels = this.months.map(month => month.month);
    const text = this.theme?.matches ? '#cbd5e1' : '#475569';
    const grid = this.theme?.matches ? '#334155' : '#e2e8f0';
    const options = (percentage: boolean, comparison: boolean) => ({
      responsive: true, maintainAspectRatio: false, animation: { duration: this.motion?.matches ? 0 : 250 },
      scales: {
        x: { grid: { display: false }, ticks: { color: text, maxRotation: 0, autoSkip: true } },
        y: { beginAtZero: true, grid: { color: grid }, ticks: { color: text, maxTicksLimit: 5, callback: (value: string | number) => percentage ? `${value}%` : new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', notation: 'compact', maximumFractionDigits: 1 }).format(Number(value)) } },
      },
      plugins: { tooltip: { callbacks: { label: (context: { dataIndex: number; datasetIndex: number }) => {
        const row = this.months[context.dataIndex];
        if (percentage) return `Comprometido: ${row.commitment_percent?.replace('.', ',')} % · ${money(row.pending_installments)}`;
        const value = comparison && context.datasetIndex === 0 ? row.projected_income : row.pending_installments;
        return `${comparison && context.datasetIndex === 0 ? 'Ingresos previstos' : 'Cuotas pendientes'}: ${money(value)}`;
      } } } },
    });
    this.charts = [
      new Chart(this.commitments.nativeElement, { type: 'bar', data: { labels, datasets: [{ label: this.mode === 'amount' ? 'Cuotas pendientes' : 'Porcentaje comprometido', data: this.months.map(month => this.mode === 'amount' ? Number(month.pending_installments) : month.commitment_percent === null ? null : Number(month.commitment_percent)), backgroundColor: '#d97961', borderRadius: 4 }] }, options: options(this.mode === 'percent', false) }),
      new Chart(this.comparison.nativeElement, { type: 'bar', data: { labels, datasets: [{ label: 'Ingresos previstos', data: this.months.map(month => Number(month.projected_income)), backgroundColor: '#0d9488', borderRadius: 4 }, { label: 'Cuotas pendientes', data: this.months.map(month => Number(month.pending_installments)), backgroundColor: '#d97961', borderRadius: 4 }] }, options: options(false, true) }),
    ];
  }
  ngOnDestroy(): void { this.theme?.removeEventListener('change', this.preferenceChanged); this.motion?.removeEventListener('change', this.preferenceChanged); this.charts.forEach(chart => chart.destroy()); }
}
