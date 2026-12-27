'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');
const {extract,html:reference}=require('../../vault/tests/source.cjs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function fixture(overrides={},fail=false){
  const values={empName:'가상신입',empType:'정규직',empPhone:'',empRrn:'000101-3000000',empAddr:'가상 주소',empBank:'가상은행',empAcct:'001-002',empRate:'11000',empHoliRate:'',empPw:'synthetic-only',...overrides};
  const fields=Object.fromEntries(Object.entries(values).map(([id,value])=>[id,{value,closest(){return this;}}]));
  fields.empAddTitle={};fields.empPrivateLink={};
  const committed=[],alerts=[],opened=[];let commits=0,updates=[],release;
  const c=vm.createContext({document:{getElementById:id=>fields[id]},alert:message=>alerts.push(message),showScreen(){},currentCafe:{id:'가상 매장&'},employees:[{id:'fictional',name:'가상신입'}],Date,
    firebase:{firestore:{FieldValue:{serverTimestamp:()=> 'server-time'}}},
    window:{open:(...args)=>opened.push(args)},getPayTableMonth:()=>({period:'2026-12'}),
    db:{collection:name=>({doc:(id='new-id')=>({id,collection:name,update:async data=>updates.push(data)})}),batch(){const staged=[];return {set(ref,data){staged.push({ref,data});},async commit(){commits++;await new Promise(resolve=>{release=resolve;});if(fail)throw new Error('synthetic');committed.push(...staged);}};}}
  });
  vm.runInContext('let editingEmpId=null,savingEmp=false;'+['empPrivateFields','setupEmpAdd','setupEmpEdit','saveEmp','openEmployeeInfo','exportExcel','exportBankTransferExcel','exportDailyExcel'].map(n=>extract(n,html)).join('\n'),c);
  return {c,fields,committed,alerts,opened,get commits(){return commits;},get updates(){return updates;},release:()=>release?.()};
}
test('new registration is one atomic batch; duplicate click saves once; fields and defaults preserved',async()=>{
  const f=fixture();const first=f.c.saveEmp();await f.c.saveEmp();assert.equal(f.commits,1);f.release();await first;
  assert.equal(f.committed.length,2);const [emp,secret]=f.committed;
  for(const key of ['rrn','acct','bank','addr'])assert.ok(!Object.hasOwn(emp.data,key));
  assert.equal(emp.ref.id,secret.ref.id);assert.equal(emp.data.cafeId,'가상 매장&');assert.equal(emp.data.holidayRate,null);assert.equal(emp.data.rate,11000);assert.ok(emp.data.createdAt>0);
  assert.deepEqual(JSON.parse(JSON.stringify(secret.data)),{rrn:'0001013000000',acct:'001-002',bank:'가상은행',addr:'가상 주소',payeeName:'가상신입',updatedAt:'server-time'});
  assert.equal(f.fields.empName.value,'');assert.equal(f.fields.empAcct.value,'');
});
test('all blank fields skip vault and invalid inputs perform zero writes',async()=>{
  const f=fixture({empRrn:'',empAcct:'',empBank:'',empAddr:''});const p=f.c.saveEmp();f.release();await p;assert.equal(f.committed.length,1);
  for(const patch of [{empRrn:'123'},{empRrn:'000101--3000000'},{empAcct:'---'},{empAcct:'1'.repeat(41)},{empAcct:'1+2'},{empBank:'가'.repeat(101)},{empAddr:'가'.repeat(501)},{empName:'가'.repeat(101)},{empPw:''}]){
    const bad=fixture(patch);await bad.c.saveEmp();assert.equal(bad.commits,0);assert.equal(bad.committed.length,0);assert.equal(bad.alerts.length,1);
  }
});
test('remaining registration data matches the original saveEmp',async()=>{
  for(const patch of [{},{empType:'프리랜서',empRate:'',empHoliRate:'0',empPhone:'  synthetic  '},{empHoliRate:'12000'}]){
    const current=fixture(patch),original=fixture(patch);let expected;
    original.c.db={collection:()=>({add:async data=>{expected=data;}})};
    vm.runInContext(extract('saveEmp',reference),original.c);await original.c.saveEmp();
    const pending=current.c.saveEmp();current.release();await pending;
    const actual=JSON.parse(JSON.stringify(current.committed[0].data));expected=JSON.parse(JSON.stringify(expected));
    for(const key of ['rrn','acct','bank','addr'])delete expected[key];
    assert.equal(typeof actual.createdAt,'number');delete actual.createdAt;delete expected.createdAt;
    assert.deepEqual(actual,expected);
  }
});
test('failure commits neither document and preserves inputs; retry works',async()=>{
  const f=fixture({},true);const p=f.c.saveEmp();f.release();await p;assert.equal(f.committed.length,0);assert.equal(f.fields.empName.value,'가상신입');assert.equal(f.alerts.length,1);
  const retry=f.c.saveEmp();assert.equal(f.commits,2);f.release();await retry;
});
test('edit hides private inputs, opens encoded URL and never writes private fields',async()=>{
  const f=fixture();f.c.setupEmpEdit('fictional');for(const id of ['empRrn','empAddr','empBank'])assert.equal(f.fields[id].hidden,true);
  assert.equal(f.fields.empPrivateLink.hidden,false);await f.c.saveEmp();assert.equal(f.updates.length,1);for(const key of ['rrn','acct','bank','addr'])assert.ok(!Object.hasOwn(f.updates[0],key));
  f.c.setupEmpEdit('fictional');f.c.openEmployeeInfo('edit');f.c.exportExcel();f.c.exportBankTransferExcel();f.c.exportDailyExcel();
  for(const [i,kind] of ['edit','pay','bank','tax'].entries()){
    const [url,target,features]=f.opened[i];assert.equal(url,'https://cafe-schdule.firebaseapp.com/index.html#do='+kind+'&cafe='+encodeURIComponent('가상 매장&')+'&'+(kind==='edit'?'emp=fictional':'month=2026-12'));assert.equal(target,'_blank');assert.equal(features,'noopener');
  }
});
test('all existing calculation, payslip and birthday functions remain byte identical',()=>{
  const changed=new Set(['setupEmpAdd','setupEmpEdit','saveEmp','exportExcel','exportBankTransferExcel','exportDailyExcel']);
  for(const match of reference.matchAll(/^(?:async )?function (\w+)\(/gm)){
    if(changed.has(match[1]))continue;
    assert.equal(extract(match[1],html),extract(match[1],reference),match[1]);
  }
});
