import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, ViewChild } from '@angular/core';
import { ArcElement, CategoryScale, Chart, DoughnutController, LineController, LineElement, LinearScale, PointElement, Tooltip } from 'chart.js';
import { cents, money } from '../../core/finance.service';
import { ReportCategory, ReportSummary } from '../../core/report.types';

Chart.register(ArcElement, DoughnutController, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip);

type SortKey = 'amount' | 'name' | 'count';
const PALETTE = ['#0d9488', '#c66d54', '#477fa3', '#9a69b6', '#b98d36', '#ce6791', '#548765', '#6875bc', '#a06558', '#648a8a'];

@Component({
  selector: 'gst-category-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Análisis por categoría">
      <p class="explanation">Incluye gastos cotidianos y cuotas por vencimiento. Cada cuota cuenta como una operación del período.</p>
      @if (!report.categories.length) {
        <div class="finance-card empty">No hay gastos por categoría en este período.</div>
      } @else {
        <div class="layout">
          <article class="finance-card panel">
            <h2>Distribución de gastos</h2>
            <p class="subtle">Participación sobre el gasto total del período.</p>
            <div class="donut"><canvas #donut aria-hidden="true"></canvas></div>
            <div class="legend" aria-label="Distribución y visibilidad de categorías">
              @for (row of donutRows; track row.key; let i = $index) {
                <button type="button" [attr.aria-pressed]="!hidden.has(row.key)" (click)="toggleSlice(i)">
                  <span class="dot" [style.background]="row.color"></span><span>{{ row.name }}</span>
                  <strong>{{ money(row.amount) }}</strong><span>{{ row.percent }}</span>
                </button>
              }
            </div>
            @if (donutRows.length < report.categories.length) { <p class="subtle">«Otras categorías» reúne las categorías restantes. El detalle individual aparece en la tabla.</p> }
          </article>
          <article class="finance-card panel">
            <h2>Evolución por categoría</h2>
            <p class="subtle">Seleccioná una o varias categorías para comparar sus importes mensuales.</p>
            <div class="choices">
              @for (category of report.categories; track key(category)) {
                <label><input type="checkbox" [checked]="selected.has(key(category))" (change)="toggleCategory(category)"><span class="dot" [style.background]="color(category)"></span>{{ category.name }}</label>
              }
            </div>
            <div class="line"><canvas #line aria-hidden="true"></canvas></div>
            @if (!selected.size) { <p class="subtle">Seleccioná categorías para ver su evolución.</p> }
            <p class="subtle">* Mes parcial, en curso o recortado por el período.</p>
          </article>
        </div>
        <article class="finance-card panel table-card">
          <h2>Ranking de categorías</h2>
          <p class="subtle">El promedio mensual incluye todos los meses del período. Las variaciones usan los dos últimos meses completos.</p>
          <div class="sort"><span>Ordenar por</span>
            <button type="button" [attr.aria-pressed]="sortKey === 'amount'" (click)="sortBy('amount')">Importe {{ directionFor('amount') }}</button>
            <button type="button" [attr.aria-pressed]="sortKey === 'name'" (click)="sortBy('name')">Categoría {{ directionFor('name') }}</button>
            <button type="button" [attr.aria-pressed]="sortKey === 'count'" (click)="sortBy('count')">Operaciones {{ directionFor('count') }}</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Categoría</th><th>Gasto total</th><th>Participación</th><th>Operaciones</th><th>Promedio por operación</th><th>Promedio mensual</th><th>Variación mensual</th></tr></thead>
              <tbody>
                @for (category of sortedCategories; track key(category)) {
                  <tr><th scope="row"><span class="dot" [style.background]="color(category)"></span> @if (category.category_id) { <button type="button" class="category-link" (click)="openHistory.emit(category.category_id)">Ver historial de {{ category.name }}</button> } @else { {{ category.name }} <span class="subtle">(filtro no disponible)</span> }</th><td>{{ money(category.amount) }}</td><td>{{ percentage(category.percent_of_expenses) }}</td><td>{{ category.count }}</td><td>{{ money(category.average) }}</td><td>{{ monthlyAverage(category) }}</td><td>{{ variation(category) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
          <p class="subtle">La variación compara solo los dos últimos meses del período cuando ambos están completos y son consecutivos. Un importe inicial de cero deja la variación sin calcular.</p>
        </article>
        <details class="finance-card panel details">
          <summary>Ver evolución mensual en texto</summary>
          @for (category of report.categories; track key(category)) {
            <div><h3>{{ category.name }}</h3>@for (month of category.monthly; track month.month) { <p>{{ month.month }}{{ isPartial(month.month) ? ' · parcial' : '' }} · {{ money(month.amount) }}</p> }</div>
          }
        </details>
      }
    </section>
  `,
  styles: `
    .explanation,.subtle { color: light-dark(#64748b,#94a3b8); font-size: .85rem; line-height: 1.5; } .explanation { margin: 1rem 0; }
    .layout { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.3fr); gap:1rem; }
    .panel { min-width:0; } h2 { font-size:1.05rem; font-weight:800; } .subtle { margin-top:.4rem; }
    .donut { height:235px; position:relative; margin:1rem 0; } .line { height:270px; position:relative; }
    .legend { display:grid; gap:.2rem; } .legend button { min-width:0; min-height:38px; display:grid; grid-template-columns:auto minmax(0,1fr) auto auto; gap:.5rem; align-items:center; text-align:left; font-size:.8rem; }
    .legend button[aria-pressed="false"] { opacity:.55; text-decoration:line-through; }
    .dot { display:inline-block; width:.65rem; height:.65rem; border-radius:50%; flex:none; }
    .choices { display:flex; flex-wrap:wrap; gap:.3rem .9rem; max-height:120px; overflow:auto; margin:.8rem 0; } .choices label { display:flex; gap:.35rem; align-items:center; font-size:.8rem; min-height:32px; }
    .table-card,.details { margin-top:1rem; } .sort { display:flex; flex-wrap:wrap; align-items:center; gap:.4rem; margin:1rem 0; font-size:.8rem; }
    .sort button { border:1px solid light-dark(#cbd5e1,#475569); border-radius:.5rem; padding:.45rem .6rem; min-height:36px; } .sort button[aria-pressed="true"] { color:light-dark(#0f766e,#5eead4); border-color:#0d9488; }
    .category-link { text-decoration: underline; text-underline-offset: 3px; color: light-dark(#0f766e,#5eead4); }
    .table-wrap { overflow-x:auto; } table { width:100%; text-align:left; border-collapse:collapse; font-size:.8rem; } th,td { padding:.75rem .65rem; border-bottom:1px solid light-dark(#e2e8f0,#334155); white-space:nowrap; } tbody th { font-weight:700; }
    summary { cursor:pointer; font-weight:700; } .details div { border-top:1px solid light-dark(#e2e8f0,#334155); padding:.8rem 0; font-size:.85rem; } .details h3 { font-weight:700; }
    @media(max-width: 1023px) { .layout { grid-template-columns:minmax(0,1fr); } }
  `,
})
export class CategoryReportComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) report!: ReportSummary;
  @Output() openHistory = new EventEmitter<string>();
  @ViewChild('donut') donut?: ElementRef<HTMLCanvasElement>;
  @ViewChild('line') line?: ElementRef<HTMLCanvasElement>;
  readonly money = money;
  selected = new Set<string>();
  hidden = new Set<string>();
  sortKey: SortKey = 'amount';
  descending = true;
  donutRows: { key: string; name: string; amount: string; percent: string; color: string }[] = [];
  private charts: Chart[] = [];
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
  ngOnChanges(): void {
    if (!this.report) return;
    this.selected = new Set(this.report.categories.slice(0, 3).map(category => this.key(category)));
    this.hidden.clear();
    this.prepareDonut();
    if (this.ready) this.render();
  }
  key(category: ReportCategory): string { return category.category_id ?? '__uncategorized__'; }
  color(category: ReportCategory): string {
    let hash = 0;
    for (const char of this.key(category)) hash = ((hash * 31) + char.charCodeAt(0)) >>> 0;
    return PALETTE[hash % PALETTE.length];
  }
  percentage(value: string | null): string { return value === null ? '—' : value.replace('.', ',') + ' %'; }
  private decimal(value: bigint): string { const negative = value < 0n; const n = negative ? -value : value; return `${negative ? '-' : ''}${n / 100n}.${String(n % 100n).padStart(2, '0')}`; }
  private ratio(numerator: bigint, denominator: bigint): string {
    const scaled = (numerator * 10000n + denominator / 2n) / denominator;
    return `${scaled / 100n},${String(scaled % 100n).padStart(2, '0')} %`;
  }
  monthlyAverage(category: ReportCategory): string {
    const count = BigInt(this.report.monthly.length);
    return money(this.decimal(count ? (cents(category.amount) + count / 2n) / count : 0n));
  }
  isPartial(month: string): boolean { return this.report.monthly.find(row => row.month === month)?.is_partial ?? true; }
  variation(category: ReportCategory): string {
    const months = this.report.monthly;
    if (months.length < 2) return '—';
    const previous = months[months.length - 2], current = months[months.length - 1];
    if (previous.is_partial || current.is_partial) return '—';
    const before = cents(category.monthly.find(row => row.month === previous.month)?.amount ?? '0');
    const after = cents(category.monthly.find(row => row.month === current.month)?.amount ?? '0');
    if (before === 0n) return '—';
    const difference = after - before;
    return (difference > 0n ? '+' : difference < 0n ? '−' : '') + this.ratio(difference < 0n ? -difference : difference, before);
  }
  prepareDonut(): void {
    const categories = this.report.categories;
    const top = categories.length > 7 ? categories.slice(0, 6) : categories;
    this.donutRows = top.map(category => ({ key: this.key(category), name: category.name, amount: category.amount, percent: this.percentage(category.percent_of_expenses), color: this.color(category) }));
    if (categories.length > 7) {
      const total = categories.slice(6).reduce((sum, category) => sum + cents(category.amount), 0n);
      const denominator = cents(this.report.totals.total_expenses);
      this.donutRows.push({ key: '__other_group__', name: 'Otras categorías', amount: this.decimal(total), percent: denominator ? this.ratio(total, denominator) : '—', color: '#82909d' });
    }
  }
  get sortedCategories(): ReportCategory[] {
    return [...this.report.categories].sort((a, b) => {
      let result = 0;
      if (this.sortKey === 'name') result = a.name.localeCompare(b.name, 'es');
      if (this.sortKey === 'count') result = a.count - b.count;
      if (this.sortKey === 'amount') result = cents(a.amount) > cents(b.amount) ? 1 : cents(a.amount) < cents(b.amount) ? -1 : 0;
      return (this.descending ? -result : result) || a.name.localeCompare(b.name, 'es');
    });
  }
  sortBy(key: SortKey): void { this.descending = this.sortKey === key ? !this.descending : key !== 'name'; this.sortKey = key; }
  directionFor(key: SortKey): string { return this.sortKey === key ? this.descending ? '↓' : '↑' : ''; }
  toggleCategory(category: ReportCategory): void { const key = this.key(category); if (this.selected.has(key)) this.selected.delete(key); else this.selected.add(key); this.render(); }
  toggleSlice(index: number): void {
    const key = this.donutRows[index].key;
    if (this.hidden.has(key)) this.hidden.delete(key); else this.hidden.add(key);
    const chart = this.charts[0];
    chart.toggleDataVisibility(index);
    chart.update();
  }
  private render(): void {
    if (!this.ready || !this.donut || !this.line) return;
    this.charts.forEach(chart => chart.destroy());
    const selected = this.report.categories.filter(row => this.selected.has(this.key(row)));
    const text = this.theme?.matches ? '#cbd5e1' : '#475569';
    const grid = this.theme?.matches ? '#334155' : '#e2e8f0';
    const animation = { duration: this.motion?.matches ? 0 : 250 };
    const donut = new Chart(this.donut.nativeElement, {
      type: 'doughnut',
      data: { labels: this.donutRows.map(row => row.name), datasets: [{ data: this.donutRows.map(row => Number(row.amount)), backgroundColor: this.donutRows.map(row => row.color), borderWidth: 0 }] },
      options: { responsive: true, maintainAspectRatio: false, animation, plugins: { tooltip: { callbacks: { label: context => { const row = this.donutRows[context.dataIndex]; return `${row.name}: ${money(row.amount)} · ${row.percent}`; } } } } },
    });
    this.donutRows.forEach((row, index) => { if (this.hidden.has(row.key)) donut.toggleDataVisibility(index); });
    donut.update('none');
    const line = new Chart(this.line.nativeElement, {
      type: 'line',
      data: { labels: this.report.monthly.map(row => row.month + (row.is_partial ? ' *' : '')), datasets: selected.map(category => ({ label: category.name, data: this.report.monthly.map(month => Number(category.monthly.find(row => row.month === month.month)?.amount ?? '0')), borderColor: this.color(category), backgroundColor: this.color(category), tension: .25, pointRadius: 3, borderWidth: 2 })) },
      options: { responsive: true, maintainAspectRatio: false, animation, scales: { x: { grid: { display: false }, ticks: { color: text, maxRotation: 0, autoSkip: true } }, y: { beginAtZero: true, grid: { color: grid }, ticks: { color: text, maxTicksLimit: 5, callback: value => new Intl.NumberFormat('es-AR', { notation: 'compact', style: 'currency', currency: 'ARS', maximumFractionDigits: 1 }).format(Number(value)) } } }, plugins: { tooltip: { callbacks: { label: context => { const category = selected[context.datasetIndex]; const month = this.report.monthly[context.dataIndex].month; return `${category.name}: ${money(category.monthly.find(row => row.month === month)?.amount ?? '0.00')}`; } } } } },
    });
    this.charts = [donut, line];
  }
  ngOnDestroy(): void { this.theme?.removeEventListener('change', this.preferenceChanged); this.motion?.removeEventListener('change', this.preferenceChanged); this.charts.forEach(chart => chart.destroy()); }
}
