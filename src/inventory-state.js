/* v0.8 — local, explicit inventory annotations; never mutates the game shop. */
var DAA_INVENTORY = (function () {
  'use strict';
  function catalogMap(catalog) {
    var map = {};
    DAA.normalise(catalog).forEach(function (item) {
      map[String(item.id)] = item;
    });
    return map;
  }
  function clean(catalog, owned) {
    return DAA.context(catalog,{owned:owned}).owned;
  }
  function capacity(value) { return DAA.capacity(value); }
  function mark(catalog, owned, rawId, slots) {
    var map=catalogMap(catalog), id=DAA.id(rawId), item=map[id],
      base=clean(catalog,owned), max=capacity(slots);
    if(!item)return {ok:false,error:'unknown-item',owned:base};
    if(base.indexOf(id)>=0)return {ok:false,error:'already-owned',owned:base};
    var consumed=null;
    (Array.isArray(item.components)?item.components:[]).forEach(function(raw) {
      var cid=String(raw), candidate=map[cid];
      if(base.indexOf(cid)<0 || !candidate || candidate.cost>=item.cost)return;
      if(!consumed || candidate.cost>map[consumed].cost)consumed=cid;
    });
    if(base.length>max||(base.length>=max&&!consumed))return {ok:false,error:'full-inventory',owned:base};
    var next=base.filter(function(x){return x!==consumed;});
    next.push(id);
    return {ok:true,error:null,owned:next,consumed:consumed,
      payment:item.cost-(consumed?map[consumed].cost:0),
      previous:base};
  }
  function remove(catalog,owned,id) {
    var base=clean(catalog,owned);
    id=DAA.id(id);
    if(base.indexOf(id)<0)return {ok:false,error:'not-owned',owned:base};
    return {ok:true,error:null,owned:base.filter(function(x){return x!==id;}),
      previous:base};
  }
  function undo(catalog,history,owned,slots) {
    var h=Array.isArray(history)?history:[];
    if(!h.length)return {ok:false,owned:clean(catalog,owned),history:[]};
    var last=clean(catalog,h[h.length-1]);
    if(last.length>capacity(slots))return {ok:false,error:'full-inventory',owned:clean(catalog,owned),history:h.slice()};
    return {ok:true,owned:last,
      history:h.slice(0,-1)};
  }
  function push(history,previous) {
    var h=Array.isArray(history)?history.slice():[];
    h.push(previous.slice());
    return h.slice(-10);
  }
  return {clean:clean,capacity:capacity,mark:mark,remove:remove,undo:undo,push:push};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=DAA_INVENTORY;
