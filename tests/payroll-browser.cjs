const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
let playwright;
try{playwright=require(process.env.ZUO_PLAYWRIGHT||'playwright');}
catch{playwright=require(path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const {chromium}=playwright;
const root=path.resolve(__dirname,'..');
const fixtures={
  cafes:[{id:'cafe',name:'Test',color:'green'}],
  employees:[{id:'target',cafeId:'cafe',name:'Test',rate:10320,holidayRate:0,empType:'기타'}],
  payslips:[{id:'slip',cafeId:'cafe',empId:'target',period:'2026-10',holiRateVal:50568,weekCntVal:4,confirmed:true}],
  workConfirm:[],workHours:[
    {id:'prev',cafeId:'cafe',empId:'target',period:'2026-09',day:28,workMin:600},
    {id:'first',cafeId:'cafe',empId:'target',period:'2026-10',day:1,workMin:300},
    {id:'short',cafeId:'cafe',empId:'target',period:'2026-10',day:5,workMin:899},
    {id:'full',cafeId:'cafe',empId:'target',period:'2026-10',day:12,workMin:900}
  ]
};

(async()=>{
  const version=JSON.parse(fs.readFileSync(path.join(root,'version.json'),'utf8')).version;
  let publishedVersion=version,manifestUnavailable=false;
  const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname==='/version.json'){
      res.writeHead(manifestUnavailable?503:200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({version:publishedVersion}));return;
    }
    const filename=path.resolve(root,pathname==='/'?'index.html':pathname.slice(1));
    if(!filename.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
    try{
      const body=fs.readFileSync(filename);
      const type=filename.endsWith('.js')?'text/javascript':filename.endsWith('.json')?'application/json':filename.endsWith('.png')?'image/png':'text/html';
      res.writeHead(200,{'Content-Type':type});res.end(body);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  const artifactDir=process.env.ZUO_QA_DIR||path.join(os.tmpdir(),'zuo-payroll-browser');
  fs.mkdirSync(artifactDir,{recursive:true});
  try{
    browser=await chromium.launch({headless:true,args:['--log-file='+path.join(artifactDir,'browser-debug.log')],...(process.env.ZUO_BROWSER_BIN?{executablePath:process.env.ZUO_BROWSER_BIN}:{channel:'msedge'})});
    const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
    await context.addInitScript(data=>{
      window.__fixtures=data;
      window.__testWrites=[];
      window.__allowTestWrites=false;
      let idSequence=0;
      const cafeListeners=new Set();
      const snapshot=(name,rows)=>{
        const docs=rows.map(row=>({id:row.id,data:()=>({...row}),ref:{id:row.id,collection:name}}));
        return {empty:!docs.length,docs,forEach:callback=>docs.forEach(callback)};
      };
      const db={collection(name){
        const filters=[];
        const q={where(key,op,value){filters.push([key,value]);return q;},limit(){return q;},orderBy(){return q;},
          async get(){return snapshot(name,(window.__fixtures[name]||[]).filter(row=>filters.every(([k,v])=>row[k]===v)));},
          onSnapshot(callback){
            const emit=async()=>callback(await q.get());
            if(name==='cafes')cafeListeners.add(emit);
            setTimeout(emit,0);return ()=>cafeListeners.delete(emit);
          },
          doc(id){return {id:id||'test-'+(++idSequence),collection:name,async update(value){
            if(!window.__allowTestWrites||name!=='cafes'||Object.keys(value).join(',')!=='hidden')throw new Error('Only cafe hidden-field updates permitted');
            const row=window.__fixtures.cafes.find(cafe=>cafe.id===id);if(!row)throw new Error('Missing cafe');
            Object.assign(row,value);window.__testWrites.push({collection:name,id,fields:Object.keys(value)});
            await Promise.all([...cafeListeners].map(emit=>emit()));
          }};},add(){throw new Error('No direct writes permitted in browser test');}};
        return q;
      },batch(){
        const pending=[];
        return {set:(ref,value)=>pending.push({ref,value}),update:(ref,value)=>pending.push({ref,value}),async commit(){
          if(!window.__allowTestWrites)throw new Error('No writes permitted in browser test');
          for(const {ref,value} of pending){
            const rows=window.__fixtures[ref.collection]||(window.__fixtures[ref.collection]=[]);
            let row=rows.find(item=>item.id===ref.id);
            if(row)Object.assign(row,structuredClone(value));else{row={id:ref.id,...structuredClone(value)};rows.push(row);}
            window.__testWrites.push({collection:ref.collection,period:row.period,id:row.id});
          }
        }};
      }};
      window.firebase={initializeApp(){},firestore:()=>db};
      window.firebase.firestore.FieldValue={serverTimestamp:()=>123};
    },fixtures);
    await context.route('**/*',async route=>{
      if(route.request().url().startsWith('http://127.0.0.1:'))return route.continue();
      if(route.request().resourceType()==='script')return route.fulfill({contentType:'text/javascript',body:''});
      return route.abort();
    });
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(()=>window.__zuoTask52OpenPayslipPatched&&typeof window.ZuoPayroll!=='undefined');
    await page.waitForFunction(()=>typeof window.ZuoVersion!=='undefined');
    await page.waitForFunction(()=>getComputedStyle(document.getElementById('splash')).display==='none');
    await page.evaluate(()=>ZuoVersion.check());
    assert.match(await page.locator('#scHome .app-version-bar').innerText(),new RegExp(version.replaceAll('.','\\.')));
    const retainedData=await page.evaluate(()=>JSON.stringify([window.__fixtures.employees,window.__fixtures.workHours,window.__fixtures.payslips]));
    await page.evaluate(()=>{
      window.__fixtures.cafes.push({id:'legacy',name:'기존 매장',password:'1111'},{id:'hidden',name:'숨긴 매장',password:'2222',hidden:true});
      loadCafes();window.__allowTestWrites=true;goAdmin();
    });
    await page.locator('#adminPwInput').fill('admin1234');
    await page.evaluate(()=>checkAdminPw());
    await page.waitForFunction(()=>document.querySelectorAll('#adminCafeList .admin-cafe-item').length===3);
    assert.equal(await page.locator('#cafeList .cafe-card').count(),2);
    assert.equal(await page.locator('#adminCafeList .is-hidden').count(),1);
    page.once('dialog',dialog=>dialog.dismiss());
    await page.locator('#adminCafeList button[onclick="toggleCafeHidden(\'cafe\')"]').click();
    assert.equal(await page.evaluate(()=>window.__testWrites.length),0);
    for(const id of ['cafe','legacy']){
      page.once('dialog',dialog=>{assert.match(dialog.message(),/데이터는 그대로 유지됩니다/);return dialog.accept();});
      await page.locator(`#adminCafeList button[onclick="toggleCafeHidden('${id}')"]`).click();
      await page.waitForFunction(id=>window.__fixtures.cafes.find(cafe=>cafe.id===id).hidden===true,id);
    }
    assert.equal(await page.locator('#cafeList .cafe-card').count(),0);
    assert.match(await page.locator('#cafeList').innerText(),/표시할 매장이 없어요/);
    assert.equal(await page.locator('#adminCafeList .is-hidden').count(),3);
    await page.screenshot({path:path.join(artifactDir,'task56-hidden-admin-mobile.png'),fullPage:true});
    await page.setViewportSize({width:320,height:740});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:path.join(artifactDir,'task56-hidden-admin-narrow.png'),fullPage:true});
    await page.evaluate(()=>showScreen('scHome'));
    await page.screenshot({path:path.join(artifactDir,'task56-all-hidden-home.png'),fullPage:true});
    await page.evaluate(()=>showScreen('scAdmin'));
    page.once('dialog',dialog=>{assert.match(dialog.message(),/다시 메인 화면에 표시/);return dialog.accept();});
    await page.locator('#adminCafeList button[onclick="toggleCafeHidden(\'cafe\')"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#cafeList .cafe-card').length===1);
    await page.evaluate(async()=>{
      currentCafe={...window.__fixtures.cafes[0]};currentWorkerEmp=window.__fixtures.employees[0];isAdminMode=false;
      showScreen('scSvcWorker');
      await db.collection('cafes').doc('cafe').update({hidden:true});
    });
    assert.equal(await page.evaluate(()=>hasWorkerSession()),true);
    assert.equal(await page.locator('#scSvcWorker').evaluate(el=>el.classList.contains('active')),true);
    assert.equal(await page.evaluate(()=>currentCafe.id),'cafe');
    assert.equal(await page.locator('#cafeList .cafe-card').count(),0);
    assert.equal(await page.evaluate(()=>JSON.stringify([window.__fixtures.employees,window.__fixtures.workHours,window.__fixtures.payslips])),retainedData);
    await page.evaluate(async()=>{
      await db.collection('cafes').doc('cafe').update({hidden:false});
      await db.collection('cafes').doc('legacy').update({hidden:false});
      goHome();
    });
    await page.waitForFunction(()=>document.querySelectorAll('#cafeList .cafe-card').length===2);
    assert.equal(await page.evaluate(()=>currentWorkerEmp),null);
    assert.ok((await page.evaluate(()=>window.__testWrites)).every(write=>write.collection==='cafes'&&write.fields.join(',')==='hidden'));
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(async()=>{
      currentCafe={...window.__fixtures.cafes[0]};
      employees=window.__fixtures.employees;
      isAdminMode=true;payY=2026;payM=9;payTableY=2026;payTableM=9;
      await openPayslip('target');
    });
    assert.equal(await page.locator('#psHoliTotal').innerText(),'₩0');
    assert.equal(await page.locator('#psWeekCnt').innerText(),'0');
    assert.equal(await page.locator('#psHoliRateInput').isDisabled(),true);
    assert.equal(await page.locator('#payslipCard [data-zuo-version]').innerText(),'ZUO v'+version);
    await page.screenshot({path:path.join(artifactDir,'zero-rate-mobile.png'),fullPage:true});
    await page.evaluate(async()=>{
      window.__fixtures.employees[0].holidayRate=1000;
      window.__fixtures.payslips=[];
      await openPayslip('target');
    });
    assert.equal(await page.locator('#psWeekCnt').innerText(),'2');
    assert.equal(await page.locator('#psHoliTotal').innerText(),'₩2,000');
    assert.match(await page.locator('#psHolidayNotes').innerText(),/14시간 59분/);
    await page.locator('#scPayslip button[onclick="changePayWeeks(1)"]').click();
    assert.equal(await page.locator('#psWeekCnt').innerText(),'2');
    await page.locator('#psHoliRateInput').fill('30960');
    await page.locator('#psBonus').fill('100000');
    await page.locator('#psEtc').fill('12500');
    await page.locator('#psBonusMemo').fill('우수근로 포상');
    await page.locator('#psEtcMemo').fill('교통비 및 식대 지원');
    assert.equal(await page.locator('#psHoliRateInput').inputValue(),'30,960');
    assert.equal(await page.locator('#psBonus').inputValue(),'100,000');
    assert.equal(await page.locator('#psEtc').inputValue(),'12,500');
    const savedAmounts=await page.evaluate(()=>getPayslipSaveData());
    assert.equal(savedAmounts.holiRateVal,30960);
    assert.equal(savedAmounts.bonus,100000);
    assert.equal(savedAmounts.etc,12500);
    assert.equal(await page.locator('#psDeductArea').isVisible(),true);
    assert.equal(await page.locator('#psDeductTotal').innerText(),'₩0');
    assert.equal(await page.locator('#psGross').innerText(),await page.locator('#psTotal').innerText());
    await page.evaluate(()=>{psCurrentEmp.empType='프리랜서';calcPayTotal();});
    assert.notEqual(await page.locator('#psDeductTotal').innerText(),'₩0');
    assert.equal(await page.locator('#psDeductHeading').isVisible(),true);
    await page.evaluate(()=>{psCurrentEmp.empType='기타';calcPayTotal();});
    assert.equal(await page.locator('#psDeductTotal').innerText(),'₩0');
    assert.equal(await page.locator('#psDeductHeading').isVisible(),false);
    assert.equal(await page.locator('#psDeductList').innerText(),'');
    const fonts=await page.evaluate(()=>['psHoliRateInput','psBonus','psEtc','psHoliTotal'].map(id=>{
      const style=getComputedStyle(document.getElementById(id));
      return {family:style.fontFamily,size:style.fontSize,weight:style.fontWeight};
    }));
    assert.ok(fonts.every(font=>JSON.stringify(font)===JSON.stringify(fonts[0])));
    const amountColors=await page.evaluate(()=>({
      paid:['psBase','psHoliTotal','psGross','psTotal','psBonusDisp','psEtcDisp'].map(id=>getComputedStyle(document.getElementById(id)).color),
      inputs:['psHoliRateInput','psBonus','psEtc'].map(id=>getComputedStyle(document.getElementById(id)).color)
    }));
    assert.ok(amountColors.paid.every(color=>color==='rgb(15, 110, 86)'));
    assert.ok(amountColors.inputs.every(color=>color==='rgb(26, 26, 26)'));
    await page.locator('#psEtc').fill('-1250');
    assert.equal((await page.evaluate(()=>getPayslipSaveData())).etc,-1250);
    await page.locator('#psEtc').fill('12500');
    await page.evaluate(()=>window.scrollTo(0,0));
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
    assert.equal(overflow,false,'Mobile page must not overflow');
    await page.screenshot({path:path.join(artifactDir,'weekly-notes-mobile.png'),fullPage:true});
    await page.evaluate(()=>prepareCapture());
    assert.equal(await page.locator('#psBonusDisp').innerText(),'₩100,000');
    assert.equal(await page.locator('#psEtcDisp').innerText(),'₩12,500');
    assert.equal(await page.locator('#psHoliRate').innerText(),'₩30,960');
    assert.equal(await page.locator('#psWeekCntDisp').innerText(),'2회');
    assert.equal(await page.locator('#psBonusMemoDisp').innerText(),'우수근로 포상');
    await page.locator('#payslipCard').screenshot({path:path.join(artifactDir,'payslip-capture-mobile.png')});
    await page.evaluate(()=>restoreCapture());
    await page.setViewportSize({width:320,height:740});
    await page.waitForFunction(()=>['psBonusMemo','psEtcMemo'].every(id=>{
      const node=document.getElementById(id);return node.scrollHeight<=node.clientHeight+2;
    }));
    const narrow=await page.evaluate(()=>({
      overflow:document.documentElement.scrollWidth>innerWidth,
      rowTops:[...document.querySelectorAll('.ps-holiday-grid .ps-payment-field')].map(el=>el.getBoundingClientRect().top),
      holiday:[document.querySelector('.ps-holiday-row .ps-item-title'),...document.querySelectorAll('.ps-holiday-grid .ps-payment-field')].map(node=>{
        const r=node.getBoundingClientRect();return {center:r.top+r.height/2,left:r.left,right:r.right};
      }),
      extras:[...document.querySelectorAll('.ps-extra-row')].map(row=>[...row.children].map(node=>{
        const r=node.getBoundingClientRect();return {center:r.top+r.height/2,left:r.left,right:r.right};
      }))
    }));
    assert.equal(narrow.overflow,false);
    assert.ok(Math.max(...narrow.rowTops)-Math.min(...narrow.rowTops)<2,'Holiday fields must share one row');
    assert.ok(Math.max(...narrow.holiday.map(r=>r.center))-Math.min(...narrow.holiday.map(r=>r.center))<2,'Holiday title and values must share one row');
    for(let i=1;i<narrow.holiday.length;i++)assert.ok(narrow.holiday[i-1].right<=narrow.holiday[i].left,'Holiday columns must not overlap');
    for(const row of narrow.extras){
      assert.ok(Math.max(...row.map(r=>r.center))-Math.min(...row.map(r=>r.center))<2,'Label, memo and amount must share one row');
      assert.ok(row[0].right<=row[1].left&&row[1].right<=row[2].left,'Allowance columns must not overlap');
    }
    await page.screenshot({path:path.join(artifactDir,'payslip-narrow-mobile.png'),fullPage:true});
    await page.setViewportSize({width:1280,height:900});
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:path.join(artifactDir,'weekly-notes-desktop.png'),fullPage:true});
    publishedVersion='9999.12.31.1';
    await page.evaluate(()=>ZuoVersion.check());
    assert.equal(await page.locator('#scPayslip .app-version-update').innerText(),'업데이트 적용');
    await page.locator('#psBonus').fill('777');
    const before=page.url();
    page.once('dialog',dialog=>dialog.dismiss());
    await page.locator('#scPayslip .app-version-update').click();
    assert.equal(page.url(),before);
    assert.equal(await page.locator('#psBonus').inputValue(),'777');
    manifestUnavailable=true;
    await page.evaluate(()=>ZuoVersion.check());
    assert.match(await page.locator('#scPayslip .app-version-status').innerText(),/확인 실패/);
    await page.evaluate(async()=>{
      const data=window.__fixtures;
      data.employees[0].holidayRate=0;
      data.employees[0].resigned=true;
      data.workHours=[];
      data.payslips=[{id:'slip',cafeId:'cafe',empId:'target',period:'2026-10',holiRateVal:50568,weekCntVal:1,bonus:0,etc:0,confirmed:true}];
      currentWorkerEmp=employees[0];
      await renderPayTable();
      await openWorkerPayslipList53();
    });
    assert.equal((await page.locator('#payTable').innerText()).includes('Test'),false);
    assert.equal(await page.locator('#workerPayslipList .worker-pay-row').count(),0);
    assert.match(await page.locator('#workerPayslipList').innerText(),/표시할 급여명세서가 없어요/);
    await page.evaluate(async()=>{
      window.__fixtures.payslips[0].bonus=500;
      await renderPayTable();
      await openWorkerPayslipList53();
    });
    assert.equal((await page.locator('#payTable').innerText()).includes('Test'),true);
    assert.equal(await page.locator('#workerPayslipList .worker-pay-row').count(),1);
    assert.match(await page.locator('#workerPayslipList .worker-pay-row').innerText(),/500/);

    manifestUnavailable=false;publishedVersion=version;
    await page.evaluate(()=>ZuoVersion.check());
    await page.evaluate(async()=>{
      const data=window.__fixtures;
      Object.assign(data.employees[0],{resigned:false,rate:10000,holidayRate:0});
      data.workHours=['2026-09','2026-10','2026-11','2026-12','2027-01'].map((period,index)=>({
        id:'period-'+period,cafeId:'cafe',empId:'target',period,day:1,workMin:(index+1)*60
      }));
      data.payslips=[{id:'december-sentinel',cafeId:'cafe',empId:'target',period:'2026-12',holiRateVal:0,weekCntVal:0,bonus:777,etc:0,confirmed:true}];
      data.workConfirm=[];
      window.__testWrites=[];window.__allowTestWrites=true;
      isAdminMode=true;window.isWorkerViewMode=false;
      payY=2026;payM=11;payTableY=2026;payTableM=11;
      showScreen('scPayManage');await renderPayEmpList();
    });
    await page.setViewportSize({width:390,height:844});
    const december=await page.evaluate(()=>JSON.stringify(window.__fixtures.payslips.find(row=>row.id==='december-sentinel')));
    const card=page.locator('#payEmpList .pay-compact-card').first();
    const chooseMonth=async period=>{
      const [year,month]=period.split('-').map(Number);
      const target=year*12+month-1;
      while(true){
        const selected=await page.evaluate(()=>payY*12+payM);
        if(selected===target)break;
        await page.locator(`#scPayManage button[onclick="changePayMonth(${selected>target?-1:1})"]`).click();
      }
      await page.waitForFunction(period=>document.querySelector('#payEmpList .pay-compact-card')?.dataset.period===period,period);
    };
    for(const [period,hours] of [['2026-11',3],['2026-10',2],['2026-09',1],['2027-01',5]]){
      await chooseMonth(period);
      const [year,month]=period.split('-').map(Number);
      const label=`${year}년 ${month}월`;
      await card.getByRole('button',{name:'명세서',exact:true}).click();
      await page.waitForFunction(label=>document.getElementById('psPeriod').textContent===label+' 급여 명세서',label);
      assert.equal(await page.locator('#psHours').innerText(),hours.toFixed(2)+'시간');
      assert.equal(await page.locator('#psBase').innerText(),'₩'+(hours*10000).toLocaleString('en-US'));
      assert.equal(await page.evaluate(()=>getPayslipSaveData().period),period);
      if(period==='2026-11')await page.screenshot({path:path.join(artifactDir,'task54-payslip-november.png'),fullPage:true});
      await page.locator('#psHdrBar .back-btn').click();
      assert.equal(await page.locator('#payMonthTitle').innerText(),label);
      await card.getByRole('button',{name:'근무현황',exact:true}).click();
      await page.waitForFunction(label=>document.getElementById('workMonthTitle').textContent===label,label);
      assert.equal(await page.locator('#wkTotal').innerText(),hours.toFixed(2)+'시간');
      if(period==='2026-11')await page.screenshot({path:path.join(artifactDir,'task54-work-november.png'),fullPage:true});
      await page.locator('#scWorkerInput .back-btn').click();
      assert.equal(await page.locator('#payMonthTitle').innerText(),label);
      page.once('dialog',dialog=>{assert.ok(dialog.message().includes(label));dialog.accept();});
      await card.getByRole('button',{name:'급여확정',exact:true}).click();
      await page.waitForFunction(period=>window.__fixtures.payslips.some(row=>row.period===period&&row.confirmed),period);
      await page.waitForFunction(()=>document.querySelector('#payEmpList .pay-confirm-action')?.textContent==='확정 해제');
      page.once('dialog',dialog=>{assert.ok(dialog.message().includes(label));dialog.accept();});
      await card.getByRole('button',{name:'확정 해제',exact:true}).click();
      await page.waitForFunction(period=>window.__fixtures.payslips.some(row=>row.period===period&&row.confirmed===false),period);
      assert.equal(await page.evaluate(()=>JSON.stringify(window.__fixtures.payslips.find(row=>row.id==='december-sentinel'))),december);
    }
    assert.ok((await page.evaluate(()=>window.__testWrites)).every(write=>write.period!=='2026-12'));
    await chooseMonth('2026-12');
    await card.getByRole('button',{name:'명세서',exact:true}).click();
    await page.waitForFunction(()=>document.getElementById('psPeriod').textContent==='2026년 12월 급여 명세서');
    assert.equal(await page.locator('#psHours').innerText(),'4.00시간');
    await page.locator('#psHdrBar .back-btn').click();
    await page.evaluate(async()=>{quickNav('table');await renderPayTable();});
    await page.locator('#scPayTable button[onclick="changePayMonth(-1)"]').click();
    assert.equal(await page.locator('#payTableMonth').innerText(),'2026년 11월');
    assert.equal(await page.evaluate(()=>getPayManageMonth().period),'2026-12');
    await page.evaluate(()=>quickNav('pay'));
    assert.equal(await page.locator('#payMonthTitle').innerText(),'2026년 12월');
    await page.evaluate(async()=>{
      isAdminMode=false;currentWorkerEmp=employees[0];
      window.__fixtures.payslips.find(row=>row.period==='2026-09').confirmed=true;
      await openWorkerPayslipList53();
    });
    await page.locator('.worker-pay-row').filter({hasText:'2026년 9월'}).click();
    await page.waitForFunction(()=>document.getElementById('psPeriod').textContent==='2026년 9월 급여 명세서');
    assert.equal(await page.evaluate(()=>getPayManageMonth().period),'2026-12');
    assert.equal(await page.locator('#psHoliRateInput').isDisabled(),true);
    assert.equal(await page.locator('#psSaveBtn').isVisible(),false);
    assert.equal(await page.locator('#psConfirmBtn').isVisible(),false);
    await page.evaluate(async()=>{
      isAdminMode=true;
      showScreen('scLaborStatus');
      await changeLaborStatusMonth(-1);
    });
    assert.equal(await page.evaluate(()=>getPayManageMonth().period),'2026-12');
    assert.equal(await page.evaluate(()=>getPayTableMonth().period),'2026-11');
    await page.evaluate(async()=>{
      const data=window.__fixtures;
      Object.assign(data.employees[0],{rate:10000,holidayRate:1000,resigned:false});
      data.workHours=[
        {id:'normal',cafeId:'cafe',empId:'target',period:'2026-11',day:2,workMin:900,hours:15},
        {id:'legacy',cafeId:'cafe',empId:'target',period:'2026-11',day:10,hours:4.5,note:'기존 기록'}
      ];
      data.payslips=[];data.workConfirm=[];
      isAdminMode=false;currentWorkerEmp=employees[0];
      payY=2026;payM=10;
      enterWorkerInput('scLabor',payrollMonth(2026,10));
    });
    await page.waitForFunction(()=>document.getElementById('wkTotal').textContent==='19.50시간');
    await page.locator('#wkGrid [onclick="openWkInput(3)"]').click();
    await page.locator('#wkAbsentToggle').check();
    await page.locator('#wkNote').fill('병가 / 연락두절 확인');
    assert.equal(await page.locator('#wkStartSelect').isDisabled(),true);
    assert.equal(await page.locator('#wkEndSelect').isDisabled(),true);
    assert.equal(await page.locator('#wkCalcMain').innerText(),'결근 0시간');
    await page.locator('#wkSaveBtn').click();
    await page.waitForFunction(()=>window.__fixtures.workHours.some(row=>row.day===3&&row.absent===true));
    await page.waitForFunction(()=>document.querySelector('#wkGrid [onclick="openWkInput(3)"]')?.classList.contains('absent'));
    assert.equal(await page.locator('#wkTotal').innerText(),'19.50시간');
    const absence=await page.evaluate(()=>window.__fixtures.workHours.find(row=>row.day===3));
    assert.equal(absence.hours,0);assert.equal(absence.workMin,0);assert.equal(absence.absent,true);
    assert.equal(absence.startTime,'');assert.equal(absence.endTime,'');assert.equal(absence.note,'병가 / 연락두절 확인');
    assert.equal(await page.locator('#wkGrid [onclick="openWkInput(3)"].absent.has-note').count(),1);
    await page.locator('#wkGrid [onclick="openWkInput(3)"]').click();
    assert.equal(await page.locator('#wkAbsentToggle').isChecked(),true);
    assert.equal(await page.locator('#wkNote').inputValue(),'병가 / 연락두절 확인');
    await page.screenshot({path:path.join(artifactDir,'task55-absence-mobile.png'),fullPage:true});
    await page.locator('#wkGrid [onclick="openWkInput(4)"]').click();
    await page.locator('#wkStartSelect').selectOption('');
    await page.locator('#wkEndSelect').selectOption('');
    await page.locator('#wkNote').fill('일정 상담 <img src=x>');
    await page.locator('#wkSaveBtn').click();
    await page.waitForFunction(()=>window.__fixtures.workHours.some(row=>row.day===4&&row.note==='일정 상담 <img src=x>'));
    const memoOnly=await page.evaluate(()=>window.__fixtures.workHours.find(row=>row.day===4));
    assert.equal(memoOnly.absent,false);assert.equal(memoOnly.workMin,0);assert.equal(memoOnly.startTime,'');
    await page.evaluate(async()=>{
      isAdminMode=true;laborStatusY=2026;laborStatusM=10;
      showScreen('scLaborStatus');await renderLaborStatus();selectLaborStatusDay(3);
    });
    assert.match(await page.locator('#laborStatusDetail').innerText(),/결근/);
    assert.match(await page.locator('#laborStatusDetail').innerText(),/병가 \/ 연락두절 확인/);
    assert.equal(await page.locator('#laborStatusEmpCnt').innerText(),'1명');
    await page.evaluate(()=>selectLaborStatusDay(4));
    assert.match(await page.locator('#laborStatusDetail').innerText(),/일정 상담 <img src=x>/);
    assert.equal(await page.locator('#laborStatusDetail img').count(),0);
    await page.evaluate(async()=>{await openPayslip('target',{period:'2026-11'});});
    assert.equal(await page.locator('#psBase').innerText(),'₩195,000');
    assert.equal(await page.locator('#psWeekCnt').innerText(),'0');
    assert.doesNotMatch(await page.locator('#psHolidayNotes').innerText(),/결근\(26\.11\.03\)/);
    assert.match(await page.locator('#psAbsenceList').innerText(),/11\/3.*병가 \/ 연락두절 확인/);
    assert.match(await page.locator('#psHolidayNotes').innerText(),/11\/8 주 결근으로 1주 제외/);
    page.once('dialog',dialog=>dialog.accept());
    await page.evaluate(()=>confirmPayFromCard54('target','2026-11'));
    await page.evaluate(()=>openEmpWorkStatus52('target','2026-11'));
    await page.waitForFunction(()=>document.getElementById('wkAbsentToggle').disabled);
    await page.locator('#wkGrid [onclick="openWkInput(3)"]').click();
    assert.equal(await page.locator('#wkAbsentToggle').isDisabled(),true);
    assert.equal(await page.locator('#wkSaveBtn').isDisabled(),true);
    const lockedRecord=await page.evaluate(()=>JSON.stringify(window.__fixtures.workHours.find(row=>row.day===3)));
    for(const administrator of [false,true]){
      const allowed=await page.evaluate(async administrator=>{isAdminMode=administrator;wkAbsent=false;return persistWkHours();},administrator);
      assert.equal(allowed,false);
      assert.equal(await page.evaluate(()=>JSON.stringify(window.__fixtures.workHours.find(row=>row.day===3))),lockedRecord);
    }
    page.once('dialog',dialog=>dialog.accept());
    await page.evaluate(async()=>{isAdminMode=true;await confirmPayFromCard54('target','2026-11');openWkInput(3);});
    await page.waitForFunction(()=>!document.getElementById('wkAbsentToggle').disabled);
    await page.locator('#wkAbsentToggle').uncheck();
    await page.locator('#wkStartSelect').selectOption('09:00');
    await page.locator('#wkEndSelect').selectOption('14:00');
    await page.locator('#wkNote').fill('정상 출근');
    await page.locator('#wkSaveBtn').click();
    await page.waitForFunction(()=>window.__fixtures.workHours.some(row=>row.day===3&&row.absent===false&&row.workMin===300));
    await page.waitForFunction(()=>document.getElementById('wkTotal').textContent==='24.50시간');
    await page.evaluate(()=>openWkInput(3));
    assert.equal(await page.locator('#wkAbsentToggle').isChecked(),false);
    assert.equal(await page.locator('#wkStartSelect').inputValue(),'09:00');
    await page.screenshot({path:path.join(artifactDir,'task55-normal-restored-mobile.png'),fullPage:true});
    await page.evaluate(async()=>{await openPayslip('target',{period:'2026-11'});});
    assert.equal(await page.locator('#psWeekCnt').innerText(),'1');
    await page.evaluate(()=>openEmpWorkStatus52('target','2026-11'));
    await page.waitForFunction(()=>document.getElementById('wkTotal').textContent==='24.50시간');
    await page.locator('#wkGrid [onclick="openWkInput(2)"]').click();
    await page.locator('#wkAbsentToggle').check();
    await page.locator('#wkNote').fill('결근');
    await page.locator('#wkSaveBtn').click();
    await page.waitForFunction(()=>window.__fixtures.workHours.some(row=>row.day===2&&row.absent===true));
    await page.evaluate(async()=>{await openPayslip('target',{period:'2026-11'});});
    assert.equal(await page.locator('#psHours').innerText(),'9.50시간');
    assert.equal(await page.locator('#psBase').innerText(),'₩95,000');
    assert.equal(await page.evaluate(()=>window.__fixtures.workHours.find(row=>row.id==='legacy').hours),4.5);
    await page.evaluate(async()=>{
      window.__fixtures.workHours=[1,7,14,21].map(day=>({id:`dec-${day}`,cafeId:'cafe',empId:'target',period:'2026-12',day,workMin:900}));
      window.__fixtures.payslips=[];employees[0].holidayRate=1000;
      isAdminMode=true;await openPayslip('target',{period:'2026-12'});
    });
    assert.equal(await page.locator('#psWeekCnt').innerText(),'4');
    assert.equal(await page.locator('#psAbsenceList').isVisible(),false);
    assert.equal(await page.locator('#psHolidayNotes').isVisible(),false);
    page.once('dialog',dialog=>dialog.accept());
    await page.evaluate(()=>confirmPayslip());
    const frozenDisplay=await page.locator('#payslipCard').innerText();
    assert.equal(await page.locator('#psBonus').isDisabled(),true);
    assert.equal(await page.locator('#psSaveBtn').isVisible(),false);
    assert.equal(await page.locator('#psConfirmBtn').innerText(),'확정 해제');
    await page.evaluate(async()=>{
      window.__fixtures.workHours.push({id:'boundary-absence',cafeId:'cafe',empId:'target',period:'2026-11',day:30,absent:true,note:'병가 <img src=x>'});
      await openPayslip('target',{period:'2026-12'});
    });
    assert.equal(await page.locator('#payslipCard').innerText(),frozenDisplay);
    await page.evaluate(()=>openPayslip('target',{period:'2026-12',workerView:true}));
    assert.equal(await page.locator('#payslipCard').innerText(),frozenDisplay);
    assert.equal(await page.locator('#psConfirmBtn').isVisible(),false);
    await page.evaluate(()=>openPayslip('target',{period:'2026-12'}));
    page.once('dialog',dialog=>dialog.accept());
    await page.evaluate(()=>confirmPayslip());
    assert.equal(await page.locator('#psWeekCnt').innerText(),'3');
    assert.match(await page.locator('#psAbsenceList').innerText(),/11\/30.*병가 <img src=x>/);
    assert.equal(await page.locator('#psAbsenceList img').count(),0);
    assert.match(await page.locator('#psHolidayNotes').innerText(),/주휴 4주 → 3주 \(12\/6 주 결근으로 1주 제외\)/);
    page.once('dialog',dialog=>dialog.accept());
    await page.evaluate(()=>confirmPayslip());
    const absenceDisplay=await page.locator('#payslipCard').innerText();
    await page.evaluate(async()=>{
      window.__fixtures.workHours.find(row=>row.id==='boundary-absence').note='변경된 메모';
      await openPayslip('target',{period:'2026-12',workerView:true});
    });
    assert.equal(await page.locator('#payslipCard').innerText(),absenceDisplay);
    await page.screenshot({path:path.join(artifactDir,'task55-final-confirmed-worker-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({result:'PASS',checks:['payroll and period regressions','worker absence save/restore','memo-only save','calendar absence/note markers','administrator absence/note display','escaped memo text','confirmed-month worker/admin lock','normal-work restoration','absence zero payroll hours','holiday deduction and restoration','legacy work unchanged'],artifactDir}));
  }finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
