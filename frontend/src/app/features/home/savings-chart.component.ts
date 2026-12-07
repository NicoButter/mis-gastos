import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Input, OnChanges, OnDestroy, ViewChild } from '@angular/core';
import { BarController, BarElement, CategoryScale, Chart, LineController, LineElement, LinearScale, PointElement, Tooltip } from 'chart.js';
import { money } from '../../core/finance.service';
import { SavingsMonth } from '../../core/report.types';

Chart.register(BarController, BarElement, CategoryScale, LineController, LineElement, LinearScale, PointElement, Tooltip);

@Component({
  selector: 'gst-savings-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="finance-card chart">
      <div class="heading"><div><h2>Evolución del ahorro</h2><p>Importes nominales · * mes parcial</p></div>
        <div class="mode" role="group" aria-label="Modalidad del gráfico">
          <button type="button" [attr.aria-pressed]="mode === 'monthly'" (click)="setMode('monthly')">Mensual</button>
          <button type="button" [attr.aria-pressed]="mode === 'cumulative'" (click)="setMode('cumulative')">Acumulado</button>
        </div>
      </div>
      <p>{{ mode === 'monthly' ? 'Las barras bajo cero representan ahorro negativo.' : 'Ahorro acumulado desde el inicio del período seleccionado.' }}</p>
      <div class="canvas"><canvas #canvas aria-hidden="true"></canvas></div>
      <details><summary>Ver datos mensuales</summary>
        @for (month of months; track month.month) {
          <p>{{ month.month }}{{ month.is_partial ? ' · parcial' : '' }} · Ahorro {{ money(month.effective_savings) }} · Acumulado {{ money(month.cumulative_savings) }}</p>
        }
      </details>
    </section>
  `,
  styles: `
    .chart { margin-top:1rem; min-width:0; }.heading { display:flex; justify-content:space-between; gap:1rem; flex-wrap:wrap; align-items:center; }h2 { font-weight:800; font-size:1rem; }p { font-size:.8rem; color:light-dark(#64748b,#94a3b8); margin:.4rem 0; }
    .mode { display:flex; flex-wrap:wrap; gap:.3rem; }.mode button { border:1px solid light-dark(#cbd5e1,#475569); border-radius:.6rem; min-height:44px; padding:.45rem .8rem; font-size:.85rem; font-weight:700; }.mode button[aria-pressed="true"] { color:light-dark(#0f766e,#5eead4); border-color:#0d9488; }
    .canvas { position:relative; height:280px; margin-top:1rem; }summary { cursor:pointer; font-weight:700; font-size:.85rem; margin-top:.8rem; }
    @media(max-width:420px) { .canvas { height:230px; } }
  `,
})
export class SavingsChartComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) months: SavingsMonth[] = [];
  @ViewChild('canvas') canvas!: ElementRef<HTMLCanvasElement>;
  readonly money = money;
  mode: 'monthly' | 'cumulative' = 'monthly';
  private chart?: Chart;
  private ready = false;
  private theme?: MediaQueryList;
  private motion?: MediaQueryList;
  private readonly changed = () => this.render();

  ngAfterViewInit(): void {
    this.ready = true;
    this.theme = window.matchMedia('(prefers-color-scheme: dark)');
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.theme.addEventListener('change', this.changed);
    this.motion.addEventListener('change', this.changed);
    this.render();
  }
  ngOnChanges(): void { if (this.ready) this.render(); }
  setMode(mode: 'monthly' | 'cumulative'): void { if (mode !== this.mode) { this.mode = mode; this.render(); } }
  private render(): void {
    this.chart?.destroy();
    const labels = this.months.map(row => row.month + (row.is_partial ? ' *' : ''));
    const text = this.theme?.matches ? '#cbd5e1' : '#475569';
    const grid = this.theme?.matches ? '#334155' : '#e2e8f0';
    const options = {
      responsive: true, maintainAspectRatio: false, animation: { duration: this.motion?.matches ? 0 : 250 },
      scales: {
        x: { grid: { display: false }, ticks: { color: text, maxRotation: 0, autoSkip: true } },
        y: { beginAtZero: true, grid: { color: grid }, ticks: { color: text, maxTicksLimit: 5, callback: (value: string | number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', notation: 'compact', maximumFractionDigits: 1 }).format(Number(value)) } },
      },
      plugins: { tooltip: { callbacks: { label: (context: { dataIndex: number }) => `${this.mode === 'monthly' ? 'Ahorro efectivo' : 'Ahorro acumulado'}: ${money(this.mode === 'monthly' ? this.months[context.dataIndex].effective_savings : this.months[context.dataIndex].cumulative_savings)}` } } },
    };
    if (this.mode === 'monthly') {
      this.chart = new Chart(this.canvas.nativeElement, { type: 'bar', data: { labels, datasets: [{ label: 'Ahorro efectivo', data: this.months.map(row => Number(row.effective_savings)), backgroundColor: this.months.map(row => row.effective_savings.startsWith('-') ? '#d97961' : '#0d9488'), borderRadius: 4 }] }, options });
    } else {
      this.chart = new Chart(this.canvas.nativeElement, { type: 'line', data: { labels, datasets: [{ label: 'Ahorro acumulado', data: this.months.map(row => Number(row.cumulative_savings)), borderColor: '#0d9488', backgroundColor: '#0d9488', tension: .2, pointRadius: 4 }] }, options });
    }
  }
  ngOnDestroy(): void { this.theme?.removeEventListener('change', this.changed); this.motion?.removeEventListener('change', this.changed); this.chart?.destroy(); }
}
