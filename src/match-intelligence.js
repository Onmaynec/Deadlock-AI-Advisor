/* v1.2: explainable local match context. Phase is manually selected; no
 * match timer, hidden game state, player identity, predictive model or write
 * access to the game is assumed. ES5-compatible for Panorama. */
var DAA_MATCH=(function(){
  'use strict';
  var phases=['unknown','early','mid','late'];
  var names={unknown:'Не задана',early:'Начало',mid:'Середина',late:'Поздняя игра'};
  var threatNames={healing:'Лечение',control:'Контроль',bullets:'Оружейный урон',spirit:'Спирит-урон'};
  function phaseName(value){return phases.indexOf(value)>=0?names[value]:names.unknown;}
  function nextPhase(value){return phases[(phases.indexOf(value)+1)%phases.length];}
  function enabled(state){return !!state&&state.matchAdaptive===true&&phases.indexOf(state.matchPhase)>0;}
  // Inventory and threat ownership remain human annotations, not verified
  // telemetry. Source states are categorical, never invented percentages.
  function assess(catalog,input,provenance,manualThreats) {
    var s=DAA.context(catalog,input),p=provenance||{};
    function source(present,kind) {
      return present&&(kind==='manual'||kind==='hud-observed')?kind:'unknown';
    }
    var inferred=DAA_ENEMY_EVIDENCE.derive(catalog,s.enemyItemIds);
    var threats=DAA.threats.map(function(k){
      var manual=!!(manualThreats&&manualThreats[k]===true);
      var hints=inferred.signals.filter(function(r){return r.category===k;});
      return {id:k,name:threatNames[k],manual:manual,itemHints:hints.length,
        status:manual&&hints.length?'manual-and-item-hint':manual?'manual':hints.length?'item-hint':'not-assessed'};
    });
    var sources={
      phase:s.matchPhase==='unknown'?'unknown':'manual',
      hero:source(!!s.heroId,p.hero),
      budget:source(s.souls!==null,p.budget),
      roster:source(s.enemyHeroIds.length>0,p.roster),
      inventory:'manual-partial',
      slotCapacity:'manual'
    };
    var known=['phase','hero','budget','roster'].filter(function(k){return sources[k]!=='unknown';}).length;
    return {phase:s.matchPhase,phaseName:phaseName(s.matchPhase),adaptive:enabled(s),
      requestedAdaptive:s.matchAdaptive,sources:sources,knownFields:known,totalFields:4,
      rosterCount:s.enemyHeroIds.length,ownedCount:s.owned.length,freeSlots:Math.max(0,s.slots-s.owned.length),
      inventoryValid:s.owned.length<=s.slots,threats:threats,unmappedEnemyItems:inferred.unknown};
  }
  // Small bounded preferences over legal, existing catalog candidates. They
  // do not estimate item DPS, win probability, or income. Pinned items retain
  // their strong original priority and there is no change to price or legality.
  function preference(row,state) {
    var bonus=0,reasons=[];
    if(!enabled(state))return {bonus:0,reason:''};
    var free=Math.max(0,state.slots-state.owned.length);
    if(state.matchPhase==='early') {
      var low=Math.max(0,4-Math.min(4,row.cost/600));
      if(low>0){bonus+=low;reasons.push('начало: меньшая расчётная цена');}
    }
    if(state.matchPhase==='mid'&&row.componentId) {
      bonus+=3;reasons.push('середина: улучшение отмеченного компонента');
    }
    if(state.matchPhase==='late'&&free<=2&&row.componentId) {
      bonus+=4;reasons.push('поздняя игра: улучшение сохраняет слот');
    }
    if(state.matchPhase!=='early'&&row.counterThreats&&row.counterThreats.length) {
      bonus+=Math.min(2,row.counterThreats.length);
      reasons.push('ответ на отмеченные угрозы (эвристика)');
    }
    // Never boost an item merely because it shares a category with enemy items.
    return {bonus:Math.round(bonus*100)/100,reason:reasons.join('; ')};
  }
  function adjust(catalog,input,baseRows) {
    var state=DAA.context(catalog,input);
    var rows=baseRows|| (enabled(state)?DAA.candidates(catalog,state):DAA.recommend(catalog,state,80));
    if(!enabled(state))return rows;
    return rows.map(function(row){
      var change=preference(row,state),out={},k;
      for(k in row)if(Object.prototype.hasOwnProperty.call(row,k))out[k]=row[k];
      out.matchBaseScore=row.score;
      out.matchBonus=change.bonus;
      out.matchReason=change.reason;
      out.score=Math.round((row.score+change.bonus)*100)/100;
      if(change.reason)out.reason=row.reason+'. Адаптация: '+change.reason;
      return out;
    });
  }
  function rank(catalog,input,profile,limit,baseRows) {
    var state=DAA.context(catalog,input);
    return DAA_STRATEGY.rank(catalog,state,profile,limit,adjust(catalog,state,baseRows));
  }
  function compare(catalog,input,baseRows) {
    var state=DAA.context(catalog,input);
    return DAA_STRATEGY.compare(catalog,state,adjust(catalog,state,baseRows));
  }
  return {phases:phases.slice(),phaseName:phaseName,nextPhase:nextPhase,enabled:enabled,
    assess:assess,adjust:adjust,rank:rank,compare:compare};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=DAA_MATCH;
