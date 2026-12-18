(() => {
  const $ = id => document.getElementById(id), list = $('label-list');
  const active = () => $('edit-labels').getAttribute('aria-pressed') === 'true';
  const fields = ['size','angle','spacing','wrap','hidden'];
  const keyOf = label => (label.group?'g:':'c:') + label.id + (label.enclave ? ':' + label.layout.lines.join('') : '');
  const nameOf = label => label.layout.lines.join(label.layout.lines.some(s=>/[a-z]/i.test(s))?' ':'');
  const measure = document.createElement('canvas').getContext('2d');
  let drag;
  function effective(label, value) {
    const text = Array.from(nameOf(label)), lines = [];
    const length = value.wrap || text.length || 1;
    for(let at=0; at<text.length; at+=length) lines.push(text.slice(at,at+length).join(''));
    measure.font = '600 100px '+MapSettingsDefaults.fonts[CountryLabels.capture().font];
    measure.letterSpacing = (100*value.spacing)+'px';
    const width = Math.max(...lines.map(line=>measure.measureText(line).width/100))+.24;
    const height = 1.18*lines.length;
    return {...label,x:value.x,y:value.y,fontSize:value.size,angle:value.angle*Math.PI/180,
      glyphs:null,spacing:value.spacing,layout:{width,height,lines,lineAdvance:1.18,baseline:.34-(lines.length-1)*.59}};
  }
  // A locked label survives a later automatic layout that omits its country.
  function withLocked(labels) {
    const settings=CountryLabels.capture();
    if (!settings.annotations) return labels;
    const found=new Set(labels.map(keyOf));
    const extra=Object.keys(settings.annotations).filter(key=>!found.has(key));
    if (!extra.length) return labels;
    const result=labels.slice(), owned=new Set(Object.values(MapPainting.displayOwners()));
    const countries=CountryStore.list(), groups=GroupStore.list();
    for(const key of extra) {
      const group=key.startsWith('g:'), id=key.slice(2);
      if (!(group ? settings.groupsEnabled : settings.enabled)) continue;
      const entry=group ? groups.find(g=>g.id===id && g.memberIds.some(member=>owned.has(member))) :
        countries.find(c=>c.id===id && owned.has(id));
      if (!entry || !(group?settings.groupOpacity:settings.opacity)) continue;
      const text=group ? entry.name : CountryStore.fullName(entry);
      if (text) result.push({id,group,color:entry.color,layout:{lines:[text]}});
    }
    return result;
  }
  function editable(){return withLocked(CountryLabels.placements());}
  function resolve(labels, includeHidden=false) {
    const overrides = CountryLabels.capture().annotations;
    if (!overrides && !drag) return labels;
    const output=[];
    for (const label of withLocked(labels)) {
      const key=keyOf(label);
      const value = drag?.key===key ? drag.value : overrides?.[key];
      if (!value) output.push(label);
      else if (includeHidden || !value.hidden) output.push(effective(label,value));
    }
    return output;
  }
  function read(label) {
    return CountryLabels.overrides()[keyOf(label)] || {
      size:Math.max(1,Math.round(label.fontSize)), angle:Math.round(label.angle*180/Math.PI),
      spacing:0, wrap:label.layout.lines.length>1 ? Array.from(label.layout.lines[0]).length : 0,
      x:label.x,y:label.y,hidden:false
    };
  }
  function fill() {
    const label=editable().find(l=>keyOf(l)===list.value);
    $('label-fields').disabled=!label;
    if(!label)return;
    const value=read(label);
    for(const key of fields) $('label-'+key)[key==='hidden'?'checked':'value']=value[key];
    $('label-reset').disabled=!CountryLabels.capture().annotations?.[list.value];
  }
  function open() {
    const previous=list.value, labels=editable();
    list.replaceChildren(...labels.map(l=>new Option((l.group?'集团 · ':'')+nameOf(l),keyOf(l))));
    if (!labels.length) list.add(new Option('当前没有可调整的标注',''));
    if (labels.some(l=>keyOf(l)===previous)) list.value=previous;
    fill();
  }
  function apply(key, value) {
    const before=CountryLabels.overrides(), next={...before};
    if (value) next[key]=value; else delete next[key];
    CountryLabels.setOverrides(next);
    MapPainting.rememberLabels(before);
    open();
  }
  list.onchange=fill;
  for(const field of fields) $('label-'+field).onchange = event=>{
    const label=editable().find(l=>keyOf(l)===list.value);
    const input=event.target;
    if (!label || !input.checkValidity() || input.value==='') return fill();
    apply(list.value,{...read(label),[field]:field==='hidden'?input.checked:Number(input.value)});
  };
  $('label-reset').onclick=()=>apply(list.value,null);
  function point(event) {
    const b=image.getBoundingClientRect(), scale=MapTemplate.width/b.width;
    return {x:(event.clientX-b.left)*scale,y:(event.clientY-b.top)*scale,scale};
  }
  surface.addEventListener('pointerdown',event=>{
    if (!active() || !event.isPrimary || event.button || CountryStore.pickingSuzerain()) return;
    event.stopImmediatePropagation(); event.preventDefault();
    const p=point(event);
    const match=resolve(CountryLabels.placements()).reverse().find(l=>{
      const x=p.x-l.x,y=p.y-l.y, c=Math.cos(l.angle),s=Math.sin(l.angle);
      return Math.abs(x*c+y*s)<l.fontSize*l.layout.width/2+3*p.scale && Math.abs(y*c-x*s)<l.fontSize*l.layout.height/2+3*p.scale;
    });
    if(!match) {
      viewport.setPointerCapture(event.pointerId);
      drag={pan:true,start:event, left:viewport.scrollLeft,top:viewport.scrollTop};
      return;
    }
    list.value=keyOf(match); fill();
    const value=read(match);
    drag={key:list.value,value,dx:p.x-value.x,dy:p.y-value.y};
    viewport.setPointerCapture(event.pointerId);
  },true);
  viewport.addEventListener('pointermove',event=>{
    if(!drag)return;
    if (drag.pan) {
      viewport.scrollLeft=drag.left+drag.start.clientX-event.clientX;
      viewport.scrollTop=drag.top+drag.start.clientY-event.clientY;
      return;
    }
    const p=point(event);
    drag.value.x=Math.max(0,Math.min(MapTemplate.width,p.x-drag.dx));
    drag.value.y=Math.max(0,Math.min(MapTemplate.height,p.y-drag.dy));
    drag.moved=true; CountryLabels.redraw();
  });
  viewport.addEventListener('pointerup',()=>{
    const pending=drag; drag=null;
    if (pending?.moved && active()) apply(pending.key,pending.value);
  });
  function cancel(){ if (drag) { drag=null; CountryLabels.redraw(); } }
  for (const type of ['pointercancel','lostpointercapture']) viewport.addEventListener(type,cancel);
  for (const type of ['editor-reset','hashchange']) window.addEventListener(type,cancel);
  window.addEventListener('labels-ready',()=>{if(active())open();});
  window.addEventListener('project-edited',()=>{if(active())queueMicrotask(open);});
  window.MapLabelEditor={open,resolve,active};
})();
