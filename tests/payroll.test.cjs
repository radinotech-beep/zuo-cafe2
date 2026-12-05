const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const payroll=require('../zuo-payroll.js');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const fixes=fs.readFileSync(path.join(__dirname,'../zuo-fixes.js'),'utf8');
const source=fs.readFileSync(path.join(__dirname,'../zuo-payroll.js'),'utf8');
const part=(text,start,end)=>{
  const offset=text.indexOf(start),limit=text.indexOf(end,offset);
  assert.ok(offset>=0&&limit>offset,`Missing source section: ${start}`);
  return text.slice(offset,limit);
};
const emp={id:'employee',name:'Test',rate:10320,holidayRate:1000,empType:'기타'};
const minutes=workMin=>({workMin});
const current={1:minutes(300),5:minutes(899),12:minutes(900),26:minutes(6000)};
const previous={28:minutes(300),29:minutes(300)};

test('October retains four Sunday-based candidates and excludes only weeks below 900 minutes',()=>{
  const result=payroll.calculate(emp,'2026-10',current,previous);
  assert.equal(result.candidateCount,4);
  assert.equal(result.eligibleCount,2);
  assert.deepEqual(result.excluded.map(w=>[w.start,w.end,w.minutes]),[
    ['2026-10-05','2026-10-11',899],['2026-10-19','2026-10-25',0]
  ]);
  assert.ok(payroll.notes(result,2).some(note=>note.includes('14시간 59분')&&note.includes('15시간 미만')));
});

test('previous-month hours count, while the last unfinished week belongs to the next payroll month',()=>{
  assert.equal(payroll.calculate(emp,'2026-10',{1:minutes(300)},previous).eligibleCount,1);
  assert.equal(payroll.calculate(emp,'2026-10',{26:minutes(900)}).eligibleCount,0);
  assert.equal(payroll.calculate(emp,'2026-11',{}, {26:minutes(900)}).eligibleCount,1);
});

test('December-to-January boundary and leap-year/five-Sunday calendars',()=>{
  const january=payroll.calculate(emp,'2027-01',{}, {28:minutes(900)});
  assert.equal(january.eligibleCount,1);
  assert.equal(january.candidateCount,5);
  assert.equal(payroll.calculate(emp,'2032-02',{}).candidateCount,5);
});

test('zero, null, blank, missing and negative configured rates suppress even saved confirmed allowances',()=>{
  for(const rate of [0,null,'',undefined,-1]){
    const employee={...emp,holidayRate:rate};
    const result=payroll.calculate(employee,'2026-10',current,previous);
    assert.deepEqual(payroll.values(employee,{confirmed:true,holiRateVal:50568,weekCntVal:4},result),{rate:0,count:0});
    assert.match(payroll.notes(result,0)[0],/미적용/);
  }
});

test('saved zero/manual reductions persist and excess saved counts cannot restore excluded weeks',()=>{
  const result=payroll.calculate(emp,'2026-10',current,previous);
  assert.deepEqual(payroll.values(emp,null,result),{rate:1000,count:2});
  assert.equal(payroll.values(emp,{weekCntVal:4,confirmed:false},result).count,2);
  assert.equal(payroll.values(emp,{weekCntVal:0},result).count,0);
  assert.equal(payroll.values(emp,{weekCntVal:1},result).count,1);
  assert.ok(payroll.notes(result,1).some(note=>note.includes('관리자 조정')));
});

test('invalid or missing work-minute values cannot create eligible weeks',()=>{
  assert.equal(payroll.calculate(emp,'2026-10',{5:{hours:15}}).eligibleCount,1);
  assert.equal(payroll.calculate(emp,'2026-10',{5:{workMin:0,hours:20}}).eligibleCount,0);
  assert.equal(payroll.calculate(emp,'2026-10',{5:{workMin:-900},6:{hours:Infinity}}).eligibleCount,0);
  assert.throws(()=>payroll.calculate(emp,'2026-13',{}));
});

test('an absence disqualifies its week even when other days still total at least fifteen hours',()=>{
  const result=payroll.calculate(emp,'2026-10',{5:minutes(1200),6:{absent:true,workMin:600,hours:10}});
  assert.equal(result.eligibleCount,0);
  const excluded=result.excluded.find(week=>week.end==='2026-10-11');
  assert.equal(excluded.minutes,1200);
  assert.equal(excluded.reason,'결근');
  assert.deepEqual(excluded.absentDates,['2026-10-06']);
  assert.ok(payroll.notes(result,0).some(note=>note.includes('10/11 주 결근으로 1주 제외')));
  assert.match(payroll.absenceText(result),/10\/6/);
});

