import { useAccountStore } from '@/store/account.js'
import { userDraftStore } from '@/store/draft.js'
import { useEmailStore } from '@/store/email.js'
import { useRoleStore } from '@/store/role.js'
import { useSendStore } from '@/store/send.js'
import { useUiStore } from '@/store/ui.js'
import { useUserStore } from '@/store/user.js'
import { useWriterStore } from '@/store/writer.js'

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mailplus-session') : null
let leaving = false

export function notifySessionChange() {
    channel?.postMessage('changed')
}

export function clearLocalSession(broadcast = true) {
    if (leaving) return
    leaving = true
    if (broadcast) notifySessionChange()
    for (const key of ['token', 'email', 'writer']) localStorage.removeItem(key)
    for (const store of [useEmailStore, useWriterStore, userDraftStore, useSendStore, useAccountStore, useRoleStore, useUserStore]) {
        store().$reset()
    }
    const ui = useUiStore()
    ui.writerRef = null
    ui.previewData = {}
    ui.asideCount = { email: 0, send: 0, sysEmail: 0 }
    // Discard cached views, pending requests and dynamically granted routes together.
    window.location.replace('/login')
}

channel?.addEventListener('message', () => clearLocalSession(false))
window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload()
})
