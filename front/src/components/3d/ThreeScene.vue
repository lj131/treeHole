<template>
  <div
    ref="containerRef"
    class="three-scene-container"
    :class="{ 'is-transparent': transparent }"
    :style="containerStyle"
  >
    <canvas ref="canvasRef" class="three-canvas" />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, computed } from 'vue';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  EffectComposer,
  EffectPass,
  RenderPass,
  BloomEffect,
  VignetteEffect,
  BrightnessContrastEffect,
  SSAOEffect,
  NormalPass,
  type Effect,
} from 'postprocessing';
import { ParticleField } from './ParticleField';
import { computeFraming, type Framing } from '@/utils/avatar3d';
import { createNightBackgroundTexture } from './sceneBackground';
import { createStudioEnvironment } from './studioEnvironment';
import {
  computeRenderBudget,
  stepAdaptiveQuality,
  type AdaptiveState,
} from '@/utils/renderBudget';
import { selectVisualQuality, type VisualQuality } from '@/utils/mmdVisualQuality';

export type { Framing };

interface Props {
  width?: number;
  height?: number;
  background?: string;
  transparent?: boolean;
  enableControls?: boolean;
  /** 是否启用后处理特效 (Bloom + Vignette) */
  enablePostProcessing?: boolean;
  /** 是否启用漂浮粒子 */
  enableParticles?: boolean;
  /** 取景方式 */
  framing?: Framing;
  /** 是否渲染地面接触阴影（透明模式下靠它让角色"站"在卡片上） */
  enableGroundShadow?: boolean;
  /** 接触阴影浓度 0–1 */
  groundShadowOpacity?: number;
  /**
   * 光照强度倍率，默认 1（原始强度）。
   *
   * 为什么需要这个：MMD 走 `MeshStandardMaterial`（物理光照，BRDF 里除以 π），
   * 同样的 intensity 比 Lambert/MToon 暗一档；VRM 走 MToon，对光照响应完全
   * 不同，加倍会直接过曝成一片白（2026-12-02 实测）。
   * 所以只有 MMD 传 >1 的值，VRM 保持默认。
   */
  lightScale?: number;
  /**
   * 镜头呼吸：极缓慢的视点漂移，让静态画面"活着"。
   *
   * 幅度按相机距离的比例给（`CAMERA_BREATH_AMPLITUDE`），所以远近场景观感一致。
   * 实现上只在 `controls.update()` **之后**叠加一帧偏移 —— OrbitControls 每帧
   * 会用自己的球坐标重算 `camera.position`，所以偏移不会累积，也不会和拖拽打架。
   */
  enableCameraBreath?: boolean;
  /**
   * 是否渲染阴影贴图，默认 true。
   *
   * VRM 需要（它 `receiveShadow = true`，靠自阴影出立体感）；
   * MMD 不需要 —— 它关掉了接收阴影（动漫模型自阴影会变成灰斑），
   * 地面用的又是不接收阴影的椭圆渐变贴图，等于**没有任何接收者**。
   * 传 false 能省掉每帧一次 2048² 的深度 pass。
   */
  enableShadowMap?: boolean;
  /**
   * 是否按「人像」质量档渲染（MMD 传 true）。
   *
   * 只有 MMD 走物理材质 + 二次元贴图脸，才需要 MSAA/SSAO/锐化这一套。
   * VRM 的 MToon 是 cel-shading，挂 SSAO 会在平坦色块上糊出脏斑，
   * 所以默认 false，由 MmdAvatar 显式打开。
   */
  portraitQuality?: boolean;
  /**
   * 相机垂直 FOV（度）。来自角色配置 `model3d.camera_fov`。
   *
   * 之前这个配置是死代码：`resolveModelRender` 算出了 `cameraFov`，
   * 但没往下传，相机硬编码 35 —— 后台改 FOV 完全无效（2026-12-10 修）。
   * 归一化在 `avatar3d.resolveModelRender` 里做（10–90），这里再兜一次底。
   */
  cameraFov?: number;
}

