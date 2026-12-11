/**
 * MMD 头发 / 裙摆 / 丝带的次级运动（2026-12-03，模型级自适应）。
 *
 * 旧实现按链名 hash 给参数，而且把 `裙_0_0` … `裙_8_11` 共 108 根骨骼
 * 当成**一条**链：taper 按 108 节算（只有末尾几节在动），相位按 108 节累加
 * （前后节乱晃）。真机读出来的模型其实是 12 条独立的 9 节裙摆 +
 * 10 节中发 + 左右各 6 节侧发 + 5 节发带 + 6 节腰带，共 19 条链。
 *
 * 这里改成从模型真实几何校准：
 * - 按 `链名 + 变体号` 分组，每条物理链独立；
 * - 用**骨骼名里的真实节号**算波的位置，缺节也不会错位；
 * - 摆幅 / 速度按世界空间累计链长校准（长发摆得大且慢，短发带反之）；
 * - 同族并行链（裙摆 12 条）按变体号错开相位，形成绕圈传播的波；
 * - 左右成对的链同频同幅、相位镜像差，不会各晃各的；
 * - 摆动轴由链的根→梢方向决定：竖直链前后摆，横向链上下摆，避免拧麻花。
 *
 * 纯函数，不依赖 three / DOM。坐标用普通 {x,y,z} 传入。
 */

export interface MmdBoneChainFullRef {
  /** 链名，如 `髮` / `左帶1` */
  chain: string
  /** 链内节号，0 = 根部 */
  depth: number
  /** 变体号（名字末尾那个数字）；同一链名的不同变体是**不同的物理链** */
  variant: number
}

const CHAIN_PATTERN = /^(.+?)_(\d+)_(\d+)$/

/** 解析 `xxx_N_M`；不符合就返回 null（普通骨骼不参与摆动）。 */
export function parseMmdBoneChainFull(name: string | null | undefined): MmdBoneChainFullRef | null {
  const match = CHAIN_PATTERN.exec((name || '').trim())
  if (!match) return null
  const depth = Number(match[2])
  const variant = Number(match[3])
  if (!Number.isFinite(depth) || depth < 0) return null
  return {
    chain: match[1] ?? '',
    depth,
    variant: Number.isFinite(variant) ? variant : 0,
  }
}

/**
 * 只有这些链才做摆动。
 *
 * 不能"凡 `xxx_N_M` 都摆"——不同作者的物理链命名五花八门，误伤到
 * 手指/衣摆的支撑骨会让人物抖起来。这里只认确定是"垂挂物"的链名。
 */
const SWAY_CHAIN_KEYWORDS = [
  '髮', '髪', '发', 'hair',
  '帶', '帯', '带',
  '裾', 'skirt', '裙',
  '袖', 'sleeve',
  'リボン', 'ribbon',
  '尻尾', 'tail',
  'マフラー', 'scarf',
]

/** 这条链是否该做程序化摆动 */
export function isSwayChain(chain: string): boolean {
  const key = (chain || '').toLowerCase()
  if (!key) return false
  return SWAY_CHAIN_KEYWORDS.some((word) => key.includes(word))
}

export interface Vec3Like {
  x: number
  y: number
  z: number
}

export interface MmdSwayBoneSample {
  name: string
  depth: number
  /** 世界坐标（不是相对父骨的 local position） */
  position: Vec3Like
}

/** 一条物理链（链名 + 变体号）的采样 */
export interface MmdChainSample {
  family: string
  variant: number
  bones: MmdSwayBoneSample[]
}

export interface SwayOptions {
  /** 链末梢的最大摆角（弧度） */
  amplitude: number
  /** 相位差：每节延迟多少弧度（形成"波"从根部传到末梢） */
  phaseStep: number
  /** 摆动角速度 */
  speed: number
  /** 这条链的相位偏移，让不同链错开，不会整齐划一地一起摆 */
  phase: number
}

