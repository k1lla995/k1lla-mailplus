import { useEmailStore } from '@/store/email.js'

export function clearLocalSession() {
    localStorage.removeItem('token')
    // Clear the persisted open message without touching drafts or display preferences.
    useEmailStore().$reset()
    localStorage.removeItem('email')
}
