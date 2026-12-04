/**
 * MMD 材质 → PBR 参数映射（纯函数）。
 *
 * 为什么需要按材质分类：
 * 同一个模型里，「眼睛」「头发」「布料」「金属饰件」的质感天差地别，
 * 但它们都只有一张 diffuse 贴图、都没有 roughness/metalness 信息。
 * 如果统一给一个粗糙度（比如 0.7），结果是：
 * - 眼睛变成两块死板的贴纸（没有高光点，看着"没神"）；
 * - 头发是均匀的哑光块（没有丝状反光）；
 * - 金属饰件（金色纹样）完全不反光，跟布一样。
 *
 * MMD 的材质名是作者手写的日文/中文，命名有很强的规律性，可以据此分类。
 * 分错也不会崩 —— 只是那件材质质感差一点，所以规则要保守：
 * 匹配不上就走默认值。
 */

/** MMD 的 `shininess` 是 Blinn-Phong 指数，普遍写得很小（很多模型全是 5） */
export interface MmdMaterialProfile {
  roughness: number
  metalness: number
  envMapIntensity: number
  /**
   * 布料绒感（`MeshPhysicalMaterial.sheen`）。丝绸/棉布在掠射角会有一层
   * 浅浅的绒毛反光，这是"布料"和"塑料"最大的观感差别。
   */
  sheen?: number
  /** 绒光颜色，默认偏白的暖调 */
  sheenColor?: number
  sheenRoughness?: number
  /**
   * 清漆层（`clearcoat`）。皮肤有一层薄薄的油脂、眼睛有一层泪膜，
   * 都会在表面形成独立于底材的锐利高光。
   */
  clearcoat?: number
  clearcoatRoughness?: number
  /**
   * 各向异性（`anisotropy`）。头发的反光是**沿发丝方向拉长**的，
   * 各向同性高光只会得到一个圆点，看起来像塑料。
   */
  anisotropy?: number
  /** 各向异性方向（弧度）；0 = 沿 U 方向 */
  anisotropyRotation?: number
  /**
   * 次表面散射近似（`MeshPhysicalMaterial.sheen` 的暖色版本）。
   *
   * 皮肤真正通透的原因不是表面反光，而是光进入表皮后被血肉散射再从
   * 边缘透出来 —— 鼻梁、耳廓、脸颊边缘会泛一层暖红。MMD 模型只有一张
   * diffuse 贴图，做不了真 SSS；用一层暖色 sheen 能补回大半观感。
   * 数值刻意小（0.1 左右），大了会在二次元平涂脸上显出脏橙色边。
   */
  sssSheen?: number
  /** 透光的颜色，偏暖粉 */
  sssColor?: number
  /** 高光层锐度：眼睛泪膜用，越小越像刚哭过的湿润感 */
  specularIntensity?: number
}

/** 归一化材质名：去空格、转小写，日文汉字/假名原样保留 */
export function normalizeMaterialName(name: string | null | undefined): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, '')
}

interface Rule {
  /** 命中任一关键词即归入该类 */
  keywords: readonly string[]
  profile: MmdMaterialProfile
}

/**
 * 规则按**优先级从高到低**排列，先命中先用。
 *
 * 顺序很重要：「金」既是金属又可能是发饰名，所以金属排在头发前面；
 * 「目」在日文里就是眼睛，但「目玉」也常指眼球，一并归到眼睛。
 */
