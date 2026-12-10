import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../src/components/ui';
import { AdminReports } from '../src/pages/admin/AccountingReports';
import { AdminFinance } from '../src/pages/admin/FinanceAdmin';
import { api } from '../src/lib/api';

const state=vi.hoisted(()=>({payroll:true,can:(permission:string)=>permission!=='payroll.reports.view' || state.payroll}));
vi.mock('../src/lib/api',()=>({api:{get:vi.fn(),list:vi.fn(),post:vi.fn()},ApiFailure:class ApiFailure extends Error{}}));
vi.mock('../src/lib/auth',()=>({useAuth:()=>({user:{id:'admin',kind:'admin'},can:state.can})}));
vi.mock('../src/lib/site',()=>({useSite:()=>({setting:()=> 'gregorian'})}));
vi.mock('../src/components/shell',()=>({AppShell:({children}:any)=><main>{children}</main>,PageHeader:({title,description,actions}:any)=><header><h1>{title}</h1><p>{description}</p>{actions}</header>}));
const totals={collected:135000,count:2,fee:50000,service:55000,tax:5000,external:80000,commission:0,contribution:50000};
const analytics={totals,organization:{recordedPaid:30000},funding:{walletTopups:0,walletSpend:0,directReceipts:135000},byService:[{id:'s1',title:'خدمت آزمون',...totals}],byCategory:[{id:'c1',title:'دسته آزمون',...totals}],daily:[],monthly:[],hourlyUtc:[],limits:{services:200,categories:200}};
const summary={expenses:5000,payrollAccrued:10000,payrollSettled:4000,receivable:100,externalCostReceivable:200};
const renderPage=(node:React.ReactNode)=>render(<MemoryRouter><ToastProvider>{node}</ToastProvider></MemoryRouter>);
function setup(){
  vi.mocked(api.get).mockImplementation(async (url:string)=>{if(url.endsWith('/analytics'))return {data:analytics} as never;if(url.endsWith('/summary'))return {data:{summary}} as never;throw new Error('unexpected')});
  vi.mocked(api.list).mockImplementation(async (url:string)=>{
    if(url.endsWith('/invoices'))return {data:[{id:'i1',number:'INV-1',title:'هزینه سازمان',purpose:'external_cost',status:'paid',remaining:0,total:80000,paidAmount:80000,createdAt:'2026-01-01'}],total:1,page:1,pageSize:25} as never;
    if(url.endsWith('/receipts'))return {data:[{id:'p1',date:'2026-01-01',customer:'مشتری نمونه',invoiceNumber:'INV-1',purpose:'external_cost',amount:80000,reference:'ABC'}],total:1,page:1,pageSize:25} as never;
    if(url.endsWith('/staff-compensation'))return {data:[{id:'u1',name:'کارمند نمونه',kind:'commission',percent:15,commission:10000,salary:0,adjustments:0,paid:4000}],total:1,page:1,pageSize:25} as never;
    return {data:[],total:0,page:1,pageSize:25} as never;
  });
  vi.mocked(api.post).mockResolvedValue({data:{id:'org1'}} as never);
}
afterEach(()=>{cleanup();vi.resetAllMocks();state.payroll=true});
describe('financial reports',()=>{
  it('shows fee, organization funds, filtered details and recorded staff share',async()=>{
    setup();renderPage(<AdminReports/>);
    expect(await screen.findByText('کل دریافتی فاکتورها')).toBeTruthy();
    expect(screen.getByText('۳۵٬۰۰۰ ریال')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'خدمات'}));
    expect(screen.getByText('خدمت آزمون')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'دسته‌بندی‌ها'}));
    expect(screen.getByText('دسته آزمون')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'دریافتی مشتریان'}));
    expect(await screen.findByText('مشتری نمونه')).toBeTruthy();
    expect(screen.getByText('ABC')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'حقوق و سهم کارکنان'}));
    expect(await screen.findByText('کارمند نمونه')).toBeTruthy();
    expect(screen.getByText('۱۵٪')).toBeTruthy();
  });
  it('does not request individual salaries without payroll report permission',async()=>{
    state.payroll=false;setup();renderPage(<AdminReports/>);
    fireEvent.click(await screen.findByRole('button',{name:'حقوق و سهم کارکنان'}));
    expect(screen.getByText('برای جزئیات کارکنان مجوز گزارش حقوق لازم است.')).toBeTruthy();
    expect(vi.mocked(api.list).mock.calls.some(([url])=>url.endsWith('/staff-compensation'))).toBe(false);
  });
  it('records an operator-entered organization disbursement separately from expenses',async()=>{
    setup();renderPage(<AdminFinance/>);
    fireEvent.click(await screen.findByRole('button',{name:'ثبت پرداخت سازمان'}));
    const modal=screen.getByRole('dialog',{name:'ثبت پرداخت به سازمان'});
    fireEvent.change(within(modal).getByLabelText(/مبلغ پرداخت/),{target:{value:'30000'}});
    fireEvent.change(within(modal).getByLabelText(/نام سازمان/),{target:{value:'سازمان نمونه'}});
    fireEvent.change(within(modal).getByLabelText(/شماره پیگیری/),{target:{value:'BANK-1'}});
    fireEvent.click(within(modal).getByRole('button',{name:'ثبت پرداخت'}));
    await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/api/accounting/organization-disbursements',expect.objectContaining({invoiceId:'i1',amount:30000,recipient:'سازمان نمونه',reference:'BANK-1',operationKey:expect.stringMatching(/^[a-f0-9]{48}$/)})));
  });
});
