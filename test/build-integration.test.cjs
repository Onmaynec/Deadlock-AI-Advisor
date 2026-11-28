const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto');
const {writeVpk}=require('../tools/vpk');
const {writeResource,readBlocks}=require('../tools/s2res');
const {readVpkIndex,extractVpkFile,ROOT}=require('../tools/common');
const {build,verifyVpk,stockHud,uninstall,validRecordTarget}=require('../tools/build.cjs');
const HUD='<root><styles><include src="s2r://panorama/styles/hud.vcss" /></styles>'+
  '<CitadelHud class="WindowRoot" hittest="false"><Panel id="AbilitiesContainer"/></CitadelHud></root>';
function fakeResource(kind){
  return writeResource(1,[['RED2',Buffer.from('header:'+kind)],
    ['DATA',Buffer.from('stock resource: '+kind)]]);
}
function fixture(run){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'daa-v070-'));
  const game=path.join(base,'Deadlock'),
    citadel=path.join(game,'game','citadel'),out=path.join(base,'out'),
    cache=path.join(base,'cache'),generated=path.join(base,'generated');
  fs.mkdirSync(citadel,{recursive:true});fs.mkdirSync(generated,{recursive:true});
  const stock=path.join(citadel,'pak01_dir.vpk');
  writeVpk(stock,[
    {path:'panorama/layout/hud.vxml_c',data:fakeResource('xml')},
    {path:'panorama/styles/hud.vcss_c',data:fakeResource('css')},
    {path:'panorama/scripts/async.vts_c',data:fakeResource('script')}
  ]);
  const gameinfo=path.join(citadel,'gameinfo.gi');
  fs.writeFileSync(gameinfo,'SearchPaths\n{\n    Game citadel\n    Game core\n}\n');
  const catalog=path.join(generated,'catalog.json');
  fs.writeFileSync(catalog,JSON.stringify({
    heroes:[{id:1,name:'Test'}],
    items:Array.from({length:24},(_,i)=>({id:i+2,name:'Item '+i,slot:'spirit',cost:800,shopable:true}))
  }));
  const args={game,root:ROOT,out,cache,catalogPath:catalog,stockHudText:HUD,
    config:{gamePath:game,pakNumber:88,autoShowShop:true,hotkey:'key_backslash'}};
  return Promise.resolve().then(()=>run({...args,base,stock,citadel,gameinfo}))
    .finally(()=>fs.rmSync(base,{recursive:true,force:true}));
}
test('end-to-end: native Panorama bundle compiles, packages, extracts unchanged',()=>fixture(async a=>{
  const result=await build(a);
  assert.equal(result.installed,null);
  assert.equal(result.files,3);
  const manifest=JSON.parse(fs.readFileSync(result.manifest,'utf8'));
  assert.equal(manifest.toolVersion,require('../package.json').version);
  assert.equal(manifest.catalogSha256,crypto.createHash('sha256').update(fs.readFileSync(a.catalogPath)).digest('hex'));
  assert.equal(manifest.fileCount,3);
  assert.equal(manifest.addonSha256,
    crypto.createHash('sha256').update(fs.readFileSync(result.built)).digest('hex'));
  assert.ok(!JSON.stringify(manifest).includes(a.game),'manifest must not reveal local game path');
  assert.equal(result.scriptTemplate,'panorama/scripts/async.vts_c');
  const idx=readVpkIndex(result.built);
  assert.deepEqual([...idx].sort(),[
    'panorama/layout/hud.vxml_c',
    'panorama/scripts/deadlock_ai_advisor.vts_c',
    'panorama/styles/deadlock_ai_advisor.vcss_c'
  ]);
  const xml=readBlocks(extractVpkFile(result.built,'panorama/layout/hud.vxml_c'))
    .blocks.DATA.toString('utf8');
  assert.match(xml,/deadlock_ai_advisor\.vts_c/);
  assert.match(xml,/deadlock_ai_advisor\.vcss_c/);
  const js=readBlocks(extractVpkFile(result.built,'panorama/scripts/deadlock_ai_advisor.vts_c'))
    .blocks.DATA.toString('utf8');
  assert.ok(js.includes('"version":"'+require('../package.json').version+'"'));
  for(const key of ['DAA_PURCHASES','DAA_TELEMETRY','DAA_ROSTER','DAA_ROUTE','DAA_BLUEPRINT','DAA_MATCH','DAA_SETTINGS'])
    assert.ok(js.includes(key),'missing script section '+key);
  assert.equal(fs.existsSync(path.join(a.citadel,'addons','pak88_dir.vpk')),false);
  assert.equal(fs.readFileSync(a.gameinfo,'utf8').includes('citadel/addons'),false);
}));
test('end-to-end: own VPK can be installed, replaced and uninstalled by SHA-256',()=>fixture(async a=>{
  const first=await build({...a,install:true});
  const installed=first.installed;
  assert.ok(fs.existsSync(installed));
  assert.match(fs.readFileSync(a.gameinfo,'utf8'),/Game\s+citadel\/addons/);
  assert.ok(fs.existsSync(path.join(a.cache,'gameinfo.gi.bak')));
  const record=JSON.parse(fs.readFileSync(path.join(a.cache,'installed.json'),'utf8'));
  assert.equal(record.target,installed);
  assert.equal(record.version,require('../package.json').version);
  assert.equal(record.schemaVersion,2);
  assert.equal(record.sha256,crypto.createHash('sha256').update(fs.readFileSync(installed)).digest('hex'));
  const second=await build({...a,install:true});
  assert.equal(second.installed,first.installed);
  assert.ok(fs.existsSync(installed));
  assert.equal(uninstall({recordPath:path.join(a.cache,'installed.json')}),installed);
  assert.equal(fs.existsSync(installed),false);
  assert.ok(fs.existsSync(path.join(a.cache,'gameinfo.gi.bak')));
}));
test('foreign VPK conflict refuses to replace and does not edit gameinfo',()=>fixture(async a=>{
  const dest=path.join(a.citadel,'addons','pak88_dir.vpk');
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,'FOREIGN MOD');
  const original=fs.readFileSync(a.gameinfo,'utf8');
  await assert.rejects(()=>build({...a,install:true}),/occupied or modified/);
  assert.equal(fs.readFileSync(dest,'utf8'),'FOREIGN MOD');
  assert.equal(fs.readFileSync(a.gameinfo,'utf8'),original);
}));
test('bad HUD layout refuses compile with no game changes',()=>fixture(async a=>{
  const original=fs.readFileSync(a.gameinfo,'utf8');
  await assert.rejects(()=>build({...a,stockHudText:'<root></root>',install:true}),/Stock hud.xml/);
  assert.equal(fs.readFileSync(a.gameinfo,'utf8'),original);
  assert.equal(fs.existsSync(path.join(a.citadel,'addons','pak88_dir.vpk')),false);
}));
test('offline source cache is tied to the exact stock directory VPK digest',()=>fixture(async a=>{
  await assert.rejects(()=>stockHud(a.game,{cache:a.cache,offline:true}),/not verified/);
  fs.mkdirSync(a.cache,{recursive:true});
  fs.writeFileSync(path.join(a.cache,'stock_hud.xml'),HUD);
  const digest=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
  fs.writeFileSync(path.join(a.cache,'stock_hud_meta.json'),JSON.stringify({
    gameVpkSha256:digest(fs.readFileSync(a.stock)),xmlSha256:digest(Buffer.from(HUD)),
    source:'https://raw.githubusercontent.com/SteamTracking/GameTracking-Deadlock/master/game/citadel/pak01_dir/panorama/layout/hud.xml'
  }));
  assert.equal(await stockHud(a.game,{cache:a.cache,offline:true}),HUD);
  fs.appendFileSync(a.stock,'changed');
  await assert.rejects(()=>stockHud(a.game,{cache:a.cache,offline:true}),/not verified/);
}));
test('tampered VPK is rejected and uninstall refuses modified addon',()=>fixture(async a=>{
  const result=await build({...a,install:true});
  const file=result.installed;
  fs.appendFileSync(file,'EXTRA');
  assert.throws(()=>uninstall({recordPath:path.join(a.cache,'installed.json')}),/changed/);
  assert.ok(fs.existsSync(file));
  assert.throws(()=>verifyVpk(result.built,[{path:'panorama/layout/hud.vxml_c',
    data:Buffer.from('fake')}]),/unexpected resource count/);
}));
test('uninstall will never follow a malicious installation record to another file',()=>fixture(async a=>{
  const other=path.join(a.base,'notes.txt');
  fs.writeFileSync(other,'do not delete');
  const record=path.join(a.cache,'installed.json');
  fs.mkdirSync(a.cache,{recursive:true});
  fs.writeFileSync(record,JSON.stringify({target:other,sha256:'bad'}));
  assert.equal(validRecordTarget({target:other}),false);
  assert.throws(()=>uninstall({recordPath:record}),/Unsafe/);
  assert.equal(fs.readFileSync(other,'utf8'),'do not delete');
}));

