import {installMonthNavigation} from './month-navigation.js';
import {installDisclosureMotion} from './disclosure-motion.js';
import {installDataContext} from './data-context.js';
import {mountDailyImport} from './daily-import.js';
installDisclosureMotion();
installDataContext();
installMonthNavigation();
const $=id=>document.getElementById(id);
const pages=[
  {path:'/',name:'ホーム',group:'日々の作業',icon:'M3 11l9-8 9 8 M5 10v11h14V10 M10 21v-7h4v7'},
  {path:'/calendar',name:'カレンダー',icon:'M3 5h18v16H3z M7 2v6 M17 2v6 M3 10h18'},
  {path:'/bookkeeping',name:'日常の記帳',icon:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5'},
  {path:'/receivables',name:'売掛金・入金',icon:'M3 5h18v14H3z M7 9h10 M7 13h5 M16 13l2 2-2 2'},
  {path:'/rules',name:'自動仕訳ルール',icon:'M4 7h16 M16 3l4 4-4 4 M20 17H4 M8 13l-4 4 4 4'},
  {path:'/books',name:'帳簿・出力',group:'調べる・見通す',icon:'M4 3h7v18H4z M13 3h7v18h-7z M7 7h1 M16 7h1'},
  {path:'/planner',name:'生活費・税金',icon:'M3 18l5-6 4 3 7-10 M15 5h4v4 M4 21h17'},
  {path:'/household-analysis',name:'家計の変化',icon:'M3 20h18 M5 16l5-5 4 3 6-10 M16 4h4v4'},
  {path:'/closing',name:'按分・固定資産',group:'年度末・移行',icon:'M4 20h16 M6 20V9h12v11 M9 9V4h6v5 M10 13h4 M10 16h4'},
  {path:'/reconciliation',name:'残高の照合',icon:'M4 5h16v15H4z M8 2v6 M16 2v6 M8 13l3 3 5-6'},
  {path:'/data-management',name:'バックアップ・復元',group:'データ・ヘルプ',icon:'M4 4h16v16H4z M8 4v6h8V4 M8 20v-6h8v6'},
  {path:'/setup',name:'はじめの設定',icon:'M4 5h16 M4 12h16 M4 19h16 M8 3v4 M15 10v4 M10 17v4'},
  {path:'/bookkeeping-help',name:'使い方・保存',icon:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M10 9a2 2 0 1 1 3 2c-1 1-1 1-1 3 M12 17h.01'}
];
const page=pages.find(p=>p.path===location.pathname)||(location.pathname==='/invoice-archive'?pages.find(p=>p.path==='/bookkeeping-help'):pages[0]);
document.body.dataset.pageAccent=({'/receivables':'income','/planner':'tax','/closing':'saving','/calendar':'info','/invoice-archive':'info'})[location.pathname]||'info';
for(const [selector,accent,parent] of [
  ['#review','review',true],['#journalSummary','info',true],['#monthSpending','spending',true],['#monthTotal','info',true],
  ['#monthlyFree','info',true],['#yearEnd','info',true],['#annualSavings','saving',true],['#taxShortage','tax',true],
  ['#dashSavings','saving'],['#dashTax','tax'],['#dashReceivables','income'],['#dashPaid','positive'],['#dashInvestmentTitle','transfer'],
  ['#dashBudgetTitle','spending'],['#dashIncomeTitle','income'],['#dashAgendaTitle','review'],['#planUnknown','review'],['#reviewSummary','review']
]){const element=$(selector.slice(1));if(element)(parent?element.parentElement:element).dataset.accent=accent;}
const header=document.querySelector('body > header'),main=document.querySelector('body > main');
const shell=document.createElement('div');shell.className='app-shell';
const rail=document.createElement('aside');rail.className='app-sidebar';rail.id='appSidebar';rail.setAttribute('aria-label','メインメニュー');
rail.innerHTML='<a class="app-brand" href="/">MoneyXMate<span>このPCに保存する帳簿</span></a>';
const nav=document.createElement('nav');nav.className='app-navigation';nav.setAttribute('aria-label','機能');
let submenu;
for(const item of pages){
  if(item.group){const heading=document.createElement('div');heading.className='app-nav-heading';heading.textContent=item.group;nav.append(heading);}
  const group=document.createElement('div');group.className='app-nav-group';
  const link=document.createElement('a');link.href=item.path;link.className='app-nav-link';link.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${item.icon}"/></svg><span>${item.name}</span>`;
  if(item===page){link.setAttribute('aria-current','page');submenu=document.createElement('nav');submenu.className='app-submenu';submenu.setAttribute('aria-label',item.name+'のメニュー');group.append(link,submenu);}else group.append(link);
  nav.append(group);
}
rail.append(nav);
const footer=document.createElement('div');footer.className='app-rail-footer';footer.textContent='ローカル専用';rail.append(footer);
const workspace=document.createElement('div');workspace.className='app-workspace';
if(header){header.classList.add('app-topbar');workspace.append(header);const home=header.querySelector('.header-link');if(home)home.hidden=true;}
if(main){main.classList.add('app-content');main.tabIndex=-1;workspace.append(main);}
shell.append(rail,workspace);document.body.prepend(shell);document.body.classList.add('app-ready');
if(new URLSearchParams(location.search).get('embedded')==='1')document.body.classList.add('app-embedded');
document.querySelectorAll('.management-nav').forEach(n=>n.hidden=true);
const crumb=document.createElement('span');crumb.className='app-subtitle';header?.append(crumb);
mountDailyImport(header);
if(!document.querySelector('link[href="/accents.css"]')){const accents=document.createElement('link');accents.rel='stylesheet';accents.href='/accents.css';document.head.append(accents);}
if(!document.querySelector('link[href="/theme.css"]')){const theme=document.createElement('link');theme.rel='stylesheet';theme.href='/theme.css';document.head.append(theme);}
const skip=document.createElement('a');skip.className='skip-content';skip.href='#'+(main.id||'appContent');skip.textContent='本文へ';if(!main.id)main.id='appContent';document.body.prepend(skip);

// Panes retain their DOM and input values while another task is selected.
let panes=[],currentKey='',lastNormal='',editorWasVisible=false;
function region(element,id){if(element){if(!element.id)element.id=id;return element;}return null;}
function around(element,id){if(!element)return null;return region(element.closest('section')||element,id);}
function groupHeading(target,id){
  const content=$(target);if(!content)return null;const section=document.createElement('section');section.id=id;
  let first=content.previousElementSibling;while(first&&first.tagName!=='H2')first=first.previousElementSibling;
  if(!first)first=content;first.before(section);let node=first;
  while(node){const next=node.nextElementSibling;section.append(node);if(node===content)break;node=next;}return section;
}
function addPane(key,label,element,{action,editor=false,count}={}){
  if(!element)return;const button=document.createElement('button');button.type='button';button.className='app-subitem';button.dataset.shellView=key;
  const text=document.createElement('span');text.textContent=label;button.append(text);
  if(count){const badge=document.createElement('small');badge.className='app-menu-count';button.append(badge);}
  submenu.append(button);element.classList.add('shell-pane');panes.push({key,label,element,button,action,editor,count});
  button.setAttribute('aria-controls',element.id);
  button.addEventListener('click',()=>{if(action&&element.hidden)$(action)?.click();else selectPane(key,true);});
}
function selectPane(key,remember=false){
  const selected=panes.find(p=>p.key===key||p.element.id===key);
  if(!selected||(!selected.planner&&selected.element.hidden))return;
  if(selected.bookControl&&selected.bookControl.value!==selected.key){selected.bookControl.value=selected.key;selected.bookControl.dispatchEvent(new Event('change',{bubbles:true}));}
  currentKey=selected.key;if(!selected.editor)lastNormal=selected.key;
  document.body.dataset.activeView=selected.key;
  for(const pane of panes){
    pane.element.classList.toggle('shell-inactive',pane!==selected);
    const active=String(pane===selected);
    if(pane.planner){
      if(pane.element.hidden!==(pane!==selected))pane.element.hidden=pane!==selected;
      if(pane.button.getAttribute('aria-selected')!==active)pane.button.setAttribute('aria-selected',active);
    }else pane.button.setAttribute('aria-current',active);
  }
  crumb.textContent=selected.label;
  if(remember&&location.hash!=='#'+selected.key)history.replaceState(history.state,'',location.pathname+location.search+'#'+selected.key);
  if(remember){main.scrollTop=0;if(selected.editor)selected.element.scrollIntoView({block:'start'});}
}
function activateControl(key,label,control,value){
  const button=document.createElement('button');button.type='button';button.className='app-subitem';button.textContent=label;button.dataset.shellView=key;
  button.addEventListener('click',()=>{control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));sync();selectPane(key,true);});submenu.append(button);return {button,label,value};
}
let syncExtra=()=>{};
if(page.path==='/calendar'){
  addPane('calendar','月間カレンダー',$('calendarPanel'));
  addPane('monthTransactions','この月の明細',$('monthTransactions'));
  addPane('reviewSection','明細・仕訳の処理',$('reviewSection'),{count:()=>$('review').textContent});
  addPane('meReview','重複の照合',$('meReview'),{count:()=>$('meReview').querySelectorAll('.reconciliation-card').length});
  addPane('journalBook','仕訳帳',$('journalBook'),{count:()=>$('journalCount').textContent.replace(/件/g,'')});
  if(header?.querySelector('h1'))header.querySelector('h1').textContent='カレンダー';
}else if(page.path==='/bookkeeping'){
  addPane('sources','取り込んだ明細',around($('sourceRows'),'sourceSection'),{count:()=>$('sourceCount').textContent.replace(/件/g,'')});
  addPane('entries','仕訳一覧',around($('entryRows'),'entrySection'));
  addPane('entry','仕訳を入力',$('journalEditor'),{action:'newEntry',editor:true});
}else if(page.path==='/rules'){
  addPane('apply','候補を確認',$('ruleApply'));
  addPane('rules','登録ルール',around($('ruleRows'),'ruleList'),{count:()=>$('rulePageCount').textContent.split('件')[0]});
  addPane('bindings','口座の対応',around($('bindingForm'),'bindingsSection'));
  addPane('account-reviews','口座の確認',around($('accountReviewRows'),'accountReviewsSection'));
  addPane('rule-editor','ルールを入力',$('ruleEditor'),{action:'newRule',editor:true});
}else if(page.path==='/closing'){
  addPane('allocationSection','家事按分',$('allocationSection'));
  addPane('assetSection','固定資産台帳',$('assetSection'));
  addPane('importSection','CSV取込',$('importSection'));
  const status=$('migrationStatus');if(status){const details=document.createElement('details');details.className='compact-help';const summary=document.createElement('summary');summary.textContent='移行状況';status.before(details);details.append(summary,status);}
}else if(page.path==='/reconciliation'){
  addPane('opening','期首残高の準備',around($('openingReadiness'),'openingSection'));
  addPane('balances','残高の比較',groupHeading('balanceComparison','balanceSection'));
  addPane('cases','確認事項',groupHeading('reconciliationCases','casesSection'));
  addPane('corrections','補正仕訳',groupHeading('correctionEntries','correctionsSection'));
  addPane('revisions','修正履歴',groupHeading('lineRevisions','revisionsSection'));
}else if(page.path==='/books'){
  const control=$('bookKind'),items=[['journal','仕訳帳'],['general-ledger','総勘定元帳'],['history','変更履歴']].map(([key,label])=>activateControl(key,label,control,key));
  control.closest('label').hidden=true;
  syncExtra=()=>{
    for(const item of items){
      const element=$('book-'+item.value);if(!element)continue;
      element.classList.add('shell-pane');
      const pane=panes.find(p=>p.key===item.value);
      if(pane)pane.element=element;else panes.push({key:item.value,label:item.label,button:item.button,element,bookControl:control});
      item.button.setAttribute('aria-controls',element.id);
    }
    if(panes.length)selectPane(control.value);
  };
  control.addEventListener('change',syncExtra);
  if(items.some(i=>i.value===location.hash.slice(1)))control.value=location.hash.slice(1);
}else if(page.path==='/planner'){
  const tabs=document.querySelector('.plan-tabs');if(tabs){
    tabs.classList.add('app-planner-tabs');submenu.replaceWith(tabs);tabs.setAttribute('aria-label','生活費・税金のメニュー');
    for(const button of tabs.querySelectorAll('[data-tab]')){
      const element=main.querySelector(`[data-panel="${button.dataset.tab}"]`);
      if(element){element.id||='planner-'+button.dataset.tab;element.classList.add('shell-pane');button.setAttribute('aria-controls',element.id);panes.push({key:button.dataset.tab,label:button.textContent,element,button,planner:true});}
    }
    syncExtra=()=>{const selected=tabs.querySelector('[aria-selected="true"]');if(selected&&selected.dataset.tab!==currentKey)selectPane(selected.dataset.tab);};
    new MutationObserver(syncExtra).observe(tabs,{subtree:true,attributes:true,attributeFilter:['aria-selected']});
    tabs.addEventListener('click',e=>{const button=e.target.closest('[data-tab]');if(button)selectPane(button.dataset.tab,true);});
  }
}else if(page.path==='/data-management'){
 for(const [id,label] of [['backup','バックアップ'],['test','再取り込みテスト'],['restore','復元']]){const link=document.createElement('a');link.className='app-subitem';link.href='#'+id;link.textContent=label;submenu.append(link);}
}else{
  for(const [index,h] of [...main.querySelectorAll('h2')].entries()){if(!h.id)h.id='help-'+index;const link=document.createElement('a');link.className='app-subitem';link.href='#'+h.id;link.textContent=h.textContent;submenu.append(link);}
}

