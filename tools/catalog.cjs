'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const core=require('../src/advisor-core.js');
const MAX_BYTES=32*1024*1024;
const MAX_COUNT=1000000000;
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validName=v=>typeof v==='string'&&v.trim().length>0&&v.length<=200&&!/[\x00-\x1f\x7f]/.test(v);
const validId=v=>core.id(v)!==null;
function validateCatalog(catalog) {
  const fail=message=>{throw new Error('Invalid catalog: '+message);};
  if(!isObject(catalog)||!Array.isArray(catalog.heroes)||!catalog.heroes.length||
      !Array.isArray(catalog.items)||catalog.items.length<20)
    fail('Insufficient heroes or items');
  const heroes=new Set(),items=new Map(),classes=new Set();
  function identity(row,seen,label) {
    if(!isObject(row)||!validId(row.id)||!validName(row.name))
      fail(label+' has invalid ID or name');
    const id=String(row.id);
    if(seen.has(id))fail('duplicate '+label+' ID '+id);
    if(row.aliases!==undefined&&(!Array.isArray(row.aliases)||row.aliases.length>16||
        row.aliases.some(a=>!validName(a))))fail('invalid '+label+' aliases');
    return id;
  }
  for(const hero of catalog.heroes) {
    const id=identity(hero,heroes,'hero');
    if(hero.className!==undefined&&(typeof hero.className!=='string'||
        !/^(?:[a-z0-9_]{1,100})?$/.test(hero.className)))fail('invalid hero class');
    if(hero.className) {
      const cls=hero.className.replace(/^hero_/,'');
      if(classes.has(cls))fail('duplicate hero class '+cls);
      classes.add(cls);
    }
    heroes.add(id);
  }
  for(const item of catalog.items) {
    const id=identity(item,items,'item');
    if(!['weapon','vitality','spirit'].includes(item.slot)||item.shopable!==true||
        typeof item.cost!=='number'||!core.budget(item.cost))fail('invalid item price or slot '+id);
    items.set(id,item);
  }
  for(const [id,item] of items) {
    if(item.components===undefined)continue;
    if(!Array.isArray(item.components)||item.components.length>8)fail('invalid components '+id);
    const seen=new Set();
    for(const value of item.components) {
      const cid=String(value),component=items.get(cid);
      if(!validId(value)||!component||cid===id||seen.has(cid)||component.cost>=item.cost)
        fail('invalid component '+cid+' for '+id);
      seen.add(cid);
    }
  }
  function checkSamples(samples) {
    if(!isObject(samples))fail('invalid statistics group');
    for(const [id,count] of Object.entries(samples))
      if(!items.has(id)||!Number.isInteger(count)||count<100||count>MAX_COUNT)
        fail('invalid statistic item or sample '+id);
  }
  if(catalog.heroStats!==undefined) {
    if(!isObject(catalog.heroStats))fail('invalid hero statistics');
    for(const [id,samples] of Object.entries(catalog.heroStats)) {
      if(!heroes.has(id))fail('unknown statistic hero '+id);
      checkSamples(samples);
    }
  }
  if(catalog.heroMatchups!==undefined) {
    if(!isObject(catalog.heroMatchups))fail('invalid matchup statistics');
    for(const [id,groups] of Object.entries(catalog.heroMatchups)) {
      if(!heroes.has(id)||!isObject(groups))fail('invalid matchup hero '+id);
      for(const [enemy,samples] of Object.entries(groups)) {
        if(!heroes.has(enemy)||enemy===id)fail('invalid matchup opponent '+enemy);
        checkSamples(samples);
      }
    }
  }
  return catalog;
}
function readCatalog(file) {
  const bytes=fs.readFileSync(file);
  if(bytes.length>MAX_BYTES)throw new Error('Catalog exceeds size limit');
  return {catalog:validateCatalog(JSON.parse(bytes.toString('utf8'))),bytes};
}
function catalogScript(catalog) {
  return 'var DAA_CATALOG = JSON.parse('+JSON.stringify(JSON.stringify(catalog))
    .replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029') +');\n';
}
function writeCatalog(file,catalog,expectedBytes) {
  validateCatalog(catalog);
  const bytes=Buffer.from(JSON.stringify(catalog,null,2)+'\n','utf8');
  if(bytes.length>MAX_BYTES)throw new Error('Catalog exceeds size limit');
  const dir=path.dirname(file),lock=file+'.lock';
  fs.mkdirSync(dir,{recursive:true});
  const lockFd=fs.openSync(lock,'wx');
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  let fd;
  try {
    if(expectedBytes&&!fs.readFileSync(file).equals(expectedBytes))
      throw new Error('Catalog changed during synchronization; retry with current data');
    fd=fs.openSync(temp,'wx');
    fs.writeFileSync(fd,bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);fd=undefined;
    fs.renameSync(temp,file);
  } finally {
    try {
      if(fd!==undefined)fs.closeSync(fd);
      if(fs.existsSync(temp))fs.unlinkSync(temp);
    } finally {
      fs.closeSync(lockFd);
      fs.unlinkSync(lock);
    }
  }
  return file;
}
module.exports={validateCatalog,readCatalog,catalogScript,writeCatalog,validId,validName,MAX_COUNT};
