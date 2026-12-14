(() => {
  const layer = document.getElementById('country-hover-layer');
  const ctx = layer.getContext('2d');
  let countries, active;

  function indexTerritories() {
    const index = new Map(CountryStore.displayList().map(country =>
      [country.id, { country, plots: [], subjects: [] }]));
    for (const entry of index.values()) {
      index.get(entry.country.suzerainId)?.subjects.push(entry);
    }
    for (const [id, owner] of Object.entries(MapPainting.displayOwners())) {
      index.get(owner)?.plots.push(Number(id));
    }
    return index;
  }

  function clear() {
    if (!active) return;
    active = null;
    layer.hidden = true;
    delete layer.dataset.hoverOwner;
    delete layer.dataset.hoverGroup;
    delete layer.dataset.linkCount;
  }

  function draw(state) {
    const { width, height, offsetX, offsetY, scale, ratio } = state.frame;
    const w = Math.ceil(width * ratio), h = Math.ceil(height * ratio);
    if (layer.width !== w) layer.width = w;
    if (layer.height !== h) layer.height = h;
    layer.style.width = width + 'px';
    layer.style.height = height + 'px';
    ctx.resetTransform();
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.setTransform(ratio*scale, 0, 0, ratio*scale, ratio*offsetX, ratio*offsetY);
    const view = [(-offsetX-3)/scale, (-offsetY-3)/scale, (width-offsetX+3)/scale, (height-offsetY+3)/scale];
    VectorMap.strokeOutline(ctx, state.arcs, view, scale);
    if (state.links.length) {
      ctx.beginPath();
      for (const [subject, root] of state.links) {
        ctx.moveTo(subject.x, subject.y);
        ctx.lineTo(root.x, root.y);
      }
      // Lighten dense fans of links while retaining every subject.
      const density = Math.min(1, Math.max(0, (state.links.length - 5) / 35));
      ctx.globalAlpha = .9 - .34*density;
      ctx.setLineDash([5/scale, (5 + 2*density)/scale]);
      ctx.lineCap = 'round';
      ctx.lineWidth = (3.2 - density)/scale;
      ctx.strokeStyle = '#17273c88';
      ctx.stroke();
      ctx.lineWidth = (1.6 - .5*density)/scale;
      ctx.strokeStyle = '#fffde7cc';
      ctx.stroke();
    }
    ctx.restore();
    if (state.groupId) layer.dataset.hoverGroup = state.groupId;
    else layer.dataset.hoverOwner = state.owner;
    layer.dataset.linkCount = String(state.links.length);
    layer.hidden = false;
  }

  function capitalOf({country}) {
    const capital = country.capital;
    return capital && MapPainting.ownerOf(capital.locationId) === country.id ? capital : null;
  }

  function countryOutline(entry) {
    // Outline the whole subtree, but draw only edges incident to the hovered ruler.
    const branch = [entry];
    for (const ruler of branch) {
      for (const child of ruler.subjects) branch.push(child);
    }
    const parent = countries.get(entry.country.suzerainId);
    const adjacent = [...entry.subjects, parent].filter(node => node?.plots.length);
    return { branch, endpoints: adjacent.length ? [entry, ...adjacent] : [] };
  }

  function groupOutline(id) {
    const group = GroupStore.list().find(g => g.id === id);
    // Use the same visible owners as the political group borders. A member's
    // vassals can belong to a different group and must not be added implicitly.
    const branch = group?.memberIds.map(member => countries.get(member)).filter(node => node?.plots.length) ?? [];
    const leader = branch.find(node => node.country.id === group?.leaderId);
    const endpoints = leader ? [leader, ...branch.filter(node => node !== leader)] : [];
    return { branch, endpoints };
  }

  async function prepare(state) {
    const { branch, endpoints } = state.groupId ? groupOutline(state.groupId) : countryOutline(countries.get(state.owner));
    const ids = branch.flatMap(node => node.plots);
    if (!ids.length) return clear();
    const missing = [];
    const points = endpoints.map(node => {
      const capital = capitalOf(node);
      // Only link actual capitals for a group. Country hover retains its
      // existing interior-point fallback for rulers with no designated seat.
      if (!capital && !state.groupId) missing.push(node.plots);
      return capital;
    });
    const { arcs, anchors } = await VectorMap.territoryOutline({ ids, missing });
    if (state !== active) return;
    let next = 0;
    const [target, ...sources] = state.groupId ? points : points.map(point => point || anchors[next++]);
    state.links = target ? sources.filter(Boolean).map(source => [source, target]) : [];
    state.arcs = arcs;
    draw(state);
  }

  function highlight(owner, groupId, bounds, v) {
    if (!owner && !groupId) return clear();
    countries ??= indexTerritories();
    if (owner && !countries.has(owner)) return clear();
    const frame = { width: viewport.clientWidth, height: viewport.clientHeight,
      offsetX: bounds.left-v.left, offsetY: bounds.top-v.top,
      scale: bounds.width/MapTemplate.width, ratio: devicePixelRatio || 1 };
    if (active?.owner !== owner || active?.groupId !== groupId) {
      clear();
      const state = active = {owner, groupId, frame};
      prepare(state).catch(error => {
        if (active === state) clear();
        console.warn('无法高亮边界', error);
      });
    } else if (Object.keys(frame).some(key => frame[key] !== active.frame[key])) {
      active.frame = frame;
      if (active.arcs) draw(active);
    }
    return countries.get(owner)?.country;
  }

  function showCountry(id, bounds, view) {
    return highlight(CountryStore.displayId(id), null, bounds, view);
  }

  function show(id, bounds, view) {
    return showCountry(MapPainting.ownerOf(id), bounds, view);
  }

  function showGroup(id, bounds, view) {
    highlight(null, id, bounds, view);
  }

  for (const event of ['countries-changed', 'territories-changed', 'vassal-depth-changed', 'editor-reset']) {
    window.addEventListener(event, () => { countries = null; clear(); });
  }
  window.addEventListener('group-labels-changed', () => { if (active?.groupId) clear(); });
  window.CountryHover = { show, showCountry, showGroup, clear };
})();
