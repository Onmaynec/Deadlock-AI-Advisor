// Shared helpers: paths, config, game discovery, VPK index reading.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(ROOT, 'cache');
const OUT = path.join(ROOT, 'out');
const CONFIG_PATH = path.join(ROOT, 'config.json');

const DEFAULT_CONFIG = {
  gamePath: '',
  pakNumber: 87,
  defaultSource: 'standard',      // standard | pro | winrate
  hotkey: 'key_backslash',
  autoShowShop: true,
  autoShowDraft: true,
  position: 'left',               // left | right
  compact: false,
  animations: true,               // change animations in the bubble (also switchable from its cog menu)
  minBadgeWinrate: 81,            // average match badge floor for win-rate stats: tier * 10 + subrank, 81 = Oracle 1
  proBadge: 111,                  // badge floor for the pro stats fallback, 111 = Eternus 1
  proLeaderboardDepth: 300,       // top N leaderboard entries per region counted as "pro"
  minItemMatches: 150,
  minAbilityOrderMatches: 40,
  maxBuilds: 18,                  // most builds per hero on the COMMUNITY and PRO tabs (the build menu pages them six at a time)
  maxProMatches: 15,              // most recent pro matches per hero (five to a page)
  pinnedBuilds: {},               // { "<heroId>": <hero_build_id> } overrides the standard build
  apiKey: '',                     // optional deadlock-api key (X-API-KEY) for higher rate limits; env DEADLOCK_API_KEY also works
};

function loadConfig() {
  let user = {};
  if (fs.existsSync(CONFIG_PATH)) user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return { ...DEFAULT_CONFIG, ...user, pinnedBuilds: { ...(user.pinnedBuilds || {}) } };
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
}

function steamLibraries() {
  const roots = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'];
  const libs = new Set();
  for (const r of roots) {
    const vdf = path.join(r, 'steamapps', 'libraryfolders.vdf');
    if (!fs.existsSync(vdf)) continue;
    libs.add(r);
    for (const m of fs.readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
  }
  return [...libs];
}

function findGamePath(cfg) {
  if (cfg && cfg.gamePath && fs.existsSync(path.join(cfg.gamePath, 'game', 'citadel'))) return cfg.gamePath;
  for (const lib of steamLibraries()) {
    const p = path.join(lib, 'steamapps', 'common', 'Deadlock');
    if (fs.existsSync(path.join(p, 'game', 'citadel', 'gameinfo.gi'))) return p;
  }
  return '';
}

function parseVpk(dirVpkPath) {
  const buf=fs.readFileSync(dirVpkPath);
  if(buf.length<12||buf.readUInt32LE(0)!==0x55aa1234)throw new Error('Invalid VPK header');
  const version=buf.readUInt32LE(4);
  if(version!==1&&version!==2)throw new Error('Unsupported VPK version');
  const headerSize=version===2?28:12;
  if(buf.length<headerSize)throw new Error('Truncated VPK header');
  const end=headerSize+buf.readUInt32LE(8);
  if(end>buf.length||end<=headerSize)throw new Error('Invalid VPK tree length');
  let offset=headerSize;
  const string=()=>{
    const stop=buf.indexOf(0,offset);
    if(stop<offset||stop>=end)throw new Error('Unterminated VPK tree');
    const value=buf.toString('latin1',offset,stop);offset=stop+1;return value;
  };
  const entries=new Map();
  for(;;) {
    const ext=string();if(!ext)break;
    for(;;) {
      const dir=string();if(!dir)break;
      for(;;) {
        const name=string();if(!name)break;
        if(offset+18>end)throw new Error('Truncated VPK entry');
        const crc=buf.readUInt32LE(offset),pre=buf.readUInt16LE(offset+4),arc=buf.readUInt16LE(offset+6),
          off=buf.readUInt32LE(offset+8),len=buf.readUInt32LE(offset+12);
        if(buf.readUInt16LE(offset+16)!==0xffff||offset+18+pre>end)throw new Error('Invalid VPK entry');
        const preData=buf.subarray(offset+18,offset+18+pre);offset+=18+pre;
        const key=((dir===' '?'':dir+'/')+name+(ext===' '?'':'.'+ext)).toLowerCase();
        if(entries.has(key))throw new Error('Duplicate VPK path');
        entries.set(key,{crc,arc,off,len,preData});
      }
    }
  }
  if(offset!==end)throw new Error('Unexpected VPK tree padding');
  return {buf,end,entries,dataEnd:version===2?end+buf.readUInt32LE(12):buf.length};
}
function readVpkIndex(vpkPath) {
  return new Set(parseVpk(vpkPath).entries.keys());
}
function extractVpkFile(dirVpkPath,entryPath) {
  const {buf,end,entries,dataEnd}=parseVpk(dirVpkPath);
  const entry=entries.get(entryPath.toLowerCase());
  if(!entry)throw new Error('Resource not found: '+entryPath);
  const {crc,arc,off,len,preData}=entry;
  if(len>64*1024*1024)throw new Error('Resource exceeds extraction limit');
  let data;
  if(!len)data=Buffer.alloc(0);
  else if(arc===0x7fff) {
    if(dataEnd>buf.length||end+off+len>dataEnd)throw new Error('Truncated VPK data');
    data=buf.subarray(end+off,end+off+len);
  } else {
    if(!/_dir\.vpk$/i.test(dirVpkPath))throw new Error('Invalid VPK archive name');
    const archive=dirVpkPath.replace(/_dir\.vpk$/i,'_'+String(arc).padStart(3,'0')+'.vpk');
    const fd=fs.openSync(archive,'r');
    try {
      if(off+len>fs.fstatSync(fd).size)throw new Error('Truncated VPK archive data');
      data=Buffer.alloc(len);
      if(fs.readSync(fd,data,0,len,off)!==len)throw new Error('Incomplete VPK archive read');
    }finally{fs.closeSync(fd);}
  }
  const bytes=Buffer.concat([preData,data]);
  if(require('node:zlib').crc32(bytes)!==crc)throw new Error('VPK resource CRC mismatch');
  return bytes;
}

module.exports = { ROOT, CACHE, OUT, CONFIG_PATH, DEFAULT_CONFIG, loadConfig, saveConfig, findGamePath, readVpkIndex, extractVpkFile };
