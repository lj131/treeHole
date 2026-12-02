<template>
  <div class="characters-page">
    <!-- 头部 -->
    <header class="characters-header glass-card">
      <div class="header-text">
        <h1 class="page-title">
          <span class="title-icon">🎭</span> 角色管理
        </h1>
        <p class="page-subtitle">选择一个角色开始对话，或创建一个全新的 AI 伴侣</p>
      </div>
      <button v-if="!auth.isPending" class="create-btn" @click="openCreate">
        <span class="plus">＋</span> 创建角色
      </button>
    </header>

    <!-- 卡片墙 -->
    <div v-if="loading && characters.length === 0" class="empty-state">加载中...</div>
    <div v-else-if="characters.length === 0" class="empty-state">还没有角色，点击上方按钮创建一个吧</div>
    <div v-else class="characters-grid">
      <div
        v-for="char in characters"
        :key="char.id"
        class="character-card glass-card"
        :class="{ active: char.id === currentCharacterId }"
        @click="handleSelect(char.id)"
      >
        <span v-if="char.id === currentCharacterId" class="current-badge">当前</span>
        <!-- 3D 模型入口 -->
        <button
          class="model-char-btn"
          :class="{ on: !!char.model3d }"
          :title="char.model3d ? '已配置 3D 模型' : '为该角色配置 3D 模型'"
          @click.stop="openModel(char)"
        >3D</button>
        <!-- 删除按钮：仅管理员或创建者可删，内置角色不可删 -->
        <button
          v-if="canDelete(char)"
          class="delete-char-btn"
          title="删除角色"
          @click.stop="handleDeleteChar(char)"
        >×</button>
        <div
          class="card-avatar"
          :style="{ background: char.avatar ? 'transparent' : getCharacterGradient(char.id) }"
        >
          <img v-if="char.avatar" :src="getCharacterAvatarUrl(char.avatar)" class="avatar-img" alt="" />
          <span v-else class="avatar-initial">{{ getCharacterInitial(char.name) }}</span>
        </div>
        <h3 class="card-name">{{ char.name }}</h3>
        <p class="card-desc">{{ char.description || '等待与你相遇...' }}</p>
        <span v-if="switchingId === char.id" class="switching-hint">切换中...</span>
      </div>
    </div>

    <!-- 创建角色 Modal -->
    <div v-if="showCreate" class="modal-mask" @click.self="closeCreate">
      <div class="modal glass-card">
        <h2 class="modal-title">
          <span>✨</span> 创建新角色
        </h2>
        <p class="modal-tip">用几句话描述你想要的角色，AI 会自动生成完整人设</p>

        <div class="form-group">
          <label>角色关键词 <span class="required">*</span></label>
          <textarea
            v-model="keyword"
            class="form-input form-textarea"
            placeholder="如：傲娇学姐，理工科，喜欢猫，说话带点毒舌但心软"
            rows="3"
            :disabled="creating"
          ></textarea>
        </div>

        <div class="form-group">
          <label>名字 <span class="optional">（选填，留空则由 AI 生成）</span></label>
          <input
            v-model="customName"
            class="form-input"
            placeholder="给角色起个名字"
            :disabled="creating"
          />
        </div>

        <div class="form-group">
          <label>头像 <span class="optional">（选填）</span></label>
          <div class="avatar-upload">
            <div
              class="avatar-preview"
              :style="{ background: avatarPreview ? 'transparent' : 'rgba(255,255,255,0.05)' }"
            >
              <img v-if="avatarPreview" :src="avatarPreview" class="avatar-img" alt="" />
              <span v-else class="upload-placeholder">点击上传</span>
            </div>
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              class="file-input"
              @change="handleFileChange"
              :disabled="creating"
            />
            <button v-if="avatarFile" class="clear-avatar-btn" @click="clearAvatar" :disabled="creating">
              移除
            </button>
          </div>
        </div>

        <p v-if="createError" class="error-msg">{{ createError }}</p>

        <div class="modal-actions">
          <button class="btn-secondary" @click="closeCreate" :disabled="creating">取消</button>
          <button class="btn-primary" @click="submitCreate" :disabled="creating || !keyword.trim()">
            <span v-if="creating" class="spinner"></span>
            {{ creating ? '生成中...' : '生成角色' }}
          </button>
        </div>
      </div>
    </div>
    <!-- 3D 模型配置 Modal -->
    <div v-if="showModel" class="modal-mask" @click.self="closeModel">
      <div class="modal glass-card model-modal">
        <h2 class="modal-title">
          <span>🧊</span> 3D 模型 · {{ modelChar?.name }}
        </h2>
        <p class="modal-tip">
          上传 VRM / glTF，或 MMD 压缩包（PMX/PMD + 贴图 + VMD），聊天页与桌面挂件会自动切换为 3D 形象
        </p>

        <div class="model-body">
          <!-- 预览 -->
          <div class="model-preview">
            <CharacterPortrait3D
              :character-id="modelChar?.id || 'default'"
              :character-name="modelChar?.name || ''"
              :avatar="modelChar?.avatar"
              :model-config="modelConfig"
              :pop-out="false"
              :width="180"
              :height="240"
            />
            <span class="model-preview-tag" :class="{ fallback: !modelConfig }">
              {{ modelConfig ? `已绑定 ${modelConfig.format?.toUpperCase()}` : '未配置（当前用内置 demo 模型）' }}
            </span>
          </div>

          <!-- 表单 -->
          <div class="model-form">
            <div class="form-group">
              <label>模型文件 <span class="optional">（.vrm / .glb / .gltf，≤ {{ modelMaxSizeMb }}MB）</span></label>
              <input
                ref="modelFileInput"
                type="file"
                accept=".vrm,.glb,.gltf,model/gltf-binary"
                class="file-input"
                :disabled="modelBusy"
                @change="handleModelFileChange"
              />
            </div>

            <!-- MMD 推荐走 zip：贴图路径写在 PMX 内部，整包上传才能原样保留相对目录 -->
            <div class="form-group">
              <label>MMD 压缩包 <span class="optional">（.zip，推荐）</span></label>
              <input
                ref="mmdArchiveInput"
                type="file"
                accept=".zip,application/zip"
                class="file-input"
                :disabled="modelBusy"
                @change="onMmdArchiveChange"
              />
              <p class="model-hint">
                zip 内可包含 .pmx / .pmd、贴图和多个 .vmd；后端会自动识别并保持目录结构。
              </p>
            </div>
            <button
              class="btn-secondary mmd-upload-btn"
              :disabled="modelBusy || !mmdArchiveFile"
              @click="uploadMmdArchiveBundle"
            >上传 MMD 压缩包</button>

            <details class="mmd-manual">
              <summary>手动选择 MMD 文件（不使用压缩包）</summary>
              <div class="form-group">
                <label>MMD 模型 <span class="optional">（.pmx / .pmd）</span></label>
                <input
                  ref="mmdModelInput"
                  type="file"
                  accept=".pmx,.pmd"
                  class="file-input"
                  :disabled="modelBusy"
                  @change="onMmdModelChange"
                />
              </div>
              <div class="form-group">
                <label>MMD 贴图 <span class="optional">（可多选：.png / .jpg / .jpeg / .bmp / .tga / .spa / .sph）</span></label>
                <input
                  ref="mmdTexturesInput"
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.bmp,.tga,.spa,.sph,image/*"
                  class="file-input"
                  :disabled="modelBusy"
                />
              </div>
              <div class="form-group">
                <label>MMD 动作 <span class="optional">（可多选：.vmd，可不传）</span></label>
                <input
                  ref="mmdMotionsInput"
                  type="file"
                  multiple
                  accept=".vmd"
                  class="file-input"
                  :disabled="modelBusy"
                />
              </div>
              <button
                class="btn-secondary mmd-upload-btn"
                :disabled="modelBusy || !mmdModelFile"
                @click="uploadMmdBundle"
              >上传手动选择的文件</button>
            </details>

            <p v-if="modelUploading" class="model-hint">上传中...</p>
            <p v-if="isMmdConfig" class="model-hint">
              已绑定 MMD：{{ modelConfig?.mmd?.textures?.length || 0 }} 张贴图 ·
              {{ modelConfig?.mmd?.motions?.length || 0 }} 个动作
            </p>

            <template v-if="modelConfig">
              <div class="form-group">
                <label>缩放 <span class="model-value">{{ modelConfig.scale?.toFixed(2) }}</span></label>
                <input
                  v-model.number="modelConfig.scale"
                  type="range" min="0.3" max="2.5" step="0.05"
                  class="model-range" :disabled="modelBusy"
                />
              </div>
              <div class="form-group">
                <label>相机距离 <span class="model-value">{{ modelConfig.camera_distance?.toFixed(2) }}</span></label>
                <input
                  v-model.number="modelConfig.camera_distance"
                  type="range" min="0.5" max="4" step="0.05"
                  class="model-range" :disabled="modelBusy"
                />
              </div>
              <div class="form-group">
                <label>朝向 <span class="model-value">{{ modelConfig.rotation_y?.toFixed(0) }}°</span></label>
                <input
                  v-model.number="modelConfig.rotation_y"
                  type="range" min="-180" max="180" step="5"
                  class="model-range" :disabled="modelBusy"
                />
              </div>
              <div class="form-group model-inline">
                <label class="model-check">
                  <input v-model="modelConfig.auto_rotate" type="checkbox" :disabled="modelBusy" />
                  缓慢自转
                </label>
                <label class="model-check">
                  默认表情
                  <select v-model="modelConfig.default_expression" class="form-input model-select" :disabled="modelBusy">
                    <option v-for="e in modelExpressions" :key="e" :value="e">{{ e }}</option>
                  </select>
                </label>
              </div>
              <div v-if="isMmdConfig && modelConfig?.mmd?.motions?.length" class="form-group">
                <label>播放动作</label>
                <select
                  v-model="modelConfig.mmd!.active_motion"
                  class="form-input model-select"
                  :disabled="modelBusy"
                >
                  <option v-for="m in modelConfig.mmd!.motions" :key="m" :value="m">
                    {{ m.split('/').pop() }}
                  </option>
                </select>
              </div>
            </template>

            <p v-if="modelError" class="error-msg">{{ modelError }}</p>
            <p v-if="modelNotice" class="model-hint">{{ modelNotice }}</p>
          </div>
        </div>

        <div class="modal-actions">
          <button class="btn-secondary" @click="closeModel" :disabled="modelBusy">关闭</button>
          <button
            v-if="modelConfig"
            class="btn-danger"
            @click="removeModel"
            :disabled="modelBusy"
          >移除模型</button>
          <button
            class="btn-primary"
            @click="saveModelConfig"
            :disabled="modelBusy || !modelConfig"
          >保存设置</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { errorMessage } from '@/utils/error'
import { useRouter } from 'vue-router'
import { useChatStore } from '@/stores/chatStore'
import { useAuthStore } from '@/stores/authStore'
import {
  getCharacters,
  createCharacter,
  uploadCharacterAvatar,
} from '@/api'
import {
  getCharacterGradient,
  getCharacterInitial,
  getCharacterAvatarUrl,
} from '@/utils/character'
import type { CharacterBrief, Model3DConfig } from '@/types/api'
import {
  deleteCharacter,
  getCharacterModel,
  uploadCharacterModel,
  uploadMmdArchive,
  uploadMmdCharacterModel,
  updateCharacterModelConfig,
  deleteCharacterModel,
} from '@/api/character'
import CharacterPortrait3D from '@/components/3d/CharacterPortrait3D.vue'

const router = useRouter()
const store = useChatStore()
const auth = useAuthStore()

// ============================================================
// 3D 模型配置
// ============================================================
const showModel = ref(false)
const modelChar = ref<CharacterBrief | null>(null)
const modelConfig = ref<Model3DConfig | null>(null)
const modelUploading = ref(false)
const modelSaving = ref(false)
const modelError = ref('')
/** 上传成功但有提示（例如 zip 里忽略了非 MMD 文件）时显示，不当作错误 */
const modelNotice = ref('')
const modelMaxSizeMb = ref(64)
const modelExpressions = ref<string[]>(['neutral', 'happy', 'angry', 'sad', 'relaxed', 'surprised'])
const modelFileInput = ref<HTMLInputElement | null>(null)
const mmdArchiveInput = ref<HTMLInputElement | null>(null)
const mmdModelInput = ref<HTMLInputElement | null>(null)
const mmdTexturesInput = ref<HTMLInputElement | null>(null)
const mmdMotionsInput = ref<HTMLInputElement | null>(null)

