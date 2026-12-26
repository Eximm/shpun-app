const assert = require('node:assert/strict'), path = require('node:path');
const {pathToFileURL}=require('node:url');
const playwright=require(process.env.PLAYWRIGHT_PACKAGE||'playwright');
(async()=>{
 process.env.VITE_TG_BOT_USERNAME='fixture_bot';
 const {createServer}=await import(pathToFileURL(require.resolve('vite')).href);
 const server=await createServer({root:path.resolve(__dirname,'..'),server:{host:'127.0.0.1',port:5196,strictPort:true}});
 await server.listen(); const browser=await playwright.chromium.launch({channel:'msedge',headless:true});
 try{
  for(const width of [320,393,1024]){
   const context=await browser.newContext({viewport:{width,height:852},serviceWorkers:'block'});
   const page=await context.newPage();let complete=0;const errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/api/**',async route=>{
    const p=new URL(route.request().url()).pathname;if(!p.startsWith('/api/'))return route.continue();
    let json={ok:true},status=200;
    if(p==='/api/me'){status=401;json={ok:false};}
    if(p==='/api/appearance')json={ok:true,settings:{theme:'classic',effectsEnabled:false}};
    if(p.endsWith('/telegram_oidc/config'))json={ok:true,enabled:true,clientId:'123'};
    if(p.endsWith('/telegram_oidc/begin')){assert.equal(route.request().postDataJSON().mode,'login');json={id:'request',secret:'private-browser-secret',nonce:'server-nonce',clientId:'123',expiresAt:Date.now()+300000};}
    if(p.endsWith('/telegram_oidc/complete')){complete++;assert.equal(route.request().postDataJSON().id_token,'selected-account-token');assert.equal(route.request().postDataJSON().secret,'private-browser-secret');json={ok:true,user_id:456,next:'home'};}
    return route.fulfill({status,json});
   });
   await page.route('https://oauth.telegram.org/js/telegram-login.js*',r=>r.fulfill({contentType:'application/javascript',body:`window.Telegram=window.Telegram||{};window.Telegram.Login={auth(options,callback){window.testLoginOptions=options;callback({id_token:'selected-account-token'});}};`}));
   await page.goto('http://127.0.0.1:5196/login');
   await page.locator('.loginPanel__primaryAction').click();
   const button=page.locator('.telegram-login-modern button');await button.waitFor();await page.waitForFunction(()=>!document.querySelector('.telegram-login-modern button').disabled);
   assert.equal(await page.locator('#tg-widget-container').count(),0,'legacy iframe is replaced');
   const box=await button.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
   if(width===393&&process.env.OIDC_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.OIDC_SCREENSHOT_DIR,'telegram-login-modern.png')});
   await button.click();await page.waitForTimeout(400);
   assert.equal(complete,1);assert.deepEqual(await page.evaluate(()=>window.testLoginOptions),{client_id:123,nonce:'server-nonce',scope:['profile','write']});
   assert.deepEqual(errors,[]);await context.close();
  }
  console.log('PASS native Telegram Login: one button, responsive layouts, nonce, signed token submission and no legacy iframe');
 }finally{await browser.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
