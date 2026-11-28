'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {writeVpk}=require('../tools/vpk');
const {writeResource}=require('../tools/s2res');
const {steamBuildId,stockIdentity,conflicts,sha256}=require('../tools/native-compat.cjs');
const {localHudSource}=require('../tools/build.cjs');
const {locations,recover,gameinfoPlan}=require('../tools/install-recovery.cjs');
const {template,evaluate,CHECKS}=require('../tools/validate-client.cjs');
const {create,events}=require('../src/native-diagnostics.js');
const {shareReport}=require('../tools/doctor.cjs');
const {version}=require('../package.json');
function temp(run){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daa-native-'));
  try{return run(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test('identify Steam build without account fields, and recover local CRC-checked HUD source',()=>temp(dir=>{
  const steamapps=path.join(dir,'steamapps'),game=path.join(steamapps,'common','Deadlock');
  const citadel=path.join(game,'game','citadel'),stock=path.join(citadel,'pak01_dir.vpk');
  fs.mkdirSync(citadel,{recursive:true});
  const manifest=path.join(steamapps,'appmanifest_1422450.acf');
  const write=build=>fs.writeFileSync(manifest,'"AppState"\n{\n "installdir" "Deadlock"\n "buildid" "'+build+'"\n "LastOwner" "PRIVATE"\n}\n');
  const xml='<root><styles><include src="s2r://panorama/styles/hud.vcss" /></styles><CitadelHud class="WindowRoot"><Panel id="AbilitiesContainer"/></CitadelHud></root>';
  const bytes=Buffer.from(xml),header=Buffer.alloc(6);
  header.writeUInt32LE(require('node:zlib').crc32(bytes),0);
  const wrap=data=>writeResource(1,[['RED2',Buffer.from('template')],['DATA',data]]);
  writeVpk(stock,[{path:'panorama/layout/hud.vxml_c',data:wrap(Buffer.concat([header,bytes]))},
    {path:'panorama/styles/hud.vcss_c',data:wrap(Buffer.from('style'))},
    {path:'panorama/scripts/async.vts_c',data:wrap(Buffer.from('script'))}]);
  write('12345');
  const first=stockIdentity(game,'panorama/scripts/async.vts_c');
  assert.equal(first.buildId,'12345');
  assert.equal(localHudSource(game),xml);
  assert.ok(!JSON.stringify(first).includes('PRIVATE'));
  write('12346');
  const next=stockIdentity(game,'panorama/scripts/async.vts_c');
  assert.notEqual(next.fingerprint,first.fingerprint);
  assert.equal(next.stockSha256,first.stockSha256);
  fs.copyFileSync(manifest,path.join(steamapps,'appmanifest_1.acf'));
  assert.equal(steamBuildId(game),null);
}));
test('unreadable or loose HUD addons fail closed',()=>temp(dir=>{
  const game=path.join(dir,'Deadlock'),addons=path.join(game,'game','citadel','addons');
  fs.mkdirSync(path.join(addons,'panorama','styles'),{recursive:true});
  fs.writeFileSync(path.join(addons,'broken.vpk'),'bad');
  fs.writeFileSync(path.join(addons,'panorama','styles','hud.vcss_c'),'overridden');
  assert.deepEqual(conflicts(game,path.join(addons,'pak88_dir.vpk')).map(p=>p.kind).sort(),
    ['loose-hud-conflict','unreadable-addon']);
}));
function interrupted(dir){
  const game=path.join(dir,'Deadlock'),cache=path.join(dir,'cache'),filename='pak88_dir.vpk';
  const l=locations(game,filename,cache,path.join(cache,'installed.json'));
  fs.mkdirSync(path.dirname(l.target),{recursive:true});fs.mkdirSync(cache);
  fs.writeFileSync(l.gameinfo,'SearchPaths\n{\n Game citadel\n Game core\n}\n');
  const gi=gameinfoPlan(game),old=Buffer.from('old'),next=Buffer.from('new');
  const oldRecord={target:l.target,sha256:sha256(old)},nextRecord={target:l.target,sha256:sha256(next),transactionId:'new'};
  const journal={schemaVersion:1,target:l.target,recordPath:l.record,oldHash:sha256(old),nextHash:sha256(next),
    oldRecord,nextRecord,gameinfoBefore:gi.before.toString('base64'),
    gameinfoBeforeHash:sha256(gi.before),gameinfoAfterHash:sha256(gi.after)};
  fs.writeFileSync(l.journal,JSON.stringify(journal));fs.writeFileSync(l.record,JSON.stringify(oldRecord));
  fs.writeFileSync(l.previous,old);fs.writeFileSync(l.target,next);fs.writeFileSync(l.gameinfo,gi.after);
  return {game,cache,filename,l,gi,oldRecord,nextRecord};
}
test('recovery after interrupted replacement rolls back safely and is idempotent',()=>temp(dir=>{
  const {game,filename,cache,l,gi,oldRecord}=interrupted(dir);
  assert.equal(recover(game,filename,cache),'rolled-back');
  assert.equal(fs.readFileSync(l.target,'utf8'),'old');
  assert.deepEqual(fs.readFileSync(l.gameinfo),gi.before);
  assert.deepEqual(JSON.parse(fs.readFileSync(l.record,'utf8')),oldRecord);
  assert.equal(recover(game,filename,cache),null);
}));
test('recovery finalizes a committed transaction without reverting the new addon',()=>temp(dir=>{
  const {game,filename,cache,l,nextRecord,gi}=interrupted(dir);
  fs.writeFileSync(l.record,JSON.stringify(nextRecord));
  assert.equal(recover(game,filename,cache),'committed');
  assert.equal(fs.readFileSync(l.target,'utf8'),'new');
  assert.deepEqual(fs.readFileSync(l.gameinfo),gi.after);
  assert.equal(fs.existsSync(l.previous),false);
  assert.equal(fs.existsSync(l.journal),false);
}));
test('recovery never overwrites externally changed transaction files',()=>temp(dir=>{
  const {game,filename,cache,l}=interrupted(dir);
  fs.writeFileSync(l.target,'external mod');
  assert.throws(()=>recover(game,filename,cache),/changed externally/);
  assert.equal(fs.readFileSync(l.target,'utf8'),'external mod');
  assert.equal(fs.readFileSync(l.previous,'utf8'),'old');
  assert.ok(fs.existsSync(l.journal));
}));
const bound={version,buildId:'123456',gameFingerprint:'a'.repeat(64),bundleId:'b'.repeat(64),addonSha256:'c'.repeat(64),hudSource:'external-unverified'};
function observations(){
  const diagnostics=create(version,bound.gameFingerprint,bound.bundleId);
  events.forEach(e=>diagnostics.mark(e));
  return diagnostics.snapshot([{source:'souls',status:'live',detail:'PRIVATE PLAYER'}],true);
}
test('manual verification needs matching HUD evidence and never claims independent live acceptance',()=>{
  const form=template(bound);
  assert.equal(evaluate(bound,form,null).outcome,'incomplete');
  CHECKS.forEach(c=>form.checks[c.id]='pass');
  assert.equal(evaluate(bound,form,null).outcome,'incomplete');
  const hud=observations();
  hud.observations.shopClosed=0;
  assert.deepEqual(evaluate(bound,form,hud).missingHudObservations,['shop']);
  hud.observations.shopClosed=1;
  const done=evaluate(bound,form,hud);
  assert.equal(done.outcome,'user-reported-complete');
  assert.equal(done.clientValidated,false);
  assert.ok(!JSON.stringify(done).includes('PRIVATE PLAYER'));
  assert.throws(()=>evaluate(bound,form,{...hud,bundleId:'d'.repeat(64)}),/different build/);
  assert.throws(()=>evaluate(bound,{...form,addonSha256:'d'.repeat(64)},hud),/does not match/);
});
test('unsupported source must be explicit and failures cannot become success',()=>{
  const form=template(bound),hud=observations();
  CHECKS.forEach(c=>form.checks[c.id]='pass');
  form.checks.souls='unsupported';hud.observations.soulsObserved=0;
  assert.deepEqual(evaluate(bound,form,hud).unavailable,['souls']);
  form.checks.layout='fail';
  assert.equal(evaluate(bound,form,hud).outcome,'reported-failure');
  form.checks.layout='unsupported';
  assert.throws(()=>evaluate(bound,form,hud),/Invalid acceptance result/);
});
test('shared doctor and HUD snapshots exclude private details and unknown fields',()=>{
  const doctor=shareReport({healthy:true,gameFound:true,gameIdentity:{buildId:'123',fingerprint:'a'.repeat(64),path:'PRIVATE'},
    checks:[{level:'warn',code:'steam-build-unknown',message:'PRIVATE user path'}]});
  const hud=create(version,'private-path','private-token');
  hud.mark('private-event');
  const snapshot=hud.snapshot([{source:'souls',status:'private-path',detail:'PRIVATE'}],false);
  assert.equal(snapshot.gameFingerprint,null);
  assert.equal(snapshot.bundleId,null);
  assert.equal(snapshot.sources.souls,'unknown');
  assert.ok(!JSON.stringify([doctor,snapshot]).toLowerCase().includes('private'));
});
test('malformed directory trees and corrupt resource CRC are rejected',()=>temp(dir=>{
  const {readVpkIndex,extractVpkFile}=require('../tools/common');
  const file=path.join(dir,'pak01_dir.vpk');
  writeVpk(file,[{path:'panorama/layout/hud.vxml_c',data:Buffer.from('stock')}]);
  const good=fs.readFileSync(file);
  const corrupt=Buffer.from(good);corrupt[corrupt.length-1]^=1;
  fs.writeFileSync(file,corrupt);
  assert.throws(()=>extractVpkFile(file,'panorama/layout/hud.vxml_c'),/CRC mismatch/);
  fs.writeFileSync(file,good.subarray(0,30));
  assert.throws(()=>readVpkIndex(file),/VPK tree length/);
}));

test('v1.2 match context acceptance requires phase and adaptation observations',()=>{
  const form=template(bound),hud=observations();
  CHECKS.forEach(c=>form.checks[c.id]='pass');
  hud.observations.adaptiveToggled=0;
  assert.equal(evaluate(bound,form,hud).outcome,'incomplete');
  assert.deepEqual(evaluate(bound,form,hud).missingHudObservations,['match-context']);
  hud.observations.adaptiveToggled=1;
  assert.equal(evaluate(bound,form,hud).outcome,'user-reported-complete');
});