const modelBusy = computed(() => modelUploading.value || modelSaving.value)
const isMmdConfig = computed(() =>
  modelConfig.value?.format === 'pmx' || modelConfig.value?.format === 'pmd',
)
/** DOM 的 files 不是响应式的，选中时手动存一份，按钮才能正确解禁。 */
const mmdArchiveFile = ref<File | null>(null)
const mmdModelFile = ref<File | null>(null)

function onMmdArchiveChange(e: Event) {
  mmdArchiveFile.value = (e.target as HTMLInputElement).files?.[0] ?? null
}

function onMmdModelChange(e: Event) {
  mmdModelFile.value = (e.target as HTMLInputElement).files?.[0] ?? null
}

async function openModel(char: CharacterBrief) {
  modelChar.value = char
  modelConfig.value = null
  modelError.value = ''
  modelNotice.value = ''
  mmdArchiveFile.value = null
  mmdModelFile.value = null
  showModel.value = true
  try {
    const res = await getCharacterModel(char.id)
    modelConfig.value = res.model3d
    modelMaxSizeMb.value = res.max_size_mb || 64
    if (res.supported_expressions?.length) {
      modelExpressions.value = res.supported_expressions
    }
  } catch (e: unknown) {
    modelError.value = errorMessage(e, '读取模型配置失败')
  }
}

