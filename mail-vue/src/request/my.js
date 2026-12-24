import http from '@/axios/index.js';

export function loginUserInfo() {
    return http.get('/my/loginUserInfo')
}

export function getBlockedSenders() {
    return http.get('/my/blocked-senders')
}

export function blockSender(emailId) {
    return http.put('/my/blocked-senders', { emailId })
}

export function unblockSender(address) {
    return http.delete('/my/blocked-senders', { data: { address } })
}

export function resetPassword(password, currentPassword) {
    return http.put('/my/resetPassword', {password, currentPassword})
}

export function userDelete() {
    return http.delete('/my/delete')
}

export function telegramConfig() {
    return http.get('/my/telegram')
}

export function createTelegramBinding() {
    return http.post('/my/telegram/binding')
}

export function setTelegramPush(enabled) {
    return http.put('/my/telegram/push', { enabled })
}

export function unbindTelegram() {
    return http.delete('/my/telegram')
}

