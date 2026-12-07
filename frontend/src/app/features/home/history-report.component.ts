import { ChangeDetectionStrategy, Component, effect, inject, Input, OnChanges, OnDestroy, signal, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';

import { AuthService } from '../../core/auth.service';
import { Category, FinanceService, FinancialAccount, financeError, money } from '../../core/finance.service';
import { HistoryOrdering, HistoryResponse, ReportSummary } from '../../core/report.types';

@Component({
  selector: 'gst-history-report',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Historial financiero">
      <div class="finance-card filters">
        <div class="main-filters">
          <label>Búsqueda<input class="form-input" type="search" maxlength="200" placeholder="Concepto o categoría" [ngModel]="search" (ngModelChange)="searchChanged($event)"></label>
          <details class="category-filter"><summary>Categorías {{ selectedCategories.length ? '(' + selectedCategories.length + ')' : '' }}</summary>
            <div class="category-options">
              @for (category of categories(); track category.id) {
                <label><input type="checkbox" [checked]="selectedCategories.includes(category.id)" (change)="toggleCategory(category.id)"> {{ category.name }}{{ category.is_active ? '' : ' · desactivada' }}</label>
              } @empty { <span>No hay categorías disponibles.</span> }
            </div>
          </details>
          <label>Tipo de registro<select class="form-input" [(ngModel)]="recordType" (ngModelChange)="applyFilters()"><option value="">Todos</option><option value="expense">Gastos cotidianos</option><option value="installment">Cuotas</option></select></label>
          <label>Ordenar por<select class="form-input" [(ngModel)]="ordering" (ngModelChange)="applyFilters()">
            <option value="-date">Fecha más reciente</option><option value="date">Fecha más antigua</option><option value="-amount">Importe mayor</option><option value="amount">Importe menor</option><option value="category">Categoría A–Z</option><option value="-category">Categoría Z–A</option><option value="description">Concepto A–Z</option><option value="-description">Concepto Z–A</option>
          </select></label>
        </div>
        <details class="advanced">
          <summary>Filtros avanzados</summary>
          <div class="advanced-grid">
            <label>Cuenta financiera<select class="form-input" [(ngModel)]="accountId" (ngModelChange)="accountChanged()"><option value="">Todas las cuentas</option>@for (account of accounts(); track account.id) { <option [value]="account.id">{{ account.name }}{{ account.is_active ? '' : ' · archivada' }}</option> }</select></label>
            <label class="check"><input type="checkbox" [(ngModel)]="unassigned" (ngModelChange)="unassignedChanged()"> Gastos sin cuenta asignada</label>
            <label>Importe mínimo<input class="form-input" type="number" min="0" step="0.01" [(ngModel)]="minAmount" (change)="applyFilters()"></label>
            <label>Importe máximo<input class="form-input" type="number" min="0" step="0.01" [(ngModel)]="maxAmount" (change)="applyFilters()"></label>
            <label>Estado de cuota<select class="form-input" [(ngModel)]="paymentStatus" (ngModelChange)="applyFilters()"><option value="">Todos</option><option value="pending">Pendiente</option><option value="partial">Parcial</option><option value="paid">Pagada</option></select></label>
          </div>
          <p class="hint">La cuenta y «sin cuenta» filtran gastos cotidianos. El estado filtra cuotas. Las cuotas no tienen cuenta de origen propia.</p>
          @if ((accountId || unassigned) && (recordType === 'installment' || paymentStatus)) { <p class="hint" role="status">Esta combinación no devuelve registros porque reúne filtros exclusivos de gastos y de cuotas.</p> }
          @if (recordType === 'expense' && paymentStatus) { <p class="hint" role="status">El estado de pago corresponde únicamente a cuotas.</p> }
        </details>
        <div class="filter-footer"><p class="hint">La búsqueda incluye el concepto y el nombre de categoría.</p><button class="clear" type="button" (click)="clearFilters()">Limpiar filtros</button></div>
      </div>

      @if (optionsError()) { <p class="notice-error" role="alert">{{ optionsError() }} <button type="button" class="underline" (click)="loadOptions()">Reintentar</button></p> }
      @if (loading()) { <p class="state" role="status">Cargando historial…</p> }
      @if (error()) { <p class="notice-error" role="alert">{{ error() }} <button type="button" class="underline" (click)="load()">Reintentar</button></p> }
      @if (data(); as history) {
        <div class="metrics" aria-label="Totales de los resultados filtrados">
          <div class="finance-card"><span>Importe total filtrado</span><strong>{{ money(history.summary.amount) }}</strong></div>
          <div class="finance-card"><span>Registros</span><strong>{{ history.summary.count }}</strong></div>
          <div class="finance-card"><span>Gastos cotidianos</span><strong>{{ money(history.summary.everyday_expenses) }}</strong></div>
          <div class="finance-card"><span>Cuotas</span><strong>{{ money(history.summary.installments_due) }}</strong></div>
          <div class="finance-card"><span>Promedio por gasto</span><strong>{{ money(history.summary.average_everyday_expense) }}</strong></div>
        </div>
        <div class="finance-card table-card">
          <div class="table-heading"><div><h2>Resultados</h2><p class="hint">Estado de las cuotas al {{ formatDate(history.as_of) }}.</p></div>
            <details class="export-menu"><summary class="export-button">Exportar</summary>
              <div class="export-panel">
                <p class="export-title">Exportar historial</p>
                <p>Período · {{ formatDate(history.start) }} al {{ formatDate(history.end) }}</p>
                <p>Filtros · {{ filterSummary() }}</p>
                <p>{{ history.summary.count }} registros coincidentes</p>
                <p>Se exportarán todos los resultados filtrados, incluidas las demás páginas.</p>
                <fieldset><legend>Formato de archivo</legend>
                  <label><input type="radio" name="exportFormat" value="xlsx" [(ngModel)]="exportFormat"> <span aria-hidden="true">▦</span> Excel (.xlsx)</label>
                  <label><input type="radio" name="exportFormat" value="csv" [(ngModel)]="exportFormat"> <span aria-hidden="true">≡</span> CSV (.csv)</label>
                </fieldset>
                @if (exportError()) { <p class="notice-error" role="alert">{{ exportError() }}</p> }
                @if (exportMessage()) { <p role="status">{{ exportMessage() }}</p> }
                <button class="btn-primary" type="button" [disabled]="exporting()" (click)="exportFile()">{{ exporting() ? 'Generando archivo…' : 'Descargar ' + (exportFormat === 'xlsx' ? 'Excel' : 'CSV') }}</button>
              </div>
            </details>
            <label>Por página<select class="form-input" [ngModel]="pageSize" (ngModelChange)="changePageSize($event)"><option [ngValue]="25">25</option><option [ngValue]="50">50</option><option [ngValue]="100">100</option></select></label>
          </div>
          @if (!history.results.length) { <p class="state">No hay resultados para los filtros seleccionados.</p> }
          @else {
            <div class="table-wrap" tabindex="0" role="region" aria-label="Tabla de historial desplazable">
              <table>
                <thead><tr>
                  <th scope="col" [attr.aria-sort]="ariaSort('date')"><button type="button" (click)="sort('date')">Fecha {{ sortArrow('date') }}</button></th>
                  <th scope="col" [attr.aria-sort]="ariaSort('description')"><button type="button" (click)="sort('description')">Concepto {{ sortArrow('description') }}</button></th>
                  <th scope="col" [attr.aria-sort]="ariaSort('category')"><button type="button" (click)="sort('category')">Categoría {{ sortArrow('category') }}</button></th>
                  <th scope="col">Tipo</th><th scope="col">Cuenta</th>
                  <th scope="col" [attr.aria-sort]="ariaSort('amount')"><button type="button" (click)="sort('amount')">Importe {{ sortArrow('amount') }}</button></th>
                  <th scope="col">Cuota y estado</th>
                </tr></thead>
                <tbody>@for (row of history.results; track row.type + row.id) {
                  <tr><td>{{ formatDate(row.date) }}</td><td class="description">{{ row.description || 'Sin descripción' }}</td><td>{{ row.category_name || 'Sin categoría' }}</td><td>{{ row.type === 'expense' ? 'Gasto' : 'Cuota' }}</td><td>{{ row.type === 'installment' ? 'No corresponde' : (row.account_name || 'Sin asignar') }}</td><td class="amount">{{ money(row.amount) }}</td><td>{{ row.type === 'installment' ? 'Cuota ' + row.installment_number + '/' + row.installments_count + ' · ' + status(row.payment_status) : '—' }}</td></tr>
                }</tbody>
              </table>
            </div>
          }
          <div class="pagination"><span>{{ range(history) }}</span><div><button type="button" [disabled]="!history.previous" (click)="movePage(-1)">Anterior</button><span>Página {{ page }}</span><button type="button" [disabled]="!history.next" (click)="movePage(1)">Siguiente</button></div></div>
        </div>
      }
    </section>
  `,
  styles: `
    .filters { margin-top:1rem; } .main-filters,.advanced-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:.8rem; align-items:end; }
    label { font-size:.8rem; font-weight:700; min-width:0; } .category-filter { position:relative; align-self:end; font-size:.8rem; font-weight:700; }
    .category-filter summary { border:1px solid light-dark(#cbd5e1,#334155); border-radius:.75rem; padding:.8rem; min-height:48px; cursor:pointer; }
    .category-options { position:absolute; z-index:5; top:100%; background:light-dark(#fff,#0f172a); border:1px solid light-dark(#cbd5e1,#475569); border-radius:.75rem; padding:.7rem; min-width:100%; max-height:230px; overflow:auto; box-shadow:0 8px 20px #0002; }
    .category-options label { display:block; min-height:34px; white-space:nowrap; } .advanced { margin-top:1rem; } .advanced summary { cursor:pointer; font-weight:700; font-size:.9rem; }
    .advanced-grid { margin-top:.8rem; } .check { min-height:48px; display:flex; align-items:center; gap:.5rem; } .hint { color:light-dark(#64748b,#94a3b8); font-size:.8rem; line-height:1.5; }
    .advanced .hint { margin-top:.7rem; } .filter-footer { display:flex; justify-content:space-between; align-items:center; gap:1rem; margin-top:.8rem; } .clear { color:light-dark(#0f766e,#5eead4); text-decoration:underline; font-weight:700; min-height:44px; }
    .metrics { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:.8rem; margin-top:1rem; } .metrics span { display:block; font-size:.8rem; color:light-dark(#64748b,#94a3b8); } .metrics strong { display:block; margin-top:.5rem; font-size:1.1rem; overflow-wrap:anywhere; }
    .state { padding:1rem; color:light-dark(#64748b,#94a3b8); } .table-card { margin-top:1rem; min-width:0; } .table-heading { display:flex; justify-content:space-between; align-items:center; gap:1rem; } h2 { font-weight:800; font-size:1.1rem; }
    .export-menu { position:relative; margin-left:auto; font-size:.85rem; } .export-menu summary { cursor:pointer; list-style:none; min-height:44px; padding:.7rem 1rem; border:1px solid light-dark(#0f766e,#5eead4); color:light-dark(#0f766e,#5eead4); border-radius:.7rem; font-weight:700; }
    .export-panel { position:absolute; z-index:10; top:calc(100% + .4rem); right:0; width:min(340px,calc(100vw - 3rem)); background:light-dark(#fff,#0f172a); border:1px solid light-dark(#cbd5e1,#475569); border-radius:.9rem; padding:1rem; box-shadow:0 12px 35px #0003; }
    .export-panel p { margin-bottom:.45rem; line-height:1.4; overflow-wrap:anywhere; } .export-title { font-weight:800; } .export-panel fieldset { display:grid; gap:.5rem; margin:.8rem 0; } .export-panel legend { font-weight:700; margin-bottom:.4rem; } .export-panel label { display:flex; align-items:center; gap:.4rem; min-height:32px; } .export-panel .btn-primary:disabled { opacity:.5; }
    .table-wrap { overflow:auto; margin-top:1rem; } table { width:100%; border-collapse:collapse; text-align:left; font-size:.85rem; } th,td { padding:.75rem .6rem; border-bottom:1px solid light-dark(#e2e8f0,#334155); white-space:nowrap; } th button { font-weight:800; min-height:40px; } .description { white-space:normal; min-width:150px; } .amount { font-weight:700; }
    .pagination { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.7rem; margin-top:1rem; font-size:.85rem; } .pagination div { display:flex; align-items:center; gap:.8rem; } .pagination button { min-height:44px; color:light-dark(#0f766e,#5eead4); font-weight:700; } .pagination button:disabled { opacity:.45; }
    @media(max-width:1023px) { .export-panel { position:fixed; top:auto; bottom:5rem; right:1rem; max-height:calc(100dvh - 7rem); overflow:auto; } .main-filters,.advanced-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @media(max-width:480px) { .main-filters,.advanced-grid { grid-template-columns:minmax(0,1fr); } .category-options { left:0; right:0; } .metrics .finance-card { padding:1rem; } }
  `,
})
export class HistoryReportComponent implements OnChanges, OnDestroy {
  @Input() report: ReportSummary | null = null;
  @Input() initialCategory: string | null = null;
  private readonly finance = inject(FinanceService);
  private readonly auth = inject(AuthService);
  readonly data = signal<HistoryResponse | null>(null);
  readonly categories = signal<Category[]>([]);
  readonly accounts = signal<FinancialAccount[]>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly optionsError = signal('');
  readonly money = money;
  readonly exporting = signal(false);
  readonly exportError = signal('');
  readonly exportMessage = signal('');
  exportFormat: 'xlsx' | 'csv' = 'xlsx';
  private exportId = 0;
  search = ''; private appliedSearch = ''; selectedCategories: string[] = [];
  recordType = ''; accountId = ''; unassigned = false; minAmount = ''; maxAmount = ''; paymentStatus = '';
  ordering: HistoryOrdering = '-date'; page = 1; pageSize = 25;
  private requestId = 0; private optionsRequestId = 0;
  private searchTimer?: ReturnType<typeof setTimeout>;
  private householdId: string | null = null;

  constructor() {
    effect(() => {
      const household = this.auth.activeHousehold();
      const id = household?.id ?? null;
      if (id !== this.householdId) {
        const firstHousehold = this.householdId === null;
        this.householdId = id;
        this.requestId++; this.optionsRequestId++; this.exportId++;
        this.exporting.set(false); this.exportError.set(''); this.exportMessage.set('');
        this.data.set(null); this.categories.set([]); this.accounts.set([]);
        this.resetFilters(); this.error.set(''); this.optionsError.set('');
        if (firstHousehold && this.initialCategory) this.selectedCategories = [this.initialCategory];
        if (id && household && ['owner', 'admin', 'member'].includes(household.role)) {
          void this.loadOptions();
          if (firstHousehold && this.report) void this.load();
        }
      }
    });
  }
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['initialCategory'] && this.initialCategory) this.selectedCategories = [this.initialCategory];
    if (changes['report']) {
      this.requestId++; this.exportId++; this.exporting.set(false); this.exportError.set(''); this.exportMessage.set(''); this.data.set(null); this.loading.set(false); this.page = 1;
      if (this.report) void this.load();
    }
  }
  async loadOptions(): Promise<void> {
    const id = ++this.optionsRequestId;
    try {
      const [categories, accounts] = await Promise.all([
        this.finance.all<Category>('categories', { type: 'expense' }),
        this.finance.all<FinancialAccount>('accounts'),
      ]);
      if (id === this.optionsRequestId) {
        this.categories.set(categories.filter(category => category.type === 'expense'));
        this.accounts.set(accounts);
        this.optionsError.set('');
      }
    } catch (error) { if (id === this.optionsRequestId) this.optionsError.set(financeError(error)); }
  }
  searchChanged(value: string): void {
    this.search = value;
    clearTimeout(this.searchTimer);
    this.requestId++; this.data.set(null); this.loading.set(false);
    this.searchTimer = setTimeout(() => { this.appliedSearch = this.search.trim(); this.applyFilters(); }, 350);
  }
  toggleCategory(id: string): void { this.selectedCategories = this.selectedCategories.includes(id) ? this.selectedCategories.filter(value => value !== id) : [...this.selectedCategories, id]; this.applyFilters(); }
  accountChanged(): void { if (this.accountId) this.unassigned = false; this.applyFilters(); }
  unassignedChanged(): void { if (this.unassigned) this.accountId = ''; this.applyFilters(); }
  applyFilters(): void { clearTimeout(this.searchTimer); this.appliedSearch = this.search.trim(); this.page = 1; void this.load(); }
  clearFilters(): void { this.resetFilters(); void this.load(); }
  private resetFilters(): void {
    clearTimeout(this.searchTimer); this.search = ''; this.appliedSearch = ''; this.selectedCategories = [];
    this.recordType = ''; this.accountId = ''; this.unassigned = false; this.minAmount = ''; this.maxAmount = '';
    this.paymentStatus = ''; this.ordering = '-date'; this.page = 1;
  }
  async load(): Promise<void> {
    if (!this.report || !this.householdId) return;
    const id = ++this.requestId;
    const filters = { ...this.historyFilters(), page: String(this.page), page_size: String(this.pageSize) };
    this.loading.set(true); this.error.set(''); this.data.set(null);
    try {
      const response = await this.finance.read<HistoryResponse>('reports/history/', filters);
      if (id === this.requestId) this.data.set(response);
    } catch (error) { if (id === this.requestId) this.error.set(financeError(error)); }
    finally { if (id === this.requestId) this.loading.set(false); }
  }
  private historyFilters(): Record<string, string | string[]> {
    if (!this.report) return {};
    const filters: Record<string, string | string[]> = {
      period: this.report.period, ordering: this.ordering,
      category_id: this.selectedCategories, search: this.appliedSearch, account_id: this.accountId,
      unassigned: this.unassigned ? 'true' : '', record_type: this.recordType,
      min_amount: String(this.minAmount ?? ''), max_amount: String(this.maxAmount ?? ''), payment_status: this.paymentStatus,
    };
    if (this.report.period === 'custom') { filters['start'] = this.report.start; filters['end'] = this.report.end; }
    return filters;
  }

  filterSummary(): string {
    const parts: string[] = [];
    if (this.appliedSearch) parts.push(`Búsqueda: ${this.appliedSearch}`);
    if (this.selectedCategories.length) parts.push(`Categorías: ${this.selectedCategories.map(id => this.categories().find(category => category.id === id)?.name ?? id).join(', ')}`);
    if (this.recordType) parts.push(this.recordType === 'expense' ? 'Gastos cotidianos' : 'Cuotas');
    if (this.accountId) parts.push(`Cuenta: ${this.accounts().find(account => account.id === this.accountId)?.name ?? this.accountId}`);
    if (this.unassigned) parts.push('Gastos sin cuenta');
    if (this.minAmount !== '' && this.minAmount !== null) parts.push(`Mínimo: ${this.minAmount}`);
    if (this.maxAmount !== '' && this.maxAmount !== null) parts.push(`Máximo: ${this.maxAmount}`);
    if (this.paymentStatus) parts.push(`Estado: ${this.status(this.paymentStatus)}`);
    return parts.length ? parts.join(' · ') : 'Sin filtros adicionales';
  }

  async exportFile(): Promise<void> {
    if (this.exporting() || !this.report || !this.data() || !this.householdId) return;
    const id = ++this.exportId;
    const request = this.requestId;
    const format = this.exportFormat;
    const household = this.householdId;
    const filters = { ...this.historyFilters(), file_format: format };
    this.exporting.set(true); this.exportError.set(''); this.exportMessage.set('');
    try {
      const response = await this.finance.download('reports/export/', filters);
      if (id !== this.exportId || request !== this.requestId || household !== this.auth.activeHousehold()?.id || !response.body) return;
      const filename = this.downloadName(response.headers.get('Content-Disposition'), format);
      const url = URL.createObjectURL(response.body);
      try {
        const anchor = document.createElement('a');
        anchor.href = url; anchor.download = filename; anchor.hidden = true;
        document.body.appendChild(anchor); anchor.click(); anchor.remove();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
      this.exportMessage.set('Se inició la descarga.');
    } catch (error) {
      const message = await this.exportFailure(error);
      if (id === this.exportId && request === this.requestId && household === this.auth.activeHousehold()?.id) this.exportError.set(message);
    } finally { if (id === this.exportId) this.exporting.set(false); }
  }

  private downloadName(header: string | null, format: 'xlsx' | 'csv'): string {
    const encoded = header?.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
    const name = header?.match(/filename\s*=\s*(?:"([^"]*)"|([^;]*))/i);
    let filename = name?.[1] ?? name?.[2]?.trim() ?? '';
    if (encoded) { try { filename = decodeURIComponent(encoded); } catch { /* Use the plain filename. */ } }
    filename = filename.replace(/[\/\\<>:"|?*\x00-\x1f\x7f]/g, '_').trim().replace(/^\.+/, '_');
    return filename && filename.toLowerCase().endsWith('.' + format) ? filename : `historial.${format}`;
  }

  private async exportFailure(error: unknown): Promise<string> {
    if (!(error instanceof HttpErrorResponse)) return 'No se pudo generar el archivo. Revisá la conexión y reintentá.';
    if (error.status === 401) return 'Tu sesión terminó. Ingresá nuevamente para exportar.';
    if (error.status === 403) return 'Tu rol no permite exportar reportes.';
    if (error.status === 0) return 'No se pudo conectar con el servidor. Reintentá.';
    try {
      const body = error.error instanceof Blob ? JSON.parse(await error.error.text()) : error.error;
      const fields = body?.error?.fields ?? body;
      if (fields?.limit) return 'La exportación supera el máximo de 10.000 registros. Reducí el período o aplicá filtros.';
      if (fields?.xlsx) return 'Excel no admite los importes o fechas de estos resultados. Elegí CSV o ajustá los filtros.';
    } catch { /* Show the generic error below. */ }
    return 'No se pudo generar el archivo. Revisá los filtros e intentá nuevamente.';
  }
  sort(field: 'date' | 'description' | 'category' | 'amount'): void { this.ordering = (this.ordering === field ? '-' + field : field) as HistoryOrdering; this.applyFilters(); }
  ariaSort(field: string): 'ascending' | 'descending' | null { return this.ordering === field ? 'ascending' : this.ordering === '-' + field ? 'descending' : null; }
  sortArrow(field: string): string { return this.ariaSort(field) === 'ascending' ? '↑' : this.ariaSort(field) === 'descending' ? '↓' : ''; }
  changePageSize(size: number): void { this.pageSize = size; this.applyFilters(); }
  movePage(delta: number): void { this.page += delta; void this.load(); }
  range(data: HistoryResponse): string { return data.count ? `${(this.page - 1) * this.pageSize + 1}–${(this.page - 1) * this.pageSize + data.results.length} de ${data.count} registros` : '0 registros'; }
  formatDate(value: string): string { const [year, month, day] = value.split('-'); return `${day}/${month}/${year}`; }
  status(value: string | null): string { return value === 'paid' ? 'Pagada' : value === 'partial' ? 'Parcial' : value === 'pending' ? 'Pendiente' : 'Sin estado'; }
  ngOnDestroy(): void { clearTimeout(this.searchTimer); this.requestId++; this.optionsRequestId++; this.exportId++; }
}