const props = withDefaults(defineProps<Props>(), {
  width: 400,
  height: 560,
  background: '#1a1a2e',
  transparent: false,
  enableControls: true,
  enablePostProcessing: true,
  enableParticles: true,
  framing: 'full',
  enableGroundShadow: true,
  // 深色卡片上阴影本来就难看清（背景 #1e1a2e 和纯黑只差 30 级亮度），
  // 0.4 几乎看不见、人物像浮空；0.65 配陡渐变才既有存在感又不脏。
  groundShadowOpacity: 0.65,
  lightScale: 1,
  enableCameraBreath: true,
  enableShadowMap: true,
  portraitQuality: false,
  cameraFov: 35,
});

/**
 * 镜头呼吸的幅度：相机到目标距离的比例。
 *
 * 0.004 实测太明显（帧间像素差 11%，能看出画面在飘），
 * 0.0012 大约是 3.8 距离下漂移 4.5mm / 屏幕上 3px —— 这个量级是
 * "察觉不到在动，但静止截图之间会有细微差别"，正是要的效果。
 */
const CAMERA_BREATH_AMPLITUDE = 0.0012;

/**
 * 透明画布下必须关掉后处理：
 * - Vignette 按屏幕坐标压暗，在透明底上会显出一圈方形暗影 —— 正是我们要去掉的「框」；
 * - EffectComposer 还会额外吃一次离屏渲染，小尺寸浮出窗里不值当。
 * 粒子同理，透明底上会变成悬空噪点。
 */
const usePostProcessing = computed(() => props.enablePostProcessing && !props.transparent);
const useParticles = computed(() => props.enableParticles && !props.transparent);

const emit = defineEmits<{
  sceneReady: [scene: THREE.Scene];
  resize: [width: number, height: number];
  /** 每帧回调，供 VRM 更新用 */
  frame: [delta: number];
}>();

const containerRef = ref<HTMLDivElement>();
const canvasRef = ref<HTMLCanvasElement>();

let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let renderer: THREE.WebGLRenderer | null = null;
let controls: OrbitControls | null = null;
let animationId: number | null = null;
let clock: THREE.Clock | null = null;
let composer: EffectComposer | null = null;
let particleField: ParticleField | null = null;
let keyLightRef: THREE.DirectionalLight | null = null;
let groundShadow: THREE.Mesh | null = null;
/** 当前生效的环境贴图（RoomEnvironment 或 HDRI），换新的时要 dispose 旧的 */
let envTextureRef: THREE.Texture | null = null;
/** 程序化夜色背景贴图（非透明模式） */
let backgroundTexture: THREE.Texture | null = null;
/**
 * 相机基准位置：`frameObject()` 算好的构图位置。
 * 镜头呼吸每帧都从这个基准加偏移，否则没有 OrbitControls 时会累积漂移。
 */
let cameraBasePosition: THREE.Vector3 | null = null;
/** 自适应画质状态：连续掉帧时把像素密度降下来（只降不升，避免闪烁） */
let adaptiveState: AdaptiveState = { pixelRatio: 2, lowFpsSeconds: 0 };
/** 人像画质档位（MSAA/SSAO/锐化），在 initScene 里按 WebGL 版本 + 设备能力算一次 */
let visualQuality: VisualQuality | null = null;
/** NormalPass 由 EffectComposer 托管，这里留引用只是为了拿它的法线纹理给 SSAO */
let normalPass: NormalPass | null = null;

const containerStyle = computed(() => ({
  width: `${props.width}px`,
  height: `${props.height}px`,
  background: props.transparent ? 'transparent' : props.background,
}));

