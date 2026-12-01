// Animate the real outer height, keeping native contents mounted until closing
// finishes. This also works where CSS cannot interpolate details-content.
const states=new WeakMap(),active=new Set(),rowAnimations=new WeakMap();
let installed=false,nativeOpen,printing=false;
const reduced=()=>printing||matchMedia('(prefers-reduced-motion: reduce)').matches;
const duration=600,easing='ease-in-out';
function restore(details,state){details.style.height=state.styles.height;details.style.overflow=state.styles.overflow;details.style.boxSizing=state.styles.boxSizing;details.classList.remove('disclosure-sliding');}
function finish(details,state){nativeOpen.set.call(details,state.target);restore(details,state);state.animation?.cancel();state.animation=null;active.delete(details);if(state.row)state.row.hidden=!state.target;}
function closedHeight(details){
 // Measure the actual closed layout, including state-specific margins. Both
 // attribute changes finish synchronously, before the browser can paint, so
 // slideUp keeps showing its contents until the animation has finished.
 nativeOpen.set.call(details,false);
 const height=details.getBoundingClientRect().height;
 nativeOpen.set.call(details,true);
 return height;
}
export function slideDisclosure(details,open,{row=null}={}){
 installDisclosureMotion();open=Boolean(open);let state=states.get(details);
 if(!state){state={target:nativeOpen.get.call(details),animation:null,row:null,styles:null};states.set(details,state);details.classList.add('disclosure-slide');}
 if(row)state.row=row;
 if(state.target===open&&!state.animation&&nativeOpen.get.call(details)===open){if(state.row)state.row.hidden=!open;return open;}
 if(state.target===open&&state.animation)return open;
 if(open&&state.row)state.row.hidden=false;
 const from=details.getBoundingClientRect().height;state.animation?.cancel();state.animation=null;state.target=open;
 if(!state.styles)state.styles={height:details.style.height,overflow:details.style.overflow,boxSizing:details.style.boxSizing};
 if(reduced()||!details.isConnected||!details.getClientRects().length){finish(details,state);state.styles=null;return open;}
 details.style.boxSizing='border-box';details.style.overflow='hidden';
 nativeOpen.set.call(details,true);details.style.height='auto';const to=open?details.getBoundingClientRect().height:closedHeight(details);
 details.style.height=from+'px';details.classList.add('disclosure-sliding');active.add(details);
 const animation=details.animate([{height:from+'px'},{height:to+'px'}],{duration,easing,fill:'both'});state.animation=animation;
 animation.finished.then(()=>{if(state.animation!==animation)return;finish(details,state);state.styles=null;}).catch(()=>{});
 return open;
}
export function installDisclosureMotion(){
 if(installed)return;installed=true;nativeOpen=Object.getOwnPropertyDescriptor(HTMLDetailsElement.prototype,'open');
 // Return the intended state while slideUp is still keeping the native
 // attribute open; existing forms and link handlers keep their normal logic.
 Object.defineProperty(HTMLDetailsElement.prototype,'open',{configurable:true,enumerable:nativeOpen.enumerable,get(){return states.get(this)?.target??nativeOpen.get.call(this);},set(value){slideDisclosure(this,value);}});
 document.addEventListener('click',event=>{const summary=event.target.closest?.('summary');if(!summary||event.defaultPrevented||event.button!==0||event.target.closest('a,button,input,select,textarea'))return;const details=summary.parentElement;if(details?.tagName!=='DETAILS')return;event.preventDefault();slideDisclosure(details,!details.open);},true);
 window.addEventListener('beforeprint',()=>{printing=true;for(const details of [...active]){const state=states.get(details);finish(details,state);state.styles=null;}});
 window.addEventListener('afterprint',()=>{printing=false;});
}
export function toggleDisclosure(details,{row=null}={}){installDisclosureMotion();return slideDisclosure(details,!details.open,{row});}
export function toggleDisclosureRow(row){
 const open=row.dataset.disclosureOpen?row.dataset.disclosureOpen!=='true':row.hidden;
 let body=row.querySelector(':scope > td > .disclosure-row-body');if(!body){const cell=row.cells[0];body=document.createElement('div');body.className='disclosure-row-body';while(cell.firstChild)body.append(cell.firstChild);cell.append(body);}
 const from=row.hidden?0:body.getBoundingClientRect().height;rowAnimations.get(row)?.cancel();row.dataset.disclosureOpen=String(open);row.hidden=false;
 if(reduced()){row.hidden=!open;body.style.overflow='';return open;}
 const to=open?body.scrollHeight:0;body.style.overflow='hidden';const animation=body.animate([{height:from+'px'},{height:to+'px'}],{duration,easing,fill:'both'});rowAnimations.set(row,animation);
 animation.finished.then(()=>{if(rowAnimations.get(row)!==animation)return;row.hidden=!open;body.style.overflow='';animation.cancel();rowAnimations.delete(row);}).catch(()=>{});return open;
}
