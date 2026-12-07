import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ProjectionMonth } from '../../core/report.types';
import { ProjectionChartsComponent } from './projection-charts.component';

const mocks=vi.hoisted(()=>({charts:[] as {config:any;destroy:ReturnType<typeof vi.fn>}[]}));
vi.mock('chart.js',()=>{class Chart {static register=vi.fn();destroy=vi.fn();constructor(_canvas:unknown,public config:unknown){mocks.charts.push(this);}}return {Chart,BarController:{},BarElement:{},CategoryScale:{},LinearScale:{},Tooltip:{}};});
describe('ProjectionChartsComponent',()=>{
  beforeEach(()=>{mocks.charts.length=0;vi.stubGlobal('matchMedia',vi.fn(()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()})));});
  afterEach(()=>vi.unstubAllGlobals());
  it('retains null percentages and values over 100 while releasing charts',()=>{
    const rows:ProjectionMonth[]=[
      {month:'2027-01',projected_income:'0.00',income_sources:[],pending_installments:'10.00',installment_count:1,purchase_count:1,commitment_percent:null,income_minus_installments:'-10.00',exceeds_income:true},
      {month:'2027-02',projected_income:'10.00',income_sources:[],pending_installments:'15.00',installment_count:1,purchase_count:1,commitment_percent:'150.00',income_minus_installments:'-5.00',exceeds_income:true},
    ];
    const fixture=TestBed.createComponent(ProjectionChartsComponent);
    fixture.componentRef.setInput('months',rows); fixture.detectChanges();
    fixture.componentInstance.setMode('percent');
    expect(mocks.charts[2].config.data.datasets[0].data).toEqual([null,150]);
    expect(mocks.charts[2].config.options.animation.duration).toBe(0);
    expect(mocks.charts[3].config.data.datasets[0].data).toEqual([0,10]);
    fixture.destroy();
    expect(mocks.charts.every(chart=>chart.destroy.mock.calls.length===1)).toBe(true);
  });
});