const initScene = () => {
  if (!containerRef.value || !canvasRef.value) return;

  scene = new THREE.Scene();
  // 背景分两种：透明模式交给页面（浮出用），否则用程序化夜色贴图。
  // 注意这里**不是** `new THREE.Color(background)` —— 纯色太"塑料"，
  // 而外链 HDRI 天空照又太写实（人物像站在大白天里）。见 sceneBackground.ts。
  if (props.transparent) {
    scene.background = null;
  } else {
    backgroundTexture = createNightBackgroundTexture(props.background);
    scene.background = backgroundTexture;
  }

  // FOV 来自角色配置（归一化在 avatar3d 里做过，这里再兜一次底）。
  // 默认 35 略窄，全身入画稳、少裁脚/头顶；配置改大就是更广的取景。
  const fov = Number.isFinite(props.cameraFov)
    ? Math.min(90, Math.max(10, props.cameraFov))
    : 35;
  camera = new THREE.PerspectiveCamera(fov, props.width / props.height, 0.1, 100);
  camera.position.set(0, 1.35, 3.8);
  camera.lookAt(0, 0.95, 0);

  renderer = new THREE.WebGLRenderer({
    canvas: canvasRef.value,
    alpha: props.transparent,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setSize(props.width, props.height);
  // 按设备能力定初始像素密度：物理材质 + 2048 阴影在弱设备上很吃填充率，
  // 宁可少要一点分辨率也别卡（见 utils/renderBudget.ts）。
  const budget = computeRenderBudget({
    cores: navigator.hardwareConcurrency,
    memoryGb: (navigator as unknown as { deviceMemory?: number }).deviceMemory,
    isMobile: /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent),
    devicePixelRatio: window.devicePixelRatio,
  });
  adaptiveState = { pixelRatio: budget.pixelRatio, lowFpsSeconds: 0 };
  renderer.setPixelRatio(budget.pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // 曝光保持 1.0：它是**全局**的，会把背景一起提亮。
  // MMD 需要更亮的画面时用 `lightScale`（只作用于灯光和环境），
  // 不要动这里 —— 否则 VRM 和背景会一起过曝。
  renderer.toneMappingExposure = 1.0;

  // 阴影：只有 VRM 用得上（MMD 关掉了接收阴影，地面也不接收）
  renderer.shadowMap.enabled = props.enableShadowMap;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = true;

  // 后处理：Bloom + Vignette（透明浮出模式下自动跳过）
  if (usePostProcessing.value) {
    // WebGL2 才能给 composer 的离屏 buffer 开 MSAA —— renderer 构造时的
    // `antialias: true` 只作用于默认帧缓冲，走 composer 时完全无效。
    // 这是"开了后处理反而更锯齿"的根因，必须显式设 multisampling。
    const webgl2 = renderer.capabilities.isWebGL2;
    visualQuality = props.portraitQuality
      ? selectVisualQuality({
          cores: navigator.hardwareConcurrency,
          memoryGb: (navigator as unknown as { deviceMemory?: number }).deviceMemory,
          isMobile: /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent),
          webgl2,
          transparent: props.transparent,
          largeCanvas: props.width >= 400,
        })
      : null;

    composer = new EffectComposer(renderer, {
      multisampling: visualQuality?.multisampling ?? 0,
      // HalfFloat 让 ACES 之前的中间色保留高动态范围，金属/高光不会先被
      // 8bit 截断成一坨白（WebGL2 才支持，这里按能力交给库自己处理）。
      frameBufferType: webgl2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
    });
    composer.addPass(new RenderPass(scene, camera));

    // SSAO：眼窝 / 发丝层叠 / 衣褶的接触阴影，是"贴纸脸 → 立体"的关键一层。
    // 只在高档（WebGL2 + 桌面 + 大画布）开；NormalPass 会多渲一遍场景，
    // 弱设备不值当。失败不能让整个场景白屏 —— 后处理是锦上添花。
    if (visualQuality?.ssao) {
      try {
        normalPass = new NormalPass(scene, camera, { resolutionScale: 0.5 });
        composer.addPass(normalPass);
        const ssao = new SSAOEffect(camera, normalPass.texture, {
          samples: 9,
          rings: 4,
          radius: visualQuality.ssaoRadius,
          intensity: visualQuality.ssaoIntensity,
          luminanceInfluence: 0.5,
          resolutionScale: 0.5,
          // 用中性冷灰而非暖褐：暖色 AO 叠在二次元肤色上会显脏。
          color: new THREE.Color(0x10121c),
        });
        composer.addPass(new EffectPass(camera, ssao));
      } catch (err) {
        console.warn('[ThreeScene] SSAO 初始化失败，退回无遮蔽渲染:', err);
        if (normalPass) {
          composer.removePass(normalPass);
          normalPass = null;
        }
      }
    }

    const bloom = new BloomEffect({
      intensity: 0.15,
      luminanceThreshold: 0.7,
      luminanceSmoothing: 0.3,
      mipmapBlur: true,
    });

    const vignette = new VignetteEffect({
      darkness: 0.3,
      offset: 0.5,
    });

    const effects: Effect[] = [bloom, vignette];
    if (visualQuality && (visualQuality.brightness !== 0 || visualQuality.contrast !== 0)) {
      effects.push(new BrightnessContrastEffect({
        brightness: visualQuality.brightness,
        contrast: visualQuality.contrast,
      }));
    }
    composer.addPass(new EffectPass(camera, ...effects));
  }

  setupLights();

  // 添加接收阴影的地面（增强立体感和空间定位）。
  // 用 1×1 的平面 + 缩放，而不是固定 10×10：阴影相机的视野只有模型周围
  // 那么大，平面远超视野时，视野外会采样到 shadow map 的边缘值，
  // 整块地面被判定成阴影，画面上就是一坨方形暗斑（2026-12-02 实测）。
  if (props.enableGroundShadow) {
    const groundGeometry = new THREE.PlaneGeometry(1, 1);
    const groundMaterial = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      opacity: props.groundShadowOpacity,
      // 不写深度：阴影只是贴在脚下的一层暗影，不该参与遮挡判断
      depthWrite: false,
    });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    ground.renderOrder = -1;
    ground.name = '__ground_shadow__';
    scene.add(ground);
    groundShadow = ground;
  }

  // 粒子环境（透明浮出模式下会变成悬空噪点，自动跳过）
  if (useParticles.value) {
    particleField = new ParticleField({
      count: 80,
      radius: 2.5,
      height: 3.5,
      color: 0xd4bfff,
      maxSize: 0.018,
      riseSpeed: 0.08,
    });
    particleField.addToScene(scene);
  }

  if (props.enableControls) {
    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.95, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.0;
    controls.maxDistance = 10;
    controls.maxPolarAngle = Math.PI * 0.92;
    controls.minPolarAngle = Math.PI * 0.08;
    controls.update();
  }

  clock = new THREE.Clock();
  emit('sceneReady', scene);
  startRenderLoop();
};

