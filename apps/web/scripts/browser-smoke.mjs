/** Opt-in real Chromium smoke test against a disposable local API + built web app.
 * Run from repository root: SMOKE_AUTH_FILE=.data/ui-preview-auth.json npm run test:browser --workspace apps/web
 * Screenshots are local-only under .data/ui-smoke. Never run fixture creation against production.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import chromium from '@sparticuz/chromium';
import {chromium as playwright} from 'playwright-core';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const base=process.env.SMOKE_BASE_URL??'http://127.0.0.1:3002';
assert(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Use a disposable local server, never production');
assert(process.env.SMOKE_AUTH_FILE,'Set SMOKE_AUTH_FILE to a local ignored JSON file containing username/password');
const credentials=JSON.parse(await fs.readFile(path.resolve(root,process.env.SMOKE_AUTH_FILE),'utf8'));
const out=path.join(root,'.data/ui-smoke');await fs.mkdir(out,{recursive:true});
const browser=await playwright.launch({executablePath:process.env.CHROMIUM_PATH??await chromium.executablePath(),args:chromium.args,headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1024}});
const page=await context.newPage();const errors=[];const unauthorized=[];page.on('response',r=>{if(r.status()===401)unauthorized.push(r.url())});
page.on('pageerror',error=>errors.push(error.message));page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text())});
const screenshot=async(name)=>{await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(out,`${name}.png`),fullPage:true})};
async function assertPanelResponsive(label,widths=[320,360,390,430,768,1024,1279,1280,1366,1920]){
 for(const width of widths){
  await page.setViewportSize({width,height:900});
  const layout=await page.evaluate(()=>{
   const sidebar=document.querySelector('.app-sidebar');
   const header=document.querySelector('.app-shell header');
   const dock=document.querySelector('nav.mobile-dock');
   const sideRect=sidebar?.getBoundingClientRect();
   const headerRect=header?.getBoundingClientRect();
   const headerRow=header?.firstElementChild;
   const headerOverflow=[...(headerRow?.children??[])].filter(node=>{
    const rect=node.getBoundingClientRect();
    return getComputedStyle(node).display!=='none'&&rect.width>0&&(rect.left < -1||rect.right > innerWidth+1);
   }).map(node=>node.getAttribute('aria-label')||node.textContent?.trim().slice(0,40)||node.tagName);
   return {
    viewport:innerWidth,
    pageWidth:document.documentElement.scrollWidth,
    sidebarPosition:sidebar?getComputedStyle(sidebar).position:null,
    dockVisible:!!dock&&getComputedStyle(dock).display!=='none',
    headerSidebarOverlap:!!sideRect&&!!headerRect&&Math.min(sideRect.right,headerRect.right)-Math.max(sideRect.left,headerRect.left)>1,
    headerOverflow,
   };
  });
  assert(layout.pageWidth<=width,`${label} has horizontal page overflow at ${width}px (scrollWidth ${layout.pageWidth})`);
  assert.deepEqual(layout.headerOverflow,[],`${label} header children escape the viewport at ${width}px`);
  assert.equal(layout.dockVisible,width<1280,`${label} mobile dock breakpoint at ${width}px`);
  if(width>=1280){
   assert.equal(layout.sidebarPosition,'sticky',`${label} side rail should be in layout at ${width}px`);
   assert.equal(layout.headerSidebarOverlap,false,`${label} header overlaps the side rail at ${width}px`);
  }else assert.equal(layout.sidebarPosition,'fixed',`${label} side rail should become a drawer at ${width}px`);
 }
 await page.setViewportSize({width:1440,height:1024});
}
async function assertPanelRoutesResponsive(label,routes){
 for(const route of routes){
  await page.goto(`${base}${route}`);
  await page.locator('.app-shell').waitFor({timeout:20000});
  await assertPanelResponsive(`${label} ${route}`,[390,768,1024,1279,1280,1366]);
 }
}
async function login(username,password,{simulateRefreshFailure=false}={}){
 const initialAuthProbe=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/auth/me');
 await page.goto(`${base}/login-admin`);
 await initialAuthProbe;
 await page.getByLabel('نام کاربری یا موبایل').fill(username);
 await page.getByLabel('رمز عبور',{exact:false}).first().fill(password);
 if(simulateRefreshFailure){
  let failOnce=true;
  await page.route('**/api/auth/me',async route=>{
   if(failOnce){failOnce=false;await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'unauthorized',message:'simulated one-time auth refresh failure'}})});}
   else await route.continue();
  });
 }
 await page.getByRole('button',{name:'ورود',exact:true}).click();
 await page.waitForURL(/\/(admin|staff)(\/accounting)?$/);
 if(simulateRefreshFailure)await page.unroute('**/api/auth/me');
}
async function api(method,url,body){const r=await context.request.fetch(`${base}${url}`,{method,data:body});assert(r.ok(),`${method} ${url}: ${r.status()}`);return(await r.json()).data}
try{
 await page.goto(base);await page.getByText('ثبت درخواست خدمت').first().waitFor();await page.getByRole('heading',{name:'دسته‌بندی خدمات'}).waitFor();await page.getByText(/اندیمشک/).first().waitFor();await screenshot('01-home-desktop');
 await login(credentials.username,credentials.password,{simulateRefreshFailure:true});
 await page.goto(`${base}/panel`);await page.waitForURL('**/admin');
 await page.getByRole('heading',{name:'داشبورد مدیریت',exact:true}).waitFor();await screenshot('02-admin-desktop');await assertPanelResponsive('admin dashboard');await assertPanelRoutesResponsive('admin page', ['/admin/requests','/admin/requests?tab=available','/admin/services','/admin/blog','/admin/customers','/admin/staff','/admin/shifts','/admin/messages','/admin/support','/admin/discounts','/admin/referrals','/admin/payroll','/admin/finance','/admin/reports','/admin/wallet','/admin/monitoring','/admin/guard','/admin/android-app','/admin/update','/admin/settings','/admin/system','/admin/audit','/admin/automation']);
 const stamp=crypto.randomBytes(4).toString('hex');
 const password=`Smoke#${crypto.randomBytes(16).toString('hex')}`;
 const managerPassword=`Manager#${crypto.randomBytes(16).toString('hex')}`;
 const identities={};
 for(const role of ['operator','accountant','manager']){
  const username=`smoke_${role}_${stamp}`;
  await api('POST','/api/staff',{fullName:role==='operator'?'کارمند آزمون مرورگر':role==='accountant'?'حسابدار آزمون مرورگر':'سرپرست آزمون مرورگر',mobile:`09${crypto.randomInt(100000000,999999999)}`,username,password:role==='manager'?managerPassword:password,roleCode:role});identities[role]=username;
 }
 await context.clearCookies();await login(identities.manager,managerPassword);
 await page.goto(`${base}/panel`);await page.waitForURL('**/admin');
 await page.getByRole('heading',{name:'داشبورد مدیریت',exact:true}).waitFor();
 await api('POST','/api/catalog/services',{title:`خدمت مدیر ${stamp}`,baseFee:250000,form:[]});
 await api('POST','/api/staff',{fullName:'کارمند ایجادشده توسط مدیر',mobile:`09${crypto.randomInt(100000000,999999999)}`,username:`manager_created_${stamp}`,password,roleCode:'operator'});
 await page.goto(`${base}/admin/settings`);await page.getByRole('heading',{name:'دسترسی به این بخش مجاز نیست',exact:true}).waitFor();await screenshot('03-manager-role-restrictions');
 await context.clearCookies();await login(identities.accountant,password);
 assert(page.url().endsWith('/staff/accounting'));await page.goto(`${base}/panel`);await page.waitForURL('**/staff/accounting');await page.getByRole('heading',{name:'حسابداری',exact:true}).waitFor();await screenshot('04-accountant-desktop');await assertPanelResponsive('accountant panel');
 await page.goto(`${base}/staff/payroll`);await page.getByRole('heading',{name:'حقوق و سهم کارکنان',exact:true}).waitFor();
 await page.goto(`${base}/admin/settings`);await page.waitForURL('**/staff/accounting');
 await context.clearCookies();await login(identities.operator,password);
 assert(page.url().endsWith('/staff'));await page.goto(`${base}/panel`);await page.waitForURL('**/staff');await page.getByRole('heading',{name:/میز کار/}).waitFor();await screenshot('05-worker-desktop');await assertPanelResponsive('staff dashboard');await assertPanelRoutesResponsive('staff page', ['/staff/requests','/staff/requests?tab=available','/staff/documents','/staff/customers','/staff/messages','/staff/support','/staff/shifts','/staff/account','/staff/finance','/staff/performance','/staff/blog']);
 await page.goto(`${base}/staff/accounting`);await page.getByRole('heading',{name:'دسترسی به این بخش مجاز نیست',exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});await page.goto(`${base}/staff`);await page.getByRole('heading',{name:/میز کار/}).waitFor();await screenshot('06-worker-mobile');
 assert(await page.locator('nav.mobile-dock').isVisible(),'mobile navigation visible');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'no horizontal page overflow');
 await page.setViewportSize({width:1440,height:1024});
 const customerMobile=`09${crypto.randomInt(100000000,999999999)}`;
 const customerPassword=`Cust#${crypto.randomBytes(10).toString('hex')}`;
 await context.clearCookies();
 const registered=await context.request.fetch(`${base}/api/auth/register`,{method:'POST',data:{mobile:customerMobile,password:customerPassword,fullName:'مشتری آزمون مرورگر',nationalId:'0013546295'}});assert(registered.ok(),`customer register: ${registered.status()}`);
 await api('PATCH','/api/auth/profile',{firstName:'مشتری',lastName:'آزمون مرورگر',nationalId:'0013546295',cityId:'Ahvaz'});
 // The customer door must refuse the super-admin's perfectly valid credentials.
 await context.clearCookies();await page.goto(`${base}/login`);
 await page.getByLabel('نام کاربری، موبایل یا ایمیل').fill(credentials.username);
 await page.getByLabel('رمز عبور',{exact:false}).first().fill(credentials.password);
 await page.getByRole('button',{name:'ورود',exact:true}).click();
 await page.getByText(/صحیح نیست/).waitFor();assert(page.url().includes('/login'),'admin stayed out at the customer door');await screenshot('08-customer-door-refuses-admin');
 // …and the same door lets the real customer straight into the new dashboard.
 await page.getByLabel('نام کاربری، موبایل یا ایمیل').fill(customerMobile);
 await page.getByLabel('رمز عبور',{exact:false}).first().fill(customerPassword);
 await page.getByRole('button',{name:'ورود',exact:true}).click();
 await page.waitForURL('**/app');await page.getByRole('heading',{name:/سلام .* عزیز!/}).waitFor();await screenshot('09-customer-dashboard-desktop');await assertPanelResponsive('customer dashboard');await assertPanelRoutesResponsive('customer page', ['/app/services','/app/requests','/app/invoices','/app/wallet','/app/offers','/app/documents','/app/messages','/app/support','/app/profile','/app/referrals']);
 // A customer session at the staff door is told, not silently let through.
 await page.goto(`${base}/login-admin`);await page.getByText(/با حساب/).first().waitFor();
 await page.setViewportSize({width:390,height:844});await page.goto(`${base}/app`);await page.getByRole('heading',{name:/سلام .* عزیز!/}).waitFor();await screenshot('10-customer-dashboard-mobile');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'customer dashboard does not overflow on mobile');
 await context.clearCookies();await page.goto(base);await screenshot('07-home-mobile');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'home does not overflow');
 assert.deepEqual(errors,[],'no browser JavaScript errors');
 console.log('PASS: real Chromium desktop/mobile; separated customer/staff doors (admin refused at the customer door); staff login with one simulated /me refresh failure; admin/manager/accountant/operator panels; customer dashboard; manager creation permissions; payroll; access denial; overflow; no JS errors.');
 console.log('Screenshots: .data/ui-smoke/ (local only).');if(unauthorized.length)console.log('Unauthenticated background probes after logout/role change:',[...new Set(unauthorized.map(u=>new URL(u).pathname))]);
}catch(error){await screenshot('failure');console.error('Browser errors:',errors);console.error('Page:',await page.locator('body').innerText());throw error}finally{await browser.close()}
