<template>
  <div class="send" v-show="show">
    <div class="write-box">
      <div class="title">
        <div class="title-left">
          <span class="title-text">
            <Icon icon="hugeicons:quill-write-01" width="28" height="28"/>
          </span>
          <span class="sender">{{ $t('sender') }}:</span>
          <span class="sender-name">{{ form.name }}</span>
          <span class="send-email"><{{ form.sendEmail }}></span>
        </div>
        <div @click="close" style="cursor: pointer;">
          <Icon icon="material-symbols-light:close-rounded" width="22" height="22"/>
        </div>
      </div>
      <div class="container">
        <el-input-tag @add-tag="addTagChange" @focus="loadRecentRecipients" tag-type="primary" @input="inputChange" size="default" v-model="form.receiveEmail" >
          <template #prefix>
            <div class="item-title" >{{ $t('recipient') }}</div>
            <el-select
                ref="mySelect"
                class="write-select"
                popper-class="write-select"
                :show-arrow="false"
                :no-match-text="' '"
                :no-data-text="' '"
                @visible-change="selectStatusChange"
                @change="selectChange"
            >
              <el-option
                  v-for="item in selectRecipientList"
                  :key="item.email"
                  :label="item.email"
                  :value="item.email"
              >
                <div class="recipient-suggestion">
                  <span>{{ item.email }}</span>
                  <time>{{ formatDetailDate(item.lastSentTime) }}</time>
                </div>
              </el-option>
            </el-select>
          </template>
          <template #suffix>
            <div style="display: flex;margin-right: 3px;">
              <Icon icon="fa7-solid:user-plus" width="20" height="20" class="add-contact" @pointerdown.stop="suppressRecentSuggestions" @click.stop="openContacts" />
            </div>
          </template>
        </el-input-tag>
        <el-input v-model="form.subject" :placeholder="t('subject')" />
        <tinyEditor :def-value="defValue" ref="editor" @change="change" @focus="focusChange" />
        <div class="button-item">
          <div class="att-add" @click="chooseFile">
            <Icon icon="iconamoon:attachment-fill" width="24" height="24"/>
          </div>
          <div class="att-clear" @click="clearContent">
            <Icon icon="icon-park-outline:clear-format" width="24" height="24 "/>
          </div>
          <el-tooltip :content="t('translateEmail')">
            <div class="att-translate" @click="openTranslation">
              <Icon icon="material-symbols:translate-rounded" width="23" height="23"/>
            </div>
          </el-tooltip>
          <div class="att-list">
            <div class="att-item" v-for="(item,index) in form.attachments" :key="index">
              <Icon v-bind="getIconByName(item.filename)"/>
              <span class="att-filename">{{ item.filename }}</span>
              <span class="att-size">{{ formatBytes(item.size) }}</span>
              <Icon style="cursor: pointer;" icon="material-symbols-light:close-rounded" @click="delAtt(index)"
                    width="22" height="22"/>
            </div>
          </div>
          <div>
            <el-button type="primary" @click="sendEmail" v-if="form.sendType === 'reply'">{{ $t('reply') }}</el-button>
            <el-button type="primary" @click="sendEmail" v-else-if="form.sendType === 'forward'">{{ $t('forward') }}</el-button>
            <el-button type="primary" @click="sendEmail" v-else>{{ $t('send') }}</el-button>
          </div>
        </div>
      </div>
    </div>
    <el-dialog top="10vh" v-model="showContacts" @closed="clearSelectContact" :title="t('contacts')">
      <el-table ref="contactsTabRef" v-loading="contactsLoading" row-key="email" :data="contacts" style="height: 445px">
        <el-table-column type="selection" width="32" />
        <el-table-column property="email" :label="t('emailAccount')" >
          <template #default="props">
            <div class="email-row">{{ props.row.email }}</div>
          </template>
        </el-table-column>
        <el-table-column property="nickname" :label="t('contactNickname')" >
          <template #default="props">
            <div class="email-row">{{ props.row.nickname || '-' }}</div>
          </template>
        </el-table-column>
      </el-table>
      <div class="contacts-bottom">
        <el-button type="primary" @click="chooseContact">{{t('selectContacts')}}</el-button>
      </div>
    </el-dialog>
    <el-dialog v-model="translationShow" :title="t('translateEmail')" width="min(720px, calc(100% - 32px))">
      <div class="translation-controls">
        <el-select v-model="translationTargetLanguage" filterable allow-create default-first-option :placeholder="t('targetLanguage')">
          <el-option v-for="language in translationLanguages" :key="language" :label="language" :value="language"/>
        </el-select>
        <el-button type="primary" :loading="translationLoading" @click="translateCompose">
          <Icon icon="material-symbols:translate-rounded" width="17" height="17"/>
          <span>{{ t('translate') }}</span>
        </el-button>
      </div>
      <template v-if="translationResult">
        <el-radio-group v-model="translationMode" class="translation-mode">
          <el-radio value="append">{{ t('translationAppend') }}</el-radio>
          <el-radio value="replace">{{ t('translationReplace') }}</el-radio>
        </el-radio-group>
        <div class="translation-preview">
          <div class="translation-label">{{ t('translatedSubject') }}</div>
          <div class="translation-subject">{{ translationResult.subject || '-' }}</div>
          <div class="translation-label">{{ t('translatedContent') }}</div>
          <div v-if="translationResult.html" class="translation-html" v-html="translationPreviewHtml"></div>
          <pre v-else>{{ translationResult.text }}</pre>
        </div>
      </template>
      <el-empty v-else-if="!translationLoading" :description="t('translationNoResult')" :image-size="96"/>
      <template #footer>
        <el-button @click="translationShow = false">{{ t('cancel') }}</el-button>
        <el-button type="primary" :disabled="translationLoading || !translationResult" @click="applyTranslation">{{ t('applyTranslation') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
<script setup>
import tinyEditor from '@/components/tiny-editor/index.vue'
import {computed, h, nextTick, onMounted, onUnmounted, reactive, ref, toRaw} from "vue";
import {Icon} from "@iconify/vue";
import {useUserStore} from "@/store/user.js";
import {emailSend} from "@/request/email.js";
import {isEmail} from "@/utils/verify-utils.js";
import {useAccountStore} from "@/store/account.js";
import {useEmailStore} from "@/store/email.js";
import {fileToBase64, formatBytes} from "@/utils/file-utils.js";
import {getIconByName} from "@/utils/icon-utils.js";
import sendPercent from "@/components/send-percent/index.vue"
import {resolveInlineImages} from "@/request/attachment.js";
import {formatDetailDate} from "@/utils/day.js";
import {userDraftStore} from "@/store/draft.js";
import db from "@/db/db.js";
import dayjs from "dayjs";
import {useI18n} from "vue-i18n";
import {ElMessageBox} from "element-plus";
import {contactList, recentRecipientList} from "@/request/contact.js";
import {translationConfig, translationTranslate} from '@/request/translation.js'
import {translationLanguages, useTranslationSession} from '@/utils/translation-session.js'
import {appendTranslation, originalContent, sameDraft} from '@/utils/translation-draft.js'
import {sanitizeEmailHtml} from '@/utils/sanitize-html.js'

defineExpose({
  open,
  openUnsubscribe,
  openReply,
  openForward,
  openDraft
})

const {t} = useI18n()
const draftStore = userDraftStore()
const emailStore = useEmailStore();
const accountStore = useAccountStore()
const editor = ref({})
const userStore = useUserStore();
const show = ref(false);
const percent = ref(0)
let percentMessage = null
let sending = false
const defValue = ref('')
const contactsTabRef = ref({})
const showContacts = ref(false)
const contacts = ref([])
const contactsLoading = ref(false)
const mySelect = ref()
let selectStatus = false
let skipRecentSuggestions = false
const backReply = reactive({
  receiveEmail: [],
  subject: '',
  content: '',
  sendType: ''
})
const form = reactive({
  sendEmail: '',
  receiveEmail: [],
  accountId: -1,
  name: '',
  subject: '',
  content: '',
  sendType: '',
  text: '',
  emailId: 0,
  attachments: [],
  draftId: null,
})

const selectRecipientList = ref([])
const recentRecipients = ref([])
const {
  visible: translationShow, loading: translationLoading, result: translationResult,
  targetLanguage: translationTargetLanguage, open: startTranslation, translate: translateCompose
} = useTranslationSession(
  translationConfig, translationTranslate,
  (error, key) => ElMessage({ message: error?.message || t(key), type: 'error', plain: true })
)
let translationDraft
const translationMode = ref('append')
const translationPreviewHtml = computed(() => sanitizeEmailHtml(translationResult.value?.html || ''))

async function openContacts() {
  showContacts.value = true
  contactsLoading.value = true
  try {
    contacts.value = await contactList({})
  } finally {
    contactsLoading.value = false
  }
  nextTick(() => {
    form.receiveEmail.forEach(item => {
      const contact = contacts.value.find(entry => entry.email === item)
      if (contact) contactsTabRef.value.toggleRowSelection(contact)
    })
  })
}

function chooseContact() {
  const contactList = contactsTabRef.value.getSelectionRows().map(item => item.email);
  contactList.forEach(item => {
    if (!form.receiveEmail.includes(item)) {
      form.receiveEmail.push(item);
    }
  })

  showContacts.value = false
}

function clearSelectContact() {
  contactsTabRef.value.clearSelection();
}

function selectChange(value) {
  if (!form.receiveEmail.includes(value)) form.receiveEmail.push(value)
  updateRecipientSuggestions()
}

function selectStatusChange(status) {
  selectStatus = status
}

const openSelect = () => {
  mySelect.value.toggleMenu()
}

function inputChange(value) {
  updateRecipientSuggestions(value)

  if (!selectStatus && selectRecipientList.value.length > 0) {
    openSelect()
  }

  if (selectStatus && selectRecipientList.value.length === 0) {
    openSelect()
  }

}

async function loadRecentRecipients() {
  if (skipRecentSuggestions) {
    skipRecentSuggestions = false
    return
  }

  try {
    recentRecipients.value = await recentRecipientList({})
    updateRecipientSuggestions('')
    if (selectRecipientList.value.length) nextTick(openSelect)
  } catch {
    recentRecipients.value = []
    selectRecipientList.value = []
  }
}

function suppressRecentSuggestions() {
  skipRecentSuggestions = true
  selectRecipientList.value = []
  setTimeout(() => {
    skipRecentSuggestions = false
  })
}

function updateRecipientSuggestions(value = '') {
  const query = value.trim().toLocaleLowerCase()
  selectRecipientList.value = recentRecipients.value.filter(item =>
    !form.receiveEmail.includes(item.email) && (!query || item.email.toLocaleLowerCase().includes(query))
  )
}

function addTagChange(val) {

  const emails = Array.from(new Set(
      val.split(/[,，]/).map(item => item.trim()).filter(item => item)
  ));

  form.receiveEmail.splice(form.receiveEmail.length - 1, 1)

  let has = false
  emails.forEach(email => {
    if (isEmail(email) && !form.receiveEmail.includes(email)) {
      form.receiveEmail.push(email)
      has = true
    }
  })
  if (selectStatus && has) openSelect()
}

function clearContent() {
  ElMessageBox.confirm(t('clearContentConfirm'), {
    confirmButtonText: t('confirm'),
    cancelButtonText: t('cancel'),
    type: 'warning'
  }).then(() => {
    resetForm()
  })

}

function delAtt(index) {
  form.attachments.splice(index, 1);
}

function chooseFile() {
  const doc = document.createElement("input")
  doc.setAttribute("type", "file")
  doc.multiple = true;
  doc.click()
  doc.onchange = async (e) => {

    const fileList = e.target.files;

    for (const file of fileList) {

      const size = file.size
      const filename = file.name
      const contentType = file.type

      const content = await fileToBase64(file)
      form.attachments.push({content, filename, size, contentType})

    }

  }
}

async function sendEmail() {

  if (form.receiveEmail.length === 0) {
    ElMessage({
      message: t('emptyRecipientMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  if (!form.subject) {
    ElMessage({
      message: t('emptySubjectMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  // Read both MIME parts from the same editor state that the user reviewed.
  const message = editor.value.readMessage()
  if (!message) {
    ElMessage.warning(t('editorUnavailable'))
    return
  }
  change(message.content, message.text)

  if (!form.content) {
    ElMessage({
      message: t('emptyContentMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  if (form.manyType === 'divide' && form.attachments.length > 0) {
    ElMessage({
      message: t('noSeparateSendMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  if (sending) {
    ElMessage({
      message: t('sendingErrorMsg'),
      type: 'error',
      plain: true,
    })
    return
  }

  percentMessage = ElMessage({
    message: () => h(sendPercent, {value: percent.value, desc: t('sending')}),
    plain: true,
    duration: 0,
    customClass: 'message-bottom'
  })

  sending = true

  show.value = false

  emailSend(form, (e) => {
    percent.value = Math.round((e.loaded * 98) / e.total)
  }).then(emailList => {
    const email = emailList[0]
    emailList.forEach(item => {
      emailStore.sendScroll?.addItem(item)
    })

    ElNotification({
      title: t('sendSuccessMsg'),
      type: "success",
      message: h('span', {style: 'color: teal'}, email.subject),
      position: 'bottom-right'
    })

    userStore.refreshUserInfo();

    if (form.draftId) {
      form.subject = ''
      form.content = ''
      form.receiveEmail = []
      draftStore.setDraft = {...toRaw(form)}
    }

    show.value = false
    resetForm();
  }).catch((e) => {
    ElNotification({
      title: t('sendFailMsg'),
      type: e.code === 403 ? 'warning' : 'error',
      message: h('span', {style: 'color: teal'}, e.message),
      position: 'bottom-right'
    })
    show.value = true
  }).finally(() => {
    percentMessage.close()
    percent.value = 0
    sending = false
  })
}

function resetForm() {
  translationShow.value = false
  defValue.value = ''
  form.text = ''
  form.receiveEmail = []
  form.subject = ''
  form.content = ''
  form.manyType = null
  form.attachments = []
  form.sendType = ''
  form.emailId = 0
  form.draftId = null
  backReply.content = ''
  backReply.subject = ''
  backReply.receiveEmail = []
  backReply.sendType = ''
  editor.value.clearEditor()
}

function change(content, text) {
  form.content = content;
  form.text = text
}

function focusChange() {
  if (selectStatus) openSelect()
}

async function openForward(email) {
  const content = await resolveInlineImages(email.content, email.emailId)
  if (show.value || sending) return
  resetForm();

  email.subject = email.subject || ''

  form.subject = email.subject
  form.sendType = 'forward'

  defValue.value = ''

  nextTick(() => {
    defValue.value = `
      ${sanitizeEmailHtml(content) || `<pre style="font-family: inherit;word-break: break-word;white-space: pre-wrap;margin: 0">${escapeText(email.text)}</pre>`}
    `
    open()

    nextTick(() => {
      backReply.content = editor.value.getContent()
      backReply.subject = form.subject
      backReply.receiveEmail = form.receiveEmail
      backReply.sendType = form.sendType
    })

  });
}

async function openReply(email) {
  const content = await resolveInlineImages(email.content, email.emailId)
  if (show.value || sending) return
  resetForm();

  email.subject = email.subject || ''

  form.receiveEmail.push(email.sendEmail)
  form.subject = (
      email.subject.startsWith('Re:') ||
      email.subject.startsWith('Re：') ||
      email.subject.startsWith('回复：') ||
      email.subject.startsWith('回复:')) ? email.subject : 'Re: ' + email.subject
  form.sendType = 'reply'
  form.emailId = email.emailId

  defValue.value = ''

  nextTick(() => {
    defValue.value = `
    <div></div>
    <div>
    <br>
        ${formatDetailDate(email.createTime)} ${escapeText(email.name)} &lt;${escapeText(email.sendEmail)}&gt; ${t('wrote')}:
    </div>
    <blockquote class="mceNonEditable" style="margin: 0 0 0 0.8ex;border-left: 1px solid rgb(204,204,204);padding-left: 1ex;">
      <article>
          ${sanitizeEmailHtml(content) || `<pre style="font-family: inherit;word-break: break-word;white-space: pre-wrap;margin: 0">${escapeText(email.text)}</pre>`}
      </article>
    </blockquote>`
    open()

    nextTick(() => {
      backReply.content = editor.value.getContent()
      backReply.subject = form.subject
      backReply.receiveEmail = form.receiveEmail
      backReply.sendType = form.sendType
    })
  })

}

function escapeText(value) {
  const span = document.createElement('span')
  span.textContent = value || ''
  return span.innerHTML
}

function open() {
  if (sending) {
    ElMessage.warning(t('sendingErrorMsg'))
    return
  }
  if (!accountStore.currentAccount.email) {
    form.sendEmail = userStore.user.email;
    form.accountId = userStore.user.account.accountId;
    form.name = userStore.user.name;
  } else {
    form.sendEmail = accountStore.currentAccount.email;
    form.accountId = accountStore.currentAccount.accountId;
    form.name = accountStore.currentAccount.name;
  }
  show.value = true;
  editor.value.focus()
}

function openUnsubscribe(mail, { address, subject, body }) {
  if (sending || show.value) {
    ElMessage.warning(t('sendingErrorMsg'))
    return
  }
  resetForm()
  // In the unified inbox the selected account may differ from the original recipient.
  form.accountId = mail.accountId
  form.sendEmail = mail.toEmail
  form.name = mail.toEmail.split('@')[0]
  form.receiveEmail = [address]
  form.subject = subject
  form.text = body
  form.content = '<div>' + escapeText(body).replace(/\r\n?|\n/g, '<br>') + '</div>'
  defValue.value = form.content
  show.value = true
  editor.value.focus()
  ElMessage.info(t('unsubscribeDraftHint'))
}

function openDraft(draft) {
  if (show.value || sending) return
  translationShow.value = false
  Object.assign(form, {...draft})
  defValue.value = ''
  nextTick(() => defValue.value = form.content)
  show.value = true;
  editor.value.focus()
}

const handleKeyDown = (event) => {
  if (event.key === 'Escape' && !translationShow.value) {
    close()
  }
};

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown);
});

function close() {
  if (!show.value) return

  if (selectStatus) openSelect();

  if (!form.content) {
    form.content = editor.value.getContent();
  }

  if (form.draftId) {
    draftStore.setDraft = {...toRaw(form)}
    show.value = false
    resetForm()
    return;
  }

  if (!(form.content || form.subject || form.receiveEmail.length > 0)) {
    show.value = false
    resetForm()
    return;
  }

  if (backReply.sendType === 'reply' || backReply.sendType === 'forward') {
    let subjectFlag = form.subject === backReply.subject
    let contentFlag = editor.value.getContent() === backReply.content
    let receiveFlag = form.receiveEmail.length === 1 && form.receiveEmail[0] === backReply.receiveEmail[0]
    if (backReply.sendType === 'forward' && form.receiveEmail.length === 0) {
      receiveFlag = true;
    }
    if (subjectFlag && contentFlag && receiveFlag) {
      resetForm();
      close()
      return;
    }
  }

  ElMessageBox.confirm(t('saveDraftConfirm'), {
    confirmButtonText: t('confirm'),
    cancelButtonText: t('cancel'),
    type: 'warning',
    distinguishCancelAndClose: true
  }).then(async () => {
    const formData = {...toRaw(form)};
    delete formData.draftId
    delete formData.attachments
    formData.createTime = dayjs().utc().format('YYYY-MM-DD HH:mm:ss');
    const draftId = await db.value.draft.add({...formData})
    db.value.att.add({draftId, attachments: toRaw(form.attachments)})
    draftStore.refreshList++
    show.value = false
    await nextTick(() => {
      resetForm()
    })
  }).catch((action) => {
    if (action === 'cancel') {
      show.value = false
      resetForm()
    }
  })

}

function currentDraft() {
  return {
    subject: form.subject, draftId: form.draftId, emailId: form.emailId,
    content: editor.value.getContent?.() ?? form.content
  }
}

function openTranslation() {
  const draft = currentDraft()
  const content = originalContent(draft.content)
  if (!content.trim()) {
    ElMessage({ message: t('emptyContentMsg'), type: 'error', plain: true })
    return
  }
  translationDraft = draft
  translationMode.value = 'append'
  return startTranslation({ subject: draft.subject, content })
}

async function applyTranslation() {
  const translation = translationResult.value
  const draft = translationDraft
  if (!translation || translationLoading.value) return
  const replace = translationMode.value === 'replace'
  if (replace) {
    try {
      await ElMessageBox.confirm(t('translationReplaceConfirm'), {
        confirmButtonText: t('confirm'),
        cancelButtonText: t('cancel'),
        type: 'warning'
      })
    } catch {
      return
    }
  }

  if (!translationShow.value || translation !== translationResult.value || draft !== translationDraft) return
  if (!sameDraft(draft, currentDraft())) {
    translationShow.value = false
    ElMessage({ message: t('translationDraftChanged'), type: 'warning', plain: true })
    return
  }
  const translatedHtml = translation.html || textToHtml(translation.text)
  const nextContent = replace ? translatedHtml
    : appendTranslation(draft.content, escapeHtml(t('translatedContent')), translatedHtml)
  if (replace && translation.subject) form.subject = translation.subject
  editor.value.setContent(nextContent)
  translationShow.value = false
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
}

function textToHtml(value) {
  return `<div style="white-space: pre-wrap;word-break: break-word">${escapeHtml(value)}</div>`
}

</script>
<style>
.write-select .el-select-dropdown__list {
  padding: 4px 4px !important;
}
.write-select .el-select-dropdown__item {
  padding: 0 10px 0 10px;
}

.write-select .recipient-suggestion {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
}

.write-select .recipient-suggestion span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.write-select .recipient-suggestion time {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.write-select .el-select-dropdown {
  min-width: 0 !important;
}
</style>
<style scoped lang="scss">
.send {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;

  .write-box {
    background: var(--el-bg-color);
    width: min(1367px, calc(100% - 80px));
    box-shadow: var(--el-box-shadow-light);
    border: 1px solid var(--el-border-color-light);
    transition: var(--el-transition-duration);
    padding: 15px;
    border-radius: 8px;
    display: grid;
    grid-template-rows: auto 1fr;
    overflow: hidden;
    @media (max-width: 1024px) {
      width: 100%;
      height: 100%;
      border-radius: 0;
      border: 0;
      padding-top: 10px;
    }

    @media (min-width: 1025px) {
      height: min(800px, calc(100vh - 60px));
    }

    .title {
      display: flex;
      justify-content: space-between;
      margin-bottom: 10px;

      .title-left {
        align-items: center;
        display: grid;
        grid-template-columns: auto auto auto 1fr;
      }

      .title-text {
      }

      .sender {
        margin-left: 8px;
      }

      .sender-name {
        margin-left: 8px;
        font-weight: bold;
      }

      .send-email {
        color: #999896;
        margin-left: 5px;
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
      }


      div {
        display: flex;
        align-items: center;
      }
    }

    .container {
      height: 100%;
      display: grid;
      grid-template-rows: auto auto 1fr auto;
      gap: 15px;

      .item-title {
      }

      .button-item {
        display: grid;
        grid-template-columns: auto auto auto 1fr auto;

        .att-add {
          cursor: pointer;
        }

        .att-clear {
          cursor: pointer;
          margin-left: 10px;
        }

        .att-translate {
          cursor: pointer;
          margin-left: 10px;
          color: var(--el-text-color-regular);

          &:hover {
            color: var(--el-color-primary);
          }
        }

        .att-list {
          display: grid;
          gap: 5px;
          grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
          padding-left: 10px;
          padding-right: 10px;
          max-height: 110px;
          overflow-y: auto;
          @media (max-width: 450px) {
            grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
          }

          .att-item {
            display: grid;
            grid-template-columns: auto 1fr auto auto;
            gap: 5px;
            height: 32px;
            font-size: 14px;
            padding: 4px 5px;
            background: var(--light-ill);
            border-radius: 4px;
            .att-filename {
              white-space: nowrap;
              text-overflow: ellipsis;
              overflow: hidden;
            }
          }
        }
      }
    }
  }

}

.email-row {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

:deep(.el-dialog) {
  width: 420px !important;
  @media (max-width: 460px) {
    width: calc(100% - 40px) !important;
    margin-right: 20px !important;
    margin-left: 20px !important;
  }
}

.contacts-bottom {
  display: flex;
  justify-content: end;
  margin-top: 10px;
}

.add-contact {
  color: var(--regular-text-color)
}

.translation-controls {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 14px;

  .el-select {
    flex: 1;
    min-width: 0;
  }

  .el-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
}

.translation-mode {
  margin-bottom: 14px;
}

.translation-preview {
  padding: 14px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.translation-label {
  margin-bottom: 5px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.translation-subject {
  margin-bottom: 16px;
  overflow-wrap: anywhere;
  font-weight: 600;
}

.translation-preview pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  line-height: 1.65;
}

.translation-html {
  max-height: min(360px, 45vh);
  overflow: auto;
  color: #303133;
  background: #fff;
  line-height: normal;
}

.translation-html :deep(img) {
  max-width: 100%;
  height: auto;
}

.translation-html :deep(table) {
  max-width: 100%;
}

@media (max-width: 480px) {
  .translation-controls {
    align-items: stretch;
    flex-direction: column;
  }
}

.write-select {
  position: absolute;
  width: 300px;
  left: 60px;
  z-index: 0;
  opacity: 0;
  pointer-events: none;
}

:deep(.el-input-tag__suffix) {
  padding-right: 4px;
}

.icon {
  cursor: pointer;
}
</style>
