'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {readVpkIndex,extractVpkFile}=require('./common');
const {readBlocks}=require('./s2res');
const HUD_LAYOUT='panorama/layout/hud.vxml_c';
const HUD_STYLE='panorama/styles/hud.vcss_c';
const sha256=data=>crypto.createHash('sha256').update(data).digest('hex');
const hashFile=file=>sha256(fs.readFileSync(file));
function steamBuildId(game) {
  const common=path.dirname(game),steamapps=path.dirname(common);
  if(path.basename(common).toLowerCase()!=='common'||path.basename(steamapps).toLowerCase()!=='steamapps')return null;
  try {
    const candidates=fs.readdirSync(steamapps).filter(n=>/^appmanifest_\d+\.acf$/i.test(n));
    const matches=[];
    for(const name of candidates) {
      const file=path.join(steamapps,name);
      if(fs.statSync(file).size>1024*1024)continue;
      const data=fs.readFileSync(file,'utf8');
      const dir=/^\s*"installdir"\s+"([^"\r\n]+)"\s*$/mi.exec(data);
      const build=/^\s*"buildid"\s+"([1-9][0-9]{0,19})"\s*$/mi.exec(data);
      if(dir&&build&&dir[1].toLowerCase()===path.basename(game).toLowerCase())matches.push(build[1]);
    }
    return matches.length===1?matches[0]:null;
  }catch(e){return null;}
}
function stockIdentity(game,scriptTemplate) {
  const stock=path.join(game,'game','citadel','pak01_dir.vpk');
  const stockSha256=hashFile(stock),resources={};
  for(const name of [HUD_LAYOUT,HUD_STYLE,scriptTemplate]) {
    if(typeof name!=='string'||!/^panorama\/(?:layout|styles|scripts)\/[a-z0-9_./-]+\.v(?:xml|css|js|ts)_c$/.test(name))
      throw new Error('Invalid stock resource name');
    const bytes=extractVpkFile(stock,name);
    const info=readBlocks(bytes);
    if(!info.blocks.DATA||!info.blocks.DATA.length||!info.blocks.RED2||!info.blocks.RED2.length)
      throw new Error('Unsupported stock resource blocks: '+name);
    resources[name]={sha256:sha256(bytes),typeVersion:info.typeVersion};
  }
  const buildId=steamBuildId(game);
  const identity={buildId,stockSha256,resources};
  return {...identity,fingerprint:sha256(JSON.stringify(identity))};
}
function conflicts(game,target) {
  const dir=path.join(game,'game','citadel','addons');
  if(!fs.existsSync(dir))return [];
  const problems=[];
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const file=path.join(dir,entry.name);
    if(path.resolve(file)===path.resolve(target))continue;
    if(!/\.vpk$/i.test(entry.name)||/_\d{3}\.vpk$/i.test(entry.name))continue;
    try {
      if(!entry.isFile()||entry.isSymbolicLink())throw new Error('unsupported entry');
      const index=readVpkIndex(file);
      const overlaps=[...index].filter(n=>n===HUD_LAYOUT||n===HUD_STYLE||
        /^panorama\/styles\/deadlock_ai_advisor\.vcss_c$/.test(n)||
        /^panorama\/scripts\/deadlock_ai_advisor\.v(?:js|ts)_c$/.test(n));
      if(overlaps.length)problems.push({kind:'hud-conflict',name:entry.name,resources:overlaps});
    }catch(e){problems.push({kind:'unreadable-addon',name:entry.name,resources:[]});}
  }
  // Also detect unpacked HUD overrides, without recursively traversing arbitrary mods.
  const loose=[HUD_LAYOUT,HUD_STYLE,'panorama/styles/deadlock_ai_advisor.vcss_c',
    'panorama/scripts/deadlock_ai_advisor.vts_c','panorama/scripts/deadlock_ai_advisor.vjs_c']
    .filter(resource=>fs.existsSync(path.join(dir,...resource.split('/'))));
  if(loose.length)problems.push({kind:'loose-hud-conflict',name:'loose-panorama',resources:loose});
  return problems;
}
module.exports={HUD_LAYOUT,HUD_STYLE,sha256,hashFile,steamBuildId,stockIdentity,conflicts};
