/**
 * companion.js —— 陪伴模式（学习 / 睡觉 / 玩耍）+ 动态小人 + 消息改写重发
 * ------------------------------------------------------------------------
 * 本批（核心）功能：
 *   1) 设置里新增「陪伴模式」入口，打开后有三个标签：学习 / 睡觉 / 玩耍。
 *      睡觉、玩耍本批先占位（显示"即将上线"），学习完整可用。
 *   2) 学习：输入任务 + 时长 → 倒计时；可进入专注锁屏。
 *      锁屏：时间（多种时钟样式）、背景（预设/上传/随机）、励志句、动态小人（点一下说一句）。
 *      结束学习可上传图片 + 心得 + 心情 → 记录；统计学习占比 + 周/月/年报告。
 *   3) 动态小人：上传图片当形象，CSS 3D 视差晃动（立体感），平时缩在角落，点一下蹦出来说励志句；
 *      可设置在聊天时显示、在学习锁屏上显示。
 *   4) 励志句：内置优美诗意句库（先直接给一句），可自定义。
 *   5) 消息改写重发：梦角发的消息可点「改写」，改文字后重新发出。
 *
 * 存储：settings.cxCompanion = { buddy, quotes, lock, study } → 随全量备份保存。
 * 依赖：settings / saveData / showModal / hideModal / showNotification / addMessage / renderMessages / messages
 */
