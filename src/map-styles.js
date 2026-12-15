(() => {
  const assets = new Map();
  const gameStyle = 'game-texture';
  const options = () => ({
    classic: '经典地图',
    terrain: '地形图',
    [gameStyle]: '原版纹理',
  });
  const valid = style => Object.hasOwn(options(), style);

  function loadImage(file) {
    if (!assets.has(file)) {
      const url = new URL(file, document.baseURI);
      assets.set(file, loadMapAsset(url.href).catch(() => {
        assets.delete(file);
        throw new Error('地图风格资源加载失败。');
      }));
    }
    return assets.get(file);
  }
  async function load(style, { strict = false } = {}) {
    if (style === 'classic') return null;
    const prefix = `assets/maps/styles/${window.MapTemplate.game}`;
    const land = await loadImage(`${prefix}-relief.png`);
    if (style === gameStyle) {
      try {
        const [ground, ocean] = await Promise.all([
          loadImage(`${prefix}-game-ground.webp`),
          loadImage(`${prefix}-game-ocean.webp`),
        ]);
        return { ground, ocean, land };
      } catch (error) {
        // A missing texture must not prevent opening a saved map.
        if (strict) throw error;
      }
    }
    return { land, ocean: await loadImage(`${prefix}-bathymetry.png`) };
  }

  window.MapStyles = { options, valid, load, gameStyle };
})();
