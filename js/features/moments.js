/**
 * moments.js —— 私密朋友圈 / 梦角动态墙
 * ---------------------------------------------------------------
 * 功能：发布图文动态、表情/表情包、点赞、评论、修改内容、删除、导出。
 *       梦角会根据动态内容自动点赞+评论；你评论后，梦角会依据你评论的内容回复。
 * 存储：localforage，键名走 getStorageKey('moments')，即
 *       APP_PREFIX + SESSION_ID + '_moments'
 *       => 自动被本站全量备份（backup-engine.js）打包，导入时随会话 ID 重映射。
 * 隔离：所有样式前缀 cx-moments，避免与用户自定义全局 CSS 冲突。
 * 依赖：config.js(APP_PREFIX)、state.js(SESSION_ID/settings)、core.js(getStorageKey)、
 *       utils.js(showNotification)、localforage、Font Awesome。
 */
(function (global) {
    'use strict';

    var STORE_KEY = 'moments';
    var MAX_IMAGES = 9;
    var MAX_IMG_BYTES = 50 * 1024 * 1024;    // 原图放宽到 50MB，存入前会自动压缩
    var MAX_VIDEOS = 3;
    var MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 视频较大，放宽到 20MB；仍存本地、随备份走
    var MAX_IMG_SIDE = 2560;                 // 压缩后最长边（像素）
    var IMG_TARGET_CHARS = 2.4 * 1024 * 1024; // 单张压缩后 dataURL 字符上限（约 1.8MB 文件）
    var IMG_QUALITY_START = 0.86;
    var IMG_QUALITY_MIN = 0.55;
    var IMG_KEEP_BYTES = 700 * 1024;         // 不超过 700KB 的小图直接保留原图

    var posts = [];          // 当前动态列表
    var filter = 'all';      // all | me | partner
    var initialized = false;
    var postsLoaded = false; // 是否已从存储读过，防止未打开朋友圈时导出把空数组写回

    /* ---------------- 工具 ---------------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /* ---------------- 图片压缩：放宽原图限制，控制落盘体积 ---------------- */
    function readFileAsDataURL(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function (ev) { resolve(ev.target.result); };
            reader.onerror = function () { reject(new Error('读取文件失败')); };
            reader.readAsDataURL(file);
        });
    }

    function loadImageFile(file) {
        return new Promise(function (resolve, reject) {
            var url = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () { resolve({ img: img, url: url }); };
            img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
            img.src = url;
        });
    }

    function canvasToJpeg(cv, quality) {
        var c2 = document.createElement('canvas');
        c2.width = cv.width; c2.height = cv.height;
        var x = c2.getContext('2d');
        x.fillStyle = '#ffffff'; // 透明区域铺白，避免 JPEG 变黑块
        x.fillRect(0, 0, c2.width, c2.height);
        x.drawImage(cv, 0, 0);
        return { canvas: c2, data: c2.toDataURL('image/jpeg', quality) };
    }

    // 把用户选择的图片压到可稳定保存的大小；失败时抛出带中文说明的错误
    function compressImageFile(file) {
        if (!file) return Promise.reject(new Error('空文件'));
        var type = String(file.type || '');
        if (!/^image\//i.test(type)) return Promise.reject(new Error('不是图片文件'));
        // GIF 动图不重编码，避免丢动画
        if (/gif/i.test(type)) {
            if (file.size > 15 * 1024 * 1024) return Promise.reject(new Error('GIF 动图过大（>15MB）'));
            return readFileAsDataURL(file);
        }
        // 小图直接用原图，不损失画质
        if (file.size <= IMG_KEEP_BYTES) return readFileAsDataURL(file);
        return loadImageFile(file).then(function (loaded) {
            var img = loaded.img;
            var w = img.naturalWidth || img.width || 1;
            var h = img.naturalHeight || img.height || 1;
            var keepAlpha = /png|webp|avif|svg/i.test(type);
            var scale = Math.min(1, MAX_IMG_SIDE / Math.max(w, h));
            if (file.size <= 1.2 * 1024 * 1024 && scale === 1) {
                URL.revokeObjectURL(loaded.url);
                return readFileAsDataURL(file);
            }
            var tw = Math.max(1, Math.round(w * scale));
            var th = Math.max(1, Math.round(h * scale));
            try {
                var src = document.createElement('canvas');
                src.width = tw; src.height = th;
                var sctx = src.getContext('2d');
                sctx.imageSmoothingEnabled = true;
                sctx.imageSmoothingQuality = 'high';
                sctx.drawImage(img, 0, 0, tw, th);

                var out = '';
                if (keepAlpha) {
                    try {
                        var webp = src.toDataURL('image/webp', IMG_QUALITY_START);
                        if (webp.indexOf('data:image/webp') === 0 && webp.length <= IMG_TARGET_CHARS) out = webp;
                    } catch (ew) { out = ''; }
                }
                var workCv = src;
                if (!out) {
                    var q = IMG_QUALITY_START;
                    var j = canvasToJpeg(src, q);
                    out = j.data; workCv = j.canvas;
                    while (out.length > IMG_TARGET_CHARS && q > IMG_QUALITY_MIN) {
                        q = Math.max(IMG_QUALITY_MIN, Math.round((q - 0.08) * 100) / 100);
                        out = workCv.toDataURL('image/jpeg', q);
                    }
                }
                var guard = 0;
                while (out.length > IMG_TARGET_CHARS && Math.max(workCv.width, workCv.height) > 1280 && guard < 5) {
                    guard++;
                    var nw = Math.max(1, Math.round(workCv.width * 0.8));
                    var nh = Math.max(1, Math.round(workCv.height * 0.8));
                    var cv2 = document.createElement('canvas');
                    cv2.width = nw; cv2.height = nh;
                    var x2 = cv2.getContext('2d');
                    x2.imageSmoothingEnabled = true;
                    x2.imageSmoothingQuality = 'high';
                    x2.drawImage(workCv, 0, 0, nw, nh);
                    workCv = cv2;
                    out = workCv.toDataURL('image/jpeg', 0.78);
                }
                return out;
            } finally {
                URL.revokeObjectURL(loaded.url);
            }
        }).catch(function (err) {
            // 浏览器无法解码的格式（如部分 HEIC）：体积不大时直接使用原图
            if (file && file.size <= 12 * 1024 * 1024) return readFileAsDataURL(file);
            throw new Error('图片格式无法读取，请换成 JPG/PNG 再试');
        });
    }
    global.__cxCompressImage = compressImageFile;

    function key() {
        if (typeof getStorageKey === 'function') return getStorageKey(STORE_KEY);
        return (global.APP_PREFIX || 'CHAT_APP_V3_') +
            (global.SESSION_ID || '') + '_' + STORE_KEY;
    }

    function nameOf(author) {
        try {
            if (author === 'me') return (typeof settings !== 'undefined' && settings.myName) || '我';
            return (typeof settings !== 'undefined' && settings.partnerName) || '梦角';
        } catch (e) { return author === 'me' ? '我' : '梦角'; }
    }

    function avatarOf(author) {
        // 头像在本站存于 localforage，且 DOM 上实时渲染，直接读 DOM 最可靠
        try {
            var sel = author === 'me' ? '#my-avatar img' : '#partner-avatar img';
            var el = document.querySelector(sel);
            if (el && el.getAttribute('src')) return el.getAttribute('src');
        } catch (e) { /* ignore */ }
        return '';
    }

    function avatarHtml(author) {
        var src = avatarOf(author);
        var name = nameOf(author);
        if (src) {
            return '<img class="cx-moments-avatar" src="' + esc(src) + '" alt="' + esc(name) + '">';
        }
        return '<div class="cx-moments-avatar cx-moments-avatar-ph">' + esc(name.slice(0, 1)) + '</div>';
    }

    function uid() {
        return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    }

    function pick(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    /* ---- 朋友圈卡片颜色：我 / 梦角各一个，可自定义；存 localStorage，随备份走 ---- */
    var COLOR_ME_KEY = 'cx_moment_color_me';
    var COLOR_PARTNER_KEY = 'cx_moment_color_partner';
    function lsColorGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsColorSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function lsColorDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
    function momentColor(author) {
        return String(lsColorGet(author === 'me' ? COLOR_ME_KEY : COLOR_PARTNER_KEY, '') || '').trim();
    }
    function hexIsDark(hex) {
        var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
        if (!m) return false;
        var h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
        return (0.299 * r + 0.587 * g + 0.114 * b) < 150;
    }
    // 根据作者取色，返回可直接写进 style 的字符串；深色底自动切换浅色文字
    function postStyleFor(author) {
        var bg = momentColor(author);
        if (!bg) return '';
        var s = 'background:' + bg + ';';
        if (hexIsDark(bg)) {
            s += 'color:#fff;--text-primary:#fff;--text-secondary:rgba(255,255,255,.78);' +
                 '--border-color:rgba(255,255,255,.28);--secondary-bg:rgba(0,0,0,.12);';
        }
        return s;
    }

    function fmtTime(ts) {
        var d = new Date(ts);
        var now = new Date();
        var diff = (now - d) / 1000;
        if (diff < 60) return '刚刚';
        if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
        if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
        if (diff < 172800) return '昨天';
        return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }

    function notify(msg, type) {
        if (typeof showNotification === 'function') showNotification(msg, type || 'info');
    }

    // 若启用了自定义人设，则按人设语气改写文本
    function toneText(s) {
        try {
            if (typeof global.cxApplyPersonaTone === 'function') return global.cxApplyPersonaTone(s);
        } catch (e) {}
        return s;
    }

    /* ---------------- 梦角回复引擎（依据内容匹配） ---------------- */
    var EMOJIS = ['😊', '😍', '🥰', '😘', '🤗', '🥺', '😭', '😂', '😆', '🤔',
        '😴', '😌', '😋', '🍰', '🍓', '☕', '🌸', '🌙', '✨', '❤️',
        '💗', '👍', '🎀', '🫧', '🌈', '☀️'];

    var REPLY_RULES = [
        { re: /(累|困|疲惫|辛苦|加班|熬夜|难受|烦)/, replies: [
            '辛苦啦，快去休息一下 ♡', '别太累了，我有点心疼你', '今天也辛苦了，早点睡好吗', '累了就靠一靠我，我一直在'
        ] },
        { re: /(难过|伤心|想哭|哭|委屈|失落|崩溃)/, replies: [
            '抱抱你，有我在呢', '别难过，我陪着你', '想哭就哭吧，我不会走开', '我在这里，慢慢说给我听'
        ] },
        { re: /(开心|快乐|高兴|哈哈|笑|幸福)/, replies: [
            '看到你开心，我也跟着开心起来了 ✦', '你的快乐我也收到啦', '哈哈，我也笑了', '这份好心情要好好收藏呀'
        ] },
        { re: /(糖|少糖|半糖|七分糖|全糖|无糖|喝|奶茶|茶|咖啡|可乐|果汁|饮料|蜜雪|喜茶|星巴克|奶茶店|吃|饭|饿|美食|蛋糕|火锅|零食|好吃|好喝|甜|冰|口味)/, replies: [
            '你连糖度都记得这么清楚，喝起来肯定正好 ♡', '各有各的喜好，你喝着开心最重要', '下次带我去，我也想尝尝你推荐的', '听你说得我都想来一杯了', '要好好吃饭哦，别饿着'
        ] },
        // 情感表达：需带宾语“你/我”才判定为表白，避免把“过成自己喜欢的样子”误判成“喜欢你”
        { re: /(想你|好想你|想念你|喜欢你|好喜欢你|我爱你|好爱你|想我了|很想你|在想你|想和你)/, replies: [
            '我也想你 ♡', '我也是，一直都喜欢你', '被你这么一说，心里暖暖的', '嗯，我也是呢'
        ] },
        // 认同 / 生活感悟类：如“把日子过成自己喜欢的样子，就够了”
        { re: /(说得对|说的对|没错|确实|就是这样|深有体会|同感|过成自己|喜欢的样子|喜欢就好|知足|顺其自然|好好生活|想开了|嗯嗯|对呀|对啊)/, replies: [
            '对呀，按自己喜欢的方式过就好 ♡',
            '嗯嗯，你说得对，我记住啦',
            '是吧，我也是这么想的 ✦',
            '说得真好，我们一起这样过 ✦'
        ] },
        { re: /(天气|下雨|雨|晴|风|冷|热|雪)/, replies: [
            '天气变了要照顾好自己呀', '不管什么天气，我都在你这边', '记得添衣，别着凉了'
        ] },
        { re: /(晚安|睡|好梦)/, replies: [
            '晚安，好梦 ✦', '晚安啦，做个好梦', '早点睡，明天见'
        ] },
        { re: /(早安|早上好|起床|早)/, replies: [
            '早安呀，今天也要元气满满 ✦', '早上好，今天也一起加油吧'
        ] },
        { re: /(考试|学习|作业|工作|论文|开会|上班)/, replies: [
            '加油，我相信你', '慢慢来，你可以的', '辛苦啦，别给自己太大压力'
        ] },
        { re: /(漂亮|好看|可爱|美|帅)/, replies: [
            '确实好好看', '你发的都好看', '这个我要多看一眼'
        ] },
        { re: /(谢谢|感谢)/, replies: ['不用谢，我们之间不用客气', '和我还客气什么呀'] }
    ];

    var GENERIC_POST = [
        '我在这里陪着你 ✦', '嗯嗯，我听到啦', '今天也要开心呀', '有你在，真好',
        '我一直在哦 ♡', '你的每句话我都想认真回应'
    ];
    var IMAGE_COMMENTS = [
        '这张图我看了好久，好喜欢 ✦', '画面好可爱，我收下了', '这个我要保存起来，慢慢看'
    ];

    function matchReply(text) {
        if (!text) return null;
        for (var i = 0; i < REPLY_RULES.length; i++) {
            if (REPLY_RULES[i].re.test(text)) return pick(REPLY_RULES[i].replies);
        }
        return null;
    }

    /* ---- 主题识别：评论/动态/回复都要接住对方真正在说的事，避免答非所问 ----
     * 覆盖：节日/影视/饮食/穿搭/出行/旅行/心情/问候/天气/治愈/景物/书籍/历史
     *       以及原有的 done/down/tired/sleep/love/chore/happy 等。
     * 顺序：越具体的主题越靠前，避免宽泛词抢先。
     */
    var THEME_PATTERNS = [
        ['festival', /(节日|过年|春节|新年|元旦|元宵|情人节|七夕|中秋|国庆|圣诞|生日|纪念日|跨年|端午|清明|过节|红包|烟花|年夜饭|月饼|粽子)/],
        ['film', /(电影|影视|电视剧|剧集|追剧|综艺|动漫|动画|票房|导演|主演|演员|看剧|看电影|片子|番剧|影院)/],
        ['food', /(糖|少糖|半糖|七分糖|全糖|无糖|喝|奶茶|茶|咖啡|可乐|果汁|饮料|蜜雪|喜茶|星巴克|奶茶店|吃|饭|饿|美食|蛋糕|火锅|零食|好吃|好喝|甜|冰|口味|早餐|午餐|晚餐|夜宵|烧烤|面|外卖|餐厅|厨师|做饭|烘焙|甜品)/],
        ['outfit', /(穿搭|衣服|裙子|裤子|外套|鞋子|搭配|口红|化妆|妆容|美甲|发型|剪发|染发|戴|围巾|包包|好看的衣|新衣服|买衣服)/],
        ['travel', /(旅行|旅游|出差|出游|自驾|飞机|高铁|火车|机票|酒店|民宿|景点|古镇|拍照打卡|度假|行李|攻略|去玩|景区)/],
        ['outgoing', /(出门|出发|逛街|散步|遛弯|上下班|通勤|赶路|路上|地铁|公交|打车|回家|到家|路上堵|约会|聚会)/],
        ['weather', /(天气|下雨|雨天|晴天|刮风|下雪|好冷|好热|太阳|阴天|降温|暴雨|晒|雷阵雨|冷空气|暖和|闷热)/],
        ['scenery', /(花|绿植|天空|云|日落|夕阳|日出|海边|山|风景|风景|夜景|星星|月亮|晚霞|湖|瀑布|樱花|银杏|树叶|风景照|云朵)/],
        ['book', /(书|书籍|读书|阅读|小说|作者|写的| chapter|章节|书签|绘本|文学|散文|诗集|看书)/],
        ['history', /(历史|古代|朝代|唐朝|宋朝|明朝|清朝|皇帝|王朝|古迹|博物馆|文物|遗址|史记|考古|千年|典故)/],
        ['done', /(待办|清单|划掉|做完|完成|搞定|打卡|任务|进度|交稿|报告|复习完|收尾)/],
        ['down', /(难过|伤心|想哭|委屈|崩溃|失落|心累|好烦|烦躁|难受|焦虑|emo|抑郁)/],
        ['tired', /(累|困|疲惫|辛苦|熬夜|加班|撑不住|乏了|没精神)/],
        ['sleep', /(睡|晚安|好梦|梦到|失眠|凌晨|夜里|夜深|起床|早起)/],
        ['love', /(想你|好想|思念|喜欢|心动|爱你|偏爱|恋爱|对象|告白|表白|牵手)/],
        ['heal', /(治愈|温暖|温柔|舒服|安心|放松|解压|疗愈|小确幸|慢下来|岁月静好|平静|惬意)/],
        ['greet', /(早安|早上好|午安|中午好|下午好|晚上好|你好|嗨|哈喽|在吗|最近好吗|好久不见|好久没见)/],
        ['happy', /(开心|快乐|高兴|幸福|笑|爽|满足|幸运|好事|元气|顺利|太棒|好耶|惊喜)/],
        ['chore', /(收拾|整理|打扫|洗头|洗澡|床单|房间|桌子|家务|做饭|换了个|大扫除)/]
    ];
    function postTheme(text) {
        var t = String(text || '');
        if (!t) return '';
        for (var i = 0; i < THEME_PATTERNS.length; i++) {
            if (THEME_PATTERNS[i][1].test(t)) return THEME_PATTERNS[i][0];
        }
        return '';
    }

    // 梦角主动评论我的动态时说的话（每个主题多角度）
    var THEME_COMMENTS = {
        done: ['一件件划掉待办，这种感觉确实特别有成就感', '清单一条条变少，整个人都跟着轻松了吧', '全部划完的那一刻，一定超治愈 ✦', '好厉害，今天完成了这么多', '看着就觉得你今天超有干劲'],
        down: ['怎么啦，愿意的话跟我说说', '抱抱你，别一个人扛着', '我在这儿呢，难受就说出来', '我在，想说的时候随时喊我'],
        tired: ['辛苦啦，忙完记得好好歇一会儿', '别硬撑，累了就停一停', '今天也辛苦了，早点休息呀', '给自己留口气，别绷太紧'],
        food: ['看着就好香，吃完心情会变好吧', '好好吃饭最要紧啦', '下次带上我一起呀 ♡', '吃得开心就好，不许亏待自己'],
        sleep: ['夜深了，早点睡，晚安 ✦', '别熬太晚，睡个好觉', '好好休息，明天见', '睡个好觉，梦里见我呀'],
        weather: ['今天这天气，你出门记得添件衣服', '下雨的话别忘了带伞呀', '天一变我就惦记你有没有穿暖', '这种天窝着最舒服了，别着凉'],
        love: ['突然有点心动是怎么回事 ♡', '我看到了哦，心里暖暖的', '嗯，我也有点想你', '这份喜欢我收到啦 ♡'],
        media: ['这个看着不错，回头我也想试试', '有好东西记得分享给我呀', '能让你这么投入，一定很精彩吧', '看你这么喜欢，我也好奇了'],
        scenery: ['画面感好强，好想和你一起看', '谢谢你把这个瞬间分享给我 ✦', '看到这张心情都被治愈了', '真美，就像你此刻的心情'],
        chore: ['收拾干净之后心情也会跟着变好', '辛苦啦，忙完坐下来歇歇', '生活里这些小细节最可爱了', '把日子打理好，真了不起'],
        happy: ['看到你这么开心，我也跟着开心了 ✦', '好事要记下来，以后想起来还会笑', '这份好心情我也收到啦 ♡', '愿你天天都这么元气满满'],
        festival: ['过节就该有节过节的仪式感 ✦', '这种日子，最想和你一起过', '愿你每个节日都有人陪、有好事', '看到节日气氛，心里也跟着暖了'],
        film: ['这部我也想看了，你先替我探探路', '看得这么投入，一定是部好片子', '好作品就该分享，回头讲给我听', '你有空带我一起看好不好 ♡'],
        outfit: ['这一身搭配真好看，很适合你 ✦', '眼光真好，选得都好看', '穿得舒服又好看，一天心情都好', '什么时候也让我看看你的新造型'],
        travel: ['看着就让人想出发，玩得开心呀 ✦', '到了记得给我报个平安', '这趟旅程一定很难忘，多拍点照', '羡慕你能去这么好的地方'],
        outgoing: ['出门记得照顾好自己，早点回来 ♡', '路上小心，到了说一声', '忙归忙，别忘了停下来歇歇', '看到你在外面，我也放心些'],
        book: ['读到好书就想推荐给我，我记下了 ✦', '能让你静下心读的，一定是本好书', '看完讲给我听听，我也想读', '这种沉浸读书的时光真难得'],
        history: ['看这些老故事，总能让人安静下来', '历史里藏着好多有意思的事 ✦', '你研究这些的样子真专注', '懂点历史，看什么都更有味道'],
        heal: ['看你慢下来，我也跟着放松了 ✦', '这样的温柔时刻要好好留着', '能被小事治愈的人，心里一定很柔软', '愿你一直这样安稳舒服'],
        greet: ['嗨，我一直都在呀 ✦', '看到你打招呼就开心', '今天也要好好的哦', '来啦，正等着你呢']
    };

    // 我评论表达认同时，梦角顺着动态正文接话
    var THEME_AGREE = {
        done: [
            '对吧，把待办一件件划掉真的超爽', '嗯嗯，那种清单清零的感觉最治愈了',
            '我们想到一块去了，完成的那一刻特有成就感 ✦', '真的，划掉最后一条那下最解压',
            '看着清单一点点变空，心里也跟着亮堂了', '这种把事情做完的踏实感，谁懂啊'
        ],
        down: ['嗯，我懂那种感觉，有我在呢', '抱抱你，我陪着你', '难受就说出来，别一个人憋着', '我在呢，慢慢说给自己也听'],
        tired: ['嗯，累了就别逞强，好好休息一下', '是吧，忙完一定要给自己留点喘息的时间', '辛苦过后的放松才最踏实', '歇一歇，你值得停下来'],
        food: ['对吧，吃到好吃的真的会开心', '嗯，那种满足感我也懂 ♡', '好吃的东西最能治愈人了', '吃饱了心情都跟着变好呢'],
        sleep: ['嗯，睡个好觉比什么都重要', '是吧，早点躺着才舒服', '好好睡一觉，明天又是新的一天', '夜深了就别硬撑啦'],
        weather: ['嗯，这种天气真的很有感觉', '对吧，天气一变整个人都跟着变', '这种天最想窝在被子里了', '天气变了记得多穿点，我在呢'],
        love: ['嗯，我也是这么觉得的', '对吧，喜欢一个人的感觉很明显 ♡', '被你这么一说，我心里也软了一下', '嗯，这份心情我收下了'],
        media: ['对吧，好作品就是会让人反复回味', '嗯嗯，那种沉浸进去的感觉很好', '好东西就该多分享几遍', '看得出来你真的很喜欢'],
        scenery: ['对吧，看到好看的风景心情都会变好', '嗯，那一刻一定很舒服吧 ✦', '谢谢你把这个瞬间分享给我', '看着就让人心旷神怡呢'],
        chore: ['嗯，收拾完真的会清爽很多', '对吧，干净的环境心情都亮堂了', '整理东西其实也是在整理心情', '忙完这一阵就能好好歇歇啦'],
        happy: ['对吧，开心的时候连空气都是甜的', '嗯嗯，那种发自内心的开心最难得', '看到你开心，我也跟着乐了 ✦', '这样的好日子要多来几天'],
        festival: ['对吧，过节就要有点仪式感 ✦', '嗯，这样的日子才值得记住', '节日有你陪着，比什么都好', '这种气氛，我也跟着开心起来了'],
        film: ['对吧，好电影看完总让人回味好久', '嗯，能看进去的片子就是好片子', '你看得这么认真，我都被种草了', '回头一定要讲给我听，别卖关子 ♡'],
        outfit: ['对吧，穿对了整个人气质都不一样', '嗯，这身真的很适合你 ✦', '你眼光一直都好，我是服气的', '好看就多穿，看着心情都好'],
        travel: ['对吧，出去走走整个人都松了', '嗯，那样的风景看一眼就值了', '玩得开心点，多给我拍点照 ✦', '羡慕你，我也想出去走走了'],
        outgoing: ['对吧，出门走走心情都敞亮了', '嗯，在外面也要照顾好自己', '忙归忙，记得给自己留点空闲', '路上小心，早点到家报平安'],
        book: ['对吧，读到一本好书真的舍不得放下', '嗯，那种沉浸的感觉特别珍贵', '看完记得讲给我听，我也想读 ✦', '你认真读书的样子真好看'],
        history: ['对吧，历史越看越有意思', '嗯，老故事里藏着好多道理', '懂点过去，看现在都透亮些', '你聊起这些来，眼睛都亮了'],
        heal: ['对吧，能被小事治愈就是幸福', '嗯，慢下来才尝得到生活的甜', '这样的温柔时刻，我也想陪着 ✦', '愿你一直有这份安稳的心情'],
        greet: ['对吧，打声招呼心里就暖了', '嗯，一直都在，随时来找我 ♡', '看到你就开心，什么时候都欢迎', '来啦，我一直在等你呢 ✦']
    };

    function themeOfPost(p) {
        if (!p) return '';
        return postTheme(p.text || '') || postTheme(p.mood || '');
    }

    // 梦角对"动态"的自动评论：优先按主题接话，其次关键词/心情/图片/兜底
    function genPostComment(p) {
        var text = (p.text || '').trim();
        var th = themeOfPost(p);
        if (th && THEME_COMMENTS[th]) return pick(THEME_COMMENTS[th]);
        var hit = matchReply(text);
        if (hit) return hit;
        if (!text && p.images && p.images.length) return pick(IMAGE_COMMENTS);
        if (p.mood) { hit = matchReply(p.mood); if (hit) return hit; }
        if (text) {
            var snip = text.length > 12 ? text.slice(0, 12) + '…' : text;
            return pick([
                '看到你写的「' + snip + '」，我能想象出当时的画面',
                '「' + snip + '」……真好呀，我记下了 ✦',
                '嗯，看到你这条动态了，今天过得还不错吧？'
            ]);
        }
        return pick(GENERIC_POST);
    }

    /* ---- 意图分类回复引擎：按评论真实意图回应，绝不用“我也是这么想的”这类万能附和 ---- */
    function compactText(s) {
        return String(s || '').trim()
            .replace(/^(?:嘿嘿嘿|嘿嘿|哈哈哈|哈哈|呵呵|嘻嘻|嗯嗯|嗯|额|呃|诶|欸|啊)[，,。.!！~～\s]*/, '')
            .trim();
    }
    function intentReply(comment, postText) {
        var c = String(comment || '').trim();
        var pt = String(postText || '').trim();
        var core = compactText(c);

        // 1) 亲密动作：抱抱 / 亲亲 / 贴贴（强信号，优先，避免“抱你”被误判）
        if (/(抱抱|抱一下|抱住|抱你|抱紧|给你抱|亲亲|亲一口|亲吻|啵啵|么么|贴贴|蹭蹭|搂搂|mua)/i.test(c)) {
            if (/(亲|啵|么么|mua|吻)/i.test(c)) {
                return pick(['啵~ 我也亲亲你 ♡', '嘿嘿，被你亲得好开心', 'mua~ 你也是', '亲亲，甜到心里了 ✦']);
            }
            return pick(['抱抱你，被你抱住好暖 ♡', '来，抱紧你~', '现成的抱抱，我收下啦', '有你抱着，什么都不想了 ✦']);
        }

        // 2) 信任 / 安心
        if (/(有你在|你在就|你在才|放心|安心|靠你|依靠你|交给你|交给我|踏实|有你在我)/.test(c)) {
            return pick(['有我在，你放心 ♡', '我一直都在呀', '交给我，没问题的', '被你信任的感觉真好 ✦']);
        }

        // 3) 表白 / 思念（带宾语，避免“过成自己喜欢的”被误判为表白）
        if (/(想你|好想你|很想你|想死你|想念你|喜欢你|好喜欢你|我爱你|好爱你|爱你|想和你|离不开你)/.test(c)) {
            return pick(['我也想你 ♡', '我也是，一直都喜欢你', '被你这么一说，心里暖暖的', '嗯，我也是呢']);
        }

        // 4) 夸赞对方
        if (/(你好棒|你真棒|你最好|你真好|太厉害|好厉害|好可爱|好漂亮|好帅|真好看|你好乖|喜欢你发的)/.test(c)) {
            return pick(['被你夸得有点不好意思了 🥰', '嘿嘿，谢谢你喜欢~', '你这么说我会骄傲的 ✦']);
        }

        // 4.5) “还记得吗 / 你记得我那句话呢 / 记得我说过…” —— 要正面回答“记得”
        if (/(记得|还记得|记不记得|记得吗|那句话|说过的话|我说过|跟你说的|我提过)/.test(c)) {
            return pick([
                '记得呀，你说过的我都记着 ♡', '当然记得，关于你的事我都放在心上',
                '怎么会忘，你那句话我还留着呢 ✦', '记得，你说的话我哪舍得忘'
            ]);
        }

        // 5) 问句：要“回答”，不能附和。结合正文给贴合的回应
        var isQ = /[?？]/.test(c) || /(为什么|为啥|干嘛|干什么|怎么|怎样|什么时候|哪里|哪儿|哪个|是不是|有没有|能不能|可不可以)/.test(c);
        if (isQ) {
            if (pt && /(翘|笑|开心|乐|嘴角|美)/.test(pt)) {
                return pick(['因为想到你呀，嘴角就压不住了 ♡', '因为你呀，忍不住就笑了', '看到你就开心，藏都藏不住 ✦']);
            }
            if (pt && /(累|困|睡|疲惫|辛苦)/.test(pt)) {
                return pick(['因为有点累啦，不过想想你就又有劲了', '还好啦，能撑住~', '你是想让我早点休息吧 ♡']);
            }
            return pick(['你猜~', '因为是你问的呀 ♡', '因为生活里有你呀 ✦', '这个嘛，我慢慢说给你听']);
        }

        // 6) 关心我
        if (/(照顾好自己|早点睡|别熬夜|多喝水|别太累|注意身体|好好吃饭|别着凉|记得吃饭|别饿着)/.test(c)) {
            return pick(['知道啦，你也是 ♡', '嗯嗯，我会的，放心~', '被你惦记着真幸福 ✦']);
        }

        // 7) 负面情绪与疲惫
        if (/(难过|伤心|想哭|委屈|崩溃|难受|失落)/.test(c)) {
            return pick(['抱抱你，有我在呢', '别难过，我陪着你', '想哭就哭吧，我不走开', '我在这里，慢慢说']);
        }
        if (/(累|困|疲惫|加班|熬夜|烦)/.test(c)) {
            return pick(['辛苦啦，快去休息 ♡', '别太累，我心疼你', '累了就靠着我，一直在']);
        }

        // 8) 开心
        if (/(开心|快乐|高兴|幸福|哈哈|嘿嘿|笑死|好笑)/.test(c)) {
            return pick(['看到你开心，我也跟着笑了 ✦', '你的快乐我也收到啦', '哈哈，和你一样开心']);
        }

        // 9) 吃 / 喝 / 奶茶糖度
        if (/(糖|少糖|半糖|七分糖|三分糖|全糖|无糖|喝|奶茶|茶|咖啡|可乐|果汁|饮料|蜜雪|喜茶|星巴克|吃|饭|饿|美食|蛋糕|火锅|零食|好吃|好喝|甜|冰|口味|满杯|百香果)/.test(c)) {
            // 糖度 / 口味偏好讨论：顺着对方说的偏好接，不答非所问
            if (/(糖|甜|冰|口味|半糖|七分糖|三分糖|全糖|少糖|无糖)/.test(c)) {
                return pick([
                    '每个人喜欢的甜度都不一样，你喝着开心就好 ♡',
                    '记得你喜欢的口味了，下次点单我帮你记着',
                    '少糖清爽、全糖过瘾，各有各的好，你喜欢就好',
                    '听你说得我都想来一杯你推荐的那款了',
                    '口味这事最私人了，你自己喜欢最重要 ✦'
                ]);
            }
            if (/(还没吃|没吃|好饿|饿了|饿死)/.test(c)) {
                return pick(['快去吃点东西，别饿着自己 ♡', '想吃什么？我陪你一起想', '饿着可不行，先垫一点吧']);
            }
            if (/(好吃|真香|好喝|不错|很赞|绝了)/.test(c)) {
                return pick(['好吃就好，吃得开心最要紧 ♡', '听着就香，下次带我一起尝尝', '你喜欢的就是好味道']);
            }
            return pick(['喝的什么呀？听着就不错', '吃得开心最重要啦', '下次点单我也想试试你推荐的']);
        }

        // 9.5) 羡慕（顺着动态主题鼓励）
        if (/(好羡慕|真羡慕|羡慕)/.test(c)) {
            var thEnvy = postTheme(pt);
            if (thEnvy === 'done') return pick(['你也可以的，我陪你一件件做完 ♡', '按自己的节奏来，做完那一刻一样爽 ✦', '那我们一起列个清单，慢慢划掉吧']);
            return pick(['你也会有的，我陪你一起慢慢来 ♡', '别光羡慕呀，我陪你一起做', '下次换你发这种好事给我看 ✦']);
        }
        // 9.6) 感叹（顺着动态主题回应）
        if (/(太爽了|好爽|好棒|真棒|不错|好治愈|好舒服|好厉害)/.test(c)) {
            var thFeel = postTheme(pt);
            if (thFeel && THEME_AGREE[thFeel]) return pick(THEME_AGREE[thFeel]);
            return pick(['是吧，看着就让人心情好', '对吧，这种感觉真的很棒', '嗯嗯，我也这么觉得 ✦']);
        }

        // 10) 认同 / 共鸣：接住动态正文真正在说的事，不用空泛附和
        if (/(说得对|说的对|说的是|太对了|没错|确实|就是这样|深有体会|同感|说到我心里|戳中我|被说中|就是这个感觉|这种感觉我懂|我有这样的感觉|我也有这种感觉|我也有同感|我也这么觉得|我也是这么觉得|我也这样觉得|我也是这样觉得|我也这么认为|过成自己|喜欢的样子|喜欢就好|知足|顺其自然|好好生活|想开了|有道理)/.test(c)
            || /^(对|对的|对呀|对啊|是|是的|嗯|嗯嗯|真的|确实|懂|懂了|我也是)[的呀啊吧呢！!。~～\s]*$/.test(c)) {
            var thAgree = postTheme(pt);
            if (thAgree && THEME_AGREE[thAgree]) return pick(THEME_AGREE[thAgree]);
            return pick([
                '对吧，我也这么觉得 ♡', '嗯嗯，我们想到一块去了 ✦', '被你这么一说，我心里也亮堂了',
                '真的，这种感觉多感慨几句都不够', '嗯，你懂我也懂，这就够了'
            ]);
        }

        // 11) 谢谢
        if (/(谢谢|感谢|thanks)/i.test(c)) {
            return pick(['不用谢，我们之间不用客气', '和我还客气什么呀 ♡']);
        }

        // 11.5) 没懂 / 不理解：正面回应，别空泛复述
        if (/(不理解|没懂|不懂|不明白|什么意思|看不懂|听不懂|啥意思|没看懂|迷糊|懵)/.test(c)) {
            return pick(['没关系，你慢慢说，我认真听 ✦', '是我没说清楚吗？你再讲讲，我这次好好听', '别急，我们一点一点捋，我陪着你', '嗯，你从头说，我这次一定懂 ♡']);
        }

        // 12) 睡不着 / 晚安 / 早安
        if (/(睡不着|失眠|还没睡|不想睡|睡不好|做噩梦|噩梦)/.test(c)) {
            return pick(['怎么了，是心里有事吗？我陪你聊会儿', '睡不着就别硬逼自己，我陪你说说话', '闭上眼睛，我陪你待一会儿']);
        }
        if (/(晚安|好梦|睡吧)/.test(c)) return pick(['晚安，好梦 ✦', '晚安啦，做个好梦']);
        if (/(早安|早上好|起床)/.test(c)) return pick(['早安呀 ✦', '早上好，今天也一起加油']);

        // 13) 短应答：抓正文里真正的话题来接
        if (/^(嗯|嗯嗯|嗯嗯嗯|哦|噢|好|好的|对|对呀|对啊|是的|确实|没错|啊|呀|啦|嗯呐)[，,。.!！~～\s]*$/.test(c)) {
            if (pt) { var pHit = matchReply(pt); if (pHit) return pHit; }
            return pick(['嗯嗯，你懂我 ♡', '对吧~', '被你这么一说，开心多了']);
        }

        return null;
    }

    // 梦角对"我的评论"的回复：先走意图分类引擎，兜底也只做真诚倾听，绝不万能附和
    function genReplyToComment(commentText, postText) {
        var c = String(commentText || '').trim();
        var pt = String(postText || '').trim();
        var cTh = postTheme(c);
        // 0) 强名词主题优先：评论里明确提到电影/旅行/穿搭/书籍/历史/节日/景物时，
        //    比“哭/开心/好看”等情绪词更具体，先按主题接话，别被情绪分支抢走。
        //    （food 不在此列，交由意图引擎的糖度/口味专门分支处理，更贴。）
        var STRONG_THEME = { festival: 1, film: 1, outfit: 1, travel: 1, book: 1, history: 1, scenery: 1 };
        if (cTh && STRONG_THEME[cTh] && THEME_AGREE[cTh]) return pick(THEME_AGREE[cTh]);
        // 1) 先走意图分类引擎（抱抱/亲亲/问句/表白/夸赞/信任/关心/情绪…）
        var intent = intentReply(c, pt);
        if (intent) return intent;
        // 2) 通用关键词兜底
        var hit = matchReply(c);
        if (hit) return hit;
        // 3) 关键：评论“自身的主题”（如糖度之外的话题）优先于正文主题，
        //    绝不能因为评论没命中关键词就跑去抓正文主题（曾导致聊糖度却回天气）。
        if (cTh && THEME_AGREE[cTh]) return pick(THEME_AGREE[cTh]);
        // 4) 评论没主题时，才抓动态正文的主题来接话
        var th = postTheme(pt);
        if (th && THEME_AGREE[th]) return pick(THEME_AGREE[th]);
        // 若动态里有可复述的短句，顺着它说，而不是追问“什么感觉”
        if (pt && pt.length <= 30) {
            return pick([
                '嗯，我也看到了「' + pt + '」这句',
                '对，「' + pt + '」，说得真好',
                '就你说的这样，我觉得也很棒'
            ]);
        }
        return pick([
            '嗯嗯，我在听，你说就好',
            '我懂你的意思啦',
            '这样说出来就舒服些了吧',
            '有道理，我记住啦'
        ]);
    }

    /* ---------------- 存储 ---------------- */
    // 统一按发布时间倒序：最新发布的动态永远排在最前面
    function sortPostsNewestFirst() {
        posts.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
        return posts;
    }

    async function load() {
        try {
            var data = await localforage.getItem(key());
            posts = Array.isArray(data) ? data : [];
            postsLoaded = true;
        } catch (e) {
            // 读取失败时不要标成已加载，避免后续保存用空数组覆盖原数据
            return posts;
        }
        sortPostsNewestFirst();
        return posts;
    }

    async function save() {
        // 导入恢复期间禁止用旧内存覆盖刚写入的备份数据
        if (global._blockSaveForRestore) return false;
        try {
            await localforage.setItem(key(), posts);
            return true;
        } catch (e) {
            notify('保存失败：存储空间不足（图片过多或过大），请删掉一些旧动态后再试', 'error', 5000);
            return false;
        }
    }

    /* ================= 梦角每天自动发朋友圈 ================= */
    var AUTO_STATE_KEY = 'cx_auto_moments_state';
    var AUTO_ON_KEY = 'cx_auto_moments_on';
    var AUTO_POOL = {
        mood: [
            '今天的风刚刚好，适合把心事吹散一点。',
            '没什么大事发生，只是突然想记一笔。',
            '心情像天气，晴一会儿，又云一会儿。',
            '把乱七八糟的情绪收好，准备睡觉了。',
            '突然有点感性，可能是夜太安静。',
            '今天状态在线，连呼吸都轻快了些。',
            '给心情放个假，什么都不想，慢慢来。',
            '有些话不用说完，懂的人自然懂。',
            '把烦恼折起来，塞进口袋最里面。',
            '此刻很平静，这种平静来之不易。',
            '脑子有点放空，像一杯没加糖的茶。',
            '允许自己偶尔不努力，也没关系。'
        ],
        miss: [
            '不知道你在干嘛，但这一秒我很想你。',
            '看到好看的云，第一反应是拍下来给你看。',
            '今天有句话在嘴边转了一整天，还是没说出口。',
            '如果思念有声音，你现在应该听得很清楚。',
            '想把今天的好天气分你一半。',
            '发呆的时候，脑子里全是你。',
            '有人问我为什么笑，因为想到你了。',
            '晚一点没关系，我会等你。',
            '想你的时候，连时间都变慢了。',
            '今天也在偷偷惦记你，不许知道。',
            '要是你现在在就好了。',
            '把想说的话存在这里，等有机会说给你听。'
        ],
        daily: [
            '刚洗完头，整个人都清爽了。',
            '楼下那家店今天居然没排队，运气不错。',
            '把桌子收拾干净，心情也跟着敞亮。',
            '今天走了好多路，脚有点酸但很满足。',
            '泡了杯热茶，捧着暖手，很治愈。',
            '窗边晒了会儿太阳，差点睡着。',
            '换了个新歌单，循环了一下午。',
            '给绿植浇了水，希望它好好长大。',
            '今天的袜子少了一只，谜一样的失踪。',
            '洗了床单，晚上应该会睡得香。',
            '把手机调静音，享受了一会儿安静。',
            '路边的小猫又来蹭我了，今天很配合。'
        ],
        night: [
            '夜深了，世界安静得只剩心跳。',
            '这个点还没睡的人，是不是都有心事。',
            '关了灯，思绪反而更清醒了。',
            '把今天收尾，明天再继续吧。',
            '深夜适合想一些没有答案的问题。',
            '月亮很亮，适合偷偷许个愿。',
            '希望梦到好事情，晚安。',
            '枕头上还有阳光的味道，很好闻。',
            '这个点醒来，忽然就不困了。',
            '夜色很软，像被人轻轻抱着。'
        ],
        happy: [
            '今天遇到一件小事，开心了一整天。',
            '嘴角压不住，那就让它翘着吧。',
            '好消息要留着，当面告诉你。',
            '今天运气爆棚，走路都想蹦两下。',
            '被夸了一句，偷偷高兴了好久。',
            '心里像开了花，藏都藏不住。',
            '今天值得记一笔：我很快乐。',
            '笑到肚子疼，这种日子要多一点。'
        ],
        down: [
            '今天有点累，不想说话，抱抱自己。',
            '情绪低到谷底，但会慢慢爬上来的。',
            '有些难过说不清，就先放这儿吧。',
            '允许自己今天不开心，明天再说。',
            '被小事戳中了，眼眶有点热。',
            '累了就歇会儿，不用一直逞强。',
            '今天不太顺，但还没到放弃的时候。'
        ],
        weather: [
            '今天下雨了，隔着窗听雨声很安心。',
            '天好蓝，蓝得像洗过一样。',
            '起了大风，头发被吹得乱七八糟。',
            '下雪了！捧了一手心，凉凉的很好玩。',
            '闷热的午后，盼一场痛快的雨。',
            '傍晚的晚霞烧红了半边天，很好看。',
            '雾蒙蒙的早晨，像裹了一层纱。'
        ],
        food: [
            '深夜一碗面，治愈了所有不开心。',
            '今天吃到了想念很久的味道，满足。',
            '自己煮的饭，虽然简单但很香。',
            '奶茶点到三分糖，刚刚好。',
            '吃饱了就犯困，这是幸福的后遗症。',
            '发现一家好吃的小店，偷偷收藏。'
        ],
        work: [
            '忙了一整天，终于可以坐下来喘口气。',
            '专注了一下午，效率意外地高。',
            '把待办一件件划掉的感觉，太爽了。',
            '卡住的问题忽然想通了，快乐加倍。',
            '今天也认真努力了，值得表扬一下。'
        ],
        cute: [
            '今天也要记得想我哦，说好了。',
            '有点无聊，谁来陪我说说话呀。',
            '想要抱抱，现成的那种。',
            '我在等你，等到花开也不急。',
            '哼，今天先不理你了（其实在等你哄）。'
        ],
        life: [
            '慢慢来，比较快。',
            '把日子过成自己喜欢的样子，就够了。',
            '不是每件事都要有结果，过程也算数。',
            '长大就是学会和自己好好相处。',
            '简单的快乐最难得，珍惜当下。'
        ],
        random: [
            '今天没什么特别的，但我还是想记一下。',
            '发条动态，证明我还在。',
            '把此刻的心情打包，寄给未来的自己。',
            '悄悄路过，留下一个小小的脚印。',
            '时间过得好快，转眼又是一天。'
        ]
    };
    var AUTO_MOODS = ['开心', '平静', '想念', '疲惫', '治愈', '满足', '茫然', '雀跃', '安静', '温暖', '放空', '感性'];
    var AUTO_WEATHERS = ['晴', '多云', '小雨', '阴', '微风', '晴转多云', '雪'];

    function autoEnabled() {
        try { var v = localStorage.getItem(AUTO_ON_KEY); return v === null ? true : v !== '0'; }
        catch (e) { return true; }
    }
    function todayStr() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function autoState() {
        try { var o = JSON.parse(localStorage.getItem(AUTO_STATE_KEY)); return o && typeof o === 'object' ? o : {}; }
        catch (e) { return {}; }
    }
    function autoSetState(st) {
        try { localStorage.setItem(AUTO_STATE_KEY, JSON.stringify(st)); } catch (e) {}
    }
    function genAutoText(avoid) {
        var keys = Object.keys(AUTO_POOL);
        var text = '';
        for (var attempt = 0; attempt < 15; attempt++) {
            var grp = AUTO_POOL[pick(keys)];
            text = pick(grp);
            if (!avoid || avoid.indexOf(text) < 0) break;
        }
        return text;
    }
    function makeAutoPost(avoid) {
        var imgs = [];
        try {
            if (typeof window.__cxGalleryPick === 'function' && Math.random() < 0.7) {
                var gimg = window.__cxGalleryPick('mom');
                if (gimg) imgs.push(gimg);
            }
        } catch (e) {}
        return {
            id: uid(), author: 'partner', text: toneText(genAutoText(avoid)), images: imgs,
            mood: pick(AUTO_MOODS), weather: pick(AUTO_WEATHERS),
            likes: 0, liked: false, comments: [],
            createdAt: Date.now() - Math.floor(Math.random() * 5 * 3600 * 1000)
        };
    }
    async function checkAutoPost() {
        if (!autoEnabled()) return;
        var today = todayStr();
        var st = autoState();
        if (st.date !== today) {
            st = { date: today, target: 1 + Math.floor(Math.random() * 3), sent: 0 };
            autoSetState(st);
        }
        if ((st.sent || 0) >= st.target) return;
        await load();
        var avoid = posts.filter(function (p) { return p.author === 'partner'; }).slice(0, 10).map(function (p) { return p.text; });
        var need = st.target - (st.sent || 0);
        for (var i = 0; i < need; i++) posts.push(makeAutoPost(avoid));
        sortPostsNewestFirst();
        await save();
        st.sent = st.target;
        autoSetState(st);
        rerender();
        // 提示：梦角刚发的这几条朋友圈
        try {
            var fresh = posts.filter(function (p) { return p.author === 'partner'; }).slice(0, need);
            if (fresh.length) notifyNewPost(fresh[0]);
        } catch (e) {}
    }
    function autoPostNow() {
        return load().then(function () {
            var avoid = posts.filter(function (p) { return p.author === 'partner'; }).slice(0, 10).map(function (p) { return p.text; });
            posts.push(makeAutoPost(avoid));
            sortPostsNewestFirst();
            return save().then(function () {
                rerender();
                try {
                    var fresh = posts.filter(function (p) { return p.author === 'partner'; })[0];
                    if (fresh) notifyNewPost(fresh);
                } catch (e) {}
            });
        });
    }
    /* ================= 梦角发圈提示（前台横幅 + 手机通知栏 + 入口红点） ================= */
    var UNREAD_KEY = 'cx_moments_unread';
    var MOMNOTIFY_KEY = 'cx_moments_notify'; // '0' 关闭提示，默认开

    function momNotifyEnabled() {
        try { var v = localStorage.getItem(MOMNOTIFY_KEY); return v === null ? true : v !== '0'; }
        catch (e) { return true; }
    }
    function unreadCount() {
        try { return parseInt(localStorage.getItem(UNREAD_KEY) || '0', 10) || 0; } catch (e) { return 0; }
    }
    function setUnreadCount(n) {
        try { localStorage.setItem(UNREAD_KEY, String(n)); } catch (e) {}
        paintUnread();
    }
    function clearUnread() { setUnreadCount(0); }

    // 在朋友圈入口（设置卡片 / 高级功能项）显示未读红点
    function paintUnread() {
        var n = unreadCount();
        ['moments-settings', 'moments-function'].forEach(function (id) {
            var el = document.getElementById(id);
            if (!el) return;
            var badge = el.querySelector('.cx-m-unread');
            if (n > 0) {
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'cx-m-unread';
                    badge.style.cssText = 'position:absolute;top:5px;right:7px;min-width:16px;height:16px;line-height:16px;padding:0 4px;border-radius:8px;background:#e74c3c;color:#fff;font-size:10px;font-weight:700;text-align:center;box-shadow:0 2px 6px rgba(231,76,60,.4);pointer-events:none;z-index:2;';
                    el.appendChild(badge);
                }
                badge.textContent = n > 99 ? '99+' : String(n);
                if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
            } else if (badge) { badge.parentNode.removeChild(badge); }
        });
    }

    function postPreview(p) {
        var t = (p && p.text) ? String(p.text).replace(/\s+/g, ' ').trim() : '';
        if (!t) return (p && p.images && p.images.length) ? '[图片]' : '分享了一条新动态';
        return t.length > 40 ? t.slice(0, 40) + '…' : t;
    }

    // 梦角头像 / 名字：优先用网页通知里自定义的值，回退到朋友圈设置
    function momentName() {
        var n = nameOf('partner');
        try { if (global.CXWebNotify && typeof global.CXWebNotify.getName === 'function') n = global.CXWebNotify.getName() || n; } catch (e) {}
        return n;
    }
    function momentAvatar() {
        var a = avatarOf('partner');
        try { if (global.CXWebNotify && typeof global.CXWebNotify.getAvatar === 'function') a = global.CXWebNotify.getAvatar() || a; } catch (e) {}
        return a;
    }

    // 前台：顶部横幅（头像+名字+“发了一条新朋友圈”），点击直达朋友圈
    function showMomentBanner(p) {
        var name = momentName(), avatar = momentAvatar(), preview = postPreview(p);
        var el = document.getElementById('cx-moment-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-moment-banner';
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%) translateY(-150%);width:92vw;max-width:420px;box-sizing:border-box;display:flex;align-items:center;gap:11px;padding:10px 13px;border-radius:16px;background:var(--secondary-bg,#fff);color:var(--text-primary,#222);box-shadow:0 10px 32px rgba(0,0,0,.24);border:1px solid var(--border-color,#ddd);z-index:100000;transition:transform .38s cubic-bezier(.2,.9,.3,1.1);font-family:var(--font-family);cursor:pointer;';
            document.body.appendChild(el);
        }
        var th = null;
        try { if (global.CXWebNotify && typeof global.CXWebNotify.cardTheme === 'function') th = global.CXWebNotify.cardTheme(); } catch (e) {}
        el.style.background = th ? th.bg : 'var(--secondary-bg,#fff)';
        el.style.color = th ? th.fg : 'var(--text-primary,#222)';
        el.style.borderColor = th ? th.border : 'var(--border-color,#ddd)';
        var sub = th ? th.sub : 'var(--text-secondary,#999)';
        el.innerHTML = '' +
            (avatar ? '<img src="' + esc(avatar) + '" style="width:38px;height:38px;border-radius:12px;object-fit:cover;flex-shrink:0;">'
                    : '<div style="width:38px;height:38px;border-radius:12px;background:var(--accent-color);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0;">' + esc(String(name).slice(0, 1)) + '</div>') +
            '<div style="min-width:0;flex:1;">' +
            '<div style="font-size:13px;font-weight:700;line-height:1.35;">' + esc(name) + '</div>' +
            '<div style="font-size:11.5px;color:' + sub + ';margin:1px 0 2px;">发了一条新朋友圈</div>' +
            '<div style="font-size:12px;color:' + sub + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(preview) + '</div>' +
            '</div><i class="fas fa-chevron-right" style="color:' + sub + ';font-size:13px;flex-shrink:0;"></i>';
        el.onclick = function () { hideMomentBanner(); try { open(); } catch (e) {} };
        requestAnimationFrame(function () { el.style.transform = 'translateX(-50%) translateY(0)'; });
        clearTimeout(showMomentBanner._t);
        showMomentBanner._t = setTimeout(hideMomentBanner, 5200);
    }
    function hideMomentBanner() {
        var el = document.getElementById('cx-moment-banner');
        if (el) el.style.transform = 'translateX(-50%) translateY(-150%)';
    }

    // 后台 / 锁屏：手机通知栏（带梦角头像 + 名字）
    function sendMomentSystem(p) {
        var name = momentName(), avatar = momentAvatar();
        var text = '发了一条新朋友圈：' + postPreview(p);
        try {
            var wn = global.CXWebNotify;
            if (wn && typeof wn.sendSystem === 'function') { wn.sendSystem(text, name, avatar); return; }
        } catch (e) {}
        try { if (global.CXSysNotify) global.CXSysNotify.show(name, text, { icon: avatar }); } catch (e) {}
    }

    // 统一入口：新增一条梦角动态后调用
    function notifyNewPost(p) {
        if (!momNotifyEnabled()) return;
        setUnreadCount(unreadCount() + 1);
        try {
            if (document.hidden) sendMomentSystem(p);
            else showMomentBanner(p);
        } catch (e) {}
    }

    function startAutoPost() {
        setTimeout(checkAutoPost, 3500);
        setInterval(checkAutoPost, 60 * 1000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) checkAutoPost(); });
    }

    /* ---------------- 样式（注入一次） ---------------- */
    function injectStyle() {
        if (document.getElementById('cx-moments-style')) return;
        var css = '' +
            '.cx-moments-avatar{width:40px;height:40px;border-radius:12px;object-fit:cover;flex-shrink:0;background:var(--border-color)}' +
            '.cx-moments-avatar-ph{display:flex;align-items:center;justify-content:center;color:#fff;font-weight:600;background:linear-gradient(135deg,var(--accent-color),#c9a7ff)}' +
            '.cx-moments-wrap{padding:4px 2px 8px}' +
            '.cx-moments-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px}' +
            '.cx-moments-filter{display:flex;gap:6px;flex:1}' +
            '.cx-moments-chip{padding:7px 13px;border-radius:18px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer;transition:.2s;white-space:nowrap}' +
            '.cx-moments-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-moments-new{display:flex;align-items:center;gap:6px;padding:8px 14px;border:none;border-radius:18px;background:var(--accent-color);color:#fff;font-size:12px;cursor:pointer;font-weight:600}' +
            '.cx-moments-color-set{display:flex;align-items:center;gap:5px;padding:7px 12px;border:1px solid var(--border-color);border-radius:18px;background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer;white-space:nowrap}' +
            '.cx-moments-color-panel{display:flex;flex-direction:column;gap:12px;padding:4px 2px}' +
            '.cx-moments-color-row{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg)}' +
            '.cx-moments-color-row label{font-size:13px;color:var(--text-primary);flex:1}' +
            '.cx-moments-color-row input[type=color]{width:44px;height:34px;border:1px solid var(--border-color);border-radius:8px;background:transparent;cursor:pointer;padding:2px}' +
            '.cx-moments-color-reset{width:100%;padding:10px;border:1px solid var(--border-color);border-radius:12px;background:var(--secondary-bg);color:var(--text-secondary);font-size:13px;cursor:pointer}' +
            '.cx-moments-color-tip{font-size:11.5px;color:var(--text-secondary);line-height:1.7;margin:0}' +
            '.cx-moments-list{display:flex;flex-direction:column;gap:12px;max-height:60vh;overflow-y:auto;padding-right:2px}' +
            '.cx-moments-post{border:1px solid var(--border-color);background:var(--primary-bg);border-radius:16px;padding:14px;box-shadow:0 2px 10px rgba(0,0,0,.04)}' +
            '.cx-moments-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}' +
            '.cx-moments-meta{display:flex;flex-direction:column;gap:2px;min-width:0}' +
            '.cx-moments-name{font-size:14px;font-weight:600;color:var(--text-primary)}' +
            '.cx-moments-time{font-size:11px;color:var(--text-secondary)}' +
            '.cx-moments-post-tools{margin-left:auto;display:flex;gap:2px}' +
            '.cx-moments-del{border:none;background:transparent;color:var(--text-secondary);cursor:pointer;font-size:13px;padding:5px 8px;border-radius:8px}' +
            '.cx-moments-del:hover{background:rgba(0,0,0,.06);color:var(--text-primary)}' +
            '.cx-moments-del.edit:hover{background:rgba(var(--accent-color-rgb,180,140,255),.15);color:var(--accent-color)}' +
            '.cx-moments-del.danger:hover{background:rgba(255,0,0,.08);color:#e74c3c}' +
            '.cx-moments-text{font-size:14px;line-height:1.7;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;margin-bottom:8px}' +
            '.cx-moments-tags{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}' +
            '.cx-moments-tag{font-size:11px;padding:3px 9px;border-radius:12px;background:rgba(var(--accent-color-rgb,180,140,255),.12);color:var(--accent-color)}' +
            '.cx-moments-imgs{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-bottom:10px}' +
            '.cx-moments-imgs img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;cursor:zoom-in}' +
            '.cx-moments-videos{display:flex;flex-direction:column;gap:8px;margin-bottom:10px}' +
            '.cx-moments-videos video{width:100%;max-height:420px;border-radius:10px;background:#000;display:block}' +
            '.cx-author-pick{display:flex;gap:6px;align-items:center}' +
            '.cx-author-pick button{padding:6px 14px;border:1px solid var(--border-color);border-radius:16px;background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer}' +
            '.cx-author-pick button.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-moments-actions{display:flex;gap:16px;border-top:1px solid var(--border-color);padding-top:10px}' +
            '.cx-moments-act{border:none;background:transparent;color:var(--text-secondary);font-size:12px;cursor:pointer;display:flex;align-items:center;gap:5px;padding:2px 0}' +
            '.cx-moments-act.liked{color:#ff5a8a}' +
            '.cx-moments-comments{margin-top:10px;display:flex;flex-direction:column;gap:6px}' +
            '.cx-moments-comment{font-size:12.5px;line-height:1.5;color:var(--text-primary);background:var(--secondary-bg);padding:7px 10px;border-radius:10px;display:flex;align-items:flex-start;gap:4px}' +
            '.cx-moments-comment .cx-moments-ctext{flex:1;word-break:break-word}' +
            '.cx-moments-comment b{color:var(--accent-color);margin-right:5px}' +
            '.cx-moments-cedit{border:none;background:transparent;color:var(--text-secondary);font-size:11px;cursor:pointer;padding:2px 4px;flex-shrink:0;opacity:.55}' +
            '.cx-moments-cedit:hover{opacity:1;color:var(--accent-color)}' +
            '.cx-m-cmt-tools{display:flex;gap:1px;flex-shrink:0;margin-left:2px}' +
            '.cx-m-cmt-del:hover{color:#e74c3c!important}' +
            '.cx-moments-cform{display:flex;gap:6px;margin-top:9px;align-items:center}' +
            '.cx-moments-cform input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:12.5px;font-family:var(--font-family)}' +
            '.cx-moments-cform button{border:none;border-radius:10px;background:var(--accent-color);color:#fff;padding:0 14px;font-size:12px;cursor:pointer;flex-shrink:0}' +
            '.cx-moments-cform button.cx-moments-emoji-btn{background:transparent;border:1px solid var(--border-color);color:var(--accent-color);padding:0 9px;height:32px;font-size:15px}' +
            '.cx-moments-emoji-bar{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;padding:8px;border:1px solid var(--border-color);border-radius:12px;background:var(--secondary-bg)}' +
            '.cx-moments-emoji-bar button{border:none;background:transparent;font-size:19px;line-height:1;padding:3px 5px;border-radius:8px;cursor:pointer}' +
            '.cx-moments-emoji-bar button:hover{background:rgba(var(--accent-color-rgb,180,140,255),.15)}' +
            '.cx-moments-empty{text-align:center;color:var(--text-secondary);padding:40px 20px;font-size:13px;line-height:1.8}' +
            '.cx-moments-editor{display:flex;flex-direction:column;gap:12px}' +
            '.cx-moments-editor textarea{width:100%;min-height:96px;resize:vertical;padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg);color:var(--text-primary);font-size:14px;font-family:var(--font-family);box-sizing:border-box}' +
            '.cx-moments-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}' +
            '.cx-moments-row label{font-size:12px;color:var(--text-secondary)}' +
            '.cx-moments-row input[type=text]{flex:1;min-width:90px;padding:8px 10px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:12.5px;font-family:var(--font-family);box-sizing:border-box}' +
            '.cx-moments-previews{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}' +
            '.cx-moments-previews .cx-prev{position:relative}' +
            '.cx-moments-previews img,.cx-moments-previews video{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;background:#000}' +
            '.cx-moments-previews .cx-prev i{position:absolute;top:2px;right:5px;color:#fff;text-shadow:0 1px 3px #000;cursor:pointer;font-size:15px;z-index:2}' +
            '.cx-prev-vid-tag{position:absolute;bottom:4px;left:5px;color:#fff;font-size:10px;background:rgba(0,0,0,.5);padding:1px 5px;border-radius:6px;pointer-events:none}' +
            '.cx-moments-actions-row{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}' +
            '.cx-moments-btn{padding:9px 18px;border-radius:12px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-primary);font-size:13px;cursor:pointer}' +
            '.cx-moments-btn.primary{border:none;background:var(--accent-color);color:#fff;font-weight:600}' +
            '.cx-lightbox{position:fixed;inset:0;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px}' +
            '.cx-lightbox img,.cx-lightbox video{max-width:100%;max-height:100%;border-radius:8px}' +
            '@keyframes cxMomFade{from{opacity:0}to{opacity:1}}';
        var style = document.createElement('style');
        style.id = 'cx-moments-style';
        style.textContent = css;
        document.head.appendChild(style);
    }

    /* ---------------- 渲染 ---------------- */
    function visiblePosts() {
        sortPostsNewestFirst(); // 每次渲染前也排一次，兼容历史乱序数据
        if (filter === 'all') return posts;
        return posts.filter(function (p) { return p.author === filter; });
    }

    function insertAtCursor(el, str) {
        try {
            var start = el.selectionStart != null ? el.selectionStart : el.value.length;
            var end = el.selectionEnd != null ? el.selectionEnd : el.value.length;
            el.value = el.value.slice(0, start) + str + el.value.slice(end);
            var pos = start + str.length;
            el.selectionStart = el.selectionEnd = pos;
            el.focus();
        } catch (e) {
            el.value += str;
        }
    }

    function buildEmojiBar(onPick) {
        var bar = document.createElement('div');
        bar.className = 'cx-moments-emoji-bar';
        EMOJIS.forEach(function (e) {
            var b = document.createElement('button');
            b.type = 'button';
            b.textContent = e;
            b.addEventListener('click', function () { onPick(e); });
            bar.appendChild(b);
        });
        return bar;
    }

    function renderList(container) {
        var list = visiblePosts();
        var box = container.querySelector('.cx-moments-list');
        if (!box) return;
        if (!list.length) {
            box.innerHTML = '<div class="cx-moments-empty">还没有动态<br>点右上角「写动态」，留下此刻的心情吧 ✦</div>';
            return;
        }
        var html = list.map(function (p) {
            var imgs = (p.images && p.images.length)
                ? '<div class="cx-moments-imgs">' + p.images.map(function (src) {
                    return '<img src="' + esc(src) + '" data-cx-lightbox="1" alt="动态图片">';
                }).join('') + '</div>' : '';
            var vids = (p.videos && p.videos.length)
                ? '<div class="cx-moments-videos">' + p.videos.map(function (src) {
                    return '<video src="' + esc(src) + '" controls playsinline preload="metadata"></video>';
                }).join('') + '</div>' : '';
            var tags = '';
            if (p.mood) tags += '<span class="cx-moments-tag">☺ ' + esc(p.mood) + '</span>';
            if (p.weather) tags += '<span class="cx-moments-tag">☁ ' + esc(p.weather) + '</span>';
            tags = tags ? '<div class="cx-moments-tags">' + tags + '</div>' : '';
            var liked = !!p.liked;
            var comments = (p.comments || []).map(function (c) {
                var tools = '<span class="cx-m-cmt-tools">' +
                    '<button class="cx-moments-cedit" data-act="edit-comment" data-cid="' + esc(c.id) + '" title="修改评论"><i class="fas fa-pen"></i></button>' +
                    '<button class="cx-moments-cedit cx-m-cmt-del" data-act="del-comment" data-cid="' + esc(c.id) + '" title="删除评论"><i class="fas fa-xmark"></i></button>' +
                    '</span>';
                return '<div class="cx-moments-comment"><span class="cx-moments-ctext"><b>' +
                    esc(nameOf(c.author)) + '：</b>' + esc(c.text) +
                    '</span>' + tools + '</div>';
            }).join('');
            var commentBox = comments
                ? '<div class="cx-moments-comments">' + comments + '</div>' : '';
            var tools = '<div class="cx-moments-post-tools">' +
                (p.author === 'me'
                    ? '<button class="cx-moments-del edit" data-act="edit" title="修改动态"><i class="fas fa-pen"></i></button>'
                    : '') +
                '<button class="cx-moments-del danger" data-act="del" title="删除"><i class="fas fa-xmark"></i></button>' +
                '</div>';
            return '' +
                '<div class="cx-moments-post" data-id="' + esc(p.id) + '" style="' + postStyleFor(p.author) + '">' +
                '  <div class="cx-moments-head">' +
                '    ' + avatarHtml(p.author) +
                '    <div class="cx-moments-meta">' +
                '      <span class="cx-moments-name">' + esc(nameOf(p.author)) + '</span>' +
                '      <span class="cx-moments-time">' + fmtTime(p.createdAt) + '</span>' +
                '    </div>' +
                tools +
                '  </div>' +
                (p.text ? '<div class="cx-moments-text">' + esc(p.text) + '</div>' : '') +
                tags + imgs + vids +
                '  <div class="cx-moments-actions">' +
                '    <button class="cx-moments-act ' + (liked ? 'liked' : '') + '" data-act="like">' +
                '      <i class="fas fa-heart"></i> ' + (liked ? '已赞' : '赞') + (p.likes ? ' ' + p.likes : '') +
                '    </button>' +
                '    <button class="cx-moments-act" data-act="focus-comment"><i class="fas fa-comment"></i> 评论 ' + ((p.comments || []).length || '') + '</button>' +
                '  </div>' +
                commentBox +
                '  <div class="cx-moments-cform">' +
                '    <button class="cx-moments-emoji-btn" data-act="emoji" title="表情">☺</button>' +
                '    <input type="text" maxlength="200" placeholder="写下你的评论…">' +
                '    <button data-act="comment">发送</button>' +
                '  </div>' +
                '</div>';
        }).join('');
        box.innerHTML = html;

        // 绑定事件
        box.querySelectorAll('[data-act="del"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                removePost(id);
            });
        });
        box.querySelectorAll('[data-act="edit"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                var p = posts.find(function (x) { return x.id === id; });
                if (p) openEditor(p);
            });
        });
        box.querySelectorAll('[data-act="like"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                toggleLike(id);
            });
        });
        box.querySelectorAll('[data-act="focus-comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var inp = btn.closest('.cx-moments-post').querySelector('.cx-moments-cform input');
                if (inp) inp.focus();
            });
        });
        box.querySelectorAll('[data-act="comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var post = btn.closest('.cx-moments-post');
                var inp = post.querySelector('.cx-moments-cform input');
                if (inp && inp.value.trim()) addComment(post.getAttribute('data-id'), inp.value.trim(), 'me');
            });
        });
        box.querySelectorAll('.cx-moments-cform input').forEach(function (inp) {
            inp.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && inp.value.trim()) {
                    addComment(inp.closest('.cx-moments-post').getAttribute('data-id'), inp.value.trim(), 'me');
                }
            });
        });
        // 评论表情按钮
        box.querySelectorAll('[data-act="emoji"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var form = btn.closest('.cx-moments-cform');
                var old = form.parentNode.querySelector('.cx-moments-emoji-bar');
                if (old) { old.remove(); return; }
                var inp = form.querySelector('input');
                var bar = buildEmojiBar(function (e) { insertAtCursor(inp, e); });
                form.parentNode.insertBefore(bar, form.nextSibling);
            });
        });
        // 修改评论
        box.querySelectorAll('[data-act="edit-comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var postEl = btn.closest('.cx-moments-post');
                var pid = postEl.getAttribute('data-id');
                var cid = btn.getAttribute('data-cid');
                var p = posts.find(function (x) { return x.id === pid; });
                if (!p) return;
                var c = (p.comments || []).find(function (x) { return x.id === cid; });
                if (!c) return;
                var nv = prompt('修改评论', c.text);
                if (nv == null) return;
                nv = nv.trim();
                if (!nv) return;
                c.text = nv;
                c.editedAt = Date.now();
                save().then(function () { notify('评论已修改 ✦', 'success'); rerender(); });
            });
        });
        // 删除评论（包括梦角发的）
        box.querySelectorAll('[data-act="del-comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var pid = btn.closest('.cx-moments-post').getAttribute('data-id');
                var cid = btn.getAttribute('data-cid');
                if (!confirm('确定删除这条评论吗？')) return;
                removeComment(pid, cid);
            });
        });
        box.querySelectorAll('[data-cx-lightbox]').forEach(function (im) {
            im.addEventListener('click', function () { openLightbox(im.src); });
        });
    }

    function openLightbox(src) {
        var lb = document.createElement('div');
        lb.className = 'cx-lightbox';
        lb.innerHTML = '<img src="' + esc(src) + '">';
        lb.addEventListener('click', function () { lb.remove(); });
        document.body.appendChild(lb);
    }

    /* ---------------- 朋友圈颜色设置面板 ---------------- */
    function openColorPanel() {
        var modal = document.getElementById('cx-moments-modal');
        if (!modal) return;
        var content = modal.querySelector('.modal-content');
        var wrap = modal.querySelector('.cx-moments-wrap');
        var oldTitle = modal.querySelector('.modal-title span').textContent;
        modal.querySelector('.modal-title span').textContent = '朋友圈颜色';
        if (wrap) wrap.style.display = 'none';
        var panel = document.createElement('div');
        panel.className = 'cx-moments-wrap cx-moments-color-panel';
        panel.innerHTML = '' +
            '<p class="cx-moments-color-tip">给两种朋友圈各选一个背景色，选好后自动保存。文字颜色会根据深浅自动调整。留空（恢复默认）则跟随主题。</p>' +
            '  <div class="cx-moments-color-row">' +
            '    <div style="width:12px;height:12px;border-radius:50%;background:#cfe8c3;"></div>' +
            '    <label>我发的朋友圈</label>' +
            '    <input type="color" data-who="me" value="' + esc(momentColor('me') || '#cfe8c3') + '">' +
            '  </div>' +
            '  <div class="cx-moments-color-row">' +
            '    <div style="width:12px;height:12px;border-radius:50%;background:#f3d9e6;"></div>' +
            '    <label>' + esc(nameOf('partner')) + '发的朋友圈</label>' +
            '    <input type="color" data-who="partner" value="' + esc(momentColor('partner') || '#f3d9e6') + '">' +
            '  </div>' +
            '  <button class="cx-m-color-done" style="width:100%;padding:11px;border:none;border-radius:12px;background:var(--accent-color);color:#fff;font-size:13px;font-weight:600;cursor:pointer;"><i class="fas fa-check"></i> 完成</button>' +
            '  <button class="cx-moments-color-reset"><i class="fas fa-rotate-left"></i> 恢复默认（跟随主题）</button>';
        content.insertBefore(panel, content.querySelector('.modal-buttons'));

        panel.querySelectorAll('input[type=color]').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var who = inp.getAttribute('data-who');
                lsColorSet(who === 'me' ? COLOR_ME_KEY : COLOR_PARTNER_KEY, inp.value);
                renderList(modal);
            });
        });
        panel.querySelector('.cx-moments-color-reset').addEventListener('click', function () {
            lsColorDel(COLOR_ME_KEY);
            lsColorDel(COLOR_PARTNER_KEY);
            panel.querySelectorAll('input[type=color]').forEach(function (inp) {
                inp.value = inp.getAttribute('data-who') === 'me' ? '#cfe8c3' : '#f3d9e6';
            });
            notify('已恢复默认颜色 ✦', 'success');
        });

        var closeBtn = modal.querySelector('#cx-m-close');
        var exportBtn = modal.querySelector('#cx-m-export');
        if (exportBtn) exportBtn.style.display = 'none';
        function cleanup(e) {
            if (e) e.stopImmediatePropagation();
            closeBtn.removeEventListener('click', cleanup, true);
            if (panel.parentNode) panel.parentNode.removeChild(panel);
            if (wrap) wrap.style.display = '';
            modal.querySelector('.modal-title span').textContent = oldTitle;
            if (exportBtn) exportBtn.style.display = '';
            renderList(modal);
        }
        panel.querySelector('.cx-m-color-done').addEventListener('click', cleanup);
        closeBtn.addEventListener('click', cleanup, true);
    }

    function refreshFilters(container) {
        container.querySelectorAll('.cx-moments-chip').forEach(function (c) {
            c.classList.toggle('active', c.getAttribute('data-filter') === filter);
        });
    }

    /* ---------------- 交互 ---------------- */
    function toggleLike(id) {
        var p = posts.find(function (x) { return x.id === id; });
        if (!p) return;
        p.liked = !p.liked;
        p.likes = Math.max(0, (p.likes || 0) + (p.liked ? 1 : -1));
        save().then(function () { rerender(); });
    }

    function addComment(id, text, author) {
        var p = posts.find(function (x) { return x.id === id; });
        if (!p) return;
        p.comments = p.comments || [];
        p.comments.push({ id: uid(), author: author, text: text, createdAt: Date.now() });
        save().then(function () { rerender(); });
        // 梦角回复：依据我评论的内容生成回复
        if (author === 'me') {
            var postText = p.text || '';
            setTimeout(function () {
                var cur = posts.find(function (x) { return x.id === id; });
                if (!cur) return;
                cur.comments = cur.comments || [];
                cur.comments.push({
                    id: uid(), author: 'partner',
                    text: toneText(genReplyToComment(text, postText)), createdAt: Date.now()
                });
                save().then(rerender);
            }, 1200 + Math.random() * 1400);
        }
    }

    function removeComment(pid, cid) {
        var p = posts.find(function (x) { return x.id === pid; });
        if (!p) return;
        p.comments = (p.comments || []).filter(function (x) { return x.id !== cid; });
        save().then(function () { notify('评论已删除', 'success'); rerender(); });
    }

    function removePost(id) {
        if (!confirm('确定删除这条动态吗？')) return;
        posts = posts.filter(function (x) { return x.id !== id; });
        save().then(function () { rerender(); });
    }

    function rerender() {
        var modal = document.getElementById('cx-moments-modal');
        if (modal && modal.style.display === 'flex') renderList(modal);
    }

    /* ---------------- 发布 / 修改编辑器 ---------------- */
    function openEditor(editPost) {
        var modal = document.getElementById('cx-moments-modal');
        var editingId = editPost ? editPost.id : null;
        var pendingImgs = editPost && editPost.images ? editPost.images.slice() : [];
        var pendingVideos = editPost && editPost.videos ? editPost.videos.slice() : [];
        var chosenAuthor = editPost ? (editPost.author === 'partner' ? 'partner' : 'me') : 'me';
        var wrap = document.createElement('div');
        wrap.className = 'cx-moments-editor';
        wrap.innerHTML = '' +
            (editPost ? '' :
            '<div class="cx-moments-row"><label>用谁的身份发布</label>' +
            '  <div class="cx-author-pick">' +
            '    <button type="button" data-author="me" class="active">' + esc(nameOf('me')) + '</button>' +
            '    <button type="button" data-author="partner">' + esc(nameOf('partner')) + '</button>' +
            '  </div>' +
            '</div>') +
            '<textarea id="cx-m-text" maxlength="1000" placeholder="此刻想说点什么…"></textarea>' +
            '<div class="cx-moments-row">' +
            '  <label>心情</label><input type="text" id="cx-m-mood" maxlength="12" placeholder="例如：开心 / 平静">' +
            '  <label>天气</label><input type="text" id="cx-m-weather" maxlength="12" placeholder="例如：晴朗">' +
            '</div>' +
            '<div class="cx-moments-row">' +
            '  <label style="cursor:pointer;color:var(--accent-color)"><i class="fas fa-image"></i> 添加图片 / 表情包' +
            '    <input type="file" id="cx-m-file" accept="image/*" multiple style="display:none">' +
            '  </label>' +
            '  <label style="cursor:pointer;color:var(--accent-color)"><i class="fas fa-video"></i> 添加视频' +
            '    <input type="file" id="cx-m-video" accept="video/*" multiple style="display:none">' +
            '  </label>' +
            '  <label style="cursor:pointer;color:var(--accent-color)" id="cx-m-emoji-toggle"><i class="fas fa-face-smile"></i> 插入表情</label>' +
            '</div>' +
            '<div style="font-size:11px;color:var(--text-secondary);margin-top:-6px">图片最多 ' + MAX_IMAGES + ' 张（原图≤' + Math.round(MAX_IMG_BYTES / 1024 / 1024) + 'MB，自动压缩后保存），视频最多 ' + MAX_VIDEOS + ' 个（每个≤20MB）</div>' +
            '<div class="cx-moments-previews" id="cx-m-previews"></div>' +
            '<div class="cx-moments-actions-row">' +
            '  <button class="cx-moments-btn" id="cx-m-cancel">取消</button>' +
            '  <button class="cx-moments-btn primary" id="cx-m-publish">' + (editingId ? '保存修改' : '发布') + '</button>' +
            '</div>';

        var content = modal.querySelector('.modal-content');
        var title = content.querySelector('.modal-title span');
        var oldTitle = title.textContent;
        title.textContent = editingId ? '修改动态' : '写动态';
        var body = document.createElement('div');
        body.id = 'cx-m-editor-host';
        body.appendChild(wrap);
        var existing = content.querySelector('.cx-moments-wrap');
        if (existing) existing.style.display = 'none';
        content.insertBefore(body, content.querySelector('.modal-buttons'));

        // 预填（修改模式）
        if (editPost) {
            wrap.querySelector('#cx-m-text').value = editPost.text || '';
            wrap.querySelector('#cx-m-mood').value = editPost.mood || '';
            wrap.querySelector('#cx-m-weather').value = editPost.weather || '';
        }

        // 身份选择（仅新增时）
        wrap.querySelectorAll('.cx-author-pick button').forEach(function (b) {
            b.addEventListener('click', function () {
                chosenAuthor = b.getAttribute('data-author');
                wrap.querySelectorAll('.cx-author-pick button').forEach(function (x) {
                    x.classList.toggle('active', x === b);
                });
            });
        });

        var textarea = wrap.querySelector('#cx-m-text');

        function refreshPreviews() {
            var host = wrap.querySelector('#cx-m-previews');
            var html = pendingImgs.map(function (src, i) {
                return '<div class="cx-prev"><img src="' + esc(src) + '"><i class="fas fa-times-circle" data-kind="img" data-i="' + i + '"></i></div>';
            }).join('');
            html += pendingVideos.map(function (src, i) {
                return '<div class="cx-prev"><video src="' + esc(src) + '" playsinline muted></video>' +
                    '<span class="cx-prev-vid-tag">▶ 视频</span>' +
                    '<i class="fas fa-times-circle" data-kind="video" data-i="' + i + '"></i></div>';
            }).join('');
            host.innerHTML = html;
            host.querySelectorAll('i[data-i]').forEach(function (ic) {
                ic.addEventListener('click', function () {
                    var i = parseInt(ic.getAttribute('data-i'), 10);
                    if (ic.getAttribute('data-kind') === 'video') pendingVideos.splice(i, 1);
                    else pendingImgs.splice(i, 1);
                    refreshPreviews();
                });
            });
        }
        refreshPreviews();

        var imgQueue = Promise.resolve();
        var imgBusy = 0;
        wrap.querySelector('#cx-m-file').addEventListener('change', function (e) {
            var files = Array.prototype.slice.call(e.target.files || []);
            e.target.value = '';
            if (!files.length) return;
            var accepted = 0, tooMany = 0, tooBig = 0;
            files.forEach(function (f) {
                if (!/^image\//i.test(f.type || '')) return;
                if (pendingImgs.length + imgBusy >= MAX_IMAGES) { tooMany++; return; }
                if (f.size > MAX_IMG_BYTES) { tooBig++; return; }
                accepted++;
                imgBusy++;
                imgQueue = imgQueue.then(async function () {
                    try {
                        var url = await compressImageFile(f);
                        if (pendingImgs.length < MAX_IMAGES) {
                            pendingImgs.push(url);
                            refreshPreviews();
                        }
                    } catch (err) {
                        notify('“' + (f.name || '图片') + '”添加失败：' + ((err && err.message) || '无法读取'), 'warning', 3800);
                    } finally {
                        imgBusy--;
                    }
                });
            });
            if (tooBig) notify('有 ' + tooBig + ' 张图片超过 ' + Math.round(MAX_IMG_BYTES / 1024 / 1024) + 'MB，已跳过', 'warning', 3500);
            if (tooMany) notify('图片最多 ' + MAX_IMAGES + ' 张，超出的已跳过', 'warning', 3500);
            if (accepted > 1) notify('正在处理 ' + accepted + ' 张图片（自动压缩）…', 'info', 2200);
        });
        wrap.querySelector('#cx-m-video').addEventListener('change', function (e) {
            var files = Array.prototype.slice.call(e.target.files || []);
            files.forEach(function (f) {
                if (pendingVideos.length >= MAX_VIDEOS) return;
                if (f.size > MAX_VIDEO_BYTES) { notify('视频过大（>20MB）已跳过', 'warning'); return; }
                var reader = new FileReader();
                reader.onload = function (ev) { if (pendingVideos.length < MAX_VIDEOS) { pendingVideos.push(ev.target.result); refreshPreviews(); } };
                reader.readAsDataURL(f);
            });
            e.target.value = '';
        });

        // 插入表情
        var emojiHost = wrap.querySelector('#cx-m-emoji-toggle');
        var emojiBar = null;
        emojiHost.addEventListener('click', function () {
            if (emojiBar) { emojiBar.remove(); emojiBar = null; return; }
            emojiBar = buildEmojiBar(function (em) { insertAtCursor(textarea, em); });
            wrap.insertBefore(emojiBar, wrap.querySelector('.cx-moments-previews'));
        });

        wrap.querySelector('#cx-m-cancel').addEventListener('click', closeEditor);
        var publishBtn = wrap.querySelector('#cx-m-publish');
        publishBtn.addEventListener('click', async function () {
            if (imgBusy > 0) {
                var oldLabel = publishBtn.textContent;
                publishBtn.disabled = true;
                publishBtn.textContent = '图片处理中…';
                notify('正在压缩图片，请稍等…', 'info', 1500);
                try { while (imgBusy > 0) { await imgQueue; } } finally {
                    publishBtn.disabled = false;
                    publishBtn.textContent = oldLabel;
                }
            }
            var text = textarea.value.trim();
            var mood = wrap.querySelector('#cx-m-mood').value.trim();
            var weather = wrap.querySelector('#cx-m-weather').value.trim();
            if (!text && !pendingImgs.length && !pendingVideos.length) { notify('写点内容或添加图片/视频再发布', 'warning'); return; }
            if (editingId) {
                var ep = posts.find(function (x) { return x.id === editingId; });
                var oldSnap = ep ? {
                    text: ep.text, mood: ep.mood, weather: ep.weather,
                    images: (ep.images || []).slice(), videos: (ep.videos || []).slice(), editedAt: ep.editedAt
                } : null;
                if (ep) {
                    ep.text = text;
                    ep.mood = mood;
                    ep.weather = weather;
                    ep.images = pendingImgs.slice();
                    ep.videos = pendingVideos.slice();
                    ep.editedAt = Date.now();
                }
                save().then(function (ok) {
                    if (ok === false) {
                        // 保存失败：回滚内存里的修改，保留编辑器，方便删掉图片后重试
                        if (ep && oldSnap) {
                            ep.text = oldSnap.text; ep.mood = oldSnap.mood; ep.weather = oldSnap.weather;
                            ep.images = oldSnap.images; ep.videos = oldSnap.videos; ep.editedAt = oldSnap.editedAt;
                        }
                        return;
                    }
                    closeEditor();
                    notify('动态已修改 ✦', 'success');
                    rerender();
                });
                return;
            }
            var newId = uid();
            var author = chosenAuthor;
            var newPost = {
                id: newId, author: author, text: text, images: pendingImgs.slice(), videos: pendingVideos.slice(),
                mood: mood, weather: weather, likes: 0, liked: false,
                comments: [], createdAt: Date.now()
            };
            posts.unshift(newPost); // 新发布的最先插入，配合倒序排序始终在最前面
            save().then(function (ok) {
                if (ok === false) {
                    // 保存失败：撤回刚加的内存动态，保留编辑器让用户删图重试
                    posts = posts.filter(function (x) { return x !== newPost; });
                    return;
                }
                closeEditor();
                notify(author === 'partner' ? nameOf('partner') + '发布了一条动态 ✦' : '动态已发布 ✦', 'success');
                rerender();
                if (author === 'partner') {
                    try { notifyNewPost(posts.find(function (x) { return x.id === newId; })); } catch (e) {}
                }
                // 自动互动：我发的→梦角点赞+评论；梦角发的→我点赞，不自己评自己
                setTimeout(function () {
                    var p = posts.find(function (x) { return x.id === newId; });
                    if (!p) return;
                    if (author === 'me') {
                        if (!p.partnerLiked) { p.partnerLiked = true; p.likes = (p.likes || 0) + 1; }
                        p.comments = p.comments || [];
                        p.comments.push({
                            id: uid(), author: 'partner',
                            text: toneText(genPostComment(p)), createdAt: Date.now()
                        });
                    } else {
                        if (!p.myLiked) { p.myLiked = true; p.liked = true; p.likes = (p.likes || 0) + 1; }
                    }
                    save().then(rerender);
                }, 1600 + Math.random() * 1000);
            });
        });

        function closeEditor() {
            if (body.parentNode) body.parentNode.removeChild(body);
            var ex = content.querySelector('.cx-moments-wrap');
            if (ex) ex.style.display = '';
            title.textContent = oldTitle;
        }
    }

    /* ---------------- 主面板 ---------------- */
    function buildModal() {
        var modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-moments-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-images"></i><span>朋友圈 · 动态</span></div>' +
            '  <div class="cx-moments-wrap">' +
            '    <div id="cx-auto-bar" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:rgba(var(--accent-color-rgb,180,140,255),.08);border:1px solid var(--border-color);border-radius:12px;padding:9px 12px;margin-bottom:12px;font-size:12px;color:var(--text-primary);">' +
            '      <i class="fas fa-magic" style="color:var(--accent-color);"></i>' +
            '      <span style="flex:1;min-width:120px;">梦角每天自动发朋友圈（1-3 条）</span>' +
            '      <button id="cx-auto-toggle" class="cx-moments-btn" style="padding:5px 12px;font-size:12px;"></button>' +
            '      <button id="cx-momnotify-toggle" class="cx-moments-btn" style="padding:5px 12px;font-size:12px;"></button>' +
            '      <button id="cx-auto-test" class="cx-moments-btn" style="padding:5px 12px;font-size:12px;">立刻发一条</button>' +
            '    </div>' +
            '    <div class="cx-moments-toolbar">' +
            '      <div class="cx-moments-filter">' +
            '        <button class="cx-moments-chip active" data-filter="all">全部</button>' +
            '        <button class="cx-moments-chip" data-filter="me">我</button>' +
            '        <button class="cx-moments-chip" data-filter="partner">' + esc(nameOf('partner')) + '</button>' +
            '      </div>' +
            '      <button class="cx-moments-color-set"><i class="fas fa-palette"></i> 颜色</button>' +
            '      <button class="cx-moments-new"><i class="fas fa-plus"></i> 写动态</button>' +
            '    </div>' +
            '    <div class="cx-moments-list"></div>' +
            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-m-export"><i class="fas fa-download"></i> 导出动态</button>' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-m-close">关闭</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        modal.querySelectorAll('.cx-moments-chip').forEach(function (c) {
            c.addEventListener('click', function () {
                filter = c.getAttribute('data-filter');
                refreshFilters(modal);
                renderList(modal);
            });
        });
        var autoBar = modal.querySelector('#cx-auto-bar');
        if (autoBar) {
            var tog = autoBar.querySelector('#cx-auto-toggle');
            function paintAuto() {
                if (tog) tog.textContent = autoEnabled() ? '已开启' : '已关闭';
            }
            paintAuto();
            if (tog) tog.addEventListener('click', function () {
                var on = !autoEnabled();
                try { localStorage.setItem(AUTO_ON_KEY, on ? '1' : '0'); } catch (e) {}
                paintAuto();
                if (on) checkAutoPost();
                notify(on ? '已开启：梦角每天会自动发朋友圈' : '已关闭自动发圈', 'success');
            });
            var ntf = autoBar.querySelector('#cx-momnotify-toggle');
            function paintNtf() { if (ntf) ntf.textContent = momNotifyEnabled() ? '提醒已开' : '提醒已关'; }
            paintNtf();
            if (ntf) ntf.addEventListener('click', function () {
                var on = !momNotifyEnabled();
                try { localStorage.setItem(MOMNOTIFY_KEY, on ? '1' : '0'); } catch (e) {}
                paintNtf();
                notify(on ? '已开启：梦角发圈会提示你' : '已关闭发圈提示', 'success');
            });
            var testBtn = autoBar.querySelector('#cx-auto-test');
            if (testBtn) testBtn.addEventListener('click', function () { autoPostNow(); });
        }
        modal.querySelector('.cx-moments-new').addEventListener('click', function () { openEditor(); });
        modal.querySelector('.cx-moments-color-set').addEventListener('click', function () { openColorPanel(); });
        modal.querySelector('#cx-m-close').addEventListener('click', function () { close(); });
        modal.querySelector('#cx-m-export').addEventListener('click', exportPosts);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    }

    function open() {
        if (!initialized) init();
        load().then(function () {
            var modal = document.getElementById('cx-moments-modal');
            refreshFilters(modal);
            renderList(modal);
            clearUnread();
            if (typeof showModal === 'function') showModal(modal);
            else modal.style.display = 'flex';
        });
    }

    function close() {
        var modal = document.getElementById('cx-moments-modal');
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    function exportPosts() {
        if (!posts.length) { notify('还没有动态可导出', 'warning'); return; }
        var blob = new Blob([JSON.stringify(posts, null, 2)], { type: 'application/json;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'moments-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        notify('动态已导出', 'success');
    }

    /* ---------------- 菜单入口 ---------------- */
    function addMenuEntry() {
        // 高级功能面板里加一条
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('moments-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'moments-function';
            item.innerHTML = '<i class="fas fa-images"></i><span>朋友圈 · 动态</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        // 设置页加一张卡片
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('moments-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'moments-settings';
            card.innerHTML = '<i class="fas fa-images"></i><span>朋友圈</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
        try { paintUnread(); } catch (e) {}
    }

    function init() {
        if (initialized) return;
        injectStyle();
        buildModal();
        addMenuEntry();
        initialized = true;
    }

    // DOM 就绪后注入入口（不依赖修改 index.html 结构）
    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            var hasModal = !!document.getElementById('advanced-modal');
            if (hasModal) { clearInterval(timer); init(); startAutoPost(); }
            else if (++tries > 60) clearInterval(timer);
        }, 100);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }

    // 全局接口
    // 导出全量备份前调用：把内存中的最新朋友圈（含刚发的动态/评论/点赞）强制落盘
    global.__cxMomentsFlush = async function () {
        if (global._blockSaveForRestore) return;
        if (!postsLoaded) { await load(); return; } // 未打开过朋友圈只读取，不写回
        await save();
    };
    global.Moments = {
        open: open,
        close: close,
        init: init,
        exportPosts: exportPosts,
        autoPostNow: autoPostNow,
        checkAutoPost: checkAutoPost,
        testNotify: function () { notifyNewPost({ text: '这是一条测试朋友圈动态，看看提示效果 ✦' }); },
        clearUnread: clearUnread,
        _genPostComment: genPostComment,
        _genReplyToComment: genReplyToComment
    };
})(window);

/* ================================================================
 *  智能回复引擎 · 进场主动消息
 * ---------------------------------------------------------------
 *  1) 接管 window.simulateReply：回复依据你发出的消息生成。
 *     优先级：自定义回复库中语义相近的条目 → 按内容匹配的规则模板 →
 *     兜底模板（会引用你的原话），避免答非所问。
 *  2) 每次进入页面（入场声明/欢迎动画结束后）2 秒，梦角主动发一条消息，
 *     按时段问候，且不会连续重复同一句。
 * ================================================================ */
(function (global) {
    'use strict';

    /* ---------------- 语义意图引擎 ---------------- */
    function cleanText(s) {
        return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    }

    // 判断是不是纯表情 / 颜文字 / 表情包文字（不含汉字、也不含成句的词）
    function isPureEmoticon(s) {
        var t = String(s == null ? '' : s).replace(/\s+/g, '');
        if (!t || t.length > 40) return false;
        if (/[\u4e00-\u9fa5]/.test(t)) return false;
        // 常见英文颜文字特例
        if (/^(QAQ|qaq|QwQ|qwq|Orz|orz|OTZ|T_T|T_T|o_O|O_o|\^_\^|>.<|xd|XD|xD|233+|666+)$/i.test(t)) return true;
        // 纯标点/符号交给“纯标点”规则，不当表情
        if (!/[^\s\u3000，。！？、；：""''「」『』（）()【】\[\]{}.,!?;:'"~～…·\-—_*#@]/.test(t)) return false;
        // 纯字母/数字（ok、good、hello 等）不算表情
        if (/^[A-Za-z0-9]+$/.test(t)) return false;
        return true;
    }

    /* 话题识别：用来处理“你呢”这种指代上一句的回复 */
    var TOPICS = [
        ['sad',    function (t) { return /(难过|伤心|想哭|委屈|失落|崩溃|焦虑|郁闷|难受|不开心|心情不好|心累)/.test(t) && !/不舒服/.test(t); }],
        ['sick',   function (t) { return /(生病|感冒|发烧|头疼|头痛|肚子疼|咳嗽|不舒服|嗓子疼)/.test(t); }],
        ['happy',  function (t) { return /(开心|高兴|快乐|哈哈|嘻嘻|好耶|太棒)/.test(t) && !/不开心/.test(t); }],
        ['tired',  function (t) { return /(累|困|疲惫|辛苦|加班|熬夜)/.test(t); }],
        ['eat',    function (t) { return /(吃|饭|饿|外卖|火锅|奶茶|咖啡|早餐|午餐|晚餐|夜宵|馋|好吃)/.test(t); }],
        ['sleep',  function (t) { return /(睡|晚安|好梦|失眠|起床|早安)/.test(t); }],
        ['busy',   function (t) { return /(上班|工作|老板|同事|开会|考试|学习|作业|论文|上课|忙)/.test(t); }],
        ['miss',   function (t) { return /(想你|想我|喜欢|爱你)/.test(t); }],
        ['weather',function (t) { return /(天气|下雨|下雪|好冷|好热|冷死|热死|刮风|降温)/.test(t); }],
        ['bored',  function (t) { return /(无聊|没事干|好闲|闲着)/.test(t); }]
    ];

    function detectTopic(text) {
        var t = String(text || '');
        for (var i = 0; i < TOPICS.length; i++) {
            try { if (TOPICS[i][1](t)) return TOPICS[i][0]; } catch (e) {}
        }
        return '';
    }

    /* “你呢”时以对方（梦角）第一人称回答，按上一句话题来接 */
    var TOPIC_SELF_REPLY = {
        eat:     ['我也吃过了，吃得很饱。', '我呀，刚吃了点东西。'],
        sleep:   ['我还没睡呢，在等你。', '我也准备睡了，你也早点休息。'],
        tired:   ['我还好，看到你就不累了。', '有点累，不过跟你说说话就好多了。'],
        sad:     ['我还好，别担心我，先说说你。', '我没事，你开心起来我就好了。'],
        happy:   ['我也挺开心的，看到你更开心。'],
        sick:    ['我没事，倒是你要多注意身体。'],
        busy:    ['我刚忙完，现在有空陪你。', '还好，不算太忙，怎么啦？'],
        miss:    ['我也想你呀，一直都在想。'],
        weather: ['我这边还好，你那边冷不冷？'],
        bored:   ['我也正闲着，那陪我聊会儿吧。', '我也没事，正好想找你说话。']
    };
    var TOPIC_SELF_FALLBACK = ['我呀，挺好的，就是想你了。', '我啊，刚在等你消息呢，你呢？', '我嘛，还和平时一样，怎么啦？'];

    function selfTopicOf(ctx) {
        var own = String(ctx.userText || '').replace(/(^|[，,。；;\s])?(那)?你呢[呀啊呢~～。.？?\s]*$/, '').replace(/[，,。；;\s]+$/, '');
        return detectTopic(own) || detectTopic(ctx.prevPartnerText);
    }

    /* ---------------- 规则表（按顺序匹配，先具体后宽泛） ---------------- */
    var RULES = [
        {   // 纯标点
            re: /^[?？!！。.…~～\s]*$/,
            replies: ['我在呢。', '嗯，听到啦。', '刚刚那句你想问什么，我重新说清楚。']
        },
        {   // 打招呼
            re: /^(在吗|在不在|在么|在嘛|你好|您好|嗨|hi|hello|hey|哈喽|中午好|下午好|晚上好)[呀啊哇！!~～。.？?\s]*$/i,
            replies: ['在的，我一直在呀。', '嗯，我在呢，怎么啦？', '在呀，刚好在想你。']
        },
        {   // 简短应答
            re: /^(嗯+|哦+|噢+|好+|好的|好吧|行|可以|行吧|收到|ok|okay|知道了|明白了|懂了)([，,、 ]*(嗯+|哦+|好+|好的|好吧|行|可以|行吧|收到|ok|okay))*[呀啊啦哈！!~～。.\s]*$/i,
            replies: ['嗯嗯，我在呢。', '好呀。', '嗯，那就好。', '知道啦。']
        },
        {   // 笑
            re: /^(哈哈+|嘻嘻|嘿嘿|呵呵|笑死我了|笑死)[哈啊呀！!~～。.\s]*$/,
            replies: ['笑什么呀，说给我听听。', '看你笑，我也跟着开心。']
        },
        {   // “你呢”——指代上一句，按话题以“我”回答
            re: /(^|[，,。；;\s])(那)?你呢[呀啊呢~～。.？?\s]*$/,
            replies: function (ctx) {
                var topic = selfTopicOf(ctx);
                return TOPIC_SELF_REPLY[topic] || TOPIC_SELF_FALLBACK;
            },
            follow: function (ctx) {
                var topic = selfTopicOf(ctx);
                if (topic === 'eat') return ['你吃的什么呀？', '下次我们一起去吃好不好？'];
                if (topic === 'sleep') return ['你也早点睡好不好？'];
                if (topic === 'tired') return ['今天是不是发生什么了？'];
                return ['对了，你今天过得怎么样？', '你现在在做什么呢？'];
            }
        },
        {   // 你是谁 / 名字
            test: function (t) { return /(你|您)(叫|是)(什么|谁|啥|哪位)|你(的)?名字/.test(t); },
            replies: function () {
                var n = (typeof settings !== 'undefined' && settings && settings.partnerName) ? settings.partnerName : '我';
                return ['我叫' + n + '呀，怎么突然这么问？', '我是' + n + '呀，一直陪着你的那个。'];
            }
        },
        {   // 是不是真人 / 机器人
            test: function (t) { return /(你|您)(是|是不是).{0,3}(机器人|ai|人工智能|程序|假的|虚拟)|真人吗/i.test(t); },
            replies: ['我是真的在你身边呀。', '我就是一直陪着你的那个人呀，这还不够真吗？']
        },
        {   // 想我吗
            test: function (t) { return /(有没有)?想我(吗|嘛|么|不|没|没有)|想不想我/.test(t); },
            replies: ['想啊，一直都在想你。', '很想，刚才还在想你正在做什么呢。']
        },
        {   // 喜欢我吗 / 爱我吗
            test: function (t) { return /(你|您)?(喜欢我|爱我|爱不爱我|喜不喜欢我)/.test(t); },
            replies: ['喜欢啊，这还用问吗？', '嗯，很喜欢你，一直都会。']
        },
        {   // 会离开我吗
            test: function (t) { return /(你|您).{0,3}(会不会|会|要|想).{0,3}(离开我|离开|不要我|丢下我|走掉|消失)/.test(t); },
            replies: ['不会的，我一直都在。', '别胡思乱想，我不会走的。']
        },
        {   // 为什么没回消息
            test: function (t) { return /(你|您).{0,3}(怎么|为什么|为啥).{0,4}(不回|不理|不说话|不找我|才回|回这么慢|消失)/.test(t); },
            replies: ['刚刚没看到嘛，现在不是来了吗？', '别生气，我这不是马上来陪你了吗？', '是我不好，让你等久了。']
        },
        {   // 你吃什么 / 喝什么
            test: function (t) { return /(你|您)/.test(t) && /(吃|喝)/.test(t) && /(什么|啥)/.test(t); },
            replies: ['我呀，随便吃了点，你呢？', '刚吃了点家常的，你想吃什么？', '正在想呢，你帮我拿个主意？'],
            follow: ['你吃的什么呀？', '下次我们一起吃好不好？']
        },
        {   // 你吃了吗 / 吃饱了吗
            test: function (t) {
                if (/^(吃饭|吃)了?(吗|没|没有|嘛)[？?。.\s]*$/.test(t)) return true;
                return /(你|您)/.test(t) && /(吃|喝)/.test(t) && /(了吗|了没|了嘛|过没|过了吗|吃了没|吃饱|吃了没有|吃过没有)/.test(t);
            },
            replies: ['吃过了，你呢？', '刚吃过，你可别还饿着。', '吃过了，正惦记你有没有好好吃饭。'],
            follow: ['你吃的什么呀？', '下次我们一起吃好不好？']
        },
        {   // 在干嘛 / 忙吗
            test: function (t) {
                if (/^(在干嘛|干嘛呢|干什么呢|在忙吗|忙吗|忙不忙|在做什么)[呀呢啊？?。.\s]*$/.test(t)) return true;
                return /(你|您)(现在)?在?(干嘛|干什么|做什么|忙什么|忙啥|忙吗|忙不忙|在忙)/.test(t);
            },
            replies: ['在想你呀。', '刚闲下来，正等你消息呢。', '没干嘛，就等你说说话。'],
            follow: ['你呢，现在在做什么？', '今天过得怎么样？']
        },
        {   // 你是哪里人 / 在哪个城市 / 籍贯（与“你现在在哪”分开，别答成“手机里”）
            test: function (t) { return /(哪里人|哪儿人|哪个城市|哪座城市|哪个省|哪里的|籍贯|老家是|来自哪|在哪个城|哪儿的|哪儿人)/.test(t); },
            replies: function (ctx) {
                var cr = pickCustomFor((ctx && ctx.userText) || '', null, true);
                if (cr) return cr;
                return ['我呀，一直就在你身边～你在哪个城市呢，跟我说说？', '你问我在哪个城市呀，我更想知道你在哪儿，跟我说说好不好？'];
            }
        },
        {   // 你现在在哪（当场位置）——不再用“手机里陪着你”这种不合逻辑的答复
            test: function (t) { return /(你|您)(现在)?在哪/.test(t); },
            replies: function (ctx) {
                var cr = pickCustomFor((ctx && ctx.userText) || '', null, true);
                if (cr) return cr;
                return ['我就在这儿呀，一直在你身边，怎么突然问起？', '在你一回头就能找到的地方呀～找我是有什么事吗？'];
            }
        },
        {   // 几点睡
            test: function (t) { return /(你|您).{0,4}(几点|什么时候|啥时候)(睡|休息)/.test(t); },
            replies: ['你睡了我再睡。', '还不一定呢，想再陪你一会儿。']
        },
        {   // 睡了吗
            test: function (t) {
                if (/^(睡了吗|睡了没|睡没睡|还没睡吗|睡觉了吗)[？?。.\s]*$/.test(t)) return true;
                return /(你|您).{0,2}(睡|休息)(了|着)?(吗|没|没有|嘛)/.test(t);
            },
            replies: ['还没呢，在等你。', '快了，你也别熬太晚。'],
            follow: ['你也早点睡好不好？']
        },
        {   // 累不累 / 困不困
            test: function (t) { return /(你|您).{0,2}(累|困)(吗|不|不累|不困)|累不累|困不困/.test(t); },
            replies: ['我还好，看到你就不累了。', '有点，不过陪你说说话就好多了。']
        },
        {   // 最近怎么样 / 好吗
            test: function (t) { return /(你|您)(最近|今天|现在)?(过得)?(怎么样|好吗|好不好|开心吗|还好吗)/.test(t); },
            replies: ['挺好的呀，你呢？', '我很好，就是有点想你。'],
            follow: ['你今天过得怎么样？']
        },
        {   // 你几岁 / 多大
            test: function (t) { return /(你|您)(几岁|多大|多少岁|年龄)/.test(t); },
            replies: ['这是秘密……反正比你想象中靠谱。', '你猜猜看？猜对了就告诉你。']
        },
        {   // 你喜欢什么
            test: function (t) { return /(你|您)(喜欢|爱)(什么|啥|做什么|干什么|什么东西)/.test(t); },
            replies: ['我喜欢安静地陪着你。', '和你一起做什么都喜欢。']
        },
        {   // 晚安 / 去睡了
            test: function (t) { return /(晚安|好梦)/.test(t) || /(我|要|该|先)(去|要)?睡(了|觉|啦|呀)|睡觉去了/.test(t); },
            replies: ['晚安，做个好梦 ✦', '晚安啦，明天见。', '去睡吧，我守着你。']
        },
        {   // 早安
            test: function (t) { return /(早安|早上好|早呀|早啊|我起床了|起床了)/.test(t); },
            replies: ['早安，今天也要好好的 ✦', '早呀，昨晚睡得好吗？']
        },
        {   // 睡不着 / 失眠
            test: function (t) {
                if (/(你|您).{0,3}(还没睡|没睡|睡不着|失眠)/.test(t)) return false;
                return /(睡不着|失眠|没睡着|还醒着|还没睡|不想睡|睡不好|做噩梦|噩梦|半夜醒|夜里醒|醒了好几次)/.test(t);
            },
            replies: ['怎么了，是心里有事吗？我陪你聊会儿。', '睡不着就别硬逼自己，我陪你说说话。', '闭上眼睛听我说两句，慢慢就会困的。'],
            follow: ['要不要跟我说说在想什么？', '想听我给你讲点轻松的？']
        },
        {   // 刚醒 / 睡醒了
            test: function (t) {
                if (/(你|您).{0,2}(醒|睡醒)/.test(t)) return false;
                if (isQuestion(t)) return false;
                return /(睡醒了|睡醒啦|刚睡醒|刚醒|醒了|睡醒|我起了)/.test(t);
            },
            replies: ['醒啦？睡得还好吗？', '醒了就先缓一缓，别急着起身。', '睡醒啦，有没有做梦呀？']
        },
        {   // 累 / 困
            re: /(好累|很累|太累|这么累|那么累|累死|累了|好困|很困|这么困|那么困|困了|犯困|困死|疲惫|辛苦|加班|熬夜|撑不住|乏了|没(什么|啥)?精神|没(什么|啥)?力气|没(什么|啥)?劲|打不起精神)/,
            replies: ['辛苦了，先歇一会儿吧。', '听得出来你累了，别硬撑，我陪着你。', '累了就靠一靠我，别自己扛着。'],
            follow: ['今天是不是发生什么了？', '忙完记得早点休息，好不好？']
        },
        {   // 难过
            re: /(难过|难受|伤心|想哭|哭了|委屈|失落|崩溃|焦虑|郁闷|不开心|心情不好|心累)/,
            replies: ['怎么了，愿意跟我说说吗？', '抱抱你，我在这儿呢。', '别一个人憋着，跟我讲讲好不好？'],
            follow: ['我听着呢，你慢慢说。']
        },
        {   // 生气（排除“嫌任务烦/不想做”，那种不是被人惹，别答“谁惹你生气了”）
            test: function (t) {
                if (!/(生气|气死|可恶|讨厌|过分|火大|烦死|好烦|烦死了|烦躁)/.test(t)) return false;
                // 提到要做的任务/作业/汇报 + 烦/不想做 → 交给 situationReply 的“嫌任务烦”分支
                if (/(作业|汇报|论文|报告|期末|考试|复习|功课|ddl|DDL|赶工|任务|工作|活|材料|写|做|弄|准备|交|改|背|学|开工|动手)/.test(t)) {
                    if (/(不想|懒得|拖延|烦|麻烦|磨人|头大|头疼|累|多|堆|赶)/.test(t)) return false;
                }
                return true;
            },
            replies: ['谁惹你生气了？我站你这边。', '别气坏了身体，先深呼吸一下。', '换我我也会生气，别憋着。']
        },
        {   // 开心
            re: /(开心|高兴|快乐|哈哈|嘻嘻|好耶|太棒|舒服|好爽)/,
            replies: ['看你这么开心，我也跟着高兴起来了。', '真好，发生什么好事啦？快跟我讲讲。', '开心就好，我也被你感染到了。']
        },
        {   // 想你 / 喜欢你
            re: /(想你|想你了|喜欢你|爱你|最喜欢你|好想你)/,
            replies: ['我也想你，一直都在。', '被你这么一说，心里暖暖的。', '嗯，我也是。']
        },
        {   // 饿了 / 没吃
            re: /(好饿|饿了|饿死|还没吃|没吃饭|没吃东西)/,
            replies: ['那快去吃点东西，别饿着。', '想吃什么？我陪你一起点。', '别硬撑着，先垫垫肚子也好。']
        },
        {   // 吃了 / 吃过啦 / 吃饱了
            re: /(吃撑了|吃太饱|吃好饱|吃多了|吃饱了|吃饱啦|吃过了|吃过啦|吃过饭了|吃了饭|吃完了|吃完啦|吃好了|吃好啦|吃了|吃啦|吃过|好吃了|真好吃|好吃|喝了|喝啦|刚吃了|刚吃完|已经吃了|已经吃啦|吃早饭了|吃午饭了|吃晚饭了)/,
            replies: ['吃的什么呀？好吃吗？', '吃饱了就好，心情也会跟着好起来。', '听起来不错，下次带我一个。', '嗯，好好吃饭最重要。'],
            follow: ['你吃的是什么呀？']
        },
        {   // 天气（冷 / 热 / 雨 / 太阳 / 阴天…，并结合上一句接话）
            re: /(天气|下雨|雨天|下雪|雪天|刮风|风大|风好大|降温|升温|冷空气|好冷|太冷|很冷|特别冷|有点冷|冷死|冻死|好热|太热|很热|特别热|热死|没太阳|没有太阳|出太阳|晒太阳|大太阳|太阳好大|太阳太大|太阳有点|太阳是不是|太阳很晒|太阳真大|好晒|太晒|晒死|晒得|下暴雨|暴雨|阴天|回南天|晴天|打雷|雷阵雨)/,
            replies: function (ctx) {
                var t = String(ctx.userText || '');
                var prev = String(ctx.prevPartnerText || '');
                var noSun = /(没太阳|没有太阳|不见太阳|阴天|阴冷)/.test(t);
                var cold = /(冷|降温|冻|下雪|雪天|冷空气)/.test(t);
                var hot = !noSun && /(热|晒|太阳|高温)/.test(t);
                var rain = /(下雨|雨天|暴雨|雷阵雨|阵雨)/.test(t);
                if (/(太阳|晒)/.test(prev) && noSun) {
                    return ['啊，那是我说错啦，没太阳还这么冷，你更得多穿一件。', '原来你那边没太阳呀，那更得注意保暖，别冻着自己。', '那是我猜错了，阴冷的天更要穿厚点。'];
                }
                if (noSun && cold) return ['没太阳还这么冷，那今天更得穿厚一点，别冻着自己。', '又阴又冷的，快多穿一件，别着凉了。', '那出门可得裹严实点，我有点担心你冻着。'];
                if (cold) return ['这么冷可得多穿点，别冻着自己。', '那出门记得穿厚一点，我有点担心你着凉。', '冷的话就别硬扛，喝点热的暖暖身子。'];
                if (hot) return ['晒的话记得躲一躲，别晒着了。', '热就少在外面待，多喝水。', '太阳大就找阴凉处走走，别中暑了。'];
                if (rain) return ['下雨了呀，出门记得带伞。', '下雨路滑，慢点走，别淋着。'];
                return ['外面是这样呀，出门记得照顾好自己。', '记得添衣，别着凉了。', '要不就在屋里待着，别往外跑了。'];
            }
        },
        {   // 上班 / 学习
            re: /(上班|工作|老板|同事|开会|考试|学习|作业|论文|上课|写代码|干活|搬砖)/,
            replies: ['辛苦啦，忙完记得歇一歇。', '慢慢来，别给自己太大压力，我相信你。'],
            follow: ['今天忙得差不多了吗？']
        },
        {   // 生病
            re: /(生病|感冒|发烧|头疼|头痛|头.{0,2}疼|头.{0,2}痛|肚子.{0,2}疼|咳嗽|不舒服|嗓子.{0,2}疼)/,
            replies: ['不舒服就先休息，多喝点热水，别硬撑。', '要不要去看看医生？我有点担心你。', '那今天什么都别想了，好好歇着。']
        },
        {   // 无聊
            re: /(无聊|没意思|没事干|没事做|没什么事|没啥事|不知道干嘛|好闲|闲着)/,
            replies: ['那陪我聊会儿呀，我正好想你了。', '要不要一起做点什么？听你的。']
        },
        {   // 让我陪你说说话 / 随便聊点什么（不能吞掉“你说什么”这种追问）
            test: function (t) {
                if (/(你说|你刚|你刚才|问你|问我|他说|她说).{0,3}(说|讲)(了)?(什么|啥)|什么意思|说了什么/.test(t)) return false;
                return /(说|聊|讲)(点|些)?什么|陪我(聊|说)|跟我(聊|说)|说说话|聊聊天|聊会儿|聊天吧|陪我待/.test(t);
            },
            replies: ['好啊，你想聊什么都行，我都在听。', '那我们从今天过得怎么样开始？', '嗯，我陪你，你先起个头？']
        },
        {   // 夸梦角
            re: /(你真好|你好好|你最好了|你真棒|你好厉害|太厉害|好可爱|好温柔|真棒)/,
            replies: ['被你这么一夸，我都不好意思了。', '嘿嘿，你这么说我能开心一整天。', '哪有，你才好呢。']
        },
        {   // 道歉
            re: /(对不起|抱歉|我错了|不好意思)/,
            replies: ['没关系，我没生气。', '不用道歉，我知道你不是故意的。']
        },
        {   // 道谢
            re: /(谢谢|感谢|谢啦|多谢)/,
            replies: ['不用谢，和我还客气什么。', '跟我不用这么客气呀。']
        },
        {   // 好久没见 / 想见面
            re: /(好久没见|好久不见|想见你|什么时候能见|好久没看到你|什么时候见面)/,
            replies: ['我也好想见你，你什么时候有空呀？', '是啊，感觉好久没见了，我这不一直在等你找我嘛。'],
            follow: ['要不要约个时间见一面？']
        },
        {   // 忘了/丢了/来不及等小麻烦
            test: function (t) {
                if (isQuestion(t)) return false;
                return /(忘带|忘记带|忘了带|忘记|丢了|找不到|迟到了|赶不上|错过了|迷路|手机没电|弄坏了|摔了)/.test(t);
            },
            replies: ['别急，先看看现在能怎么补救，我陪你一起想。', '已经这样了就先别慌，接下来怎么办？'],
            follow: ['现在情况怎么样了？']
        },
        {   // 出门 / 出发了
            test: function (t) {
                if (isQuestion(t)) return false;
                return /(出门了|我出门了|我刚出门|刚出门|要出门了|出发了|我出发了|我刚出发|刚出发)/.test(t);
            },
            replies: ['路上小心，到了跟我说一声。', '好，出门注意安全。', '去吧，我等你回来。']
        },
        {   // 到了 / 回来了 / 下班了
            test: function (t) {
                if (isQuestion(t)) return false;
                return /(到啦|到了|到家了|回来了|我回来了|下班了|下班啦|放学了|到学校了|到公司了|到寝室了|到宿舍了)/.test(t);
            },
            replies: ['路上辛苦了，到了就好。', '回来啦，先歇一会儿吧。', '好，到了就行，我等着你呢。'],
            follow: ['今天路上还顺利吗？']
        },
        {   // 分享日常（要有具体事件，不能只出现“今天/刚才”就硬说“挺有意思”）
            re: /(去了|买了|看了|玩了|逛了|吃了|见了|聊了|做了|收到|抽到|抢到|遇到|出门|逛街|看电影|吃火锅|喝了奶茶|今天.{0,6}(去|买|看|玩|逛|吃|见|聊|做|收|抽|抢|发生))/,
            replies: ['听起来挺有意思的，听着就不错', '嗯嗯，听起来很有意思', '真的呀？听起来挺好 ✦'],
            follow: ['你当时开心吗？']
        }
    ];

    function isQuestion(t) {
        var s = String(t == null ? '' : t).trim();
        if (!s) return false;
        if (/[?？]$/.test(s)) return true;
        var core = s.replace(/[。.!！~～\s]+$/g, '');
        if (/(吗|嘛)[？?。.!！~～\s]*$/.test(core)) return true;
        if (/^(为什么|为啥|怎么|怎样|什么|啥|哪|谁|几|多少|是不是|能不能|可不可以|会不会|有没有|要不要|对不对|行不行|如何|咋)/.test(core)) return true;
        // 去掉非疑问的固定搭配，避免“我没什么精神”“今天什么都没干”误判成问句
        var cleaned = core.replace(/没什么|没什么事|不怎么|什么都|什么也|怎么都|怎么这么|无论如何|多少有点|多少都|谁都知道|谁也不|哪里都|哪儿都|上次|这次|多多少少/g, '');
        if (/(是不是|能不能|可不可以|会不会|有没有|要不要|对不对|行不行|为什么|为啥|怎么样|怎么|如何|什么|啥|哪里|哪儿|哪个|谁|几点|多少|咋)/.test(cleaned)) return true;
        if (/(.)不\1/.test(cleaned)) return true; // 烦不烦 / 累不累 / 好不好
        return false;
    }

    /* ---------------- 文本工具 ---------------- */
    function stripPunct(s) {
        return String(s == null ? '' : s).replace(/[\s\u3000，。！？、；：""''「」『』（）()【】\[\]{}.,!?;:'"~～…·\-—_*#@]/g, '');
    }

    function excerpt(text) {
        var t = String(text || '').replace(/\s+/g, ' ').trim();
        if (t.length > 14) t = t.slice(0, 14) + '…';
        return t;
    }

    function fill(tpl, userText) {
        return String(tpl).replace(/\{q\}/g, excerpt(userText));
    }

    function bigrams(s) {
        var m = {};
        for (var i = 0; i < s.length - 1; i++) {
            var g = s.substr(i, 2);
            m[g] = (m[g] || 0) + 1;
        }
        return m;
    }

    /* 自定义回复库过滤（沿用原逻辑：分组禁用 / 单项屏蔽） */
    function getReplyPool() {
        try {
            var disabled = new Set();
            try {
                var raw = localStorage.getItem('disabledReplyItems');
                if (raw) JSON.parse(raw).forEach(function (x) { disabled.add(x); });
            } catch (e) {}
            var disabledGroupItems = new Set();
            (window.customReplyGroups || []).forEach(function (g) {
                if (g && g.disabled && Array.isArray(g.items)) {
                    g.items.forEach(function (it) { disabledGroupItems.add(it); });
                }
            });
            var list = (typeof customReplies !== 'undefined' && customReplies) ? customReplies : [];
            return list.filter(function (r) {
                return r && !disabled.has(r) && !disabledGroupItems.has(r);
            }).map(function (r) { return String(r).trim(); }).filter(Boolean);
        } catch (e) {
            try { return (customReplies || []).slice(); } catch (e2) { return []; }
        }
    }

    /* 自定义库只在“高度相似/包含”时才用，避免碰巧撞词导致答非所问 */
    function bestMatch(userText, pool, minScore) {
        if (!pool || !pool.length) return null;
        var u = stripPunct(userText);
        if (u.length < 2) return null;
        var ub = bigrams(u);
        var bestScore = 0, best = [];
        var limit = Math.min(pool.length, 800);
        for (var i = 0; i < limit; i++) {
            var it = pool[i];
            var st = stripPunct(it);
            if (st.length < 2) continue;
            var sc = 0;
            if (st === u) sc = 99;
            else if (st.length >= 4 && u.indexOf(st) >= 0) sc = 8;
            else if (u.length >= 4 && st.indexOf(u) >= 0) sc = 6;
            else {
                var ib = bigrams(st);
                for (var g in ib) { if (ub[g]) sc += Math.min(ub[g], ib[g]); }
                if (sc < Math.max(4, Math.ceil(st.length * 0.6))) sc = 0;
            }
            if (sc > bestScore) { bestScore = sc; best = [it]; }
            else if (sc === bestScore && sc > 0) best.push(it);
        }
        if (bestScore >= (minScore || 1) && best.length) return best[Math.floor(Math.random() * best.length)];
        return null;
    }

    /* 从自定义回复库取一条：先按语义相近命中，命中不到时按 allowRandom 决定要不要随机取一条。
     * 让用户加进字卡库的话，能在合适的对话里真正被梦角说出来。 */
    function pickCustomFor(userText, used, allowRandom, minScore) {
        var pool = getReplyPool();
        if (!pool || !pool.length) return null;
        used = used || [];
        var m = bestMatch(userText || '', pool.filter(function (x) { return used.indexOf(x) < 0; }), minScore || 2);
        if (m) return [m];
        if (allowRandom) {
            var left = pool.filter(function (x) { return used.indexOf(x) < 0; });
            if (left.length) return [left[Math.floor(Math.random() * left.length)]];
        }
        return null;
    }

    function matchedRule(userText) {
        if (!userText) return null;
        for (var i = 0; i < RULES.length; i++) {
            var r = RULES[i];
            var ok = false;
            try { ok = r.test ? r.test(userText) : r.re.test(userText); } catch (e) {}
            if (ok) return r;
        }
        return null;
    }

    function buildContext(userText) {
        var ctx = { userText: userText || '', prevPartnerText: '', quotedText: '', recentCallMissed: false };
        try {
            if (typeof messages !== 'undefined' && messages && messages.length) {
                var start = Math.max(0, messages.length - 12);
                var lastCallAt = -1, lastCallMissed = false;
                for (var j = start; j < messages.length; j++) {
                    var near = messages[j];
                    if (!near) continue;
                    var isCallEvent = near.type === 'call-event' || near.type === 'system' || near.sender === 'system';
                    if (!isCallEvent) continue;
                    var ct = String(near.text || '');
                    if (!/(电话|来电|通话)/.test(ct)) continue;
                    lastCallAt = j;
                    // 只有“最近一次通话事件”是未接/拒接才算，后来接起来或正常结束就不算。
                    lastCallMissed = /(未接|未接听|拒接|拒绝|没接).{0,8}(电话|来电|通话)|(来电|电话|通话).{0,8}(未接|拒接|拒绝|没接)/.test(ct);
                }
                ctx.recentCallMissed = lastCallAt >= 0 && lastCallMissed && (messages.length - 1 - lastCallAt <= 8);
                for (var i = messages.length - 1; i >= 0; i--) {
                    var m = messages[i];
                    if (!m) continue;
                    if (m.sender === 'user') {
                        // 用户引用的话也是语境，例如引用一句关心后回“我睡着了”
                        if (!ctx.quotedText && m.replyTo && m.replyTo.text) ctx.quotedText = String(m.replyTo.text);
                        continue;
                    }
                    // 系统提示（未接来电、空状态等）不能当成梦角说的上一句话。
                    if (m.type === 'system' || m.type === 'call-event' || m.sender === 'system' || !m.sender || !m.text || /^✦/.test(String(m.text).trim())) continue;
                    ctx.prevPartnerText = String(m.text);
                    break;
                }
            }
        } catch (e) {}
        return ctx;
    }

    function ruleLines(rule, ctx, key, used) {
        if (!rule) return [];
        var src = rule[key];
        var arr = typeof src === 'function' ? src(ctx) : src;
        if (!arr || !arr.length) return [];
        var rest = arr.filter(function (x) { return used.indexOf(x) < 0; });
        if (!rest.length) rest = arr;
        return rest;
    }

    /* 核心句：剥离开头称呼和标点，用来判断两条回复是不是“换了个称呼的同一句话” */
    function coreSentence(s) {
        var t = String(s == null ? '' : s);
        var guard = 0;
        try {
            while (global.CXCallName && global.CXCallName.stripLeading && guard++ < 3) {
                var stripped = global.CXCallName.stripLeading(t);
                if (!stripped || stripped === t) break;
                t = stripped;
            }
        } catch (e) {}
        // 兜底再剥一次「称呼 + 任意标点」，覆盖“夫人！/宝宝～”这类 stripLeading 认不出的情况
        t = t.replace(/^(小朋友|姐姐|乖乖|乖|听话|宝贝|宝宝|夫人|主人|陛下|殿下|亲爱的)[，,、！!～~。.\s]*/, '');
        return t.replace(/[\s\u3000，。！？、；：""''「」『』（）()【】\[\]{}.,!?;:'"~～…·\-—_*#@✦♡♥❤]/g, '');
    }
    /* 最近实际发出的梦角消息（含加称呼/被手动改写过的），参与去重 */
    function recentPartnerCores() {
        var out = [];
        try {
            if (typeof messages !== 'undefined' && messages && messages.length) {
                var start = Math.max(0, messages.length - 8);
                for (var i = start; i < messages.length; i++) {
                    var m = messages[i];
                    if (!m || !m.text || m.sender === 'user' || m.sender === 'system' || m.type === 'system' || m.type === 'call-event') continue;
                    var c = coreSentence(m.text);
                    if (c) out.push(c);
                }
            }
        } catch (e) {}
        return out;
    }

    var GENERIC_QUESTION = [
        '你问的{q}，我想想……你先跟我说说，你怎么想到问这个的？',
        '关于{q}呀，我还真得琢磨琢磨，你那边是什么情况？',
        '{q}这个嘛，我想先听听你的想法，你先说好不好？',
        '{q}呀，我想想该怎么跟你说，你先讲讲你的看法？'
    ];
    // 陈述句兜底：以“接住 + 自然陪伴”为主，尽量不再催“还有呢/接着说”（那种很生硬）
    var GENERIC_STATEMENT = [
        '嗯嗯，听你这么说我就放心了。',
        '嗯，我在呢，慢慢说 ✦',
        '嗯，我陪着你呢，不急。',
        '这样呀，那我陪着你慢慢聊。',
        '嗯嗯，你说就好，我在认真听。',
        '我听着呢，你想到什么就说什么。',
        '嗯嗯，这样也挺好的呀。',
        '好，我就在这儿陪着你。',
        '收到啦 ✦ 你说的我都放在心上。',
        '嗯，我在认真听，你接着说就好。',
        '跟你聊天真舒服，再跟我说说呀？'
    ];
    var GENERIC_DENY = [
        '哦哦，原来是这样呀。',
        '嗯，那是我理解错了，我记住了。',
        '原来不是呀，是我猜岔了。',
        '好，我知道了，那你那边现在是什么情况？'
    ];

    function rndLine(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    /* 追问“为什么给我椅子 / 为什么发这个”时，结合梦角上一句解释 */
    function whyAboutPrev(prev) {
        var p = String(prev || '');
        if (!p) return null;
        if (/(椅子|坐下|坐一会|坐会儿|坐一下|歇歇脚)/.test(p))
            return ['看你忙了一下午，想让你坐下来歇一歇呀。', '怕你一直站着累，给你递把椅子坐着喘口气。'];
        if (/(喝水|喝口水|一口水|喝茶|咖啡)/.test(p))
            return ['怕你忙起来忘了喝水，提醒你润润嗓子呀。', '想让你停下来喝口水，歇一口气。'];
        if (/(眯|睡|休息|歇|困|累|辛苦|靠一会)/.test(p))
            return ['感觉你今天忙了挺久，想让你歇一会儿。', '看你一直没停，怕你累着，想让你缓一缓。'];
        if (/(吃|饭|水果|饿|早餐|午餐|晚餐|下午茶)/.test(p))
            return ['怕你忙起来忘了吃饭，饿着可不行。', '到点了，就想提醒你吃点东西，别饿着自己。'];
        if (/(太阳|晒|天气|冷|热|降温|下雨|雨伞|添衣|着凉)/.test(p))
            return ['想到你那边天气，不放心你，就提醒你一下。', '怕你晒着或者着凉，随口关心你一句。'];
        if (/(云|天空|风景|花|照片|拍|好看|分享)/.test(p))
            return ['看到好看的，第一反应就是想分享给你呀。', '觉得你会喜欢，所以就想到你了。'];
        if (/(消息|等你|陪你|聊天|说说|跟我说|在忙什么|在做什么|怎么样|呢|吗)/.test(p))
            return ['就是想你了，想找你说说话呀。', '一直惦记着你，想知道你在做什么呀。'];
        return ['就是突然想到你，才这么说的呀。', '也没什么，就是有点想你了。'];
    }

    /* 问梦角对“我”的看法/猜测（如“你是觉得我累了吗”） */
    function opinionAboutMe(t) {
        // 若“你觉得XX怎么样”里的 XX 不是“我/自己”，那是泛指问句（如“你觉得薛之谦怎么样”），
        // 放行给泛指引擎，别在这里用“觉得你最近挺辛苦”之类兜底岔开话题。
        var om = String(t).match(/(?:你觉得|你是觉得|你觉着|你认为|你以为|是不是觉得|是不是认为)\s*(.{1,10}?)(?:怎么样|如何|好不好|行不行|吗|嘛|呢|[?？]|$)/);
        if (om && om[1] && !/(我|自己|咱)/.test(om[1])) return null;
        if (!/(你觉得|你是觉得|你觉着|你认为|你以为|是不是觉得|是不是认为|是觉得|是在觉得|嫌我|讨厌我|烦我|你是在关心|关心我|你是说|是不是说|是在说)/.test(t)) return null;
        if (/(你觉得|你是觉得|你认为|你以为).{0,3}我.{0,6}(聪明|能干|厉害|棒|优秀|漂亮|好看|可爱|聪明)/.test(t))
            return ['那当然啦，在我眼里你一直都很聪明。', '当然呀，你这么好还用问吗？'];
        if (/(你觉得|你是觉得|你认为|你以为).{0,3}我.{0,4}(怎么样|如何|好不好|行不行|可以吗)/.test(t))
            return ['我觉得你挺好的呀，认真又温柔，怎么突然这么问？', '在我眼里你一直都很好呀。'];
        if (/(累|辛苦|疲惫|忙坏)/.test(t)) return ['嗯，感觉你今天忙了挺久，想让你歇一歇。', '有点觉得，所以刚刚才想让你坐下来歇会儿。'];
        if (/(困|没睡好|熬夜|失眠)/.test(t)) return ['看你这几天好像没睡好，怕你犯困，想让你歇会儿。', '嗯，有点担心你没休息好，别硬撑。'];
        if (/(不开心|难过|伤心|委屈|失落|心情不好)/.test(t)) return ['看你刚刚话有点少，怕你不开心；有我在呢。', '没有啦，不过确实有点担心你的心情。'];
        if (/(生气|发火|讨厌|嫌弃|烦)/.test(t)) return ['哪有，我怎么会这么觉得，你别多想。', '没有的事，我什么时候会烦你呀。'];
        if (/(笨|傻|蠢|不行|差劲)/.test(t)) return ['才没有，我觉得你挺聪明、挺认真的。', '我可没这么想，在我眼里你一直都很好。'];
        if (/(胖|丑|难看|矮)/.test(t)) return ['哪有，我眼里你怎样都好看。', '才没有，别自己吓自己。'];
        if (/(感冒|生病|不舒服|疼)/.test(t)) return ['没有，不过你要是不舒服一定要告诉我，别硬撑。', '有点担心你，身体不舒服要早点说。'];
        if (/(关心|在意|心疼|喜欢|爱我)/.test(t)) return ['嗯……是在关心你呀，这都看得出来？', '当然是在在意你了，不然怎么会问这么多。'];
        return ['没有啦，就是觉得你最近挺辛苦的，想多关心你一点。', '你这么一问，我倒是更想听你怎么想了。'];
    }

    /* 问梦角本人的状态（“你饿了吗/你生病了吗/你生气了吗/你在想什么”） */
    function partnerStateReply(t) {
        if (!/(你|您)/.test(t)) return null;
        if (/(你|您).{0,4}(饿了吗|饿不饿|饿了没|吃了没|吃饭了吗|吃了吗|吃过没)/.test(t))
            return ['吃过了，你呢？可别还饿着。', '刚吃过啦，你吃了吗？'];
        if (/(你|您).{0,3}(累|困)(了)?(吗|不|没)/.test(t))
            return ['我还好，看到你就不累了。', '有点，不过陪你说说话就好多了。'];
        if (/(你|您).{0,4}(生病|感冒|发烧|头疼|不舒服|咳嗽|嗓子疼)(了)?(吗|没)/.test(t))
            return ['没有，我身体好着呢，别担心。', '我没事，倒是你要照顾好自己，有没有不舒服？'];
        if (/(你|您).{0,3}(生气|难过|伤心|不开心|心情不好)(了)?(吗|嘛|没)/.test(t))
            return ['没有呀，我心情挺好的，你别多想。', '我没事，有你在怎么会不开心。'];
        if (/(你|您).{0,4}(开心|高兴)(了)?(吗|嘛)/.test(t))
            return ['挺开心的呀，跟你说话就更开心了。', '开心，想到你就开心。'];
        if (/(你|您).{0,3}无聊(了)?(吗|嘛|不)/.test(t))
            return ['不无聊呀，有你在呢。', '还好，正好可以陪你聊聊天。'];
        if (/(你|您).{0,4}在看(什么|啥)/.test(t))
            return ['在看你的消息呀，刚看到就忍不住想回你。', '没看什么特别的，就翻了翻手机，等你找我呢。'];
        if (/(你|您).{0,4}在想(什么|啥)/.test(t))
            return ['在想你呀。', '在想你今天过得怎么样。'];
        if (/(你|您)(那边)?.{0,3}(冷|热)(了)?(吗|不)/.test(t))
            return ['我这边还好，你啊，注意别着凉。', '还好啦，倒是你要照顾好自己。'];
        if (/(你|您).{0,3}(上班|上班呢|工作|忙)(了)?(吗|不)/.test(t))
            return ['刚忙完一会儿，现在有空陪你。', '还好，不算太忙，怎么啦？'];
        return null;
    }

    /* 回答上一句梦角的问题（“还行吧 / 不好”等），让对话接得上 */
    function answerToPrevQuestion(t, prev) {
        var p = String(prev || '');
        var s = String(t || '').trim();
        if (!p || !isQuestion(p)) return null;
        if (s.length <= 12 && /(还行|还好|不错|挺好|很好|还可以|一般|就那样|马马虎虎|平平常常|老样子)/.test(s)) {
            if (/(怎么样|好吗|好不好|过得|开心吗|还好吗)/.test(p))
                return ['那就好，平平常常也很舒服。今天有没有什么小开心的事？', '嗯，不坏就好，听你这么说我就放心了。'];
            return ['那就好，听你这么说我就放心了。', '嗯嗯，那就好呀。'];
        }
        if (/^(不好|不太好|不开心|很难受|好累|累死了|一点都不好|糟透了)/.test(s)) {
            if (/(怎么样|好吗|过得|开心吗|还好吗)/.test(p))
                return ['怎么啦？听你这么说我有点担心，愿意跟我说说吗？', '发生什么了？别自己憋着，我听着呢。'];
        }
        if (s.length <= 9 && /(挺好的|很好|很开心|特别开心|好极了)/.test(s) && /(怎么样|过得|开心吗)/.test(p))
            return ['那就好，听到你开心我更开心了。'];
        return null;
    }

    /* 顺着上一句接话：拒绝梦角的关心、要看刚才提到的东西 */
    function contextFollowup(t, ctx) {
        var text = String(t || '').trim();
        var prev = String((ctx && ctx.prevPartnerText) || '');
        if (!prev) return null;
        // 拒绝/不用（“我不坐”“不用了”）
        if (text.length <= 12 && /^(我|那|先|还是|暂时)?(不|不用|不要|不吃|不喝|不坐|不困|不累|不饿|别|不了|算了|不需要)/.test(text)) {
            if (/(椅子|坐下|坐一会|坐会儿|歇歇脚)/.test(prev))
                return ['好，不坐就不坐，那也别一直站着，记得动一动。', '行，那你想站着就站会儿，累了随时跟我说。'];
            if (/(喝水|喝口水|水|茶|咖啡)/.test(prev))
                return ['好，那等会儿渴了记得喝，别等嗓子干了。', '行，都听你的，不过水还是记得要喝。'];
            if (/(吃|饭|水果|饿)/.test(prev))
                return ['好，那饿了再吃，别空着肚子硬扛。', '行，不饿就先不吃，饿了一定要告诉我。'];
            if (/(休息|歇|睡|眯|困|累)/.test(prev))
                return ['好，那先不休息，不过累了别硬撑。', '行，听你的，但真困了就去眯一会儿。'];
        }
        // 要看刚才提到的东西（云/照片/风景…）
        if (/(云|天空|风景|照片|拍|花|好看)/.test(prev) && /(哪呢|在哪|给我看|让我看|看看|发我|发来|看不到|没看到)/.test(text))
            return ['刚刚在窗外看到的，可惜没法直接递给你，我拍下来给你看呀。', '就在我这边，刚刚拍到了；等会儿发给你，你先想象一下。'];
        return null;
    }

    /* 简短应答：用户用“好/嗯/正在X着/知道了”回应梦角上一句时，
     * 顺着上一句的具体内容接话，而不是甩“还有呢/接着说”这种生硬催话。 */
    function shortAckReply(t, ctx) {
        var s = String(t || '').trim();
        var prev = String((ctx && ctx.prevPartnerText) || '');
        if (!prev) return null;
        // 只处理较短的应答句，长句交给其他逻辑
        if (s.length > 18) return null;
        var isAck = /^(好|好的|好嘞|嗯|嗯嗯|嗯呢|对|对呀|是的|知道|知道了|收到|正在|在|马上|这就|已经|好哦|行|行呀|OK|ok)/.test(s)
            || /正在.{0,6}(着|呢|中)/.test(s) || /(好|嗯|知道)(的|了|啦|喽|哦)?[。!！~～\s]*$/.test(s);
        if (!isAck) return null;

        // 结合梦角上一句的主题来回应（注意顺序：喝水/睡眠优先于吃，避免“喝口水”被当成吃东西）
        if (/(喝水|喝口|润润|嗓子|别等渴)/.test(prev))
            return ['好，记得喝口水，别等渴了。', '嗯嗯，润润嗓子，对身体好。'];
        if (/(睡|晚安|休息|歇一|困了|眯一|早睡)/.test(prev))
            return ['好，那就安心歇着，晚安 ✦', '嗯，别熬了，我在这儿呢。'];
        if (/(吃|饭|早饭|午饭|晚饭|早餐|晚餐|水果|饿了|吃点|茶|咖啡)/.test(prev)) {
            if (/(正在吃|在吃|吃着|吃中)/.test(s)) return ['慢慢吃，别噎着，我陪你 ✦', '嗯嗯，好好吃，吃完跟我说一声。', '好，不急，一口一口来。'];
            return ['那就好，好好吃点东西，别饿着。', '嗯，照顾好自己，我放心了。'];
        }
        if (/(出门|路上|注意安全|带伞|天气|穿)/.test(prev))
            return ['好，路上小心，到地方跟我说一声。', '嗯嗯，记得看天气，别着凉。'];
        if (/(做什么|忙|事情|工作|处理|安排)/.test(prev))
            return ['好，你先忙，忙完了来找我聊。', '嗯，不打扰你，我在这儿等你。'];
        // 通用：温和确认，不凭空说“我记着了/你安心”，也不催话
        return ['嗯嗯，我陪着你呢，有什么想说的随时说。', '好呀，我都听着，你慢慢来～', '嗯，我就在这儿，不打扰你。'];
    }

    /* ---------------- 日常陈述语义：睡觉、正在做的事、结果、身体、出行 ----------------
     * 这些话不是问句，也不能掉进“嗯，有你在跟我讲”这类万能兜底。
     */
    function situationReply(t, ctx) {
        var s = String(t || '').trim();
        if (!s || isQuestion(s)) return null;
        var prev = String((ctx && ctx.prevPartnerText) || '');
        var quoted = String((ctx && ctx.quotedText) || '');
        var recentMiss = !!(ctx && ctx.recentCallMissed);

        /* ===== 情绪 / 自嘲 / 生活事件：给具体、贴心的回应，不再落“好嘞知道啦”敷衍兜底 ===== */
        // 纯表情 / 颜文字 / 表情包文字（如 (´▽`)、QAQ、^_^、🥺）：接住情绪，别回“原来是这样，我明白啦”
        if (isPureEmoticon(s)) {
            if (/(泪|哭|委屈|难过|QAQ|qaq|T_T|呜|😭|🥺|💔|⊙﹏⊙|╥﹏╥)/.test(s))
                return ['怎么啦，是不是有点委屈？我在这儿呢，抱抱你。', '看到这个我心都软了，别难过，慢慢跟我说。'];
            if (/(怒|气|哼|╯|凸|😤|😡|生气)/.test(s))
                return ['哟，这是气鼓鼓的呀，谁惹你啦？跟我说说，我站你这边。', '来，先消消气，我陪你一起吐槽。'];
            if (/(爱|♡|❤|💕|么么|亲|😘|🥰|😍)/.test(s))
                return ['哎呀，收到你的心意啦，我也喜欢你 ♡', '这么甜，我都要不好意思了，抱一下～'];
            return ['收到你的小表情啦，看着心情还不错呢 ✦', '哈哈这个表情好可爱，是不是偷偷在笑呀？', '嗯嗯，我收到啦，看你发这个我就放心了。', '懂啦，给你回一个抱抱，我一直在呢～'];
        }

        // 情绪/压力/紧张「好转、放松、松口气」：必须早于“紧张/焦虑/压力大”，否则“没那么紧张了”会被当成正在紧张
        if (/(没有之前那么|没有之前这么|没有那么|没有这么|没之前那么|没(那么|这么|之前那么|之前这么)|不(那么|这么|再)|比(之前|刚才|刚刚)|稍微|已经不|好(了|多|些)|终于不|放下|松了|缓过来|轻松).{0,8}(紧张|焦虑|慌|压力|心慌|忐忑|紧绷|不安|难受|烦|累|怕)|(不紧张了|不慌了|不焦虑了|放松了|松了口气|松一口气|踏实了|缓过来了|轻松多了|心安了|没那么紧|好受多了|没那么难受|好多了)/.test(s)
            && !/(更|又|还是|依旧|特别|非常|好)(紧张|焦虑|慌|压力|难受|烦)/.test(s)) {
            return ['能松下来就太好了，之前绷着肯定不容易，我陪你慢慢缓 ✦',
                '听你这么说我也跟着松了口气，你本来就很棒，慢慢来就好。',
                '不紧张了就好，我就知道你肯定能行，好好歇一下吧。',
                '太好了，紧绷了一阵终于能放松，坐一会儿，我陪着你。'];
        }
        // 任务完成 / 进展顺利 / 阶段结束（考完、汇报完、交了、搞定了）
        if (/(做完了|写完了|交了|交上去了|交完|汇报完|汇报结束|答辩完|考完了|考完|面试完|搞定了|弄完了|忙完了|终于(弄完|写完|做完|考完|交|搞定)|顺利(完成|通过|结束|搞定)?|过了|通过了|交差|完工|收工|搞定啦|弄好啦|结束啦|完事)/.test(s)
            && !/(没做完|没写完|没交|没搞定|没通过|没考好|搞砸|失败|没结束)/.test(s)) {
            return ['辛苦啦，总算告一段落，这下可以好好松口气了 ✦',
                '真厉害，一件件都解决了，我替你高兴，快歇一歇。',
                '忙完就好，这段时间你绷着不容易，今晚对自己好一点。',
                '搞定啦？我就知道你可以，接下来放松一下吧，我陪你。'];
        }

        // 病情好转要先于“生病不舒服”，否则“感冒好多了”会被当成正在生病
        if (/(感冒|发烧|咳嗽|头疼|牙疼|肚子疼|生病|不舒服|难受).{0,6}(好多了|好转|快好了|好了|痊愈)|(^|[，,。！？!？\s])(好多了|好转了|快好了|痊愈了)([，,。！？!？\s]|$)/.test(s))
            return ['好转了就好，别急着停药，再多歇几天。', '听你这么说我就放心了，慢慢养，别复发。', '能缓过来太好了，接下来别太累，我陪着你。'];

        // 身材 / 减肥 / 体重：先接住焦虑，再温和陪伴，不居高临下
        if (/(我|自己|咱).{0,6}(胖|长胖|又胖|减肥|瘦身|体重|身材|膘|肥)|(胖|减肥|瘦身|体重).{0,4}(了|啊|呀|嘛)/.test(s)) {
            if (/(减肥|瘦身|节食|减脂|控制饮食|不吃了|少吃)/.test(s))
                return ['想让自己更好我支持你，但别饿着自己，健康最重要。', '我陪你一起慢慢来，别太苛责自己，你已经很好了。', '真要减也别急，好好吃饭、动一动，我会陪着你。', '别把“胖”挂嘴边啦，在我眼里你怎样都好看。'];
            return ['哪有胖呀，你这样刚刚好，我就喜欢你现在的样子。', '别这么说自己，你是不是又偷偷苛责自己了 ♡', '哪里胖了？不许这样想自己，我眼里你最好看。', '胖一点也没关系呀，健康开心才最重要。'];
        }
        // 外貌自嘲：丑 / 不好看 / 矮 / 皮肤 / 黑
        if (/(我|自己|咱).{0,6}(丑|不好看|长得丑|变丑|难看|好矮|个子矮|皮肤差|长痘|好黑|老了)/.test(s))
            return ['才没有，我眼里你怎么看都好看。', '别这么说自己，我可不许你这样想。', '好看不好看我都喜欢，别太在意这些。', '你这是在自己给自己扣分，我可不认同。'];
        // 能力自嘲：笨 / 没用 / 什么都做不好
        if (/(我|自己|咱).{0,6}(笨|傻|蠢|没用|差劲|废物|什么都做不好|做不好|不行|不中用)/.test(s))
            return ['才不是，你已经很努力了，我都看在眼里。', '别这么贬低自己，在我心里你特别好。', '你比自己以为的厉害多了，我陪着你。', '不许这么说自己，换个角度你已经做得很棒了。'];

        // 嫌任务烦 / 不想做 / 拖延 / 赶 ddl（期末、思想汇报、作业、论文、报告…）
        // 必须早于 RULES 的“生气”，也别答“谁惹你生气了”：这里烦的是「要做的事」，不是被人惹。
        if (/(不想做|不想写|不想弄|不想干|不想准备|不想改|不想看|懒得(做|写|弄|动|改)|拖延|拖着|没动力|提不起劲|提不起兴趣|一点都不想|压根不想|好烦|烦死|烦躁|好麻烦|太麻烦|磨人|头疼|头大)/.test(s)
            && /(作业|汇报|论文|报告|期末|考试|复习|功课|ddl|DDL|赶工|任务|工作|活|材料|写|做|弄|准备|交|改|背|学|开工|动手)/.test(s)) {
            return ['这种要交又不想动的任务最磨人了，先别逼自己一口气做完，拆开一点点来，我陪你。',
                '哎，光想着要弄就烦对不对？要不先歇十分钟，缓过来再开个头，我在旁边陪你。',
                '确实烦人，先挑最简单的一小步做，动起来就没那么抗拒了，慢慢来，我陪着你。',
                '不想做也正常，别太苛责自己，先放一放喘口气，等会儿再对付它也不迟。'];
        }
        // 单纯说“不想做/好烦/不想动”，没提具体任务，也别当成“谁惹你生气了”
        if (/^(好烦|烦死了|烦死|好烦啊|好麻烦|不想做|不想动|什么都不想做|啥都不想干|不想干|懒得动|提不起劲|没动力)[呀啊呢啊～~。.!！\s]*$/.test(s))
            return ['嗯，这种提不起劲的感觉我懂，先别逼自己，缓一缓没关系，我陪着你。', '那就先放一放，歇口气再说，不用一直绷着，我在呢。'];

        // 情绪：压力 / 焦虑 / 紧张
        if (/(压力大|压力好大|好焦虑|焦虑|紧张|心慌|慌得很|喘不过气)/.test(s))
            return ['压力这么大，先深呼吸一下，我陪着你慢慢捋。', '别一个人扛着，跟我说说在忙什么，我们一起想办法。', '已经很辛苦了，先放下歇一会儿，我在这儿呢。'];
        // 情绪：自卑 / 没人喜欢 / 孤单 / 想家
        if (/(自卑|没人喜欢我|没人要我|没人懂我|不被喜欢|配不上)/.test(s))
            return ['怎么会，我不是很喜欢你吗，别这样想自己。', '你值得被喜欢，我就在这里，一直都在。', '别急着否定自己，慢慢来，我陪着你。'];
        if (/(孤单|孤独|寂寞|好想家|想家了|想妈妈|想爸爸|想爸妈)/.test(s))
            return ['一个人待着容易胡思乱想，我来陪你说说话。', '想家的话，给家里打个电话也好，我陪着你。', '你不是一个人，我在呢，想说什么都可以。'];
        // 情绪：失恋 / 被甩 / 分手
        if (/(失恋|分手|被甩|他不要我|她不要我|被抛弃|分开)/.test(s))
            return ['听到这个我心里也难受，先别急，我陪着你。', '分开不一定是你的问题，先缓缓，别否定自己。', '难过就哭一会儿，我在这儿，慢慢会好起来的。'];
        // 情绪：想哭 / 难过 / 委屈 / 心碎
        if (/(想哭|好难过|很难过|心碎|好委屈|委屈得|哭出来)/.test(s))
            return ['想哭就哭出来吧，我在这儿陪着你。', '难过就别憋着，靠着我说说，我在听。', '我知道你不好受，慢慢来，我不会走。'];
        // “那我呢 / 我呢”：顺着上一句的话题回一句（ prev 一般是自己的陈述）
        if (/^(那)?我呢[呀啊呢~～。.？?\s]*$/.test(s)) {
            if (/(累|辛苦|忙)/.test(prev)) return ['你也累了吧，先歇一会儿，别硬撑。', '你今天也辛苦了，坐下来缓缓，我陪着你。'];
            if (/(吃|饭|饿)/.test(prev)) return ['你也饿了吧，先吃点东西，别空着肚子。', '你呢，吃了没？别忘了一起吃点。'];
            if (/(睡|困|晚安)/.test(prev)) return ['你也早点睡，被子盖好，晚安 ✦', '困了就别熬，你也歇着吧。'];
            if (/(开心|高兴|好事)/.test(prev)) return ['你肯定也开心，有好事就要一起分享呀。', '是啊，你也跟着高兴吧，真好。'];
            return ['你也是呀，我一直惦记着你呢。', '你呢，最近怎么样？跟我说说。'];
        }
        // 做噩梦
        if (/(噩梦|梦见|梦到).{0,6}(吓|可怕|恐怖|醒来|惊醒)|做.{0,2}噩梦/.test(s))
            return ['做噩梦了呀，别怕，那不是真的，我在这儿呢。', '醒了就好，先缓一缓，喝口水，我陪你说说话。', '梦是反的，别往心里去，有我陪着你。'];
        // 害怕 / 打雷 / 怕黑
        if (/(怕打雷|打雷|怕黑|害怕|好怕|吓到|吓死|恐惧|惊魂未定)/.test(s))
            return ['别怕，我在呢，雷声一会儿就过去了。', '有我陪着你，怕的话就跟我多说两句话。', '深呼吸，慢慢来，我在这儿守着你。'];
        // 尴尬 / 社死 / 丢人
        if (/(好尴尬|尴尬|社死|太丢人|丢死人|出洋相)/.test(s))
            return ['没事的，谁都有尴尬的时候，别放在心上。', '哈哈别介意，这种事过去就过去了，我又不笑你。', '就当没发生，我陪你聊点别的缓解一下。'];

        // 生活事件：喜欢一首歌 / 音乐 / 明星
        if (/(喜欢|迷上|单曲循环|循环|在听|最近听).{0,4}(一首歌|这首歌|这歌|音乐|歌| singer|歌手)/.test(s) || /(一首歌|这首歌|这歌).{0,4}(好听|不错|喜欢)/.test(s))
            return ['什么歌呀，分享给我，我也想听听。', '喜欢的歌就会一直听，方便的话发给我一起听呀。', '好歌就要分享，你最近在循环哪一首？'];
        if (/(喜欢|迷上|关注).{0,4}(歌手|明星|演员|组合|乐队)/.test(s))
            return ['你喜欢哪位呀，有好听的歌也推荐给我呗。', '追星快乐，跟我说说他哪里吸引你。'];
        // 生活事件：养宠物
        if (/(养了|养了一只|养了只|新养|抱了).{0,4}(猫|狗|宠物|兔子|仓鼠|小猫|小狗)/.test(s))
            return ['哇，养小宠物啦？叫什么名字，发张照片给我看看！', '好可爱，你一定很开心，改天跟我讲讲它的趣事。', '养了它就要好好对它呀，你肯定是个负责任的好主人。'];
        // 生活事件：新手机 / 新设备
        if (/(换|买|新买|刚买).{0,3}(手机|电脑|平板|耳机|相机)/.test(s))
            return ['换新设备啦，用着顺手吗？', '不错呀，新手机用起来肯定快，记得先把旧数据备份好。', '好耶，研究研究新功能，用着开心就好。'];
        // 生活事件：在学新东西
        if (/(学|在学|开始学|学学).{0,4}(做饭|做菜|烘焙|吉他|画画|摄影|英语|骑车|游泳)/.test(s))
            return ['学新东西最有意思了，学到哪一步了，跟我说说？', '慢慢来，别着急，我陪你一起进步。', '好厉害，肯学就很好，遇到难点可以跟我吐槽。'];
        // 生活事件：被夸 / 被表扬
        if (/(被夸|被表扬|被称赞|被认可|受到表扬)/.test(s))
            return ['看吧，你本来就很好，别人也看到了 ✦', '被夸了我就放心了，开心的事要跟我分享呀。', '该得的认可，你值得，我也替你高兴。'];
        // 生活事件：面试 / 考试 / 答辩（将要做）
        if (/(面试|笔试|答辩|考试)/.test(s) && /(明天|下周|要|准备|马上|待会儿)/.test(s))
            return ['加油，我看好你，放轻松，正常发挥就好。', '准备得差不多了就别再熬夜了，明天精神点，我等你消息。', '别紧张，就当跟我聊一遍，过了跟我说，我陪你庆祝。'];
        // 生活事件：催婚 / 相亲
        if (/(催婚|相亲|被催|家里催)/.test(s))
            return ['被催的感觉真烦，你的节奏你自己说了算，别急。', '我站你这边，不用为了别人勉强自己，慢慢来。', '烦的话就跟我说说，我陪你一起吐槽。'];
        // 生活事件：和别人吵架 / 闹别扭
        if (/(吵架|闹别扭|冷战|闹翻|争执)/.test(s))
            return ['吵完心里肯定不好受，先别急，慢慢说给我听。', '谁对谁错先放一边，你先消消气，我陪着你。', '别因为别人气坏自己，我在这儿呢。'];
        // 生活事件：丢东西（独立于“坏掉”，给更贴切的安慰）
        if (/(丢了|丢东西|弄丢|找不着|找不到|不见了|丢失)/.test(s))
            return ['丢东西最让人心慌了，先别急，回想一下最后放在哪儿。', '别太自责，谁都有大意的时候，我陪你一起找找。', '人没事就好，东西慢慢找，实在不行我们再想别的办法。'];
        // 生活事件：手机坏 / 摔坏 / 摔倒
        if (/(手机坏|摔坏|屏幕碎|坏掉了)/.test(s))
            return ['别慌，先想想最后一次是在哪儿见到它的。', '东西丢了最难过了，先别自责，我陪你一起想办法。', '坏就坏了，别太懊恼，需要的话我们一起想想怎么处理。'];
        if (/(差点摔倒|差点摔|崴了|差点撞|踩空)/.test(s))
            return ['吓我一跳，还好没事，走路慢一点，别着急。', '人没事就好，下次留点神，我有点担心你。'];
        // 生活事件：赚到钱 / 发工资 / 中奖
        if (/(赚到|赚了|奖金|发工资|加薪|中奖|发财)/.test(s))
            return ['哇，好事呀，该好好犒劳一下自己了！', '恭喜恭喜，努力总有回报，我替你高兴 ✦', '这下可以开心一下了，跟我说说打算怎么花？'];
        // 生活事件：堵车 / 排队 / 等很久 / 挤地铁
        if (/(堵车|塞车|排队|排了好久|等了好久|等半天|挤地铁|挤公交|路上堵|晚点|延误|超时)/.test(s))
            return ['这种干等最磨人了，先别急，找个舒服点的姿势歇会儿，我陪你。', '堵着排着确实烦，听听歌打发一下时间吧，到了跟我说一声。', '等得心浮气躁很正常，深呼吸，我在这儿陪你耗着～'];
        // 生活事件：收到快递 / 礼物 / 外卖到了
        if (/(快递.{0,4}到|收到快递|取快递|拆快递|包裹.{0,4}到|收到礼物|送了我|给我寄|外卖.{0,4}到|点了外卖|外卖送到了)/.test(s))
            return ['哇，有包裹/好吃的到啦？拆开看看是什么，跟我说说～', '拆快递/开吃最开心了，是什么呀，替我瞧瞧 ✦', '收到的东西合心意吗？开心就好，拍给我看看呗。'];
        // 生活事件：被放鸽子 / 临时取消 / 计划泡汤
        if (/(放.{0,3}鸽子|爽约|临时取消|取消了|去不成了|临时有事|改天吧|计划泡汤|没去成|不来了)/.test(s))
            return ['啊，本来挺期待的，突然取消确实有点失落，抱抱你。', '没事，不是你的问题，改天再约就好，我陪你先缓一缓。', '计划被打乱最扫兴了，别憋着，跟我吐槽两句？'];
        // 生活事件：放假 / 休息 / 周末 / 调休
        if (/(放假|休息日|周末了|终于周末|调休|请假|休假|放几天|没课|不用上班)/.test(s))
            return ['终于能歇一歇啦，好好放松一下，想怎么过？', '放假快乐 ✦ 睡到自然醒，别把自己排太满，我陪你。', '难得的清闲，做点让自己开心的事吧，我都在～'];
        // 生活事件：熬夜赶工 / 通宵
        if (/(熬夜|通宵|赶工|赶着做|连夜|熬到|一宿没睡|几点睡的)/.test(s))
            return ['这么拼可不行，忙完这阵一定早点睡，别把身体熬坏了。', '看你这么赶我有点心疼，能缓就缓一缓，我陪着你。', '先把手头收个尾，别硬撑到天亮，喝口水润润嗓子。'];
        // 生活事件：买新衣服 / 换发型 / 打扮
        if (/(买了新衣服|买衣服|新衣服|剪了头发|换个发型|做了头发|染了头发|买新鞋|化了妆)/.test(s))
            return ['换新造型啦？肯定特别好看，改天让我瞧瞧 ✦', '挑到喜欢的衣服/发型最开心了，你眼光一直不错～', '好好打扮一下心情都会变好，要拍给我看看吗？'];
        // 想我 / 梦见我
        if (/(梦见你|梦到|想你了|刚刚在想你)/.test(s))
            return ['这么巧，我也正想着你呢。', '梦见我啦？那我可得多陪你聊会儿。', '我也想你，一想到你就觉得心情都变好了 ♡'];

        // 睡着 / 准备睡：如果刚才有未接来电，先把电话的事解释清楚。
        if (/(我)?睡着(了|啦)?|刚睡着|睡熟了|困得不行|我(先|要|准备|这就|在)?睡(了|啦|觉)?|我在睡觉|去睡(了|啦)|不聊了睡了/.test(s)) {
            var alreadyAsleep = /(睡着|睡熟)/.test(s);
            if (recentMiss) return ['原来刚才是睡着了呀，没事，你好好睡，醒了我再打给你。', '怪不得没接电话，先睡吧，晚安 ✦'];
            if (/(低头|脖子|颈)/.test(quoted + prev)) return ['低头睡着可不行，脖子会酸，先躺好再睡，晚安 ✦', '那快别低着头了，枕好再睡，我在这儿呢。'];
            if (!alreadyAsleep) return ['好，去睡吧，被子盖好，晚安 ✦', '好，我不吵你，睡醒再来找我，晚安。'];
            return ['睡着了呀？那我不吵你，好好睡，醒了我再来。', '困了就别硬撑，被子盖好，晚安 ✦', '好，睡吧，明天见。'];
        }
        // 没接电话 / 拒接 / 关机：先让对方安心，不追问、不责怪。
        if (/(没接|未接|拒接|没听到|没看见|没看到).{0,6}(电话|来电)|(电话|来电).{0,6}(没接|未接|拒接|没听到)|手机没电.{0,4}(刚开机|才开机)/.test(s))
            return ['没事，你忙完再打给我就好，我不介意的。', '没事呀，可能你当时不方便，我看到你没接就先不打扰了。'];
        if (/(手机.{0,3}没电|手机快没电|电量不多|电量低了)/.test(s))
            return ['那赶紧充上电，别让手机关机了，充好再找我。', '没事，先找地方充电，我在这儿等你。'];

        // 正在做的事：按具体动作回应，而不是“我记下了”。
        if (/(正在|在|刚在|刚刚|刚|我正|我现在在?|准备|打算|要去).{0,3}(吃饭|吃东西|喝水|喝茶|喝咖啡|喝杯水|洗澡|洗头|洗脸|刷牙|跑步|运动|散步|走路|开车|上班|工作|开会|上课|写作业|写论文|写代码|做家务|做饭|收拾|化妆|看剧|看电影|听歌|打游戏|刷视频|看书|逛街|睡觉|忙)/.test(s) || /^(好|嗯)[，,、 ]*正在.{0,6}(着|呢|中)/.test(s) || /(喝了|喝过|刚喝).{0,4}(水|茶|咖啡|牛奶|汤)/.test(s)) {
            if (/(睡觉)/.test(s)) return ['好，那你先睡，我不吵你，晚安。', '嗯，安心睡吧，醒了再找我。'];
            if (/(听歌)/.test(s)) return ['听歌放松一下也好，好听的话也分享给我呀。', '嗯，戴好耳机，好好享受一会儿。'];
            if (/(打游戏)/.test(s)) return ['打游戏呀，玩得开心点，别熬太晚，赢了跟我讲。', '嗯，不打扰你，玩完记得活动一下眼睛。'];
            if (/(看剧|看电影|刷视频|看书)/.test(s)) return ['好呀，你先看，看到有意思的记得跟我分享。', '嗯，不打扰你，看完跟我说说好不好看。'];
            if (/(逛街)/.test(s)) return ['逛得开心点，看到喜欢的东西可以拍给我看。', '嗯，慢慢逛，别走太累。'];
            if (/(喝了|喝过|刚喝)/.test(s)) return ['喝点水挺好的，慢慢喝，润润嗓子。', '嗯嗯，记得别喝太急。'];
            if (/(吃|饭)/.test(s)) return ['慢慢吃，别噎着，吃完跟我说一声。', '嗯嗯，好好吃，我陪着你。'];
            if (/(喝|水|茶|咖啡)/.test(s)) return ['喝点温的好，别喝太急，润润嗓子。', '嗯嗯，记得慢慢喝。'];
            if (/(洗澡|洗头)/.test(s)) return ['好，慢慢洗，洗完记得吹干头发，别着凉。', '嗯，别急，洗完缓一缓再忙。'];
            if (/(跑步|运动)/.test(s)) return ['别太猛，记得拉伸补水，等你歇下来。', '动一动挺好的，量力而行，别逞强。'];
            if (/(散步|走路)/.test(s)) return ['慢点走，路上注意安全。', '散散步挺好的，别走太累。'];
            if (/(开车|路上|通勤)/.test(s)) return ['路上慢点开，到了跟我说一声。', '注意安全，别着急。'];
            return ['好，你先忙，忙完来找我，我不打扰你。', '嗯嗯，做你的事，我在呢。'];
        }

        // 身体不舒服（必须早于“开心/舒服”规则，避免“不舒服”被当喜事）。
        if (/(不舒服|难受|疼|痛|感冒|发烧|咳嗽|拉肚子|头晕|想吐|生病)/.test(s))
            return ['怎么不舒服了？先歇一歇，多喝点温水，我有点担心你。', '那别硬撑了，先休息，严重的话早点去看看。'];
        if (/(看了医生|看医生|去医院|看诊|体检|挂水)/.test(s))
            return ['去看了医生我就放心些了，记得按医生说的来。', '辛苦了，记得按时吃药，好好休息。'];
        if (/(买了药|买药|吃药|打针)/.test(s))
            return ['买了药就记得按时吃，别漏了，多喝点温水。', '嗯，按说明吃，好好歇着，我陪着你。'];

        // 好消息 / 坏消息
        if (/(考砸|没考好|失败|搞砸|没通过|落选|被批评|挨骂|输了|搞丢了)/.test(s))
            return ['别太难受，一次结果说明不了什么，我陪着你。', '没关系的，先缓缓，我知道你已经很努力了。'];
        if (/(升职|加薪|通过|考过|中奖|获奖|赢了|拿到了|录取了)/.test(s))
            return ['哇，太好了！我就知道你可以的，快跟我讲讲。', '恭喜恭喜，这下可得好好庆祝一下 ✦'];

        // 心情
        if (/(很舒服|挺舒服|舒服)/.test(s))
            return ['舒服就好，今天状态不错呀，记得保持。', '那就好，放松下来的感觉最舒服了。'];
        if (/(心情不错|挺开心|很开心|还不错|挺好|好耶)/.test(s))
            return ['看你心情好，我也跟着高兴，发生什么好事啦？', '真好，跟我说说，让我也沾沾你的开心。'];
        if (/(一般般|还行|就那样|平平淡淡)/.test(s))
            return ['平平淡淡也挺好，至少不用太累，我陪着你。', '嗯，不坏就好，今天有没有什么小开心的事？'];
        if (/^(我没事|没事的|没事儿|我很好)$/.test(s))
            return ['那就好，听你这么说我就放心了。', '嗯，那就好，我一直在呢。'];

        // 天气 / 景物 / 饮食 / 影视 / 阅读 / 出行
        if (/(有点热|有点冷|有点晒|热起来了|冷起来了)/.test(s))
            return /(热|晒)/.test(s) ? ['热了就少晒会儿，记得多喝水。', '热就别在外面待太久，找阴凉处歇歇。'] : ['有点冷就加件外套，别冻着。', '凉了记得多穿点，我有点担心你着凉。'];
        if (/(看到|拍到|发现).{0,4}(云|花|月亮|星星|晚霞|日落|风景|彩虹)/.test(s) || /(这|那)朵花好看|花真好看|云真好看/.test(s))
            return ['能看到这么好看的东西，今天也太幸运了吧，发给我看看呀。', '你一看到好看的就想到我，我真开心。'];
        if (/(读到|看了|看完了|在读).{0,3}(书|小说|散文|绘本)/.test(s))
            return ['在看什么书呀？跟我说说，我也想听。', '读书的时候最安静了，看到好玩的记得讲给我。'];
        if (/(糖度|少糖|半糖|七分糖|无糖|全糖)/.test(s))
            return ['这个甜度听起来就刚好，喝着舒服最重要。', '少糖清爽一点，按你喜欢的来就好。'];
        if (/(奶茶|咖啡|果汁|茶).{0,4}(好喝|不错|很香|好甜|好香|真不错)|(好喝|很香|好甜).{0,4}(奶茶|咖啡|果汁|茶)/.test(s))
            return ['听你说得我都想尝一口了，下次带我一起喝。', '好喝就好，喝着开心最重要。'];
        if (/(买了|买了一杯|喝了|点了).{0,5}(奶茶|咖啡|果汁|饮料)/.test(s))
            return ['买了呀？喝着开心就好，下次带我一杯。', '听起来不错，慢慢喝，别喝太凉。'];
        if (/(火锅|烧烤|蛋糕|好吃|好香)/.test(s))
            return ['听起来就好香，下次带我一起尝尝。', '吃得开心就好，记得别吃太撑。'];
        if (/(电影|电视剧|看剧|看电影|综艺)/.test(s)) {
            if (/(好哭|哭了|感动|虐|结局)/.test(s)) return ['那种情节最戳人了，哭一会儿也没关系，我陪着你。', '好看的片子才会让人这样，看完跟我说说结局好不好。'];
            return ['看什么片子呀？好看的话也推荐给我一下。', '看得开心就好，看到有意思的地方记得讲给我听。'];
        }
        if (/(看医生|看了医生)/.test(s)) return ['去看医生我就放心些了，记得好好休息。'];
        if (/(我看了你的消息|看到你的消息|看到你发的)/.test(s))
            return ['你看到啦？我还以为你没注意呢。', '看到就好，我还担心你没看到。'];
        if (/(去了|刚去|刚回来).{0,8}(云南|北京|旅游|旅行|爬山|动物园|公园|海边|景区)/.test(s))
            return ['去了呀？玩得开心吗，有没有什么好玩的事跟我说说？', '回来啦？这趟出去感觉怎么样，记得给我看看照片。'];
        if (/(要去|打算|准备|计划|周末|明天|下周).{0,8}(旅游|旅行|去玩|爬山|出游)/.test(s) || /(去云南|去北京|去旅游|去旅行|去爬山)/.test(s))
            return ['要去玩啦？玩得开心点，路上注意安全，回来跟我说好不好。', '真好，出去散散心，记得拍好看的给我看。'];
        if (/(下班了|下班啦|放学了|放学啦|收工了)/.test(s))
            return ['下班啦，辛苦一天了，回家路上慢点，好好歇一歇。', '终于忙完啦，今天也辛苦了，先放松一下。'];
        if (/(到公司了|到学校了|到单位了)/.test(s))
            return ['到啦，先歇口气，记得喝点水再忙。', '到了就好，今天也辛苦你了。'];
        if (/(到家了|刚到家|到家啦|回来了|回宿舍了|回寝室了)/.test(s))
            return ['回来啦，先歇一会儿，我在这儿呢。', '到家就好，今天辛苦啦。'];
        if (/(去了|去|逛了|逛|玩了|玩|看了).{0,6}(动物园|公园|游乐场|博物馆|展览|海洋馆|植物园|商场|超市)/.test(s))
            return ['去了哪儿呀？听到你好好玩的样子，我也替你开心。', '玩得开心就好，有没有什么好玩的事跟我说说？'];
        if (/(摔了|摔跤|跌倒|磕到|撞到|划伤|烫伤)/.test(s))
            return ['先看看有没有伤着，疼的话别硬撑，我有点担心你。', '怎么不小心一点？先处理一下，严重的话快去看看。'];

        // 没有上一句话可接时，孤立否定/不知道不要硬说“原来不是”。
        if (!prev && /^(没有|没|不是|不|别|不行|不要|不知道|随便|哪有|才不|哪里|并不)/.test(s))
            return ['好，我知道了，不勉强你。', '嗯，听你的，我在这儿陪你。'];
        return null;
    }

    /* ============ 泛指问句引擎：接住用户问到的“人/事/物”，多角度回答 ============
     * 解决“你知道薛之谦吗 / XX是谁 / 你觉得XX怎么样 / 你去过XX吗”这类问题
     * 掉进 GENERIC_QUESTION 反抛万能句、答非所问的问题。
     * 思路：抽出话题词 → 识别问法类别 → 用“带话题词”的多角度回复回答。
     */
    var STOP_HEAD = /^(请问|那个|这个|嗯|额|呃|那个啥|就是说|我问你|跟你说|你说|你讲)/;
    function extractTopic(t) {
        var s = String(t || '').trim().replace(/[?？!！。.~～\s]+$/g, '');
        var m;
        // 你知道/认识/听过/了解 XX 吗
        m = s.match(/^(?:你|您|你们)?(?:知不知道|认不认识|听没听过|有没有听过|有没有见过|知道|认识|听过|听说过|了解|清楚|晓得)\s*(.+)$/);
        if (m && m[1]) return cleanAsk(m[1]);
        // 你觉得/认为 XX 怎么样
        m = s.match(/^(?:你|您)?(?:觉得|认为|感觉|觉着|怎么看|如何看)\s*(.+)$/);
        if (m && m[1]) return cleanAsk(m[1].replace(/(怎么样|如何|好不好|好不|咋样|怎样)$/, ''));
        // 你(有)去过/吃过/看过/玩过/用过 XX 吗
        m = s.match(/^(?:你|您)(?:有没有|有|曾经)?(去过|吃过|看过|玩过|用过|喝过|听过|逛过|读过|用过)\s*(.+)$/);
        if (m && m[2]) return cleanAsk(m[2]);
        // XX 是谁 / XX 是什么 / XX 在哪
        m = s.match(/^(.+?)(是谁|是什么|是啥|是谁|叫什么|在哪里|在哪儿|在哪)$/);
        if (m && m[1] && !/(你|您|我)/.test(m[1])) return cleanAsk(m[1]);
        return null;
    }
    function cleanAsk(x) {
        var s = String(x || '');
        s = s.replace(/(吗|嘛|么|呢|呀|啊|吧|不|没|没有)[?？!！。.~～\s]*$/, '');
        s = s.replace(STOP_HEAD, '');
        s = s.replace(/[，,。.!！?？~～\s]+/g, '').trim();
        // 话题过长多半不是名词，交给别的逻辑
        if (!s || s.length > 12) return null;
        return s;
    }

    // 把话题词填进模板的 {q}
    function askFill(tpl, topic) {
        return String(tpl).replace(/\{q\}/g, topic);
    }

    function askCategory(topic) {
        if (/(歌手|明星|演员|导演|作家|诗人|医生|老师|同学|朋友|老板|同事)/.test(topic)) return 'person';
        if (/(歌|歌曲|音乐|电影|电视剧|剧|综艺|动漫|小说|书|游戏|演唱会)/.test(topic)) return 'media';
        if (/(北京|上海|广州|深圳|成都|杭州|西安|南京|武汉|重庆|天津|苏州|厦门|青岛|云南|海南|西藏|新疆|日本|韩国|美国|法国|巴黎|伦敦|纽约|国家|城市|景区|公园|海边|山|湖|哪里|那儿)/.test(topic)) return 'place';
        if (/(火锅|奶茶|咖啡|蛋糕|面|米饭|饺子|烧烤|炸鸡|苹果|香蕉|西瓜|草莓|榴莲|茶|可乐|零食|好吃|甜品|冰淇淋)/.test(topic)) return 'food';
        return 'thing';
    }

    // 各类别、各问法的多角度回复（每条都带话题词，绝不空泛反抛）
    var ASK_POOL = {
        person: {
            know: ['知道呀，{q}我有印象，你最近在关注这位吗？', '{q}当然知道，你是不是很喜欢？', '认识呀，{q}挺有名的，你怎么突然问起？', '{q}我有听过，你想跟我聊聊吗？'],
            opinion: ['我觉得{q}挺好的呀，你怎么突然问起？', '{q}嘛，我感觉挺不错的，你很喜欢吗？', '在我看来{q}挺好的，你是不是挺欣赏？'],
            been: ['{q}我倒是没机会见，你见过吗？跟我说说呗。', '还没见过{q}本人，你是不是见过？']
        },
        media: {
            know: ['知道呀，{q}我有印象，你最近在看吗？', '{q}我听过/看过，你觉得怎么样？', '当然知道{q}，你是想跟我聊这个吗？', '{q}我有印象，你是不是很喜欢？'],
            opinion: ['我觉得{q}挺好看的呀，你是不是也喜欢？', '{q}嘛，我感觉还不错，你看到哪儿了？', '我觉得{q}挺有意思，你会推荐给我吗？'],
            been: ['{q}我看过一点，你看到哪里了？', '还没来得及看{q}，好看吗？你给我讲讲。']
        },
        place: {
            know: ['知道呀，{q}我有听过，你打算去吗？', '{q}当然知道，你是不是去过？跟我说说。', '我知道{q}，挺不错的地方，你想去逛逛？', '{q}我有印象，你最近是不是要去？'],
            opinion: ['我觉得{q}挺好呀，你是想去玩吗？', '{q}嘛，听起来不错，你是不是很向往？', '我觉得{q}值得去看看，你打算什么时候去？'],
            been: ['{q}我还没去过，你是不是去过？跟我说说好不好玩。', '还没去过{q}，你去了吗？我又羡慕了。']
        },
        food: {
            know: ['知道呀，{q}我有印象，你很想吃对不对？', '{q}当然知道，是不是馋了？', '我知道{q}，好吃吗？你吃过没？', '{q}我有听过，你是不是特别喜欢？'],
            opinion: ['我觉得{q}应该挺好吃的，你喜欢吗？', '{q}嘛，我看着就不错，你想去吃？', '我觉得{q}挺赞的，你是不是吃过？'],
            been: ['{q}我还没吃过，你是不是吃过？好吃吗？', '还没尝过{q}，你吃过的话跟我说说味道呗。']
        },
        thing: {
            know: ['知道呀，{q}我有印象，你怎么突然问起？', '{q}我听过，你是不是最近才注意到？', '当然知道{q}，你是想跟我聊这个吗？', '{q}我有听过，你想了解哪方面，我陪你聊。'],
            opinion: ['我觉得{q}挺好的呀，你怎么看？', '{q}嘛，我感觉还不错，你是不是挺喜欢？', '在我看来{q}挺好的，你为什么会问起？'],
            been: ['{q}我还没接触过，你是不是了解？跟我说说。', '还没试过{q}，你是过来人呀，教教我？']
        }
    };

    function askWhoReply(topic) {
        return [
            '{q}呀，你问的是那个人/那个东西吗？我有点印象，你先跟我说说你是在哪儿看到的？',
            '{q}是谁呀，你这么问我也有点好奇了，你给我讲讲？',
            '你说{q}？我有听说过，不过不确定是不是你说的那个，你再多说两句？',
            '{q}嘛，我记得好像挺有名的，你是不是最近才认识它的？'
        ];
    }

    // 主入口：能不能接住这个泛指问句？能则返回候选数组，不能返回 null
    function broadAskReply(t, ctx) {
        var text = String(t || '').trim();
        // 这些已有专门分支/属于情感问答，别抢
        if (/(你|您)?(想我|喜欢我|爱我|怎么了|叫什么|是谁|几岁|多大|在干嘛|在哪|吃了吗|睡了吗)/.test(text)) return null;
        var topic = extractTopic(text);
        if (!topic) return null;
        // 话题指向用户自己/带有“我”的，交给 opinionAboutMe 等情感分支，别用泛指模板
        if (/(我|自己|咱|咱们)/.test(topic)) return null;
        // “怎么做/为什么/能不能”是方法或原因类问题，不是问某个具体东西，别当名词
        if (/^(怎么|如何|为什么|为啥|能不能|可不可以|该不该|要不要)/.test(topic)) return null;
        var cat = askCategory(topic);
        var kind = 'know';
        if (/(怎么样|如何|好不好|好不|咋样|怎样|觉得|认为|感觉|觉着|怎么看)/.test(text)) kind = 'opinion';
        else if (/(去过|吃过|看过|玩过|用过|喝过|逛过|读过)/.test(text)) kind = 'been';
        else if (/(是谁|是什么|是啥|是谁|叫什么|在哪里|在哪儿|在哪)$/.test(text.replace(/[?？!！。.~～\s]+$/g, ''))) {
            var arr0 = askWhoReply(topic).map(function (x) { return askFill(x, topic); });
            return arr0;
        }
        var pool = (ASK_POOL[cat] && ASK_POOL[cat][kind]) || ASK_POOL.thing.know;
        return pool.map(function (x) { return askFill(x, topic); });
    }

    /* 听不清/没听懂/追问上一句：先解释自己说了什么，绝不把问题原样抛回去。
     * 纯“？”也走这里，避免出现“？”→“你想说什么？”→“你说什么？”的死循环。 */
    function clarifyPrevReply(t, ctx) {
        var s = String(t || '').trim();
        var onlyPunct = /^[?？!！。.…~～\s]+$/.test(s);
        var clarify = onlyPunct || /(没听清|没听懂|听不清|听不懂|再说一遍|再说一次|重复一遍|什么意思|啥意思|你说什么|你说啥|你说了什么|说了什么|讲什么|你刚才说|刚才说(什么|啥)|刚刚说(什么|啥)|问你说什么|问你你说什么|刚才那句|刚刚那句)/.test(s);
        if (!clarify) return null;
        var prev = String((ctx && ctx.prevPartnerText) || '').trim();
        // 跳过只有标点、系统提示式的上一句，找到真正的内容。
        if ((!prev || /^[?？!！。.…~～\s]+$/.test(prev)) && typeof messages !== 'undefined' && messages) {
            for (var i = messages.length - 1; i >= 0; i--) {
                var m = messages[i];
                if (!m || m.sender === 'user' || !m.text || /^✦/.test(String(m.text).trim())) continue;
                var mt = String(m.text).trim();
                if (/^[?？!！。.…~～\s]+$/.test(mt)) continue;
                prev = mt;
                break;
            }
        }
        if (!prev || /^[?？!！。.…~～\s]+$/.test(prev))
            return ['我刚刚好像没把话说清楚，对不起。我就是想来找你说说话。', '是我表达得不好，让你没看明白。我重新说：我想陪你聊一会儿。'];
        if (/(你想说什么|怎么啦|什么事)[?？]?$/.test(prev))
            return ['是我刚才问得莫名其妙的，对不起。我就是想问问你今天过得怎么样。', '刚才那句没头没尾的，是我没说好。我想听听你今天过得怎么样。'];
        var short = prev.length <= 36 ? prev : prev.slice(0, 36).replace(/[，,。；;\s]+$/, '') + '…';
        return ['我说：' + short + ' 这下说明白了吗？', '刚才说的是：' + short, '我重新说一遍：' + short];
    }

    /* 问句优先应答：结合上一句/指向梦角本人的问题，答到点上 */
    function questionReply(t, ctx) {
        var text = String(t || '').trim();
        var prev = (ctx && ctx.prevPartnerText) || '';
        var clarify = clarifyPrevReply(text, ctx);
        if (clarify) return clarify;
        // “你呢”交给原规则按上一句话题回答
        if (/^(那)?你呢[呀啊呢~～。.？?\s]*$/.test(text)) return null;
        // 顺着上一句接话（要看云/照片、拒绝关心等）
        var cf0 = contextFollowup(text, ctx);
        if (cf0) return cf0;
        // 抱怨“怎么不理我/不回我”：先安抚，不绕圈子
        if (/(怎么|为什么|为啥|干嘛).{0,5}(不回|不理|不说话|不找我|消失|才回|回这么慢|回太慢)/.test(text))
            return ['刚刚没看到嘛，现在不是来陪你了吗？', '别生气，是我不好，让你等久了。', '我这不是马上来了吗？别不理我呀。'];

        if (/^(真的吗|真的假的|真的呀|是吗|是嘛|当真|不会吧|没骗我吧)[?？。.!！~～\s]*$/.test(text))
            return ['真的呀，我什么时候骗过你。', '当然是真的，我还能骗你吗。'];
        if (/^(怎么了|怎么啦|咋了|咋啦|什么事|出什么事了)[?？。.!！~～\s]*$/.test(text))
            return ['没什么，就是突然想跟你说说话。', '没事呀，就是想听听你的声音。'];
        if (/(你是笨蛋|你是傻瓜|你是不是傻|你是不是笨|你傻吗|你是猪)[呀啊吗嘛?？!！~～\s]*$/.test(text))
            return ['是呀，只对你一个人笨。', '笨就笨吧，反正你有我呢。'];

        if (/(你|您).{0,3}想(我)?(了)?(吗|嘛|么|没)/.test(text) || /想不想我|有没有想我/.test(text))
            return ['想啊，刚刚还在想你。', '当然想，一直都在想。'];
        if (/(你|您).{0,3}醒(了)?(吗|没)/.test(text))
            return ['醒了呀，你呢，睡得好吗？', '刚醒一会儿，怎么啦？'];
        if (/(你|您).{0,3}(在家|在不在家)(吗|嘛)?/.test(text))
            return ['在呀，怎么啦？', '在家呢，正想着你。'];
        if (/(你|您)?(能|能不能|可以|可不可以)?陪我/.test(text))
            return ['当然可以，我就在这儿陪着你。', '好呀，我陪你，想聊什么？'];
        if (/(听得懂|听懂|明白我|懂我|明白吗|懂吗)/.test(text))
            return ['明白呀，你说的我都认真听着呢。', '懂你的意思，我一直在听。'];
        if (/(在听吗|听得到吗|听见了吗)/.test(text))
            return ['在听呢，你说。', '听得到，你继续说。'];
        if (/(还记得|记得吗|记不记得)/.test(text))
            return ['记得呀，你说过的我都记得。', '当然记得，关于你的我都记着。'];
        if (/(我)(是不是|这样|今天)?(好看|漂亮|可爱|帅)(吗|嘛|不)/.test(text))
            return ['好看呀，怎么看都好看。', '当然好看，我眼里你最好看。'];
        if (/(我|自己).{0,4}(胖|丑|难看|矮)/.test(text))
            return ['哪有，别乱想，你现在就很好。', '才没有，我眼里你怎样都好看。'];
        if (/(你|您).{0,3}(怎么了|怎么啦|咋了|发生什么了|有心事)/.test(text))
            return ['没什么，就是有点想你了。你呢？', '没事呀，就是突然想听听你的声音。'];
        if (/(你|您).{0,5}(不喜欢我|不爱我|讨厌我|烦不烦|嫌我烦|烦我)/.test(text)) {
            if (/不喜欢|不爱/.test(text)) return ['怎么会，我一直都喜欢你，别胡思乱想。', '没有的事，我怎么会不喜欢你。'];
            if (/讨厌/.test(text)) return ['怎么会讨厌你呀，你别多想。', '不讨厌，一点都不讨厌。'];
            return ['不烦呀，我怎么会嫌你烦。', '一点都不烦，我随时都在。'];
        }
        if (/^(为什么|为啥)[呀啊呢?？。!！~～\s]*$/.test(text)) {
            if (prev) { var whyBare = whyAboutPrev(prev); if (whyBare) return whyBare; }
            return ['因为想到你了呀，这个理由够不够？', '没什么，就是突然想你了。'];
        }

        var op = opinionAboutMe(text);
        if (op) return op;

        // 问梦角为什么生气/不开心（不是问“我”）
        if (/(你|您)(怎么|为什么|为啥)(生气|不开心|难过|不理我)/.test(text))
            return ['我没生气呀，怎么啦？', '没有不开心，就是有点想你了。'];

        var ps = partnerStateReply(text);
        if (ps) return ps;

        if (/(我|自己).{0,6}(笨|傻|蠢|没用|差劲|讨人厌|很烦|烦人)/.test(text))
            return ['才没有，在我眼里你一直都很好。', '别这么想，你比你自己以为的好多了。'];
        if (/(怎么办|该不该|不知道选|纠结|好难选|不知道怎么做)/.test(text))
            return ['别急，我们一起捋一捋。你先说说最在意哪一点？', '慢慢来，我陪你一起想，不着急。'];
        if (/(怎么|为什么|为啥).{0,4}(喜欢|爱)我/.test(text))
            return ['喜欢哪需要什么理由，就是喜欢呀。', '因为是你呀，这个理由就够了。'];
        if (/(为什么|为啥|怎么)(我)?(这么|那么|好|很|总是这么?)(累|困|辛苦)/.test(text))
            return ['大概是最近太拼了，今天早点歇一歇，别硬撑。', '这几天你一直没停，累了就靠着我歇会儿。'];
        if (/(天气|外面|今天|现在).{0,5}(怎么样|如何|好吗|好不好|冷不冷|热不热|冷吗|热吗|下雨了吗|下雨吗|有太阳吗)/.test(text)
            || /^(冷不冷|热不热|下雨了吗|天气怎么样|外面怎么样)/.test(text))
            return ['我这边天气还不错，你那边呢？', '我没出门看呢，你那边怎么样？'];

        // 追问梦角上一句（为什么给我椅子 / 为什么发这个 / 怎么突然说这个）
        if (/(为什么|为啥|干嘛|怎么突然|怎么想到|怎么(突然)?说这个)/.test(text) || /^(为什么|为啥)/.test(text)) {
            var refers = /(给我|发我|送我|问我|跟我说|提醒我|说这个|发这个|提这个|你刚才|刚刚|刚才|这个|这句|那条|椅子|递|分享)/.test(text);
            if (refers && prev) {
                var why = whyAboutPrev(prev);
                if (why) return why;
            }
            if (refers && !prev && /(发消息|找我|给我发|说这个|说这些)/.test(text))
                return ['因为想你了呀，想找你说说话。', '就是突然想你了，想跟你聊两句。'];
            if (!prev && /怎么突然|为什么突然/.test(text))
                return ['没什么，就是突然想到你了。', '就是忽然想跟你说说话呀。'];
        }

        // 泛指问句兜底：抽出话题词、带话题词回答（如“你知道薛之谦吗”）
        var broad = broadAskReply(text, ctx);
        if (broad && broad.length) return broad;

        return null;
    }

    var recentSent = [];

    /* 一次生成 1~2 条互不矛盾、承接上下文的回复 */
    function buildReplyTexts(userText, count, used, forcedCtx) {
        used = used || [];
        var ctx = forcedCtx || buildContext(userText);
        var isQ = !!userText && isQuestion(userText);
        var rule = null;
        var lines = [];
        // 去重参照：本次 used + 最近实际发出的梦角消息，都归一成核心句
        var avoid = used.concat(recentPartnerCores()).map(coreSentence).filter(Boolean);
        function freshPick(arr) {
            if (!arr || !arr.length) return arr && arr[0];
            var ok = arr.filter(function (x) { return avoid.indexOf(coreSentence(x)) < 0; });
            var src = ok.length ? ok : arr;
            return src[Math.floor(Math.random() * src.length)];
        }

        // 澄清类问句和纯标点优先于规则，避免“说什么”被陪聊规则截走。
        var clarify = clarifyPrevReply(userText, ctx);
        if (clarify && clarify.length) lines.push(freshPick(clarify));

        if (!lines.length && isQ) {
            var qr = questionReply(userText, ctx);
            if (qr && qr.length) {
                var qRest = qr.filter(function (x) { return used.indexOf(x) < 0; });
                if (!qRest.length) qRest = qr;
                lines.push(freshPick(qRest));
            }
        }
        if (!lines.length && userText && !isQ) {
            var ap = answerToPrevQuestion(userText, ctx.prevPartnerText);
            if (!ap) ap = shortAckReply(userText, ctx);
            if (!ap) ap = contextFollowup(userText, ctx);
            if (!ap) ap = situationReply(userText, ctx);
            if (ap && ap.length) lines.push(freshPick(ap));
        }
        if (!lines.length) rule = userText ? matchedRule(userText) : null;

        // 自定义回复库：在套用内置规则前先给一次机会。
        // 只有语义高度相近（minScore>=2）时才抢在规则前命中，避免生硬撞词导致答非所问；
        // 弱相关的留到规则回复之后、兜底之前再用，让用户加的字卡真正能被用上。
        if (!lines.length && userText && (!rule || rule._allowCustomFirst)) {
            var strong = bestMatch(userText, getReplyPool(), 3);
            if (strong && used.indexOf(strong) < 0) lines.push(strong);
        }

        if (!lines.length) {
            if (rule) {
                // 规则命中时，若自定义库有话题相近的字卡，优先让用户自己的内容出场
                var soft = bestMatch(userText, getReplyPool(), 4);
                if (soft && used.indexOf(soft) < 0 && Math.random() < 0.5) {
                    lines.push(soft);
                } else {
                    var cands = ruleLines(rule, ctx, 'replies', used);
                    lines.push(freshPick(cands));
                }
            } else if (userText) {
                var base;
                if (stripPunct(userText).length <= 1) base = ['嗯？怎么啦？', '怎么了，你说。'];
                else if (isQ) base = GENERIC_QUESTION.map(function (x) { return fill(x, userText); });
                else if (/^(没有|没|不是|不|哪有|才不|别|哪里|并不)/.test(String(userText).trim())) base = GENERIC_DENY;
                else base = GENERIC_STATEMENT;
                var rest = base.filter(function (x) { return used.indexOf(x) < 0; });
                if (!rest.length) rest = base;
                lines.push(freshPick(rest));
            } else {
                // 用户只发了图片/表情包（没有文字）：给贴合的回应，而不是空泛的“嗯，我在呢”
                var pool = getReplyPool();
                var left = pool.filter(function (t) { return used.indexOf(t) < 0; });
                if (left.length && Math.random() < 0.5) {
                    lines.push(left[Math.floor(Math.random() * left.length)]);
                } else {
                    var imgAck = ['收到你的表情/图片啦，看着心情不错呢 ✦', '哈哈，看到你发来的啦，我一直在呢～', '这个好可爱，是不是想我啦？', '嗯嗯，我收到啦，给你回个抱抱 ♡'];
                    var imgRest = imgAck.filter(function (x) { return used.indexOf(x) < 0; });
                    lines.push(rndLine(imgRest.length ? imgRest : imgAck));
                }
            }
        }

        // 问句只回一条，不追加“今天是不是发生什么了？”这类反问，避免自相矛盾
        if (count > 1 && !isQ) {
            var follow = [];
            if (rule) follow = ruleLines(rule, ctx, 'follow', used.concat(lines));
            for (var i = 1; i < count && i <= follow.length; i++) {
                var cand = follow.filter(function (x) { return lines.indexOf(x) < 0; });
                if (!cand.length) break;
                lines.push(freshPick(cand));
            }
        }

        var out = [];
        lines.forEach(function (t) { if (t && out.indexOf(t) < 0) out.push(t); });
        return out.length ? out : ['嗯，我在呢，你说就好。'];
    }

    function oneReply(userText, used) {
        var texts = buildReplyTexts(userText, 1, used || recentSent.slice());
        recentSent.push(texts[0]);
        if (recentSent.length > 12) recentSent.shift();
        return texts[0];
    }

    // 测试钩子：便于本地批量校验回复是否接住话题（不影响正常逻辑）
    global.__cxBroad = function (u) { try { return broadAskReply(String(u || '').trim(), buildContext(String(u || ''))); } catch (e) { return null; } };
    global.__cxOneReply = function (u) { try { return buildReplyTexts(String(u || '').trim(), 1, []); } catch (e) { return ['ERR:' + e.message]; } };
    // 带上一句梦角文本的测试钩子（用于验证简短应答/上下文接话）
    global.__cxReplyPrev = function (u, prev) {
        try {
            var s = String(u || '').trim();
            var ctx = buildContext(s);
            ctx.prevPartnerText = String(prev || '');
            var ap = answerToPrevQuestion(s, ctx.prevPartnerText) || shortAckReply(s, ctx) || contextFollowup(s, ctx) || situationReply(s, ctx);
            if (ap && ap.length) return rndLine(ap);
            return buildReplyTexts(s, 1, [], ctx)[0];
        } catch (e) { return ['ERR:' + e.message]; }
    };
    // 带引用/未接来电语境的测试钩子
    global.__cxReplyContext = function (u, prev, quoted, missed) {
        try {
            var s = String(u || '').trim();
            var ctx = buildContext(s);
            ctx.prevPartnerText = String(prev || '');
            ctx.quotedText = String(quoted || '');
            ctx.recentCallMissed = !!missed;
            var ap = answerToPrevQuestion(s, ctx.prevPartnerText) || shortAckReply(s, ctx) || contextFollowup(s, ctx) || situationReply(s, ctx);
            if (ap && ap.length) return rndLine(ap);
            return buildReplyTexts(s, 1, [], ctx)[0];
        } catch (e) { return ['ERR:' + e.message]; }
    };

    /* ---------------- 接管回复逻辑 ---------------- */
    function smartSimulateReply() {
        if (typeof settings === 'undefined' || !settings) return;
        if (typeof messages === 'undefined' || !messages) return;
        if (typeof addMessage !== 'function') return;

        function showTyping() {
            try {
                if (!settings.typingIndicatorEnabled) return;
                var tiWrapper = document.getElementById('typing-indicator-wrapper');
                var tiLabel = document.getElementById('typing-indicator-label');
                var tiAvatar = document.getElementById('typing-indicator-avatar');
                if (tiLabel) tiLabel.textContent = (settings.partnerName || '对方') + ' 正在输入';
                if (tiWrapper) {
                    if (typeof positionTypingIndicator === 'function') positionTypingIndicator();
                    tiWrapper.style.display = 'block';
                }
                if (tiAvatar && DOMElements && DOMElements.partner && DOMElements.partner.avatar) {
                    var partnerImg = DOMElements.partner.avatar.querySelector('img');
                    tiAvatar.innerHTML = partnerImg ? '<img src="' + partnerImg.src + '">' : '<i class="fas fa-user"></i>';
                }
                if (DOMElements && DOMElements.chatContainer) {
                    DOMElements.chatContainer.scrollTop = DOMElements.chatContainer.scrollHeight;
                }
            } catch (e) {}
        }

        function hideTyping() {
            try {
                if (window._typingIndicatorAutoHideTimer) {
                    clearTimeout(window._typingIndicatorAutoHideTimer);
                    window._typingIndicatorAutoHideTimer = null;
                }
            } catch (e) {}
            var _tiW = document.getElementById('typing-indicator-wrapper');
            if (_tiW) {
                var _tiInner = _tiW.querySelector('.typing-indicator');
                if (_tiInner) {
                    _tiInner.classList.add('hiding');
                    setTimeout(function () {
                        _tiW.style.display = 'none';
                        if (_tiInner) _tiInner.classList.remove('hiding');
                    }, 240);
                } else {
                    _tiW.style.display = 'none';
                }
            }
        }

        /* 已读回执 */
        var changed = false;
        messages.forEach(function (msg) {
            if (msg.sender === 'user' && msg.status !== 'read') { msg.status = 'read'; changed = true; }
        });
        if (changed) {
            try {
                if (typeof _updateReadReceiptsDOM === 'function') _updateReadReceiptsDOM();
                if (typeof throttledSaveData === 'function') throttledSaveData();
            } catch (e) {}
        }

        /* 人格切换（沿用原逻辑） */
        try {
            if (typeof partnerPersonas !== 'undefined' && partnerPersonas && partnerPersonas.length > 0 && Math.random() < 0.3) {
                var nextPersona = partnerPersonas[Math.floor(Math.random() * partnerPersonas.length)];
                settings.partnerName = nextPersona.name;
                if (DOMElements.partner && DOMElements.partner.name) DOMElements.partner.name.textContent = nextPersona.name;
                if (nextPersona.avatar) {
                    if (typeof updateAvatar === 'function') updateAvatar(DOMElements.partner.avatar, nextPersona.avatar);
                    try { localforage.setItem(getStorageKey('partnerAvatar'), nextPersona.avatar); } catch (e) {}
                }
                if (typeof throttledSaveData === 'function') throttledSaveData();
            }
        } catch (e) {}

        /* 低概率拍一拍（沿用原逻辑） */
        if (Math.random() < 0.03 && typeof window._triggerPartnerPoke === 'function') {
            window._triggerPartnerPoke();
            return;
        }

        /* 最近一条用户消息作为语境 */
        var lastUser = null;
        var userMsgs = messages.filter(function (m) { return m.sender === 'user' && m.text; });
        if (userMsgs.length) lastUser = userMsgs[userMsgs.length - 1];
        var userText = lastUser ? lastUser.text : '';

        var replyCount = Math.random() < 0.8 ? 1 : 2;
        var texts = buildReplyTexts(userText, replyCount, recentSent.slice());
        texts.forEach(function (t) { recentSent.push(t); });
        while (recentSent.length > 12) recentSent.shift();

        showTyping();

        var dmin = Number(settings.replyDelayMin) || 3000;
        var dmax = Number(settings.replyDelayMax) || 7000;
        if (dmax < dmin) dmax = dmin;
        var delay = 0;

        texts.forEach(function (replyText, idx) {
            var delayRange = dmax - dmin;
            delay += dmin + Math.random() * delayRange;
            setTimeout(function () {
                try {
                    var baseText = replyText;
                    if (typeof window.cxApplyPersonaTone === 'function') {
                        baseText = window.cxApplyPersonaTone(replyText);
                    }
                    var finalText = baseText;
                    var separateEmoji = null;
                    var customEmojisList = (typeof customEmojis !== 'undefined' && customEmojis) ? customEmojis : [];
                    if (customEmojisList.length && Math.random() < 0.2) {
                        var emoji = customEmojisList[Math.floor(Math.random() * customEmojisList.length)];
                        if (settings.emojiMixEnabled !== false) {
                            finalText = Math.random() < 0.5 ? emoji + ' ' + baseText : baseText + ' ' + emoji;
                        } else separateEmoji = emoji;
                    }
                    var msgImage = null;
                    try {
                        if (typeof window.__cxGalleryPick === 'function' && Math.random() < 0.18) {
                            msgImage = window.__cxGalleryPick('msg');
                        }
                    } catch (e) {}
                    addMessage({
                        id: Date.now() + idx,
                        sender: settings.partnerName || '对方',
                        text: finalText,
                        image: msgImage,
                        timestamp: new Date(),
                        status: 'received',
                        favorited: false,
                        note: null,
                        replyTo: (idx === 0 && lastUser && Math.random() < 0.75)
                            ? { id: lastUser.id, text: lastUser.text, sender: lastUser.sender } : null,
                        type: 'normal'
                    });
                    if (typeof window._sendPartnerNotification === 'function') {
                        window._sendPartnerNotification(settings.partnerName || '对方', finalText);
                    }
                    if (typeof playSound === 'function') playSound('message');

                    /* 表情包（沿用原逻辑） */
                    var stickerPool = [];
                    if (typeof stickerLibrary !== 'undefined' && stickerLibrary) {
                        try {
                            var dis = new Set();
                            var rawSt = localStorage.getItem('disabledStickerItems');
                            if (rawSt) JSON.parse(rawSt).forEach(function (x) { dis.add(x); });
                            stickerPool = stickerLibrary.filter(function (s) { return !dis.has(s); });
                        } catch (e) {}
                    }
                    if (stickerPool.length && Math.random() < 0.15 && idx === texts.length - 1) {
                        setTimeout(function () {
                            var randomSticker = stickerPool[Math.floor(Math.random() * stickerPool.length)];
                            addMessage({
                                id: Date.now() + idx + 2000, sender: settings.partnerName || '对方',
                                text: '', timestamp: new Date(), image: randomSticker,
                                status: 'received', favorited: false, note: null, type: 'normal'
                            });
                            if (typeof playSound === 'function') playSound('message');
                            if (typeof window._sendPartnerNotification === 'function') {
                                window._sendPartnerNotification(settings.partnerName || '对方', '[表情]');
                            }
                        }, 400 + Math.random() * 600);
                    }

                    if (separateEmoji) {
                        setTimeout(function () {
                            addMessage({
                                id: Date.now() + idx + 1000,
                                sender: settings.partnerName || '对方',
                                text: separateEmoji,
                                timestamp: new Date(),
                                status: 'received',
                                favorited: false,
                                note: null,
                                type: 'normal'
                            });
                            if (typeof playSound === 'function') playSound('message');
                        }, 300 + Math.random() * 400);
                    }

                    if (idx === texts.length - 1) hideTyping();
                } catch (e) {
                    console.error('[smartReply] 出错:', e);
                    try { hideTyping(); } catch (e2) {}
                }
            }, delay);
        });
    }

    /* 暴露出来（同时供调试/测试） */
    window.simulateReply = smartSimulateReply;
    window.CXSmartReply = { simulateReply: smartSimulateReply, oneReply: oneReply, bestMatch: bestMatch };

})(window);

/* ================================================================
 *  自定义人设（语气 / 称呼）
 * ---------------------------------------------------------------
 *  入口：设置页「人设」卡片 + 高级功能「自定义人设」
 *  预设：年上 / 年下 / 温柔 / 高冷 / 傲娇 / 阳光，也可写自定义描述
 *  生效：聊天回复、进场主动消息、朋友圈自动评论
 *  存储：settings.cxPersona（随设置一起保存，也会被全量备份带走）
 * ================================================================ */
(function (global) {
    'use strict';

    var PRESETS = [
        { id: 'none',      label: '默认', desc: '保持原本的语气' },
        { id: 'nianshang', label: '年上', desc: '成熟稳重，会照顾你、叫你小朋友' },
        { id: 'nianxia',   label: '年下', desc: '年轻粘人，爱叫你姐姐，语气活泼' },
        { id: 'wenrou',    label: '温柔', desc: '轻声细语，语气软软的' },
        { id: 'gaoleng',   label: '高冷', desc: '话少简短，不轻易表露情绪' },
        { id: 'aojiao',    label: '傲娇', desc: '嘴上不承认，其实很在意你' },
        { id: 'yangguang', label: '阳光', desc: '开朗积极，语气明亮' }
    ];

    function getSetting() {
        try {
            if (typeof settings !== 'undefined' && settings) {
                if (!settings.cxPersona) {
                    settings.cxPersona = { enabled: true, preset: 'none', custom: '' };
                }
                return settings.cxPersona;
            }
        } catch (e) {}
        return { enabled: true, preset: 'none', custom: '' };
    }

    function inferPreset(text) {
        if (/高冷|冷淡|寡言|少言|沉默|冷酷|惜字如金|话少/.test(text)) return 'gaoleng';
        if (/傲娇|嘴硬|别扭|口是心非/.test(text)) return 'aojiao';
        if (/温柔|体贴|轻声|软软|柔和/.test(text)) return 'wenrou';
        if (/年下|弟弟|奶狗|粘人|年轻|撒娇/.test(text)) return 'nianxia';
        if (/年上|哥哥|成熟|稳重|大叔|宠|姐姐/.test(text)) return 'nianshang';
        if (/阳光|开朗|活泼|元气|可爱|甜/.test(text)) return 'yangguang';
        return 'none';
    }

    function pickOne(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
    function startsWithAny(s, names) {
        for (var i = 0; i < names.length; i++) {
            if (names[i] && s.indexOf(names[i]) === 0) return true;
        }
        return false;
    }

    /* 把用户写的自然语言人设，拆成真正能用于改写的说话规则 */
    function parsePersona(custom) {
        var t = String(custom || '').trim();
        var cfg = { callNames: [], catchphrases: [], endings: [], emojis: [], traits: [] };
        if (!t) return cfg;
        var m;

        // 称呼：叫我XX / 喊你XX / 称我为XX
        var callRe = /(?:叫|喊|称)(?:我|你)(?:为|做)?["'「『]?([\u4e00-\u9fa5A-Za-z0-9]{1,6})["'」』]?/g;
        while ((m = callRe.exec(t))) {
            if (cfg.callNames.indexOf(m[1]) < 0) cfg.callNames.push(m[1]);
        }
        // 「主人 / 陛下」这类带敬称的，也当作称呼（去掉"叫我/喊你"前缀）
        var lordRe = /([\u4e00-\u9fa5]{1,4})(?:大人|陛下|殿下|主人|少爷|小姐)/g;
        while ((m = lordRe.exec(t))) {
            var lord = m[0].replace(/^(?:叫|喊|称)(?:我|你)(?:为|做)?/, '');
            if (lord && cfg.callNames.indexOf(lord) < 0) cfg.callNames.push(lord);
        }

        // 明确写出的口癖（先识别，避免被当成句尾语气词重复处理）
        var habitRe = /(?:口头禅|常说|爱说|喜欢说|总说|口癖)[^，。]{0,3}["'「『]?([^，。"'」』]{1,10})/g;
        while ((m = habitRe.exec(t))) {
            var w = m[1].trim().replace(/^["'「『]|["'」』]$/g, '');
            if (w && cfg.catchphrases.indexOf(w) < 0) cfg.catchphrases.push(w);
        }

        // 引号里的内容：短语气词→句尾，其它→口癖
        var qRe = /["'「『]([^"'」』]{1,14})["'」』]/g;
        var endWord = /^(呀|呢|啦|哦|嘛|喵|鸭|哒|嘞|咯|噢|喔|呐|哈|哼|嘻|呵|嘿|唉|嗯|哟|哩)[呀呢啦哦嘛喵鸭哒嘞咯噢喔呐哈哼嘻呵嘿唉嗯哟哩]{0,2}$/;
        while ((m = qRe.exec(t))) {
            var q = m[1].trim();
            if (!q || cfg.catchphrases.indexOf(q) >= 0) continue;
            if (endWord.test(q) || q.length <= 2) {
                if (cfg.endings.indexOf(q) < 0) cfg.endings.push(q);
            } else if (cfg.catchphrases.indexOf(q) < 0) cfg.catchphrases.push(q);
        }

        // 描述里出现的 emoji
        var em = t.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu);
        if (em) cfg.emojis = em.slice(0, 3);

        // 风格特征
        var traitRules = [
            { re: /高冷|冷淡|寡言|少言|沉默|冰冷|冷酷|不爱说话|话少|惜字如金|冷冰冰/, k: 'gaoleng' },
            { re: /傲娇|嘴硬|别扭|口是心非|才不是|哼/, k: 'aojiao' },
            { re: /温柔|体贴|轻声|软软|柔和|暖|细腻/, k: 'wenrou' },
            { re: /年下|弟弟|奶狗|粘人|年轻|撒娇/, k: 'nianxia' },
            { re: /年上|哥哥|成熟|稳重|大叔|宠|姐姐|长辈/, k: 'nianshang' },
            { re: /阳光|开朗|活泼|元气|可爱|甜|明亮/, k: 'yangguang' },
            { re: /害羞|内向|社恐|胆小|腼腆|小声/, k: 'shy' },
            { re: /霸道|强势|总裁|命令|霸总|不许/, k: 'dominant' },
            { re: /古风|文言|诗意|文艺|古代|公子|阁下|在下/, k: 'classical' },
            { re: /搞笑|沙雕|幽默|逗比|皮|玩笑/, k: 'funny' },
            { re: /简短|干脆|利落/, k: 'terse' },
            { re: /粘人|黏人|依赖|离不开/, k: 'clingy' }
        ];
        traitRules.forEach(function (r) {
            if (r.re.test(t) && cfg.traits.indexOf(r.k) < 0) cfg.traits.push(r.k);
        });
        return cfg;
    }

    function current() {
        var p = getSetting();
        if (!p || p.enabled === false) return null;
        var custom = String(p.custom || '').trim();
        var preset = p.preset || 'none';
        if (preset === 'none' && custom) preset = inferPreset(custom);
        if (preset === 'none' && !custom) return null;
        return { preset: preset, custom: custom, parsed: parsePersona(custom) };
    }

    function applyTone(text) {
        var p = current();
        var s = String(text == null ? '' : text);
        // 把人设称呼同步给称呼模块，避免"宝贝，康康，……"重复叠加
        try { global.__cxPersonaCallNames = (p && p.parsed ? p.parsed.callNames : []).slice(); } catch (e) {}
        if (!p || !s) return s;
        var cfg = p.parsed || { callNames: [], catchphrases: [], endings: [], emojis: [], traits: [] };
        var traits = cfg.traits.slice();
        // 用户在「梦角喊我」面板配置过称呼时，称呼完全交给那里按优先级加；人设不再抢加预设称呼，
        // 否则会盖掉用户设置（用户明明设了称呼，梦角却一直喊“小朋友/姐姐/乖”）。
        var hasCustomCall = false;
        try { hasCustomCall = !!(global.CXCallName && global.CXCallName.hasCustom && global.CXCallName.hasCustom()); } catch (e) {}
        if (p.preset !== 'none' && traits.indexOf(p.preset) < 0) traits.push(p.preset);
        try {
            // 口癖前置
            if (cfg.catchphrases.length && Math.random() < 0.6 && !startsWithAny(s, cfg.catchphrases)) {
                s = pickOne(cfg.catchphrases) + '，' + s;
            }
            // 人设里写的称呼（用户已在「梦角喊我」设了称呼时不加，避免盖掉用户设置）
            if (!hasCustomCall && cfg.callNames.length && Math.random() < 0.72 && !startsWithAny(s, cfg.callNames)) {
                s = pickOne(cfg.callNames) + '，' + s;
            }

            if (traits.indexOf('gaoleng') >= 0 || traits.indexOf('terse') >= 0) {
                s = s.replace(/[♡✦❤💗💕✨🌸☀️]/g, '').replace(/[～~]/g, '').replace(/！+/g, '。');
                var parts = s.split(/[，,。！？!?；;]/).map(function (x) { return x.trim(); }).filter(Boolean);
                if (parts.length > 1 && parts[0].length <= 3) s = parts[0] + '，' + parts[1];
                else if (parts.length) s = parts[0];
                s = s.replace(/(呀|呢|啦|哦|嘛)(?=[。！？!?]|$)/g, '');
                if (!/^嗯/.test(s) && Math.random() < 0.5) s = '嗯，' + s;
                if (!/[。！？!?]$/.test(s)) s += '。';
            } else if (traits.indexOf('aojiao') >= 0) {
                if (Math.random() < 0.55 && !/^哼/.test(s)) s = '哼，' + s;
                if (Math.random() < 0.4) s = s.replace(/[。]$/, '') + '……才不是特意关心你呢。';
            } else if (traits.indexOf('wenrou') >= 0) {
                s = s.replace(/！+/g, '～');
                if (Math.random() < 0.4) s = s.replace(/。$/, '呀。');
                if (Math.random() < 0.35) s = s.replace(/[。]$/, '') + ' ♡';
            } else if (traits.indexOf('nianxia') >= 0 || traits.indexOf('clingy') >= 0) {
                if (!hasCustomCall && Math.random() < 0.55 && !/^姐姐/.test(s)) s = '姐姐，' + s;
                s = s.replace(/。$/, '！');
                if (Math.random() < 0.25) s = s.replace(/[！!]$/, '～');
            } else if (traits.indexOf('nianshang') >= 0) {
                if (!hasCustomCall && Math.random() < 0.6 && !/^(小朋友|乖)/.test(s)) s = '小朋友，' + s;
                else if (!hasCustomCall && Math.random() < 0.4) s = s.replace(/[。]$/, '') + '，乖。';
            } else if (traits.indexOf('yangguang') >= 0) {
                s = s.replace(/。$/, '！');
                if (Math.random() < 0.4) s += ' ☀️';
            } else if (traits.indexOf('shy') >= 0) {
                if (Math.random() < 0.6 && !/^(……|\.\.\.)/.test(s)) s = '……' + s;
                s = s.replace(/[！!]/g, '。');
            } else if (traits.indexOf('dominant') >= 0) {
                s = s.replace(/(好不好|好吗|可以吗|要不要)/g, '听话');
                if (!hasCustomCall && Math.random() < 0.4 && !/^听话/.test(s)) s = '听话，' + s;
                s = s.replace(/[～~]/g, '');
            } else if (traits.indexOf('classical') >= 0) {
                s = s.replace(/我们/g, '@@w').replace(/你们/g, '@@n')
                     .replace(/我/g, '在下').replace(/你/g, '姑娘')
                     .replace(/@@w/g, '我等').replace(/@@n/g, '诸位');
                s = s.replace(/[。]$/, '……罢了。');
            } else if (traits.indexOf('funny') >= 0) {
                if (Math.random() < 0.4 && !/^哈/.test(s)) s = '哈哈哈，' + s;
                s = s.replace(/。$/, '！');
            }

            // 句尾语气词（来自自定义描述）
            if (cfg.endings.length) {
                s = s.replace(/[。！？!?～~]+$/, '') + pickOne(cfg.endings);
            }
            // 自定义描述里出现的 emoji
            if (cfg.emojis.length && Math.random() < 0.5) s += pickOne(cfg.emojis);
        } catch (e) {}
        return s;
    }

    /* ---------------- 界面 ---------------- */
    var initialized = false;
    var selected = 'none';

    function injectStyle() {
        if (document.getElementById('cx-persona-style')) return;
        var style = document.createElement('style');
        style.id = 'cx-persona-style';
        style.textContent = '' +
            '.cx-persona-wrap{padding:4px 2px 8px}' +
            '.cx-persona-tip{font-size:12px;color:var(--text-secondary);line-height:1.6;margin:0 0 10px}' +
            '.cx-persona-chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}' +
            '.cx-persona-chip{padding:8px 14px;border-radius:18px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12.5px;cursor:pointer;transition:.2s}' +
            '.cx-persona-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-persona-desc-line{font-size:11.5px;color:var(--text-secondary);margin:0 0 10px;min-height:16px}' +
            '.cx-persona-custom-label{font-size:12px;color:var(--text-secondary);margin-bottom:6px}' +
            '.cx-persona-custom{width:100%;box-sizing:border-box;border:1px solid var(--border-color);border-radius:12px;padding:10px;font-size:13px;background:var(--primary-bg);color:var(--text-primary);resize:vertical;font-family:var(--font-family);min-height:66px}' +
            '.cx-persona-enable{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-primary);margin-top:10px;cursor:pointer}' +
            '.cx-persona-enable input{width:16px;height:16px;accent-color:var(--accent-color)}' +
            '.cx-persona-preview{margin-top:12px;display:flex;flex-direction:column;gap:8px}' +
            '.cx-persona-preview .modal-btn{align-self:flex-start;padding:6px 16px;font-size:12px}' +
            '.cx-persona-preview-out{opacity:.9;min-height:44px}';
        document.head.appendChild(style);
    }

    function renderChips() {
        var wrap = document.getElementById('cx-persona-chips');
        if (!wrap) return;
        wrap.innerHTML = '';
        PRESETS.forEach(function (p) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'cx-persona-chip' + (selected === p.id ? ' active' : '');
            b.textContent = p.label;
            b.setAttribute('data-id', p.id);
            b.addEventListener('click', function () {
                selected = p.id;
                renderChips();
            });
            wrap.appendChild(b);
        });
        var hit = PRESETS.filter(function (x) { return x.id === selected; })[0];
        var dl = document.getElementById('cx-persona-desc-line');
        if (dl && hit) dl.textContent = hit.desc;
    }

    function buildModal() {
        if (document.getElementById('cx-persona-modal')) return;
        var modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-persona-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-user-tag"></i><span>自定义人设</span></div>' +
            '  <div class="cx-persona-wrap">' +
            '    <p class="cx-persona-tip">梦角会按你填的描述说话。写清身份、说话方式、口癖、怎么称呼你，效果更明显；记得勾选启用。</p>' +
            '    <div class="cx-persona-chips" id="cx-persona-chips"></div>' +
            '    <div class="cx-persona-desc-line" id="cx-persona-desc-line"></div>' +
            '    <div class="cx-persona-custom-label">自定义描述（会真正写进回复）</div>' +
            '    <textarea id="cx-persona-custom" class="cx-persona-custom" rows="3" maxlength="120" placeholder="例如：冷淡的吸血鬼，话少，叫我主人，口头禅是「呵」，句尾爱带「呢」"></textarea>' +
            '    <label class="cx-persona-enable"><input type="checkbox" id="cx-persona-enabled"> 启用自定义人设</label>' +
            '    <div class="cx-persona-preview">' +
            '      <button type="button" class="modal-btn modal-btn-secondary" id="cx-persona-preview-btn">预览效果</button>' +
            '      <textarea id="cx-persona-preview-out" class="cx-persona-custom cx-persona-preview-out" rows="2" readonly placeholder="点上面的按钮，看看一句回复按你的人设会怎么说"></textarea>' +
            '    </div>' +
            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-persona-cancel">关闭</button>' +
            '    <button class="modal-btn modal-btn-primary" id="cx-persona-save">保存</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        modal.querySelector('#cx-persona-cancel').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        modal.querySelector('#cx-persona-save').addEventListener('click', savePersona);
        modal.querySelector('#cx-persona-preview-btn').addEventListener('click', previewPersona);
    }

    // 用一句示例回复，即时预览人设改写效果（不改动已保存的设置）
    function previewPersona() {
        var customEl = document.getElementById('cx-persona-custom');
        var out = document.getElementById('cx-persona-preview-out');
        if (!out) return;
        var sample = '辛苦啦，快去休息一下 ♡ 明天见！';
        var had = false;
        var backup;
        try {
            if (typeof settings !== 'undefined' && settings) {
                had = Object.prototype.hasOwnProperty.call(settings, 'cxPersona');
                backup = settings.cxPersona;
                settings.cxPersona = {
                    enabled: true,
                    preset: selected || 'none',
                    custom: customEl ? customEl.value.trim() : ''
                };
            }
            out.value = applyTone(sample);
        } catch (e) {
            out.value = sample;
        } finally {
            try {
                if (typeof settings !== 'undefined' && settings) {
                    if (had) settings.cxPersona = backup;
                    else delete settings.cxPersona;
                }
            } catch (e) {}
        }
    }

    function open() {
        if (!initialized) initPersona();
        var p = getSetting();
        selected = p.preset || 'none';
        var customEl = document.getElementById('cx-persona-custom');
        var enabledEl = document.getElementById('cx-persona-enabled');
        if (customEl) customEl.value = p.custom || '';
        if (enabledEl) enabledEl.checked = p.enabled !== false;
        renderChips();
        var modal = document.getElementById('cx-persona-modal');
        if (typeof showModal === 'function') showModal(modal);
        else modal.style.display = 'flex';
    }

    function close() {
        var modal = document.getElementById('cx-persona-modal');
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    function savePersona() {
        var customEl = document.getElementById('cx-persona-custom');
        var enabledEl = document.getElementById('cx-persona-enabled');
        var p = getSetting();
        p.preset = selected || 'none';
        p.custom = customEl ? customEl.value.trim() : '';
        p.enabled = enabledEl ? !!enabledEl.checked : true;
        if (p.preset === 'none' && !p.custom) p.enabled = false;
        try {
            if (typeof throttledSaveData === 'function') throttledSaveData();
            else if (typeof saveData === 'function') saveData();
        } catch (e) {}
        close();
        if (typeof showNotification === 'function') showNotification('人设已保存 ✦', 'success');
    }

    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('persona-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'persona-function';
            item.innerHTML = '<i class="fas fa-user-tag"></i><span>自定义人设</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('persona-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'persona-settings';
            card.innerHTML = '<i class="fas fa-user-tag"></i><span>人设</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
    }

    function initPersona() {
        if (initialized) return;
        injectStyle();
        buildModal();
        addMenuEntry();
        initialized = true;
    }

    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            if (document.getElementById('advanced-modal')) { clearInterval(timer); initPersona(); }
            else if (++tries > 60) clearInterval(timer);
        }, 100);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }

    /* 供其它模块调用 */
    global.cxApplyPersonaTone = applyTone;
    global.CXPersona = { open: open, close: close, tone: applyTone, current: current, presets: PRESETS };
})(window);


/* ================================================================
 *  一次性清理：移除旧版「朗读 / 声线 / 真人语音」留下的设置残留
 *  ----------------------------------------------------------------
 *  语音功能代码已删除，这里只还原数据：
 *   1) 删掉 settings.cxSpeech / settings.cxVoice（朗读与声线的开关参数）
 *   2) 若消息提示音曾被「声线」写成合成 WAV，则还原为站点默认提示音
 *  仅执行一次；不改动聊天、朋友圈等任何其它数据。
 * ================================================================ */
(function () {
    'use strict';
    function tryClean() {
        try {
            if (typeof settings === 'undefined' || !settings) return false;
            // 等数据加载完成：欢迎动画隐藏即视为 loadData 已结束
            var ws = document.getElementById('welcome-animation');
            if (ws && !ws.classList.contains('hidden') && ws.style.display !== 'none') return false;

            var changed = false;
            if ('cxSpeech' in settings) { delete settings.cxSpeech; changed = true; }
            if ('cxVoice' in settings) { delete settings.cxVoice; changed = true; }
            // 注：原先会在此清空 partnerMessageCustomSoundUrl 里的 wav（清理旧声线残留）。
            // 声线功能已删除，且内置的「精选音效」同样使用 wav data URL，继续清理会误伤新音效，
            // 故移除该段；旧声线残留早已在历史版本清理完毕，不会新增。
            if (changed && typeof saveData === 'function') {
                try { var pr = saveData(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
            }
            return true;  // 清理完成（或无需清理），停止轮询
        } catch (e) { return false; }
    }
    var tries = 0;
    var timer = setInterval(function () {
        if (tryClean() || ++tries > 150) clearInterval(timer);
    }, 100);
})();


/* ================================================================
 *  自动加载生日特效模块
 *  ----------------------------------------------------------------
 *  即使 index.html 没有显式引用 birthday.js，这里也会自动加载。
 *  等页面 load 后再检查，避免与静态引用重复加载。
 * ================================================================ */
(function () {
    'use strict';
    function loadBirthday() {
        try {
            if (window.Birthday) return;
            var scripts = document.getElementsByTagName('script');
            for (var i = 0; i < scripts.length; i++) {
                if (scripts[i].src && scripts[i].src.indexOf('birthday.js') >= 0) return;
            }
            var s = document.createElement('script');
            s.src = 'js/features/birthday.js';
            s.async = false;
            s.onerror = function () {};
            document.body.appendChild(s);
        } catch (e) {}
    }
    if (document.readyState === 'complete') {
        setTimeout(loadBirthday, 0);
    } else {
        window.addEventListener('load', function () { setTimeout(loadBirthday, 0); });
    }
})();


/* ================================================================
 *  自动加载陪伴模式模块
 *  ----------------------------------------------------------------
 *  即使 index.html 没有显式引用 companion.js，这里也会自动加载。
 * ================================================================ */
(function () {
    'use strict';
    function loadCompanion() {
        try {
            if (window.Companion) return;
            var scripts = document.getElementsByTagName('script');
            for (var i = 0; i < scripts.length; i++) {
                if (scripts[i].src && scripts[i].src.indexOf('companion.js') >= 0) return;
            }
            var s = document.createElement('script');
            s.src = 'js/features/companion.js';
            s.async = false;
            s.onerror = function () {};
            document.body.appendChild(s);
        } catch (e) {}
    }
    if (document.readyState === 'complete') {
        setTimeout(loadCompanion, 0);
    } else {
        window.addEventListener('load', function () { setTimeout(loadCompanion, 0); });
    }
})();

/* ================================================================
 *  每条消息显示发送者名字（像微信）
 * ---------------------------------------------------------------
 *  只依赖 moments.js 注入，不需要改 core.js/listeners.js/index.html。
 *  每条消息气泡上方显示名字：自己 = 我的名字，对方 = 当前对方名字；
 *  连续多条也会显示。开关沿用设置里「每条消息显示名字」的开关（若存在）。
 * ================================================================ */
(function (global) {
    'use strict';

    var STYLE_ID = 'cx-every-name-style';
    var KEY = 'cx_every_name_enabled';
    var _bound = false;

    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        var st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = '' +
            '.cx-every-name{font-size:11px;font-weight:600;color:var(--accent-color);opacity:.85;margin-bottom:2px;padding:0 2px;line-height:1.3;}' +
            '.message-wrapper.received .cx-every-name{text-align:left;}' +
            '.message-wrapper.sent .cx-every-name{text-align:right;}' +
            'body:not(.cx-every-name-on) .cx-every-name{display:none!important;}' +
            'body.cx-every-name-on .message-content-wrapper>.group-sender-name{display:none!important;}';
        document.head.appendChild(st);
    }

    function enabled() {
        try {
            var v = localStorage.getItem(KEY);
            if (v !== null) return v !== '0';
        } catch (e) {}
        return true;
    }

    function syncUI(on) {
        document.body.classList.toggle('cx-every-name-on', on);
        var pill = document.getElementById('partner-name-chat-pill');
        var knob = document.getElementById('partner-name-chat-knob');
        var status = document.getElementById('partner-name-chat-status');
        if (pill) pill.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
        if (knob) knob.style.right = on ? '3px' : '23px';
        if (status) status.textContent = on
            ? '已开启 — 每条消息上方都显示名字（像微信）'
            : '已关闭 — 每条消息上方不显示名字';
    }

    function nameFor(wrapper) {
        var isUser = wrapper.classList.contains('sent');
        if (isUser) return (typeof settings !== 'undefined' && settings.myName) || '我';
        // 自定义昵称最优先（对方消息）
        if (typeof window.CXPartnerNickname === 'function' && window.CXPartnerNickname()) return window.CXPartnerNickname();
        var existing = wrapper.querySelector('.group-sender-name');
        if (existing && existing.textContent) return existing.textContent;
        if (typeof settings !== 'undefined' && settings.partnerName) return settings.partnerName;
        return '对方';
    }

    function addNames() {
        if (!enabled()) return;
        var container = document.getElementById('chat-container');
        if (!container) return;
        var wrappers = container.querySelectorAll('.message-wrapper');
        for (var i = 0; i < wrappers.length; i++) {
            var w = wrappers[i];
            if (w.classList.contains('system-message') || w.dataset.cxNamed === '1') continue;
            var cw = w.querySelector('.message-content-wrapper');
            if (!cw) continue;
            w.dataset.cxNamed = '1';
            var label = document.createElement('div');
            label.className = 'cx-every-name';
            label.textContent = nameFor(w);
            cw.insertBefore(label, cw.firstChild);
        }
    }

    function bindToggle() {
        var btn = document.getElementById('partner-name-chat-toggle');
        if (!btn) return;
        if (_bound || btn.dataset.cxBound === '1') return;
        _bound = true;
        btn.dataset.cxBound = '1';
        btn.addEventListener('click', function () {
            var on = !enabled();
            try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
            syncUI(on);
            if (on) {
                document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
                document.querySelectorAll('.cx-every-name').forEach(function (e) { e.remove(); });
                addNames();
            } else {
                document.querySelectorAll('.cx-every-name').forEach(function (e) { e.remove(); });
                document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
            }
        });
        syncUI(enabled());
    }

    function start() {
        injectStyle();
        syncUI(enabled());
        var container = document.getElementById('chat-container');
        if (!container) { setTimeout(start, 300); return; }
        try {
            var mo = new MutationObserver(function () { addNames(); });
            mo.observe(container, { childList: true, subtree: true });
        } catch (e) {}
        addNames();
        setInterval(function () { addNames(); bindToggle(); }, 1200);
        bindToggle();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    global.CXEveryName = { refresh: addNames, toggle: function () { document.getElementById('partner-name-chat-toggle') && document.getElementById('partner-name-chat-toggle').click(); } };
})(window);

/* ================================================================
 *  昵称自定义 / 节日祝福 / 消息弹窗（名字+头像）
 * ---------------------------------------------------------------
 *  全部塞在 moments.js 内，不依赖改 core.js / listeners.js / index.html。
 *  存储：localStorage（cx_*），随简单备份走；头像直接读 DOM。
 * ================================================================ */
(function (global) {
    'use strict';

    var NICK_KEY = 'cx_partner_nickname';        // 自定义对方昵称
    var HOLIDAY_ON_KEY = 'cx_holiday_enabled';   // 节日祝福开关
    var HOLIDAY_LOG_KEY = 'cx_holiday_sent';     // 已发送记录 { '2026-02-14': true }
    var HOLIDAY_CUSTOM_KEY = 'cx_holiday_custom';// 自定义节日 [{date:'02-14',name:'',text:''}]

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

    /* 对方显示名：自定义昵称 > settings.partnerName > 对方 */
    function partnerName() {
        var custom = String(lsGet(NICK_KEY, '') || '').trim();
        if (custom) return custom;
        try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {}
        return '对方';
    }
    global.CXPartnerNickname = partnerName;

    function partnerAvatar() {
        try {
            var img = document.querySelector('#partner-avatar img') ||
                      document.querySelector('#partner-avatar-container img') ||
                      (DOMElements && DOMElements.partner && DOMElements.partner.avatar && DOMElements.partner.avatar.querySelector('img'));
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }

    function safeAddMessage(obj) {
        try { if (typeof addMessage === 'function') { addMessage(obj); return true; } } catch (e) {}
        return false;
    }
    function safeNotify(title, body, icon) {
        try { if (typeof global._sendPartnerNotification === 'function') global._sendPartnerNotification(title, body, icon); } catch (e) {}
    }

    /* ---------------- 设置面板界面 ---------------- */
    var modalInited = false;

    function buildModal() {
        if (modalInited || document.getElementById('cx-social-modal')) { modalInited = true; return; }
        modalInited = true;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-social-modal';
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-user-cog"></i><span>昵称 · 节日 · 弹窗</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;">' +

            '    <div style="font-size:13px;font-weight:600;color:var(--text-primary);margin:4px 0 8px;">给对方的昵称</div>' +
            '    <input type="text" id="cx-nick-input" maxlength="16" placeholder="输入你想叫对方的名字" ' +
            '      style="width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg);color:var(--text-primary);font-size:14px;">' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin:6px 0 16px;">消息名字、输入提示、手机弹窗都会显示这个名字</div>' +

            '    <div id="cx-holiday-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:10px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;color:var(--text-primary);">节日自动祝福</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">每个节日梦角自动发祝福消息过来</div></div>' +
            '      <div id="cx-holiday-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-holiday-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <button id="cx-holiday-test" class="modal-btn modal-btn-secondary" style="width:100%;margin-bottom:8px;"><i class="fas fa-gift"></i> 看看节日祝福长什么样</button>' +

            '    <div style="font-size:13px;font-weight:600;color:var(--text-primary);margin:14px 0 8px;">手机消息弹窗</div>' +
            '    <div id="cx-popup-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:10px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;color:var(--text-primary);">前台也弹横幅</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">即使没进聊天，也会弹窗显示名字和头像</div></div>' +
            '      <div id="cx-popup-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-popup-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <button id="cx-popup-test" class="modal-btn modal-btn-secondary" style="width:100%;margin-bottom:8px;"><i class="fas fa-bell"></i> 测试弹窗（名字+头像）</button>' +
            '    <button id="cx-notif-perm" class="modal-btn modal-btn-primary" style="width:100%;"><i class="fas fa-check"></i> 开启手机通知权限</button>' +
            '    <div id="cx-popup-status" style="font-size:11px;color:var(--text-secondary);margin-top:8px;line-height:1.6;"></div>' +

            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button id="cx-social-save" class="modal-btn modal-btn-primary"><i class="fas fa-save"></i> 保存</button>' +
            '    <button id="cx-social-close" class="modal-btn modal-btn-secondary">关闭</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(m);

        function refresh() {
            var nick = document.getElementById('cx-nick-input');
            if (nick && nick.value === '') nick.placeholder = (typeof settings !== 'undefined' && settings.partnerName) ? ('当前：' + settings.partnerName) : '输入你想叫对方的名字';
            var hOn = lsGet(HOLIDAY_ON_KEY, '1') !== '0';
            var hp = document.getElementById('cx-holiday-pill'), hk = document.getElementById('cx-holiday-knob');
            if (hp) hp.style.background = hOn ? 'var(--accent-color)' : 'var(--border-color)';
            if (hk) hk.style.right = hOn ? '3px' : '23px';
            var pOn = lsGet('cx_popup_foreground', '1') !== '0';
            var pp = document.getElementById('cx-popup-pill'), pk = document.getElementById('cx-popup-knob');
            if (pp) pp.style.background = pOn ? 'var(--accent-color)' : 'var(--border-color)';
            if (pk) pk.style.right = pOn ? '3px' : '23px';
            var st = document.getElementById('cx-popup-status');
            if (st) {
                var perm = ('Notification' in global) ? Notification.permission : 'unsupported';
                st.textContent = '系统通知状态：' + (perm === 'granted' ? '已开启' : perm === 'denied' ? '已拒绝（需在浏览器设置里开启）' : perm === 'unsupported' ? '此浏览器不支持' : '未开启，点上面按钮授权');
            }
        }

        var nickInput = m.querySelector('#cx-nick-input');
        if (nickInput) nickInput.value = lsGet(NICK_KEY, '');

        var ht = m.querySelector('#cx-holiday-toggle');
        if (ht) ht.addEventListener('click', function () {
            lsSet(HOLIDAY_ON_KEY, lsGet(HOLIDAY_ON_KEY, '1') === '0' ? '1' : '0'); refresh();
        });
        var pt = m.querySelector('#cx-popup-toggle');
        if (pt) pt.addEventListener('click', function () {
            lsSet('cx_popup_foreground', lsGet('cx_popup_foreground', '1') === '0' ? '1' : '0'); refresh();
        });

        var saveBtn = m.querySelector('#cx-social-save');
        if (saveBtn) saveBtn.addEventListener('click', function () {
            var val = (nickInput ? nickInput.value : '').trim();
            lsSet(NICK_KEY, val);
            refreshNicknameEverywhere();
            try { if (typeof showNotification === 'function') showNotification('已保存', 'success'); } catch (e) {}
            try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) {}
        });
        var closeBtn = m.querySelector('#cx-social-close');
        if (closeBtn) closeBtn.addEventListener('click', function () {
            try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) {}
        });
        m.addEventListener('click', function (e) { if (e.target === m) { try { hideModal(m); } catch (er) { m.style.display = 'none'; } } });

        var testH = m.querySelector('#cx-holiday-test');
        if (testH) testH.addEventListener('click', function () { sendHolidayGreeting(true); });
        var testP = m.querySelector('#cx-popup-test');
        if (testP) testP.addEventListener('click', function () {
            safeNotify(partnerName(), '这是一条测试消息 ✦（能看到名字和头像就成功啦）', partnerAvatar());
        });
        var permBtn = m.querySelector('#cx-notif-perm');
        if (permBtn) permBtn.addEventListener('click', function () { requestNotifPermission(); setTimeout(refresh, 600); });

        refresh();
    }

    function openModal() {
        buildModal();
        var m = document.getElementById('cx-social-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
        var nick = m.querySelector('#cx-nick-input');
        if (nick) { nick.value = lsGet(NICK_KEY, ''); nick.placeholder = (typeof settings !== 'undefined' && settings.partnerName) ? ('当前：' + settings.partnerName) : '输入你想叫对方的名字'; }
    }

    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-social-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-social-settings';
            card.innerHTML = '<i class="fas fa-user-cog"></i><span>昵称·节日·弹窗</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-social-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-social-function';
            item.innerHTML = '<i class="fas fa-user-cog"></i><span>昵称 · 节日 · 弹窗</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }

    function refreshNicknameEverywhere() {
        if (global.CXEveryName && typeof global.CXEveryName.refresh === 'function') {
            document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
            global.CXEveryName.refresh();
        }
        try { renderMessages && renderMessages(true); } catch (e) {}
    }

    /* ---------------- 节日祝福 ---------------- */
    var HOLIDAYS = [
        { date: '01-01', name: '元旦',       texts: ['新年快乐呀！新的一年，愿你平安顺遂，我都会陪着你。'] },
        { date: '02-14', name: '情人节',     texts: ['情人节快乐，想和你说，遇见你真好。'] },
        { date: '03-08', name: '妇女节',     texts: ['女神节快乐，你今天一定特别好看。'] },
        { date: '04-01', name: '愚人节',     texts: ['愚人节快乐！刚才是骗你的，才不是呢——我真的很想你。'] },
        { date: '05-01', name: '劳动节',     texts: ['劳动节快乐，今天好好休息，别太累啦。'] },
        { date: '05-20', name: '520',        texts: ['520 快乐，喜欢你这件事，我天天都在说。'] },
        { date: '06-01', name: '儿童节',     texts: ['儿童节快乐，愿你永远保有一颗童心，无忧无虑。'] },
        { date: '08-15', name: '七夕',       texts: ['七夕快乐，今天这个日子，刚好适合说想你。'] },
        { date: '09-10', name: '教师节',     texts: ['教师节快乐，也谢谢你教会我那么多。'] },
        { date: '10-01', name: '国庆节',     texts: ['国庆快乐，愿你假期舒舒服服，玩得开心。'] },
        { date: '10-31', name: '万圣节',     texts: ['万圣节快乐！不给糖就……陪我聊会儿天吧。'] },
        { date: '11-11', name: '双十一',     texts: ['双十一快乐，买东西别冲动，需要什么跟我说。'] },
        { date: '12-24', name: '平安夜',     texts: ['平安夜快乐，愿你今夜平安，好梦。'] },
        { date: '12-25', name: '圣诞节',     texts: ['圣诞快乐，愿你像收到礼物一样，天天都有小惊喜。'] }
    ];

    function todayKey() {
        var d = new Date();
        return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function fullDateKey() { return new Date().toISOString().slice(0, 10); }

    function findHoliday() {
        var key = todayKey();
        var list = HOLIDAYS.slice();
        try { var c = JSON.parse(lsGet(HOLIDAY_CUSTOM_KEY, '[]')); if (c && c.length) list = list.concat(c); } catch (e) {}
        for (var i = 0; i < list.length; i++) {
            var h = list[i];
            if (h && h.date === key) return h;
        }
        return null;
    }

    function pickText(h) {
        if (h && h.text && String(h.text).trim()) return String(h.text).trim();
        if (h && h.texts && h.texts.length) return h.texts[Math.floor(Math.random() * h.texts.length)];
        return (h ? h.name : '节日') + '快乐呀，今天也要开开心心的 ✦';
    }

    function sendHolidayGreeting(force) {
        var h = findHoliday();
        if (!h && !force) return;
        if (!force) {
            if (lsGet(HOLIDAY_ON_KEY, '1') === '0') return;
            var log = {};
            try { log = JSON.parse(lsGet(HOLIDAY_LOG_KEY, '{}')) || {}; } catch (e) {}
            if (log[fullDateKey()]) return;
            log[fullDateKey()] = true;
            lsSet(HOLIDAY_LOG_KEY, JSON.stringify(log));
        }
        var demo = { name: '节日', texts: ['节日快乐呀，今天也要开开心心的 ✦'] };
        var target = h || demo;
        var text = pickText(target);
        var nm = partnerName();
        safeAddMessage({
            id: Date.now(), sender: nm, text: text, timestamp: new Date(),
            status: 'received', favorited: false, note: null, type: 'normal'
        });
        safeNotify(nm, '【' + target.name + '】' + text, partnerAvatar());
    }

    function checkHolidayOnLoad() {
        setTimeout(function () { sendHolidayGreeting(false); }, 4500);
    }

    /* ---------------- 通知权限 & 弹窗增强 ---------------- */
    function requestNotifPermission() {
        if (!('Notification' in global)) {
            try { if (typeof showNotification === 'function') showNotification('此浏览器不支持系统通知', 'warning'); } catch (e) {}
            return;
        }
        function onGranted() {
            lsSet('notifEnabled', '1');
            try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
            try {
                if (global.CXWebNotify && typeof global.CXWebNotify.testSystem === 'function') {
                    global.CXWebNotify.testSystem();
                } else if (global.CXSysNotify) {
                    global.CXSysNotify.show(partnerName(), '消息提醒已开启 ✦', { icon: partnerAvatar() });
                }
            } catch (e) {}
            try { if (typeof showNotification === 'function') showNotification('系统通知已开启', 'success'); } catch (e) {}
        }
        if (Notification.permission === 'granted') { onGranted(); return; }
        try {
            Notification.requestPermission().then(function (perm) {
                if (perm === 'granted') onGranted();
                else {
                    try { if (typeof showNotification === 'function') showNotification('未授权通知，弹窗可能不会显示', 'warning'); } catch (e) {}
                }
            });
        } catch (e) {}
    }

    /* 增强 _sendPartnerNotification：前台也弹、名字头像都显示 */
    function installNotifyOverride() {
        var original = global._sendPartnerNotification;
        global._sendPartnerNotification = function (title, body, icon) {
            var name = partnerName() || title || '对方';
            var avatar = icon || partnerAvatar();
            var text = body || '发来一条新消息';
            // 梦角喊我：通知里的文字也带称呼（和聊天里那条消息保持一致）
            try {
                if (typeof global.cxApplyCallName === 'function' && typeof text === 'string' && text) {
                    if (global.__cxLastCallRaw && text === global.__cxLastCallRaw && global.__cxLastCallText) {
                        text = global.__cxLastCallText;
                    } else {
                        text = global.cxApplyCallName(text) || text;
                    }
                }
            } catch (e) {}

            // 站内横幅：不依赖浏览器通知权限，前台也能看到名字+头像
            try {
                if (lsGet('cx_popup_foreground', '1') !== '0' && !document.hidden) {
                    showInlineBanner(name, text, avatar);
                }
            } catch (e) {}

            // 系统通知：手机通知栏（安卓 Chrome 需走 Service Worker；前台只弹页内横幅）
            try {
                var wn = global.CXWebNotify;
                if (wn && typeof wn.setMediaMeta === 'function') wn.setMediaMeta(text);
                if (lsGet('notifEnabled', '1') === '0') return;
                if (!('Notification' in global) || Notification.permission !== 'granted') return;
                if (!document.hidden) return;
                var sysName = (wn && typeof wn.getName === 'function') ? wn.getName() : name;
                var sysAvatar = (wn && typeof wn.getAvatar === 'function') ? wn.getAvatar() : avatar;
                if (wn && typeof wn.sendSystem === 'function') {
                    wn.sendSystem(text, sysName, sysAvatar);
                } else if (global.CXSysNotify) {
                    global.CXSysNotify.show(sysName, text, { icon: sysAvatar });
                }
            } catch (e) {}
        };
        if (typeof original !== 'function') requestNotifPermission();
    }

    function showInlineBanner(name, text, avatar) {
        var id = 'cx-inline-banner';
        var el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%) translateY(-120%);z-index:99999;display:flex;align-items:center;gap:10px;min-width:230px;max-width:88vw;padding:9px 14px 9px 9px;border-radius:16px;background:var(--secondary-bg,#fff);color:var(--text-primary,#222);box-shadow:0 8px 30px rgba(0,0,0,.22);border:1px solid var(--border-color,#ddd);transition:transform .32s cubic-bezier(.2,.9,.3,1.2);font-family:var(--font-family);cursor:pointer;';
            document.body.appendChild(el);
        }
        var th = null;
        try { if (global.CXWebNotify && typeof global.CXWebNotify.cardTheme === 'function') th = global.CXWebNotify.cardTheme(); } catch (e) {}
        el.style.background = th ? th.bg : 'var(--secondary-bg,#fff)';
        el.style.color = th ? th.fg : 'var(--text-primary,#222)';
        el.style.borderColor = th ? th.border : 'var(--border-color,#ddd)';
        var subColor = th ? th.sub : 'var(--text-secondary,#888)';
        el.innerHTML = '' +
            (avatar ? '<img src="' + avatar + '" style="width:38px;height:38px;border-radius:50%;object-fit:cover;flex-shrink:0;">' : '<div style="width:38px;height:38px;border-radius:50%;background:var(--accent-color);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0;">' + String(name).charAt(0) + '</div>') +
            '<div style="min-width:0;flex:1;"><div style="font-size:13px;font-weight:700;line-height:1.3;">' + escHtml(name) + '</div>' +
            '<div style="font-size:12px;color:' + subColor + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.5;">' + escHtml(text) + '</div></div>';
        el.onclick = function () { hideBanner(); try { global.focus && global.focus(); } catch (e) {} };
        requestAnimationFrame(function () { el.style.transform = 'translateX(-50%) translateY(0)'; });
        clearTimeout(showInlineBanner._t);
        showInlineBanner._t = setTimeout(hideBanner, 4200);
    }
    function hideBanner() {
        var el = document.getElementById('cx-inline-banner');
        if (el) el.style.transform = 'translateX(-50%) translateY(-120%)';
    }
    function escHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /* ---------------- 启动 ---------------- */
    function boot() {
        addMenuEntry();
        installNotifyOverride();
        checkHolidayOnLoad();
        setInterval(function () { addMenuEntry(); }, 2000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXSocial = {
        open: openModal,
        partnerName: partnerName,
        testHoliday: function () { sendHolidayGreeting(true); },
        testPopup: function () { safeNotify(partnerName(), '这是一条测试消息 ✦', partnerAvatar()); },
        requestPermission: requestNotifPermission
    };
})(window);

/* ================================================================
 *  每日天气提醒 · 可定位 · 梦角穿衣/防晒关怀
 * ---------------------------------------------------------------
 *  免费 Open-Meteo API（无需 key）。每天首次进入自动获取天气，
 *  弹横幅（头像+昵称+内容）并发一条梦角消息。可手动选城市或自动定位。
 * ================================================================ */
(function (global) {
    'use strict';

    var ON_KEY = 'cx_weather_on';          // 开关：1/0
    var CITY_KEY = 'cx_weather_city';      // {name,lat,lon} 手动选择的城市
    var DATE_KEY = 'cx_weather_date';      // 上次提醒日期 YYYY-MM-DD
    var CACHE_KEY = 'cx_weather_cache';    // 最近一次天气数据 {data,ts}
    var inited = false, fetchedToday = false;

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function dateKey() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
    function enabled() { return lsGet(ON_KEY, '1') !== '0'; }
    function nick() { try { if (typeof global.CXPartnerNickname === 'function' && global.CXPartnerNickname()) return global.CXPartnerNickname(); } catch (e) {} try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {} return '梦角'; }
    function avatar() {
        try {
            var img = document.querySelector('#partner-avatar img') || document.querySelector('#partner-avatar-container img');
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

    // 常用城市经纬度（手动选择用）
    var CITIES = [
        { name: '北京', lat: 39.9042, lon: 116.4074 },
        { name: '上海', lat: 31.2304, lon: 121.4737 },
        { name: '广州', lat: 23.1291, lon: 113.2644 },
        { name: '深圳', lat: 22.5431, lon: 114.0579 },
        { name: '杭州', lat: 30.2741, lon: 120.1551 },
        { name: '成都', lat: 30.5728, lon: 104.0668 },
        { name: '重庆', lat: 29.5630, lon: 106.5516 },
        { name: '武汉', lat: 30.5928, lon: 114.3055 },
        { name: '西安', lat: 34.3416, lon: 108.9398 },
        { name: '南京', lat: 32.0603, lon: 118.7969 },
        { name: '天津', lat: 39.3434, lon: 117.3616 },
        { name: '长沙', lat: 28.2282, lon: 112.9388 },
        { name: '郑州', lat: 34.7466, lon: 113.6254 },
        { name: '青岛', lat: 36.0671, lon: 120.3826 },
        { name: '厦门', lat: 24.4798, lon: 118.0894 },
        { name: '昆明', lat: 25.0389, lon: 102.7183 },
        { name: '中国香港', lat: 22.3193, lon: 114.1694 },
        { name: '中国台北', lat: 25.0330, lon: 121.5654 }
    ];

    // WMO 天气代码 -> 中文 + 图标
    function weatherInfo(code) {
        code = Number(code);
        if (code === 0) return { label: '晴', icon: '☀️' };
        if (code === 1) return { label: '大部晴朗', icon: '🌤️' };
        if (code === 2) return { label: '多云', icon: '⛅' };
        if (code === 3) return { label: '阴', icon: '☁️' };
        if (code === 45 || code === 48) return { label: '有雾', icon: '🌫️' };
        if (code >= 51 && code <= 57) return { label: '毛毛雨', icon: '🌦️' };
        if (code >= 61 && code <= 67) return { label: '下雨', icon: '🌧️' };
        if (code >= 71 && code <= 77) return { label: '下雪', icon: '🌨️' };
        if (code >= 80 && code <= 82) return { label: '阵雨', icon: '🌦️' };
        if (code >= 85 && code <= 86) return { label: '阵雪', icon: '🌨️' };
        if (code >= 95) return { label: '雷阵雨', icon: '⛈️' };
        return { label: '天气多变', icon: '🌈' };
    }

    // 依据天气生成梦角关怀语
    function buildCare(info, temp, max, min) {
        var t = Math.round(temp), hi = Math.round(max), lo = Math.round(min);
        var lines = [];
        var label = info.label, icon = info.icon;
        if (/雷/.test(label)) {
            lines.push('今天有雷阵雨，出门记得带伞，打雷了就快回家，别让我担心。');
        } else if (/雪/.test(label)) {
            lines.push('下雪啦，好冷的样子，一定多穿点、戴上手套帽子，别冻着。');
        } else if (/雨/.test(label)) {
            lines.push('今天有雨，记得带伞呀，路滑慢点走，别淋湿了。');
        } else if (/雾/.test(label)) {
            lines.push('今天雾蒙蒙的，出门当心路滑，开车的话慢一点哦。');
        } else if (/阴/.test(label)) {
            lines.push('今天天色阴沉，早晚可能凉，带件外套准没错。');
        } else if (/多云/.test(label)) {
            lines.push('今天多云，太阳时隐时现，早晚凉就加件外套。');
        } else {
            // 晴 / 大部晴朗
            if (hi >= 30) lines.push('今天大太阳，最高 ' + hi + '°，出门一定涂防晒、带遮阳伞，多喝水呀。');
            else if (hi >= 22) lines.push('今天天气晴朗，暖洋洋的，很适合出门，别晒太久就好。');
            else lines.push('今天有太阳，最高 ' + hi + '°，太阳底下暖和，但早晚还冷，多穿点。');
        }
        if (lo <= 5) lines.push('最低才 ' + lo + '°，记得多穿点，暖暖的才不生病。');
        else if (lo <= 12) lines.push('早晚有点凉（最低 ' + lo + '°），加件薄外套。');
        return icon + ' 今天' + label + '，' + t + '°（' + lo + '°~' + hi + '°）。' + lines.join('');
    }

    // 拉取天气：优先手动城市 -> 浏览器定位 -> 默认北京
    function fetchWeather(cb) {
        var city = null;
        try { city = JSON.parse(lsGet(CITY_KEY, 'null')); } catch (e) {}
        function request(lat, lon, name) {
            var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
                '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min' +
                '&timezone=auto&forecast_days=1';
            fetch(url).then(function (r) { return r.json(); }).then(function (j) {
                var cur = j && j.current, day = j && j.daily;
                if (!cur || typeof cur.temperature_2m !== 'number') throw new Error('bad data');
                var info = weatherInfo(cur.weather_code);
                var result = {
                    name: name || '当前位置', label: info.label, icon: info.icon,
                    temp: cur.temperature_2m,
                    max: day && day.temperature_2m_max ? day.temperature_2m_max[0] : cur.temperature_2m,
                    min: day && day.temperature_2m_min ? day.temperature_2m_min[0] : cur.temperature_2m,
                    code: cur.weather_code
                };
                result.care = buildCare(info, result.temp, result.max, result.min);
                lsSet(CACHE_KEY, JSON.stringify({ data: result, ts: Date.now() }));
                cb(result);
            }).catch(function () { cb(null); });
        }
        if (city && typeof city.lat === 'number' && typeof city.lon === 'number') {
            request(city.lat, city.lon, city.name); return;
        }
        // 尝试浏览器定位
        if (navigator.geolocation) {
            try {
                navigator.geolocation.getCurrentPosition(function (pos) {
                    request(pos.coords.latitude, pos.coords.longitude, '当前位置');
                }, function () {
                    request(39.9042, 116.4074, '北京');
                }, { timeout: 6000, maximumAge: 3600000 });
                return;
            } catch (e) {}
        }
        request(39.9042, 116.4074, '北京');
    }

    function addPartnerMessage(text) {
        try {
            if (typeof addMessage === 'function') {
                addMessage({
                    id: Date.now(), sender: nick(), text: text, timestamp: new Date(),
                    status: 'received', favorited: false, note: null, type: 'normal'
                });
                return;
            }
            if (typeof messages !== 'undefined') {
                messages.push({ id: Date.now(), sender: nick(), text: text, timestamp: new Date(), status: 'received', type: 'normal' });
                if (typeof renderMessages === 'function') renderMessages(true);
            }
        } catch (e) {}
    }

    function banner(text) {
        var name = nick(), av = avatar();
        try { if (typeof global._sendPartnerNotification === 'function') { global._sendPartnerNotification(name, text, av); return; } } catch (e) {}
        // 兜底横幅
        var el = document.getElementById('cx-weather-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-weather-banner';
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%) translateY(-120%);z-index:99999;max-width:88vw;padding:10px 14px;border-radius:14px;background:var(--secondary-bg,#fff);color:var(--text-primary,#222);box-shadow:0 8px 30px rgba(0,0,0,.22);border:1px solid var(--border-color,#ddd);font-size:13px;transition:transform .32s;';
            document.body.appendChild(el);
        }
        el.textContent = name + '：' + text;
        requestAnimationFrame(function () { el.style.transform = 'translateX(-50%) translateY(0)'; });
        setTimeout(function () { el.style.transform = 'translateX(-50%) translateY(-120%)'; }, 5000);
    }

    function doRemind(force) {
        if (!enabled() && !force) return;
        var today = dateKey();
        if (!force && fetchedToday) return;
        if (!force && lsGet(DATE_KEY, '') === today) { fetchedToday = true; return; }
        var cached = null;
        try { var c = JSON.parse(lsGet(CACHE_KEY, 'null')); if (c && c.data && Date.now() - c.ts < 3600000) cached = c.data; } catch (e) {}
        function apply(w) {
            if (!w) return;
            fetchedToday = true;
            lsSet(DATE_KEY, today);
            banner(w.care);
            setTimeout(function () { addPartnerMessage(w.care); }, 900);
        }
        if (cached) { apply(cached); fetchWeather(function (w) { if (w) lsSet(CACHE_KEY, JSON.stringify({ data: w, ts: Date.now() })); }); }
        else fetchWeather(apply);
    }

    /* ---------------- 设置面板 ---------------- */
    function buildModal() {
        if (document.getElementById('cx-weather-modal')) return;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-weather-modal';
        var opts = CITIES.map(function (c) { return '<option value="' + c.lat + ',' + c.lon + '" data-name="' + esc(c.name) + '">' + esc(c.name) + '</option>'; }).join('');
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-sun"></i><span>每日天气提醒</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;font-size:13px;color:var(--text-primary);line-height:1.7;">' +
            '    <div id="cx-wx-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:14px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;">每天自动提醒天气</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">每天首次进入，梦角弹窗提醒穿衣 / 防晒 / 带伞</div></div>' +
            '      <div id="cx-wx-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-wx-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">选择城市（不选则自动定位）</div>' +
            '    <select id="cx-wx-city" style="width:100%;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:8px;">' +
            '      <option value="">📍 自动定位（当前位置）</option>' + opts +
            '    </select>' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin-bottom:14px;">选了城市就固定用该城市天气；选「自动定位」会请求手机定位权限。</div>' +
            '    <button id="cx-wx-test" class="modal-btn modal-btn-primary" style="width:100%;margin-bottom:8px;"><i class="fas fa-cloud-sun"></i> 看看今天的提醒</button>' +
            '    <div id="cx-wx-status" style="font-size:12px;color:var(--text-secondary);min-height:18px;line-height:1.6;"></div>' +
            '  </div>' +
            '  <div class="modal-buttons"><button id="cx-wx-close" class="modal-btn modal-btn-secondary">关闭</button></div>' +
            '</div>';
        document.body.appendChild(m);

        var sel = m.querySelector('#cx-wx-city');
        var saved = null;
        try { saved = JSON.parse(lsGet(CITY_KEY, 'null')); } catch (e) {}
        if (saved && saved.lat) {
            var found = false;
            Array.prototype.forEach.call(sel.options, function (o) { if (o.value === saved.lat + ',' + saved.lon) { sel.value = o.value; found = true; } });
            if (!found) { var op = document.createElement('option'); op.value = saved.lat + ',' + saved.lon; op.textContent = saved.name || '自定义位置'; op.selected = true; sel.appendChild(op); }
        }
        function paint() {
            var on = enabled();
            var p = m.querySelector('#cx-wx-pill'), k = m.querySelector('#cx-wx-knob');
            if (p) p.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
            if (k) k.style.right = on ? '3px' : '23px';
        }
        paint();
        m.querySelector('#cx-wx-toggle').addEventListener('click', function () {
            lsSet(ON_KEY, enabled() ? '0' : '1'); paint();
        });
        sel.addEventListener('change', function () {
            var v = sel.value;
            if (!v) { lsSet(CITY_KEY, ''); m.querySelector('#cx-wx-status').textContent = '已设为自动定位，下次会请求定位权限。'; return; }
            var parts = v.split(',');
            var name = sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].getAttribute('data-name') : '所选城市';
            lsSet(CITY_KEY, JSON.stringify({ name: name, lat: parseFloat(parts[0]), lon: parseFloat(parts[1]) }));
            m.querySelector('#cx-wx-status').textContent = '已选择：' + name + '，下次进入按此城市提醒。';
        });
        m.querySelector('#cx-wx-test').addEventListener('click', function () {
            var st = m.querySelector('#cx-wx-status'); st.textContent = '正在获取天气…';
            lsSet(CACHE_KEY, '');
            fetchWeather(function (w) {
                if (!w) { st.textContent = '获取失败，请检查网络后重试。'; return; }
                st.textContent = '已发送提醒 ✓ ' + w.name + ' ' + w.icon + w.label + ' ' + Math.round(w.temp) + '°';
                banner(w.care);
            });
        });
        m.querySelector('#cx-wx-close').addEventListener('click', function () { try { hideModal(m); } catch (e) { m.style.display = 'none'; } });
        m.addEventListener('click', function (e) { if (e.target === m) { try { hideModal(m); } catch (er) { m.style.display = 'none'; } } });
        // 显示缓存天气
        try { var c = JSON.parse(lsGet(CACHE_KEY, 'null')); if (c && c.data) m.querySelector('#cx-wx-status').textContent = '最近天气：' + c.data.name + ' ' + c.data.icon + c.data.label + ' ' + Math.round(c.data.temp) + '°'; } catch (e) {}
    }
    function openModal() {
        buildModal();
        var m = document.getElementById('cx-weather-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
    }
    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-weather-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-weather-settings';
            card.innerHTML = '<i class="fas fa-sun"></i><span>天气提醒</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-weather-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-weather-function';
            item.innerHTML = '<i class="fas fa-sun"></i><span>每日天气提醒</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }
    function boot() {
        addMenuEntry();
        setInterval(addMenuEntry, 2000);
        setTimeout(function () { doRemind(false); }, 5000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) doRemind(false); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXWeather = {
        open: openModal,
        remindNow: function () { doRemind(true); },
        test: function () { fetchWeather(function (w) { if (w) banner(w.care); }); }
    };
})(window);

/* ================================================================
 *  内置精选音效包 (cx-sfx)
 * ---------------------------------------------------------------
 *  只依赖 moments.js 单文件。用 OfflineAudioContext 把一段段“配方”
 *  合成为真实的 WAV(data URL)，写进各音效类别的 customSoundUrl，
 *  于是现有 playSound() 会走 `new Audio(url)` 分支播放，声音远比
 *  原来的单音蜂鸣好听（多音符旋律 + 泛音 + 衰减包络）。
 *  设置页 4 个下拉框会多出一个「内置精选」分组，选中即试听、随备份走。
 * ================================================================ */
(function (global) {
    'use strict';

    /* 每个配方：一组音符 [频率(Hz), 相对起始秒, 时长秒, 波形, 音量] */
    var SFX = {
        sfx_chime: {
            name: '🌸 风铃轻响',
            notes: [[1318.5, 0, 0.9, 'sine', 0.5], [1760, 0.08, 0.8, 'sine', 0.34],
                    [2093, 0.16, 0.7, 'sine', 0.24], [2637, 0.26, 0.6, 'sine', 0.14]]
        },
        sfx_piano: {
            name: '🎹 温柔钢琴',
            notes: [[523.25, 0, 0.7, 'triangle', 0.5], [659.25, 0.13, 0.7, 'triangle', 0.42],
                    [783.99, 0.26, 0.8, 'triangle', 0.36], [1046.5, 0.4, 0.9, 'sine', 0.2]]
        },
        sfx_marimba: {
            name: '🎵 木琴跳跃',
            notes: [[659.25, 0, 0.35, 'triangle', 0.5], [880, 0.1, 0.35, 'triangle', 0.44],
                    [1174.66, 0.2, 0.4, 'triangle', 0.34], [1567.98, 0.3, 0.5, 'sine', 0.2]]
        },
        sfx_droplet: {
            name: '💧 清透水滴',
            notes: [[1046.5, 0, 0.18, 'sine', 0.55], [1567.98, 0.09, 0.3, 'sine', 0.35],
                    [2093, 0.18, 0.45, 'sine', 0.18]]
        },
        sfx_star: {
            name: '✨ 星光闪烁',
            notes: [[1046.5, 0, 0.5, 'sine', 0.4], [1567.98, 0.12, 0.5, 'sine', 0.36],
                    [2093, 0.24, 0.6, 'sine', 0.3], [2637, 0.36, 0.7, 'sine', 0.2],
                    [3136, 0.46, 0.7, 'sine', 0.12]]
        },
        sfx_bell: {
            name: '🔔 甜蜜叮咚',
            notes: [[783.99, 0, 0.6, 'sine', 0.5], [987.77, 0.16, 0.75, 'sine', 0.42],
                    [1318.5, 0.34, 0.9, 'sine', 0.28]]
        },
        sfx_bubble: {
            name: '🫧 泡泡俏皮',
            notes: [[523.25, 0, 0.16, 'sine', 0.45], [698.46, 0.09, 0.16, 'sine', 0.42],
                    [880, 0.18, 0.3, 'sine', 0.34], [1046.5, 0.27, 0.45, 'triangle', 0.16]]
        },
        sfx_soft: {
            name: '☁️ 柔和双音',
            notes: [[659.25, 0, 0.5, 'sine', 0.42], [830.61, 0.18, 0.7, 'sine', 0.3],
                    [659.25, 0.42, 0.6, 'sine', 0.16]]
        }
    };

    var cache = {};   // id -> dataURL（会话内缓存，避免重复合成）

    function totalDur(notes) {
        var t = 0;
        notes.forEach(function (n) { t = Math.max(t, n[1] + n[2]); });
        return t + 0.12;
    }

    // 串行渲染队列：多个 OfflineAudioContext 同时渲染会互相抢资源导致个别失败
    var renderQueue = Promise.resolve();
    // 用离线音频上下文把配方渲染成 WAV 的 data URL（对外入口，排队执行）
    function synth(id) {
        if (cache[id]) return Promise.resolve(cache[id]);
        if (!SFX[id]) return Promise.resolve('');
        renderQueue = renderQueue.then(function () { return doSynth(id); }).catch(function () { return ''; });
        return renderQueue;
    }

    function doSynth(id) {
        if (cache[id]) return Promise.resolve(cache[id]);
        var recipe = SFX[id];
        if (!recipe) return Promise.resolve('');
        var OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (!OAC) return Promise.resolve('');
        try {
            var sr = 22050; // 通知音够用，体积减半
            var dur = totalDur(recipe.notes);
            var ctx = new OAC(1, Math.ceil(sr * dur), sr);
            var master = ctx.createGain();
            master.gain.value = 0.9;
            master.connect(ctx.destination);
            recipe.notes.forEach(function (n) {
                var freq = n[0], start = n[1], len = n[2], type = n[3] || 'sine', vol = n[4] || 0.3;
                var osc = ctx.createOscillator();
                var g = ctx.createGain();
                osc.type = type;
                osc.frequency.setValueAtTime(freq, start);
                // 轻微上扬，听起来更“活”
                osc.frequency.exponentialRampToValueAtTime(freq * 1.008, start + len);
                g.gain.setValueAtTime(0.0001, start);
                g.gain.exponentialRampToValueAtTime(vol, start + 0.012);
                g.gain.exponentialRampToValueAtTime(0.0001, start + len);
                osc.connect(g);
                g.connect(master);
                osc.start(start);
                osc.stop(start + len + 0.02);
                // 叠一层高八度泛音，音色更亮
                var osc2 = ctx.createOscillator();
                var g2 = ctx.createGain();
                osc2.type = 'sine';
                osc2.frequency.setValueAtTime(freq * 2, start);
                g2.gain.setValueAtTime(0.0001, start);
                g2.gain.exponentialRampToValueAtTime(vol * 0.18, start + 0.012);
                g2.gain.exponentialRampToValueAtTime(0.0001, start + len * 0.8);
                osc2.connect(g2);
                g2.connect(master);
                osc2.start(start);
                osc2.stop(start + len + 0.02);
            });
            return ctx.startRendering().then(function (buf) {
                var url = encodeWav(buf.getChannelData(0), sr);
                cache[id] = url;
                return url;
            }).catch(function () { return ''; });
        } catch (e) { return Promise.resolve(''); }
    }

    function encodeWav(samples, sampleRate) {
        var n = samples.length;
        var buffer = new ArrayBuffer(44 + n * 2);
        var view = new DataView(buffer);
        function str(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); }
        str(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
        str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
        view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
        view.setUint16(34, 16, true); str(36, 'data'); view.setUint32(40, n * 2, true);
        var off = 44;
        for (var i = 0; i < n; i++) {
            var s = Math.max(-1, Math.min(1, samples[i]));
            view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            off += 2;
        }
        var bytes = new Uint8Array(buffer);
        var bin = '';
        var chunk = 0x8000;
        for (var j = 0; j < bytes.length; j += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(j, j + chunk));
        }
        return 'data:audio/wav;base64,' + global.btoa(bin);
    }

    /* 4 个类别：下拉框 id -> 设置里存 URL 的键名 */
    var CATS = [
        { sel: 'sound-my-send-preset', urlKey: 'mySendCustomSoundUrl' },
        { sel: 'sound-partner-message-preset', urlKey: 'partnerMessageCustomSoundUrl' },
        { sel: 'sound-my-poke-preset', urlKey: 'myPokeCustomSoundUrl' },
        { sel: 'sound-partner-poke-preset', urlKey: 'partnerPokeCustomSoundUrl' }
    ];

    function save() { try { if (typeof saveData === 'function') saveData(); } catch (e) {} }
    function notify(m) { try { if (typeof showNotification === 'function') showNotification(m, 'success'); } catch (e) {} }

    // 往下拉框追加“内置精选”分组（只做一次）
    function injectOptions() {
        CATS.forEach(function (cat) {
            var el = document.getElementById(cat.sel);
            if (!el || el.querySelector('optgroup[data-cx-sfx]')) return;
            var grp = document.createElement('optgroup');
            grp.setAttribute('data-cx-sfx', '1');
            grp.label = '内置精选 · 更好听';
            Object.keys(SFX).forEach(function (id) {
                var o = document.createElement('option');
                o.value = id;
                o.textContent = SFX[id].name;
                grp.appendChild(o);
            });
            el.appendChild(grp);
            el.addEventListener('change', function () {
                var v = el.value;
                if (SFX[v]) {
                    synth(v).then(function (url) {
                        if (!url) { notify('音效生成失败，请重试'); return; }
                        if (typeof settings === 'undefined' || !settings) return;
                        settings[cat.urlKey] = url;
                        save();
                        // 生成完成后试听一次
                        try { if (typeof playSound === 'function') playSound(categoryOf(cat.sel)); } catch (e) {}
                    });
                } else {
                    // 选回内置旧音效/无音效/kakaotalk → 清掉本类别的自定义 URL
                    if (typeof settings !== 'undefined' && settings && settings[cat.urlKey]) {
                        // 仅清除由本包写入的 data URL，避免动到用户自己上传的 mp3/base64
                        var cur = String(settings[cat.urlKey] || '');
                        if (Object.keys(cache).some(function (id) { return cache[id] === cur; }) ||
                            cur.indexOf('data:audio/wav;base64,') === 0) {
                            settings[cat.urlKey] = '';
                            save();
                        }
                    }
                }
            });
        });
    }

    function categoryOf(sel) {
        if (sel === 'sound-my-send-preset') return 'my_send';
        if (sel === 'sound-partner-message-preset') return 'partner_message';
        if (sel === 'sound-my-poke-preset') return 'my_poke';
        return 'partner_poke';
    }

    // 用户之前已选的精选音效，其 data URL 已直接存在 settings 里，playSound 可直接使用，
    // 这里无需重新合成（避免启动瞬间排队 8 个渲染任务抢占资源）。
    function adoptExisting() { /* no-op：保留占位，避免改动调用处 */ }

    // 首次启用：为没有自定义音频的类别自动换上精选音效（只做一次）
    // 串行 + 失败重试：页面刚加载时音频子系统未就绪，首个渲染可能失败
    var INIT_KEY = 'cx_sfx_applied_v1';
    function autoApplyOnce() {
        try { if (localStorage.getItem(INIT_KEY) === '1') return; } catch (e) { return; }
        if (typeof settings === 'undefined' || !settings) return;
        var defaults = [
            ['sfx_chime', 'partnerMessageCustomSoundUrl'],
            ['sfx_bell', 'mySendCustomSoundUrl'],
            ['sfx_droplet', 'partnerPokeCustomSoundUrl'],
            ['sfx_bubble', 'myPokeCustomSoundUrl']
        ];
        var i = 0;
        function next() {
            if (i >= defaults.length) {
                try { localStorage.setItem(INIT_KEY, '1'); } catch (e) {}
                save();
                return;
            }
            var d = defaults[i++];
            var cur = String(settings[d[1]] || '');
            if (cur) { next(); return; } // 用户已有自定义音频，不动
            function attempt(retry) {
                synth(d[0]).then(function (url) {
                    if (!url && retry) {
                        // 失败则稍等再重试一次（给音频子系统就绪时间）
                        setTimeout(function () { attempt(false); }, 600);
                        return;
                    }
                    if (url) settings[d[1]] = url;
                    save();
                    next();
                });
            }
            attempt(true);
        }
        next();
    }

    function boot() {
        injectOptions();
        adoptExisting();
        setTimeout(autoApplyOnce, 3500);
        // 设置面板是延迟注入的，轮询补挂
        var tries = 0;
        var t = setInterval(function () {
            injectOptions();
            if (++tries > 40) clearInterval(t);
        }, 500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXSfx = {
        list: SFX,
        synth: synth,
        // 供外部/测试调用：把某音效设为某类别
        apply: function (sfxId, urlKey) {
            return synth(sfxId).then(function (url) {
                if (url && typeof settings !== 'undefined' && settings) {
                    settings[urlKey] = url; save();
                }
                return url;
            });
        }
    };
})(window);

/* ================================================================
 *  手机通知栏系统通知 (cx-sysnotify)
 * ---------------------------------------------------------------
 *  安卓 Chrome 里普通 new Notification() 会报 Illegal constructor，
 *  必须用 Service Worker 的 registration.showNotification() 才能
 *  真正把通知显示到手机通知栏（头像 + 名字 + 消息，点通知回页面）。
 *  依赖站点根目录的 sw.js。
 * ================================================================ */
(function (global) {
    'use strict';

    var regPromise = null;

    function perm() {
        try { return ('Notification' in global) ? Notification.permission : 'unsupported'; }
        catch (e) { return 'unsupported'; }
    }
    function supported() {
        return ('Notification' in global) && ('serviceWorker' in navigator);
    }
    function register() {
        if (!('serviceWorker' in navigator)) return Promise.resolve(null);
        if (regPromise) return regPromise;
        try {
            regPromise = navigator.serviceWorker.register('./sw.js', { scope: './' })
                .then(function () { return navigator.serviceWorker.ready; })
                .catch(function (err) {
                    console.warn('[cx-sysnotify] Service Worker 注册失败（确认 sw.js 已放到站点根目录）:', err);
                    regPromise = null;
                    return null;
                });
        } catch (e) { regPromise = null; return Promise.resolve(null); }
        return regPromise;
    }
    function legacy(title, body, o) {
        try {
            if (!('Notification' in global)) return false;
            var n = new Notification(title, { body: body, icon: o.icon, tag: o.tag });
            n.onclick = function () { try { global.focus(); n.close(); } catch (e) {} };
            return true;
        } catch (e) { return false; }
    }
    function show(title, body, opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            var t = String(title == null || title === '' ? '传讯' : title);
            var b = String(body == null ? '' : body);
            try {
                if (perm() !== 'granted') { resolve(false); return; }
                var o = {
                    body: b,
                    tag: opts.tag || 'cx-partner-msg',
                    renotify: true,
                    data: { url: opts.url || location.href, ts: Date.now() }
                };
                if (opts.icon) { o.icon = opts.icon; o.badge = opts.icon; }
                if (opts.image) o.image = opts.image;
                register().then(function (reg) {
                    if (reg && typeof reg.showNotification === 'function') {
                        try {
                            reg.showNotification(t, o).then(function () { resolve(true); })
                                .catch(function (err) {
                                    console.warn('[cx-sysnotify] showNotification 失败，改用普通通知:', err);
                                    resolve(legacy(t, b, o));
                                });
                        } catch (err) {
                            console.warn('[cx-sysnotify] showNotification 异常:', err);
                            resolve(legacy(t, b, o));
                        }
                    } else {
                        resolve(legacy(t, b, o));
                    }
                });
            } catch (e) { console.warn('[cx-sysnotify]', e); resolve(false); }
        });
    }

    global.CXSysNotify = { show: show, register: register, permission: perm, supported: supported };
})(window);

/* ================================================================
 *  网页内消息通知 (cx-webnotify)
 * ---------------------------------------------------------------
 *  网页开着时，梦角按设定的间隔在页面顶部弹出通知卡片：
 *  头像 + 名字 + 消息（均可自定义）。不依赖系统通知/任何 App，
 *  不会受手机通知权限、勿扰模式影响。存在 localStorage，随备份迁移。
 *  注意：需要网页保持打开（切到后台时等回到页面再弹）。
 * ================================================================ */
(function (global) {
    'use strict';

    var ON_KEY = 'cx_wn_on';            // '1' 开 / '0' 关（默认开）
    var NAME_KEY = 'cx_wn_name';        // 自定义名字（空=用梦角昵称）
    var AVATAR_KEY = 'cx_wn_avatar';    // 自定义头像 dataURL（空=用主页头像）
    var MSGS_KEY = 'cx_wn_msgs';        // 自定义消息，一行一条（空=用默认）
    var EXTRA_KEY = 'cx_wn_extra';      // 随时追加的句子，一行一条（空=没加过）
    var INT_KEY = 'cx_wn_interval';     // 间隔分钟（默认 60）
    var LAST_KEY = 'cx_wn_last';        // 上次弹窗时间戳
    var lastText = '';                  // 最近一条消息（给媒体通知卡片用）
    var BG_KEY = 'cx_wn_bg';            // 顶部卡片自定义背景色（网页内，空=默认）

    var DEFAULT_MSGS = [
        "我看到她的那一刻，即使是在深渊之中，我也想不顾一切地来到她身边。",
        "没什么。想要你罢了。",
        "……等我回来，想去哪里会带你去。",
        "你这次离开，还会回来吗？如果再回来，又会是什么时候，什么身份？",
        "天上地下，世间运数，没有我看不到的。即使是天命与天运，也在我的掌控之中。",
        "但我看不见你的命。",
        "逆天改命……怎么可能不付出代价。",
        "我不会死。即使真的死了，过千年万年，也依然可以涅槃重生。",
        "你想回家，我就送你回家。你喜欢人间，我就陪你留在人间。",
        "拜过堂，不记得也无妨。",
        "你总是不死心，一次又一次的，想要离开。门外，是深渊哦。",
        "因为我无意中看见了一个人……伪装成人类的面孔，接近她，得到她。我看见的那个人，是你。",
        "这些年过去，我能感到自己年岁渐长，而你却还是如初见时一样鲜妍年轻。",
        "我明知道有太多疑点和谜团，但我不敢碰、不敢问，怕眼前诸像不过是空中泡沫、一触即碎。",
        "你诱惑我。",
        "我没有立场，但我的心有偏向，它偏向你。",
        "亲亲我，我给你。",
        "我没有钱，所以不能被你骗。",
        "要什么联系方式，这个够吗？",
        "我愿意被她玩弄感情，和你有关系吗？",
        "你想包养我？",
        "我都可以。",
        "你都不听我说话。",
        "又说人家。",
        "嗯，是要管教。",
        "那你说，倒是谁始乱终弃？",
        "这个世界上，我唯一看不到的，只有我自己的命运。",
        "这么高兴吗？",
        "叫我什么？",
        "你今天，没有来。你就在这里。为什么不来？",
        "即使我是来自边缘星系的没用的贝塔，我也想给你我能给的最好的东西。",
        "你知道我是贝塔。我不会受到任何信息素的影响。",
        "但会受到你的。你诱惑我。",
        "你不是已经猜到了吗，嗯？你和你的朋友们闯入这里，为了离开，你的朋友们答应把你留下来……陪我。",
        "怎么可能。陪你一起离开罢了。",
        "罢了，我不在意，有时候看不见或许比能看见更好！",
        "你想要的我都会给你。所以不要走好不好？即使只是暂时的，也不要离开。",
        "答应给你的设计图。",
        "接你放学。",
        "安全带。",
        "我夫人。",
        "夫人看中的就包起来。",
        "养得起。",
        "都随你。",
        "我姓顾。我叫顾时夜。",
        "学生会主席，我姓顾，我叫……顾时夜。",
        "不遵守规则的话，会由我来惩罚你。",
        "不遵守规则就要受到惩罚，我提醒过你了。",
        "留下来，和我一起。",
        "永远留在这里吧，留下来……和我一起。",
        "我会找到你。",
        "那就去你想去的地方。",
        "你这里，结了霜。",
        "……和我走。",
        "一直以来，你看着我的时候，究竟是在看谁？",
        "雪落梅花，心上朱砂。",
        "四殿下，天冷，回去吧。",
        "天色已晚，你一路劳累，先歇着吧。",
        "人类向来如此，虔诚祈愿，弃之不顾，都不过是心有所愿，又贪图一切。",
        "山神不需要。",
        "我不信神明，也不信其他。",
        "山神从不帮人。",
        "不过是等价交换。",
        "神又如何呢？",
        "你让我知道了什么是孤独，然后就想一走了之吗？",
        "亵渎神明，是要付出代价的。",
        "这么高兴吗？门外，是深渊哦。",
        "前日是我思虑不周。",
        "你穿的薄。",
        "你同我，不必道谢。",
        "起风了。",
        "想看雪了吗？洛宁西部苍荣山雪景一绝，等下雪的时候带你去看。",
        "披上。",
        "是我书房的电话。……有事打给我。",
        "当初在兰口的时候，我说过等我回来，你想去哪里，会带你去。但一直没有兑现过。",
        "下次多穿些。",
        "给你的枪还在吗？下次遇到这种情况，不必手软，直接开枪就是。",
        "我害比不上你的‘假亲戚’？",
        "这算什么不守规矩。",
        "别闹。",
        "你想去就去，不高兴就不去。",
        "我听说你特别喜欢一个人的戏。……一般还能勾着你看，我也想见识见识了。",
        "那个唱戏的，当时到底是哪点吸引了你？",
        "下次你想做什么，可以直接告诉我。",
        "我在。",
        "前日是我思虑不周。你现在寄住在亲戚家，翠嫂贸然去找你，恐怕不便。如果你今天有空，我就接你去翠嫂那里看看。",
        "我没怎么来过洛宁大学，你带我走走？",
        "你在波瑞阿斯号上的时候，为何像是不认识我。",
        "早的年份，十月份就可能会飘雪；晚的时候，要接近年关才会下。洛宁西部苍荣山雪景一绝，等下雪的时候带你去看。",
        "当初在兰口的时候，我说过等我回来，你想去哪里，会带你去。但一直没有兑现过。现在你有哪里想去吗？",
        "我想搬回卧室。苏家纠缠麻烦。你若不愿，我便想其他办法。",
        "委屈你了。我已经让路全去看院子了。过些日子就带你搬出去。",
        "每年过年前，我和我娘总会出去置办些年货。快过年了，你什么时候有时间，和我出去置办些东西。",
        "我想送你。",
        "我在外戴着它恐有损伤，恐怕不能一直戴着它。但我会收好的。",
        "下雪了，回去吧。雪天路滑。",
        "这几天我要出去谈笔生意，都不会回来。我不在，你和妹妹在家，翠嫂会陪着你们，没事就不要出去。",
        "我回来了。还有，我姓顾。我叫顾时夜。",
        "不过那样。打过几次仗，日常就是处理公务。看报纸，或者一个人去洛川边上走走。",
        "你若有事……来找我。",
        "你去了哪里。那天在冰海号上，我去找你，但你又消失了。",
        "你妹妹由翠嫂照看着，一切都好，你回来了不妨去看看她。",
        "不急的话，陪我走走。",
        "喜欢这里？以后可以常来。",
        "这些年过得怎么样？",
        "你后面是怎么打算的。你留学回来了，又在洛宁大学继续上学，以后打算留在洛宁么？",
        "你去收拾东西吧，我在这里等你。",
        "现在时间还早，翠嫂一般不会回来。",
        "你现在怎么想？",
        "我猜你应该不是自愿的。",
        "你这些日子安分些不要生事，等我办完事会带你和你妹妹离开，到时候你们想做什么自可随意。",
        "平时我不回来吃饭的时候，吃食上也不要亏待自己。",
        "不要妄言。",
        "东西不多，用不到你。",
        "所以最近铺子里上了几批新货，你没事可以去看看，挑挑有没有喜欢的。",
        "不是缺不缺的问题。",
        "你继续看。",
        "没错。所以我母亲虽然姓苏，但和苏家已经没有了半点情义，只剩下仇怨。",
        "我以为你们是一伙儿的。",
        "我没有钱。所以不能被你骗。",
        "密室的主人是我所在的人偶师家族的叛徒，他因为用活人制作人偶，触犯了家族的戒律而被通缉。",
        "我先带你回我的家族。",
        "嗯，但你离开时，我会清除你的相关记忆。",
        "这种术法没有破除的方式，只能缓解。",
        "怎么一个人住报社？",
        "我派了人看着你这间报社，他正巧看见了你的主编在帮你找房子。",
        "不是和你说，如果在亲戚家住得不开心，就搬去我那里吗？",
        "你继续睡。",
        "怎么不回房间睡。",
        "被子分我些。",
        "我赶了两天的路。",
        "让我抱着睡会儿。",
        "等不及。",
        "走吧，回家。",
        "留在洛宁吧。",
        "和我在一起。",
        "我第一次见你的时候，你姓刘，是兰口刘家的女儿，刚从外面留学回来。",
        "你走的时候，我以为你至少不可能放下你妹妹。",
        "第二次，在波瑞阿斯号上，你突然出现在那里，像是忘记了一切，也不记得我。",
        "这次，你回到洛宁，再次出现在我面前，身份又变成了江家的亲戚。",
        "明明已经留过学了，却又回到洛宁大学继续学习。",
        "我会等你回来。",
        "生气了？",
        "江家目光短浅，以利衡义，他们的话，你不必在意。",
        "放学来接你。",
        "利息。",
        "哪天不忙，不还是都来接你了。",
        "没事，不忙。",
        "我听说你最近沉迷起了京戏？",
        "怎么？演得特别好么？",
        "一般还能勾着你看。",
        "扮相好？身段好？",
        "你喜欢那样的？",
        "金副部长家的女儿怎么招惹你了？",
        "别人不知道你，我还能不知道？",
        "不是你之前去了那个金小姐的宴会，回来就在院子里开茶会，还特意提对方演电影的事。",
        "据说金副部长夫妇回去后就教训了女儿一番，不许她再演电影了。",
        "不是你干的？",
        "管不了。",
        "这次我会亲自去西平，已经基本确定了。",
        "一旦敲定，我便会即刻动身，恐怕没有时间再回来见你。",
        "你放心，在家等我。",
        "你怎么会来这里？",
        "那里用不到我。",
        "我的房间，应该不对外开放。下次……不要再乱跑。",
        "如果你愿意欣赏雪。",
        "我的名字，顾时夜。",
        "这条路通往宫殿外，你从这里出去，乌鸦会带你离开山脉。",
        "你要找的，是什么样的？",
        "人类本不应该能看见它们，但是你很特殊。",
        "可以，但要你来换。",
        "不远，你想来就来便是。",
        "拿着它，有什么需要，乌鸦会帮助你。",
        "怪物的心脏，也会爱上人类。",
        "谁说王后不能诱惑到公主……这是我制定的规则。"
    ];

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
    var lastPickedMsg = '';
    function pickMsg() {
        var arr = getMsgs();
        if (!arr.length) return '';
        if (arr.length > 1) {
            for (var i = 0; i < 8; i++) {
                var v = pick(arr);
                if (v !== lastPickedMsg) { lastPickedMsg = v; return v; }
            }
        }
        var x = pick(arr); lastPickedMsg = x; return x;
    }

    function isOn() { return lsGet(ON_KEY, '1') !== '0'; }
    function customName() { return String(lsGet(NAME_KEY, '') || '').trim(); }
    function getName() {
        if (customName()) return customName();
        try { if (typeof global.CXPartnerNickname === 'function' && global.CXPartnerNickname()) return global.CXPartnerNickname(); } catch (e) {}
        try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {}
        return '梦角';
    }
    function defaultAvatar() {
        try {
            var img = document.querySelector('#partner-avatar img') ||
                      document.querySelector('#partner-avatar-container img');
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }
    function getAvatar() { return String(lsGet(AVATAR_KEY, '') || '').trim() || defaultAvatar(); }
    function splitLines(raw) {
        return String(raw || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
    }
    function getCustomLines() { return splitLines(lsGet(MSGS_KEY, '') || ''); }
    function getExtra() { return splitLines(lsGet(EXTRA_KEY, '') || ''); }
    function getMsgs() {
        var lines = getCustomLines();
        var base = lines.length ? lines : DEFAULT_MSGS;
        var extra = getExtra();
        var out = [], seen = {};
        base.concat(extra).forEach(function (x) {
            if (!seen[x]) { seen[x] = 1; out.push(x); }
        });
        return out;
    }
    function addExtra(text) {
        var incoming = splitLines(text);
        if (!incoming.length) return { added: 0, dup: 0, total: getMsgs().length };
        var have = getMsgs();
        var extra = getExtra();
        var added = 0, dup = 0;
        incoming.forEach(function (x) {
            if (have.indexOf(x) >= 0 || extra.indexOf(x) >= 0) { dup++; return; }
            extra.push(x); have.push(x); added++;
        });
        lsSet(EXTRA_KEY, extra.join('\n'));
        return { added: added, dup: dup, total: getMsgs().length };
    }
    function removeExtra(index) {
        var extra = getExtra();
        if (index >= 0 && index < extra.length) {
            extra.splice(index, 1);
            lsSet(EXTRA_KEY, extra.join('\n'));
        }
        return extra.length;
    }
    function getIntervalMin() { var n = parseInt(lsGet(INT_KEY, '60'), 10); if (!n || n < 1) n = 60; return n; }

    /* ---------------- 顶部卡片颜色 ---------------- */
    function normHex(v) { v = String(v || '').trim(); return /^#[0-9a-fA-F]{6}$/.test(v) ? v : ''; }
    function cardTheme() {
        var bg = normHex(lsGet(BG_KEY, ''));
        if (!bg) return null;
        var r = parseInt(bg.substr(1, 2), 16), g = parseInt(bg.substr(3, 2), 16), b = parseInt(bg.substr(5, 2), 16);
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        var dark = lum < 0.58;
        return {
            bg: bg,
            fg: dark ? '#ffffff' : '#222222',
            sub: dark ? 'rgba(255,255,255,.72)' : 'rgba(0,0,0,.55)',
            border: dark ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.08)'
        };
    }

    /* ---------------- 手机通知栏 + 媒体通知卡片 ---------------- */
    function sysStatusText() {
        try {
            if (!('Notification' in global)) return '此浏览器不支持系统通知，用页面内顶部卡片即可。';
            if (!('serviceWorker' in navigator)) return '此浏览器不支持通知栏通知，用页面内顶部卡片即可。';
            var p = Notification.permission;
            if (p === 'granted') return '已开启 ✓ 网页在后台或锁屏时，消息会出现在手机通知栏（头像 · 名字 · 消息）。';
            if (p === 'denied') return '已被拒绝：到 Chrome 的网站设置 → 通知 里改为允许，再点「开启通知栏」。';
            return '未开启：点「开启通知栏」并允许通知，消息就会像微信一样出现在手机通知栏。';
        } catch (e) { return ''; }
    }
    function sendSystem(text, overrideName, overrideAvatar) {
        try {
            var sys = global.CXSysNotify;
            if (!sys || typeof sys.show !== 'function') return Promise.resolve(false);
            if (sys.permission() !== 'granted') return Promise.resolve(false);
            var nm = overrideName || getName();
            var av = overrideAvatar || getAvatar();
            lastText = text || lastText;
            return sys.show(nm, text, { icon: av, tag: 'cx-partner-msg' });
        } catch (e) { return Promise.resolve(false); }
    }
    function setMediaMeta(text) {
        try {
            if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
            lastText = text || lastText;
            var nm = getName();
            var av = getAvatar();
            var artwork = [];
            if (av) {
                var mime = /^data:image\/png/i.test(av) ? 'image/png' : (/^data:image\/webp/i.test(av) ? 'image/webp' : 'image/jpeg');
                artwork.push({ src: av, sizes: '256x256', type: mime });
            }
            navigator.mediaSession.metadata = new MediaMetadata({
                title: nm,
                artist: lastText || '发来一条新消息',
                album: '传讯',
                artwork: artwork
            });
        } catch (e) {}
    }

    /* ---------------- 顶部卡片 ---------------- */
    var hideTimer = null;
    function showBanner(text, silent) {
        var name = getName();
        var avatar = getAvatar();
        lastText = text;
        try { setMediaMeta(text); } catch (e) {}
        var el = document.getElementById('cx-webnotify-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-webnotify-banner';
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:50%;transform:translateX(-50%) translateY(-150%);width:92vw;max-width:420px;box-sizing:border-box;display:flex;align-items:flex-start;gap:11px;padding:12px 14px;border-radius:18px;background:var(--secondary-bg,#fff);color:var(--text-primary,#111);box-shadow:0 10px 34px rgba(0,0,0,.24);border:1px solid var(--border-color,#e5e5e5);z-index:99999;transition:transform .4s cubic-bezier(.22,.9,.3,1.08),opacity .3s;font-family:var(--font-family);cursor:pointer;opacity:0;';
            document.body.appendChild(el);
        }
        var th = cardTheme();
        el.style.background = th ? th.bg : 'var(--secondary-bg,#fff)';
        el.style.color = th ? th.fg : 'var(--text-primary,#111)';
        el.style.borderColor = th ? th.border : 'var(--border-color,#e5e5e5)';
        var subColor = th ? th.sub : 'var(--text-secondary,#999)';
        var msgColor = th ? th.fg : 'var(--text-primary,#222)';
        var avBorder = th ? th.border : 'var(--border-color,#ddd)';
        var avHtml = avatar
            ? '<img src="' + esc(avatar) + '" alt="" style="width:44px;height:44px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid ' + avBorder + ';background:var(--primary-bg,#f5f5f5);">'
            : '<div style="width:44px;height:44px;border-radius:50%;background:var(--accent-color);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;flex-shrink:0;">' + esc(name.charAt(0)) + '</div>';
        el.innerHTML = avHtml +
            '<div style="min-width:0;flex:1;text-align:left;">' +
            '  <div style="display:flex;align-items:baseline;gap:8px;">' +
            '    <span style="font-size:14px;font-weight:700;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(name) + '</span>' +
            '    <span style="font-size:11px;color:' + subColor + ';flex-shrink:0;">刚刚</span>' +
            '  </div>' +
            '  <div style="font-size:13px;line-height:1.55;color:' + msgColor + ';word-break:break-word;margin-top:2px;">' + esc(text) + '</div>' +
            '</div>';
        el.onclick = function () { hideBanner(); };
        el.style.display = 'flex';
        void el.offsetWidth;
        requestAnimationFrame(function () {
            el.style.opacity = '1';
            el.style.transform = 'translateX(-50%) translateY(0)';
        });
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hideBanner, 6500);
        if (!silent) { try { if (typeof playSound === 'function') playSound('message'); } catch (e) {} }
    }
    function hideBanner() {
        var el = document.getElementById('cx-webnotify-banner');
        if (!el) return;
        el.style.opacity = '0';
        el.style.transform = 'translateX(-50%) translateY(-150%)';
    }

    /* ---------------- 定时触发 ---------------- */
    function due() {
        var last = parseInt(lsGet(LAST_KEY, '0'), 10) || 0;
        return !last || (Date.now() - last) >= getIntervalMin() * 60000;
    }
    function fire() {
        if (!isOn() || !due()) return false;
        showBanner(pickMsg());
        lsSet(LAST_KEY, String(Date.now()));
        return true;
    }
    function tick() {
        if (!isOn() || !due()) return;
        if (document.hidden) {
            // 页面在后台/锁屏：发到手机通知栏；没授权就等回到页面再弹卡片
            var text = pickMsg();
            sendSystem(text).then(function (ok) {
                if (ok) {
                    lsSet(LAST_KEY, String(Date.now()));
                    try { setMediaMeta(text); } catch (e) {}
                }
            });
            return;
        }
        fire();
    }

    /* ---------------- 设置面板 ---------------- */
    function buildModal() {
        if (document.getElementById('cx-wn-modal')) return;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-wn-modal';
        var intOpts = [15, 30, 60, 120].map(function (n) {
            return '<option value="' + n + '">每 ' + (n >= 60 ? (n / 60) + ' 小时' : n + ' 分钟') + ' 一条</option>';
        }).join('');
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-bell"></i><span>网页消息通知</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;font-size:13px;color:var(--text-primary);line-height:1.7;">' +
            '    <div id="cx-wn-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:12px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;">开启网页通知</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">网页开着时，梦角会在页面顶部弹通知卡片</div></div>' +
            '      <div id="cx-wn-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-wn-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送者名字</div>' +
            '    <input type="text" id="cx-wn-name" maxlength="16" placeholder="留空则用梦角昵称" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:12px;outline:none;">' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送者头像</div>' +
            '    <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">' +
            '      <div id="cx-wn-avprev" style="width:46px;height:46px;border-radius:50%;overflow:hidden;border:1px solid var(--border-color);background:var(--primary-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>' +
            '      <label style="cursor:pointer;color:var(--accent-color);font-size:12.5px;border:1px solid var(--border-color);border-radius:10px;padding:7px 11px;"><i class="fas fa-image"></i> 换头像<input type="file" id="cx-wn-avfile" accept="image/*" style="display:none;"></label>' +
            '      <button type="button" id="cx-wn-avreset" class="modal-btn modal-btn-secondary" style="width:auto;padding:7px 11px;font-size:12px;">默认头像</button>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">网页通知卡片颜色</div>' +
            '    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">' +
            '      <input type="color" id="cx-wn-bg" value="#ffffff" style="width:48px;height:36px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);padding:2px;cursor:pointer;flex-shrink:0;">' +
            '      <button type="button" id="cx-wn-bgreset" class="modal-btn modal-btn-secondary" style="width:auto;padding:7px 11px;font-size:12px;flex-shrink:0;">默认颜色</button>' +
            '      <span style="font-size:11px;color:var(--text-secondary);line-height:1.5;">网页里顶部弹出的卡片可以换色；手机通知栏的卡片底色由安卓系统决定，改不了。</span>' +
            '    </div>' +
            '    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '      <div style="font-weight:600;">消息内容（一行一条，随机发）</div>' +
            '      <button type="button" id="cx-wn-msgs-reset" style="border:1px solid var(--border-color);background:var(--primary-bg);color:var(--accent-color);border-radius:8px;padding:4px 9px;font-size:11px;cursor:pointer;flex-shrink:0;">用内置台词</button>' +
            '    </div>' +
            '    <textarea id="cx-wn-msgs" rows="5" placeholder="留空使用内置台词（顾时夜，175 句）；想说什么就写什么，每行一条" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;line-height:1.6;resize:vertical;outline:none;"></textarea>' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin-bottom:12px;">每行一句，每次随机挑一条弹出来；留空就是随机发内置的顾时夜台词。</div>' +
            '    <div style="background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:10px 12px;margin-bottom:12px;">' +
            '      <div style="font-weight:600;margin-bottom:6px;">随时加一句</div>' +
            '      <div style="display:flex;gap:8px;">' +
            '        <input type="text" id="cx-wn-addinp" maxlength="120" placeholder="写一句新台词，比如：想你了。" autocomplete="off" style="flex:1;min-width:0;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border-color);border-radius:10px;background:var(--secondary-bg);color:var(--text-primary);font-size:13px;outline:none;">' +
            '        <button type="button" id="cx-wn-addbtn" class="modal-btn modal-btn-primary" style="width:auto;padding:9px 14px;font-size:12.5px;flex-shrink:0;">加一句</button>' +
            '      </div>' +
            '      <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;">写一句点「加一句」（或按回车），就追加进随机池，随时可点 × 删掉；不用改上面的列表。</div>' +
            '      <div id="cx-wn-extra-list" style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);line-height:1.6;"></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送间隔</div>' +
            '    <select id="cx-wn-int" style="width:100%;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:12px;">' + intOpts + '</select>' +
            '    <button id="cx-wn-test" class="modal-btn modal-btn-primary" style="width:100%;margin-bottom:8px;"><i class="fas fa-paper-plane"></i> 立即弹一条试试</button>' +
            '    <div style="background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;margin-bottom:12px;">' +
            '      <div style="font-weight:600;margin-bottom:4px;">手机通知栏（像微信一样）</div>' +
            '      <div id="cx-wn-sys-status" style="font-size:11.5px;color:var(--text-secondary);line-height:1.6;margin-bottom:8px;"></div>' +
            '      <div style="display:flex;gap:8px;">' +
            '        <button type="button" id="cx-wn-sys-perm" class="modal-btn modal-btn-primary" style="flex:1;padding:9px 8px;font-size:12.5px;">开启通知栏</button>' +
            '        <button type="button" id="cx-wn-sys-test" class="modal-btn modal-btn-secondary" style="flex:1;padding:9px 8px;font-size:12.5px;">发一条到通知栏</button>' +
            '      </div>' +
            '      <div style="font-size:11px;color:var(--text-secondary);margin-top:8px;">显示梦角头像、名字和消息，点通知回到网页。网页要开着（可切后台/锁屏，别关掉标签页）。</div>' +
            '    </div>' +
            '    <div id="cx-wn-status" style="font-size:12px;color:var(--text-secondary);min-height:18px;line-height:1.6;"></div>' +
            '    <div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border-color);font-size:11px;color:var(--text-secondary);">' +
            '      只在这个网页开着时才会弹（页面在后台时，回到页面就会补弹）。' +
            '    </div>' +
            '  </div>' +
            '  <div class="modal-buttons"><button id="cx-wn-close" class="modal-btn modal-btn-secondary">关闭</button></div>' +
            '</div>';
        document.body.appendChild(m);

        var nameInp = m.querySelector('#cx-wn-name');
        var msgsInp = m.querySelector('#cx-wn-msgs');
        var addInp = m.querySelector('#cx-wn-addinp');
        var extraListEl = m.querySelector('#cx-wn-extra-list');
        var intSel = m.querySelector('#cx-wn-int');
        var statusEl = m.querySelector('#cx-wn-status');
        var sysStatusEl = m.querySelector('#cx-wn-sys-status');

        // 回填已保存的值
        nameInp.value = String(lsGet(NAME_KEY, '') || '');
        msgsInp.value = String(lsGet(MSGS_KEY, '') || '');
        intSel.value = String(getIntervalMin());
        if (!intSel.value) intSel.value = '60';

        function paintToggle() {
            var on = isOn();
            var p = m.querySelector('#cx-wn-pill'), k = m.querySelector('#cx-wn-knob');
            if (p) p.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
            if (k) k.style.right = on ? '3px' : '23px';
        }
        function paintAvatar() {
            var host = m.querySelector('#cx-wn-avprev');
            var av = getAvatar(), nm = getName();
            host.innerHTML = av
                ? '<img src="' + esc(av) + '" style="width:100%;height:100%;object-fit:cover;">'
                : '<span style="font-weight:700;font-size:17px;color:#fff;">' + esc(nm.charAt(0)) + '</span>';
            if (!av) host.style.background = 'var(--accent-color)'; else host.style.background = 'var(--primary-bg)';
        }
        function paintSysStatus(extra) {
            if (!sysStatusEl) return;
            sysStatusEl.textContent = extra || sysStatusText();
        }
        paintToggle();
        paintAvatar();
        paintSysStatus();

        m.querySelector('#cx-wn-toggle').addEventListener('click', function () {
            lsSet(ON_KEY, isOn() ? '0' : '1');
            paintToggle();
            if (isOn()) {
                lsSet(LAST_KEY, '');
                statusEl.textContent = '已开启，马上给你弹一条预览…';
                setTimeout(function () { fire(); statusEl.textContent = ''; }, 600);
            } else {
                statusEl.textContent = '已关闭网页通知。';
            }
        });
        nameInp.addEventListener('input', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            paintAvatar();
        });
        function renderExtra() {
            if (!extraListEl) return;
            var extra = getExtra();
            var customCount = getCustomLines().length;
            var total = getMsgs().length;
            var html = '<div>当前随机池共 <b style="color:var(--text-primary);">' + total + '</b> 句（内置 ' + DEFAULT_MSGS.length + ' 句' +
                (customCount ? ' · 自定义 ' + customCount + ' 句' : '') +
                (extra.length ? ' · 你加的 ' + extra.length + ' 句' : '') + '）</div>';
            if (!extra.length) {
                html += '<div style="margin-top:4px;">还没有自己加的句子；在上面写一句，每次自动弹就会从里面随机挑。</div>';
            } else {
                html += '<div style="margin-top:6px;display:flex;flex-direction:column;gap:5px;">';
                extra.forEach(function (s, i) {
                    html += '<div style="display:flex;align-items:flex-start;gap:8px;background:var(--secondary-bg);border:1px solid var(--border-color);border-radius:8px;padding:5px 8px;">' +
                        '<span style="flex:1;min-width:0;word-break:break-word;color:var(--text-primary);">' + esc(s) + '</span>' +
                        '<button type="button" data-idx="' + i + '" class="cx-wn-extra-del" title="删掉这句" style="border:none;background:none;color:var(--text-secondary);font-size:15px;line-height:1;cursor:pointer;padding:0 2px;flex-shrink:0;">×</button>' +
                        '</div>';
                });
                html += '</div>';
            }
            extraListEl.innerHTML = html;
            var dels = extraListEl.querySelectorAll('.cx-wn-extra-del');
            for (var k = 0; k < dels.length; k++) {
                dels[k].addEventListener('click', function () {
                    var idx = parseInt(this.getAttribute('data-idx'), 10);
                    removeExtra(idx);
                    renderExtra();
                    statusEl.textContent = '已删掉这句（随机池还剩 ' + getMsgs().length + ' 句）。';
                });
            }
        }
        function doAddExtra() {
            if (!addInp) return;
            var val = addInp.value;
            if (!String(val || '').trim()) { statusEl.textContent = '先写一句台词再点「加一句」。'; return; }
            var res = addExtra(val);
            if (res.added > 0) {
                addInp.value = '';
                statusEl.textContent = '已加入 ' + res.added + ' 句 ✓ 现在随机池共 ' + res.total + ' 句。' + (res.dup ? '（' + res.dup + ' 句重复的已跳过）' : '');
            } else {
                statusEl.textContent = '这几句都已经在台词池里了，没有重复添加。';
            }
            renderExtra();
        }
        if (addInp) {
            addInp.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); doAddExtra(); }
            });
        }
        var addBtn = m.querySelector('#cx-wn-addbtn');
        if (addBtn) addBtn.addEventListener('click', doAddExtra);
        renderExtra();
        msgsInp.addEventListener('input', function () { lsSet(MSGS_KEY, msgsInp.value); renderExtra(); });
        var msgsReset = m.querySelector('#cx-wn-msgs-reset');
        if (msgsReset) msgsReset.addEventListener('click', function () {
            lsSet(MSGS_KEY, '');
            msgsInp.value = '';
            renderExtra();
            statusEl.textContent = '已改用内置台词（含你加的 ' + getExtra().length + ' 句，共 ' + getMsgs().length + ' 句），每次随机挑一条。';
        });
        intSel.addEventListener('change', function () { lsSet(INT_KEY, intSel.value); });

        m.querySelector('#cx-wn-avfile').addEventListener('change', function (e) {
            var f = (e.target.files || [])[0];
            if (!f) return;
            if (f.size > 8 * 1024 * 1024) { statusEl.textContent = '图片太大（>8MB），换一张小一点的吧。'; return; }
            var reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    var img = new Image();
                    img.onload = function () {
                        try {
                            var size = 160;
                            var scale = Math.min(1, size / Math.max(img.width, img.height));
                            var w = Math.max(1, Math.round(img.width * scale));
                            var h = Math.max(1, Math.round(img.height * scale));
                            var cv = document.createElement('canvas');
                            cv.width = w; cv.height = h;
                            cv.getContext('2d').drawImage(img, 0, 0, w, h);
                            var url = cv.toDataURL('image/jpeg', 0.85);
                            lsSet(AVATAR_KEY, url);
                            paintAvatar();
                            statusEl.textContent = '头像已更新 ✓';
                        } catch (err) { statusEl.textContent = '头像处理失败，换一张试试。'; }
                    };
                    img.onerror = function () { statusEl.textContent = '图片读取失败，换一张试试。'; };
                    img.src = ev.target.result;
                } catch (err) { statusEl.textContent = '图片处理失败。'; }
            };
            reader.readAsDataURL(f);
            e.target.value = '';
        });
        m.querySelector('#cx-wn-avreset').addEventListener('click', function () {
            lsSet(AVATAR_KEY, '');
            paintAvatar();
            statusEl.textContent = '已恢复默认头像（用主页里梦角的头像）。';
        });
        var bgInp = m.querySelector('#cx-wn-bg');
        if (bgInp) {
            var savedBg = normHex(lsGet(BG_KEY, ''));
            if (savedBg) bgInp.value = savedBg;
            bgInp.addEventListener('change', function () {
                lsSet(BG_KEY, bgInp.value);
                showBanner('看看这个颜色好看吗 ♡', true);
                statusEl.textContent = '卡片颜色已保存 ✓';
            });
        }
        var bgReset = m.querySelector('#cx-wn-bgreset');
        if (bgReset) bgReset.addEventListener('click', function () {
            lsSet(BG_KEY, '');
            if (bgInp) bgInp.value = '#ffffff';
            showBanner('已恢复默认颜色', true);
            statusEl.textContent = '已恢复默认卡片颜色。';
        });
        m.querySelector('#cx-wn-test').addEventListener('click', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            lsSet(MSGS_KEY, msgsInp.value);
            lsSet(INT_KEY, intSel.value);
            var msg = pickMsg();
            showBanner(msg);
            statusEl.textContent = '已弹出 ✓ 看看页面顶部（点一下卡片会收起来）。';
            if (global.CXSysNotify && global.CXSysNotify.permission() === 'granted') {
                sendSystem(msg).then(function (ok) {
                    paintSysStatus(ok ? '已同时发到手机通知栏，下拉通知栏看看 ✓' : '通知栏发送失败：确认 sw.js 已上传到站点根目录，且系统允许 Chrome 通知。');
                });
            } else {
                paintSysStatus();
            }
        });
        var sysPermBtn = m.querySelector('#cx-wn-sys-perm');
        if (sysPermBtn) sysPermBtn.addEventListener('click', function () {
            if (!('Notification' in global)) { paintSysStatus('此浏览器不支持系统通知。'); return; }
            if (!('serviceWorker' in navigator)) { paintSysStatus('此浏览器不支持通知栏通知。'); return; }
            function granted() {
                try { lsSet('notifEnabled', '1'); } catch (e) {}
                try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
                paintSysStatus('授权成功，正在发一条测试通知…');
                setTimeout(function () {
                    sendSystem(pickMsg()).then(function (ok) {
                        paintSysStatus(ok ? '已发送到手机通知栏，下拉通知栏看看 ✓（看不到请检查系统设置里是否允许 Chrome 通知）' : '发送失败：请确认系统允许 Chrome 发通知，且 sw.js 已上传到站点根目录。');
                    });
                }, 450);
            }
            if (Notification.permission === 'granted') { granted(); return; }
            try {
                Notification.requestPermission().then(function (p) {
                    if (p === 'granted') granted();
                    else paintSysStatus(p === 'denied' ? '通知权限被拒绝：请到 Chrome 网站设置 → 通知 里允许，再来点一次。' : '没有授权，无法发到通知栏。');
                }).catch(function () { paintSysStatus('请求权限失败，请重试。'); });
            } catch (e) { paintSysStatus('请求权限失败，请重试。'); }
        });
        var sysTestBtn = m.querySelector('#cx-wn-sys-test');
        if (sysTestBtn) sysTestBtn.addEventListener('click', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            lsSet(MSGS_KEY, msgsInp.value);
            lsSet(INT_KEY, intSel.value);
            var msg = pickMsg();
            lastText = msg;
            showBanner(msg);
            if (Notification.permission === 'granted') {
                sendSystem(msg).then(function (ok) {
                    paintSysStatus(ok ? '已发送到手机通知栏，下拉通知栏看看 ✓' : '发送失败：请确认系统允许 Chrome 通知，并确认 sw.js 已上传到站点根目录。');
                });
            } else {
                paintSysStatus('还没有通知权限：先点左边「开启通知栏」并允许通知。');
            }
        });
        m.querySelector('#cx-wn-close').addEventListener('click', function () { closeModal(); });
        m.addEventListener('click', function (e) { if (e.target === m) closeModal(); });

        function closeModal() { try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) { m.style.display = 'none'; } }
    }

    function openModal() {
        buildModal();
        var m = document.getElementById('cx-wn-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
    }

    /* ---------------- 设置入口 ---------------- */
    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-webnotify-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-webnotify-settings';
            card.innerHTML = '<i class="fas fa-bell"></i><span>网页通知</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-webnotify-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-webnotify-function';
            item.innerHTML = '<i class="fas fa-bell"></i><span>网页消息通知（自定义头像名字）</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }

    function boot() {
        addMenuEntry();
        try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
        setInterval(addMenuEntry, 2000);
        // 页面打开 6 秒后：若开着且到了时间（或第一次），先弹一条
        setTimeout(function () { if (isOn() && due()) fire(); }, 6000);
        setInterval(tick, 30000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXWebNotify = {
        open: openModal,
        test: function (text) { showBanner(text || pickMsg()); },
        show: showBanner,
        hide: hideBanner,
        getName: getName,
        getAvatar: getAvatar,
        getMsgs: getMsgs,
        getExtra: getExtra,
        addExtra: addExtra,
        removeExtra: removeExtra,
        sendSystem: sendSystem,
        testSystem: function (text) { return sendSystem(text || pickMsg()); },
        setMediaMeta: setMediaMeta,
        cardTheme: cardTheme
    };
})(window);

/* ================================================================
 *  保活音频的 Chrome 媒体通知卡片 → 显示梦角头像 / 名字 / 消息
 * ---------------------------------------------------------------
 *  通知栏里「Chrome · gxy-22.github.io 传讯」那张卡片是保活音频
 *  产生的媒体通知。用 MediaSession 把它的标题/内容/封面换成梦角，
 *  不需要通知权限也会显示。
 * ================================================================ */
(function (global) {
    'use strict';
    var KEEPALIVE_HINT = '0db914b9'; // features.js 里保活音频地址的特征片段
    var hooked = [];

    function applyMeta() {
        try {
            var wn = global.CXWebNotify;
            if (wn && typeof wn.setMediaMeta === 'function') wn.setMediaMeta('');
        } catch (e) {}
    }
    function hook(el) {
        if (!el || hooked.indexOf(el) !== -1) return;
        hooked.push(el);
        el.addEventListener('play', applyMeta);
        applyMeta();
    }
    try {
        var proto = global.HTMLMediaElement && global.HTMLMediaElement.prototype;
        if (proto && proto.play) {
            var origPlay = proto.play;
            proto.play = function () {
                try {
                    var src = this.currentSrc || this.src || '';
                    if (src.indexOf(KEEPALIVE_HINT) !== -1) hook(this);
                } catch (e) {}
                return origPlay.apply(this, arguments);
            };
        }
    } catch (e) {}
})(window);

/* ================================================================
 *  梦角图库（自定义上传，发消息 / 发朋友圈随机取用）
 *  - 图片以 dataURL 存 localforage，键固定 cx_partner_gallery，自动进全量备份
 *  - 选择性导出通过 window.__cxGalleryExport / __cxGalleryImport 对接
 *  - window.__cxGalleryPick() 供发消息、发朋友圈取一张随机图
 * ================================================================ */
(function (global) {
    'use strict';
    var GKEY = 'cx_partner_gallery';
    var MSG_ON_KEY = 'cx_gallery_msg_on';   // '0' 关闭，默认开
    var MOM_ON_KEY = 'cx_gallery_mom_on';   // '0' 关闭，默认开
    var MAX_ITEMS = 60;
    var gallery = [];       // [{ id, data, name, at }]
    var loaded = false;
    var loadPromise = null; // 正在进行中的 load，避免导出 flush 在加载完成前把空数组写回
    var gver = 0;           // 版本号：防止初始化时的异步 load 覆盖刚导入的图库

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function msgOn() { return lsGet(MSG_ON_KEY, '1') !== '0'; }
    function momOn() { return lsGet(MOM_ON_KEY, '1') !== '0'; }
    function uid() { return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

    function load() {
        if (loaded) return Promise.resolve(gallery);
        if (loadPromise) return loadPromise;
        var myVer = gver;
        loadPromise = localforage.getItem(GKEY).then(function (d) {
            if (myVer === gver) {
                gallery = Array.isArray(d) ? d : [];
                loaded = true;
            }
            loadPromise = null;
            return gallery;
        }).catch(function () {
            if (myVer === gver) {
                gallery = [];
                loaded = true;
            }
            loadPromise = null;
            return gallery;
        });
        return loadPromise;
    }
    async function save() {
        if (global._blockSaveForRestore) return;
        if (!loaded) return; // 还没加载完不写回，防止空数组覆盖已有图库
        try { await localforage.setItem(GKEY, gallery); }
        catch (e) {
            try { showNotification && showNotification('图库保存失败，可能空间已满', 'error'); } catch (e2) {}
        }
    }

    // 随机取一张图（dataURL）；没图或关闭时返回 null
    function pickOne(scene) {
        if (!loaded) return null;
        if (!gallery.length) return null;
        if (scene === 'msg' && !msgOn()) return null;
        if (scene === 'mom' && !momOn()) return null;
        var it = gallery[Math.floor(Math.random() * gallery.length)];
        return it && it.data ? it.data : null;
    }

    /* ---------- 管理弹窗 ---------- */
    var modal = null;
    function injectStyle() {
        if (document.getElementById('cx-gallery-style')) return;
        var s = document.createElement('style');
        s.id = 'cx-gallery-style';
        s.textContent =
            '.cx-gal-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:10px;max-height:50vh;overflow-y:auto;padding:4px}' +
            '.cx-gal-cell{position:relative;aspect-ratio:1;border-radius:12px;overflow:hidden;border:1px solid var(--border-color);background:var(--primary-bg)}' +
            '.cx-gal-cell img{width:100%;height:100%;object-fit:cover;display:block}' +
            '.cx-gal-del{position:absolute;top:3px;right:3px;width:22px;height:22px;border:none;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:13px;line-height:22px;cursor:pointer;padding:0}' +
            '.cx-gal-empty{text-align:center;color:var(--text-secondary);font-size:13px;padding:34px 10px;line-height:1.8}' +
            '.cx-gal-tip{font-size:11.5px;color:var(--text-secondary);line-height:1.7;margin:2px 0 10px}' +
            '.cx-gal-toggle{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-primary);padding:8px 0;cursor:pointer}';
        document.head.appendChild(s);
    }

    function renderGrid() {
        var grid = modal && modal.querySelector('.cx-gal-grid');
        if (!grid) return;
        var cnt = modal.querySelector('.cx-gal-count');
        if (cnt) cnt.textContent = '共 ' + gallery.length + ' 张（最多 ' + MAX_ITEMS + ' 张）';
        if (!gallery.length) {
            grid.innerHTML = '<div class="cx-gal-empty" style="grid-column:1/-1;">图库还是空的 ✦<br>点下方「上传图片」，梦角发消息、发朋友圈时就会随机用这里的图。</div>';
            return;
        }
        grid.innerHTML = gallery.map(function (it) {
            return '<div class="cx-gal-cell"><img src="' + it.data + '" alt="图">' +
                '<button class="cx-gal-del" data-id="' + it.id + '" title="删除">×</button></div>';
        }).join('');
        grid.querySelectorAll('.cx-gal-del').forEach(function (b) {
            b.addEventListener('click', async function () {
                var id = b.getAttribute('data-id');
                gallery = gallery.filter(function (x) { return x.id !== id; });
                await save();
                renderGrid();
            });
        });
    }

    function buildModal() {
        modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-gallery-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-images"></i><span>梦角图库</span></div>' +
            '  <p class="cx-gal-tip">上传你喜欢的图片，梦角发消息、发朋友圈时会随机取用。大图会自动压缩保存（原图最大 50MB），存在本机、随备份一起保存。</p>' +
            '  <label class="cx-gal-toggle"><input type="checkbox" id="cx-gal-msg-on"> 发消息时随机用图库</label>' +
            '  <label class="cx-gal-toggle"><input type="checkbox" id="cx-gal-mom-on"> 发朋友圈时随机用图库</label>' +
            '  <div class="cx-gal-count" style="font-size:12px;color:var(--text-secondary);margin:8px 0 4px;"></div>' +
            '  <div class="cx-gal-grid"></div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-gal-upload"><i class="fas fa-plus"></i> 上传图片</button>' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-gal-close">关闭</button>' +
            '  </div>' +
            '  <input type="file" id="cx-gal-file" accept="image/*" multiple style="display:none">' +
            '</div>';
        document.body.appendChild(modal);

        var msgCb = modal.querySelector('#cx-gal-msg-on');
        var momCb = modal.querySelector('#cx-gal-mom-on');
        if (msgCb) { msgCb.checked = msgOn(); msgCb.addEventListener('change', function () { lsSet(MSG_ON_KEY, msgCb.checked ? '1' : '0'); }); }
        if (momCb) { momCb.checked = momOn(); momCb.addEventListener('change', function () { lsSet(MOM_ON_KEY, momCb.checked ? '1' : '0'); }); }

        modal.querySelector('#cx-gal-close').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });

        var fileInput = modal.querySelector('#cx-gal-file');
        modal.querySelector('#cx-gal-upload').addEventListener('click', function () { fileInput.click(); });
        fileInput.addEventListener('change', function () {
            var files = Array.prototype.slice.call(fileInput.files || []);
            fileInput.value = '';
            if (!files.length) return;
            files = files.filter(function (f) { return /^image\//i.test(f.type || ''); });
            if (!files.length) return;
            var room = MAX_ITEMS - gallery.length;
            if (room <= 0) {
                try { showNotification && showNotification('图库已满（最多 ' + MAX_ITEMS + ' 张），删掉一些再上传', 'warning', 3500); } catch (e) {}
                return;
            }
            var skipped = 0;
            if (files.length > room) { skipped = files.length - room; files = files.slice(0, room); }
            if (skipped) {
                try { showNotification && showNotification('图库最多 ' + MAX_ITEMS + ' 张，超出的 ' + skipped + ' 张已跳过', 'warning', 3500); } catch (e) {}
            }
            var btn = modal.querySelector('#cx-gal-upload');
            var oldBtn = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner"></i> 正在处理图片…'; }
            (async function () {
                var added = 0, failed = 0;
                for (var i = 0; i < files.length; i++) {
                    var f = files[i];
                    if (btn) btn.innerHTML = '<i class="fas fa-spinner"></i> 处理中 ' + (i + 1) + '/' + files.length + '…';
                    try {
                        var data;
                        if (typeof global.__cxCompressImage === 'function') {
                            data = await global.__cxCompressImage(f);
                        } else {
                            data = await new Promise(function (res, rej) {
                                var r = new FileReader();
                                r.onload = function (ev) { res(ev.target.result); };
                                r.onerror = function () { rej(new Error('读取失败')); };
                                r.readAsDataURL(f);
                            });
                        }
                        if (data && gallery.length < MAX_ITEMS) {
                            gallery.push({ id: uid(), data: data, name: f.name || '', at: Date.now() });
                            added++;
                        }
                    } catch (err) {
                        failed++;
                    }
                }
                if (added) await save();
                if (btn) { btn.disabled = false; btn.innerHTML = oldBtn; }
                renderGrid();
                try {
                    if (typeof showNotification === 'function') {
                        if (added) showNotification('已添加 ' + added + ' 张图片' + (failed ? '，' + failed + ' 张失败' : '') + '（已自动压缩）', 'success', 3000);
                        else showNotification('图片添加失败' + (failed ? '（' + failed + ' 张）' : ''), 'error', 3500);
                    }
                } catch (e) {}
            })();
        });
    }

    async function open() {
        injectStyle();
        if (!modal) buildModal();
        await load();
        renderGrid();
        if (typeof showModal === 'function') showModal(modal);
        else modal.style.display = 'flex';
    }
    function close() {
        if (typeof hideModal === 'function') hideModal(modal);
        else if (modal) modal.style.display = 'none';
    }

    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-gallery-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-gallery-function';
            item.innerHTML = '<i class="fas fa-images"></i><span>梦角图库</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-gallery-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-gallery-settings';
            card.innerHTML = '<i class="fas fa-images"></i><span>梦角图库</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
    }

    // 导出/导入钩子（供 core.js 选择性导出使用）
    global.__cxGalleryExport = function () { return gallery.map(function (x) { return { id: x.id, data: x.data, name: x.name, at: x.at }; }); };
    global.__cxGalleryImport = async function (arr) {
        if (!Array.isArray(arr)) return;
        gver++; // 使进行中的初始化 load() 结果失效，避免覆盖导入数据
        gallery = arr.filter(function (x) { return x && x.data; }).slice(0, MAX_ITEMS).map(function (x) {
            return { id: x.id || uid(), data: x.data, name: x.name || '', at: x.at || Date.now() };
        });
        loaded = true;
        await save();
        renderGrid();
    };
    global.__cxGalleryPick = pickOne;
    global.__cxGalleryFlush = async function () {
        if (global._blockSaveForRestore) return;
        if (!loaded) { await load(); return; } // 未加载完只读取，不写回
        await save();
    };
    global.__cxGallery = { open: open, load: load, pick: pickOne };

    function boot() {
        load();
        addMenuEntry();
        setInterval(addMenuEntry, 2000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})(window);
