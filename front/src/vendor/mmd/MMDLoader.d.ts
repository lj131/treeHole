/**
 * three 0.185 移除了内置 MMDLoader；这里保留 0.169 的原版实现，
 * 只补一份最小类型声明供 TS 使用。不要修改 vendor 下的实现代码。
 */
import type * as THREE from 'three'

type ProgressHandler = (event: ProgressEvent<EventTarget>) => void
type ErrorHandler = (error: unknown) => void

export class MMDLoader {
  constructor(manager?: THREE.LoadingManager)

  /** PMX/PMD 内部贴图使用相对路径，必须指向 bundle 目录（以 / 结尾）。 */
  setResourcePath(path: string): this

  load(
    url: string,
    onLoad: (object: THREE.Group) => void,
    onProgress?: ProgressHandler,
    onError?: ErrorHandler,
  ): void
  loadAsync(url: string, onProgress?: ProgressHandler): Promise<THREE.Group>

  /** VMD 动作必须绑定到已加载的模型根节点才能解析骨骼/表情轨道。 */
  loadAnimation(
    url: string,
    object: THREE.Object3D,
    onLoad: (clip: THREE.AnimationClip) => void,
    onProgress?: ProgressHandler,
    onError?: ErrorHandler,
  ): void
}
