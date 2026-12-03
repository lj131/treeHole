/**
 * MMD 口型专项适配（2026-12-03）。
 *
 * 旧实现把「响度」直接当「元音」：越响嘴张得越大，三档 ee/oh/aa。
 * 结果中文 TTS 说整句话时嘴只是随音量开合，像鱼 —— 这是"假"的一大来源。
 *
 * 这里改成从频谱亮度区分前后元音、从能量区分开口度：
 * - 亮（高频多，F2 高）→ い / え
 * - 暗（低频多，F2 低）→ う / お
 * - 中等亮度 + 高能量 → あ
 *
 * 别名按模型**实际拥有的 morph**选：神里绫华有 `あ い う え お`，
 * 旧表把 `う` 塞进 oh、`え` 塞进 ee，等于把两个元音做成一个嘴型。
 * 另有 `口横広げ` / `口横狭め` 控制嘴角宽度，作为辅助层单独写。
 *
 * 纯函数，不依赖 three / DOM，便于单测钉住表现细节。
 */

import { clamp01, normalizeMorphName, smoothTowards } from './mmdAvatarAnimation'

export type MmdLipViseme = 'neutral' | 'aa' | 'ii' | 'uu' | 'ee' | 'oh'
export type LipVisemeKey = Exclude<MmdLipViseme, 'neutral'>

/**
 * 一帧音频特征。
 * `brightness` 为 null 表示没有频谱信息（旧链路 / 单测），此时退回响度三档。
 */
export interface LipSyncFrame {
  intensity: number
  brightness: number | null
}

export type LipVisemeWeights = Record<LipVisemeKey, number>

export const LIP_VISEME_KEYS: readonly LipVisemeKey[] = ['aa', 'ii', 'uu', 'ee', 'oh']

export function zeroLipVisemeWeights(): LipVisemeWeights {
  return { aa: 0, ii: 0, uu: 0, ee: 0, oh: 0 }
}

/**
 * 每组是"同一套命名习惯"，只取**第一组命中的**，避免模型同时有
 * `あ` 和 `a` 时两层叠加把嘴张两倍。
 * 假名优先：这是 MMD 模型的原生命名，比改造版的英文别名更可靠。
 */
export const MMD_MOUTH_ALIAS_GROUPS: Record<LipVisemeKey, readonly (readonly string[])[]> = {
  aa: [['あ', 'ア'], ['a', 'aa', 'mouthopen', 'jawopen', 'open', '口']],
  ii: [['い', 'イ'], ['i', 'ii', 'mouthee', 'wide']],
  uu: [['う', 'ウ'], ['u', 'uu', 'mouthu', 'pucker']],
  ee: [['え', 'エ'], ['e', 'ee', 'mouthmiddle']],
  oh: [['お', 'オ'], ['o', 'oh', 'mouthoh']],
}

/** 嘴角宽度辅助层：い/え 横向拉开，う/お 收窄。 */
export const MMD_WIDTH_ALIAS_GROUPS = {
  wide: [['口横広げ'], ['wideness', 'mouthwide']],
  narrow: [['口横狭め'], ['narrow', 'mouthnarrow']],
} as const

export interface MouthAccent {
  morphs: readonly string[]
  weight: number
}

/** 所有可能被我们写过的 morph 名，供 `clearManagedMorphs()` 统一清零。 */
export const ALL_MOUTH_MORPH_NAMES: readonly string[] = [
  ...Object.values(MMD_MOUTH_ALIAS_GROUPS).flat(2),
  ...Object.values(MMD_WIDTH_ALIAS_GROUPS).flat(2),
]

/**
 * 频谱亮度 0–1。0 = 能量全在低频（う/お），0.5 = 全在中频，1 = 全在高频（い/え）。
 *
 * 用能量平方而非幅度：`getByteFrequencyData` 是对数谱，平方能压住底噪、
 * 突出共振峰所在频带。频带按 Hz 计算而不是按 bin 下标写死，
 * 这样 44100 / 48000 采样率、fftSize 128 / 512 都能用。
 */
export function brightnessFromSpectrum(
  data: Uint8Array | null | undefined,
  sampleRate = 44100,
): number | null {
  if (!data || data.length < 8) return null
  const binHz = Math.max(1, sampleRate / 2 / data.length)
  const bandEnergy = (fromHz: number, toHz: number): number => {
    const lo = Math.max(0, Math.floor(fromHz / binHz))
    const hi = Math.min(data.length, Math.ceil(toHz / binHz))
    let sum = 0
    for (let i = lo; i < hi; i++) {
      const v = data[i] ?? 0
      sum += v * v
    }
    return sum
  }
  const low = bandEnergy(0, 700)
  const mid = bandEnergy(700, 2200)
  const high = bandEnergy(2200, 6000)
  const total = low + mid + high
  if (total <= 0) return null
  return clamp01((mid * 0.5 + high) / total)
}

