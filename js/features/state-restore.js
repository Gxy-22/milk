/* ================================================================
 *  传讯 · 页面位置记忆与恢复
 *  用途：切到别的软件导致页面被系统回收重载后，自动回到上次的滚动位置，
 *        让“重新进”的割裂感消失。极致克制，不干扰任何现有逻辑。
 *  - 只记忆聊天滚动位置（距底部偏移 + 绝对位置）
 *  - 用 localStorage，带时间戳；隔太久（>30分钟）不恢复，避免停在旧位置
 * ================================================================ */
(function (global) {
    'use strict';

    var KEY = 'cx_scroll_restore';
    var MAX_AGE = 30 * 60 * 1000; // 30 分钟内才恢复
    var saveTimer = null;

    function getChat() {
        try {
            return document.getElementById('chat-container') ||
                (typeof DOMElements !== 'undefined' && DOMElements.chatContainer) || null;
        } catch (e) { return null; }
    }

    function save() {
        try {
            var chat = getChat();
            if (!chat) return;
            var data = {
                top: Math.round(chat.scrollTop),
                height: Math.round(chat.scrollHeight),
                client: Math.round(chat.clientHeight),
                at: Date.now()
            };
            localStorage.setItem(KEY, JSON.stringify(data));
        } catch (e) {}
    }

    function scheduleSave() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 200);
    }

    function restore() {
        var raw = null;
        try { raw = localStorage.getItem(KEY); } catch (e) { return; }
        if (!raw) return;
        var data;
        try { data = JSON.parse(raw); } catch (e) { return; }
        if (!data || typeof data.top !== 'number') return;
        // 太久之前的位置不恢复
        if (Date.now() - (data.at || 0) > MAX_AGE) return;

        var chat = getChat();
        if (!chat) return;

        // 等消息渲染完（出现 .message 元素）再恢复，避免被默认滚到底覆盖
        var tries = 0;
        var timer = setInterval(function () {
            tries++;
            var msgs = chat.querySelectorAll('.message');
            var ready = msgs.length > 0 || tries > 20; // 最多等约 2 秒
            if (!ready) return;
            clearInterval(timer);

            // 距底部的偏移优先：消息数量变化时也能回到相近的位置
            var prevBottomDist = (data.height - data.client) - data.top;
            var maxScroll = Math.max(0, chat.scrollHeight - chat.clientHeight);
            var target;
            if (prevBottomDist <= 8) {
                // 上次就在底部 → 保持滚到底（看最新消息）
                target = maxScroll;
            } else {
                target = maxScroll - prevBottomDist;
                if (target < 0) target = 0;
                if (target > maxScroll) target = maxScroll;
            }
            chat.scrollTop = target;
        }, 100);
    }

    function boot() {
        // 保存：滚动时（防抖）+ 页面进入后台/关闭时
        document.addEventListener('scroll', function (e) {
            var chat = getChat();
            if (chat && (e.target === chat || chat.contains(e.target))) scheduleSave();
        }, true);
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) save();
        });
        global.addEventListener('pagehide', save);
        global.addEventListener('beforeunload', save);

        // 恢复：页面加载后延时执行（等 splash / loadData 完成）
        if (document.readyState === 'complete') {
            setTimeout(restore, 900);
        } else {
            global.addEventListener('load', function () { setTimeout(restore, 900); });
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    /* 把指定的弹窗提示同步一条到聊天记录（系统消息样式，居中灰字）。
     * 只有 showNotification 显式传 toChat=true 的调用才会走到这里，避免 249 处通知全部刷屏。 */
    global.__cxNotifyToChat = function (message, type) {
        try {
            if (typeof addMessage !== 'function') return;
            var text = '✦ ' + String(message || '').trim();
            addMessage({
                id: 'sys_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
                sender: null,
                text: text,
                timestamp: new Date(),
                status: 'sent',
                favorited: false,
                note: null,
                type: 'system'
            });
            if (typeof throttledSaveData === 'function') throttledSaveData();
            else if (typeof saveData === 'function') { var p = saveData(); if (p && p.catch) p.catch(function () {}); }
        } catch (e) {}
    };

    // 测试/调试钩子
    global.CXStateRestore = { save: save, restore: restore, KEY: KEY };
})(window);
