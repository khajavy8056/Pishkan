import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../src/components/ui';
import { OfficePage, OfficeWidget, TechnicalSettings } from '../src/pages/shared/Office';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: { id:'manager-1', kind:'admin', roleCode:'super_admin' } }) }));
vi.mock('../src/components/shell', () => ({ AppShell: ({children}:any) => <main>{children}</main>, PageHeader: ({title,description}:any) => <header><h1>{title}</h1><p>{description}</p></header> }));
const notices=[{id:'a1',title:'خبر فنی',body:'شرح فنی',source:'technical',authorName:'فنی',createdAt:'2026-01-01T00:00:00Z'}, {id:'a2',title:'خبر مدیریت',body:'شرح مدیریت',source:'management',authorName:'مدیر',createdAt:'2026-01-01T00:00:00Z'}];
const tickets=[{id:'ticket-1',subject:'هزینه دفتر',status:'open',assignedTo:'manager-1',assigneeName:'مدیر',createdBy:'employee-1'}];
const setup=()=>{
  vi.mocked(api.get).mockImplementation(async (path:string)=>{
    if(path==='/api/office/announcements') return {data:notices} as never;
    if(path==='/api/office/tickets') return {data:tickets,meta:{total:1,pendingMine:1}} as never;
    if(path==='/api/office/destinations') return {data:[{id:'account-1',name:'حسابدار',roleName:'حسابداری'}]} as never;
    if(path==='/api/office/tickets/ticket-1') return {data:{...tickets[0],events:[{id:'e1',kind:'message',body:'کاغذ',actorName:'کارمند',createdAt:'2026-01-01T00:00:00Z'}]}} as never;
    throw new Error('unexpected request');
  });
  vi.mocked(api.post).mockResolvedValue({data:{id:'new'}} as never);
};
const renderPage=(component:React.ReactNode)=>render(<MemoryRouter><ToastProvider>{component}</ToastProvider></MemoryRouter>);
afterEach(()=>{cleanup();vi.resetAllMocks()});
describe('office UI',()=>{
  it('shows the origin of notices and the current inbox count',async()=>{
    setup();renderPage(<OfficeWidget variant="admin"/>);
    expect(await screen.findByText(/تک فنی: خبر فنی/)).toBeTruthy();
    expect(screen.getByText(/تک مدیریت: خبر مدیریت/)).toBeTruthy();
    expect(screen.getByText(/1 تیکت باز/)).toBeTruthy();
  });
  it('loads the next inbox page and opens a ticket from a notification link',async()=>{
    setup();
    vi.mocked(api.get).mockImplementation(async (path:string, query?:Record<string,unknown>)=>{
      if(path==='/api/office/tickets') return {data:query?.page===2 ? [] : tickets,meta:{total:26}} as never;
      if(path==='/api/office/announcements') return {data:[]} as never;
      if(path==='/api/office/destinations') return {data:[]} as never;
      if(path==='/api/office/tickets/ticket-1') return {data:{...tickets[0],events:[{id:'e1',kind:'message',body:'جزئیات اعلان',actorName:'کارمند',createdAt:'2026-01-01T00:00:00Z'}]}} as never;
      throw new Error('unexpected request');
    });
    render(<MemoryRouter initialEntries={['/admin/office?ticket=ticket-1']}><ToastProvider><OfficePage variant="admin"/></ToastProvider></MemoryRouter>);
    expect(await screen.findByText('جزئیات اعلان')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button',{name:'صفحه بعد'}));
    await waitFor(()=>expect(api.get).toHaveBeenCalledWith('/api/office/tickets',{page:2}));
    expect(screen.getByRole('button',{name:'صفحه بعد'}).hasAttribute('disabled')).toBe(true);
  });
  it('submits only changed technical settings',async()=>{
    vi.mocked(api.get).mockImplementation(async (path:string)=>{
      if(path==='/api/settings/technical') return {data:{settings:[{key:'setting.a',label:'عدد اول',type:'number',value:5},{key:'setting.b',label:'عدد دوم',type:'number',value:8}]}} as never;
      if(path==='/api/settings/technical/diagnostics') return {data:{version:'1',database:{ok:true,ms:1},memory:{rssMb:10},api:{serverErrors:0},logs:[]}} as never;
      throw new Error('unexpected request');
    });
    vi.mocked(api.put).mockResolvedValue({data:{updated:1}} as never);
    renderPage(<TechnicalSettings/>);
    const fields=await screen.findAllByRole('spinbutton');
    fireEvent.change(fields[0],{target:{value:'6'}});
    fireEvent.click(screen.getByRole('button',{name:'ذخیره تنظیمات'}));
    await waitFor(()=>expect(api.put).toHaveBeenCalledWith('/api/settings/technical',{values:{'setting.a':6}}));
  });
  it('displays the private thread and records management approval without creating payment',async()=>{
    setup();renderPage(<OfficePage variant="admin"/>);
    fireEvent.click(await screen.findByRole('button',{name:/هزینه دفتر/}));
    expect(await screen.findByText('کاغذ')).toBeTruthy();
    expect(screen.getByText(/تأیید تیکت پرداخت نیست/)).toBeTruthy();
    const textarea=screen.getAllByRole('textbox').at(-1)!;
    fireEvent.change(textarea,{target:{value:'با خرید موافقت شد'}});
    fireEvent.click(screen.getByRole('button',{name:'ثبت تأیید'}));
    await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/api/office/tickets/ticket-1/actions',{kind:'approved',body:'با خرید موافقت شد'}));
    expect(vi.mocked(api.post).mock.calls.every(([path])=>String(path).startsWith('/api/office/'))).toBe(true);
  });
});
