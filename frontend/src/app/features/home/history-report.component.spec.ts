import { signal } from '@angular/core';
import { HttpErrorResponse, HttpHeaders, HttpResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { FinanceService } from '../../core/finance.service';
import { HistoryResponse, ReportSummary } from '../../core/report.types';
import { HistoryReportComponent } from './history-report.component';

const household = { id: 'home-a', name: 'A', role: 'owner' };
const report = { period: 'custom', start: '2026-01-01', end: '2026-02-28' } as ReportSummary;
const response: HistoryResponse = {
  period: 'custom', start: '2026-01-01', end: '2026-02-28', as_of: '2026-03-01', currency: 'ARS',
  summary: { count: 30, expense_count: 29, installment_count: 1, amount: '300.00', everyday_expenses: '270.00', installments_due: '30.00', average_everyday_expense: '9.31' },
  count: 30, next: 'http://localhost/?page=2', previous: null,
  results: [{ id: '1', date: '2026-02-01', description: 'Compra', category_id: 'cat', category_name: 'Comida', type: 'installment', account_id: null, account_name: null, amount: '30.00', installment_number: 1, installments_count: 3, payment_status: 'partial' }],
};

describe('HistoryReportComponent', () => {
  let auth: { activeHousehold: ReturnType<typeof signal<typeof household | null>> };
  let finance: { read: ReturnType<typeof vi.fn>; all: ReturnType<typeof vi.fn>; download: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    auth = { activeHousehold: signal({ ...household }) };
    finance = { read: vi.fn().mockResolvedValue(response), all: vi.fn().mockResolvedValue([]), download: vi.fn() };
    TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: auth }, { provide: FinanceService, useValue: finance }] });
  });

  it('loads a ranking category, server totals and installment details', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.componentRef.setInput('initialCategory', 'cat');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(finance.read).toHaveBeenCalledWith('reports/history/', expect.objectContaining({ category_id: ['cat'], start: '2026-01-01', end: '2026-02-28', page: '1' }));
    expect(fixture.nativeElement.textContent).toContain('300,00');
    expect(fixture.nativeElement.textContent).toContain('Cuota 1/3 · Parcial');
    expect(fixture.nativeElement.textContent).toContain('No corresponde');
    expect(fixture.nativeElement.textContent).toContain('1–1 de 30 registros');
  });

  it('requests pagination, sorting, page size and combined filters from backend', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    component.movePage(1); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/history/', expect.objectContaining({ page: '2' }));
    component.sort('amount'); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/history/', expect.objectContaining({ page: '1', ordering: 'amount' }));
    component.sort('amount'); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/history/', expect.objectContaining({ ordering: '-amount' }));
    component.changePageSize(50); component.recordType = 'expense'; component.unassigned = true; component.applyFilters(); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/history/', expect.objectContaining({ page_size: '50', record_type: 'expense', unassigned: 'true' }));
  });

  it('exports the active filters without pagination and blocks duplicate clicks', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.componentRef.setInput('initialCategory', 'cat');
    fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    component.movePage(1); await fixture.whenStable();
    let finish!: (value: HttpResponse<Blob>) => void;
    finance.download.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = component.exportFile(); await component.exportFile();
    expect(finance.download).toHaveBeenCalledTimes(1);
    const filters = finance.download.mock.calls[0][1];
    expect(filters).toEqual(expect.objectContaining({ file_format: 'xlsx', period: 'custom', category_id: ['cat'], start: '2026-01-01' }));
    expect(filters.page).toBeUndefined(); expect(filters.page_size).toBeUndefined();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    finish(new HttpResponse({ body: new Blob(['file']), headers: new HttpHeaders({ 'Content-Disposition': 'attachment; filename="real.xlsx"' }) }));
    await pending;
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe('real.xlsx');
    expect(component.exportMessage()).toBe('Se inició la descarga.');
    await new Promise(resolve => setTimeout(resolve, 5)); expect(revoke).toHaveBeenCalledWith('blob:test');
    create.mockRestore(); revoke.mockRestore(); click.mockRestore(); fixture.destroy();
  });

  it('downloads empty CSV with a safe fallback name', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    component.exportFormat = 'csv';
    component.data.set({ ...response, count: 0, summary: { ...response.summary, count: 0 }, results: [] });
    finance.download.mockResolvedValueOnce(new HttpResponse({ body: new Blob(['csv']) }));
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await component.exportFile();
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe('historial.csv');
    expect(finance.download).toHaveBeenCalledWith('reports/export/', expect.objectContaining({ file_format: 'csv' }));
    await new Promise(resolve => setTimeout(resolve, 5));
    create.mockRestore(); revoke.mockRestore(); click.mockRestore(); fixture.destroy();
  });

  it('displays blob errors and discards a download after household changes', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    const errorBlob = new Blob(['x'], { type: 'application/json' });
    Object.defineProperty(errorBlob, 'text', { value: async () => JSON.stringify({ error: { fields: { limit: ['límite'] } } }) });
    finance.download.mockRejectedValueOnce(new HttpErrorResponse({ status: 400, error: errorBlob }));
    await component.exportFile();
    expect(component.exportError()).toContain('10.000');
    const excelBlob = new Blob(['x'], { type: 'application/json' });
    Object.defineProperty(excelBlob, 'text', { value: async () => JSON.stringify({ error: { fields: { xlsx: ['precisión'] } } }) });
    finance.download.mockRejectedValueOnce(new HttpErrorResponse({ status: 400, error: excelBlob }));
    await component.exportFile(); expect(component.exportError()).toContain('CSV');
    let finish!: (value: HttpResponse<Blob>) => void;
    finance.download.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = component.exportFile();
    auth.activeHousehold.set({ id: 'home-b', name: 'B', role: 'owner' }); fixture.detectChanges();
    const create = vi.spyOn(URL, 'createObjectURL');
    finish(new HttpResponse({ body: new Blob(['file']) })); await pending;
    expect(create).not.toHaveBeenCalled();
    create.mockRestore(); fixture.destroy();
  });

  it('debounces search and ignores stale results after filter or household changes', async () => {
    const fixture = TestBed.createComponent(HistoryReportComponent);
    fixture.componentRef.setInput('report', report); fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    let finish!: (value: HistoryResponse) => void;
    finance.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    component.applyFilters();
    component.searchChanged('c'); component.searchChanged('café');
    await new Promise(resolve => setTimeout(resolve, 400)); await fixture.whenStable();
    expect(finance.read).toHaveBeenLastCalledWith('reports/history/', expect.objectContaining({ search: 'café', page: '1' }));
    finish({ ...response, count: 999 }); await Promise.resolve();
    expect(component.data()?.count).toBe(30);
    auth.activeHousehold.set({ id: 'home-b', name: 'B', role: 'owner' }); fixture.detectChanges();
    expect(component.data()).toBeNull();
    expect(component.selectedCategories).toEqual([]);
    fixture.destroy();
  });
});
