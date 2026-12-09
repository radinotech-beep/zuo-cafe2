const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function section(start,end){const from=html.indexOf(start),to=html.indexOf(end,from);assert.ok(from>=0&&to>from);return html.slice(from,to);}
function environment(){
  const fields={},writes=[],messages=[];
  let admin=true,accepted=true,fail=false,hold=null;
  const element=id=>fields[id]||(fields[id]={innerHTML:'',classList:{contains:()=>admin}});
  const c={cafes:[{id:'legacy',name:'Legacy',password:'pw'},{id:'visible',name:'Visible',hidden:false},{id:'hidden',name:'Hidden',hidden:true}],
    currentCafe:{id:'legacy'},currentWorkerEmp:{id:'employee'},isAdminMode:false,
    document:{getElementById:element},colorMap:{green:{light:'#eee',dark:'#111',main:'#333'}},
    escapeWorkText:value=>String(value),confirm:message=>{messages.push(message);return accepted;},showToast:()=>{},console:{error:()=>{}},
    db:{collection(name){assert.equal(name,'cafes');return {doc(id){return {async update(data){
      assert.deepEqual(Object.keys(data),['hidden']);if(hold)await hold;if(fail)throw new Error('offline');
      writes.push({name,id,data:{...data}});
    }};}};}}};
  vm.createContext(c);
  vm.runInContext(section('function renderCafeList(){','let isAdminMode='),c);
  vm.runInContext(section('const cafeVisibilityPending=','let selectedColor='),c);
  return {c,element,writes,messages,setAdmin:value=>{admin=value;},setAccepted:value=>{accepted=value;},setFailure:value=>{fail=value;},setHold:value=>{hold=value;}};
}

test('legacy and explicitly visible cafes are listed; hidden cafes remain in administrator settings',()=>{
  const {c,element}=environment();c.renderCafeList();c.renderAdminCafeList();
  assert.match(element('cafeList').innerHTML,/Legacy/);assert.match(element('cafeList').innerHTML,/Visible/);
  assert.doesNotMatch(element('cafeList').innerHTML,/Hidden/);
  assert.match(element('adminCafeList').innerHTML,/Hidden/);
  assert.match(element('adminCafeList').innerHTML,/admin-cafe-hidden-badge/);
  assert.match(element('adminCafeList').innerHTML,/숨김해제/);
});

test('hide and restore update only hidden and preserve active worker/cafe state',async()=>{
  const {c,element,writes,messages}=environment();
  const cafe=c.currentCafe,worker=c.currentWorkerEmp;
  assert.equal(await c.toggleCafeHidden('legacy'),true);
  assert.equal(writes.length,1);assert.equal(writes[0].data.hidden,true);
  assert.match(messages[0],/데이터는 그대로 유지됩니다/);
  assert.doesNotMatch(element('cafeList').innerHTML,/Legacy/);
  assert.equal(c.currentCafe,cafe);assert.equal(c.currentWorkerEmp,worker);assert.equal(c.isAdminMode,false);
  assert.equal(await c.toggleCafeHidden('legacy'),true);
  assert.equal(writes[1].data.hidden,false);assert.match(messages[1],/다시 메인 화면에 표시/);
  assert.match(element('cafeList').innerHTML,/Legacy/);
});

test('all-hidden list and empty cafe list render nonblank messages while settings retain all cafes',()=>{
  const {c,element}=environment();c.cafes.forEach(row=>{row.hidden=true;});c.renderCafeList();c.renderAdminCafeList();
  assert.match(element('cafeList').innerHTML,/표시할 매장이 없어요/);
  assert.equal((element('adminCafeList').innerHTML.match(/class="admin-cafe-item/g)||[]).length,3);
  c.cafes=[];c.renderCafeList();assert.match(element('cafeList').innerHTML,/등록된 카페가 없어요/);
});

test('cancel, missing cafe and calls outside administrator settings perform no writes',async()=>{
  const e=environment();e.setAccepted(false);assert.equal(await e.c.toggleCafeHidden('legacy'),false);
  e.setAccepted(true);assert.equal(await e.c.toggleCafeHidden('missing'),false);
  e.setAdmin(false);assert.equal(await e.c.toggleCafeHidden('legacy'),false);assert.equal(e.writes.length,0);
});

test('failed saves preserve visibility and allow retry',async()=>{
  const e=environment();e.setFailure(true);assert.equal(await e.c.toggleCafeHidden('legacy'),false);
  assert.equal(e.c.cafes[0].hidden,undefined);assert.equal(e.writes.length,0);
  e.setFailure(false);assert.equal(await e.c.toggleCafeHidden('legacy'),true);
});

test('repeated clicks during saving write once and temporarily disable the button',async()=>{
  const e=environment();let release;e.setHold(new Promise(resolve=>{release=resolve;}));
  const pending=e.c.toggleCafeHidden('legacy');
  assert.match(e.element('adminCafeList').innerHTML,/toggleCafeHidden\('legacy'\)" disabled/);
  assert.equal(await e.c.toggleCafeHidden('legacy'),false);release();await pending;assert.equal(e.writes.length,1);
});