/**
 * 音频帧 → 元音。
 *
 * 中文 TTS 的元音频谱：い/え 的 F2 高（高频能量多），う/お 的 F2 低，
 * あ 的 F1 高且整体能量强。静音阈值沿用旧实现的 0.03。
 *
 * `ん`（鼻音）刻意**不**自动识别：它和轻声的 う/お 在频谱上几乎一样，
 * 误判会让句子里不停"闭嘴"，比少一个鼻音更出戏。
 */
export function visemeFromFrame(frame: LipSyncFrame): MmdLipViseme {
  const intensity = clamp01(frame.intensity)
  if (intensity < 0.03) return 'neutral'

  // 没有频谱：语音通话旧链路 / 只传数值的调用方，保持原来的三档行为。
  if (frame.brightness === null || !Number.isFinite(frame.brightness)) {
    if (intensity >= 0.65) return 'aa'
    if (intensity >= 0.3) return 'oh'
    return 'ee'
  }

  const brightness = clamp01(frame.brightness)
  if (brightness >= 0.58) return intensity >= 0.72 ? 'ee' : 'ii'
  if (brightness <= 0.36) return intensity >= 0.62 ? 'uu' : 'oh'
  if (intensity >= 0.5) return 'aa'
  return brightness >= 0.5 ? 'ee' : 'oh'
}

/** 主元音吃满强度，相邻元音给一点过渡权重，模拟协同发音（coarticulation）。 */
const COARTICULATION: Record<LipVisemeKey, Partial<Record<LipVisemeKey, number>>> = {
  aa: { ii: 0.04, ee: 0.05, uu: 0.03, oh: 0.12 },
  ii: { aa: 0.03, ee: 0.16 },
  uu: { aa: 0.02, oh: 0.18 },
  ee: { ii: 0.14, aa: 0.08 },
  oh: { aa: 0.16, uu: 0.12 },
}

export function frameVisemeWeights(viseme: MmdLipViseme, intensity: number): LipVisemeWeights {
  const out = zeroLipVisemeWeights()
  if (viseme === 'neutral') return out
  // 只要开始发声就给一点最小开度，否则弱读音节嘴完全不动；
  // 但强度本身必须 > 0，否则负数/静音也会凭空张嘴。
  const raw = clamp01(intensity)
  const level = raw <= 0 ? 0 : Math.max(0.08, raw)
  out[viseme] = level
  const neighbours = COARTICULATION[viseme]
  for (const key of LIP_VISEME_KEYS) {
    const scale = neighbours[key]
    if (scale) out[key] = level * scale
  }
  return out
}

/**
 * 张嘴快、闭嘴慢（halfLife 0.035 / 0.085 秒）。
 * 真人发 /a/ 是快速打开、收音时有短暂回落；两边对称会像机械伺服。
 */
export function advanceLipVisemeWeights(
  current: LipVisemeWeights,
  target: LipVisemeWeights,
  delta: number,
): LipVisemeWeights {
  const next = zeroLipVisemeWeights()
  for (const key of LIP_VISEME_KEYS) {
    const from = clamp01(current[key] ?? 0)
    const to = clamp01(target[key] ?? 0)
    next[key] = smoothTowards(from, to, delta, to > from ? 0.035 : 0.085)
  }
  return next
}

/** 按模型实际 morph 列表挑别名；每组只取第一个命中的，天然去重。 */
export function resolveMouthAliases(
  available: Iterable<string>,
): Record<LipVisemeKey, readonly string[]> {
  const present = new Set<string>()
  for (const name of available) {
    const key = normalizeMorphName(name)
    if (key) present.add(key)
  }
  const out = {} as Record<LipVisemeKey, string[]>
  for (const key of LIP_VISEME_KEYS) {
    let chosen: string[] = []
    for (const group of MMD_MOUTH_ALIAS_GROUPS[key]) {
      const hit = group.filter((name) => present.has(normalizeMorphName(name)))
      if (hit.length) {
        chosen = hit
        break
      }
    }
    out[key] = chosen
  }
  return out
}

/** 嘴角宽度辅助层；权重刻意小于主元音，只补细节不抢通道。 */
export function lipWidthAccents(
  available: Iterable<string>,
  viseme: MmdLipViseme,
  intensity: number,
): MouthAccent[] {
  const kind = viseme === 'ii' || viseme === 'ee'
    ? 'wide'
    : viseme === 'uu' || viseme === 'oh'
      ? 'narrow'
      : null
  if (!kind) return []
  const present = new Set<string>()
  for (const name of available) {
    const key = normalizeMorphName(name)
    if (key) present.add(key)
  }
  for (const group of MMD_WIDTH_ALIAS_GROUPS[kind]) {
    const hit = group.filter((name) => present.has(normalizeMorphName(name)))
    if (hit.length) {
      return [{ morphs: hit, weight: clamp01(clamp01(intensity) * 0.3) }]
    }
  }
  return []
}