function closeModel() {
  if (modelBusy.value) return
  showModel.value = false
  modelChar.value = null
  modelConfig.value = null
  modelError.value = ''
  modelNotice.value = ''
  mmdArchiveFile.value = null
  mmdModelFile.value = null
}

async function handleModelFileChange(e: Event) {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file || !modelChar.value) return
  modelError.value = ''
  modelUploading.value = true
  try {
    const res = await uploadCharacterModel(file, modelChar.value.id)
    modelConfig.value = res.model3d
    await loadCharacters()  // 刷新列表上的 3D 标识
  } catch (err: unknown) {
    modelError.value = errorMessage(err, '模型上传失败')
  } finally {
    modelUploading.value = false
    if (modelFileInput.value) modelFileInput.value.value = ''
  }
}

async function uploadMmdArchiveBundle() {
  const archive = mmdArchiveFile.value
  if (!archive || !modelChar.value) return
  modelError.value = ''
  modelNotice.value = ''
  modelUploading.value = true
  try {
    const res = await uploadMmdArchive(archive, modelChar.value.id)
    modelConfig.value = res.model3d
    if (res.warning) modelNotice.value = res.warning
    else if (res.ignored_files) {
      modelNotice.value = `上传成功，已忽略 ${res.ignored_files} 个非 MMD 文件`
    }
    await loadCharacters()
  } catch (err: unknown) {
    modelError.value = errorMessage(err, 'MMD 压缩包上传失败')
  } finally {
    modelUploading.value = false
  }
}

