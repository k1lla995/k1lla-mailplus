import {useUserStore} from "@/store/user.js";
import {useSettingStore} from "@/store/setting.js";
import {useAccountStore} from "@/store/account.js";
import {loginUserInfo} from "@/request/my.js";
import {permsToRouter} from "@/perm/perm.js";
import router from "@/router";
import {websiteConfig} from "@/request/setting.js";
import i18n from "@/i18n/index.js";
import {applyPrimaryColor} from "@/utils/theme.js";

export async function init() {
    document.title = '\u200B'

    const settingStore = useSettingStore();
    const userStore = useUserStore();
    const accountStore = useAccountStore();

    if (!settingStore.lang) {
        let lang = navigator.language.split('-')[0]
        lang = lang === 'zh' ? lang : 'en'
        settingStore.lang = lang
    }

    i18n.global.locale.value = settingStore.lang

    const applySetting = (setting) => {
        if (!setting) return;
        settingStore.settings = setting;
        settingStore.domainList = setting.domainList;
        applyPrimaryColor(setting.primaryColor);
        document.title = setting.title;
    };

    const loadWebsiteConfig = async () => {
        try {
            return await websiteConfig();
        } catch {
            // The application shell must remain available when public config is temporarily unavailable.
            return null;
        }
    };

    const setting = await loadWebsiteConfig()
    applySetting(setting)
    if (setting?.authenticated) {
        const user = await loginUserInfo()
        accountStore.currentAccountId = user.account.accountId
        accountStore.currentAccount = user.account
        userStore.user = user
        permsToRouter(user.permKeys).forEach(route => router.addRoute('layout', route))
    }
}
