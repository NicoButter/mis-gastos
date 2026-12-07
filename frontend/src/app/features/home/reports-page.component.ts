import { ChangeDetectionStrategy, Component, effect, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { AuthService } from '../../core/auth.service';
import { FinanceService, cents, financeError, money } from '../../core/finance.service';
import { ReportPeriod, ReportSummary } from '../../core/report.types';
import { ReportChartsComponent } from './report-charts.component';
import { CategoryReportComponent } from './category-report.component';
import { HistoryReportComponent } from './history-report.component';
import { SavingsReportComponent } from './savings-report.component';
import { ProjectionReportComponent } from './projection-report.component';

@Component({
  imports: [FormsModule, ReportChartsComponent, CategoryReportComponent, HistoryReportComponent, SavingsReportComponent, ProjectionReportComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="reports">
      <header class="report-header">
        <div>
          <p class="household">{{ auth.activeHousehold()?.name }}</p>
          <h1>Reportes</h1>
          <p class="muted">Tu panorama financiero en el período elegido.</p>
        </div>
        @if (canView() && view() !== 'planning') {
          <label for="report-period">Período
            <select id="report-period" class="form-input" [ngModel]="period()" (ngModelChange)="changePeriod($event)">
              <option value="current_month">Este mes</option>
              <option value="previous_month">Mes anterior</option>
              <option value="last_3_months">Últimos 3 meses</option>
              <option value="last_6_months">Últimos 6 meses</option>
              <option value="last_12_months">Últimos 12 meses</option>
              <option value="current_year">Este año</option>
              <option value="custom">Período personalizado</option>
            </select>
          </label>
        }
      </header>

      @if (canView()) {
        <nav class="report-nav" aria-label="Vistas de reportes">
          <button type="button" [class.active]="view() === 'summary'" [attr.aria-current]="view() === 'summary' ? 'page' : null" (click)="view.set('summary')">Resumen general</button>
          <button type="button" [class.active]="view() === 'category'" [attr.aria-current]="view() === 'category' ? 'page' : null" (click)="view.set('category')">Por categoría</button>
          <button type="button" [class.active]="view() === 'history'" [attr.aria-current]="view() === 'history' ? 'page' : null" (click)="showHistory()">Historial</button>
          <button type="button" [class.active]="view() === 'savings'" [attr.aria-current]="view() === 'savings' ? 'page' : null" (click)="view.set('savings')">Ahorro</button>
          <button type="button" [class.active]="view() === 'planning'" [attr.aria-current]="view() === 'planning' ? 'page' : null" (click)="view.set('planning')">Planificación</button>
        </nav>
      }
      @if (!canView()) {
        <p class="notice-error mt-6" role="alert">Tu rol no permite consultar reportes.</p>
      } @else {
        @if (period() === 'custom' && view() !== 'planning') {
          <form class="custom-range finance-card" (ngSubmit)="applyCustom()">
            <label for="report-start">Desde<input id="report-start" class="form-input" type="date" name="start" [(ngModel)]="start" required></label>
            <label for="report-end">Hasta<input id="report-end" class="form-input" type="date" name="end" [(ngModel)]="end" required></label>
            <button class="btn-primary" type="submit">Aplicar período</button>
          </form>
        }

        @if (loading()) { <p class="state" role="status">Cargando reporte…</p> }
        @if (error()) { <div class="notice-error mt-6" role="alert">{{ error() }} <button class="underline" type="button" (click)="load()">Reintentar</button></div> }
        @if (report(); as data) {
          <p class="range">Período consultado · {{ dateLabel(data.start) }} al {{ dateLabel(data.end) }} <span>· Datos efectivos al {{ dateLabel(data.as_of) }}</span></p>
          @if (hasPartial(data)) {
            <p class="partial" data-testid="partial-months">Período incompleto · {{ partialMonths(data) }}. Los meses en curso o recortados pueden tener información parcial.</p>
          }
          @if (!hasActivity(data)) {
            <p class="state" role="status">No hay ingresos ni gastos en este período.</p>
          }
          @if (view() === 'summary') {
          <div class="report-cards" aria-label="Indicadores financieros">
            <article class="finance-card indicator income-card">
              <h2>Ingresos efectivos</h2>
              <p class="amount">{{ money(data.totals.effective_income, data.currency) }}</p>
              <p class="caption">Ingresos registrados</p>
            </article>
            <article class="finance-card indicator">
              <h2>Gastos del período</h2>
              <p class="amount">{{ money(data.totals.total_expenses, data.currency) }}</p>
              <p class="caption">Cotidianos {{ money(data.totals.everyday_expenses, data.currency) }} · Cuotas {{ money(data.totals.installments_due, data.currency) }}</p>
            </article>
            <article class="finance-card indicator">
              <h2>Resultado financiero</h2>
              <p class="amount" [class.negative]="isNegative(data.totals.result)">{{ money(data.totals.result, data.currency) }}</p>
              <p class="caption">Ingresos menos gastos</p>
            </article>
            <article class="finance-card indicator">
              <h2>Margen sobre ingresos</h2>
              <p class="amount" [class.negative]="data.totals.margin_percent !== null && isNegative(data.totals.margin_percent)">{{ percent(data.totals.margin_percent) }}</p>
              <p class="caption">{{ data.totals.margin_percent === null ? 'No calculable sin ingresos' : 'Sobre los ingresos efectivos' }}</p>
            </article>
          </div>
          <gst-report-charts [months]="data.monthly" />
          } @else if (view() === 'category') {
            <gst-category-report [report]="data" (openHistory)="showHistory($event)" />
          }
        }
        @if (view() === 'planning') {
          <gst-projection-report />
        }
        @if (view() === 'savings') {
          <gst-savings-report [filters]="savingsFilters()" />
        }
        @if (view() === 'history') {
          <gst-history-report [report]="report()" [initialCategory]="historyCategory()" />
        }
      }
    </section>
  `,
  styles: `
    .report-nav { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: 1.5rem; border-bottom: 1px solid light-dark(#e2e8f0, #334155); }
    .report-nav button { min-height: 44px; padding: .6rem .9rem; font-weight: 700; color: light-dark(#64748b, #94a3b8); border-bottom: 2px solid transparent; }
    .report-nav button.active { color: light-dark(#0f766e, #5eead4); border-color: #0d9488; }
    .reports { max-width: 1400px; margin-inline: auto; }
    .report-header { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: 1.5rem; }
    h1 { font-size: 2rem; line-height: 1.15; font-weight: 900; margin: .3rem 0 .45rem; letter-spacing: -.035em; }
    .household { color: light-dark(#0f766e, #5eead4); font-weight: 700; font-size: .875rem; }
    .muted, .range, .caption { color: light-dark(#64748b, #94a3b8); }
    .report-header label, .custom-range label { display: grid; gap: .4rem; font-weight: 700; font-size: .85rem; }
    .report-header select { min-width: 13rem; }
    .custom-range { display: flex; align-items: end; flex-wrap: wrap; gap: 1rem; margin-top: 1.5rem; }
    .range { margin: 1.6rem 0 1rem; font-size: .875rem; }
    .partial { margin-bottom: 1rem; border-radius: .75rem; padding: .8rem 1rem; background: light-dark(#fef9e8, #3d321a); color: light-dark(#805b0a, #fde68a); font-size: .875rem; }
    .state { margin: 1.5rem 0; padding: 1rem; border-radius: .75rem; background: light-dark(#f1f5f9, #1e293b); }
    .report-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; }
    .indicator { min-width: 0; display: flex; flex-direction: column; }
    .indicator h2 { font-size: .875rem; font-weight: 700; color: light-dark(#64748b, #94a3b8); }
    .amount { margin: 1rem 0 .65rem; font-size: clamp(1.25rem, 2vw, 1.8rem); line-height: 1.2; font-weight: 800; letter-spacing: -.03em; overflow-wrap: anywhere; }
    .income-card .amount { color: light-dark(#0f766e, #5eead4); }
    .amount.negative { color: light-dark(#b91c1c, #fca5a5); }
    .caption { font-size: .8rem; line-height: 1.5; }
    @media (max-width: 1023px) { .report-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 480px) { .report-header label, .report-header select, .custom-range label { width: 100%; } .report-cards { gap: .7rem; } .indicator { padding: 1rem; } .amount { font-size: 1.2rem; } }
  `,
})
export class ReportsPageComponent implements OnDestroy {
  protected readonly auth = inject(AuthService);
  private readonly finance = inject(FinanceService);
  readonly view = signal<'summary' | 'category' | 'history' | 'savings' | 'planning'>('summary');
  readonly savingsFilters = signal<Record<string, string> | null>(null);
  readonly historyCategory = signal<string | null>(null);
  readonly period = signal<ReportPeriod>('last_6_months');
  readonly report = signal<ReportSummary | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  start = '';
  end = '';
  private requestId = 0;
  private lastContext = '';
  private lastView: 'summary' | 'category' | 'history' | 'savings' | 'planning' | null = null;
  private appliedCustom: { start: string; end: string } | null = null;
  readonly money = money;

  constructor() {
    effect(() => {
      const household = this.auth.activeHousehold();
      const context = JSON.stringify([household?.id, household?.role, this.finance.changed(), this.period()]);
      const view = this.view();
      const sameContext = context === this.lastContext;
      const previousView = this.lastView;
      this.lastContext = context;
      this.lastView = view;
      if (sameContext && previousView !== 'savings' && previousView !== 'planning' && view !== 'savings' && view !== 'planning') return;
      this.savingsFilters.set(null);
      this.requestId++;
      this.report.set(null);
      this.error.set('');
      this.loading.set(false);
      if (view === 'planning') return;
      if (household && household.role !== 'limited_entry' && (this.period() !== 'custom' || this.appliedCustom)) {
        void this.load();
      }
    }, { allowSignalWrites: true });
  }

  canView(): boolean {
    const role = this.auth.activeHousehold()?.role;
    return role === 'owner' || role === 'admin' || role === 'member';
  }

  showHistory(category: string | null = null): void {
    this.historyCategory.set(category);
    this.view.set('history');
  }

  changePeriod(period: ReportPeriod): void {
    this.requestId++;
    this.report.set(null);
    this.error.set('');
    this.loading.set(false);
    this.appliedCustom = null;
    this.savingsFilters.set(null);
    this.period.set(period);
    // The effect observes the selected period and starts the new request.
  }

  applyCustom(): void {
    if (!this.start || !this.end) {
      this.error.set('Indicá las dos fechas del período.');
      return;
    }
    this.appliedCustom = { start: this.start, end: this.end };
    void this.load();
  }

  async load(): Promise<void> {
    if (!this.canView()) return;
    const filters: Record<string, string> = { period: this.period() };
    if (this.period() === 'custom') {
      if (!this.appliedCustom) {
        this.error.set('Indicá las dos fechas del período.');
        return;
      }
      Object.assign(filters, this.appliedCustom);
    }
    if (this.view() === 'savings') {
      this.savingsFilters.set(filters);
      return;
    }
    const request = ++this.requestId;
    this.loading.set(true);
    this.error.set('');
    this.report.set(null);
    try {
      const response = await this.finance.read<ReportSummary>('reports/summary/', filters);
      if (request === this.requestId) this.report.set(response);
    } catch (error) {
      if (request === this.requestId) this.error.set(financeError(error));
    } finally {
      if (request === this.requestId) this.loading.set(false);
    }
  }

  dateLabel(value: string): string {
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
  }
  hasPartial(data: ReportSummary): boolean { return data.monthly.some(month => month.is_partial); }
  partialMonths(data: ReportSummary): string {
    return data.monthly.filter(month => month.is_partial).map(month => month.month).join(', ');
  }
  hasActivity(data: ReportSummary): boolean {
    return cents(data.totals.effective_income) !== 0n || cents(data.totals.total_expenses) !== 0n;
  }
  isNegative(value: string): boolean { return value.startsWith('-') && cents(value) < 0n; }
  percent(value: string | null): string { return value === null ? '—' : `${value.replace('.', ',')} %`; }
  ngOnDestroy(): void { this.requestId++; }
}
