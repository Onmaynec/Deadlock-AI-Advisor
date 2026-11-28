'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {sha256,hashFile}=require('./native-compat.cjs');
const LIMIT=2*1024*1024;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const readJson=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
function regular(file) {
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Not a regular file: '+path.basename(file));
    return true;
  }catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function digest(file){return regular(file)?hashFile(file):null;}
function atomicWrite(file,bytes) {
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  let fd;
  try {
    fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
    fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);
  }finally{
    if(fd!==undefined)fs.closeSync(fd);
    if(fs.existsSync(tmp))fs.unlinkSync(tmp);
  }
}
function gameinfoPlan(game) {
  const file=path.join(game,'game','citadel','gameinfo.gi');
  if(!regular(file)||fs.statSync(file).size>LIMIT)throw new Error('Invalid gameinfo.gi');
  const before=fs.readFileSync(file),current=before.toString('utf8');
  if(!Buffer.from(current,'utf8').equals(before))throw new Error('Unsupported gameinfo.gi encoding');
  if(/^\s*Game\s+citadel\/addons\s*$/m.test(current)) {
    if(!/^\s*Mod\s+citadel\s*$/m.test(current))
      throw new Error('Unsafe gameinfo.gi: addons mounted without Mod citadel');
    return {file,before,after:before};
  }
  const match=/^([ \t]*)Game[ \t]+citadel[ \t]*\r?\n[ \t]*Game[ \t]+core[ \t]*$/m.exec(current);
  if(!match)throw new Error('Unknown gameinfo.gi search paths; refusing to patch');
  const eol=current.includes('\r\n')?'\r\n':'\n';
  const paths=[['Game','citadel/addons'],['Mod','citadel'],['Write','citadel'],
    ['Game','citadel'],['Mod','core'],['Write','core'],['Game','core']];
  const replacement=paths.map(([k,v])=>match[1]+k.padEnd(20)+v).join(eol);
  const after=Buffer.from(current.slice(0,match.index)+replacement+current.slice(match.index+match[0].length));
  return {file,before,after};
}
function patchGameinfo(game,cache) {
  const plan=gameinfoPlan(game);
  if(plan.before.equals(plan.after))return false;
  fs.mkdirSync(cache,{recursive:true});
  const backup=path.join(cache,'gameinfo.gi.bak');
  if(!fs.existsSync(backup))fs.writeFileSync(backup,plan.before,{flag:'wx'});
  if(digest(plan.file)!==sha256(plan.before))throw new Error('gameinfo.gi changed before patch');
  atomicWrite(plan.file,plan.after);
  return true;
}
function locations(game,filename,cache,recordPath) {
  if(!/^pak\d{2}_dir\.vpk$/i.test(filename))throw new Error('Invalid addon filename');
  const addons=path.resolve(game,'game','citadel','addons');
  if(fs.existsSync(addons)&&(!fs.lstatSync(addons).isDirectory()||fs.lstatSync(addons).isSymbolicLink()))
    throw new Error('Unsafe addons directory');
  const target=path.join(addons,filename);
  return {target,next:target+'.daa-next',previous:target+'.daa-previous',
    gameinfo:path.resolve(game,'game','citadel','gameinfo.gi'),
    journal:path.join(cache,'install-transaction.json'),record:path.resolve(recordPath)};
}
function verifyJournal(j,l) {
  const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  if(!j||j.schemaVersion!==1||j.target!==l.target||j.recordPath!==l.record||
    !hash(j.nextHash)||!(j.oldHash===null||hash(j.oldHash))||
    !hash(j.gameinfoBeforeHash)||!hash(j.gameinfoAfterHash)||
    typeof j.gameinfoBefore!=='string'||j.gameinfoBefore.length>LIMIT*2||
    !j.nextRecord||j.nextRecord.target!==l.target||j.nextRecord.sha256!==j.nextHash||
    (j.oldRecord!==null&&(!j.oldRecord||j.oldRecord.target!==l.target||
      !hash(j.oldRecord.sha256)))||
    (j.oldHash!==null&&(!j.oldRecord||j.oldRecord.sha256!==j.oldHash)))
    throw new Error('Unsafe installation transaction');
  const before=Buffer.from(j.gameinfoBefore,'base64');
  if(before.length>LIMIT||sha256(before)!==j.gameinfoBeforeHash)throw new Error('Corrupt gameinfo backup in journal');
  return before;
}
function recover(game,filename,cache,recordPath=path.join(cache,'installed.json')) {
  const l=locations(game,filename,cache,recordPath);
  if(!regular(l.journal))return null;
  const j=readJson(l.journal),before=verifyJournal(j,l);
  const target=digest(l.target),next=digest(l.next),previous=digest(l.previous),gi=digest(l.gameinfo);
  regular(l.record);
  const record=readJson(l.record);
  const committed=same(record,j.nextRecord)&&target===j.nextHash;
  if((next!==null&&next!==j.nextHash)||(previous!==null&&previous!==j.oldHash)||
     (target!==null&&target!==j.oldHash&&target!==j.nextHash)||
     (gi!==j.gameinfoBeforeHash&&gi!==j.gameinfoAfterHash)||
     (!same(record,j.oldRecord)&&!same(record,j.nextRecord)))
    throw new Error('Transaction files changed externally; recovery stopped without overwriting them');
  if(committed&&gi!==j.gameinfoAfterHash)throw new Error('Committed installation mount changed externally; recovery stopped');
  if(!committed) {
    if(j.oldHash!==null&&target!==j.oldHash&&previous!==j.oldHash)
      throw new Error('Previous addon backup is unavailable; recovery stopped');
    if(j.oldHash===null&&target!==null)fs.unlinkSync(l.target);
    if(j.oldHash!==null&&target!==j.oldHash) {
      if(target!==null)fs.unlinkSync(l.target);
      fs.renameSync(l.previous,l.target);
    }
    if(gi!==j.gameinfoBeforeHash)atomicWrite(l.gameinfo,before);
    if(!same(record,j.oldRecord)) {
      if(j.oldRecord===null){if(fs.existsSync(l.record))fs.unlinkSync(l.record);}
      else atomicWrite(l.record,JSON.stringify(j.oldRecord,null,2));
    }
  }
  if(regular(l.next))fs.unlinkSync(l.next);
  if(regular(l.previous))fs.unlinkSync(l.previous);
  fs.unlinkSync(l.journal);
  return committed?'committed':'rolled-back';
}
function transact(game,built,filename,cache,recordPath,identity,version) {
  const l=locations(game,filename,cache,recordPath);
  fs.mkdirSync(cache,{recursive:true});
  if(fs.existsSync(l.journal)||fs.existsSync(l.next)||fs.existsSync(l.previous))
    throw new Error('Interrupted prior install detected; run npm run recover-mod');
  regular(l.record);
  const oldRecord=readJson(l.record),oldHash=digest(l.target),nextHash=hashFile(built);
  if(oldRecord&&oldRecord.target!==l.target)throw new Error('Another tracked installation exists; uninstall it before changing VPK slot');
  if(oldHash!==null&&(!oldRecord||oldRecord.sha256!==oldHash))throw new Error('VPK slot occupied or modified. Change pakNumber; no files were overwritten');
  const gi=gameinfoPlan(game),beforeHash=sha256(gi.before),afterHash=sha256(gi.after);
  const nextRecord={target:l.target,sha256:nextHash,schemaVersion:2,version,
    sourceVpkSha256:identity.stockSha256,gameIdentity:identity,transactionId:crypto.randomUUID()};
  const j={schemaVersion:1,target:l.target,recordPath:l.record,oldHash,nextHash,oldRecord,nextRecord,
    gameinfoBefore:gi.before.toString('base64'),gameinfoBeforeHash:beforeHash,gameinfoAfterHash:afterHash};
  verifyJournal(j,l);
  const fd=fs.openSync(l.journal,'wx');
  try{fs.writeFileSync(fd,JSON.stringify(j,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try {
    fs.mkdirSync(path.dirname(l.target),{recursive:true});
    fs.copyFileSync(built,l.next,fs.constants.COPYFILE_EXCL);
    if(digest(l.next)!==nextHash||digest(l.target)!==oldHash||digest(l.gameinfo)!==beforeHash)
      throw new Error('Installation inputs changed');
    patchGameinfo(game,cache);
    if(digest(l.gameinfo)!==afterHash||digest(l.target)!==oldHash)
      throw new Error('Installation inputs changed during preparation');
    if(oldHash!==null)fs.renameSync(l.target,l.previous);
    fs.renameSync(l.next,l.target);
    if(digest(l.target)!==nextHash)throw new Error('Installed VPK hash mismatch');
    atomicWrite(l.record,JSON.stringify(nextRecord,null,2));
    recover(game,filename,cache,recordPath);
  }catch(e) {
    try{recover(game,filename,cache,recordPath);}catch(recovery){throw new Error(e.message+'; recovery pending: '+recovery.message);}
    throw e;
  }
  return l.target;
}
module.exports={regular,readJson,atomicWrite,gameinfoPlan,patchGameinfo,locations,recover,transact};