test('multiple absences in one week deduct only that week, including month/year boundaries',()=>{
  const result=payroll.calculate(emp,'2026-10',{1:minutes(900),2:{absent:true},3:{absent:true},5:minutes(900)});
  assert.equal(result.eligibleCount,1);
  assert.equal(result.excluded.filter(week=>week.reason==='결근').length,1);
  assert.equal(result.excluded.find(week=>week.reason==='결근').absentDates.length,2);
  const january=payroll.calculate(emp,'2027-01',{1:minutes(900)},{29:{absent:true}});
  assert.equal(january.eligibleCount,0);
  assert.deepEqual(january.excluded[0].absentDates,['2026-12-29']);
});

test('clearing absence restores an automatic allowance while deliberate manual zero stays zero',()=>{
  const days={5:minutes(900),6:{absent:true}};
  const before=payroll.calculate(emp,'2026-10',days);
  const saved={holiRateVal:1000,weekCntVal:before.eligibleCount,...payroll.metadata(before,before.eligibleCount)};
  days[6]={absent:false,workMin:60};
  const after=payroll.calculate(emp,'2026-10',days);
  assert.equal(payroll.values(emp,saved,after).count,1);
  const manual={holiRateVal:1000,weekCntVal:0,...payroll.metadata(after,0)};
  assert.equal(payroll.values(emp,manual,after).count,0);
  const noteOnly=payroll.calculate(emp,'2026-10',{5:minutes(900),6:{workMin:0,note:'결근 여부 확인'}});
  assert.equal(noteOnly.eligibleCount,1);
});

test('absence detail is not repeated below its summary, including existing confirmed notes',()=>{
  const assessment=payroll.calculate(emp,'2026-11',{2:minutes(1100),6:{absent:true,note:'병가'}});
  const summary=payroll.notes(assessment,0).filter(line=>line.includes('결근'));
  assert.equal(summary.length,1);
  assert.match(summary[0],/11\/8 주 결근으로 1주 제외/);
  const detail='26.11.02~26.11.08 18시간 20분: 결근(26.11.06)으로 주휴 1회 제외';
  const saved={confirmed:true,holidayNotes:[summary[0],detail,'별도 관리자 주석']};
  const before=JSON.stringify(saved);
  assert.deepEqual(payroll.displayNotes(saved,assessment,0),[summary[0],'별도 관리자 주석']);
  assert.equal(JSON.stringify(saved),before);
  assert.equal(payroll.absenceText(assessment),'11/6 (병가)');
  assert.ok(payroll.notes(assessment,0).some(line=>line.includes('15시간 미만')));
  assert.deepEqual(payroll.displayNotes({confirmed:true,holidayNotes:[detail]},assessment,0),[detail]);
});

test('deduction summary always shows zero and clears stale tax details when deductions disappear',async()=>{
  const {context:c,element}=environment();
  await c.openPayslip(emp.id);
  assert.equal(element('psDeductArea').style.display,'block');
  assert.equal(element('psDeductTotal').textContent,'₩0');
  assert.equal(element('psDeductHeading').style.display,'none');
  c.calcTax=()=>({deductions:[{label:'테스트 공제',amt:3300}],totalDeduct:3300});
  c.calcPayTotal();
  assert.equal(element('psDeductTotal').textContent,'₩3,300');
  assert.match(element('psDeductList').innerHTML,/테스트 공제/);
  c.calcTax=()=>({deductions:[],totalDeduct:0});
  c.calcPayTotal();
  assert.equal(element('psDeductTotal').textContent,'₩0');
  assert.equal(element('psDeductList').innerHTML,'');
  assert.equal(element('psGross').textContent,element('psTotal').textContent);
});