test('build refuses a damaged or executable catalog before touching game files',()=>fixture(async a=>{
  const original=fs.readFileSync(a.gameinfo,'utf8');
  fs.writeFileSync(a.catalogPath,'var DAA_CATALOG = {}; throw new Error("unexpected");');
  await assert.rejects(()=>build({...a,install:true}),/JSON|Unexpected/);
  assert.equal(fs.readFileSync(a.gameinfo,'utf8'),original);
  assert.equal(fs.existsSync(path.join(a.citadel,'addons','pak88_dir.vpk')),false);
}));

test('v1.1 manifest binds the embedded HUD report to exact game resources and bundle',()=>fixture(async a=>{
  const {binding}=require('../tools/validate-client.cjs');
  const result=await build(a),manifest=JSON.parse(fs.readFileSync(result.manifest,'utf8'));
  const bound=binding(a.game,a.out);
  assert.equal(manifest.schemaVersion,2);
  assert.equal(manifest.clientValidated,false);
  assert.equal(bound.hudSource,'external-unverified');
  assert.match(bound.gameFingerprint,/^[a-f0-9]{64}$/);
  assert.match(bound.bundleId,/^[a-f0-9]{64}$/);
  const js=readBlocks(extractVpkFile(result.built,'panorama/scripts/deadlock_ai_advisor.vts_c')).blocks.DATA.toString('utf8');
  assert.ok(js.includes('"bundleId":"'+bound.bundleId+'"'));
  assert.ok(js.includes('"gameFingerprint":"'+bound.gameFingerprint+'"'));
  fs.appendFileSync(a.stock,'new patch');
  assert.throws(()=>binding(a.game,a.out),/Game build changed/);
}));
test('detect competing HUD override before touching game files; allow unrelated assets',()=>fixture(async a=>{
  const addons=path.join(a.citadel,'addons');
  fs.mkdirSync(addons,{recursive:true});
  const other=path.join(addons,'pak77_dir.vpk');
  writeVpk(other,[{path:'panorama/layout/hud.vxml_c',data:fakeResource('xml')}]);
  const before=fs.readFileSync(a.gameinfo);
  await assert.rejects(()=>build({...a,install:true}),/Conflicting or unreadable HUD addons/);
  assert.deepEqual(fs.readFileSync(a.gameinfo),before);
  assert.equal(fs.existsSync(path.join(a.cache,'install-transaction.json')),false);
  writeVpk(other,[{path:'materials/foo.vmat_c',data:Buffer.from('unrelated')}]);
  const result=await build({...a,install:true});
  assert.ok(fs.existsSync(result.installed));
  assert.ok(fs.existsSync(other));
}));
test('a failed first install restores gameinfo and leaves no owned VPK or record',()=>fixture(async a=>{
  const before=fs.readFileSync(a.gameinfo);
  const original=fs.renameSync;
  const target=path.join(a.citadel,'addons','pak88_dir.vpk');
  fs.renameSync=function(from,to){
    if(to===target&&from===target+'.daa-next')throw new Error('simulated Windows file lock');
    return original.apply(this,arguments);
  };
  try{await assert.rejects(()=>build({...a,install:true}),/simulated Windows file lock/);}
  finally{fs.renameSync=original;}
  assert.deepEqual(fs.readFileSync(a.gameinfo),before);
  for(const file of [target,target+'.daa-next',target+'.daa-previous',
    path.join(a.cache,'installed.json'),path.join(a.cache,'install-transaction.json')])
    assert.equal(fs.existsSync(file),false,file);
}));
test('a failed update restores the old VPK and tracking record',()=>fixture(async a=>{
  const first=await build({...a,install:true}),target=first.installed;
  const record=path.join(a.cache,'installed.json'),oldBytes=fs.readFileSync(target),oldRecord=fs.readFileSync(record);
  const original=fs.renameSync;
  fs.renameSync=function(from,to){
    if(to===record)throw new Error('simulated record write failure');
    return original.apply(this,arguments);
  };
  try{await assert.rejects(()=>build({...a,config:{...a.config,autoShowShop:false},install:true}),/simulated record write failure/);}
  finally{fs.renameSync=original;}
  assert.deepEqual(fs.readFileSync(target),oldBytes);
  assert.deepEqual(fs.readFileSync(record),oldRecord);
  assert.equal(fs.existsSync(path.join(a.cache,'install-transaction.json')),false);
}));
