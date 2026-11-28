'use strict';
// Downloads current public Deadlock item and hero metadata at BUILD time, not at game runtime.
const path = require('node:path');
const {version}=require('../package.json');
const {validateCatalog,writeCatalog,validId,validName,MAX_COUNT}=require('./catalog.cjs');
const core=require('../src/advisor-core.js');
const ROOT = path.resolve(__dirname, '..');
const DEST = path.join(ROOT, 'generated');
const API = 'https://api.deadlock-api.com/v1/assets/';
function listResponse(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.data)) return json.data;
  if (json && Array.isArray(json.items)) return json.items;
  if (json && Array.isArray(json.heroes)) return json.heroes;
  throw new Error('API payload is not a list. Schema may have changed.');
}
function transform(heroes, items) {
  const heroList = listResponse(heroes).filter(h => h && validId(h.id) && validName(h.name)).map(h => ({
        id: Number(h.id), name: h.name, className: String(h.class_name || '').toLowerCase()
      }));
  const eligibleItems = listResponse(items).filter(i => i && validId(i.id) && validName(i.name) && core.budget(i.cost)>0 &&
      typeof i.item_slot_type==='string' && ['weapon','vitality','spirit'].includes(i.item_slot_type.toLowerCase()) &&
      i.shopable === true && i.disabled !== true && Number(i.item_tier) !== 5 &&
      (i.type === undefined || i.type === 'upgrade'));
  const itemList=eligibleItems.map(i => ({
        id: Number(i.id), name: i.name, cost: Number(i.cost),
        slot: i.item_slot_type.toLowerCase(), shopable: true
      }));
  // component_items is a list of internal class names. Resolve only current shop items.
  const classToId = new Map();
  eligibleItems.forEach(i => {
    if (i && typeof i.class_name === 'string' &&
        /^[a-z0-9_]{3,100}$/.test(i.class_name)) {
      if(classToId.has(i.class_name)&&classToId.get(i.class_name)!==Number(i.id))
        throw new Error('Invalid catalog: ambiguous item class '+i.class_name);
      classToId.set(i.class_name,Number(i.id));
    }
  });
  const byId = new Map(itemList.map(i => [i.id, i]));
  const rawById = new Map(eligibleItems.map(i => [Number(i.id), i]));
  for (const item of itemList) {
    const raw = rawById.get(item.id);
    const components = raw && Array.isArray(raw.component_items) ? raw.component_items.slice(0, 8) : [];
    item.components = [...new Set(components.map(name => classToId.get(name)).filter(id =>
      id && id !== item.id && byId.has(id) && byId.get(id).cost < item.cost))];
  }
  if (!heroList.length || itemList.length < 20) {
    throw new Error('Insufficient metadata: ' + heroList.length + ' heroes, ' + itemList.length +
      ' items. Refusing to produce a misleading build.');
  }
  heroList.sort((a,b) => a.name.localeCompare(b.name));
  itemList.sort((a,b) => a.name.localeCompare(b.name));
  return validateCatalog({heroes:heroList,items:itemList});
}
async function get(name, language) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const r = await fetch(API + name + '?language=' + encodeURIComponent(language || 'english'), {
      headers: {'User-Agent':'Deadlock-AI-Advisor/'+version}, signal: controller.signal
    });
    if (!r.ok) throw new Error(name + ' HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timeout); }
}
function normaliseStats(rows, catalog) {
  const heroIds = new Set(catalog.heroes.map(h => String(h.id)));
  const itemIds = new Set(catalog.items.map(i => String(i.id)));
  const stats = {};
  listResponse(rows).forEach(row => {
    if (!row || !validId(row.bucket) || !validId(row.item_id)) return;
    const hero = String(row.bucket), item = String(row.item_id);
    const count = core.integer(row.matches);
    if (!heroIds.has(hero) || !itemIds.has(item) || count===null || count < 100 || count>MAX_COUNT) return;
    if (!stats[hero]) stats[hero] = {};
    stats[hero][item] = Math.max(stats[hero][item] || 0, count);
  });
  return stats;
}
async function getStats() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch('https://api.deadlock-api.com/v1/analytics/item-stats?bucket=hero&min_matches=100',
      {headers: {'User-Agent':'Deadlock-AI-Advisor/'+version}, signal:controller.signal});
    if (!response.ok) throw new Error('analytics HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}

function addAliases(catalog, localHeroes, localItems) {
  let added=0;
  function attach(target, raw) {
    const byId=new Map(target.map(x=>[Number(x.id),x]));
    for(const row of listResponse(raw)) {
      if(!row || !validId(row.id) || !validName(row.name)) continue;
      const item=byId.get(Number(row.id));
      const alias=row.name.trim();
      if(!item || alias.length<2 || alias.length>90 ||
          alias[0]==='#' || alias[0]==='{' ||
          alias.toLowerCase()===item.name.toLowerCase()) continue;
      if(!item.aliases) item.aliases=[];
      if(item.aliases.length<16&&!item.aliases.some(v=>v.toLowerCase()===alias.toLowerCase())) {
        item.aliases.push(alias);added++;
      }
    }
  }
  if(localHeroes) attach(catalog.heroes,localHeroes);
  if(localItems) attach(catalog.items,localItems);
  return added;
}

async function main() {
  const [heroes, items] = await Promise.all([get('heroes'), get('items')]);
  const catalog = transform(heroes, items);
  // Optional localizations are downloaded at BUILD time only. Failure does not
  // prevent a working English snapshot or introduce fuzzy false-positive IDs.
  try {
    const locales=await Promise.all([get('heroes','russian'),get('items','russian')]);
    const aliases=addAliases(catalog,locales[0],locales[1]);
    console.log('Russian display aliases: '+aliases);
  } catch(e) {
    console.warn('Russian labels unavailable; English catalog remains valid:',e.message);
  }
  try {
    catalog.heroStats = normaliseStats(await getStats(), catalog);
    console.log('Loaded hero-specific purchase priors for ' +
      Object.keys(catalog.heroStats).length + ' heroes');
  } catch (e) {
    catalog.heroStats = {};
    console.warn('Hero analytics unavailable; using baseline/counter scoring:', e.message);
  }
  catalog.generatedAt = new Date().toISOString();
  writeCatalog(path.join(DEST,'catalog.json'),catalog);
  console.log('Synced ' + catalog.heroes.length + ' heroes and ' + catalog.items.length + ' shopable items');
}
if (require.main === module) main().catch(e => {console.error('Sync error:',e.message);process.exitCode=1;});
module.exports = {transform, listResponse, normaliseStats, addAliases};
