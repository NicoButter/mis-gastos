import { ChangeDetectionStrategy, Component, computed, effect, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../core/auth.service';
import { cents, financeError, FinanceService, money } from '../../core/finance.service';
import { ProjectionReport } from '../../core/report.types';
import { ProjectionChartsComponent } from './projection-charts.component';

function decimalFromCents(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

function monthIndex(value: string): number {
  const [year, month] = value.split('-').map(Number);
  return year * 12 + month - 1;
}

@Component({
  selector: 'gst-projection-report',
  imports: [FormsModule, ProjectionChartsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="intro"><div><h2>Planificación financiera</h2><p>Importes nominales basados en ingresos configurados y compromisos conocidos. No incluye inflación ni gastos cotidianos futuros.</p></div>
      <label>Horizonte<select class="form-input" [ngModel]="horizon()" (ngModelChange)="horizon.set($event)"><option [ngValue]="3">3 meses</option><option [ngValue]="6">6 meses</option><option [ngValue]="12">12 meses</option></select></label>
    </header>
    @if (loading()) { <p class="state" role="status">Cargando planificación…</p> }
    @if (error()) { <p class="notice-error" role="alert">{{ error() }} <button type="button" class="underline" (click)="load()">Reintentar</button></p> }
    @if (data(); as data) {
      <p class="range">Horizonte · {{ date(data.start) }} al {{ date(data.end) }} · Corte al {{ date(data.as_of) }}</p>
      <button type="button" class="btn-primary" [attr.aria-expanded]="showSimulator()" aria-controls="purchase-simulator"
        (click)="showSimulator.set(!showSimulator())">Simular compra</button>
      <section id="purchase-simulator" class="finance-card section simulator" [hidden]="!showSimulator()" aria-labelledby="simulator-title">
        @if (showSimulator()) {
          <h3 id="simulator-title">Simulación de compra</h3>
          <p class="muted">Esta simulación no modifica la contabilidad. La primera cuota vence el próximo mes calendario.</p>
          <div class="simulator-fields">
            <label>Importe total financiado<input class="form-input" inputmode="decimal" [ngModel]="financedAmount()" (ngModelChange)="financedAmount.set($event)"></label>
            <label>Cantidad de cuotas<input class="form-input" type="number" min="1" step="1" [ngModel]="installmentCount()" (ngModelChange)="installmentCount.set($event)"></label>
          </div>
          @if (simulation(); as result) {
            @if (result.error) {
              <p class="muted" role="status">{{ result.error }}</p>
            } @else {
              @for (row of result.rows; track row.month) {
                <article class="simulator-month">
                  <h4>{{ row.month }}</h4>
                  <dl class="simulator-metrics">
                    <div><dt>Nueva cuota</dt><dd>{{ money(row.installment) }}</dd></div>
                    <div><dt>Ingresos previstos</dt><dd>{{ money(row.income) }}</dd></div>
                    <div><dt>Compromisos resultantes</dt><dd>{{ money(row.commitments) }}</dd></div>
                    <div><dt>Ingresos comprometidos</dt><dd>{{ percent(row.percent) }}</dd></div>
                    <div><dt>Ingresos restantes antes de otros gastos</dt><dd>{{ money(row.remaining) }}</dd></div>
                  </dl>
                  @if (row.exceedsIncome) { <p class="warning">Los compromisos superan los ingresos previstos.</p> }
                </article>
              }
              @if (result.unprojected) {
                <p class="warning">Cuotas sin datos en el horizonte disponible: {{ result.unprojected }} de {{ installmentCount() }}.</p>
              }
            }
          }
        }
      </section>
      @if (!data.purchases.length && data.totals.projected_income === '0.00') { <p class="state">No hay ingresos previstos ni cuotas pendientes para mostrar.</p> }
      @if (data.totals.pending_beyond_horizon) { <p class="warning">Hay vencimientos pendientes posteriores al horizonte seleccionado.</p> }
      <section class="metrics" aria-label="Indicadores de planificación">
        <article class="finance-card main"><h3>Cuotas pendientes en el horizonte</h3><strong>{{ money(data.totals.horizon_pending_installments) }}</strong><p>{{ data.totals.months_with_commitments }} meses con compromisos</p></article>
        <article class="finance-card"><h3>Ingresos previstos en el horizonte</h3><strong>{{ money(data.totals.projected_income) }}</strong><p>Ingresos recurrentes previstos</p></article>
        <article class="finance-card"><h3>Compromisos del próximo mes</h3><strong>{{ money(data.totals.next_month_commitments) }}</strong></article>
        <article class="finance-card"><h3>Compras con saldo pendiente</h3><strong>{{ data.totals.pending_purchase_count }}</strong><p>Todos los vencimientos conocidos</p></article>
        <article class="finance-card"><h3>Mes de mayor compromiso</h3><strong>{{ data.totals.highest_commitment_month || '—' }}</strong><p>Dentro del horizonte</p></article>
        <article class="finance-card"><h3>Último vencimiento pendiente</h3><strong>{{ data.totals.last_pending_due_date ? date(data.totals.last_pending_due_date) : '—' }}</strong><p>Todos los vencimientos conocidos</p></article>
        <article class="finance-card"><h3>Total pendiente de compras</h3><strong>{{ money(data.totals.all_pending_installments) }}</strong><p>Incluye vencimientos fuera del horizonte</p></article>
      </section>
      <gst-projection-charts [months]="data.monthly" />
      <section class="finance-card section">
        <div class="heading"><div><h3>Detalle mensual</h3><p class="muted">Seleccioná un mes del horizonte.</p></div>
          <label>Mes<select class="form-input" [ngModel]="selectedMonth()" (ngModelChange)="selectedMonth.set($event)">@for (month of data.monthly; track month.month) { <option [value]="month.month">{{ month.month }}</option> }</select></label>
        </div>
        @if (selected(data); as month) {
          <dl class="details"><div><dt>Ingresos previstos</dt><dd>{{ money(month.projected_income) }}</dd></div><div><dt>Cuotas pendientes</dt><dd>{{ money(month.pending_installments) }}</dd></div><div><dt>Cuotas / compras</dt><dd>{{ month.installment_count }} / {{ month.purchase_count }}</dd></div><div><dt>Porcentaje comprometido</dt><dd>{{ percent(month.commitment_percent) }}</dd></div><div><dt>Ingresos restantes antes de otros gastos</dt><dd>{{ money(month.income_minus_installments) }}</dd></div></dl>
          <h4>Fuentes de ingresos</h4>
          @for (source of month.income_sources; track source.account_id) {
            <div class="source"><span>{{ source.name }}</span><strong>{{ source.configured ? (source.projected_income === null ? '—' : money(source.projected_income)) : 'Sin configuración' }}</strong>
              @if (source.configured && source.configured_amount === '0.00') { <small>Importe configurado en cero</small> }
              @if (source.is_settled) { <small>Conciliado</small> }
            </div>
          } @empty { <p class="muted">No hay cuentas activas.</p> }
        }
      </section>
      <div class="two-columns">
        <section class="finance-card section funds"><h3>Situación económica actual</h3><p class="muted">Fondos y reservas al {{ date(data.current_funds.as_of) }}. Los ingresos previstos no están incluidos.</p>
          <dl class="details">
            <div><dt>Fondos acumulados</dt><dd>{{ money(data.current_funds.accumulated_funds) }}</dd></div>
            <div><dt>Compromisos del mes actual</dt><dd>{{ money(data.current_funds.pending_current_month) }}</dd></div>
            <div><dt>Compromisos vencidos</dt><dd>{{ money(data.current_funds.pending_overdue) }}</dd></div>
            <div><dt>Reservas actuales</dt><dd>{{ reserves(data.current_funds.pending_current_month, data.current_funds.pending_overdue) }}</dd></div>
            <div><dt>Disponible para gastar</dt><dd>{{ money(data.current_funds.spendable) }}</dd></div>
          </dl>
        </section>
        <section class="finance-card section"><h3>Compras financiadas pendientes</h3>
          @for (purchase of data.purchases; track purchase.purchase_id) {
            <article class="purchase"><h4>{{ purchase.description }}</h4><p>Saldo pendiente · <strong>{{ money(purchase.pending_total) }}</strong> · {{ purchase.pending_installments }} cuotas</p>
              <p>{{ purchase.next_due_date < data.as_of ? 'Vencimiento atrasado' : 'Próximo vencimiento' }} · {{ date(purchase.next_due_date) }} · {{ money(purchase.next_due_amount) }}</p>
              <p>Último vencimiento pendiente · {{ date(purchase.last_due_date) }}</p>
            </article>
          } @empty { <p class="muted">No hay compras con saldo pendiente.</p> }
        </section>
      </div>
    }
  `,
  styles: `
    .intro,.heading{display:flex;align-items:end;justify-content:space-between;flex-wrap:wrap;gap:1rem;margin-top:1.5rem}.intro h2{font-size:1.4rem;font-weight:850}.intro p,.muted,.range{font-size:.85rem;color:light-dark(#64748b,#94a3b8);line-height:1.5}.intro label,.heading label{font-size:.8rem;font-weight:700}.range{margin:1rem 0}.state,.warning{margin:1rem 0;padding:1rem;border-radius:.75rem;background:light-dark(#f1f5f9,#1e293b)}.warning{background:light-dark(#fef9e8,#3d321a);color:light-dark(#805b0a,#fde68a)}
    .metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1rem}.metrics article{min-width:0}.metrics h3{font-size:.8rem;color:light-dark(#64748b,#94a3b8);font-weight:700}.metrics strong{display:block;font-size:1.3rem;margin-top:.7rem;overflow-wrap:anywhere}.metrics p{font-size:.75rem;margin-top:.4rem;color:light-dark(#64748b,#94a3b8)}.metrics .main{grid-column:span 2;background:linear-gradient(135deg,#115e59,#0f766e);color:white}.metrics .main h3,.metrics .main p{color:#ccfbf1}.metrics .main strong{font-size:2rem}.section{margin-top:1rem;min-width:0}.section h3{font-size:1rem;font-weight:800}.section h4{font-weight:700;margin-top:1rem}.details div,.source{display:flex;justify-content:space-between;gap:1rem;padding:.6rem 0;border-bottom:1px solid light-dark(#e2e8f0,#334155);font-size:.85rem}.details dd{text-align:right;font-weight:700;overflow-wrap:anywhere}.source{flex-wrap:wrap}.source small{flex-basis:100%;color:light-dark(#64748b,#94a3b8)}.two-columns{display:grid;grid-template-columns:1fr 1fr;gap:1rem}.funds{border-color:light-dark(#99f6e4,#115e59)}.purchase{border-bottom:1px solid light-dark(#e2e8f0,#334155);padding:.8rem 0;font-size:.85rem}.purchase h4{margin:0}.purchase p{margin:.35rem 0}.heading{margin-top:0}
    @media(max-width:1023px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.two-columns{grid-template-columns:1fr}}@media(max-width:420px){.metrics article{padding:1rem}.metrics strong{font-size:1.1rem}.intro label,.intro select,.heading label,.heading select{width:100%}}
    .simulator-fields,.simulator-metrics{display:grid;gap:.75rem}
    .simulator-fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));margin:.75rem 0}
    .simulator-fields label,.simulator-metrics{font-size:.85rem}
    .simulator-month{border-top:1px solid light-dark(#e2e8f0,#334155);margin-top:.75rem;padding-top:.75rem}
    .simulator-month h4{margin:0 0 .5rem}
    .simulator-metrics{grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr))}
    .simulator-metrics dd{font-weight:700;overflow-wrap:anywhere}
    .simulator .warning{font-size:.85rem;margin:.75rem 0 0;padding:.65rem}
  `,
})
export class ProjectionReportComponent implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly finance = inject(FinanceService);
  readonly horizon = signal(12);
  readonly selectedMonth = signal('');
  readonly data = signal<ProjectionReport | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly money = money;
  readonly showSimulator = signal(false);
  readonly financedAmount = signal('');
  readonly installmentCount = signal<number | null>(null);
  readonly simulation = computed(() => {
    const report = this.data();
    const amount = this.financedAmount().trim();
    const count = this.installmentCount();
    if (!report || !amount || count === null) return null;
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(amount) || !Number.isSafeInteger(count) || count < 1) {
      return { error: 'Ingresá un importe con hasta dos decimales y una cantidad entera de cuotas mayor que cero.' };
    }
    const total = cents(amount.replace(',', '.'));
    const base = total / BigInt(count);
    const remainder = total % BigInt(count);
    if (base === 0n) return { error: 'Cada cuota debe ser de al menos $0,01.' };

    const firstDue = monthIndex(report.as_of) + 1;
    const rows = report.monthly.flatMap(month => {
      const index = monthIndex(month.month) - firstDue;
      if (index < 0 || index >= count) return [];

      const installment = base + (BigInt(index) < remainder ? 1n : 0n);
      const income = cents(month.projected_income);
      const commitments = cents(month.pending_installments) + installment;
      return [{
        month: month.month,
        installment: decimalFromCents(installment),
        income: month.projected_income,
        commitments: decimalFromCents(commitments),
        percent: income > 0n ? decimalFromCents((commitments * 10000n + income / 2n) / income) : null,
        remaining: decimalFromCents(income - commitments),
        exceedsIncome: commitments > income,
      }];
    });
    return { rows, unprojected: count - rows.length };
  });
  private requestId = 0;
  constructor() {
    effect(() => {
      const household = this.auth.activeHousehold();
      this.horizon();
      this.finance.changed();
      this.requestId++; this.data.set(null); this.error.set(''); this.loading.set(false);
      if (household && ['owner', 'admin', 'member'].includes(household.role)) void this.load();
    });
  }
  async load(): Promise<void> {
    const household = this.auth.activeHousehold();
    if (!household || !['owner', 'admin', 'member'].includes(household.role)) return;
    const id = ++this.requestId;
    this.loading.set(true); this.error.set(''); this.data.set(null);
    try {
      const result = await this.finance.read<ProjectionReport>('reports/projection/', { horizon: String(this.horizon()) });
      if (id === this.requestId) { this.data.set(result); this.selectedMonth.set(result.monthly[0]?.month ?? ''); }
    } catch (error) { if (id === this.requestId) this.error.set(financeError(error)); }
    finally { if (id === this.requestId) this.loading.set(false); }
  }
  selected(data: ProjectionReport) { return data.monthly.find(month => month.month === this.selectedMonth()); }
  date(value: string): string { const [y, m, d] = value.split('-'); return `${d}/${m}/${y}`; }
  percent(value: string | null): string { return value === null ? 'No calculable sin ingresos previstos' : value.replace('.', ',') + ' %'; }
  reserves(current: string, overdue: string): string { const value = cents(current) + cents(overdue); return money(`${value / 100n}.${String(value % 100n).padStart(2, '0')}`); }
  ngOnDestroy(): void { this.requestId++; }
}