function environment(employee={...emp},saved=null){
  const fields={},requests=[],writes=[];
  const buttons=[{style:{}}];
  const element=id=>fields[id]||(fields[id]={value:'',textContent:'',style:{}});
  const records={employees:[],workHours:[],payslips:[],workConfirm:[]};
  for(const [period,days] of [['2026-10',current],['2026-09',previous]]){
    for(const [day,data] of Object.entries(days))records.workHours.push({id:`${period}-${day}`,cafeId:'cafe',empId:employee.id,period,day:Number(day),...data});
  }
  if(saved)records.payslips.push({id:'slip',cafeId:'cafe',empId:employee.id,period:'2026-10',bonus:500,bonusMemo:'Bonus',etc:200,etcMemo:'Other',...saved});
  let sequence=0,fail=false,getHook=null;
  const context={console,payY:2026,payM:9,payTableY:2026,payTableM:9,employees:[employee],currentCafe:{id:'cafe',name:'Test'},
    psCurrentEmp:null,psSavedPayslip:null,psWorkHours:0,psHolidayAssessment:null,psHoliRateVal:0,psWeekCntVal:0,loadedPayslip52:saved,
    psPeriodContext:null,psLoadSequence:0,psIsLoading:false,
    currentWorkerEmp:null,isAdminMode:true,isWorkerViewMode:false,
    document:{getElementById:element,querySelectorAll:()=>buttons,querySelector:()=>null},
    getCurrencyValue:id=>Number(String(element(id).value).replaceAll(',',''))||0,
    setCurrencyValue:(id,value)=>{element(id).value=String(value);},
    showScreen:()=>{},showToast:()=>{},confirm:()=>true,renderPayEmpList:()=>{},
    payPeriod52:()=>'2026-10',ensurePayslipControls52:()=>{},
    payPeriod54:()=>'2026-10',
    calcTax:()=>({deductions:[],totalDeduct:0}),
    firebase:{firestore:{FieldValue:{serverTimestamp:()=>123}}},
    db:{collection(name){
      const filters=[];
      const query={where(key,op,value){assert.equal(op,'==');filters.push([key,value]);return query;},limit(){return query;},
        doc(id){return {name,id:id||`new-${++sequence}`};},
        async get(){
          requests.push({name,filters:[...filters]});
          if(getHook)await getHook({name,filters:[...filters]});
          const docs=records[name].filter(row=>filters.every(([key,value])=>row[key]===value)).map(row=>({id:row.id,ref:{name,id:row.id},data:()=>({...row})}));
          return {docs,empty:!docs.length,forEach:callback=>docs.forEach(callback)};
        }};
      return query;
    },batch(){
      const pending=[];
      return {set:(ref,data)=>pending.push({ref,data}),update:(ref,data)=>pending.push({ref,data}),async commit(){
        if(fail)throw new Error('offline');
        for(const {ref,data} of pending){
          const existing=records[ref.name].find(row=>row.id===ref.id);
          if(existing)Object.assign(existing,data);else records[ref.name].push({id:ref.id,...data});
          writes.push({ref,data});
        }
      }};
    }}
  };
  context.window=context;
  vm.createContext(context);
  vm.runInContext(source,context);
  vm.runInContext(part(html,'function payrollMonth(','function renderPayEmpList('),context);
  vm.runInContext(part(html,'function getWorkDaysFromSnapshot(','function getTimeMinutes('),context);
  vm.runInContext(part(html,'function calcPayTotal(','async function savePayslip('),context);
  vm.runInContext(part(html,'function changePayWeeks(','function calcTax('),context);
  vm.runInContext(part(html,'async function calcEmpPay(','async function renderPayTable('),context);
  vm.runInContext(part(html,'async function openPayslip(','function changeHoliRate('),context);
  vm.runInContext(part(fixes,'  async function findPayslipDoc52(','  function setPayslipReadOnly52('),context);
  vm.runInContext(part(fixes,'  function setPayslipReadOnly52(','  async function refreshPayslipConfirmUi52('),context);
  vm.runInContext(part(fixes,'  async function confirmPayslip52(','  function openEmpWorkStatus52('),context);
  vm.runInContext(part(fixes,'function hasPayslipEdits(','/* Task #54:'),context);
  vm.runInContext(part(fixes,'  async function defaultPayslipData54(','  async function confirmPayFromCard54('),context);
  vm.runInContext(part(fixes,'  async function findPayslipDoc54(','  async function defaultPayslipData54('),context);
  vm.runInContext(part(fixes,'  async function confirmPayFromCard54(','  function installPayCardConfirm54('),context);
  return {context,element,buttons,requests,records,writes,setFailure:value=>{fail=value;},setGetHook:value=>{getHook=value;}};
}

test('absence deductions use Sunday payroll month at November/December and December/January boundaries',()=>{
  const november=payroll.calculate(emp,'2026-11',{30:{absent:true,note:'병가'}});
  assert.equal(november.excluded.filter(w=>w.reason==='결근').length,0);
  const december=payroll.calculate(emp,'2026-12',{1:minutes(900)},{30:{absent:true,note:'병가'}});
  assert.equal(december.excluded.find(w=>w.reason==='결근').end,'2026-12-06');
  assert.match(payroll.notes(december,0).join('\n'),/12\/6 주 결근으로 1주 제외/);
  assert.equal(payroll.absenceText(december),'11/30 (병가)');
  const january=payroll.calculate(emp,'2027-01',{1:minutes(900)},{29:{absent:true,note:'개인 사정'}});
  assert.equal(january.excluded.find(w=>w.reason==='결근').end,'2027-01-03');
  assert.equal(payroll.absenceText(january),'12/29 (개인 사정)');
});

test('manual count is capped by eligibility, never reduced by absence a second time',()=>{
  const days={1:minutes(900),7:minutes(900),14:minutes(900),21:minutes(900)};
  const before=payroll.calculate(emp,'2026-12',days);
  const manual={holiRateVal:2000,empHolidayRateSnapshot:1000,weekCntVal:3,...payroll.metadata(before,3)};
  const after=payroll.calculate(emp,'2026-12',days,{30:{absent:true}});
  assert.equal(before.eligibleCount,4);assert.equal(after.eligibleCount,3);
  assert.deepEqual(payroll.values(emp,manual,after),{rate:2000,count:3});
  assert.equal(payroll.values(emp,{...manual,weekCntVal:0},after).count,0);
  const changed={...emp,holidayRate:3000};
  assert.equal(payroll.values(changed,manual,payroll.calculate(changed,'2026-12',days,{30:{absent:true}})).rate,3000);
});