const setupLights = () => {
  if (!scene) return;

  const currentScene = scene; // Capture non-null reference
  // MMD 的 PBR 材质需要更强的光；VRM 的 MToon 用原始强度（默认 1）。
  const scale = Math.max(0.1, props.lightScale);

  // 环境光刻意压低：它不分方向，给多了会把所有明暗交界抹平，
  // 人物立刻变"纸片"。但也不能压到 0 —— 全靠 IBL 时暗部会脏。
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.2 * scale);
  currentScene.add(ambientLight);

  // 三点布光增强立体感
  const keyLight = new THREE.DirectionalLight(0xfff5e6, 1.35 * scale);
  keyLight.position.set(2.5, 4, 3);
  keyLight.castShadow = props.enableShadowMap;
  // 2048 + 贴紧包围盒的阴影相机 = 脚下那圈接触阴影够实、又不至于糊成一片灰
  keyLight.shadow.mapSize.width = 2048;
  keyLight.shadow.mapSize.height = 2048;
  keyLight.shadow.camera.near = 0.1;
  keyLight.shadow.camera.far = 12;
  keyLight.shadow.bias = -0.0012;
  keyLight.shadow.normalBias = 0.02;
  keyLight.shadow.radius = 2;
  currentScene.add(keyLight);
  keyLightRef = keyLight;

  // 补光：中性偏暖。之前用冷蓝，人脸会被压成灰白色 —— 真人皮肤需要暖调。
  const fillLight = new THREE.DirectionalLight(0xe6ecff, 0.45 * scale);
  fillLight.position.set(-3, 1.6, 2.2);
  currentScene.add(fillLight);

  // 轮廓光：从后上方打，给头发/肩线勾一圈亮边，人物才"立"得起来
  const rimLight = new THREE.DirectionalLight(0xffe9d6, 0.9 * scale);
  rimLight.position.set(-1.6, 3.2, -3.4);
  currentScene.add(rimLight);

  // 地面反弹光：从下往上补一点，避免下巴/脖子死黑
  const bounceLight = new THREE.DirectionalLight(0xc9b8ff, 0.18 * scale);
  bounceLight.position.set(0.4, -2, 1.2);
  currentScene.add(bounceLight);

  // 环境贴图：程序化摄影棚（有方向的主光/补光/轮廓光）。
  //
  // 之前这里还会再挂一个外链 HDRI（polyhaven）做"升级"，已经去掉：
  // 1. 本机/内网经常 404，每次首屏都要等一次网络超时才 fallback；
  // 2. 生产环境可能被墙，等于把首屏观感押在一个外部 CDN 上；
  // 3. 程序化摄影棚的方向性本来就比写实天空照更适合人像（后者偏冷偏蓝）。
  // 生成失败才退回 RoomEnvironment（均匀白光，仅作兜底）。
  const studioEnvTexture = createStudioEnvironment(renderer as THREE.WebGLRenderer);
  if (studioEnvTexture) {
    currentScene.environment = studioEnvTexture;
    // 基准 0.8 是 MToon 时代的合适值；MMD 靠 lightScale 一起放大
    currentScene.environmentIntensity = 0.8 * scale;
    envTextureRef = studioEnvTexture;
  } else {
    const roomEnv = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(renderer as THREE.WebGLRenderer);
    const roomEnvTexture = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();
    currentScene.environment = roomEnvTexture;
    currentScene.environmentIntensity = 0.8 * scale;
    envTextureRef = roomEnvTexture;
  }
};