function sync(){
  if(!main.isConnected)return;
  const editor=panes.find(p=>p.editor),editorVisible=editor&&!editor.element.hidden;
  if(editorVisible&&!editorWasVisible)selectPane(editor.key,true);
  if(editor&&!editorVisible&&currentKey===editor.key)selectPane(lastNormal||panes[0].key,true);
  editorWasVisible=editorVisible;
  for(const pane of panes){
    if(!pane.planner)pane.button.hidden=pane.element.hidden&&!pane.action;
    const badge=pane.button.querySelector('.app-menu-count');if(badge){const count=String(pane.count?.()||'0').trim();if(badge.textContent!==count)badge.textContent=count;}
  }
  const current=panes.find(p=>p.key===currentKey);
  if(current&&!current.planner&&current.element.hidden&&!current.action)selectPane(panes.find(p=>!p.element.hidden&&!p.editor)?.key);
  syncExtra();
}
const initial=panes.find(p=>p.key===location.hash.slice(1)||p.element.id===location.hash.slice(1));
if(panes.length)selectPane(initial&&(!initial.element.hidden||initial.planner)?initial.key:panes.find(p=>!p.element.hidden&&!p.editor)?.key);
window.addEventListener('hashchange',()=>selectPane(location.hash.slice(1),false));
window.addEventListener('load',()=>{if(location.hash)selectPane(location.hash.slice(1));},{once:true});
window.addEventListener('moneyxmate:view',event=>selectPane(event.detail,true));
for(const paragraph of main.querySelectorAll('p.hint')){
  if(paragraph.textContent.length<115)continue;
  const details=document.createElement('details');details.className='compact-help';const summary=document.createElement('summary');summary.textContent='入力・計算の補足';paragraph.before(details);details.append(summary,paragraph);
}
sync();new MutationObserver(sync).observe(main,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});

// All theme styles are parser-loaded before this module can reveal the shell.
document.body.classList.remove('app-loading');
