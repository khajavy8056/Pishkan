import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ToastProvider } from '../src/components/ui';
import { OfficeWidget, TechnicalSettings } from '../src/pages/shared/Office';
import { AutomationInbox } from '../src/pages/shared/Automation';
import { LegacyOfficeRedirect } from '../src/pages/shared/LegacyOfficeRedirect';
import { api } from '../src/lib/api';

const permissions = vi.hoisted(() => ({ canViewRequests: true }));
vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: { id:'manager-1', kind:'admin', roleCode:'super_admin' }, can: (permission:string) => permission !== 'requests.view' || permissions.canViewRequests }) }));
vi.mock('../src/components/shell', () => ({ AppShell: ({children}:any) => <main>{children}</main>, PageHeader: ({title,description}:any) => <header><h1>{title}</h1><p>{description}</p></header> }));
const notices=[{id:'a1',title:'خبر فنی',body:'شرح فنی',source:'technical',authorName:'فنی',createdAt:'2026-01-01T00:00:00Z'}, {id:'a2',title:'خبر مدیریت',body:'شرح مدیریت',source:'management',authorName:'مدیر',createdAt:'2026-01-01T00:00:00Z'}];
const tickets=[{id:'ticket-1',subject:'هزینه دفتر',status:'open',assignedTo:'manager-1',assigneeName:'مدیر',createdBy:'employee-1'}];
const setup=()=>{
  vi.mocked(api.get).mockImplementation(async (path:string)=>{
    if(path==='/api/automation/inbox') return {data:[]} as never;
    if(path==='/api/office/announcements') return {data:notices} as never;
    if(path==='/api/office/tickets') return {data:tickets,meta:{total:1,pendingMine:1}} as never;
    if(path==='/api/office/destinations') return {data:[{id:'account-1',name:'حسابدار',roleName:'حسابداری'}]} as never;
    if(path==='/api/office/tickets/ticket-1') return {data:{...tickets[0],events:[{id:'e1',kind:'message',body:'کاغذ',actorName:'کارمند',createdAt:'2026-01-01T00:00:00Z'}]}} as never;
    throw new Error('unexpected request');
  });
  vi.mocked(api.post).mockResolvedValue({data:{id:'new'}} as never);
};
const renderPage=(component:React.ReactNode)=>render(<MemoryRouter><ToastProvider>{component}</ToastProvider></MemoryRouter>);
afterEach(()=>{cleanup();vi.resetAllMocks();permissions.canViewRequests=true});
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
      if(path==='/api/automation/inbox') return {data:[]} as never;
      if(path==='/api/office/announcements') return {data:[]} as never;
      if(path==='/api/office/destinations') return {data:[]} as never;
      if(path==='/api/office/tickets/ticket-1') return {data:{...tickets[0],events:[{id:'e1',kind:'message',body:'جزئیات اعلان',actorName:'کارمند',createdAt:'2026-01-01T00:00:00Z'}]}} as never;
      throw new Error('unexpected request');
    });
    render(<MemoryRouter initialEntries={['/admin/office?ticket=ticket-1']}><ToastProvider><Routes><Route path="/admin/office" element={<LegacyOfficeRedirect variant="admin" />} /><Route path="/admin/automation" element={<AutomationInbox variant="admin" />} /></Routes></ToastProvider></MemoryRouter>);
    expect(await screen.findByText('جزئیات اعلان')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button',{name:'صفحه بعد'}));
    await waitFor(()=>expect(api.get).toHaveBeenCalledWith('/api/office/tickets',{page:2}));
    expect(screen.getByRole('button',{name:'صفحه بعد'}).hasAttribute('disabled')).toBe(true);
  });
  it('keeps case referrals and internal tickets under one workspace with separate tabs',async()=>{
    setup();
    render(<MemoryRouter initialEntries={['/admin/automation']}><ToastProvider><AutomationInbox variant="admin"/></ToastProvider></MemoryRouter>);
    expect(await screen.findByText('ارجاعی در این بخش وجود ندارد')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab',{name:'تیکت و اطلاعیه داخلی'}));
    expect(await screen.findByRole('button',{name:/هزینه دفتر/})).toBeTruthy();
    fireEvent.click(screen.getByRole('tab',{name:'ارجاعات پرونده'}));
    expect(await screen.findByText('ارجاعی در این بخش وجود ندارد')).toBeTruthy();
    expect(screen.queryByRole('button',{name:/هزینه دفتر/})).toBeNull();
  });
  it('does not show an older ticket response after a faster selection',async()=>{
    let resolveOld!: (value:any)=>void;
    const old=new Promise(resolve=>{resolveOld=resolve});
    setup();
    vi.mocked(api.get).mockImplementation(async (path:string)=>{
      if(path==='/api/automation/inbox' || path==='/api/office/announcements' || path==='/api/office/destinations') return {data:[]} as never;
      if(path==='/api/office/tickets') return {data:[tickets[0],{...tickets[0],id:'ticket-2',subject:'تیکت دوم'}],meta:{total:2}} as never;
      if(path==='/api/office/tickets/ticket-1') return old as never;
      if(path==='/api/office/tickets/ticket-2') return {data:{...tickets[0],id:'ticket-2',subject:'تیکت دوم',events:[{id:'e2',kind:'message',body:'متن دوم',actorName:'مدیر',createdAt:'2026-01-01T00:00:00Z'}]}} as never;
      throw new Error('unexpected request');
    });
    render(<MemoryRouter initialEntries={['/admin/automation?tab=tickets']}><ToastProvider><AutomationInbox variant="admin"/></ToastProvider></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button',{name:/هزینه دفتر/}));
    fireEvent.click(screen.getByRole('button',{name:/تیکت دوم/}));
    expect(await screen.findByText('متن دوم')).toBeTruthy();
    await act(async()=>resolveOld({data:{...tickets[0],events:[{id:'old',kind:'message',body:'متن قدیمی',actorName:'مدیر',createdAt:'2026-01-01T00:00:00Z'}]}}));
    expect(screen.queryByText('متن قدیمی')).toBeNull();
    expect(screen.getByText('متن دوم')).toBeTruthy();
  });
  it('keeps the internal inbox available without permission to view requests',async()=>{
    permissions.canViewRequests=false;
    setup();
    render(<MemoryRouter initialEntries={['/staff/automation']}><ToastProvider><AutomationInbox /></ToastProvider></MemoryRouter>);
    expect(await screen.findByRole('button',{name:/هزینه دفتر/})).toBeTruthy();
    expect(screen.queryByRole('tab',{name:'ارجاعات پرونده'})).toBeNull();
    expect(vi.mocked(api.get).mock.calls.some(([path])=>path==='/api/automation/inbox')).toBe(false);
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
    setup();render(<MemoryRouter initialEntries={['/admin/automation?tab=tickets']}><ToastProvider><AutomationInbox variant="admin"/></ToastProvider></MemoryRouter>);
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
