const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {validateCatalog,readCatalog,writeCatalog,catalogScript}=require('../tools/catalog.cjs');
const {transform,normaliseStats}=require('../tools/sync-data.cjs');
const {saveCatalog}=require('../tools/sync-matchups.cjs');
function catalog(){
  return {heroes:[{id:1,name:'Hero',className:'hero_one'},{id:2,name:'Enemy',className:'hero_two'}],
    items:Array.from({length:24},(_,i)=>({id:i+1,name:'Item '+i,cost:800+i*100,slot:'weapon',shopable:true})),
    generatedAt:'2026-01-01T00:00:00.000Z'};
}
function workspace(fn){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daa-catalog-'));
  try{return fn(path.join(dir,'catalog.json'),dir);}
  finally {fs.rmSync(dir,{recursive:true,force:true});}
}
test('catalog validator rejects duplicate identities, malformed price, slot, aliases and component links',()=>{
  const mutations=[
    c=>c.heroes.push({...c.heroes[0],id:'1'}),
    c=>c.heroes[1].className='one',
    c=>c.items[0].id=true,
    c=>c.items[0].cost=0,
    c=>c.items[0].cost=8.5,
    c=>c.items[0].slot='bad',
    c=>c.items[0].shopable=false,
    c=>c.items[0].aliases=[''],
    c=>c.items.push({...c.items[0],id:'1'}),
    c=>c.items[0].components=[2],
    c=>c.items[2].components=[999],
    c=>c.items[2].components=[1,1],
    c=>c.items[2].components=[3],
    c=>c.heroStats={'8':{'1':100}},
    c=>c.heroStats={'1':{'1':-1}},
    c=>c.heroMatchups={'1':{'1':{'1':100}}},
    c=>c.heroMatchups={'1':{'2':{'999':100}}}
  ];
  for(const mutate of mutations){const c=catalog();mutate(c);assert.throws(()=>validateCatalog(c),/Invalid catalog/);}
  const c=catalog();c.items[2].components=[1];c.heroMatchups={'1':{'2':{'1':100}}};
  assert.equal(validateCatalog(c),c);
});
test('invalid update preserves the last valid snapshot byte for byte',()=>workspace((file,dir)=>{
  const c=catalog();writeCatalog(file,c);
  const before=fs.readFileSync(file);
  c.items[0].cost=-1;
  assert.throws(()=>writeCatalog(file,c),/Invalid catalog/);
  assert.deepEqual(fs.readFileSync(file),before);
  assert.deepEqual(fs.readdirSync(dir),['catalog.json']);
}));
test('atomic matchup update uses a single snapshot and rejects lost-update races',()=>workspace((file,dir)=>{
  writeCatalog(file,catalog());
  const first=readCatalog(file);
  const newData=catalog();newData.items[0].cost=2222;
  writeCatalog(file,newData);
  first.catalog.heroMatchups={'1':{'2':{'1':100}}};
  assert.throws(()=>saveCatalog(first.catalog,file,first.bytes),/changed during synchronization/);
  assert.deepEqual(readCatalog(file).catalog,newData);
  const now=readCatalog(file);
  now.catalog.heroMatchups={'1':{'2':{'1':100}}};
  saveCatalog(now.catalog,file,now.bytes);
  assert.deepEqual(readCatalog(file).catalog,now.catalog);
  assert.deepEqual(fs.readdirSync(dir),['catalog.json']);
}));
test('an interrupted or concurrent update cannot overwrite a held lock',()=>workspace(file=>{
  writeCatalog(file,catalog());
  const before=fs.readFileSync(file);
  fs.writeFileSync(file+'.lock','held');
  const c=catalog();c.items[0].cost=2222;
  assert.throws(()=>writeCatalog(file,c),{code:'EEXIST'});
  assert.deepEqual(fs.readFileSync(file),before);
  assert.equal(fs.readFileSync(file+'.lock','utf8'),'held');
}));
test('failure to rename staged snapshot preserves previous data and cleans temporary files',()=>workspace((file,dir)=>{
  writeCatalog(file,catalog());const before=fs.readFileSync(file);
  const original=fs.renameSync;fs.renameSync=()=>{throw new Error('simulated I/O failure');};
  try {
    const c=catalog();c.items[0].cost=2222;
    assert.throws(()=>writeCatalog(file,c),/simulated I\/O failure/);
  } finally {fs.renameSync=original;}
  assert.deepEqual(fs.readFileSync(file),before);
  assert.deepEqual(fs.readdirSync(dir),['catalog.json']);
}));
test('catalog values are serialized as data, not executable JavaScript',()=>{
  const c=catalog();
  c.items[0].name='"; injected=true; </script>';
  const ctx=vm.createContext({injected:false});
  vm.runInContext(catalogScript(c),ctx);
  assert.equal(ctx.injected,false);
  assert.equal(ctx.DAA_CATALOG.items[0].name,c.items[0].name);
});
test('upstream malformed identities and coercions do not enter the normalized catalog',()=>{
  const heroes=[{id:1,name:'Hero'}];
  const items=Array.from({length:24},(_,i)=>({id:i+1,name:'Item '+i,item_slot_type:'weapon',cost:800,shopable:true}));
  items.push({id:[99],name:'Invalid',item_slot_type:'weapon',cost:800,shopable:true});
  items.push({id:99,name:'Invalid',item_slot_type:'weapon',cost:true,shopable:true});
  const data=transform(heroes,items);
  assert.equal(data.items.length,24);
  items.push({...items[0]});
  assert.throws(()=>transform(heroes,items),/duplicate/);
  assert.deepEqual(normaliseStats([{bucket:[1],item_id:1,matches:999},{bucket:1,item_id:1,matches:500.5}],data),{});
});