async function uploadMmdBundle() {
  const model = mmdModelFile.value
  if (!model || !modelChar.value) return
  modelError.value = ''
  modelNotice.value = ''
  modelUploading.value = true
  try {
    const textures = Array.from(mmdTexturesInput.value?.files ?? [])
    const motions = Array.from(mmdMotionsInput.value?.files ?? [])
    const res = await uploadMmdCharacterModel(model, textures, motions, modelChar.value.id)
    modelConfig.value = res.model3d
    if (res.warning) modelNotice.value = res.warning
    await loadCharacters()
  } catch (err: unknown) {
    modelError.value = errorMessage(err, 'MMD 上传失败')
  } finally {
    modelUploading.value = false
  }
}

async function saveModelConfig() {
  if (!modelConfig.value || !modelChar.value) return
  modelError.value = ''
  modelSaving.value = true
  try {
    const res = await updateCharacterModelConfig(
      {
        scale: modelConfig.value.scale,
        camera_distance: modelConfig.value.camera_distance,
        rotation_y: modelConfig.value.rotation_y,
        auto_rotate: modelConfig.value.auto_rotate,
        default_expression: modelConfig.value.default_expression,
        ...(isMmdConfig.value ? { mmd: modelConfig.value.mmd } : {}),
      },
      modelChar.value.id,
    )
    modelConfig.value = res.model3d
    await loadCharacters()
  } catch (err: unknown) {
    modelError.value = errorMessage(err, '保存失败')
  } finally {
    modelSaving.value = false
  }
}