(function (global) {
    'use strict';

    var KEY = 'cxCompanion';
    var initialized = false;

    /* ==================== 数据 ==================== */
    function defaults() {
        return {
            buddy: {
                image: '',           // 上传的人物图片 dataURL
                scale: 1,            // 大小倍率 0.6~1.6
                float3d: true,       // 立体晃动
                inChat: true,        // 聊天时显示
                onLock: true,        // 锁屏上显示
                collapsed: true      // 平时缩起来
            },
            quotes: {
                custom: [],          // 自定义励志句
                useCustomOnly: false // 只用自定义
            },
            lock: {
                clockStyle: 'digital', // digital / analog / classic / minimal
                bgMode: 'preset',      // preset / upload
                preset: 'aurora',      // 背景预设 key
                images: [],            // 上传的锁屏背景 dataURL[]
                random: true,          // 随机切换背景
                showQuote: true
            },
            study: {
                sessions: [],        // { id, task, minutes, ts, mood, note, images:[] }
                lastGoal: 25,
                showBuddy: true
            },
            sleep: {
                records: [],         // { id, date, bed, wake, minutes, quality, dream, note }
                lullabyOn: false,    // 入眠小曲开关
                lullaby: 'rain'      // rain / waves / night / piano
            },
            play: {
                plays: [],           // { id, game, ts, score }
                minesLevel: '9-9-10',
                boatBest: 0
            },
            notify: {
                popup: true,         // 新消息弹窗提醒
                auto: true,          // 不在聊天页时梦角也自动发消息
                custom: [],          // 自定义日常消息（每行一条）
                autoCustomOnly: false
            }
        };
    }

    function cfg() {
        try {
            if (typeof settings === 'undefined' || !settings) return null;
            if (!settings[KEY]) settings[KEY] = defaults();
            var c = settings[KEY];
            var d = defaults();
            ['buddy', 'quotes', 'lock', 'study', 'sleep', 'play', 'notify'].forEach(function (k) {
                if (!c[k] || typeof c[k] !== 'object') c[k] = d[k];
                else Object.keys(d[k]).forEach(function (kk) {
                    if (c[k][kk] === undefined) c[k][kk] = d[k][kk];
                });
            });
            if (!Array.isArray(c.study.sessions)) c.study.sessions = [];
            if (!Array.isArray(c.quotes.custom)) c.quotes.custom = [];
            if (!Array.isArray(c.lock.images)) c.lock.images = [];
            if (!Array.isArray(c.sleep.records)) c.sleep.records = [];
            if (!Array.isArray(c.play.plays)) c.play.plays = [];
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
        try { if (typeof showNotification === 'function') showNotification(msg, type || 'success'); } catch (e) {}
    }
    function partnerName() {
        try { return (typeof settings !== 'undefined' && settings.partnerName) ? settings.partnerName : '梦角'; }
        catch (e) { return '梦角'; }
    }
    function myName() {
        try { return (typeof settings !== 'undefined' && settings.myName) ? settings.myName : '我'; }
        catch (e) { return '我'; }
    }
    function rand(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /* ==================== 励志句库（优美诗意） ==================== */
    var QUOTES = [
        '愿你遍历山河，仍觉人间值得。',
        '星光不问赶路人，时光不负有心人。',
        '且将新火试新茶，诗酒趁年华。',
        '山高路远，看世界，也找自己。',
        '你且慢行，风景都在路上。',
        '凡是过往，皆为序章。',
        '愿你走出半生，归来仍是少年。',
        '长风破浪会有时，直挂云帆济沧海。',
        '心有山海，静而无边。',
        '慢慢来，比较快。',
        '把每一个平凡的日子，过成诗。',
        '你落下的每一笔，都是在为未来铺路。',
        '不负光阴，不负自己。',
        '风物长宜放眼量。',
        '愿你手中有剑，心中有光。',
        '静待花开，也要记得浇水。',
        '今天的努力，是明天的伏笔。',
        '万物皆有裂痕，那是光照进来的地方。',
        '不急不躁，步步生莲。',
        '你想要的，岁月都会给你。',
        '以梦为马，不负韶华。',
        '且停且忘且随风，且行且看且从容。',
        '路虽远，行则将至；事虽难，做则必成。',
        '星光不问赶路人，岁月不负有心人。',
        '愿你在冷铁卷刃前，得以窥见天光。',
        '认真的人，最好看。',
        '每一次专注，都是和自己好好相处。',
        '种一棵树最好的时间是十年前，其次是现在。',
        '你比想象中更靠近答案。',
        '愿你所愿，终能实现；愿你所行，终有回响。',
        '沉住气，慢慢来，答案在路上。',
        '你认真生活的样子，真的很美。',
        '心中有光，何惧路长。',
        '把今天过好，就是对未来最好的交代。',
        '一以贯之的努力，不得懈怠的人生。'
    ];

    function allQuotes() {
        var c = cfg();
        if (!c) return QUOTES.slice();
        var custom = (c.quotes.custom || []).filter(function (s) { return String(s).trim(); });
        if (c.quotes.useCustomOnly && custom.length) return custom;
        if (custom.length) return QUOTES.concat(custom);
        return QUOTES.slice();
    }
    function pickQuote() { return rand(allQuotes()) || '愿你遍历山河，仍觉人间值得。'; }

    /* ==================== 样式 ==================== */
    function injectStyle() {
        if (document.getElementById('cx-companion-style')) return;
        var st = document.createElement('style');
        st.id = 'cx-companion-style';
        st.textContent = [
            '.cx-cm-mask{position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.55);display:none;align-items:stretch;justify-content:center;padding:0;backdrop-filter:blur(4px)}',
            /* 面板主色全部跟随站点主题（data-theme 明暗 + accent 主题色） */
            '.cx-cm-panel{--cm-text:var(--text-primary,#e9ecff);--cm-sub:var(--text-secondary,rgba(255,255,255,.6));--cm-card:rgba(255,255,255,.06);--cm-border:rgba(255,255,255,.1);--cm-inp:rgba(255,255,255,.08);--cm-inpb:rgba(255,255,255,.14);--cm-ghost:rgba(255,255,255,.1);--cm-line:rgba(255,255,255,.08);--cm-accent:var(--accent-color,#7c6cff);--cm-accent-rgb:var(--accent-color-rgb,124,108,255);position:absolute;top:0;bottom:0;left:0;right:0;width:auto;max-width:none;height:auto;max-height:none;box-sizing:border-box;overflow-y:auto;background:linear-gradient(160deg,rgba(var(--cm-accent-rgb),.12),transparent 46%),var(--primary-bg,#0e1430);border:none;border-radius:0;color:var(--cm-text);box-shadow:none;padding:18px 18px 48px}',
            'html[data-theme="light"] .cx-cm-panel{--cm-card:rgba(255,255,255,.72);--cm-border:rgba(0,0,0,.08);--cm-inp:rgba(0,0,0,.035);--cm-inpb:rgba(0,0,0,.14);--cm-ghost:rgba(0,0,0,.05);--cm-line:rgba(0,0,0,.07)}',
            '.cx-cm-panel.cx-cm-bgfollow{background-size:cover;background-position:center;background-attachment:fixed}',
            '.cx-cm-panel .cx-cm-veil{position:absolute;inset:0;z-index:0;display:none;pointer-events:none;background:rgba(var(--primary-bg-rgb,12,16,36),.84)}',
            '.cx-cm-panel.cx-cm-bgfollow .cx-cm-veil{display:block}',
            '.cx-cm-panel>*{position:relative;z-index:1}',
            '.cx-cm-panel::-webkit-scrollbar{width:5px}.cx-cm-panel::-webkit-scrollbar-thumb{background:rgba(var(--cm-accent-rgb),.4);border-radius:4px}',
            '.cx-cm-hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}',
            '.cx-cm-hd h3{margin:0;font-size:18px;font-weight:800;letter-spacing:.5px;color:var(--cm-text)}',
            '.cx-cm-x{width:32px;height:32px;border-radius:50%;border:1px solid var(--cm-border);background:var(--cm-ghost);color:var(--cm-text);font-size:18px;cursor:pointer;line-height:1}',
            '.cx-cm-tabs{display:flex;gap:6px;background:var(--cm-card);border:1px solid var(--cm-border);padding:5px;border-radius:14px;margin-bottom:16px}',
            '.cx-cm-tab{flex:1;padding:9px 4px;text-align:center;font-size:14px;border-radius:10px;cursor:pointer;color:var(--cm-sub);transition:.2s}',
            '.cx-cm-tab.on{background:var(--cm-accent);color:var(--cm-on,#fff);font-weight:700;box-shadow:0 6px 18px rgba(var(--cm-accent-rgb),.35)}',
            '.cx-cm-sec{display:none}.cx-cm-sec.on{display:block;animation:cxcmFade .3s ease}',
            '@keyframes cxcmFade{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
            '.cx-cm-card{background:var(--cm-card);border:1px solid var(--cm-border);border-radius:14px;padding:14px;margin-bottom:12px}',
            '.cx-cm-card h4{margin:0 0 10px;font-size:14px;font-weight:700;color:var(--cm-text);display:flex;align-items:center;gap:6px}',
            '.cx-cm-row{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}',
            '.cx-cm-row:last-child{margin-bottom:0}',
            '.cx-cm-row label{font-size:12px;color:var(--cm-sub);min-width:52px}',
            '.cx-cm-inp,.cx-cm-sel,.cx-cm-ta{flex:1;min-width:0;background:var(--cm-inp);border:1px solid var(--cm-inpb);border-radius:9px;color:var(--cm-text);padding:9px 10px;font-size:13px;outline:none;font-family:inherit}',
            '.cx-cm-ta{width:100%;resize:vertical;min-height:64px;line-height:1.6}',
            '.cx-cm-inp:focus,.cx-cm-sel:focus,.cx-cm-ta:focus{border-color:var(--cm-accent)}',
            '.cx-cm-inp::placeholder,.cx-cm-ta::placeholder{color:var(--cm-sub);opacity:.75}',
            '.cx-cm-sel option{background:var(--secondary-bg,#1b2340);color:var(--cm-text)}',
            '.cx-cm-btn{padding:9px 14px;border:none;border-radius:10px;background:var(--cm-accent);color:var(--cm-on,#fff);font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap}',
            '.cx-cm-btn:active{transform:scale(.97)}',
            '.cx-cm-btn.ghost{background:var(--cm-ghost);border:1px solid var(--cm-border);color:var(--cm-text)}',
            '.cx-cm-btn.sm{padding:6px 10px;font-size:12px}',
            '.cx-cm-btn.danger{background:linear-gradient(135deg,#ff6a8a,#ff4d6d)}',
            '.cx-cm-btn.block{width:100%}',
            '.cx-cm-hint{font-size:11px;color:var(--cm-sub);line-height:1.6;margin-top:6px}',
            /* 开关 */
            '.cx-cm-sw{position:relative;width:42px;height:24px;border-radius:20px;background:var(--cm-inpb);cursor:pointer;transition:.2s;flex:none}',
            '.cx-cm-sw.on{background:var(--cm-accent)}',
            '.cx-cm-sw:after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:.2s}',
            '.cx-cm-sw.on:after{left:21px}',
            /* 学习计时显示 */
            '.cx-cm-timer{text-align:center;padding:14px 0 6px}',
            '.cx-cm-timer .num{font-size:52px;font-weight:800;letter-spacing:2px;font-variant-numeric:tabular-nums;color:var(--cm-text)}',
            '.cx-cm-timer .task{font-size:13px;color:var(--cm-sub);margin-top:2px}',
            '.cx-cm-bar{height:7px;border-radius:6px;background:var(--cm-inp);overflow:hidden;margin:10px 0}',
            '.cx-cm-bar>i{display:block;height:100%;border-radius:6px;background:var(--cm-accent);width:0;transition:width .4s}',
            /* 记录列表 */
            '.cx-cm-sess{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid var(--cm-line)}',
            '.cx-cm-sess:last-child{border-bottom:none}',
            '.cx-cm-sess .ic{width:38px;height:38px;border-radius:10px;background:var(--cm-accent);display:flex;align-items:center;justify-content:center;font-size:17px;flex:none}',
            '.cx-cm-sess .info{flex:1;min-width:0}',
            '.cx-cm-sess .info b{font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '.cx-cm-sess .info span{font-size:11px;color:var(--cm-sub)}',
            '.cx-cm-sess .mins{font-size:15px;font-weight:800;color:var(--cm-text);flex:none;align-self:center}',
            '.cx-cm-empty{text-align:center;color:var(--cm-sub);font-size:12px;padding:18px 0}',
            /* 报告图表 */
            '.cx-cm-chart{display:flex;align-items:flex-end;gap:4px;height:120px;padding:6px 0;margin-top:8px}',
            '.cx-cm-col{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0}',
            '.cx-cm-col .b{width:100%;max-width:22px;border-radius:5px 5px 0 0;background:var(--cm-accent);min-height:2px;position:relative;transition:height .4s}',
            '.cx-cm-col .lb{font-size:9px;color:var(--cm-sub);white-space:nowrap}',
            '.cx-cm-stat{display:flex;gap:8px;margin:6px 0 2px}',
            '.cx-cm-stat>div{flex:1;background:var(--cm-card);border:1px solid var(--cm-border);border-radius:10px;padding:10px;text-align:center}',
            '.cx-cm-stat b{display:block;font-size:20px;color:var(--cm-text)}',
            '.cx-cm-stat span{font-size:11px;color:var(--cm-sub)}',
            /* 背景预设缩略 */
            '.cx-cm-bgs{display:flex;gap:8px;flex-wrap:wrap}',
            '.cx-cm-bg{width:52px;height:40px;border-radius:9px;cursor:pointer;border:2px solid transparent;position:relative;overflow:hidden}',
            '.cx-cm-bg.sel{border-color:var(--cm-accent);box-shadow:0 0 0 2px rgba(var(--cm-accent-rgb),.3)}',
            /* 图片缩略 */
            '.cx-cm-thumbs{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
            '.cx-cm-thumb{width:52px;height:52px;border-radius:9px;object-fit:cover;position:relative;border:1px solid var(--cm-border)}',
            '.cx-cm-thumb .rm{position:absolute;top:-5px;right:-5px;width:17px;height:17px;border-radius:50%;background:#ff4d6d;color:#fff;font-size:12px;line-height:17px;text-align:center;cursor:pointer}',
            /* 动态小人（聊天） */
            '#cx-cm-buddy{position:fixed;z-index:500;right:14px;bottom:96px;width:96px;height:120px;pointer-events:auto;transition:transform .35s cubic-bezier(.34,1.56,.64,1),opacity .3s;cursor:pointer;transform-style:preserve-3d}',
            '#cx-cm-buddy.small{transform:scale(.5);opacity:.55;right:2px;bottom:80px}',
            '#cx-cm-buddy .bd-img{width:100%;height:100%;object-fit:contain;filter:drop-shadow(0 10px 14px rgba(0,0,0,.4));will-change:transform}',
            '#cx-cm-buddy.float .bd-img{animation:cxcmFloat 3.2s ease-in-out infinite}',
            '@keyframes cxcmFloat{0%,100%{transform:translateY(0) rotateX(6deg) rotateY(-4deg)}50%{transform:translateY(-9px) rotateX(-6deg) rotateY(5deg)}}',
            '#cx-cm-buddy .bd-say{position:absolute;bottom:calc(100% + 6px);right:0;width:190px;background:var(--secondary-bg,#141a32);border:1px solid var(--border-color,rgba(255,255,255,.18));border-radius:14px;padding:10px 12px;font-size:12px;line-height:1.6;color:var(--text-primary,#fff);box-shadow:0 10px 30px rgba(0,0,0,.35);display:none;pointer-events:none}',
            '#cx-cm-buddy .bd-say.show{display:block;animation:cxcmPop .25s ease}',
            '@keyframes cxcmPop{from{opacity:0;transform:scale(.8) translateY(6px)}to{opacity:1;transform:none}}',
            /* 锁屏 */
            '#cx-cm-lock{position:fixed;inset:0;z-index:100005;display:none;overflow:hidden;background:#05070f;color:#fff}',
            '#cx-cm-lock.on{display:block}',
            '#cx-cm-lock .lk-bg{position:absolute;inset:0;background-size:cover;background-position:center;transition:background-image .6s}',
            '#cx-cm-lock .lk-veil{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.28),rgba(0,0,0,.55))}',
            '#cx-cm-lock .lk-body{position:relative;z-index:2;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center}',
            '#cx-cm-lock .lk-date{font-size:15px;opacity:.85;letter-spacing:2px;margin-bottom:6px}',
            '#cx-cm-lock .lk-clock{font-size:76px;font-weight:200;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:2px;text-shadow:0 6px 30px rgba(0,0,0,.4)}',
            '#cx-cm-lock .lk-clock.analog{width:170px;height:170px;border:3px solid rgba(255,255,255,.7);border-radius:50%;position:relative;font-size:0;margin:0 auto}',
            '#cx-cm-lock .lk-clock.analog .hd{position:absolute;left:50%;top:50%;width:3px;background:#fff;transform-origin:50% 100%;border-radius:3px}',
            '#cx-cm-lock .lk-clock.analog .hh{height:52px;margin-left:-1.5px;margin-top:-52px}',
            '#cx-cm-lock .lk-clock.analog .mm{height:72px;width:2px;margin-left:-1px;margin-top:-72px;opacity:.9}',
            '#cx-cm-lock .lk-clock.analog .ss{height:80px;width:1px;margin-left:-.5px;margin-top:-80px;background:#ff6a8a}',
            '#cx-cm-lock .lk-clock.analog .dot{position:absolute;left:50%;top:50%;width:10px;height:10px;border-radius:50%;background:#fff;transform:translate(-50%,-50%)}',
            '#cx-cm-lock .lk-clock.classic{font-weight:700;font-size:60px}',
            '#cx-cm-lock .lk-clock.minimal{font-weight:300;letter-spacing:5px}',
            '#cx-cm-lock .lk-task{margin-top:18px;font-size:13px;opacity:.8;background:rgba(0,0,0,.25);padding:7px 16px;border-radius:20px}',
            '#cx-cm-lock .lk-quote{margin-top:26px;max-width:340px;font-size:17px;line-height:1.9;font-weight:300;text-shadow:0 2px 12px rgba(0,0,0,.6)}',
            '#cx-cm-lock .lk-buddy{position:absolute;right:18px;bottom:80px;width:110px;height:130px;cursor:pointer;z-index:3}',
            '#cx-cm-lock .lk-buddy img{width:100%;height:100%;object-fit:contain;filter:drop-shadow(0 8px 16px rgba(0,0,0,.5));animation:cxcmFloat 3.4s ease-in-out infinite}',
            '#cx-cm-lock .lk-buddy .bd-say{position:absolute;bottom:calc(100% + 4px);right:0;width:200px;background:rgba(20,26,50,.96);border:1px solid rgba(255,255,255,.18);border-radius:14px;padding:10px 12px;font-size:12px;line-height:1.6;display:none;pointer-events:none}',
            '#cx-cm-lock .lk-buddy .bd-say.show{display:block;animation:cxcmPop .25s ease}',
            '#cx-cm-lock .lk-exit{position:absolute;top:18px;right:18px;z-index:4;padding:9px 16px;border-radius:20px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.3);color:#fff;font-size:13px;cursor:pointer;backdrop-filter:blur(6px)}',
            '#cx-cm-lock .lk-tip{position:absolute;left:0;right:0;bottom:18px;z-index:3;font-size:11px;opacity:.55}',
            /* 竖屏时的旋转提示 */
            /* 横屏时更舒展 */
            '@media(orientation:landscape) and (max-height:520px){' +
            '  #cx-cm-lock .lk-clock{font-size:min(22vh,96px)}' +
            '  #cx-cm-lock .lk-quote{font-size:15px;margin-top:12px;max-width:520px}' +
            '  #cx-cm-lock .lk-buddy{width:88px;height:106px;bottom:26px}' +
            '  #cx-cm-lock .lk-task{margin-top:10px}' +
            '  #cx-cm-lock .lk-tip{bottom:8px}' +
            '}',
            /* 消息改写按钮 */
            '.cx-cm-editbtn{position:absolute;top:2px;right:2px;width:24px;height:24px;border-radius:50%;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.45);color:#fff;font-size:13px;cursor:pointer;display:flex;align-items:center;justify-content:center;opacity:.92;transition:.15s;z-index:5;box-shadow:0 2px 6px rgba(0,0,0,.3)}',
            '.message-wrapper.received:hover .cx-cm-editbtn,.cx-cm-editbtn.show{opacity:1}',
            /* 编辑弹窗（挂在 body 上，必须自带按钮变量，否则按钮透明看不见） */
            '#cx-cm-editmask{position:fixed;inset:0;z-index:100010;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(3px);--cm-accent:var(--accent-color,#7c6cff);--cm-accent-rgb:var(--accent-color-rgb,124,108,255);--cm-on:#fff;--cm-ghost:rgba(128,128,128,.18);--cm-border:rgba(128,128,128,.35);--cm-text:var(--text-primary,#fff)}',
            'html[data-theme="light"] #cx-cm-editmask{--cm-ghost:rgba(0,0,0,.05);--cm-border:rgba(0,0,0,.14);--cm-text:var(--text-primary,#222)}',
            '#cx-cm-editmask.on{display:flex}',
            '#cx-cm-editmask .eb{width:100%;max-width:400px;background:var(--secondary-bg,#141a32);border:1px solid var(--border-color,rgba(255,255,255,.12));border-radius:18px;padding:18px;color:var(--text-primary,#fff)}',
            '#cx-cm-editmask .eb h3{margin:0 0 12px;font-size:16px}',
            '#cx-cm-editmask .eb textarea{width:100%;min-height:110px;background:var(--primary-bg,#0e1430);border:1px solid var(--border-color,rgba(255,255,255,.14));border-radius:10px;color:var(--text-primary,#fff);padding:11px;font-size:14px;line-height:1.6;resize:vertical;outline:none;font-family:inherit}',
            '#cx-cm-editmask .eb .acts{display:flex;gap:8px;justify-content:stretch;margin-top:12px}',
            '#cx-cm-editmask .eb .acts .cx-cm-btn{flex:1;text-align:center;padding:12px 10px;font-size:14px;min-height:44px}',
            /* 占位页 */
            '.cx-cm-soon{text-align:center;padding:34px 10px;color:rgba(255,255,255,.6)}',
            '.cx-cm-soon .em{font-size:52px;margin-bottom:10px}',
            '.cx-cm-soon h4{color:#fff;margin:0 0 6px;font-size:16px}',
            '.cx-cm-soon p{font-size:12px;line-height:1.7;margin:0}',
            /* 小游戏 */
            '.cx-cm-game{position:fixed;inset:0;z-index:100008;background:linear-gradient(160deg,#0f1830,#080d1e);display:none;flex-direction:column;align-items:center;padding:20px 14px;color:#fff;overflow-y:auto}',
            '.cx-cm-game.on{display:flex}',
            '.cx-cm-game-hd{width:100%;max-width:440px;display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}',
            '.cx-cm-game-hd h3{margin:0;font-size:17px}',
            '.cx-cm-game-hd .gx{width:34px;height:34px;border-radius:50%;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:#fff;font-size:18px;cursor:pointer}',
            '.cx-cm-mines{display:grid;gap:2px;margin:6px auto;background:rgba(255,255,255,.08);padding:4px;border-radius:10px;touch-action:manipulation}',
            '.cx-cm-cell{width:30px;height:30px;border-radius:5px;background:linear-gradient(160deg,#3a4a7a,#263159);border:1px solid rgba(255,255,255,.12);color:#fff;font-size:13px;font-weight:800;display:flex;align-items:center;justify-content:center;cursor:pointer;user-select:none}',
            '.cx-cm-cell.open{background:rgba(255,255,255,.1);cursor:default}',
            '.cx-cm-cell.flag{background:linear-gradient(160deg,#ffb347,#ff7e5f)}',
            '.cx-cm-cell.boom{background:#ff4d6d;animation:cxcmShake .3s}',
            '@keyframes cxcmShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-3px)}75%{transform:translateX(3px)}}',
            '.cx-cm-gametip{margin-top:12px;font-size:12px;opacity:.7;text-align:center;max-width:400px;line-height:1.7}',
            '.cx-cm-boat-wrap{position:relative;width:100%;max-width:440px;height:300px;border-radius:16px;overflow:hidden;background:linear-gradient(180deg,#0a2340 0%,#123a63 55%,#0d5a8a 55%,#0a4a72 100%);margin:6px auto;border:1px solid rgba(255,255,255,.15)}',
            '.cx-cm-boat{position:absolute;bottom:70px;left:50%;transform:translateX(-50%);font-size:34px;transition:left .1s}',
            '.cx-cm-obstacle{position:absolute;font-size:24px}',
            '.cx-cm-boat-ctrl{display:flex;gap:10px;margin-top:12px}',
            '.cx-cm-boat-ctrl button{width:60px;height:60px;border-radius:16px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.1);color:#fff;font-size:22px;cursor:pointer;touch-action:manipulation}',
            '.cx-cm-boat-ctrl button:active{background:rgba(255,255,255,.22)}',
            /* 游戏图形（不依赖 emoji 字体） */
            '.cx-cm-boat-shape{position:relative;width:34px;height:38px}',
            '.cx-cm-boat-shape .hull{position:absolute;bottom:0;left:0;width:34px;height:14px;background:linear-gradient(180deg,#ff9a5a,#e2681f);border-radius:0 0 16px 16px}',
            '.cx-cm-boat-shape .sail{position:absolute;bottom:14px;left:16px;width:0;height:0;border-left:14px solid #fff;border-bottom:22px solid transparent}',
            '.cx-cm-boat-shape .mast{position:absolute;bottom:14px;left:15px;width:2px;height:24px;background:#fff}',
            '.cx-cm-rock-shape{width:26px;height:20px;background:linear-gradient(160deg,#9aa5b5,#5d6878);border-radius:46% 54% 40% 60%;box-shadow:inset -3px -3px 5px rgba(0,0,0,.3)}',
            '.cx-cm-flag-shape{width:0;height:0;border-top:9px solid transparent;border-bottom:9px solid transparent;border-left:14px solid #fff;margin:auto}',
            '@media(max-width:380px){.cx-cm-timer .num{font-size:44px}#cx-cm-lock .lk-clock{font-size:60px}}'
        ].join('');
        document.head.appendChild(st);
    }

    global.__CXCM_STYLE_READY = true;
    // 导出内部工具供后续子模块使用
    global.__CXCM = {
        KEY: KEY, cfg: cfg, save: save, notify: notify, partnerName: partnerName,
        myName: myName, rand: rand, esc: esc, QUOTES: QUOTES, allQuotes: allQuotes,
        pickQuote: pickQuote, injectStyle: injectStyle
    };
})(window);

/* ==========================================================================
 *  交互层（第二个 IIFE）：设置面板、动态小人、学习/锁屏/报告、消息改写
 * ========================================================================== */
(function (global) {
    'use strict';
    var C = global.__CXCM;
    var cfg = C.cfg, save = C.save, notify = C.notify, rand = C.rand, esc = C.esc;
    var pickQuote = C.pickQuote;

    /* ---------------- 图片压缩 ---------------- */
    function compressImage(file, cb, maxW, quality) {
        maxW = maxW || 720; quality = quality || 0.72;
        var reader = new FileReader();
        reader.onload = function (e) {
            var img = new Image();
            img.onload = function () {
                var w = img.width, h = img.height;
                if (w > maxW) { h = Math.round(h * maxW / w); w = maxW; }
                var cv = document.createElement('canvas');
                cv.width = w; cv.height = h;
                cv.getContext('2d').drawImage(img, 0, 0, w, h);
                cb(cv.toDataURL('image/jpeg', quality));
            };
            img.onerror = function () { cb(e.target.result); };
            img.src = e.target.result;
        };
        reader.onerror = function () { cb(''); };
        reader.readAsDataURL(file);
    }

    /* ==================== 设置面板 UI ==================== */
    var modal = null;

    function buildModal() {
        if (modal) return modal;
        modal = document.createElement('div');
        modal.className = 'cx-cm-mask';
        modal.id = 'cx-cm-modal';
        modal.innerHTML =
            '<div class="cx-cm-panel"><div class="cx-cm-veil"></div>' +
            '  <div class="cx-cm-hd"><h3>陪伴模式</h3><button class="cx-cm-x" data-close>×</button></div>' +
            '  <div class="cx-cm-tabs">' +
            '    <div class="cx-cm-tab on" data-tab="study">学习</div>' +
            '    <div class="cx-cm-tab" data-tab="sleep">睡觉</div>' +
            '    <div class="cx-cm-tab" data-tab="play">玩耍</div>' +
            '  </div>' +

            /* 学习 Tab */
            '  <div class="cx-cm-sec on" data-sec="study">' +
            '    <div class="cx-cm-card">' +
            '      <h4>⏱ 开始一次专注</h4>' +
            '      <div class="cx-cm-row"><label>任务</label><input class="cx-cm-inp" id="cxcm-task" placeholder="例如：背单词 / 写论文"></div>' +
            '      <div class="cx-cm-row"><label>时长</label><input class="cx-cm-inp" id="cxcm-goal" type="number" min="1" max="600" value="25" style="max-width:90px"><span style="font-size:12px;opacity:.6">分钟</span>' +
            '        <button class="cx-cm-btn sm" id="cxcm-preset" style="margin-left:auto">25 / 45 / 60</button></div>' +
            '      <div class="cx-cm-timer" id="cxcm-timerbox" style="display:none">' +
            '        <div class="num" id="cxcm-clock">25:00</div><div class="task" id="cxcm-tlabel"></div>' +
            '        <div class="cx-cm-bar"><i id="cxcm-bar"></i></div>' +
            '      </div>' +
            '      <div class="cx-cm-row" style="margin-top:10px">' +
            '        <button class="cx-cm-btn" id="cxcm-start">开始学习</button>' +
            '        <button class="cx-cm-btn ghost" id="cxcm-lockbtn" style="display:none">进入专注锁屏</button>' +
            '        <button class="cx-cm-btn ghost" id="cxcm-stop" style="display:none">结束并记录</button>' +
            '      </div>' +
            '      <div class="cx-cm-hint">开始后计时；到点会提示。也可随时进入锁屏专注，或提前结束记录。</div>' +
            '    </div>' +

            '    <div class="cx-cm-card">' +
            '      <h4>🔒 专注锁屏设置</h4>' +
            '      <div class="cx-cm-row"><label>时钟</label>' +
            '        <select class="cx-cm-sel" id="cxcm-clockstyle">' +
            '          <option value="digital">数字</option><option value="analog">指针</option>' +
            '          <option value="classic">经典</option><option value="minimal">极简</option>' +
            '        </select></div>' +
            '      <div class="cx-cm-row"><label>背景</label>' +
            '        <select class="cx-cm-sel" id="cxcm-bgmode"><option value="preset">预设</option><option value="upload">我的图片</option></select>' +
            '        <button class="cx-cm-btn ghost sm" id="cxcm-bgshuffle" title="随机切换">🎲</button></div>' +
            '      <div class="cx-cm-bgs" id="cxcm-bgs"></div>' +
            '      <div class="cx-cm-row" style="margin-top:8px">' +
            '        <button class="cx-cm-btn ghost sm" id="cxcm-bgup">＋上传背景</button>' +
            '        <div class="cx-cm-sw on" id="cxcm-random" title="随机切换"></div><span style="font-size:11px;opacity:.6">随机</span>' +
            '        <div class="cx-cm-sw on" id="cxcm-lockquote" title="显示励志句"></div><span style="font-size:11px;opacity:.6">励志句</span>' +
            '      </div>' +
            '      <div class="cx-cm-thumbs" id="cxcm-bgthumbs"></div>' +
            '    </div>' +

            '    <div class="cx-cm-card">' +
            '      <h4>📊 学习报告</h4>' +
            '      <div class="cx-cm-row">' +
            '        <button class="cx-cm-btn sm" data-report="week">周</button>' +
            '        <button class="cx-cm-btn ghost sm" data-report="month">月</button>' +
            '        <button class="cx-cm-btn ghost sm" data-report="year">年</button>' +
            '        <span id="cxcm-report-label" style="font-size:11px;opacity:.5;margin-left:auto"></span>' +
            '      </div>' +
            '      <div id="cxcm-report"></div>' +
            '    </div>' +

            '    <div class="cx-cm-card">' +
            '      <h4>📚 学习记录 <span id="cxcm-sess-count" style="font-weight:400;opacity:.6"></span></h4>' +
            '      <div id="cxcm-sessions"></div>' +
            '    </div>' +
            '  </div>' +

            /* 睡觉 Tab */
            '  <div class="cx-cm-sec" data-sec="sleep">' +
            '    <div class="cx-cm-card">' +
            '      <h4>记录一次睡眠</h4>' +
            '      <div class="cx-cm-row"><label>睡觉</label><input class="cx-cm-inp" id="cxcm-bed" type="time" value="23:00" style="max-width:120px">' +
            '        <label style="min-width:auto">起床</label><input class="cx-cm-inp" id="cxcm-wake" type="time" value="07:00" style="max-width:120px"></div>' +
            '      <div class="cx-cm-row"><label>睡得好</label>' +
            '        <select class="cx-cm-sel" id="cxcm-quality"><option value="5">😴 非常香</option><option value="4" selected>😌 还不错</option><option value="3">😐 一般</option><option value="2">😕 不太好</option><option value="1">😵 很差</option></select></div>' +
            '      <textarea class="cx-cm-ta" id="cxcm-dream" placeholder="梦到什么 / 睡眠心得…（可不填）" style="min-height:52px"></textarea>' +
            '      <div class="cx-cm-row" style="margin-top:8px"><button class="cx-cm-btn block" id="cxcm-sleep-save">保存睡眠记录</button></div>' +
            '    </div>' +
            '    <div class="cx-cm-card">' +
            '      <h4>入眠小曲（可选）</h4>' +
            '      <div class="cx-cm-row"><div class="cx-cm-sw" id="cxcm-lullaby-sw"></div><span style="font-size:12px;opacity:.7">睡觉时播放轻音乐</span></div>' +
            '      <div class="cx-cm-row"><label>曲子</label>' +
            '        <select class="cx-cm-sel" id="cxcm-lullaby"><option value="rain">🌧 雨声</option><option value="waves">🌊 海浪</option><option value="night">🌙 夜曲</option><option value="piano">🎹 钢琴</option></select>' +
            '        <button class="cx-cm-btn ghost sm" id="cxcm-lullaby-try">试听</button>' +
            '        <button class="cx-cm-btn ghost sm" id="cxcm-lullaby-stop">停</button></div>' +
            '      <div class="cx-cm-hint">由网页实时合成的轻柔声音，不耗流量；关闭开关即不使用。</div>' +
            '    </div>' +
            '    <div class="cx-cm-card">' +
            '      <h4>📊 睡眠报告</h4>' +
            '      <div class="cx-cm-row">' +
            '        <button class="cx-cm-btn sm" data-sreport="week">周</button>' +
            '        <button class="cx-cm-btn ghost sm" data-sreport="month">月</button>' +
            '        <button class="cx-cm-btn ghost sm" data-sreport="year">年</button></div>' +
            '      <div id="cxcm-sleep-report"></div>' +
            '    </div>' +
            '    <div class="cx-cm-card"><h4>📋 睡眠记录 <span id="cxcm-sleep-count" style="font-weight:400;opacity:.6"></span></h4>' +
            '      <div id="cxcm-sleep-list"></div></div>' +
            '  </div>' +

            /* 玩耍 Tab */
            '  <div class="cx-cm-sec" data-sec="play">' +
            '    <div class="cx-cm-card">' +
            '      <h4>🎮 选个小游戏</h4>' +
            '      <div class="cx-cm-row"><button class="cx-cm-btn" id="cxcm-game-mines" style="flex:1">扫雷</button>' +
            '        <button class="cx-cm-btn" id="cxcm-game-boat" style="flex:1">划船</button></div>' +
            '      <div class="cx-cm-hint">卡住了？点右下角动态小人（或游戏里的「提示」），它会告诉你怎么玩。</div>' +
            '    </div>' +
            '    <div class="cx-cm-card"><h4>🏆 游玩记录 <span id="cxcm-play-count" style="font-weight:400;opacity:.6"></span></h4>' +
            '      <div id="cxcm-play-list"></div></div>' +
            '  </div>' +

            /* 动态小人 + 励志句（公用在各 tab 下方都能配，放底部公共区） */
            '  <div class="cx-cm-card" style="margin-top:4px">' +
            '    <h4>🧸 动态小人 & 励志句</h4>' +
            '    <div class="cx-cm-row"><label>形象</label>' +
            '      <button class="cx-cm-btn ghost sm" id="cxcm-buddyup">＋上传图片</button>' +
            '      <button class="cx-cm-btn ghost sm" id="cxcm-buddyrm">移除</button></div>' +
            '    <div class="cx-cm-thumbs" id="cxcm-buddythumb"></div>' +
            '    <div class="cx-cm-row" style="margin-top:8px">' +
            '      <div class="cx-cm-sw on" id="cxcm-bfloat"></div><span style="font-size:11px;opacity:.6">立体晃动</span>' +
            '      <div class="cx-cm-sw on" id="cxcm-bchat"></div><span style="font-size:11px;opacity:.6">聊天显示</span>' +
            '      <div class="cx-cm-sw on" id="cxcm-block"></div><span style="font-size:11px;opacity:.6">锁屏显示</span>' +
            '    </div>' +
            '    <div class="cx-cm-row"><label>大小</label><input type="range" id="cxcm-bscale" min="0.6" max="1.6" step="0.1" value="1" style="flex:1"></div>' +
            '    <div style="border-top:1px solid var(--cm-line);margin-top:10px;padding-top:10px">' +
            '      <div class="cx-cm-row"><label>励志句</label><span style="font-size:11px;opacity:.6">先给你一句，不喜欢可在下面自定义</span></div>' +
            '      <div id="cxcm-quote-now" style="font-size:13px;line-height:1.7;padding:8px 10px;background:var(--cm-inp);border-radius:9px;margin:6px 0"></div>' +
            '      <div class="cx-cm-row"><button class="cx-cm-btn ghost sm" id="cxcm-quote-next">换一句</button>' +
            '        <div class="cx-cm-sw" id="cxcm-onlycustom" title="只用自定义"></div><span style="font-size:11px;opacity:.6">只用我的</span></div>' +
            '      <textarea class="cx-cm-ta" id="cxcm-customquotes" placeholder="每行一句自定义励志句，例如：\n今天也要元气满满呀\n慢慢来，比较快" style="margin-top:6px"></textarea>' +
            '    </div>' +
            '  </div>' +
            '  <div class="cx-cm-card" style="margin-top:4px">' +
            '    <h4>消息提醒</h4>' +
            '    <div class="cx-cm-row"><div class="cx-cm-sw on" id="cxcm-npopup"></div><span style="font-size:12px;opacity:.7">新消息弹窗提醒</span></div>' +
            '    <div class="cx-cm-row"><div class="cx-cm-sw on" id="cxcm-nauto"></div><span style="font-size:12px;opacity:.7">不在聊天时梦角也自动发消息</span></div>' +
            '    <div class="cx-cm-row"><div class="cx-cm-sw" id="cxcm-autoonly" title="只用自定义"></div><span style="font-size:12px;opacity:.7">自动消息只用我写的</span></div>' +
            '    <textarea class="cx-cm-ta" id="cxcm-autolines" placeholder="每行一条日常消息，例如：\n吃饭了吗？\n今天累不累？" style="margin-top:6px"></textarea>' +
            '    <div class="cx-cm-hint">内置了 150 句按时间段发送的日常消息；想让它多说自己的话，就在上面每行写一条，保存后会一起挑着发。</div>' +
            '    <div class="cx-cm-row" style="margin-top:8px"><button class="cx-cm-btn ghost sm" id="cxcm-nperm">开启系统通知</button><span id="cxcm-nperm-txt" style="font-size:11px;opacity:.65"></span></div>' +
            '    <div class="cx-cm-row" style="margin-top:8px"><button class="cx-cm-btn ghost sm" id="cxcm-ntest">现在发一条试试</button><span style="font-size:11px;opacity:.6">立即发一条并弹横幅</span></div>' +
            '    <div class="cx-cm-hint">开启系统通知后，页面在后台时消息会弹手机通知；页面完全关掉时，等你回来梦角会补发你不在期间的问候并弹窗。</div>' +
            '  </div>' +
            '  <button class="cx-cm-btn block" id="cxcm-save" style="margin-top:2px">保存设置</button>' +
            '</div>';
        document.body.appendChild(modal);
        bindModal();
        return modal;
    }

    // 根据当前主题色亮度决定按钮/选中标签上的文字用深色还是白色
    function accentOnColor() {
        try {
            var v = global.getComputedStyle(document.documentElement).getPropertyValue('--accent-color').trim();
            var r, g, b;
            if (v.charAt(0) === '#') {
                var h = v.slice(1);
                if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
                r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
            } else {
                var m = v.match(/[\d.]+/g); if (!m) return '#fff';
                r = parseFloat(m[0]); g = parseFloat(m[1]); b = parseFloat(m[2]);
            }
            if (isNaN(r) || isNaN(g) || isNaN(b)) return '#fff';
            var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            return lum > 0.64 ? '#1a1a1a' : '#fff';
        } catch (e) { return '#fff'; }
    }

    // 读取主页背景（chatBackground），让陪伴面板跟随
    function applyHomeBackground() {
        var panel = modal && modal.querySelector('.cx-cm-panel');
        if (!panel) return;
        function apply(val) {
            if (!val || typeof val !== 'string') return;
            try {
                var css;
                if (val.indexOf('linear-gradient') === 0 || val.charAt(0) === '#' || val.indexOf('rgb') === 0) css = val;
                else css = val.indexOf('url(') === 0 ? val : 'url("' + val + '")';
                panel.style.backgroundImage = css;
                panel.classList.add('cx-cm-bgfollow');
            } catch (e) {}
        }
        try {
            if (typeof localforage !== 'undefined' && typeof getStorageKey === 'function') {
                var r = localforage.getItem(getStorageKey('chatBackground'));
                if (r && typeof r.then === 'function') r.then(apply).catch(function () {});
            }
        } catch (e) {}
        // 同步再试一次 localStorage（兼容）
        try {
            if (typeof safeGetItem === 'function') {
                var ls = safeGetItem(getStorageKey('chatBackground'));
                if (ls) apply(ls);
            }
        } catch (e) {}
    }

    function open() {
        C.injectStyle();
        buildModal();
        fillUI();
        applyHomeBackground();
        try {
            var p0 = modal && modal.querySelector('.cx-cm-panel');
            if (p0) p0.style.setProperty('--cm-on', accentOnColor());
        } catch (e) {}
        try { if (typeof showModal === 'function') showModal(modal); else modal.style.display = 'flex'; } catch (e) { modal.style.display = 'flex'; }
    }
    function close() {
        try { if (typeof hideModal === 'function') hideModal(modal); else modal.style.display = 'none'; } catch (e) { modal.style.display = 'none'; }
    }

    /* ---------------- 设置入口 ---------------- */
    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('companion-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'companion-function';
            item.innerHTML = '<i class="fas fa-heart"></i><span>陪伴模式</span>';
            item.addEventListener('click', open);
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('companion-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'companion-settings';
            card.innerHTML = '<i class="fas fa-heart"></i><span>陪伴模式</span>';
            card.addEventListener('click', open);
            grid.appendChild(card);
        }
    }

    /* ---------------- 填 UI ---------------- */
    function fillUI() {
        var c = cfg(); if (!c) return;
        function set(id, v) { var e = document.getElementById(id); if (e) e.value = v; }
        function sw(id, on) { var e = document.getElementById(id); if (e) e.classList.toggle('on', !!on); }
        set('cxcm-goal', c.study.lastGoal || 25);
        set('cxcm-clockstyle', c.lock.clockStyle);
        set('cxcm-bgmode', c.lock.bgMode);
        set('cxcm-bscale', c.buddy.scale || 1);
        sw('cxcm-random', c.lock.random);
        sw('cxcm-lockquote', c.lock.showQuote !== false);
        sw('cxcm-bfloat', c.buddy.float3d);
        sw('cxcm-bchat', c.buddy.inChat);
        var bl = document.getElementById('cxcm-block'); if (bl) bl.classList.toggle('on', c.buddy.onLock);
        sw('cxcm-onlycustom', c.quotes.useCustomOnly);
        var cq = document.getElementById('cxcm-customquotes'); if (cq) cq.value = (c.quotes.custom || []).join('\n');
        renderBgPresets();
        renderBgThumbs();
        renderBuddyThumb();
        renderSessions();
        renderReport('week');
        showQuoteNow();
        // 睡觉
        set('cxcm-lullaby', c.sleep.lullaby);
        sw('cxcm-lullaby-sw', c.sleep.lullabyOn);
        Sleep.renderList();
        Sleep.renderReport('week');
        // 玩耍
        renderPlayList();
        // 消息提醒
        sw('cxcm-npopup', c.notify.popup !== false);
        sw('cxcm-nauto', c.notify.auto !== false);
        sw('cxcm-autoonly', !!c.notify.autoCustomOnly);
        var al = document.getElementById('cxcm-autolines');
        if (al) al.value = (c.notify.custom || []).join('\n');
        updateNotifPermUI();
    }

    function updateNotifPermUI() {
        var btn = document.getElementById('cxcm-nperm');
        var txt = document.getElementById('cxcm-nperm-txt');
        if (!btn && !txt) return;
        var supported = ('Notification' in window);
        var ok = supported && Notification.permission === 'granted' && localStorage.getItem('notifEnabled') === '1';
        if (btn) btn.style.display = ok ? 'none' : '';
        if (txt) txt.textContent = ok ? '系统通知已开启 ✓' : (!supported ? '此浏览器不支持系统通知' : '');
    }

    var BG_PRESETS = {
        aurora: 'linear-gradient(160deg,#0f2027,#203a43,#2c5364)',
        starry: 'linear-gradient(160deg,#020111,#1b1464,#4b2e83)',
        sunset: 'linear-gradient(160deg,#ff7e5f,#feb47b,#ff6a88)',
        mint: 'linear-gradient(160deg,#0ba360,#3cba92,#a8e063)',
        gold: 'linear-gradient(160deg,#141e30,#243b55,#b8860b)',
        sakura: 'linear-gradient(160deg,#ff9a9e,#fecfef,#ffc3a0)'
    };
    function renderBgPresets() {
        var box = document.getElementById('cxcm-bgs'); if (!box) return;
        var c = cfg(); box.innerHTML = '';
        Object.keys(BG_PRESETS).forEach(function (k) {
            var d = document.createElement('div');
            d.className = 'cx-cm-bg' + ((c.lock.bgMode === 'preset' && c.lock.preset === k) ? ' sel' : '');
            d.style.background = BG_PRESETS[k];
            d.title = k;
            d.addEventListener('click', function () {
                var cc = cfg(); cc.lock.bgMode = 'preset'; cc.lock.preset = k; save();
                renderBgPresets(); notify('背景已选');
            });
            box.appendChild(d);
        });
    }
    function renderBgThumbs() {
        var box = document.getElementById('cxcm-bgthumbs'); if (!box) return;
        var c = cfg(); box.innerHTML = '';
        (c.lock.images || []).forEach(function (data, i) {
            var d = document.createElement('div');
            d.className = 'cx-cm-thumb';
            d.innerHTML = '<img src="' + data + '" style="width:100%;height:100%;object-fit:cover;border-radius:9px"><span class="rm">×</span>';
            d.querySelector('.rm').addEventListener('click', function () {
                var cc = cfg(); cc.lock.images.splice(i, 1); save(); renderBgThumbs();
            });
            box.appendChild(d);
        });
    }
    function renderBuddyThumb() {
        var box = document.getElementById('cxcm-buddythumb'); if (!box) return;
        var c = cfg(); box.innerHTML = '';
        if (c.buddy.image) {
            var d = document.createElement('div');
            d.className = 'cx-cm-thumb';
            d.innerHTML = '<img src="' + c.buddy.image + '" style="width:100%;height:100%;object-fit:contain;border-radius:9px"><span class="rm">×</span>';
            d.querySelector('.rm').addEventListener('click', function () {
                var cc = cfg(); cc.buddy.image = ''; save(); renderBuddyThumb(); Buddy.mount();
            });
            box.appendChild(d);
        }
    }
    function showQuoteNow() {
        var e = document.getElementById('cxcm-quote-now');
        if (e) e.textContent = '「' + pickQuote() + '」';
    }

    /* ---------------- 绑定面板事件 ---------------- */
    function bindModal() {
        modal.querySelector('[data-close]').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });

        modal.querySelectorAll('.cx-cm-tab').forEach(function (t) {
            t.addEventListener('click', function () {
                modal.querySelectorAll('.cx-cm-tab').forEach(function (x) { x.classList.remove('on'); });
                modal.querySelectorAll('.cx-cm-sec').forEach(function (x) { x.classList.remove('on'); });
                t.classList.add('on');
                var sec = modal.querySelector('[data-sec="' + t.dataset.tab + '"]');
                if (sec) sec.classList.add('on');
            });
        });

        document.getElementById('cxcm-preset').addEventListener('click', function () {
            var inp = document.getElementById('cxcm-goal');
            var v = parseInt(inp.value, 10);
            inp.value = (v < 30) ? 45 : (v < 60 ? 60 : 25);
        });

        document.getElementById('cxcm-save').addEventListener('click', function () {
            var c = cfg(); if (!c) return;
            function val(id) { var e = document.getElementById(id); return e ? e.value : ''; }
            function sw(id) { var e = document.getElementById(id); return e ? e.classList.contains('on') : false; }
            c.study.lastGoal = Math.max(1, parseInt(val('cxcm-goal'), 10) || 25);
            c.lock.clockStyle = val('cxcm-clockstyle');
            c.lock.bgMode = val('cxcm-bgmode');
            c.lock.random = sw('cxcm-random');
            c.lock.showQuote = sw('cxcm-lockquote');
            c.buddy.float3d = sw('cxcm-bfloat');
            c.buddy.inChat = sw('cxcm-bchat');
            c.buddy.onLock = sw('cxcm-block');
            c.buddy.scale = parseFloat(val('cxcm-bscale')) || 1;
            c.quotes.useCustomOnly = sw('cxcm-onlycustom');
            c.quotes.custom = val('cxcm-customquotes').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
            c.notify.popup = sw('cxcm-npopup');
            c.notify.auto = sw('cxcm-nauto');
            c.notify.autoCustomOnly = sw('cxcm-autoonly');
            c.notify.custom = val('cxcm-autolines').split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
            save();
            Buddy.mount();
            notify('陪伴设置已保存');
        });

        document.getElementById('cxcm-quote-next').addEventListener('click', showQuoteNow);

        document.getElementById('cxcm-buddyup').addEventListener('click', function () {
            pickFile(function (file) {
                compressImage(file, function (data) {
                    if (!data) { notify('读取图片失败', 'error'); return; }
                    var c = cfg(); c.buddy.image = data; save(); renderBuddyThumb(); Buddy.mount(); notify('形象已更新');
                });
            });
        });
        document.getElementById('cxcm-buddyrm').addEventListener('click', function () {
            var c = cfg(); c.buddy.image = ''; save(); renderBuddyThumb(); Buddy.mount();
        });
        document.getElementById('cxcm-bgup').addEventListener('click', function () {
            pickFile(function (file) {
                compressImage(file, function (data) {
                    if (!data) { notify('读取图片失败', 'error'); return; }
                    var c = cfg(); c.lock.images.push(data); c.lock.bgMode = 'upload'; save();
                    var sel = document.getElementById('cxcm-bgmode'); if (sel) sel.value = 'upload';
                    renderBgThumbs(); notify('背景已添加');
                });
            });
        });
        document.getElementById('cxcm-bgshuffle').addEventListener('click', function () { Lock.shuffle(); });
        var ntestBtn = document.getElementById('cxcm-ntest');
        if (ntestBtn) ntestBtn.addEventListener('click', function () {
            try {
                if (window.CXNotify && CXNotify._sendNow) CXNotify._sendNow();
            } catch (e) {}
        });
        var npermBtn = document.getElementById('cxcm-nperm');
        if (npermBtn) npermBtn.addEventListener('click', function () {
            if (!('Notification' in window)) { notify('此浏览器不支持系统通知', 'error'); return; }
            Notification.requestPermission().then(function (perm) {
                if (perm === 'granted') {
                    localStorage.setItem('notifEnabled', '1');
                    notify('系统通知已开启 ✦');
                } else {
                    notify('未授予通知权限，可稍后在浏览器设置里开启', 'error');
                }
                updateNotifPermUI();
            }).catch(function () { notify('请求通知权限失败', 'error'); });
        });

        document.getElementById('cxcm-start').addEventListener('click', Study.start);
        document.getElementById('cxcm-stop').addEventListener('click', Study.finishPrompt);
        document.getElementById('cxcm-lockbtn').addEventListener('click', function () { Lock.open(); });

        modal.querySelectorAll('[data-report]').forEach(function (b) {
            b.addEventListener('click', function () {
                modal.querySelectorAll('[data-report]').forEach(function (x) { x.classList.add('ghost'); });
                b.classList.remove('ghost');
                renderReport(b.dataset.report);
            });
        });

        // ---- 睡觉 ----
        var sleepSave = document.getElementById('cxcm-sleep-save');
        if (sleepSave) sleepSave.addEventListener('click', Sleep.save);
        var lsw = document.getElementById('cxcm-lullaby-sw');
        if (lsw) lsw.addEventListener('click', function () {
            var c = cfg(); c.sleep.lullabyOn = !c.sleep.lullabyOn; save();
            lsw.classList.toggle('on', c.sleep.lullabyOn);
            if (c.sleep.lullabyOn) Sleep.playLullaby(c.sleep.lullaby); else Sleep.stopLullaby();
        });
        var lsel = document.getElementById('cxcm-lullaby');
        if (lsel) lsel.addEventListener('change', function () { var c = cfg(); c.sleep.lullaby = lsel.value; save(); });
        var ltry = document.getElementById('cxcm-lullaby-try');
        if (ltry) ltry.addEventListener('click', function () { Sleep.playLullaby(document.getElementById('cxcm-lullaby').value); });
        var lstop = document.getElementById('cxcm-lullaby-stop');
        if (lstop) lstop.addEventListener('click', function () { Sleep.stopLullaby(); });
        modal.querySelectorAll('[data-sreport]').forEach(function (b) {
            b.addEventListener('click', function () {
                modal.querySelectorAll('[data-sreport]').forEach(function (x) { x.classList.add('ghost'); });
                b.classList.remove('ghost');
                Sleep.renderReport(b.dataset.sreport);
            });
        });

        // ---- 玩耍 ----
        var gm = document.getElementById('cxcm-game-mines');
        if (gm) gm.addEventListener('click', function () { Games.open('mines'); });
        var gb = document.getElementById('cxcm-game-boat');
        if (gb) gb.addEventListener('click', function () { Games.open('boat'); });
    }

    function pickFile(cb) {
        var inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'image/*';
        inp.addEventListener('change', function () { if (inp.files && inp.files[0]) cb(inp.files[0]); });
        inp.click();
    }

    /* ==================== 动态小人 ==================== */
    var Buddy = {
        el: null,
        mount: function () {
            var c = cfg(); if (!c) return;
            var show = c.buddy.inChat && c.buddy.image;
            var old = document.getElementById('cx-cm-buddy');
            if (old) old.remove();
            if (!show) return;
            var el = document.createElement('div');
            el.id = 'cx-cm-buddy';
            el.className = (c.buddy.collapsed ? 'small ' : '') + (c.buddy.float3d ? 'float3d' : '');
            el.innerHTML =
                '<img class="bd-img" src="' + c.buddy.image + '" alt="动态小人">' +
                '<div class="bd-say"></div>';
            el.style.setProperty('--bdscale', c.buddy.scale || 1);
            var scale = c.buddy.scale || 1;
            el.style.width = (96 * scale) + 'px';
            el.style.height = (120 * scale) + 'px';
            document.body.appendChild(el);
            this.el = el;

            var self = this;
            el.addEventListener('click', function () {
                el.classList.toggle('small');
                var cc = cfg(); cc.buddy.collapsed = el.classList.contains('small'); save();
                if (!el.classList.contains('small')) self.say(el);
            });
            if (c.buddy.float3d) this.enableTilt(el);
            this.speakLoop();
        },
        enableTilt: function (el) {
            var img = el.querySelector('.bd-img');
            if (!img) return;
            function tilt(dx, dy) {
                var rx = (-dy * 10).toFixed(1), ry = (dx * 12).toFixed(1);
                img.style.transform = 'perspective(400px) rotateX(' + rx + 'deg) rotateY(' + ry + 'deg) translateZ(6px)';
            }
            el.addEventListener('mousemove', function (e) {
                var r = el.getBoundingClientRect();
                tilt((e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5);
            });
            el.addEventListener('mouseleave', function () { img.style.transform = ''; });
            if (global.DeviceOrientationEvent) {
                global.addEventListener('deviceorientation', function (e) {
                    if (!document.getElementById('cx-cm-buddy')) return;
                    var gx = Math.max(-1, Math.min(1, (e.gamma || 0) / 35));
                    var gy = Math.max(-1, Math.min(1, ((e.beta || 0) - 45) / 35));
                    tilt(gx, gy);
                });
            }
        },
        say: function (targetEl, text) {
            var say = (targetEl || this.el) && (targetEl || this.el).querySelector('.bd-say');
            if (!say) { if (targetEl && targetEl.querySelector) { var d = document.createElement('div'); d.className = 'bd-say'; targetEl.appendChild(d); say = d; } }
            if (!say) return;
            say.textContent = text || pickQuote();
            say.classList.add('show');
            var t = say;
            clearTimeout(t._t);
            t._t = setTimeout(function () { t.classList.remove('show'); }, 4200);
        },
        speakLoop: function () {
            var self = this;
            clearInterval(this._loop);
            this._loop = setInterval(function () {
                var el = document.getElementById('cx-cm-buddy');
                if (!el) return;
                // 只在展开时偶尔主动说一句
                if (!el.classList.contains('small') && Math.random() < 0.25) self.say(el);
            }, 12000);
        }
    };

    /* ==================== 学习计时 ==================== */
    var Study = {
        timer: null, remain: 0, total: 0, running: false, task: '', startedAt: 0,
        start: function () {
            if (this.running) { notify('正在学习中，先结束本次', 'error'); return; }
            var c = cfg();
            var task = (document.getElementById('cxcm-task').value || '').trim() || '专注学习';
            var goal = Math.max(1, parseInt(document.getElementById('cxcm-goal').value, 10) || 25);
            c.study.lastGoal = goal; save();
            this.task = task; this.total = goal * 60; this.remain = this.total;
            this.startedAt = Date.now(); this.running = true;
            document.getElementById('cxcm-timerbox').style.display = 'block';
            document.getElementById('cxcm-tlabel').textContent = task;
            document.getElementById('cxcm-start').style.display = 'none';
            document.getElementById('cxcm-stop').style.display = '';
            document.getElementById('cxcm-lockbtn').style.display = '';
            var self = this;
            this.timer = setInterval(function () { self.tick(); }, 1000);
            this.update();
            notify('开始学习，加油！');
        },
        tick: function () {
            this.remain--;
            this.update();
            if (this.remain <= 0) {
                this.stopTimer();
                notify('时间到！本轮学习完成 🎉');
                this.finishPrompt();
            }
        },
        update: function () {
            var m = Math.max(0, Math.floor(this.remain / 60));
            var s = Math.max(0, this.remain % 60);
            var clk = document.getElementById('cxcm-clock');
            if (clk) clk.textContent = (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
            var bar = document.getElementById('cxcm-bar');
            if (bar) bar.style.width = Math.round((1 - this.remain / this.total) * 100) + '%';
        },
        stopTimer: function () {
            if (this.timer) clearInterval(this.timer);
            this.timer = null; this.running = false;
        },
        finishPrompt: function () {
            this.stopTimer();
            var self = this;
            var spent = Math.max(1, Math.round((Date.now() - this.startedAt) / 60000));
            // 用一个简单弹窗收集：心情 + 心得 + 图片
            var m = document.createElement('div');
            m.className = 'cx-cm-mask'; m.style.display = 'flex';
            m.innerHTML =
                '<div class="cx-cm-panel" style="max-width:400px">' +
                '  <div class="cx-cm-hd"><h3>完成学习</h3><button class="cx-cm-x" data-x>×</button></div>' +
                '  <div class="cx-cm-hint" style="margin-bottom:10px">本次「' + esc(self.task) + '」约 ' + spent + ' 分钟，记录一下吧</div>' +
                '  <div class="cx-cm-row"><label>心情</label>' +
                '    <select class="cx-cm-sel" id="cxcm-mood"><option value="😌">😌 平静</option><option value="😄">😄 充实</option><option value="😵">😵 好累</option><option value="🙂">🙂 还行</option></select></div>' +
                '  <textarea class="cx-cm-ta" id="cxcm-note" placeholder="写点心得…（可不填）"></textarea>' +
                '  <div class="cx-cm-row" style="margin-top:8px"><button class="cx-cm-btn ghost sm" id="cxcm-imgup">＋上传图片</button><span id="cxcm-imgcnt" style="font-size:11px;opacity:.6"></span></div>' +
                '  <div class="cx-cm-thumbs" id="cxcm-sessimgs"></div>' +
                '  <div class="cx-cm-row" style="margin-top:12px"><button class="cx-cm-btn block" id="cxcm-sess-save">保存记录</button></div>' +
                '</div>';
            document.body.appendChild(m);
            var imgs = [];
            m.querySelector('[data-x]').addEventListener('click', function () { m.remove(); self.resetUI(); });
            m.addEventListener('click', function (e) { if (e.target === m) { m.remove(); self.resetUI(); } });
            var renderImgs = function () {
                var box = m.querySelector('#cxcm-sessimgs'); box.innerHTML = '';
                imgs.forEach(function (d, i) {
                    var t = document.createElement('div'); t.className = 'cx-cm-thumb';
                    t.innerHTML = '<img src="' + d + '" style="width:100%;height:100%;object-fit:cover;border-radius:9px"><span class="rm">×</span>';
                    t.querySelector('.rm').addEventListener('click', function () { imgs.splice(i, 1); renderImgs(); });
                    box.appendChild(t);
                });
                m.querySelector('#cxcm-imgcnt').textContent = imgs.length ? ('已加 ' + imgs.length + ' 张') : '';
            };
            m.querySelector('#cxcm-imgup').addEventListener('click', function () {
                pickFile(function (file) { compressImage(file, function (d) { if (d) { imgs.push(d); renderImgs(); } }); });
            });
            m.querySelector('#cxcm-sess-save').addEventListener('click', function () {
                var c = cfg();
                var moodV = m.querySelector('#cxcm-mood').value;
                var noteV = m.querySelector('#cxcm-note').value.trim();
                c.study.sessions.unshift({
                    id: Date.now(), task: self.task, minutes: spent, ts: Date.now(),
                    mood: moodV, note: noteV, images: imgs
                });
                // 只保留最近 400 条，避免备份过大
                if (c.study.sessions.length > 400) c.study.sessions.length = 400;
                save();
                m.remove(); self.resetUI();
                renderSessions(); renderReport('week');
                notify('学习记录已保存 📚');
            });
            renderImgs();
        },
        resetUI: function () {
            var box = document.getElementById('cxcm-timerbox'); if (box) box.style.display = 'none';
            var a = document.getElementById('cxcm-start'); if (a) a.style.display = '';
            var b = document.getElementById('cxcm-stop'); if (b) b.style.display = 'none';
            var c = document.getElementById('cxcm-lockbtn'); if (c) c.style.display = 'none';
            this.task = ''; this.remain = 0; this.total = 0;
        }
    };

    /* ---------------- 记录列表 & 报告 ---------------- */
    function renderSessions() {
        var box = document.getElementById('cxcm-sessions'); if (!box) return;
        var c = cfg(); var list = c.study.sessions || [];
        var cnt = document.getElementById('cxcm-sess-count');
        if (cnt) cnt.textContent = list.length ? ('· ' + list.length + ' 次') : '';
        if (!list.length) { box.innerHTML = '<div class="cx-cm-empty">还没有记录，开始一次学习吧 ✨</div>'; return; }
        box.innerHTML = '';
        list.slice(0, 12).forEach(function (s) {
            var d = new Date(s.ts);
            var dateStr = (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
                ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
            var row = document.createElement('div'); row.className = 'cx-cm-sess';
            row.innerHTML =
                '<div class="ic">' + esc(s.mood || '📖') + '</div>' +
                '<div class="info"><b>' + esc(s.task || '学习') + '</b><span>' + dateStr +
                (s.note ? ' · ' + esc(s.note.slice(0, 16)) : '') + '</span></div>' +
                '<div class="mins">' + (s.minutes || 0) + '<span style="font-size:10px;opacity:.6">分</span></div>';
            box.appendChild(row);
        });
    }

    function renderReport(period) {
        var box = document.getElementById('cxcm-report'); if (!box) return;
        var c = cfg(); var sessions = c.study.sessions || [];
        var now = new Date();
        var labels = [], getRange = [];
        if (period === 'week') {
            var names = ['日', '一', '二', '三', '四', '五', '六'];
            for (var i = 6; i >= 0; i--) {
                var d = new Date(now); d.setDate(now.getDate() - i);
                labels.push(names[d.getDay()]);
                (function (dd) { getRange.push(function (s) { var x = new Date(s.ts); return x.toDateString() === dd.toDateString(); }); })(d);
            }
        } else if (period === 'month') {
            for (var w = 3; w >= 0; w--) {
                labels.push(w === 0 ? '本周' : (w + '周前'));
                (function (wk) {
                    getRange.push(function (s) {
                        var diff = (now - new Date(s.ts)) / 86400000;
                        return diff >= wk * 7 && diff < (wk + 1) * 7;
                    });
                })(w);
            }
        } else {
            for (var mo = 11; mo >= 0; mo--) {
                labels.push((mo + 1) + '月');
                (function (m) {
                    getRange.push(function (s) { var x = new Date(s.ts); return x.getMonth() === m && x.getFullYear() === now.getFullYear(); });
                })(mo);
            }
        }
        var vals = getRange.map(function (fn) {
            return sessions.filter(fn).reduce(function (sum, s) { return sum + (s.minutes || 0); }, 0);
        });
        var total = vals.reduce(function (a, b) { return a + b; }, 0);
        var activeDays = new Set();
        sessions.forEach(function (s) {
            var d = new Date(s.ts);
            if ((now - d) / 86400000 <= (period === 'week' ? 7 : period === 'month' ? 30 : 365)) activeDays.add(d.toDateString());
        });
        var max = Math.max.apply(null, vals.concat([1]));
        var avg = Math.round(total / Math.max(1, labels.length));
        var labelEl = document.getElementById('cxcm-report-label');
        if (labelEl) labelEl.textContent = period === 'week' ? '近 7 天' : period === 'month' ? '近 4 周' : '本年度';
        var html =
            '<div class="cx-cm-stat">' +
            '  <div><b>' + total + '</b><span>总分钟</span></div>' +
            '  <div><b>' + activeDays.size + '</b><span>学习天数</span></div>' +
            '  <div><b>' + avg + '</b><span>平均/' + (period === 'year' ? '月' : period === 'month' ? '周' : '天') + '</span></div>' +
            '</div>' +
            '<div class="cx-cm-chart">';
        vals.forEach(function (v, i) {
            var h = Math.max(2, Math.round(v / max * 100));
            html += '<div class="cx-cm-col"><div class="b" style="height:' + h + '%" title="' + v + ' 分钟"></div><div class="lb">' + labels[i] + '</div></div>';
        });
        html += '</div>';
        // 学习占比：有记录的天 / 区间天数
        var spanDays = period === 'week' ? 7 : period === 'month' ? 28 : 365;
        var ratio = Math.min(100, Math.round(activeDays.size / spanDays * 100));
        html += '<div class="cx-cm-hint">学习占比：约 ' + ratio + '%（' + activeDays.size + ' / ' + spanDays + ' 天有学习记录）</div>';
        box.innerHTML = html;
    }

    /* ==================== 专注锁屏 ==================== */
    var Lock = {
        el: null, timer: null, bgIndex: 0, opened: false,
        _fsAsked: false,
        // 专注锁屏保持竖屏：有全屏+方向锁就尝试锁定，不支持也不报错
        lockPortrait: function () {
            var self = this;
            try {
                var so = global.screen && global.screen.orientation;
                var tryLock = function () {
                    try {
                        if (so && so.lock) {
                            var r = so.lock('portrait');
                            if (r && typeof r.catch === 'function') r.catch(function () {});
                        }
                    } catch (e) {}
                };
                if (document.fullscreenElement) { tryLock(); return; }
                var de = document.documentElement;
                if (de && de.requestFullscreen) {
                    var p = de.requestFullscreen();
                    if (p && typeof p.then === 'function') {
                        p.then(function () { self._fsAsked = true; tryLock(); }).catch(function () {});
                    } else { tryLock(); }
                } else { tryLock(); }
            } catch (e) {}
        },
        unlockPortrait: function () {
            try {
                var so = global.screen && global.screen.orientation;
                if (so && so.unlock) so.unlock();
            } catch (e) {}
            try {
                if (document.fullscreenElement && document.exitFullscreen) {
                    var p = document.exitFullscreen();
                    if (p && typeof p.catch === 'function') p.catch(function () {});
                }
            } catch (e) {}
        },
        build: function () {
            if (this.el) return this.el;
            var el = document.createElement('div');
            el.id = 'cx-cm-lock';
            el.innerHTML =
                '<div class="lk-bg"></div><div class="lk-veil" style="position:absolute;inset:0;background:rgba(0,0,0,.28)"></div>' +
                '<button class="lk-exit">结束专注 ×</button>' +
                '<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">' +
                '  <div class="lk-date" style="font-size:14px;opacity:.75;margin-bottom:8px"></div>' +
                '  <div class="lk-clock"></div>' +
                '  <div class="lk-quote" style="font-size:18px;line-height:1.8;max-width:80%;margin-top:22px;text-shadow:0 2px 12px rgba(0,0,0,.6)"></div>' +
                '  <div class="lk-task" style="font-size:12px;opacity:.7;margin-top:16px"></div>' +
                '</div>' +
                '<div class="lk-buddy"><div class="bd-say"></div></div>' +
                '<div class="lk-tip">点击右下角小人，听一句鼓励 · 点右上角结束专注</div>';
            document.body.appendChild(el);
            this.el = el;
            var self = this;
            el.querySelector('.lk-exit').addEventListener('click', function () { self.close(); });
            return el;
        },
        open: function () {
            C.injectStyle();
            var c = cfg();
            // 关掉陪伴面板，避免盖在锁屏上
            try { if (modal && typeof hideModal === 'function') hideModal(modal); } catch (e) {}
            this.build();
            var el = this.el;
            el.classList.add('show');
            el.style.display = 'block';
            this.opened = true;
            // 专注锁屏保持竖屏：尽量锁定方向，失败也不影响竖屏布局
            this.lockPortrait();
            // 时钟样式
            var st = c.lock.clockStyle || 'digital';
            var clock = el.querySelector('.lk-clock');
            clock.className = 'lk-clock ' + st;
            if (st === 'analog') {
                clock.innerHTML =
                    '<div style="position:relative;width:200px;height:200px;border-radius:50%;border:3px solid rgba(255,255,255,.7);background:rgba(0,0,0,.2);margin:0 auto">' +
                    '<div class="hk-hand" style="position:absolute;width:5px;height:56px;background:#fff;left:calc(50% - 2.5px);top:44px;transform-origin:50% 56px;border-radius:3px"></div>' +
                    '<div class="mm-hand" style="position:absolute;width:4px;height:76px;background:#fff;left:calc(50% - 2px);top:24px;transform-origin:50% 76px;border-radius:3px"></div>' +
                    '<div class="ss-hand" style="position:absolute;width:2px;height:84px;background:#ff6a88;left:calc(50% - 1px);top:16px;transform-origin:50% 84px;border-radius:2px"></div>' +
                    '<div style="position:absolute;left:50%;top:50%;width:10px;height:10px;background:#fff;border-radius:50%;transform:translate(-50%,-50%)"></div>' +
                    '</div>';
            }
            // 背景
            this.applyBg(true);
            // 励志句
            var q = el.querySelector('.lk-quote');
            if (c.lock.showQuote === false) q.style.display = 'none';
            else { q.style.display = ''; q.textContent = '「' + pickQuote() + '」'; }
            // 任务
            var taskEl = el.querySelector('.lk-task');
            taskEl.textContent = Study.task ? ('专注中：' + Study.task) : '';
            taskEl.style.display = Study.task ? '' : 'none';
            // 动态小人
            var bd = el.querySelector('.lk-buddy');
            if (c.buddy.onLock && c.buddy.image) {
                bd.style.display = 'block';
                bd.innerHTML = '<img src="' + c.buddy.image + '" alt="小人"><div class="bd-say"></div>';
                var self2 = this;
                bd.addEventListener('click', function () { self2.sayBuddy(); });
            } else bd.style.display = 'none';
            this.tick();
            var self = this;
            this.timer = setInterval(function () { self.tick(); }, 1000);
        },
        applyBg: function (first) {
            var c = cfg(); var el = this.el; if (!el) return;
            var bg = el.querySelector('.lk-bg');
            var list = [];
            if (c.lock.bgMode === 'upload' && c.lock.images.length) list = c.lock.images;
            else list = Object.keys(BG_PRESETS).map(function (k) { return BG_PRESETS[k]; });
            if (!list.length) list = [BG_PRESETS.starry];
            if (first || !c.lock.random) this.bgIndex = 0;
            else this.bgIndex = (this.bgIndex + 1) % list.length;
            bg.style.backgroundImage = (list[this.bgIndex].indexOf('gradient') >= 0) ? list[this.bgIndex] : 'url("' + list[this.bgIndex] + '")';
            bg.style.backgroundSize = 'cover';
            bg.style.backgroundPosition = 'center';
        },
        shuffle: function () { if (this.opened) this.applyBg(false); else notify('进入锁屏后会随机切换背景'); },
        tick: function () {
            var el = this.el; if (!el || !this.opened) return;
            var c = cfg(); var st = c.lock.clockStyle || 'digital';
            var now = new Date();
            var hh = ('0' + now.getHours()).slice(-2), mm = ('0' + now.getMinutes()).slice(-2), ss = ('0' + now.getSeconds()).slice(-2);
            el.querySelector('.lk-date').textContent = now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 · 星期' + ['日','一','二','三','四','五','六'][now.getDay()];
            var clock = el.querySelector('.lk-clock');
            if (st === 'analog') {
                var h = (now.getHours() % 12) * 30 + now.getMinutes() * 0.5;
                var m = now.getMinutes() * 6;
                var s = now.getSeconds() * 6;
                var hk = clock.querySelector('.hk-hand'), mk = clock.querySelector('.mm-hand'), sk = clock.querySelector('.ss-hand');
                if (hk) hk.style.transform = 'rotate(' + h + 'deg)';
                if (mk) mk.style.transform = 'rotate(' + m + 'deg)';
                if (sk) sk.style.transform = 'rotate(' + s + 'deg)';
            } else if (st === 'minimal') {
                clock.textContent = hh + ':' + mm;
                clock.style.fontSize = '84px'; clock.style.fontWeight = '200';
            } else if (st === 'classic') {
                clock.textContent = hh + ':' + mm + ':' + ss;
                clock.style.fontSize = '62px'; clock.style.fontWeight = '600';
            } else {
                clock.textContent = hh + ':' + mm + ':' + ss;
                clock.style.fontSize = '78px'; clock.style.fontWeight = '800';
            }
            // 随机换背景（每 30 秒）
            if (c.lock.random && now.getSeconds() === 0) this.applyBg(false);
            // 偶尔换励志句
            if (c.lock.showQuote !== false && Math.random() < 0.01) {
                el.querySelector('.lk-quote').textContent = '「' + pickQuote() + '」';
            }
        },
        sayBuddy: function () {
            var el = this.el; if (!el) return;
            var say = el.querySelector('.lk-buddy .bd-say');
            if (!say) return;
            say.textContent = pickQuote();
            say.classList.add('show');
            clearTimeout(say._t);
            say._t = setTimeout(function () { say.classList.remove('show'); }, 4200);
        },
        close: function () {
            if (this.timer) clearInterval(this.timer);
            this.timer = null; this.opened = false;
            if (this.el) this.el.style.display = 'none';
            this.unlockPortrait();
        }
    };

    /* ==================== 消息改写重发 ==================== */
    var MsgEdit = {
        editingId: null,
        // 给收到的梦角消息加「改写」按钮
        decorate: function () {
            var container = typeof DOMElements !== 'undefined' && DOMElements.chatContainer
                ? DOMElements.chatContainer : document.getElementById('chat-container');
            if (!container) return;
            var wrappers = container.querySelectorAll('.message-wrapper.received');
            wrappers.forEach(function (w) {
                if (w.querySelector('.cx-cm-editbtn')) return;
                var bubble = w.querySelector('.message');
                if (!bubble) return;
                bubble.style.position = 'relative';
                var btn = document.createElement('button');
                btn.className = 'cx-cm-editbtn';
                btn.title = '改写这条消息';
                btn.innerHTML = '✎';
                (function (id) {
                    btn.addEventListener('click', function (e) { e.stopPropagation(); MsgEdit.openEditor(id); });
                })(w.dataset.msgId || w.dataset.id);
                bubble.appendChild(btn);
            });
        },
        openEditor: function (id) {
            var self = this;
            var msg = null;
            try { msg = (typeof messages !== 'undefined') ? messages.find(function (m) { return String(m.id) === String(id); }) : null; } catch (e) {}
            if (!msg || typeof msg.text !== 'string') { notify('这条消息无法改写', 'error'); return; }
            this.editingId = id;
            var m = document.createElement('div');
            m.id = 'cx-cm-editmask';
            m.className = 'on';
            m.innerHTML =
                '<div class="eb"><h3>修改这条消息</h3>' +
                '  <div style="font-size:11px;opacity:.6;margin-bottom:8px">改好后点下面的「确认修改」按钮保存，梦角之后就会按新内容显示</div>' +
                '  <textarea id="cxcm-edittext">' + esc(msg.text) + '</textarea>' +
                '  <div class="acts">' +
                '    <button class="cx-cm-btn ghost sm" id="cxcm-editcancel">取消</button>' +
                '    <button class="cx-cm-btn sm" id="cxcm-editsend">确认修改 ✓</button>' +
                '  </div>' +
                '</div>';
            document.body.appendChild(m);
            m.querySelector('#cxcm-editcancel').addEventListener('click', function () { m.remove(); });
            m.addEventListener('click', function (e) { if (e.target === m) m.remove(); });
            var _ta = m.querySelector('#cxcm-edittext');
            try { _ta.focus(); _ta.setSelectionRange(_ta.value.length, _ta.value.length); } catch (e) {}
            function _doSave() {
                var newText = m.querySelector('#cxcm-edittext').value.trim();
                if (!newText) { notify('内容不能为空', 'error'); return; }
                var ok = self.resend(id, newText);
                if (ok !== false) m.remove();
            }
            m.querySelector('#cxcm-editsend').addEventListener('click', _doSave);
            // Ctrl/Cmd + Enter 也能确认
            _ta.addEventListener('keydown', function (e) {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); _doSave(); }
            });
        },
        resend: function (id, newText) {
            try {
                var idx = -1;
                if (typeof messages !== 'undefined') idx = messages.findIndex(function (x) { return String(x.id) === String(id); });
                if (idx < 0) { notify('原消息未找到', 'error'); return false; }
                var old = messages[idx];
                // 改写后直接采用用户输入的文本；人设语气只在生成回复时应用，渲染不会再二次改写
                old.text = newText;
                if (typeof renderMessages === 'function') renderMessages(true);
                save();
                notify('已确认修改 ✓');
                return true;
            } catch (e) { notify('修改失败，请重试', 'error'); return false; }
        }
    };

    /* ==================== 睡觉模块 ==================== */
    var Sleep = {
        audio: null, audioTimer: null,
        // 用 Web Audio 合成轻柔入眠音
        playLullaby: function (type) {
            this.stopLullaby();
            try {
                var AC = global.AudioContext || global.webkitAudioContext;
                if (!AC) { notify('当前浏览器不支持音频', 'error'); return; }
                var ctx = new AC();
                var master = ctx.createGain();
                master.gain.value = 0.0; master.connect(ctx.destination);
                master.gain.linearRampToValueAtTime(0.12, ctx.currentTime + 2);
                var self = this;
                var nodes = [];

                if (type === 'rain' || type === 'waves') {
                    // 柔和噪声 + 缓慢起伏
                    var buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
                    var data = buf.getChannelData(0);
                    for (var i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (type === 'waves' ? 0.4 : 0.25);
                    var src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
                    var filt = ctx.createBiquadFilter();
                    filt.type = type === 'waves' ? 'lowpass' : 'bandpass';
                    filt.frequency.value = type === 'waves' ? 500 : 1400;
                    var g = ctx.createGain(); g.gain.value = 0.5;
                    src.connect(filt); filt.connect(g); g.connect(master); src.start();
                    nodes.push(src);
                    // 起伏 LFO
                    var lfo = ctx.createOscillator(); lfo.frequency.value = type === 'waves' ? 0.15 : 0.08;
                    var lfoG = ctx.createGain(); lfoG.gain.value = 0.3;
                    lfo.connect(lfoG); lfoG.connect(g.gain); lfo.start(); nodes.push(lfo);
                } else {
                    // 夜曲 / 钢琴：缓慢琶音
                    var notes = type === 'piano' ? [261.6, 329.6, 392, 523.3, 392, 329.6] : [220, 277.2, 329.6, 440, 329.6, 277.2];
                    var idx = 0;
                    var timer = setInterval(function () {
                        try {
                            var f = notes[idx % notes.length]; idx++;
                            var o = ctx.createOscillator(); var gn = ctx.createGain();
                            o.type = type === 'piano' ? 'triangle' : 'sine';
                            o.frequency.value = f;
                            gn.gain.setValueAtTime(0.0001, ctx.currentTime);
                            gn.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.1);
                            gn.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 2.2);
                            o.connect(gn); gn.connect(master); o.start(); o.stop(ctx.currentTime + 2.3);
                        } catch (e) {}
                    }, 1800);
                    self.audioTimer = timer;
                }
                this.audio = { ctx: ctx, master: master, nodes: nodes };
                notify('入眠小曲已播放 🎵');
            } catch (e) { notify('播放失败', 'error'); }
        },
        stopLullaby: function () {
            if (this.audioTimer) { clearInterval(this.audioTimer); this.audioTimer = null; }
            if (this.audio) {
                try {
                    var a = this.audio;
                    a.nodes.forEach(function (n) { try { n.stop(); } catch (e) {} });
                    a.master.gain.value = 0;
                    setTimeout(function () { try { a.ctx.close(); } catch (e) {} }, 300);
                } catch (e) {}
                this.audio = null;
            }
        },
        save: function () {
            var bed = document.getElementById('cxcm-bed').value;
            var wake = document.getElementById('cxcm-wake').value;
            var quality = parseInt(document.getElementById('cxcm-quality').value, 10);
            var dream = document.getElementById('cxcm-dream').value.trim();
            function toMin(t) { var p = t.split(':'); return parseInt(p[0],10)*60 + parseInt(p[1],10); }
            var mins = toMin(wake) - toMin(bed);
            if (mins <= 0) mins += 1440; // 跨午夜
            if (mins > 1080) mins = 480; // 异常值兜底
            var c = cfg();
            c.sleep.records.unshift({ id: Date.now(), date: Date.now(), bed: bed, wake: wake, minutes: mins, quality: quality, dream: dream });
            if (c.sleep.records.length > 400) c.sleep.records.length = 400;
            save();
            document.getElementById('cxcm-dream').value = '';
            Sleep.renderList(); Sleep.renderReport('week');
            notify('睡眠记录已保存 🌙');
        },
        renderList: function () {
            var box = document.getElementById('cxcm-sleep-list'); if (!box) return;
            var c = cfg(); var list = c.sleep.records || [];
            var cnt = document.getElementById('cxcm-sleep-count');
            if (cnt) cnt.textContent = list.length ? ('· ' + list.length + ' 次') : '';
            if (!list.length) { box.innerHTML = '<div class="cx-cm-empty">还没有睡眠记录 🌙</div>'; return; }
            var faces = { 5:'😴',4:'😌',3:'😐',2:'😕',1:'😵' };
            box.innerHTML = '';
            list.slice(0, 12).forEach(function (s) {
                var d = new Date(s.date);
                var hrs = Math.floor(s.minutes/60), mnt = s.minutes%60;
                var row = document.createElement('div'); row.className = 'cx-cm-sess';
                row.innerHTML =
                    '<div class="ic">' + (faces[s.quality]||'😌') + '</div>' +
                    '<div class="info"><b>' + (d.getMonth()+1) + '/' + d.getDate() + ' · ' + s.bed + ' → ' + s.wake + '</b>' +
                    '<span>' + (s.dream ? esc(s.dream.slice(0,18)) : '睡得' + s.quality + '分') + '</span></div>' +
                    '<div class="mins">' + hrs + 'h' + (mnt<10?'0':'') + mnt + '</div>';
                box.appendChild(row);
            });
        },
        renderReport: function (period) {
            var box = document.getElementById('cxcm-sleep-report'); if (!box) return;
            var c = cfg(); var recs = c.sleep.records || [];
            var now = new Date(); var labels = [], filters = [];
            if (period === 'week') {
                var names = ['日','一','二','三','四','五','六'];
                for (var i=6;i>=0;i--){ var d=new Date(now); d.setDate(now.getDate()-i); labels.push(names[d.getDay()]);
                    (function(dd){filters.push(function(s){return new Date(s.date).toDateString()===dd.toDateString();});})(d); }
            } else if (period === 'month') {
                for (var w=3;w>=0;w--){ labels.push(w===0?'本周':(w+'周前'));
                    (function(wk){filters.push(function(s){var df=(now-new Date(s.date))/86400000;return df>=wk*7&&df<(wk+1)*7;});})(w); }
            } else {
                for (var mo=0;mo<12;mo++){ labels.push((mo+1)+'月');
                    (function(m){filters.push(function(s){var x=new Date(s.date);return x.getMonth()===m&&x.getFullYear()===now.getFullYear();});})(mo); }
            }
            var vals = filters.map(function(fn){ return recs.filter(fn).reduce(function(a,s){return a+s.minutes;},0)/60; });
            var avgQ = recs.length ? (recs.reduce(function(a,s){return a+s.quality;},0)/recs.length) : 0;
            var totalH = Math.round(recs.filter(function(s){return (now-new Date(s.date))/86400000 <= (period==='week'?7:period==='month'?30:365);}).reduce(function(a,s){return a+s.minutes;},0)/60);
            var avgH = vals.length ? (vals.reduce(function(a,b){return a+b;},0)/vals.length) : 0;
            var max = Math.max.apply(null, vals.concat([1]));
            var html = '<div class="cx-cm-stat">' +
                '<div><b>' + totalH + 'h</b><span>总时长</span></div>' +
                '<div><b>' + avgH.toFixed(1) + 'h</b><span>平均/' + (period==='year'?'月':'次') + '</span></div>' +
                '<div><b>' + (avgQ?avgQ.toFixed(1):'—') + '</b><span>平均质量</span></div></div><div class="cx-cm-chart">';
            vals.forEach(function(v,i){ var h=Math.max(2,Math.round(v/max*100));
                html += '<div class="cx-cm-col"><div class="b" style="height:'+h+'%" title="'+v.toFixed(1)+'h"></div><div class="lb">'+labels[i]+'</div></div>'; });
            html += '</div>';
            box.innerHTML = html;
        }
    };

    /* ==================== 玩耍：小游戏 ==================== */
    var Games = {
        gameEl: null,
        open: function (name) { if (name === 'mines') this.mines(); else this.boat(); },
        hint: function (text) { Buddy.say(null, text); notify(text); },
        close: function () { if (this.gameEl) this.gameEl.classList.remove('on'); if (this._boatTimer) clearInterval(this._boatTimer); },
        buildGame: function (title) {
            if (!this.gameEl) {
                this.gameEl = document.createElement('div');
                this.gameEl.className = 'cx-cm-game';
                document.body.appendChild(this.gameEl);
            }
            var el = this.gameEl;
            el.innerHTML = '<div class="cx-cm-game-hd"><h3>' + title + '</h3><button class="gx">×</button></div><div class="cx-cm-game-body"></div>' +
                '<div class="cx-cm-gametip"></div>' +
                '<button class="cx-cm-btn ghost sm cx-cm-game-hintbtn" style="margin-top:10px">小人提示玩法</button>';
            var self = this;
            el.querySelector('.gx').addEventListener('click', function () { self.close(); });
            el.querySelector('.cx-cm-game-hintbtn').addEventListener('click', function () {
                var tip = el.querySelector('.cx-cm-gametip').getAttribute('data-hint');
                self.hint(tip || '点开格子，避开地雷就行啦～');
            });
            el.classList.add('on');
            return el;
        },
        // ---- 扫雷 ----
        mines: function () {
            var self = this;
            var el = this.buildGame('扫雷');
            var body = el.querySelector('.cx-cm-game-body');
            var tip = el.querySelector('.cx-cm-gametip');
            tip.setAttribute('data-hint', '规则：点格子翻开，数字代表周围 8 格有几颗雷。翻开所有安全格就赢！长按格子可以插旗标记。先点角落更容易开局。');
            tip.textContent = '翻开了所有安全格就获胜 · 小心别点到雷';
            var cols = 9, rows = 9, mineCount = 10;
            var board = [], opened = 0, flagged = false, dead = false;
            for (var r=0;r<rows;r++){ board[r]=[]; for(var c2=0;c2<cols;c2++) board[r][c2]={mine:false,open:false,flag:false,n:0}; }
            // 放雷
            var placed=0;
            while(placed<mineCount){ var rr=Math.floor(Math.random()*rows), cc=Math.floor(Math.random()*cols);
                if(!board[rr][cc].mine){board[rr][cc].mine=true;placed++;} }
            for(var r2=0;r2<rows;r2++)for(var c3=0;c3<cols;c3++){
                if(board[r2][c3].mine)continue; var n=0;
                for(var dr=-1;dr<=1;dr++)for(var dc=-1;dc<=1;dc++){
                    var nr=r2+dr,nc=c3+dc; if(nr>=0&&nr<rows&&nc>=0&&nc<cols&&board[nr][nc].mine)n++; }
                board[r2][c3].n=n; }
            var grid = document.createElement('div'); grid.className='cx-cm-mines';
            grid.style.gridTemplateColumns='repeat('+cols+', 30px)';
            var status = document.createElement('div'); status.style.cssText='font-size:13px;margin-bottom:6px;opacity:.85';
            body.appendChild(status); body.appendChild(grid);
            var cells=[];
            function draw(){
                grid.innerHTML=''; cells=[];
                for(var r=0;r<rows;r++){ cells[r]=[]; for(var c=0;c<cols;c++){
                    (function(rr,cc){
                        var b=document.createElement('div'); b.className='cx-cm-cell'+(board[rr][cc].open?' open':'')+(board[rr][cc].flag?' flag':'')+(board[rr][cc].open&&board[rr][cc].mine&&dead?' boom':'');
                        if(board[rr][cc].open){ b.innerHTML = board[rr][cc].mine?'雷':(board[rr][cc].n||''); }
                        else if(board[rr][cc].flag){ b.innerHTML='<span class="cx-cm-flag-shape"></span>'; }
                        b.addEventListener('click',function(){ reveal(rr,cc); });
                        var longT=null;
                        b.addEventListener('touchstart',function(){ longT=setTimeout(function(){ toggleFlag(rr,cc); },450); });
                        b.addEventListener('touchend',function(){ clearTimeout(longT); });
                        b.addEventListener('contextmenu',function(e){e.preventDefault();toggleFlag(rr,cc);});
                        grid.appendChild(b); cells[rr][cc]=b;
                    })(r,c); } }
                status.textContent = dead ? '踩到雷了！点右上角×再来一局' : (opened===rows*cols-mineCount ? '全部排除，你赢了！' : '已翻开 '+opened+' / '+(rows*cols-mineCount));
            }
            function reveal(r,c){
                if(dead)return; var cell=board[r][c]; if(cell.open||cell.flag)return;
                if(cell.mine){ dead=true; draw(); self.hint('哎呀踩到雷啦～下次先点没把握的角落，慢慢排除。'); recordPlay('mines',0); return; }
                var stack=[[r,c]];
                while(stack.length){ var p=stack.pop(), pr=p[0],pc=p[1],cc=board[pr][pc];
                    if(cc.open||cc.flag||cc.mine)continue; cc.open=true; opened++;
                    if(cc.n===0){ for(var dr=-1;dr<=1;dr++)for(var dc=-1;dc<=1;dc++){
                        var nr=pr+dr,nc=pc+dc; if(nr>=0&&nr<rows&&nc>=0&&nc<cols&&!board[nr][nc].open&&!board[nr][nc].mine)stack.push([nr,nc]); } } }
                draw();
                if(opened===rows*cols-mineCount){ self.hint('太棒了，全排除了！🎉'); recordPlay('mines',1); }
            }
            function toggleFlag(r,c){ var cell=board[r][c]; if(cell.open)return; cell.flag=!cell.flag; draw(); }
            draw();
        },
        // ---- 划船 ----
        boat: function () {
            var self=this;
            var el=this.buildGame('划船');
            var body=el.querySelector('.cx-cm-game-body');
            var tip=el.querySelector('.cx-cm-gametip');
            tip.setAttribute('data-hint','玩法：点左边 ← 和右边 → 控制小船左右移动，躲开从上往下漂来的石头，撑得越久分数越高！');
            tip.textContent='左右移动躲开障碍，撑得越久越高分';
            var wrap=document.createElement('div'); wrap.className='cx-cm-boat-wrap';
            var boat=document.createElement('div'); boat.className='cx-cm-boat';
            boat.innerHTML='<div class="cx-cm-boat-shape"><div class="mast"></div><div class="sail"></div><div class="hull"></div></div>';
            wrap.appendChild(boat); body.appendChild(wrap);
            var ctrl=document.createElement('div'); ctrl.className='cx-cm-boat-ctrl';
            var left=document.createElement('button'); left.textContent='←';
            var right=document.createElement('button'); right.textContent='→';
            ctrl.appendChild(left); ctrl.appendChild(right); body.appendChild(ctrl);
            var scoreEl=document.createElement('div'); scoreEl.style.cssText='font-size:15px;font-weight:800;margin-top:10px;color:#ffd76a';
            body.insertBefore(scoreEl, wrap);
            var pos=50, score=0, obs=[], alive=true, tickN=0;
            function move(dir){ pos+=dir; pos=Math.max(4,Math.min(92,pos)); boat.style.left=pos+'%'; }
            left.addEventListener('click',function(){move(-8);});
            right.addEventListener('click',function(){move(8);});
            global.addEventListener('keydown',function k(e){ if(!el.classList.contains('on'))return; if(e.key==='ArrowLeft')move(-8); if(e.key==='ArrowRight')move(8); });
            function spawn(){ var o=document.createElement('div'); o.className='cx-cm-obstacle';
                o.innerHTML='<div class="cx-cm-rock-shape"></div>';
                o.style.left=(6+Math.random()*84)+'%'; o.style.top='-30px'; wrap.appendChild(o); obs.push({el:o,x:parseFloat(o.style.left),y:-30}); }
            this._boatTimer=setInterval(function(){
                if(!el.classList.contains('on')){clearInterval(self._boatTimer);return;}
                if(!alive)return; tickN++;
                if(tickN%18===0)spawn();
                score+=1; scoreEl.textContent='得分 '+score;
                for(var i=obs.length-1;i>=0;i--){ var ob=obs[i]; ob.y+=2.6; ob.el.style.top=ob.y+'px';
                    if(ob.y>250){ ob.el.remove(); obs.splice(i,1); continue; }
                    if(ob.y>210&&ob.y<250&&Math.abs(ob.x-pos)<9){ alive=false; ob.el.innerHTML='<div style="font-size:15px;font-weight:800;color:#ff6a88">撞</div>';
                        self.hint('撞到石头啦！盯着石头落下的方向提前躲开～'); recordPlay('boat',score);
                        setTimeout(function(){ scoreEl.textContent+=' · 游戏结束'; },100); return; } }
            },50);
        }
    };
    function recordPlay(game, score) {
        try {
            var c = cfg();
            c.play.plays.unshift({ id: Date.now(), game: game, ts: Date.now(), score: score });
            if (c.play.plays.length > 200) c.play.plays.length = 200;
            if (game === 'boat' && score > (c.play.boatBest||0)) c.play.boatBest = score;
            save();
            renderPlayList();
        } catch (e) {}
    }
    function renderPlayList() {
        var box = document.getElementById('cxcm-play-list'); if (!box) return;
        var c = cfg(); var list = c.play.plays || [];
        var cnt = document.getElementById('cxcm-play-count');
        if (cnt) cnt.textContent = list.length ? ('· ' + list.length + ' 次') : '';
        if (!list.length) { box.innerHTML = '<div class="cx-cm-empty">还没玩过，来一局吧 🎮</div>'; return; }
        box.innerHTML='';
        list.slice(0,10).forEach(function(p){
            var d=new Date(p.ts);
            var name=p.game==='mines'?'扫雷':'划船';
            var row=document.createElement('div'); row.className='cx-cm-sess';
            row.innerHTML='<div class="ic">'+(p.game==='mines'?'💣':'🚣')+'</div>'+
                '<div class="info"><b>'+name+'</b><span>'+(d.getMonth()+1)+'/'+d.getDate()+' '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)+'</span></div>'+
                '<div class="mins">'+(p.game==='boat'?p.score:(p.score?'胜':'—'))+'</div>';
            box.appendChild(row);
        });
    }

    /* ==================== 启动 ==================== */
    function bootstrap() {
        C.injectStyle();
        // 入口注入（设置面板可能延迟渲染，多试几次）
        var tries = 0;
        var t = setInterval(function () {
            addMenuEntry();
            if (++tries > 40) clearInterval(t);
        }, 300);
        addMenuEntry();

        // 动态小人：登录进主界面后再挂载
        var tries2 = 0;
        var t2 = setInterval(function () {
            Buddy.mount();
            if (++tries2 > 60) clearInterval(t2);
        }, 500);
        Buddy.mount();

        // 消息改写按钮：随消息变化自动补按钮
        var t3 = setInterval(function () { MsgEdit.decorate(); }, 800);
        MsgEdit.decorate();

        // 每 60 秒刷新报告（若面板开着）
        setInterval(function () { var box = document.getElementById('cxcm-report'); if (box && modal && modal.style.display === 'flex') renderReport('week'); }, 60000);
    }

    // 导出
    global.Companion = {
        open: open,
        cfg: cfg,
        pickQuote: pickQuote,
        buddy: Buddy,
        lock: Lock,
        study: Study,
        sleep: Sleep,
        games: Games,
        renderReport: renderReport
    };
    bootstrap();
})(window);