test('three five-hour shifts minus one absent day lose ten-hour-week allowance only once',()=>{
  const employee={...emp,holidayRate:30960};
  const full=payroll.calculate(employee,'2026-12',{7:minutes(300),8:minutes(300),9:minutes(300)});
  const missed=payroll.calculate(employee,'2026-12',{7:minutes(300),8:{absent:true},9:minutes(300)});
  const tax=()=>({deductions:[],totalDeduct:0});
  assert.equal(payroll.snapshot(employee,15,payroll.values(employee,null,full),full,0,0,tax).net,185760);
  assert.equal(payroll.snapshot(employee,10,payroll.values(employee,null,missed),missed,0,0,tax).net,103200);
  assert.equal(missed.excluded.filter(w=>w.end==='2026-12-13').length,1);
});

test('a month with no absences and all eligible weeks adds no absence or exclusion lines',()=>{
  const assessment=payroll.calculate(emp,'2026-12',{1:minutes(900),7:minutes(900),14:minutes(900),21:minutes(900)});
  assert.equal(payroll.absenceText(assessment),'');
  assert.deepEqual(payroll.notes(assessment,4),[]);
});

test('confirmed snapshot keeps amounts and annotations after previous-month absence and employee changes',async()=>{
  const {context:c,records,element}=environment();
  await c.confirmPayFromCard54(emp.id,'2026-10');
  const stored=JSON.stringify(records.payslips[0]);
  await c.openPayslip(emp.id,{period:'2026-10'});
  const originalNotes=element('psHolidayNotes').textContent;
  const originalTotal=element('psTotal').textContent;
  records.workHours.push({id:'late-absence',cafeId:'cafe',empId:emp.id,period:'2026-09',day:30,absent:true,note:'나중에 등록'});
  c.employees[0].holidayRate=0;c.employees[0].rate=99999;c.employees[0].empType='프리랜서';
  await c.openPayslip(emp.id,{period:'2026-10'});
  assert.equal(c.psWeekCntVal,2);
  assert.equal(element('psHolidayNotes').textContent,originalNotes);
  assert.equal(element('psAbsenceList').textContent,'');
  assert.equal(element('psTotal').textContent,originalTotal);
  assert.equal((await c.calcEmpPay(c.employees[0],'2026-10')).holi,2000);
  assert.equal(JSON.stringify(records.payslips[0]),stored);
  c.setPayslipReadOnly52(false);
  assert.equal(element('psBonus').disabled,true);
  await c.confirmPayFromCard54(emp.id,'2026-10');
  c.employees[0].holidayRate=1000;
  await c.openPayslip(emp.id,{period:'2026-10'});
  assert.equal(c.psWeekCntVal,1);
  assert.match(element('psAbsenceList').textContent,/9\/30.*나중에 등록/);
});

test('confirmed absence memos stay identical in administrator and employee views until release',async()=>{
  const {context:c,records,element}=environment();
  records.workHours.push({id:'absence',cafeId:'cafe',empId:emp.id,period:'2026-10',day:13,absent:true,note:'병가 <메모>'});
  await c.confirmPayFromCard54(emp.id,'2026-10');
  await c.openPayslip(emp.id,{period:'2026-10'});
  const absence=element('psAbsenceList').textContent;
  const reason=element('psHolidayNotes').textContent;
  assert.match(absence,/10\/13 \(병가 <메모>\)/);
  records.workHours.find(row=>row.id==='absence').note='나중에 수정';
  c.isWorkerViewMode=true;
  await c.openPayslip(emp.id,{period:'2026-10',workerView:true});
  assert.equal(element('psAbsenceList').textContent,absence);
  assert.equal(element('psHolidayNotes').textContent,reason);
});

test('confirmation snapshot uses exact work minutes instead of rounded displayed hours',async()=>{
  const {context:c,records,element}=environment();
  records.workHours=[{id:'fractional',cafeId:'cafe',empId:emp.id,period:'2026-10',day:5,workMin:260}];
  await c.openPayslip(emp.id,{period:'2026-10'});
  const base=element('psBase').textContent;
  const data=c.getPayslipSaveData();
  assert.equal(data.payrollSnapshot.base,44720);
  assert.equal(data.payrollSnapshot.h,260/60);
  await c.confirmPayslip52();
  await c.openPayslip(emp.id,{period:'2026-10'});
  assert.equal(element('psBase').textContent,base);
});

