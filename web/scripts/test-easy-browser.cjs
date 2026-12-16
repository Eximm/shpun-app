// Local build only. All requests are intercepted. No account or real network needed.
const {chromium}=require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try {
  const origin='https://example.invalid';
  const page=await browser.newPage({viewport:{width:380,height:800},serviceWorkers:'block',locale:'ru-RU'});
  page.setDefaultTimeout(6500);
  const navigations=[];
  let authenticated=false;
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(req.isNavigationRequest())navigations.push(p);
    if(p==='/api/v1/easy/authorize')return route.fulfill({contentType:'text/html',body:'Consent'});
    if(p==='/api/auth/password' && req.method()==='POST')authenticated=true;
    if(p.startsWith('/api/'))return route.fulfill({json:p==='/api/me'?{ok:authenticated,user:{id:5},balance:0}:{ok:true}});
    if(p==='/login/easy')return route.fulfill({contentType:'text/html',body:readFileSync(join(__dirname,'../dist/index.html'))});
    if(/^\/assets\/[a-zA-Z0-9_.-]+$/.test(p))return route.fulfill({path:join(__dirname,'../dist',p)});
    return route.abort();
  });
  await page.goto(origin+'/login/easy');
  await page.locator('[role=alert]').filter({hasText:/Shpun Easy|Return to Easy/}).waitFor();
  await page.evaluate(()=>sessionStorage.setItem('shpun.easy.login.v1',JSON.stringify({
    started:Date.now(),state:'A'.repeat(43),challenge:'B'.repeat(43),pilot:true})));
  await page.reload();
  assert.equal(await page.locator('.loginHero__story,.loginPanel__tiles').count(),0);
  const form=page.locator('form:visible').last();
  await form.locator('input[autocomplete=username]').fill('fixture');
  await form.locator('input[type=password]').fill('test-only');
  await form.locator('input[type=password]').press('Enter');
  await page.waitForURL(origin+'/api/v1/easy/authorize?**');
  assert.equal(authenticated,true);
  assert.deepEqual(navigations,['/login/easy','/login/easy','/api/v1/easy/authorize']);
  assert.equal(new URL(page.url()).searchParams.get('state'),'A'.repeat(43));
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('shpun.easy.login.v1')),null);
  console.log('Easy login smoke passed');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
