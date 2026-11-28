var DAA_NATIVE_DIAGNOSTICS=(function(){
  'use strict';
  var events=['uiCreated','hotkeyRegistered','hotkeyInvoked','shopOpened','shopClosed',
    'heroObserved','soulsObserved','rosterObserved','textEntryChanged','blueprintValidated',
    'blueprintApplied','phaseSelected','adaptiveToggled','clipboardRequested','clipboardError','heroProbeError','pollError'];
  function create(version,fingerprint,bundleId) {
    var counts={};
    events.forEach(function(name){counts[name]=0;});
    function mark(name){
      if(events.indexOf(name)!==-1)counts[name]=Math.min(999999,counts[name]+1);
    }
    function snapshot(health,clipboardAvailable) {
      var sources={},observations={};
      events.forEach(function(name){observations[name]=counts[name];});
      ['souls','roster','purchases'].forEach(function(name){
        var row=(Array.isArray(health)?health:[]).filter(function(r){return r&&r.source===name;})[0];
        var statuses=['not-tested','missing','invalid','unavailable','pending','live','error','empty','unreadable','unreliable','confirming','observed','unmapped'];
        sources[name]=row&&statuses.indexOf(row.status)!==-1?row.status:'unknown';
      });
      return {schemaVersion:1,version:/^\d+\.\d+\.\d+$/.test(version)?version:'unknown',
        gameFingerprint:typeof fingerprint==='string'&&/^[a-f0-9]{64}$/.test(fingerprint)?fingerprint:null,
        bundleId:typeof bundleId==='string'&&/^[a-f0-9]{64}$/.test(bundleId)?bundleId:null,
        observations:observations,sources:sources,clipboardAvailable:clipboardAvailable===true};
    }
    return {mark:mark,snapshot:snapshot};
  }
  return {create:create,events:events.slice()};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=DAA_NATIVE_DIAGNOSTICS;
