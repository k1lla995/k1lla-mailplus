<template>
  <div class="box">
    <div class="container">
      <div class="title">{{$t('profile')}}</div>
      <div class="item">
        <div>{{$t('username')}}</div>
        <div>
          <span v-if="setNameShow" class="edit-name-input">
            <el-input v-model="accountName"  ></el-input>
            <span class="edit-name" @click="setName">
             {{$t('save')}}
            </span>
          </span>
          <span v-else class="user-name">
            <span >{{ userStore.user.name }}</span>
            <span class="edit-name" @click="showSetName">
             {{$t('change')}}
            </span>
          </span>
        </div>
      </div>
      <div class="item">
        <div>{{$t('userUid')}}</div>
        <div>
          <span
            class="uid-value"
            :title="$t('copyUid')"
            @click="copyUid"
          >{{ userStore.user.uid || '-' }}</span>
        </div>
      </div>
      <div class="item">
        <div>{{$t('emailAccount')}}</div>
        <div>{{ userStore.user.email }}</div>
      </div>
      <div class="item">
        <div>{{$t('password')}}</div>
        <div>
          <el-button type="primary" @click="pwdShow = true">{{$t('changePwdBtn')}}</el-button>
        </div>
      </div>
    </div>
    <div class="language">
      <div class="title">{{$t('language')}}</div>
      <el-select
          :model-value="langSelect"
          class="language-select"
          placeholder="Select"
          @change="changeLang"
      >
        <el-option label="中文" value="zh" @pointerdown.prevent.stop="changeLang('zh')"/>
        <el-option label="English" value="en" @pointerdown.prevent.stop="changeLang('en')"/>
      </el-select>
    </div>
    <section class="blocked-senders">
      <div class="title">{{ t('blockedSenders') }}</div>
      <p>{{ t('blockedSendersHint') }}</p>
      <el-button v-if="blockedError" @click="loadBlockedSenders">{{ t('retryBlockedSenders') }}</el-button>
      <el-skeleton v-else-if="!blocked" :rows="1" animated />
      <p v-else-if="!blocked.length">{{ t('noBlockedSenders') }}</p>
      <ul v-else>
        <li v-for="address in blocked" :key="address">
          <span dir="ltr">{{ address }}</span>
          <el-button :disabled="!!removing" :loading="removing === address" @click="removeBlockedSender(address)">
            {{ t('unblockSender') }}
          </el-button>
        </li>
      </ul>
    </section>
    <div class="translation-setting">
      <div class="title">{{ $t('translationSettings') }}</div>
      <div class="translation-summary">
        <span>{{ translationForm.hasApiKey ? $t('translationConfigured') : $t('translationNotConfigured') }}</span>
        <el-button type="primary" @click="openTranslationSettings">
          <Icon icon="material-symbols:translate-rounded" width="18" height="18"/>
          <span>{{ $t('configure') }}</span>
        </el-button>
      </div>
    </div>
    <div class="telegram-setting" v-if="telegram">
      <div class="title">Telegram 推送</div>
      <template v-if="telegram.authorized">
        <div class="telegram-status">
          <span>{{ telegram.chatId ? '已绑定私聊' : '尚未绑定私聊' }}</span>
          <el-switch :disabled="!telegram.chatId || telegramLoading" :model-value="Boolean(telegram.pushEnabled)" @change="changeTelegramPush" />
        </div>
        <div class="telegram-hint">
          1. 点击「绑定 Telegram」生成绑定链接（10 分钟内有效）<br>
          2. 点击「打开机器人绑定」，浏览器会跳转到站长配置的机器人<br>
          3. 在 Telegram 点 Start / 开始 后，回到这里打开推送开关
        </div>
        <div v-if="!telegram.botUsername" class="telegram-disabled">
          站长尚未配置机器人链接，暂时只能手动复制绑定命令。
        </div>
        <div v-if="bindingCode" class="telegram-bind-code">
          <code>/start bind_{{ bindingCode }}</code>
          <el-button size="small" @click="copyBindingCommand">复制命令</el-button>
        </div>
        <div class="telegram-actions">
          <el-button type="primary" :loading="telegramLoading" @click="createBinding">
            {{ telegram.chatId ? '重新绑定' : '绑定 Telegram' }}
          </el-button>
          <el-button
            v-if="bindingBotLink"
            type="success"
            :disabled="telegramLoading"
            @click="openBotBinding"
          >
            打开机器人绑定
          </el-button>
          <el-button v-if="telegram.chatId" :disabled="telegramLoading" @click="removeTelegramBinding">解除绑定</el-button>
        </div>
      </template>
      <div v-else class="telegram-disabled">站长尚未为该账号授权 Telegram 推送。</div>
    </div>
    <div class="del-email" v-perm="'my:delete'">
      <div class="title">{{$t('deleteUser')}}</div>
      <div style="color: var(--regular-text-color);">
        {{$t('delAccountMsg')}}
      </div>
      <div>
        <el-button type="primary" @click="deleteConfirm">{{$t('deleteUserBtn')}}</el-button>
      </div>
    </div>
    <el-dialog v-model="pwdShow" @closed="clearPasswords" :title="$t('changePassword')" width="340">
      <div class="update-pwd">
        <el-input type="password" :placeholder="$t('currentPassword')" v-model="form.currentPassword" autocomplete="current-password"/>
        <el-input type="password" :placeholder="$t('newPassword')" v-model="form.password" autocomplete="new-password"/>
        <el-input type="password" :placeholder="$t('confirmPassword')" v-model="form.newPwd" autocomplete="new-password"/>
        <el-button type="primary" :loading="setPwdLoading" @click="submitPwd">{{$t('save')}}</el-button>
      </div>
    </el-dialog>
    <el-dialog v-model="translationSettingsShow" @closed="translationForm.apiKey = ''" :title="$t('translationSettings')" width="min(520px, calc(100% - 32px))">
      <el-form label-position="top" class="translation-form">
        <el-form-item :label="$t('translationProvider')">
          <el-select v-model="translationForm.provider" @change="applyProviderDefaults">
            <el-option v-for="provider in translationProviders" :key="provider.value" :label="provider.label" :value="provider.value"/>
          </el-select>
        </el-form-item>
        <el-form-item :label="$t('translationBaseUrl')">
          <el-input v-model.trim="translationForm.baseUrl" placeholder="https://api.example.com/v1"/>
        </el-form-item>
        <el-form-item :label="$t('translationApiKey')">
          <el-input v-model="translationForm.apiKey" type="password" show-password autocomplete="new-password" :placeholder="canReuseTranslationKey ? $t('translationKeySaved') : ''"/>
          <div class="translation-key-hint">{{ $t(translationForm.hasApiKey && !canReuseTranslationKey ? 'translationKeyChanged' : 'translationKeyHint') }}</div>
        </el-form-item>
        <el-form-item :label="$t('translationModel')">
          <div class="translation-model-control">
            <el-select v-model="translationForm.model" filterable allow-create default-first-option>
              <el-option v-for="model in translationModelOptions" :key="model" :label="model" :value="model"/>
            </el-select>
            <el-button :loading="modelsLoading" :title="$t('translationLoadModels')" @click="loadTranslationModels">
              <Icon icon="ion:reload" width="16" height="16"/>
            </el-button>
          </div>
        </el-form-item>
        <el-form-item :label="$t('defaultTargetLanguage')">
          <el-select v-model="translationForm.defaultTargetLanguage" filterable allow-create default-first-option>
            <el-option v-for="language in translationLanguages" :key="language" :label="language" :value="language"/>
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="translationSettingsShow = false">{{ $t('cancel') }}</el-button>
        <el-button type="primary" :loading="translationLoading" @click="saveTranslationSettings">{{ $t('save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
<script setup>
import {clearLocalSession} from '@/utils/session.js'
import {computed, reactive, ref, watch, defineOptions} from 'vue'
import {createTelegramBinding, getBlockedSenders, resetPassword, setTelegramPush, telegramConfig, unblockSender, unbindTelegram, userDelete} from "@/request/my.js";
import {useUserStore} from "@/store/user.js";
import {accountSetName} from "@/request/account.js";
import {useAccountStore} from "@/store/account.js";
import {useI18n} from "vue-i18n";
import {useSettingStore} from "@/store/setting.js";
import {Icon} from '@iconify/vue'
import {translationConfig, translationModels as fetchTranslationModels, translationSaveConfig} from '@/request/translation.js'
import {translationLanguages} from '@/utils/translation-session.js'

const { t } = useI18n()
const accountStore = useAccountStore()
const settingStore = useSettingStore()
const userStore = useUserStore();
const setPwdLoading = ref(false)
const setNameShow = ref(false)
const accountName = ref(null)
const langSelect = ref(settingStore.lang)
const telegram = ref(null)
const bindingCode = ref('')
const bindingBotLink = ref('')
const telegramLoading = ref(false)
const translationSettingsShow = ref(false)
const translationLoading = ref(false)
const modelsLoading = ref(false)
const translationModelOptions = ref([])
const translationProviders = [
  { value: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '' },
  { value: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: '' },
  { value: 'mimo', label: 'Xiaomi MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: '' },
  { value: 'qwen', label: 'Tongyi Qianwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: '' },
  { value: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
  { value: 'custom', label: 'OpenAI-compatible API', baseUrl: '', model: '' }
]
const translationForm = reactive({
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  model: '',
  apiKey: '',
  defaultTargetLanguage: 'Chinese',
  hasApiKey: false
})

const savedTranslationConfig = ref(null)
const canReuseTranslationKey = computed(() => {
  const saved = savedTranslationConfig.value
  if (!saved?.hasApiKey || translationForm.provider !== saved.provider) return false
  const baseUrl = translationForm.baseUrl || translationProviders.find(item => item.value === translationForm.provider)?.baseUrl
  try {
    return new URL(baseUrl).href.replace(/\/+$/, '') === saved.baseUrl
  } catch {
    return false
  }
})

watch(() => [translationForm.provider, translationForm.baseUrl], () => {
  translationForm.apiKey = ''
  translationModelOptions.value = []
}, { flush: 'sync' })

defineOptions({
  name: 'setting'
})

function showSetName() {
  accountName.value = userStore.user.name
  setNameShow.value = true
}

function setName() {

  if (!accountName.value) {
    ElMessage({
      message: t('emptyUserNameMsg'),
      type: 'error',
      plain: true,
    })
    return;
  }

  setNameShow.value = false
  let name = accountName.value

  if (name === userStore.user.name) {
    return
  }

  userStore.user.name = accountName.value

  accountSetName(userStore.user.account.accountId,name).then(() => {
    ElMessage({
      message: t('saveSuccessMsg'),
      type: 'success',
      plain: true,
    })

    accountStore.changeUserAccountName = name

  }).catch(() => {
    userStore.user.name = name
  })
}

function changeLang(lang) {
  localStorage.setItem('setting', JSON.stringify({ lang }))
  window.location.reload()
}

async function loadTranslationConfig() {
  try {
    const config = await translationConfig()
    savedTranslationConfig.value = config
    Object.assign(translationForm, config, { apiKey: '' })
  } catch (error) {
    console.error(error)
  }
}

async function openTranslationSettings() {
  await loadTranslationConfig()
  translationSettingsShow.value = true
}

function applyProviderDefaults(provider) {
  const current = translationProviders.find(item => item.value === provider)
  if (!current) return
  translationForm.baseUrl = current.baseUrl
  translationForm.model = current.model
  translationModelOptions.value = []
}

async function loadTranslationModels() {
  if (modelsLoading.value) return
  modelsLoading.value = true
  try {
    const data = await fetchTranslationModels({ provider: translationForm.provider, baseUrl: translationForm.baseUrl, model: translationForm.model, apiKey: translationForm.apiKey })
    translationModelOptions.value = Array.isArray(data?.models) ? data.models : []
    if (!translationModelOptions.value.length) ElMessage({ message: t('translationNoModels'), type: 'warning', plain: true })
  } catch (error) {
    ElMessage({ message: error?.message || t('translationModelsFailed'), type: 'error', plain: true })
  } finally {
    modelsLoading.value = false
  }
}

async function saveTranslationSettings() {
  if (translationLoading.value) return
  if (translationForm.hasApiKey && !canReuseTranslationKey.value && !translationForm.apiKey.trim()) {
    ElMessage({ message: t('translationKeyChanged'), type: 'warning', plain: true })
    return
  }
  translationLoading.value = true
  try {
    const config = await translationSaveConfig({
      provider: translationForm.provider,
      baseUrl: translationForm.baseUrl,
      model: translationForm.model,
      apiKey: translationForm.apiKey,
      defaultTargetLanguage: translationForm.defaultTargetLanguage
    })
    savedTranslationConfig.value = config
    Object.assign(translationForm, config, { apiKey: '' })
    translationSettingsShow.value = false
    ElMessage({ message: t('saveSuccessMsg'), type: 'success', plain: true })
  } catch (error) {
    ElMessage({ message: error?.message || t('saveFailMsg'), type: 'error', plain: true })
  } finally {
    translationLoading.value = false
  }
}

function loadTelegram() {
  telegramConfig().then(data => {
    telegram.value = data
  })
}

function createBinding() {
  telegramLoading.value = true
  createTelegramBinding().then((data) => {
    bindingCode.value = data.code
    bindingBotLink.value = data.botLink || ''
    if (telegram.value) {
      telegram.value.botUsername = data.botUsername || telegram.value.botUsername
      telegram.value.botLink = data.botUsername ? ('https://t.me/' + data.botUsername) : telegram.value.botLink
    }
    if (data.botLink) {
      ElMessage({ message: '绑定链接已生成，请点击「打开机器人绑定」', type: 'success', plain: true })
    } else {
      ElMessage({ message: '已生成绑定命令（站长尚未配置机器人链接）', type: 'warning', plain: true })
    }
  }).finally(() => {
    telegramLoading.value = false
  })
}

function openBotBinding() {
  if (!bindingBotLink.value) {
    ElMessage({ message: '暂无可用绑定链接，请先生成绑定或联系站长配置机器人', type: 'warning', plain: true })
    return
  }
  window.open(bindingBotLink.value, '_blank', 'noopener,noreferrer')
}

function copyBindingCommand() {
  navigator.clipboard.writeText('/start bind_' + bindingCode.value)
  ElMessage({ message: '绑定命令已复制，请在 10 分钟内发给机器人', type: 'success', plain: true })
}

function changeTelegramPush(enabled) {
  telegramLoading.value = true
  setTelegramPush(enabled).then(data => {
    telegram.value = data
  }).finally(() => {
    telegramLoading.value = false
  })
}

function removeTelegramBinding() {
  telegramLoading.value = true
  unbindTelegram().then(data => {
    telegram.value = data
    bindingCode.value = ''
    bindingBotLink.value = ''
  }).finally(() => {
    telegramLoading.value = false
  })
}

const blocked = ref(null)
const blockedError = ref(false)
const removing = ref('')

async function loadBlockedSenders() {
  blockedError.value = false
  try {
    blocked.value = await getBlockedSenders()
  } catch {
    blockedError.value = true
  }
}

async function removeBlockedSender(address) {
  if (removing.value) return
  removing.value = address
  try {
    await unblockSender(address)
    blocked.value = blocked.value.filter(item => item !== address)
    ElMessage.success(t('senderUnblocked'))
  } catch {
    // Keep the entry visible on failure. The request interceptor shows the error.
  } finally {
    removing.value = ''
  }
}

loadBlockedSenders()
loadTelegram()
loadTranslationConfig()

const pwdShow = ref(false)
const form = reactive({
  currentPassword: '',
  password: '',
  newPwd: '',
})


async function copyUid() {
  const uid = userStore.user?.uid
  if (!uid) {
    return
  }
  try {
    await navigator.clipboard.writeText(String(uid))
    ElMessage({
      message: t('copySuccessMsg'),
      type: 'success',
      plain: true,
    })
  } catch (err) {
    console.error(`${t('copyFailMsg')}:`, err)
    ElMessage({
      message: t('copyFailMsg'),
      type: 'error',
      plain: true,
    })
  }
}

const deleteConfirm = () => {
  ElMessageBox.confirm(t('delAccountConfirm'), {
    confirmButtonText: t('confirm'),
    cancelButtonText: t('cancel'),
    type: 'warning'
  }).then(() => {
    userDelete().then(() => {
      clearLocalSession();
      ElMessage({
        message: t('delSuccessMsg'),
        type: 'success',
        plain: true,
      })
    })
  })
}


function clearPasswords() {
  form.currentPassword = ''
  form.password = ''
  form.newPwd = ''
}

function submitPwd() {
  if (setPwdLoading.value) return
  if (!form.currentPassword || !form.password) {
    ElMessage({
      message: t('emptyPwdMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  if (form.password.length < 6) {
    ElMessage({
      message: t('pwdLengthMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  if (form.password !== form.newPwd) {
    ElMessage({
      message: t('confirmPwdFailMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  setPwdLoading.value = true
  resetPassword(form.password, form.currentPassword).then(() => {
    clearPasswords()
    pwdShow.value = false
    clearLocalSession()
    ElMessage({ message: t('passwordChanged'), type: 'success', plain: true })
  }).catch(() => {
    form.currentPassword = ''
  }).finally(() => {
    setPwdLoading.value = false
  })
}

</script>
<style scoped lang="scss">
.box {
  padding: 40px 40px;

  @media (max-width: 767px) {
    padding: 30px 30px;
  }

  .update-pwd {
    display: flex;
    flex-direction: column;
    gap: 15px;
  }

  .title {
    font-size: 18px;
    font-weight: bold;
  }

  .container {
    font-size: 14px;
    display: grid;
    gap: 20px;
    margin-bottom: 40px;

    .item {
      display: grid;
      grid-template-columns: 70px 1fr;
      gap: 140px;
      position: relative;

      .uid-value {
        cursor: pointer;
        color: var(--el-color-primary);
        user-select: none;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.5px;

        &:hover {
          text-decoration: underline;
        }
      }

      .user-name {
        display: grid;
        grid-template-columns: auto 1fr;
        span:first-child {
          overflow: hidden;
          white-space: nowrap;
          text-overflow: ellipsis;
        }
      }

      .edit-name-input {
        position: absolute;
        bottom: -6px;
        .el-input {
          width: min(200px,calc(100vw - 222px));
        }
      }

      .edit-name {
        color: #4dabff;
        padding-left: 10px;
        cursor: pointer;
      }

      @media (max-width: 767px) {
        gap: 70px;
      }

      div:first-child {
        font-weight: bold;
      }

      div:last-child {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
    }
  }

  .language {
    display: flex;
    flex-direction: column;
    gap: 20px;
    margin-bottom: 40px;

    .language-select {
      width: 100px;
    }
  }

  .blocked-senders {
    display: grid;
    justify-items: start;
    gap: 12px;
    margin-bottom: 40px;
    font-size: 14px;
    p { color: var(--regular-text-color); }
    ul {
      width: 100%;
      max-height: 300px;
      overflow-y: auto;
    }
    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 0;
      border-bottom: 1px solid var(--light-border-color);
      span { overflow-wrap: anywhere; }
      .el-button { flex-shrink: 0; }
    }
  }

  .translation-setting {
    display: flex;
    flex-direction: column;
    gap: 16px;
    margin-bottom: 40px;

    .translation-summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      color: var(--regular-text-color);

      .el-button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
    }
  }

  .telegram-setting {
    font-size: 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-bottom: 40px;
  }

  .telegram-hint {
      color: var(--regular-text-color);
      line-height: 1.6;
      font-size: 13px;
    }

  .telegram-status, .telegram-actions, .telegram-bind-code {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .telegram-bind-code {
    padding: 10px 12px;
    border-left: 3px solid var(--el-color-primary);
    background: var(--el-fill-color-light);
  }

  .telegram-bind-code code {
    overflow-wrap: anywhere;
  }

  .telegram-disabled {
    color: var(--regular-text-color);
  }

  .del-email {
    font-size: 14px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
}

.translation-form {
  :deep(.el-select) {
    width: 100%;
  }
}

.translation-key-hint {
  margin-top: 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.translation-model-control {
  display: flex;
  align-items: center;
  gap: 8px;

  .el-select { flex: 1; }
}
</style>
