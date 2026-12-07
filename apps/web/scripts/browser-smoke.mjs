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
const screenshot=async(name)=>{if(process.env.SMOKE_SKIP_SCREENSHOTS==='1')return;await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(out,`${name}.png`),fullPage:false,animations:'disabled'})};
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
  console.log(`Responsive: ${label} ${route}`);
  for(const theme of ['light','dark']){
   await page.evaluate(mode=>localStorage.setItem('pishkan.theme',mode),theme);
   await page.goto(`${base}${route}`);
   await page.locator('.app-shell').waitFor({timeout:20000});
   await page.waitForFunction(mode=>document.documentElement.dataset.theme===mode,theme);
   await assertPanelResponsive(`${label} ${route} ${theme}`,[320,390,768,1024,1279,1280,1366]);
  }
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
 await page.goto(base);await page.getByText('ثبت درخواست خدمت').first().waitFor();await page.locator('section[aria-label="دسته‌بندی خدمات"]').waitFor();await screenshot('01-home-desktop');
 await login(credentials.username,credentials.password,{simulateRefreshFailure:true});
 await page.goto(`${base}/panel`);await page.waitForURL('**/admin');
 await page.locator('.app-content h1').first().waitFor();await screenshot('02-admin-desktop');await assertPanelResponsive('admin dashboard');if(process.env.SMOKE_SKIP_ADMIN_ROUTES!=='1')await assertPanelRoutesResponsive('admin page', ['/admin/requests','/admin/requests?tab=available','/admin/services','/admin/blog','/admin/customers','/admin/staff','/admin/shifts','/admin/messages','/admin/support','/admin/discounts','/admin/referrals','/admin/payroll','/admin/finance','/admin/reports','/admin/wallet','/admin/monitoring','/admin/guard','/admin/android-app','/admin/update','/admin/settings','/admin/system','/admin/audit','/admin/automation']);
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
 await page.locator('.app-content h1').first().waitFor();
 // Exercise a real acceptance notice rather than only comparing palette tokens.
 const cases=await api('GET','/api/requests?pageSize=50');
 assert(cases.length,'fixture needs at least one request');
 for(const theme of ['light','dark']){
  await page.evaluate(mode=>localStorage.setItem('pishkan.theme',mode),theme);
  await page.setViewportSize({width:320,height:844});
  await page.goto(`${base}/admin/requests/${cases[0].id}`);
  const notice=page.locator('[role="status"]').filter({hasText:/این پرونده|برای شروع عملیات/});
  await notice.waitFor({timeout:20000});
  const result=await notice.evaluate(element=>{
   const text=element.querySelector('p');const color=getComputedStyle(text).color;const background=getComputedStyle(element).backgroundColor;
   const lum=value=>{const rgb=value.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2]};
   const a=lum(color),b=lum(background);return {ratio:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05),width:document.documentElement.scrollWidth};
  });
  assert(result.ratio>=4.5,`acceptance warning ${theme} contrast ${result.ratio}`);
  assert(result.width<=320,`acceptance detail ${theme} overflow ${result.width}`);
 }
 await page.setViewportSize({width:1440,height:1024});
 await api('POST','/api/catalog/services',{title:`خدمت مدیر ${stamp}`,baseFee:250000,form:[]});
 await api('POST','/api/staff',{fullName:'کارمند ایجادشده توسط مدیر',mobile:`09${crypto.randomInt(100000000,999999999)}`,username:`manager_created_${stamp}`,password,roleCode:'operator'});
 await page.goto(`${base}/admin/settings`);await page.getByRole('heading',{name:'دسترسی به این بخش مجاز نیست',exact:true}).waitFor();await screenshot('03-manager-role-restrictions');
 await context.clearCookies();await login(identities.accountant,password);
 assert(page.url().endsWith('/staff/accounting'));await page.goto(`${base}/panel`);await page.waitForURL('**/staff/accounting');await page.getByRole('heading',{name:'حسابداری',exact:true}).waitFor();await screenshot('04-accountant-desktop');await assertPanelResponsive('accountant panel');
 await page.goto(`${base}/staff/payroll`);await page.getByRole('heading',{name:'حقوق و تسویه کارکنان',exact:true}).waitFor();
 await page.goto(`${base}/admin/settings`);await page.waitForURL('**/staff/accounting');
 await context.clearCookies();await login(identities.operator,password);
 assert(page.url().endsWith('/staff'));await page.goto(`${base}/panel`);await page.waitForURL('**/staff');await page.locator('.app-content h1').first().waitFor();await screenshot('05-worker-desktop');await assertPanelResponsive('staff dashboard');if(process.env.SMOKE_SKIP_STAFF_ROUTES!=='1')await assertPanelRoutesResponsive('staff page', ['/staff/requests','/staff/requests?tab=available','/staff/documents','/staff/customers','/staff/messages','/staff/support','/staff/shifts','/staff/account','/staff/finance','/staff/performance']);
 await page.goto(`${base}/staff/accounting`);await page.getByRole('heading',{name:'دسترسی به این بخش مجاز نیست',exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});await page.goto(`${base}/staff`);await page.locator('.app-content h1').first().waitFor();await screenshot('06-worker-mobile');
 assert(await page.locator('nav.mobile-dock').isVisible(),'mobile navigation visible');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'no horizontal page overflow');
 await page.setViewportSize({width:1440,height:1024});
 const customerMobile=`09${crypto.randomInt(100000000,999999999)}`;
 const customerPassword=`Cust#${crypto.randomBytes(10).toString('hex')}`;
 await context.clearCookies();
 const registered=await context.request.fetch(`${base}/api/auth/register`,{method:'POST',data:{mobile:customerMobile,password:customerPassword,fullName:'مشتری آزمون مرورگر',nationalId:'0013546295'}});assert(registered.ok(),`customer register: ${registered.status()}`);
 const cities=await api('GET','/api/public/cities');assert(cities.length,'fixture needs at least one active city');
 await api('PATCH','/api/auth/profile',{firstName:'مشتری',lastName:'آزمون مرورگر',nationalId:'0013546295',cityId:cities[0].id});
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
 await page.waitForURL('**/app');await page.getByRole('heading',{name:/سلام .* عزیز!/}).waitFor();await screenshot('09-customer-dashboard-desktop');await assertPanelResponsive('customer dashboard');if(process.env.SMOKE_SKIP_CUSTOMER_ROUTES!=='1')await assertPanelRoutesResponsive('customer page', ['/app/services','/app/requests','/app/invoices','/app/wallet','/app/offers','/app/documents','/app/messages','/app/support','/app/profile','/app/referrals']);
 // A customer session at the staff door is told, not silently let through.
 await page.goto(`${base}/login-admin`);await page.getByText(/با حساب/).first().waitFor();
 await page.setViewportSize({width:390,height:844});await page.goto(`${base}/app`);await page.getByRole('heading',{name:/سلام .* عزیز!/}).waitFor();await screenshot('10-customer-dashboard-mobile');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'customer dashboard does not overflow on mobile');
 await context.clearCookies();
 for(const route of ['/','/services','/blog','/legal','/login','/register','/reset-password']){
  for(const theme of ['light','dark']){
   await page.evaluate(mode=>localStorage.setItem('pishkan.theme',mode),theme);
   await page.goto(`${base}${route}`);
   await page.waitForFunction(mode=>document.documentElement.dataset.theme===mode,theme);
   for(const width of [320,390,768]){
    await page.setViewportSize({width,height:844});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`public ${route} ${theme} overflow at ${width}`);
    if(route==='/services'&&width===320){
     const select=page.getByLabel('دستهٔ خدمات');
     const value=await select.locator('option').nth(1).getAttribute('value');
     assert(value,'fixture needs a service category');await select.selectOption(value);
     assert.equal(new URL(page.url()).searchParams.get('category'),value,'mobile category filter updates the selected category');
     await select.selectOption('');
    }
   }
  }
 }
 await page.goto(`${base}/status`);await page.getByText('صفحه مورد نظر یافت نشد').waitFor();
 await page.goto(base);await screenshot('07-home-mobile');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'home does not overflow');
 assert.deepEqual(errors,[],'no browser JavaScript errors');
 console.log('PASS: exercised browser routes, role access, acceptance warning contrast and responsive layout; no JavaScript errors.');
 for(const role of ['ADMIN','STAFF','CUSTOMER'])if(process.env[`SMOKE_SKIP_${role}_ROUTES`]==='1')console.log(`Skipped ${role.toLowerCase()} route sweep in this run.`);
 if(process.env.SMOKE_SKIP_SCREENSHOTS!=='1')console.log('Screenshots: .data/ui-smoke/ (local only).');if(unauthorized.length)console.log('Unauthenticated background probes after logout/role change:',[...new Set(unauthorized.map(u=>new URL(u).pathname))]);
}catch(error){try{await screenshot('failure')}catch(screenshotError){console.error('Failure screenshot:',screenshotError.message)}console.error('Browser errors:',errors);console.error('Page:',await page.locator('body').innerText());throw error}finally{await browser.close()}
