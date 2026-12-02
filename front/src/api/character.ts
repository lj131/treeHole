import { request } from './request'
import type {
  Character,
  CharacterBrief,
  CharacterCreateInput,
  CharacterModelResponse,
  CharacterState,
  Model3DConfig,
  Model3DConfigPatch,
  Relationship,
} from '@/types/api'

export const getFavorability = () => {
  return request<{ favorability: number }>('/favorability')
}

export const getCharacters = () => {
  return request<{ characters: CharacterBrief[] }>('/characters')
}

export const switchCharacter = (characterId: string) => {
  return request<{ message: string }>('/character/switch', {
    method: 'POST',
    body: JSON.stringify({ character_id: characterId }),
  })
}

export const getCurrentCharacter = () => {
  return request<{ character: Character }>('/character/current')
}

/** 关键词 + AI 生成新角色，返回完整角色对象 */
export const createCharacter = (data: CharacterCreateInput) => {
  return request<{ character: Character } | { error: string }>('/character/create', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export const getCharacterState = () => {
  return request<{ state: CharacterState }>('/character/state')
}

export const getRelationship = () => {
  return request<{ relationship: Relationship; favorability: number }>('/relationship')
}

/** 删除角色（仅创建者或 admin） */
export const deleteCharacter = (characterId: string) => {
  return request<{ message: string }>('/character/delete', {
    method: 'POST',
    body: JSON.stringify({ character_id: characterId }),
  })
}

/** @deprecated 后端未实现，请使用 getCurrentCharacter */
export const getCharacterName = async () => {
  const { character } = await getCurrentCharacter()
  return { name: character.name }
}

/** @deprecated 后端未实现 */
export const setCharacterName = (_name: string) => {
  return Promise.reject(new Error('后端未实现 POST /character/name 接口'))
}

/** 上传当前角色头像，返回新的 avatar URL */
export const uploadCharacterAvatar = async (file: File) => {
  const formData = new FormData()
  formData.append('file', file)
  const base = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000'
  const headers: Record<string, string> = {}
  try {
    const token = localStorage.getItem('auth_token')
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
  } catch {
    // localStorage 不可用，忽略
  }
  const res = await fetch(`${base}/character/avatar`, {
    method: 'POST',
    headers,
    body: formData,
  })
  if (!res.ok) {
    const err = await res.json()
    throw new Error(err.error || '上传失败')
  }
  return res.json() as Promise<{ message: string; avatar: string }>
}

export { request }

// ============================================================
// 3D 模型（VRM / glTF / MMD）
// ============================================================

/** 读取角色的 3D 模型配置（未配置时 model3d 为 null） */
export const getCharacterModel = (characterId?: string) => {
  const qs = characterId ? `?character_id=${encodeURIComponent(characterId)}` : ''
  return request<CharacterModelResponse>(`/character/model${qs}`)
}

interface ModelUploadResponse {
  message: string
  model3d: Model3DConfig
  warning?: string
  /** zip 里被忽略的非 MMD 文件数量 */
  ignored_files?: number
}

/**
 * 上传接口统一走裸 fetch + FormData：
 * 不能设置 JSON Content-Type，浏览器要自己带 multipart boundary。
 */
async function postModelForm(
  path: string,
  formData: FormData,
  fallbackError: string,
  characterId?: string,
): Promise<ModelUploadResponse> {
  const base = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000'
  const qs = characterId ? `?character_id=${encodeURIComponent(characterId)}` : ''
  const headers: Record<string, string> = {}
  try {
    const token = localStorage.getItem('auth_token')
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
  } catch {
    // localStorage 不可用，忽略
  }

  const res = await fetch(`${base}${path}${qs}`, {
    method: 'POST',
    headers,
    body: formData,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail || err.error || fallbackError)
  }
  const body = (await res.json()) as Partial<ModelUploadResponse> & { error?: string }
  if (body.error) {
    throw new Error(body.error)
  }
  return body as ModelUploadResponse
}

/** 上传 3D 模型文件（.vrm / .glb / .gltf）并绑定到角色 */
export const uploadCharacterModel = (file: File, characterId?: string) => {
  const formData = new FormData()
  formData.append('file', file)
  return postModelForm('/character/model', formData, '模型上传失败', characterId)
}

/**
 * 上传 MMD 整套资源（.pmx/.pmd + 贴图 + .vmd 动作）并绑定到角色。
 * 必须走独立接口：MMDLoader 依赖 PMX 内部的相对贴图路径，不能单文件上传。
 */
export const uploadMmdCharacterModel = (
  model: File,
  textures: File[],
  motions: File[],
  characterId?: string,
) => {
  const formData = new FormData()
  formData.append('model', model)
  textures.forEach((file) => formData.append('textures', file))
  motions.forEach((file) => formData.append('motions', file))
  return postModelForm('/character/model/mmd', formData, 'MMD 模型上传失败', characterId)
}

/**
 * 上传 MMD 压缩包（推荐）。
 * zip 内保持 PMX 与贴图的相对目录，后端会安全解压并自动识别模型/贴图/动作。
 */
export const uploadMmdArchive = (archive: File, characterId?: string) => {
  const formData = new FormData()
  formData.append('archive', archive)
  return postModelForm('/character/model/mmd', formData, 'MMD 压缩包上传失败', characterId)
}

/** 局部更新 3D 模型配置（缩放 / 相机 / 表情等） */
export const updateCharacterModelConfig = async (
  patch: Model3DConfigPatch,
  characterId?: string,
) => {
  const qs = characterId ? `?character_id=${encodeURIComponent(characterId)}` : ''
  const body = await request<{ error?: string; model3d?: Model3DConfig }>(
    `/character/model/config${qs}`,
    { method: 'POST', body: JSON.stringify(patch) },
  )
  if (body.error) {
    throw new Error(body.error)
  }
  return body as { message: string; model3d: Model3DConfig }
}

/** 移除角色的 3D 模型（回退 2D 头像） */
export const deleteCharacterModel = (characterId?: string) => {
  const qs = characterId ? `?character_id=${encodeURIComponent(characterId)}` : ''
  return request<{ message: string; model3d: null }>(`/character/model${qs}`, {
    method: 'DELETE',
  })
}