const RULES: readonly Rule[] = [
  {
    // 眼睛：泪膜是一层清漆，高光必须锐、必须亮 —— 这是"有神"的关键。
    // 只有低 roughness 不够：清漆层能让高光叠在瞳孔颜色之上，而不是把
    // 整个眼白一起提亮。
    keywords: ['目', '眼', '瞳', 'eye', 'iris', 'pupil'],
    profile: {
      roughness: 0.14,
      metalness: 0,
      envMapIntensity: 2.4,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      // three 0.185 的 MeshPhysicalMaterial 有 specularIntensity：
      // 1.4 让瞳孔上出现一个更小更亮的点，眼神从"贴纸"变"湿润"。
      specularIntensity: 1.4,
    },
  },
  {
    // 金属饰件：金色纹样、发饰、扣具。
    // metalness 不要给满（0.9）—— 环境贴图是高动态范围的，全金属 + 强反射
    // 会让金饰直接过曝成白块。0.7 左右既有金属感又保得住颜色。
    keywords: ['金属', '金具', '金', '銀', '银', 'metal', 'gold', 'silver', 'brass'],
    profile: { roughness: 0.3, metalness: 0.7, envMapIntensity: 1.6 },
  },
  {
    // 头发：各向异性让高光沿发丝拉长，形成"丝光"而不是塑料圆点。
    //
    // 两个实测教训（2026-12-02）：
    // 1. **anisotropy 给到 0.85 会糊成一片白斑**（像戴了白色头盔）——
    //    MMD 头发的 UV 走向不统一，方向一对不上高光就被拉成大片。0.3 够用。
    // 2. 头顶那条白带**不是** anisotropy/sheen 造成的，是 `tex/发.png` 里
    //    画好的发丝高光，被直射光放大后过曝。提高 roughness 让它柔和，
    //    别去动贴图。
    keywords: ['髪', '髮', '发', 'hair'],
    profile: {
      roughness: 0.52,
      metalness: 0,
      envMapIntensity: 1.5,
      anisotropy: 0.3,
      anisotropyRotation: Math.PI / 2,
      sheen: 0.12,
      sheenColor: 0xfff4e8,
      sheenRoughness: 0.75,
    },
  },
  {
    // 皮肤：柔和高光 + 极淡的油脂清漆。清漆太强会变成"油光满面"，
    // 0.1 左右刚好让脸颊有一点通透的反光。
    keywords: ['肌', 'skin', '顔', '顔面', '面', 'face', 'body', '体', '首'],
    profile: {
      roughness: 0.58,
      metalness: 0,
      envMapIntensity: 1.05,
      clearcoat: 0.1,
      clearcoatRoughness: 0.42,
      // 边缘透光：脸颊/耳廓掠射角泛一点暖红，Flat 的贴图脸才有"肉感"。
      // 0.09 是实测上限，再多二次元平涂脸会显出脏橙色描边。
      sssSheen: 0.09,
      sssColor: 0xffb9a8,
    },
  },
  {
    // 牙齿：釉质是人体最光滑的表面之一，比皮肤亮得多。
    // 不单独给规则的话会掉到默认值，笑起来是一口"粉笔牙"。
    // 日文「歯」/ 繁体「齒」/ 简体「齿」三种写法都要写 —— 这个模型用的就是
    // 繁体「齒」，只写日文会漏（同一个坑在布料「帶」上已经踩过一次）。
    keywords: ['歯', '齒', '齿', '牙', 'teeth', 'tooth'],
    profile: {
      roughness: 0.28,
      metalness: 0,
      envMapIntensity: 1.2,
      clearcoat: 0.45,
      clearcoatRoughness: 0.15,
    },
  },
  {
    // 睫毛 / 眉毛：毛发，跟头发同源但更细，高光不该像头发那样成条。
    // 必须排在布料前面 —— 「睫」「眉」不含布料关键词，但如果哪天有人
    // 加了宽泛规则，顺序错了就会被抢走。
    keywords: ['睫', 'まつげ', 'まつ毛', 'eyelash', '眉', 'まゆ', 'eyebrow'],
    profile: {
      roughness: 0.5,
      metalness: 0,
      envMapIntensity: 1.2,
      sheen: 0.1,
      sheenColor: 0xf6f0ea,
      sheenRoughness: 0.8,
    },
  },
  {
    // 布料：哑光 + 绒感。
    // 繁体/日文/简体三种写法都要覆盖 —— 实测神里绫华.zip 的材质名就是
    // 「帶」「帶內」（繁体），只写日文「帯」会漏掉，那块就退回默认粗糙度。
    //
    // `sheen` 是布料和塑料的分水岭：纯哑光（只有高 roughness）看着像纸板，
    // 加一层绒毛反光才有"织物"的质感。sheenRoughness 要高一点，
    // 否则会变成缎面的强反光。
    keywords: [
      '服', '衣', '帯', '帶', '带', '裤', '褲', '裙', '袖', '襪', '靴',
      'cloth', 'dress',
    ],
    profile: {
      roughness: 0.84,
      metalness: 0,
      envMapIntensity: 0.85,
      sheen: 0.34,
      sheenColor: 0xf2eefc,
      sheenRoughness: 0.72,
    },
  },
]

const DEFAULT_PROFILE: MmdMaterialProfile = {
  roughness: 0.68,
  metalness: 0,
  envMapIntensity: 1.0,
}

/** 默认粗糙度由 shininess 反推时的下界（上界就是 DEFAULT_PROFILE.roughness） */
const ROUGHNESS_MIN = 0.42

/**
 * 由 MMD 的 `shininess` 推默认粗糙度。
 *
 * **注意 MMD 的 shininess 普遍很小**（实测神里绫华全部是 5）。原来的
 * `1 - sqrt(shininess/200)` 会把它算成 0.84 —— 等于把所有没被规则命中的
 * 材质（睫毛、眉毛、牙齿、作者没改名的「新規」）都压成砂纸质感。
 *
 * 现在按"分段"理解：30 以下都算哑光（直接用默认 0.68），
 * 只有明显更高的 shininess 才逐步降低粗糙度。这样更符合作者本意 ——
 * 写 5 就是没打算做高光，不是想表达"极粗糙"。
 */
export function roughnessFromShininess(shininess: number | null | undefined): number {
  if (typeof shininess !== 'number' || !Number.isFinite(shininess) || shininess <= 0) {
    return DEFAULT_PROFILE.roughness
  }
  const MATTE_CEILING = 30
  if (shininess <= MATTE_CEILING) return DEFAULT_PROFILE.roughness

  const t = Math.min(1, (shininess - MATTE_CEILING) / (200 - MATTE_CEILING))
  return DEFAULT_PROFILE.roughness - t * (DEFAULT_PROFILE.roughness - ROUGHNESS_MIN)
}

/**
 * 按材质名给出 PBR 参数。
 *
 * 命中规则就用规则里的值；没命中则由 `shininess` 推一个保守的默认值。
 * 注意规则里的值**不**再和 shininess 混合 —— 分类的语义比单个数值更可靠。
 */
export function mmdMaterialProfile(
  name: string | null | undefined,
  shininess?: number | null,
): MmdMaterialProfile {
  const key = normalizeMaterialName(name)
  if (key) {
    for (const rule of RULES) {
      if (rule.keywords.some((word) => key.includes(word))) {
        return { ...rule.profile }
      }
    }
  }
  return { ...DEFAULT_PROFILE, roughness: roughnessFromShininess(shininess) }
}