/* ================================================================
 * 消息提醒弹窗 + 自动消息（梦角主动找你）
 * ---------------------------------------------------------------
 *  1) 新消息弹窗：页面不在聊天界面（开了别的弹窗/在朋友圈/页面在后台）时，
 *     梦角发来消息会在顶部弹出提醒卡片，点一下回到聊天；
 *     页面前台且正在看聊天时不打扰（直接看气泡）。
 *  2) 后台/离开时也自动发消息：页面开着（哪怕在后台）时，每隔 15~35 分钟
 *     梦角会按当前时间主动发一句；如果页面被完全关掉，下次打开时会按离开
 *     时长补发 1~3 条“你不在时发来的消息”，并弹窗提示。
 *  3) 系统通知：若已在设置里开启通知权限，页面在后台时同步弹手机系统通知。
 *  开关：setings.cxCompanion.notify { popup, auto }。存储：随设置/备份。
 * ================================================================ */
(function (global) {
    'use strict';

    var PRESENCE_KEY = 'cx_notify_last_seen';
    var POLL_MS = 400;
    var AUTO_MIN = 10, AUTO_MAX = 24;     // 分钟
    var BOOT_AT = Date.now();
    var seenIds = {};
    var unread = [];
    var popEl = null, popTimer = null, popMsg = null;
    var nextAutoAt = 0;
    var catchupStarted = false;
    var booted = false;

    var AUTO_POOL = {
        morning: [
            '早呀，今天也要顺顺利利的。', '醒来啦？记得吃早饭。', '新的一天，我陪你一起开始。', '早，昨晚睡得好吗？',
            '起床啦，别赖太久哦。', '早上好，窗外的光应该很好吧。', '洗漱完了吗？先喝杯温水。', '今天想先做什么呀？',
            '早餐别对付，热乎的最好。', '出门前看看天气，别穿少了。', '早呀，今天也有人在惦记你。', '昨晚做的梦还记得吗？',
            '新的一天，先深呼吸一下。', '慢一点没关系，今天才开始。', '路上注意安全。', '早上好，今天的你也会很棒。',
            '睡醒了吗？眼睛先别盯太久屏幕。', '今天有什么安排，跟我说说？', '今天也给自己留一口好吃的。', '早，闹钟响了几遍才起来的？',
            '记得带伞，别嫌麻烦。', '早安，愿你今天顺心。', '从一杯热饮开始今天吧。', '今天也要好好吃午饭，别拖太晚。',
            '醒了吗？我在这儿等你。', '早呀，昨晚有没有踢被子。', '今天穿舒服点的鞋，路才走得轻松。', '新的一天，慢慢来就好。',
            '早上好，想听听你的声音。', '早，今天也要被温柔以待。'
        ],
        noon: [
            '中午啦，吃饭了吗？', '到饭点了，别饿着自己。', '午休一会儿吧，下午才有精神。', '中午好呀，想吃什么？',
            '饭要吃热的，别总将就。', '吃完走两步，别立刻坐下。', '中午好，上午累不累？', '记得喝水，别到口渴才想起。',
            '想跟你说说午饭吃了什么。', '午休的时候把手机放远一点吧。', '中午了，眼睛也歇一歇。', '今天中午吃面还是吃饭？',
            '吃完饭别马上躺下，稍微坐会儿。', '中午好呀，阳光正好。', '忙了一上午，辛苦了。', '吃饭的时候别刷太多消息，慢慢吃。',
            '要不要睡二十分钟？', '中午的风应该很舒服吧。', '到点了，先放下手里的事吃饭。', '下午还要继续吗？先补充点力气。',
            '中午好，给你留了一句问候。', '别只吃零食，好好吃一顿。', '上午的事先放下，吃饭要紧。', '中午记得喝口热的，暖胃。',
            '吃完休息会儿，我陪着你。', '今天中午想不想吃点甜的？', '中午了，肩膀放松一下。', '忙到忘了时间的话，我提醒你。',
            '中午好，愿下午顺顺利利。', '吃饱了才有力气想我。'
        ],
        afternoon: [
            '下午好呀，在忙什么？', '喝口水，歇一会儿吧。', '累了就靠一会儿，我在这儿。', '今天过得怎么样呀？',
            '下午容易犯困，起来走走吧。', '眼睛酸不酸？看看远处。', '忙不完的事，也分一点给明天。', '下午好，给你递一把椅子。',
            '坐久了记得伸个懒腰。', '这会儿在做什么呢？', '下午的太阳是不是有点晒？', '吃点水果吧，补点糖分。',
            '有什么烦心事，可以跟我说。', '做得挺好的，别急着否定自己。', '下午好，记得到点喝水。', '困了就眯五分钟，不丢人。',
            '事情一件一件来，来得及。', '天气怎么样？我这边想着你。', '下午的节奏，慢一点也没关系。', '要不要休息十分钟，陪我聊会儿？',
            '刚刚看到好看的云，想给你也看看。', '下午好，你的消息我一直都在等。', '别一直低着头，脖子会疼。', '今天已经做得很不错了。',
            '泡杯茶或者咖啡，犒劳一下自己。', '忙的时候也别忘了吃饭。', '下午好，离下班又近了一点。', '有什么事卡住了吗？说出来会轻一点。',
            '歇口气，剩下的慢慢来。', '下午好，今天也辛苦你啦。'
        ],
        evening: [
            '晚上好，今天累不累？', '回来啦，想跟我说说今天吗？', '吃点热的，别委屈自己。', '忙完了吗？我等你很久了。',
            '晚上好呀，今天过得顺吗？', '晚饭吃了吗？别又凑合。', '到家就好，先把包放下歇会儿。', '今天的辛苦，到此为止啦。',
            '晚上风凉，记得添件衣服。', '想吃什么？我陪你决定。', '晚上好，今天有没有开心的小事？', '洗个热水澡，放松一下。',
            '今天也在好好生活呀。', '坐了一天吧，起来活动一下。', '晚上好，想听你讲今天发生的事。', '不开心的事，说给我听听。',
            '晚饭别吃太晚，胃会不舒服。', '今天有想我吗？', '忙完了就早点回来，我在这儿。', '晚上好，灯亮着就好。',
            '吃点水果，别只吃外卖。', '今天已经很努力了。', '晚饭后散散步吧，吹吹风。', '晚上好，慢慢吃饭，别急。',
            '今天有没有好好喝水？', '不管今天怎么样，我都站你这边。', '晚上好，房间收拾一下心也会松一点。', '想看的剧，今晚可以看一集。',
            '今天辛苦了，早点坐下来休息。', '晚上好，我陪你到睡前。'
        ],
        night: [
            '还没睡呀？我陪你一会儿。', '夜深了，别熬太晚。', '这么晚还不睡，在想什么？', '早点休息，明天见。',
            '手机放下吧，眼睛该休息了。', '今天的事明天再说，先睡。', '夜里凉，盖好被子。', '睡不着的话，我陪你聊两句。',
            '别熬了，好不好？', '晚安，做个好梦。', '这么晚了，明天还要早起呢。', '睡前别看太多消息，会越看越清醒。',
            '夜深了，把灯调暗一点。', '今天已经很辛苦了，睡吧。', '还没困吗？数羊也行，我陪你。', '明天的事，交给明天的你。',
            '晚安呀，梦里也要开开心心的。', '这么晚，是不是又舍不得睡？', '喝口温水，然后去睡吧。', '晚安。',
            '手机充上电，你也去充电。', '夜里安安静静的，适合好好睡一觉。', '别担心，明天醒来我还在。', '晚安，愿一觉到天亮。',
            '再刷五分钟就睡，说好了。', '被子裹好，别着凉。', '今天到此为止，晚安。', '想听我说明天见吗？明天见。',
            '睡吧，我会在明天早晨等你。', '夜深了，晚安，好梦。'
        ]
    };

    function cfg() {
        try { return (window.Companion && Companion.cfg) ? Companion.cfg() : null; } catch (e) { return null; }
    }
    function isOn(k) {
        var c = cfg();
        if (!c) return false;
        if (!c.notify) return true;
        return c.notify[k] !== false;
    }
    function partnerName() {
        try { return (typeof settings !== 'undefined' && settings && settings.partnerName) ? settings.partnerName : '梦角'; }
        catch (e) { return '梦角'; }
    }
    function esc(x) {
        return String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function previewText(m) {
        if (!m) return '';
        if (m.type === 'image' || m.type === 'sticker' || m.type === 'emoji') return '[表情]';
        var t = String(m.text || '').replace(/\s+/g, ' ').trim();
        return t.length > 64 ? t.slice(0, 64) + '…' : t;
    }
    function slotKey(date) {
        var h = (date || new Date()).getHours();
        return h >= 5 && h < 11 ? 'morning'
            : h >= 11 && h < 14 ? 'noon'
            : h >= 14 && h < 18 ? 'afternoon'
            : h >= 18 && h < 23 ? 'evening'
            : 'night';
    }
    function pickAutoText(date) {
        var pool = AUTO_POOL[slotKey(date)];
        // 自定义日常消息
        try {
            var nc = (cfg() && cfg().notify) || {};
            var customs = Array.isArray(nc.custom) ? nc.custom.filter(function (x) { return x && String(x).trim(); }) : [];
            if (customs.length) {
                if (nc.autoCustomOnly) pool = customs;
                else if (Math.random() < 0.5) pool = customs;
            }
        } catch (e) {}
        var last = '';
        try { last = localStorage.getItem('cx_notify_last_text') || ''; } catch (e) {}
        var recent = [];
        try { recent = JSON.parse(localStorage.getItem('cx_notify_recent') || '[]') || []; } catch (e) { recent = []; }
        var rest = pool.filter(function (t) { return t !== last && recent.indexOf(t) < 0; });
        if (!rest.length) rest = pool.filter(function (t) { return t !== last; });
        if (!rest.length) rest = pool;
        var text = rest[Math.floor(Math.random() * rest.length)];
        try { localStorage.setItem('cx_notify_last_text', text); } catch (e) {}
        try {
            recent.push(text);
            while (recent.length > 8) recent.shift();
            localStorage.setItem('cx_notify_recent', JSON.stringify(recent));
        } catch (e) {}
        try { if (typeof window.cxApplyPersonaTone === 'function') text = window.cxApplyPersonaTone(text); } catch (e) {}
        return text;
    }

    /* ---------------- 样式 ---------------- */
    function injectStyle() {
        if (document.getElementById('cx-notice-style')) return;
        var st = document.createElement('style');
        st.id = 'cx-notice-style';
        st.textContent = [
            '#cx-notice-pop{position:fixed;left:10px;right:10px;top:calc(10px + env(safe-area-inset-top,0px));z-index:100004;max-width:520px;margin:0 auto;display:flex;gap:10px;align-items:flex-start;padding:12px 12px 12px 12px;border-radius:16px;background:var(--secondary-bg,#fff);color:var(--text-primary,#111);border:1px solid var(--border-color,rgba(0,0,0,.1));box-shadow:0 12px 36px rgba(0,0,0,.22);cursor:pointer;transform:translateY(-160%);opacity:0;pointer-events:none;transition:transform .3s cubic-bezier(.34,1.35,.64,1),opacity .25s}',
            '#cx-notice-pop.show{transform:translateY(0);opacity:1;pointer-events:auto}',
            '#cx-notice-pop .n-av{width:38px;height:38px;border-radius:50%;flex:none;overflow:hidden;background:var(--accent-color,#7c6cff);color:#fff;display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:700}',
            '#cx-notice-pop .n-av img{width:100%;height:100%;object-fit:cover;display:block}',
            '#cx-notice-pop .n-body{flex:1;min-width:0}',
            '#cx-notice-pop .n-top{display:flex;align-items:center;gap:6px;font-size:12.5px;line-height:1.2}',
            '#cx-notice-pop .n-top b{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60%}',
            '#cx-notice-pop .n-top span{font-size:10.5px;color:var(--text-secondary,#888);flex:none}',
            '#cx-notice-pop .n-text{margin-top:4px;font-size:13px;line-height:1.55;color:var(--text-primary,#111);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}',
            '#cx-notice-pop .n-x{flex:none;width:22px;height:22px;border-radius:50%;border:none;background:transparent;color:var(--text-secondary,#888);font-size:16px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}',
            '#cx-notice-pop .n-x:active{background:rgba(128,128,128,.15)}'
        ].join('');
        document.head.appendChild(st);
    }

    /* ---------------- 顶部弹窗 ---------------- */
    function ensurePop() {
        if (popEl && document.body.contains(popEl)) return popEl;
        injectStyle();
        popEl = document.createElement('div');
        popEl.id = 'cx-notice-pop';
        popEl.setAttribute('role', 'alert');
        popEl.innerHTML = '<div class="n-av"></div>' +
            '<div class="n-body"><div class="n-top"><b></b><span>刚刚</span></div><div class="n-text"></div></div>' +
            '<button class="n-x" aria-label="关闭">×</button>';
        document.body.appendChild(popEl);
        popEl.addEventListener('click', function (e) {
            if (e.target && e.target.classList && e.target.classList.contains('n-x')) { hidePop(); return; }
            hidePop(); focusChat();
        });
        return popEl;
    }
    function avatarHtml() {
        var src = '';
        try {
            var img = document.querySelector('#partner-avatar img');
            if (img && img.src) src = img.src;
            else {
                var bg = document.querySelector('#partner-avatar');
                if (bg) { var bi = getComputedStyle(bg).backgroundImage; var m = bi && bi.match(/url\(["']?(.*?)["']?\)/); if (m) src = m[1]; }
            }
        } catch (e) {}
        if (src) return '<img src="' + src.replace(/"/g, '&quot;') + '" alt="">';
        var n = partnerName();
        return esc(n ? n.charAt(0) : '梦');
    }
    function showPop(msg, count) {
        if (!isOn('popup')) return;
        // 锁屏专注中不弹，避免打断
        try {
            var lk = document.getElementById('cx-cm-lock');
            if (lk && getComputedStyle(lk).display !== 'none') return;
        } catch (e) {}
        if (document.hidden) return;
        var el = ensurePop();
        var name = partnerName();
        el.querySelector('.n-av').innerHTML = avatarHtml();
        el.querySelector('.n-top b').textContent = count > 1 ? (name + ' 发来 ' + count + ' 条消息') : name;
        el.querySelector('.n-text').textContent = previewText(msg) || '给你发来一条新消息';
        popMsg = msg;
        el.classList.add('show');
        clearTimeout(popTimer);
        popTimer = setTimeout(hidePop, count > 1 ? 8000 : 6000);
    }
    function hidePop() {
        if (!popEl) return;
        clearTimeout(popTimer);
        popEl.classList.remove('show');
    }
    function focusChat() {
        try {
            var mods = document.querySelectorAll('.modal');
            for (var i = 0; i < mods.length; i++) {
                var el = mods[i];
                if (getComputedStyle(el).display === 'none') continue;
                if (typeof hideModal === 'function') hideModal(el); else el.style.display = 'none';
            }
            var masks = document.querySelectorAll('.cx-cm-mask, .cx-moments-mask');
            for (var j = 0; j < masks.length; j++) if (getComputedStyle(masks[j]).display !== 'none') masks[j].style.display = 'none';
            var mm = document.getElementById('cx-moments-modal');
            if (mm) mm.style.display = 'none';
            var chat = document.getElementById('chat-container');
            if (chat) { chat.scrollTop = chat.scrollHeight; }
        } catch (e) {}
    }

    /* ---------------- 判断是否不在聊天界面 ---------------- */
    function chatBlocked() {
        try {
            if (document.hidden) return true;
            var mods = document.querySelectorAll('.modal');
            for (var i = 0; i < mods.length; i++) {
                var el = mods[i];
                if (getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden') return true;
            }
            var masks = document.querySelectorAll('.cx-cm-mask');
            for (var j = 0; j < masks.length; j++) {
                if (getComputedStyle(masks[j]).display !== 'none') return true;
            }
            var mm = document.getElementById('cx-moments-modal');
            if (mm && getComputedStyle(mm).display !== 'none') return true;
            var lk = document.getElementById('cx-cm-lock');
            if (lk && getComputedStyle(lk).display !== 'none') return 'lock';
            if (document.querySelector('.cx-cm-game.on')) return true;
            var splash = document.getElementById('splash-declaration');
            if (splash && splash.style.display !== 'none' && !splash.classList.contains('splash-fade-out')) return true;
            var welcome = document.getElementById('welcome-animation');
            if (welcome && welcome.style.display !== 'none' && !welcome.classList.contains('hidden')) return true;
            var chat = document.getElementById('chat-container');
            if (!chat) return true;
            if (getComputedStyle(chat).display === 'none') return true;
        } catch (e) {}
        return false;
    }

    function sysNotify(msg) {
        try {
            if (typeof window._sendPartnerNotification === 'function') {
                window._sendPartnerNotification(partnerName(), previewText(msg) || '[新消息]');
            }
        } catch (e) {}
    }

    /* ---------------- 收到新消息 ---------------- */
    function handleIncoming(msg) {
        if (!isOn('popup')) return;
        if (document.hidden) {
            unread.push(msg);
            sysNotify(msg);
            return;
        }
        var blocked = chatBlocked();
        if (blocked === 'lock') return;
        if (blocked) showPop(msg, 1);
    }

    /* ---------------- 自动发消息 ---------------- */
    function appReady() {
        try {
            if (typeof messages === 'undefined') return false;
            var splash = document.getElementById('splash-declaration');
            if (splash && splash.style.display !== 'none' && !splash.classList.contains('splash-fade-out')) return false;
            var welcome = document.getElementById('welcome-animation');
            if (welcome && welcome.style.display !== 'none' && !welcome.classList.contains('hidden')) return false;
            return !!document.getElementById('chat-container');
        } catch (e) { return false; }
    }

    function addPartnerMessage(text, ts) {
        try {
            if (typeof addMessage !== 'function') return null;
            var msg = {
                id: Date.now() + Math.floor(Math.random() * 900) + 1,
                sender: partnerName(),
                text: text,
                timestamp: new Date(ts || Date.now()),
                status: 'received',
                favorited: false,
                note: null,
                type: 'normal'
            };
            addMessage(msg);
            try {
                if (typeof saveData === 'function') { var p = saveData(); if (p && p.catch) p.catch(function () {}); }
            } catch (e) {}
            try { if (typeof playSound === 'function') playSound('message'); } catch (e) {}
            return msg;
        } catch (e) { return null; }
    }

    var NEXT_KEY = 'cx_notify_next_auto';
    var LAST_AUTO_KEY = 'cx_notify_last_auto_ts';
    function readNext() {
        try { return parseInt(localStorage.getItem(NEXT_KEY) || '0', 10) || 0; } catch (e) { return 0; }
    }
    function writeNext(v) {
        try { localStorage.setItem(NEXT_KEY, String(v)); } catch (e) {}
    }
    function readLastAuto() {
        try { return parseInt(localStorage.getItem(LAST_AUTO_KEY) || '0', 10) || 0; } catch (e) { return 0; }
    }
    function writeLastAuto(ts) {
        try { localStorage.setItem(LAST_AUTO_KEY, String(ts || Date.now())); } catch (e) {}
    }
    // first: 首次启动时更快来一条（1~3 分钟），之后按 10~24 分钟
    // 两次主动消息之间至少隔 15 分钟，避免刷新/回来时连续发
    function scheduleAuto(first) {
        var ms = first
            ? (1 + Math.random() * 2) * 60000
            : (AUTO_MIN + Math.floor(Math.random() * (AUTO_MAX - AUTO_MIN + 1))) * 60000;
        var base = Date.now();
        var lastTs = readLastAuto();
        if (lastTs && base < lastTs + 15 * 60000) base = lastTs + 15 * 60000;
        nextAutoAt = base + ms;
        writeNext(nextAutoAt);
    }
    function planAuto() {
        if (!nextAutoAt) nextAutoAt = readNext();
        if (!nextAutoAt) scheduleAuto(true);
    }
    function pollAuto() {
        if (!booted) return;
        if (!nextAutoAt) {
            nextAutoAt = readNext();
            if (!nextAutoAt) { scheduleAuto(true); return; }
        }
        if (Date.now() < nextAutoAt) return;
        // 时间到了：没准备好就等下一轮，不重置时间
        if (!appReady()) return;
        if (!isOn('auto')) { scheduleAuto(false); return; }
        var lastTs = readLastAuto();
        if (lastTs && Date.now() - lastTs < 14 * 60000) { scheduleAuto(false); return; }
        var text = pickAutoText(new Date());
        var m = addPartnerMessage(text);
        writeLastAuto(Date.now());
        scheduleAuto(false);
        if (m) {
            try { m.__cxShown = true; } catch (e) {}
            showPop(m, 1);
        }
    }

    /* ---------------- 离开期间补发消息 ---------------- */
    function touchSeen() {
        try { localStorage.setItem(PRESENCE_KEY, String(Date.now())); } catch (e) {}
    }
    function waitReady(cb) {
        var n = 0;
        (function chk() {
            if (appReady() && typeof messages !== 'undefined' && messages) {
                setTimeout(cb, 600);
                return;
            }
            if (n++ < 300) setTimeout(chk, 400);
        })();
    }
    function maybeCatchUp(lastSeen) {
        if (catchupStarted) return;
        catchupStarted = true;
        if (!lastSeen || !isOn('auto')) return;
        var now = Date.now();
        var gap = now - lastSeen;
        if (gap < 15 * 60000) return;
        var lastAuto = readLastAuto();
        if (lastAuto && now - lastAuto < 15 * 60000) { scheduleAuto(false); return; }
        var count = gap >= 10 * 3600000 ? 4 : gap >= 3 * 3600000 ? 2 : 1;
        waitReady(function () {
            if (!isOn('auto')) return;
            var made = [];
            var usedSlots = {};
            for (var i = 0; i < count; i++) {
                var t = lastSeen + gap * (i + 1) / (count + 1) + (Math.random() * 8 - 4) * 60000;
                t = Math.max(lastSeen + 60000, Math.min(t, now - 60000));
                var d = new Date(t);
                var sk = slotKey(d);
                if (usedSlots[sk]) continue; // 同一时段只补一条，避免连续几条都说“中午/下午”
                usedSlots[sk] = 1;
                var text = pickAutoText(d);
                var m = addPartnerMessage(text, t);
                if (m) made.push(m);
            }
            if (!made.length) return;
            writeLastAuto(now);
            scheduleAuto(false);
            var latest = made[made.length - 1];
            if (document.hidden) { unread = unread.concat(made); sysNotify(latest); return; }
            var blocked = chatBlocked();
            if (blocked && blocked !== 'lock') showPop(latest, made.length);
            else if (!blocked) showPop(latest, made.length);
        });
    }

    /* ---------------- 轮询新消息 ---------------- */
    var lastLen = 0;
    function pollMessages() {
        try {
            if (typeof messages === 'undefined' || !Array.isArray(messages)) return;
            var arr = messages;
            var start = arr.length >= lastLen ? lastLen : 0;
            lastLen = arr.length;
            for (var i = start; i < arr.length; i++) {
                var m = arr[i];
                if (!m) continue;
                var key = (m.id != null) ? String(m.id) : (String(m.timestamp) + '|' + i);
                if (seenIds[key]) continue;
                seenIds[key] = 1;
                var ts = m.timestamp ? new Date(m.timestamp).getTime() : 0;
                var incoming = m.sender !== 'user' && m.sender !== 'system' && m.sender != null;
                if (incoming && !m.__cxShown && ts >= BOOT_AT - 2000) handleIncoming(m);
            }
        } catch (e) {}
    }

    /* ---------------- 启动 ---------------- */
    function boot() {
        if (booted) return;
        booted = true;
        injectStyle();
        var lastSeen = 0;
        try { lastSeen = parseInt(localStorage.getItem(PRESENCE_KEY) || '0', 10) || 0; } catch (e) {}
        touchSeen();
        maybeCatchUp(lastSeen);
        planAuto();
        if (!nextAutoAt) scheduleAuto(true);
        pollMessages();
        setInterval(pollMessages, POLL_MS);
        setInterval(pollAuto, 30000);
        setInterval(function () { if (!document.hidden) touchSeen(); }, 15000);
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                touchSeen();
            } else {
                touchSeen();
                if (unread.length) {
                    var n = unread.length, latest = unread[unread.length - 1];
                    unread = [];
                    setTimeout(function () { showPop(latest, n); }, 250);
                }
                setTimeout(pollAuto, 1200);
            }
        });
        global.addEventListener('pagehide', touchSeen);
        global.addEventListener('beforeunload', touchSeen);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXNotify = {
        showPop: showPop,
        hidePop: hidePop,
        _pollAuto: pollAuto,
        _pollMessages: pollMessages,
        _setNextAuto: function (at) { nextAutoAt = at; },
        _sendNow: function (text) { var m = addPartnerMessage(text || pickAutoText(new Date())); if (m) { try { m.__cxShown = true; } catch (e) {} showPop(m, 1); } return !!m; },
        _cfg: cfg
    };
})(window);


/* ================================================================
 * 冰晶气泡（对话气泡皮肤）
 * ---------------------------------------------------------------
 * 在「设置 → 外观 → 气泡样式」追加一个「冰晶玻璃」选项。
 * 气泡为半透明冰蓝玻璃质感：白色高光描边 + 外发光 + 左上冰晶 +
 * 角落小圆球（对方在右下、自己在左下）。
 * 选择状态保存在 settings.bubbleStyle = 'ice'，随设置/备份自动迁移。
 * ================================================================ */
(function (global) {
    'use strict';

    function ensureStyle() {
        if (document.getElementById('cx-ice-bubble-style')) return;
        var st = document.createElement('style');
        st.id = 'cx-ice-bubble-style';
        st.textContent = [
            /* 气泡本体：清掉各主题的底色与圆角，换成冰蓝玻璃 */
            '.chat-container .message.ice{',
            '  position:relative !important;',
            '  overflow:visible !important;',
            '  padding:11px 18px 12px !important;',
            '  border-radius:15px 15px 15px 5px !important;',
            '  color:#123a55 !important;',
            '  background:linear-gradient(155deg, rgba(236,249,255,.96) 0%, rgba(196,229,249,.94) 46%, rgba(157,204,237,.93) 100%) !important;',
            '  border:1.5px solid rgba(255,255,255,.92) !important;',
            '  box-shadow:inset 0 1px 0 rgba(255,255,255,.98), inset 0 -8px 14px rgba(84,146,200,.22), inset 0 0 0 1px rgba(175,219,247,.55), 0 5px 16px rgba(70,140,205,.35), 0 0 16px rgba(150,215,255,.5) !important;',
            '  text-shadow:0 1px 0 rgba(255,255,255,.55);',
            '}',
            'html[data-theme="dark"] .chat-container .message.ice{',
            '  color:#0e344f !important;',
            '  background:linear-gradient(155deg, rgba(226,245,255,.96) 0%, rgba(182,221,247,.94) 46%, rgba(141,193,232,.93) 100%) !important;',
            '}',
            '.chat-container .message.ice.message-sent{',
            '  border-radius:15px 15px 5px 15px !important;',
            '  background:linear-gradient(155deg, rgba(228,247,255,.96) 0%, rgba(184,224,249,.94) 48%, rgba(142,195,234,.93) 100%) !important;',
            '}',
            /* 玻璃反光 */
            '.chat-container .message.ice::before{',
            '  content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none; z-index:0;',
            '  background:radial-gradient(120% 85% at 14% 0%, rgba(255,255,255,.95) 0%, rgba(255,255,255,.42) 24%, transparent 56%), linear-gradient(105deg, transparent 58%, rgba(255,255,255,.38) 72%, transparent 86%), linear-gradient(0deg, rgba(120,180,225,.22) 0 2px, transparent 2px);',
            '}',
            '.chat-container .message.ice > div{position:relative; z-index:1;}',
            /* 冰晶（左上角） */
            '.chat-container .message.ice .ice-shard{',
            '  position:absolute; pointer-events:none; z-index:2;',
            '}',
            '.chat-container .message.ice .ice-shard.s1{',
            '  left:10px; top:-8px; width:36px; height:14px;',
            '  background:linear-gradient(105deg,#ffffff 0%,#e2f5ff 40%,#8ec9ee 100%);',
            '  clip-path:polygon(0 74%, 22% 0, 44% 52%, 100% 6%, 72% 68%, 34% 100%);',
            '  filter:drop-shadow(0 1px 2px rgba(70,140,200,.45));',
            '  transform:rotate(-16deg);',
            '}',
            '.chat-container .message.ice .ice-shard.s2{',
            '  left:32px; top:-6px; width:24px; height:11px; opacity:.92;',
            '  background:linear-gradient(105deg,#f7fcff 0%,#c6e8fb 48%,#79b9e3 100%);',
            '  clip-path:polygon(0 78%, 30% 0, 58% 48%, 100% 10%, 74% 80%, 36% 100%);',
            '  filter:drop-shadow(0 1px 2px rgba(70,140,200,.35));',
            '  transform:rotate(-4deg);',
            '}',
            /* 小圆球（带小眼睛） */
            '.chat-container .message.ice .ice-ball{',
            '  position:absolute; right:-7px; bottom:-5px; width:21px; height:21px; border-radius:50%; pointer-events:none; z-index:3;',
            '  background:',
            '    radial-gradient(circle at 64% 48%, rgba(27,66,96,.95) 0 1.4px, transparent 2.2px),',
            '    radial-gradient(circle at 39% 48%, rgba(27,66,96,.95) 0 1.4px, transparent 2.2px),',
            '    radial-gradient(circle at 32% 26%, #ffffff 0%, #e8f7ff 34%, #b6dcf5 68%, #7fb4d9 100%);',
            '  box-shadow:0 0 0 1.5px rgba(255,255,255,.92), 0 3px 7px rgba(60,125,185,.4), inset 0 -2px 4px rgba(90,150,200,.35);',
            '  animation:cxIceBob 3.6s ease-in-out infinite;',
            '}',
            '.message-wrapper.sent .message.ice .ice-ball{right:auto; left:-7px;}',
            '@keyframes cxIceBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-1.5px)}}',
            '@media (prefers-reduced-motion: reduce){.chat-container .message.ice .ice-ball{animation:none}}',
            /* 图片/表情纯图消息保持无气泡，不装饰 */
            '.chat-container .message.ice.message-image-bubble-none::before{display:none !important;}',
            /* 选择项小预览色块 */
            '.cx-ice-swatch{width:22px; height:22px; flex:none; border-radius:7px; border:1.5px solid #fff; background:linear-gradient(155deg,#eaf8ff,#9fd1f2 55%,#7db6dd); box-shadow:inset 0 1px 0 #fff, 0 1px 4px rgba(70,140,205,.35);}'
        ].join('\n');
        document.head.appendChild(st);
    }

    /* 给气泡补上冰晶和小圆球（消息重绘后自动补） */
    function decorate(root) {
        var scope = root || document;
        var nodes = scope.querySelectorAll('.chat-container .message.ice:not(.message-image-bubble-none)');
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            if (el.querySelector(':scope > .ice-ball')) continue;
            var s1 = document.createElement('span'); s1.className = 'ice-shard s1';
            var s2 = document.createElement('span'); s2.className = 'ice-shard s2';
            var ball = document.createElement('span'); ball.className = 'ice-ball';
            el.appendChild(s1); el.appendChild(s2); el.appendChild(ball);
        }
    }

    var mo = null;
    function watchChat() {
        if (mo) return;
        var chat = document.getElementById('chat-container') || document.body;
        if (!chat || typeof MutationObserver === 'undefined') return;
        mo = new MutationObserver(function () { decorate(); });
        mo.observe(chat, { childList: true, subtree: true });
    }

    /* 在「设置 → 外观 → 气泡样式」里追加选项 */
    function addOption() {
        var list = document.querySelector('#appearance-panel-bubble .settings-item-list');
        if (!list || list.querySelector('[data-bubble-style="ice"]')) return;
        var item = document.createElement('div');
        item.className = 'settings-item';
        item.setAttribute('data-bubble-style', 'ice');
        item.style.cssText = 'justify-content:center;grid-column:1 / -1;';
        item.innerHTML = '<span class="cx-ice-swatch"></span><span>冰晶玻璃</span>';
        item.addEventListener('click', function () {
            try {
                if (typeof settings !== 'undefined' && settings) {
                    settings.bubbleStyle = 'ice';
                    if (typeof saveData === 'function') { var p = saveData(); if (p && p.catch) p.catch(function () {}); }
                }
                document.querySelectorAll('[data-bubble-style]').forEach(function (x) {
                    x.classList.toggle('active', x.getAttribute('data-bubble-style') === 'ice');
                });
                if (typeof renderMessages === 'function') renderMessages(true);
                decorate();
                if (typeof showNotification === 'function') showNotification('气泡样式已切换为冰晶玻璃', 'success');
            } catch (e) {}
        });
        list.appendChild(item);
        if (typeof settings !== 'undefined' && settings && settings.bubbleStyle === 'ice') item.classList.add('active');
    }

    /* 原有四个选项点击后也重绘一次，切换即时生效 */
    function hookOriginal() {
        var panel = document.getElementById('appearance-panel-bubble');
        if (!panel || panel.__cxIceHooked) return;
        panel.__cxIceHooked = true;
        panel.addEventListener('click', function (e) {
            var t = e.target && e.target.closest ? e.target.closest('[data-bubble-style]') : null;
            if (!t) return;
            var val = t.getAttribute('data-bubble-style');
            if (val === 'ice') return;
            setTimeout(function () {
                if (typeof renderMessages === 'function') renderMessages(true);
                decorate();
            }, 60);
        }, true);
    }

    function init() {
        ensureStyle();
        addOption();
        hookOriginal();
        watchChat();
        decorate();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 300); });
    else setTimeout(init, 300);
    setTimeout(init, 1500);

    global.CXIceBubble = { refresh: decorate };
})(window);