/**
 * 接触阴影贴图：脚下那团柔和的椭圆暗影。
 *
 * 为什么不用 `ShadowMaterial`（真实投影）：
 * 真实投影是**斜光打出来的长影子**，在纯色卡片上会拖出很远、边缘一条硬线，
 * 看着像贴了块黑纸；`ShadowMaterial` 又不支持 alphaMap，没法柔化边缘。
 * 卡片场景里要的其实是"接触阴影"—— 一团贴着脚底的柔和暗影，它的作用是
 * 让角色"站"在卡片上，而不是还原物理光照。
 */
const createContactShadowTexture = (size = 256): THREE.Texture | null => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  // 渐变要**陡**：中心一大块保持接近不透明，边缘才快速衰减。
  // 平缓的渐变在放大后会整块摊薄 —— 实测脚下只比背景暗 4 级，等于没有。
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.42, 'rgba(0,0,0,0.92)');
  g.addColorStop(0.72, 'rgba(0,0,0,0.45)');
  g.addColorStop(0.9, 'rgba(0,0,0,0.12)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
};

/**
 * 把主光摆到模型斜上方、并让它指向模型中心。
 *
 * 这件事**和阴影无关** —— 它决定的是人物身上的明暗交界（尤其脸上的），
 * 所以必须始终执行；只有"阴影相机范围"那一半才是可选的（`fitShadowCamera`）。
 */
