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
  let authenticated=false, verified=false, sent=0, registered=false;
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(req.isNavigationRequest())navigations.push(p);
    if(p==='/api/v1/easy/authorize')return route.fulfill({contentType:'text/html',body:'Consent'});
    if(p==='/api/auth/password' && req.method()==='POST'){
      if(req.postDataJSON().mode==='register' && req.postDataJSON().login==='existing@gmail.com')
        return route.fulfill({status:409,json:{ok:false,error:'login_taken'}});
      authenticated=true;
      registered=req.postDataJSON().mode==='register';
    }
    if(p==='/api/user/email/send-code')sent++;
    if(p==='/api/user/email/confirm'){
      verified=req.postDataJSON().code==='123456';
      if(!verified)return route.fulfill({status:400,json:{error:'invalid_code'}});
    }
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
  authenticated=false;
  await page.evaluate(()=>sessionStorage.setItem('shpun.easy.login.v1',JSON.stringify({
    started:Date.now()-20*60_000,state:'C'.repeat(43),challenge:'D'.repeat(43),pilot:true})));
  await page.goto(origin+'/login/easy?screen=register');
  await form.locator('input[autocomplete=username]').fill('fixture@gmail.com');
  const passwords=form.locator('input[autocomplete=new-password]');
  await passwords.last().waitFor();
  assert.equal(await form.locator('input:visible').count(),3);
  await passwords.first().fill('test-only');
  await passwords.last().fill('mismatch');
  assert.ok(await form.locator('button[type=submit]').isDisabled());
  assert.equal(registered,false);
  await passwords.last().fill('test-only');
  await passwords.last().press('Enter');
  await page.locator('input[autocomplete=one-time-code]').waitFor();
  assert.equal(sent,1);
  assert.ok(registered);
  const code=page.locator('input[autocomplete=one-time-code]');
  await code.fill('999999');
  await code.press('Enter');
  await page.locator('.pre:visible').first().waitFor();
  assert.equal(new URL(page.url()).pathname,'/login/easy');
  assert.equal(sent,1);
  await code.fill('123456');
  await code.press('Enter');
  await page.waitForURL(origin+'/api/v1/easy/authorize?**');
  assert.ok(verified);
  assert.equal(new URL(page.url()).searchParams.get('state'),'C'.repeat(43));
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('shpun.easy.login.v1')),null);
  console.log('Easy signup, mismatched passwords, rejected code and verified return passed');
  authenticated=false;
  await page.evaluate(()=>sessionStorage.setItem('shpun.easy.login.v1',JSON.stringify({
    started:Date.now(),state:'E'.repeat(43),challenge:'F'.repeat(43),pilot:true})));
  await page.goto(origin+'/login/easy?screen=register');
  const email=form.locator('input[autocomplete=username]');
  await email.fill('existing@gmail.com');
  await passwords.first().fill('test-only');
  await passwords.last().fill('test-only');
  await passwords.last().press('Enter');
  await page.getByText(/У вас уже есть аккаунт ShpunApp|You already have a ShpunApp account/).waitFor();
  assert.equal(await passwords.count(),0);
  await form.getByRole('button',{name:/Забыли пароль|Forgot password/}).waitFor();
  assert.equal(await email.inputValue(),'existing@gmail.com');
  const current=form.locator('input[autocomplete=current-password]');
  assert.equal(await current.inputValue(),'');
  await current.fill('fixture-login');
  await current.press('Enter');
  await page.waitForURL(origin+'/api/v1/easy/authorize?**');
  assert.equal(new URL(page.url()).searchParams.get('state'),'E'.repeat(43));
  assert.equal(sent,1);
  console.log('Existing ShpunApp account: login retained, passwords cleared, consent resumed');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
