const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
class Panel {
  constructor(type, parent, id) {
    this.type=type; this.parent=parent; this.id=id||'';
    this.children=[]; this.classes=new Set(); this.events={}; this.text='';
    this.valid=true;
    if (parent) parent.children.push(this);
  }
  IsValid() {return this.valid;}
  AddClass(k) {this.classes.add(k);}
  SetHasClass(k, val) {if(val)this.classes.add(k);else this.classes.delete(k);}
  BHasClass(k) {return this.classes.has(k);}
  FindChildrenWithClassTraverse(k) {
    return this.children.flatMap(c=>[...(c.BHasClass(k)?[c]:[]),
      ...c.FindChildrenWithClassTraverse(k)]);
  }
  SetPanelEvent(name,cb) {this.events[name]=cb;}
  Children() {return this.children;}
  FindChildTraverse(id) {
    for (const c of this.children) {
      if(c.id===id) return c;
      const deeper=c.FindChildTraverse(id);
      if(deeper) return deeper;
    }
    return null;
  }
  DeleteAsync() {
    this.valid=false;
    if(this.parent) this.parent.children=this.parent.children.filter(c=>c!==this);
  }
  RemoveAndDeleteChildren() {
    for(const c of this.children) c.valid=false;
    this.children=[];
  }
}
function descendants(p) {return [p,...p.children.flatMap(descendants)];}
test('real Panorama script creates a native panel and all controls without a browser',()=>{
  const root = new Panel('Panel',null,'Hud');
  const bindings={};
  const scheduled=[];
  const currentGold = new Panel('Panel',root,'CurrentGoldAmount');
  const goldLabel = new Panel('Label',currentGold,'hudCurGoldLabel');
  goldLabel.text='2,400';
  const top=new Panel('Panel',root,'TopBar');
  const teams=new Panel('Panel',top,'TeamsContainer');
  const friendly=new Panel('Panel',teams,'TeamFriendly');
  const ally=new Panel('Label',friendly,'');
  ally.AddClass('HeroName'); ally.text='TestHero';
  const enemyTeam=new Panel('Panel',teams,'TeamEnemy');
  const enemyLabel=new Panel('Label',enemyTeam,'');
  enemyLabel.AddClass('HeroName'); enemyLabel.text='TestEnemy';
  const shop=new Panel('Panel',root,'CitadelHudHeroShop');
  const purchases=new Panel('Panel',shop,'RecentPurchasesContainer');
  const purchase=new Panel('Panel',purchases,'');
  purchase.AddClass('recentPurchase');
  const purchaseItem=new Panel('Label',purchase,'');
  purchaseItem.AddClass('recentModPurchaseName');purchaseItem.text='Healing Nova';
  const purchaseTime=new Panel('Label',purchase,'');
  purchaseTime.AddClass('recentTimePurchased');purchaseTime.text='12:35';
  const messages=[];
  const $={
    GetContextPanel:()=>root,
    CreatePanel:(type,parent,id)=>new Panel(type,parent,id),
    RegisterKeyBind:(_panel,key,fn)=>{bindings[key]=fn;},
    Schedule:(_delay,fn)=>{scheduled.push(fn);},
    Msg:msg=>messages.push(msg)
  };
  const context=vm.createContext({
    $, DAA_CATALOG:{
      heroes:[{id:1,name:'TestHero',className:'hero_testhero'},{id:2,name:'TestEnemy',className:'hero_enemy'}],
      heroMatchups:{'1':{'2':{'1':500}}},
      items:[
        {id:1,name:'Healbane',slot:'spirit',cost:1200,shopable:true},
        {id:2,name:'Metal Skin',slot:'vitality',cost:3000,shopable:true,aliases:['Металлическая кожа']},
        {id:3,name:'Plain Gun',slot:'weapon',cost:1500,shopable:true},
        {id:4,name:'Healing Nova',slot:'vitality',cost:900,shopable:true},
        ...Array.from({length:10},(_,i)=>({id:10+i,name:'Fixture '+String(i).padStart(2,'0'),slot:'weapon',cost:600,shopable:true}))
      ]
    },
    DAA_SETTINGS:{version:require('../package.json').version,gameFingerprint:'a'.repeat(64),autoShowShop:true,hotkey:'key_backslash'}
  });
  const core=fs.readFileSync(path.join(__dirname,'..','src','advisor-core.js'),'utf8');
  const telemetry=fs.readFileSync(path.join(__dirname,'..','src','telemetry.js'),'utf8');
  const roster=fs.readFileSync(path.join(__dirname,'..','src','roster-telemetry.js'),'utf8');
  const guard=fs.readFileSync(path.join(__dirname,'..','src','inference-guard.js'),'utf8');
  const feed=fs.readFileSync(path.join(__dirname,'..','src','purchase-feed.js'),'utf8');
  const evidence=fs.readFileSync(path.join(__dirname,'..','src','enemy-item-evidence.js'),'utf8');
  const route=fs.readFileSync(path.join(__dirname,'..','src','purchase-route.js'),'utf8');
  const strategy=fs.readFileSync(path.join(__dirname,'..','src','strategy-engine.js'),'utf8');
  const blueprint=fs.readFileSync(path.join(__dirname,'..','src','build-blueprint.js'),'utf8');
  const inventory=fs.readFileSync(path.join(__dirname,'..','src','inventory-state.js'),'utf8');
  const health=fs.readFileSync(path.join(__dirname,'..','src','hud-health.js'),'utf8');
  const native=fs.readFileSync(path.join(__dirname,'..','src','native-diagnostics.js'),'utf8');
  const match=fs.readFileSync(path.join(__dirname,'..','src','match-intelligence.js'),'utf8');
  const hud=fs.readFileSync(path.join(__dirname,'..','src','panorama','advisor.js'),'utf8');
  vm.runInContext(core+'\n'+telemetry+'\n'+roster+'\n'+feed+'\n'+evidence+'\n'+guard+'\n'+route+'\n'+strategy+'\n'+blueprint+'\n'+inventory+'\n'+health+'\n'+native+'\n'+match+'\n'+hud,context,{timeout:2000});
  const shopTrigger=new Panel('Panel',root,'AbilitiesContainer');
  const widget=root.FindChildTraverse('DeadlockAIAdvisorRoot');
  assert.ok(widget,'HUD widget exists');
  assert.equal(widget.BHasClass('DAAOpen'),false);
  scheduled.shift()(); // gold observation 1
  scheduled.shift()(); // gold observation 2
  shopTrigger.AddClass('gShopOpen');scheduled.shift()();assert.equal(widget.BHasClass('DAAOpen'),true);
  shopTrigger.SetHasClass('gShopOpen',false);scheduled.shift()();assert.equal(widget.BHasClass('DAAOpen'),false);
  bindings.key_backslash();
  assert.ok(descendants(root).some(p=>p.type==='Label' &&
    p.text.includes('Враги: TestEnemy') && p.text.includes('HUD')));
  assert.equal(widget.BHasClass('DAAOpen'),true);
  function press(label) {
    const button=descendants(widget).find(p=>
      p.type==='Button' && p.children.some(c=>c.type==='Label'&&c.text===label));
    assert.ok(button,'button missing: '+label);
    button.events.onactivate();
  }
  let rankingCalls=0;
  const planOrig=context.DAA.plan;
  context.DAA.plan=(...args)=>{rankingCalls++;return planOrig(...args);};
  press('Последние покупки');
  assert.equal(rankingCalls,0,'UI-only action must not recompute recommendation plan');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('Healing Nova')));
  press('Подтвердить у врага');
  assert.equal(rankingCalls,1,'new threat invalidates cached recommendation plan');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('У врагов (вручную): 1') && p.text.includes('healing')));
  press('Найти предмет');
  const search=descendants(widget).find(p=>p.type==='TextEntry');
  assert.ok(search);
  search.text='Металлическая';
  search.events.ontextentrychange();
  press('Отметить у врага: Metal Skin');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('У врагов (вручную): 2')));
  press('Сравнить стратегии');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('Баланс · выбран')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('Выживание')));
  press('Выбрать Выживание');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text==='Профиль: Выживание'));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('профиль повышает приоритет vitality')));
  let routeCalls=0;
  const routeOrig=context.DAA_ROUTE.run;
  context.DAA_ROUTE.run=(...args)=>{routeCalls++;return routeOrig(...args);};
  press('План на эти души');
  assert.equal(routeCalls,1);
  press('План на эти души');press('План на эти души');
  assert.equal(routeCalls,1,'reopening route on unchanged context must use cache');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Маршрут (Выживание) на текущие 2400 душ')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Останется:')));
  press('Контекст матча');
  assert.ok(descendants(widget).some(p=>p.BHasClass('DAAMatchOpen')));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Лечение: эвристика отмеченного предмета')));
  const beforePhase=rankingCalls,beforeRoute=routeCalls;
  press('Фаза: Не задана');
  press('Адаптация: выкл');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Фаза: Начало [вручную]')&&p.text.includes('адаптация активна')));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Адаптация: начало')));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Маршрут (Выживание · Начало)')));
  assert.ok(rankingCalls>beforePhase&&routeCalls>beforeRoute);
  const cached=rankingCalls;
  press('Свернуть контекст');press('Контекст матча');
  assert.equal(rankingCalls,cached);
  press('Адаптация: вкл');
  press('Найти мой предмет');
  const mySearch=descendants(widget).find(p=>p.type==='TextEntry' && p.BHasClass('DAAInventorySearchInput'));
  assert.ok(mySearch,'full catalog own-item search exists');
  mySearch.text='Plain';
  mySearch.events.ontextentrychange();
  press('Куплен: Plain Gun');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Слоты 1/9')));
  press('Отменить покупку');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Слоты 0/9')));
  press('Источники HUD');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('Души: live')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text.includes('Лента магазина: live')));
  press('Лечение');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('восстановления здоровья')));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('2400')&&p.text.includes('[HUD]')));
  press('+500');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('2900')&&p.text.includes('[вручную]')));
  press('Вернуть авто');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('2400')&&p.text.includes('[HUD]')));
  press('Перейти на ручной');
  goldLabel.text='3,100';
  press('Вернуть авто');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Души: ?')));
  scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Души: ?')));
  scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('3100')&&p.text.includes('[HUD]')));
  press('Диагностика HUD');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('золото есть')));
  enemyLabel.text = '{s:hero_name}'; // stale/unresolved HUD binding
  scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Враги: HUD не определил состав')));
  enemyLabel.text = 'TestEnemy';
  scheduled.shift()(); // reconfirmation 1
  scheduled.shift()(); // reconfirmation 2
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Враги: TestEnemy') && p.text.includes('HUD')));
  press('Выбрать врагов');
  press('+ TestEnemy');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('TestEnemy')&&p.text.includes('(1/6)')));
  press('Закрыть выбор');
  press('Вернуть автосостав');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Враги: TestEnemy') && p.text.includes('HUD')));
  press('Выбрать врагов');
  press('Закрыть выбор');
  enemyLabel.text='{s:hero_name}';
  press('Вернуть автосостав');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Враги: HUD не определил состав')));
  enemyLabel.text='TestEnemy';
  scheduled.shift()();scheduled.shift()();
  press('Выбрать врагов');
  press('Закрыть выбор');
  press('В план');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text==='Убрать из плана'));
  press('Куплено');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Слоты 1/9')));
  press('Отменить покупку');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Слоты 0/9')));
  press('Слоты 0/9');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Слоты 0/10')));
  press('Выбрать врагов');
  press('+ TestEnemy');
  press('Закрыть выбор');
  press('Код сборки');
  press('Создать код');
  const blueprintEntry=descendants(widget).find(p=>p.BHasClass('DAABlueprintInput'));
  assert.ok(blueprintEntry,'native blueprint TextEntry exists');
  const exported=blueprintEntry.text;
  assert.match(exported,/^DAA1:/);
  press('Копировать');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Ctrl+C')));
  press('Проверить код');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Проверено.')));
  press('Адаптация: выкл');
  press('Новый матч');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Фаза: Не задана · адаптация ждёт фазу')));
  press('+500'); // fresh manual balance in the new match
  press('Применить код');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Код изменился или ещё не проверен')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Слоты 0/9')));
  press('Фаза: Не задана');
  press('Проверить код');
  press('Применить код');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Фаза: Не задана · адаптация ждёт фазу')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Сборка импортирована')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Слоты 0/10')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text==='Профиль: Выживание'));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('500') && p.text.includes('[вручную]')));
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Враги: TestEnemy') && p.text.includes('вручную')));
  blueprintEntry.text=exported.replace('DAA1:','DAA1:1');
  blueprintEntry.events.ontextentrychange();
  press('Проверить код');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Код отклонён')));
  press('Применить код');
  assert.ok(descendants(widget).some(p=>p.type==='Label' &&
    p.text.includes('Сначала нажмите «Проверить код»')));
  press('Новый матч');
  assert.ok(descendants(widget).some(p=>p.type==='Label' && p.text==='Профиль: Выживание'));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Враги: HUD не определил состав')));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('СЛЕДУЮЩИЕ ПОКУПКИ')));
  press('Слоты 0/9');press('Слоты 0/10');press('Слоты 0/11');
  press('Найти мой предмет');
  for(let i=0;i<10;i++){
    mySearch.text='Fixture '+String(i).padStart(2,'0');
    mySearch.events.ontextentrychange();
    press('Куплен: '+mySearch.text);
  }
  press('Слоты 10/12');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Нельзя уменьшить вместимость')));
  press('− Fixture 09');press('Слоты 9/12');
  press('Отменить покупку');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Отмена невозможна')));
  press('Слоты 9/9');press('Отменить покупку');
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text==='Слоты 10/10'));
  press('Другой герой');
  press('+500');
  press('Авто-герой');
  // Conflicting visible hero classes must never choose the first catalog entry.
  shop.AddClass('hero_testhero');scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text==='Герой: TestHero (HUD)'));
  shop.AddClass('hero_enemy');scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text==='Герой: не определён'));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Герой: нет данных · баланс:')));
  shop.SetHasClass('hero_enemy',false);scheduled.shift()();
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text==='Герой: TestHero (HUD)'));
  // Invalidate the gold source before the final unknown-budget assertion.
  goldLabel.text='{s:gold}';scheduled.shift()();
  press('Отчёт совместимости');
  const reportText=descendants(widget).find(p=>p.BHasClass('DAANativeReport')).text;
  const report=JSON.parse(reportText);
  assert.equal(report.gameFingerprint,'a'.repeat(64));
  assert.ok(report.observations.hotkeyInvoked>0&&report.observations.shopOpened>0&&report.observations.shopClosed>0);
  assert.ok(report.observations.blueprintValidated>0&&report.observations.blueprintApplied>0);
  assert.ok(report.observations.phaseSelected>0&&report.observations.adaptiveToggled>0);
  assert.ok(messages.includes('[DAA_DIAG] '+reportText));
  assert.ok(!reportText.includes('TestHero')&&!reportText.includes('TestEnemy')&&!reportText.includes('DAA1:'));
  assert.ok(descendants(widget).some(p=>p.type==='Label'&&p.text.includes('Души: ?')));
});
