/**
 * birthday.js —— 每年不一样的生日特效 · 祝福语 · 纪念日
 * ---------------------------------------------------------------
 * 功能：
 *   1) 可填写「我的生日」「梦角的生日」以及多个纪念日（名称+日期）。
 *   2) 生日当天进入网站，播放 canvas 特效（旋转蛋糕 + 烟花 + 彩带），
 *      动画结束后弹出祝福语；「每年的主题/配色/祝福语都不一样」（按年份轮换）。
 *   3) 梦角和自己各一套（不同称呼、不同口吻的祝福语）。
 *   4) 纪念日当天同样触发特效并显示"第 N 年"。
 *   5) 设置页提供「立即预览」，随时看效果。
 * 存储：settings.cxBirthday = {
 *         enabled, my:{name,month,day}, partner:{name,month,day},
 *         anniversaries:[{name,month,day}], shown:{ '2026-my':true } }
 *       存进 settings → 自动被全量备份打包，导入时随设置一起恢复。
 * 依赖：settings / saveData / showModal / hideModal / showNotification / getStorageKey
 */
(function (global) {
    'use strict';

    var KEY = 'cxBirthday';
    var initialized = false;
    var playing = false;

    /* ---------------- 数据 ---------------- */
    function defaults() {
        return {
            enabled: true,
            my: { name: '', month: 0, day: 0 },
            partner: { name: '', month: 0, day: 0 },
            anniversaries: [],
            wishes: { my: '', partner: '', anniversary: '' },
            cardBg: { type: 'preset', preset: 'galaxy', data: '' },
            shown: {}
        };
    }

    function cfg() {
        try {
            if (typeof settings === 'undefined' || !settings) return null;
            if (!settings[KEY]) settings[KEY] = defaults();
            var c = settings[KEY];
            if (!c.my) c.my = { name: '', month: 0, day: 0 };
            if (!c.partner) c.partner = { name: '', month: 0, day: 0 };
            if (!Array.isArray(c.anniversaries)) c.anniversaries = [];
            if (!c.wishes || typeof c.wishes !== 'object') c.wishes = { my: '', partner: '', anniversary: '' };
            if (!c.cardBg || typeof c.cardBg !== 'object') c.cardBg = { type: 'preset', preset: 'galaxy', data: '' };
            if (!c.shown || typeof c.shown !== 'object') c.shown = {};
            if (c.enabled === undefined) c.enabled = true;
            return c;
        } catch (e) { return null; }
    }

    function save() {
        try {
            if (typeof saveData === 'function') {
                var p = saveData();
                if (p && typeof p.catch === 'function') p.catch(function () {});
            }
        } catch (e) {}
    }

    function notify(msg, type) {
        if (typeof showNotification === 'function') showNotification(msg, type || 'success');
    }

    function partnerName() {
        try {
            return (typeof settings !== 'undefined' && settings.partnerName) ? settings.partnerName : '梦角';
        } catch (e) { return '梦角'; }
    }
    function myName() {
        try {
            return (typeof settings !== 'undefined' && settings.myName) ? settings.myName : '我';
        } catch (e) { return '我'; }
    }

    /* ---------------- 每年不同的主题 ---------------- */
    // 6 套主题，按 年份 % 6 轮换；配不同背景、蛋糕、烟花色与祝福语
    var THEMES = [
        {
            name: '星夜蓝', bg1: '#0b1026', bg2: '#1b2a5e', cake: '#3a4a8f', cream: '#fff3d6',
            accent: '#ffd166', flames: ['#ff8a3d', '#ffd166', '#ff5d8f'], deco: ['#ffd166', '#7bdff2', '#f7b2ff'],
            wishes: ['新的一岁，愿你眼里有星河，心里有热爱。', '又长大啦，往后的日子我都在。', '岁月温柔，许你岁岁平安。']
        },
        {
            name: '蜜桃粉', bg1: '#2b0f24', bg2: '#7a2b57', cake: '#cB5c86', cream: '#fff0f4',
            accent: '#ff8fab', flames: ['#ff5d8f', '#ffc2d1', '#ff8a3d'], deco: ['#ff8fab', '#ffd166', '#fff'],
            wishes: ['生日快乐呀，今天你是最甜的小孩。', '愿你的每一天都像蛋糕一样甜。', '被爱包围的一岁，继续可可爱爱。']
        },
        {
            name: '薄荷绿', bg1: '#08201c', bg2: '#1c5a4e', cake: '#2f8f7a', cream: '#f0fff6',
            accent: '#8ef0c8', flames: ['#ffd166', '#8ef0c8', '#ff8a3d'], deco: ['#8ef0c8', '#ffe066', '#b8f2e6'],
            wishes: ['愿你所愿皆所得，所行皆坦途。', '新的一岁，清爽又顺遂。', '慢慢来，好事都在路上。']
        },
        {
            name: '鎏金黑', bg1: '#0a0a0a', bg2: '#3a2f12', cake: '#2b2b2b', cream: '#fff6d8',
            accent: '#ffd700', flames: ['#ffd700', '#ff8a3d', '#fff'], deco: ['#ffd700', '#fff3b0', '#c9a227'],
            wishes: ['生日快乐，愿你光芒万丈。', '这一岁，把日子过成想要的样子。', '你值得所有闪闪发光。']
        },
        {
            name: '星云紫', bg1: '#140b2e', bg2: '#4b2a86', cake: '#6a4bb5', cream: '#f6efff',
            accent: '#c9a7ff', flames: ['#c9a7ff', '#ff8a3d', '#ffd166'], deco: ['#c9a7ff', '#ffb3e6', '#a0e7ff'],
            wishes: ['愿你被这个世界温柔以待。', '新的一岁，梦想都开花。', '有我在，你永远不是一个人。']
        },
        {
            name: '暖阳橙', bg1: '#2b1505', bg2: '#8a4510', cake: '#d9792b', cream: '#fff4e0',
            accent: '#ffb84d', flames: ['#ff8a3d', '#ffd166', '#fff'], deco: ['#ffb84d', '#ff6b6b', '#ffe066'],
            wishes: ['生日快乐，愿你心里永远有光。', '新的一岁，热气腾腾、闪闪发光。', '愿温暖常伴你左右。']
        }
    ];

    function themeForYear(year) {
        return THEMES[((year % THEMES.length) + THEMES.length) % THEMES.length];
    }

    /* ---------------- 祝福卡片固定背景 ---------------- */
    var CARD_BGS = [
        { id: 'galaxy', name: '星空紫', css: 'linear-gradient(150deg,#241b4d,#0b1026)' },
        { id: 'peach', name: '蜜桃粉', css: 'linear-gradient(150deg,#7a2b57,#2b0f24)' },
        { id: 'mint', name: '薄荷绿', css: 'linear-gradient(150deg,#1c5a4e,#08201c)' },
        { id: 'gold', name: '鎏金黑', css: 'linear-gradient(150deg,#3a2f12,#0a0a0a)' },
        { id: 'sunset', name: '暖阳橙', css: 'linear-gradient(150deg,#8a4510,#2b1505)' },
        { id: 'ocean', name: '深海蓝', css: 'linear-gradient(150deg,#123a5a,#061424)' }
    ];

    function cardBgCss(bg) {
        if (bg && bg.type === 'image' && bg.data) {
            return 'linear-gradient(rgba(0,0,0,.38),rgba(0,0,0,.6)),url(\'' + bg.data + '\')';
        }
        if (bg && bg.type === 'preset') {
            for (var i = 0; i < CARD_BGS.length; i++) {
                if (CARD_BGS[i].id === bg.preset) return CARD_BGS[i].css;
            }
        }
        return 'linear-gradient(150deg,rgba(32,30,58,.94),rgba(7,8,20,.97))';
    }

    /* ---------------- 样式 ---------------- */
    function injectStyle() {
        if (document.getElementById('cx-birthday-style')) return;
        var css = '' +
            '.cx-bd-card{display:flex;flex-direction:column;gap:8px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:12px 14px;margin:10px 0}' +
            '.cx-bd-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
            '.cx-bd-label{font-size:13px;opacity:.85;min-width:74px}' +
            '.cx-bd-input,.cx-bd-select{background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.15);color:inherit;border-radius:9px;padding:7px 9px;font-size:14px;min-width:0;flex:1}' +
            '.cx-bd-num{width:62px;flex:none}' +
            '.cx-bd-btn{border:none;border-radius:10px;padding:8px 14px;font-size:13px;cursor:pointer;background:linear-gradient(135deg,#ff8a3d,#ff5d8f);color:#fff;font-weight:600}' +
            '.cx-bd-btn.ghost{background:rgba(255,255,255,.1)}' +
            '.cx-bd-btn.small{padding:5px 10px;font-size:12px}' +
            '.cx-bd-list{display:flex;flex-direction:column;gap:8px;margin:8px 0}' +
            '.cx-bd-item{display:flex;align-items:center;justify-content:space-between;gap:8px;background:rgba(255,255,255,.05);border-radius:10px;padding:8px 10px;font-size:13px}' +
            '.cx-bd-hint{font-size:12px;opacity:.6;line-height:1.6}' +
            '.cx-bd-toggle{display:flex;align-items:center;justify-content:space-between;padding:8px 0;font-size:14px}' +
            '.cx-bd-textarea{width:100%;min-height:76px;resize:vertical;background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.15);color:inherit;border-radius:10px;padding:9px 11px;font-size:13px;line-height:1.6;font-family:inherit}' +
            '.cx-bd-field-label{font-size:12px;opacity:.72;margin:6px 0 4px}' +
            '.cx-bd-bg-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0}' +
            '.cx-bd-bg-item{border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);border-radius:11px;padding:6px;color:inherit;cursor:pointer;display:flex;flex-direction:column;gap:5px;align-items:center}' +
            '.cx-bd-bg-item.active{border-color:#ff8fab;box-shadow:0 0 0 1px #ff8fab,0 0 14px rgba(255,143,171,.25)}' +
            '.cx-bd-bg-swatch{display:block;width:100%;height:42px;border-radius:7px;border:1px solid rgba(255,255,255,.12)}' +
            '.cx-bd-bg-name{font-size:11px;opacity:.82}' +
            '.cx-bd-upload-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}' +
            '.cx-bd-upload-row label{cursor:pointer}' +
            '.cx-bd-bg-preview{margin-top:10px}' +
            '.cx-bd-bg-thumb{width:100%;height:96px;border-radius:10px;background-size:cover;background-position:center;border:1px solid rgba(255,255,255,.18)}' +
            '.cx-bd-bg-preview span{display:block;font-size:11px;opacity:.6;margin-top:4px}' +
            '.cx-bd-wish-card.has-photo{background-size:cover;background-position:center}' +
            /* 特效层 */
            '#cx-bd-fx{position:fixed;inset:0;z-index:100000;display:none;background:#000}' +
            '#cx-bd-fx canvas{position:absolute;inset:0;width:100%;height:100%}' +
            '#cx-bd-fx .cx-bd-tap{position:absolute;inset:0;z-index:2}' +
            /* 祝福语弹窗：星空玻璃卡片 */
            '#cx-bd-wish{position:fixed;inset:0;z-index:100001;display:none;align-items:center;justify-content:center;background:rgba(2,3,10,.72);padding:24px;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}' +
            '.cx-bd-wish-card{position:relative;width:100%;max-width:420px;border-radius:26px;padding:34px 24px 28px;text-align:center;color:#fff;box-shadow:0 24px 90px rgba(0,0,0,.65),inset 0 0 0 1px rgba(255,255,255,.14);overflow:hidden;border:1px solid rgba(255,255,255,.22);background:linear-gradient(150deg,rgba(32,30,58,.94),rgba(7,8,20,.97))}' +
            '.cx-bd-wish-card:before{content:"";position:absolute;inset:-40%;pointer-events:none;background:radial-gradient(circle at 22% 12%,rgba(255,255,255,.2),transparent 26%),radial-gradient(circle at 82% 78%,rgba(255,170,225,.16),transparent 30%),radial-gradient(circle at 65% 20%,rgba(140,190,255,.12),transparent 24%);animation:cx-bd-drift 7s ease-in-out infinite alternate}' +
            '.cx-bd-wish-card:after{content:"";position:absolute;inset:0;pointer-events:none;opacity:.7;background-image:radial-gradient(circle at 12% 18%,rgba(255,255,255,.9) 0 1px,transparent 1.6px),radial-gradient(circle at 86% 14%,rgba(255,255,255,.7) 0 1px,transparent 1.5px),radial-gradient(circle at 78% 88%,rgba(255,255,255,.8) 0 1px,transparent 1.6px),radial-gradient(circle at 20% 82%,rgba(255,255,255,.6) 0 1px,transparent 1.5px),radial-gradient(circle at 92% 52%,rgba(255,255,255,.5) 0 1px,transparent 1.4px)}' +
            '.cx-bd-wish-emoji{position:relative;z-index:1;font-size:62px;line-height:1;filter:drop-shadow(0 0 18px rgba(255,209,102,.45));animation:cx-bd-bob 2.2s ease-in-out infinite}' +
            '.cx-bd-wish-title{position:relative;z-index:1;font-size:23px;font-weight:800;margin:14px 0 6px;letter-spacing:1px;text-shadow:0 0 22px rgba(255,209,102,.35)}' +
            '.cx-bd-wish-sub{position:relative;z-index:1;font-size:12px;letter-spacing:2px;opacity:.7;margin-bottom:18px}' +
            '.cx-bd-wish-text{position:relative;z-index:1;font-size:16px;line-height:1.9;margin:0 auto 22px;max-width:340px}' +
            '.cx-bd-wish-from{position:relative;z-index:1;font-size:13px;opacity:.72;margin-top:-10px;margin-bottom:22px}' +
            '.cx-bd-wish-card .cx-bd-btn{position:relative;z-index:1;padding:11px 28px;border-radius:999px;background:linear-gradient(135deg,#ff8a3d,#ff5d8f);box-shadow:0 8px 26px rgba(255,93,143,.38)}' +
            '@keyframes cx-bd-bob{0%,100%{transform:translateY(0) rotate(-4deg)}50%{transform:translateY(-10px) rotate(4deg)}}' +
            '@keyframes cx-bd-drift{0%{transform:translate3d(-2%,-1%,0) scale(1)}100%{transform:translate3d(2%,2%,0) scale(1.06)}}';
        var st = document.createElement('style');
        st.id = 'cx-bd-style';
        st.textContent = css;
        document.head.appendChild(st);
    }

    /* ---------------- 主体设置面板 ---------------- */
    function buildModal() {
        if (document.getElementById('cx-bd-modal')) return;
        var modal = document.createElement('div');
        modal.id = 'cx-bd-modal';
        modal.className = 'modal';
        modal.style.display = 'none';
        modal.innerHTML =
            '<div class="modal-content" style="max-width:520px;max-height:86vh;overflow-y:auto">' +
            '  <div class="modal-header"><h3 style="margin:0">🎂 生日 & 纪念日</h3>' +
            '    <button class="modal-close-btn" id="cx-bd-close" aria-label="关闭">&times;</button></div>' +
            '  <div class="modal-body" style="padding-top:10px">' +

            '    <div class="cx-bd-toggle"><span>生日特效开关</span>' +
            '      <button class="cx-bd-btn small" id="cx-bd-toggle-btn">开</button></div>' +

            '    <div class="cx-bd-card">' +
            '      <div class="cx-bd-label" style="font-weight:700">🎈 我的生日</div>' +
            '      <div class="cx-bd-row">' +
            '        <input class="cx-bd-input" id="cx-bd-my-name" placeholder="称呼（可留空）">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-my-m" type="number" min="1" max="12" placeholder="月">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-my-d" type="number" min="1" max="31" placeholder="日">' +
            '      </div>' +
            '      <div class="cx-bd-row"><button class="cx-bd-btn small" data-preview="my">预览我的特效</button></div>' +
            '    </div>' +

            '    <div class="cx-bd-card">' +
            '      <div class="cx-bd-label" style="font-weight:700">💗 ' + esc(partnerName()) + '的生日</div>' +
            '      <div class="cx-bd-row">' +
            '        <input class="cx-bd-input" id="cx-bd-pa-name" placeholder="称呼（可留空）">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-pa-m" type="number" min="1" max="12" placeholder="月">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-pa-d" type="number" min="1" max="31" placeholder="日">' +
            '      </div>' +
            '      <div class="cx-bd-row"><button class="cx-bd-btn small" data-preview="partner">预览' + esc(partnerName()) + '的特效</button></div>' +
            '    </div>' +

            '    <div class="cx-bd-card">' +
            '      <div class="cx-bd-label" style="font-weight:700">📅 纪念日</div>' +
            '      <div class="cx-bd-row">' +
            '        <input class="cx-bd-input" id="cx-bd-an-name" placeholder="名称，如：在一起">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-an-m" type="number" min="1" max="12" placeholder="月">' +
            '        <input class="cx-bd-input cx-bd-num" id="cx-bd-an-d" type="number" min="1" max="31" placeholder="日">' +
            '        <button class="cx-bd-btn small" id="cx-bd-an-add">添加</button>' +
            '      </div>' +
            '      <div class="cx-bd-list" id="cx-bd-an-list"></div>' +
            '      <div class="cx-bd-row"><button class="cx-bd-btn small" data-preview="anniversary">预览纪念日卡片</button></div>' +
            '    </div>' +

            '    <div class="cx-bd-card">' +
            '      <div class="cx-bd-label" style="font-weight:700">✍️ 自定义祝福语</div>' +
            '      <div class="cx-bd-hint" style="margin-bottom:6px">留空就使用每年自动轮换的内置祝福。可填 {n} 代表名字，{y} 代表第几年。</div>' +
            '      <div class="cx-bd-field-label">我的生日（梦角对我说）</div>' +
            '      <textarea class="cx-bd-textarea" id="cx-bd-wish-my" maxlength="300" placeholder="例如：{n}，新的一岁，我会一直陪着你。"></textarea>' +
            '      <div class="cx-bd-field-label">' + esc(partnerName()) + '的生日（我对梦角说）</div>' +
            '      <textarea class="cx-bd-textarea" id="cx-bd-wish-pa" maxlength="300" placeholder="例如：生日快乐，{n}，愿你想要的都拥有。"></textarea>' +
            '      <div class="cx-bd-field-label">纪念日祝福</div>' +
            '      <textarea class="cx-bd-textarea" id="cx-bd-wish-an" maxlength="300" placeholder="例如：第 {y} 年了，我们的故事还在继续。"></textarea>' +
            '    </div>' +

            '    <div class="cx-bd-card">' +
            '      <div class="cx-bd-label" style="font-weight:700">🖼️ 祝福卡片背景</div>' +
            '      <div class="cx-bd-hint" style="margin-bottom:4px">选一个固定背景，或上传自己的图片。</div>' +
            '      <div class="cx-bd-bg-grid" id="cx-bd-bg-grid"></div>' +
            '      <div class="cx-bd-upload-row">' +
            '        <label class="cx-bd-btn small" for="cx-bd-bg-file">上传图片</label>' +
            '        <input type="file" id="cx-bd-bg-file" accept="image/*" hidden>' +
            '        <button class="cx-bd-btn ghost small" id="cx-bd-bg-remove">移除图片</button>' +
            '      </div>' +
            '      <div class="cx-bd-bg-preview" id="cx-bd-bg-preview"></div>' +
            '      <div class="cx-bd-hint" style="margin-top:6px">支持 JPG / PNG，建议竖图；图片会自动压缩后保存，并随全量备份一起保留。</div>' +
            '    </div>' +

            '    <div class="cx-bd-hint">说明：生日按「月 / 日」每年重复；到了那天打开网站会自动播放特效并弹出祝福语。自定义祝福语留空时，每一年的主题配色和内置祝福语都不同 🎉 纪念日从你填的那一年开始算"第 N 年"。</div>' +

            '    <div class="cx-bd-row" style="margin-top:14px;justify-content:flex-end">' +
            '      <button class="cx-bd-btn" id="cx-bd-save">保存设置</button>' +
            '    </div>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        document.getElementById('cx-bd-close').addEventListener('click', function () { close(); });
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        document.getElementById('cx-bd-save').addEventListener('click', saveFromUI);
        document.getElementById('cx-bd-toggle-btn').addEventListener('click', function () {
            var c = cfg(); if (!c) return;
            c.enabled = !c.enabled;
            this.textContent = c.enabled ? '开' : '关';
            save();
        });
        document.getElementById('cx-bd-an-add').addEventListener('click', addAnniversaryFromUI);

        var bgGrid = document.getElementById('cx-bd-bg-grid');
        if (bgGrid) {
            bgGrid.addEventListener('click', function (e) {
                var item = e.target.closest ? e.target.closest('[data-bg]') : null;
                if (!item) return;
                var c = cfg(); if (!c) return;
                c.cardBg = { type: 'preset', preset: item.getAttribute('data-bg'), data: '' };
                save(); renderBgUI();
            });
        }
        var bgFile = document.getElementById('cx-bd-bg-file');
        if (bgFile) {
            bgFile.addEventListener('change', function () {
                if (this.files && this.files[0]) handleBgFile(this.files[0]);
                this.value = '';
            });
        }
        var bgRemove = document.getElementById('cx-bd-bg-remove');
        if (bgRemove) {
            bgRemove.addEventListener('click', function () {
                var c = cfg(); if (!c) return;
                c.cardBg = { type: 'preset', preset: 'galaxy', data: '' };
                save(); renderBgUI();
                notify('已恢复默认背景', 'success');
            });
        }

        modal.querySelectorAll('[data-preview]').forEach(function (b) {
            b.addEventListener('click', function () { preview(this.getAttribute('data-preview')); });
        });
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
        });
    }

    function fillUI() {
        var c = cfg(); if (!c) return;
        var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = (v || ''); };
        set('cx-bd-my-name', c.my.name);
        set('cx-bd-my-m', c.my.month || '');
        set('cx-bd-my-d', c.my.day || '');
        set('cx-bd-pa-name', c.partner.name);
        set('cx-bd-pa-m', c.partner.month || '');
        set('cx-bd-pa-d', c.partner.day || '');
        set('cx-bd-wish-my', c.wishes.my);
        set('cx-bd-wish-pa', c.wishes.partner);
        set('cx-bd-wish-an', c.wishes.anniversary);
        var tg = document.getElementById('cx-bd-toggle-btn');
        if (tg) tg.textContent = c.enabled ? '开' : '关';
        renderAnnList();
        renderBgUI();
    }

    function renderBgUI() {
        var c = cfg(); if (!c) return;
        var grid = document.getElementById('cx-bd-bg-grid');
        if (grid) {
            grid.innerHTML = '';
            CARD_BGS.forEach(function (bg) {
                var item = document.createElement('button');
                item.type = 'button';
                item.className = 'cx-bd-bg-item' + (c.cardBg.type === 'preset' && c.cardBg.preset === bg.id ? ' active' : '');
                item.setAttribute('data-bg', bg.id);
                item.innerHTML = '<span class="cx-bd-bg-swatch" style="background:' + bg.css + '"></span>' +
                    '<span class="cx-bd-bg-name">' + bg.name + '</span>';
                grid.appendChild(item);
            });
        }
        var preview = document.getElementById('cx-bd-bg-preview');
        if (preview) {
            if (c.cardBg.type === 'image' && c.cardBg.data) {
                preview.innerHTML = '';
                var thumb = document.createElement('div');
                thumb.className = 'cx-bd-bg-thumb';
                thumb.style.backgroundImage = 'url(\'' + c.cardBg.data + '\')';
                var tip = document.createElement('span');
                tip.textContent = '已选择上传的图片';
                preview.appendChild(thumb);
                preview.appendChild(tip);
            } else {
                preview.innerHTML = '';
            }
        }
    }

    function handleBgFile(file) {
        if (!file) return;
        if (!/^image\//.test(file.type)) { notify('请选择图片文件', 'warning'); return; }
        if (file.size > 8 * 1024 * 1024) { notify('图片不能超过 8MB', 'warning'); return; }
        var reader = new FileReader();
        reader.onload = function (e) {
            var img = new Image();
            img.onload = function () {
                var maxSide = 960;
                var w = img.naturalWidth || img.width;
                var h = img.naturalHeight || img.height;
                var scale = Math.min(1, maxSide / Math.max(w, h));
                var cw = Math.max(1, Math.round(w * scale));
                var ch = Math.max(1, Math.round(h * scale));
                var cv = document.createElement('canvas');
                cv.width = cw; cv.height = ch;
                var cx = cv.getContext('2d');
                cx.fillStyle = '#0b1026';
                cx.fillRect(0, 0, cw, ch);
                cx.drawImage(img, 0, 0, cw, ch);
                var data = cv.toDataURL('image/jpeg', 0.82);
                var c = cfg(); if (!c) return;
                c.cardBg = { type: 'image', preset: '', data: data };
                save(); renderBgUI();
                notify('背景图片已保存', 'success');
            };
            img.onerror = function () { notify('图片读取失败，请换一张', 'warning'); };
            img.src = e.target.result;
        };
        reader.onerror = function () { notify('图片读取失败', 'warning'); };
        reader.readAsDataURL(file);
    }

    function renderAnnList() {
        var c = cfg(); if (!c) return;
        var box = document.getElementById('cx-bd-an-list'); if (!box) return;
        box.innerHTML = '';
        if (!c.anniversaries.length) {
            box.innerHTML = '<div class="cx-bd-hint">还没有纪念日，添加一个吧～</div>';
            return;
        }
        c.anniversaries.forEach(function (a, i) {
            var row = document.createElement('div');
            row.className = 'cx-bd-item';
            row.innerHTML = '<span>' + esc(a.name) + ' · ' + a.month + '月' + a.day + '日' +
                ' <small style="opacity:.6">(' + yearCount(a) + ')</small></span>' +
                '<button class="cx-bd-btn ghost small" data-del="' + i + '">删除</button>';
            box.appendChild(row);
        });
        box.querySelectorAll('[data-del]').forEach(function (b) {
            b.addEventListener('click', function () {
                var c2 = cfg(); if (!c2) return;
                c2.anniversaries.splice(parseInt(this.getAttribute('data-del'), 10), 1);
                save(); renderAnnList();
            });
        });
    }

    function yearCount(a) {
        var y = new Date().getFullYear();
        // 若设置的日期还没到，按"去年"起算，显示"第 N 年"
        var now = new Date();
        var passed = (now.getMonth() + 1 > a.month) || (now.getMonth() + 1 === a.month && now.getDate() >= a.day);
        var n = y - (a.year || y) + (passed ? 1 : 0);
        if (n < 1) n = 1;
        return '第 ' + n + ' 年';
    }

    function addAnniversaryFromUI() {
        var c = cfg(); if (!c) return;
        var name = (document.getElementById('cx-bd-an-name').value || '').trim();
        var m = parseInt(document.getElementById('cx-bd-an-m').value, 10);
        var d = parseInt(document.getElementById('cx-bd-an-d').value, 10);
        if (!name) { notify('请填纪念日名称', 'warning'); return; }
        if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) { notify('请填正确的月和日', 'warning'); return; }
        c.anniversaries.push({ name: name, month: m, day: d, year: new Date().getFullYear() });
        save();
        document.getElementById('cx-bd-an-name').value = '';
        document.getElementById('cx-bd-an-m').value = '';
        document.getElementById('cx-bd-an-d').value = '';
        renderAnnList();
        notify('已添加纪念日', 'success');
    }

    function saveFromUI() {
        var c = cfg(); if (!c) return;
        var val = function (id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; };
        var num = function (id) { var n = parseInt(val(id), 10); return (n >= 1 && n <= 31) ? n : 0; };
        c.my.name = val('cx-bd-my-name');
        c.my.month = Math.min(12, num('cx-bd-my-m'));
        c.my.day = num('cx-bd-my-d');
        c.partner.name = val('cx-bd-pa-name');
        c.partner.month = Math.min(12, num('cx-bd-pa-m'));
        c.partner.day = num('cx-bd-pa-d');
        c.wishes.my = val('cx-bd-wish-my');
        c.wishes.partner = val('cx-bd-wish-pa');
        c.wishes.anniversary = val('cx-bd-wish-an');
        save();
        notify('已保存 🎂', 'success');
    }

    function open() {
        injectStyle();
        buildModal();
        fillUI();
        var modal = document.getElementById('cx-bd-modal');
        if (typeof showModal === 'function') showModal(modal);
        else modal.style.display = 'flex';
    }
    function close() {
        var modal = document.getElementById('cx-bd-modal'); if (!modal) return;
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    /* ---------------- 菜单入口 ---------------- */
    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('birthday-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'birthday-function';
            item.innerHTML = '<i class="fas fa-birthday-cake"></i><span>生日 & 纪念日</span>';
            item.addEventListener('click', open);
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('birthday-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'birthday-settings';
            card.innerHTML = '<i class="fas fa-birthday-cake"></i><span>生日特效</span>';
            card.addEventListener('click', open);
            grid.appendChild(card);
        }
    }

    /* ---------------- 今日命中检测 ---------------- */
    function todayMD() {
        var d = new Date();
        return { m: d.getMonth() + 1, d: d.getDate(), y: d.getFullYear() };
    }
    function match(a, t) { return a && a.month === t.m && a.day === t.d; }

    function findToday() {
        var c = cfg(); if (!c || c.enabled === false) return null;
        var t = todayMD();
        if (match(c.my, t)) return { kind: 'my', who: c.my.name || myName(), key: 'my' };
        if (match(c.partner, t)) return { kind: 'partner', who: c.partner.name || partnerName(), key: 'partner' };
        for (var i = 0; i < c.anniversaries.length; i++) {
            var a = c.anniversaries[i];
            if (match(a, t)) return { kind: 'anniversary', who: a.name, key: 'an' + i, year: yearCount(a) };
        }
        return null;
    }

    function alreadyShown(hit, t) {
        var c = cfg(); if (!c) return false;
        return !!c.shown[t.y + '-' + hit.key];
    }
    function markShown(hit, t) {
        var c = cfg(); if (!c) return;
        c.shown[t.y + '-' + hit.key] = true;
        save();
    }

    /* ---------------- 特效：旋转蛋糕 + 烟花 + 彩带 ---------------- */
    function ensureFxLayer() {
        var layer = document.getElementById('cx-bd-fx');
        if (!layer) {
            layer = document.createElement('div');
            layer.id = 'cx-bd-fx';
            layer.innerHTML = '<canvas id="cx-bd-canvas"></canvas><div class="cx-bd-tap" id="cx-bd-tap"></div>';
            document.body.appendChild(layer);
        }
        return layer;
    }

    function playFx(theme, onDone) {
        playing = true;
        var layer = ensureFxLayer();
        layer.style.display = 'block';
        var canvas = document.getElementById('cx-bd-canvas');
        var ctx = canvas.getContext('2d');
        var W = 0, H = 0, dpr = Math.min(2, global.devicePixelRatio || 1);
        var stars = [], particles = [], ribbons = [], meteors = [];
        var start = performance.now();
        var DURATION = 6200;
        var finished = false;
        var lastFountain = 0, lastFirework = 0, lastMeteor = 0;

        function rgba(hex, a) {
            try {
                var c = String(hex).replace('#', '');
                if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
                var n = parseInt(c, 16);
                return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
            } catch (e) { return 'rgba(255,255,255,' + a + ')'; }
        }

        function initStars() {
            stars = [];
            var count = Math.min(150, Math.max(55, Math.floor(W * H / 5200)));
            for (var i = 0; i < count; i++) {
                stars.push({
                    x: Math.random() * W, y: Math.random() * H,
                    r: 0.5 + Math.random() * 1.5,
                    phase: Math.random() * Math.PI * 2,
                    speed: 0.6 + Math.random() * 1.8
                });
            }
        }

        function resize() {
            W = layer.clientWidth; H = layer.clientHeight;
            canvas.width = Math.floor(W * dpr); canvas.height = Math.floor(H * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            initStars();
        }
        resize();
        global.addEventListener('resize', resize);

        function drawBackground(t) {
            var g = ctx.createLinearGradient(0, 0, W, H);
            g.addColorStop(0, '#04050d');
            g.addColorStop(0.45, theme.bg1);
            g.addColorStop(1, theme.bg2);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            var n1 = ctx.createRadialGradient(W * 0.18, H * 0.28, 0, W * 0.18, H * 0.28, W * 0.55);
            n1.addColorStop(0, rgba(theme.bg2, 0.55));
            n1.addColorStop(0.5, rgba(theme.deco[0], 0.08));
            n1.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = n1; ctx.fillRect(0, 0, W, H);

            var n2 = ctx.createRadialGradient(W * 0.86, H * 0.62, 0, W * 0.86, H * 0.62, W * 0.46);
            n2.addColorStop(0, rgba(theme.accent, 0.14));
            n2.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = n2; ctx.fillRect(0, 0, W, H);

            ctx.translate(W * 0.5, H * 0.32);
            ctx.rotate(-0.32);
            var band = ctx.createLinearGradient(0, -H * 0.1, 0, H * 0.1);
            band.addColorStop(0, 'rgba(255,255,255,0)');
            band.addColorStop(0.5, rgba(theme.deco[1], 0.13));
            band.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = band;
            ctx.fillRect(-W, -H * 0.1, W * 2, H * 0.2);
            ctx.restore();

            for (var i = 0; i < stars.length; i++) {
                var s = stars[i];
                var a = 0.22 + 0.78 * Math.abs(Math.sin(t * 0.001 * s.speed + s.phase));
                ctx.globalAlpha = a;
                ctx.fillStyle = '#ffffff';
                ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
                if (s.r > 1.35) {
                    ctx.globalAlpha = a * 0.45;
                    ctx.fillRect(s.x - s.r * 3, s.y - 0.35, s.r * 6, 0.7);
                    ctx.fillRect(s.x - 0.35, s.y - s.r * 3, 0.7, s.r * 6);
                }
            }
            ctx.globalAlpha = 1;
        }

        function spawnMeteor() {
            meteors.push({
                x: W * (0.25 + Math.random() * 0.65), y: H * (0.05 + Math.random() * 0.12),
                vx: -4 - Math.random() * 3, vy: 2 + Math.random() * 2, life: 1
            });
        }

        function drawMeteors() {
            for (var i = meteors.length - 1; i >= 0; i--) {
                var m = meteors[i];
                m.x += m.vx; m.y += m.vy; m.life -= 0.018;
                if (m.life <= 0) { meteors.splice(i, 1); continue; }
                ctx.save();
                ctx.globalAlpha = Math.max(0, m.life) * 0.8;
                var mg = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * 12, m.y - m.vy * 12);
                mg.addColorStop(0, 'rgba(255,255,255,.95)');
                mg.addColorStop(0.25, rgba(theme.deco[1], 0.55));
                mg.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.strokeStyle = mg; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
                ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(m.x - m.vx * 12, m.y - m.vy * 12); ctx.stroke();
                ctx.restore();
            }
        }

        function spawnFirework() {
            var cx = W * (0.12 + Math.random() * 0.76);
            var cy = H * (0.12 + Math.random() * 0.3);
            var n = 38;
            for (var i = 0; i < n; i++) {
                var ang = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.12;
                var sp = 1.8 + Math.random() * 3.6;
                particles.push({
                    x: cx, y: cy, px: cx, py: cy,
                    vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
                    life: 1, decay: 0.008 + Math.random() * 0.006,
                    color: theme.deco[Math.floor(Math.random() * theme.deco.length)],
                    size: 1.1 + Math.random() * 1.9
                });
            }
            if (particles.length > 380) particles.splice(0, particles.length - 380);
        }

        function spawnFountain(origin) {
            for (var i = 0; i < 4; i++) {
                var x = origin.x + (Math.random() - 0.5) * 20;
                var y = origin.y;
                particles.push({
                    x: x, y: y, px: x, py: y,
                    vx: (Math.random() - 0.5) * 2.4,
                    vy: -3.5 - Math.random() * 5.5,
                    life: 1, decay: 0.010 + Math.random() * 0.008,
                    color: theme.deco[Math.floor(Math.random() * theme.deco.length)],
                    size: 1.2 + Math.random() * 2.1
                });
            }
            if (particles.length > 380) particles.splice(0, particles.length - 380);
        }

        function updateParticles() {
            for (var i = particles.length - 1; i >= 0; i--) {
                var p = particles[i];
                p.px = p.x; p.py = p.y;
                p.x += p.vx; p.y += p.vy;
                p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.035;
                p.life -= p.decay;
                if (p.life <= 0 || p.y > H + 20) { particles.splice(i, 1); continue; }
                ctx.save();
                ctx.globalAlpha = Math.max(0, p.life);
                ctx.strokeStyle = p.color; ctx.lineWidth = p.size; ctx.lineCap = 'round';
                ctx.shadowColor = p.color; ctx.shadowBlur = 6;
                ctx.beginPath(); ctx.moveTo(p.px, p.py); ctx.lineTo(p.x, p.y); ctx.stroke();
                ctx.restore();
            }
        }

        function spawnRibbon() {
            ribbons.push({
                x: Math.random() * W, y: -20, vy: 1 + Math.random() * 1.7,
                vx: (Math.random() - 0.5) * 0.8, rot: Math.random() * Math.PI,
                vr: (Math.random() - 0.5) * 0.1, w: 3 + Math.random() * 4,
                color: theme.deco[Math.floor(Math.random() * theme.deco.length)]
            });
        }

        function drawRibbons(t) {
            for (var r = ribbons.length - 1; r >= 0; r--) {
                var rb = ribbons[r];
                rb.x += rb.vx + Math.sin(t * 0.003 + rb.rot) * 0.45;
                rb.y += rb.vy; rb.rot += rb.vr;
                if (rb.y > H + 20) { ribbons.splice(r, 1); continue; }
                ctx.save();
                ctx.translate(rb.x, rb.y); ctx.rotate(rb.rot);
                ctx.globalAlpha = 0.72; ctx.fillStyle = rb.color;
                ctx.fillRect(-rb.w / 2, -rb.w, rb.w, rb.w * 2.2);
                ctx.restore();
            }
        }

        function drawOrbit(t) {
            var scale = Math.max(0.58, Math.min(1.25, Math.min(W / 390, H / 780)));
            ctx.save();
            ctx.translate(W / 2, H * 0.75 + 66 * scale);
            ctx.rotate(-0.12);
            for (var o = 0; o < 2; o++) {
                var rx = (132 + o * 34) * scale;
                var ry = (34 + o * 11) * scale;
                ctx.strokeStyle = rgba(theme.deco[o], 0.2);
                ctx.lineWidth = 1;
                ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
                var a = t * 0.00085 * (o ? -1 : 1) + o * 2.2;
                var x = Math.cos(a) * rx, y = Math.sin(a) * ry;
                var gg = ctx.createRadialGradient(x, y, 0, x, y, 11 * scale);
                gg.addColorStop(0, '#ffffff');
                gg.addColorStop(0.22, theme.deco[o]);
                gg.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = gg;
                ctx.beginPath(); ctx.arc(x, y, 11 * scale, 0, Math.PI * 2); ctx.fill();
            }
            ctx.restore();
        }

        function drawCake(t) {
            var cx = W / 2, baseY = H * 0.75;
            var scale = Math.min(W / 390, H / 780);
            scale = Math.max(0.58, Math.min(1.25, scale));
            var rw = 110 * scale, rh = 25 * scale, layerH = 40 * scale, layers = 3;
            baseY += Math.sin(t * 0.0018) * 2.5 * scale;

            ctx.save();
            var halo = ctx.createRadialGradient(cx, baseY + 10 * scale, 0, cx, baseY + 10 * scale, rw * 1.7);
            halo.addColorStop(0, rgba(theme.accent, 0.22));
            halo.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = halo;
            ctx.beginPath(); ctx.ellipse(cx, baseY + 10 * scale, rw * 1.7, rh * 1.5, 0, 0, Math.PI * 2); ctx.fill();
            ctx.restore();

            ctx.save();
            ctx.fillStyle = 'rgba(8,8,18,.78)';
            ctx.beginPath(); ctx.ellipse(cx, baseY + 8 * scale, rw * 1.22, rh * 1.05, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = rgba(theme.accent, 0.55); ctx.lineWidth = 1.5 * scale; ctx.stroke();
            ctx.restore();

            for (var L = layers - 1; L >= 0; L--) {
                var topY = baseY - L * layerH;
                var w = rw * (1 - L * 0.13), h = rh * (1 - L * 0.13);
                var sideTop = topY - layerH + 5 * scale;

                var grad = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
                grad.addColorStop(0, shade(theme.cake, -45));
                grad.addColorStop(0.28, theme.cake);
                grad.addColorStop(0.62, shade(theme.cake, 18));
                grad.addColorStop(1, shade(theme.cake, -55));
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.moveTo(cx - w, topY); ctx.lineTo(cx - w, sideTop);
                ctx.ellipse(cx, sideTop, w, h, 0, Math.PI, 0, true);
                ctx.lineTo(cx + w, topY); ctx.closePath(); ctx.fill();

                ctx.strokeStyle = rgba(theme.cream, 0.28); ctx.lineWidth = 2 * scale;
                ctx.beginPath(); ctx.moveTo(cx - w, topY - layerH * 0.55); ctx.lineTo(cx + w, topY - layerH * 0.55); ctx.stroke();

                var topGrad = ctx.createRadialGradient(cx - w * 0.25, sideTop - h * 0.3, 0, cx, sideTop, w, h);
                topGrad.addColorStop(0, '#fffaf0');
                topGrad.addColorStop(0.7, theme.cream);
                topGrad.addColorStop(1, shade(theme.cream, -18));
                ctx.fillStyle = topGrad;
                ctx.beginPath(); ctx.ellipse(cx, sideTop, w, h, 0, 0, Math.PI * 2); ctx.fill();

                var drops = 10;
                for (var d = 0; d < drops; d++) {
                    var ang = Math.PI * (d / (drops - 1));
                    var dx = cx + Math.cos(ang) * w * 0.94;
                    var dy = sideTop + Math.sin(ang) * h * 0.94;
                    var dr = (5 + Math.sin(d * 2.1 + L) * 2) * scale;
                    ctx.fillStyle = theme.cream;
                    ctx.beginPath(); ctx.ellipse(dx, dy + dr * 0.45, dr, dr * 1.25, 0, 0, Math.PI * 2); ctx.fill();
                }

                for (var b = 0; b < 6; b++) {
                    var ba = (Math.PI * 2 * b) / 6 + L * 0.5 + t * 0.00065;
                    var depth = Math.sin(ba);
                    var bx = cx + Math.cos(ba) * w * 0.7;
                    var by = sideTop + depth * h * 0.62;
                    var br = (1.6 + (depth + 1) * 0.85) * scale;
                    ctx.globalAlpha = 0.55 + (depth + 1) * 0.22;
                    ctx.fillStyle = theme.deco[(b + L) % theme.deco.length];
                    ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
                }
                ctx.globalAlpha = 1;
            }

            var topY = baseY - (layers - 1) * layerH - layerH + 5 * scale;
            var candleCount = 5;
            for (var k = 0; k < candleCount; k++) {
                var ccx = cx + (k - (candleCount - 1) / 2) * 22 * scale;
                var cTop = topY - (38 + (k % 2) * 6) * scale;
                var col = theme.deco[k % theme.deco.length];
                var cg = ctx.createLinearGradient(ccx - 4 * scale, 0, ccx + 4 * scale, 0);
                cg.addColorStop(0, shade(col, -35)); cg.addColorStop(0.5, col); cg.addColorStop(1, shade(col, -20));
                ctx.fillStyle = cg;
                ctx.fillRect(ccx - 4 * scale, cTop, 8 * scale, 38 * scale);
                ctx.fillStyle = 'rgba(255,255,255,.4)';
                for (var s = 0; s < 3; s++) ctx.fillRect(ccx - 4 * scale, cTop + (10 + s * 11) * scale, 8 * scale, 3 * scale);

                var flick = Math.sin(t * 0.013 + k * 1.7) * 2 * scale;
                var fx = ccx, fy = cTop - 8 * scale + flick * 0.3;
                var fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, 18 * scale);
                fg.addColorStop(0, 'rgba(255,255,220,1)');
                fg.addColorStop(0.25, theme.flames[k % theme.flames.length]);
                fg.addColorStop(1, 'rgba(255,120,0,0)');
                ctx.fillStyle = fg;
                ctx.beginPath(); ctx.ellipse(fx, fy, 9 * scale, (14 + flick) * scale, 0, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#fff7c4';
                ctx.beginPath(); ctx.ellipse(fx, fy + 2 * scale, 2.4 * scale, 6 * scale, 0, 0, Math.PI * 2); ctx.fill();
            }

            return { x: cx, y: topY - 50 * scale };
        }

        function drawTitle(t) {
            var elapsed = t / 1000;
            var alpha = Math.min(1, Math.max(0, (elapsed - 0.25) / 0.8));
            if (alpha <= 0) return;
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.textAlign = 'center';
            var fs = Math.min(34, W * 0.085);
            ctx.font = '700 ' + fs + 'px "Trebuchet MS", "PingFang SC", sans-serif';
            var tg = ctx.createLinearGradient(W / 2 - fs * 3, 0, W / 2 + fs * 3, 0);
            tg.addColorStop(0, theme.flames[0]);
            tg.addColorStop(0.5, '#fff6d5');
            tg.addColorStop(1, theme.flames[2]);
            var titleY = H * 0.17 + Math.sin(t * 0.0015) * 2;
            ctx.fillStyle = tg;
            ctx.shadowColor = theme.accent; ctx.shadowBlur = 18;
            ctx.fillText('HAPPY BIRTHDAY', W / 2, titleY);
            ctx.shadowBlur = 0;
            ctx.font = '500 ' + Math.max(12, fs * 0.34) + 'px "PingFang SC", sans-serif';
            ctx.fillStyle = 'rgba(255,255,255,.72)';
            ctx.fillText('愿所有美好  ·  如期而至', W / 2, titleY + fs * 0.62);
            ctx.restore();
        }

        function finish() {
            if (finished) return;
            finished = true;
            playing = false;
            layer.style.display = 'none';
            global.removeEventListener('resize', resize);
            var tap = document.getElementById('cx-bd-tap');
            if (tap) tap.removeEventListener('click', skip);
            if (typeof onDone === 'function') onDone();
        }

        function frame(now) {
            if (finished) return;
            var t = now - start;
            drawBackground(t);
            if (t > 400 && now - lastMeteor > 2600 + Math.random() * 1800) { spawnMeteor(); lastMeteor = now; }
            drawMeteors();
            if (t > 700 && now - lastFirework > 700 + Math.random() * 450 && t < DURATION - 1200) { spawnFirework(); lastFirework = now; }
            if (Math.random() < 0.28) spawnRibbon();
            drawOrbit(t);
            updateParticles();
            drawRibbons(t);
            var flamePos = drawCake(t);
            if (t > 900 && now - lastFountain > 58 && t < DURATION - 900) { spawnFountain(flamePos); lastFountain = now; }
            drawTitle(t);
            if (t < DURATION) requestAnimationFrame(frame);
            else finish();
        }

        var tap = document.getElementById('cx-bd-tap');
        function skip() { finish(); }
        tap.addEventListener('click', skip);
        requestAnimationFrame(frame);
    }

    function drawStar(ctx, x, y, r, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.fillStyle = color;
        ctx.beginPath();
        for (var i = 0; i < 10; i++) {
            var ang = (Math.PI / 5) * i - Math.PI / 2;
            var rr = (i % 2 === 0) ? r : r * 0.45;
            var px = Math.cos(ang) * rr, py = Math.sin(ang) * rr;
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }

    function shade(hex, amt) {
        try {
            var c = hex.replace('#', '');
            if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
            var num = parseInt(c, 16);
            var r = Math.max(0, Math.min(255, (num >> 16) + amt));
            var g = Math.max(0, Math.min(255, ((num >> 8) & 0xff) + amt));
            var b = Math.max(0, Math.min(255, (num & 0xff) + amt));
            return 'rgb(' + r + ',' + g + ',' + b + ')';
        } catch (e) { return hex; }
    }

    /* ---------------- 用 SVG 画图标（避免部分机型 emoji 显示成方框）---------------- */
    function wishIcon(kind, theme) {
        var a = theme.accent, d0 = theme.deco[0], f = theme.flames[0];
        if (kind === 'heart') {
            return '<svg width="66" height="66" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">' +
                '<path d="M32 56 C10 42 4 30 4 21 C4 12 12 6 21 6 C27 6 31 9 32 14 C33 9 37 6 43 6 C52 6 60 12 60 21 C60 30 54 42 32 56 Z" fill="' + f + '"/>' +
                '<path d="M32 50 C18 39 13 29 13 22 C13 16 18 12 23 12 C27 12 30 14 32 18 C34 14 37 12 41 12 C46 12 51 16 51 22 C51 29 46 39 32 50 Z" fill="' + a + '"/>' +
                '<path d="M20 22 q4 -6 9 -2" stroke="rgba(255,255,255,.7)" stroke-width="2.4" fill="none" stroke-linecap="round"/>' +
                '</svg>';
        }
        // 蛋糕：奶油 + 蜡烛 + 火焰
        return '<svg width="66" height="66" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">' +
            '<rect x="14" y="34" width="36" height="22" rx="3" fill="' + shade(theme.cake, -10) + '"/>' +
            '<rect x="17" y="30" width="30" height="6" rx="3" fill="' + theme.cream + '"/>' +
            '<rect x="14" y="40" width="36" height="3" fill="' + d0 + '" opacity=".55"/>' +
            '<rect x="30" y="16" width="4" height="13" fill="' + theme.cream + '"/>' +
            '<rect x="30" y="16" width="4" height="4" fill="' + d0 + '"/>' +
            '<path d="M32 8 C35 11 35 14 32 16 C29 14 29 11 32 8 Z" fill="' + f + '"/>' +
            '<circle cx="24" cy="27" r="2" fill="' + a + '"/>' +
            '<circle cx="40" cy="27" r="2" fill="' + d0 + '"/>' +
            '</svg>';
    }

    /* ---------------- 祝福语弹窗 ---------------- */
    function showWish(hit) {
        injectStyle();
        var year = new Date().getFullYear();
        var theme = themeForYear(year);
        var text;
        if (hit.kind === 'anniversary') {
            var AN = [
                '又和你走过一年，往后的日子也想一直在一起。',
                '我们的故事，还在继续写下去。',
                '谢谢你，让每个日子都值得纪念。',
                '第 {y} 年了，初心未改。'
            ];
            text = AN[year % AN.length].replace('{y}', hit.year || 'N');
        } else if (hit.kind === 'partner') {
            var P = [
                '生日快乐呀，{n}。遇见你的每一天，都像在过节。',
                '{n}，新的一岁，我想继续陪着你，哪儿都不去。',
                '祝我最喜欢的{n}生日快乐，愿你想要的都拥有。',
                '{n}，今天你最大！往后余生，我都在。'
            ];
            text = P[year % P.length].replace(/\{n\}/g, hit.who);
        } else {
            var M = [
                '生日快乐，{n}！新的一岁，愿你被世界温柔以待。',
                '{n}，又长大啦，愿你眼里有光、心里有梦。',
                '祝{n}生日快乐，所愿皆所得，所行皆坦途。',
                '{n}，新的一岁，我会一直陪着你呀。'
            ];
            text = M[year % M.length].replace(/\{n\}/g, hit.who);
        }

        var title = hit.kind === 'anniversary' ? (hit.who + ' · ' + (hit.year || ''))
            : (hit.kind === 'partner' ? (hit.who + ' 生日快乐') : (hit.who + ' 生日快乐'));
        var iconSvg = wishIcon(hit.kind === 'anniversary' ? 'heart' : 'cake', theme);
        var from = hit.kind === 'partner' ? ('—— ' + hit.who) : ('—— ' + partnerName() + ' 祝');

        var c = cfg();
        var custom = c && c.wishes && (
            hit.kind === 'anniversary' ? c.wishes.anniversary :
            (hit.kind === 'partner' ? c.wishes.partner : c.wishes.my)
        );
        if (custom && String(custom).trim()) {
            text = String(custom).trim().replace(/\{n\}/g, hit.who).replace(/\{y\}/g, hit.year || 'N');
        }
        var bgStyle = cardBgCss(c && c.cardBg);
        var photoClass = (c && c.cardBg && c.cardBg.type === 'image' && c.cardBg.data) ? ' has-photo' : '';

        var box = document.getElementById('cx-bd-wish');
        if (!box) {
            box = document.createElement('div');
            box.id = 'cx-bd-wish';
            document.body.appendChild(box);
        }
        box.innerHTML =
            '<div class="cx-bd-wish-card' + photoClass + '" style="background:' + bgStyle + '">' +
            '  <div class="cx-bd-wish-emoji">' + iconSvg + '</div>' +
            '  <div class="cx-bd-wish-title">' + esc(title) + '</div>' +
            '  <div class="cx-bd-wish-sub">' + year + ' · ' + theme.name + ' 特别版</div>' +
            '  <p class="cx-bd-wish-text">' + esc(text) + '</p>' +
            '  <div class="cx-bd-wish-from">' + esc(from) + '</div>' +
            '  <button class="cx-bd-btn" id="cx-bd-wish-ok">收下祝福 ♡</button>' +
            '</div>';
        box.style.display = 'flex';
        // 祝福语弹出时再来一轮小烟花
        document.getElementById('cx-bd-wish-ok').addEventListener('click', function () {
            box.style.display = 'none';
        });
        box.onclick = function (e) { if (e.target === box) box.style.display = 'none'; };
    }

    /* ---------------- 预览 ---------------- */
    function preview(kind) {
        injectStyle();
        var c = cfg();
        var year = new Date().getFullYear();
        var theme = themeForYear(year);
        var hit;
        if (kind === 'my') {
            hit = { kind: 'my', who: (c && c.my.name) || myName() };
        } else if (kind === 'anniversary') {
            hit = { kind: 'anniversary', who: '我们的纪念日', year: '1' };
        } else {
            hit = { kind: 'partner', who: (c && c.partner.name) || partnerName() };
        }
        close();
        playFx(theme, function () { showWish(hit); });
    }

    /* ---------------- 当天自动触发 ---------------- */
    function scheduleAuto() {
        var started = Date.now();
        (function check() {
            if (Date.now() - started > 180000) return;
            var splash = document.getElementById('splash-declaration');
            var splashBlocking = !!(splash && splash.style.display !== 'none' && !splash.classList.contains('splash-fade-out'));
            var welcome = document.getElementById('welcome-animation');
            var welcomeBlocking = !!(welcome && welcome.style.display !== 'none' && !welcome.classList.contains('hidden'));
            var hasChat = document.getElementById('chat-container') && typeof messages !== 'undefined';
            if (splashBlocking || welcomeBlocking || !hasChat) { setTimeout(check, 400); return; }
            // 数据是否已加载（settings 有内容）
            try {
                if (typeof settings === 'undefined' || !settings || Object.keys(settings).length === 0) {
                    setTimeout(check, 400); return;
                }
            } catch (e) { setTimeout(check, 400); return; }

            var t = todayMD();
            var hit = findToday();
            if (hit && !alreadyShown(hit, t)) {
                markShown(hit, t);
                setTimeout(function () {
                    if (playing) return;
                    playFx(themeForYear(t.y), function () { showWish(hit); });
                }, 2600); // 与进场消息错开
            }
        })();
    }

    /* ---------------- 启动 ---------------- */
    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            var hasModal = !!document.getElementById('advanced-modal');
            if (hasModal) { clearInterval(timer); injectStyle(); buildModal(); addMenuEntry(); }
            else if (++tries > 80) clearInterval(timer);
        }, 100);
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', scheduleAuto);
        } else {
            scheduleAuto();
        }
    }

    global.Birthday = {
        open: open,
        close: close,
        preview: preview,
        playFx: playFx,
        showWish: showWish,
        findToday: findToday,
        cfg: cfg
    };
    bootstrap();
})(window);
