/* LitMTrans 3D 书页阅读器（独立实现，按需懒加载本地 Three.js）。
 * 交互与视觉概念受 proclus381/folio (https://github.com/proclus381/folio) 启发；未复制其源码或材质资源。 */
(function (global) {
  "use strict";

  const THREE_URL = "chrome://litmtrans/content/assets/vendor/three/three.min.js";
  const MIN_ZOOM = 0.75;
  const MAX_ZOOM = 5.5;
  const CACHE_BYTES = 160 * 1024 * 1024;
  const TURN_MS = 620;
  const SEG_X = 48;
  const SEG_Y = 16;
  const SHOW_THROUGH = 0.016;

  let threePromise = null;
  function loadThree() {
    if (global.THREE) return Promise.resolve(global.THREE);
    if (threePromise) return threePromise;
    threePromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = THREE_URL;
      script.async = true;
      script.onload = () => (global.THREE ? resolve(global.THREE) : reject(new Error("Three.js 加载后未暴露全局对象")));
      script.onerror = () => {
        threePromise = null;
        reject(new Error("无法加载本地 Three.js 资源"));
      };
      document.head.appendChild(script);
    });
    return threePromise;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  // 翻页时间曲线：轻快揭起、空中舒展滑翔、最后 20% 柔顺阻尼贴合
  function easeTurnProgress(t) {
    const x = clamp(t, 0, 1);
    const s = x * x * (3 - 2 * x);
    const out = 1 - Math.pow(1 - x, 2.55);
    return lerp(s, out, 0.42);
  }
  function smoothstep(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // 生成页面剖面高度：u 为距书脊的归一化距离 (0=书脊, 1=外切口)
  // 舒展的平摊弧度：书脊平滑爬升、中段自然微拱、外缘柔和舒展
  function pageArchZ(u, flatness) {
    const k = 1 - clamp(flatness, 0, 1);
    if (k <= 0.001) return 0;
    const base = 0.048 * (1 - Math.exp(-15 * u));
    const swell = 0.016 * Math.sin(Math.PI * u) * (1 - 0.15 * u);
    return (base + swell) * k;
  }

  function pageArchSlope(u, flatness) {
    const k = 1 - clamp(flatness, 0, 1);
    if (k <= 0.001) return 0;
    return (0.048 * 15 * Math.exp(-15 * u)
      + 0.016 * (Math.PI * Math.cos(Math.PI * u) * (1 - 0.15 * u) - 0.15 * Math.sin(Math.PI * u))) * k;
  }

  // 结合书脊环境光遮蔽与左上柔光曲面法线，形成自然立体的纸面明暗
  function pageShade(u, flatness, sign = 1) {
    const k = 1 - clamp(flatness, 0, 1);
    const gutter = 0.08 * Math.pow(1 - u, 12);
    const edge = 0.018 * Math.pow(u, 10);
    const dzdu = pageArchSlope(u, flatness);
    const nx = -sign * dzdu;
    const invLen = 1 / Math.hypot(nx, 1);
    const ndotl = clamp((nx * -0.28 + 0.94) * invLen, 0, 1);
    const dirLight = 0.91 + 0.09 * ndotl;
    const crest = 0.018 * Math.sin(Math.PI * u);
    return clamp((1 - (gutter + edge - crest) * k) * lerp(1, dirLight, k), 0.56, 1.0);
  }

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }

  // 程序化纹理：书口层叠纸线（含上下立体压暗过渡）
  function createEdgeTexture(THREE, vertical) {
    const c = makeCanvas(vertical ? 64 : 256, vertical ? 256 : 64);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ebe7df";
    ctx.fillRect(0, 0, c.width, c.height);
    let seed = 1337;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const count = 6;
    for (let i = 0; i < count; i++) {
      const shade = Math.round(180 + rand() * 42);
      ctx.fillStyle = `rgb(${shade},${shade - 3},${shade - 8})`;
      if (vertical) {
        const x = (i / count) * c.width;
        ctx.fillRect(x, 0, Math.max(1, c.width / count * 0.32), c.height);
      } else {
        const y = (i / count) * c.height;
        ctx.fillRect(0, y, c.width, Math.max(1, c.height / count * 0.32));
      }
    }
    // 书口从上缘到底板方向柔和变暗，增强纸叠厚度感
    const grad = vertical
      ? ctx.createLinearGradient(0, 0, c.width, 0)
      : ctx.createLinearGradient(0, c.height, 0, 0);
    grad.addColorStop(0, "rgba(42,38,32,0.20)");
    grad.addColorStop(0.55, "rgba(42,38,32,0.05)");
    grad.addColorStop(1, "rgba(255,255,255,0.04)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  // 程序化纹理：低饱和暖灰亚麻布硬壳封面（随亮/暗主题柔和协调）
  function createClothTexture(THREE, dark = false) {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d");
    ctx.fillStyle = dark ? "#223033" : "#244542";
    ctx.fillRect(0, 0, 128, 128);
    let seed = 4201;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    for (let y = 0; y < 128; y += 2) {
      const v = rand();
      ctx.fillStyle = `rgba(255,255,255,${(0.02 + v * 0.032).toFixed(3)})`;
      ctx.fillRect(0, y, 128, 1);
    }
    for (let x = 0; x < 128; x += 2) {
      const v = rand();
      ctx.fillStyle = `rgba(0,0,0,${(0.024 + v * 0.036).toFixed(3)})`;
      ctx.fillRect(x, 0, 1, 128);
    }
    // 细微亚麻纤维点
    for (let i = 0; i < 600; i++) {
      const light = rand() > 0.5;
      ctx.fillStyle = light ? "rgba(255,253,248,0.045)" : "rgba(28,26,22,0.045)";
      ctx.fillRect(Math.floor(rand() * 128), Math.floor(rand() * 128), 2, 1);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(7, 9);
    return tex;
  }

  // 程序化生成可平铺的纸面纹理。
  function createPaperGrainTexture(THREE, maxAnisotropy = 4) {
    const size = 512;
    const c = makeCanvas(size, size);
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(size, size);
    const data = img.data;
    // 构造无缝平铺的低频纸浆团块 + 高频哑光颗粒
    const coarseN = 32;
    const coarse = new Float32Array(coarseN * coarseN);
    let seed = 7331;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    for (let i = 0; i < coarse.length; i++) coarse[i] = rand() - 0.5;
    const sampleCoarse = (x, y) => {
      const gx = (x / size) * coarseN;
      const gy = (y / size) * coarseN;
      const x0 = Math.floor(gx) % coarseN;
      const y0 = Math.floor(gy) % coarseN;
      const x1 = (x0 + 1) % coarseN;
      const y1 = (y0 + 1) % coarseN;
      const tx = gx - Math.floor(gx);
      const ty = gy - Math.floor(gy);
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const a = lerp(coarse[y0 * coarseN + x0], coarse[y0 * coarseN + x1], sx);
      const b = lerp(coarse[y1 * coarseN + x0], coarse[y1 * coarseN + x1], sx);
      return lerp(a, b, sy);
    };
    // 在可平铺的高度图上铺入长短、方向各异的纸纤维。
    const height = new Float32Array(size * size);
    const index = (x, y) => ((y + size) % size) * size + (x + size) % size;
    for (let i = 0; i < 26000; i++) {
      const x = rand() * size, y = rand() * size;
      const angle = rand() * Math.PI;
      const dx = Math.cos(angle), dy = Math.sin(angle) * 0.72;
      const length = 3 + rand() ** 3 * 17;
      const relief = (rand() - 0.5) * 1.8;
      for (let j = 0; j < length; j++) {
        height[index(Math.floor(x + dx * j), Math.floor(y + dy * j))] += relief * Math.sin(Math.PI * j / length);
      }
    }
    // 分通道保存颗粒、纸浆浓淡和左上方侧光下的纤维明暗。
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const slope = height[index(x - 1, y - 1)] - height[index(x + 1, y + 1)];
        data[idx] = rand() * 255;
        data[idx + 1] = 128 + sampleCoarse(x, y) * 220;
        data[idx + 2] = 128 + slope * 115;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(8, maxAnisotropy);
    return tex;
  }

  function hexOrCssToRgb(colorStr) {
    if (!colorStr) return null;
    const s = String(colorStr).trim();
    let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (m) return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
    return null;
  }

  function rgbLum(rgb) {
    const ch = rgb.map(v => {
      const n = v / 255;
      return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function shiftRgb(rgb, delta) {
    return rgb.map(v => clamp(Math.round(v + delta), 0, 255));
  }

  function rgbCss(rgb) {
    return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }

  // 程序化纹理：柔和桌面背景（根据当前主题色动态生成）
  function createDeskTexture(THREE, theme) {
    const c = makeCanvas(1536, 1536);
    const ctx = c.getContext("2d");
    ctx.scale(3, 3);
    const grad = ctx.createRadialGradient(130, 140, 10, 172, 170, 420);
    const dark = Boolean(theme?.dark);
    const base = theme?.deskRgb || (dark ? [36, 35, 33] : [154, 164, 157]);
    grad.addColorStop(0, rgbCss(shiftRgb(base, dark ? 12 : 24)));
    grad.addColorStop(0.65, rgbCss(base));
    grad.addColorStop(1, rgbCss(shiftRgb(base, dark ? -10 : -30)));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
    let seed = 9187;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    ctx.fillStyle = dark ? "rgba(255,255,255,0.022)" : "rgba(40,36,30,0.045)";
    for (let i = 0; i < 48000; i++) {
      ctx.fillRect(rand() * 512, rand() * 512, 0.75, 0.35);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // 程序化纹理：书本下方双层贴合接触阴影
  function createShadowTexture(THREE) {
    const c = makeCanvas(512, 256);
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, 512, 256);
    const drawSoft = (x, y, w, h, r, alpha) => {
      ctx.save();
      ctx.filter = `blur(${r}px)`;
      ctx.fillStyle = `rgba(22, 19, 14, ${alpha})`;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    };
    drawSoft(50, 25, 412, 206, 12, 0.26);
    drawSoft(51, 26, 410, 204, 4, 0.36);
    drawSoft(52, 26, 408, 204, 1.5, 0.42);
    const g = ctx.createLinearGradient(236, 0, 276, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.5, "rgba(0,0,0,0.18)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(236, 28, 40, 206);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function createBlankPageTexture(THREE, labelText) {
    const c = makeCanvas(512, 720);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#faf8f3";
    ctx.fillRect(0, 0, c.width, c.height);
    if (labelText) {
      ctx.fillStyle = "#9b968c";
      ctx.font = "20px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, c.width / 2, c.height / 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  const pageInMotion = { value: false };
  const pageFlatness = { value: 0 };
  const paperGrainUniform = { value: null };

  function attachPrintedPageShader(material, blankTex, left) {
    const uniforms = {
      backMap: { value: blankTex },
      showThrough: { value: 0 }
    };
    material.userData.pageUniforms = uniforms;
    material.customProgramCacheKey = () => "litmtrans-printed-page-v5";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.leftPage = { value: left };
      shader.uniforms.pageInMotion = pageInMotion;
      shader.uniforms.pageFlatness = pageFlatness;
      shader.uniforms.paperGrain = paperGrainUniform;
      shader.uniforms.backMap = uniforms.backMap;
      shader.uniforms.showThrough = uniforms.showThrough;
      shader.fragmentShader = [
        "uniform bool leftPage;",
        "uniform bool pageInMotion;",
        "uniform float pageFlatness;",
        "uniform sampler2D paperGrain;",
        "uniform sampler2D backMap;",
        "uniform float showThrough;",
        shader.fragmentShader.replace("#include <map_fragment>", `
          // 静止时在一个屏幕像素内分四点采样，按覆盖面积保留细笔画。
          vec3 cp;
          if (pageInMotion) {
            cp = texture2D(map, vMapUv, -0.25).rgb;
          } else {
            vec2 dx = dFdx(vMapUv) * 0.25;
            vec2 dy = dFdy(vMapUv) * 0.25;
            cp = 0.25 * (
              texture2D(map, vMapUv - dx - dy, -1.5).rgb +
              texture2D(map, vMapUv + dx - dy, -1.5).rgb +
              texture2D(map, vMapUv - dx + dy, -1.5).rgb +
              texture2D(map, vMapUv + dx + dy, -1.5).rgb
            );
          }
          // 还原线性颜色后再叠加纸纹和光照。
          vec3 lin = mix(pow((cp + 0.055) / 1.055, vec3(2.4)), cp / 12.92, lessThanEqual(cp, vec3(0.04045)));
          // 背面透印：水平镜像并借高 Mip 级实现纸张散射模糊，放大精读时自动淡出
          if (pageInMotion && showThrough > 0.001) {
            vec2 backUv = vec2(1.0 - vMapUv.x, vMapUv.y);
            vec3 backPer = texture2D(backMap, backUv, 2.35).rgb;
            float backInk = clamp(1.0 - dot(backPer, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
            float bleed = smoothstep(0.08, 0.72, backInk) * showThrough * (1.0 - 0.85 * pageFlatness);
            lin *= 1.0 - bleed * vec3(1.9, 1.85, 1.78);
          }
          // 纸纹随纸面移动，油墨区不叠加颗粒。
          vec2 paperUv = vMapUv * vec2(1.72, 2.36) + (leftPage ? vec2(0.31, 0.57) : vec2(0.0));
          vec3 fiber = texture2D(paperGrain, paperUv).rgb - 0.5;
          float pulp = texture2D(paperGrain, paperUv * 0.37).g - 0.5;
          float grain = dot(fiber, vec3(0.067, 0.047, 0.11)) + pulp * 0.056;
          float paper = smoothstep(0.58, 0.97, min(cp.r, min(cp.g, cp.b)));
          lin *= 1.0 + grain * paper * (1.0 - 0.45 * pageFlatness);

          // 中缝由贴合处的窄暗线、背光页投影和迎光页反光组成。
          float u = leftPage ? 1.0 - vMapUv.x : vMapUv.x;
          float fold = 1.0 - pageFlatness;
          float d = u / (1.0 + 0.11 * pulp + 0.045 * sin(vMapUv.y * 13.0));
          float contact = 0.74 * exp(-d * 680.0);
          float shade = leftPage ? 0.48 * exp(-d * 60.0) : 0.33 * exp(-d * 115.0);
          float rim = (leftPage ? 0.025 : 0.068) * exp(-abs(d - 0.018) * 86.0);
          lin *= 1.0 - fold * (contact + shade - contact * shade - rim) * vec3(0.96, 1.0, 1.045);
          diffuseColor.rgb *= lin;
        `)
      ].join("\n");
    };
  }

  class BookReader {
    constructor() {
      this.overlay = null;
      this.canvasHost = null;
      this.callbacks = null;
      this.THREE = null;
      this.renderer = null;
      this.scene = null;
      this.camera = null;
      this.bookGroup = null;
      this.opened = false;
      this.disposed = false;

      this.contentMode = "source"; // paired | source | translation
      this.hasTranslation = false;
      this.allowPaired = true;
      this.pageCounts = { source: 0, translation: 0 };
      this.currentPage = 1; // 1-based anchor page
      this.pageAspect = 1.414; // height / width
      this.pageWidth = 1.0;

      // 视角控制
      this.zoom = 1;
      this.targetZoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.targetPanX = 0;
      this.targetPanY = 0;
      this.flatness = 0;
      this.cacheBytes = 0;
      this.highResTimer = null;

      // 设备档位自适应预算与自适应运动分辨率状态
      const memGB = Number(navigator.deviceMemory || 0);
      const cores = Number(navigator.hardwareConcurrency || 0);
      this.lowPowerDevice = (memGB > 0 && memGB <= 8) || (cores > 0 && cores <= 4);
      this.cacheBudget = this.lowPowerDevice ? 96 * 1024 * 1024 : CACHE_BYTES;
      this.maxPageWidth = this.lowPowerDevice ? 2560 : 3072;
      this.fullPixelWidth = 1;
      this.fullPixelHeight = 1;
      this.motionScale = 1;
      this.appliedRenderScale = 1;
      this.slowFrameStreak = 0;
      this.fastFrameStreak = 0;

      // 拖拽
      this.highlightRequest = 0;
      this.dragging = false;
      this.dragMoved = false;
      this.dragStartX = 0;
      this.dragStartY = 0;
      this.dragPanX = 0;
      this.dragPanY = 0;

      // 翻页动画
      this.turnAnim = null;
      this.rafID = 0;
      this.needsRender = true;
      this.lastTime = 0;

      // 纹理缓存与渲染队列（可见双页支持双路并发，后台预取保持单路）
      this.hoverPages = new Map();
      this.texCache = new Map(); // key -> { tex, width, bytes, usedAt }
      this.renderQueue = [];
      this.activeWorkers = 0;
      this.inFlightKeys = new Set();
      this.renderEpoch = 0;
      this.blankTex = null;
      this.endTex = null;
      this.leftTex = null;
      this.rightTex = null;
      this.paperGrainTex = null;
      this.clothTex = null;
      this.clothDark = null;
      this.maxAnisotropy = 4;
      this.darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
      this.deskTex = null;
      this.resizeObserver = null;
    }

    mount(overlay, callbacks) {
      this.overlay = overlay;
      this.callbacks = callbacks;
      this.canvasHost = overlay.querySelector(".book-reader-stage");
      this.ui = {
        exitBtn: overlay.querySelector("#book-reader-exit"),
        switchNormalBtn: overlay.querySelector("#book-reader-switch-normal"),
        modeGroup: overlay.querySelector("#book-reader-modes"),
        modeButtons: Array.from(overlay.querySelectorAll("[data-book-mode]")),
        zoomResetBtn: overlay.querySelector("#book-reader-zoom-reset"),
        zoomLabel: overlay.querySelector("#book-reader-zoom-label"),
        prevBtn: overlay.querySelector("#book-reader-prev"),
        nextBtn: overlay.querySelector("#book-reader-next"),
        pageInput: overlay.querySelector("#book-reader-page-input"),
        pageTotal: overlay.querySelector("#book-reader-page-total"),
        statusEl: overlay.querySelector("#book-reader-status"),
        prevZone: overlay.querySelector(".book-reader-zone-prev"),
        nextZone: overlay.querySelector(".book-reader-zone-next")
      };

      this.ui.exitBtn?.addEventListener("click", () => this.callbacks?.onExit?.());
      this.ui.switchNormalBtn?.addEventListener("click", () => this.callbacks?.onSwitchToNormal?.());
      this.ui.prevBtn?.addEventListener("click", () => this.turnPrev());
      this.ui.nextBtn?.addEventListener("click", () => this.turnNext());
      this.ui.prevZone?.addEventListener("click", () => { if (this.zoom <= 1.08 && !this.dragMoved) this.turnPrev(); });
      this.ui.nextZone?.addEventListener("click", () => { if (this.zoom <= 1.08 && !this.dragMoved) this.turnNext(); });
      this.ui.zoomResetBtn?.addEventListener("click", () => this.resetView());
      this.ui.modeButtons.forEach(btn => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.bookMode;
          if (mode && mode !== this.contentMode) this.setContentMode(mode);
        });
      });

      this.ui.pageInput?.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          const num = parseInt(this.ui.pageInput.value, 10);
          if (Number.isFinite(num)) this.goToPage(num, true);
          this.ui.pageInput.blur();
        } else if (e.key === "Escape") {
          e.stopPropagation();
          this.updatePageUI();
          this.ui.pageInput.blur();
        }
      });
      this.ui.pageInput?.addEventListener("blur", () => this.updatePageUI());

      this._onPointerMoveBound = e => this.onPointerMove(e);
      this._onPointerUpBound = e => this.onPointerUp(e);
      this._onThemeChangeBound = () => this.refreshTheme();
      this.canvasHost.addEventListener("wheel", e => this.onWheel(e), { passive: false });
      this.canvasHost.addEventListener("pointerdown", e => this.onPointerDown(e));
      window.addEventListener("pointermove", this._onPointerMoveBound);
      window.addEventListener("pointerup", this._onPointerUpBound);
      window.addEventListener("pointercancel", this._onPointerUpBound);
      this.canvasHost.addEventListener("click", e => {
        if (this.dragMoved || e.detail > 1 || this.turnAnim) return;
        const hit = this.pageHit(e);
        if (hit && this.callbacks.previewMedia?.(this.pageLocation(hit), hit.object.material.map.image)) {
          this.clearHighlight();
          return;
        }
        void this.highlightPage(hit);
      });
      this.canvasHost.addEventListener("pointermove", e => this.scheduleHover(e));
      this.canvasHost.addEventListener("pointerleave", () => this.clearHover());
      this.canvasHost.addEventListener("dblclick", e => this.onDoubleClick(e));
      overlay.addEventListener("contextmenu", e => {
        if ((e.button !== 2 && !(e.button === 0 && e.ctrlKey)) || !e.target.closest(".book-reader-stage, .book-reader-zone")) return;
        e.preventDefault();
        e.stopPropagation();
        if (this.dragging) return;
        const hit = this.pageHit(e);
        if (!hit) return;
        if (hit.object === this.leftPage) this.turnPrev();
        else this.turnNext();
      });
      overlay.addEventListener("pointermove", e => {
        if (!this.dragging && (e.clientY < 82 || e.clientY > window.innerHeight - 82)) this.showControls();
      });
      overlay.addEventListener("focusin", () => {
        this.overlay.classList.add("book-ui-focused");
        this.showControls();
      });
      overlay.addEventListener("focusout", e => {
        if (!this.overlay.contains(e.relatedTarget)) {
          this.overlay.classList.remove("book-ui-focused");
          if (this.opened) this.showControls();
        }
      });

      if (this.darkQuery?.addEventListener) {
        this.darkQuery.addEventListener("change", this._onThemeChangeBound);
      }
      if (window.ResizeObserver) {
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(this.canvasHost);
      }
    }

    showControls() {
      this.overlay.classList.remove("book-ui-hidden");
      clearTimeout(this.controlsTimer);
      this.controlsTimer = setTimeout(() => this.overlay.classList.add("book-ui-hidden"), 1800);
    }

    isOpen() {
      return this.opened;
    }

    totalPagesForMode(mode = this.contentMode) {
      if (mode === "translation") return Math.max(0, this.pageCounts.translation);
      if (mode === "paired") return Math.max(this.pageCounts.source, this.pageCounts.translation, 0);
      return Math.max(0, this.pageCounts.source);
    }

    spreadForPage(page, mode = this.contentMode) {
      const total = this.totalPagesForMode(mode);
      const clamped = total ? clamp(Math.trunc(page || 1), 1, total) : 1;
      if (mode === "paired") {
        return {
          anchor: clamped,
          left: { pane: "source", page: clamped <= this.pageCounts.source ? clamped : 0 },
          right: { pane: "translation", page: clamped <= this.pageCounts.translation ? clamped : 0 }
        };
      }
      const pane = mode === "translation" ? "translation" : "source";
      const leftNum = clamped % 2 === 0 ? clamped - 1 : clamped;
      const rightNum = leftNum + 1 <= total ? leftNum + 1 : 0;
      return {
        anchor: leftNum,
        left: { pane, page: leftNum <= total ? leftNum : 0 },
        right: { pane, page: rightNum }
      };
    }

    setStatus(text) {
      if (!this.ui?.statusEl) return;
      this.ui.statusEl.textContent = text || "";
      this.ui.statusEl.hidden = !text;
    }

    async open({ initialPage = 1, contentMode = null, hasTranslation = false, allowPaired = true, pageCountHint = 0, translationPageCountHint = 0 } = {}) {
      this.opened = true;
      this.pageCounts.translation = 0;
      this.overlay.hidden = false;
      document.body.classList.add("book-reader-open");
      this.showControls();
      this.hasTranslation = Boolean(hasTranslation);
      this.allowPaired = Boolean(allowPaired && this.hasTranslation);
      this.setStatus("正在加载书页视图…");

      this.contentMode = contentMode || (this.allowPaired ? "paired" : this.hasTranslation ? "translation" : "source");
      if (!this.hasTranslation && this.contentMode !== "source") this.contentMode = "source";
      if (!this.allowPaired && this.contentMode === "paired") this.contentMode = this.hasTranslation ? "translation" : "source";
      this.pageCounts.source = Math.max(this.pageCounts.source, Number(pageCountHint || 0));
      if (translationPageCountHint > 0) this.pageCounts.translation = Number(translationPageCountHint);
      this.currentPage = Math.max(1, Math.trunc(Number(initialPage || 1)));
      this.resetView(true);
      this.updateModeUI();
      this.updatePageUI();

      try {
        await this.ensureScene();
      } catch (err) {
        this.setStatus(`书页视图加载失败：${err?.message || err}`);
        return;
      }

      if (!this.opened) return;
      this.resize();

      // 向宿主查询精确页数
      try {
        const info = await this.callbacks?.getInfo?.();
        if (!this.opened) return;
        if (info) {
          this.pageCounts.source = Number(info.sourcePageCount || this.pageCounts.source || 0);
          if (Number(info.translationPageCount || 0) > 0) {
            this.pageCounts.translation = Number(info.translationPageCount);
          }
          if (info.translationAvailable && this.pageCounts.translation > 0) {
            this.hasTranslation = true;
          } else if (this.pageCounts.translation <= 0) {
            this.hasTranslation = false;
          }
          if (info.translationIsStream) this.allowPaired = false;
          if (!this.hasTranslation && this.contentMode !== "source") this.contentMode = "source";
          if (!this.allowPaired && this.contentMode === "paired") this.contentMode = this.hasTranslation ? "translation" : "source";
        }
      } catch (_) {}

      const total = this.totalPagesForMode();
      if (total > 0) this.currentPage = clamp(this.currentPage, 1, total);
      this.updateModeUI();
      this.updatePageUI();
      this.rebuildGeometry();
      this.showSpreadImmediate(this.currentPage);
      this.setStatus("");
    }

    close() {
      if (!this.opened) return { currentPage: this.currentPage };
      this.opened = false;
      this.hoverPages.clear();
      clearTimeout(this.controlsTimer);
      this.clearHighlight();
      this.dragging = this.dragMoved = false;
      this.canvasHost.classList.remove("is-dragging");
      if (this.renderer) {
        this.turnFrontMesh.visible = this.turnBackMesh.visible = false;
        this.turnFrontMat.map = this.turnBackMat.map = this.blankTex;
        this.setBackTexture(this.leftMat, null);
        this.setBackTexture(this.rightMat, null);
        this.setBackTexture(this.turnFrontMat, null);
        this.setBackTexture(this.turnBackMat, null);
        this.setPageMeshTexture("left", this.blankTex);
        this.setPageMeshTexture("right", this.blankTex);
        this.clearCache();
      }
      this.renderEpoch++;
      this.renderQueue.length = 0;
      this.inFlightKeys.clear();
      this.turnAnim = null;
      if (this.highResTimer) { clearTimeout(this.highResTimer); this.highResTimer = null; }
      if (this.rafID) { cancelAnimationFrame(this.rafID); this.rafID = 0; }
      this.overlay.classList.remove("book-ui-focused");
      this.overlay.hidden = true;
      document.body.classList.remove("book-reader-open");
      return { currentPage: this.currentPage };
    }

    dispose() {
      this.close();
      if (this._onPointerMoveBound) window.removeEventListener("pointermove", this._onPointerMoveBound);
      if (this._onPointerUpBound) {
        window.removeEventListener("pointerup", this._onPointerUpBound);
        window.removeEventListener("pointercancel", this._onPointerUpBound);
      }
      if (this._onThemeChangeBound && this.darkQuery?.removeEventListener) {
        this.darkQuery.removeEventListener("change", this._onThemeChangeBound);
      }
      this.resizeObserver?.disconnect?.();
      this.scene?.traverse?.(obj => {
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) {
          obj.material.map?.dispose?.();
          obj.material.dispose?.();
        }
      });
      this.blankTex?.dispose?.();
      this.endTex?.dispose?.();
      this.deskTex?.dispose?.();
      this.clothTex?.dispose?.();
      this.edgeTexH?.dispose?.();
      this.edgeTexV?.dispose?.();
      this.paperGrainTex?.dispose?.();
      this.renderer?.domElement?.remove?.();
      this.renderer?.dispose?.();
      this.renderer = null;
      this.disposed = true;
    }

    async ensureScene() {
      if (this.renderer) return;
      const THREE = await loadThree();
      this.THREE = THREE;

      const dpr0 = window.devicePixelRatio || 1;
      // 高分屏（DPR > 1.25）像素极密，关闭 4x MSAA 可大幅降低核显带宽与发热且边缘依然顺滑
      const renderer = new THREE.WebGLRenderer({
        antialias: dpr0 <= 1.25,
        alpha: false,
        powerPreference: "high-performance"
      });
      renderer.setPixelRatio(1);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.canvasHost.appendChild(renderer.domElement);
      this.renderer = renderer;
      this.maxTexSize = renderer.capabilities.maxTextureSize;
      this.maxAnisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy?.() || 4);

      const scene = new THREE.Scene();
      this.scene = scene;
      this.refreshTheme();

      const camera = new THREE.PerspectiveCamera(14, 16 / 9, 0.02, 40);
      this.camera = camera;
      this.ray = new THREE.Raycaster();
      this.focusPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
      this.focusPoint = new THREE.Vector3();

      this.blankTex = createBlankPageTexture(THREE, "");
      this.endTex = createBlankPageTexture(THREE, "— 完 —");
      this.paperGrainTex = createPaperGrainTexture(THREE, this.maxAnisotropy);
      paperGrainUniform.value = this.paperGrainTex;
      this.leftTex = this.blankTex;
      this.rightTex = this.blankTex;

      const bookGroup = new THREE.Group();
      this.bookGroup = bookGroup;
      scene.add(bookGroup);

      // 桌面与接触阴影
      const deskGeo = new THREE.PlaneGeometry(18, 12);
      const deskMat = new THREE.MeshBasicMaterial({ map: this.deskTex });
      this.deskMesh = new THREE.Mesh(deskGeo, deskMat);
      this.deskMesh.position.z = -0.20;
      scene.add(this.deskMesh);

      const shadowMat = new THREE.MeshBasicMaterial({ map: createShadowTexture(THREE), transparent: true, depthWrite: false });
      this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 1.8), shadowMat);
      this.shadowMesh.position.z = -0.135;
      bookGroup.add(this.shadowMesh);

      // 硬壳封面、书脊、内衬衬纸
      this.clothTex = createClothTexture(THREE, false);
      this.clothDark = false;
      this.clothMat = new THREE.MeshBasicMaterial({ map: this.clothTex });
      this.coverBackMat = new THREE.MeshBasicMaterial({ color: 0xdfdcd3 });
      this.boardLeft = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.02), this.clothMat);
      this.boardRight = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.02), this.clothMat);
      this.spineBar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1, 0.022), this.clothMat);
      this.endLeft = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.coverBackMat);
      this.endRight = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.coverBackMat);
      bookGroup.add(this.boardLeft, this.boardRight, this.spineBar, this.endLeft, this.endRight);

      // 左右书口层叠纸块（贴合页面曲线的独立纸边带，彻底避免盒体顶面穿透书页）
      this.edgeTexH = createEdgeTexture(THREE, false);
      this.edgeTexV = createEdgeTexture(THREE, true);
      this.edgeMatH = new THREE.MeshBasicMaterial({ map: this.edgeTexH, side: THREE.DoubleSide });
      this.edgeMatV = new THREE.MeshBasicMaterial({ map: this.edgeTexV, side: THREE.DoubleSide });
      this.edgeLeftTail = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatH);
      this.edgeLeftHead = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatH);
      this.edgeLeftFore = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatV);
      this.edgeRightTail = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatH);
      this.edgeRightHead = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatH);
      this.edgeRightFore = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMatV);
      bookGroup.add(
        this.edgeLeftTail, this.edgeLeftHead, this.edgeLeftFore,
        this.edgeRightTail, this.edgeRightHead, this.edgeRightFore
      );

      // 左右曲面书页
      this.leftMat = new THREE.MeshBasicMaterial({ map: this.blankTex, vertexColors: true });
      this.rightMat = new THREE.MeshBasicMaterial({ map: this.blankTex, vertexColors: true });
      this.leftPage = new THREE.Mesh(this.createTurnLeafSideGeometry(true), this.leftMat);
      this.rightPage = new THREE.Mesh(this.createTurnLeafSideGeometry(false), this.rightMat);
      bookGroup.add(this.leftPage, this.rightPage);

      // 翻页动画叶面（预分配几何体，正反两面独立贴图，每帧原地更新顶点）
      this.turnFrontMat = new THREE.MeshBasicMaterial({ map: this.blankTex, vertexColors: true, side: THREE.FrontSide });
      this.turnBackMat = new THREE.MeshBasicMaterial({ map: this.blankTex, vertexColors: true, side: THREE.FrontSide });
      for (const material of [this.leftMat, this.rightMat, this.turnFrontMat, this.turnBackMat]) {
        attachPrintedPageShader(material, this.blankTex, material === this.leftMat || material === this.turnBackMat);
      }
      this.turnFrontMesh = new THREE.Mesh(this.createTurnLeafSideGeometry(false), this.turnFrontMat);
      this.turnBackMesh = new THREE.Mesh(this.createTurnLeafSideGeometry(true), this.turnBackMat);
      this.turnFrontMesh.frustumCulled = false;
      this.turnBackMesh.frustumCulled = false;
      this.turnFrontMesh.visible = false;
      this.turnBackMesh.visible = false;
      bookGroup.add(this.turnFrontMesh, this.turnBackMesh);

      this.refreshTheme();
      this.rebuildGeometry();
    }

    resolveTheme(explicitTheme) {
      const rootStyle = getComputedStyle(document.documentElement);
      const paperCss = explicitTheme?.background || (document.documentElement.dataset.readerTheme ? rootStyle.getPropertyValue("--reader-paper") : "");
      const paperRgb = hexOrCssToRgb(paperCss);
      const sysDark = Boolean(this.darkQuery?.matches);
      if (paperRgb) {
        const lum = rgbLum(paperRgb);
        const dark = lum < 0.35;
        // 桌面底色略深于纸面，突出书本层次；深色/护眼主题下柔和协调纸面色
        const deskRgb = dark ? shiftRgb(paperRgb, -6) : paperRgb.map((v, i) => Math.round(lerp([154, 164, 157][i], v - 85, 0.3)));
        const pageTint = dark
          ? 0xdcd9d0
          : (Math.abs(paperRgb[0] - paperRgb[2]) > 8 || paperRgb[1] - paperRgb[0] > 8
            ? ((clamp(Math.round(lerp(250, paperRgb[0], 0.42)), 205, 252) << 16)
              | (clamp(Math.round(lerp(248, paperRgb[1], 0.42)), 205, 250) << 8)
              | clamp(Math.round(lerp(243, paperRgb[2], 0.42)), 200, 246))
            : 0xfbfaf6);
        return { dark, deskRgb, pageTint, bgHex: (deskRgb[0] << 16) | (deskRgb[1] << 8) | deskRgb[2] };
      }
      const deskRgb = sysDark ? [36, 35, 33] : [154, 164, 157];
      return {
        dark: sysDark,
        deskRgb,
        pageTint: sysDark ? 0xdcd9d0 : 0xfbfaf6,
        bgHex: (deskRgb[0] << 16) | (deskRgb[1] << 8) | deskRgb[2]
      };
    }

    applyTheme(explicitTheme) {
      this._explicitTheme = explicitTheme || this._explicitTheme || null;
      this.refreshTheme();
    }

    refreshTheme() {
      const theme = this.resolveTheme(this._explicitTheme);
      if (this.overlay) this.overlay.dataset.bookTheme = theme.dark ? "dark" : "light";
      if (!this.THREE || !this.scene) return;
      this.deskTex?.dispose?.();
      this.deskTex = createDeskTexture(this.THREE, theme);
      this.scene.background = new this.THREE.Color(theme.bgHex);
      if (this.deskMesh) {
        this.deskMesh.material.map = this.deskTex;
        this.deskMesh.material.needsUpdate = true;
      }
      if (this.clothMat && this.clothDark !== theme.dark) {
        this.clothTex?.dispose?.();
        this.clothTex = createClothTexture(this.THREE, theme.dark);
        this.clothDark = theme.dark;
        this.clothMat.map = this.clothTex;
        this.clothMat.needsUpdate = true;
      }
      if (this.coverBackMat) {
        this.coverBackMat.color.setHex(theme.dark ? 0x35332f : 0xdfdcd3);
      }
      for (const mat of [this.leftMat, this.rightMat, this.turnFrontMat, this.turnBackMat]) {
        if (mat) mat.color.setHex(theme.pageTint);
      }
      this.invalidate();
    }

    updatePageSurface(mesh, sign, height, shadowInfo = null) {
      const { position, color } = mesh.geometry.attributes;
      for (let ix = 0; ix <= SEG_X; ix++) {
        const u = ix / SEG_X;
        const x = sign * u * this.pageWidth;
        const z = pageArchZ(u, this.flatness);
        const base = pageShade(u, this.flatness, sign);
        for (let iy = 0; iy <= SEG_Y; iy++) {
          const index = iy * (SEG_X + 1) + ix;
          const v = iy / SEG_Y;
          let shade = base;
          if (!shadowInfo) {
            position.setXYZ(index, x, (v - 0.5) * height, z);
          } else {
            // 沿左上主光投影的动态翻页遮挡阴影：贴近书叠处紧实深邃、扬起高处柔和扩散
            const sMin = shadowInfo.minX[iy];
            const sMax = shadowInfo.maxX[iy];
            const hPeak = shadowInfo.peakZ[iy];
            const env = shadowInfo.env;
            if (env > 0.001 && sMax > sMin) {
              const penumbra = 0.035 + 0.30 * hPeak;
              const inLeft = smoothstep(sMin - penumbra, sMin + penumbra * 0.45, x);
              const inRight = 1 - smoothstep(sMax - penumbra * 0.45, sMax + penumbra, x);
              const coverage = inLeft * inRight;
              // 书脊近侧夹角处遮挡更紧实，随翻页离地高度升高柔和减弱
              const proximity = lerp(1.0, 0.58, clamp(hPeak / 0.75, 0, 1));
              const spineWeight = 1.0 - 0.22 * u;
              shade *= 1 - 0.29 * env * coverage * proximity * spineWeight;
            }
          }
          // 柔和暖白纸张色温，阴影处微暖、亮部干净
          color.setXYZ(index, shade, shade * 0.996, shade * 0.986);
        }
      }
      if (!shadowInfo) {
        position.needsUpdate = true;
        mesh.geometry.boundingSphere = null;
      }
      color.needsUpdate = true;
    }

    createTurnLeafSideGeometry(isBack) {
      const THREE = this.THREE;
      const cols = SEG_X + 1;
      const rows = SEG_Y + 1;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(cols * rows * 3);
      const uv = new Float32Array(cols * rows * 2);
      const col = new Float32Array(cols * rows * 3);
      const idx = [];
      for (let iy = 0; iy < rows; iy++) {
        const v = iy / SEG_Y;
        for (let ix = 0; ix < cols; ix++) {
          const u = ix / SEG_X;
          const k = iy * cols + ix;
          uv[k * 2] = isBack ? 1 - u : u;
          uv[k * 2 + 1] = v;
        }
      }
      for (let iy = 0; iy < SEG_Y; iy++) {
        for (let ix = 0; ix < SEG_X; ix++) {
          const a = iy * cols + ix;
          const b = a + 1;
          const c = a + cols;
          const d = c + 1;
          if (!isBack) idx.push(a, b, d, a, d, c);
          else idx.push(a, d, b, a, c, d);
        }
      }
      const posAttr = new THREE.BufferAttribute(pos, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      const colAttr = new THREE.BufferAttribute(col, 3);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute("position", posAttr);
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      geo.setAttribute("color", colAttr);
      geo.setIndex(idx);
      return geo;
    }

    updateTurnLeafGeometry(progress, dir) {
      // dir: 1 = 向后翻（右→左）, -1 = 向前翻（左→右）
      const cols = SEG_X + 1;
      const rows = SEG_Y + 1;
      const count = cols * rows;
      const w = this.pageWidth;
      const h = w * this.pageAspect;
      const ds = w / SEG_X;
      const dyStep = h / SEG_Y;

      if (!this._leafX || this._leafX.length !== count) {
        this._leafX = new Float32Array(count);
        this._leafZ = new Float32Array(count);
        this._shadowInfo = {
          minX: new Float32Array(rows),
          maxX: new Float32Array(rows),
          peakZ: new Float32Array(rows),
          env: 0
        };
      }
      const lx = this._leafX;
      const lz = this._leafZ;
      const shadowInfo = this._shadowInfo;

      // 高倍率放大时平滑收低翻页最大拱高，防止翻起纸页撞入相机近裁剪面
      const baseDist = this.camera ? this.fitHeight() / (2 * Math.tan(this.camera.fov * Math.PI / 360)) : 3;
      const camDist = baseDist / Math.max(0.75, this.zoom);
      const zScale = clamp((camDist - 0.26) / (w * 0.92), 0.18, 1.0);

      const t = easeTurnProgress(progress);
      const s = dir === 1 ? t : 1 - t; // 0=右平放, 1=左平放
      const envGlobal = Math.sin(Math.PI * s);
      const shadowEnv = smoothstep(0, 0.07, progress) * smoothstep(1, 0.93, progress);
      shadowInfo.env = shadowEnv;

      // 1. 链式弧长守恒积分：每行从书脊出发按真实局部角度逐段延展，实现揭角领先→空中柔弧→尾缘甩落
      for (let iy = 0; iy < rows; iy++) {
        const v = iy / SEG_Y;
        const rowOffset = iy * cols;
        // 底角（v=0）略先揭起、顶边（v=1）柔和随行，形成自然斜向翻书卷角
        const rowLag = (v - 0.5) * 0.18 * envGlobal * dir;
        const sRow = clamp(s - rowLag, 0, 1);
        const pRow = dir === 1 ? sRow : 1 - sRow; // 该行自身 0(起) → 1(落) 进度
        const air = Math.sin(Math.PI * sRow);

        // 三段式物理弯曲：前段轻柔揭角翘起，中后段空气后曳并在落地前形成铺平波
        const peelPhase = clamp(pRow / 0.42, 0, 1);
        const peelLead = 0.54 * Math.sin(Math.PI * peelPhase) * (1 - pRow * 0.7);
        const airTrail = -0.66 * Math.pow(air, 1.25) * smoothstep(0.14, 0.74, pRow);
        const cornerCurl = 0.34 * (1 - v) * Math.sin(Math.PI * clamp(pRow / 0.48, 0, 1));
        const totalBend = (peelLead + airTrail + cornerCurl) * dir;

        let cx = 0;
        let cz = 0.0022;
        lx[rowOffset] = cx;
        lz[rowOffset] = cz;
        let rowMinX = 1e9;
        let rowMaxX = -1e9;
        let rowPeakZ = 0;

        for (let ix = 1; ix < cols; ix++) {
          const uMid = (ix - 0.5) / SEG_X;
          const u = ix / SEG_X;
          const restSlope = pageArchSlope(uMid, this.flatness);
          const angR = Math.atan2(restSlope, 1);
          const angL = Math.PI - angR;
          const baseTheta = lerp(angR, angL, sRow);
          // 书脊近侧柔性过渡，外缘自由弯曲
          const uFlex = Math.pow(uMid, 1.3);
          const theta = clamp(baseTheta + totalBend * uFlex, -0.32, Math.PI + 0.32);

          cx += Math.cos(theta) * ds;
          cz += Math.sin(theta) * ds * zScale;

          // 与下方静止书页剖面平滑托底，起止完全贴合且绝不穿模
          const uGround = clamp(Math.abs(cx) / w, 0, 1);
          const gZ = pageArchZ(uGround, this.flatness);
          const minZ = gZ + 0.0022 + 0.0045 * air * u;
          if (cz < minZ) cz = minZ;

          lx[rowOffset + ix] = cx;
          lz[rowOffset + ix] = cz;

          // 沿左上主光 (-0.28, 0.20, 0.94) 投影到下方书叠平面，记录阴影覆盖范围
          const dzAbove = Math.max(0, cz - gZ);
          if (dzAbove > 0.004) {
            const projX = cx + dzAbove * 0.30;
            if (projX < rowMinX) rowMinX = projX;
            if (projX > rowMaxX) rowMaxX = projX;
            if (dzAbove > rowPeakZ) rowPeakZ = dzAbove;
          }
        }
        shadowInfo.minX[iy] = rowMinX;
        shadowInfo.maxX[iy] = rowMaxX;
        shadowInfo.peakZ[iy] = rowPeakZ;
      }

      // 2. 由真实 3D 曲面坐标计算精确法线与双面定向柔和光照（含纸背微透光与起止零色差融合）
      const halfThick = 0.0012;
      const fPosAttr = this.turnFrontMesh.geometry.getAttribute("position");
      const fColAttr = this.turnFrontMesh.geometry.getAttribute("color");
      const bPosAttr = this.turnBackMesh.geometry.getAttribute("position");
      const bColAttr = this.turnBackMesh.geometry.getAttribute("color");
      const fPos = fPosAttr.array;
      const fCol = fColAttr.array;
      const bPos = bPosAttr.array;
      const bCol = bColAttr.array;

      const lightX = -0.28, lightY = 0.20, lightZ = 0.94;
      const airBlend = smoothstep(0, 0.14, envGlobal);

      for (let iy = 0; iy < rows; iy++) {
        const v = iy / SEG_Y;
        const y = (v - 0.5) * h;
        const iy0 = iy > 0 ? iy - 1 : iy;
        const iy1 = iy < rows - 1 ? iy + 1 : iy;
        const dvY = (iy1 - iy0) * dyStep;
        const rowOffset = iy * cols;

        for (let ix = 0; ix < cols; ix++) {
          const u = ix / SEG_X;
          const k = rowOffset + ix;
          const k3 = k * 3;
          const x = lx[k];
          const z = lz[k];

          const ix0 = ix > 0 ? ix - 1 : ix;
          const ix1 = ix < cols - 1 ? ix + 1 : ix;
          const tux = lx[rowOffset + ix1] - lx[rowOffset + ix0];
          const tuz = lz[rowOffset + ix1] - lz[rowOffset + ix0];
          const tvx = lx[iy1 * cols + ix] - lx[iy0 * cols + ix];
          const tvz = lz[iy1 * cols + ix] - lz[iy0 * cols + ix];

          // N = T_u × T_v，平放右页时指向 +z
          let nx = -tuz * dvY;
          let ny = tuz * tvx - tux * tvz;
          let nz = tux * dvY;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen; ny /= nLen; nz /= nLen;

          fPos[k3] = x + nx * halfThick;
          fPos[k3 + 1] = y + ny * halfThick;
          fPos[k3 + 2] = z + nz * halfThick;
          bPos[k3] = x - nx * halfThick;
          bPos[k3 + 1] = y - ny * halfThick;
          bPos[k3 + 2] = z - nz * halfThick;

          // 书脊沟槽柔和 AO
          const spineAO = 1 - (0.08 * Math.pow(1 - u, 12)) * (1 - this.flatness * 0.45);
          // 正面与背面分别按各自真实法线受光，背面附加柔和透射环境光避免死黑
          const dotF = nx * lightX + ny * lightY + nz * lightZ;
          const dynFront = spineAO * (0.76 + 0.25 * clamp(dotF, 0, 1) + 0.05 * clamp(-dotF, 0, 1));
          const dynBack = spineAO * (0.76 + 0.25 * clamp(-dotF, 0, 1) + 0.05 * clamp(dotF, 0, 1));

          const restFront = pageShade(u, this.flatness, 1);
          const restBack = pageShade(u, this.flatness, -1);
          const fLight = clamp(lerp(restFront, dynFront, airBlend), 0.52, 1.0);
          const bLight = clamp(lerp(restBack, dynBack, airBlend), 0.52, 1.0);

          fCol[k3] = fLight; fCol[k3 + 1] = fLight * 0.996; fCol[k3 + 2] = fLight * 0.986;
          bCol[k3] = bLight; bCol[k3 + 1] = bLight * 0.996; bCol[k3 + 2] = bLight * 0.986;
        }
      }

      this.updatePageSurface(this.leftPage, -1, h, shadowInfo);
      this.updatePageSurface(this.rightPage, 1, h, shadowInfo);
      fPosAttr.needsUpdate = true;
      fColAttr.needsUpdate = true;
      bPosAttr.needsUpdate = true;
      bColAttr.needsUpdate = true;
    }

    updateEdge(mesh, sign, y, bottomZ, fore = false) {
      const geo = mesh.geometry;
      const segments = fore ? 1 : SEG_X;
      if (!geo.attributes.position) {
        const uv = [], indices = [];
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          if (fore) uv.push(1, t, 0, t);
          else uv.push(t, 1, t, 0);
          const a = i * 2;
          if (i < segments) indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        }
        geo.setAttribute("uv", new this.THREE.Float32BufferAttribute(uv, 2));
        geo.setAttribute("position", new this.THREE.BufferAttribute(new Float32Array((segments + 1) * 6), 3).setUsage(this.THREE.DynamicDrawUsage));
        geo.setIndex(indices);
      }
      const pos = geo.attributes.position;
      for (let i = 0; i <= segments; i++) {
        const u = fore ? 1 : i / segments;
        const x = sign * this.pageWidth * u;
        const row = fore && !i ? -y : y;
        pos.setXYZ(i * 2, x, row, pageArchZ(u, this.flatness) - 0.0005);
        // 下层纸张向外微展，俯视时仍能看到书口层次。
        const spread = 0.012 - bottomZ * 0.12;
        pos.setXYZ(i * 2 + 1, x * (1 + spread), row + Math.sign(row) * 0.012 * u, bottomZ);
      }
      pos.needsUpdate = true;
      geo.boundingSphere = null;
    }

    rebuildGeometry() {
      if (!this.THREE || !this.bookGroup) return;
      pageFlatness.value = this.flatness;
      const w = this.pageWidth;
      const h = w * this.pageAspect;
      this.highlightMesh?.scale.set(w, h, 1 - this.flatness);
      const total = Math.max(2, this.totalPagesForMode());
      const ratio = clamp((this.currentPage - 1) / Math.max(1, total - 1), 0, 1);
      const maxStack = clamp(0.032 + total * 0.0022, 0.038, 0.115);
      const flatScale = 1 - this.flatness * 0.65;
      const leftH = Math.max(0.016, maxStack * (0.18 + 0.82 * ratio)) * flatScale;
      const rightH = Math.max(0.016, maxStack * (0.18 + 0.82 * (1 - ratio))) * flatScale;
      const boardPadX = 0.023;
      const boardPadY = 0.022;
      const boardZ = -Math.max(leftH, rightH) - 0.016;
      const stackBottomZ = boardZ + 0.0095;

      this.updatePageSurface(this.leftPage, -1, h);
      this.updatePageSurface(this.rightPage, 1, h);
      this.updateEdge(this.edgeLeftTail, -1, -h / 2, stackBottomZ);
      this.updateEdge(this.edgeLeftHead, -1, h / 2, stackBottomZ);
      this.updateEdge(this.edgeLeftFore, -1, h / 2, stackBottomZ, true);
      this.updateEdge(this.edgeRightTail, 1, -h / 2, stackBottomZ);
      this.updateEdge(this.edgeRightHead, 1, h / 2, stackBottomZ);
      this.updateEdge(this.edgeRightFore, 1, h / 2, stackBottomZ, true);

      // 硬壳封面（略宽于纸页以露出包边与衬纸）
      const bw = w + boardPadX;
      const bh = h + boardPadY * 2;
      const coverY = 0.006 * (1 - this.flatness);
      this.boardLeft.scale.set(bw, bh, 0.9);
      this.boardLeft.position.set(-bw / 2 - 0.006, coverY, boardZ);

      this.boardRight.scale.set(bw, bh, 0.9);
      this.boardRight.position.set(bw / 2 + 0.006, coverY, boardZ);

      this.spineBar.scale.set(0.875, bh, 0.020 / 0.022);
      this.spineBar.position.set(0, coverY, boardZ - 0.002);

      this.endLeft.scale.set(bw - 0.009, bh - 0.010, 1);
      this.endLeft.position.set(-bw / 2 - 0.006, coverY, boardZ + 0.0095);

      this.endRight.scale.set(bw - 0.009, bh - 0.010, 1);
      this.endRight.position.set(bw / 2 + 0.006, coverY, boardZ + 0.0095);

      this.shadowMesh.scale.set(bw * 2.54 / 2.5, bh * 1.26 / 1.8, 1);
      this.shadowMesh.position.set(0.006, -0.010, boardZ - 0.012);

      this.invalidate();
    }

    fitHeight() {
      const { width, height } = this.renderer.domElement;
      return Math.max(this.pageAspect + 0.058, 2.10 * height / width);
    }

    updateCamera() {
      if (!this.camera || !this.canvasHost) return;
      const canvas = this.renderer.domElement;
      this.camera.aspect = canvas.width / canvas.height;
      const baseDist = this.fitHeight() / (2 * Math.tan(this.camera.fov * Math.PI / 360));
      const dist = baseDist / this.zoom;
      const tiltY = -baseDist * 0.105 * (1 - smoothstep(1, 1.65, this.zoom));

      this.camera.position.set(this.panX, this.panY + tiltY, dist);
      this.camera.lookAt(this.panX, this.panY, 0);
      this.camera.updateProjectionMatrix();
      // 在每帧的新视角下，把同一纸面位置移回指针，包含书页逐渐展平产生的位移。
      const anchor = this.zoomAnchor;
      if (anchor) {
        this.camera.updateMatrixWorld();
        this.ray.setFromCamera(anchor.pointer, this.camera);
        this.focusPlane.constant = -anchor.height * (1 - this.flatness);
        this.ray.ray.intersectPlane(this.focusPlane, this.focusPoint);
        this.panX += anchor.x - this.focusPoint.x;
        this.panY += anchor.y - this.focusPoint.y;
        this.targetPanX = this.camera.position.x = this.panX;
        this.targetPanY = this.panY;
        this.camera.position.y = this.panY + tiltY;
      }

      if (this.deskMesh) {
        const s = this.fitHeight() * Math.max(1, this.camera.aspect) * 1.16 / Math.min(1, this.zoom);
        this.deskMesh.scale.set(s / 18, s / 12, 1);
        this.deskMesh.position.set(this.panX, this.panY, -0.20);
      }
    }

    resetView(immediate = false) {
      this.zoomAnchor = null;
      this.columnView = false;
      this.overlay.classList.remove("book-zoomed");
      this.targetZoom = 1;
      this.targetPanX = 0;
      this.targetPanY = 0;
      if (immediate) {
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
        this.flatness = 0;
        this.rebuildGeometry();
      }
      this.updateZoomUI();
      if (!immediate) this.scheduleHighResRefresh();
      this.invalidate();
    }

    updateZoomUI() {
      this.overlay.classList.toggle("book-zoomed", this.targetZoom > 1.08);
      const pct = `${Math.round(this.targetZoom * 100)}%`;
      if (this.ui?.zoomLabel) this.ui.zoomLabel.textContent = pct;
      if (this.ui?.zoomResetBtn) this.ui.zoomResetBtn.hidden = Math.abs(this.targetZoom - 1) < 0.02;
    }

    updateModeUI() {
      if (!this.ui?.modeButtons) return;
      this.ui.modeButtons.forEach(btn => {
        const mode = btn.dataset.bookMode;
        if (mode === "paired") btn.hidden = !this.hasTranslation || !this.allowPaired;
        else if (mode === "translation") btn.hidden = !this.hasTranslation;
        else btn.hidden = false;
        btn.classList.toggle("active", mode === this.contentMode);
      });
    }

    updatePageUI() {
      const total = this.totalPagesForMode();
      const spread = this.spreadForPage(this.currentPage);
      if (this.ui?.pageInput && document.activeElement !== this.ui.pageInput) {
        this.ui.pageInput.value = String(spread.anchor);
      }
      if (this.ui?.pageTotal) {
        if (this.contentMode === "paired") {
          this.ui.pageTotal.textContent = total ? `/ ${total}` : "";
        } else {
          const right = spread.right.page;
          const rangeLabel = right && right !== spread.left.page ? `–${right}` : "";
          this.ui.pageTotal.textContent = total ? `${rangeLabel} / ${total}` : "";
        }
      }
      const canPrev = spread.anchor > 1;
      const step = this.contentMode === "paired" ? 1 : 2;
      const canNext = total > 0 && spread.anchor + step <= total;
      if (this.ui?.prevBtn) this.ui.prevBtn.disabled = !canPrev;
      if (this.ui?.nextBtn) this.ui.nextBtn.disabled = !canNext;
      if (this.ui?.prevZone) this.ui.prevZone.style.cursor = canPrev ? "pointer" : "default";
      if (this.ui?.nextZone) this.ui.nextZone.style.cursor = canNext ? "pointer" : "default";
    }

    setContentMode(mode) {
      if (mode === "translation" && !this.hasTranslation) return;
      if (mode === "paired" && (!this.hasTranslation || !this.allowPaired)) return;
      this.clearHighlight();
      this.contentMode = mode;
      const total = this.totalPagesForMode();
      if (total > 0) this.currentPage = clamp(this.currentPage, 1, total);
      this.turnAnim = null;
      this.turnFrontMat.map = this.turnBackMat.map = this.blankTex;
      this.setBackTexture(this.turnFrontMat, null);
      this.setBackTexture(this.turnBackMat, null);
      this.turnFrontMesh.visible = false;
      this.turnBackMesh.visible = false;
      this.updateModeUI();
      this.updatePageUI();
      this.rebuildGeometry();
      this.showSpreadImmediate(this.currentPage);
    }

    turnPrev() {
      const step = this.contentMode === "paired" ? 1 : 2;
      const spread = this.spreadForPage(this.currentPage);
      if (spread.anchor <= 1) return;
      this.goToPage(Math.max(1, spread.anchor - step), false, -1);
    }

    turnNext() {
      const total = this.totalPagesForMode();
      const step = this.contentMode === "paired" ? 1 : 2;
      const spread = this.spreadForPage(this.currentPage);
      if (!total || spread.anchor + step > total) return;
      this.goToPage(Math.min(total, spread.anchor + step), false, 1);
    }

    goToPage(page, immediate = false, forcedDir = 0) {
      const total = this.totalPagesForMode();
      if (!total) return;
      const prevSpread = this.spreadForPage(this.currentPage);
      const nextSpread = this.spreadForPage(clamp(page, 1, total));
      if (nextSpread.anchor === prevSpread.anchor) return;
      const dir = forcedDir || (nextSpread.anchor > prevSpread.anchor ? 1 : -1);
      const wasTurning = Boolean(this.turnAnim);
      this.clearHighlight();
      this.currentPage = nextSpread.anchor;
      this.zoomAnchor = null;
      if (this.renderer && this.targetZoom > 1.08) {
        const slot = (this.panX > 0 || !nextSpread.left.page) && nextSpread.right.page ? nextSpread.right : nextSpread.left;
        const first = this.callbacks.readingBox?.(slot.page, null, slot.pane);
        const halfHeight = this.fitHeight() / (2 * this.targetZoom);
        const top = (0.5 - (first?.[1] ?? 0.06)) * this.pageAspect;
        // 放大状态下翻页改为丝滑平移目标位置，与 3D 翻页动画同步过渡
        this.targetPanY = Math.max(0, top - halfHeight * 0.9);
        if (this.columnView && first) {
          this.targetPanX = (slot === nextSpread.left ? -1 : 0) + (first[0] + first[2]) / 2;
        }
        if (immediate) {
          this.panX = this.targetPanX;
          this.panY = this.targetPanY;
        }
      }
      this.updatePageUI();

      if (immediate || !this.renderer || !this.turnFrontMat) {
        this.turnAnim = null;
        if (this.turnFrontMat && this.turnBackMat) {
          this.turnFrontMat.map = this.turnBackMat.map = this.blankTex;
          this.setBackTexture(this.turnFrontMat, null);
          this.setBackTexture(this.turnBackMat, null);
          this.turnFrontMesh.visible = false;
          this.turnBackMesh.visible = false;
        }
        this.rebuildGeometry();
        this.showSpreadImmediate(this.currentPage);
        return;
      }

      const prevLeft = this.getCachedTexture(prevSpread.left.pane, prevSpread.left.page) || this.leftTex || this.blankTex;
      const prevRight = this.getCachedTexture(prevSpread.right.pane, prevSpread.right.page) || this.rightTex || this.blankTex;
      const nextLeft = this.getCachedTexture(nextSpread.left.pane, nextSpread.left.page) || this.placeholderFor(nextSpread.left);
      const nextRight = this.getCachedTexture(nextSpread.right.pane, nextSpread.right.page) || this.placeholderFor(nextSpread.right);

      if (dir === 1) {
        // 右页翻向左侧
        this.turnFrontMat.map = prevRight;
        this.turnBackMat.map = nextLeft;
        this.turnFrontMat.needsUpdate = true;
        this.turnBackMat.needsUpdate = true;
        this.setPageMeshTexture("left", prevLeft);
        this.setPageMeshTexture("right", nextRight);
      } else {
        // 左页翻向右侧
        this.turnFrontMat.map = nextRight;
        this.turnBackMat.map = prevLeft;
        this.turnFrontMat.needsUpdate = true;
        this.turnBackMat.needsUpdate = true;
        this.setPageMeshTexture("left", nextLeft);
        this.setPageMeshTexture("right", prevRight);
      }

      // 连续快速翻页时自动提速，保持跟手不粘滞
      const duration = wasTurning ? Math.round(TURN_MS * 0.72) : TURN_MS;
      this.turnAnim = { start: performance.now(), duration, dir, targetPage: nextSpread.anchor };
      this.setBackTexture(this.turnFrontMat, this.turnBackMat.map);
      this.setBackTexture(this.turnBackMat, this.turnFrontMat.map);
      this.turnFrontMesh.visible = true;
      this.turnBackMesh.visible = true;
      this.updateTurnLeafGeometry(0, dir);
      this.invalidate();

      // 异步确保新页面纹理到位（放大翻页直接预拉目标清晰度或先快显预览）
      this.requestSpreadTextures(nextSpread, 1024);
    }

    placeholderFor(slot) {
      return slot.page > 0 ? this.blankTex : this.endTex;
    }

    setBackTexture(mat, tex) {
      const uniforms = mat?.userData?.pageUniforms;
      if (!uniforms) return;
      const valid = Boolean(tex && tex !== this.blankTex && tex !== this.endTex);
      uniforms.backMap.value = valid ? tex : this.blankTex;
      uniforms.showThrough.value = valid ? SHOW_THROUGH : 0;
    }

    backSlotFor(slot, side) {
      if (!slot?.page) return null;
      const targetPage = side === "left" ? slot.page - 1 : slot.page + 1;
      const maxPage = slot.pane === "translation" ? this.pageCounts.translation : this.pageCounts.source;
      if (targetPage < 1 || targetPage > maxPage) return null;
      return { pane: slot.pane, page: targetPage };
    }

    syncBackTextures() {
      if (!this.leftMat || !this.rightMat) return;
      const spread = this.spreadForPage(this.currentPage);
      const leftBack = this.backSlotFor(spread.left, "left");
      const rightBack = this.backSlotFor(spread.right, "right");
      this.setBackTexture(this.leftMat, leftBack ? this.getCachedTexture(leftBack.pane, leftBack.page) : null);
      this.setBackTexture(this.rightMat, rightBack ? this.getCachedTexture(rightBack.pane, rightBack.page) : null);
      if (this.turnAnim) {
        this.setBackTexture(this.turnFrontMat, this.turnBackMat.map);
        this.setBackTexture(this.turnBackMat, this.turnFrontMat.map);
      }
    }

    setPageMeshTexture(side, tex) {
      const mat = side === "left" ? this.leftMat : this.rightMat;
      mat.map = tex || this.blankTex;
      if (side === "left") this.leftTex = mat.map;
      else this.rightTex = mat.map;
      this.invalidate();
    }

    showSpreadImmediate(page) {
      const spread = this.spreadForPage(page);
      const lt = this.getCachedTexture(spread.left.pane, spread.left.page);
      const rt = this.getCachedTexture(spread.right.pane, spread.right.page);
      this.setPageMeshTexture("left", lt || this.placeholderFor(spread.left));
      this.setPageMeshTexture("right", rt || this.placeholderFor(spread.right));
      this.syncBackTextures();
      const visible = [spread.left, spread.right].filter(slot => slot.page);
      this.trimCachedImages(new Set(visible.map(slot => this.cacheKey(slot.pane, slot.page))));
      const primary = visible[0];
      const cached = primary && this.texCache.get(this.cacheKey(primary.pane, primary.page));
      if (cached) this.setAspect(cached.aspect);
      const width = this.pagePixelWidth();
      const preview = width > 1024 && visible.some(slot => !this.texCache.has(this.cacheKey(slot.pane, slot.page)));
      this.requestSpreadTextures(spread, preview ? 1024 : width);
      if (preview) this.scheduleHighResRefresh();
      this.prefetchNeighbors(spread.anchor);
    }

    pagePixelWidth() {
      const baseHeight = this.fullPixelHeight > 1 ? this.fullPixelHeight : this.renderer.domElement.height;
      const fit = baseHeight / this.fitHeight();
      // 双页小字提高源图采样率，放大时沿用原有显存预算。
      const sampling = Math.max(2.6, 1.4 * this.targetZoom);
      const width = Math.ceil(fit * sampling / 128) * 128;
      return Math.min(clamp(width, 1152, this.maxPageWidth), Math.floor(this.maxTexSize / Math.max(1, this.pageAspect)));
    }

    cacheKey(pane, page) {
      return `${pane}:${page}`;
    }

    getCachedTexture(pane, page) {
      if (!page || page <= 0) return null;
      const entry = this.texCache.get(this.cacheKey(pane, page));
      if (!entry) return null;
      entry.usedAt = performance.now();
      return entry.tex;
    }

    // 纹理上传 GPU 后释放 CPU 侧大 Base64 字符串与解码位图，仅保留当前可见双页供双击图片裁剪
    releaseTextureCPU(entry) {
      if (!entry?.img || !this.renderer) return;
      if (!entry.gpuReady) {
        this.renderer.initTexture(entry.tex);
        entry.gpuReady = true;
      }
      const img = entry.img;
      entry.tex.image = { width: entry.imgW, height: entry.imgH };
      entry.img = null;
      try { img.src = ""; } catch (_) {}
    }

    trimCachedImages(keepKeys) {
      for (const [k, entry] of this.texCache.entries()) {
        if (!keepKeys.has(k) && entry.img) this.releaseTextureCPU(entry);
      }
    }

    clearCache() {
      for (const entry of this.texCache.values()) {
        if (entry.img) {
          try { entry.img.src = ""; } catch (_) {}
          entry.img = null;
        }
        entry.tex?.dispose?.();
      }
      this.texCache.clear();
      this.cacheBytes = 0;
    }

    evictCacheIfNeeded(protectedKeys) {
      if (this.cacheBytes <= this.cacheBudget) return;
      const activeBack = new Set([
        this.leftMat?.userData?.pageUniforms?.backMap?.value,
        this.rightMat?.userData?.pageUniforms?.backMap?.value,
        this.turnFrontMat?.userData?.pageUniforms?.backMap?.value,
        this.turnBackMat?.userData?.pageUniforms?.backMap?.value
      ]);
      const candidates = [];
      for (const [k, v] of this.texCache.entries()) {
        if (!protectedKeys.has(k) && v.tex !== this.turnFrontMat.map && v.tex !== this.turnBackMat.map && !activeBack.has(v.tex)) {
          candidates.push([k, v]);
        }
      }
      candidates.sort((a, b) => a[1].usedAt - b[1].usedAt);
      while (this.cacheBytes > this.cacheBudget && candidates.length) {
        const [k, v] = candidates.shift();
        this.texCache.delete(k);
        this.cacheBytes -= v.bytes;
        if (v.img) {
          try { v.img.src = ""; } catch (_) {}
          v.img = null;
        }
        v.tex?.dispose?.();
      }
    }

    requestSpreadTextures(spread, width) {
      for (const key of this.hoverPages.keys()) {
        if (![spread.left, spread.right].some(s => this.cacheKey(s.pane, s.page) === key)) this.hoverPages.delete(key);
      }
      this.renderQueue.length = 0;
      const slots = [spread.left, spread.right].filter(s => s.page > 0);
      for (const s of slots) this.enqueueRender(s.pane, s.page, width, true);
    }

    prefetchNeighbors(anchor) {
      const total = this.totalPagesForMode();
      const step = this.contentMode === "paired" ? 1 : 2;
      const width = 1024;
      for (const target of [anchor + step, anchor - step]) {
        if (target < 1 || target > total) continue;
        const sp = this.spreadForPage(target);
        if (sp.left.page > 0) this.enqueueRender(sp.left.pane, sp.left.page, width, false);
        if (sp.right.page > 0) this.enqueueRender(sp.right.pane, sp.right.page, width, false);
      }
    }

    enqueueRender(pane, page, width, highPriority) {
      const key = this.cacheKey(pane, page);
      const cached = this.texCache.get(key);
      if (cached && cached.width >= width) {
        cached.usedAt = performance.now();
        return;
      }
      const existing = this.renderQueue.find(item => item.key === key);
      if (existing) {
        existing.width = Math.max(existing.width, width);
        if (highPriority && !existing.highPriority) {
          existing.highPriority = true;
          this.renderQueue.sort((a, b) => Number(b.highPriority) - Number(a.highPriority));
        }
        return;
      }
      const task = { key, pane, page, width, highPriority, epoch: this.renderEpoch };
      if (highPriority) this.renderQueue.unshift(task);
      else this.renderQueue.push(task);
      this.pumpQueue();
    }

    pumpQueue() {
      if (!this.opened || !this.renderQueue.length) return;
      // 当前可见双页允许双路并发（原文预览与译文自加载互不阻塞），后台预取保持单路
      const maxWorkers = this.renderQueue[0]?.highPriority ? 2 : 1;
      while (this.activeWorkers < maxWorkers && this.renderQueue.length) {
        const idx = this.renderQueue.findIndex(item => !this.inFlightKeys.has(item.key));
        if (idx < 0) break;
        const [task] = this.renderQueue.splice(idx, 1);
        void this.runRenderTask(task);
      }
    }

    async runRenderTask(task) {
      this.activeWorkers++;
      this.inFlightKeys.add(task.key);
      try {
        if (!this.opened || task.epoch !== this.renderEpoch) return;
        // 后台预取全面为翻页、拖动、缩放阻尼动画让路，避免主线程解码/上传引发瞬时掉帧
        while (this.opened && task.epoch === this.renderEpoch
          && (this.dragging
            || (!task.highPriority && (this.turnAnim || this.rafID || this.highResTimer))
            || (task.highPriority && this.highResTimer && task.width > 1024))) {
          await new Promise(resolve => setTimeout(resolve, 60));
        }
        if (!this.opened || task.epoch !== this.renderEpoch) return;
        const cached = this.texCache.get(task.key);
        if (cached && cached.width >= task.width) return;

        let result;
        try {
          result = await this.callbacks?.renderPage?.({ pane: task.pane, pageNumber: task.page, maxWidth: task.width });
        } catch (_) {
          return;
        }
        if (!this.opened || task.epoch !== this.renderEpoch || !result?.available || !result.dataURL) return;
        const img = new Image();
        img.src = result.dataURL;
        try { await img.decode(); } catch (_) { return; }
        // 已经在途的高清页或后台预取页等待交互/动画静止再上传 GPU，杜绝翻页微卡顿
        while (this.opened && task.epoch === this.renderEpoch
          && ((task.width > 1024 && this.texCache.has(task.key) && (this.dragging || this.highResTimer) && !this.turnAnim)
            || (!task.highPriority && (this.dragging || this.turnAnim || this.rafID)))) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (!this.opened || task.epoch !== this.renderEpoch) return;

        const spread = this.spreadForPage(this.currentPage);
        const primary = spread.left.page ? spread.left : spread.right;
        const imgW = img.naturalWidth;
        const imgH = img.naturalHeight;
        const aspect = clamp(imgH / imgW, 0.7, 1.85);
        if (!this.turnAnim && primary.pane === task.pane && primary.page === task.page) this.setAspect(aspect);
        const visible = [spread.left, spread.right].some(slot => slot.pane === task.pane && slot.page === task.page);
        if (task.width > 1024 && (!visible || this.turnAnim)) {
          try { img.src = ""; } catch (_) {}
          return;
        }

        const tex = new this.THREE.Texture(img);
        tex.colorSpace = this.THREE.NoColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = this.THREE.LinearMipmapLinearFilter;
        tex.magFilter = this.THREE.LinearFilter;
        tex.anisotropy = this.maxAnisotropy;
        tex.needsUpdate = true;

        const old = this.texCache.get(task.key);
        // RGBA 纹理及其 Mipmap 金字塔显存估算
        const bytes = Math.ceil(imgW * imgH * 4 * (4 / 3));
        this.cacheBytes += bytes - (old?.bytes || 0);
        const entry = { tex, img, imgW, imgH, gpuReady: false, width: task.width, bytes, aspect, usedAt: performance.now() };
        this.texCache.set(task.key, entry);
        const leftBack = this.backSlotFor(spread.left, "left");
        const rightBack = this.backSlotFor(spread.right, "right");
        const protectedKeys = new Set([
          this.cacheKey(spread.left.pane, spread.left.page),
          this.cacheKey(spread.right.pane, spread.right.page),
          ...(leftBack ? [this.cacheKey(leftBack.pane, leftBack.page)] : []),
          ...(rightBack ? [this.cacheKey(rightBack.pane, rightBack.page)] : [])
        ]);
        if (spread.left.pane === task.pane && spread.left.page === task.page) {
          if (this.turnAnim && this.turnAnim.dir === 1) {
            this.turnBackMat.map = tex;
            this.turnBackMat.needsUpdate = true;
          } else {
            this.setPageMeshTexture("left", tex);
          }
        }
        if (spread.right.pane === task.pane && spread.right.page === task.page) {
          if (this.turnAnim && this.turnAnim.dir === -1) {
            this.turnFrontMat.map = tex;
            this.turnFrontMat.needsUpdate = true;
          } else {
            this.setPageMeshTexture("right", tex);
          }
        }
        this.syncBackTextures();
        const isBackTex = (leftBack && leftBack.pane === task.pane && leftBack.page === task.page)
          || (rightBack && rightBack.pane === task.pane && rightBack.page === task.page);
        if (old && old.tex !== tex) {
          // 确保当前翻页叶面和静止页未引用旧纹理再释放
          if (this.leftMat.map === old.tex) this.setPageMeshTexture("left", tex);
          if (this.rightMat.map === old.tex) this.setPageMeshTexture("right", tex);
          if (this.turnFrontMat.map === old.tex) {
            this.turnFrontMat.map = tex;
            this.turnFrontMat.needsUpdate = true;
          }
          if (this.turnBackMat.map === old.tex) {
            this.turnBackMat.map = tex;
            this.turnBackMat.needsUpdate = true;
          }
          this.syncBackTextures();
          if (old.img) {
            try { old.img.src = ""; } catch (_) {}
            old.img = null;
          }
          old.tex.dispose();
        }
        this.evictCacheIfNeeded(protectedKeys);
        if (visible) {
          this.invalidate();
        } else if (this.texCache.has(task.key)) {
          // 非当前可见页在空闲时上传 GPU 并立即释放 CPU 侧图像与 Base64 副本
          this.releaseTextureCPU(entry);
          if (isBackTex) this.invalidate();
        }
      } finally {
        this.inFlightKeys.delete(task.key);
        this.activeWorkers--;
        this.pumpQueue();
      }
    }

    setAspect(aspect) {
      if (Math.abs(aspect - this.pageAspect) < 0.005) return;
      this.pageAspect = aspect;
      this.rebuildGeometry();
      this.scheduleHighResRefresh();
    }

    scheduleHighResRefresh() {
      this.clearHover();
      clearTimeout(this.highResTimer);
      this.highResTimer = setTimeout(() => {
        this.highResTimer = null;
        if (!this.opened || this.turnAnim) return;
        const spread = this.spreadForPage(this.currentPage);
        this.requestSpreadTextures(spread, this.pagePixelWidth());
        this.prefetchNeighbors(spread.anchor);
      }, 180);
    }

    pointerAt(event, rect = this.canvasHost.getBoundingClientRect()) {
      return {
        x: (event.clientX - rect.left) * 2 / rect.width - 1,
        y: 1 - (event.clientY - rect.top) * 2 / rect.height
      };
    }

    pageHit(event) {
      if (!this.camera) return null;
      this.ray.setFromCamera(this.pointerAt(event), this.camera);
      return this.ray.intersectObjects([this.leftPage, this.rightPage], false)[0];
    }

    pageLocation(hit) {
      const spread = this.spreadForPage(this.currentPage);
      const slot = hit.object === this.leftPage ? spread.left : spread.right;
      return { ...slot, point: { x: hit.uv.x, y: 1 - hit.uv.y } };
    }

    zoomAt(factor, clientX, clientY) {
      if (!this.camera) return;
      const nextZoom = clamp(this.targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(nextZoom - this.targetZoom) < 0.001) return;
      const pointer = this.pointerAt({ clientX, clientY });
      this.ray.setFromCamera(pointer, this.camera);
      const hit = this.ray.intersectObjects([this.leftPage, this.rightPage], false)[0];
      this.focusPlane.constant = 0;
      const point = hit?.point || this.ray.ray.intersectPlane(this.focusPlane, this.focusPoint);
      this.zoomAnchor = { pointer, x: point.x, y: point.y, height: hit ? pageArchZ(Math.abs(point.x), 0) : 0 };
      this.targetZoom = nextZoom;
      this.columnView = false;
      this.updateZoomUI();
      this.scheduleHighResRefresh();
      this.invalidate();
    }

    onWheel(event) {
      event.preventDefault();
      // Firefox/Gecko 在 Windows 上常以“行”(deltaMode=1)上报 deltaY，需先归一化为像素
      let delta = event.deltaY;
      if (event.deltaMode === 1) delta *= 28;
      else if (event.deltaMode === 2) delta *= 400;
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.0045 : 0.0015));
      this.zoomAt(factor, event.clientX, event.clientY);
    }

    clearHover() {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
      this.canvasHost.style.cursor = "";
      if (this.hoverRef) this.callbacks.showReference(null);
      this.hoverRef = null;
    }

    scheduleHover(event) {
      if (this.dragging || this.turnAnim || !this.callbacks.references) return;
      clearTimeout(this.hoverTimer);
      const { clientX, clientY } = event;
      const timer = this.hoverTimer = setTimeout(async () => {
        const hit = this.pageHit({ clientX, clientY });
        const location = hit && this.pageLocation(hit);
        if (!location?.page) return this.clearHover();
        const { pane, page, point } = location;
        const media = this.callbacks.mediaAt(location);
        this.canvasHost.style.cursor = media ? "zoom-in" : "";
        if (media) {
          if (this.hoverRef) this.callbacks.showReference(null);
          this.hoverRef = null;
          return;
        }
        // 只保留当前跨页的链接坐标，静止悬停不启动渲染循环。
        const key = this.cacheKey(pane, page);
        if (!this.hoverPages.has(key)) {
          this.hoverPages.set(key, this.callbacks.references(pane, page).catch(() => []));
        }
        const links = await this.hoverPages.get(key);
        if (this.hoverTimer !== timer) return;
        const ref = links.find(item => item.rects.some(rect =>
          global.LitMTrans.SentenceHighlight.contains(rect, point, .002)));
        if (ref === this.hoverRef) return;
        this.hoverRef = ref;
        this.callbacks.showReference(ref ? { pane, reference: { ...ref,
          anchor: { left: clientX, right: clientX, top: clientY - 6, bottom: clientY + 6 } } } : null);
      }, 100);
    }

    onDoubleClick(event) {
      if (this.dragMoved || this.turnAnim) return;
      this.clearHighlight();
      const hit = this.pageHit(event);
      const location = hit && this.pageLocation(hit);

      if (this.columnView || this.targetZoom >= 2.1) return this.resetView();
      const box = location?.page && this.callbacks.readingBox?.(location.page, location.point, location.pane);
      if (!box) return this.zoomAt(2.15 / this.targetZoom, event.clientX, event.clientY);
      const width = box[2] - box[0];
      const { width: w, height: h } = this.renderer.domElement;
      this.zoomAnchor = null;
      this.columnView = true;
      this.targetZoom = clamp(Math.min(0.82 * w / h, 1.1) * this.fitHeight() / width, 1.7, MAX_ZOOM);
      this.targetPanX = (hit.object === this.leftPage ? -1 : 0) + (box[0] + box[2]) / 2;
      const half = this.fitHeight() / (2 * this.targetZoom);
      this.targetPanY = clamp(hit.point.y, half - this.pageAspect / 2, this.pageAspect / 2 - half);
      this.updateZoomUI();
      this.scheduleHighResRefresh();
      this.invalidate();
    }

    clearHighlight() {
      this.clearHover();
      this.highlightRequest++;
      if (!this.highlightMesh) return;
      this.bookGroup.remove(this.highlightMesh);
      this.highlightMesh.geometry.dispose();
      this.highlightMesh.material.dispose();
      this.highlightMesh = null;
      this.invalidate();
    }

    async highlightPage(hit) {
      this.clearHighlight();
      if (!hit || this.contentMode !== "paired" || this.turnAnim) return;
      const request = this.highlightRequest;
      const marks = await this.callbacks.highlight(this.pageLocation(hit));
      if (!marks?.source?.length || !marks?.translation?.length || request !== this.highlightRequest) return;

      // 沿书页网格切分高亮条，缩放时与纸面共用相同的弧度变化。
      const vertices = [], indices = [];
      for (const side of ["source", "translation"]) {
        const lines = global.LitMTrans.SentenceHighlight.lineRects(marks[side], { clientWidth: 1, clientHeight: this.pageAspect })
          .map(r => [...r])
          .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
        // 平分相邻行轻微垂直重叠的边界（如行内公式撑高行框），避免出现双倍深色叠边
        for (let i = 1; i < lines.length; i++) {
          const curr = lines[i];
          for (let j = i - 1; j >= 0; j--) {
            const prev = lines[j];
            if (prev[3] <= curr[1]) continue;
            if (prev[2] <= curr[0] || curr[2] <= prev[0]) continue;
            if (curr[1] > prev[1] + (prev[3] - prev[1]) * 0.35) {
              const mid = (prev[3] + curr[1]) * 0.5;
              prev[3] = mid;
              curr[1] = mid;
            }
          }
        }
        for (const [left, top, right, bottom] of lines) {
          if (bottom <= top || right <= left) continue;
          const start = side === "source" ? 1 - right : left;
          const end = side === "source" ? 1 - left : right;
          const first = vertices.length / 3;
          for (let col = Math.floor(start * SEG_X); col <= Math.ceil(end * SEG_X); col++) {
            const u = clamp(col / SEG_X, start, end);
            const x = side === "source" ? -u : u;
            const z = pageArchZ(u, 0);
            const n = vertices.length / 3;
            vertices.push(x, 0.5 - top, z, x, 0.5 - bottom, z);
            if (n > first) indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
          }
        }
      }
      const T = this.THREE;
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
      geometry.setIndex(indices);
      // 用 LessDepth + 写深度，确保任意重叠片段只执行一次正片叠底，杜绝交界处变深
      const material = new T.MeshBasicMaterial({
        color: 0xffdf72, transparent: true, blending: T.MultiplyBlending,
        side: T.DoubleSide, depthTest: true, depthWrite: true, depthFunc: T.LessDepth
      });
      this.highlightMesh = new T.Mesh(geometry, material);
      this.highlightMesh.position.z = 0.0008;
      this.highlightMesh.scale.set(this.pageWidth, this.pageWidth * this.pageAspect, 1 - this.flatness);
      this.highlightMesh.renderOrder = 1;
      this.bookGroup.add(this.highlightMesh);
      this.invalidate();
    }

    onPointerDown(event) {
      if (event.button !== 0 || !this.camera || !this.opened) return;
      this.clearHover();
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartX = event.clientX;
      this.dragStartY = event.clientY;
      this.dragPanX = this.panX;
      this.dragPanY = this.panY;
      this.dragRect = this.canvasHost.getBoundingClientRect();
    }

    onPointerMove(event) {
      if (!this.dragging) return;
      if (!this.dragMoved) {
        if (Math.hypot(event.clientX - this.dragStartX, event.clientY - this.dragStartY) < 6) return;
        this.dragMoved = true;
        this.zoomAnchor = null;
        this.canvasHost.setPointerCapture(event.pointerId);
        this.canvasHost.classList.add("is-dragging");
        this.dragCamera = this.camera.clone();
        const start = this.pointerAt({ clientX: this.dragStartX, clientY: this.dragStartY }, this.dragRect);
        this.ray.setFromCamera(start, this.dragCamera);
        const hit = this.ray.intersectObjects([this.leftPage, this.rightPage], false)[0];
        this.focusPlane.constant = -(hit?.point.z || 0);
        this.dragOrigin = this.ray.ray.intersectPlane(this.focusPlane, new this.THREE.Vector3());
      }
      this.ray.setFromCamera(this.pointerAt(event, this.dragRect), this.dragCamera);
      const current = this.ray.ray.intersectPlane(this.focusPlane, this.focusPoint);
      this.panX = this.targetPanX = this.dragPanX + this.dragOrigin.x - current.x;
      this.panY = this.targetPanY = this.dragPanY + this.dragOrigin.y - current.y;
      this.invalidate();
    }

    onPointerUp(event) {
      if (!this.dragging) return;
      this.dragging = false;
      this.canvasHost.classList.remove("is-dragging");
      if (this.dragMoved) {
        this.invalidate();
        setTimeout(() => { this.dragMoved = false; }, 0);
      }
    }

    handleKeydown(event) {
      if (!this.opened) return false;
      if (document.activeElement === this.ui?.pageInput) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        this.callbacks?.onExit?.();
        return true;
      }
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        this.turnPrev();
        return true;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        this.turnNext();
        return true;
      }
      if (event.key === "Home") {
        event.preventDefault();
        this.goToPage(1, false);
        return true;
      }
      if (event.key === "End") {
        event.preventDefault();
        this.goToPage(this.totalPagesForMode(), false);
        return true;
      }
      if (event.key === "0" || event.key === "r" || event.key === "R") {
        event.preventDefault();
        this.resetView();
        return true;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        const rect = this.canvasHost.getBoundingClientRect();
        this.zoomAt(1.25, rect.left + rect.width / 2, rect.top + rect.height / 2);
        return true;
      }
      if (event.key === "-") {
        event.preventDefault();
        const rect = this.canvasHost.getBoundingClientRect();
        this.zoomAt(0.8, rect.left + rect.width / 2, rect.top + rect.height / 2);
        return true;
      }
      return false;
    }

    applyCanvasSize(scale = 1) {
      if (!this.renderer) return;
      const pw = Math.max(1, Math.round(this.fullPixelWidth * scale));
      const ph = Math.max(1, Math.round(this.fullPixelHeight * scale));
      this.appliedRenderScale = scale;
      if (this.renderer.domElement.width !== pw || this.renderer.domElement.height !== ph) {
        this.renderer.setSize(pw, ph, false);
      }
      this.renderer.domElement.style.width = "100%";
      this.renderer.domElement.style.height = "100%";
    }

    resize() {
      if (!this.opened || !this.renderer || !this.canvasHost) return;
      const rect = this.canvasHost.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      // 精确对齐显示器物理像素，避免 Windows 125%/150% 缩放下非整数 CSS 宽引发全屏合成模糊
      this.fullPixelWidth = Math.max(1, Math.round(rect.width * dpr));
      this.fullPixelHeight = Math.max(1, Math.round(rect.height * dpr));
      this.renderer.setPixelRatio(1);
      this.applyCanvasSize(1);
      this.scheduleHighResRefresh();
      this.updateCamera();
      this.invalidate();
    }

    invalidate() {
      this.needsRender = true;
      if (this.opened && this.renderer && !this.rafID) this.startLoop();
    }

    startLoop() {
      if (this.rafID) return;
      this.lastTime = performance.now();
      const tick = (now) => {
        if (!this.opened) { this.rafID = 0; return; }
        const rawMs = now - this.lastTime;
        const dt = Math.min(0.05, rawMs / 1000);
        this.lastTime = now;

        let moving = false;
        const k = 1 - Math.exp(-14 * dt);

        if (Math.abs(this.targetZoom - this.zoom) > 0.001) {
          this.zoom = lerp(this.zoom, this.targetZoom, k);
          moving = true;
        } else {
          this.zoom = this.targetZoom;
        }
        if (Math.abs(this.targetPanX - this.panX) > 0.0005 || Math.abs(this.targetPanY - this.panY) > 0.0005) {
          this.panX = lerp(this.panX, this.targetPanX, k);
          this.panY = lerp(this.panY, this.targetPanY, k);
          moving = true;
        }

        // 缩放越大，书页越平直，保证公式与图表清晰无透视畸变
        const targetFlat = smoothstep(1.04, 1.65, this.zoom);
        if (Math.abs(targetFlat - this.flatness) > 0.004) {
          this.flatness = lerp(this.flatness, targetFlat, k);
          this.rebuildGeometry();
          moving = true;
        }

        if (this.turnAnim) {
          const p = clamp((now - this.turnAnim.start) / this.turnAnim.duration, 0, 1);
          this.updateTurnLeafGeometry(p, this.turnAnim.dir);
          moving = true;
          if (p >= 1) {
            const donePage = this.turnAnim.targetPage;
            this.turnAnim = null;
            this.turnFrontMesh.visible = false;
            this.turnBackMesh.visible = false;
            this.turnFrontMat.map = this.turnBackMat.map = this.blankTex;
            this.setBackTexture(this.turnFrontMat, null);
            this.setBackTexture(this.turnBackMat, null);
            this.rebuildGeometry();
            this.showSpreadImmediate(donePage);
          }
        }

        const lightweight = moving || (this.dragging && this.dragMoved);
        // 高分屏弱核显在运动帧持续低于 ~45fps 时自动切入 0.75x 运动降采样，停手立即恢复 100% 物理像素
        if (lightweight && (window.devicePixelRatio || 1) > 1.25 && rawMs < 120) {
          if (rawMs > 22) {
            this.slowFrameStreak++;
            this.fastFrameStreak = 0;
            if (this.slowFrameStreak >= 3) this.motionScale = 0.75;
          } else if (rawMs < 16) {
            this.fastFrameStreak++;
            this.slowFrameStreak = 0;
            if (this.fastFrameStreak >= 20) this.motionScale = 1;
          }
        }

        const wantScale = lightweight ? this.motionScale : 1;
        if (wantScale !== this.appliedRenderScale) {
          this.applyCanvasSize(wantScale);
          this.needsRender = true;
        }

        if (moving || this.needsRender || pageInMotion.value !== lightweight) {
          pageInMotion.value = lightweight;
          this.updateCamera();
          this.renderer.render(this.scene, this.camera);
          this.needsRender = false;
        }
        if (!moving) this.zoomAnchor = null;
        this.rafID = moving ? requestAnimationFrame(tick) : 0;
      };
      this.rafID = requestAnimationFrame(tick);
    }
  }

  global.LitMTransBookReader = new BookReader();
})(window);