test('legacy confirmed payslips use saved holiday counts and notes, not newly discovered boundary absences',async()=>{
  const {context:c,records,element}=environment({...emp},{confirmed:true,holiRateVal:1000,weekCntVal:4,holidayNotes:['기존 확정 주석']});
  records.workHours.push({id:'boundary',cafeId:'cafe',empId:emp.id,period:'2026-09',day:30,absent:true,note:'새 결근'});
  await c.openPayslip(emp.id,{period:'2026-10'});
  assert.equal(c.psWeekCntVal,4);
  assert.equal(element('psHolidayNotes').textContent,'기존 확정 주석');
  assert.equal(element('psAbsenceList').textContent,'');
  assert.equal((await c.calcEmpPay(emp,'2026-10')).holi,4000);
});

function workEnvironment(saved=null){
  const env=environment({...emp},saved);
  const c=env.context;
  Object.assign(c,{currentWorkerEmp:{...emp},wkY:2026,wkM:9,wkSelDay:14,wkAbsent:false,wkIsSaving:false,wkIsConfirmed:false,
    wkStartTime:'09:30',wkEndTime:'14:00',wkBreakMin:0,wkHours:4.5,lastSavedHours:4.5,
    lastSavedWorkPreset:{startTime:'09:30',endTime:'14:00',breakMin:0}});
  env.element('wkCalcMain').closest=()=>({classList:{toggle:()=>{}}});
  c.loadWorkHours=async()=>{};c.loadConfirmStatus=async()=>{};
  vm.runInContext(part(html,'function getTimeMinutes(','function changeWorkMonth('),c);
  vm.runInContext(part(html,'function getWkSaveData(','let wkIsConfirmed='),c);
  return env;
}

test('absence saves zero hours and unchanged note, then normal editing explicitly clears absence',async()=>{
  const {context:c,element,records}=workEnvironment();
  c.wkAbsent=true;
  element('wkNote').value='  병가 / 연락두절 확인  ';
  assert.equal(await c.persistWkHours(),true);
  let row=records.workHours.find(row=>row.day===14);
  assert.equal(row.absent,true);assert.equal(row.workMin,0);assert.equal(row.hours,0);
  assert.equal(row.startTime,'');assert.equal(row.endTime,'');assert.equal(row.breakMin,0);
  assert.equal(row.note,'  병가 / 연락두절 확인  ');
  assert.equal(c.lastSavedHours,4.5);
  c.wkSelDay=14;c.wkAbsent=false;
  assert.equal(await c.persistWkHours(),true);
  row=records.workHours.find(row=>row.day===14);
  assert.equal(row.absent,false);assert.equal(row.workMin,270);assert.equal(row.hours,4.5);
});

test('memo-only records require no times and do not falsely mark absence',async()=>{
  const {context:c,element,records}=workEnvironment();
  c.wkStartTime='';c.wkEndTime='';c.wkBreakMin=30;
  element('wkNote').value='근무 일정 확인';
  assert.equal(await c.persistWkHours(),true);
  const row=records.workHours.find(row=>row.day===14);
  assert.equal(row.absent,false);assert.equal(row.hours,0);assert.equal(row.breakMin,0);
  assert.equal(row.note,'근무 일정 확인');
});

test('empty memo-only and partial-time submissions are rejected without writes',async()=>{
  const {context:c,element,writes}=workEnvironment();
  c.wkStartTime='';c.wkEndTime='';element('wkNote').value='  ';
  assert.equal(await c.persistWkHours(),false);
  element('wkNote').value='메모';c.wkEndTime='14:00';
  assert.equal(await c.persistWkHours(),false);
  assert.equal(writes.length,0);
});

test('confirmed payroll blocks worker and administrator absence saves until released',async()=>{
  for(const administrator of [false,true]){
    const {context:c,element,records,writes}=workEnvironment({confirmed:true});
    c.isAdminMode=administrator;c.wkAbsent=true;element('wkNote').value='병가';
    assert.equal(await c.persistWkHours(),false);
    assert.equal(writes.length,0);
    assert.equal(element('wkAbsentToggle').disabled,true);
    records.payslips[0].confirmed=false;c.wkIsConfirmed=false;
    assert.equal(await c.persistWkHours(),true);
    assert.equal(records.workHours.find(row=>row.day===14).absent,true);
  }
});

test('absence normalizes legacy/corrupted hours to zero without changing ordinary legacy records',()=>{
  const {context:c}=workEnvironment();
  const snap={forEach:fn=>[
    {id:'ordinary',data:()=>({day:1,hours:4.5,note:'정상'})},
    {id:'absent',data:()=>({day:2,absent:true,hours:8,workMin:480,note:'결근'})}
  ].forEach(fn)};
  const days=c.getWorkDaysFromSnapshot(snap);
  assert.equal(days[1].absent,false);assert.equal(days[2].absent,true);
  assert.equal(c.getWorkMinutes(days[1]),270);assert.equal(c.getWorkMinutes(days[2]),0);
  assert.equal(c.sumWorkDays(days),4.5);
});