export interface MmdSwayCalibration extends SwayOptions {
  family: string
  variant: number
  /** 骨骼名里的最大节号（taper 用真实节号，不是数组下标） */
  maxDepth: number
  /** 世界空间累计链长，仅作诊断/测试断言用 */
  length: number
  /** 根→梢单位方向 */
  direction: Vec3Like
  /** 两个旋转轴的权重；横向链改用 Z 主导，避免绕自身轴拧 */
  axis: { x: number; z: number }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

/** 族基准参数：头发摆幅大、丝带/裙摆略小。长度修正会在它上面叠。 */
interface FamilyBase {
  amplitude: number
  speed: number
  referenceLength: number
}

function familyBase(family: string): FamilyBase {
  const key = (family || '').toLowerCase()
  if (key.includes('髮') || key.includes('髪') || key.includes('发') || key.includes('hair')) {
    return { amplitude: 0.03, speed: 0.9, referenceLength: 5 }
  }
  if (key.includes('帶') || key.includes('帯') || key.includes('带')) {
    return { amplitude: 0.02, speed: 1.05, referenceLength: 4 }
  }
  return { amplitude: 0.019, speed: 1.0, referenceLength: 5 }
}

function distance(a: Vec3Like, b: Vec3Like): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = a.z - b.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function chainLength(bones: readonly MmdSwayBoneSample[]): number {
  let total = 0
  for (let i = 1; i < bones.length; i++) {
    const prev = bones[i - 1]
    const cur = bones[i]
    if (!prev || !cur) continue
    total += distance(prev.position, cur.position)
  }
  return total
}

function rootToTipDirection(bones: readonly MmdSwayBoneSample[]): Vec3Like {
  const first = bones[0]
  const last = bones[bones.length - 1]
  if (!first || !last || bones.length < 2) return { x: 0, y: -1, z: 0 }
  const dx = last.position.x - first.position.x
  const dy = last.position.y - first.position.y
  const dz = last.position.z - first.position.z
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
  if (len < 1e-6) return { x: 0, y: -1, z: 0 }
  return { x: dx / len, y: dy / len, z: dz / len }
}

/**
 * 竖直下垂的链绕 X 前后摆（Z 只给 35% 立体感）；
 * 横向伸出的链若还绕 X 就会绕自身轴拧，改用 Z 主导上下摆。
 */
function axesForDirection(dir: Vec3Like): { x: number; z: number } {
  const horizontal = Math.max(Math.abs(dir.x), Math.abs(dir.z))
  if (horizontal > Math.abs(dir.y) * 1.2) {
    return Math.abs(dir.x) > Math.abs(dir.z)
      ? { x: 0.15, z: 1 }
      : { x: 1, z: 0.15 }
  }
  return { x: 1, z: 0.35 }
}

/** 用名字里的变体号做稳定散列，让不同链天然错开速度和基础相位。 */
function jitter(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 997
  return (hash % 100) / 100
}

/** 左/右配对：同频同幅，相位镜像差 0.7 弧度（不是两套随机数）。 */
function mirroredFamily(family: string): number {
  if (/^(左|left)/i.test(family)) return -1
  if (/^(右|right)/i.test(family)) return 1
  return 0
}

export interface CalibrateContext {
  /** 同一族有几条并行链（裙摆 12 条）——用来把相位铺满一圈 */
  strandCount: number
  /** 这条链在族内的序号（按变体号排序后的下标） */
  strandIndex: number
}

/**
 * 按一条链的真实几何校准参数。
 * 长度用平方根映射并夹在 0.6–1.7：长发确实该摆得更大，
 * 但线性放大会穿模；短发带也不该完全不动。
 */
export function calibrateSwayChain(
  sample: MmdChainSample,
  context: CalibrateContext,
): MmdSwayCalibration {
  const bones = [...sample.bones].sort((a, b) => a.depth - b.depth)
  const base = familyBase(sample.family)
  const length = chainLength(bones)
  const lengthFactor = clamp(Math.sqrt(length / base.referenceLength), 0.6, 1.7)
  const speedFactor = clamp(Math.sqrt(base.referenceLength / Math.max(0.1, length)), 0.75, 1.5)
  const maxDepth = bones.length ? (bones[bones.length - 1]?.depth ?? 0) : 0
  const span = Math.max(1, maxDepth)

  // 一条链的总相位延迟恒定（约 2.2 弧度），节多就每节小步，节少就大步。
  // 旧的固定 0.42 对 5 节链还行，对 108 节的错位链完全乱套。
  const phaseStep = Math.min(0.5, 2.2 / span)

  const mirror = mirroredFamily(sample.family)
  // 左右配对必须共用同一个散列种子，否则「镜像相位差 0.7」会被两套随机数冲掉。
  const sharedName = sample.family.replace(/^(左|右|left|right)/i, '')
  const baseJitter = jitter(sharedName)
  // 并行链沿圆周铺开 → 裙摆是绕圈传播的波，不是 12 条同时甩。
  const spread = context.strandCount > 1
    ? (context.strandIndex / context.strandCount) * Math.PI * 2
    : baseJitter * Math.PI * 2
  const phase = mirror !== 0
    ? mirror * 0.35 + baseJitter * Math.PI
    : spread

  return {
    family: sample.family,
    variant: sample.variant,
    maxDepth,
    length,
    amplitude: base.amplitude * lengthFactor,
    speed: base.speed * speedFactor,
    phaseStep,
    phase,
    direction: rootToTipDirection(bones),
    axis: axesForDirection(rootToTipDirection(bones)),
  }
}

/**
 * 校准一个模型的所有链。返回 Map 的 key 与采样 key 一致：`family|variant`。
 * 采样顺序不影响结果（按 variant 排序后再编号）。
 */
export function calibrateSwayChains(
  samples: readonly MmdChainSample[],
): Map<string, MmdSwayCalibration> {
  const groups = new Map<string, MmdChainSample[]>()
  for (const sample of samples) {
    if (!sample.family || sample.bones.length === 0) continue
    const list = groups.get(sample.family) ?? []
    list.push(sample)
    groups.set(sample.family, list)
  }
  const out = new Map<string, MmdSwayCalibration>()
  for (const [family, list] of groups) {
    list.sort((a, b) => a.variant - b.variant)
    for (let i = 0; i < list.length; i++) {
      const sample = list[i]!
      out.set(
        `${family}|${sample.variant}`,
        calibrateSwayChain(sample, { strandCount: list.length, strandIndex: i }),
      )
    }
  }
  return out
}

/**
 * 链上第 `depth` 节在 `time` 时刻的摆角。`total` 传**最大节号**而不是节点数，
 * 这样末梢 t = 1；骨骼名缺节时用真实节号仍能对齐。
 *
 * 根部几乎不动、末梢最大（`pow(t, 1.5)`）：头发从头皮长出来，
 * 根节点跟着头走，越靠发梢惯性越大。相位沿链延迟才能形成波，
 * 否则整条链同时摆，像被风吹的塑料条。
 */
export function swayAngle(
  depth: number,
  total: number,
  time: number,
  options: SwayOptions,
): number {
  const nodes = Math.max(1, total)
  const t = clamp(depth / nodes, 0, 1)
  const taper = Math.pow(t, 1.5)
  const phase = options.phase - depth * options.phaseStep
  return Math.sin(time * options.speed + phase) * options.amplitude * taper
}

/** 按自适应校准算这一帧两轴的旋转增量（供 MmdAvatar 直接叠加）。 */
export function swayRotation(
  calibration: MmdSwayCalibration,
  depth: number,
  time: number,
  weight = 1,
): { x: number; z: number } {
  const angle = swayAngle(depth, calibration.maxDepth, time, calibration) * weight
  return {
    x: angle * calibration.axis.x,
    z: angle * calibration.axis.z,
  }
}

// ============================================================
// 惯性：头部转动 → 头发/裙摆滞后
//
// 纯正弦摆动只在"人物静止"时像样。真人转头时头发会慢半拍甩过去，
// 停下来还会回弹一下 —— 这一层不加上，动作一大就露出"程序化"。
// ============================================================

/** 角度差归一化到 (-π, π]，避免绕圈时突然从 +π 跳到 -π。 */
export function shortestAngleDelta(from: number, to: number): number {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  const twoPi = Math.PI * 2
  let delta = (to - from) % twoPi
  if (delta > Math.PI) delta -= twoPi
  if (delta <= -Math.PI) delta += twoPi
  return delta
}

export interface SwayInertiaState {
  /** 当前滞后角（弧度），正负表示方向 */
  value: number
  /** 角速度，弹簧-阻尼积分用 */
  velocity: number
}

export interface SwayInertiaOptions {
  /** 头部角速度 → 目标滞后角的换算系数 */
  gain: number
  /** 滞后角上限，防止 VMD 大动作把头发甩飞 */
  maxLag: number
  /** 弹簧固有频率；越大回正越快 */
  omega: number
}

export const DEFAULT_SWAY_INERTIA: SwayInertiaOptions = {
  gain: 0.05,
  maxLag: 0.07,
  omega: 9,
}

export function createSwayInertiaState(): SwayInertiaState {
  return { value: 0, velocity: 0 }
}

/**
 * 用临界阻尼弹簧把「头部角速度」变成「滞后角」。
 *
 * 为什么不是直接 `value = -rate * gain`：头部停下的那一帧会"啪"地归零，
 * 像弹簧断掉。弹簧-阻尼会自然回正，还会有一点过冲 —— 这正是头发该有的手感。
 */
export function stepSwayInertia(
  state: SwayInertiaState,
  deltaYaw: number,
  delta: number,
  options: SwayInertiaOptions = DEFAULT_SWAY_INERTIA,
): SwayInertiaState {
  const dt = clamp(delta, 1 / 240, 1 / 15)
  const yawRate = Number.isFinite(deltaYaw) ? deltaYaw / dt : 0
  const target = clamp(-yawRate * options.gain, -options.maxLag, options.maxLag)
  const omega = Math.max(1, options.omega)

  // 临界阻尼弹簧的**解析解**：x(t) = (x0 + (v0 + ωx0)t)·e^(-ωt)。
  // 显式欧拉在 ω·dt 较大时（掉帧）会偏离，一大步和两小步结果对不上；
  // 解析解对"这一步内目标不变"是精确的，帧率无关。
  const x0 = state.value - target
  const v0 = state.velocity
  const b = v0 + omega * x0
  const decay = Math.exp(-omega * dt)
  const x = (x0 + b * dt) * decay
  const velocity = (b - omega * (x0 + b * dt)) * decay
  const value = clamp(target + x, -options.maxLag, options.maxLag)
  return {
    value,
    velocity: clamp(velocity, -options.maxLag * omega * 4, options.maxLag * omega * 4),
  }
}

/** 惯性沿链向末梢放大：根部跟着头走，越靠发梢滞后越明显。 */
export function swayInertiaOffset(
  state: SwayInertiaState,
  depth: number,
  maxDepth: number,
): number {
  const t = maxDepth > 0 ? clamp(depth / maxDepth, 0, 1) : 0
  return state.value * Math.pow(t, 1.2)
}

/** 惯性摆轴取摆动轴的"另一半"：竖直链用 Z 左右甩，横向链用 X。 */
export function swayInertiaAxes(calibration: MmdSwayCalibration): { x: number; z: number } {
  return { x: calibration.axis.z, z: calibration.axis.x }
}

// ============================================================
// 防穿模：靠近手臂/身体时收摆幅
//
// 摆幅本来就压得很保守（头发 0.03 rad），但手臂抬起/贴身时仍可能
// 让头发或裙摆扫进手臂里。真正的逐骨碰撞检测成本高、还容易抖；
// 这里用「链根到障碍骨骼的距离」做平滑衰减 —— 手臂离得近就少摆，
// 离开再恢复，过渡是连续的，不会突然卡住。
// ============================================================

export interface SwayObstacle {
  position: Vec3Like
  /** 障碍半径（手臂约 0.05、身体约 0.12）；距离从球面算起 */
  radius: number
}

export interface ClearanceOptions {
  /** 超过这个距离完全不受影响（世界单位） */
  safeDistance: number
  /** 贴到障碍表面时保留的最小摆幅比例（0 会让头发突然僵住，给 0.25） */
  minScale: number
}

export const DEFAULT_CLEARANCE: ClearanceOptions = {
  safeDistance: 0.4,
  minScale: 0.25,
}

/**
 * 链根到最近障碍的"净空" → 摆幅缩放（0..1）。
 *
 * 用链根而不是末节：根的位置每帧稳定、不需要遍历整条链，
 * 而且"手臂靠近头发根部"本来就是穿模的前兆。
 * 距离按球面算（减去障碍半径），避免粗手臂一靠近就完全锁死。
 */
export function swayClearanceScale(
  chainRoot: Vec3Like,
  obstacles: readonly SwayObstacle[],
  options: ClearanceOptions = DEFAULT_CLEARANCE,
): number {
  if (!obstacles.length) return 1
  let nearest = Infinity
  for (const obstacle of obstacles) {
    const surface = distance(chainRoot, obstacle.position) - Math.max(0, obstacle.radius)
    if (surface < nearest) nearest = surface
  }
  if (!Number.isFinite(nearest)) return 1
  if (nearest >= options.safeDistance) return 1

  // 表面之外线性衰减；已经进到球里就只保留 minScale。
  // 不用 smoothstep：这里的变化范围很窄（0~0.4），线性已经足够顺，
  // 反而不会在边界处出现"快到位时突然变慢"的顿挫。
  const t = clamp(nearest / Math.max(0.001, options.safeDistance), 0, 1)
  return clamp(options.minScale + (1 - options.minScale) * t, options.minScale, 1)
}

// ============================================================
// 旧接口保留：外部仍可能引用按链名 hash 的简易参数。
// 新代码不要再用它 —— 它不知道模型的真实几何。
// ============================================================

/** @deprecated 用 calibrateSwayChain() 按真实几何校准 */
export function swayOptionsForChain(chain: string): SwayOptions {
  const key = (chain || '').toLowerCase()
  const h = jitter(key)
  if (key.includes('髮') || key.includes('髪') || key.includes('hair')) {
    return {
      amplitude: 0.026 + h * 0.01,
      phaseStep: 0.42,
      speed: 0.9 + h * 0.25,
      phase: h * Math.PI * 2,
    }
  }
  return {
    amplitude: 0.018 + h * 0.008,
    phaseStep: 0.36,
    speed: 1.05 + h * 0.3,
    phase: h * Math.PI * 2,
  }
}
