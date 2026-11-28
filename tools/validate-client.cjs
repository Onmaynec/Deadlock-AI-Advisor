'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {version}=require('../package.json');
const {ROOT,CACHE,OUT,findGamePath}=require('./common');
const {config}=require('./build.cjs');
const {stockIdentity,hashFile}=require('./native-compat.cjs');
const {inspect,shareReport}=require('./doctor.cjs');
const {atomicWrite}=require('./install-recovery.cjs');
const {events}=require('../src/native-diagnostics.js');
const CHECKS=[
  {id:'launch',description:'Клиент запускается и входит в приватную разрешённую среду'},
  {id:'layout',description:'HUD читаем, не перекрывает критические элементы; нет ошибок Panorama'},
  {id:'hotkey',description:'Хоткей открывает и закрывает панель'},
  {id:'shop',description:'Магазин открывает и закрывает панель при включённой настройке'},
  {id:'hero',description:'Герой определяется правильно; при отсутствии источника ручной режим безопасен',optionalSource:true},
  {id:'souls',description:'Изменения душ соответствуют HUD; при недоступности баланс не выдумывается',optionalSource:true},
  {id:'roster',description:'Видимый состав соответствует HUD; при недоступности работает ручной режим',optionalSource:true},
  {id:'blueprint',description:'Вставка, проверка и применение кода не меняют фактический игровой инвентарь'},
  {id:'clipboard',description:'Копирование проверено в реальном клиенте или доступен ручной Ctrl+C',optionalSource:true},
  {id:'match-context',description:'Ручная фаза и адаптация меняют объяснения; Новый матч очищает фазу'},
  {id:'rollback',description:'После удаления VPK и штатной проверки файлов клиент запускается'}
];
const validHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function binding(game,output=OUT) {
  const m=JSON.parse(fs.readFileSync(path.join(output,'build_manifest.json'),'utf8'));
  if(m.schemaVersion!==2||m.toolVersion!==version||!m.gameIdentity||
      !validHash(m.bundleId)||!validHash(m.addonSha256)||!/^pak\d{2}_dir\.vpk$/.test(m.addonFile))
    throw new Error('Build a current v1.1+ addon first');
  const identity=stockIdentity(game,m.scriptTemplate);
  if(identity.fingerprint!==m.gameIdentity.fingerprint)throw new Error('Game build changed; repeat acceptance for a rebuilt addon');
  if(hashFile(path.join(output,m.addonFile))!==m.addonSha256)throw new Error('Built addon digest mismatch');
  return {version,buildId:identity.buildId,gameFingerprint:identity.fingerprint,
    bundleId:m.bundleId,addonSha256:m.addonSha256,hudSource:m.hudSource==='local-stock-data'?'local-stock-data':'external-unverified'};
}
function template(bound) {
  return {schemaVersion:1,...bound,checks:Object.fromEntries(CHECKS.map(c=>[c.id,'not-tested']))};
}
function cleanHud(raw,bound) {
  if(!raw||raw.schemaVersion!==1||raw.version!==bound.version||raw.gameFingerprint!==bound.gameFingerprint||raw.bundleId!==bound.bundleId)
    throw new Error('HUD report belongs to a different build');
  const observations={};
  for(const event of events) {
    const count=raw.observations&&raw.observations[event];
    if(!Number.isInteger(count)||count<0||count>999999)throw new Error('Invalid HUD counter: '+event);
    observations[event]=count;
  }
  const sources={};
  const statuses=['not-tested','missing','invalid','unavailable','pending','live','error','empty','unreadable','unreliable','confirming','observed','unmapped','unknown'];
  for(const name of ['souls','roster','purchases']) {
    const status=raw.sources&&raw.sources[name];
    if(!statuses.includes(status))throw new Error('Invalid HUD source status');
    sources[name]=status;
  }
  if(typeof raw.clipboardAvailable!=='boolean')throw new Error('Invalid clipboard status');
  return {observations,sources,clipboardAvailable:raw.clipboardAvailable};
}
function evaluate(bound,attestation,hud) {
  if(!attestation||attestation.schemaVersion!==1||
     ['version','gameFingerprint','bundleId','addonSha256','buildId'].some(k=>attestation[k]!==bound[k]))
    throw new Error('Acceptance form does not match the current build');
  const checks={};
  for(const c of CHECKS) {
    const value=attestation.checks&&attestation.checks[c.id];
    if(!['pass','fail','not-tested',...(c.optionalSource?['unsupported']:[])].includes(value))
      throw new Error('Invalid acceptance result: '+c.id);
    checks[c.id]=value;
  }
  const observed=hud?cleanHud(hud,bound):null;
  const absent=[];
  if(observed) {
    const o=observed.observations;
    for(const [id,requirements] of Object.entries({
      launch:['uiCreated'],hotkey:['hotkeyRegistered','hotkeyInvoked'],shop:['shopOpened','shopClosed'],
      hero:['heroObserved'],souls:['soulsObserved'],roster:['rosterObserved'],
      blueprint:['textEntryChanged','blueprintValidated','blueprintApplied'],'match-context':['phaseSelected','adaptiveToggled']}))
      if(checks[id]==='pass'&&requirements.some(r=>!o[r]))absent.push(id);
    if(checks.clipboard==='pass'&&observed.clipboardAvailable&&!o.clipboardRequested)absent.push('clipboard');
  }
  const failed=Object.keys(checks).filter(k=>checks[k]==='fail'),pending=Object.keys(checks).filter(k=>checks[k]==='not-tested');
  const unavailable=Object.keys(checks).filter(k=>checks[k]==='unsupported');
  const outcome=failed.length?'reported-failure':pending.length||!observed||absent.length?'incomplete':'user-reported-complete';
  return {schemaVersion:1,...bound,checks,observed,failed,pending,unavailable,missingHudObservations:absent,
    outcome,clientValidated:false,warning:'User-attested evidence, not independently verified in a running game'};
}
function readEvidence(file) {
  const bytes=fs.readFileSync(file);
  if(bytes.length>64*1024)throw new Error('Evidence file too large');
  const text=bytes.toString('utf8').replace(/^\uFEFF/,'').trim().replace(/^\[DAA_DIAG\]\s*/,'');
  return JSON.parse(text);
}
function main() {
  const cfg=config(),game=findGamePath(cfg);
  if(!game)throw new Error('Deadlock not found; launch/acceptance is unavailable');
  const bound=binding(game);
  const args=process.argv.slice(2),get=flag=>args.includes(flag)?args[args.indexOf(flag)+1]:null;
  if(args.includes('--prepare')) {
    const doctor=inspect({config:cfg});
    const record=JSON.parse(fs.readFileSync(path.join(CACHE,'installed.json'),'utf8'));
    if(!doctor.healthy||!doctor.installedVerified||!doctor.checks.some(c=>c.code==='addons-mounted'&&c.level==='ok')||record.sha256!==bound.addonSha256||
      !record.gameIdentity||record.gameIdentity.fingerprint!==bound.gameFingerprint)
      throw new Error('Install the matching addon and resolve doctor errors before preparing acceptance');
    const file=path.join(OUT,'native-acceptance.json');
    if(fs.existsSync(file))throw new Error('Acceptance form already exists; archive it before preparing another');
    atomicWrite(file,JSON.stringify(template(bound),null,2));
    console.log('Created out/native-acceptance.json. See docs/NATIVE_CLIENT_VALIDATION.md.');
    return;
  }
  if(args.includes('--submit')) {
    const evidence=get('--submit'),hud=get('--hud');
    if(!evidence)throw new Error('Specify acceptance form path');
    const result=evaluate(bound,readEvidence(evidence),hud?readEvidence(hud):null);
    const file=path.join(OUT,'native-validation-report.json');
    atomicWrite(file,JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));
    if(result.outcome!=='user-reported-complete')process.exitCode=1;
    return;
  }
  console.log(JSON.stringify({...bound,doctor:shareReport(inspect({config:cfg})),checks:CHECKS,clientValidated:false},null,2));
}
if(require.main===module){try{main();}catch(e){console.error('Validation error:',e.message);process.exitCode=1;}}
module.exports={CHECKS,binding,template,evaluate,cleanHud,readEvidence};