test('absence deducts holiday while leaving other weekly hours and payroll base accurate',async()=>{
  const {context:c,element,records}=workEnvironment();
  const before=await c.calcEmpPay(emp,'2026-10');
  c.wkAbsent=true;element('wkNote').value='결근';
  await c.persistWkHours();
  const after=await c.calcEmpPay(emp,'2026-10');
  assert.equal(after.h,before.h);assert.equal(after.base,before.base);
  assert.equal(before.holi-after.holi,1000);
  assert.equal(records.workHours.find(row=>row.day===14).hours,0);
});

test('absence and memo-only entries do not inflate working-person headcount',()=>{
  const {context:c}=workEnvironment();
  c.laborStatusData={1:[{empId:'absent',absent:true,workMin:480}],2:[{empId:'working',workMin:480},{empId:'memo',workMin:0,note:'비고'}]};
  vm.runInContext(part(html,'function calcLaborHeadcountStats(','function renderLaborHeadcountStats('),c);
  const stats=c.calcLaborHeadcountStats();
  assert.equal(stats.avg,1);assert.equal(stats.workDays,1);
});

test('a failed absence save does not replace an existing normal record',async()=>{
  const {context:c,element,records,setFailure}=workEnvironment();
  c.wkSelDay=12;c.wkAbsent=true;element('wkNote').value='병가';
  const before=JSON.stringify(records.workHours);
  c.console={error:()=>{}};setFailure(true);
  assert.equal(await c.persistWkHours(),false);
  assert.equal(JSON.stringify(records.workHours),before);
});

test('payslip, list totals and direct-confirm data agree and carry exclusion notes',async()=>{
  const {context:c,element,requests}=environment();
  await c.openPayslip(emp.id);
  assert.equal(c.psWeekCntVal,2);
  assert.equal(element('psHoliTotal').textContent,'₩2,000');
  assert.match(element('psHolidayNotes').textContent,/26.10.05~26.10.11 14시간 59분/);
  const pay=await c.calcEmpPay(emp,'2026-10');
  const data=await c.defaultPayslipData54(emp,'2026-10');
  assert.equal(pay.holi,2000);
  assert.equal(data.weekCntVal,2);
  assert.equal(data.holidayExclusions.length,2);
  for(const request of requests){
    assert.ok(request.filters.some(([key,value])=>key==='cafeId'&&value==='cafe'));
    assert.ok(request.filters.some(([key,value])=>key==='empId'&&value===emp.id));
  }
});

test('confirm/reopen keeps allowance, notes and bonuses; controls cannot add an excluded week',async()=>{
  const {context:c,element,records}=environment();
  await c.openPayslip(emp.id);
  c.changePayWeeks(1);assert.equal(c.psWeekCntVal,2);
  element('psBonus').value='500';element('psEtc').value='200';
  await c.confirmPayslip52();
  assert.equal(records.payslips[0].confirmed,true);
  assert.equal(records.workConfirm[0].confirmed,true);
  assert.equal(records.payslips[0].holidayExclusions.length,2);
  const note=element('psHolidayNotes').textContent;
  await c.openPayslip(emp.id);
  assert.equal(c.psWeekCntVal,2);
  assert.equal(element('psHolidayNotes').textContent,note);
  assert.equal(Number(element('psBonus').value),500);
  assert.equal(Number(element('psEtc').value),200);
});

test('zero-rate legacy confirmed payslip cannot leak allowance through any calculation or save path',async()=>{
  const employee={...emp,holidayRate:0};
  const {context:c,element}=environment(employee,{confirmed:true,holiRateVal:50568,weekCntVal:4});
  await c.openPayslip(emp.id);
  assert.equal(c.psWeekCntVal,0);
  assert.equal((await c.calcEmpPay(employee,'2026-10')).holi,0);
  element('psHoliRateInput').value='50568';c.psHoliRateVal=50568;c.psWeekCntVal=4;
  const data=c.getPayslipSaveData();
  assert.equal(data.holiRateVal,0);assert.equal(data.weekCntVal,0);
  assert.match(data.holidayNotes[0],/미적용/);
});

test('direct confirmation recalculates an existing draft and preserves unrelated payroll fields',async()=>{
  const {context:c,records}=environment({...emp},{holiRateVal:1000,weekCntVal:4,confirmed:false});
  await c.confirmPayFromCard54(emp.id);
  const slip=records.payslips[0];
  assert.equal(slip.confirmed,true);
  assert.equal(slip.weekCntVal,2);
  assert.equal(slip.bonus,500);
  assert.equal(slip.etc,200);
  assert.equal(slip.holidayExclusions.length,2);
  assert.equal(records.workConfirm[0].confirmed,true);
});

