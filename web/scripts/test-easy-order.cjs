// Offline browser fixture. The example site never contacts SHM or a payment provider.
const {chromium}=require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const {join}=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try {
  const origin='https://example.invalid';
  const page=await browser.newPage({viewport:{width:380,height:800},serviceWorkers:'block',locale:'ru-RU'});
  page.setDefaultTimeout(5000);
  let easy=true,flex=false,price=50,status='not_paid';
  const orders=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const payments=[];
  await page.context().route('**/*',route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(p==='/fakepay'){
      payments.push(u.searchParams.get('amount'));
      return route.fulfill({contentType:'text/html',body:'Fixture payment'});
    }
    const ok=data=>route.fulfill({json:{ok:true,...data}});
    if(p==='/api/me')return ok({profile:{id:5,login:'fixture'},balance:{amount:0,currency:'RUB'}});
    if(p==='/api/connectors')return ok({easyEnabled:easy,flexEasy:flex});
    if(p==='/api/services/categories')return ok({items:['Easy','Flex'].map((title,i)=>({
      category_key:title,title,connect_kind:'flex',service_ids:[i?51:59],billing_category_keys:[],hidden:false,button_label:'Выбрать'
    }))});
    if(p==='/api/services/order'){
      if(req.method()==='PUT'){
        const serviceId=req.postDataJSON().service_id;
        orders.push(serviceId);
        return ok({item:{serviceId,userServiceId:999,status}});
      }
      return ok({items:[59,51,58,50,52].map(serviceId=>({serviceId,category:'remnawave',title:'Plan '+serviceId,
        price:serviceId===59?price:200,currency:'RUB',periodRaw:'1',periodHuman:'1 мес'}))});
    }
    if(p==='/api/services')return ok({items:orders.length ? [{userServiceId:999,serviceId:59,status}] : []});
    if(p==='/api/payments/paysystems')return ok({items:[{name:'FixtureBank',shm_url:origin+'/fakepay?amount={amount}'}]});
    if(p.startsWith('/api/'))return ok({items:[]});
    if(p==='/services/order')return route.fulfill({path:join(__dirname,'../dist/index.html')});
    if(/^\/assets\/[a-zA-Z0-9_.-]+$/.test(p))return route.fulfill({path:join(__dirname,'../dist',p)});
    return route.abort();
  });
  const btn=name=>page.getByRole('button',{name});
  const open=()=>page.goto(origin+'/services/order?source=easy');
  try {
    await open();
    await btn(/Заказать и оплатить.*50/).waitFor();
    assert.equal(await btn(/Выбрать/).count(),0);
    assert.deepEqual(orders,[]);
    price=60;
    await btn(/Заказать и оплатить/).click();
    await btn(/Заказать и оплатить.*60/).waitFor();
    assert.deepEqual(orders,[]);
    await btn(/Заказать и оплатить.*60/).click();
    await page.getByText(/FixtureBank/).first().waitFor();
    assert.deepEqual(orders,[59]);
    await open();
    await page.getByText(/FixtureBank/).first().waitFor();
    assert.deepEqual(orders,[59]);
    const paymentPage=page.context().waitForEvent('page',{timeout:5000});
    await page.getByText(/FixtureBank/).first().click();
    const bank=await paymentPage;
    await bank.waitForLoadState();
    assert.deepEqual(payments,['60']);
    await bank.close();
    await page.bringToFront();
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    assert.equal(await page.getByText(/Подписка активна/).count(),0);
    assert.equal(await page.getByText(/Откройте ссылку вручную/).count(),0);
    status='pending';
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.getByText(/Проверяем статус заказа/).waitFor();
    assert.equal(await page.getByText(/FixtureBank/).count(),0);
    status='active';
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.getByText(/Подписка активна/).waitFor({timeout:8000});
    assert.equal(await page.getByText(/FixtureBank/).count(),0);
    easy=false;flex=true;
    await open();
    await btn(/Заказать и оплатить.*200/).waitFor();
    await page.getByText('Plan 51',{exact:true}).waitFor();
    easy=true;
    await open();
    await btn(/Plan 51/).waitFor();
    await btn(/Plan 59/).waitFor();
    await btn(/Plan 51/).click();
    await btn(/Заказать и оплатить.*200/).waitFor();
    assert.equal(await btn(/Plan 59/).count(),0);
    assert.deepEqual(orders,[59]);
    assert.deepEqual(errors,[]);
    console.log('Easy checkout, changed price, billing confirmation and Flex switch passed');
  }catch(e){console.error(errors, (await page.locator('body').innerText()).slice(0,650));throw e;}
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
