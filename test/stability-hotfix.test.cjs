const {test}=require('node:test');
const assert=require('node:assert/strict');
const DAA=global.DAA=require('../src/advisor-core.js');
const inventory=require('../src/inventory-state.js');
const route=require('../src/purchase-route.js');
const strategy=require('../src/strategy-engine.js');
const guard=require('../src/inference-guard.js');

const catalog={heroes:[{id:1},{id:2}],items:[
  ...Array.from({length:15},(_,i)=>({id:i+1,name:'Item '+i,slot:'weapon',cost:800,shopable:true})),
  {id:20,name:'Upgrade',slot:'weapon',cost:3200,components:[1],shopable:true}
]};

test('all consumers agree on budget, including invalid coercions and out-of-range values',()=>{
  for(const souls of [null,undefined,true,false,[],[1000],{},' ','1e3','0x100',-1,1.5,Infinity,100000000]){
    const state={souls};
    assert.equal(DAA.plan(catalog,state).available,null);
    assert.equal(strategy.knownSouls(souls),null);
    assert.equal(route.run(catalog,state).status,'unknown-budget');
    assert.ok(DAA.recommend(catalog,state).every(x=>x.affordable===null));
  }
  for(const souls of [0,'0',800,'800',99999999]){
    const state={souls};
    assert.equal(DAA.plan(catalog,state).available,Number(souls));
    assert.equal(strategy.knownSouls(souls),Number(souls));
    assert.equal(route.run(catalog,state).balance,Number(souls));
  }
});
test('missing slots default to nine everywhere; full inventory permits only a valid upgrade',()=>{
  const state={souls:10000,owned:Array.from({length:9},(_,i)=>i+1)};
  const plan=DAA.plan(catalog,state);
  assert.equal(plan.slotLimit,9);
  assert.equal(plan.freeSlots,0);
  assert.deepEqual(plan.items.map(i=>i.id),['20']);
  assert.deepEqual(strategy.rank(catalog,state,'budget').map(i=>i.id),['20']);
  assert.equal(route.run(catalog,state).steps[0].id,'20');
  assert.equal(inventory.mark(catalog,state.owned,10).ok,false);
});
test('over-capacity state blocks purchases entirely but still allows removal',()=>{
  const state={souls:10000,slots:9,owned:Array.from({length:10},(_,i)=>i+1)};
  assert.deepEqual(DAA.plan(catalog,state).items,[]);
  assert.deepEqual(strategy.rank(catalog,state,'balanced'),[]);
  assert.equal(route.run(catalog,state).status,'invalid-inventory');
  assert.equal(inventory.mark(catalog,state.owned,20,9).error,'full-inventory');
  assert.equal(inventory.remove(catalog,state.owned,10).owned.length,9);
});
test('undo cannot overflow capacity and preserves history for retry',()=>{
  const full=Array.from({length:10},(_,i)=>i+1),owned=full.slice(0,9),history=[full];
  const blocked=inventory.undo(catalog,history,owned,9);
  assert.equal(blocked.ok,false);
  assert.equal(blocked.error,'full-inventory');
  assert.deepEqual(blocked.owned,owned.map(String));
  assert.deepEqual(blocked.history,history);
  const successful=inventory.undo(catalog,blocked.history,blocked.owned,10);
  assert.equal(successful.ok,true);
  assert.deepEqual(successful.owned,full.map(String));
});
test('malformed context cannot inject unknown IDs, phantom slots or duplicate matchup bonuses',()=>{
  const input={heroId:1,enemyHeroIds:[1,2,'2',999,[2]],owned:[1,'1',true,[2],999],
    pinned:[1,2,'2',3,4,5,6,7],enemyItemIds:[20,20,999],threats:{healing:'true',control:true},slots:[],strategy:{}};
  const state=DAA.context(catalog,input);
  assert.deepEqual(state.enemyHeroIds,['2']);
  assert.deepEqual(state.owned,['1']);
  assert.deepEqual(state.pinned,['2','3','4','5','6']);
  assert.deepEqual(state.enemyItemIds,['20']);
  assert.equal(state.slots,9);assert.equal(state.strategy,'balanced');
  assert.equal(state.threats.healing,false);assert.equal(state.threats.control,true);
  assert.doesNotThrow(()=>DAA.recommend(catalog,{owned:{},pinned:4,enemyHeroIds:'2',souls:[]}));
  const good={heroId:1,enemyHeroIds:[2]},repeated={heroId:1,enemyHeroIds:[2,2,2]};
  assert.deepEqual(DAA.recommend(catalog,good),DAA.recommend(catalog,repeated));
});
test('inference context uses the same validated numeric representation and stable ID sets',()=>{
  const first={heroId:1,souls:'800',slots:9,owned:[2,1,1],enemyHeroIds:[3,2,2],pinned:[5,4]};
  const second={heroId:'1',souls:800,owned:['1','2'],enemyHeroIds:[2,3],pinned:[5,4]};
  assert.equal(guard.contextSignature(first),guard.contextSignature(second));
  assert.notEqual(guard.contextSignature(first),guard.contextSignature({...second,pinned:[4,5]}));
  assert.notEqual(guard.contextSignature(first),guard.contextSignature({...second,sessionEpoch:1}));
});
test('strategy comparison computes the shared baseline only once',()=>{
  const original=DAA.recommend;
  let calls=0;
  DAA.recommend=(...args)=>{calls++;return original(...args);};
  try {assert.equal(strategy.compare(catalog,{souls:1000}).profiles.length,4);assert.equal(calls,1);}
  finally {DAA.recommend=original;}
});
