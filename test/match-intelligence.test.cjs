'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const DAA=global.DAA=require('../src/advisor-core.js');
global.DAA_PURCHASES=require('../src/purchase-feed.js');
global.DAA_ENEMY_EVIDENCE=require('../src/enemy-item-evidence.js');
const strategy=global.DAA_STRATEGY=require('../src/strategy-engine.js');
const match=require('../src/match-intelligence.js');
const route=require('../src/purchase-route.js');
const guard=require('../src/inference-guard.js');
const catalog={heroes:[{id:1},{id:2},{id:3}],items:[
  {id:1,name:'Cheap',cost:600,slot:'weapon'},
  {id:2,name:'Upgrade',cost:3000,slot:'weapon',components:[1]},
  {id:3,name:'Healbane',cost:1200,slot:'spirit'},
  {id:4,name:'Healing Nova',cost:1200,slot:'vitality'},
  {id:5,name:'Other',cost:6000,slot:'spirit'},
  {id:6,name:'Bullet Lifesteal',cost:1200,slot:'weapon'},
  ...Array.from({length:10},(_,i)=>({id:10+i,name:'Fixture '+i,cost:800,slot:'vitality'}))
]};
const base={heroId:1,souls:2400,owned:[1],slots:9,enemyHeroIds:[2],strategy:'balanced'};
const adapt=(phase,s=base)=>({...s,matchPhase:phase,matchAdaptive:true});
const find=(rows,id)=>rows.find(r=>r.id===String(id));
test('explicit phase cycle and strict context normalization; no automatic phase inference',()=>{
  assert.equal(DAA.context(catalog,{matchPhase:['early'],matchAdaptive:'true'}).matchPhase,'unknown');
  assert.equal(DAA.context(catalog,{matchPhase:'mid',matchAdaptive:1}).matchAdaptive,false);
  assert.equal(DAA.context(catalog,{souls:90000,owned:[1,2,3],seconds:3600}).matchPhase,'unknown');
  assert.deepEqual(match.phases.map(match.nextPhase),['early','mid','late','unknown']);
  assert.equal(match.nextPhase('forged'),'unknown');
  assert.equal(match.enabled({matchAdaptive:true,matchPhase:'bad'}),false);
});
test('unknown phase or disabled adaptation preserves the existing strategy exactly',()=>{
  for(const profile of strategy.profiles) {
    const expected=strategy.rank(catalog,base,profile.id,80);
    assert.deepEqual(match.rank(catalog,adapt('unknown'),profile.id,80),expected);
    assert.deepEqual(match.rank(catalog,{...base,matchPhase:'early',matchAdaptive:false},profile.id,80),expected);
  }
});
test('early, mid and late preferences apply only to legal candidate facts and have reasons',()=>{
  const early=match.rank(catalog,adapt('early'),'balanced',80);
  assert.ok(find(early,3).matchBonus>0);
  assert.match(find(early,3).matchReason,/меньшая расчётная цена/);
  assert.equal(find(early,5).matchBonus,0);
  const mid=match.rank(catalog,adapt('mid'),'balanced',80);
  assert.equal(find(mid,2).cost,2400);
  assert.equal(find(mid,2).matchBonus,3);
  assert.match(find(mid,2).matchReason,/компонента/);
  const late=match.rank(catalog,adapt('late',{...base,owned:[1,10,11,12,13,14,15]}),'balanced',80);
  assert.equal(find(late,2).matchBonus,4);
  assert.match(find(late,2).matchReason,/сохраняет слот/);
  assert.equal(find(match.rank(catalog,adapt('late'),'balanced',80),2).matchBonus,0);
  assert.ok(!find(mid,1),'owned component itself is not a candidate');
});
test('adaptive ranking evaluates legal candidates outside the previous top-80 cutoff',()=>{
  const wide={items:[{id:1,name:'Low price',slot:'weapon',cost:600},
    ...Array.from({length:85},(_,i)=>({id:i+2,name:'Expensive '+i,slot:'weapon',cost:6000}))]};
  assert.ok(!find(DAA.recommend(wide,{},80),1));
  assert.equal(match.rank(wide,adapt('early',{}),'balanced',1)[0].id,'1');
  assert.equal(DAA.recommend(wide,{},100).length,80);
});
test('threats explain manual and item evidence separately, no signals from unattributed feed',()=>{
  const report=match.assess(catalog,{...base,enemyItemIds:[4,4,5,6,999],
    purchaseEvidence:{entries:[{id:3}]},threats:{control:true}},
    {hero:'manual',budget:'hud-observed',roster:'hud-observed'},{healing:true,control:true});
  const healing=report.threats.find(r=>r.id==='healing');
  assert.equal(healing.itemHints,2);
  assert.equal(healing.status,'manual-and-item-hint');
  assert.equal(report.threats.find(r=>r.id==='control').status,'manual');
  assert.equal(report.threats.find(r=>r.id==='bullets').status,'not-assessed');
  assert.equal(report.unmappedEnemyItems,1);
  const onlyFeed=match.assess(catalog,{purchaseEvidence:{entries:[{id:4}]}},{},{});
  assert.ok(onlyFeed.threats.every(t=>t.status==='not-assessed'));
});
test('counter bonuses use only curated matching threats in mid/late, not enemy item category',()=>{
  const input=adapt('mid',{...base,threats:{healing:true}});
  const rows=match.rank(catalog,input,'balanced',80);
  assert.equal(find(rows,3).matchBonus,1);
  assert.match(find(rows,3).matchReason,/отмеченные угрозы/);
  assert.equal(find(rows,4).matchBonus,0);
  assert.equal(find(rows,5).matchBonus,0);
  const noFlags=match.rank(catalog,adapt('mid',{...base,purchaseEvidence:{entries:[{id:4}]}}),'balanced',80);
  assert.equal(find(noFlags,3).matchBonus,0);
});
test('coverage counts actual known values, not selected mode, and inventory is always manual-partial',()=>{
  const p={hero:'hud-observed',budget:'manual',roster:'hud-observed'};
  const unknown=match.assess(catalog,{heroId:99,souls:null,enemyHeroIds:[999]},p,{});
  assert.equal(unknown.knownFields,0);
  assert.equal(unknown.sources.budget,'unknown');
  assert.equal(unknown.sources.inventory,'manual-partial');
  const partial=match.assess(catalog,{...base,souls:0,matchPhase:'mid'},p,{});
  assert.equal(partial.knownFields,4);
  assert.equal(partial.totalFields,4);
  assert.equal(partial.sources.budget,'manual');
  assert.equal(partial.sources.phase,'manual');
  assert.equal(partial.sources.slotCapacity,'manual');
  assert.equal(match.assess(catalog,base,{hero:'forged'},{}).sources.hero,'unknown');
});
test('adaptive ranking and comparison preserve canonical costs, affordability, pins and all legality',()=>{
  const input=adapt('late',{...base,souls:0,owned:[1,10,11,12,13,14,15,16,17],pinned:[2]});
  const rows=match.rank(catalog,input,'survival',80);
  assert.deepEqual(rows.map(r=>r.id),['2']);
  assert.equal(rows[0].cost,2400);
  assert.equal(rows[0].componentId,'1');
  assert.equal(rows[0].affordable,false);
  assert.equal(rows[0].pinned,true);
  assert.equal(match.compare(catalog,input).profiles[0].affordable,null);
  const unknown={...input,souls:null};
  assert.equal(match.rank(catalog,unknown,'balanced',1)[0].affordable,null);
  assert.deepEqual(match.rank(catalog,{...input,owned:[...input.owned,18]},'balanced',80),[]);
  const pinned=match.rank(catalog,adapt('early',{...base,pinned:[5]}),'budget',1);
  assert.equal(pinned[0].id,'5');
});
test('comparison and route use the same adaptive strategy without inventing souls or mutating state',()=>{
  const input=adapt('mid',{...base,souls:3300});
  const original=JSON.stringify(input);
  const ranker=(cat,s,n)=>match.rank(cat,s,s.strategy,n);
  const comparison=match.compare(catalog,input);
  assert.equal(comparison.profiles.find(p=>p.id==='balanced').first.id,ranker(catalog,input,1)[0].id);
  const plan=route.run(catalog,input,3,ranker);
  assert.ok(plan.steps.length);
  assert.equal(plan.spent+plan.remaining,input.souls);
  assert.ok(plan.steps.every(step=>step.remaining>=0));
  assert.equal(JSON.stringify(input),original);
  assert.equal(route.run(catalog,{...input,souls:null},3,ranker).status,'unknown-budget');
  const full=route.run(catalog,{...input,owned:[1,10,11,12,13,14,15,16,17]},3,ranker);
  assert.equal(full.steps[0].id,'2');
  assert.equal(full.steps[0].componentId,'1');
  assert.match(full.steps[0].matchReason,/компонента/);
});
test('phase and adaptive mode invalidate future model proposals and cached contexts',()=>{
  const s=adapt('early');
  const p={version:1,context:guard.contextSignature(s),item_ids:[2]};
  assert.equal(guard.validate(catalog,s,p).ok,true);
  assert.equal(guard.validate(catalog,{...s,matchPhase:'mid'},p).reason,'stale-context');
  assert.equal(guard.validate(catalog,{...s,matchAdaptive:false},p).reason,'stale-context');
  assert.notEqual(guard.contextSignature(s),guard.contextSignature({...s,sessionEpoch:1}));
});