const positionKeyLight = (box: THREE.Box3): void => {
  const light = keyLightRef;
  if (!light) return;

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.75 + 0.35;

  // 高度分量要压得比水平分量大 —— 光越接近头顶，投影越收在脚下；
  // 但**不能纯头顶**：原来用 (0.28, 1, 0.34)，y 归一化后占 0.9，
  // 正对镜头的脸只吃到 0.31 的入射角，脸就一直是灰的（2026-12-02 实测）。
  // 折中到 (0.34, 0.95, 0.42)：正面受光够脸亮起来，仰角仍够高、影子收在脚边。
  const dir = new THREE.Vector3(0.34, 0.95, 0.42).normalize();
  light.position.copy(center).addScaledVector(dir, radius * 3.2);

  // DirectionalLight.target 必须挂在场景里，矩阵才会被更新
  if (!light.target.parent && scene) scene.add(light.target);
  light.target.position.copy(center);
  light.target.updateMatrixWorld();
};

/**
 * 把主光的阴影相机贴合模型包围盒。
 * 不这么做的话默认阴影相机覆盖范围过大，接触阴影会糊成一片灰。
 * 只在真的渲染阴影贴图时才需要（MMD 场景不需要，见 `enableShadowMap`）。
 */
const fitShadowCamera = (box: THREE.Box3): void => {
  const light = keyLightRef;
  if (!light) return;

  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.75 + 0.35;

  const cam = light.shadow.camera as THREE.OrthographicCamera;
  cam.left = -radius;
  cam.right = radius;
  cam.top = radius;
  cam.bottom = -radius;
  cam.near = 0.1;
  cam.far = radius * 8;
  cam.updateProjectionMatrix();
  light.shadow.needsUpdate = true;
};

/**
 * 根据模型包围盒自动调整相机。
 *
 * - `full`：全身入画（默认），含头发/帽子的余量；
 * - `bust`：半身特写，只取从胸口到头顶这一段，小尺寸卡片里人物更有存在感。
 *
 * 取景数学在 `utils/avatar3d.computeFraming()` 里（纯函数，有单测兜底）。
 * 注意：`padding` 只影响远近，不影响构图中心；改缩放语义请走调用方的 effectivePadding()。
 */
const frameObject = (
  object: THREE.Object3D,
  padding = 1.35,
  framing: Framing = props.framing
) => {
  if (!camera) return;

  // SkinnedMesh / VRM 必须先更新世界矩阵，否则包围盒会偏小导致裁切
  object.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;

  const center = box.getCenter(new THREE.Vector3());

  // 脚底贴地、水平居中（相对当前包围盒）
  object.position.x += -center.x;
  object.position.z += -center.z;
  object.position.y += -box.min.y;
  object.updateMatrixWorld(true);

  box.setFromObject(object);
  const fittedSize = box.getSize(new THREE.Vector3());

  const { distance, lookY, visibleHeight } = computeFraming({
    size: { x: fittedSize.x, y: fittedSize.y, z: fittedSize.z },
    minY: box.min.y,
    framing,
    padding,
    fovDeg: camera.fov,
    aspect: camera.aspect,
  });

  camera.position.set(0, lookY + visibleHeight * 0.08, distance);
  camera.near = Math.max(0.05, distance / 100);
  camera.far = Math.max(50, distance * 20);
  camera.updateProjectionMatrix();
  camera.lookAt(0, lookY, 0);
  // 记下构图基准：镜头呼吸每帧从这里加偏移（不累积）
  cameraBasePosition = camera.position.clone();

  if (controls) {
    controls.target.set(0, lookY, 0);
    controls.minDistance = distance * 0.4;
    controls.maxDistance = distance * 3;
    controls.update();
  }

  // 主光定位：始终要做（决定脸上的明暗交界），和阴影无关
  positionKeyLight(box);
  // 阴影相机只有真的渲染阴影贴图时才需要
  if (props.enableShadowMap) fitShadowCamera(box);

  // 接触阴影贴在脚底。
  //
  // 尺寸**不能用包围盒宽度直接乘系数**：MMD 模型里常有延伸到远处的辅助网格，
  // 实测这个模型 `fittedSize.x` 被撑到 8 个单位，阴影平面变成 11×13 ——
  // 一块巨大的椭圆铺在脚下，渐变完全摊薄，看上去就是"没有阴影"。
  // 身高是稳定的（≈1.7），用它推尺寸，再用宽度做上限约束。
  if (groundShadow) {
    groundShadow.position.y = box.min.y + 0.002;
    const heightRef = Math.max(fittedSize.y, 0.5);
    const widthCap = heightRef * 0.9;
    // 相机几乎是平视脚下的，平面被透视压得很扁 —— 尺寸给小了根本看不见。
    // 宽度取「实际宽度」和「身高 0.9 倍」的较小值，再放大 1.6 倍补偿透视压缩。
    const shadowW = Math.min(Math.max(fittedSize.x, 0.35), widthCap) * 1.6;
    const shadowD = heightRef * 0.72;
    // 平面旋转 -90° 后：局部 x → 世界 x，局部 y → 世界 z
    groundShadow.scale.set(shadowW, shadowD, 1);
  }
};

