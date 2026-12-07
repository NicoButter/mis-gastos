import { Component, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { FinanceService } from '../../core/finance.service';
import { ProjectionMonth, ProjectionReport } from '../../core/report.types';
import { ProjectionChartsComponent } from './projection-charts.component';
import { ProjectionReportComponent } from './projection-report.component';

@Component({ selector: 'gst-projection-charts', template: '' })
class ChartsStub { @Input() months: ProjectionMonth[] = []; }
const month: ProjectionMonth = {
  month: '2027-01', projected_income: '0.00', income_sources: [
    { account_id:'a', name:'Sin sueldo', configured:false, configured_amount:null, reconciled_amount:'0.00', is_settled:false, projected_income:null },
    { account_id:'b', name:'Cero', configured:true, configured_amount:'0.00', reconciled_amount:'0.00', is_settled:false, projected_income:'0.00' },
  ], pending_installments:'50.00', installment_count:1, purchase_count:1,
  commitment_percent:null, income_minus_installments:'-50.00', exceeds_income:true,
};
const report: ProjectionReport = {
  as_of:'2026-12-10',start:'2027-01-01',end:'2027-03-31',horizon_months:3,currency:'ARS',
  current_funds:{as_of:'2026-12-10',accumulated_funds:'100.00',pending_current_month:'20.00',pending_overdue:'30.00',spendable:'50.00'},
  totals:{projected_income:'0.00',horizon_pending_installments:'50.00',all_pending_installments:'150.00',pending_beyond_horizon:true,pending_purchase_count:1,next_month_commitments:'50.00',highest_commitment_month:'2027-01',last_pending_due_date:'2027-08-01',months_with_commitments:1},
  monthly:[month],purchases:[{purchase_id:'p',description:'Bicicleta',pending_total:'150.00',pending_installments:3,next_due_date:'2026-11-01',next_due_amount:'30.00',last_due_date:'2027-08-01'}],
};

describe('ProjectionReportComponent', () => {
  const household = signal({id:'a',name:'A',role:'owner'});
  let read: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    household.set({id:'a',name:'A',role:'owner'});
    read = vi.fn().mockResolvedValue(report);
    TestBed.overrideComponent(ProjectionReportComponent, { remove:{imports:[ProjectionChartsComponent]}, add:{imports:[ChartsStub]} });
    TestBed.configureTestingModule({providers:[{provide:AuthService,useValue:{activeHousehold:household}},{provide:FinanceService,useValue:{read,changed:signal(0)}}]});
  });
  it('shows known commitments, explicit zero, missing income and overdue installments', async () => {
    const fixture=TestBed.createComponent(ProjectionReportComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('reports/projection/',{horizon:'12'});
    const text=fixture.nativeElement.textContent;
    expect(text).toContain('Sin configuración');
    expect(text).toContain('Importe configurado en cero');
    expect(text).toContain('No calculable sin ingresos previstos');
    expect(text).toContain('Vencimiento atrasado');
    expect(text).toContain('vencimientos pendientes posteriores');
    expect(text).toContain('Reservas actuales');
  });
  it('discards responses from previous horizons and households', async () => {
    let finish!: (value:ProjectionReport)=>void;
    read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const fixture=TestBed.createComponent(ProjectionReportComponent);
    fixture.detectChanges();
    fixture.componentInstance.horizon.set(3); fixture.detectChanges(); await fixture.whenStable();
    finish({...report,totals:{...report.totals,projected_income:'999.00'}}); await Promise.resolve();
    expect(fixture.componentInstance.data()?.totals.projected_income).toBe('0.00');
    expect(read).toHaveBeenLastCalledWith('reports/projection/',{horizon:'3'});
    household.set({id:'b',name:'B',role:'owner'}); fixture.detectChanges(); await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(3);
  });
});
