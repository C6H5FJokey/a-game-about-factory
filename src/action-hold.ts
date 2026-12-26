export function bindActionHold(root:HTMLElement,actions:{
  attribute:string;
  duration:number | ((target:number)=>number);
  available(target:number):boolean;
  complete(target:number):boolean;
  begin?(target:number):boolean;
  cancel?(target:number):void;
  onProgress?(target:number | undefined,fraction:number):void;
  mapMeter?:HTMLElement;
}) {
  let hold:{target:number; started:number; button?:HTMLButtonElement; pointer?:number; key?:string} | undefined;
  let meter:HTMLElement | undefined;
  const stop=()=>{
    const wasHolding=!!hold;
    if (hold) actions.cancel?.(hold.target);
    meter?.style.removeProperty('--harvest');
    meter=undefined;
    hold=undefined;
    if (wasHolding) actions.onProgress?.(undefined,0);
  };
  const start=(target:number,button?:HTMLButtonElement,pointer?:number,key?:string)=>{
    if (hold || button?.disabled || !actions.available(target) || actions.begin?.(target)===false) return;
    hold={target,started:performance.now(),button,pointer,key};
    actions.onProgress?.(target,0);
  };
  const target=(event:Event)=>(event.target as Element | null)?.closest<HTMLButtonElement>(`button[${actions.attribute}]`);
  const value=(button:HTMLButtonElement)=>Number(button.getAttribute(actions.attribute));
  root.addEventListener('pointerdown',event=>{
    const button=target(event);
    if (hold && event.pointerId!==hold.pointer) { stop(); return; }
    if (!button || button.disabled || event.button!==0 || !event.isPrimary) return;
    button.setPointerCapture(event.pointerId);
    start(value(button),button,event.pointerId);
  });
  root.addEventListener('pointermove',event=>{
    if (!hold?.button || hold.pointer!==event.pointerId) return;
    const rect=hold.button.getBoundingClientRect();
    if (event.clientX<rect.left-8 || event.clientX>rect.right+8 ||
        event.clientY<rect.top-8 || event.clientY>rect.bottom+8) stop();
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture'] as const) {
    root.addEventListener(type,event=>{ if (hold?.pointer===event.pointerId) stop(); });
  }
  root.addEventListener('contextmenu',event=>{ if (hold && target(event)) event.preventDefault(); });
  root.addEventListener('keydown',event=>{
    const button=target(event);
    if (!button || (event.key!==' ' && event.key!=='Enter')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) start(value(button),button,undefined,event.key);
  });
  window.addEventListener('keyup',event=>{ if (hold?.key===event.key) stop(); });
  root.addEventListener('focusout',event=>{ if (hold?.key && event.target===hold.button) stop(); });
  window.addEventListener('blur',stop);
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) stop(); });
  const tick=(now:number)=>{
    if (!hold) return;
    if (!actions.available(hold.target) || hold.button && (!hold.button.isConnected || !hold.button.getClientRects().length || hold.button.closest('[inert]'))) {
      stop(); return;
    }
    const nextMeter=hold.button?hold.button.querySelector<HTMLElement>('.harvest-fill') ?? undefined:actions.mapMeter;
    if (meter!==nextMeter) meter?.style.removeProperty('--harvest');
    meter=nextMeter;
    const duration=typeof actions.duration==='number'?actions.duration:actions.duration(hold.target);
    const fraction=Math.min(1,(now-hold.started)/duration);
    meter?.style.setProperty('--harvest',String(fraction));
    actions.onProgress?.(hold.target,fraction);
    if (fraction===1 && actions.complete(hold.target)) {
      hold.started=now;
      actions.onProgress?.(hold.target,0);
    }
  };
  const protects=(element:HTMLElement,html:string)=>!!hold?.button && element.contains(hold.button) &&
    actions.available(hold.target) && html.includes(`${actions.attribute}="${hold.target}"`);
  const mapTile=()=>hold && !hold.button?hold.target:undefined;
  const active=()=>hold?.target;
  return {start,stop,tick,protects,mapTile,active};
}