/**
 * 渲染循环是否暂停。页面隐藏 / 容器不可见时停掉，省 GPU 与电量。
 *
 * 注意：浏览器本身在标签页隐藏时会节流 rAF，但 Electron 桌面挂件窗口、
 * 以及"页面可见但窗口被遮挡"的场景不一定停；更重要的是恢复时
 * `clock.getDelta()` 会返回隐藏期间的时长 —— 不重置的话呼吸相位、
 * VMD 动作、摆动惯性都会在恢复瞬间猛跳一下。
 */
let renderPaused = false;
/** 当前渲染帧函数；暂停/恢复复用它，避免重复创建循环 */
let renderFrame: (() => void) | null = null;

const startRenderLoop = () => {
  // 呼吸用独立的累加时间：clock.getDelta() 每次都会重置，拿不到总时长
  let breathTime = 0;

  const render = () => {
    if (!scene || !camera || !renderer || !clock) return;
    // 暂停时不再排下一帧；恢复由 resumeRender 重新排
    if (renderPaused) {
      animationId = null;
      return;
    }

    const delta = clock.getDelta();
    emit('frame', delta);

    // 自适应画质：连续 2.5 秒低于 38fps 就降一档像素密度。
    // 只降不升 —— 反复升降会让画面闪烁，比一直低一档更难受。
    const quality = stepAdaptiveQuality(adaptiveState, delta, delta);
    adaptiveState = quality.state;
    if (quality.changed) {
      renderer.setPixelRatio(adaptiveState.pixelRatio);
      renderer.setSize(props.width, props.height);
      composer?.setSize(props.width, props.height);
    }

    // controls.update() 必须在前：它会用自己的球坐标重算 camera.position，
    // 我们随后叠加的偏移只影响这一帧，不会累积成漂移。
    if (controls) controls.update();
    if (particleField) particleField.update(delta);

    if (props.enableCameraBreath && camera) {
      breathTime += delta;
      // 没有 OrbitControls 时没人帮我们重置相机位置，必须从基准重新算，
      // 否则每帧的偏移会累积成"镜头一直往右上飘"。
      if (!controls && cameraBasePosition) camera.position.copy(cameraBasePosition);
      const target = controls?.target ?? new THREE.Vector3(0, 1, 0);
      const dist = camera.position.distanceTo(target);
      const amp = dist * CAMERA_BREATH_AMPLITUDE;
      // 两个不同周期的正弦叠加，避免看出"机械循环"；
      // 只改位置不改朝向 —— 观感是"人轻微呼吸时镜头跟着晃"，不是摄像机在转头。
      camera.position.x += Math.sin(breathTime * 0.37) * amp;
      camera.position.y += Math.sin(breathTime * 0.29 + 1.3) * amp * 0.75;
    }

    if (composer) {
      composer.render(delta);
    } else {
      renderer.render(scene, camera);
    }

    animationId = requestAnimationFrame(render);
  };

  renderFrame = render;
  render();
};