async function removeModel() {
  if (!modelChar.value) return
  if (!confirm(`确定移除「${modelChar.value.name}」的 3D 模型吗？将回退到 2D 头像`)) return
  modelError.value = ''
  modelSaving.value = true
  try {
    await deleteCharacterModel(modelChar.value.id)
    modelConfig.value = null
    await loadCharacters()
  } catch (err: unknown) {
    modelError.value = errorMessage(err, '移除失败')
  } finally {
    modelSaving.value = false
  }
}

function canDelete(char: CharacterBrief): boolean {
  if (!char.created_by) return false  // 内置角色
  if (auth.isAdmin) return true
  return char.created_by === auth.user?.id
}

async function handleDeleteChar(char: CharacterBrief) {
  if (!confirm(`确定要删除角色「${char.name}」吗？此操作不可恢复。`)) return
  try {
    await deleteCharacter(char.id)
    await loadCharacters()
  } catch (e) {
    alert(errorMessage(e, '删除失败'))
  }
}

const characters = ref<CharacterBrief[]>([])
const loading = ref(true)
const currentCharacterId = ref('')
const switchingId = ref('')

// 创建 Modal 状态
const showCreate = ref(false)
const keyword = ref('')
const customName = ref('')
const avatarFile = ref<File | null>(null)
const avatarPreview = ref('')
const creating = ref(false)
const createError = ref('')

async function loadCharacters() {
  loading.value = true
  try {
    const res = await getCharacters()
    characters.value = res.characters ?? []
    currentCharacterId.value = store.currentCharacterId
  } catch (e) {
    console.error('加载角色列表失败', e)
  } finally {
    loading.value = false
  }
}

async function handleSelect(id: string) {
  if (id === currentCharacterId.value) {
    router.push('/chat')
    return
  }
  switchingId.value = id
  try {
    await store.switchCharacter(id)
    currentCharacterId.value = id
    router.push('/chat')
  } catch (e) {
    console.error('切换角色失败', e)
  } finally {
    switchingId.value = ''
  }
}

function openCreate() {
  showCreate.value = true
  createError.value = ''
}

function closeCreate() {
  if (creating.value) return
  showCreate.value = false
  keyword.value = ''
  customName.value = ''
  avatarFile.value = null
  avatarPreview.value = ''
  createError.value = ''
}

function handleFileChange(e: Event) {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  avatarFile.value = file
  avatarPreview.value = URL.createObjectURL(file)
}

function clearAvatar() {
  avatarFile.value = null
  avatarPreview.value = ''
}

async function submitCreate() {
  if (!keyword.value.trim()) return
  creating.value = true
  createError.value = ''
  try {
    // 1. AI 生成角色
    const res = await createCharacter({
      keyword: keyword.value.trim(),
      name: customName.value.trim() || undefined,
    })
    if ('error' in res) {
      createError.value = res.error || '生成失败，请重试'
      return
    }
    const newChar = res.character

    // 2. 切换为当前角色（上传头像的前置条件）
    await store.switchCharacter(newChar.id)
    currentCharacterId.value = newChar.id

    // 3. 若选了头像，现在上传（此时 current 已是新角色）
    if (avatarFile.value) {
      try {
        await uploadCharacterAvatar(avatarFile.value)
      } catch (e) {
        // 头像失败不阻塞流程，仅提示
        console.warn('头像上传失败', e)
      }
    }

    // 4. 刷新列表 + 关闭 + 跳转聊天
    await loadCharacters()
    closeCreate()
    router.push('/chat')
  } catch (e) {
    createError.value = errorMessage(e, '生成失败，请重试')
  } finally {
    creating.value = false
  }
}