test('zero-rate inputs stay disabled when returning from worker view to administrator view',async()=>{
  const {context:c,element,buttons}=environment({...emp,holidayRate:0});
  await c.openPayslip(emp.id);
  c.setPayslipReadOnly52(true);
  assert.equal(element('psBonus').disabled,true);
  c.setPayslipReadOnly52(false);
  assert.equal(element('psBonus').disabled,false);
  assert.equal(element('psHoliRateInput').disabled,true);
  assert.equal(buttons[0].disabled,true);
});

test('latest daily record wins and extra hours at month end cannot qualify earlier weeks',async()=>{
  const {context:c,records}=environment();
  records.workHours.push({id:'replacement',cafeId:'cafe',empId:emp.id,period:'2026-10',day:12,workMin:0,updatedAt:999});
  await c.openPayslip(emp.id);
  assert.equal(c.psWeekCntVal,1);
});

test('a previous-month-only qualifying week appears consistently in summary and payslip',async()=>{
  const {context:c,records}=environment();
  records.workHours=records.workHours.filter(row=>row.period==='2026-09');
  records.workHours[0].workMin=900;
  await c.openPayslip(emp.id);
  assert.equal(c.psWeekCntVal,1);
  assert.equal((await c.calcEmpPay(emp,'2026-10')).holi,1000);
});

test('failed batch writes neither payroll confirmation nor exclusion metadata',async()=>{
  const {context:c,records,setFailure}=environment();
  await c.openPayslip(emp.id);
  setFailure(true);
  c.console={error:()=>{}};
  await c.confirmPayslip52();
  assert.equal(records.payslips.length,0);
  assert.equal(records.workConfirm.length,0);
});

test('an old confirmed document alone does not create payroll history without work or payment',async()=>{
  const employee={...emp,holidayRate:0,resigned:true};
  const {context:c,records}=environment(employee,{holiRateVal:50568,weekCntVal:1,bonus:0,etc:0,confirmed:true});
  records.workHours=[];
  const before=JSON.stringify(records.payslips);
  const pay=await c.calcEmpPay(employee,'2026-10');
  assert.equal(pay.h,0);assert.equal(pay.net,0);assert.equal(pay.hasData,false);
  assert.equal(JSON.stringify(records.payslips),before);
});

test('bonus-only and adjustment-only payslips remain visible even without work records',async()=>{
  const employee={...emp,holidayRate:0};
  for(const amounts of [{bonus:500,etc:0},{bonus:0,etc:200},{bonus:0,etc:-200}]){
    const {context:c,records}=environment(employee,{holiRateVal:0,weekCntVal:0,...amounts,confirmed:true});
    records.workHours=[];
    assert.equal((await c.calcEmpPay(employee,'2026-10')).hasData,true);
  }
});

test('actual work remains a payroll record even when the hourly rate and resulting payment are zero',async()=>{
  const employee={...emp,rate:0,holidayRate:0};
  const {context:c}=environment(employee);
  const pay=await c.calcEmpPay(employee,'2026-10');
  assert.equal(pay.net,0);assert.ok(pay.h>0);assert.equal(pay.hasData,true);
});

test('explicit historical payslip stays bound to its month for save, confirm and release',async()=>{
  const {context:c,records}=environment();
  records.payslips.push({id:'december',cafeId:'cafe',empId:emp.id,period:'2026-12',confirmed:true,bonus:777});
  const december=JSON.stringify(records.payslips[0]);
  c.payM=11;
  await c.openPayslip(emp.id,{period:'2026-10'});
  assert.match(c.document.getElementById('psPeriod').textContent,/2026년 10월/);
  c.payM=8;
  assert.equal(c.getPayslipSaveData().period,'2026-10');
  await c.confirmPayslip52();
  assert.equal(records.payslips.find(row=>row.period==='2026-10').confirmed,true);
  await c.confirmPayslip52();
  assert.equal(records.payslips.find(row=>row.period==='2026-10').confirmed,false);
  assert.equal(JSON.stringify(records.payslips.find(row=>row.id==='december')),december);
  assert.equal(records.workConfirm[0].period,'2026-10');
});

test('direct card confirmation and release affect only the explicitly selected month',async()=>{
  const {context:c,records}=environment();
  c.payM=10;
  records.payslips.push({id:'december',cafeId:'cafe',empId:emp.id,period:'2026-12',confirmed:true,bonus:777});
  const december=JSON.stringify(records.payslips[0]);
  await c.confirmPayFromCard54(emp.id,'2026-11');
  assert.equal(records.payslips.find(row=>row.period==='2026-11').confirmed,true);
  await c.confirmPayFromCard54(emp.id,'2026-11');
  assert.equal(records.payslips.find(row=>row.period==='2026-11').confirmed,false);
  assert.equal(JSON.stringify(records.payslips.find(row=>row.id==='december')),december);
  assert.ok(records.workConfirm.every(row=>row.period==='2026-11'));
});

