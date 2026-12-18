(() => {
  const $ = id => document.getElementById(id), painting = MapPainting;
  const layer = $('selection-layer'), ctx = layer.getContext('2d'), panel = $('workspace-panel');
  const status = $('paint-status'), owner = $('selection-owner'), box = $('select-rect');
  const selected = new Set();
  let selecting = false, hovering = [], drag, frame, version = 0, panelId, searchId = 0;
  const full = c => CountryStore.fullName(c) || '未命名国家';
  function draw() {
    version++;
    if (!frame) frame = requestAnimationFrame(async () => {
      frame = 0;
      const current = version;
      ctx.clearRect(0,0,layer.width,layer.height);
      if (!selected.size && !hovering.length && !drag?.ids.size) return;
      try {
        await VectorMap.ready();
        if (current !== version) return;
        const b = image.getBoundingClientRect(), v = viewport.getBoundingClientRect();
        const scale = b.width/MapTemplate.width, ratio = devicePixelRatio || 1;
        if (!scale) return;
        layer.width = viewport.clientWidth*ratio; layer.height = viewport.clientHeight*ratio;
        layer.style.width = viewport.clientWidth+'px'; layer.style.height = viewport.clientHeight+'px';
        ctx.save();
        ctx.scale(ratio,ratio);
        ctx.translate(b.left-v.left, b.top-v.top);
        ctx.scale(scale,scale);
        if (selected.size) await VectorMap.overlay(ctx, selected, '#009dec50', '#00659d', 1.4/scale);
        if (hovering.length) await VectorMap.overlay(ctx, hovering, hovering.length>1?'#ffb70033':null, '#bc6600', 1.3/scale);
        if (drag?.ids.size) await VectorMap.overlay(ctx, drag.ids, '#179c7777', '#007663', 1/scale);
        ctx.restore();
      } catch { status.textContent = '选区预览加载失败。'; }
    });
  }
  let suppressHover = false;
  viewport.addEventListener('pointerdown', () => { suppressHover=true; hover(null); },true);
  viewport.addEventListener('pointermove',e=>{ if (!e.buttons) suppressHover=false; });
  function hover(id, level) {
    const brush = painting.brush();
    const ids = id && MapDesignerData.paintMeta && !suppressHover && !drag && !CountryCapitals.selected() && !GroupStore.pickingMember() && !CountryStore.pickingSuzerain() &&
      (selecting || ['paint','erase'].includes(brush.mode)) && !MapLabelEditor.active() ?
      painting.targets(id,level).filter(i => selecting ? MapDesignerData.paintMeta.kinds[i] !== 1 : !painting.blocked(i,brush)) : [];
    if (hovering[0] === ids[0] && hovering.length === ids.length) return;
    hovering = ids;
    draw();
  }
  function refresh() {
    const countries = CountryStore.list(), previous = owner.value;
    hovering = [];
    owner.replaceChildren(...countries.map(c => new Option(full(c), c.id)),new Option('擦除所选',''));
    owner.value = countries.some(c=>c.id===previous) ? previous : CountryStore.selected() || countries[0]?.id || '';
    const locked = new Set(painting.locked());
    $('locked-countries').replaceChildren(...countries.map(c => new Option(full(c),c.id,false,locked.has(c.id))));
    update();
  }
  function update() {
    $('select-plots').setAttribute('aria-pressed', String(selecting));
    $('selection-bar').hidden = !selecting && !selected.size;
    $('assign-selection').disabled = !selected.size || owner.options.length===1;
    $('assign-selection').textContent = owner.value ? '分配' : '擦除';
    $('capital-selection').hidden = selected.size !== 1 || !owner.value;
    $('capital-selection').disabled = selected.size !== 1 || painting.ownerOf([...selected][0]) !== owner.value;
    $('capital-selection').title = $('capital-selection').disabled ? '先将地块分配给该国' : '设为该国首都';
    const brush = selectionBrush();
    let transfer = 0, skip = 0;
    for (const id of selected) {
      if (painting.blocked(id,brush)) skip++;
      else if (painting.ownerOf(id) && painting.ownerOf(id)!==owner.value) transfer++;
    }
    $('selection-info').textContent = selected.size ? '选中 '+selected.size+' 块' + (transfer ? ' · 改属 '+transfer : '') + (skip ? ' · 跳过 '+skip : '') : '单击多选，拖动框选';
    draw();
  }
  function selectionBrush() {
    return {...painting.brush(), mode:owner.value?'paint':'erase', country:owner.value, label:owner.value?'选区着色':'选区擦除'};
  }
  function clear() {
    selected.clear(); selecting = false; hovering = []; update();
  }
  $('selection-owner').onchange = update;
  $('clear-selection').onclick = clear;
  $('assign-selection').onclick = async () => {
    const brush = selectionBrush(), ids = [...selected];
    if (!brush.country && !confirm('擦除选区中未受保护的地块？')) return;
    if (await painting.applyPlots(ids,brush)) clear();
  };
  $('capital-selection').onclick = async () => {
    const id = [...selected][0], country = owner.value, rev = painting.revision();
    if (painting.ownerOf(id) !== country) { status.textContent='请先将所选地块分配给该国。'; return; }
    try {
      const capital = await AIMapEdit.chooseCapital({id,name:MapDesignerData.meta.locations[id][1]});
      if (rev !== painting.revision() || !selected.has(id) || owner.value!==country) return;
      CountryStore.setCapital(country,capital);
      clear();
      status.textContent='已指定首都。';
    } catch (error) { status.textContent = error.message; }
  };
  function closePanel() {
    panel.hidden = true; panelId = null; searchId++;
    $('edit-options').setAttribute('aria-expanded','false');
    $('edit-labels').setAttribute('aria-pressed','false');
    $('find-place').setAttribute('aria-pressed','false');
  }
  function openPanel(id) {
    const previous = panelId;
    closePanel();
    if (previous === id) return;
    panelId = id;
    panel.hidden = false;
    for (const child of ['search','options','labels']) $(child+'-panel').hidden = child!==id;
    if (id==='search') {
      $('find-place').setAttribute('aria-pressed','true');
      $('place-query').focus(); $('place-query').select(); search();
    } else if (id==='labels') {
      clear();
      GroupStore.cancelMemberPick(); CountryCapitals.cancel();
      $('edit-labels').setAttribute('aria-pressed','true');
      MapLabelEditor.open();
    } else {
      refresh();
      $('edit-options').setAttribute('aria-expanded','true');
    }
  }
  $('close-panel').onclick = closePanel;
  $('edit-options').onclick = () => openPanel('options');
  $('find-place').onclick = () => openPanel('search');
  $('edit-labels').onclick = () => openPanel('labels');
  $('select-plots').onclick = () => {
    if (selecting) return clear();
    GroupStore.cancelMemberPick(); CountryCapitals.cancel(); closePanel(); selecting = true; refresh();
  };
  $('locked-countries').onchange = e => {
    painting.setLocked(Array.from(e.target.selectedOptions,o=>o.value)); update();
  };
  $('only-empty').onchange = () => {
    $('edit-options').querySelector('span').textContent = $('only-empty').checked ? '仅空白' : '更多'; update();
  };

  async function locate(ids, text, country) {
    const token = searchId;
    const data = await VectorMap.ready();
    if (token !== searchId) return;
    const bounds = [Infinity,Infinity,-Infinity,-Infinity];
    for (const id of ids) {
      const b = data.locationsById.get(id)?.box;
      if (!b) continue;
      for(let i=0;i<4;i++) bounds[i] = i<2 ? Math.min(bounds[i],b[i]) : Math.max(bounds[i],b[i]);
    }
    if (!Number.isFinite(bounds[0])) { status.textContent='尚无可定位的领土。'; return; }
    const [x,y,X,Y]=bounds, w=viewport.clientWidth,h=viewport.clientHeight;
    const fit=Math.min(w/data.width,h/data.height);
    setZoom(65*Math.min(w/Math.max(1,X-x),h/Math.max(1,Y-y))/fit);
    const b=image.getBoundingClientRect(), v=viewport.getBoundingClientRect();
    viewport.scrollLeft += b.left-v.left+(x+X)*b.width/(2*data.width)-w/2;
    viewport.scrollTop += b.top-v.top+(y+Y)*b.height/(2*data.height)-h/2;
    closePanel();
    GroupStore.cancelMemberPick();
    const capitalTarget = CountryCapitals.selected();
    CountryCapitals.cancel();
    selected.clear();
    for (const id of ids) selected.add(id);
    selecting = true; refresh();
    const target = country || capitalTarget || CountryStore.selected() || (ids.length===1 && painting.ownerOf(ids[0]));
    if (target) owner.value=target;
    status.textContent=text; update();
  }
  async function search() {
    const token=++searchId, q=AIEditGeography.normalize($('place-query').value), results=$('place-results');
    results.textContent=q?'查找中…':'可输入中文地名、英文代号或国家名称';
    if (!q) return;
    try {
      const geo=await AIEditGeography.places();
      if (token!==searchId) return;
      results.replaceChildren();
      function add(title, info, ids, country) {
        const button=document.createElement('button'), sub=document.createElement('small');
        button.className='map-tool-button'; button.textContent=title; sub.textContent=info; button.append(sub);
        button.onclick=()=>locate(ids,title,country).catch(error=>status.textContent=error.message);
        results.append(button);
      }
      const owners = Object.entries(painting.capture().owners);
      const matches = name => AIEditGeography.normalize(name).includes(q);
      for (const c of CountryStore.list().filter(c=>matches(full(c))).slice(0,10))
        add(full(c),'本图国家', owners.filter(([,id])=>id===c.id).map(([id])=>+id),c.id);
      for (const g of GroupStore.list().filter(g=>matches(g.name)).slice(0,10)) {
        const members = new Set(g.memberIds);
        add(g.name,'本图集团',owners.filter(([,id])=>members.has(id)).map(([id])=>+id));
      }
      for (const {item} of AIEditGeography.search(geo,q,30)) {
        const country = item.id && CountryStore.list().find(c=>c.id===painting.ownerOf(item.id));
        add(item.name+' · '+item.level,[country && '本图 '+full(country), ...item.parentNames,item.plots.length+' 块'].filter(Boolean).join(' / '),item.plots);
      }
      if (!results.children.length) results.textContent='未找到匹配项';
    } catch (error) { if (token===searchId) results.textContent=error.message; }
  }
  $('place-query').oninput=search;
  $('place-query').onkeydown=e=>{if(e.key==='Enter') $('place-results').querySelector('button')?.click();};

  function track(event) {
    const d=drag;
    if (!d || d.pointer!==event.pointerId) return;
    const x=event.clientX,y=event.clientY;
    if (d.box) {
      const r=$('map-stage').getBoundingClientRect();
      d.end={x,y};
      Object.assign(box.style,{left:Math.min(x,d.x)-r.x+'px',top:Math.min(y,d.y)-r.y+'px',width:Math.abs(x-d.x)+'px',height:Math.abs(y-d.y)+'px'});
      box.hidden=false;
      return;
    }
    const count=Math.max(1,Math.ceil(Math.hypot(x-d.x,y-d.y)/3));
    for(let i=1;i<=count;i++) {
      const job=painting.locationAtPoint({x:d.x+(x-d.x)*i/count,y:d.y+(y-d.y)*i/count}).then(point=>{
        if (!point || d.visited.has(point.id)) return;
        const ids=painting.targets(point.id,d.brush.level);
        for (const id of ids) {
          d.visited.add(id);
          if (!painting.blocked(id,d.brush)) d.ids.add(id);
        }
        draw();
      });
      d.jobs.push(job);
    }
    d.x=x; d.y=y;
  }
  surface.addEventListener('pointerdown',event=>{
    if (MapLabelEditor.active() || drag || mapLoading || restoringMapView || event.button || !event.isPrimary || CountryCapitals.selected() || GroupStore.pickingMember() || CountryStore.pickingSuzerain()) return;
    const brush=painting.brush();
    const isBox = selecting || event.shiftKey;
    if (!isBox && (!event.ctrlKey || !['erase','paint'].includes(brush.mode))) return;
    event.stopImmediatePropagation();event.preventDefault();
    stopMapDrag(); viewport.focus({preventScroll:true});
    drag={pointer:event.pointerId,box:isBox,brush,ids:new Set(),visited:new Set(),jobs:[],x:event.clientX,y:event.clientY};
    viewport.setPointerCapture(event.pointerId);
    track(event);
  },true);
  viewport.addEventListener('pointermove',track);
  function cancelDrag() {
    drag=null;box.hidden=true;draw();
  }
  async function finish(event) {
    const d=drag;
    if (!d || d.pointer!==event.pointerId) return;
    track(event);cancelDrag();
    const rev=painting.revision();
    if (!d.box) {
      await Promise.all(d.jobs);
      if (rev===painting.revision()) await painting.applyPlots([...d.ids],{...d.brush,label:d.brush.mode==='paint'?'连续着色':'连续擦除'});
      return;
    }
    const {x,y}=d.end;
    if (Math.hypot(x-d.x,y-d.y)<5) {
      const point=await painting.locationAtPoint({x,y});
      if(point && point.kind!==1) for(const id of painting.targets(point.id,d.brush.level)) if(MapDesignerData.paintMeta.kinds[id]!==1)d.ids.add(id);
    } else {
      const r=image.getBoundingClientRect(), data=await VectorMap.ready();
      for(const {id,box:b} of data.locations) {
        const u=r.left+(b[0]+b[2])*r.width/(2*data.width),v=r.top+(b[1]+b[3])*r.height/(2*data.height);
        if(u>=Math.min(x,d.x)&&u<=Math.max(x,d.x)&&v>=Math.min(y,d.y)&&v<=Math.max(y,d.y))d.ids.add(id);
      }
    }
    if(rev!==painting.revision())return;
    const remove = [...d.ids].every(id=>selected.has(id));
    for(const id of d.ids) if(remove)selected.delete(id);else selected.add(id);
    refresh();
  }
  viewport.addEventListener('pointerup',event=>finish(event).catch(error=>status.textContent=error.message));
  for (const name of ['pointercancel','lostpointercapture']) viewport.addEventListener(name,()=>{if(drag)cancelDrag();});
  for(const name of ['editor-reset','hashchange'])window.addEventListener(name,()=>{
    cancelDrag();closePanel();clear();refresh();
  });
  window.addEventListener('country-selection',e=>{
    if (e.detail.id) {
      refresh(); owner.value=e.detail.id;
    }
    if (panelId==='labels') closePanel();
    update();
  });
  window.addEventListener('countries-changed',refresh);
  window.addEventListener('territories-changed',()=>{
    hovering = [];
    update();
  });
  $('erase-map').addEventListener('click',()=>{closePanel();clear();});
  window.addEventListener('capital-mode-change',()=>{if(CountryCapitals.selected()){closePanel();clear();}});
  window.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;
    if (panelId) closePanel(); else {cancelDrag();clear();}
  });
  viewport.addEventListener('scroll',draw);
  window.addEventListener('map-view-change',draw);
  $('group-list').addEventListener('click',e=>{
    if(e.target.closest('.group-member-action')) {closePanel();clear();}
  });
  window.MapSelection={hover,closePanel};
  refresh();
})();