onMounted(loadCharacters)
</script>

<style scoped>
.characters-page {
  min-height: calc(100vh - 64px);
  padding: 32px 24px;
  max-width: 1200px;
  margin: 0 auto;
  color: var(--text-body);
}

/* 玻璃态卡片基类 */
.glass-card {
  background: rgba(255, 255, 255, 0.05);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--radius-xl);
}

/* 头部 */
.characters-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 24px 28px;
  margin-bottom: 32px;
  flex-wrap: wrap;
}

.page-title {
  font-size: 1.75rem;
  font-weight: 700;
  margin: 0 0 6px;
  display: flex;
  align-items: center;
  gap: 10px;
}

.title-icon {
  font-size: 1.5rem;
}

.page-subtitle {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.95rem;
}

.create-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 24px;
  border-radius: var(--radius-lg);
  border: none;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: white;
  font-weight: 600;
  font-size: 0.95rem;
  cursor: pointer;
  transition: all 0.25s ease;
  box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);
}

.create-btn:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 20px rgba(102, 126, 234, 0.6);
}

.plus {
  font-size: 1.2rem;
  line-height: 1;
}

/* 卡片墙 */
.characters-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 24px;
}

.character-card {
  position: relative;
  padding: 28px 20px;
  text-align: center;
  cursor: pointer;
  transition: all 0.3s ease;
}

.character-card:hover {
  background: rgba(255, 255, 255, 0.08);
  transform: translateY(-6px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
}

.character-card.active {
  border-color: rgba(123, 92, 255, 0.5);
  background: rgba(123, 92, 255, 0.12);
}

.current-badge {
  position: absolute;
  top: 12px;
  right: 12px;
  padding: 3px 10px;
  border-radius: var(--radius-md);
  background: rgba(123, 92, 255, 0.3);
  color: #c4b5fd;
  font-size: 0.7rem;
  font-weight: 600;
}

.delete-char-btn {
  position: absolute;
  top: 10px;
  left: 12px;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  background: rgba(248, 113, 113, 0.15);
  color: #fca5a5;
  font-size: 1rem;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
  opacity: 0;
}
.character-card:hover .delete-char-btn {
  opacity: 1;
}
.delete-char-btn:hover {
  background: rgba(248, 113, 113, 0.35);
  color: #f87171;
}

.card-avatar {
  width: 84px;
  height: 84px;
  border-radius: 50%;
  margin: 0 auto 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.avatar-initial {
  font-size: 2rem;
  font-weight: 700;
  color: white;
}

.card-name {
  font-size: 1.2rem;
  font-weight: 600;
  margin: 0 0 8px;
  color: #f1f5f9;
}

.card-desc {
  font-size: var(--text-sm);
  color: var(--text-muted);
  line-height: 1.5;
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.switching-hint {
  display: inline-block;
  margin-top: 8px;
  font-size: 0.75rem;
  color: #a78bfa;
}

.empty-state {
  text-align: center;
  padding: 80px 20px;
  color: var(--text-muted);
}

/* Modal */
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 20px;
}

.modal {
  width: 100%;
  max-width: 480px;
  padding: 32px;
  max-height: 90vh;
  overflow-y: auto;
}

.modal-title {
  font-size: 1.4rem;
  font-weight: 700;
  margin: 0 0 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-tip {
  margin: 0 0 24px;
  color: var(--text-muted);
  font-size: var(--text-sm);
}

.form-group {
  margin-bottom: 20px;
}

.form-group label {
  display: block;
  margin-bottom: 8px;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--text-body);
}

.required {
  color: #f87171;
}

.optional {
  color: #64748b;
  font-weight: 400;
  font-size: 0.8rem;
}

.form-input {
  width: 100%;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-body);
  font-size: 0.92rem;
  font-family: inherit;
  box-sizing: border-box;
  transition: border-color 0.2s ease;
}

.form-input:focus {
  outline: none;
  border-color: rgba(123, 92, 255, 0.6);
}

.form-input::placeholder {
  color: #64748b;
}

.form-textarea {
  resize: vertical;
  min-height: 72px;
}

.avatar-upload {
  display: flex;
  align-items: center;
  gap: 14px;
}

.avatar-preview {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.12);
  cursor: pointer;
}