test('stale card callbacks and a changed month during an async lookup cannot confirm anything',async()=>{
  const {context:c,writes,setGetHook}=environment();
  c.payM=10;
  await c.confirmPayFromCard54(emp.id,'2026-12');
  assert.equal(writes.length,0);
  setGetHook(({name})=>{if(name==='payslips')c.payM=11;});
  await c.confirmPayFromCard54(emp.id,'2026-11');
  assert.equal(writes.length,0);
});

test('a confirmation payload for another period is rejected before any write',async()=>{
  const {context:c,writes}=environment();
  c.console={error:()=>{}};
  assert.equal(await c.setPayrollConfirmation(emp.id,'2026-11',true,{empId:emp.id,cafeId:'cafe',period:'2026-12'}),false);
  assert.equal(writes.length,0);
});

test('a slow old payslip response cannot overwrite the month opened more recently',async()=>{
  const {context:c,element,records,setGetHook}=environment();
  records.workHours.push({id:'nov',cafeId:'cafe',empId:emp.id,period:'2026-11',day:1,workMin:180});
  let release,started,blockedOnce=false;
  const blocked=new Promise(resolve=>{release=resolve;});
  const waiting=new Promise(resolve=>{started=resolve;});
  setGetHook(async({name,filters})=>{
    if(!blockedOnce&&name==='workHours'&&filters.some(([key,value])=>key==='period'&&value==='2026-10')){blockedOnce=true;started();await blocked;}
  });
  const old=c.openPayslip(emp.id,{period:'2026-10'});
  await waiting;
  await c.openPayslip(emp.id,{period:'2026-11'});
  release();
  assert.equal(await old,false);
  assert.match(element('psPeriod').textContent,/2026년 11월/);
  assert.equal(element('psHours').textContent,'3.00시간');
  assert.equal(c.getPayslipSaveData().period,'2026-11');
});

test('work-status entry accepts selected month, preserves payroll selection on return and keeps default entry current',()=>{
  const {context:c}=environment();
  c.currentWorkerEmp={...emp};c.hasWorkerSession=()=>true;
  c.initWkTimeSelects=()=>{};c.loadWorkHours=()=>{};c.loadConfirmStatus=()=>{};
  c.getComputedStyle=()=>({getPropertyValue:()=>''});
  c.showScreen=id=>{c.screen=id;};
  vm.runInContext(part(html,'function enterWorkerInput(','function loadWorkHours('),c);
  vm.runInContext(part(html,'function goWorkerBack(','function isMaster('),c);
  vm.runInContext(part(fixes,'  function openEmpWorkStatus52(','  function installPayListPatch52('),c);
  c.payM=10;c.openEmpWorkStatus52(emp.id,'2026-11');
  assert.equal(c.wkY,2026);assert.equal(c.wkM,10);
  c.goWorkerBack();assert.equal(c.screen,'scPayManage');assert.equal(c.payM,10);
  c.enterWorkerInput();
  const now=new Date();assert.equal(c.wkY,now.getFullYear());assert.equal(c.wkM,now.getMonth());
});

test('payroll-management and monthly-table selections are independent across year boundaries',()=>{
  const {context:c,element}=environment();
  let active='scPayManage';
  c.document.getElementById=id=>{const el=element(id);el.classList={contains:()=>id===active};return el;};
  c.MONTHS=Array.from({length:12},(_,index)=>`${index+1}월`);
  c.renderPayEmpList=()=>{};c.renderPayTable=()=>{};
  c.payY=2027;c.payM=0;c.payTableY=2026;c.payTableM=11;
  c.changePayMonth(-1);assert.equal(c.getPayManageMonth().period,'2026-12');
  c.changePayMonth(1);assert.equal(c.getPayManageMonth().period,'2027-01');
  active='scPayTable';c.changePayMonth(-1);
  assert.equal(c.getPayTableMonth().period,'2026-11');
  assert.equal(c.getPayManageMonth().period,'2027-01');
});

test('inline scripts parse and service worker precaches both versioned payroll scripts',()=>{
  for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(match[1].trim())new vm.Script(match[1]);
  const sw=fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8');
  const release=JSON.parse(fs.readFileSync(path.join(__dirname,'../version.json'),'utf8')).version;
  assert.ok(html.includes(`<meta name="zuo-version" content="${release}">`));
  assert.ok(sw.includes(`const CACHE='zuo-${release}'`));
  for(const name of ['zuo-payroll.js','zuo-fixes.js','zuo-version.js']){
    const version=html.match(new RegExp(name.replace('.','\\.')+'\\?v=([^"\\s]+)'))[1];
    assert.equal(version,release);
    assert.ok(sw.includes(`${name}?v=${version}`));
  }
});
