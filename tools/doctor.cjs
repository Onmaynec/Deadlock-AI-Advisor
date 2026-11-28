'use strict';
// Read-only installation doctor. Does not download, edit, install or remove anything.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {version}=require('../package.json');
const {readCatalog}=require('./catalog.cjs');
const {ROOT,CACHE,OUT,findGamePath,readVpkIndex} = require('./common');
const {stockIdentity,conflicts}=require('./native-compat.cjs');
const {chooseScriptTemplate}=require('./build.cjs');
function hash(file) {return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function inspect(args={}) {
  const root=args.root||ROOT, cache=args.cache||CACHE, out=args.out||OUT;
  const cfg=args.config||{};
  const results=[];
  let identity=null,manifest=null,installedVerified=false;
  const add=(level,code,message)=>results.push({level,code,message});
  const pak=Number(cfg.pakNumber==null?88:cfg.pakNumber);
  if(!Number.isInteger(pak)||pak<1||pak>99) {
    add('error','invalid-slot','pakNumber должен быть целым числом от 1 до 99');
    return {healthy:false,checks:results,gameFound:false,version};
  }
  const filename='pak'+String(pak).padStart(2,'0')+'_dir.vpk';
  const game=args.gamePath!==undefined?args.gamePath:findGamePath(cfg);
  if(!game) {
    add('error','game-not-found','Deadlock не найдена: укажи gamePath в config.json');
    return {healthy:false,checks:results,gameFound:false,version};
  }
  const citadel=path.join(game,'game','citadel');
  const stock=path.join(citadel,'pak01_dir.vpk');
  const gi=path.join(citadel,'gameinfo.gi');
  const target=path.join(citadel,'addons',filename);
  const built=path.join(out,filename);
  const recordFile=path.join(cache,'installed.json');
  const manifestFile=path.join(out,'build_manifest.json');
  const hudCacheMeta=path.join(cache,'stock_hud_meta.json');
  const hudCacheFile=path.join(cache,'stock_hud.xml');
  const catalogFile=path.join(root,'generated','catalog.json');
  if(!fs.existsSync(stock)) add('error','stock-vpk-missing','Нет базового pak01_dir.vpk');
  else {
    try {
      const idx=readVpkIndex(stock);
      const essentials=['panorama/layout/hud.vxml_c','panorama/styles/hud.vcss_c'];
      essentials.forEach(k=>{
        if(!idx.has(k)) add('error','game-resource-missing','Базовый ресурс отсутствует: '+k);
      });
      if(!Array.from(idx).some(k=>/^panorama\/scripts\/.+\.v(ts|js)_c$/.test(k)))
        add('error','script-template-missing','Не найден совместимый шаблон Panorama-скрипта');
      else {
        add('ok','stock-vpk-index','Стандартные ресурсы Panorama обнаружены');
        try {
          identity=stockIdentity(game,chooseScriptTemplate(stock,idx).source);
          add('ok','stock-fingerprint','Хеши ресурсов Panorama проверены');
          if(identity.buildId===null)add('warn','steam-build-unknown','Steam build ID недоступен; используется отпечаток ресурсов');
          else add('ok','steam-build-known','Steam build ID: '+identity.buildId);
        } catch(e){add('error','stock-format-incompatible','Формат исходных ресурсов Panorama не подтверждён');}
      }
    } catch(e){add('error','invalid-stock-vpk','Базовый VPK невозможно прочитать: '+e.message);}
  }
  try {
    for(const problem of conflicts(game,target))
      add('error',problem.kind,'Потенциальный конфликт HUD: '+problem.name);
  }catch(e){add('error','addon-scan-failed','Не удалось проверить другие дополнения');}
  if(fs.existsSync(path.join(cache,'install-transaction.json'))||fs.existsSync(target+'.daa-next')||fs.existsSync(target+'.daa-previous'))
    add('error','install-recovery-pending','Прерванная установка: npm run recover-mod');
  if(!fs.existsSync(gi)) add('error','gameinfo-missing','Не найден gameinfo.gi');
  else {
    const source=fs.readFileSync(gi,'utf8');
    if(/^\s*Game\s+citadel\/addons\s*$/m.test(source))
      add('ok','addons-mounted','Дополнения включены в SearchPaths');
    else add('warn','addons-not-mounted','SearchPaths не содержит citadel/addons: installer добавит его при установке');
  }
  if(!fs.existsSync(catalogFile)) add('error','catalog-missing','Нет generated/catalog.json: npm run sync');
  else {
    try {
      const {catalog:cat}=readCatalog(catalogFile);
      add('ok','catalog-valid','Каталог: '+cat.heroes.length+' героев, '+cat.items.length+' предметов');
      const age=Date.now()-Date.parse(cat.generatedAt);
      if(!Number.isFinite(age)) add('warn','catalog-date-unknown','Не установлена дата обновления каталога');
      else if(age>14*86400*1000) add('warn','catalog-stale','Каталог старше 14 дней; обнови через npm run sync');
    } catch(e){add('error','catalog-invalid','Повреждён generated/catalog.json: '+e.message);}
  }
  if(fs.existsSync(catalogFile+'.lock'))
    add('warn','catalog-locked','Каталог обновляется или осталась блокировка прерванного обновления');
  if(!fs.existsSync(built)) add('warn','no-built-vpk','Нет готового VPK в out; команда npm run build создаст его');
  else {
    add('ok','built-vpk','Собранный VPK присутствует');
    if(!fs.existsSync(manifestFile))add('warn','manifest-missing','Нет build_manifest.json: сборка старой версии');
    else {
      try {
        manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
        if(manifest.gameIdentity&&identity&&manifest.gameIdentity.fingerprint!==identity.fingerprint)
          add('warn','build-fingerprint-changed','Изменился отпечаток сборки Deadlock; требуется пересборка');
        if(manifest.hudSource&&manifest.hudSource!=='local-stock-data')
          add('warn','hud-source-unverified','Соответствие исходной разметки текущему клиенту не подтверждено');
        if(manifest.toolVersion!==version)
          add('warn','build-version-mismatch','VPK собран другой версией инструмента; рекомендуется пересборка');
        if(manifest.catalogSha256&&fs.existsSync(catalogFile)&&manifest.catalogSha256!==hash(catalogFile))
          add('warn','build-catalog-changed','Каталог изменился после сборки VPK; нужна пересборка');
        if(manifest.addonSha256!==hash(built))
          add('error','build-hash-mismatch','Собранный VPK не совпадает с manifest SHA-256');
        else add('ok','build-manifest-valid','Контрольная сумма сборки подтверждена');
        if(fs.existsSync(stock) && manifest.gameVpkSha256 &&
            manifest.gameVpkSha256!==hash(stock))
          add('warn','build-stock-changed','Базовый VPK изменился после сборки; нужно пересобрать');
      }catch(e){add('error','build-manifest-invalid','Манифест сборки не читается: '+e.message);}
    }
  }
  if(fs.existsSync(hudCacheMeta)||fs.existsSync(hudCacheFile)) {
    if(!fs.existsSync(hudCacheMeta)||!fs.existsSync(hudCacheFile))
      add('warn','stock-cache-incomplete','Кеш HUD неполный; он будет обновлён при следующей онлайн-сборке');
    else {
      try {
        const meta=JSON.parse(fs.readFileSync(hudCacheMeta,'utf8'));
        if(meta.xmlSha256!==hash(hudCacheFile) ||
            (fs.existsSync(stock) && meta.gameVpkSha256!==hash(stock)))
          add('warn','stock-cache-stale','Кеш HUD не подтверждён для текущего VPK');
        else add('ok','stock-cache-verified','HUD cache checksum matches current stock directory VPK');
      } catch(e) {add('warn','stock-cache-invalid','Кеш HUD повреждён: '+e.message);}
    }
  }
  let record=null;
  if(fs.existsSync(recordFile)){
    try{record=JSON.parse(fs.readFileSync(recordFile,'utf8'));}
    catch(e){add('error','install-record-invalid','Не удаётся прочитать cache/installed.json');}
  }
  if(!fs.existsSync(target)) add('warn','not-installed','Мод отсутствует в выбранном слоте: npm run install-mod');
  else {
    if(!record||record.target!==target)
      add('error','slot-not-owned','Слот VPK занят, но не принадлежит этой установке: не перезаписывай');
    else if(typeof record.sha256!=='string'||hash(target)!==record.sha256)
      add('error','installed-hash-mismatch','VPK изменён после установки; автоматическое удаление небезопасно');
    else {installedVerified=true;add('ok','installed-hash-ok','Установленный VPK совпадает с контролем целостности');}
    if(record&&record.gameIdentity&&identity&&record.gameIdentity.fingerprint!==identity.fingerprint)
      add('warn','installed-fingerprint-changed','Мод установлен для другого отпечатка игровых ресурсов');
    if(record && record.version!==undefined && record.version!==version)
      add('warn','installed-version-mismatch','Установлена предыдущая версия мода; рекомендуется обновление');
    if(record && record.sourceVpkSha256 && fs.existsSync(stock) &&
       record.sourceVpkSha256!==hash(stock))
      add('warn','installed-stock-changed','Версия базового VPK изменилась после установки мода');
    try {
      const idx=readVpkIndex(target);
      if(!idx.has('panorama/layout/hud.vxml_c') ||
          !idx.has('panorama/styles/deadlock_ai_advisor.vcss_c') ||
          !Array.from(idx).some(k=>/^panorama\/scripts\/deadlock_ai_advisor\.v(ts|js)_c$/.test(k)))
        add('error','addon-resources-incomplete','VPK не содержит всех трёх ресурсов мода');
      else add('ok','addon-resources-present','Внутриигровые layout, style и script найдены');
    }catch(e){add('error','addon-vpk-invalid','VPK мода не читается: '+e.message);}
    if(fs.existsSync(stock)&&fs.statSync(target).mtimeMs < fs.statSync(stock).mtimeMs)
      add('warn','game-newer-than-mod','Файлы игры обновлены после установки мода; пересобери VPK');
  }
  return {healthy:!results.some(x=>x.level==='error'),gameFound:true,
    checks:results,version,gameIdentity:identity,installedVerified,clientValidation:'not-tested'};
}
function shareReport(report) {
  const identity=report.gameIdentity;
  return {schemaVersion:1,version,healthy:report.healthy===true,gameFound:report.gameFound===true,
    buildId:identity&&identity.buildId||null,gameFingerprint:identity&&identity.fingerprint||null,
    installedVerified:report.installedVerified===true,clientValidation:'not-tested',
    checks:report.checks.map(c=>({level:c.level,code:c.code}))};
}
function main() {
  const configPath=path.join(ROOT,'config.json');
  const cfg=fs.existsSync(configPath)?JSON.parse(fs.readFileSync(configPath,'utf8')):{};
  const report=inspect({config:cfg});
  if(process.argv.includes('--share'))console.log(JSON.stringify(shareReport(report),null,2));
  else if(process.argv.includes('--json')) console.log(JSON.stringify(report,null,2));
  else {
    console.log('Deadlock AI Advisor v'+version+' — проверка установки (без изменений файлов)');
    report.checks.forEach(c=>console.log('['+c.level.toUpperCase()+'] '+c.message));
    console.log(report.healthy?'Диагностика: критических ошибок не обнаружено':
      'Диагностика: обнаружены проблемы, проверь сообщения выше');
  }
  if(!report.healthy) process.exitCode=1;
}
if(require.main===module) {
  try{main();}catch(e){console.error('Doctor failed:',e.message);process.exitCode=1;}
}
module.exports={inspect,shareReport};
