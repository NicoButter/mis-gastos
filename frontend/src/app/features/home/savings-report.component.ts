import { ChangeDetectionStrategy, Component, effect, inject, Input, OnChanges, OnDestroy, signal, SimpleChanges } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { cents, financeError, FinanceService, money } from '../../core/finance.service';
import { SavingsReport, SavingsVariation } from '../../core/report.types';
import { SavingsChartComponent } from './savings-chart.component';

@Component({
  selector: 'gst-savings-report',
  imports: [SavingsChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loading()) { <p class="state" role="status">Cargando ahorro…</p> }
    @if (error()) { <p class="notice-error" role="alert">{{ error() }} <button type="button" class="underline" (click)="load()">Reintentar</button></p> }
    @if (data(); as data) {
      <p class="range">Período consultado · {{ date(data.start) }} al {{ date(data.end) }} · Datos efectivos al {{ date(data.as_of) }}</p>
      <p class="muted">Importes nominales, sin ajuste por inflación.</p>
      @if (!hasActivity(data)) { <p class="state" role="status">No hay ingresos ni salidas efectivas en este período.</p> }
      <div class="metrics">
        <article class="finance-card main-card"><h2>Ahorro efectivo del período</h2><p class="main-amount" [class.negative]="negative(data.totals.effective_savings)">{{ money(data.totals.effective_savings) }}</p><p>Ingresos efectivos menos salidas efectivas.</p></article>
        <article class="finance-card metric"><h2>Tasa de ahorro</h2><strong [class.negative]="negative(data.totals.savings_rate_percent)">{{ percent(data.totals.savings_rate_percent) }}</strong><p>{{ data.totals.savings_rate_percent === null ? 'No calculable sin ingresos' : 'Sobre los ingresos efectivos' }}</p></article>
        <article class="finance-card metric"><h2>Ingresos efectivos</h2><strong>{{ money(data.totals.effective_income) }}</strong></article>
        <article class="finance-card metric"><h2>Salidas efectivas</h2><strong>{{ money(data.totals.effective_outflows) }}</strong></article>
        <article class="finance-card metric"><h2>Ahorro mensual promedio</h2><strong>{{ data.totals.average_monthly_savings === null ? '—' : money(data.totals.average_monthly_savings) }}</strong><p>Solo meses completos · {{ data.totals.complete_months }} en el período</p></article>
      </div>
      <section class="finance-card section">
        <h2>Balance mensual</h2>
        <p class="muted">Los conteos incluyen meses parciales · {{ data.totals.partial_months }} parciales.</p>
        <div class="month-stats"><p><strong>{{ data.totals.positive_months }}</strong> positivos</p><p><strong>{{ data.totals.negative_months }}</strong> negativos</p><p><strong>{{ data.totals.neutral_months }}</strong> neutros</p></div>
        <p class="muted">Mejor mes completo · {{ data.totals.best_complete_month ? data.totals.best_complete_month.month + ' · ' + money(data.totals.best_complete_month.effective_savings) : 'No disponible' }}</p>
        <p class="muted">Peor mes completo · {{ data.totals.worst_complete_month ? data.totals.worst_complete_month.month + ' · ' + money(data.totals.worst_complete_month.effective_savings) : 'No disponible' }}</p>
      </section>
      <gst-savings-chart [months]="data.monthly" />
      <div class="two-columns">
        <section class="finance-card section"><h2>Comparación mensual</h2>
          @if (data.comparison; as comparison) {
            <p class="muted">{{ comparison.previous_month }} → {{ comparison.current_month }} · meses completos</p>
            <dl class="breakdown">
              <div><dt>Ingresos</dt><dd>{{ variation(comparison.effective_income) }}</dd></div>
              <div><dt>Salidas</dt><dd>{{ variation(comparison.effective_outflows) }}</dd></div>
              <div><dt>Ahorro efectivo</dt><dd>{{ variation(comparison.effective_savings) }}</dd></div>
              <div><dt>Tasa de ahorro</dt><dd>{{ comparison.savings_rate_difference_pp === null ? 'No calculable' : comparison.savings_rate_difference_pp.replace('.', ',') + ' puntos porcentuales' }}</dd></div>
            </dl>
          } @else { <p class="muted">Se necesitan dos meses completos para comparar.</p> }
        </section>
        <section class="finance-card section funds"><h2>Situación económica actual</h2>
          <p class="muted">Valores actuales al {{ date(data.current_funds.as_of) }}, independientemente del período consultado.</p>
          <dl class="breakdown">
            <div><dt>Fondos acumulados</dt><dd>{{ money(data.current_funds.accumulated_funds) }}</dd></div>
            <div><dt>Cuotas pendientes del mes actual</dt><dd>{{ money(data.current_funds.pending_current_month) }}</dd></div>
            <div><dt>Cuotas vencidas pendientes</dt><dd>{{ money(data.current_funds.pending_overdue) }}</dd></div>
            <div><dt>Disponible para gastar</dt><dd>{{ money(data.current_funds.spendable) }}</dd></div>
          </dl>
        </section>
      </div>
      <section class="finance-card section distinction"><h2>Resultado financiero y ahorro efectivo</h2>
        <p>Resultado financiero · <strong>{{ money(data.totals.financial_result) }}</strong>. Incluye las cuotas por vencimiento.</p>
        <p>Ahorro efectivo · <strong>{{ money(data.totals.effective_savings) }}</strong>. Incluye los pagos efectivos de cuotas.</p>
      </section>
    }
  `,
  styles: `
    .range { margin:1.5rem 0 .5rem; font-size:.85rem; color:light-dark(#64748b,#94a3b8); }.muted { color:light-dark(#64748b,#94a3b8); font-size:.85rem; line-height:1.5; }
    .state { padding:1rem; margin:1rem 0; border-radius:.75rem; background:light-dark(#f1f5f9,#1e293b); }
    .metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:1rem; margin-top:1rem; }
    .main-card { grid-column:span 2; background:linear-gradient(135deg,#115e59,#0f766e); color:#fff; }
    h2 { font-weight:800; font-size:1rem; }.main-card h2 { color:#ccfbf1; }.main-card p,.metric p { font-size:.8rem; margin-top:.6rem; }.main-amount { font-size:clamp(1.6rem,3vw,2.5rem); font-weight:850; overflow-wrap:anywhere; margin:.8rem 0; }
    .metric strong { display:block; margin-top:.8rem; font-size:1.4rem; overflow-wrap:anywhere; }.metric p { color:light-dark(#64748b,#94a3b8); }.negative { color:light-dark(#b91c1c,#fca5a5); }.main-card .negative { color:#fecaca; }
    .section { margin-top:1rem; min-width:0; }.section h2 { margin-bottom:.5rem; }.month-stats { display:flex; flex-wrap:wrap; gap:1.5rem; margin:.8rem 0; font-size:.9rem; }.month-stats strong { font-size:1.2rem; }
    .two-columns { display:grid; grid-template-columns:1fr 1fr; gap:1rem; }.breakdown div { display:flex; justify-content:space-between; gap:1rem; padding:.6rem 0; border-bottom:1px solid light-dark(#e2e8f0,#334155); font-size:.85rem; }.breakdown dd { text-align:right; font-weight:700; overflow-wrap:anywhere; }.funds { border-color:light-dark(#99f6e4,#115e59); }.distinction p { margin:.4rem 0; font-size:.85rem; }
    @media(max-width:1023px) { .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }.two-columns { grid-template-columns:1fr; } }
    @media(max-width:420px) { .metric { padding:1rem; }.metric strong { font-size:1.1rem; } }
  `,
})
export class SavingsReportComponent implements OnChanges, OnDestroy {
  @Input() filters: Record<string, string> | null = null;
  private readonly finance = inject(FinanceService);
  private readonly auth = inject(AuthService);
  readonly data = signal<SavingsReport | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly money = money;
  private requestId = 0;
  private householdId: string | null = null;

  constructor() {
    effect(() => {
      const household = this.auth.activeHousehold();
      if (household?.id !== this.householdId) {
        const firstHousehold = this.householdId === null;
        this.householdId = household?.id ?? null;
        this.requestId++; this.data.set(null); this.loading.set(false); this.error.set('');
        if (firstHousehold && this.householdId && this.filters) void this.load();
      }
    });
  }
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['filters']) {
      this.requestId++; this.data.set(null); this.loading.set(false); this.error.set('');
      if (this.filters && this.householdId) void this.load();
    }
  }
  async load(): Promise<void> {
    if (!this.filters || !this.householdId) return;
    const id = ++this.requestId;
    this.loading.set(true); this.error.set(''); this.data.set(null);
    try {
      const result = await this.finance.read<SavingsReport>('reports/savings/', this.filters);
      if (id === this.requestId) this.data.set(result);
    } catch (error) { if (id === this.requestId) this.error.set(financeError(error)); }
    finally { if (id === this.requestId) this.loading.set(false); }
  }
  date(value: string): string { const [year, month, day] = value.split('-'); return `${day}/${month}/${year}`; }
  percent(value: string | null): string { return value === null ? '—' : value.replace('.', ',') + ' %'; }
  negative(value: string | null): boolean { return value !== null && cents(value) < 0n; }
  variation(value: SavingsVariation): string { return money(value.difference) + (value.percent === null ? ' · variación no calculable' : ' · ' + this.percent(value.percent)); }
  hasActivity(data: SavingsReport): boolean { return cents(data.totals.effective_income) !== 0n || cents(data.totals.effective_outflows) !== 0n; }
  ngOnDestroy(): void { this.requestId++; }
}
