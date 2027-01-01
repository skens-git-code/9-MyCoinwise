// Run from frontend/ against a local Vite server. All API traffic is intercepted.
import { chromium } from 'playwright';
const browser=await chromium.launch({headless:true,...(process.env.SHOWCASE_CHROME_PATH ? { executablePath: process.env.SHOWCASE_CHROME_PATH } : {})});
const pages=[['dashboard','/'],['transactions','/transactions'],['analytics','/analytics'],['calendar','/calendar'],['budgets','/budgets'],['goals','/goals'],['wealth','/wealth'],['cashflow','/cashflow']];
for (const theme of ['light','amoled']) for (const [device,width,height] of [['desktop',1440,900],['mobile',390,844]]) {
 const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,reducedMotion:'reduce'});
 await context.route('**/*',async route=>{const u=new URL(route.request().url()); if(u.pathname.startsWith('/api/')) {const now=Date.now(); const demoTransactions=[{_id:'demo-1',id:'demo-1',type:'income',category:'Salary',note:'Monthly income',amount:120000,date:new Date(now-86400000*3).toISOString()},{_id:'demo-2',id:'demo-2',type:'expense',category:'Housing',note:'Home',amount:24000,date:new Date(now-86400000*2).toISOString()},{_id:'demo-3',id:'demo-3',type:'expense',category:'Food',note:'Groceries',amount:4200,date:new Date(now-86400000).toISOString()}]; const data=u.pathname.includes('/auth/me')?{_id:'showcase-demo',username:'Demo User',email:'demo@example.test',currency:'INR',theme}:u.pathname.startsWith('/api/transactions/')?demoTransactions:u.pathname.startsWith('/api/goals/')?[{_id:'demo-goal',id:'demo-goal',name:'Future plans',category:'vacation',target:150000,saved:65000}]:[]; return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});} if(u.hostname!=='127.0.0.1'&&u.hostname!=='localhost') return route.abort(); return route.continue();});
 await context.addInitScript(({theme})=>{localStorage.setItem('cookie_consent','rejected');localStorage.setItem('mcw-token','isolated-showcase-demo');localStorage.setItem('mcw-user',JSON.stringify({_id:'showcase-demo',username:'Demo User',email:'demo@example.test',currency:'INR'}));localStorage.setItem('mcw-theme',theme);localStorage.setItem('mcw-onboarding-completed','true');},{theme});
 const page=await context.newPage();
 for(const [name,path] of pages) {
  await page.goto(`http://127.0.0.1:5173${path}`,{waitUntil:'domcontentloaded'}); await page.waitForTimeout(1500);
  const reject=page.getByRole('button',{name:'Reject',exact:true}); if(await reject.isVisible().catch(()=>false)) await reject.click();
  await page.waitForTimeout(400); await page.screenshot({path:`public/landing-showcase/${name}-${theme}-${device}.png`,animations:'disabled'});
  console.log(theme,device,name,page.url());
 }
 await context.close();
}
await browser.close();