.upload-placeholder {
  font-size: 0.75rem;
  color: #64748b;
}

.file-input {
  font-size: var(--text-sm);
  color: var(--text-muted);
}

.clear-avatar-btn {
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(255, 255, 255, 0.15);
  background: transparent;
  color: #f87171;
  cursor: pointer;
  font-size: 0.8rem;
}

.error-msg {
  margin: 0 0 16px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.3);
  color: #fca5a5;
  font-size: var(--text-sm);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 8px;
}

.btn-secondary,
.btn-primary {
  padding: 10px 22px;
  border-radius: var(--radius-md);
  font-weight: 600;
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.2s ease;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.btn-secondary {
  border: 1px solid rgba(255, 255, 255, 0.15);
  background: transparent;
  color: var(--text-body);
}

.btn-secondary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
}

.btn-primary {
  border: none;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: white;
}

.btn-primary:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(102, 126, 234, 0.5);
}

.btn-primary:disabled,
.btn-secondary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

/* ---------- 3D 模型入口 & 配置面板 ---------- */
.model-char-btn {
  position: absolute;
  top: 10px;
  right: 12px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid rgba(123, 92, 255, 0.45);
  border-radius: var(--radius-lg);
  background: rgba(123, 92, 255, 0.12);
  color: #c4b5fd;
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.5px;
  cursor: pointer;
  opacity: 0;
  transition: all 0.2s;
}
.character-card:hover .model-char-btn {
  opacity: 1;
}
.model-char-btn.on {
  opacity: 1;
  background: rgba(123, 92, 255, 0.3);
  border-color: rgba(167, 139, 250, 0.8);
  color: #ede9fe;
}
.model-char-btn:hover {
  background: rgba(123, 92, 255, 0.4);
  color: #fff;
}

.model-modal {
  max-width: 620px;
}
.model-body {
  display: flex;
  gap: 20px;
  margin-top: 14px;
}
.model-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.model-preview-tag {
  font-size: 0.7rem;
  padding: 3px 10px;
  border-radius: var(--radius-md);
  background: rgba(123, 92, 255, 0.2);
  color: #c4b5fd;
}
.model-preview-tag.fallback {
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-body);
}
.model-form {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.model-form .form-group {
  margin-bottom: 0;
}
.model-value {
  float: right;
  color: #c4b5fd;
  font-variant-numeric: tabular-nums;
}
.model-range {
  width: 100%;
  accent-color: #8b5cf6;
}
.model-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.model-check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
  color: var(--text-body);
}
.model-select {
  width: auto;
  padding: 4px 8px;
}
.model-hint {
  margin: 6px 0 0;
  font-size: 0.78rem;
  color: #c4b5fd;
}
.mmd-upload-btn {
  width: 100%;
  margin-top: 2px;
}
.mmd-manual {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed rgba(148, 163, 184, 0.25);
}
.mmd-manual summary {
  cursor: pointer;
  font-size: 0.8rem;
  color: var(--text-muted, #94a3b8);
  margin-bottom: 8px;
}
.btn-danger {
  padding: 10px 18px;
  border: 1px solid rgba(248, 113, 113, 0.45);
  border-radius: var(--radius-md);
  background: rgba(248, 113, 113, 0.12);
  color: #fca5a5;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}
.btn-danger:hover:not(:disabled) {
  background: rgba(248, 113, 113, 0.28);
  color: #fecaca;
}
.btn-danger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 600px) {
  .model-body {
    flex-direction: column;
  }
  .model-preview {
    align-self: center;
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 600px) {
  .characters-page {
    padding: 20px 16px;
  }
  .characters-header {
    flex-direction: column;
    align-items: stretch;
  }
  .create-btn {
    justify-content: center;
  }
}
</style>