/** 停掉渲染循环（页面隐藏 / 外部调用）。重复调用安全。 */
const pauseRender = () => {
  if (renderPaused) return;
  renderPaused = true;
  if (animationId !== null) {
    cancelAnimationFrame(animationId);
    animationId = null;
  }
};

/** 恢复渲染循环。先丢弃隐藏期间累积的时间，避免恢复第一帧 delta 巨大。 */
const resumeRender = () => {
  if (!renderPaused) return;
  renderPaused = false;
  clock?.getDelta();
  if (animationId === null && renderFrame) {
    animationId = requestAnimationFrame(renderFrame);
  }
};

const onVisibilityChange = () => {
  if (typeof document === 'undefined') return;
  if (document.hidden) pauseRender();
  else resumeRender();
};

const updateSize = () => {
  if (!camera || !renderer) return;

  camera.aspect = props.width / props.height;
  camera.updateProjectionMatrix();
  renderer.setSize(props.width, props.height);
  composer?.setSize(props.width, props.height);
  emit('resize', props.width, props.height);
};

const dispose = () => {
  renderPaused = false;
  renderFrame = null;
  if (animationId !== null) {
    cancelAnimationFrame(animationId);
    animationId = null;
  }

  if (controls) {
    controls.dispose();
    controls = null;
  }

  if (composer) {
    composer.dispose();
    composer = null;
  }

  if (particleField) {
    if (scene) particleField.removeFromScene(scene);
    particleField.dispose();
    particleField = null;
  }

  // 接触阴影的渐变贴图是我们自己生成的，必须显式释放（不进 three 的缓存）
  if (groundShadow) {
    const mat = groundShadow.material as THREE.MeshBasicMaterial;
    mat.map?.dispose();
    mat.dispose();
    groundShadow.geometry.dispose();
    groundShadow = null;
  }

  if (renderer) {
    renderer.dispose();
    renderer = null;
  }

  scene = null;
  camera = null;
  clock = null;
  keyLightRef = null;
  groundShadow = null;
  envTextureRef?.dispose();
  envTextureRef = null;
  backgroundTexture?.dispose();
  backgroundTexture = null;
};

defineExpose({
  scene: () => scene,
  camera: () => camera,
  renderer: () => renderer,
  controls: () => controls,
  /** 真浏览器验收用：确认实际生效的画质档位 / MSAA 采样数 / SSAO 开关 */
  getQualityInfo: () => ({
    webgl2: renderer?.capabilities.isWebGL2 ?? false,
    tier: visualQuality?.tier ?? 'default',
    multisampling: visualQuality?.multisampling ?? 0,
    ssao: visualQuality?.ssao ?? false,
    compositing: !!composer,
  }),
  frameObject,
  updateSize,
  /** 供容器按需停/恢复渲染（如 Electron 挂件窗口隐藏） */
  pauseRender,
  resumeRender,
  isPaused: () => renderPaused,
  dispose,
});

watch([() => props.width, () => props.height], () => {
  updateSize();
});

// 角色配置里的 FOV 可能运行时变化（切换角色 / 后台改配置），
// 只改 fov 不重建相机，更新投影矩阵即可。
watch(() => props.cameraFov, (next) => {
  if (!camera) return;
  camera.fov = Number.isFinite(next) ? Math.min(90, Math.max(10, next)) : 35;
  camera.updateProjectionMatrix();
});

onMounted(() => {
  initScene();
  document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  dispose();
});
</script>

<style scoped>
.three-scene-container {
  position: relative;
  overflow: hidden;
  border-radius: var(--radius-lg);
}

/* 无框浮出：不要圆角裁切、不要底色，让角色直接落在父容器上 */
.three-scene-container.is-transparent {
  border-radius: 0;
  background: transparent;
}

.three-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
