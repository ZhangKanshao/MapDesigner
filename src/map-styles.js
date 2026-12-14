(() => {
  const assets = new Map();
  const gameStyle = 'game-texture';
  const options = () => ({
    classic: '经典地图',
    terrain: '地形图',
    [gameStyle]: '原版纹理',
  });
  const valid = style => Object.hasOwn(options(), style);
  let localTextures;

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
  async function decodeLocalImage(bytes, type) {
    const binary = Uint8Array.from(atob(bytes), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([binary], { type }));
    try { return await loadMapAsset(url); }
    finally { URL.revokeObjectURL(url); }
  }
  function loadLocalTextures(game) {
    return new Promise(resolve => {
      const script = document.createElement('script');
      script.src = new URL(`output/maps/styles/${game}-game-textures.js`, document.baseURI).href;
      script.onload = async () => {
        const data = window.GameTextureSources ?? window.EU5GameTextureSources;
        delete window.GameTextureSources;
        delete window.EU5GameTextureSources;
        script.remove();
        try {
          const [ground, ocean, land] = await Promise.all([
            decodeLocalImage(data.ground, 'image/webp'),
            decodeLocalImage(data.ocean, 'image/webp'),
            decodeLocalImage(data.land, 'image/png'),
          ]);
          resolve({ ground, ocean, land });
        } catch { resolve(null); }
      };
      script.onerror = () => { script.remove(); resolve(null); };
      document.head.append(script);
    });
  }
  async function load(style, { requireLocal = false } = {}) {
    if (style === 'classic') return null;
    const game = window.MapTemplate.game;
    const directory = 'assets/maps/styles';
    if (style === gameStyle) {
      localTextures ??= loadLocalTextures(game);
      const layers = await localTextures;
      if (layers) return layers;
      // Snapshots can still open on a machine without the local EU5 textures.
      if (requireLocal) throw new Error(`请运行 python scripts/prepare_game_textures.py --game ${game} 生成本机纹理，再重启 MapDesigner。`);
    }
    const [land, ocean] = await Promise.all([
      loadImage(`${directory}/${game}-relief.png`),
      loadImage(`${directory}/${game}-bathymetry.png`),
    ]);
    return { land, ocean };
  }

  window.MapStyles = { options, valid, load, gameStyle };
})();
