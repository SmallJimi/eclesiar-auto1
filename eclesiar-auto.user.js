// ==UserScript==
// @name         Eclesiar全自动助手
// @namespace    https://kk.local/userscript/eclesiar-auto
// @version      0.6.62
// @updateURL    https://raw.githubusercontent.com/SmallJimi/eclesiar-auto1/main/eclesiar-auto.user.js
// @downloadURL  https://raw.githubusercontent.com/SmallJimi/eclesiar-auto1/main/eclesiar-auto.user.js
// @supportURL   https://raw.githubusercontent.com/SmallJimi/eclesiar-auto1/main/eclesiar-auto.user.js
// @description  Eclesiar 全自动助手：练级模式（自动训练 / 全网比价补货 / 自动飞 / 换汇 / 战役 / 每日任务 / 兑换码 / 冒险补给）+ 赚金币模式（快递任务成单 / 机票比价 / 导购预留）。面板三层（主界面 · 练级模式 · 赚金币模式），设置与日志各一页，可拖动、可折叠、带市场历史库与在线更新。默认只读巡检，写操作需在设置里显式打开。
// @author       KK
// @match        https://app.eclesiar.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      api.eclesiar.com
// @connect      *
// ==/UserScript==
// #161 界面精简：面板只剩「开始/停止 + 状态 + 导出日志」，巡检改为自动（加载后 / 每轮开始 / 20 分钟）
/* #152 去掉等级上限：一直练下去，等级不再是停止原因 */

/*
  ────────────────────────────────────────────────────────────────
  这是什么
    一份「骨架 + 只读巡检」的用户脚本。它先把长期要用的基础设施
    （开关、存储隔离、日志、退避、取数、出口自检、单实例锁）铺好，
    业务上只做 P0：进页面读一遍账号状态并显示，绝不发写请求。

  P0 边界（硬约束，代码里由白名单强制）
    只允许调用 READ_SPEC 里列出的 8 个读接口，其他任何路径都会抛错。
    所以这个版本在代码层面不可能改游戏数据。

  面板
    页面右上角。标题栏右侧是总开关，点标题可折叠。
  ────────────────────────────────────────────────────────────────
*/

(function () {
  'use strict';

  // ── 在线更新：点过「更新」之后，下一个挂载优先跑下载下来的新源码 ────────────────
  //   为什么放在「单实例守卫」之前：新源码自己也带守卫，如果先让旧版 booted=1，
  //   新版的 IIFE 会立刻 return（实测就是这样白跑一趟），且单实例锁也被旧版占着。
  var VERSION = '0.6.62';
  var PATCH_KEY = 'ecl:v1:patch';
  function readPatch() {
    try {
      var raw = localStorage.getItem(PATCH_KEY);
      var o = raw ? JSON.parse(raw) : null;
      return (o && o.v && o.src && typeof o.src === 'string' && o.src.length > 20000) ? o : null;
    } catch (e) { return null; }
  }
  // 2026-12-08：补丁键是「更新落点」，但旧补丁会把新版顶掉（实测：TM 里装了 0.6.21，
  //   patch 还留着 0.6.20-h29 ⇒ 页面实际跑旧源码，「设置又被固定死」的修复被整吃掉）。
  //   判据：只认基线版本不低于当前 VERSION 的补丁（同基线的 h1/h2 这类照常允许）。
  function patchBaseVer(v) { return String(v == null ? '' : v).split(/[-+ ]/)[0]; }
  function patchNotOlderThan(ver) {
    var base = patchBaseVer(ver);
    if (!base) return false;
    if (base === String(VERSION)) return true;
    try { return cmpVer(base, String(VERSION)) >= 0; } catch (e) { return false; }
  }
  try {
    var W1 = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
    var __pt = readPatch();
    if (__pt && String(__pt.v) !== String(VERSION) && patchNotOlderThan(__pt.v) && W1.__ECL_PATCH_RAN__ !== String(__pt.v)) {
      W1.__ECL_PATCH_RAN__ = String(__pt.v);      // 同一个补丁只顶替一次，防死循环
      (0, eval)(__pt.src);                        // 新版自己会抢锁、自己 setBooted
      return;
    }
  } catch (e0) { try { W1.__ECL_PATCH_ERR__ = ((e0 && (e0.stack || e0.message)) || String(e0)).slice(0, 400); console.warn('[ecl] 顶替新版失败', e0); } catch (e9) {} }
  // 同一页面只跑一份
  var W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  if (W.__ECL_AUTO_BOOTED__) return;

  var API = 'https://api.eclesiar.com';
  var NS = 'ecl:v1';


  // ───────────────────────────── 常量表 ─────────────────────────────

  // P0 白名单：路径 → 允许的方法。列表外一律拒绝（含所有写接口）。
  var READ_SPEC = {
    '/account/getuser': 'POST',
    '/account/inventory': 'GET',
    '/account/stats': 'GET',
    '/account/transactions': 'GET',
    '/account/getquestsprogress': 'POST',
    '/training/overview': 'GET',
    '/market/get': 'POST',
    '/market/get/sell': 'POST',
    '/market/manage/entities': 'GET',
    '/market/item/history': 'POST',
    '/countries': 'GET',
    '/market/jobs/offers': 'GET',
    '/courier/status': 'GET',
    '/courier/mission': 'GET',
    '/account/mine/builds': 'GET',
    '/account/mine/skills/mining': 'GET',
    '/account/mine/skills/building': 'GET',
    '/account/mine/skills/military': 'GET',
    // 2026-12-08：战役读侧补两条白名单。warSummary/warList 一直调这两个真实接口，
    // 但 READ_SPEC 里没有它们 ⇒ 一律被 apiRead 拒绝（E_WAR_SUMMARY / E_WAR_LIST），
    // 面板与调试面永远读不到战场数据（这才是「战役没真机跑通」的第一层原因）。
    '/war/declarations': 'GET',
    '/war/summary': 'GET'
  };

  // 写接口样本：只用于「拒绝并解释」时给出更清楚的提示，不参与放行判断。
  // P1 写接口白名单：只有 modules.p1 打开时才放行，且每条都过 assertP1Write。
  var WRITE_SPEC_P1 = {
    '/account/train': 'POST',
    '/account/items/use': 'POST',
    '/account/recoverhealth': 'POST',
    '/quests/claim-reward': 'POST',   // #126 一键流程要顺手领战役奖励；仍然只允许 POST，且要过 modules.p1 与全部闸门
    '/account/stats/allocate': 'POST',  // #138 属性点全投耐力：仍只允许 POST，过 modules.p1 与全部闸门；amount 只来自回读
    '/account/promo/use': 'POST',       // 2026-12-06 兑换码：form code（真机 200 已验），仍过 modules.p1 与全部闸门
    '/account/antibot': 'POST',         // 人工过完 hCaptcha 后由页面自己调；这里放行只为「我已过验证」能复跑
    '/war/new': 'POST',                 // 战役开战：form region_id（站点源码已验）
    '/war/fight': 'POST',               // 战役出手：form round_id/side/weapon_id（站点源码已验）
    '/tutorial/step': 'POST',           // 新手教程推进：JSON {step}（站点源码已验）
    '/courier/accept': 'POST',          // 快递接单：form mission_id（站点源码 gu()/hu() 已验）
    '/courier/deliver': 'POST',         // 快递送达：form mission_id
    '/courier/decline': 'POST',         // 快递拒单：form mission_id
    '/courier/abandon': 'POST'          // 快递放弃：form mission_id
  };
  // P3 写接口白名单（#57 接线）：三条都已由已交付规格给出端点与语义。
  // 默认不写：还要过 `cfg.p3.liveWrites === true` 与 `p3WriteGate()` 的日上限/暂停/停止闸门。
  var WRITE_SPEC_P3 = {
    '/quests/claim-reward': 'POST',   // quests/quest-graph.md:58 · form quest_id · 200 already completed（幂等）
    '/jobs/work': 'POST',             // jobs/jobs-spec.md · 工资 + 职业经验 · 冷却 next_work_time
    '/jobs/accept': 'POST'            // jobs/jobs-spec.md · 投简历找工作（配合只读 /market/jobs/offers）
  };
  var WRITE_HINTS = [
    '/account/train', '/account/items/use', '/account/recoverhealth',
    '/market/buy', '/market/create', '/market/cancel',
    '/jobs/accept', '/jobs/work', '/account/stats/allocate',
    '/setup/country', '/tutorial/step', '/recruitment/role', '/account/promo/use'
  ];

  // 货币 id → 名称兜底（接口 /account/transactions 与 getuser 的 currency 里能拿到真名）
  var CURRENCY_FALLBACK = { 1: 'Gold', 17: 'PLN' };

  // 攻略步骤：用于面板「已进行到第几步」
  var STEPS = [
    { id: 'token', name: '登录态', hint: '捕获到 Bearer' },
    { id: 'country', name: '选国家', hint: 'getuser.nationality 非空' },
    { id: 'tutorial', name: '过教程', hint: 'level ≥ 2 或 onboarding_completed' },
    { id: 'role', name: '选职业', hint: 'getuser.beginner_role 非空' },
    { id: 'promo', name: '礼包码/增益', hint: '无接口字段，需人工确认' },
    { id: 'work', name: '接工作', hint: '无接口字段，需人工确认' },
    { id: 'allocate', name: '属性加点', hint: 'attributes.unspent_points == 0' },
    { id: 'train', name: '训练到目标等级', hint: 'level ≥ 目标等级' },

  ];

  // ── 构建期开关（实测版 / 发布版的分界线）────────────────────────────
  //   TEST_BUILD = true  ：面板上所有用户可点的开关默认打开，只管测试用
  //   TEST_BUILD = false ：所有开关默认关闭，**发布版必须是这一档**
  //   发布检查：TEST_BUILD 仍为 true 时不许发布（precheck 会拦）
  var TEST_BUILD = false;
  var DEFAULTS = {
    master: true,                 // 总开关
    modules: { p0: true, p1: TEST_BUILD, p2: TEST_BUILD, p3: false },
    targetLevel: 0,                  // #152 0 = 不设等级上限（一直练下去）；>0 才是旧的「打到 N 级就停」
    p1: {
      // 2026-12-06 Human：训练优先点页面那个「训练」按钮（每日训练任务靠这个按钮才算数）；
    // 捐赠那种要带参数的退回接口直调。false = 全部走接口。
    uiTrain: true,
    intervalMs: 2500,        // 两次训练的最小间隔（risk/ratelimit.md 建议 2.5s + jitter）
      jitterMs: 700,
      maxRounds: 150,          // 单轮上限（同上：≤150 次/轮）
      cooldownMs: 600000,      // 轮间冷却 10 分钟
      donationItemId: 2,
    ticketQMin: 5, ticketQMax: 3,       // 默认捐 Q1 面包（2 → 4 经验，Human 2026-12-05 决定）；null = 不捐；库存不足自动降级
      shopMode: false,         // 预留：补能优先商店（P2）
      waitWhenBlocked: false,  // true = 等到能量够再继续，false = 本轮停
      // ── #84 真实训练：默认不写，预算与节流是闸门（与 src/p1-pace.json 的 live 块逐键相等）──
      liveWrites: TEST_BUILD,     // 实测版默认真写；发布版 TEST_BUILD=false 即 dry-run
      liveWriteBudget: 1,         // 硬上限：第 N+1 次尝试直接 E_WRITE_BUDGET_REACHED，不发请求
      antibotAuto: true,          // 2026-12-09：撞 406 时先自动过 invisible hCaptcha 再继续（每轮最多 2 次；false = 等人点红条）
      throttleMinSpacingMs: 40,   // 相邻派发最小间距（#78：客户端调度器 minSpacingMs=40，脚本自备一份）
      throttleMaxInFlight: 3,     // 在途上限（客户端调度器是 6，脚本取更小的 3）
      maxConsecutiveFailures: 2,   // 连续失败自限（不照抄应用调度器的 4 次重试/600→8000）
      // ── #41 面包开关（默认值逐条按 Human 裁决；来源 breadspec/controls.json = Human 原话的落地）──
      //   eatWhenNoEnergy        true  = 体力低于当次读数的上限就吃面包（Human ①「体力没了吃」）
      //   energyCapSource        'READING' = 体力上限只对当次读数的 max_energy 判，禁写常量（Human ②）
      //   eatGapRule             'GAP_GE_MIN_GAIN' = 缺口 ≥ 该档回体力才吃；'ALWAYS_WHEN_BELOW_CAP' = 不到上限就吃
      //   breadQMin/breadQMax    5..3 = 区间方向即吃法优先级（Human 13:04 原话）：
      //                                 5→3 先吃 Q5、再 Q4、最后 Q3；3→5 先吃 Q3；5→5 只吃 Q5。
      //                                 闭区间两端都含；Q1 仍属训练捐献、不进补能链。
      //                                 默认 5/3 = Human 11:57「只吃 Q3–Q5」+ 13:04「Q5-Q3 优先 Q5」（HUMAN_STATED）
      //                                 13:04 起取消独立顺序开关：顺序由区间方向派生——两个来源指向同一件事必然出现「谁赢」
      //   breadBuyWhenEmpty      false = Human ④「面包没了」默认不自动买（买东西要花钱，按钮留给人）
      //   buyQ                   5     = 要买就买 Q5
      //   buyCount               'to-target' = 买到够当天缺口；数字 = 固定个数
      //   buySource              'LOCAL' = 本地市场买；'TRAVEL' = 飞去买（插件只能看价，没有插件购买分支）
      //   buyQ1AfterTrain        false = 训练捐完 Q1 后补买 Q1（触发条件只许写成 breadQ1Count < breadDonateMinBread）
      //   breadDonateMinBread    5     = 捐献门槛（与现盘 AUTO.DONATE_REQUIRED_DEFAULT 同值，改由本开关供给）
      //   buyQ1Target            5     = 补买 Q1 的目标持有量
      //   allowQ1AsEnergy        false = Human 在 2026-12-04 口述「Q1 面包只做训练捐赠，不当补能」；
      //                                  本文件 AUTO 段那句注释同一条（两个独立证据源，不是抄的）
      //   maxBuyFeedbackFailures 2     = 连续买失败上限，到上限停手
      //   goldSpendCap           null  = 留空＝**有多少用多少**（2026-12-07 按实现对齐，不是「没授权」）。
      //                                 实现口径见 autoSupplyBuy L5861–5865 / breadBuyPlan / SET_SPEC 三处（一致）；
      //                                 填 0＝这一轮一分金币都不用；填数字＝这一轮的上限。
      //                                 （旧稿「留空＝没授权」与实现互斥，已按实现合并，勿再改回）
      //   allowUseExistingNationalCurrency true = 开＝先用账号里已有的当地货币、只换差额（省黄金的一侧）；
      //                                 关＝一律全额兑换（多花黄金的一侧）。Human 13:16 第 1 条「有些用户可不想把黄金全用了」
      //                                 ⇒ 默认落在「更省黄金」的一侧；国家货币**没有任何额度项**（Human 13:16 第 2 条）
      bread: {
        eatWhenNoEnergy: true,
        energyCapSource: 'READING',
        eatGapRule: 'GAP_GE_MIN_GAIN',   // 保留键位（老配置兼容）；2026-12-05 起界面不再暴露，判定改用 eatBelowEnergy
        eatBelowEnergy: 10,              // Human 2026-12-05：默认练到体力 <10（做不了下一次训练）才吃面包
        buyQList: '',                    // 买面包的 Q 档位列表（如 '5,4,3'）；空 = 回落到 buyQ 单档
        ticketQMin: 5,                   // 机票 Q 档位：Q1 消耗 40% / Q2 30% / Q3 20% / Q4 10% / Q5 0%（Human 2026-12-06）
        autoBuyTicket: TEST_BUILD,       // 实测版默认自动买机票；发布版默认关
        breadQMin: 5,
        breadQMax: 3,
        breadBuyWhenEmpty: TEST_BUILD,   // 实测版默认自动买面包；发布版默认关（花钱的开关）
        buyQ: 5,
        buyCount: 'to-target',
        buySource: 'LOCAL',
        buyQ1AfterTrain: TEST_BUILD,     // 实测版默认捐完补买 Q1；发布版默认关
        autoRestock: true              ,         // Human 2026-12-06：自动补货 —— 练级中途没面包/没医疗包就自动按性价比补，不让训练停等
        useMedic: true,                          // Human 2026-12-07：默认用医疗包；设置里取消勾选则一个都不用
        useAdren: true,                          // Human 2026-12-07：肾上腺素（item 49）重置每日食物次数；不勾就一个不用
        autoResume: true,                        // Human 2026-12-06：自动续跑 —— 补给见底后按服务端恢复时刻自己再来一轮
      // 2026-12-08 Human 第 3 条：练级模式里的「每天自动工作一次」，由用户自己勾（默认关，新用户尤其不动）
      autoWork: false,                         // 没工作 → 自动找「能进 + 工资最高」的岗入职；已有工作 → 不动它，每天上班一次
      waitForSupply: true,                     // Human 2026-12-08：食物次数用光时保持运行、静默等到恢复时刻（不写「已停止」日志）
      // 2026-12-08 真机实测（新号 65303，教程 8 步 + 11 步两段）：教程的推进几乎全是「点卡片按钮/按 Esc/点亮起的那颗按钮」，
      //   只有属性点那步要真投点（且条件是待分配归零，不是卡片上写的「1 点」）。
      //   默认关：新手教程动的是账号里的真实状态，只在用户点面板「自动做完」或自己勾上这条时才跑。
      tutAuto: false,                          // 勾上＝安装后第一次检测到教程就自己走完（不勾就只能手点「推进」）
        breadDonateMinBread: 5,
        buyQ1Target: 5,
        allowQ1AsEnergy: false,
        maxBuyFeedbackFailures: 2,
        goldSpendCap: null,
        allowUseExistingNationalCurrency: true,
        // 战役用武器（2026-12-08 真机实测：赤手 403 伤害 / Q5 地面 2213 / Q5 空中 2520，每拳耗 1 件）
        // 默认全关：用户自己要打战役才勾；勾了以后按 warWeaponPref 自动挑仓库里系数最高的一件
        warUseWeapon: false,
        warWeaponPref: 'best',        // best = 只看系数；weapon = 只用地面武器；air = 只用空中武器；数字 = 指定 item_id
        warWeaponMinQ: 1,
        // 2026-12-08 任务驱动（默认关）：打开后「任务要什么才做什么」——
        //   任务要配送 → 即使快递开关没开也跑快递；跑够次数自动停。战役同理（warQuestPlan）。
        questDriven: false
      }
    },
    autoRefreshSec: 1200,         // #161 默认 20 分钟自动巡检：不点任何按钮也会周期性取数（0 = 关闭）
    marketTopN: 6,
    txCount: 8,
    httpTimeoutMs: 15000,
    backoffBaseMs: 1500,
    backoffMaxMs: 120000,
    lockMs: 1800000,              // 撞 406 后自锁 30 分钟，需人工释放
    ipCheckUrl: 'https://api.ipify.org?format=json', // 出口 IP 自检接口（留空=跳过自检，不建议）
    ipBlockedList: '',            // 家宽/裸奔出口黑名单（逗号分隔）：命中即停写，防止同 IP 多号被查
    ipCheckTimeoutMs: 8000,
    ipConflictGuard: true,        // 多号同出口拦截，默认开
    persistToken: false,
    authGateMs: 900000, /* #134：同一枚失效 token 的静默窗口（毫秒），只在内存 */          // 默认不把 Bearer 落盘
    panelCollapsed: false,
    p2: {
      profileName: 'local',
      type: 'ANY',
      quality: 0,
      countryId: null,          // null = 用 getuser 的 market_country
      myCountryId: null,        // null = 用 getuser 的 countryId / nationality
      baseCurrencyId: 1,        // 统一口径：Gold
      fx: {},                   // { "17": 1 单位 PLN 折多少 Gold }；缺该币种 → 降级不推
      minSupply: 1,
      topN: 6,
      resaleMode: 'undercut',   // undercut=第二档报价 | best=最高价 | none=不给参照
      vatPct: null,             // 手动覆盖，null = 从 /countries 的 laws.vat 取
      importPct: null           // 手动覆盖，null = 从 entities / offer 取
    },
    domSelectors: { level: '', exp: '', energy: '', food: '', cash: '' },
    // P2 下单执行器：live 默认 false（dry-run），只有人工显式打开才会发真实写请求
    p2x: { live: TEST_BUILD, maxWritesPerRound: 5, scope: 'self' },
    // #172 采购执行器接入层：默认关闭。三项缺一样都不许去构造下单请求。
    //   enabled       : 必须显式写 true（'true' 字符串、1 都不算）；
    //   budgetLimitPln: 预算硬上限，必须显式填正数 —— 不许拿钱包余额自动当上限（余额会被别的动作改）；
    //   planMaxAgeMs  : 计划 asOf 的新鲜度上限，超了即 E_EXEC_PLAN_STALE（默认 10 分钟）。
    exec: { enabled: false, budgetLimitPln: null, planMaxAgeMs: 600000 },
    // P3 值班循环：modules.p3 默认关（无人值守是最后才开的东西）
    // liveWrites=false：三行写路径默认 dry-run，只打印「本会发什么」，一个请求都不发（#57）
    p3: { stepDelayMs: 2500, maxRounds: 5, cooldownMs: 600000, sleepCapMs: 600000, beatMs: 30000, liveWrites: TEST_BUILD, jobsDailyCap: 1 },

    // 2026-12-08 Human：导购（倒卖）。入口对外仍是「待开发」，实际靠赚金币模式里那颗「导购」
    //   按钮连点 5 次进专属子页（进入动作不写任何日志，别人看不出入口）。
    //   它的三条线各自独立：① 监控市场并自动买卖货 ② 倒货专用「仓库没票自动买机票」+ 机票品质
    //   ③ 倒货路上吃面包（品质由用户填）。日志也单独一套（keyFor('glog')），不跟练级/赚金币混。
    //   「倒货路上的吃面包/买机票」只管导购飞行用，跟设置里练级那套面包/机票是两回事。
    guide: {
      master: false,          // 总开关：开了就把练级/赚金币模式关掉
      monitor: false,         // 监控市场（只算不写）
      trade: false,           // 自动买卖货（写路径；还要求 tradeVerified=true 才真下单）
      tradeVerified: false,   // 国内挂卖这条链路是否已真机验证过（没验证过一律不下单；2026-12-08 用户口径：不做跨国套利）
      autoBuyTicket: false,   // 仓库没票 → 自动买（导购专用）
      ticketQMin: 5,          // 导购买票：优先档
      ticketQMax: 3,          // 导购买票：最低可接受档
      eatBread: false,        // 倒货路上吃面包
      breadQMin: 5,           // 导购吃面包：优先档（可填 1-5，Q1 只捐训练不食用）
      breadQMax: 3,           // 导购吃面包：最低可接受档
      budget: 50,             // 可用金币预算（G）：这一轮最多花多少
      minMarginPct: 8,        // 最低利润率（扣完税之后）
      minSupply: 3,           // 流动性门槛：买卖两边挂单量至少这么多
      buyBelowPct: 25,        // 买入门槛：现价至少比 30 天均价低这么多 % 才买
      minDays: 3,             // 历史至少要攒够几天才敢判"便宜"
      scanEverySec: 180,      // 多久扫一次所在国盘口（玩家市场是实时的；0=只手动扫）
      stash: [],              // 仓库待定：买了但不划算卖的货 [{item,q,cid,n,buyPrice,buyGold,at}]
      sum: null,              // 累计账：{buyN,buyGold,sellN,sellGold,profitGold}
      last: null,             // 最近一次计算结果（展示用，不落盘也行）
      logMax: 200             // 导购日志保留条数
    }
  };

  // ───────────────────────────── 存储层 ─────────────────────────────
  // 键名一律带账号 ID：ecl:v1:<accId|pending>:<name>
  // 跨账号共享的只有两项（出口 IP 台账、单实例锁），单独放 shared 命名空间。

  var GM_AVAILABLE = (typeof GM_getValue === 'function' && typeof GM_setValue === 'function');

  function rawGet(key) {
    try {
      if (GM_AVAILABLE) {
        var v = GM_getValue(key, undefined);
        if (v === undefined || v === null) {
          // GM 空值时回落到 localStorage，方便从旧脚本迁移
          var ls = localStorage.getItem(key);
          return ls == null ? undefined : safeJSON(ls);
        }
        return typeof v === 'string' ? safeJSON(v) : v;
      }
      var s = localStorage.getItem(key);
      return s == null ? undefined : safeJSON(s);
    } catch (e) { return undefined; }
  }

  function rawSet(key, val) {
    try {
      if (GM_AVAILABLE) { GM_setValue(key, val); return true; }
    } catch (e) { /* 落到 localStorage */ }
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e2) { return false; }
  }

  function rawDel(key) {
    try { if (GM_AVAILABLE && typeof GM_deleteValue === 'function') GM_deleteValue(key); } catch (e) {}
    try { localStorage.removeItem(key); } catch (e2) {}
  }

  function safeJSON(s) {
    if (s == null) return undefined;
    if (typeof s !== 'string') return s;
    try { return JSON.parse(s); } catch (e) { return s; }
  }

  var state = {
    accId: null,          // getuser 返回的 id，字符串化后做键前缀
    username: '',
    token: '',
    snapshot: null,
    logs: [],
    steps: {},            // 人工确认过的步骤状态
    lastProbeAt: 0,
    lastProbeGapAt: 0,    // #161 去抖用：上一次「真正发请求」的巡检时刻
    probeSkipped: 0,      // #161 去抖跳过的次数（只用于日志/排障，不上报）
    ip: '', ipAt: 0, ipError: '',
    ipConflict: null,     // {ip, others:[accId...]}
    ipConfirmed: null,    // {ip, at}
    paused: false, pauseReason: '',
    running: false,
    domMode: false,
    net: { calls: 0, streak: 0, nextAt: 0, locked: false, lockUntil: 0, lockReason: '', lastCode: 0, lastAt: 0, blocked: 0 }
  };

  function accKey() { return state.accId ? String(state.accId) : 'pending'; }
  function keyFor(name) { return NS + ':' + accKey() + ':' + name; }
  function sharedKey(name) { return NS + ':shared:' + name; }

  // 账号一旦可知，把 pending 名下的配置/状态/日志搬过去（只搬一次）
  function migratePending() {
    if (!state.accId) return;
    ['cfg', 'state', 'log'].forEach(function (name) {
      var from = NS + ':pending:' + name;
      var to = keyFor(name);
      var v = rawGet(from);
      if (v !== undefined) {
        if (rawGet(to) === undefined) rawSet(to, v);
        else if (name === 'cfg') {
          // 2026-12-08 真机踩到：「设置又被固定死了」的真正原因 ——
          //   页面刚开、accId 还没从心跳里读到时，面板写 cfg 落在 pending；
          //   accId 一到，这里原来只会「to 已存在 → 直接丢掉 pending」，
          //   于是刚才改的值被静默丢弃，重绘/刷新后看着就像被写死。
          //   修法：只把「用户真的动过的键」并过去（对照 DEFAULTS 求差），绝不吞掉整份 pending。
          if (rawGet(NS + ':pending:cfgUserEdit') !== undefined) {
            try {
              var tgt = rawGet(to);
              tgt = (tgt && typeof tgt === 'object') ? tgt : {};
              cfgMergeUserEdits(DEFAULTS, v, tgt);
              rawSet(to, tgt);
            } catch (e) { }
          }
        }
        else if (name === 'state' && v && typeof v === 'object' && v.exit) {
          // 账号键已有 state：只合并退出标记，避免 pending 上的 unclean 丢失
          var tgt2 = rawGet(to);
          tgt2 = (tgt2 && typeof tgt2 === 'object') ? tgt2 : {};
          tgt2.exit = v.exit; tgt2.exitAt = v.exitAt;
          rawSet(to, tgt2);
        }
        rawDel(from);
      }
    });
    try { rawDel(NS + ':pending:cfgUserEdit'); } catch (e) { }
    // 2026-12-08：账号已知后才有资格判「首次运行」（见 firstRunProfileApply 的注释）
    try { if (typeof firstRunProfileApply === 'function') firstRunProfileApply(); } catch (e) { }
  }

  // ───────────────────────────── 配置 ─────────────────────────────

  // 2026-12-08 用户口径：**新注入脚本的用户默认全关**（设置里所有勾选项默认不勾），
  // 只有他自己在设置里勾上，才按他的习惯跑。判定标准只有一条：本账号有没有存过 cfg。
  // 存过（含我们自己的 64919/65009/65026）→ 完全按他存的那份走，本表一行都不生效。
  // 不生效的项（刻意保留）：ipConflictGuard（多号同出口保护，是护栏不是动作）、
  //   allowUseExistingNationalCurrency（省黄金的一侧，关掉反而多花钱）、p1.uiTrain（只是方法不是开关）。
  var FIRST_RUN_OFF = {
    master: false,
    modules: { p0: true, p1: false, p2: false, p3: false },
    autoRefreshSec: 0,
    // 2026-12-08 用户口径（m02137）：新用户默认不勾，老用户保持习惯。
    //   questAuto / dailyAuto 原来用 `=== false 才算关`（undefined 当开），等于新用户一进来就勾着，
    //   和「新注入默认不勾」冲突 ⇒ 首次档案里显式写 false，面板那两个勾自然显示未勾。
    //   老用户存过 cfg 就完全不读这张表，他们原来的 undefined/true 一律照旧（= 继续当开）。
    ui: { questAuto: false, dailyAuto: false },
    p1: {
      liveWrites: false,
      bread: {
        eatWhenNoEnergy: false,
        autoBuyTicket: false,
        breadBuyWhenEmpty: false,
        buyQ1AfterTrain: false,
        autoRestock: false,
        useMedic: false,
        useAdren: false,
        autoResume: false,
        autoWork: false
      },
      tutAuto: false
    },
    p2x: { live: false },
    p3: { liveWrites: false },
    // 2026-12-08 Human：导购是新功能，新用户同样默认全关（连总开关都不开，等于看不到也进不去用）
    guide: { master: false, monitor: false, trade: false, autoBuyTicket: false, eatBread: false }
  };
  var cfgFirstRun = false;
  var cfgFirstRunCandidate = false;
  var cfgAccApplied = false;  // 2026-12-08：账号存档是否已经套回内存（见 cfgApplyFromStore）
  var loadDiag = {};          // 2026-12-08：loadCfg 现场快照，只为验证「新用户默认全关」

  var cfg = loadCfg();

  function loadCfg() {
    var saved = rawGet(keyFor('cfg'));
    var c = deepAssign(clone(DEFAULTS), saved || {});
    if (!c.modules || typeof c.modules !== 'object') c.modules = clone(DEFAULTS.modules);
    if (!c.domSelectors || typeof c.domSelectors !== 'object') c.domSelectors = clone(DEFAULTS.domSelectors);
    // 判定「刚装上」：账号作用域的四类键（cfg/state/log/ledger）一个都没有。
    // 不能拿 NS 前缀一刀切——ph、shared:ipmap、patch、promo、mh:pct 都是本脚本在别的时机写的，
    // 会把「刚装上」误判成老用户（2026-12-08 真机踩到 anyEcl 恒为 true）。
    if (!saved) {
      var anyEcl = false;
      try {
        for (var li = 0; li < localStorage.length; li++) {
          var lk = localStorage.key(li) || '';
          if (/^ecl:v1:(?:[0-9]+|pending):(?:cfg|state|log|ledger)$/.test(lk)) { anyEcl = true; break; }
        }
      } catch (e) { anyEcl = true; }   // 读不到就按老用户处理，绝不误关
      loadDiag = { saved: !!saved, anyEcl: anyEcl, accKeyAtLoad: accKey(), lsCount: localStorage.length };
      if (!anyEcl) {
        cfgFirstRun = true;
        cfgFirstRunCandidate = true;
        c = deepAssign(c, clone(FIRST_RUN_OFF));
        try { rawSet(keyFor('cfg'), c); } catch (e) { }
      }
    }
    return c;
  }
  // 账号已知后调用：本键仍然没 cfg 且没有任何账号痕迹 → 套全关并落盘
  function firstRunProfileApply() {
    if (!state.accId) return false;
    if (rawGet(keyFor('cfg')) !== undefined) return false;
    // 兜底：这个账号只要留下过任何脚本痕迹（state/log），就不是「刚注入」，按老用户走
    if (rawGet(keyFor('state')) !== undefined || rawGet(keyFor('log')) !== undefined) return false;
    cfg = deepAssign(cfg, clone(FIRST_RUN_OFF));
    cfgFirstRun = true;
    cfgFirstRunCandidate = false;
    try { saveCfg(); } catch (e) { }
    try {
      log('warn', '启动', '首次使用：总开关与所有自动化开关默认关闭（要跑请先在面板勾总开关，再到设置里逐项勾选）');
    } catch (e) { }
    return true;
  }
  function saveCfg() {
    rawSet(keyFor('cfg'), cfg);
    // 2026-12-08：账号还没确认时写的 cfg 落在 pending 名下，必须留个「这是用户手动改的」记号，
    //   否则 accId 一到，migratePending 会把它当脏数据丢掉（真机现象：设置看着改成功了，刷新又复原）。
    if (!state.accId) { try { rawSet(NS + ':pending:cfgUserEdit', Date.now()); } catch (e) { } }
  }
  // 只把「用户真的动过的键」从 edited 并进 target：以 base(DEFAULTS) 为基准求差。
  //   这样即使 pending 里还混着首次运行的全关档案，也不会把老账号的开关一把关掉。
  function cfgMergeUserEdits(base, edited, target) {
    if (!edited || typeof edited !== 'object') return target;
    Object.keys(edited).forEach(function (k) {
      var ev = edited[k], bv = base ? base[k] : undefined;
      var same = false;
      try { same = JSON.stringify(ev) === JSON.stringify(bv); } catch (e) { same = false; }
      if (ev && typeof ev === 'object' && !Array.isArray(ev)) {
        var tv = (target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) ? target[k] : {};
        target[k] = cfgMergeUserEdits(bv && typeof bv === 'object' ? bv : {}, ev, tv);
      } else if (!same) {
        target[k] = ev;
      }
    });
    return target;
  }
  // 2026-12-08 真机实测到的根因（用户反复说的「设置又被固定死」）：
  //   loadCfg() 只在 document-start 跑一次，那时 accId 还是 null，accKey() 返回 'pending'，
  //   读的是 ecl:v1:pending:cfg（迁移完就没了）⇒ 内存里一直是 DEFAULTS；
  //   账号确定之后**没有任何代码**把 ecl:v1:<accId>:cfg 套回来，
  //   于是「面板改了、磁盘也存了，一刷新又回默认」。
  //   修法：账号一确定就把账号存档套回内存（在 migratePending 合并完 pending 编辑之后调用）。
  function cfgApplyFromStore() {
    if (!state.accId) return false;
    if (cfgAccApplied) return false;
    var saved = rawGet(keyFor('cfg'));
    if (!saved || typeof saved !== 'object') return false;
    cfgAccApplied = true;
    var merged = deepAssign(clone(DEFAULTS), saved);
    if (!merged.modules || typeof merged.modules !== 'object') merged.modules = clone(DEFAULTS.modules);
    if (!merged.domSelectors || typeof merged.domSelectors !== 'object') merged.domSelectors = clone(DEFAULTS.domSelectors);
    deepAssign(cfg, merged);       // 原地套回：保持 cfg 对象引用不变（调试面/闭包都指着它）
    loadDiag.appliedAccCfg = true;
    try { renderSafe(); } catch (e) { }
    return true;
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function deepAssign(dst, src) {
    if (!src || typeof src !== 'object') return dst;
    Object.keys(src).forEach(function (k) {
      var v = src[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) dst[k] = deepAssign(dst[k] && typeof dst[k] === 'object' ? dst[k] : {}, v);
      else dst[k] = v;
    });
    return dst;
  }

  // ───────────────────────────── 日志 ─────────────────────────────
  // 统一格式：[时间] [模块] [级别] 文案；面板可一键复制

  var LOG_MAX = 400;

  function log(level, mod, msg) {
    var now = new Date();
    var t = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
    var line = { t: t, lv: level, mod: mod, msg: String(msg) };
    state.logs.push(line);
    if (state.logs.length > LOG_MAX) state.logs.shift();
    try {
      var tag = '[Eclesiar] [' + mod + '] [' + level + '] ' + msg;
      if (level === 'err') console.error(tag); else if (level === 'warn') console.warn(tag); else console.log(tag);
    } catch (e) {}
    rawSet(keyFor('log'), state.logs.slice(-120));
    renderLogSafe();
    try { scheduleRender(); } catch (e) {} // 每行日志都让面板动一下（节流 400ms）
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function logText() {
    return state.logs.map(function (l) {
      return '[' + l.t + '] [' + l.mod + '] [' + l.lv + '] ' + l.msg;
    }).join('\n');
  }

  // ───────────────────────── 单实例锁 ─────────────────────────
  // 同一 profile 只允许一个实例：第二个 tab 直接退出并提示。

  var LOCK_TTL = 45000;
  var myLockId = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function readLock() {
    var v = rawGet(sharedKey('lock'));
    return (v && typeof v === 'object') ? v : null;
  }
  function acquireLock() {
    var cur = readLock();
    var alive = cur && cur.id && cur.id !== myLockId && (Date.now() - (cur.ts || 0) < LOCK_TTL);
    if (alive) return { ok: false, holder: cur };
    rawSet(sharedKey('lock'), { id: myLockId, ts: Date.now(), ver: VERSION, href: location.href });
    return { ok: true };
  }
  function heartbeatLock() {
    var cur = readLock();
    // 只有自己持有才续期，避免覆盖别人
    if (!cur || cur.id === myLockId) rawSet(sharedKey('lock'), { id: myLockId, ts: Date.now(), ver: VERSION, href: location.href });
  }
  function releaseLock() {
    var cur = readLock();
    if (cur && cur.id === myLockId) rawDel(sharedKey('lock'));
  }

  var lockResult = acquireLock();
  if (!lockResult.ok) {
    // 第二个实例：不启动任何逻辑，只在页面顶部留一条提示
    showSecondInstanceNotice(lockResult.holder);
    return;
  }
  W.__ECL_AUTO_BOOTED__ = myLockId;
  setInterval(heartbeatLock, 12000);
  // 退出标记：启动先写 unclean，正常关闭/显式停止才翻 clean —— 断电或崩溃就自然停在 unclean
  state.prevExit = readExitMark();
  writeExitMark('unclean');
  try {
    addEventListener('pagehide', function () { p3BeatStop(); writeExitMark('clean'); releaseLock(); });
    addEventListener('beforeunload', function () { p3BeatStop(); writeExitMark('clean'); releaseLock(); });
  } catch (e) {}

  function showSecondInstanceNotice(holder) {
    try {
      if (!document.documentElement) return;
      var d = document.createElement('div');
      d.textContent = 'Eclesiar全自动练级：检测到另一个标签页实例正在运行（' +
        ((holder && holder.href) ? shortHref(holder.href) : '未知页面') + '），本实例已退出，避免两个实例重复请求。';
      d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483600;background:#8b1a1a;color:#fff;' +
        'font:12px/1.6 system-ui,sans-serif;padding:6px 12px;text-align:center';
      (document.body || document.documentElement).appendChild(d);
      setTimeout(function () { try { d.remove(); } catch (e) {} }, 10000);
    } catch (e) {}
  }
  function shortHref(h) { try { return String(h).replace(/^https?:\/\/[^/]+/, '').slice(0, 40) || '/'; } catch (e) { return '/'; } }

  // ───────────────────────── 出口 IP 台账 ─────────────────────────
  // 目的：把「哪条出口 IP 跑过哪个账号」记下来，同 IP 跑第二个号时拦住。
  // 脚本本身不换 IP —— 出口由使用者自己解决（代理/独立网络）。

  function readIpMap() {
    var v = rawGet(sharedKey('ipmap'));
    return (v && typeof v === 'object') ? v : {};
  }
  function saveIpMap(m) { rawSet(sharedKey('ipmap'), m); }

  function noteIp(accId, ip) {
    if (!accId || !ip) return;
    var m = readIpMap();
    m[String(accId)] = { ip: ip, at: Date.now(), user: state.username || '' };
    saveIpMap(m);
  }

  function findIpConflict(accId, ip) {
    if (!accId || !ip) return null;
    var m = readIpMap();
    var others = [];
    Object.keys(m).forEach(function (k) {
      if (k === String(accId)) return;
      var rec = m[k] || {};
      // 7 天内的记录才算「近期共用出口」
      if (rec.ip === ip && (Date.now() - (rec.at || 0) < 7 * 864e5)) others.push({ acc: k, user: rec.user || '', at: rec.at || 0 });
    });
    return others.length ? { ip: ip, others: others } : null;
  }

  // 出口黑名单解析（#163）：逗号/空格分隔，命中即视为「VPN 没开、在用家宽 IP」
  function blockedIps() {
    return String(cfg.ipBlockedList || '').split(/[,\s]+/).filter(Boolean);
  }
  async function checkEgressIp() {
    var url = (cfg.ipCheckUrl || '').trim();
    if (!url) {
      state.ip = ''; state.ipError = '未配置自检接口（跳过）';
      log('info', '出口', '未配置 ipCheckUrl，跳过出口自检');
      return null;
    }
    var t0 = Date.now();
    try {
      var ac = new AbortController();
      var timer = setTimeout(function () { ac.abort(); }, cfg.ipCheckTimeoutMs || 8000);
      var r = await rawFetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store', signal: ac.signal });
      clearTimeout(timer);
      var txt = await r.text();
      var ip = extractIp(txt);
      if (!ip) throw new Error('响应里没有 IP：' + txt.slice(0, 80));
      state.ip = ip; state.ipAt = Date.now(); state.ipError = '';
      log('ok', '出口', '当前出口 IP ' + ip + '（' + (Date.now() - t0) + 'ms）');
      // 出口闸门（#163）：命中家宽黑名单 → 视为 VPN 未开，立刻停写
      var banned = blockedIps();
      if (banned.length && banned.indexOf(ip) >= 0) {
        state.ipBlocked = true;
        state.paused = true;
        state.pauseReason = '出口 IP 命中黑名单（VPN 未开，走的是家宽 IP）';
        log('err', '出口', '出口 IP ' + ip + ' 命中黑名单（家宽/VPN 未开）：已停写，请开 VPN 后重试');
      } else if (state.ipBlocked) {
        state.ipBlocked = false;
        log('ok', '出口', '出口 IP 已离开黑名单：' + ip + '，恢复写权限');
      }
      if (state.accId) {
        noteIp(state.accId, ip);
        var c = cfg.ipConflictGuard ? findIpConflict(state.accId, ip) : null;
        state.ipConflict = c;
        if (c) {
          var conf = state.ipConfirmed;
          var already = conf && conf.ip === ip;
          if (!already) {
            state.paused = true;
            state.pauseReason = '同出口 IP 已被其它账号使用';
            log('err', '出口', '出口 IP ' + ip + ' 与账号 ' + c.others.map(function (o) { return o.acc + (o.user ? '(' + o.user + ')' : ''); }).join('、') + ' 相同，已暂停巡检，需人工确认');
          }
        } else {
          state.paused = false; state.pauseReason = '';
        }
      }
      renderSafe();
      return ip;
    } catch (e) {
      state.ipError = '获取失败：' + (e && e.message ? e.message : e);
      log('warn', '出口', state.ipError);
      renderSafe();
      return null;
    }
  }

  function extractIp(txt) {
    if (!txt) return '';
    var s = String(txt).trim();
    // JSON 形式：{"ip":"1.2.3.4"} / {"origin":"1.2.3.4"}
    try {
      var j = JSON.parse(s);
      if (j && typeof j === 'object') {
        var cand = j.ip || j.origin || j.query || (j.data && j.data.ip);
        if (cand && looksLikeIp(String(cand).split(',')[0].trim())) return String(cand).split(',')[0].trim();
      }
    } catch (e) {}
    var m = s.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (m && looksLikeIp(m[1])) return m[1];
    var v6 = s.match(/\b([0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3,7})\b/i);
    return v6 ? v6[1] : '';
  }
  function looksLikeIp(s) {
    var p = String(s).split('.');
    if (p.length !== 4) return false;
    return p.every(function (x) { return /^\d{1,3}$/.test(x) && +x <= 255; });
  }

  function rawFetch(url, init) {
    var f = W.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!f) throw new Error('当前环境没有 fetch');
    return f.call(W, url, init);
  }

  // ───────────────────────── 登录态捕获 ─────────────────────────
  // 三条来源：页面 fetch/XHR 的 Authorization、localStorage 里的 JWT、getuser 返回的新 bearer

  function absorbAuth(v) {
    if (!v || typeof v !== 'string') return;
    var m = v.match(/^Bearer\s+(.+)$/i);
    if (!m) return;
    var nv = 'Bearer ' + m[1].trim();
    if (nv !== state.token) {
      var first = !state.token;
      state.token = nv;
      /* #126 一键全流程：凭证只在内存，不落盘 */
      if (first) {
        log('ok', '登录', '已捕获 Bearer（已打码，仅内存，不落盘）');
        scheduleProbe('捕获到登录态');
      }
    }
  }

  function absorbHeaders(h) {
    if (!h) return;
    try {
      if (typeof h.get === 'function') { absorbAuth(h.get('authorization')); return; }
      if (Array.isArray(h)) {
        for (var i = 0; i < h.length; i++) if (h[i] && /^authorization$/i.test(h[i][0])) absorbAuth(h[i][1]);
        return;
      }
      for (var k in h) if (/^authorization$/i.test(k)) absorbAuth(h[k]);
    } catch (e) {}
  }

  function harvestFetch(input, init) {
    try {
      if (init && init.headers) absorbHeaders(init.headers);
      if (input && typeof input === 'object') {
        if (input.headers) absorbHeaders(input.headers);
      }
    } catch (e) {}
  }

  function installHooks() {
    try {
      var of = W.fetch;
      if (of && !of.__eclHooked) {
        var nf = function (input, init) { harvestFetch(input, init); return of.apply(this, arguments); };
        nf.__eclHooked = true;
        W.fetch = nf;
      }
    } catch (e) { log('warn', '登录', 'fetch 钩子安装失败：' + e.message); }

    try {
      var XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
      if (XP && !XP.__eclHooked) {
        var oSet = XP.setRequestHeader;
        XP.setRequestHeader = function (k, v) {
          try { if (/^authorization$/i.test(k)) absorbAuth(v); } catch (e) {}
          return oSet.apply(this, arguments);
        };
        XP.__eclHooked = true;
      }
    } catch (e) { log('warn', '登录', 'XHR 钩子安装失败：' + e.message); }
  }

  function scanStorageForToken() {
    if (state.token) return;
    try {
      var saved = rawGet(keyFor('token'));
      /* #126 一键全流程：不再从 GM 存储读回凭证，凭证只在内存 */
    } catch (e) {}
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(NS + ':') === 0) continue;
        var v = localStorage.getItem(k);
        if (!v) continue;
        if (/^Bearer\s+/i.test(v)) { absorbAuth(v); return; }
        if (/token|auth|bearer|jwt/i.test(k) && v.split('.').length === 3 && v.length > 20) { absorbAuth('Bearer ' + v.trim()); return; }
        // 站点把登录态塞在 JSON 里（如 localStorage.eclesiar_auth = {"bearer":"Bearer eyJ..."}，v0.3.1 实机确认）
        if (/auth|token|bearer|jwt|session/i.test(k) && v.charAt(0) === '{') {
          var j = safeJSON(v);
          var b = j && (j.bearer || j.token || j.access_token || j.accessToken || (j.auth && j.auth.bearer) || (j.data && j.data.bearer));
          if (typeof b === 'string' && b.length > 20) { absorbAuth(/^Bearer\s+/i.test(b) ? b : 'Bearer ' + b.trim()); return; }
        }
      }
    } catch (e) {}

    // 2026-12-06 真机：站点把 eclesiar_auth 放在 sessionStorage（localStorage 里没有）→ 只扫 localStorage 会「等待登录态」
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        for (var si = 0; si < sessionStorage.length; si++) {
          var sk = sessionStorage.key(si);
          if (!sk || sk.indexOf(NS + ':') === 0) continue;
          var sv = sessionStorage.getItem(sk);
          if (!sv) continue;
          if (/^Bearer\s+/i.test(sv)) { absorbAuth(sv); return; }
          if (/auth|token|bearer|jwt|session/i.test(sk) && sv.charAt(0) === '{') {
            var sj = safeJSON(sv);
            var sb = sj && (sj.bearer || sj.token || sj.access_token || sj.accessToken || (sj.auth && sj.auth.bearer) || (sj.data && sj.data.bearer));
            if (typeof sb === 'string' && sb.length > 20) { absorbAuth(/^Bearer\s+/i.test(sb) ? sb : 'Bearer ' + sb.trim()); return; }
          }
        }
      }
    } catch (e) {}
  }

  // ───────────────────────── 网络：白名单 + 退避 ─────────────────────────

  function assertReadOnly(path, method) {
    var base = String(path).split('?')[0];
    var spec = READ_SPEC[base];
    if (!spec) {
      var hint = WRITE_HINTS.indexOf(base) >= 0 ? '（这是写接口，当前版本明确禁止）' : '（不在只读白名单内）';
      throw new Error('拒绝请求 ' + base + hint);
    }
    if (method && method !== spec) throw new Error('方法不符：' + base + ' 只允许 ' + spec + '，收到 ' + method);
    return spec;
  }

  function backoffPlan(kind, streak, retryAfterSec, nowT) {
    var now = nowT || Date.now();
    var st = streak || 0;
    if (kind === 406) {
      return { lock: true, lockUntil: now + (cfg.lockMs || 1800000), waitMs: cfg.lockMs || 1800000, streak: st + 1 };
    }
    var baseMs = cfg.backoffBaseMs || 1500;
    var capMs = cfg.backoffMaxMs || 120000;
    var exp = Math.min(capMs, baseMs * Math.pow(2, Math.min(st, 8)));
    var ra = retryAfterSec > 0 ? retryAfterSec * 1000 : 0;
    return { lock: false, waitMs: Math.min(capMs, Math.max(exp, ra)), streak: st + 1 };
  }

  // 406 锁的到期时间：锁定期内重复 406 不延长（避免把锁越弄越久）；过期的旧锁才重新计时
  function nextLockUntil(prevUntil, nowT, lockMs) {
    var now = nowT || Date.now();
    var ms = lockMs || 1800000;
    if (prevUntil && now < prevUntil) return prevUntil;
    return now + ms;
  }

  /* #134 凭证失效闸门：只在内存，不落盘、不进日志、不进导出包 */
  var authGate = { fp: '', until: 0 };
  function authFp(t) {
    var s = String(t || ''), h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }
  function authGateClosed(t, nowT) {
    var now = nowT || Date.now();
    return !!(authGate.fp && authGate.until && now < authGate.until && authGate.fp === authFp(t));
  }
  function authGateSet(t, nowT) {
    authGate.fp = authFp(t);
    authGate.until = (nowT || Date.now()) + (cfg.authGateMs || 900000);
  }

  async function apiRead(path, opt) {
    opt = opt || {};
    var base = String(path).split('?')[0];
    var method = assertReadOnly(base, opt.method);

    if (!cfg.master) throw new Error('总开关已关闭，不发请求');
    if (state.paused) throw new Error('已暂停：' + (state.pauseReason || '待人工确认'));

    var net = state.net;
    var now = Date.now();
    if (net.locked && now < net.lockUntil) {
      net.blocked++;
      throw new Error('风控锁生效中（' + net.lockReason + '），剩余 ' + Math.ceil((net.lockUntil - now) / 1000) + 's，不继续打');
    }
    if (net.locked && now >= net.lockUntil) { net.locked = false; net.lockReason = ''; log('info', '网络', '风控锁到期，恢复请求'); }
    if (net.nextAt && now < net.nextAt) {
      net.blocked++;
      throw new Error('退避中，剩余 ' + Math.ceil((net.nextAt - now) / 1000) + 's 再重试');
    }

    if (!state.token) scanStorageForToken();
    if (!state.token) throw new Error('未捕获到登录态：确认已登录，并在页面里点一下任意功能');
    if (authGateClosed(state.token)) {
      /* #134：撞闸门不是静默失败——给一行明确提示，并把 401 码挂出去 */
      net.blocked++;
      var gateLeft = Math.max(0, Math.round((authGate.until - Date.now()) / 1000));
      log('err', '登录', '凭证已失效，等重新登录（' + gateLeft + 's 内不再用同一 token 发请求）');
      var eGate = new Error('凭证已失效，等重新登录');
      eGate.statusCode = 401; eGate.apiCode = 401;
      throw eGate;
    }


    var headers = { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' };
    var body;
    if (method === 'GET') {
      if (opt.params) {
        var qs = Object.keys(opt.params).filter(function (k) { return opt.params[k] !== undefined && opt.params[k] !== null; })
          .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(opt.params[k]); }).join('&');
        if (qs) path += (path.indexOf('?') >= 0 ? '&' : '?') + qs;
      }
    } else {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      var f = opt.form || { _: String(Date.now()) };
      body = Object.keys(f).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(f[k]); }).join('&');
    }

    var ac = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, cfg.httpTimeoutMs || 15000);
    net.calls++;
    var t0 = Date.now();
    var resp, text;
    try {
      resp = await rawFetch(API + path, { method: method, headers: headers, body: body, credentials: 'omit', signal: ac.signal, cache: 'no-store' });
      text = await resp.text();
    } catch (e) {
      clearTimeout(timer);
      var p0 = backoffPlan('net', net.streak, 0);
      net.streak = p0.streak; net.nextAt = Date.now() + p0.waitMs;
      net.lastCode = 0; net.lastAt = Date.now();
      log('warn', '网络', path + ' 连接失败（' + (e && e.name === 'AbortError' ? '超时' : (e.message || e)) + '），' + Math.round(p0.waitMs / 1000) + 's 后重试');
      throw new Error('网络失败：' + (e && e.message ? e.message : e));
    }
    clearTimeout(timer);

    var status = resp.status;
    var json = null;
    try { json = JSON.parse(text); } catch (e) { json = { code: status, description: text.slice(0, 200) }; }
    var code = (json && json.code != null) ? json.code : status;
    net.lastCode = code; net.lastAt = Date.now();
    var ms = Date.now() - t0;

    if (code === 200) {
      net.streak = 0; net.nextAt = 0;
      net.lastOkAt = Date.now();   // 2026-12-09：判「网有没有断」只看这个——30s 内还有接口成功过，就不是断网
      if (json && json.data && typeof json.data === 'object' && json.data.bearer) {
        absorbAuth(/^Bearer\s/i.test(json.data.bearer) ? json.data.bearer : 'Bearer ' + json.data.bearer);
      }
      return json;
    }

    if (code === 406) {
      var p406 = backoffPlan(406, net.streak, 0);
      net.streak = p406.streak; net.locked = true; net.lockUntil = p406.lockUntil; net.lockReason = '406 反机器人校验';
      log('err', '网络', path + ' 返回 406，触发风控自锁 ' + Math.round((cfg.lockMs || 1800000) / 60000) + ' 分钟，需人工释放');
      var e406r = new Error('406 反机器人校验：已自锁，去页面手动操作解除后再释放锁');
      e406r.statusCode = status; e406r.apiCode = code;
      throw e406r;
    }
    if (code === 429) {
      var ra = parseRetryAfter(resp);
      var p429 = backoffPlan(429, net.streak, ra);
      net.streak = p429.streak; net.nextAt = Date.now() + p429.waitMs;
      log('warn', '网络', path + ' 返回 429，退避 ' + Math.round(p429.waitMs / 1000) + 's' + (ra ? '（Retry-After ' + ra + 's）' : ''));
      var e429 = new Error('429 限流，退避中');
      e429.statusCode = status; e429.apiCode = code;
      throw e429;
    }
    if (code === 401 || code === 403) {
      var lostTok = state.token; /* #134：只用来算内存指纹，不进日志、不落盘 */
      state.token = '';
      rawDel(keyFor('token')); /* #126 一键全流程：清掉历史残留，凭证只在内存 */
      authGateSet(lostTok); /* #134：同一枚失效 token 在窗口内不再发请求 */
      log('err', '网络', path + ' 返回 ' + code + '，凭证已失效，等重新登录（窗口内不再用同一 token 重发）');
      // 读路径也要挂码：心跳走的是这里，不挂码 autoErrorCode 只能退化成 E_NET_ERROR。
      var eAuthr = new Error('登录态失效（' + code + '）');
      eAuthr.statusCode = status; eAuthr.apiCode = code;
      throw eAuthr;
    }
    if (code >= 500) {
      var p5 = backoffPlan('5xx', net.streak, parseRetryAfter(resp));
      net.streak = p5.streak; net.nextAt = Date.now() + p5.waitMs;
      log('warn', '网络', path + ' 返回 ' + code + '，退避 ' + Math.round(p5.waitMs / 1000) + 's');
      // 2026-12-09：不带 code 的话 autoErrorCode 只看到 sc=0，5xx 会被说成「网络断了」——挂上真码。
      var e5 = new Error('服务端错误 ' + code);
      e5.statusCode = status; e5.apiCode = code;
      throw e5;
    }

    // 其它 4xx：不重试，直接把服务端的 description 抛回去
    return json;
  }

  function parseRetryAfter(resp) {
    try {
      var h = resp && resp.headers && resp.headers.get ? resp.headers.get('retry-after') : null;
      if (!h) return 0;
      var n = parseInt(h, 10);
      return isNaN(n) ? 0 : n;
    } catch (e) { return 0; }
  }

  // ───────────────────────── 取数（P0 只读） ─────────────────────────

  async function apiGetUser() {
    var d = await apiRead('/account/getuser', { method: 'POST', form: {} });
    var data = (d && d.data) || {};
    if (data.id) {
      var id = String(data.id);
      if (id !== state.accId) {
        state.accId = id;
        migratePending();
        try { cfgApplyFromStore(); } catch (e) { }   // 2026-12-08：账号存档套回内存（否则刷新即回默认）
        writeExitMark(state.exit || 'unclean');
        log('info', '账号', '识别账号 #' + id + (data.username ? '（' + data.username + '）' : ''));
      }
    }
    if (data.username) state.username = data.username;
    // 2026-12-10：所属国（国籍）单独记一份 —— 政治禁令是「所属国 × 目标国」的配对关系，
    //   买货的「本国」看的是人当前在哪，两者不能混用（真机上飞过之后就不一样了）。
    if (data.nationality && data.nationality.id) state.natId = Number(data.nationality.id);
    if (data.beginner_role) state.beginnerRole = String(data.beginner_role);
    return data;
  }

  async function apiInventory() {
    var d = await apiRead('/account/inventory', { method: 'GET' });
    return (d && d.data) || {};
  }
  async function apiStats() {
    var d = await apiRead('/account/stats', { method: 'GET' });
    return (d && d.data) || {};
  }
  async function apiTx(count) {
    var d = await apiRead('/account/transactions', { method: 'GET', params: { page: 1, per_page: count || cfg.txCount || 8 } });
    return (d && d.data) || {};
  }
  async function apiMarket() {
    var d = await apiRead('/market/get', { method: 'POST', form: {} });
    return (d && d.data) || {};
  }
  async function apiQuests() {
    var d = await apiRead('/account/getquestsprogress', { method: 'POST', form: {} });
    return Array.isArray(d && d.data) ? d.data : [];
  }

  // ───────────────────────── 数据整形 ─────────────────────────

  function num(v, d) { var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : (d === undefined ? null : d); }

  // 市场挂单聚合：/market/get 的过滤口径是「三生效 / 七忽略」——type、quality、countryid 服务端真的过滤；
  // limit/offset/page/per_page/sort/order/seller/price_* 一律忽略（永远返回当前过滤面的全量）。
  // countryid 过滤的是「卖场国」，不是货源地 origin_country_id，跨国判定只能看 offer.import_tax。
  // 本地聚合仍然必要：过滤面内仍是全量，且聚合结果不能拿「我传了 limit」去比（那是空测）。
  function aggMarket(offers) {
    var map = {};
    (offers || []).forEach(function (o) {
      if (!o) return;
      var k = String(o.item_id) + ':' + String(o.quality);
      var it = map[k] || (map[k] = {
        key: k, item_id: o.item_id, name: o.name || ('item ' + o.item_id), quality: o.quality,
        count: 0, min: Infinity, max: 0, supply: 0, currency: (o.currency && o.currency.name) || ''
      });
      it.count++;
      var v = num(o.value, 0);
      if (v < it.min) it.min = v;
      if (v > it.max) it.max = v;
      it.supply += num(o.supply, 0) || 0;
      if (!it.currency && o.currency && o.currency.name) it.currency = o.currency.name;
    });
    var out = Object.keys(map).map(function (k) {
      var x = map[k];
      if (x.min === Infinity) x.min = null;
      return x;
    });
    out.sort(function (a, b) { return b.count - a.count; });
    return out;
  }

  function cheapestOffer(offers) {
    var best = null;
    (offers || []).forEach(function (o) {
      var v = num(o.value, null);
      if (v == null) return;
      if (!best || v < best.value) best = { name: o.name, quality: o.quality, value: v, currency: (o.currency && o.currency.name) || '' };
    });
    return best;
  }

  // 步骤推断：只用接口能证明的字段；证不了的标 unknown，不猜
  function inferSteps(u, ctx) {
    u = u || {};
    var lv = num(u.level, null);
    var out = [];
    STEPS.forEach(function (s) {
      var st = 'unknown', why = s.hint;
      if (s.id === 'token') {
        st = state.token ? 'done' : 'todo';
        why = state.token ? '已捕获 Bearer' : '未捕获 Bearer';
      } else if (s.id === 'country') {
        st = u.nationality ? 'done' : 'todo';
        why = u.nationality ? ('nationality = ' + (u.nationality.name || u.nationality.id)) : 'nationality 为空';
      } else if (s.id === 'tutorial') {
        if (lv != null && lv >= 2) st = 'done';
        else if (u.onboarding_completed) st = 'done';
        else st = 'todo';
        why = 'level=' + lv + '，onboarding_completed=' + u.onboarding_completed;
      } else if (s.id === 'role') {
        st = u.beginner_role ? 'done' : 'todo';
        why = 'beginner_role=' + (u.beginner_role || '空');
      } else if (s.id === 'allocate') {
        var up = num((u.attributes || {}).unspent_points, 0) || 0;
        st = up > 0 ? 'todo' : 'done';
        why = 'unspent_points=' + up;
      } else if (s.id === 'train') {
        var target = cfg.targetLevel || 0;   // #152 0 不再被兜成 20，下面的 target > 0 守卫生效即不设上限
        st = (lv != null && lv >= target) ? 'done' : 'todo';
        why = 'level=' + lv + ' / 目标 ' + target;
      } else {
        // promo / work / claim：接口没有可靠字段
        st = (state.steps && state.steps[s.id]) || 'unknown';
        why = s.hint + '（待验证）';
      }
      out.push({ id: s.id, name: s.name, status: st, why: why });
    });
    if (ctx && ctx.domMode) out.forEach(function (s) { if (s.id === 'token') s.why += '；DOM 兜底模式'; });
    return out;
  }

  function stepProgress(steps) {
    var done = 0, cur = null;
    steps.forEach(function (s) {
      if (s.status === 'done') done++;
      else if (!cur) cur = s;
    });
    return { done: done, total: steps.length, current: cur };
  }

  // ───────────────────────── DOM 通道（兜底） ─────────────────────────
  // 接口取不到时读页面文本。选择器可配置；未配置则用正则兜底。
  // 注意：这不是真值来源，面板会把来源标成「DOM（兜底）」。

  function domParseText(text) {
    var t = String(text || '');
    var out = { level: null, exp: null, nextExp: null, energy: null, maxEnergy: null, food: null, maxFood: null, cash: null };

    var lv = t.match(/(?:^|\b)(?:Lv\.?|Level)\s*[:：]?\s*(\d{1,2})\b/i);
    if (lv) out.level = parseInt(lv[1], 10);

    var exp = t.match(/(\d{1,6})\s*\/\s*(\d{1,6})\s*(?:EXP|XP|经验)/i);
    if (exp) { out.exp = parseInt(exp[1], 10); out.nextExp = parseInt(exp[2], 10); }

    var en = t.match(/(?:Energy|能量|体力)[^\d\n]{0,12}(\d{1,6})\s*\/\s*(\d{1,6})/i);
    if (en) { out.energy = parseInt(en[1], 10); out.maxEnergy = parseInt(en[2], 10); }

    var fd = t.match(/(?:Food|食物)[^\d\n]{0,12}(\d{1,4})\s*\/\s*(\d{1,4})/i);
    if (fd) { out.food = parseInt(fd[1], 10); out.maxFood = parseInt(fd[2], 10); }

    var cash = t.match(/(?:Cash|现金|金币)[^\d\n]{0,6}([\d.,]+)/i);
    if (cash) out.cash = parseFloat(cash[1].replace(/,/g, ''));

    return out;
  }

  function readDom() {
    var res = { ok: false, data: {}, detail: [] };
    try {
      var body = document.body;
      if (!body) return res;
      var d = {};
      var sel = cfg.domSelectors || {};
      Object.keys(sel).forEach(function (k) {
        var s = (sel[k] || '').trim();
        if (!s) return;
        try {
          var el = document.querySelector(s);
          if (!el) return;
          var txt = (el.textContent || '').trim();
          var m = txt.match(/-?\d[\d.,]*/);
          if (m) { d[k] = parseFloat(m[0].replace(/,/g, '')); res.detail.push(k + ' ← ' + s); }
        } catch (e) { /* 选择器非法就跳过 */ }
      });
      var parsed = domParseText(body.innerText || body.textContent || '');
      Object.keys(parsed).forEach(function (k) {
        if (d[k] == null && parsed[k] != null) { d[k] = parsed[k]; res.detail.push(k + ' ← 页面文本正则'); }
      });
      res.data = d;
      res.ok = Object.keys(d).length > 0;
    } catch (e) { /* 静默 */ }
    return res;
  }

  // ───────────────────────── 巡检主流程 ─────────────────────────

  function pauseIfNeeded() {
    if (!cfg.master) return '总开关关闭';
    if (state.paused) return state.pauseReason || '已暂停';
    if (!cfg.modules.p0) return 'P0 巡检模块关闭';
    return '';
  }

  async function probe(reason) {
    if (state.running) return null;
    // #161 去抖：心跳（AUTO.HEARTBEAT_MS=20min）与定时巡检（cfg.autoRefreshSec=20min）是两条独立链路，
    // 同相启动会在同一秒打两次 /account/getuser。这里按「距上次真正取数」的最小间隔挡掉第二次，
    // 被挡掉时只记一行日志（不静默）。'首次加载' 与 '发现登录态' 属启动阶段，不受去抖影响。
    var silent = (reason === '首次加载' || reason === '发现登录态');
    var gapMs = Date.now() - num(state.lastProbeGapAt, 0);
    if (!silent && state.lastProbeGapAt && gapMs >= 0 && gapMs < AUTO.PROBE_MIN_GAP_MS) {
      state.probeSkipped = num(state.probeSkipped, 0) + 1;
      log('info', '巡检', '跳过：距上次取数 ' + Math.round(gapMs / 1000) + 's（' + Math.round(AUTO.PROBE_MIN_GAP_MS / 1000) + 's 内不重复取数）' + (reason ? '·' + reason : ''));
      return null;
    }
    var why = pauseIfNeeded();
    if (why) { log('warn', '巡检', '跳过：' + why); renderSafe(); return null; }

    state.running = true;
    renderSafe();
    var t0 = Date.now();
    var snap = {
      at: Date.now(), accId: null, username: '', level: null, exp: null, nextExp: null,
      gold: null, wallet: [], energy: null, maxEnergy: null, food: null, maxFood: null,
      unspent: null, steps: [], progress: null, market: null, tx: [], quests: 0,
      sources: {}, domMode: false, errors: []
    };

    // 1) 账号主体
    try {
      var u = await apiGetUser();
      snap.accId = u.id || null;
      snap.username = u.username || '';
      snap.level = num(u.level, null);
      snap.exp = num(u.exp, null);
      snap.nextExp = num(u.next_level_exp, null);
      var bars = u.energy_bars || {};
      snap.energy = num(bars.energy, null);
      snap.maxEnergy = num(bars.max_energy, null);
      snap.food = num(bars.food_limit, null);
      snap.maxFood = num(bars.max_food_limit, null);
      snap.unspent = num((u.attributes || {}).unspent_points, null);
      // 2026-12-09 2 号实测：快照里从来没有国家字段，于是所有 `state.snapshot.countryId || 18` 都静默退回波兰(18)，
      //   /jobs/accept 因此被判「与招聘的公司不在同一国家」。这里把 getuser 的 region/nationality/market_country 落进快照。
      snap.nationality = (u.nationality && u.nationality.id != null) ? Number(u.nationality.id) : null;
      snap.countryId = (u.region && u.region.country && u.region.country.id != null) ? Number(u.region.country.id) : (snap.nationality || null);
      snap.country = (u.region && u.region.country) ? u.region.country : (u.nationality || null);
      snap.marketCountry = (u.market_country && u.market_country.id != null) ? Number(u.market_country.id) : null;
      if (u.region && u.region.id != null) state.region = u.region;
      snap.sources.country = '接口 /account/getuser → region.country.id / nationality.id / market_country.id';
      snap.wallet = Object.keys(u.wallet || {}).map(function (id) {
        return { id: id, name: (u.region && u.region.country && u.region.country.currency && String(u.region.country.currency.id) === String(id)) ? u.region.country.currency.name : (CURRENCY_FALLBACK[id] || ('#' + id)), value: num(u.wallet[id], 0) };
      });
      snap.sources.level = '接口 /account/getuser → level';
      snap.sources.exp = '接口 /account/getuser → exp / next_level_exp';
      snap.sources.wallet = '接口 /account/getuser → wallet{币种id: 金额}';
      snap.sources.bars = '接口 /account/getuser → energy_bars{food_limit,max_food_limit,energy,max_energy}';
      snap.sources.unspent = '接口 /account/getuser → attributes.unspent_points';
      snap.steps = inferSteps(u, snap);
    } catch (e) {
      snap.errors.push('getuser: ' + e.message);
      log('err', '取数', '账号主体失败：' + e.message);
    }

    // 2) 账号没拿到就走 DOM 兜底
    if (!snap.accId) {
      var dom = readDom();
      if (dom.ok) {
        snap.domMode = true;
        snap.level = dom.data.level != null ? dom.data.level : snap.level;
        snap.exp = dom.data.exp != null ? dom.data.exp : snap.exp;
        snap.nextExp = dom.data.nextExp != null ? dom.data.nextExp : snap.nextExp;
        snap.energy = dom.data.energy != null ? dom.data.energy : snap.energy;
        snap.maxEnergy = dom.data.maxEnergy != null ? dom.data.maxEnergy : snap.maxEnergy;
        snap.food = dom.data.food != null ? dom.data.food : snap.food;
        snap.cash = dom.data.cash != null ? dom.data.cash : snap.cash;
        snap.sources.level = 'DOM 兜底（' + (dom.detail.join('；') || '页面文本') + '）';
        log('warn', '取数', '接口不可用，已切 DOM 兜底：' + dom.detail.join('；'));
      }
    }

    // 3) 出口 IP 自检（不依赖游戏接口）
    if (!state.ip || Date.now() - state.ipAt > 60000) {
      try { await checkEgressIp(); } catch (e) { log('warn', '出口', '自检异常：' + e.message); }
    }

    // 4) 市场在售（全量挂单，本地聚合）——账号主体没拿到就不打，避免无 token 时空转三次
    if (cfg.modules.p0 && !state.paused && snap.accId) {
      try {
        var m = await apiMarket();
        var offers = m.offers || [];
        var groups = aggMarket(offers);
        snap.market = { total: offers.length, groups: groups.slice(0, cfg.marketTopN || 6), cheapest: cheapestOffer(offers), allGroups: groups.length };
        snap.sources.market = '接口 /market/get（POST；type/quality/countryid 生效，limit/page/sort 等被忽略，过滤面内仍是全量）';
      } catch (e) { snap.errors.push('market: ' + e.message); log('warn', '取数', '市场失败：' + e.message); }
    }

    // 5) 最近流水（本账号台账）
    if (cfg.modules.p0 && !state.paused && snap.accId) {
      try {
        var tx = await apiTx(cfg.txCount || 8);
        snap.tx = (tx.items || []).slice(0, cfg.txCount || 8).map(function (x) {
          return {
            id: x.id, desc: x.description || '', value: num(x.value, 0), dir: x.direction || '',
            cur: (x.currency && x.currency.name) || '', at: x.created_at || ''
          };
        });
        snap.sources.tx = '接口 /account/transactions（本账号流水；市场全球成交带 待验证）';
      } catch (e) { snap.errors.push('tx: ' + e.message); log('warn', '取数', '流水失败：' + e.message); }
    }

    // 6) 步骤进度
    snap.steps = snap.steps && snap.steps.length ? snap.steps : inferSteps({}, snap);
    snap.progress = stepProgress(snap.steps);

    state.snapshot = snap;
    state.lastProbeAt = Date.now();
    state.lastProbeGapAt = Date.now();   // #161 去抖基准：只有真正发完一轮才更新
    state.running = false;
    rawSet(keyFor('state'), { accId: state.accId, username: state.username, lastProbeAt: state.lastProbeAt, steps: state.steps, exit: state.exit || null, exitAt: state.exitAt || null });

    var ms = Date.now() - t0;
    if (snap.errors.length) log('warn', '巡检', '完成但有 ' + snap.errors.length + ' 项失败（' + ms + 'ms）' + (reason ? '·' + reason : ''));
    else log('ok', '巡检', '完成（' + ms + 'ms）' + (reason ? '·' + reason : '') + '，Lv' + snap.level + ' 能量 ' + snap.energy + '/' + snap.maxEnergy + ' 挂单 ' + (snap.market ? snap.market.total : '-'));
    renderSafe();
    return snap;
  }

  var probeTimer = null;
  function scheduleProbe(reason, delay) {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = setTimeout(function () { probeTimer = null; probe(reason).catch(function () {}); }, delay == null ? 600 : delay);
  }

  // ───────────────────────── 面板 ─────────────────────────

  var el = {};   // 面板节点缓存

  function mountPanel() {
    if (el.root) return;
    if (!document.body) return;
    var root = document.createElement('div');
    root.id = 'ecl-auto-panel';
    root.innerHTML = panelHtml();
    document.body.appendChild(root);
    el.root = root;
    el.head = root.querySelector('.ecl-head');
    el.body = root.querySelector('.ecl-body');
    el.master = root.querySelector('.ecl-master');
    bindPanel();
    renderSafe();
    try { applyPanelPos(); bindPanelDrag(); } catch (e) { }
    try { if (!(cfg.ui && cfg.ui.mktSweep === false)) mhSweepStart(); } catch (e) { }
    log('info', '面板', '已挂载 v' + VERSION + '（全自动）');
    // 2026-12-06 Human：任务开关打开时开机就自己扫一遍（不再摆「扫任务」按钮）
    setTimeout(function () {
      try { if (!(cfg.ui && cfg.ui.questAuto === false)) questScan(false).catch(function () {}); } catch (e) { }
      // 2026-12-06 Human 第 4 条：每日 8 条也开机就读一次，默认打钩
      try { if (!(cfg.ui && cfg.ui.dailyAuto === false)) dailyScan(true).catch(function () {}); } catch (e) { }
      // 2026-12-06：开机补一次所在国（快照里不存 region，不补的话「国家」行会一直当成新号）
      try { refreshLoc().then(function () { scheduleRender(); }).catch(function () {}); } catch (e) { }
      // 2026-12-06 Human：兑换码要在「账号选好国家进游戏」的第一时间去换，送的道具才趁早生效
      try { refreshLoc().then(function () { promoAutoOnce().catch(function () {}); }).catch(function () {}); } catch (e) { }
      try { if (goldModeOn()) { if (cfg.ui && cfg.ui.autoCourier === true) goldAutoStart('开机续跑'); else goldRunOnce().catch(function () { }); } } catch (e) { }
      // 2026-12-10：不论这次开机有没有把循环拉起来，都挂上看门狗（它只在「该跑却没定时器」时才动手）
      try { goldWatchStart(); } catch (e) { }
    }, 2500);
  }

  // ───────────────── P2 市场套利内核（纯函数 + 只读扫描，不下单） ─────────────────
  // 口径来源：spec/market-scope-spec（#10 对税率冲突的裁决）与 jscache/rules.md（夹取与净额）。
  //   1) VAT 与进口税是**两个独立输入** vatPct / importTaxPct，四档 profile 只是取数口径的组合，
  //      不是互斥开关。本文件不出现任何税率字面量：数值一律从 /countries 的 laws.vat、
  //      /market/manage/entities 的 import_tax_rate / import_tax_relieved、offer.import_tax.rate 取，
  //      取不到就返回 tax_unknown 并降级不推（不猜）。
  //   2) import_tax 键「不存在」≠ import_tax.rate === 0：前者是本国货（没有进口税这一层），
  //      后者是跨国但税率为零。用「键是否存在」判本国单，别用 rate===0。
  //   3) relief 减半由服务端完成：拿到 7.5 就是最终值，这里绝不再乘 0.5。
  //   4) 挂单方实得走「我所在国」的 laws.vat（nr 口径）；市场列表预览走「当前市场国」的 laws.vat（rr 口径）。
  //      本国市场两者相等，跨市场必然不一致 —— 所以 ui9 那档只用来复核游丝观测，不参与选品定价。
  //   5) 买入方实付 = 单价 × 数量，客户端不加税不加费。
  //   6) 本轮不下单：/market/buy、/market/create、/market/cancel 一个都不调（assertReadOnly 也会拒）。

  var P2_PROFILES = ['local', 'cross', 'relief', 'ui'];
  var P2_PROFILE_LABEL = {
    local: '本国货（无进口税层）',
    cross: '跨国（实体 import_tax_rate）',
    relief: '跨国（relief 已由服务端减半）',
    ui: '市场国预览口径（仅复核，不参与定价）'
  };

  state.p2 = state.p2 || null;
  state.p2Offers = state.p2Offers || null;

  if (!cfg.p2 || typeof cfg.p2 !== 'object') cfg.p2 = clone(DEFAULTS.p2);

  function clampPct(x) {
    var n = num(x, null);
    if (n == null) return null;
    return n < 0 ? 0 : (n > 100 ? 100 : n);
  }

  // 两个税率独立进、夹取到 0..100 且合计不超过 100（jscache/rules.md 的 r(e,t)：vat 先夹，进口税夹到 100-vat）
  function taxPair(vatIn, impIn) {
    var vat = clampPct(vatIn), imp = clampPct(impIn);
    if (vat == null || imp == null) return { ok: false, reason: 'tax_unknown', vatPct: null, importTaxPct: null };
    var room = 100 - vat;
    var capped = imp > room;
    return { ok: true, vatPct: vat, importTaxPct: capped ? room : imp, capped: capped };
  }

  function round3(x) { return Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 1000) / 1000; }

  // 净额保留率；合计税率到 100% 时保留率为 0（不是负数）
  function taxKeep(tax) {
    if (!tax || !tax.ok) return null;
    var keep = 1 - (tax.vatPct + tax.importTaxPct) / 100;
    return keep > 0 ? keep : 0;
  }

  // 挂单方实得：gross = 单价 × 数量；扣 VAT 与进口税后四舍五入到 3 位
  function sellerNet(rate, amount, tax) {
    if (!tax || !tax.ok) return null;
    var p = num(rate, null), a = num(amount, null);
    if (p == null || a == null) return null;
    var gross = round3(p * a);
    return round3(gross - gross * tax.vatPct / 100 - gross * tax.importTaxPct / 100);
  }

  // 买入方实付：不加税、不加手续费
  function buyerPays(rate, amount) {
    var p = num(rate, null), a = num(amount, null);
    if (p == null || a == null) return null;
    return round3(p * a);
  }

  // 反解：想让实得等于 targetNet，挂单价该是多少（合计税率 100% 时无解）
  function priceForNet(targetNet, tax) {
    var keep = taxKeep(tax), t = num(targetNet, null);
    if (keep == null || t == null || keep <= 0) return null;
    return round3(t / keep);
  }

  function pickCountry(payload, id) {
    var d = payload && payload.data;
    var arr = Array.isArray(d) ? d
      : (d && (d.countries || d.list || d.items)) || (Array.isArray(payload) ? payload : []);
    var want = id == null ? null : String(id);
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (!c) continue;
      if (want == null || String(c.id) === want) return c;
    }
    return arr.length ? arr[0] : null;
  }

  function pickEntity(payload) {
    var d = payload && payload.data;
    var arr = Array.isArray(d) ? d : (d && (d.entities || d.items)) || [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].import_tax_rate != null) return arr[i];
    }
    return arr.length ? arr[0] : null;
  }

  // 四档口径 → 两个税率输入。取不到就 ok:false，由调用方降级。
  function resolveTax(profile, ctx) {
    ctx = ctx || {};
    var mine = (ctx.myCountry && ctx.myCountry.laws) || null;
    var mkt = (ctx.marketCountry && ctx.marketCountry.laws) || null;
    var ent = ctx.entity || {};
    var off = ctx.offer || null;
    var name = P2_PROFILES.indexOf(profile) >= 0 ? profile : P2_PROFILES[0];
    var vat = null, imp = null, src = [];
    if (name === 'local') {
      vat = mine ? mine.vat : null; imp = 0; src.push('本国 laws.vat + 无进口税层');
    } else if (name === 'cross') {
      vat = mine ? mine.vat : null; imp = ent.import_tax_rate;
      src.push('本国 laws.vat + entities.import_tax_rate');
    } else if (name === 'relief') {
      vat = mine ? mine.vat : null;
      imp = ent.import_tax_relieved != null ? ent.import_tax_relieved : ent.import_tax_rate;
      src.push('本国 laws.vat + entities.import_tax_relieved（服务端已减半，不再乘 0.5）');
    } else {
      vat = mkt ? mkt.vat : null;
      imp = off && off.import_tax && off.import_tax.rate != null ? off.import_tax.rate : 0;
      src.push('市场国 laws.vat + offer.import_tax.rate（仅复核游丝观测，不参与定价）');
    }
    if (cfg.p2.vatPct != null) { vat = cfg.p2.vatPct; src.push('cfg.p2.vatPct 覆盖'); }
    if (cfg.p2.importPct != null) { imp = cfg.p2.importPct; src.push('cfg.p2.importPct 覆盖'); }
    var t = taxPair(vat, imp);
    t.profile = name;
    t.sources = src;
    return t;
  }

  function groupOffers(offers) {
    var map = {}, order = [];
    (offers || []).forEach(function (o) {
      if (!o) return;
      var k = String(o.item_id) + ':' + String(o.quality);
      if (!map[k]) {
        map[k] = { key: k, item_id: o.item_id, quality: o.quality, name: o.name || ('item ' + o.item_id), offers: [] };
        order.push(k);
      }
      map[k].offers.push(o);
    });
    return order.map(function (k) { return map[k]; });
  }

  function sortByValue(list) {
    return (list || []).filter(function (o) { return num(o.value, null) != null; })
      .sort(function (a, b) { return num(a.value, 0) - num(b.value, 0) || num(b.supply, 0) - num(a.supply, 0); });
  }

  // 卖出参照价：undercut = 第二档报价（有上方报价才谈得上跟价）；best = 最高价；none = 不给参照
  function resaleAnchor(asks, mode) {
    if (!asks.length) return null;
    if (mode === 'best') return asks[asks.length - 1];
    if (mode === 'undercut') return asks.length > 1 ? asks[1] : null;
    return null;
  }

  function curIdOf(o) { return o && o.currency ? o.currency.id : null; }
  function curNameOf(o) {
    if (!o || !o.currency) return '';
    return o.currency.name || CURRENCY_FALLBACK[o.currency.id] || String(o.currency.id);
  }

  // 币种换算到统一口径（默认 Gold）；缺该币种汇率就 ok:false —— 降级不推，不猜
  function toBase(v, curId, opt) {
    var base = opt.baseCurrencyId;
    if (curId == null) return { ok: false, reason: 'fx_missing' };
    if (String(curId) === String(base)) return { ok: true, v: v };
    var r = opt.fx ? num(opt.fx[String(curId)], null) : null;
    if (r == null || r <= 0) return { ok: false, reason: 'fx_missing' };
    return { ok: true, v: v * r };
  }

  // 选品：对「过滤面内的全量快照」本地聚合（服务端只认 type/quality/countryid，不认 limit/page/sort）
  function rankMarket(offers, opt) {
    opt = opt || {};
    var o2 = {
      profile: opt.profile || cfg.p2.profileName,
      baseCurrencyId: opt.baseCurrencyId != null ? opt.baseCurrencyId : cfg.p2.baseCurrencyId,
      fx: opt.fx || cfg.p2.fx || {},
      minSupply: opt.minSupply != null ? opt.minSupply : cfg.p2.minSupply,
      topN: opt.topN || cfg.p2.topN,
      resaleMode: opt.resaleMode || cfg.p2.resaleMode,
      ctx: opt.ctx || {}
    };
    var groups = groupOffers(offers);
    var cands = [], rejected = [];
    groups.forEach(function (g) {
      var asks = sortByValue(g.offers);
      if (!asks.length) { rejected.push({ key: g.key, name: g.name, reason: 'no_price', detail: '没有可用单价' }); return; }
      var buy = asks[0];
      var sell = resaleAnchor(asks, o2.resaleMode);
      if (!sell) {
        rejected.push({ key: g.key, name: g.name, reason: 'no_resale_anchor', detail: '同组只有 ' + asks.length + ' 档报价，没有可跟价的上方报价' });
        return;
      }
      var taxBuy = resolveTax(o2.profile, { myCountry: o2.ctx.myCountry, marketCountry: o2.ctx.marketCountry, entity: o2.ctx.entity, offer: buy });
      var taxSell = resolveTax(o2.profile, { myCountry: o2.ctx.myCountry, marketCountry: o2.ctx.marketCountry, entity: o2.ctx.entity, offer: sell });
      if (!taxBuy.ok || !taxSell.ok) {
        rejected.push({ key: g.key, name: g.name, reason: 'tax_unknown', detail: '税率输入缺失：' + ((taxSell.sources || []).join(' / ') || '—') });
        return;
      }
      var pay = buyerPays(buy.value, 1);
      var net = sellerNet(sell.value, 1, taxSell);
      if (pay == null || net == null) { rejected.push({ key: g.key, name: g.name, reason: 'no_price', detail: '单价无法解析' }); return; }
      var b2 = toBase(pay, curIdOf(buy), o2), s2 = toBase(net, curIdOf(sell), o2);
      if (!b2.ok || !s2.ok) {
        rejected.push({ key: g.key, name: g.name, reason: 'fx_missing', detail: (curNameOf(buy) || '?') + ' → ' + (curNameOf(sell) || '?') + ' 缺汇率，已降级不推' });
        return;
      }
      var profit = round3(s2.v - b2.v);
      var supply = Math.min(num(buy.supply, 0) || 0, num(sell.supply, 0) || 0);
      if (profit <= 0) {
        rejected.push({ key: g.key, name: g.name, reason: 'net_negative', detail: '税后净利 ' + profit + '（实付 ' + pay + ' / 卖出净额 ' + net + '）' });
        return;
      }
      if (supply < (o2.minSupply || 0)) {
        rejected.push({ key: g.key, name: g.name, reason: 'liquidity_low', detail: '可成交手数 ' + supply + ' 低于门槛 ' + o2.minSupply });
        return;
      }
      cands.push({
        key: g.key, name: g.name, item_id: g.item_id, quality: g.quality, profile: o2.profile,
        buy: { id: buy.id, value: num(buy.value, 0), supply: num(buy.supply, 0) || 0, currency: curNameOf(buy), seller: (buy.seller && buy.seller.username) || buy.seller || '' },
        resale: { id: sell.id, value: num(sell.value, 0), supply: num(sell.supply, 0) || 0, currency: curNameOf(sell), seller: (sell.seller && sell.seller.username) || sell.seller || '' },
        tax: { vatPct: taxSell.vatPct, importTaxPct: taxSell.importTaxPct, capped: !!taxSell.capped, sources: taxSell.sources },
        net: profit, netPct: pay > 0 ? Math.round(profit / pay * 1000) / 10 : null,
        turnover: supply
      });
    });
    cands.sort(function (a, b) { return b.net - a.net || b.turnover - a.turnover; });
    return {
      at: Date.now(), profile: o2.profile,
      totalOffers: (offers || []).length, groups: groups.length,
      candidates: cands.slice(0, o2.topN), allCandidates: cands.length,
      rejected: rejected,
      fxMissing: rejected.filter(function (r) { return r.reason === 'fx_missing'; }).length,
      reasonCount: rejected.reduce(function (m, r) { m[r.reason] = (m[r.reason] || 0) + 1; return m; }, {})
    };
  }

  // 只读扫描：三个 GET/POST 全走 apiRead + assertReadOnly；一次拿到全量再用。
  async function p2Scan(why) {
    if (!cfg.master) throw new Error('总开关已关闭，不发请求');
    if (!cfg.modules.p2) throw new Error('P2 模块未开启，先在面板勾上 P2');
    var errors = [], notes = [];
    var mv = await apiRead('/market/get', { method: 'POST', form: { type: cfg.p2.type, quality: cfg.p2.quality } });
    var offers = (mv && mv.data && mv.data.offers) || [];
    var ents = null, countries = null;
    try { ents = await apiRead('/market/manage/entities', { method: 'GET' }); }
    catch (e) { errors.push('/market/manage/entities 失败：' + (e && e.message || e)); }
    try { countries = await apiRead('/countries', { method: 'GET' }); }
    catch (e) { errors.push('/countries 失败：' + (e && e.message || e)); }

    var snap = state.snapshot || {};
    var myId = cfg.p2.myCountryId != null ? cfg.p2.myCountryId
      : (snap.countryId != null ? snap.countryId : snap.nationality);
    var mktId = cfg.p2.countryId != null ? cfg.p2.countryId : snap.marketCountry;
    var ctx = { myCountry: pickCountry(countries, myId), marketCountry: pickCountry(countries, mktId), entity: pickEntity(ents) };
    if (!ctx.myCountry) notes.push('未取到本国 laws.vat：税率输入不完整，推荐会带 tax_unknown');

    var res = rankMarket(offers, { ctx: ctx, profile: cfg.p2.profileName });
    res.errors = errors;
    res.notes = notes;
    state.p2 = res;
    state.p2Offers = offers;
    try { mhRecordScan(cfg.p2.countryId != null ? cfg.p2.countryId : (mktId || snap.countryId), offers); } catch (e) { }
    state.p2At = Date.now();   // 快照时间戳：买卖执行前的「自动补扫」按它判陈旧（>5 分钟就重扫）
    log('ok', 'P2', '扫描 ' + res.totalOffers + ' 条 / ' + res.groups + ' 组（' + res.profile + ' 口径）→ 推荐 ' + res.allCandidates + ' 组，不推 ' + res.rejected.length + ' 组');
    if (res.fxMissing) log('warn', 'P2', res.fxMissing + ' 组缺汇率（cfg.p2.fx），已降级不推');
    if (errors.length) log('warn', 'P2', errors.join('；'));
    renderSafe();
    return res;
  }

  // 切换口径：只用上一次快照重算，不发网络请求
  function p2SetProfile(name) {
    if (P2_PROFILES.indexOf(name) < 0) return state.p2;
    cfg.p2.profileName = name;
    saveCfg();
    if (!state.p2Offers) { log('info', 'P2', '口径 → ' + name + '（尚无快照，下次扫描生效）'); renderSafe(); return state.p2; }
    var old = state.p2 || {};
    var res = rankMarket(state.p2Offers, { ctx: (old.ctx || {}), profile: name });
    res.errors = old.errors || [];
    res.notes = old.notes || [];
    state.p2 = res;
    log('info', 'P2', '口径 → ' + name + '：同一份快照重算出推荐 ' + res.allCandidates + ' 组');
    renderSafe();
    return res;
  }

  // == PROCURE_LIB_BEGIN ==
// #153 面板采购建议排版器（纯函数，零网络、零下单）
// 契约：buildPurchaseRows(input) -> { ok, code, rows, facts, reds }
//   input = { plan, scenario, asOf, orderRequests, medicItemId,
//             payablePln, unitPricePln, goldEquivalentUnits, goldConvertible,
//             mixedBudgetUnits, tierTarget, priceSource,
//             quotaLeft, quotaLimit, foodLimitLeft, foodLimitMax }
//   plan    : buy/dry-run.json 的 dry.plans[i]
//   scenario: buy/dry-run.json 的 result.scenarios[i]
//   payablePln / unitPricePln : 可支付币种（PLN）的余额与单价 —— 市场扣的是 localCurrency，不是 Gold
//   goldEquivalentUnits : 若 Gold 可兑 PLN 时的量（上游 #148 的 Gold 折算列），只能并列显示、不并入预算
//   mixedBudgetUnits : 上游把两列相加得到的旧量（1018），用来判 E_BUDGET_CURRENCY_MIXED
// 设计纪律（lead seq2/seq3/seq5）：
//   ① 「只读，不会下单」常驻标题；
//   ② 需要量 / 预算可买量 / 实际下单量 三行并列，不相加、不合成「推荐值」；
//   ③ 两个「重置」分两行，不许合并；
//   ④ 一切价格带 asOf；缺因子显示「无法报价」，不给近似值；
//   ⑤ 预算只按可支付币种算，order_units = min(need, payable_units)，Gold 那列只并列不进预算。

const TITLE = '面包采购建议（只读，不会下单）';

const fmt6 = (v) => Number(v).toFixed(6);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim() !== '';

// 逐档 marginal 的算术判据：逐档 form.amount 之和必须恰好等于被用来凑单的那个量。
// 用均价除出来的量是浮点商，几乎不可能等于逐档整数和。
function sumTiers(orders) {
  if (!Array.isArray(orders) || !orders.length) return null;
  let total = 0;
  for (const o of orders) {
    const amt = o && o.form && Number(o.form.amount);
    if (!isNum(amt)) return null;
    total += amt;
  }
  return total;
}

function buildPurchaseRows(input) {
  const reds = [];
  const facts = {};
  const inp = input || {};
  const plan = inp.plan || null;
  const scenario = inp.scenario || null;
  const rows = [];

  // —— 硬约束 1：面板层零下单 ——
  // 打开「真实下单」开关也只到 E_BUY_EXECUTOR_ABSENT：本卡不内联任何下单请求。
  const orderRequests = Number(inp.orderRequests);
  if (!isNum(orderRequests) || orderRequests !== 0) {
    if (inp.buyEnabled === true) {
      reds.push('E_BUY_EXECUTOR_ABSENT: 下单开关已打开，但本卡没有执行器（order_requests=' + String(inp.orderRequests) + '）；面板只给建议，不发下单请求');
      return { ok: false, code: 'E_BUY_EXECUTOR_ABSENT', rows: [], facts, reds };
    }
    reds.push('E_ORDER_SENT: 面板层出现了下单请求（order_requests=' + String(inp.orderRequests) + '，必须为 0）');
    return { ok: false, code: 'E_ORDER_SENT', rows: [], facts, reds };
  }

  if (!plan) {
    return { ok: false, code: 'E_PLAN_MISSING', rows: [], facts, reds: ['E_PLAN_MISSING: 没有采购计划对象'] };
  }
  const need = plan.units_needed;
  if (!isNum(need) || need < 0) {
    return { ok: false, code: 'E_NEEDED_MISSING', rows: [], facts, reds: ['E_NEEDED_MISSING: units_needed 不是有限数'] };
  }
  const orderUnits = plan.order_units;
  if (!isNum(orderUnits) || orderUnits < 0) {
    return { ok: false, code: 'E_ORDER_UNITS_MISSING', rows: [], facts, reds: ['E_ORDER_UNITS_MISSING: order_units 不是有限数'] };
  }

  // —— 硬约束 5（lead seq5）：预算只按可支付币种算 ——
  const payablePln = inp.payablePln;
  const unitPrice = inp.unitPricePln;
  const payableUnits = (isNum(payablePln) && isNum(unitPrice) && unitPrice > 0)
    ? Math.floor(payablePln / unitPrice)
    : null;
  facts.payablePln = isNum(payablePln) ? payablePln : null;
  facts.unitPricePln = isNum(unitPrice) ? unitPrice : null;
  facts.payableUnits = payableUnits;
  if (payableUnits === null) {
    reds.push('E_PAYABLE_MISSING: 缺可支付币种读数（payablePln=' + String(payablePln) + '，unitPricePln=' + String(unitPrice) + '），不许拿 Gold 折算量顶替');
    facts.reds = reds.slice();
    return { ok: false, code: 'E_PAYABLE_MISSING', rows: [], facts, reds };
  }

  // —— 硬约束 6（lead seq5）：两种货币不许相加 ——
  // 先判这个，再判 min()，否则混合值会先撞 E_ORDER_UNITS_NOT_MIN，两码同源。
  const mixed = Number(inp.mixedBudgetUnits);
  const goldEq = isNum(inp.goldEquivalentUnits) ? inp.goldEquivalentUnits : null;
  const goldAsPayable = isNum(inp.goldAsPayableUnits) ? inp.goldAsPayableUnits : null;
  facts.goldEquivalentUnits = goldEq;
  facts.mixedBudgetUnits = isNum(mixed) ? mixed : null;
  if (isNum(mixed) && mixed !== payableUnits && orderUnits === mixed) {
    reds.push('E_BUDGET_CURRENCY_MIXED: 下单量取自两种货币相加（payable_pln=' + payableUnits
      + ' gold_as_payable=' + String(goldAsPayable == null ? goldEq : goldAsPayable)
      + ' mixed=' + mixed + '）；order_units 只许来自可支付币种');
    facts.reds = reds.slice();
    return { ok: false, code: 'E_BUDGET_CURRENCY_MIXED', rows: [], facts, reds };
  }

  // —— 硬约束 2：三个数取小，不许相加 ——
  const expectOrder = Math.min(need, payableUnits);
  facts.need = need;
  facts.orderUnits = orderUnits;
  facts.expectOrderUnits = expectOrder;
  if (orderUnits !== expectOrder) {
    reds.push('E_ORDER_UNITS_NOT_MIN: 实际下单量 ' + orderUnits + ' 不是 min(需要 ' + need + ', 预算可买 ' + payableUnits + ') = ' + expectOrder);
  }

  // —— 硬约束 3：医疗包不进采购、不进预算 ——
  const medic = Number(inp.medicItemId);
  if (isNum(medic) && medic > 0) {
    const hit = (plan.orders || []).some((o) => String(o && o.itemid) === String(medic));
    if (hit) reds.push('E_MEDIC_IN_BUDGET: 采购计划里出现了医疗包 item_id=' + medic + '（它只靠升级掉落，市场买不到）');
  }

  // —— 硬约束 4：逐档边际，不许均价 ——
  const tierTarget = isNum(inp.tierTarget) ? inp.tierTarget : (isNum(plan.budget_units) ? plan.budget_units : null);
  const tierSum = sumTiers(plan.orders);
  const declaredSource = inp.priceSource || 'tier_marginal';
  facts.tierSum = tierSum;
  facts.tierTarget = tierTarget;
  facts.priceSource = declaredSource;
  if (declaredSource !== 'tier_marginal') {
    reds.push('E_PRICE_SOURCE_UNKNOWN: 价格来源没有标成逐档边际（给的是 ' + String(declaredSource) + '）');
  } else if (tierSum !== null && tierTarget !== null && tierSum !== tierTarget) {
    reds.push('E_AVERAGE_PRICE_USED: 逐档数量之和 ' + tierSum + ' ≠ 应凑的单量 ' + tierTarget + '（说明量不是逐档凑出来的，多半用了均价）');
  }

  // —— 硬约束 7：asOf 必须印出来 ——
  if (!isStr(inp.asOf)) {
    reds.push('E_STALE_ASOF_HIDDEN: 挂单簿没有 asOf（不许拿旧价当现价）');
  }

  if (reds.length) {
    facts.reds = reds.slice();
    return { ok: false, code: reds[0].split(':')[0], rows: [], facts, reds };
  }

  // —— 排版 ——
  const parts = (scenario && scenario.demand && scenario.demand.parts) || {};
  const perDay = parts.energy_per_day;
  const days = (scenario && scenario.demand && scenario.demand.window_days) || null;
  const basis = (scenario && scenario.energy_basis) || null;

  rows.push({ key: 'title', text: TITLE });

  rows.push({
    key: 'needed',
    text: '需要 ' + need + ' 个 Q1（按 ' + (isNum(perDay) ? perDay : 'UNKNOWN') + ' 体力/日'
      + (isNum(days) ? ' × ' + days + ' 天' : '')
      + '算' + (basis === 'ASSUMED_UPPER_BOUND' ? '，上界估计，非实测' : '') + '）',
  });

  rows.push({
    key: 'budget',
    text: '预算可买 ' + payableUnits + ' 个（钱包 ' + fmt6(payablePln) + ' PLN 可直接支付，Q1 ' + fmt6(unitPrice) + ' PLN/个）',
  });

  // Gold 那列只并列、不并入预算；反向兑换（Gold→PLN）能力 UNKNOWN 时不许给确定数。
  // 跨币种必须经买侧折算率（fx.PLN.gold_per_unit_buy）显式折 Gold 后再比较，两币种原始数不许直接相加。
  const fxRate = isNum(inp.fxGoldPerPln) && inp.fxGoldPerPln > 0 ? inp.fxGoldPerPln : null;
  const walletGold = isNum(inp.walletGold) ? inp.walletGold : null;
  facts.fxGoldPerPln = fxRate;
  facts.walletGold = walletGold;
  facts.goldAsPayableUnits = goldAsPayable != null ? goldAsPayable : goldEq;
  if (goldEq !== null) {
    let txt;
    if (fxRate !== null && walletGold !== null) {
      const plnAsGold = payablePln * fxRate;
      const goldTotal = walletGold + plnAsGold;
      facts.plnAsGold = plnAsGold;
      facts.goldTotalEquivalent = goldTotal;
      txt = '　按买侧折算率 ' + fmt6(fxRate) + ' Gold/PLN：' + fmt6(payablePln) + ' PLN ≈ ' + fmt6(plnAsGold)
        + ' Gold，加钱包 ' + fmt6(walletGold) + ' Gold ≈ ' + fmt6(goldTotal) + ' Gold ⇒ ' + goldEq + ' 个';
    } else {
      txt = '　Gold 折算未验证：若可兑可买 ' + goldEq + ' 个';
    }
    if (inp.goldConvertible === true) {
      rows.push({ key: 'budget_gold', text: txt + '（并列参考，不与上行相加）' });
    } else {
      rows.push({ key: 'budget_gold', text: txt + '（反向 Gold→PLN 能力 UNKNOWN，未并入预算）' });
    }
  }

  const gap = Math.max(0, need - orderUnits);
  // 捐赠经验自己算：缺口个 → 每次捐赠 5 个 → 每级/每次 2 经验（#148 的换算，不硬编码上游给的值）
  const DONATE_PER = 5;
  const XP_PER_DONATE = 2;
  const donateTimes = Math.floor(gap / DONATE_PER);
  const forgoneXp = donateTimes * XP_PER_DONATE;
  facts.gap = gap;
  facts.donateTimes = donateTimes;
  facts.forgoneDonationXp = forgoneXp;
  rows.push({
    key: 'order',
    text: '→ 建议下 ' + orderUnits + ' 个'
      + (gap > 0 ? '，缺 ' + gap + ' 个' + (forgoneXp > 0 ? '（少 ' + forgoneXp + ' 捐赠经验）' : '') : '，刚好够'),
  });

  // —— 在哪买（只报挂单所在，不拼下单请求） ——
  const country = plan.buy_country;
  const tierCount = Array.isArray(plan.orders) ? plan.orders.length : 0;
  rows.push({
    key: 'where',
    text: '在哪买：市场挂单（国家 ' + (isNum(country) ? country : 'UNKNOWN')
      + (tierCount ? '，需逐档吃 ' + tierCount + ' 档' : '')
      + '）；本脚本只显示建议，不会下单',
  });

  // —— 两个「重置」分两行，不许合并 ——
  const measured = (scenario && scenario.measured_today) || null;
  const quotaLeft = isNum(inp.quotaLeft) ? inp.quotaLeft : null;
  const quotaLimit = isNum(inp.quotaLimit) ? inp.quotaLimit : null;
  const foodLeft = isNum(inp.foodLimitLeft) ? inp.foodLimitLeft : null;
  const foodMax = isNum(inp.foodLimitMax) ? inp.foodLimitMax : null;
  rows.push({
    key: 'reset_quota',
    text: '每日道具次数：' + (quotaLeft != null && quotaLimit != null
      ? quotaLeft + '/' + quotaLimit + '（按个数计，吃 1 个面包算 1 次；不随时间恢复，只在服务端日界重置）'
      : 'UNKNOWN（等 /account/getuser 回包 dailyItemUsage）'),
  });
  rows.push({
    key: 'reset_food',
    text: '食物格恢复池：' + (foodLeft != null && foodMax != null
      ? foodLeft + '/' + foodMax + ' 点（1 点/2700 秒，吃 1 个面包占 1 点；这是恢复速度，不是道具次数）'
      : 'UNKNOWN（等 /account/getuser 回包 food_limit / max_food_limit）'),
  });

  if (measured && isNum(measured.energy_per_day_measured)) {
    rows.push({
      key: 'measured',
      text: '今日实测可补：' + measured.energy_per_day_measured + ' 体力/日（库存与食物格都不够时额度能量为 0；这一列与上面的上界不相加）',
    });
  }

  rows.push({ key: 'asof', text: '数据 ' + inp.asOf + '，下单前需重抓（旧价不能当现价）' });

  // —— 旧口径硬数一律不进面板（lead seq7）——
  // plan.degrade 原文（“只买 1018 个 = 少 474 捐赠经验”）是旧「Gold 折算量当预算」口径，
  // 只留在 buy/dry-run.json 与报告里作 Human 原话存档，不进面板：同一块面板上不许有两套可执行数。
  facts.degradeArchived = isStr(plan.degrade) ? plan.degrade : null;
  const allText = rows.map((r) => r.text).join('\n');
  const mOrder = /只买\s*(\d+)\s*个/.exec(allText);
  if (mOrder && Number(mOrder[1]) !== orderUnits) {
    reds.push('E_NONPAYABLE_BUDGET_SHOWN: 面板里出现「只买 ' + mOrder[1] + ' 个」，而主行是按可支付币种算出的 ' + orderUnits + ' 个（旧币种口径混进面板）');
    return { ok: false, code: 'E_NONPAYABLE_BUDGET_SHOWN', rows: [], facts, reds };
  }
  const mXp = /少\s*(\d+)\s*捐赠经验/.exec(allText);
  if (mXp && Number(mXp[1]) !== forgoneXp) {
    reds.push('E_NONPAYABLE_BUDGET_SHOWN: 面板里出现「少 ' + mXp[1] + ' 捐赠经验」，现算是 ' + forgoneXp + '（旧口径数字混进面板）');
    return { ok: false, code: 'E_NONPAYABLE_BUDGET_SHOWN', rows: [], facts, reds };
  }

  facts.rowKeys = rows.map((r) => r.key);
  return { ok: true, code: 'OK', rows, facts, reds: [] };
}
  // == PROCURE_LIB_END ==

  // ===== 采购执行器接入层（#172）：默认关闭、三道闸、重抓比对、零重试 =====
  // 本段是纯函数：不发请求、不读 DOM、不读 state；面板只把结果渲染成一行状态。
  // == EXEC_LIB_BEGIN ==
  // 契约：planExecutor(input) -> { ok, code, gates:[{name,passed,code}], order_requests:0,
  //                               staged:[{offerid,amount,price}] | null, facts, reds }
  //   input = { enabled, budgetLimitPln, planAsOf, nowMs, planMaxAgeMs,
  //             payablePln, unitPricePln, need, tiers, freshBook }
  //   tiers     : [{ offerid, supply, price, amount }] 计划要吃的档（逐档，不是均价）
  //   freshBook : [{ offerid, supply, price }] 下单前重抓回来的挂单簿；null = 还没重抓
  // 纪律：
  //   ① 三道闸按序：开关 → 预算上限 → 计划新鲜度；任一不过都不会去构造下单请求。
  //   ② 过闸不等于可以发：必须先重抓挂单簿，逐档比对 offerid/supply/单价，任一不符即中止，零重试。
  //   ③ amount = min(计划量, 该档 supply, 预算可买余量)，逐档扣减，不用均价。
  //   ④ 本卡不发请求：order_requests 恒 0，staged 只表示「开闸后会发什么」。

  var EXEC_GATES = ['switch', 'budget', 'plan'];

  function execIsNum(v) { return typeof v === 'number' && isFinite(v); }

  function planExecutor(input) {
    var reds = [];
    var facts = { order_requests: 0 };
    var gates = [];
    var inp = input || {};
    facts.gates = gates;

    function stop(code, msg) {
      reds.push(code + ': ' + msg);
      facts.reds = reds.slice();
      return { ok: false, code: code, gates: gates, order_requests: 0, staged: null, facts: facts, reds: reds };
    }

    // —— 闸 1：显式开关（'true' 字符串、1、null 都不算） ——
    if (inp.enabled !== true) {
      gates.push({ name: 'switch', passed: false, code: 'E_EXEC_SWITCH_OFF' });
      return stop('E_EXEC_SWITCH_OFF', '执行器开关未显式置真（enabled=' + String(inp.enabled) + '）；默认关闭，开闸需人工改配置');
    }
    gates.push({ name: 'switch', passed: true, code: null });

    // —— 闸 2：预算硬上限必须显式填 ——
    var limit = inp.budgetLimitPln;
    if (!execIsNum(limit) || limit <= 0) {
      gates.push({ name: 'budget', passed: false, code: 'E_EXEC_BUDGET_UNSET' });
      return stop('E_EXEC_BUDGET_UNSET', '预算硬上限没显式填（budgetLimitPln=' + String(limit) + '）；不许拿钱包余额自动当上限');
    }
    gates.push({ name: 'budget', passed: true, code: null });

    // —— 闸 3：计划 asOf 新鲜度 ——
    var maxAge = execIsNum(inp.planMaxAgeMs) && inp.planMaxAgeMs > 0 ? inp.planMaxAgeMs : 600000;
    var nowMs = execIsNum(inp.nowMs) ? inp.nowMs : null;
    var asOfMs = null;
    if (typeof inp.planAsOf === 'string' && inp.planAsOf !== '') { asOfMs = Date.parse(inp.planAsOf); }
    else if (execIsNum(inp.planAsOf)) { asOfMs = inp.planAsOf; }
    facts.planAsOf = inp.planAsOf == null ? null : inp.planAsOf;
    facts.planAgeMs = null;
    if (nowMs == null || asOfMs == null || !isFinite(asOfMs)) {
      gates.push({ name: 'plan', passed: false, code: 'E_EXEC_PLAN_STALE' });
      return stop('E_EXEC_PLAN_STALE', '计划没有可用 asOf（planAsOf=' + String(inp.planAsOf) + '），判不出新鲜度就不发');
    }
    var age = nowMs - asOfMs;
    facts.planAgeMs = age;
    facts.planMaxAgeMs = maxAge;
    if (age < 0 || age > maxAge) {
      gates.push({ name: 'plan', passed: false, code: 'E_EXEC_PLAN_STALE' });
      return stop('E_EXEC_PLAN_STALE', '计划 asOf 已过期（' + age + 'ms，上限 ' + maxAge + 'ms）；旧价不能当现价，重扫再来');
    }
    gates.push({ name: 'plan', passed: true, code: null });

    // —— 过闸：先重抓挂单簿，逐档比对 ——
    var tiers = [];
    if (Array.isArray(inp.tiers)) { for (var t = 0; t < inp.tiers.length; t++) { tiers.push(inp.tiers[t]); } }
    facts.tierCount = tiers.length;
    if (!Array.isArray(inp.freshBook)) {
      facts.pendingRegrab = true;
      return { ok: true, code: 'E_EXEC_REGRAB_PENDING', gates: gates, order_requests: 0, staged: null, facts: facts, reds: [] };
    }

    var book = {};
    for (var b = 0; b < inp.freshBook.length; b++) {
      var fb = inp.freshBook[b];
      if (fb && fb.offerid != null) { book[String(fb.offerid)] = fb; }
    }
    facts.bookSize = inp.freshBook.length;
    var mism = [];
    for (var k = 0; k < tiers.length; k++) {
      var tr = tiers[k] || {};
      var key = String(tr.offerid);
      var got = book[key];
      if (!got) { mism.push('offerid ' + key + ' 已不在挂单簿'); continue; }
      if (execIsNum(tr.supply) && execIsNum(got.supply) && tr.supply !== got.supply) {
        mism.push('offerid ' + key + ' supply ' + tr.supply + '→' + got.supply);
      }
      if (execIsNum(tr.price) && execIsNum(got.price) && Math.abs(tr.price - got.price) > 1e-9) {
        mism.push('offerid ' + key + ' 单价 ' + tr.price + '→' + got.price);
      }
    }
    facts.regrabMismatch = mism.slice();
    if (mism.length) {
      return stop('E_EXEC_REGRAB_MISMATCH', '重抓比对不符：' + mism.join('；') + '（中止，零重试）');
    }

    // —— 逐档取小：计划量 / 该档 supply / 预算可买余量 ——
    var unit = execIsNum(inp.unitPricePln) ? inp.unitPricePln : null;
    var payablePln = execIsNum(inp.payablePln) ? inp.payablePln : null;
    facts.payablePln = payablePln;
    facts.unitPricePln = unit;
    if (unit == null || unit <= 0 || payablePln == null) {
      return stop('E_EXEC_PAYABLE_MISSING', '缺可支付币种余额或单价，算不出预算可买量');
    }
    var budgetUnits = Math.floor(limit / unit);
    var payableUnits = Math.floor(payablePln / unit);
    var capUnits = Math.min(budgetUnits, payableUnits);
    facts.budgetUnits = budgetUnits;
    facts.payableUnits = payableUnits;
    facts.capUnits = capUnits;

    var staged = [];
    var left = capUnits;
    var stagedSum = 0;
    for (var s = 0; s < tiers.length; s++) {
      var tr2 = tiers[s] || {};
      var ask = execIsNum(tr2.amount) ? tr2.amount : 0;
      var sup = execIsNum(tr2.supply) ? tr2.supply : null;
      if (sup == null) { return stop('E_EXEC_TIER_SUPPLY_UNKNOWN', '第 ' + s + ' 档缺 supply，不许按计划量硬发'); }
      var want = Math.min(ask, Math.min(sup, left));
      var amt = Math.min(ask, sup, left);
      if (amt !== want) {
        return stop('E_EXEC_AMOUNT_NOT_MIN', '第 ' + s + ' 档 amount ' + amt + ' ≠ min(计划 ' + ask + ', supply ' + sup + ', 预算余量 ' + left + ') = ' + want);
      }
      if (!(amt > 0)) { continue; }
      staged.push({ offerid: tr2.offerid, amount: amt, price: execIsNum(tr2.price) ? tr2.price : null });
      stagedSum += amt;
      left -= amt;
      if (left <= 0) { break; }
    }
    var needN = execIsNum(inp.need) ? inp.need : capUnits;
    var expectUnits = Math.min(needN, capUnits);
    facts.need = execIsNum(inp.need) ? inp.need : null;
    facts.stagedSum = stagedSum;
    facts.staged = staged;
    facts.expectUnits = expectUnits;
    facts.gapToFullNeed = expectUnits - stagedSum;
    return { ok: true, code: 'E_EXEC_STAGED', gates: gates, order_requests: 0, staged: staged, facts: facts, reds: [] };
  }

  // 面板上那一行状态（纯文本，渲染层负责 esc）
  function execStatusText(res) {
    var r = res || {};
    if (!r.ok) {
      return '已拦（' + String(r.code) + '）' + (r.reds && r.reds.length ? ' — ' + r.reds[0] : '') + '；本卡不发任何请求';
    }
    if (r.code === 'E_EXEC_REGRAB_PENDING') {
      return '三道闸已过，但还没重抓挂单簿 —— 开闸后由执行器自己重抓、逐档比对过才发；本卡不发';
    }
    var staged = r.staged || [];
    var units = 0;
    for (var i = 0; i < staged.length; i++) { units += staged[i].amount; }
    return '三道闸已过、重抓一致：准备下 ' + units + ' 个（' + staged.length + ' 档，逐档取小）；本卡不发请求（order_requests=0）';
  }

  // 三个数各自的来源与 asOf（与主行并列显示，不参与任何合成）
  function buildSourceRows(inp, facts) {
    var f = facts || {};
    var o = inp || {};
    var asOf = (typeof o.asOf === 'string' && o.asOf !== '') ? o.asOf : 'UNKNOWN';
    var out = [];
    out.push('来源·需要量 = 未来体力预估（体力/日 × 窗口天数 ÷ 每格 50 体力）；asOf ' + asOf);
    out.push('来源·可买量 = 钱包可支付币种 ÷ 该档单价（最低档，逐档不吃均价）；asOf ' + asOf
      + '，钱包 ' + (f.payablePln == null ? 'UNKNOWN' : String(f.payablePln)) + ' PLN');
    out.push('来源·建议下单量 = min(需要量, 可买量)，三个数并列不做任何相加或平均；asOf ' + asOf);
    return out;
  }

  // 执行器状态行：把 planExecutor 的结果翻成一行中文
  function buildExecRows(inp) {
    var o = inp || {};
    var res = planExecutor(o.exec || {});
    return { text: execStatusText(res), result: res };
  }
  // == EXEC_LIB_END ==




  // ===== 采购判断（#153）：只读，面板显示，绝不下单 =====
  // 三条纪律：三数并列不相加；两个「重置」分两行；一切价格带 asOf。
  // 数据来源：P2 市场快照 state.p2Offers + 账号快照 state.snapshot（可支付币种 PLN 在 wallet['17']）。
  function procureNum(v) { var n = Number(v); return isFinite(n) ? n : null; }

  function procureInput() {
    var snap = state.snapshot;
    var offers = state.p2Offers;
    if (!snap || !offers || !offers.length) return null;
    var groups = groupOffers(offers);
    var q1 = null;
    for (var i = 0; i < groups.length; i++) {
      if (Number(groups[i].item_id) === 2) { q1 = groups[i]; break; }
    }
    if (!q1) return null;
    var asks = sortByValue(q1.offers).slice().sort(function (a, b) { var ea = procureNum(a.value) * (1 + (Number(a.import_tax && a.import_tax.rate) || 0) / 100); var eb = procureNum(b.value) * (1 + (Number(b.import_tax && b.import_tax.rate) || 0) / 100); return ea - eb; });
    if (!asks.length) return null;
    var unit = procureNum(asks[0].value) * (1 + (Number(asks[0].import_tax && asks[0].import_tax.rate) || 0) / 100);
    if (unit == null || unit <= 0) return null;
    var wallet = snap.wallet || {};
    var payablePln = procureNum(wallet['17']);
    if (payablePln == null) return null;
    var maxE = procureNum(snap.maxEnergy);
    var curE = procureNum(snap.energy);
    var needUnits = (maxE != null && curE != null && maxE > curE) ? Math.ceil((maxE - curE) / 50) : 0;
    var affordable = Math.floor(payablePln / unit);
    var orderUnits = Math.min(needUnits, affordable);
    // #172：计划要吃的档（逐档取，amount 逐档扣减；不走均价）
    var tiers = [];
    var leftToBuy = orderUnits;
    for (var ti = 0; ti < asks.length && leftToBuy > 0; ti++) {
      var supT = procureNum(asks[ti].supply);
      var amtT = supT == null ? leftToBuy : Math.min(leftToBuy, supT);
      if (!(amtT > 0)) { break; }
      tiers.push({ offerid: asks[ti].id, supply: supT, price: procureNum(asks[ti].value), amount: amtT });
      leftToBuy -= amtT;
    }
    var gold = procureNum(wallet['1']);
    var fx = (cfg.p2 && cfg.p2.fx && procureNum(cfg.p2.fx['17'])) || null;
    return {
      orderRequests: 0,
      medicItemId: AUTO.MEDIC_ITEMID,
      payablePln: payablePln,
      unitPricePln: unit,
      goldEquivalentUnits: gold == null ? null : Math.floor(gold / unit),
      goldConvertible: 'UNKNOWN',
      fxGoldPerPln: fx,
      walletGold: gold,
      mixedBudgetUnits: null,
      priceSource: 'tier_marginal',
      tierTarget: affordable,
      quotaLeft: procureNum(snap.dailyItemLeft),
      quotaLimit: procureNum(snap.dailyItemLimit),
      foodLimitLeft: procureNum(snap.foodLimit),
      foodLimitMax: procureNum(snap.maxFoodLimit),
      asOf: (state.p2 && state.p2.at) ? new Date(state.p2.at).toISOString() : null,
      plan: {
        units_needed: needUnits,
        budget_units: affordable,
        order_units: orderUnits,
        orders: orderUnits > 0 ? [{ form: { amount: orderUnits } }] : [],
        buy_country: cfg.p2 ? cfg.p2.countryId : null,
        degrade: null
      },
      scenario: {
        demand: { parts: {} },
        energy_basis: 'ASSUMED',
        measured_today: null
      },
      // #172 执行器输入：默认全关，只喂实测读数，不喂任何猜测值
      exec: {
        enabled: (cfg.exec && cfg.exec.enabled) === true,
        budgetLimitPln: (cfg.exec && cfg.exec.budgetLimitPln != null) ? procureNum(cfg.exec.budgetLimitPln) : null,
        planAsOf: (state.p2 && state.p2.at) ? new Date(state.p2.at).toISOString() : null,
        nowMs: Date.now(),
        planMaxAgeMs: (cfg.exec && cfg.exec.planMaxAgeMs != null) ? procureNum(cfg.exec.planMaxAgeMs) : null,
        payablePln: payablePln,
        unitPricePln: unit,
        need: needUnits,
        tiers: tiers,
        freshBook: null
      }
    };
  }

  function renderProcure() {
    if (!el.root) return;
    var box = el.root.querySelector('.ecl-procure');
    if (!box) return;
    var inp = procureInput();
    if (!inp) {
      box.innerHTML = '<div class="ecl-row"><span class="k">采购判断</span><span class="v ecl-sub" title="' +
        esc('还没扫过市场；点「扫市场」或等第一次买卖前自动扫') + '">市场未扫（买卖前会自动扫一轮）</span></div>';
      return;
    }
    var r = buildPurchaseRows(inp);
    var srcRows = buildSourceRows(inp, r.facts);
    var exRow = buildExecRows(inp);
    var rows = [];
    var i;
    for (i = 0; i < (r.rows || []).length; i++) {
      rows.push('<div class="ecl-row"><span class="v">' + esc(r.rows[i].text) + '</span></div>');
    }
    for (i = 0; i < srcRows.length; i++) {
      rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc(srcRows[i]) + '</span></div>');
    }
    rows.push('<div class="ecl-row"><span class="k">执行器</span><span class="v">' + esc(exRow.text) + '</span></div>');
    if (!r.ok) {
      rows.push('<div class="ecl-row"><span class="k">采购判断</span><span class="v warn">' + esc(r.code) + '</span></div>');
    }
    box.innerHTML = rows.join('');
  }
  function renderProcureSafe() { try { renderProcure(); } catch (e) {} }

  function renderP2Safe() { try { renderP2(); } catch (e) {} }

  function renderP2() {
    if (!el.root) return;
    var box = el.root.querySelector('.ecl-p2');
    if (!box) return;
    var r = state.p2;
    var rows = [];
    rows.push('<div class="ecl-row"><span class="k">P2 口径</span><span class="v" title="' +
      esc('两档税率来自数据：本国 laws.vat 与实体 import_tax_rate / import_tax_relieved；切换口径只用本地快照重算，不发请求') +
      '"><select class="ecl-p2-profile">' +
      P2_PROFILES.map(function (p) {
        return '<option value="' + p + '"' + (p === cfg.p2.profileName ? ' selected' : '') + '>' + esc(p) + ' · ' + esc(P2_PROFILE_LABEL[p]) + '</option>';
      }).join('') + '</select></span></div>');

    if (!r) {
      rows.push('<div class="ecl-row"><span class="k">套利</span><span class="v ecl-sub" title="' +
        esc('点「扫描市场」读取 /market/get 全量快照后本地算价；本版本不下单') + '">未扫描</span></div>');
    } else {
      var t = new Date(r.at).toTimeString().slice(0, 8);
      rows.push('<div class="ecl-row"><span class="k">套利</span><span class="v" title="' +
        esc('来源 /market/get 全量 ' + r.totalOffers + ' 条，本地按 item_id+quality 聚成 ' + r.groups + ' 组；税后净利 = 卖出净额 − 买入实付') +
        '">' + esc(t) + ' · ' + r.totalOffers + ' 条/' + r.groups + ' 组 · 推荐 ' + r.allCandidates + '</span></div>');

      var taxRow = r.candidates.length && r.candidates[0].tax
        ? 'VAT ' + r.candidates[0].tax.vatPct + '% + 进口税 ' + r.candidates[0].tax.importTaxPct + '%'
        : '—';
      rows.push('<div class="ecl-row"><span class="k">税档</span><span class="v" title="' +
        esc((r.candidates[0] && r.candidates[0].tax && (r.candidates[0].tax.sources || []).join(' / ')) || '税率来源见 README P2 章节') +
        '">' + esc(taxRow) + '</span></div>');

      r.candidates.forEach(function (c) {
        rows.push('<div class="ecl-row"><span class="k"># ' + esc(c.key) + '</span><span class="v" title="' +
          esc('买 ' + c.buy.value + ' ' + c.buy.currency + '（' + (c.buy.seller || '—') + '，挂单 ' + c.buy.id + '，supply ' + c.buy.supply + '）→ 卖 ' +
            c.resale.value + ' ' + c.resale.currency + '（' + (c.resale.seller || '—') + '，挂单 ' + c.resale.id + '，supply ' + c.resale.supply + '）；' +
            '税后净利 ' + c.net + '（' + (c.netPct == null ? '—' : c.netPct + '%') + '），税率 ' + c.tax.vatPct + '%+' + c.tax.importTaxPct + '%') +
          '">' + esc(c.name) + ' +' + esc(String(c.net)) + ' <span class="muted">(' + esc(String(c.netPct == null ? '—' : c.netPct)) + '%)</span></span></div>');
      });

      if (r.rejected.length) {
        var whyTxt = Object.keys(r.reasonCount).map(function (k) { return k + '×' + r.reasonCount[k]; }).join(' · ');
        var detail = r.rejected.slice(0, 4).map(function (x) { return x.name + '：' + x.reason + '（' + x.detail + '）'; }).join('；');
        rows.push('<div class="ecl-row"><span class="k">不推</span><span class="v warn" title="' +
          esc(whyTxt + (detail ? ' ｜ ' + detail : '')) + '">' + r.rejected.length + ' 组 · ' + esc(whyTxt) + '</span></div>');
      }
      if (r.notes && r.notes.length) {
        rows.push('<div class="ecl-row"><span class="k">缺口</span><span class="v warn" title="' +
          esc(r.notes.join('；')) + '">' + esc(r.notes[0]) + '</span></div>');
      }
    }
    box.innerHTML = rows.join('');
  }

  // ───────────────── 退出标记（供 P3 判「崩溃退出」还是「正常关闭」） ─────────────────
  // 只落一个字段：ecl:v1:<账号ID>:state 的 exit = clean | unclean，另记 exitAt。
  // 启动先写 unclean，正常关闭（beforeunload/pagehide）或显式停止才翻 clean；
  // 断电、崩溃、强杀都自然停留在 unclean，因此它是唯一可靠的「上次怎么走的」判据。
  function readExitMark() {
    var s = rawGet(keyFor('state'));
    return s && s.exit ? s.exit : null;
  }

  function writeExitMark(v) {
    var s = rawGet(keyFor('state')) || {};
    s.exit = v;
    s.exitAt = Date.now();
    rawSet(keyFor('state'), s);
    state.exit = v;
    return s.exit;
  }

  function exitLabel(v) {
    var x = v === undefined ? state.prevExit : v;
    if (x === 'unclean') return '异常退出（崩溃或断电）';
    if (x === 'clean') return '正常关闭';
    return '无记录（首次运行）';
  }

  function panelHtml() {
    return [
      '<div class="ecl-head">',
      '  <span class="ecl-title">Eclesiar全自动助手 <i>全自动</i></span>',
      '  <span class="ecl-headright">',
      '    <label class="ecl-sw" title="总开关：关闭后不发任何业务请求"><input type="checkbox" class="ecl-master"><span></span></label>',
      '    <button class="ecl-collapse" title="折叠/展开">–</button>',
      '  </span>',
      '</div>',
      '<div class="ecl-body">',
      // 2026-12-06 Human：版本号 + 检查更新 / 更新 放窗口最上面（标题栏下第一行）
      '  <div class="ecl-sec ecl-ver"></div>',
      '  <div class="ecl-sec ecl-ip"></div>',
      '  <div class="ecl-sec ecl-acct"></div>',
      '  <div class="ecl-sec ecl-bars"></div>',
      '  <div class="ecl-sec ecl-viewsw"></div>',
      '  <div class="ecl-sec ecl-goldsec"></div>',
      '  <div class="ecl-sec ecl-bread"></div>',
    '  <div class="ecl-sec ecl-procure"></div>',
      '  <div class="ecl-sec ecl-steps"></div>',
      '  <div class="ecl-sec ecl-market" style="display:none"></div>',
      '  <div class="ecl-sec ecl-tx" style="display:none"></div>',
      '  <div class="ecl-sec ecl-p1"></div>',
      '  <div class="ecl-sec ecl-p2" style="display:none"></div>',
      '  <div class="ecl-sec ecl-p2x" style="display:none"></div>',
      '  <div class="ecl-sec ecl-p3" style="display:none"></div>',
      '  <div class="ecl-sec ecl-mods" style="display:none"></div>',
      '  <div class="ecl-acts">',
      '    <span class="ecl-act"><button data-act="autoRun" class="ecl-btn primary">▶ 开始</button><span class="ecl-hint" style="display:none">点一下自动跑全套，再点一下停</span></span>',
      '    <span class="ecl-act"><button data-act="logView" class="ecl-btn">日志</button><span class="ecl-hint" style="display:none">点开看完整日志，里面能导出/复制</span></span>',
      '    <span class="ecl-act"><button data-act="settingsToggle" class="ecl-btn">设置</button><span class="ecl-hint" style="display:none">点开是设置页，和日志一样是第二层</span></span>',
      '  </div>',
      // 2026-12-06 Human：日志改成「第二层」——主界面只有「日志」按钮，点进来才是整页
      '  <div class="ecl-logpage">',
      '    <div class="ecl-row"><button data-act="logBack" class="ecl-btn">← 返回</button><span class="ecl-sub" style="margin-left:6px">日志（最近 200 条，可滚动）</span></div>',
      '    <div class="ecl-logbig"></div>',
      '    <div class="ecl-acts" style="margin:6px 0 0"><span class="ecl-act"><button data-act="expLog" class="ecl-btn">导出</button></span><span class="ecl-act"><button data-act="copyLog" class="ecl-btn">复制</button></span><span class="ecl-act"><button data-act="clearLog" class="ecl-btn">清空</button></span></div>',
      '  </div>',
      '  <div class="ecl-foot">来源图例：接口=服务端真值 · DOM=页面兜底 · 推断=字段推导</div>',
      '</div>'
    ].join('');
  }

  function bindPanel() {
    el.master.addEventListener('change', function () {
      cfg.master = el.master.checked;
      saveCfg();
      log(cfg.master ? 'ok' : 'warn', '开关', '总开关 → ' + (cfg.master ? '开' : '关（不再发业务请求）'));
      if (cfg.master) scheduleProbe('总开关打开', 300);
      renderSafe();
    });
    el.root.querySelector('.ecl-collapse').addEventListener('click', function () {
      cfg.panelCollapsed = !cfg.panelCollapsed; saveCfg(); applyCollapse();
    });
    el.root.addEventListener('click', function (ev) {
      var t = ev.target;
      // 2026-12-06 Human：折叠/更新这些标题行里套了 span，点到的是 span 本身，必须往上找最近的 [data-act]
      // 2026-12-06 Human：任务是开关 + 折叠头同一行，点复选框不能把折叠也翻了
      if (t && t.tagName === 'INPUT' && (t.type === 'checkbox' || t.type === 'radio')) return;
      if (t && t.closest) { var hit = t.closest('[data-act]'); if (hit && el.root.contains(hit)) t = hit; }
      if (!t || !t.getAttribute) return;
      var act = t.getAttribute('data-act');
      /* #161 界面精简：面板只剩「开始/停止」「导出日志」两个动作，另保留多号同 IP 的人工确认条 */
      if (act === 'expLog') { downloadLogFile(); }
      else if (act === 'autoRun') { autoToggle(); }
      else if (act === 'alertAck') { alertAckStop(); }
      else if (act === 'antibotOpen') {
        antibotOpen().catch(function (e) { log('warn', 'AUTO', String((e && e.message) || e)); });
      }
      else if (act === 'resumeAfterCaptcha') {
        // 人在页面过完 hCaptcha（页面自己会 POST /account/antibot），这里只负责清暂停 + 放锁 + 重开
        try {
          state.paused = false; state.pauseReason = '';
          releaseRiskLock();
          log('info', 'AUTO', '人工确认已过验证：清暂停、放风控锁，重新开跑');
          scheduleRender();
          if (!AUTO.running) autoToggle();
        } catch (e) { log('warn', 'AUTO', '继续失败：' + ((e && e.message) || e)); }
      }
      else if (act === 'logView') {
        cfg.ui = cfg.ui || {};
        cfg.ui.logView = true;
        render();
        renderLogPage();
      }
      else if (act === 'logJump') {
        try {
          var jb = el.root && el.root.querySelector('.ecl-logbig');
          if (jb) jb.scrollTop = jb.scrollHeight;
          state.logUnread = 0; syncLogNewBadge();
        } catch (eJ) { }
      }
      else if (act === 'logBack') {
        cfg.ui = cfg.ui || {};
        cfg.ui.logView = false;
        render();
      }
      else if (act === 'copyLog') { copyLog(); }
      else if (act === 'clearLog') { clearLog(); }
      else if (act === 'foldLog') {
        try {
          cfg.ui = cfg.ui || {};
          cfg.ui.openLog = !cfg.ui.openLog;
          applyLogFold();
          saveCfg();
        } catch (e) { log('warn', '面板', '日志框展开失败：' + ((e && e.message) || e)); }
      }
      else if (act === 'confirmIp') { confirmIp(); }
      else if (act === 'xmFresh') {
        state.xm = null; renderSafe();
        xmCompareFresh(2, 1, 300).then(function (r) { state.xm = r; renderSafe(); log('info', 'XM', '实时比价完成（' + (r.rows || []).length + ' 国）'); })
          .catch(function (e) { log('warn', 'XM', '实时比价失败：' + ((e && e.message) || e)); });
      }
      else if (act === 'questScan') { questScan(false).catch(function () {}); }
      else if (act === 'questClaim') { questScan(true).catch(function () {}); }
      // 2026-12-06 Human：两大块明细（补给计算/市场判断）各自可点开、可折叠，默认收起，界面才不挤
      else if (act === 'foldSupply') {
        cfg.ui = cfg.ui || {}; cfg.ui.openSupply = !cfg.ui.openSupply; saveCfg(); renderBreadSafe();
      }
      else if (act === 'foldMarket') {
        cfg.ui = cfg.ui || {}; cfg.ui.openMarket = !cfg.ui.openMarket; saveCfg(); renderBreadSafe();
      }
      else if (act === 'foldQuest') {
        cfg.ui = cfg.ui || {}; cfg.ui.openQuest = (cfg.ui.openQuest !== true); saveCfg(); renderSafe();
      }
      else if (act === 'foldDaily') {
        cfg.ui = cfg.ui || {}; cfg.ui.openDaily = !cfg.ui.openDaily; saveCfg(); renderBreadSafe();
      }
      else if (act === 'updateCheck') {
        log('info', '更新', '手动检查更新…');
        checkUpdateNow(true).then(function () { renderBreadSafe(); }).catch(function () { renderBreadSafe(); });
      }
      else if (act === 'updateApply') {
        applyUpdate().then(function (r) {
          renderBreadSafe();
          if (r && r.ok) { log('info', '更新', '新版本 v' + r.version + ' 已就位，3 秒后自动刷新页面'); setTimeout(function () { location.reload(); }, 3000); }
        }).catch(function (e) { log('warn', '更新', '更新失败：' + ((e && e.message) || e)); });
      }
      else if (act === 'settingsToggle') {
        cfg.ui = cfg.ui || {};
        var wantOpen = !cfg.ui.settingsOpen;
        // 2026-12-09：设置页只属于练级层。从主界面/赚金币/导购点「设置」时，先切到练级层再展开，
        //   否则 setmode 与其它层的隔离规则互相抵消，屏幕会一片空白。
        if (wantOpen) cfg.ui.view = 'level';
        cfg.ui.settingsOpen = wantOpen;
        cfg.ui.logView = false;
        saveCfg();
        // 2026-12-06：设置是第二层页面，根节点的 ecl-setmode 由 render() 统一重算，
        //   只 renderBreadSafe() 会重建行却不摘类名 —— 表现就是「点返回没反应」
        render();
      }
      else if (act === 'promoRedeem') { promoRedeem().catch(function (e) { log('warn', '兑换码', (e && e.message) || ''); }); }
      else if (act === 'goldRun') { goldRunOnce().then(function (r) { state.goldMine = r.mine; scheduleRender(); }).catch(function (e) { log('warn', '赚金币', (e && e.message) || ''); }); }
      else if (act === 'goldSwitch') { setGoldMode(false); log('info', '模式', '已切回练级模式'); render(); }
      else if (act === 'viewLevel') { setGoldMode(false); setView('level'); }
      else if (act === 'viewGold') { setGoldMode(true); setView('gold'); try { goldRunOnce().then(function () { try { renderGoldSec(); } catch (e) { } }).catch(function (e) { log('warn', '赚金币', (e && e.message) || ''); }); } catch (e) { } }
      else if (act === 'viewBack') { setView('main'); }
      else if (act === 'ticketRun') {
        (async function () {
          var c = state.courier || null;
          var need = (c && c.worthCount) || 0;
          if (!need) { log('info', '机票', '没有值得做的单，先不算票'); return; }
          var firstTk = null;
          ((c && c.rows) || []).forEach(function (r) { if (r.worth === true && firstTk == null && r.tkq) firstTk = r.tkq; });
          if (ticketMode() === 'stock') {
            var ep = await energyPotential();
            log('info', '机票', '库存优先：仓库里最高档 Q' + (ep && ep.ticketQ ? ep.ticketQ : '—') + ' × ' + (ep && ep.ticketN ? ep.ticketN : 0) + ' 张，够 ' + need + ' 趟' + ((ep && ep.ticketN >= need) ? '（够用，不买）' : '（不够，缺 ' + (need - (ep.ticketN || 0)) + ' 张，按下面品质算着买）'));
            return;
          }
          var b = await bulkTicketPlan(need, firstTk);
          log(b.ok ? 'ok' : 'warn', '机票', b.ok ? ('要 ' + b.need + ' 张，最便宜 Q' + b.q + ' 在 ' + b.country + '（' + fmtNum(b.unitGold) + ' G/张，共 ' + fmtNum(b.totalGold) + ' G）') : ('算不出：' + (b.code || '') + ' ' + (b.note || '')));
        })().catch(function (e) { log('warn', '机票', (e && e.message) || ''); });
      }
      else if (act === 'mineRun') { mineAvailable().then(function (r) { log(r.ok ? 'ok' : 'warn', '挖金矿', r.ok ? ('读到 ' + r.rows.length + ' 个矿区') : (r.note || '读不到')); }).catch(function (e) { log('warn', '挖金矿', (e && e.message) || ''); }); }
      else if (act === 'courierRun') { courierScan().then(function (r) { log(r.ok ? 'ok' : 'warn', '快递', r.ok ? ('今天 ' + r.today + '/' + r.limit + ' 单 · 值得做 ' + (r.worthCount || 0) + ' 单') : (r.note || '读不到')); }).catch(function (e) { log('warn', '快递', (e && e.message) || ''); }); }
      // 2026-12-08 Human：对外仍是「待开发」，实际连点 5 次进导购子页；这个动作**不写任何日志**
      else if (act === 'guideRun') { guideTap(); }
      // 导购子页自己的按钮
      else if (act === 'guideScan') { guideScanTick(true).catch(function () { }); }
      else if (act === 'guideLogClear') { glogClear(); }
      else if (act === 'guideLogPage') { cfg.guide = cfg.guide || {}; cfg.guide.logOpen = !cfg.guide.logOpen; saveCfg(); renderGuideSec(); }
      else if (act === 'setCountry') { setCountryById(homeCountryId()).then(function (r) { if (!r.ok) log('warn', '国家', '没换：' + r.code); }).catch(function (e) { log('warn', '国家', String((e && e.message) || e)); }); }
      else if (act === 'tutNext') { tutAdvance().catch(function (e) { log('warn', '教程', String((e && e.message) || e)); }); }
      else if (act === 'tutAuto') { tutAuto().catch(function (e) { log('warn', '教程', String((e && e.message) || e)); }); }
      else if (act === 'tutSkip') { tutSkip().catch(function (e) { log('warn', '教程', String((e && e.message) || e)); }); }
      else if (act === 'supplyBuy') {
        autoSupplyBuy('面板').then(function (r) {
          log(r && r.ok ? 'ok' : 'warn', 'SUPPLY', '买一轮结束：' + (r && (r.code || ((r.bought || []).length + ' 项已处理'))));
          state.supply = null; renderSafe();
        }).catch(function (e) { log('err', 'SUPPLY', '买一轮异常：' + ((e && e.message) || e)); });
      }
    });
    // #41 面包开关：面板改值 → 写回 cfg.p1.bread → 存盘 → 重绘（第 12 项「面板绑定」就是这条链路）
    el.root.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) return;
      // 2026-12-08 Human：导购子页的开关 / 输入（独立一套，不跟练级的面包机票混）
      if (t.getAttribute('data-gd') || t.getAttribute('data-gdi')) {
        if (guideCfgChange(t)) return;
      }
      // 2026-12-06 Human：任务开关 = 扫 + 领 + 做，全绑在这一个开关上，不再摆按钮
      if (t.getAttribute('data-qauto')) {
        cfg.ui = cfg.ui || {};
        cfg.ui.questAuto = (t.checked === true);
        saveCfg();
        log('info', '战役', cfg.ui.questAuto ? '任务开关打开：自动扫任务、自动领已完成、按走法列入队列' : '任务开关关闭：不扫不领不做');
        if (cfg.ui.questAuto) { questScan(false).catch(function () {}); }
        else { state.quests = null; }
        renderSafe();
        return;
      }
      // 2026-12-06 任务走法二选一（全走任务 / 按脚本计算），改完立刻重扫一遍明细
      if (t.getAttribute('data-qmode')) {
        cfg.ui = cfg.ui || {};
        cfg.ui.questMode = (t.value === 'all') ? 'all' : 'calc';
        saveCfg();
        log('info', '战役', '任务走法 → ' + (cfg.ui.questMode === 'all' ? '全走任务（按线顺序都做）' : '按脚本计算（只做性价比高的）'));
        if (state.quests && state.quests.ok) { questScan(false).catch(function () {}); }
        renderSafe();
        return;
      }
      if (t.getAttribute && t.getAttribute('data-dqauto')) {
        if (!cfg.ui) cfg.ui = {};
        cfg.ui.dailyAuto = (t.checked === true);
        saveCfg(); renderSafe();
        log('info', '每日', cfg.ui.dailyAuto ? '每日任务开关已开：每轮结束自动扫进度，脚本自己去做' : '每日任务开关已关：只看进度，不做');
        return;
      }
      if (t.getAttribute && t.getAttribute('data-gmineh')) {
        cfg.ui = cfg.ui || {};
        var hv = String(t.value || '').replace(/[^12]/g, '').slice(0, 1);
        cfg.ui.mineHours = hv;
        try { saveCfg(); } catch (e) { }
        log('info', '挖金矿', hv ? ('只挖 ' + hv + ' 小时（你手填的）') : '小时数留空：脚本自己算最优班次');
        try { renderGoldSec(); } catch (e) { }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-gtmode')) {
        cfg.ui = cfg.ui || {};
        cfg.ui.ticketMode = (String(t.value) === 'stock') ? 'stock' : 'auto';
        try { saveCfg(); } catch (e) { }
        log('info', '机票', cfg.ui.ticketMode === 'stock' ? '库存优先：先啃仓库里的票，不够再算着买' : '脚本自动买：按品质算着买');
        try { renderGoldSec(); } catch (e) { }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-gcmax')) {
        cfg.p1 = cfg.p1 || {};
        cfg.p1.bread = cfg.p1.bread || {};
        var gm = Number(String(t.value || '').replace(/[^0-9]/g, ''));
        if (!isFinite(gm) || gm <= 0) gm = 20;
        cfg.p1.bread.courierMax = Math.min(20, Math.floor(gm));
        try { saveCfg(); } catch (e) { }
        log('info', '快递', '每天上限：' + cfg.p1.bread.courierMax + ' 单');
        try { renderGoldSec(); } catch (e) { }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-gtq')) {
        if (!cfg.p1) cfg.p1 = {};
        var which = t.getAttribute('data-gtq');
        var qv = String(t.value || '').match(/[1-5]/);
        if (!qv) { log('warn', '机票', '要填 1-5 的数字'); try { renderGoldSec(); } catch (e) { } return; }
        if (which === 'min') cfg.p1.ticketQMin = Number(qv[0]); else cfg.p1.ticketQMax = Number(qv[0]);
        try { saveCfg(); } catch (e) { }
        log('info', '机票', '优先 Q' + (Number(cfg.p1.ticketQMin) || 5) + ' → 最低接受 Q' + (Number(cfg.p1.ticketQMax) || 3));
        try { renderGoldSec(); } catch (e) { }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-pointskill')) {
        cfg.ui = cfg.ui || {};
        var psk = String(t.value || '');
        var okPsk = (psk === 'none');
        for (var pi = 0; pi < POINT_SKILLS.length; pi++) { if (POINT_SKILLS[pi][0] === psk) okPsk = true; }
        if (!okPsk) psk = 'endurance';
        cfg.ui.pointSkill = psk;
        try { saveCfg(); } catch (e) { }
        log('info', 'AUTO', '属性点以后自动投：' + pointSkillLabel(psk) + '（' + psk + '）');
        try { render(); } catch (e) { }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-gsw')) {
        cfg.ui = cfg.ui || {};
        var gw2 = t.getAttribute('data-gsw');
        if (gw2 === 'mine') cfg.ui.autoMine = !!t.checked;
        if (gw2 === 'courier') cfg.ui.autoCourier = !!t.checked;
        if (gw2 === 'courier') { if (t.checked) goldAutoStart('开关打开'); else goldAutoStop('开关关掉'); }
        // 2026-12-06 实测：挖金矿开工走 socket（MiningRegionUpdate/MiningResult），没有 REST 写接口
        if (gw2 === 'mine' && t.checked) log('info', '赚金币', '挖金矿开工只能游戏里点（站点走 socket，没有 REST 写接口）；脚本这边负责算机票与矿况');
        if (t.checked) goldEnsureOrder(gw2); else goldForgetOrder(gw2);
        var gwName = (gw2 === 'mine' ? '挖金矿' : '快递任务');
        if (t.checked && AUTO.running) {
          // 2026-12-06 Human：赚金币开关一开，练级模式自动停——两个模式二选一
          try { autoStop('E_GOLD_MODE_ON', '赚金币开关「' + gwName + '」打开了：练级模式已自动停止（两个模式二选一）'); } catch (e) { }
          AUTO.running = false;
          log('info', '模式', '赚金币「' + gwName + '」打开 → 练级模式自动停止（两个模式二选一）');
        }
        try { saveCfg(); } catch (e) { }
        log('info', '模式', gwName + (t.checked ? '自动做：开' : '自动做：关（只算不写）'));
        try { renderGoldSec(); } catch (e) { }
        try { renderViewSw(); } catch (e) { }
        try { syncRunBtn(); } catch (e) { }
        return;
      }
      var k = t.getAttribute('data-bread');
      if (!k) return;
      var row = null;
      for (var i = 0; i < BREAD_PANEL_ROWS.length; i++) { if (BREAD_PANEL_ROWS[i].k === k) { row = BREAD_PANEL_ROWS[i]; break; } }
      // 2026-12-07：qdirbuy / qdir / tqdir 三行都是「一行两个子控件」，子控件的 k 不等于行 key，
      // 必须在这里补占位 row，否则下面 `if (!row) return` 会把改动直接丢掉（真的踩过：改了没反应、返回主界面又复原）。
      // 2026-12-08 补：breadQMin/breadQMax 与 ticketQMin/ticketQMax 原来是漏的（吃面包顺序、机票Q 两个区间格子改不动）。
      if (!row && (k === 'buyQMin' || k === 'buyQMax')) row = { k: 'buyQList', t: 'qdirbuy' };
      if (!row && (k === 'breadQMin' || k === 'breadQMax')) row = { k: 'breadQDir', t: 'qdir' };
      if (!row && (k === 'ticketQMin' || k === 'ticketQMax')) row = { k: 'ticketQDir', t: 'tqdir' };
      if (!row) return;
      if (!cfg.p1) cfg.p1 = {};
      if (!cfg.p1.bread) cfg.p1.bread = {};
      var val;
      // 2026-12-06：两个格子各自写回（原来的单框"5→3"解析保留给老存档）
      if (k === 'ticketQMin' || k === 'ticketQMax') {
        var one2 = String(t.value).match(/[1-5]/);
        if (!one2) { log('warn', '机票', '要填 1-5 的数字：' + t.value); renderSafe(); return; }
        cfg.p1[k] = Number(one2[0]);
        cfg.p1.ticketQs = parseTicketQs().join(',');   // 同步给老字段，方便别处读
        log('info', '机票', '机票Q → ' + parseTicketQs().map(function (x) { return 'Q' + x; }).join(' → ') + '（脚本按机票钱 + 能量折金选）');
        saveCfg(); renderSafe(); return;
      }
        if (k === 'questActions') {
          // 2026-12-06 Human：开关只管「自动跑时要不要替你做战役动作」，具体买什么仍由战役自己定
          if (!cfg.ui) cfg.ui = {};
          cfg.ui.questActions = (t.checked === true);
          saveCfg();
          log('info', 'QUEST', '战役自动做动作：' + (cfg.ui.questActions ? '开' : '关'));
          return;
        }
        if (k === 'priority') {
        var pm = String(t.value || '');
        var pmv = /任务/.test(pm) ? 'quest' : (/性价比/.test(pm) ? 'auto' : 'train');
        cfg.ui = cfg.ui || {};
        cfg.ui.priority = pmv;
        try { if (cfg.p1 && cfg.p1.bread) cfg.p1.bread.priority = pm; } catch (e) { }   // 存显示名，下拉框才能回显
        saveCfg();
        log('info', '面板', '运行优先级：' + pm + '（' + pmv + '）');
        render();
        return;
      }
      // 2026-12-06 Human：设置里的「模式」行已删除（与主界面两个模式按钮重复，切换走按钮）

      if (k === 'mineShiftLegacy') {
        try { cfg.p1.bread.mineShift = String(t.value); } catch (e) { }
        saveCfg(); render(); return;
      }
      if (k === 'courierMaxLegacy') {
        var cm = Number(String(t.value || '').trim());
        if (!isFinite(cm) || cm <= 0) cm = 20;
        try { cfg.p1.bread.courierMax = Math.min(20, Math.floor(cm)); } catch (e) { }
        saveCfg(); render(); return;
      }
      // 2026-12-06 Human：机票「一次买齐」没有实际功能（只做显示），整条去掉

      if (k === 'promo') {
        cfg.p1.bread.promo = promoParse(String(t.value || '')).join(',');
        saveCfg();
        log('info', '兑换码', '已记下 ' + promoParse(String(t.value || '')).length + ' 个码，点「领兑换码」去领');
        renderSafe(); return;
      }
      if (k === 'homeCountryText') {
        var rc = resolveCountry(String(t.value || ''));
        if (!rc.ok) { log('warn', '国家', '没认出这个国家（' + rc.code + '）：' + (rc.input || '') + '；可填中文名、英文名或国家 id'); return; }
        cfg.p1.homeCountry = rc.id;
        cfg.p1.homeCountryText = String(t.value || '').trim();
        saveCfg();
        log('ok', '国家', '识别到 ' + rc.name + '（id ' + rc.id + '，按' + (rc.by === 'id' ? ' id ' : (rc.by === 'fuzzy' ? '模糊匹配' : '名字匹配')) + '）');
        renderSafe(); return;
      }
      if (k === 'homeCountry') {
          var cid = Number(t.value);
          if (!(cid > 0)) { log('warn', '国家', '选的国家 id 不对：' + t.value); return; }
          if (!cfg.p1) cfg.p1 = {};
          cfg.p1.homeCountry = cid;
          saveCfg();
          var list3 = (xmCache && xmCache.countries) || [];
          var nm = (list3.filter(function (x) { return x.id === cid; })[0] || {}).name || cid;
          log('info', '国家', '所选国家 → ' + nm + '（新号点「入住」才生效）');
          return;
        }
      if (k === 'autoResume') {
        cfg.p1.autoResume = (t.checked === true);
        saveCfg();
        log('info', 'AUTO', cfg.p1.autoResume ? '自动续跑已开启：补给见底后按恢复时刻自动再来一轮' : '自动续跑已关闭：补给见底就停，等你手动点「开始」');
        renderSafe(); return;
      }
      // 2026-12-08 Human 第 3 条：练级模式的「每天自动工作一次」
      if (k === 'autoWork') {
        cfg.p1.autoWork = (t.checked === true);
        saveCfg();
        log('info', '工作', cfg.p1.autoWork ? '每天自动工作一次已开启：每天上班一次（没工作会先找「能进、工资最高」的岗位入职）' : '每天自动工作一次已关闭：不会再动工作');
        renderSafe(); return;
      }
      // 2026-12-07 Human：设置里的「写上限/轮」删除（填数字在日常里看不出差别），改成内部固定 55 次
      if (k === 'useAdren') {
        cfg.p1.useAdren = (t.checked === true);
        saveCfg();
        log('info', 'AUTO', cfg.p1.useAdren ? '肾上腺素：允许使用（食物次数用光时自动重置）' : '肾上腺素：不使用（食物次数用完就等自然恢复）');
        renderSafe(); return;
      }
      if (k === 'useMedic') {
        cfg.p1.useMedic = (t.checked === true);
        saveCfg();
        log('info', 'AUTO', cfg.p1.useMedic ? '医疗包：允许使用（体力见底时用，每个回满上限）' : '医疗包：不使用（一个都不动，只吃面包、靠自然恢复）');
        renderSafe(); return;
      }
      if (k === 'autoRestock') {
        cfg.p1.bread.autoRestock = (t.checked === true);
        saveCfg();
        log('info', 'AUTO', cfg.p1.bread.autoRestock ? '自动补货已开启：缺货时先扫各国报价，再按性价比下单' : '自动补货已关闭：缺货就停，等你点「补货」');
        renderSafe(); return;
      }
      if (k === 'breadQMin' || k === 'breadQMax') {
        var one = String(t.value).match(/[1-5]/);
        if (!one) { log('warn', '面包', '要填 1-5 的数字：' + t.value); renderSafe(); return; }
        cfg.p1.bread[k] = Number(one[0]);
        var lo = Number(cfg.p1.bread.breadQMin) || 5, hi = Number(cfg.p1.bread.breadQMax) || 3;
        log('info', '面包', '吃面包顺序 → 先 Q' + lo + '，再按 ' + (lo > hi ? '降' : '升') + '序到 Q' + hi);
        saveCfg(); renderSafe(); return;
      }
      if (row.t === 'qdir') {
        // 兼容老存档：'5→3' / '5-3' / '5 3' / '5->3' 都认；只取前两个 1-5 的数字，越域就当没改。
        var nums = String(t.value).match(/[1-5]/g) || [];
        if (nums.length < 2) { log('warn', '面包', '吃面包顺序填法不对（要两个 1-5 的数字，如 5→3）：' + t.value); renderSafe(); return; }
        var a = Number(nums[0]), b = Number(nums[1]);
        cfg.p1.bread.breadQMin = a; cfg.p1.bread.breadQMax = b;
        log('info', '面包', '吃面包顺序 → 先 Q' + a + '，再按 ' + (a > b ? '降' : '升') + '序到 Q' + b);
        saveCfg(); renderSafe(); return;
      }
      if (k === 'buyQMin' || k === 'buyQMax') {
        var bone = String(t.value).match(/[1-5]/);
        if (!bone) { log('warn', '面包', '要填 1-5 的数字：' + t.value); renderSafe(); return; }
        var blo2 = Number(cfg.p1.bread.buyQMin) || 5, bhi2 = Number(cfg.p1.bread.buyQMax) || 4;
        cfg.p1.bread[k] = Number(bone[0]);
        blo2 = Number(cfg.p1.bread.buyQMin) || 5; bhi2 = Number(cfg.p1.bread.buyQMax) || 4;
        var list = [], st = blo2 > bhi2 ? -1 : 1;
        for (var bq = blo2; ; bq += st) { list.push(bq); if (bq === bhi2) break; if (list.length > 5) break; }
        cfg.p1.bread.buyQList = list.join(',');
        log('info', '面包', '买面包的档位 → 先 Q' + blo2 + '，再按 ' + (blo2 > bhi2 ? '降' : '升') + '序到 Q' + bhi2);
        saveCfg(); renderSafe(); return;
      }
      if (row.t === 'qtext') {
        if (k === 'ticketQs') {
          var tq = String(t.value).match(/[3-5]/g) || [];
          var uniq = [];
          for (var ti = 0; ti < tq.length; ti++) { var qn = Number(tq[ti]); if (uniq.indexOf(qn) < 0) uniq.push(qn); }
          if (!uniq.length) { log('warn', '机票', '只用 5/4/3（Q1/Q2 耗体力太多）：' + t.value); renderSafe(); return; }
          cfg.p1.ticketQs = uniq.join(','); cfg.p1.ticketQMin = uniq[uniq.length - 1];   // 兼容旧字段
          log('info', '机票', '机票候选档 → ' + uniq.map(function (x) { return 'Q' + x; }).join(' → ') + '（脚本按机票钱+能量折金选）');
          saveCfg(); renderSafe(); return;
        }
        var qs = breadBuyQs({ buyQList: String(t.value) });
        cfg.p1.bread.buyQList = qs.join(',');
        log('info', '面包', '购买用来吃的面包 → ' + (qs.length ? qs.map(function (x) { return 'Q' + x; }).join(' → ') : '（空）'));
        saveCfg(); renderSafe(); return;
      }
      if (k === 'breadDonate') {
        cfg.p1.donationItemId = (t.checked ? 2 : null);
        log('info', '面包', '训练捐赠 → ' + (t.checked ? 'Q1 面包（经验 2→4）' : '关闭'));
        saveCfg(); renderSafe(); return;
      }
      if (row.t === 'bool') val = !!t.checked;
      else if (row.t === 'num') val = Number(t.value);
      else val = String(t.value);
      cfg.p1.bread[k] = val;
      saveCfg();
      log('info', '面包', '开关 ' + k + ' → ' + String(val));
      renderSafe();
    });
    var p2sel = el.root.querySelector('.ecl-p2-profile');
    if (p2sel) p2sel.addEventListener('change', function () { p2SetProfile(p2sel.value); });
  }

  function confirmIp() {
    if (!state.accId || !state.ip) return;
    state.ipConfirmed = { ip: state.ip, at: Date.now() };
    state.paused = false; state.pauseReason = '';
    state.ipConflict = null;
    log('warn', '出口', '人工已确认：账号 ' + state.accId + ' 与其它账号共用出口 ' + state.ip + '，继续巡检（风险自担）');
    rawSet(keyFor('ipConfirm'), state.ipConfirmed);
    renderSafe();
    scheduleProbe('人工确认出口后', 300);
  }

  function releaseRiskLock() {
    state.net.locked = false; state.net.lockUntil = 0; state.net.lockReason = '';
    state.net.streak = 0; state.net.nextAt = 0;
    log('warn', '网络', '人工释放风控锁与退避');
    // 释放锁 ≠ 解锁：解锁必须由一次真实写请求 200 确认（页面先自行 POST /account/antibot）
    if (p1Unlock.pending || (state.net.lock406Count || 0) > 0) {
      p1Unlock.pending = true; p1Unlock.lastNote = '锁已释放，等待一次写请求确认解锁';
      log('info', 'P1', '锁已释放；点「单步」会只发一次原请求确认解锁，仍 406 会重新暂停（不自动重试、不叠加锁定）');
    }
    renderSafe();
  }

  function applyCollapse() {
    if (!el.root) return;
    el.root.classList.toggle('collapsed', !!cfg.panelCollapsed);
    var b = el.root.querySelector('.ecl-collapse');
    if (b) b.textContent = cfg.panelCollapsed ? '+' : '–';
  }

  function renderLogSafe() { try { renderLog(); } catch (e) {} }
  // ── #41 面包开关面板（卡面第 12 项「面板绑定」）────────────────────────────
  //   改这里的值 = 直接改 cfg.p1.bread，保存走 saveCfg()，下一轮补能立即按新值判。
  //   **本表 11 行，DEFAULTS.p1.bread 有 16 个键，其中 10 个在这里可见、6 个只留配置不出 UI。**
  //   隐藏的 6 个：energyCapSource / allowQ1AsEnergy / buyCount / buySource / buyQ1Target / maxBuyFeedbackFailures
  //     - allowQ1AsEnergy  按 Human 11:57「界面根本不出现」+ lead seq7/seq19 裁定，**控件删除、不留灰置项**
  //     - 其余 5 个是内部口径项，摆到面板只会让界面「非常乱」（Human 13:12/13:16 原话）
  //   **隐藏 ≠ 失效**：这 6 个键仍在 DEFAULTS 生效，演练里各改一次非默认值并断言「行为跟着变 + 面板看不见它们」。
  //     只证「看不见」等于允许「删功能」冒充「收起界面」——这是本卡最有价值的一句，`REPORT.md` 原话保留。
  //   行数账：15 行起点 − breadOrder（13:04 取消独立顺序开关）− 6 个隐藏 = 9，+ goldSpendCap/allowUseExistingNationalCurrency = **11**
  // 2026-12-05 Human 反馈落地：
  //   · 吃 Q 下限/上限两条合并成一条「顺序」下拉（3-5 = 先吃 Q3→Q4→Q5；5-3 = 先吃 Q5→Q4→Q3）
  //   · 新增「训练捐 Q1 面包」开关（捐了经验 2 → 4），默认开
  //   · 黄金额度行右侧用黄字显示钱包现有黄金（现读 state.snapshot.wallet[1]，不写死）
  //   · 隐藏行：breadDonateMinBread（捐献门槛，默认 5 仍在 DEFAULTS 生效，UI 不占位）
  // ───── 国家选择 / 新手教程（2026-12-06 Human：脚本要有国家选择，让用户自己选；教程也测）─────
  // 选国家的真接口（站点原文）：gn("/setup/country",{method:"POST",...,body:new URLSearchParams({country_id:String(t)})})
  //   新号 region=null 时才该调；已经有国家的人要换国，走游戏「公民身份」页，脚本不擅自换。
  var TUT_TOTAL = 8;
  // 2026-12-06 用户要求：国家可以直接手填中文或英文，脚本自己识别
  var COUNTRY_ALIAS = {
    '中国': 'China', 'china': 'China', 'cn': 'China',
    '波兰': 'Poland', 'poland': 'Poland', 'pl': 'Poland',
    '美国': 'United States', 'united states': 'United States', 'usa': 'United States', 'us': 'United States', 'america': 'United States',
    '英国': 'United Kingdom', 'uk': 'United Kingdom', 'united kingdom': 'United Kingdom', 'britain': 'United Kingdom',
    '法国': 'France', 'france': 'France', 'fr': 'France',
    '德国': 'Germany', 'germany': 'Germany', 'de': 'Germany',
    '俄罗斯': 'Russia', 'russia': 'Russia', 'ru': 'Russia',
    '日本': 'Japan', 'japan': 'Japan', 'jp': 'Japan',
    '韩国': 'Korea', 'korea': 'Korea', 'south korea': 'Korea', 'kr': 'Korea',
    '印度': 'India', 'india': 'India',
    '巴西': 'Brazil', 'brazil': 'Brazil',
    '土耳其': 'Turkey', 'turkey': 'Turkey',
    '乌克兰': 'Ukraine', 'ukraine': 'Ukraine',
    '罗马尼亚': 'Romania', 'romania': 'Romania',
    '保加利亚': 'Bulgaria', 'bulgaria': 'Bulgaria',
    '捷克': 'Czechia', 'czechia': 'Czechia', 'czech republic': 'Czechia',
    '西班牙': 'Spain', 'spain': 'Spain',
    '意大利': 'Italy', 'italy': 'Italy',
    '荷兰': 'Netherlands', 'netherlands': 'Netherlands', 'holland': 'Netherlands',
    '比利时': 'Belgium', 'belgium': 'Belgium',
    '瑞典': 'Sweden', 'sweden': 'Sweden',
    '挪威': 'Norway', 'norway': 'Norway',
    '芬兰': 'Finland', 'finland': 'Finland',
    '丹麦': 'Denmark', 'denmark': 'Denmark',
    '奥地利': 'Austria', 'austria': 'Austria',
    '瑞士': 'Switzerland', 'switzerland': 'Switzerland',
    '葡萄牙': 'Portugal', 'portugal': 'Portugal',
    '希腊': 'Greece', 'greece': 'Greece',
    '阿根廷': 'Argentina', 'argentina': 'Argentina',
    '墨西哥': 'Mexico', 'mexico': 'Mexico',
    '加拿大': 'Canada', 'canada': 'Canada',
    '澳大利亚': 'Australia', 'australia': 'Australia',
    '泰国': 'Thailand', 'thailand': 'Thailand',
    '越南': 'Vietnam', 'vietnam': 'Vietnam',
    '新加坡': 'Singapore', 'singapore': 'Singapore',
    '马来西亚': 'Malaysia', 'malaysia': 'Malaysia',
    '印度尼西亚': 'Indonesia', 'indonesia': 'Indonesia',
    '克罗地亚': 'Croatia', 'croatia': 'Croatia',
    '塞尔维亚': 'Serbia', 'serbia': 'Serbia',
    '匈牙利': 'Hungary', 'hungary': 'Hungary',
    '斯洛伐克': 'Slovakia', 'slovakia': 'Slovakia',
    '立陶宛': 'Lithuania', 'lithuania': 'Lithuania',
    '拉脱维亚': 'Latvia', 'latvia': 'Latvia',
    '爱沙尼亚': 'Estonia', 'estonia': 'Estonia',
    '白俄罗斯': 'Belarus', 'belarus': 'Belarus',
    '波斯尼亚': 'Bosnia and Herzegovina', 'bosnia': 'Bosnia and Herzegovina'
  };
  function resolveCountry(text) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) return { ok: false, code: 'E_COUNTRY_EMPTY' };
    var asNum = Number(raw);
    if (isFinite(asNum) && asNum > 0 && String(Math.round(asNum)) === raw.replace(/^0+/, '')) {
      var byId = null;
      var list0 = (xmCache && xmCache.countries) || [];
      for (var i0 = 0; i0 < list0.length; i0++) if (Number(list0[i0].id) === asNum) { byId = list0[i0]; break; }
      if (byId) return { ok: true, id: byId.id, name: byId.name, by: 'id' };
    }
    var low = raw.toLowerCase();
    var alias = COUNTRY_ALIAS[low] || COUNTRY_ALIAS[raw];
    var target = String(alias || raw).toLowerCase();
    var list = (xmCache && xmCache.countries) || [];
    var exact = null, loose = null;
    for (var i = 0; i < list.length; i++) {
      var nm = String(list[i].name || '').toLowerCase();
      if (nm === target) { exact = list[i]; break; }
      if (!loose && (nm.indexOf(target) >= 0 || target.indexOf(nm) >= 0)) loose = list[i];
    }
    var hit = exact || loose;
    if (hit) return { ok: true, id: hit.id, name: hit.name, by: exact ? 'name' : 'fuzzy', input: raw };
    return { ok: false, code: 'E_COUNTRY_NOT_FOUND', input: raw, tried: target };
  }

  function homeCountryId() {
    var v = Number(cfg.p1 && cfg.p1.homeCountry);
    if (v > 0) return v;
    var loc0 = (typeof locInfo === 'function') ? locInfo() : null;
    return (loc0 && Number(loc0.countryId) > 0) ? Number(loc0.countryId) : 18;   // 默认 18 = Poland / PLN
  }
  function hasCountry() {
    var loc1 = (typeof locInfo === 'function') ? locInfo() : null;
    return !!(loc1 && Number(loc1.countryId) > 0);
  }
  function countryOptHtml() {
    var list = (xmCache && xmCache.countries) || [];
    var want = homeCountryId();
    if (!list.length) {
      return '<option value="18"' + (want === 18 ? ' selected' : '') + '>Poland · PLN（先读一次国家表）</option>';
    }
    return list.map(function (c) {
      return '<option value="' + c.id + '"' + (c.id === want ? ' selected' : '') + '>' + esc(c.name) + ' · ' + esc(c.curName) + '</option>';
    }).join('');
  }
  async function setCountryById(countryId) {
    var want = Number(countryId);
    if (!(want > 0)) return { ok: false, code: 'E_COUNTRY_BAD_ID' };
    var loc2 = (typeof locInfo === 'function') ? locInfo() : null;
    var curId = (loc2 && Number(loc2.countryId) > 0) ? Number(loc2.countryId) : 0;
    if (curId === want) return { ok: true, code: 'E_COUNTRY_SAME' };
    if (curId > 0 && cfg.ui && cfg.ui.countryConfirm !== true) {
      // 已经有国家的人：不擅自换（换国要游戏里「公民身份」页走，战斗/纳税记录会留在原国）
      log('warn', '国家', '当前已在 ' + (loc2.countryName || curId) + '：换国请到游戏「公民身份」页；脚本只在没国家的新号上入住');
      return { ok: false, code: 'E_COUNTRY_ALREADY' };
    }
    try {
      var r = await apiWrite('/setup/country', { method: 'POST', form: { country_id: String(want) } });
      var c = Number(r && r.code);
      if (c === 200) {
        log('ok', '国家', '已入住所选国家（id ' + want + '），重读账号状态');
        try { await refreshLoc(); state.snapshot = null; } catch (e) { }
        scheduleRender();
        return { ok: true, code: 'E_COUNTRY_OK', countryId: want };
      }
      log('warn', '国家', '入住失败：' + (r && r.description) + '（code ' + c + '）');
      return { ok: false, code: 'E_COUNTRY_FAIL', res: r };
    } catch (e) {
      log('warn', '国家', '入住请求失败：' + ((e && e.message) || e));
      return { ok: false, code: 'E_COUNTRY_ERR', err: String((e && e.message) || e) };
    }
  }
  function tutInfo() {
    try {
      var card = document.querySelector('.onboarding-tour-card');
      if (!card) return { on: false };
      var prog = document.querySelector('.onboarding-tour-progress');
      var stepTxt = prog ? String(prog.innerText || '').trim() : '';
      var nums = String(card.innerText || '').match(/第\s*(\d+)\s*步\s*[,，]\s*共\s*(\d+)\s*步/);
      var step = nums ? Number(nums[1]) : null, total = nums ? Number(nums[2]) : TUT_TOTAL;
      var txt = String(card.innerText || '').replace(/\s+/g, ' ').trim();
      var pulse = document.querySelector('.onboarding-tour-pulse');
      return {
        on: true, step: step, total: total, stepTxt: stepTxt,
        title: (txt.split('第 ')[0] || '').slice(0, 40),
        text: txt.slice(0, 220),
        pulse: !!pulse,
        canSkip: !!(card.querySelector('button') && ([].slice.call(card.querySelectorAll('button')).some(function (b) { return /跳过|skip/i.test(String(b.innerText || '')); })))
      };
    } catch (e) { return { on: false, err: String((e && e.message) || e) }; }
  }
  function tutPulseTarget() {
    var pulse = document.querySelector('.onboarding-tour-pulse');
    if (!pulse) return null;
    var r = pulse.getBoundingClientRect();
    var x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    var els = document.elementsFromPoint(x, y) || [];
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!e || !e.tagName) continue;
      var hit = /^(BUTTON|A)$/.test(e.tagName) ? e : (e.closest && e.closest('button,a,[role=button]'));
      // 面板自己不参与（避免误点自己的按钮）
      if (hit && el.root && el.root.contains(hit)) continue;
      if (hit && !/跳过|skip/i.test(String(hit.innerText || ''))) return hit;
    }
    // ② 网格采样：pulse 矩形内取 5x4 个点，看谁的祖先里有按钮
    var found = null;
    var pick = function (b) {
      if (!b || (el.root && el.root.contains(b))) return false;
      if (/跳过|skip/i.test(String(b.innerText || ''))) return false;
      found = b; return true;
    };
    for (var gy = 1; gy <= 4 && !found; gy++) {
      for (var gx = 1; gx <= 5 && !found; gx++) {
        var px = Math.round(r.left + r.width * gx / 6), py = Math.round(r.top + r.height * gy / 5);
        var ess = document.elementsFromPoint(px, py) || [];
        for (var k = 0; k < ess.length; k++) {
          var e2 = ess[k];
          if (!e2 || !e2.tagName) continue;
          if (e2.id === 'ecl-auto-panel') break;        // 命中面板就换下一个采样点
          var h2 = /^(BUTTON|A)$/.test(e2.tagName) ? e2 : (e2.closest && e2.closest('button,a,[role=button]'));
          if (h2 && pick(h2)) break;
        }
      }
    }
    if (found) return found;
    var bs = [].slice.call(pulse.querySelectorAll('button,a,[role=button]')).filter(function (b) {
      if (!b || (el.root && el.root.contains(b))) return false;
      if (/跳过|skip/i.test(String(b.innerText || ''))) return false;
      var br = b.getBoundingClientRect();
      return br.width > 0 && br.height > 0;
    });
    if (!bs.length) return null;
    var prefer = bs.filter(function (b) {
      return /加入|join|前往|参战|训练|开始|继续/i.test(String(b.innerText || ''));
    });
    return prefer[0] || bs[0];
  }
  async function tutAdvance() {
    var ti = tutInfo();
    if (!ti.on) return { ok: false, code: 'E_TUT_NONE' };
    var t = tutPulseTarget();
    var what = t ? String(t.innerText || t.tagName).trim().slice(0, 24) : '';
    if (t && typeof t.click === 'function') { t.click(); }
    else {
      // 兜底：点卡片里除「跳过」之外的第一个按钮
      var card = document.querySelector('.onboarding-tour-card');
      var bs = card ? [].slice.call(card.querySelectorAll('button')) : [];
      var act = bs.filter(function (b) { return !/跳过|skip/i.test(String(b.innerText || '')); })[0];
      if (act) {
        what = String(act.innerText || '').trim().slice(0, 24);
        act.click();
      } else {
        // 2026-12-06 真机：卡片脚注「关闭此窗口以继续」不是按钮，实测按 Esc 才关（关完卡片会指下一步）
        var card2 = document.querySelector('.onboarding-tour-card');
        var hint = card2 ? String(card2.innerText || '') : '';
        var esc = /关闭此窗口|close this window/i.test(hint);
        if (card2 && esc) {
          ['keydown', 'keyup'].forEach(function (kt) {
            document.dispatchEvent(new KeyboardEvent(kt, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
            card2.dispatchEvent(new KeyboardEvent(kt, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
          });
          log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步：按 Esc 关掉卡片（它会指下一步）');
          return { ok: true, code: 'E_TUT_ESC', step: ti.step };
        }
        return { ok: false, code: 'E_TUT_NO_TARGET', step: ti.step };
      }
    }
    log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步：点了「' + what + '」');
    return { ok: true, code: 'E_TUT_CLICK', step: ti.step, clicked: what };
  }
  async function tutSkip() {
    var card = document.querySelector('.onboarding-tour-card');
    if (!card) return { ok: false, code: 'E_TUT_NONE' };
    var bs = [].slice.call(card.querySelectorAll('button'));
    var sk = bs.filter(function (b) { return /跳过|skip/i.test(String(b.innerText || '')); })[0];
    if (!sk) return { ok: false, code: 'E_TUT_NO_SKIP' };
    sk.click();
    log('warn', '教程', '点了「跳过教程」（新手奖励就见不到了，你自己决定）');
    return { ok: true, code: 'E_TUT_SKIP_CLICK' };
  }

  // ── 新手教程「自动做完」（2026-12-08 真机实测账号 65303 走完 8 步 + 11 步两段）──────────
  //   真机看到的实际推进方式，按优先级：
  //     ① 属性点那一步（卡片写「点击属性旁的箭头，分配 1 点」）——文字是 1 点，**真实条件是待分配点数归零**：
  //        只投 1 点卡片仍停在第 2 步，把剩下的 4 点全投完才跳到第 3 步（实测 6→5→4→…→0，第 4 次点击才跳）。
  //        所以这里按用户设置投全部；设置选「自己加点」时脚本不投，落 E_TUT_NEEDS_POINTS（投哪项是用户的决定）。
  //     ② 卡片写「关闭此窗口以继续」→ 卡片自己没有按钮，只能按 Esc（真机实测 window.ok）
  //     ③ 卡片写「离开战场以继续」→ 没有 pulse、没有按钮，回 dashboard 才算离开（实测这一步只有这样才推进）
  //     ④ 卡片自己的按钮「明白了 / 稍后 / 继续」→ 直接点（优先于 pulse，避免点错）
  //     ⑤ 页面上亮起的 pulse 按钮 → 只在**文本命中动作白名单**时才点：
  //        曾经按 pulse 的几何中点去 elementsFromPoint，点到了战绩账本里的「3 Guest-1ACA97CE」，跳到别人主页、教程回退；
  //        所以这里只认 <button>，且动作词必须白名单（训练/战斗/工作/市场/仓库/快递任务/接受任务/加入战斗/前往/战役/新手战场/食物/吃）。
  // 2026-12-08 真机实测（新号 65303，教程两段：8 步 + 11 步）：
  //   站点给教程要点的目标都打了 data-onboarding-anchor（实测见过 markets-open / campaign-open / campaign-select /
  //   daily-quests / quick-train / quick-fight / quick-work / energy-bar / chat-open / chat-panel / onboarding-conversation），
  //   高亮框 .onboarding-tour-pulse 和 anchor 是同一块（框比按钮大约 12px）。认 anchor 比认文字可靠得多。
  //   判定顺序：① 属性点 ②「离开战场」→ 回 dashboard ③「关闭此窗口」→ 点遮罩层（实测 Esc（合成与真键都试过）不推进，
  //   点遮罩才关掉上一步开出来的弹窗）④ 卡片自己的按钮（明白了/稍后/继续）⑤ 高亮框对应 anchor（没有 anchor 才退回白名单文字）。
  //   反面教训：曾按高亮框几何中点 elementsFromPoint 取命中元素，点到了战绩账本里的「3 Guest-1ACA97CE」→ 跳别人主页、教程回退。
  var TUT_CARD_WORDS = /^(明白了|稍后|继续|下一步|知道了|确认|好的|开始|进入|完成)/;
  var TUT_ACT_WORDS = /^(训练|战斗|工作|市场|仓库|快递任务|接受任务|加入战斗|前往|战役|新手战场|食物|吃|聊天|消息|数值战斗|区域|更多|More)/;
  // 2026-12-10 真机（新号 65472）：教程的指令大多长成「打开快捷栏中的「X」」/「点击「X」」。
  //   act  = 模块页里的真动作 anchor（人已经在模块页时点它才算干活）
  //   quick = 快捷栏上的入口 anchor（人在别处时靠它跳过去）
  //   只收实测见过 anchor 的模块；表里没有的模块继续走 pulse/文字白名单兜底。
  var TUT_MODS = [
    { name: '训练', act: 'train-action', quick: 'quick-train' },
    { name: '工作', act: 'work-action', quick: 'quick-work' },
    { name: '战斗', act: 'war-fight', quick: 'quick-fight' },
    { name: '战役', act: null, quick: 'campaign-open' },
    { name: '市场', act: null, quick: 'markets-open' },
    { name: '聊天', act: 'chat-panel', quick: 'chat-open' }
  ];
  // 只认「带引号的整词指令」：卡片里还有「点击「战斗」右侧的食物按钮」这种句子，
  // 朴素的 /训练|工作|战斗/ 会把「吃一餐」那一步错点成开战，所以引号后面必须紧跟句末标点/空白/分隔符。
  function tutModInstruction(txt) {
    var s = String(txt || '');
    for (var i = 0; i < TUT_MODS.length; i++) {
      var m = TUT_MODS[i];
      try {
        var re = new RegExp('「' + m.name + '」(?:[。！!？?]|$|\\s|｜|\\|)');
        if (re.test(s)) return m;
      } catch (e) { }
    }
    return null;
  }

  function tutVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < window.innerHeight + 8;
  }

  // 2026-12-09：教程卡住时最缺的是「当时页面上到底压着什么」——把可见浮层连按钮文字一起记下来，
  // 这样用户把日志截一段给我，就能直接定位是哪层挡住了点击，而不是靠猜。
  var TUT_TRACE = [];
  function tutTrace(rec) {
    try {
      TUT_TRACE.push(rec);
      if (TUT_TRACE.length > 60) TUT_TRACE.shift();
      // 2026-12-09 真机诊断：战场页一旦被拖死（渲染进程 6 核 + 2.8GB），CDP 就整个读不出来了，
      // 内存里的 trace 也跟着一起消失。所以每写一条同时落 localStorage，重启后还能把「崩前最后几步」读回来。
      try {
        var dk = 'ecl:tut:traceDump';
        var old = [];
        try { old = JSON.parse(localStorage.getItem(dk) || '[]') || []; } catch (e2) { old = []; }
        old.push({ t: Math.round(Date.now() / 1000) % 100000, r: rec });
        if (old.length > 40) old = old.slice(-40);
        localStorage.setItem(dk, JSON.stringify(old));
      } catch (e3) { }
    } catch (e) { }
  }
  function tutOverlays() {
    var out = [];
    try {
      var all = [].slice.call(document.querySelectorAll('div.fixed, [class*=backdrop], [role=dialog]'));
      for (var i = 0; i < all.length && out.length < 6; i++) {
        var e = all[i];
        if (!tutVisible(e)) continue;
        if (el.root && el.root.contains(e)) continue;
        var cls = String(e.className || '').replace(/\s+/g, ' ').slice(0, 46);
        var bts = [].slice.call(e.querySelectorAll('button')).filter(tutVisible).map(function (b) {
          return String(b.innerText || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').slice(0, 14);
        }).slice(0, 4);
        out.push({ tag: e.tagName, cls: cls, role: e.getAttribute('role') || '', btns: bts });
      }
    } catch (e) { out.push({ err: String(e && e.message) }); }
    return out;
  }
  // 「关闭此窗口」这一步的可点候选：①遮罩层 ②浮层里的关闭按钮 ③Esc
  function tutCloseCandidates() {
    var cands = [];
    // 2026-12-09 真机第二轮：第 2 步「关闭此窗口」时，教程脉冲圈住的是弹窗右上角那颗没有文字、没有 aria-label 的
    // 关闭按钮（class 是 p-2 rounded-lg transition-colors hover:bg-amber-950/40，anchor 是 modal-close）。
    // 原实现只认「浮层容器里的 button + 文字/aria 命中 关闭|close|✕|×」，于是候选数 = 0（trace 里 E_TUT_CLOSE_BTN tried:0），
    // 一路退到 Esc 又不推进，step 2 原地卡死。这里补两路：一、直接用教程脉冲圈住的 anchor；二、全文档扫关闭样式的控件。
    try {
      var pa = tutPulseAnchor();
      if (pa && pa.getAttribute) {
        var panchor = String(pa.getAttribute('data-onboarding-anchor') || '');
        if (/close|dismiss|modal-close/i.test(panchor) && tutVisible(pa)) {
          cands.push({ kind: 'closeBtn', el: pa, src: 'pulse:' + panchor });
        }
      }
    } catch (e) { }
    try {
      var allb = [].slice.call(document.querySelectorAll('button, [role=button], a'));
      for (var k = 0; k < allb.length; k++) {
        var x = allb[k];
        if (!tutVisible(x)) continue;
        if (el.root && el.root.contains(x)) continue;
        if (x.closest && x.closest('.onboarding-tour-card')) continue;
        var w = String(x.innerText || '') + ' ' + String(x.getAttribute('aria-label') || '') + ' '
          + String(x.getAttribute('title') || '') + ' ' + String(x.getAttribute('data-onboarding-anchor') || '');
        if (!/关闭|close|dismiss|✕|×|modal-close/i.test(w)) continue;
        // 2026-12-10 真机（新号 65472）：这里的匹配串原来还带 className，于是「页面别处那颗没有文字、class 里带 modal-close
        //   的关闭按钮」在本步（卡片本身没有关闭控件）被当成候选 0 —— 点它什么也不会发生，tried 永远停在 0，
        //   真正的翻页候选（信使立绘）永远轮不到。判据收紧两条：
        //   ① 只认文字 / aria-label / title / data-onboarding-anchor，不认 className（真·脉冲关闭按钮走上面那一路）；
        //   ② 命中点必须真的被这颗元素接收（elementFromPoint 落点 = 自己或后代），挡掉被浮层压住的残影按钮。
        var cx = 0, cy = 0;
        try { var rr = x.getBoundingClientRect(); cx = Math.round(rr.left + rr.width / 2); cy = Math.round(rr.top + rr.height / 2); } catch (e) { }
        try {
          var hit = document.elementFromPoint(cx, cy);
          if (hit && !(hit === x || (x.contains && x.contains(hit))) && !(hit.contains && hit.contains(x))) continue;
        } catch (e) { }
        cands.push({ kind: 'closeBtn', el: x, src: 'scan' });
        if (cands.length >= 4) break;
      }
    } catch (e) { }
    try {
      var backdrops = [].slice.call(document.querySelectorAll('div.fixed.inset-0')).filter(function (e) {
        var c = String(e.className || '');
        if (!/bg-black|backdrop-blur/i.test(c)) return false;
        if (/onboarding-tour/i.test(c)) return false;
        return tutVisible(e);
      });
      var bd = backdrops[backdrops.length - 1];
      if (bd) cands.push({ kind: 'backdrop', el: bd });
      var ovs = [].slice.call(document.querySelectorAll('[role=dialog], div.fixed')).filter(function (e) {
        if (el.root && el.root.contains(e)) return false;
        if (/onboarding-tour/i.test(String(e.className || ''))) return false;
        return tutVisible(e);
      });
      for (var i = 0; i < ovs.length; i++) {
        var bs = [].slice.call(ovs[i].querySelectorAll('button')).filter(function (b) {
          if (!tutVisible(b)) return false;
          var w = String(b.innerText || '') + ' ' + String(b.getAttribute('aria-label') || '') + ' ' + String(b.getAttribute('title') || '');
          return /关闭|close|✕|×|确定|好的|知道了/i.test(w);
        });
        if (bs.length) { cands.push({ kind: 'closeBtn', el: bs[0] }); break; }
      }
    } catch (e) { cands.push({ kind: 'err', note: String(e && e.message) }); }
    // 2026-12-10 真机（新号 65472，站点当日构建）：第 1 步的「急件」不是一个能关闭的弹窗，而是一封**可翻页的信**：
    //   卡片（.onboarding-tour-card）上只有「跳过教程」一颗按钮，无关闭控件、无半透明遮罩；Esc（真键 + 合成键）都不推进。
    //   真正的推进方式是**点信上的信使立绘**（.onboarding-tour-character-image）翻到下一页 —— 实测合成指针事件即可翻页，
    //   而点卡片底部那行提示文字（「关闭此窗口以继续」）不推进（两者只差几十像素，别写错落点）。
    //   原候选表在这张卡上全空 ⇒ 一路退到 Esc ⇒ 原地打转（trace 连续 E_TUT_CLOSE_BTN tried:0，step 永远停 1）。
    //   排在最前（真实关闭控件之后、Esc 之前）：本步没有关闭控件，所以它实际是这条卡上的第 1 个候选。
    try {
      var brEl = document.querySelector('.onboarding-tour-character-image')
        || document.querySelector('.onboarding-tour-character-orbit')
        || document.querySelector('.onboarding-tour-card');
      if (brEl && tutVisible(brEl)) cands.push({ kind: 'briefing', el: brEl, src: 'letter' });
    } catch (e) { }
    cands.push({ kind: 'esc' });
    return cands;
  }

  // 2026-12-09 真机发现：战场右边那个「食物」按钮点下去不是直接吃，而是先弹一个
  // 「使用1份Q1食物恢复+10体力? 确认 / 取消」的小窗。教程第 7 步要的就是「吃一餐」，
  // 脚本只点外面那个按钮、不点「确认」，于是原地打转 —— 这就是「教程总是卡住」的主因之一。
  function tutConfirmBtn() {
    // 2026-12-09 真机修正：这个「使用1份Q1食物恢复+10体力? 确认/取消」的小窗并不挂在
    // [role=dialog] / div.fixed 上（实测它在普通容器里），所以按容器找永远找不到。
    // 改成全文档扫可见按钮：先精确匹配「确认/确定」的，再退到包含匹配，取最后出现的那个（通常最上层）。
    try {
      var bs = [].slice.call(document.querySelectorAll('button, [role=button], [role=menuitem]'));
      var exact = [], loose = [];
      for (var i = 0; i < bs.length; i++) {
        var b = bs[i];
        if (el.root && el.root.contains(b)) continue;
        var anc = b, bad = false;
        for (var d = 0; d < 4 && anc; d++) {
          if (/onboarding-tour/i.test(String(anc.className || ''))) { bad = true; break; }
          anc = anc.parentElement;
        }
        if (bad) continue;
        if (!tutVisible(b)) continue;
        var w = (String(b.innerText || '') + ' ' + String(b.getAttribute('aria-label') || '') + ' ' + String(b.getAttribute('title') || '')).replace(/\s+/g, ' ').trim();
        if (!w) continue;
        if (/取消|Cancel|关闭|close|跳过|skip/i.test(w)) continue;
        if (/^(确认|確定|确定|Confirm|OK|是的)$/i.test(w)) exact.push(b);
        else if (/确认|確定|确定|Confirm/i.test(w)) loose.push(b);
      }
      if (exact.length) return exact[exact.length - 1];
      if (loose.length) return loose[loose.length - 1];
    } catch (e) { }
    return null;
  }
  // 点完主目标后等一下：站点很多动作是「先弹确认框再执行」，返回确认按钮的文字方便记日志
  async function tutConfirmAfterClick() {
    for (var k = 0; k < 3; k++) {
      await new Promise(function (x) { setTimeout(x, 700 + k * 500); });
      var b = tutConfirmBtn();
      if (!b) continue;
      var what = String(b.innerText || b.getAttribute('aria-label') || '确认').replace(/\s+/g, ' ').trim();
      tutRealClick(b);
      await new Promise(function (x) { setTimeout(x, 600); });
      var again = tutConfirmBtn();
      if (again) tutRealClick(again);
      tutTrace({ code: 'E_TUT_CONFIRM', what: what, at: Date.now() });
      return what;
    }
    return null;
  }

  // 2026-12-09 真机第二个主因：教程有几步必须翻页（进战场 / 回 dashboard），
  // 页面一换文档，正在跑的 tutAuto 循环就随旧文档一起没了 ⇒ 停在那一步不动。
  // 这里用一个 localStorage 标记：开跑时打标，做完/判死时清标；boot 时若还有标且教程仍在，就续跑。
  function tutAutoFlagGet() { try { return rawGet(keyFor('tut:auto')) || null; } catch (e) { return null; } }
  function tutAutoFlagSet(rec) { try { rawSet(keyFor('tut:auto'), rec); } catch (e) { } }
  function tutAutoFlagClear() { try { rawDel(keyFor('tut:auto')); } catch (e) { } }
  function tutAutoMark(step, acts, tag) {
    try {
      var old = tutAutoFlagGet() || {};
      tutAutoFlagSet({ on: true, at: Date.now(), rounds: old.rounds || 0, step: step, acts: (acts || []).slice(-8), tag: tag || '' });
    } catch (e) { }
  }
  function tutAutoKick() {
    var f = tutAutoFlagGet();
    if (!f || !f.on) return;
    var ti = null;
    try { ti = tutInfo(); } catch (e) { ti = null; }
    if (!ti || !ti.on) { tutAutoFlagClear(); log('info', '教程', '教程已经不在页面上了：清掉续跑标记'); return; }
    var rounds = Number(f.rounds || 0) + 1;
    if (rounds > 10) {
      tutAutoFlagClear();
      log('warn', '教程', '教程续跑已到 10 轮上限，先停：请人工看一眼（上次停在第 ' + f.step + ' 步）');
      AUTO.tutLast = { code: 'E_TUT_RESUME_LIMIT', step: ti.step, rounds: rounds, at: Date.now() };
      return;
    }
    tutAutoFlagSet({ on: true, at: Date.now(), rounds: rounds, step: ti.step });
    log('info', '教程', '教程跨页续跑（第 ' + rounds + ' 轮）：新页面上教程在第 ' + ti.step + '/' + ti.total + ' 步，上次停在第 ' + (f.step == null ? '?' : f.step) + ' 步');
    setTimeout(function () {
      if (AUTO.tutRunning) return;
      tutAuto(24).catch(function (e) { log('warn', '教程', '续跑失败：' + String((e && e.message) || e)); });
    }, 2600);
  }

  // React 只认真实输入序列；单纯 el.click() 对很多自绘按钮无效（实测）。
  // 2026-12-08 实测补充：聊天列表里那个「接待委员会」行，只发 MouseEvent 点不开（卡片停在「打开新人接待委员会」不动），
  //   用 CDP 真鼠标点同一个坐标就开了 ⇒ 该行大概挂在 pointerdown 上。所以在 MouseEvent 序列之外再补一遍 PointerEvent
  //   （pointerId/pointerType/isPrimary 齐全）。脚本在页面内拿不到「受信任事件」，这一步若还不动就由 tutAuto 记 warn 让人手点。
  function tutRealClick(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    // 2026-12-10 真机（新号 65472）：脚本自己的面板默认停右上角，正好把游戏弹窗右上角那颗
    //   aria-label="Close modal" 压住 —— elementFromPoint(按钮中心) 返回的是面板里的 DIV.ecl-body，
    //   合成事件照样发在按钮上，但真实落点属于面板，站点收不到点击 ⇒ 「训练中心」弹窗关不掉、
    //   教程第 1 步永远卡在 E_TUT_CLOSE_BTN 上打转（实测把面板 display:none 后同一个坐标
    //   一 CDP 真点就关窗并翻页，反证成立）。修法：点之前先算落点，落点既不是自己也不是自己的
    //   祖先/后代、而属于本脚本面板时，把面板临时收起（display:none），点完 350ms 再恢复 ——
    //   脚本永远不该挡住自己要点的目标。
    var panelRoot = null;
    try {
      var hit0 = document.elementFromPoint(cx, cy);
      if (hit0 && !(hit0 === el || (el.contains && el.contains(hit0)) || (hit0.contains && hit0.contains(el)))) {
        var pr = document.getElementById('ecl-auto-panel');
        if (pr && pr.contains(hit0)) panelRoot = pr;
      }
    } catch (e) { panelRoot = null; }
    var restorePanel = null;
    if (panelRoot) {
      try {
        var prevDisp = panelRoot.style.display;
        panelRoot.style.display = 'none';
        restorePanel = function () { try { panelRoot.style.display = prevDisp || ''; } catch (e) { } };
        var now = Date.now();
        if (!AUTO.panelDodgeLogged || now - AUTO.panelDodgeLogged > 5000) {
          AUTO.panelDodgeLogged = now;
          log('info', '教程', '目标被本脚本面板挡住，已临时收起面板再点（落点 ' + cx + ',' + cy + '）');
        }
      } catch (e) { restorePanel = null; }
    }
    var opt = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, view: window };
    var pOpt = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, view: window, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    try {
      if (window.PointerEvent) {
        ['pointerover', 'pointerenter'].forEach(function (t2) { el.dispatchEvent(new PointerEvent(t2, pOpt)); });
      }
      ['mouseover', 'mousemove'].forEach(function (t2) { el.dispatchEvent(new MouseEvent(t2, opt)); });
      if (window.PointerEvent) {
        pOpt.buttons = 1;
        el.dispatchEvent(new PointerEvent('pointerdown', pOpt));
      }
      el.dispatchEvent(new MouseEvent('mousedown', opt));
      if (window.PointerEvent) {
        pOpt.buttons = 0;
        el.dispatchEvent(new PointerEvent('pointerup', pOpt));
      }
      el.dispatchEvent(new MouseEvent('mouseup', opt));
      el.dispatchEvent(new MouseEvent('click', opt));
    } catch (e) { }
    try { el.focus(); } catch (e) { }
    if (restorePanel) setTimeout(restorePanel, 350);
    return true;
  }

  // 高亮框对应的那个 anchor（重叠最多的；没有重叠就退回 tutPulseTarget() 往上找 anchor）
  function tutPulseAnchor() {
    var pulse = document.querySelector('.onboarding-tour-pulse');
    var pr = pulse ? pulse.getBoundingClientRect() : null;
    var anchors = [].slice.call(document.querySelectorAll('[data-onboarding-anchor]')).filter(tutVisible);
    if (pr && pr.width > 4) {
      var best = null, bestArea = 0;
      anchors.forEach(function (a) {
        var r = a.getBoundingClientRect();
        var ox = Math.min(r.right, pr.right) - Math.max(r.left, pr.left);
        var oy = Math.min(r.bottom, pr.bottom) - Math.max(r.top, pr.top);
        var area = (ox > 0 && oy > 0) ? ox * oy : 0;
        if (area > bestArea) { bestArea = area; best = a; }
      });
      if (best) return best;
    }
    var t = null;
    try { t = tutPulseTarget(); } catch (e) { t = null; }
    var near = (t && t.closest) ? t.closest('[data-onboarding-anchor]') : null;
    return near || (t && tutVisible(t) ? t : null);
  }

  // 2026-12-10 真机（新号 65472，第 7 步「吃一餐」）：pulse 圈住的是整颗「食物 Q1 +10」芯片（DIV，105x38），
  //   而真正吃下去的接收者是它内部那颗 SPAN[data-onboarding-anchor="war-food-eat"]（69x38、z-[1]、无文字）——
  //   把合成事件派发在外层芯片上，React 挂在子元素上的处理器收不到：连点十几下都没弹出「确认/取消」小窗，
  //   auto 跑满 10 步后以 E_TUT_STUCK 卡在第 7 步（人工用真鼠标点同一个区域，小窗立刻弹出）。
  //   所以点击目标要往下钻：优先 deepest anchor 子元素 → 再退到 elementFromPoint 命中的最深处，
  //   但**必须仍落在 anchor 子树内**（当年「按高亮框中点取命中元素」曾点进战绩账本、跳到别人主页、教程回退，
  //   那个坑就是没限定在子树里）。
  function tutClickTarget(anchorEl) {
    if (!anchorEl || !anchorEl.getBoundingClientRect) return anchorEl;
    try {
      var best = null;
      var subs = [].slice.call(anchorEl.querySelectorAll('[data-onboarding-anchor]'));
      for (var i = 0; i < subs.length; i++) {
        var s = subs[i];
        var sr = s.getBoundingClientRect();
        if (sr.width < 6 || sr.height < 6) continue;
        if (!tutVisible(s)) continue;
        best = s;   // 取最后一个可见的（通常最深/最具体）
      }
      if (best) return best;
    } catch (e) { }
    try {
      var r = anchorEl.getBoundingClientRect();
      var hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
      if (hit && hit !== anchorEl && anchorEl.contains(hit)) return hit;
    } catch (e2) { }
    return anchorEl;
  }

  async function tutAutoStep(tryIdx) {
    var ti = tutInfo();
    if (!ti.on) return { ok: false, code: 'E_TUT_NONE' };
    var card = document.querySelector('.onboarding-tour-card');
    var txt = card ? String(card.innerText || '') : '';
    // 2026-12-09 真机：点了外面那颗「食物」按钮之后，真正的执行要靠弹出小窗里的「确认」。
    // 如果这一轮进来时确认框还挂着，先把它点掉，否则就会「点外面 → 弹框 → 再点外面 → 框又弹」原地打转。
    var pendCf = tutConfirmBtn();
    if (pendCf) {
      var pw = String(pendCf.innerText || pendCf.getAttribute('aria-label') || '确认').replace(/\s+/g, ' ').trim();
      tutRealClick(pendCf);
      await new Promise(function (x) { setTimeout(x, 600); });
      if (tutConfirmBtn()) tutRealClick(tutConfirmBtn());
      tutTrace({ code: 'E_TUT_CONFIRM_PENDING', what: pw });
      log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：页面上还挂着确认框，先点了「' + pw + '」');
      return { ok: true, code: 'E_TUT_CONFIRM_PENDING', step: ti.step, confirmed: pw };
    }
    // ① 属性点（条件是「待分配归零」，卡片文字写的 1 点不算数）
    if (/待分配|属性点/i.test(txt) && /分配/i.test(txt)) {
      var gu = null;
      try { gu = await apiGetUser(); } catch (e) { gu = null; }
      // 2026-12-09 真机第三轮：卡在 E_API_418「P1 模块未开启，拒绝写请求：/account/stats/allocate」。
      // 总开关（master）只管发不发请求，属性点这条路还要过 cfg.modules.p1 这个练级模块闸门；
      // 但「教程自动」是独立开关，用户只开教程时 P1 可能还是关的，于是教程永远过不了加点这一步。
      // 处理：只在这一次加点期间临时把 P1 拨开，写完立刻恢复原值（与 autoRunOnce 里 L10042 同款手法，不留副作用）。
      var prevP1 = cfg.modules.p1;
      cfg.modules.p1 = 1;
      log('info', '教程', '教程要加点：临时打开 P1 写闸门（结束恢复为 ' + (prevP1 ? '开' : '关') + '）');
      var ar = null;
      try { ar = await autoAllocateEndurance(gu); } finally { cfg.modules.p1 = prevP1; }
      if (ar && ar.ok) return { ok: true, code: 'E_TUT_ALLOC', step: ti.step, amount: ar.amount };
      // 2026-12-09 真机：服务端 unspent_points 已经为 0（人自己投过点、或脚本上一跳刚投完），
      // autoAllocateEndurance 会回 E_ALLOC_NO_POINTS。这不是卡住，是「这一步要的加点到齐了」，
      // 必须继续往下点 target（第 2 步的 target 就是「训练」按钮），否则第 2 步永远停在
      // E_TUT_ALLOC_NOPTS 上（实测连跑 4 次全是它，教程再也不会前进）。
      var allocDone = false;
      if (ar && ar.code === 'E_ALLOC_NO_POINTS') {
        allocDone = true;
        log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：已无待投属性点（' + ((ar && ar.note) || '') + '），直接往下点');
      }
      if (!allocDone && ar && ar.code === 'E_ALLOC_MANUAL') {
        log('info', '教程', '教程要分配属性点，但设置里选了「自己加点」：这步留给你自己点（脚本不替你决定投哪项）');
        return { ok: false, code: 'E_TUT_NEEDS_POINTS', step: ti.step };
      }
      if (!allocDone) return { ok: false, code: (ar && ar.code) || 'E_TUT_ALLOC_FAIL', step: ti.step, note: (ar && ar.note) || '' };
    }
    // ② 离开战场：这步没有 pulse 也没有按钮，只有回 dashboard 才推进
    if (/离开战场|离开本页/i.test(txt)) {
      log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：回 dashboard（卡片要求离开战场）');
      try { location.href = '/zh-CN/dashboard'; } catch (e) { }
      return { ok: true, code: 'E_TUT_GO_DASH', step: ti.step };
    }
    // ③ 关闭此窗口：实测 Esc（合成的和 CDP 真键都试过）都不推进；点那层半透明遮罩才把上一步开的弹窗关掉
    if (/关闭此窗口|关闭窗口|关掉这个窗口|close this window/i.test(txt)) {
      // 2026-12-09 改：不再「有遮罩就点遮罩、没有就按 Esc」一条路走到黑。
      // 候选按 ①遮罩 ②浮层内关闭按钮 ③Esc 排队，同一张卡片最多试 3 次（tutAuto 会重进这一步）。
      var cands = tutCloseCandidates();
      var idx = Math.max(0, Math.min(Number(tryIdx) || 0, cands.length - 1));
      var cand = cands[idx] || { kind: 'esc' };
      if (cand.kind === 'backdrop' || cand.kind === 'closeBtn' || cand.kind === 'briefing') {
        tutRealClick(cand.el);
        var code3 = cand.kind === 'backdrop' ? 'E_TUT_BACKDROP' : (cand.kind === 'briefing' ? 'E_TUT_BRIEFING' : 'E_TUT_CLOSE_BTN');
        var what3 = cand.kind === 'backdrop' ? '遮罩层' : (cand.kind === 'briefing' ? '「急件」信使立绘（翻页）' : '浮层里的关闭按钮');
        tutTrace({ step: ti.step, code: code3, tried: idx, overlays: tutOverlays() });
        log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：点了' + what3 + '（候选 ' + (idx + 1) + '/' + cands.length + '）');
        return { ok: true, code: code3, step: ti.step, tried: idx };
      }
      ['keydown', 'keyup'].forEach(function (kt) {
        document.dispatchEvent(new KeyboardEvent(kt, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
        if (card) card.dispatchEvent(new KeyboardEvent(kt, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
      });
      tutTrace({ step: ti.step, code: 'E_TUT_ESC', tried: idx, overlays: tutOverlays() });
      log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：按 Esc 关卡片（候选 ' + (idx + 1) + '/' + cands.length + '）；当页浮层：' + JSON.stringify(tutOverlays()));
      return { ok: true, code: 'E_TUT_ESC', step: ti.step, tried: idx };
    }
    // ③.5 「打开快捷栏中的「X」」/「点击「X」」：这是教程最常见的指令形态，可原来只给「训练」写了一条手作分支，
    //   其它模块要么落到 E_TUT_NO_TARGET，要么把快捷栏快捷键当目标 —— 而人早就在那个模块页上了，
    //   点 quick-* 只是把当前页重新导航一遍，卡片等于没动（2026-12-10 新号 65472 二段第 1 步
    //   「点击「工作」」实测：连续 E_TUT_CLICK ×3 → E_TUT_STUCK，人就站在 /zh-CN/work 上）。
    //   改成一张「模块 → (模块页内动作 anchor, 快捷栏 anchor)」映射表，优先点动作（已在模块页时它才是真动作），
    //   没有可见动作才退到快捷栏。判据必须是**带引号的整词指令**：卡片里还有「点击「战斗」右侧的食物按钮」
    //   这类句子，朴素的 /训练|工作|战斗/ 会把第 7 步（吃一餐）错点成开战，所以要求引号后面紧跟句末标点/空白。
    var modIns = tutModInstruction(txt);
    if (modIns) {
      var modEl = null, modSrc = '';
      try {
        var mae = modIns.act ? document.querySelector('[data-onboarding-anchor="' + modIns.act + '"]') : null;
        if (mae && tutVisible(mae)) { modEl = mae; modSrc = modIns.act; }
      } catch (e) { }
      if (!modEl && modIns.quick) {
        try {
          var mqe = document.querySelector('[data-onboarding-anchor="' + modIns.quick + '"]');
          if (mqe && tutVisible(mqe)) { modEl = mqe; modSrc = modIns.quick; }
        } catch (e2) { }
      }
      if (modEl) {
        var modEl2 = tutClickTarget(modEl);
        tutRealClick(modEl2);
        tutTrace({ step: ti.step, code: 'E_TUT_MOD_ANCHOR', tried: modSrc, overlays: tutOverlays() });
        log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步：按指令「' + modIns.name + '」点了 ' + modSrc);
        var cfM = await tutConfirmAfterClick();
        if (cfM) {
          log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：' + modSrc + ' 弹了确认框，已点「' + cfM + '」');
          return { ok: true, code: 'E_TUT_MOD_CONFIRMED', step: ti.step, clicked: modSrc, confirmed: cfM };
        }
        return { ok: true, code: 'E_TUT_MOD_ANCHOR', step: ti.step, clicked: modSrc };
      }
    }
    // ④ 卡片自己的按钮：卡片上的按钮都是教程控件（「明白了 / 稍后 / 我找到了 / 查看我的后续步骤」…），
    //    唯一不点的是「跳过教程」（跳过会丢掉教程奖励，不能脚本替用户决定）。先按常用词挑，挑不到就取第一个非跳过按钮。
    var bs = card ? [].slice.call(card.querySelectorAll('button')) : [];
    var cardBtns = bs.filter(function (b) {
      var btx = String(b.innerText || '').replace(/\s+/g, ' ').trim();
      return btx && !/跳过/.test(btx) && tutVisible(b);
    });
    var cardBtn = cardBtns.filter(function (b) {
      return TUT_CARD_WORDS.test(String(b.innerText || '').replace(/\s+/g, ' ').trim());
    })[0] || cardBtns[0];
    if (cardBtn) {
      var what4 = String(cardBtn.innerText || '').replace(/\s+/g, ' ').trim();
      tutRealClick(cardBtn);
      log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步：点了卡片上的「' + what4 + '」');
      var cf4 = await tutConfirmAfterClick();
      if (cf4) {
        log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：卡片按钮弹了确认框，已点「' + cf4 + '」');
        return { ok: true, code: 'E_TUT_CARD_CLICK_CONFIRMED', step: ti.step, clicked: what4, confirmed: cf4 };
      }
      return { ok: true, code: 'E_TUT_CARD_CLICK', step: ti.step, clicked: what4 };
    }
    // ⑤ 高亮框对应的 anchor：认 anchor 就不用猜文字
    var t = tutPulseAnchor();
    if (t) {
      var anchor = (t.getAttribute && t.getAttribute('data-onboarding-anchor')) || '';
      var what5 = String(t.innerText || (t.getAttribute && t.getAttribute('aria-label')) || '').replace(/\s+/g, ' ').trim();
      if (anchor || t.tagName === 'BUTTON') {
        var tg5 = tutClickTarget(t);
        tutRealClick(tg5);
        var label = anchor || what5.slice(0, 24);
        log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步：点了「' + label + '」' + (what5 ? '' : '（无文字）'));
        var cf = await tutConfirmAfterClick();
        if (cf) {
          log('info', '教程', '第 ' + (ti.step == null ? '?' : ti.step) + ' 步：点的东西弹了确认框，已点「' + cf + '」');
          return { ok: true, code: 'E_TUT_CLICK_CONFIRMED', step: ti.step, clicked: label, confirmed: cf };
        }
        return { ok: true, code: 'E_TUT_CLICK', step: ti.step, clicked: label };
      }
      return { ok: false, code: 'E_TUT_UNKNOWN_TARGET', step: ti.step, note: '亮起的不是按钮也不是 anchor：' + (t.tagName + ' ' + what5.slice(0, 30)) };
    }
    return {
      ok: false, code: 'E_TUT_NO_TARGET', step: ti.step,
      note: '这一步既没有高亮目标也没有可点的按钮：' + txt.replace(/\s+/g, ' ').slice(-70)
    };
  }

  function tutInfoStep() {
    try { var ti = tutInfo(); return ti && ti.step != null ? ti.step : null; } catch (e) { return null; }
  }

  async function tutAuto(maxIter) {
    if (AUTO.tutRunning) return { ok: false, code: 'E_TUT_BUSY' };
    AUTO.tutRunning = true;
    var steps = 0, stuck = 0, lastKey = null, acts = [], miss = 0;
    var lim = maxIter || 24;
    tutAutoMark(tutInfoStep(), acts, 'start');
    try {
      for (var i = 0; i < lim; i++) {
        var ti = tutInfo();
        if (!ti.on) {
          // 2026-12-10 真机（新号 65472）：刚 reload 完 / 刚切到战场页，教程卡还没渲染出来的那一瞬
          //   info().on 也是 false —— 原实现第一轮就判「教程已做完」并 return DONE（steps:0，还打了一行
          //   「新手教程已做完」的日志）。假完成比卡住更坏：上层会以为没有教程要做、直接跳过。
          //   判据改成「真的点过东西之后卡片才消失」：一次都没点过就先等卡片出现（最多 3 次 × 1.2s），
          //   等不到就说实话（E_TUT_CARD_ABSENT），不冒充做完。
          if (steps === 0 && miss < 3) {
            miss++;
            await new Promise(function (x) { setTimeout(x, 1200); });
            continue;
          }
          if (steps === 0) {
            log('warn', '教程', '没有看到教程卡片（等了约 3.6 秒）：可能教程已完成，也可能页面还没渲染出来，这一轮不算数');
            AUTO.tutLast = { code: 'E_TUT_CARD_ABSENT', steps: 0, acts: acts, at: Date.now() };
            return { ok: false, code: 'E_TUT_CARD_ABSENT', steps: 0, acts: acts };
          }
          log('ok', '教程', '新手教程已做完（脚本自己点了 ' + steps + ' 次，最后一处：' + (acts[acts.length - 1] || '-') + '）');
          AUTO.tutLast = { code: 'E_TUT_DONE', steps: steps, acts: acts, at: Date.now() };
          return { ok: true, code: 'E_TUT_DONE', steps: steps, acts: acts };
        }
        var key = String(ti.step) + '/' + String(ti.total) + '|' + String(ti.text || '').slice(0, 40);
        if (key === lastKey) stuck++; else { stuck = 0; lastKey = key; }
        // 2026-12-09：同一步连点 2 次没推进 ⇒ 先换「关闭此窗口」的候选（最多 3 个），换完还不动才判死。
        var tries = Math.min(stuck, 2);
        if (stuck >= 3) {
          var ov = tutOverlays();
          log('warn', '教程', '教程卡住不动了（第 ' + ti.step + '/' + ti.total + ' 步）：' + String(ti.text || '').replace(/\s+/g, ' ').slice(-70)
            + ' —— 这一步站点要的是「真人点击」（脚本发的合成事件它不认），亮起的地方手点一下就过。');
          log('info', '教程', '卡住时页面上压着的浮层：' + JSON.stringify(ov));
          tutTrace({ step: ti.step, code: 'E_TUT_STUCK', overlays: ov });
          AUTO.tutLast = { code: 'E_TUT_STUCK', step: ti.step, total: ti.total, steps: steps, acts: acts, overlays: ov, at: Date.now() };
          return { ok: false, code: 'E_TUT_STUCK', step: ti.step, steps: steps, acts: acts, overlays: ov };
        }
        var r = await tutAutoStep(tries);
        steps++;
        acts.push((r && r.code) || '?');
        tutAutoMark(ti.step, acts, (r && r.code) || '?');
        if (!r || !r.ok) {
          if (r && r.code === 'E_TUT_NEEDS_POINTS') return { ok: false, code: r.code, step: ti.step, steps: steps, acts: acts };
          log('warn', '教程', '教程这一步脚本做不了：' + ((r && (r.note || r.code)) || '未知原因'));
          return { ok: false, code: (r && r.code) || 'E_TUT_FAIL', step: ti.step, steps: steps, acts: acts };
        }
        await new Promise(function (x) { setTimeout(x, 2600); });
      }
      log('warn', '教程', '教程还有步骤没走完（已点 ' + steps + ' 次，到上限 ' + lim + '），再看一眼面板');
      return { ok: false, code: 'E_TUT_MAX', steps: steps, acts: acts };
    } finally {
      AUTO.tutRunning = false;
      tutAutoFlagClear();
    }
  }

  var BREAD_PANEL_ROWS = [
    { k: 'breadQDir', t: 'qdir', label: '吃面包顺序', s: 1, hint: '两个格子各填一个 1-5 的数字（5→3 = 先 Q5 再 Q4 最后 Q3；3→3 默认只吃 Q3）' },
    { k: 'eatWhenNoEnergy', t: 'bool', label: '体力不足就吃', s: 1, hint: '默认训练到 ' + (Number(DEFAULTS && DEFAULTS.p1 && DEFAULTS.p1.eatBelowEnergy) || 10) + ' 体力以下才吃（一次训练 -10，10 以下就练不动了）' },
    { k: 'breadDonate', t: 'bool', label: '训练自动捐面包', s: 1, hint: '每次捐 5 个 Q1，经验 2 → 4（真机实测：training_path=donation）' },
    { k: 'breadBuyWhenEmpty', t: 'bool', label: '面包自动购买开关', s: 1 },
    { k: 'buyQList', t: 'qdirbuy', label: '购买用来吃的面包', s: 1, hint: '两个格子各填一个 1-5 的数字，和上面「吃面包顺序」同一套写法（5→3 = 先买 Q5，没货再买 Q4、Q3；3→3 只买 Q3）。只买"吃"的那批，捐的 Q1 由训练捐赠自己买' },
    { k: 'buyQ1AfterTrain', t: 'bool', label: '捐完补买Q1面包', s: 1 },
    // 2026-12-06 真机样本纠正了口径：市场挂单是**本地币**（PLN，currency 17），买 20 个 Q1 的回执是
    // currencyUsedId:17 / currencyUsed:1.7 —— Gold（wallet 1）是另一个口袋，不会被市场价格直接扣。
    // 所以这一格填的是「买面包与机票最多允许我花多少本地币」，Gold 余额只做展示（黄字括号里那个数）。
    { k: 'goldSpendCap', t: 'text', label: '采购预算', gold: true, s: 1, hint: '留空＝有多少金币用多少（默认）；填 0＝这一轮完全不用金币；填数字＝这一轮最多花这么多金币。市场挂单按当地币结算，脚本会自动把金币换成当地币（括号里的黄色数字是当前 Gold 余额）' },
    { k: 'ticketQDir', t: 'tqdir', label: '机票Q', s: 1, hint: '两个格子各填一个 1-5 的数字（5→3 = 优先 Q5，没票再看 Q4、Q3；3→3 默认只用 Q3）' },
    { k: 'autoBuyTicket', t: 'bool', label: '自动买机票', s: 1, hint: '仓库没有票、且这趟值得飞时才买；在你填的机票Q顺序里最划算的那一档' },
    { k: 'priority', t: 'enum', label: '运行优先级', s: 1, opts: ['训练优先', '每日任务优先', '按性价比'], labs: { '训练优先': '训练优先（先练光体力，任务收尾做）', '每日任务优先': '每日任务优先（先把每日 8 条做完再练）', '按性价比': '按性价比（只做正收益任务）' }, hint: '默认训练优先：练级是主线；选「每日任务优先」时开跑前先把每日任务/领奖/战役买装备做完（都不吃体力），再练光体力' },
  { k: 'autoRestock', t: 'bool', label: '自动补货', s: 1, hint: '练级中一旦没面包/没医疗包就自动算性价比补货：先扫各国报价挑最便宜，再按预算下单（本国市场立刻能买的先买，跨国只在明显更划算时提示）' },
    { k: 'useMedic', t: 'bool', label: '使用医疗包', s: 1, hint: '勾上＝体力见底时允许用医疗包（每个回满上限能量，医疗包只能靠掉落/兑换码拿到，市场买不到）；不勾＝一个都不用，只吃面包、靠自然恢复' },
    { k: 'useAdren', t: 'bool', label: '使用肾上腺素', s: 1, hint: '勾上＝每日食物次数用完时，自动磕一个肾上腺素（物品 49）把「今天还能吃几次面包」重置回上限，然后继续吃面包；不勾＝一个都不用，食物次数用完就等自然恢复' },
    // 2026-12-06 Human：战役里的市场类动作（买地面武器这类）也能自动做，但会花钱 ⇒ 默认关，由人决定
    { k: 'questActions', t: 'bool', label: '战役自动做动作', s: 1, hint: '现在支持「在商品市场买 N 件地面武器」这类采购动作：先凑单算当地币总价，钱不够只按差额换汇，再下单。会花钱（几十 PLN 级别），默认关' },
    { k: 'autoResume', t: 'bool', label: '自动续跑', s: 1, hint: '补给见底（食物次数用完 / 没医疗包）时别一直停着：按服务端下一次恢复的时刻自动再来一轮（默认开）' },
    // 2026-12-08 Human 第 3 条：练级模式加一项「每天自动工作一次」，勾了才去；不勾永远不碰工作
    { k: 'autoWork', t: 'bool', label: '每天自动工作一次', s: 1, hint: '勾上＝每天上班一次（+2 经验 + 工资）：已经有工作就保持不动、直接去上班；还没工作就自动找一个「现在能进、工资最高」的岗位入职后再上班。不勾＝永远不动工作' },
    { k: 'allowUseExistingNationalCurrency', t: 'bool', label: '优先用当地币', s: 1 },
    // 2026-12-06 Human 第 3 条：兑换码不进默认值（码会失效、会出新码），只留在设置里手填
    { k: 'promo', t: 'text', label: '兑换码', s: 1, hint: '多个用逗号或空格分开；领过的记在本地不会重复请求' },
    // 2026-12-06 Human：国家交给用户自己选（新号还没国家时，点「入住」直接调 /setup/country）
    { k: 'homeCountryText', t: 'text', label: '国家（手填）', s: 1, hint: '填中文或英文都行（中国 / China / 43），脚本自己识别；填完点下面「用这个名字」或直接点「入住」。留空就用「国家」下拉框选的那个。' },
    { k: 'homeCountry', t: 'dynenum', label: '国家', s: 1, hint: '选好的存本地，默认 Poland / PLN。新号（还没国家）点「入住」即生效；已经有国家的人换国要去游戏「公民身份」页，脚本不擅自换。' },
    // 2026-12-06 Human：新手教程也测 —— 主区显示「第 N/8 步」+「推进 / 跳过」
    { k: 'tut', t: 'tut', label: '新手教程', s: 0, hint: '' }
  ];
  var BREAD_QDIR_OPTS = ['3-5', '5-3', '4-5', '5-4', '2-5', '5-2', '4-3', '3-4', '1-5', '5-1'];
  function parseTicketQs() {
    // 2026-12-06 Human：机票 Q 也交给用户自己填（和吃面包顺序同一套交互），不再写死 3-5。
    // 填 1/2 也允许：那两档耗 40%/30% 体力，能量会按金币折进总价，脚本自己会绕开。
    var a = Number(cfg.p1 && cfg.p1.ticketQMin), b = Number(cfg.p1 && cfg.p1.ticketQMax);
    if (!(a >= 1 && a <= 5)) a = NaN;
    if (!(b >= 1 && b <= 5)) b = NaN;
    if (!a || !b) {                              // 老存档：ticketQs = '5,4,3' 这类
      var nums = String((cfg.p1 && cfg.p1.ticketQs) || '').match(/[1-5]/g) || [];
      if (nums.length >= 2) { a = Number(nums[0]); b = Number(nums[1]); }
      else { a = 5; b = 3; }
    }
    var out = [], step = a >= b ? -1 : 1;
    for (var q = a; ; q += step) { out.push(q); if (q === b) break; }
    return out;
  }
  // 面板文案不带"真机"这类只有开发者关心的字样（2026-12-06 Human）
  function deReal(x) {
    return String(x == null ? '' : x)
      .replace(/（真机[^）]*）/g, '')
      .replace(/真机实测：/g, '')
      .replace(/真机口径：/g, '')
      .replace(/真机：/g, '');
  }
  function goldNow() {
    var w = (state.snapshot && state.snapshot.wallet) || [];
    for (var i = 0; i < w.length; i++) { if (String(w[i].id) === '1') return fmtNum(w[i].value); }
    return null;
  }
  // ── 补给预算（2026-12-05 Human 口径）────────────────────────────────────
  //   先算「现有道具能撑多少」：体力上限能练几次 / Q1 够捐几次 / 面包能吃出多少体力；
  //   得出缺口，再拿市场扫描到的报价算钱；钱不够时按 **Q1 优先**（买捐的面包比买吃的面包性价比高）。
  //   机票（item 14）同口径：库存 < ticketReserve 才买一张，成本并入总预算。
  var TICKET_ITEMID = 14;
  var TRAIN_ENERGY_REF = 10;     // /training/overview.energy_cost 实测 10（HANDOFF §2.1）
  var DONATE_Q1_PER_TRAIN = 5;   // 真机：一次捐赠训练 = donation_item_id=2 → 服务端扣 5 个 Q1，+4 经验

  // ───── 货币市场（2026-12-06）─────
  // 语义（真机 UI 原文「当前价格 0.250 · 1 = 4.000」）：rate = 1 单位本币值多少金币；SELL 盘口 rate 越小越便宜。

  // ───── 跨国比价（2026-12-06 Human：跨国比较数据源最优先，本国换汇亏）─────
  // 真机探明：POST /market/get 只有 countryid=<国家id> 会切到那个国家的盘口；
  //   country_id / countryId / current_country_id 都被服务端忽略（仍回本国）。
  //   type=food&quality=<1-5>&limit=200 可用；offers[i].currency 给该国币种；
  //   折金用 /market/coin/get?currency_id=<cur>&transaction=SELL 的最小 rate（rate = 1 单位本币值多少金币）。
  var xmCache = { at: 0, ttlMs: 600000, atC: 0, countries: null, rows: null, last: null };
  async function xmCountries() {
    if (xmCache.countries && (Date.now() - xmCache.atC) < 3600000) return xmCache.countries;
    try {
      var resp = await rawFetch(API + '/countries', {
        method: 'GET', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
      });
      var j = await resp.json();
      var arr = (j && Array.isArray(j.data)) ? j.data : [];
      if (!arr.length) {          // 偶发空表（限流/网关）：等 1.2s 重试一次
        await new Promise(function (r) { setTimeout(r, 1200); });
        var r2 = await rawFetch(API + '/countries', { method: 'GET', credentials: 'omit', cache: 'no-store', headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' } });
        var j2 = await r2.json();
        arr = (j2 && Array.isArray(j2.data)) ? j2.data : [];
      }
      xmCache.countries = arr.filter(function (c) { return c && c.currency && c.currency.id; })
        .map(function (c) {
          // 2026-12-08：历史上这里只留 id/name/curId/curName，后果是「按国查税率」永远拿到 null
          // （导购/卖货要 VAT、进口税），所以把 laws 的两项一起留下（附加字段，不影响原消费方）。
          var laws = (c && c.laws) || {};
          var vat = Number(laws.vat != null ? laws.vat : laws.vat_rate);
          var imp = Number(laws.import_taxes != null ? laws.import_taxes : laws.import_tax);
          return {
            id: Number(c.id), name: String(c.name || ''), curId: Number(c.currency.id), curName: String(c.currency.name || ''),
            vat: isFinite(vat) ? vat : null, importTax: isFinite(imp) ? imp : null
          };
        });
      xmCache.atC = Date.now();
      log('info', 'XM', '国家表 ' + xmCache.countries.length + ' 国（带币种）');
    } catch (e) { log('warn', 'XM', '读国家表失败：' + ((e && e.message) || e)); }
    return xmCache.countries || [];
  }
  // 票 = item 14..18（Q1..Q5）。market/get 加 type=food 会把票筛掉，所以票类一律不加 type。
  function isTicketItem(x) { var n = Number(x); return n >= 14 && n <= 18; }
  async function xmMinOffer(countryId, itemId, q) {
    try {
      var resp = await rawFetch(API + '/market/get', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'countryid=' + encodeURIComponent(String(countryId))
          + (isTicketItem(itemId) ? '' : '&type=food')        // 真机：type=food 不含机票（14..18），票类一律不加 type，客户端过滤
          + (q == null ? '' : '&quality=' + encodeURIComponent(String(q)))
          + '&limit=200'
      });
      var j = await resp.json();
      var of = (j && j.data && Array.isArray(j.data.offers)) ? j.data.offers : [];
      // 2026-12-06 Human：这里是全量挂单最全的一处（比价会扫 53 国），顺手全部入库（同国 10 分钟节流）
      try { mhRecordScan(countryId, of); } catch (e) { }
      var best = null, sup = 0, curId = null;
      for (var i = 0; i < of.length; i++) {
        var o = of[i];
        if (Number(o.item_id) !== Number(itemId)) continue;
        if (o.currency && o.currency.id) curId = Number(o.currency.id);
        var v = Number(o.value), avail = Number(o.supply || 0);
        if (!isFinite(v) || v <= 0) continue;
        if (isFinite(avail) && avail > 0) sup += avail;
        if (best == null || v < best.value) best = { id: o.id, value: v, supply: isFinite(avail) ? avail : 0, curId: o.currency && o.currency.id ? Number(o.currency.id) : null };
      }
      return { best: best, supply: sup, curId: curId };
    } catch (e) { return { best: null, supply: 0, curId: null, err: (e && e.message) || String(e) }; }
  }
  // 比价：对 (itemId, q) 逐国取最低单价 → 折金 → 供量是否够 need
  async function xmCompare(itemId, q, needUnits, fresh) {
    if (fresh) { fxCache.at = 0; fxCache.rates = {}; xmCache.atC = 0; }   // 国家表是慢变量，fresh 不清它（清了会撞 E_XM_NO_COUNTRIES）
    var need = Number(needUnits);
    if (!isFinite(need) || need <= 0) need = 300;
    var cs = await xmCountries();
    if (!cs.length) return { ok: false, code: 'E_XM_NO_COUNTRIES' };
    var rows = [];
    for (var i = 0; i < cs.length; i += 6) {
      var slice = cs.slice(i, i + 6);
      var got = await Promise.all(slice.map(async function (c) {
        var mo = await xmMinOffer(c.id, itemId, q);
        if (!mo.best) return null;
        var curId = mo.best.curId || mo.curId || c.curId;
        try { mhRecordMeta(c.id, c.name, curId, c.curName); } catch (e) { }
        var rate = await fxRateFor(curId);
        if (rate == null) return { ...c, curId: curId, unitLocal: mo.best.value, unitGold: null, supply: mo.supply, offerId: mo.best.id };
        return { id: c.id, name: c.name, curId: curId, curName: c.curName, unitLocal: mo.best.value, unitGold: mo.best.value * rate, rate: rate, supply: mo.supply, offerId: mo.best.id };
      }));
      for (var k = 0; k < got.length; k++) if (got[k]) rows.push(got[k]);
    }
    var ok = rows.filter(function (r) { return r.unitGold != null && isFinite(r.unitGold); });
    ok.sort(function (a, b) { return a.unitGold - b.unitGold; });
    var homeCur = Number((state.snapshot && state.snapshot.currencyId) || 17);
    var local = null, best = ok.length ? ok[0] : null, bestDeep = null;
    for (var m = 0; m < ok.length; m++) { if (ok[m].supply >= need) { bestDeep = ok[m]; break; } }
    for (var n = 0; n < ok.length; n++) if (Number(ok[n].curId) === homeCur || ok[n].id === Number((state.snapshot && state.snapshot.countryId) || 0)) { local = ok[n]; break; }
    if (!local && ok.length) local = ok[0];
    var trip = await tripPlanFor(local ? local.id : null, local ? Number(local.curId) : 17);
    var res = {
      ok: true, itemId: Number(itemId), q: Number(q), need: need, at: Date.now(),
      rows: ok, best: best, bestDeep: bestDeep, local: local,
      savePct: (best && local && local.unitGold) ? (1 - best.unitGold / local.unitGold) : null,
      goldAtBest: best ? best.unitGold * need : null,
      goldDeep: bestDeep ? bestDeep.unitGold * need : null,
      goldLocal: local ? local.unitGold * need : null,
      trip: trip, verifiedAt: Date.now(), fresh: !!fresh
    };
    xmCache.rows = ok; xmCache.at = Date.now(); xmCache.last = res;
    if (best && local) log('info', 'XM', '跨国比价 Q' + q + ' item=' + itemId + '：' + best.name + ' ' + fmtNum(best.unitGold) + ' G/个（供 ' + best.supply + '）· 本地 ' + (local.name || '?') + ' ' + fmtNum(local.unitGold) + ' G/个 → ' + (res.savePct > 0 ? '省 ' + Math.round(res.savePct * 100) + '%' : '不划算'));
    scheduleRender();
    return res;
  }

  // 能量折金：Q5 面包按真机参数给 10×5=50 能量；它的金币价就是能量的机会成本
  // 能量折金：本地 Q5 面包（真机：10×quality = 50 能量）的金币单价 ÷ 50
  function energyGoldPerUnit() {
    try {
      var offers = state.p2Offers || null;
      if (!offers) return null;
      var m = marketMinPrice(offers, 2, 5);
      if (!m || m.value == null) return null;
      var cur = (m.curId != null) ? Number(m.curId) : 17;
      var rate = fxCache.rates[String(cur)];
      if (rate == null) return null;
      return (Number(m.value) * rate) / 50;
    } catch (e) { return null; }
  }
  function tripGoldEstimate() {
    var snap = state.snapshot || {};
    var maxE = Number(snap.maxEnergy);
    if (!isFinite(maxE) || maxE <= 0) maxE = 600;
    var tq = Number((cfg.p1 && cfg.p1.ticketQMin) || 5);
    var ePct = TICKET_ENERGY_PCT[tq] != null ? TICKET_ENERGY_PCT[tq] : 0;
    var energy = maxE * ePct;
    var eg = energyGoldPerUnit();
    var energyGold = eg != null ? energy * eg : null;
    var ticketLocal = null;
    try { if (state.p2Offers) { var m = marketMinPrice(state.p2Offers, 14, tq); if (m && m.value != null) ticketLocal = Number(m.value); } } catch (e) {}
    var rateLocal = fxCache.rates[String((state.snapshot && state.snapshot.currencyId) || 17)];
    var ticketGold = (ticketLocal != null && rateLocal != null) ? ticketLocal * rateLocal : null;
    return { ticketQ: tq, energyPct: ePct, energy: energy, energyGold: energyGold, ticketGold: ticketGold,
      totalGold: (energyGold != null || ticketGold != null) ? (energyGold || 0) + (ticketGold || 0) : null, known: (energyGold != null || ticketGold != null) };
  }

  // ───── 缺货全球采购（2026-12-10 Human 定稿口径）─────
  //   Human 原话（grill 两轮，逐条答过）：「缺货先扫描全国市场，看哪个国家的东西最便宜，然后看该国对应的
  //   货币汇率，这个汇率的数量不够兑换后买这个物品，够的话再飞过去，不够的话就继续计算看汇率第二条的价格
  //   是否划算，这个需要整体计算，如果不划算则不考虑，直接去排名第二便宜的地方继续这样计算。」+
  //   「缺这个东西，那不用管省多少，只要当前市场最低价就能飞」+「够训练 10 次的量就飞」+
  //   「钱不够买不起，则只买能买得起的数量」+「v1 只用现有金币」。
  //   落地口径：
  //     ① 换汇成本按 SELL 盘口**逐档累加**（rate = 金币/1 单位本币，amount = 该档可成交的本币量），
  //        不吃加权中位数 —— 中位数会把「第一档吃光后第二档贵 3 倍」这件事抹平（这正是 Human 说的「第二条价格」）。
  //     ② 假单（`1000@0.475`、`997@0.02` 这类钓鱼挂单）用「连续可信段」挡：从最低价往上吃，
  //        相邻档 rate 跳超过 maxJump(10×) 就截断，段外的单一张都不吃。
  //     ③ 总成本 = 货值（按 supply 逐档，不是最低价×件数）+ 换汇成本 + 机票/能耗（tripGoldEstimate 现成）。
  //     ④ 选国按**性价比**（2026-12-10 二次修订，用户原话「这个是不对的，还是要计算价值，按性价比最高（最划算）
  //        的买，万一本国也是虚假报价呢」「如果不划算则不考虑，直接去排名第二便宜的地方继续这样计算」）：
  //        每件到手成本（货值 + 逐档换汇 + 机票折金）从低走高逐个判 —— 本国同样要过闸门，
  //        不再「本国有货就买本国」；外国只有在「相对本国省下的钱 ≥ 机票」时才算划算
  //        （机票能耗取不到时按纯比价：只要比本国便宜就算）。全都跳过才退回本国/部分量。
  //        另加一道量闸：一趟买到的量够不够 flyMinTrain(10) 次训练（需求本身不足就按需求算），
  //        够不着就标「不飞（量不够摊机票）」而不硬飞。
  //     ⑤ 金币不够就按钱封顶：买得起多少买多少，一个都不买才不飞；v1 不自动变卖任何资产。
  //     ⑥ 顺序 = 比价 → 飞到该国 → 当地逐档换汇 → 逐张 offer 下单 → 回读钱包/库存。
  var BUY_GLOBAL = {
    ttlMs: 600000,          // 行情/盘口缓存 10 分钟（Human 选定：按需扫 + 10 分钟缓存）
    maxJump: 10,            // 相邻档 rate 跳 >10× ⇒ 假单，段外不吃
    flyMinTrain: 10,        // 一趟至少够 10 次训练
    scanConcurrency: 6,
    maxBuysPerFly: 20,      // 一趟最多下 20 张 offer（防手滑扫光整段、也防把价格买上去）
    fxMaxTiers: 8,           // 换汇最多吃 8 档
    // 2026-12-10 真机踩到 + 用户说明定性：这是**政治禁令**（玩家所属国与该国之间的禁令），
    //   属结构性关系、不是短暂事件：Russia 排名第一便宜，飞过去下单被服务端拒
    //   （reason「There is an active embargo blocking this action.」），机票+换汇全白花。
    //   API 没有只读判据（/countries 只有 laws/ideology_share，market/get 只给 offers + canBuy，
    //   而 canBuy=false 对所有「非当前所在国」恒成立，不能当禁运用），所以只能实测踩到后按
    //   「所属国 × 目标国」配对记下来（政治关系会变，7 天后再试一次；一次失败下单本身不花钱）。
    embargoTtlMs: 7 * 24 * 3600 * 1000
  };
  // 所属国：买货只看「人当前在哪」，但禁运看的是**国籍**（/account/getuser 的 nationality.id）
  function natIdOf() {
    var n = Number(state.natId || 0);
    if (n > 0) return n;
    try { var li = locInfo() || {}; if (li.countryId) return Number(li.countryId); } catch (e) { }
    return Number((state.snapshot && state.snapshot.countryId) || 0);
  }
  function buyBlockedGet() {
    try {
      var o = JSON.parse(localStorage.getItem(keyFor('buyEmbargo')) || '{}') || {};
      var now = Date.now(), k;
      for (k in o) { if (o.hasOwnProperty(k) && !(Number(o[k]) > now)) delete o[k]; }
      return o;
    } catch (e) { return {}; }
  }
  function buyBlockedSet(cid, ms) {
    try {
      var o = buyBlockedGet();
      o[natIdOf() + '|' + String(cid)] = Date.now() + (Number(ms) || BUY_GLOBAL.embargoTtlMs);
      localStorage.setItem(keyFor('buyEmbargo'), JSON.stringify(o));
      return true;
    } catch (e) { return false; }
  }
  var fxBookCache = { at: {}, rows: {}, last: null };
  var buyGlobalCache = { at: 0, key: '', res: null };

  async function fxBookRows(curId, force) {
    var k = String(Number(curId));
    if (!force && fxBookCache.rows[k] && (Date.now() - (fxBookCache.at[k] || 0)) < BUY_GLOBAL.ttlMs) {
      return { ok: true, rows: fxBookCache.rows[k], at: fxBookCache.at[k], cached: true };
    }
    try {
      var resp = await rawFetch(API + '/market/coin/get', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'currency_id=' + encodeURIComponent(String(curId)) + '&transaction=SELL'
      });
      var j = await resp.json();
      var arr = (j && Array.isArray(j.data)) ? j.data : [];
      var rows = [];
      for (var i = 0; i < arr.length; i++) {
        var o = arr[i], rate = Number(o.rate), amt = Number(o.amount);
        if (!isFinite(rate) || rate <= 0) continue;     // rate 必须 >0：0 或非数就是坏单
        if (!isFinite(amt) || amt <= 0) continue;       // 没有可成交量的单不算深度
        rows.push({ id: o.id, rate: rate, amount: amt });
      }
      rows.sort(function (a, b) { return a.rate - b.rate; });
      fxBookCache.rows[k] = rows; fxBookCache.at[k] = Date.now();
      return { ok: true, rows: rows, at: Date.now(), cached: false, rawCount: arr.length };
    } catch (e) {
      var old = fxBookCache.rows[k];
      return { ok: !!old && old.length > 0, rows: old || [], code: old ? 'E_FX_BOOK_CACHE' : 'E_FX_BOOK_READ_FAIL', note: (e && e.message) || String(e) };
    }
  }
  // 连续可信段：从最低价起算，rate 相对**上一档**跳 >maxJump 倍即截断；返回段内单 + 段外条数
  function fxTrustedSeg(rows) {
    var src = (rows || []).slice().sort(function (a, b) { return a.rate - b.rate; });
    var seg = [], prev = null, cutAt = null, skipped = 0;
    for (var i = 0; i < src.length; i++) {
      var r = src[i];
      if (prev != null && r.rate > prev * BUY_GLOBAL.maxJump) { cutAt = r.rate; skipped = src.length - i; break; }
      seg.push(r); prev = r.rate;
    }
    return { seg: seg, skipped: skipped, cutAt: cutAt, total: src.length };
  }
  // 纯函数：逐档累加「买 needLocal 本币要花多少金币」。凑不满就如实 filled<need（不许按均价外推）
  function fxBookCostOf(rows, needLocal) {
    var need = Number(needLocal);
    var t = fxTrustedSeg(rows);
    var out = {
      needLocal: need, costGold: 0, filled: 0, avgRate: null, tiers: [],
      segCount: t.seg.length, totalCount: t.total, skipped: t.skipped, cutAt: t.cutAt,
      bestRate: t.seg.length ? t.seg[0].rate : null
    };
    if (!isFinite(need) || need <= 0) return { ...out, ok: true, code: 'E_FX_NO_NEED' };
    if (!t.seg.length) return { ...out, ok: false, code: 'E_FX_NO_OFFER' };
    var left = need;
    for (var i = 0; i < t.seg.length && i < BUY_GLOBAL.fxMaxTiers; i++) {
      var r = t.seg[i];
      var take = Math.min(left, r.amount);
      if (!(take > 0)) continue;
      var takeR = Math.floor(take * 1000) / 1000;      // 服务端 amount 是 3 位小数
      if (!(takeR > 0)) continue;
      out.tiers.push({ id: r.id, rate: r.rate, amount: r.amount, take: takeR, gold: takeR * r.rate });
      out.costGold += takeR * r.rate;
      out.filled += takeR;
      left -= takeR;
      if (left <= 1e-9) break;
    }
    out.costGold = Math.round(out.costGold * 100000) / 100000;
    out.filled = Math.round(out.filled * 1000) / 1000;
    out.avgRate = out.filled > 0 ? (Math.round((out.costGold / out.filled) * 100000) / 100000) : null;
    out.slippageX = (out.avgRate != null && out.bestRate) ? (Math.round((out.avgRate / out.bestRate) * 100) / 100) : null;
    out.ok = out.filled >= need - 1e-6;
    out.left = Math.max(0, Math.round((need - out.filled) * 1000) / 1000);
    return out;
  }
  // 真换：按逐档计划逐张 /market/coin/buy（没钱就少买，绝不多花）
  async function fxAcquireLocalTiers(curId, needLocal, opt) {
    opt = opt || {};
    var need = Number(needLocal);
    if (!isFinite(need) || need <= 0) return { ok: true, code: 'E_FX_NO_NEED', spentGold: 0, gotLocal: 0, tiers: [] };
    var book = await fxBookRows(curId, !!opt.fresh);
    if (!book.rows || !book.rows.length) return { ok: false, code: book.code || 'E_FX_NO_OFFER', bookEmpty: true };
    var plan = fxBookCostOf(book.rows, need);
    if (!plan.tiers.length) return { ok: false, code: 'E_FX_NO_OFFER', plan: plan };
    var budget = isFinite(Number(opt.gold)) ? Number(opt.gold) : null;
    if (budget == null) {
      try { var w = await readWalletNow(); budget = w && isFinite(Number(w['1'])) ? Number(w['1']) : null; } catch (e) { budget = null; }
    }
    if (budget == null) return { ok: false, code: 'E_FX_NO_GOLD_READ', plan: plan };
    var spent = 0, got = 0, done = [];
    for (var i = 0; i < plan.tiers.length; i++) {
      var t = plan.tiers[i];
      var afford = Math.max(0, budget - spent) / t.rate;
      var take = Math.floor(Math.min(t.take, afford) * 1000) / 1000;
      if (!(take > 0)) { done.push({ id: t.id, take: 0, code: 'E_FX_BUDGET_SHORT' }); break; }
      var r = null;
      try {
        try { await ensureActivity(); } catch (eA) { }
        var resp = await rawFetch(API + '/market/coin/buy', {
          method: 'POST', credentials: 'omit', cache: 'no-store',
          headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'offerid=' + encodeURIComponent(String(t.id)) + '&amount=' + encodeURIComponent(String(take)) + '&scope=self'
        });
        var rj = await resp.json().catch(function () { return null; });
        r = { ok: resp.status === 200 && Number(rj && rj.code) === 200, status: resp.status, code: Number(rj && rj.code), desc: (rj && rj.description) || '', data: (rj && rj.data) || null };
      } catch (e2) {
        r = { ok: false, status: 0, code: 0, desc: String((e2 && e2.message) || e2) };
      }
      done.push({ id: t.id, rate: t.rate, take: take, ok: r.ok, status: r.status, desc: r.desc });
      if (!r.ok) {
        log('warn', 'FX', '逐档换汇第 ' + (i + 1) + ' 档失败（offer ' + t.id + ' take ' + take + '）：' + (r.desc || r.status));
        break;                                        // 一档失败就停：后面更贵，硬吃只会亏
      }
      spent += take * t.rate;
      got += take;
      log('ok', 'FX', '逐档换汇 ' + (i + 1) + '/' + plan.tiers.length + '：' + take + ' 本币 @ ' + t.rate + ' = ' + (Math.round(take * t.rate * 10000) / 10000) + ' G');
    }
    var res = {
      ok: got >= need - 1e-6, code: got >= need - 1e-6 ? 'E_FX_OK' : 'E_FX_PARTIAL',
      spentGold: Math.round(spent * 100000) / 100000, gotLocal: Math.round(got * 1000) / 1000,
      needLocal: need, avgRate: got > 0 ? Math.round((spent / got) * 100000) / 100000 : null,
      plan: plan, tiers: done
    };
    fxBookCache.at[String(Number(curId))] = 0;        // 成交后盘口变了，作废缓存
    fxBookCache.rows[String(Number(curId))] = null;
    log('info', 'FX', '换汇收尾：花 ' + fmtNum(res.spentGold) + ' G 换到 ' + fmtNum(res.gotLocal) + '/' + need + ' 本币（均价 ' + (res.avgRate == null ? '—' : res.avgRate) + '）');
    return res;
  }
  // 某国某 item/quality 的挂单（按单价升序），带 supply（比价要按深度逐档算，不能只看最低价）
  async function xmOffersOf(countryId, itemId, q) {
    try {
      var resp = await rawFetch(API + '/market/get', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'countryid=' + encodeURIComponent(String(countryId))
          + (isTicketItem(itemId) ? '' : '&type=food')
          + (q == null ? '' : '&quality=' + encodeURIComponent(String(q)))
          + '&limit=200'
      });
      var j = await resp.json();
      var of = (j && j.data && Array.isArray(j.data.offers)) ? j.data.offers : [];
      try { mhRecordScan(countryId, of); } catch (e) { }
      var list = [], curId = null;
      for (var i = 0; i < of.length; i++) {
        var o = of[i];
        if (Number(o.item_id) !== Number(itemId)) continue;
        if (q != null && String(o.quality) !== String(q)) continue;
        var v = Number(o.value), sup = Number(o.supply || 0);
        if (!isFinite(v) || v <= 0 || !(sup > 0)) continue;
        if (o.currency && o.currency.id != null) curId = Number(o.currency.id);
        list.push({ id: o.id, value: v, supply: sup, seller: (o.seller && o.seller.id) || null });
      }
      list.sort(function (a, b) { return a.value - b.value; });
      return { ok: true, offers: list, curId: curId, supTotal: list.reduce(function (s, x) { return s + x.supply; }, 0) };
    } catch (e) {
      return { ok: false, offers: [], curId: null, supTotal: 0, note: (e && e.message) || String(e) };
    }
  }
  // 纯函数：按 supply 逐档算出「买 want 件要多少本币 + 均价」，凑不满就如实少
  function itemCostOf(offers, want) {
    var need = Number(want), out = { want: need, localCost: 0, filled: 0, avgUnit: null, tiers: [], bestUnit: null };
    if (!isFinite(need) || need <= 0) return { ...out, ok: true, code: 'E_ITEM_NO_NEED' };
    var left = need;
    for (var i = 0; i < (offers || []).length && i < 30; i++) {
      var o = offers[i];
      out.bestUnit = out.bestUnit == null ? o.value : out.bestUnit;
      var take = Math.min(left, o.supply);
      if (!(take > 0)) continue;
      out.tiers.push({ id: o.id, value: o.value, supply: o.supply, take: take, local: take * o.value });
      out.localCost += take * o.value;
      out.filled += take;
      left -= take;
      if (left <= 1e-9) break;
    }
    out.localCost = Math.round(out.localCost * 100000) / 100000;
    out.avgUnit = out.filled > 0 ? Math.round((out.localCost / out.filled) * 100000) / 100000 : null;
    out.ok = out.filled >= need - 1e-6;
    out.left = Math.max(0, need - out.filled);
    return out;
  }
  // 需求侧（Human 原话：「提前计算好吃的面包以及医疗包使用的前提下总共能有多少体力值，对应多少 Q1 面包，
  //   然后就买这个数量」）：体力池 → 训练次数 → 今日捐赠份数。Q1 面包在规格里能量 UNKNOWN，只当捐赠物，
  //   所以折算链是「体力 → 训练次数 → 捐赠份数（封顶 required）」，不拿 Q1 反推体力。
  async function donationNeedNow(opt) {
    opt = opt || {};
    var ov = null, gu = null, inv = null;
    try { var d = await apiRead('/training/overview', { method: 'GET' }); ov = (d && d.data) || {}; } catch (e) { ov = null; }
    try { gu = await apiGetUser(); } catch (e) { gu = null; }
    try { inv = opt.inv || await apiInventory(); } catch (e) { inv = null; }
    var eb = (gu && gu.energy_bars) || {};
    var n2 = function (a, b) { var v = Number(a != null ? a : b); return isFinite(v) ? v : null; };
    var energy = n2(ov && ov.energy, eb.energy);
    var maxE = n2(eb.max_energy, state.snapshot && state.snapshot.maxEnergy);
    var cost = n2(ov && ov.energy_cost, AUTO.TRAIN_MIN_ENERGY) || 10;
    var pool = energy == null ? 0 : energy;
    var eaten = 0;
    for (var q = 5; q >= 2; q--) {
      var per = breadEnergyOf(q);                       // Q5=50 Q4=40 Q3=30 Q2=20；Q1 故意缺席
      if (per == null) continue;
      var cnt = autoCountItem(inv, breadItemId(q));      // itemid = 品质 + 1（Q5→6）
      if (!cnt) continue;
      pool += cnt * per; eaten += cnt;
    }
    // 医疗包（item 48）实测「一次回满」：只按一个包、且只补到上限的缺口计入，多个包不叠加
    var medkits = autoCountItem(inv, AUTO.MEDIC_ITEMID) || 0;
    if (medkits > 0 && maxE != null && energy != null) pool += Math.max(0, maxE - Math.min(pool, maxE));
    var trains = Math.floor(pool / cost);
    var dItem = Number((cfg.p1 && cfg.p1.donationItemId) || AUTO.DONATE_ITEMID) || AUTO.DONATE_ITEMID;
    var chosen = (ov && ov.donation_options || []).filter(function (o) { return Number(o.item_id) === dItem; })[0] || null;
    var required = chosen ? Number(chosen.required) : null;
    if (!isFinite(required) || required <= 0) required = AUTO.DONATE_REQUIRED_DEFAULT;
    var donate = Math.min(trains, required);
    var availInOv = chosen ? Number(chosen.available) : null;  // overview 自报可用份数（训练门禁认这个字段）
    var haveOv = isFinite(availInOv) ? availInOv : null;
    var haveInv = autoCountItem(inv, dItem) || 0;              // 背包实数（两个字段口径不同，取大的那个，宁可不重复买）
    var have = haveOv != null ? Math.max(haveOv, haveInv) : haveInv;
    var buyQ1 = Math.max(0, donate - have);
    var out = {
      energy: energy, maxEnergy: maxE, energyCost: cost, foodsEaten: eaten, medkits: medkits,
      pool: Math.round(pool * 100) / 100, trains: trains, dailyRequired: required,
      donateNeed: donate, haveQ1: have, haveInv: haveInv, overviewAvailable: haveOv,
      buyQ1: Math.round(buyQ1 * 1000) / 1000, itemId: dItem
    };
    out.worthTrain = Math.min(out.buyQ1, BUY_GLOBAL.flyMinTrain);  // 飞行门槛：需求不足 10 次就按需求算
    out.note = '体力池 ' + out.pool + '（现 ' + (energy == null ? '?' : energy) + ' + 面包 ' + eaten + ' 个 + 医疗包 ' + medkits + ' 个）'
      + ' → 可练 ' + trains + ' 次 → 今日捐赠需 ' + donate + ' 份（required ' + required + '）· 已有 Q1 ' + have
      + '（背包 ' + haveInv + ' / overview ' + (haveOv == null ? '—' : haveOv) + '）⇒ 要买 ' + out.buyQ1;
    log('info', 'BUY', '采购需求：' + out.note);
    return out;
  }
  // 比价（升级版）：逐国算 货值(逐档) + 换汇(逐档) + 机票能耗，按「到手一件的总成本」排序
  // 选国：纯函数（无网络、无副作用），好让它能被脱网测试 —— 这是「本国也是假单」那条口径的唯一执行点。
  function buyGlobalChoose(rows, need, opt) {
    rows = rows || []; opt = opt || {};
    var homeRow = null;
    for (var h = 0; h < rows.length; h++) { if (rows[h] && !rows[h].blocked && rows[h].isHome && rows[h].itemFilled >= need) { homeRow = rows[h]; break; } }
    var homeUnit = (homeRow && homeRow.perUnitGold != null) ? homeRow.perUnitGold : null;
    var pick = null, pickPartial = null, pickWhy = '', skipLog = [];
    for (var m = 0; m < rows.length; m++) {
      var r = rows[m];
      if (r && r.blocked) { skipLog.push(r.name + ' 政治禁令(所属国→该国，已记 7 天)'); continue; }
      if (!pickPartial && r.itemFilled > 0) pickPartial = r;
      if (!(r.itemFilled >= need)) { skipLog.push(r.name + ' 供量不足 ' + r.itemFilled + '<' + need); continue; }
      if (!r.fxOk) { skipLog.push(r.name + ' 换汇凑不满'); continue; }
      if (r.isHome) { pick = r; pickWhy = '本国且最划算'; break; }
      var tripCost = Number(r.tripGold) || 0;
      var savings = (homeUnit != null && r.perUnitGold != null) ? (homeUnit - r.perUnitGold) * need : null;
      if (savings != null && savings <= 1e-9) { skipLog.push(r.name + ' 不比本国便宜（每件 ' + fmtNum(r.perUnitGold) + ' vs 本国 ' + fmtNum(homeUnit) + '）'); continue; }
      if (tripCost > 0 && savings != null && savings < tripCost) { skipLog.push(r.name + ' 只省 ' + fmtNum(savings) + ' G，付不起机票 ' + fmtNum(tripCost) + ' G'); continue; }
      pick = r; pickWhy = '跨国更划算' + (savings == null ? '（本国的货已被假单剔除，无从比价）' : '（省 ' + fmtNum(savings) + ' G）'); break;
    }
    return { homeRow: homeRow, pick: pick, pickPartial: pickPartial, pickWhy: pickWhy, skipLog: skipLog,
      chosen: pick || ((homeRow && !opt.forceFly) ? homeRow : null) || pickPartial };
  }
  async function buyGlobalScan(itemId, q, needUnits, opt) {
    opt = opt || {};
    var need = Number(needUnits);
    if (!isFinite(need) || need <= 0) need = 1;
    var key = [Number(itemId), Number(q), need].join(':');
    if (!opt.fresh && buyGlobalCache.res && buyGlobalCache.key === key && (Date.now() - buyGlobalCache.at) < BUY_GLOBAL.ttlMs) {
      return { ...buyGlobalCache.res, cached: true };
    }
    var cs = await xmCountries();
    if (!cs.length) return { ok: false, code: 'E_XM_NO_COUNTRIES' };
    var trip = tripGoldEstimate();
    var gold = null;
    try { var w = await readWalletNow(); gold = w && isFinite(Number(w['1'])) ? Number(w['1']) : null; } catch (e) { gold = null; }
    // 2026-12-10：本国 id 优先用 locInfo()（读页面/商店里的真实位置），state.snapshot 在刚开页时常常还是空的，
    //   空的时候「本国」根本认不出来 —— 真机就出现过 Poland 被判成「非本国」，比价基准整体失效。
    var homeCid = Number((locInfo() || {}).countryId || (state.snapshot && state.snapshot.countryId) || 0);
    var rows = [];
    var blockedMap = buyBlockedGet();
    // 单国建行：抽出来是为了「本国行缺失时能单独重试一次」——本国是比价基准，它掉了整张排名都不作数
    async function rowOf(c) {
      var mo = await xmOffersOf(c.id, itemId, q);
      if (!mo.ok || !mo.offers.length) return null;
        var curId = mo.curId || c.curId;
        var ic = itemCostOf(mo.offers, need);
        if (!(ic.filled > 0)) return null;
        var book = await fxBookRows(curId);
        var fc = book.rows && book.rows.length ? fxBookCostOf(book.rows, ic.localCost) : { ok: false, code: 'E_FX_NO_OFFER', costGold: null, filled: 0, tiers: [] };
        // 换汇凑不满 ⇒ 该国的「可行量」= 换汇能填多少本币对应能买的件数（按逐档货值反推）
        var affordUnits = ic.filled;
        if (!fc.ok && fc.costGold != null && ic.avgUnit) affordUnits = Math.min(ic.filled, Math.floor((fc.filled / (ic.localCost / ic.filled)) * 1000) / 1000);
        var itemGold = ic.localCost * (fc.avgRate != null ? fc.avgRate : (fxCache.rates[String(curId)] || 0));
        var exGold = fc.costGold == null ? null : fc.costGold;
        var tripGold = trip && trip.totalGold != null ? Number(trip.totalGold) : 0;
        var total = (exGold == null ? null : exGold + (ic.localCost * (fc.avgRate || 0)) + tripGold);
        return {
          id: c.id, name: c.name, curId: curId, curName: c.curName, isHome: c.id === homeCid,
          unitLocal: ic.bestUnit, supply: mo.supTotal, wantLocal: ic.localCost,
          itemTiers: ic.tiers.length, itemFilled: ic.filled, itemAvgUnit: ic.avgUnit,
          fxBookTiers: fc.tiers ? fc.tiers.length : 0, fxSeg: fc.segCount, fxSkipped: fc.skipped,
          fxCostGold: exGold, fxAvgRate: fc.avgRate, fxOk: !!fc.ok, fxLeft: fc.left,
          goldNeeded: total, goldHave: gold,
          affordable: total == null || gold == null ? null : gold >= total,
          perUnitGold: (total != null && ic.filled > 0) ? (total / ic.filled) : null,
          tripGold: tripGold,
          blocked: !!blockedMap[String(natIdOf()) + '|' + String(c.id)]
        };
    }
    for (var i = 0; i < cs.length; i += BUY_GLOBAL.scanConcurrency) {
      var slice = cs.slice(i, i + BUY_GLOBAL.scanConcurrency);
      var got = await Promise.all(slice.map(rowOf));
      for (var k = 0; k < got.length; k++) if (got[k]) rows.push(got[k]);
    }
    // 本国行缺失 ⇒ 单独重试一次（真机踩过：Poland 的 raw offers 有 9 张、itemCost ok，但并发扫描里整行消失，
    //   而本国是比价的基准，缺了它 savings 全变 null、「划不划算」就无从判断）
    if (homeCid && !rows.some(function (x) { return x.isHome; })) {
      var hc = null;
      for (var q2 = 0; q2 < cs.length; q2++) { if (Number(cs[q2].id) === homeCid) { hc = cs[q2]; break; } }
      if (hc) {
        var hrow = await rowOf(hc);
        if (hrow) { rows.push(hrow); log('info', 'BUY', '本国行首次缺失，单独重试后补上：' + hrow.name + ' ' + fmtNum(hrow.wantLocal) + ' ' + (hrow.curName || '')); }
        else log('warn', 'BUY', '本国行重试仍为空：' + hc.name + '（本轮比价缺基准）');
      }
    }
    rows.sort(function (a, b) {
      if (a.perUnitGold == null) return 1;
      if (b.perUnitGold == null) return -1;
      return a.perUnitGold - b.perUnitGold;
    });
    // 选国（2026-12-10 按用户口径改）：一律按「每件到手总成本」从低走高逐个判，本国也走同一条闸门。
    //   理由：本国报价同样可能是假单 —— 假单已在 itemCostOf/fxBookCostOf 里按「相邻档 50×」剔掉，
    //   剔完本国可能不剩货、也可能并不便宜；「本国有货就先买本国」会把这种情形硬买下来（用户原话：
    //   万一本国也是虚假报价呢）。判定顺序（排名第 1 → 第 N）：
    //     ① 供量不够 need、或换汇凑不满 ⇒ 跳过，看下一个（不划算就不考虑，直接去第二便宜的地方）
    //     ② 本国 ⇒ 直接落地（省机票）
    //     ③ 外国 ⇒ 得先算得过账：tripGold > 0 时要求「相对本国省下的钱 ≥ 机票」；
    //        tripGold == 0（机票能耗取不到）时按纯比价 —— 只要比本国每件便宜就算划算
    //   全部被跳过 ⇒ 本国够货就本国；否则退到「第一个能凑部分量的」并标 forced（缺货优先于省钱）
    //   抽成纯函数是为了能脱网做判别力测试（见 D.buy.choose）。
    var cho = buyGlobalChoose(rows, need, opt);
    var homeRow = cho.homeRow, pick = cho.pick, pickPartial = cho.pickPartial, pickWhy = cho.pickWhy, skipLog = cho.skipLog;
    var chosen = cho.chosen;
    var res = {
      ok: !!rows.length, itemId: Number(itemId), q: Number(q), need: need, at: Date.now(),
      rows: rows, pick: pick, pickPartial: pickPartial, chosen: chosen,
      homeRow: homeRow, homeHasEnough: !!homeRow,
      trip: trip, goldHave: gold,
      flyWorthTrain: null, note: ''
    };
    if (chosen) {
      // 飞行门槛：这次能买到的量对应多少次训练（食物按 10×quality 体力折，Q1 面包按 1 份 = 1 次训练）
      var energyPerUnit = (Number(itemId) === 2) ? (breadEnergyOf(q) != null ? breadEnergyOf(q) : AUTO.TRAIN_MIN_ENERGY) : null;
      var trains = energyPerUnit ? Math.floor((chosen.itemFilled * energyPerUnit) / (AUTO.TRAIN_MIN_ENERGY || 10)) : chosen.itemFilled;
      res.flyWorthTrain = trains;
      res.worthTrain = Math.min(need, BUY_GLOBAL.flyMinTrain);
      res.canFly = chosen.isHome ? false : (chosen.itemFilled >= 1 && trains >= res.worthTrain);
      res.buyLocal = !!chosen.isHome;
      res.flyWhy = pickWhy;
      res.skipped = skipLog.slice(0, 8);
      res.code = chosen.isHome ? (pick ? 'E_BUY_HOME_BEST' : (homeRow ? 'E_BUY_HOME_ENOUGH' : 'E_BUY_HOME_PARTIAL'))
        : (pick ? 'E_BUY_FOREIGN_BEST' : 'E_BUY_FORCED');
      res.note = chosen.name + '（排名 ' + (rows.indexOf(chosen) + 1) + '/' + rows.length + '，' + (pickWhy || '兜底') + '）：'
        + '逐档货值 ' + fmtNum(chosen.wantLocal) + ' ' + (chosen.curName || '本币')
        + ' · 换汇 ' + (chosen.fxCostGold == null ? '?' : fmtNum(chosen.fxCostGold)) + ' G（' + chosen.fxBookTiers + ' 档，跳过 ' + chosen.fxSkipped + ' 张假单）'
        + ' · 机票能耗 ' + fmtNum(chosen.tripGold) + ' G ⇒ 共 ' + (chosen.goldNeeded == null ? '?' : fmtNum(chosen.goldNeeded)) + ' G'
        + '（有 ' + fmtNum(gold) + '）· 折 ' + (chosen.perUnitGold == null ? '?' : fmtNum(chosen.perUnitGold)) + ' G/件 · 够 ' + trains + ' 次训练'
        + (chosen.isHome ? ' ⇒ 就地买' : (res.canFly ? ' ⇒ 飞' : ' ⇒ 不飞（量不够摊机票）'))
        + (skipLog.length ? '｜被跳过：' + skipLog.slice(0, 4).join('；') : '');
      log(res.canFly || chosen.isHome ? 'ok' : 'info', 'BUY', '全球采购选国 ' + res.note);
    } else {
      res.note = '没有任何国家有货';
      log('warn', 'BUY', '全球采购：' + res.note);
    }
    buyGlobalCache = { at: Date.now(), key: key, res: res };
    scheduleRender();
    return res;
  }
  // 逐张 offer 下单（走 P2X 执行器：深度闸门 + 写前重取 + 幂等 + 406 全停）
  async function marketBuyOffers(itemId, q, want, opt) {
    opt = opt || {};
    var left = Number(want);
    var res = { ok: false, want: Number(want), done: 0, offers: [], codes: [], embargo: false };
    if (!(left > 0)) return { ...res, ok: true, code: 'E_BUY_NO_WANT' };
    var mo = await xmOffersOf(Number(opt.countryId) || Number((state.snapshot && state.snapshot.countryId) || 0), itemId, q);
    if (!mo.ok || !mo.offers.length) return { ...res, code: 'E_BUY_NO_OFFER' };
    var n = 0;
    for (var i = 0; i < mo.offers.length && n < BUY_GLOBAL.maxBuysPerFly && left > 1e-9; i++) {
      var o = mo.offers[i];
      var take = Math.floor(Math.min(left, o.supply) * 1000) / 1000;
      if (!(take > 0)) continue;
      var pre = null;
      try { var w0 = await readWalletNow(); pre = w0 && isFinite(Number(w0[String(mo.curId)])) ? Number(w0[String(mo.curId)]) : null; } catch (e0) { pre = null; }
      var r = await P2X.buy({ offerId: o.id, amount: take, type: 'food', quality: String(q), itemId: Number(itemId), rate: o.value, preBalance: pre });
      n++;
      res.offers.push({ id: o.id, value: o.value, take: take, ok: !!r.ok, dryRun: !!r.dryRun, code: r.code || null, reason: r.reason || null });
      if (r.dryRun) { res.dryRun = true; res.dryRunBody = r.body || null; break; }   // 预览只走第一张就去报告，别把 9 张都"试"一遍
      if (r.ok && !r.dryRun) { res.done += take; left -= take; }
      else if (r.code === 'PAUSED_406' || r.code === 'MASTER_OFF') { res.codes.push(r.code); break; }   // 406/总开关：立刻停手，别继续撞
      else res.codes.push(r.code || 'E_BUY_ONE');
      if (r.ok) await autoSleep(AUTO.STEP_MS || 600);
    }
    res.done = Math.round(res.done * 1000) / 1000;
    res.embargo = res.offers.some(function (x) { return /embargo/i.test(String((x && x.reason) || '')); });
    res.ok = res.done >= Number(want) - 1e-6;
    res.code = res.dryRun ? 'E_BUY_DRYRUN' : (res.ok ? 'E_BUY_OK' : (res.done > 0 ? 'E_BUY_PARTIAL' : (res.codes[0] || 'E_BUY_FAILED')));
    if (res.dryRun) res.ok = false;   // 预览不当成功
    log(res.ok ? 'ok' : 'warn', 'BUY', '下单收尾：买到 ' + fmtNum(res.done) + '/' + want + ' 件（' + res.offers.length + ' 张 offer 试过）' + (res.codes.length ? ' · 码 ' + res.codes.join('/') : ''));
    return res;
  }
  // 一条龙：比价 → 飞 → 逐档换汇 → 逐张下单 → 回读
  async function buyGlobalFly(itemId, q, needUnits, opt) {
    opt = opt || {};
    var need = Number(needUnits);
    if (!isFinite(need) || need <= 0) need = 1;
    var scan = opt.scan || await buyGlobalScan(itemId, q, need, { fresh: !!opt.fresh });
    if (!scan.chosen) return { ok: false, code: scan.code || 'E_BUY_NO_CHOICE', scan: scan };
    if (scan.buyLocal !== true && scan.canFly === false && !opt.force) return { ok: false, code: 'E_BUY_NOT_WORTH_FLY', scan: scan, note: scan.note };
    var c = scan.chosen;
    var here = Number((locInfo() || {}).countryId || (state.snapshot && state.snapshot.countryId) || 0);
    var out = { ok: false, steps: [], scan: scan, country: c.name, countryId: c.id };
    // ① 飞（不在那儿才飞；机票档按 cfg.p1.ticketQMin，tripPlanFor 已算过）
    if (here !== c.id) {
      var tp = await travelPlanTo(c.id);
      // 2026-12-10：区间里没票 / 只剩低 Q 票时 plan 会报 E_TICKET_ONLY_LOWQ（低 Q 票耗能 40%/30%，不值得用），
      //   原实现直接 return —— 跨国路径因此从来没跑通过（真机第一次飞俄罗斯就撞上这条）。
      //   补一条：设置里勾了「自动买机票」就先买 1 张（courierBuyTickets 会做全球比价 + 必要时飞过去买），
      //   买到了再重算 plan；没勾就如实报 E_TICKET_BUY_OFF。
      if (!tp.ok && /^E_TICKET_|^E_TRAVEL_NO_TICKET/.test(String(tp.code || ''))) {
        var tbuy = await courierBuyTickets(1, null, { destCountry: c.id });
        out.steps.push({ step: 'ticket', ok: !!tbuy.ok, code: tbuy.code, where: tbuy.where || null, note: tbuy.note || null });
        if (tbuy.ok) { ticketInvCache = { at: 0, map: null }; try { tp = await travelPlanTo(c.id); } catch (e2) { } }
      }
      if (!tp.ok || !tp.region || !tp.region.id) return { ...out, code: tp.code || 'E_TRAVEL_PLAN_FAIL', note: tp.note || '' };
      var tr = await travelTo(tp.region.id, tp.ticket && tp.ticket.q);
      out.steps.push({ step: 'travel', ok: tr.ok, code: tr.code, region: tp.region.name });
      if (!tr.ok) return { ...out, code: tr.code || 'E_TRAVEL_FAIL' };
      await autoSleep(1200);                          // 到岸后等快照稳定再读币种
    } else {
      out.steps.push({ step: 'travel', ok: true, code: 'E_TRAVEL_SKIP_ALREADY_THERE' });
    }
    // ② 复核（飞完价可能变了：重新读一次该国该档）
    var mo = await xmOffersOf(c.id, itemId, q);
    if (!mo.ok || !mo.offers.length) return { ...out, code: 'E_BUY_OFFER_GONE', note: '飞到之后该货已没了' };
    var curb = Number(mo.curId || c.curId);
    var ic = itemCostOf(mo.offers, need);
    out.steps.push({ step: 'recheck', ok: true, unit: ic.bestUnit, localCost: ic.localCost, filled: ic.filled, curId: curb });
    // ③ 逐档换汇（只用本币缺口，金币不够就少换）
    var have = null;
    try { var w = await readWalletNow(); have = w && isFinite(Number(w[String(curb)])) ? Number(w[String(curb)]) : 0; } catch (e) { have = 0; }
    var gap = Math.max(0, Math.round((ic.localCost - have) * 1000) / 1000);
    var fx = { ok: true, code: 'E_FX_SKIP_ENOUGH_LOCAL', gotLocal: 0, spentGold: 0 };
    if (gap > 0) fx = await fxAcquireLocalTiers(curb, gap, { fresh: true });
    out.steps.push({ step: 'fx', ok: !!fx.ok, code: fx.code, gap: gap, gotLocal: fx.gotLocal, spentGold: fx.spentGold, tiers: (fx.tiers || []).length });
    var gotLocal = Math.max(0, (have || 0) + (fx.gotLocal || 0));
    // ④ 钱只够买一部分 ⇒ 按钱封顶：能买几件买几件（Human：「钱不够就只买能买得起的数量」）
    var buyQty = ic.filled;
    if (ic.avgUnit && gotLocal / ic.avgUnit < buyQty) buyQty = Math.floor((gotLocal / ic.avgUnit) * 1000) / 1000;
    buyQty = Math.min(buyQty, need);
    if (!(buyQty > 0)) return { ...out, code: 'E_BUY_MONEY_SHORT', note: '换完本币也凑不够一件，放弃' };
    var buy = await marketBuyOffers(itemId, q, buyQty, { countryId: c.id });
    out.steps.push({ step: 'buy', ok: !!buy.ok, code: buy.code, done: buy.done, want: buyQty, offers: buy.offers });
    // ⑤ 回读
    var after = null;
    try { var w2 = await readWalletNow(); after = w2; } catch (e) { after = null; }
    var inv2 = null;
    try { var inv = await apiInventory(); inv2 = inv; } catch (e) { inv2 = null; }
    out.steps.push({ step: 'readback', wallet: after ? { gold: after['1'], local: after[String(curb)] } : null, inv: !!inv2 });
    if (buy.embargo) {
      // 禁运：票和换汇已经花掉，货一件没拿到 ⇒ 拉黑该国 6 小时，让下次比价直接跳过它（不再白飞）
      buyBlockedSet(c.id);
      out.steps.push({ step: 'embargo', ok: false, code: 'E_BUY_EMBARGO', countryId: c.id });
      out.ok = false;
      out.code = 'E_BUY_EMBARGO';
      out.bought = buy.done;
      out.note = (scan.buyLocal ? '就地买 ' + c.name : '飞 ' + c.name) + '：下单被政治禁令拦下（所属国 '
        + (state.natId || '?') + ' → ' + c.name + '，机票/换汇已花掉），已按该配对记 7 天不再飞';
      log('warn', 'BUY', '全球采购：' + out.note);
      return out;
    }
    out.ok = !!buy.ok;
    out.code = buy.ok ? 'E_BUY_FLY_OK' : (buy.code || 'E_BUY_FLY_PARTIAL');
    out.bought = buy.done;
    out.note = (scan.buyLocal ? '就地买 ' + c.name : '飞 ' + c.name) + '：换汇 ' + fmtNum(fx.spentGold || 0) + ' G（' + ((fx.tiers || []).length) + ' 档）→ 下单 ' + fmtNum(buy.done) + ' 件'
      + (buy.dryRun ? '（dry-run：只预览，没真发下单）' : '')
      + (out.ok ? '' : '（未达标）');
    log(out.ok ? 'ok' : 'warn', 'BUY', '全球采购一条龙：' + out.note);
    return out;
  }
  function buyGlobalReport(r) {
    if (!r || !r.ok) return '没比成：' + (r && r.code || '?');
    var lines = ['全球采购：item=' + r.itemId + ' Q' + r.q + ' 需 ' + r.need + ' 件 · 金币 ' + fmtNum(r.goldHave) + ' · 机票能耗 ' + fmtNum(r.tripGold) + ' G'];
    for (var i = 0; i < Math.min(r.rows.length, 8); i++) {
      var x = r.rows[i];
      lines.push((i + 1) + '. ' + x.name + '（' + x.curName + '）单价 ' + fmtNum(x.unitLocal) + ' 本币 · 货值 ' + fmtNum(x.wantLocal)
        + ' · 换汇 ' + (x.fxCostGold == null ? '?' : fmtNum(x.fxCostGold)) + ' G / ' + x.fxBookTiers + ' 档（跳 ' + x.fxSkipped + '）'
        + ' · 合计 ' + (x.goldNeeded == null ? '?' : fmtNum(x.goldNeeded)) + ' G · ' + (x.perUnitGold == null ? '?' : fmtNum(x.perUnitGold)) + ' G/件'
        + (x.isHome ? ' [本国]' : ''));
    }
    if (r.chosen) lines.push('→ 选 ' + r.chosen.name + (r.canFly ? ' ⇒ 飞' : ' ⇒ 不飞') + '（' + r.note + '）');
    return lines.join('\n');
  }

  // 每能量最便宜的有货面包档（Q5 常无货 → 退 Q4/Q3/Q2/Q1；能量 = 10×quality）
  async function energyPerGoldUnit(countryId, curId) {
    var best = null, bestQ = null;
    for (var q = 5; q >= 1; q--) {
      var mo = await xmMinOffer(countryId, 2, q);
      if (!mo.best || mo.best.value == null) continue;
      var cur = mo.best.curId || curId;
      // 2026-12-10 真机：原来只用 fxRateFor()（/market/coin/get + transaction=SELL）拿汇率，实测 RUB/PLN/IDR
      //   在 SELL 侧经常没有挂单或被打成可疑 ⇒ rate=null ⇒ energyGold 恒 null ⇒ **所有档位的体力成本都算成 0**，
      //   于是 Q1 票（40% 体力）看起来和 Q5 票一样便宜。这里改成走「真正花钱那条路」的 BUY 盘：
      //   fxBookRows + fxBookCostOf 算「换到这块面包的本币要烧多少 G」，退不到才回退 fxRateFor。
      var rate = null;
      try {
        var bk = await fxBookRows(cur);
        if (bk && bk.rows && bk.rows.length) {
          var cc = fxBookCostOf(bk.rows, Number(mo.best.value));
          if (cc && cc.avgRate != null) rate = Number(cc.avgRate);
          else if (bk.rows[0] && bk.rows[0].rate != null) rate = Number(bk.rows[0].rate);
        }
      } catch (e) { rate = null; }
      if (rate == null) rate = await fxRateFor(cur);
      if (rate == null) continue;
      var perE = (Number(mo.best.value) * rate) / (10 * q);
      if (best == null || perE < best) { best = perE; bestQ = q; }
    }
    return best == null ? null : { perE: best, q: bestQ };
  }
  // 2026-12-06：仓库里已有的机票要先算进来（领的 10 张 Q5 票不用再买，票价 0）
  var ticketInvCache = { at: 0, map: null };
  async function ticketInvCount(force) {
    if (!force && ticketInvCache.map && Date.now() - ticketInvCache.at < 120000) return ticketInvCache.map;
    var map = {};
    try {
      var inv = await apiInventory();
      var tks = inv.tickets || [];
      for (var i = 0; i < tks.length; i++) { var q = Number(tks[i].quality); map[q] = (map[q] || 0) + (Number(tks[i].amount) || 0); }
    } catch (e) { }
    ticketInvCache = { at: Date.now(), map: map };
    return map;
  }

  // 机票选档（2026-12-06 Human：只在 Q5/Q4/Q3 里选，Q1/Q2 耗体力太狠；仓库没票时本国买一张也要算）
  // 2026-12-06 Human：机票按「当前市场同档最低价」计价 —— 仓库里的票也是钱买的（或等值掉落的）
  //   以前硬编码 xmMinOffer(countryId, 14, q)：item 14 只有 Q1，Q2–Q5 永远查不到价 ⇒ 高价档一律算成 null。
  //   这里改成按「品名含 ticket + 同 quality」在市场里取最低价，只读一次全量挂单，1 分钟缓存。
  var ticketMktCache = {};
  async function ticketMktMap(countryId) {
    var cid = Number(countryId);
    var key = cid ? String(cid) : 'cur';
    var now = Date.now();
    var c0 = ticketMktCache[key];
    if (c0 && (now - c0.at) < 60000) return c0.map;
    var body = cid ? ('countryid=' + encodeURIComponent(String(cid)) + '&limit=500') : 'limit=500';
    var resp = await rawFetch(API + '/market/get', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body
    });
    var j = await resp.json();
    var offers = (j && j.data && j.data.offers) || [];
    var map = {};
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i] || {};
      var nm = String(o.name || (o.item && o.item.name) || '');
      if (!/ticket/i.test(nm)) continue;
      var qq = Number(o.quality != null ? o.quality : (o.item && o.item.quality));
      var v = Number(o.value);
      if (!isFinite(qq) || qq <= 0 || !isFinite(v) || v <= 0) continue;
      var curId = (o.currency && Number(o.currency.id)) || null;
      if (!map[qq] || v < map[qq].value) map[qq] = { value: v, curId: curId, offerId: String(o.id) };
    }
    ticketMktCache[key] = { at: now, map: map };
    return map;
  }
  async function tripPlanFor(countryId, curId) {
    var maxE = Number(state.snapshot && state.snapshot.maxEnergy) || 600;
    var eg = countryId ? await energyPerGoldUnit(countryId, curId) : null;
    var rows = [];
    var bestRow = null;
    var qs = parseTicketQs();
    var invTk = null;
    try { invTk = await ticketInvCount(); } catch (e) { invTk = null; }
    for (var i = 0; i < qs.length; i++) {
      var q = qs[i];
      var pct = TICKET_ENERGY_PCT[q] != null ? TICKET_ENERGY_PCT[q] : 0;
      var energy = maxE * pct;
      var energyGold = eg ? eg.perE * energy : null;
      var ticketGold = null, ticketLocal = null, stock = 0, ticketFromStock = false, ticketEst = null;
      if (invTk && Number(invTk[q]) > 0) {
        // 2026-12-06 Human：仓库里的票不是 0 成本 —— 按当前市场同档最低价计（机会成本），
        //   兑换码送的 / 升级掉落的都一样。查不到同档价时退而用「任意档最低价」当代理，并在行里标 proxy。
        stock = Number(invTk[q]);
        ticketFromStock = true;
        // 2026-12-10 修：原来只用**目的国**的票市来给「手上已有的票」估值。真机现状是目的国（俄罗斯）
        //   根本没有机票挂单 ⇒ band 与代理价都算不出来 ⇒ ticketGold=null ⇒ 这一档不算候选 ⇒ plan 继续
        //   报 E_TICKET_ONLY_LOWQ —— 于是「已经买好票、站也在机场」却永远飞不出去（跨国路径从没跑通过的真因）。
        //   现在改成：先按「人当前所在国」的票市估值（那里才有挂单），再退目的国，两边都取不到价就按
        //   沉没成本记 0 G 并标 sunk（票已经付过钱，这一趟不再额外掏金币）。
        var hereId = Number((locInfo() || {}).countryId) || null;
        var tm = null;
        try { tm = await ticketMktMap(hereId || countryId); } catch (e) { tm = null; }
        var band = (tm && tm[q]) ? Number(tm[q].value) : null;
        var bandCur = (tm && tm[q] && tm[q].curId) ? tm[q].curId : curId;
        if (band == null) {
          var lowest = null, lowestCur = curId;
          for (var tq in (tm || {})) {
            if (!Object.prototype.hasOwnProperty.call(tm, tq)) continue;
            var cv = Number(tm[tq].value);
            if (!isFinite(cv)) continue;
            if (lowest == null || cv < lowest) { lowest = cv; lowestCur = tm[tq].curId || curId; }
          }
          if (lowest != null) { band = lowest; bandCur = lowestCur; ticketEst = 'proxy'; }
        }
        if (band == null && hereId && countryId && String(hereId) !== String(countryId)) {
          var tm2 = null;
          try { tm2 = await ticketMktMap(countryId); } catch (e) { tm2 = null; }
          var b2 = (tm2 && tm2[q]) ? Number(tm2[q].value) : null;
          var c2 = (tm2 && tm2[q] && tm2[q].curId) ? tm2[q].curId : curId;
          if (b2 == null && tm2) {
            var lo2 = null, lo2cur = curId;
            for (var tq2 in tm2) {
              if (!Object.prototype.hasOwnProperty.call(tm2, tq2)) continue;
              var cv2 = Number(tm2[tq2].value);
              if (!isFinite(cv2)) continue;
              if (lo2 == null || cv2 < lo2) { lo2 = cv2; lo2cur = tm2[tq2].curId || curId; }
            }
            if (lo2 != null) { b2 = lo2; c2 = lo2cur; ticketEst = 'proxy-dest'; }
          }
          if (b2 != null) { band = b2; bandCur = c2; }
        }
        if (band != null) {
          ticketLocal = band;
          var tRate = await fxRateFor(bandCur);
          ticketGold = (tRate != null && isFinite(Number(tRate))) ? band * Number(tRate) : null;
        }
        if (ticketGold == null) { ticketLocal = null; ticketGold = 0; ticketEst = ticketEst || 'sunk'; }
      }
      else if (countryId) {
        // 2026-12-06：按 quality 查（ticketMktMap 已按品名+quality 归好类），不再写死 item_id=14
        var tmx = null;
        try { tmx = await ticketMktMap(countryId); } catch (e) { tmx = null; }
        var mrow = (tmx && tmx[q]) ? tmx[q] : null;
        if (mrow && isFinite(Number(mrow.value))) {
          var rate2 = await fxRateFor(mrow.curId || curId);
          if (rate2 != null) { ticketGold = Number(mrow.value) * Number(rate2); ticketLocal = Number(mrow.value); }
          stock = 1;
        }
      }
      // 2026-12-06：票价没拿到就不算总价（否则「没票的档」会只剩能量成本，看着最便宜，其实飞不了）
      var total = (ticketGold != null) ? (Number(ticketGold) + Number(energyGold || 0)) : null;
      var row = { q: q, pct: pct, energy: energy, energyGold: energyGold, ticketLocal: ticketLocal, ticketGold: ticketGold, stock: stock, totalGold: total, ticketFromStock: ticketFromStock, ticketEst: ticketEst, available: (total != null) };
      rows.push(row);
      // 只有票价真拿到了才算候选：Q5 的 pct=0 会让 total 变成 0，看着最便宜但其实是没货
      if (ticketGold != null && total != null && (bestRow == null || total < bestRow.totalGold)) bestRow = row;
    }
    if (!bestRow) {
      // 真机：本国市场常常只有 Q1 票（868 张 @0.2 PLN）。Q1 耗 40% 上限能量，按 Human 口径"完全不划算"，
      // 但不藏数字：把它的总成本也算出来，让面板能说"只剩 Q1，飞一趟 ≈ X G，要不要飞由比价定"。
      var lowQ = null;
      for (var lq = 1; lq <= 2; lq++) {
        var tmL = null;
        try { tmL = countryId ? await ticketMktMap(countryId) : null; } catch (e) { tmL = null; }
        var m2 = (tmL && tmL[lq]) ? tmL[lq] : null;
        if (!m2 || !isFinite(Number(m2.value))) continue;
        var rt2 = await fxRateFor(m2.curId || curId);
        if (rt2 == null) continue;
        var pct2 = TICKET_ENERGY_PCT[lq] != null ? TICKET_ENERGY_PCT[lq] : 0;
        var e2 = maxE * pct2;
        var eg2 = eg ? eg.perE * e2 : null;
        var tk2 = Number(m2.value) * Number(rt2);
        lowQ = { q: lq, pct: pct2, energy: e2, energyGold: eg2, ticketGold: tk2, ticketLocal: Number(m2.value), stock: 1, totalGold: tk2 + (eg2 || 0), notRecommended: true };
        break;
      }
      var resLow = { ok: false, code: 'E_TICKET_ONLY_LOWQ', q: 5, pct: TICKET_ENERGY_PCT[5] || 0, energy: 0, energyGold: null, ticketGold: null, totalGold: null, energyQ: eg ? eg.q : null, options: rows, lowQ: lowQ };
      return resLow;
    }
    var res = bestRow ? { ok: true, q: bestRow.q, pct: bestRow.pct, energy: bestRow.energy, energyGold: bestRow.energyGold, ticketGold: bestRow.ticketGold, totalGold: bestRow.totalGold, energyQ: eg ? eg.q : null, options: rows }
      : { ok: false, code: eg ? 'E_TICKET_NO_STOCK' : 'E_TICKET_NO_ENERGY_PRICE', q: qs[0], pct: TICKET_ENERGY_PCT[qs[0]] || 0, energy: 0, energyGold: null, ticketGold: null, totalGold: null, energyQ: eg ? eg.q : null, options: rows };
    return res;
  }
  // 实时比价：玩家市场随时在变 —— fresh=true 时清掉汇率与国家表缓存，每次都重拉
  async function xmCompareFresh(itemId, q, need) { return xmCompare(itemId, q, need, true); }
  // 买之前复核：飞到那边时货可能已经被别人买走，这里重新拉一次该国盘口再决定
  async function xmVerifyBeforeBuy(countryId, itemId, q, need) {
    var need2 = Number(need) || 0;
    var mo = await xmMinOffer(countryId, itemId, q);
    if (!mo.best) return { ok: false, code: 'E_XM_STOCK_VANISHED', supply: 0, need: need2 };
    if (need2 > 0 && mo.supply < need2) return { ok: false, code: 'E_XM_STOCK_SHORT', supply: mo.supply, need: need2, offerId: mo.best.id, unitLocal: mo.best.value };
    return { ok: true, supply: mo.supply, need: need2, offerId: mo.best.id, unitLocal: mo.best.value, curId: mo.best.curId };
  }
  // ───── 任务 / 新手引导 / 每日任务（2026-12-06 Human）─────
  //   接口（真机探明）：GET /quests/paths → {paths:[{quests:[{id,type,value,reward:{type,value,data,description},is_unlocked,is_completed,reward_claimed,progress}]}]}
  //   领奖：POST /quests/claim-reward form quest_id=<id>；教程：POST /tutorial/step form step=<步名>（步名未取全）
  async function questScan(claimWorthy) {
    // 2026-12-06 Human：比价要拉几十国，扫的时候得让面板看得见在干活
    state.questScanning = true;
    try {
      var resp = await rawFetch(API + '/quests/paths', {
        method: 'GET', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
      });
      var j = await resp.json();
      var paths = (j && j.data && Array.isArray(j.data.paths)) ? j.data.paths : [];
      var rows = [];
      for (var pi = 0; pi < paths.length; pi++) {
        var qs = (paths[pi].quests || []);
        for (var qi = 0; qi < qs.length; qi++) {
          var q = qs[qi];
          var pr = q.progress || {};
          rows.push({
            id: q.id, path: paths[pi].name, name: q.name, type: q.type,
            done: q.is_completed === true || pr.completed === true || (Number(pr.required) > 0 && Number(pr.current) >= Number(pr.required)), claimed: q.reward_claimed === true, unlocked: q.is_unlocked !== false,
            need: q.progress ? (pr.required + '/' + pr.current) : '',
            req: (pr.required == null) ? null : Number(pr.required),
            cur: (pr.current == null) ? 0 : Number(pr.current),
            reward: q.reward || null,
            value: (q.reward && q.reward.value != null) ? Number(q.reward.value) : null,
            rtype: (q.reward && q.reward.type) ? String(q.reward.type) : '',
            rdata: (q.reward && q.reward.data != null) ? String(q.reward.data) : '',
            desc: (q.reward && q.reward.description) ? String(q.reward.description) : ''
          });
        }
      }
      // 2026-12-06 Human：领过之后面板还挂「待领」——服务端对每日任务一直回 reward_claimed:false，
      // 光看服务端字段永远刷不掉。所以本地台账（今天试领成功过的 id）必须参与「待领」判定。
      var qcKey = 'ecl:v1:qc:' + new Date().toISOString().slice(0, 10);
      var qcDone = [];
      try { qcDone = JSON.parse(localStorage.getItem(qcKey) || '[]') || []; } catch (e) { qcDone = []; }
      var claimable = rows.filter(function (x) { return x.done && !x.claimed && x.unlocked && qcDone.indexOf(String(x.id)) < 0; });
      var goldEach = await energyPerGoldUnit((state.snapshot && state.snapshot.countryId) || 18, 17);
      // 奖励估值：食物按 item 2 的金币价 × 数量；金币直接计；其它只记描述
      var gp = goldEach ? null : null;
      var worthRows = [];
      for (var ci = 0; ci < claimable.length; ci++) {
        var c = claimable[ci], rw = c.reward;
        var est = null, note = '';
        if (rw && String(rw.type) === 'item' && String(rw.data) === '2') {
          var q1 = await xmMinOffer((state.snapshot && state.snapshot.countryId) || 18, 2, 1);
          var rt = q1.best ? await fxRateFor(q1.best.curId || 17) : null;
          if (q1.best && rt != null) { est = Number(rw.value) * Number(q1.best.value) * rt; note = String(rw.value) + 'x Q1 面包（折金）'; }
        } else if (rw && String(rw.type) === 'gold') { est = Number(rw.value); note = '金币 ' + rw.value; }
        else if (rw) { note = String(rw.description || rw.type || ''); }
        worthRows.push({ id: c.id, name: c.name, est: est, note: note });
      }
      // 未完成的任务：值不值得做 = 奖励估值 ÷ 还差几次。完成的那条直接进 worth（先领）。
      var gNow = goldEach;
      // 1 次训练 = 2 XP ≈ 10 能量；能量按本地 Q1 面包折金（真机 0.0214 G/次）⇒ 1 XP ≈ 0.0107 G
      var XP_GOLD = 0.0107;
      var gNow = goldEach;
      // 2026-12-06 Human 一：任务是一条线一条线往下走的（每条 Path 同时只有一个 is_unlocked），不能跳着做
      // ⇒ 不再按「奖励/次数」排序，而是每条 Path 取 order 最小的那条未完成任务当"下一步"。
      // 2026-12-06 Human 二：政治线一律不做（容易暴露小号）。
      // 2026-12-06 Human 三：要出国的任务，把一趟机票 + 能量折金算进成本，再和奖励比。
      var XP_GOLD = 0.0107;   // 1 次训练 = 2 XP ≈ 10 能量 ≈ 0.0214 G（Q1 面包口径）
      var ABROAD_TYPES = ['BUY_FOREIGN_COMPANY', 'SELL_ITEMS_FOREIGN_MARKET', 'WORK_AS_MANAGER'];
      function estGold(x) {
        if (x.rtype === 'item' && x.rdata === '2' && x.value != null && gNow != null) return x.value * gNow;
        if (x.rtype === 'gold' && x.value != null) return x.value;
        if (/experience/i.test(x.rtype) && x.value != null) return x.value * XP_GOLD;
        return null;
      }
      function isPoliticalPath(p) {
        var c = String((p && p.category) || '').toUpperCase();
        var n = String((p && p.name) || '');
        return c === 'POLITICAL' || /political|政治/i.test(n);
      }
      var pathsInfo = [];
      var skippedPolitical = 0;
      for (var pp = 0; pp < paths.length; pp++) {
        var pth = paths[pp];
        var list = (pth.quests || []).slice().sort(function (a, b) { return (Number(a.order) || 0) - (Number(b.order) || 0); });
        var nextQ = null, doneN = 0, unclaimedN = 0;
        for (var li = 0; li < list.length; li++) {
          if (list[li].is_completed === true) { doneN++; if (list[li].reward_claimed !== true) unclaimedN++; continue; }
          if (!nextQ) nextQ = list[li];
        }
        var pol = isPoliticalPath(pth);
        if (pol) skippedPolitical += (list.length - doneN);
        var nrow = null;
        if (nextQ && nextQ.id != null) {
          var pr2 = nextQ.progress || {};
          var need2 = (pr2.required == null) ? null : Math.max(1, Number(pr2.required) - (Number(pr2.current) || 0));
          nrow = {
            path: pth.name, cat: String(pth.category || ''), political: pol,
            id: nextQ.id, order: nextQ.order, name: nextQ.name, type: String(nextQ.type || ''),
            value: (nextQ.value == null ? null : Number(nextQ.value)),
            data2: (nextQ.data2 == null ? null : String(nextQ.data2)),
            url: nextQ.action_url || null, cur: Number(pr2.current) || 0,
            req: (pr2.required == null ? null : Number(pr2.required)), need: need2,
            desc: (nextQ.reward && nextQ.reward.description) || '',
            est: estGold({
              rtype: (nextQ.reward && nextQ.reward.type) ? String(nextQ.reward.type) : '',
              rdata: (nextQ.reward && nextQ.reward.data != null) ? String(nextQ.reward.data) : '',
              value: (nextQ.reward && nextQ.reward.value != null) ? Number(nextQ.reward.value) : null
            }),
            abroad: (ABROAD_TYPES.indexOf(String(nextQ.type)) >= 0) || /foreign|abroad/i.test(String(nextQ.name || ''))
          };
        }
        pathsInfo.push({ id: pth.id, name: pth.name, cat: String(pth.category || ''), political: pol, total: list.length, done: doneN, unclaimed: unclaimedN, next: nrow });
      }
      var nextAll = pathsInfo.filter(function (p) { return !p.political && p.next; });
      var nextSteps = nextAll.slice();
      var travelGold = null;
      if (nextSteps.some(function (p) { return p.next.abroad; })) {
        try {
          var tp = await tripPlanFor((state.snapshot && state.snapshot.countryId) || 18, 17);
          travelGold = (tp && tp.ok && tp.totalGold != null) ? tp.totalGold : ((tp && tp.lowQ && tp.lowQ.totalGold != null) ? tp.lowQ.totalGold : null);
        } catch (e4) { }
      }
      // 2026-12-06 Human：两种走法 ——「全走任务」按线顺序都做；「按脚本计算」只做性价比高的
      //   性价比 = 净值 ÷ 还差几次；净值为负（跑一趟的机票+能量比奖励还贵）的直接不进执行清单
      var qMode = (cfg.ui && cfg.ui.questMode) === 'all' ? 'all' : 'calc';
      nextAll.forEach(function (p) {
        var n = p.next;
        n.abroadGold = n.abroad ? (travelGold == null ? null : travelGold) : 0;
        n.net = (n.est == null) ? null : (n.est - (n.abroadGold || 0));
        n.score = (n.net == null) ? null : (n.net / Math.max(1, n.need == null ? 1 : n.need));
      });
      var skippedList = [];
      if (qMode === 'calc') {
        var cand = [];
        nextAll.forEach(function (p) {
          var n = p.next;
          if (n.score != null && n.score > 0) { cand.push(p); return; }
          skippedList.push(String(p.name).replace(/\s*Path$/i, '') + ' #' + n.id + (n.score == null ? '（算不出净值）' : (n.net == null || !isFinite(Number(n.net)) ? '（净值算不出）' : '（净值 ' + fmtNum(n.net) + ' G）')));
        });
        cand.sort(function (a, b) { return b.next.score - a.next.score; });
        nextSteps = cand.slice(0, 2);
      } else {
        skippedList = [];
      }

      state.quests = { ok: true, at: Date.now(), rows: rows, claimable: claimable.length, worth: worthRows, paths: pathsInfo,
        next: nextSteps, nextAll: nextAll, skipped: skippedList, mode: qMode,
        skippedPolitical: skippedPolitical, travelGold: travelGold, claimed: 0 };
      log('info', '战役', '扫到 ' + rows.length + ' 个任务：可领 ' + claimable.length + ' 个（已完成未领）');
      if (claimWorthy && worthRows.length) {
        var okN = 0;
        // 2026-12-06：一天之内同一个 quest 只试领一次（服务端会一直回 reward_claimed:false，重复 POST 无意义）
        //   qcKey/qcDone 已在上面「算待领」时读过，这里直接复用（同一份台账，别再读两遍）
        for (var wi = 0; wi < worthRows.length; wi++) {
          if (qcDone.indexOf(String(worthRows[wi].id)) >= 0) { log('info', '战役', '今天已经试领过 quest ' + worthRows[wi].id + '，不再重复发请求'); continue; }
          try {
            await ensureActivity();
            var cr = await rawFetch(API + '/quests/claim-reward', {
              method: 'POST', credentials: 'omit', cache: 'no-store',
              headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
              body: 'quest_id=' + encodeURIComponent(String(worthRows[wi].id))
            });
            var cj = await cr.json();
            var code = Number(cj && cj.code);
            if (code === 200) {
              okN++;
              qcDone.push(String(worthRows[wi].id));
              try { localStorage.setItem(qcKey, JSON.stringify(qcDone)); } catch (e) { }
              log('ok', '战役', '领到：' + worthRows[wi].name + '（' + (worthRows[wi].note || '') + '）');
            }
            else log('warn', '战役', '领奖被拒 quest ' + worthRows[wi].id + '：' + (cj && cj.description));
          } catch (e) { log('warn', '战役', '领奖异常 quest ' + worthRows[wi].id + '：' + ((e && e.message) || e)); }
        }
        state.quests.claimed = okN;
        // 领成功就立刻把这几条从「待领」里摘掉，面板当轮就干净了
        if (okN > 0) {
          state.quests.worth = worthRows.filter(function (w) { return qcDone.indexOf(String(w.id)) < 0; });
          state.quests.claimable = state.quests.worth.length;
        }
        log('info', '战役', '本轮领奖 ' + okN + '/' + worthRows.length);
      }
      scheduleRender();
      state.questScanning = false;
      return state.quests;
    } catch (e) {
      state.quests = { ok: false, err: (e && e.message) || String(e), at: Date.now() };
      log('warn', '战役', '扫任务失败：' + ((e && e.message) || e));
      state.questScanning = false;
      return state.quests;
    }
  }
  // 2026-12-06 Human：任务块可折叠；「走法」二选一；两种走法给不同的「下一步」
  function stepText(p, withScore) {
    var n = p.next;
    var prog = (n.req == null) ? '' : ('（' + n.cur + '/' + n.req + '）');
    var money = (n.est == null) ? ((n.desc ? '，' + n.desc : '')) : ('，≈ ' + fmtNum(n.est) + ' G');
    var sc = (withScore && n.score != null) ? ('（每次 ' + fmtNum(n.score) + ' G）') : '';
    return String(p.name).replace(/\s*Path$/i, '') + ' #' + n.id + ' ' + n.name + prog + money + sc;
  }
  // ───── 每日任务（2026-12-06 Human 第 4 条）──────────────────────────────
  // 接口（真机取到）：POST /account/getquestsprogress，无 body →
  //   { data: [{ id, description, status, progress, target, gold, prestige, exp, icon }] }
  //   status 0 = 已完成（奖励完成即自动到账，没有领取入口）／1 = 未完成。
  // 口径：这里只负责「看得见 + 扫得动」，具体动作仍由训练/采购/上班这些真实动作推进；
  //   不会为了凑任务发无意义的写请求。
  async function dailyScan(silent) {
    state.dailyScanning = true;
    try {
      var r = await rawFetch(API + '/account/getquestsprogress', { method: 'POST', body: '', headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' } });
      var j = await r.json().catch(function () { return null; });
      var rows = (j && j.data) || [];
      if (!rows.length) return (state.daily = { at: Date.now(), rows: [], code: 'E_DAILY_EMPTY' }), state.daily;
      var mapped = rows.map(function (x) {
        return {
          id: x.id, desc: String(x.description || ''),
          done: Number(x.status) === 0,
          cur: Number(x.progress) || 0, target: Number(x.target) || 0,
          gold: x.gold, exp: x.exp, prestige: x.prestige
        };
      });
      var prev = state.daily && state.daily.rows;
      var newly = [];
      if (prev && prev.length) {
        for (var i = 0; i < mapped.length; i++) {
          var old0 = null;
          for (var jj = 0; jj < prev.length; jj++) if (prev[jj].id === mapped[i].id) { old0 = prev[jj]; break; }
          if (old0 && !old0.done && mapped[i].done) newly.push(mapped[i]);
        }
      }
      state.daily = { at: Date.now(), rows: mapped };
      if (!silent) {
        var dn = 0;
        for (var q = 0; q < mapped.length; q++) if (mapped[q].done) dn++;
        log('info', '每日', '每日任务 ' + dn + '/' + mapped.length + ' 已完成');
      }
      for (var nw = 0; nw < newly.length; nw++) {
        log('ok', '每日', '刚完成：' + newly[nw].desc + (newly[nw].gold ? ('（+' + fmtNum(newly[nw].gold) + ' Gold）') : ''));
      }
      return state.daily;
    } catch (e) {
      state.daily = { at: Date.now(), rows: [], code: 'E_DAILY_FAIL', msg: (e && e.message) || '' };
      return state.daily;
    } finally { state.dailyScanning = false; }
  }

  function dailyHtml() {
    var d = state.daily;
    var auto = !(cfg.ui && cfg.ui.dailyAuto === false);   // 默认打钩：Human 要求默认做
    var open = !!(cfg.ui && cfg.ui.openDaily);            // 2026-12-06 Human：每日任务也可折叠，默认收起
    var sw = '<input type="checkbox" data-dqauto="1"' + (auto ? ' checked' : '') + ' style="margin-left:auto" title="勾上=脚本照做；取消=只看不做">';
    // 折叠头：箭头在最左、标题用 .v（白色，跟上面几块一致）
    function dHead(sub) {
      return '<div class="ecl-row" data-act="foldDaily" style="cursor:pointer"><span class="v">'
        + (open ? '▾ ' : '▸ ') + '每日任务<span class="ecl-sub">' + (open ? ' · ' : '（') + sub
        + (open ? '' : '）') + '</span></span>' + sw + '</div>';
    }
    if (!d) return dHead(state.dailyScanning ? '正在读进度…' : '还没读');
    if (d.code === 'E_DAILY_FAIL' || d.code === 'E_DAILY_EMPTY') return dHead('读取失败，' + esc(d.code));
    var dn = 0, pend = [];
    for (var i = 0; i < d.rows.length; i++) { if (d.rows[i].done) dn++; else pend.push(d.rows[i]); }
    var head = dHead('已完成 ' + dn + '/' + d.rows.length + (auto ? '' : ' · 开关关着，只看不做'));
    var lines = '';
    var more = 0;
    for (var p = 0; p < pend.length; p++) {
      if (p >= 3) { more++; continue; }
      lines += '<div class="ecl-row"><span class="v ecl-sub">· ' + esc(pend[p].desc)
        + (pend[p].target > 1 ? ('（' + pend[p].cur + '/' + pend[p].target + '）') : '')
        + '</span></div>';
    }
    if (more > 0) lines += '<div class="ecl-row"><span class="v ecl-sub">· 还有 ' + more + ' 条未完成（只显示前 3 条）</span></div>';
    return head + (open ? lines : '');
  }

  // ───── 兑换码（2026-12-06 Human 第 3 条）──────────────────────────────
  // 接口（站点原文）：POST /account/promo/use，form code=<码>；要写，所以走 apiWrite（自动补活动信号）。
  // 规则：码会失效、随时会出新码 ⇒ 绝不写进 DEFAULTS；领过的记在 localStorage，下次自动跳过。
  // 台账按账号分开：同一台浏览器里换号领码，不能互相顶掉（2026-12-06 真机踩到：新号显示「之前已经领过」其实是旧号的记录）
  function promoKey() {
    var id = (state && (state.accId || state.accountId)) || (state && state.snapshot && state.snapshot.accountId) || 'anon';
    return 'ecl:v1:promo:' + String(id);
  }
  function PROMO_KEY_() { return promoKey(); }
  function promoLedger() {
    try { var raw = localStorage.getItem(promoKey()); var o = raw ? JSON.parse(raw) : {}; return (o && typeof o === 'object') ? o : {}; }
    catch (e) { return {}; }
  }
  function promoSave(o) { try { localStorage.setItem(promoKey(), JSON.stringify(o)); } catch (e) { } }
  function promoParse(txt) {
    var m = String(txt || '').toUpperCase().match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/g) || [];
    var out = [];
    for (var i = 0; i < m.length; i++) if (out.indexOf(m[i]) < 0) out.push(m[i]);
    return out;
  }
  // ── 2026-12-06 Human：第二个插件「赚金币模式」（练级模式是第一个插件，二选一）
  //  内容：10 级后挖金矿（1h / 2h，算机票成本）、快递任务（奖励每天不同，算机票成本是否值得，
  //  机票要一次性买齐）、导购（占位，数据来自练级模式 30 天的本地价格历史）。
  var PROMO_AUTO_CODES = ['PE8E-0L79-XNYH', '2S1Z-9CS2-OIXP', 'TH39-7SR7-JOX3'];
  function goldModeRaw() { return (cfg.p1 && cfg.p1.bread && cfg.p1.bread.mode) || ''; }
  function goldModeOn() {
    var raw = String(goldModeRaw());
    if (!raw) return !!(cfg.ui && cfg.ui.mode === 'gold');
    return /赚|gold|money/i.test(raw);
  }
  function setGoldMode(on) {
    cfg.ui = cfg.ui || {};
    cfg.ui.mode = on ? 'gold' : 'level';
    try { if (cfg.p1 && cfg.p1.bread) cfg.p1.bread.mode = on ? '赚金币模式' : '练级模式'; } catch (e) { }
    saveCfg();
  }
  function mineShiftChoice() {
    // 2026-12-06 Human：赚金币页「挖金矿」右侧手填 1 或 2 = 只挖 1/2 小时；不填 = 脚本自己算最优
    var raw = String((cfg.ui && cfg.ui.mineHours) || '').trim();
    if (/^1/.test(raw)) return 1;
    if (/^2/.test(raw)) return 2;
    var legacy = String((cfg.p1 && cfg.p1.bread && cfg.p1.bread.mineShift) || '');
    if (/2/.test(legacy)) return 2;
    if (/1/.test(legacy) && !/自动/.test(legacy)) return 1;
    return 0;   // 0 = 自动择优
  }
  // 机票用哪张：'auto' = 脚本按品质算着买 / 'stock' = 先啃仓库库存（用户口径）
  function ticketMode() {
    var m = (cfg.ui && cfg.ui.ticketMode) || 'auto';
    return (m === 'stock') ? 'stock' : 'auto';
  }
  // 机票成本：矿场/快递目的地都用同一套算法（机票钱 + 能量折金），缺票按市场同档最低价
  var tripCostMemo = {};   // 2026-12-07：同一目的国 3 分钟内不重复算（快递一轮要算两段，重复算会拖到十几秒）
  async function tripCostTo(countryId) {
    if (!countryId) return { ok: false, code: 'E_TRIP_NO_TARGET' };
    var mk0 = String(countryId);
    var mc0 = tripCostMemo[mk0];
    if (mc0 && (Date.now() - mc0.at) < 180000) return mc0.v;
    try {
      var tp = await travelPlanTo(countryId);  // 2026-12-06：原来写成不存在的 tripPlanTo，静默 ReferenceError
      if (!tp || !tp.ok) return { ok: false, code: (tp && tp.code) || 'E_TRIP_FAIL', raw: tp };
      var okV = { ok: true, q: tp.ticket.q, totalGold: Number(tp.ticket.totalGold), ticketGold: Number(tp.ticket.ticketGold), energyGold: Number(tp.ticket.energyGold), region: tp.region, country: tp.country };
      try { tripCostMemo[mk0] = { at: Date.now(), v: okV }; } catch (e) { }
      return okV;
    } catch (e) { return { ok: false, code: 'E_TRIP_ERR', note: String(e && e.message || e) }; }
  }
  // 2026-12-06 用户口径：金矿由系统随机出现在某个国家，不由用户手填；脚本自己读「哪里有矿」再摊机票
  async function mineAvailable() {
    var out = { ok: false, at: Date.now(), rows: [], note: '' };
    try {
      var j = await apiRead('/account/mine/builds');
      var list = (j && (j.data || j.builds || j.list)) || null;
      if (Array.isArray(list)) {
        out.rows = list.map(function (x) {
          return {
            countryId: Number(x.country_id || (x.country && x.country.id) || 0),
            shift: Number(x.shift || x.hours || 0),
            gold: Number(x.gold || x.reward || 0),
            energy: Number(x.energy || x.energy_cost || 0),
            raw: x
          };
        }).filter(function (r) { return r.countryId; });
        out.ok = true;
      } else { out.note = '矿场清单形状未知（等接口解锁后校准）'; }
    } catch (e) {
      out.note = '读不到矿场：' + (/IP is blocked/i.test(String(e && e.message || e)) ? '出口 IP 被拦住（403），换节点再读' : String(e && e.message || e));
    }
    state.mine = out;
    scheduleRender();
    return out;
  }
  async function minePlan() {
    var out = { shift: mineShiftChoice() || 'auto', mining: null, mineSkills: null, trip: null, countryId: null, note: '' };
    // 真机形状（/account/getuser）：mining { active, next_region:{id,name}, total_mined_gold }
    try {
      var gu = await apiGetUser();
      var mg = (gu && gu.mining) || null;
      if (mg) {
        out.mining = {
          active: mg.active || null,
          nextRegion: mg.next_region || null,
          totalGold: Number(mg.total_mined_gold != null ? mg.total_mined_gold : 0) || 0
        };
      }
    } catch (e) { out.miningErr = String((e && e.message) || e); }
    // 技能接口（升班次/双班）——当前账号返回 {code:200,description:"OK"} 无 data，属「未解锁」而非失败
    try {
      var sk = await apiRead('/account/mine/skills/mining');
      var skList = (sk && Array.isArray(sk.data)) ? sk.data : (Array.isArray(sk) ? sk : []);
      out.mineSkills = skList.length ? skList.map(function (x) {
        return { id: x.id, name: x.name, cd: x.cd_remaining, active: x.is_active, until: x.active_until, flag: x.active_flag };
      }) : { empty: true };
    } catch (e) { out.mineSkills = { err: String((e && e.message) || e) }; }
    // 机票成本：矿场在别的国家时要飞 —— 目标国先按「当前国」算，矿区名只作展示
    try {
      var cid = null;
      var raw = String((cfg.p1 && cfg.p1.bread && cfg.p1.bread.mineCountry) || '').trim();
      if (raw) { var rc = resolveCountry(raw); if (rc && rc.ok) cid = rc.id; }
      if (!cid) cid = locInfo().countryId;
      out.countryId = cid;
      if (cid) out.trip = await tripCostTo(cid);
    } catch (e) { out.trip = { ok: false, code: 'E_TRIP_FAIL', note: String((e && e.message) || e) }; }
    // 2026-12-06 实测：站点里「Enter the mine for Nh」不是 REST，而是 socket 消息（MiningRegionUpdate / MiningResult），
    // 客户端拿不到可写入的班次接口 ⇒ 挖金矿只能「算给你看」，开工必须人在游戏里点。
    var hereName = locInfo().regionName || locInfo().region || '';
    var mineReg = (out.mining && out.mining.nextRegion && out.mining.nextRegion.name) || '';
    out.note = '开工只能游戏里点（站点走 socket，没有 REST 写接口）'
      + (mineReg ? '；矿场在 ' + mineReg + (hereName ? '，你现在在 ' + hereName : '') : '')
      + '；下面的机票成本按「当前所在国」算'
    state.goldMine = out;
    return out;
  }
  // 快递写动作（真机：POST form mission_id）
  async function courierAccept(missionId) {
    var id = Number(missionId);
    if (!id) return { ok: false, code: 'E_COURIER_NO_ID' };
    try {
      var r = await apiWrite('/courier/accept', { method: 'POST', form: { mission_id: String(id) } });
      var ac = (r && r.data && r.data.acceptance) || null;
      var atk = (ac && ac.tickets) || null;
      if (atk && Number(atk.amount || 0) > 0) {
        log('info', '赚金币', '快递接单 #' + id + '：接单即送 Q' + (atk.quality || '?') + ' 机票 ×' + atk.amount + '（服务端 ' + (r && r.code) + '）');
        try { ticketInvCache = { at: 0, map: null }; } catch (e) { }
      } else {
        log('info', '赚金币', '快递接单 #' + id + '：服务端 ' + (r && r.code));
      }
      return r || { ok: false };
    } catch (e) { return { ok: false, code: 'E_COURIER_ACCEPT_FAIL', note: String((e && e.message) || e) }; }
  }
  async function courierDeliver(missionId) {
    var id = Number(missionId);
    if (!id) return { ok: false, code: 'E_COURIER_NO_ID' };
    try {
      var r = await apiWrite('/courier/deliver', { method: 'POST', form: { mission_id: String(id) } });
      var dv = (r && r.data && r.data.delivery) || null;
      if (dv) {
        var gotG = Number(dv.payment != null ? dv.payment : 0) || 0;
        var gotX = Number(dv.exp || 0) || 0;
        var bal = Number(dv.gold || 0) || 0;
        var tkn = (dv.tickets && Number(dv.tickets.amount || 0)) || 0;
        state.courierLast = { at: Date.now(), id: id, gold: gotG, balance: bal, exp: gotX, ticketQ: (dv.tickets && dv.tickets.quality) || null, ticketN: tkn };
        log('info', '赚金币', '快递送达 #' + id + '：到手 ' + fmtNum(gotG) + ' G（余额 ' + fmtNum(bal) + ' G）· +' + gotX + ' 经验'
          + (tkn ? ' · 送 Q' + (dv.tickets.quality || '?') + ' 机票 ×' + tkn : '') + '（服务端 ' + (r && r.code) + '）');
      } else {
        log('info', '赚金币', '快递送达 #' + id + '：服务端 ' + (r && r.code));
      }
      return r || { ok: false };
    } catch (e) { return { ok: false, code: 'E_COURIER_DELIVER_FAIL', note: String((e && e.message) || e) }; }
  }
  // 一整单：接单 → 飞交货地 → 交货。真机实测 #41980 到手 1.159 G + 2 经验 + Q5 机票 ×1
  async function courierDoOne(missionId) {
    var id = Number(missionId);
    var out = { ok: false, id: id, steps: [] };
    if (!id) { out.code = 'E_COURIER_NO_ID'; return out; }
    // 先拿一次 mission 详情（offered 态就能读到 origin/destination，不必先接单）
    var mi = null;
    try { mi = await apiRead('/courier/mission'); } catch (e) { }
    var md = (mi && (mi.data || mi)) || {};
    var mm = md.mission || {};
    var originId0 = Number((mm.origin && mm.origin.country_id) || 0) || null;
    var originRegion = Number((mm.origin && mm.origin.region_id) || 0) || null;
    var hereId0 = (locInfo() || {}).countryId || null;
    // 这单的货物是不是机票（是的话那档票一张都不能拿来飞）
    var cargoTkQ = (isTicketItem(mm.item && mm.item.id) && mm.item && Number(mm.item.quality)) ? Number(mm.item.quality) : null;
    var tkq0 = Number((mm.ticket && mm.ticket.quality) || 0) || null;
    function optOf(plan, q) {
      var os = (plan && plan.ok && plan.ticket && plan.ticket.options) || [];
      for (var oi = 0; oi < os.length; oi++) {
        if (Number(os[oi].q) === Number(q) && isFinite(Number(os[oi].totalGold))) {
          return { q: Number(q), total: Number(os[oi].totalGold), energy: Number(os[oi].energyGold || 0) || 0, ticket: Number(os[oi].ticketGold || 0) || 0 };
        }
      }
      return null;
    }
    // 2026-12-07 Human：奖励只按「Q<tkq> 的均价」补票钱 —— 所以飞的时候要用「总成本最低」的那档，
    //   而不是让服务端默认挑最好的一档（Q5 往往比 Q3 贵一倍，差价全是我们自己补贴）
    // 2026-12-08 用户口径：「用Q几的机票」只认设置里手填的区间（parseTicketQs 的方向就是优先级）。
    //   原来的 bestLegQ 按「总成本（票价 + 耗能折金）最低」自选档位、找不到票还把 q=0 交回服务端
    //   自动挑——这两种都是脚本替用户决定，已删除。现在只做一件事：按用户顺序取第一档仓里有货的。
    function ticketRangeText() {
      var qs = parseTicketQs();
      return '[' + qs.map(function (x) { return 'Q' + x; }).join(' → ') + ']';
    }
    function pickLegQ(map) {
      var qs = parseTicketQs();
      for (var i = 0; i < qs.length; i++) {
        var q = Number(qs[i]);
        if (cargoTkQ && q === cargoTkQ) continue;   // 要交的货票不许烧
        if (Number(map[q] || 0) > 0) return q;
      }
      return null;
    }
    // 只算钱，用来在面板/日志里诚实报出这一趟花了多少；不再参与「用哪档」的决定。
    async function legCostOf(q) {
      var destIdX = Number((mm.destination && mm.destination.country_id) || 0) || null;
      var planO = null, planD = null;
      try { planO = await travelPlanTo(originId0 || hereId0); } catch (e) { }
      try { planD = destIdX ? await travelPlanTo(destIdX) : null; } catch (e) { }
      var oo = planO ? optOf(planO, q) : null;
      var dd = (planD && q) ? optOf(planD, q) : null;
      if (!oo) return null;
      return { q: q, cost: oo.total + (dd ? dd.energy : 0), ticket: oo.ticket, energy: oo.energy, note: '票档由设置决定，这里只算钱' };
    }
    if (cargoTkQ) {
      var m0 = await ticketInvCount(true);
      var otherN = 0;
      for (var qq = 1; qq <= 5; qq++) { if (qq !== cargoTkQ) otherN += Number(m0[qq] || 0); }
      if (otherN < 2) {
        out.code = 'E_COURIER_TICKET_RESERVED';
        out.note = '这单要交的就是 Q' + cargoTkQ + ' 机票，仓库存的非货票只有 ' + otherN + ' 张（两段路各要一张）：先不飞，免得把货票烧掉';
        log('warn', '赚金币', '快递 #' + id + ' 先不飞：' + out.note);
        return out;
      }
    }
    var invMap0 = await ticketInvCount(true);
    var legQ0 = pickLegQ(invMap0);
    if (legQ0 != null) { try { out.legPick = await legCostOf(legQ0); } catch (e) { } }
    // 2026-12-08 用户口径：区间里没票 → 先去买（全球比价，同上「自动买机票」开关），买到了再接着飞。
    if (legQ0 == null && cfg.p1 && cfg.p1.bread && cfg.p1.bread.autoBuyTicket === true) {
      try {
        var bt0 = await courierBuyTickets(2, tkq0 || null, { destCountry: Number((mm.destination && mm.destination.country_id) || 0) || null, noFly: true });
        out.buyTickets = bt0;
        if (bt0 && bt0.ok) {
          invMap0 = await ticketInvCount(true);
          legQ0 = pickLegQ(invMap0);
          if (legQ0 != null) { try { out.legPick = await legCostOf(legQ0); } catch (e) { } }
        }
      } catch (e) { out.buyTicketsErr = String(e); }
    }
    // 2026-12-10 真机 #48384：在出发国时上面那段「飞出发国」整段跳过，于是**没有票也照样接了单**，
    //   接下之后才发现区间里没票 ⇒ E_COURIER_NO_TICKET_IN_RANGE，而服务端规则是
    //   「An accepted mission stays until you deliver it.」——退不掉、送不出，单子死在 accepted 状态，
    //   还得靠人工用 medic + Q1 票救回来。所以把「有没有票」的判据提到 accept 之前。
    if (legQ0 == null) {
      out.code = 'E_COURIER_NO_TICKET_PRECHECK';
      out.note = '接单前先看票：你填的档位 ' + ticketRangeText() + ' 里一张可用票都没有（自动买票也没买到）——'
        + '接了单就退不掉，所以先不接；去机票区买票或改设置里的档位';
      log('warn', '赚金币', '快递 #' + id + ' 先不接：' + out.note);
      return out;
    }
    // 2026-12-10 真机：Q1 一段就吃 40% 体力（630 × 0.40 = 252），两段 504；以前这里只看票不看体力，
    //   于是会出现「接了单却飞不动」——接单会送票、退单有惩罚，所以体力闸必须卡在 accept 之前，落地前先判死。
    var ep0 = null;
    try { ep0 = await probe(); } catch (e) { ep0 = null; }
    var eMax0 = ep0 ? Number(ep0.maxEnergy) : 0;
    var eHaveNow = ep0 ? Number(ep0.energy) : null;
    var pctLeg = (legQ0 != null && TICKET_ENERGY_PCT[legQ0] != null) ? TICKET_ENERGY_PCT[legQ0] : null;
    var legsNeed = (originId0 && originRegion && hereId0 !== originId0) ? 2 : 1;
    var perLegE = (pctLeg != null && eMax0 > 0) ? Math.round(pctLeg * eMax0) : null;
    if (perLegE != null && eHaveNow != null && eHaveNow < perLegE * legsNeed) {
      out.code = 'E_COURIER_NO_ENERGY';
      out.note = '体力不够走完这单：Q' + legQ0 + ' 每段要 ' + perLegE + '（' + Math.round(pctLeg * 100) + '% × ' + eMax0 + '），' +
        legsNeed + ' 段共 ' + (perLegE * legsNeed) + '，现在只有 ' + eHaveNow + '；先攒体力/吃面包，别接了单又交不了';
      log('warn', '赚金币', '快递 #' + id + ' 先不接：' + out.note);
      return out;
    }
    if (originId0 && originRegion && hereId0 !== originId0) {
      try {
        if (legQ0 == null) {
          // 2026-12-08 用户口径：区间里没票就停在这一步，不再把 q=0 交回服务端自动挑票档。
          out.code = 'E_COURIER_NO_TICKET_IN_RANGE';
          out.note = '你填的机票档位 ' + ticketRangeText() + ' 里没有可用机票（要交的货票 Q' + (cargoTkQ || '?') + ' 不许烧）：先在机票区买票，或者改设置里的档位';
          log('warn', '赚金币', '快递 #' + id + ' 先不飞：' + out.note);
          return out;
        }
        if (out.legPick) log('info', '赚金币', '快递 #' + id + ' 飞出发国这一段用 Q' + legQ0 + ' 票（你填的区间 ' + ticketRangeText() + ' 里第一档有货的；总成本 ' + fmtNum(out.legPick.cost) + ' G；票补按 Q' + (tkq0 || '?') + ' 均价算）');
        var tv0 = await travelTo(originRegion, legQ0);
        out.steps.push({ step: 'travel-origin', region: originRegion, code: (tv0 && tv0.code) || null, ticket: (tv0 && tv0.ticket) });
        try { ticketInvCache = { at: 0, map: null }; } catch (e) { }
        if (!tv0 || !tv0.ok) { out.code = 'E_COURIER_TRAVEL_ORIGIN_FAIL'; out.note = tv0 ? (tv0.code + (tv0.note ? '（' + tv0.note + '）' : '')) : ''; return out; }
        await new Promise(function (res) { setTimeout(res, 1500); });
      } catch (e) { out.code = 'E_COURIER_TRAVEL_ORIGIN_FAIL'; out.note = String((e && e.message) || e); return out; }
    }
    var m = null;
    if (String(mm.status || '').toLowerCase() === 'accepted') {
      // 2026-12-07 真机：上一轮接过单但没交货（人先飞走了），再 accept 一定失败（"can no longer be accepted"）
      m = mm;
      out.steps.push({ step: 'already-accepted', code: 'OK' });
      log('info', '赚金币', '快递 #' + id + ' 之前已经接过单了：这次直接飞交货国交货');
    } else {
      var r1 = await courierAccept(id);
      out.steps.push({ step: 'accept', code: (r1 && r1.code) || null });
      m = (r1 && r1.data && r1.data.mission) || null;
      if (!m) { out.code = 'E_COURIER_ACCEPT_FAIL'; out.note = String((r1 && (r1.description || r1.note)) || ''); return out; }
    }
    var destId = Number((m.destination && m.destination.country_id) || 0) || originId0;
    var destRegion = Number((m.destination && m.destination.region_id) || 0) || null;
    if (!destId) { out.code = 'E_COURIER_NO_DEST'; return out; }
    var hereId = (locInfo() || {}).countryId || null;
    if (hereId !== destId || !destRegion) {
      try { var tp = await travelPlanTo(destId); if (tp && tp.ok && tp.region) destRegion = destRegion || Number(tp.region.id); } catch (e) { }
    }
    // 接单会送一张票（可能正好是货票），所以这一段重新数一遍非货票
    var legQ1 = legQ0;
    try {
      var m1 = await ticketInvCount(true);
      var lq = null;
      if (!cargoTkQ && tkq0 && Number(m1[tkq0] || 0) > 0) lq = tkq0;   // 接单送了 Q<tkq> 的票，交货这段直接用它
      else lq = await pickLegQ(m1);
      if (cargoTkQ && lq == null) {
        out.code = 'E_COURIER_TICKET_RESERVED';
        out.note = '接完单手里已经没有非货票了（不能拿要交的 Q' + cargoTkQ + ' 去飞）：这单先不飞，回头补一张票再交货';
        log('warn', '赚金币', '快递 #' + id + ' 停在出发国：' + out.note);
        return out;
      }
      if (lq != null) legQ1 = lq;
    } catch (e) { }
    if (destRegion) {
      try {
        if (!legQ1) {
          // 2026-12-08 用户口径：交货这一段要飞，但用户填的档位里没有可用的票 —— 停在这里，
          //   不拿 q=0 让服务端自己挑（那等于脚本替用户决定用哪档票）。
          out.code = 'E_COURIER_NO_TICKET_IN_RANGE';
          out.note = '交货要飞一段，但你填的机票档位 ' + ticketRangeText() + ' 里没有可用机票（货票 Q' + (cargoTkQ || '?') + ' 不许烧）：先补票再交货';
          log('warn', '赚金币', '快递 #' + id + ' 停在出发国：' + out.note);
          return out;
        }
        var tv = await travelTo(destRegion, legQ1);
        out.steps.push({ step: 'travel', region: destRegion, code: (tv && tv.code) || null, ticket: (tv && tv.ticket) });
        if (!tv || !tv.ok) { out.code = 'E_COURIER_TRAVEL_FAIL'; out.note = tv ? (tv.code + (tv.note ? '（' + tv.note + '）' : '')) : ''; return out; }
        await new Promise(function (res) { setTimeout(res, 1500); });
      } catch (e) { out.code = 'E_COURIER_TRAVEL_FAIL'; out.note = String((e && e.message) || e); return out; }
    }
    var r3 = await courierDeliver(id);
    var dv = (r3 && r3.data && r3.data.delivery) || null;
    out.steps.push({ step: 'deliver', code: (r3 && r3.code) || null });
    if (dv) {
      out.ok = true;
      out.gold = Number(dv.payment != null ? dv.payment : 0) || 0;     // 到手金额
      out.balance = Number(dv.gold || 0) || 0;                          // 交货后的钱包余额
      out.exp = Number(dv.exp || 0) || 0;
      out.ticket = dv.tickets || null;
      out.code = 'E_COURIER_DONE';
      log('info', '赚金币', '这一单做完了 #' + id + '：到手 ' + fmtNum(out.gold) + ' G（钱包余额 ' + fmtNum(out.balance) + ' G）· +' + out.exp + ' 经验'
        + (out.ticket && out.ticket.amount ? ' · Q' + (out.ticket.quality || '?') + ' 机票 ×' + out.ticket.amount : ''));
      try { state.snapshot = null; } catch (e) { }
    } else {
      out.code = 'E_COURIER_DELIVER_FAIL';
      out.note = (r3 && r3.description) || '';
    }
    state.courierDo = out;
    return out;
  }
  async function courierAbandon(missionId) {
    var id = Number(missionId);
    if (!id) return { ok: false, code: 'E_COURIER_NO_ID' };
    try {
      var r = await apiWrite('/courier/abandon', { method: 'POST', form: { mission_id: String(id) } });
      log('info', '赚金币', '快递放弃 #' + id + '：服务端 ' + (r && r.code));
      return r || { ok: false };
    } catch (e) { return { ok: false, code: 'E_COURIER_ABANDON_FAIL', note: String((e && e.message) || e) }; }
  }
  // 2026-12-06 406 实测：服务端要 POST /account/antibot（form captcha=<hCaptcha token>），页面自己不会去调。
  // 面板里嵌一个 hCaptcha：人勾一下 → 把 token 提上去 → 清暂停并续跑。
  var hcLoadP = null;
  function hcLoad() {
    if (window.hcaptcha) return Promise.resolve(true);
    if (hcLoadP) return hcLoadP;
    hcLoadP = new Promise(function (res) {
      try {
        var sc = document.createElement('script');
        sc.src = 'https://js.hcaptcha.com/1/api.js?render=explicit&hl=zh';
        sc.async = true; sc.defer = true;
        sc.onload = function () { setTimeout(function () { res(!!window.hcaptcha); }, 300); };
        sc.onerror = function () { res(false); };
        document.head.appendChild(sc);
        setTimeout(function () { res(!!window.hcaptcha); }, 9000);
      } catch (e) { res(false); }
    });
    return hcLoadP;
  }
  async function antibotPost(token) {
    try {
      var r = await apiWrite('/account/antibot', { method: 'POST', form: { captcha: String(token || '') }, confirmUnlock: true });
      var code = Number((r && (r.code != null ? r.code : (r.data && r.data.code))) || 0);
      log('info', 'AUTO', '验证码已提交：服务端 ' + (code || '未知'));
      if (code === 200) {
        state.paused = false; state.pauseReason = ''; state.antibotNeeded = false;
        try { releaseRiskLock(); } catch (e) { }
        log('info', 'AUTO', '406 已解除，可以继续写');
        scheduleRender();
      } else {
        log('warn', 'AUTO', '验证码没通过（服务端 ' + (code || '?') + '），再勾一次试试');
      }
      return r;
    } catch (e) { log('warn', 'AUTO', '提交验证码失败：' + String((e && e.message) || e)); return { ok: false }; }
  }
  // 2026-12-08 Human：站点自身的 hCaptcha 是 invisible 模式（登录页也是靠 execute() 拿 token），
  // 所以面板这边也用 invisible + execute() 去拿 token，能拿就直接解 406，不用人点图片。
  // 拿不到（对方风控要求交互）返回 null，由 antibotOpen 退回「人点复选框」那条老路。
  async function antibotInvisible(sk) {
    try {
      if (!window.hcaptcha || !window.hcaptcha.render || !window.hcaptcha.execute) return null;
      // 2026-12-08：每次都用全新的容器（同一个 div 复用会在里面留旧 iframe，render 直接抛异常 → 永远拿不到 token）
      var hid = 'ecl-hc-inv-' + Date.now();
      var hh = document.getElementById('ecl-hc-inv-legacy');
      if (hh && hh.parentNode) hh.parentNode.removeChild(hh);
      hh = document.createElement('div');
      hh.id = hid;
      hh.style.cssText = 'position:fixed;right:8px;bottom:8px;width:1px;height:1px;overflow:hidden;opacity:0.01';
      document.body.appendChild(hh);
      var tok = await new Promise(function (res) {
        var done = false;
        var timer = setTimeout(function () { if (!done) { done = true; res(null); } }, 12000);
        try {
          var wid = window.hcaptcha.render(hh, {
            sitekey: sk, size: 'invisible',
            callback: function (t) { if (!done) { done = true; clearTimeout(timer); res(String(t || '') || null); } },
            'error-callback': function () { if (!done) { done = true; clearTimeout(timer); res(null); } }
          });
          window.hcaptcha.execute(wid, { async: false });
        } catch (e) { if (!done) { done = true; clearTimeout(timer); res(null); } }
      });
      return tok;
    } catch (e) { return null; }
  }
  async function antibotOpen() {
    try {
      var ok = await hcLoad();
      if (!ok) {
        log('warn', 'AUTO', 'hCaptcha 没加载出来（网络/代理拦了 js.hcaptcha.com），改用游戏页面里点一次动作触发');
        return { ok: false, code: 'E_HC_LOAD' };
      }
      var host = el.root.querySelector('#ecl-antibot');
      if (!host) {
        try {
          host = document.createElement('div');
          host.id = 'ecl-antibot';
          host.style.cssText = 'margin:6px 0 2px';
          var anc = el.root.querySelector('.ecl-acts');
          if (anc && anc.parentNode) anc.parentNode.insertBefore(host, anc);
          else el.root.appendChild(host);
          log('info', 'AUTO', '面板里没有验证码位（当前不是 406 状态），已在底部临时开一个');
        } catch (e) { return { ok: false, code: 'E_HC_NO_HOST' }; }
      }
      try {
        if (host.offsetParent === null || host.getBoundingClientRect().height < 8) {
          host.style.cssText = 'margin:6px 0 6px;min-height:78px;min-width:300px;background:#12151a;border:1px solid #2b3038;border-radius:8px;padding:6px';
          if (host.parentNode !== el.root) el.root.appendChild(host);
        }
      } catch (e) { }
      var sk = String(state.antibotSitekey || 'e56ce40e-3cde-417e-9f5c-1bde4cf25d1e');
      // 2026-12-08 Human：这个站点的 hCaptcha 是「被动/invisible」模式 —— 页面自己登录时
      // 也是靠 hcaptcha.execute() 拿到 token 的，根本不用人点图片。所以先试 invisible：
      // execute() 有 token 就直接 POST /account/antibot 解除 406；拿不到才退回下面的人点复选框。
      var autoTok = await antibotInvisible(sk);
      if (autoTok) {
        var r2 = await antibotPost(autoTok);
        var c2 = Number((r2 && (r2.code != null ? r2.code : (r2.data && r2.data.code))) || 0);
        if (c2 === 200) return { ok: true, code: 'E_HC_AUTO', sitekey: sk };
        log('warn', 'AUTO', '自动过验证没通过（服务端 ' + (c2 || '?') + '），退回人点复选框');
      }
      try { host.innerHTML = ''; } catch (e) { }
      window.hcaptcha.render(host, {
        sitekey: sk, theme: 'dark', size: 'normal',
        callback: function (tok) { antibotPost(tok); }
      });
      log('info', 'AUTO', '验证码已嵌进面板：勾选通过后会自动解除 406');
      return { ok: true, code: 'E_HC_RENDER', sitekey: sk };
    } catch (e) { return { ok: false, code: 'E_HC_FAIL', note: String((e && e.message) || e) }; }
  }
  // 2026-12-07 Human：奖励里的机票钱是按「均价」算的票补 —— 我方这张票的**实际**成本要按能用的最便宜一档估，
  //   不能拿服务端默认的 Q5 价来当成本（Q5 常常比 Q3 贵一倍，会把这单算成「倒贴」）
  // 2026-12-07 Human：快递成本不用「任务里的票补均价」，用「全国市场 Q3 机票最低挂牌价 × 要买的张数」。
  //   机票 item = 13 + q（Q3 = 16）；这里直接问全网最便宜的那张 Q3，60 秒内复用，避免每单都扫一遍 53 国。
  var q3MktCache = { at: 0, v: null };
  async function q3MarketLow(force) {
    if (!force && q3MktCache.v && (Date.now() - q3MktCache.at) < 60000) return q3MktCache.v;
    var v = null;
    try {
      var cmp = await xmCompare(16, 3, 1, true);
      var best = (cmp && (cmp.bestDeep || cmp.best)) || null;
      if (best && Number(best.unitGold) > 0) {
        v = { ok: true, unitGold: Number(best.unitGold), unitLocal: Number(best.unitLocal), curName: best.curName, country: best.name, countryId: best.id, supply: Number(best.supply || 0) || 0, at: Date.now() };
        log('info', 'COURIER', '全国 Q3 机票最低：' + fmtNum(v.unitGold) + ' G/张（' + String(best.name) + (v.supply ? '，供 ' + v.supply : '') + '）—— 快递成本按这个价算');
      } else {
        v = { ok: false, code: 'E_Q3_NO_OFFER', note: '全国市场没有 Q3 机票挂单' };
      }
    } catch (e) {
      v = { ok: false, code: 'E_Q3_ERR', note: String((e && e.message) || e) };
    }
    q3MktCache = { at: Date.now(), v: v };
    return v;
  }
  async function cheapLegCost(countryId, excludeQ) {
    if (!countryId) return { ok: false, code: 'E_LEG_NO_TARGET' };
    try {
      var tp = await travelPlanTo(countryId);
      if (!tp || !tp.ok || !tp.ticket || !tp.ticket.options) return { ok: false, code: (tp && tp.code) || 'E_LEG_FAIL' };
      var map = await ticketInvCount();
      var best = null;
      var os = tp.ticket.options || [];
      for (var i = 0; i < os.length; i++) {
        var q = Number(os[i].q) || 0;
        if (!q || Number(map[q] || 0) <= 0) continue;
        if (excludeQ && q === Number(excludeQ)) continue;
        var tot = Number(os[i].totalGold);
        if (!isFinite(tot)) continue;
        if (!best || tot < best.totalGold) {
          best = { q: q, totalGold: tot, ticketGold: Number(os[i].ticketGold || 0) || 0, energyGold: Number(os[i].energyGold || 0) || 0 };
        }
      }
      if (best) return { ok: true, fromStock: true, region: tp.region, country: tp.country, q: best.q, totalGold: best.totalGold, ticketGold: best.ticketGold, energyGold: best.energyGold };
      // 仓库里没有可用票：只能按市场价买，用服务端给的那档
      var t0 = tp.ticket;
      return { ok: true, fromStock: false, region: tp.region, country: tp.country, q: Number(t0.q) || null, totalGold: Number(t0.totalGold), ticketGold: Number(t0.ticketGold), energyGold: Number(t0.energyGold) };
    } catch (e) { return { ok: false, code: 'E_LEG_ERR', note: String((e && e.message) || e) }; }
  }
  // 2026-12-07 Human：奖励里的机票钱是按「均价」算的票补 —— 我方实际票成本比它便宜，差额算我们赚的；
  //   比它贵，差额就是我们自己补贴进去的。所以票补和我方实付要分开列，净值仍按实付成本算。
  function courierLine(r, idx) {
    var tkPart = Number(r.tkPart || 0) || 0;
    var unit = Number(r.tkUnit || 0) || 0;
    var n = Number(r.legN == null ? 0 : r.legN);
    var cost = (r.ticketCostGold == null) ? null : Number(r.ticketCostGold);
    var txt = '#' + (r.id != null ? r.id : idx) + ' ' + (r.originName || '?') + ' → ' + (r.destName || '?') + ' · 报酬 ' + fmtNum(r.pay) + ' G';
    if (tkPart > 0) txt += '（服务端票补 ' + fmtNum(tkPart) + ' G，按均价，只够一张）';
    if (r.sameCountry) txt += ' · 交货地就在接单国（' + (r.originName || '?') + '），这一段不用飞';
    if (r.legN == null || cost == null) {
      txt += ' · 票成本算不出（' + esc(String(r.tripErr || '全国 Q3 机票没挂单')) + '）· 这单先不接';
    } else {
      txt += ' · 要飞 ' + n + ' 段（' + String(r.legDetail || '') + '）';
      txt += ' · 按全国 Q3 最低 ' + fmtNum(unit) + ' G/张（' + esc(String(r.q3Country || '?')) + (r.q3Supply ? '，供 ' + r.q3Supply : '') + '）';
      txt += ' · 票成本 ' + fmtNum(cost) + ' G';
      txt += ' · 按全国 Q3 最低价的净值 ' + (r.net >= 0 ? '+' : '') + fmtNum(r.net) + ' G';
      if (r.realNet != null) {
        txt += ' · 实际飞要用 Q' + (r.realQ || '?') + ' 票，成本 ' + fmtNum(r.realCost) + ' G · 真实净值 ' + (r.realNet >= 0 ? '+' : '') + fmtNum(r.realNet) + ' G';
        txt += (r.realNet > 0.05 ? '（真能赚）' : (r.realNet > 0 ? '（只赚一点）' : '（真做就亏）'));
      }
      if (r.worthWhy) txt += ' · 结论：不做 —— ' + esc(String(r.worthWhy));
      else txt += r.worth ? ' · 结论：值得做' : ' · 结论：不做';
    }
    if (r.cargoTkQ) txt += ' · 货是 Q' + r.cargoTkQ + ' 机票，飞时避开这档';
    // 2026-12-07：成本按 Q3 市价算，但实飞只能用手里的票；库存里若只剩比 Q3 更贵的档，得说清楚
    if (r.cheapQ && Number(r.cheapQ) > 3) txt += ' · 注意：手里最便宜的票是 Q' + r.cheapQ + '（比全国 Q3 最低价贵），脚本不会拿它飞，会先停下等 Q3 票';
    return txt;
  }
  // 快递：/courier/status（今日次数/等级门槛）+ /courier/mission（当前任务清单）
  async function courierScan() {
    state.courier = null;
    try {
      var st = await apiRead('/courier/status');
      var mi = await apiRead('/courier/mission');
      // 2026-12-10 真机：今天跑到 20/20 之后，每轮还在扫全球机票盘口（xm 53 国 + 国家表），纯浪费。
      //   到达上限就直接短路，只留一句「等明天」，不再花任何盘口请求。
      var lim0 = (mi && ((mi.data || mi).limits || {})) || {};
      var today0 = Number(lim0.delivered_today || 0) || 0;
      var perDay0 = Number(lim0.per_day || 20) || 20;
      if (today0 >= perDay0) {
        state.courier = { today: today0, limit: perDay0, rows: [], worthCount: 0, code: 'E_COURIER_DAILY_LIMIT' };
        // 2026-12-10：上限落盘（带日期）。否则每次刷新页面后的第一轮又会跑一遍任务表 + 53 国汇率。
        try { rawSet(keyFor('ccap'), { day: new Date().toDateString(), today: today0, limit: perDay0 }); } catch (e) { }
        return { ok: false, code: 'E_COURIER_DAILY_LIMIT', today: today0, limit: perDay0, rows: [], worthCount: 0, note: '今日快递已满 ' + today0 + '/' + perDay0 + ' 单，明天再跑' };
      }
      // 2026-12-06 真实形状（真机 /courier/mission）：data={enabled,state,limits:{delivered_today,per_day,declines_left},mission:{id,item:{id,quality,type,name},quantity,origin:{country_id,name},destination:{country_id,name},payment,ticket:{quality,gold},estimate:{cost_gold,profit_gold,unit_cc,gold_per_cc},can_accept}}
      var d = (mi && (mi.data || mi)) || {};
      var arr = d.missions || d.list || d.items || (Array.isArray(d) ? d : null);
      var list = Array.isArray(arr) ? arr : (d.mission ? [d.mission] : []);
      var rows = [];
      var hereId = (locInfo() || {}).countryId || null;
      if (!hereId) {
        // 刚刷新页面时快照里可能还没有 region：先补一次，否则「要不要飞出发国」判断会错
        try { await refreshLoc(); hereId = (locInfo() || {}).countryId || null; } catch (e) { }
      }
      var q3 = null;
      try { q3 = await q3MarketLow(); } catch (e) { q3 = { ok: false, code: 'E_Q3_ERR' }; }
      for (var i = 0; i < list.length && i < 8; i++) {
        var m = list[i] || {};
        var est = m.estimate || {};
        var pay = Number(m.payment != null ? m.payment : (est.profit_gold || 0)) || 0;
        var cargoGold = Number(est.cost_gold || 0) || 0;
        var tkq = Number((m.ticket && m.ticket.quality) || 0) || null;
        var tkGold = Number((m.ticket && m.ticket.gold) || 0) || 0;
        var profitGold = Number(est.profit_gold != null ? est.profit_gold : (pay - cargoGold)) || 0;
        var originId = Number((m.origin && m.origin.country_id) || 0) || null;
        var destId = Number((m.destination && m.destination.country_id) || 0) || null;
        var itemId = Number((m.item && m.item.id) || 0) || null;
        var itemQ = Number((m.item && m.item.quality) || 0) || null;
        var qty = Number(m.quantity || 0) || null;
        // 2026-12-06 Human：这单的「货物」本身可能就是机票 —— 飞的时候绝对不能用这一档，
        //   服务端 ticket=0 会自动挑库存里最好的那张，正好会把货烧掉，落地就没票交了
        var cargoTkQ = (isTicketItem(itemId) && itemQ) ? Number(itemQ) : null;
        // 2026-12-07 Human：快递是两段路 —— 飞出发国（1 张票）→ 接单 → 飞交货地（1 张票）。
        //   交货地就在接单国时天然省一张；人已经在出发国时第一段也省。
        //   成本按「全国市场 Q3 机票最低挂牌价 × 张数」算（不看任务里的票补均价）。
        var sameCountry = !!(originId && destId && Number(originId) === Number(destId));
        var needFlyOrigin = !!(originId && (!hereId || Number(originId) !== Number(hereId)));
        var needFlyDest = !!(destId && !sameCountry);
        var legN = (needFlyOrigin ? 1 : 0) + (needFlyDest ? 1 : 0);
        var legDetail = (needFlyOrigin ? '飞出发国' : '人已在出发国') + ' + ' + (sameCountry ? '交货地同国，落地就交' : (needFlyDest ? '飞交货地' : '交货地未知'));
        // 真实成本：按本地盘口/库存能拿到的最便宜档（票价 + 耗能折算），和上面按全国 Q3 最低价的「口径成本」并列
        var realOrigin = (needFlyOrigin ? null : 0), realDest = (needFlyDest ? null : 0), realErr = null;
        var realOriginQ = null, realDestQ = null;
        if (needFlyOrigin) { try { var ro = await cheapLegCost(originId, null); if (ro && ro.ok) { realOrigin = Number(ro.totalGold); realOriginQ = Number(ro.q) || null; } else realErr = (ro && ro.code) || 'E_REAL_O'; } catch (e) { realErr = 'ERR'; } }
        if (needFlyDest) { try { var rd = await cheapLegCost(destId, cargoTkQ); if (rd && rd.ok) { realDest = Number(rd.totalGold); realDestQ = Number(rd.q) || null; } else realErr = (rd && rd.code) || 'E_REAL_D'; } catch (e) { realErr = 'ERR'; } }
        var realCost = (realOrigin == null || realDest == null) ? null : (Number(realOrigin) + Number(realDest));
        var realNet = (realCost == null) ? null : (pay - realCost);
        var realQ = (realDestQ != null ? realDestQ : realOriginQ);
        var q3Ok = !!(q3 && q3.ok && Number(q3.unitGold) > 0);
        var tkUnit = q3Ok ? Number(q3.unitGold) : null;
        var ticketCostGold = q3Ok ? (tkUnit * legN) : null;
        var ourTrip = (ticketCostGold == null ? null : ticketCostGold);
        var tripErr = q3Ok ? null : ((q3 && (q3.code || 'E_Q3_NO_OFFER')) || 'E_Q3_NO_OFFER');
        var tkPart = Number(tkGold || 0) || 0;
        var ourTk = (ticketCostGold == null ? 0 : ticketCostGold);
        var ourEnergy = 0;   // 能耗不进成本口径（用户口径只按 Q3 市价算票钱）
        // 2026-12-06 真机二次校准：到手只有 payment（钱包增量 = payment，实测 0.446 与 0.380 两单都对得上）；
        // cargo 是 guild 出货的估值，不进退款也不进我们的账；所以净值 = 报酬 − 我方飞过去的机票
        // 2026-12-07 真机抓到的假象：机票/汇率读不到时 ourTrip 会是 0，净值就被算成「白赚」→ 差点去接单。
        //   所以成本未知时一律不给 worth，也不接。
        var tkInv2 = null;
        try { tkInv2 = await ticketInvCount(); } catch (e) { }
        var haveGrantQ = !!(tkq && tkInv2 && Number(tkInv2[tkq] || 0) > 0);
        var cheapQ = null;
        if (tkInv2) { for (var qx = 1; qx <= 5; qx++) { if (Number(tkInv2[qx] || 0) > 0) { cheapQ = qx; break; } } }
        var needFly = needFlyOrigin;
        var costKnown = !!(q3Ok && ticketCostGold != null);
        var net = costKnown ? (pay - ourTrip) : null;
        // 2026-12-07 Human：判断值不值得做，用他指定的成本口径（全国 Q3 机票最低价 × 张数）。
        //   真实净值（本地实际能买到的票）另算一段如实显示，不上来就把单毙掉。
        var worth = costKnown && net != null && net > 0.05;
        // 2026-12-10 真机：worth 用的是「全国 Q3 机票最低价」口径（体力按设计不进这个口径）。
        //   但档位一开进 Q1/Q2（40%/30% 体力 ≈ 0.5 G/趟），口径净值会是正的、真实净值却是负的：
        //   真机 #47958：pay 0.338 → 口径 net +0.086（worth=true），真实两段 Q1 成本 1.003 → realNet −0.665。
        //   只按口径接单就是真亏钱，所以这里加一条「只堵不松」的安全闸：真实成本已知且真实净值 ≤ 0 一律不 worthy。
        var worthWhy = null;
        if (worth && realNet != null && realNet <= 0) {
          worth = false;
          worthWhy = '真实净值 ' + fmtNum(realNet) + ' G ≤ 0：两段实付票+耗能 ' + fmtNum(realCost) + ' G > 报酬 ' + fmtNum(pay) + ' G';
        }
        // 2026-12-10 真机：体力也是一道门。Q1 一段就吃 40% 体力（630 × 0.40 = 252），两段 504；
        //   以前这张表完全不看体力（ourEnergy 恒 0），于是「有钱赚」的单可能根本飞不动。这里按实际要用的
        //   票档 × 段数算出需要多少体力，读数够不够如实标出来；不够就不 worthy（只堵不松，读数缺失不下结论）。
        var maxE0 = Number((state.snapshot && state.snapshot.maxEnergy) || 0) || null;
        var eHave0 = Number((state.snapshot && state.snapshot.energy) || 0) || 0;
        var pctReal = (realQ && TICKET_ENERGY_PCT[realQ] != null) ? TICKET_ENERGY_PCT[realQ] : null;
        var energyNeed = (pctReal != null && maxE0 && legN) ? Math.round(pctReal * maxE0 * legN) : null;
        var energyOk = (energyNeed == null || !eHave0) ? null : (eHave0 >= energyNeed);
        if (worth && energyOk === false) {
          worth = false;
          worthWhy = '体力不够走这单：Q' + (realQ || realQ) + ' × ' + legN + ' 段要 ' + energyNeed + ' 体力，现在只有 ' + eHave0;
        }
        // 2026-12-10 真机 8/20 单时卡住：手上有奖励来的 Q5 票（0 体力）时，这单的金币边际成本≈0，
        //   却仍按「全国 Q3 最低价」判 worth ⇒ pay 0.169 的单被算成 net 0.013 < 0.05 而不接，
        //   结果就是「有空票也有任务，却一单不接」。规则：区间内现有票数 ≥ 段数、体力够、真实净值 > 0 时，
        //   允许按「边际金币成本≈0」判 worth（三道闸已先跑过：真实净值≤0 / 体力不够 都不会走到这里）。
        var ownTk = 0;
        if (tkInv2) { parseTicketQs().forEach(function (q) { ownTk += Number(tkInv2[q] || 0); }); }
        var ownCover = !!(legN && ownTk >= legN);
        // 自家票会用哪一档：跟真正出门时同一个口径（区间顺序里第一档有货的），不能拿 Q1 当「最便宜」
        var ownQ = null;
        try { ownQ = ticketLegQ(tkInv2 || {}); } catch (e) { ownQ = null; }
        var ownPct = (ownQ && TICKET_ENERGY_PCT[ownQ] != null) ? TICKET_ENERGY_PCT[ownQ] : null;
        var ownEnergyNeed = (ownPct != null && maxE0 && legN) ? Math.round(ownPct * maxE0 * legN) : null;
        var ownEnergyOk = (ownEnergyNeed == null || !eHave0) ? null : (eHave0 >= ownEnergyNeed);
        if (!worth && ownCover && ownEnergyOk !== false && realNet != null && realNet > 0 && pay > 0.05) {
          worth = true;
          worthWhy = '自家票可覆盖 ' + legN + ' 段（区间内现有 ' + ownTk + ' 张，用 Q' + (ownQ || '?') + ' 需体力 '
            + (ownEnergyNeed == null ? '未知' : ownEnergyNeed) + ' / 现有 ' + (eHave0 || '未知') + '）：金币边际成本≈0，净值按报酬 ' + fmtNum(pay) + ' G';
        }
        rows.push({ id: m.id, pay: pay, cargoGold: cargoGold, tkq: tkq, tkGold: tkGold, profitGold: profitGold,
          tkPart: tkPart, ourTk: ourTk, ourEnergy: ourEnergy, tkDiff: null,
          legN: legN, legDetail: legDetail, sameCountry: sameCountry, tkUnit: tkUnit, ticketCostGold: ticketCostGold,
          realCost: realCost, realNet: realNet, realErr: realErr, realQ: realQ,
          energyNeed: energyNeed, energyHave: eHave0 || null, energyOk: energyOk,
          q3Country: (q3 && q3.country) || null, q3Supply: (q3 && q3.supply) || 0, _legQ: 0,
          originGold: (needFlyOrigin ? tkUnit : 0), destGold: (needFlyDest ? tkUnit : 0), destQ: 3, destStock: false, dbgOriginId: originId, dbgDestId: destId, dbgHereId: hereId, dbgNeedFly: needFly, haveGrantQ: haveGrantQ, cheapQ: cheapQ,
          ourTripGold: ourTrip, tripErr: tripErr, costKnown: costKnown, ticketGranted: tkq || null, cargoTkQ: cargoTkQ, originId: originId, originName: (m.origin && m.origin.name) || '',
          destId: destId, destName: (m.destination && m.destination.name) || '',
          itemId: itemId, itemQ: itemQ, qty: qty, net: net, worth: worth, worthWhy: worthWhy });
      }
      var stD = (st && (st.data || st)) || {};
      var lim = (d && d.limits) || {};
      var today = Number(lim.delivered_today != null ? lim.delivered_today : (stD.deliveries_today != null ? stD.deliveries_today : 0)) || 0;
      var limit = Number(lim.per_day != null ? lim.per_day : (stD.deliveries_limit != null ? stD.deliveries_limit : (cfg.p1.bread.courierMax || 20))) || 20;
      var declinesLeft = (lim.declines_left != null) ? Number(lim.declines_left) : null;
      var stateName = String((d && d.state) || '') || null;
      var worthCount = rows.filter(function (r) { return r.worth === true; }).length;
      state.courier = { ok: true, at: Date.now(), today: today, limit: limit, declinesLeft: declinesLeft, state: stateName, rows: rows, worthCount: worthCount };
      return { ok: true, code: 'E_COURIER_OK', today: today, limit: limit, declinesLeft: declinesLeft, state: stateName, rows: rows };
    } catch (e) {
      state.courier = { at: Date.now(), err: String(e && e.message || e) };
      return { ok: false, code: 'E_COURIER_FAIL', note: String(e && e.message || e) };
    }
  }
  // 机票一次买齐：需要 N 张 → 全网找最便宜档位（同档最低价）→ 算出「在哪国买」
  // 2026-12-06 用户口径：快递单自带的票是 Q3；批量买票先按单子的票档找，其次按用户给的机票 Q 顺序，
  // 找得到就「在哪国、多少钱一张、够不够」，找不到就如实说试过哪些档没挂单。
  async function bulkTicketPlan(need, preferQ) {
    var n = Math.max(1, Number(need) || 1);
    var ladder = parseTicketQs();
    // 2026-12-08 用户口径：买哪档票也只认设置里填的区间；preferQ（货票档）只有在区间里出现过才置顶。
    if (preferQ && ladder.indexOf(Number(preferQ)) >= 0) ladder = [Number(preferQ)].concat(ladder.filter(function (x) { return Number(x) !== Number(preferQ); }));
    var tried = [];
    for (var i = 0; i < ladder.length && i < 4; i++) {
      var q = Number(ladder[i]) || 3;
      try {
        var cmp = await xmCompare(13 + (Number(q) || 3), q, n, true);   // 票 item = 13+q（Q1=14 … Q5=18）
        var best = (cmp && (cmp.bestDeep || cmp.best)) || null;
        if (!best) { tried.push('Q' + q + ' 无挂单'); continue; }
        return { ok: true, need: n, q: q, countryId: best.id, country: best.name, unitGold: best.unitGold, unitLocal: best.unitLocal, curName: best.curName, supply: best.supply, totalGold: best.unitGold * n, enough: Number(best.supply) >= n };
      } catch (e) { tried.push('Q' + q + ' 读失败'); }
    }
    return { ok: false, code: 'E_TICKET_NO_OFFER', need: n, note: '试过的票档都没挂单：' + tried.join(' / ') };
  }
  // 2026-12-08 用户口径（原文：「肯定是没票的话要自动买啊，买的区间也是让用户来填，之前就是这样设计的。
  //   然后买之前还要扫描下全球市场的价格，去最便宜的地方买。」）：bulkTicketPlan 只出计划，
  //   真正「下单」这一环原来缺着（只写了一条日志）。这里补上执行：
  //   全球比价（bulkTicketPlan 已按用户区间做过）→ 本国买 or 飞最便宜的国家买 → 真发 /market/buy → 回读库存验证。
  async function ticketOffersHere() {
    var d = await apiRead('/market/get', { method: 'POST', form: {} });
    return (d && d.data && d.data.offers) || [];
  }
  // 2026-12-08 Human：「买票的范围取决于玩家设置的范围，至于优先级，我认为在玩家设置的范围内，
  //   哪个性价比最高就先买哪个。」⇒ 区间仍由用户填（parseTicketQs 的 [5 → 4 → 3]），
  //   但「区间内先买哪档」不再按区间顺序、也不按单价，而是按**一趟飞行的总成本**排序：
  //     总成本 = 这张票要花的钱（折成 Gold）+ 这档票让这趟多烧的体力（折成 Gold）
  //   Q 越高耗体力越少、票越贵；只看单价会挑到「便宜但更费体力」的档，所以必须把两边一起算。
  function travelOptGold(plan, q) {
    var os = (plan && plan.ok && plan.ticket && plan.ticket.options) || [];
    for (var i = 0; i < os.length; i++) {
      if (Number(os[i].q) === Number(q) && isFinite(Number(os[i].totalGold))) {
        return { total: Number(os[i].totalGold), energy: Number(os[i].energyGold || 0) || 0, ticket: Number(os[i].ticketGold || 0) || 0 };
      }
    }
    return null;
  }
  async function ticketOfferInRange(offers, ladder, valueCtx) {
    var best = null;
    var planRef = (valueCtx && valueCtx.travelPlan) || null;
    for (var i = 0; i < (offers || []).length; i++) {
      var o = offers[i]; if (!o) continue;
      var iid = Number(o.item_id), q = Number(o.quality);
      if (!(iid >= 14 && iid <= 18)) continue;          // 票 item = 13 + q
      if (q !== iid - 13) continue;
      if (ladder.indexOf(q) < 0) continue;               // 只在用户填的区间里挑
      if (!(Number(o.supply) > 0)) continue;
      var v = Number(o.value);
      if (!isFinite(v) || v <= 0) continue;
      var curId = (o.currency && typeof o.currency === 'object') ? (o.currency.id != null ? o.currency.id : null) : (o.currency_id != null ? o.currency_id : null);
      var curName = (o.currency && typeof o.currency === 'object') ? (o.currency.name || null) : null;
      // 票价折 Gold：汇率读不到就退化成比单价（宁可退化，也不能把「性价比」算错还硬选）
      var priceGold = null;
      try { var rt = curId != null ? await fxRateFor(Number(curId)) : null; if (rt != null && isFinite(Number(rt))) priceGold = v * Number(rt); } catch (e) { priceGold = null; }
      var en = planRef ? travelOptGold(planRef, q) : null;
      var energyGold = en ? en.energy : null;
      var score = null;
      if (priceGold != null && energyGold != null) score = priceGold + energyGold;
      var cand = { offerId: String(o.id), q: q, unitLocal: v, supply: Number(o.supply), curId: curId, curName: curName,
                   priceGold: priceGold, energyGold: energyGold, score: score };
      var cmp = null;
      if (score != null) cmp = (best && best.score != null) ? (score < best.score ? -1 : (score === best.score ? 0 : 1)) : -1;
      else if (!best || best.score == null) cmp = (!best || v < best.unitLocal) ? -1 : 1;   // 都算不出性价比时退回比单价
      else cmp = 1;                                                                          // 有一个能算的，就选能算的那个
      if (!best || cmp < 0) best = cand;
    }
    return best;
  }
  // 2026-12-10：区间内「可以烧掉的那张票」选档。courierBuyTickets 里原本直接调 pickLegQ()，
  //   但那个 pickLegQ 是另一个函数内部的局部函数（模块作用域里并不存在）——这条路径此前从没执行过
  //   （要同时满足「勾了自动买机票」+「跨国买货要飞」），真机第一次走到就 ReferenceError。
  //   这里补一个模块级版本；skipQ 用于跳过不能烧的货票档。
  function ticketLegQ(map, skipQ) {
    var qs = parseTicketQs();
    for (var i = 0; i < qs.length; i++) {
      var q = Number(qs[i]);
      if (skipQ && Number(skipQ) === q) continue;
      if (Number((map || {})[q] || 0) > 0) return q;
    }
    return null;
  }
  async function courierBuyTickets(need, preferQ, ctx) {
    var opts = ctx || {};
    var out = { ok: false, code: 'E_TICKET_BUY_NOOP' };
    var n = Math.max(1, Number(need) || 1);
    var bc = breadCfg();
    if (bc.autoBuyTicket !== true) { out.code = 'E_TICKET_BUY_OFF'; out.note = '设置里「自动买机票」没勾：这轮不动手'; return out; }
    var ladder = parseTicketQs();
    out.ladder = ladder;
    var plan = await bulkTicketPlan(n, preferQ);
    out.plan = plan;
    if (!plan || !plan.ok) { out.code = (plan && plan.code) || 'E_TICKET_NO_OFFER'; out.note = (plan && plan.note) || ''; return out; }
    var here = ((locInfo() || {}).countryId) || null;
    var invMap = null;
    try { invMap = await ticketInvCount(true); } catch (e) { invMap = null; }
    var spare = 0;
    if (invMap) { for (var i = 0; i < ladder.length; i++) { spare += Number(invMap[ladder[i]] || 0); } }
    if (preferQ) spare -= 0;   // 货票档位本来就不在「能用的票」里，无需额外扣
    var flew = false;
    // 2026-12-08 Human 第 2 条：「可以更激进，有一张也飞，没必要一定要两张，因为我是为了训练获取更多经验，
    //   而关键的点是训练不需要再本国，在哪都可以训练。」⇒ 手上只要还有 1 张区间内的票就敢飞过去买
    //   （飞过去烧掉那张，到了最便宜的地方立刻补足）。
    // 2026-12-10 真机 #48255：为了一单快递买票时，「飞到最便宜的国家再买」会把人挪出任务出发国，
    //   紧接着的 /courier/accept 必然失败（can no longer be accepted）——省下的几分钱换一张废票。
    //   快递路径一律带 noFly：人在哪就在哪买（贵一点但可执行）；跨市场搬货（P0）不受影响。
    var noFly = !!(opts && opts.noFly);
    if (!noFly && here != null && plan.countryId != null && String(plan.countryId) !== String(here) && spare >= 1) {
      var fq = ticketLegQ(invMap || {});
      if (fq != null) {
        try {
          var tr = await travelTo(Number(plan.countryId), fq);
          out.travel = tr;
          if (tr && tr.ok) { flew = true; try { ticketInvCache = { at: 0, map: null }; } catch (e) { } }
        } catch (e) { out.travelErr = String(e); }
      }
    }
    var offers = null;
    try { offers = await ticketOffersHere(); } catch (e) { offers = null; }
    // 性价比要用「这趟飞行」的能耗来折金：优先用快递单的目的国（ctx.destCountry），没有就用最便宜国
    var tripDest = Number((opts && opts.destCountry) || plan.countryId || 0) || null;
    var planRef = null;
    try { planRef = tripDest ? await travelPlanTo(tripDest) : null; } catch (e) { planRef = null; }
    var pick = offers ? await ticketOfferInRange(offers, ladder, { travelPlan: planRef }) : null;
    out.where = flew ? '到了最便宜的国家买' : (here != null && String(plan.countryId) === String(here) ? '本来就在最便宜的国家' : '在本国买（手上没有区间内的票可飞）');
    if (!pick) {
      out.code = 'E_TICKET_NO_LOCAL_OFFER';
      out.note = '当前所在国的挂单里没有你区间 ' + '[' + ladder.map(function (x) { return 'Q' + x; }).join(' → ') + '] 内的机票（全球最便宜在 ' + (plan.country || '?') + '：' + fmtNum(plan.unitGold) + ' G/张）';
      log('warn', '赚金币', '买票没成：' + out.note);
      return out;
    }
    var want = Math.min(n, pick.supply);
    var costLocal = pick.unitLocal * want;
    try { if (pick.curId != null) await fxEnsureLocal(pick.curId, costLocal); } catch (e) { out.fxErr = String(e); }
    var r = await p2xBuy({ type: 13 + pick.q, quality: pick.q, rate: pick.unitLocal, amount: want, offerId: pick.offerId, preBalance: null });
    out.buy = r;
    if (!r || !r.ok) {
      out.code = (r && r.code) || 'E_TICKET_BUY_FAIL';
      out.note = '下单没过（' + ((r && (r.reason || r.code)) || '') + '）：offer ' + pick.offerId + ' ×' + want + ' 张 Q' + pick.q;
      log('warn', '赚金币', '买票没成：' + out.note);
      return out;
    }
    try { ticketInvCache = { at: 0, map: null }; } catch (e) { }
    var after = null;
    try { after = await ticketInvCount(true); } catch (e) { after = null; }
    out.after = after;
    out.ok = true;
    out.code = 'E_TICKET_BUY_OK';
    out.q = pick.q;
    out.bought = want;
    out.paidLocal = costLocal;
    out.value = { q: pick.q, priceGold: pick.priceGold, energyGold: pick.energyGold, score: pick.score };
    out.note = '买了 ' + want + ' 张 Q' + pick.q + ' 机票（' + out.where + '，' + fmtNum(pick.unitLocal) + (pick.curName ? ' ' + pick.curName : '') + '/张'
      + (pick.score != null ? '；区间内性价比最高：票价折 ' + fmtNum(pick.priceGold) + ' G + 这趟耗能折 ' + fmtNum(pick.energyGold) + ' G' : '')
      + '）；仓库现有 ' + (after ? ladder.map(function (x) { return 'Q' + x + '×' + Number(after[x] || 0); }).join(' ') : '（没读到）');
    log('info', '赚金币', out.note);
    return out;
  }
  // 2026-12-07 Human：快递开关打开后必须真的开始跑 —— 原来只有「算一次收益」和开机才跑，
  //   所以用户点开开关看起来毫无反应。现在：开＝立刻跑一单，之后每 goldEvery 秒再看一次；关＝停。
  var goldTimer = null;
  // 2026-12-10：看门狗与「本轮正在跑」要互斥，否则看门狗补的那根定时器会和本轮 finally 里的那根并存，
  //   两个 tick 同时跑同一批单（重复接单请求会被服务端拒，日志也会花）。
  var goldTickRunning = false;
  function goldEveryMs() {
    var v = Number(cfg.ui && cfg.ui.goldEvery);
    if (!isFinite(v) || v < 30) v = 120;
    return Math.round(v * 1000);
  }
  function goldAutoTick() {
    goldTimer = null;
    Promise.resolve().then(async function () {
      if (goldTickRunning) {      // 上一轮还没跑完：不并发，等下一轮
        try { log('info', '赚金币', '上一轮还没跑完，这一轮跳过'); } catch (e0) { }
        if (goldModeOn() && cfg.ui && cfg.ui.autoCourier === true) goldTimer = setTimeout(goldAutoTick, goldEveryMs());
        return;
      }
      goldTickRunning = true;
      try {
        // 2026-12-08 任务驱动（questDriven 默认关）：任务要「配送」时，即使快递开关没开也跑一单，
        //   跑够次数（need 归零）自动停 —— 与「不为跑快递而跑快递」同一个口径。
        // 2026-12-10 真机：跑到 20/20 之后，questWants('courier') 每轮还要扫任务表并连带 53 国汇率
        //   （日志里一串「汇率可疑 currency=4x」就是这么来的），纯噪声。上一轮已确认「今日已满」就直接短路。
        var capKnown = false;
        try { capKnown = !!(state.courier && state.courier.code === 'E_COURIER_DAILY_LIMIT'); } catch (e0) { capKnown = false; }
        if (!capKnown) {
          // 2026-12-10：刷新后的第一轮从盘上读「今天已满」，省掉那一次任务表 + 53 国汇率扫描
          try {
            var ccap0 = rawGet(keyFor('ccap'));
            if (ccap0 && ccap0.day === new Date().toDateString() && Number(ccap0.today || 0) >= Number(ccap0.limit || 20)) {
              capKnown = true;
              state.courier = { today: Number(ccap0.today) || 0, limit: Number(ccap0.limit) || 20, rows: [], worthCount: 0, code: 'E_COURIER_DAILY_LIMIT', fromStore: true };
            }
          } catch (e0) { }
        }
        var qc = { want: false };
        if (!capKnown) { try { qc = await questWants('courier'); } catch (e0) { qc = { want: false }; } }
        var wantRun = goldModeOn() && (cfg.ui && (cfg.ui.autoCourier === true)) && !AUTO.running && !capKnown;
        if (!wantRun && qc.want && goldModeOn() && !AUTO.running) {
          wantRun = true;
          AUTO.goldQuestWhy = qc.why;
        }
        if (wantRun) { AUTO.goldIdleWhy = ''; await goldRunOnce(); }
        else {
          // 2026-12-07 Human：点了开关却「看着没反应」多半是被这三条挡住，必须写清楚
          var why = '';
          if (!goldModeOn()) why = '当前是练级模式（赚金币功能只在赚金币模式下跑，点左侧「赚金币模式」才动）';
          else if (!(cfg.ui && cfg.ui.autoCourier === true)) why = '快递开关是关着的';
          else if (AUTO.running) why = '练级模式正在跑（两个模式二选一：先停练级再跑这个）';
          else if (capKnown) why = '今日快递已满 ' + ((state.courier && state.courier.today) || 0) + '/' + ((state.courier && state.courier.limit) || 20) + ' 单，等明天（这一轮不扫票、不接单）';
          if (why && AUTO.goldIdleWhy !== why) { AUTO.goldIdleWhy = why; log('info', '赚金币', '自动循环这轮没动：' + why); }
        }
      } catch (e) {
        log('warn', '赚金币', '自动循环这一轮出错（继续等下一轮）：' + ((e && e.message) || e));
      } finally {
        goldTickRunning = false;
        if (goldModeOn() && cfg.ui && cfg.ui.autoCourier === true) goldTimer = setTimeout(goldAutoTick, goldEveryMs());
      }
    });
  }
  function goldAutoStart(why) {
    try {
      if (goldTimer) { log('info', '赚金币', '自动循环已经在跑（' + (why || '') + '）'); return goldAutoStartDone(); }
      goldTimer = setTimeout(goldAutoTick, 800);
      log('info', '赚金币', '快递自动循环已启动：' + (why || '') + '（每 ' + Math.round(goldEveryMs() / 1000) + ' 秒检查一次，练级模式在跑时不抢）');
      if (!goldModeOn()) log('warn', '赚金币', '注意：现在是练级模式，这个开关暂时不会动；点「赚金币模式」才跑');
      else log('info', '赚金币', '第一次扫描现在开始（要算两段机票钱，大约十几秒出结果）');
      return goldAutoStartDone();
    } catch (e) { return null; }
  }
  function goldAutoStartDone() { try { renderGoldSec(); } catch (e) { } return true; }
  function goldAutoStop(why) {
    try {
      if (goldTimer) { clearTimeout(goldTimer); goldTimer = null; log('info', '赚金币', '快递自动循环已停：' + (why || '关掉了')); }
      try { renderGoldSec(); } catch (e) { }
    } catch (e) { }
  }
  // 2026-12-10 真机：自动循环会静默死掉 —— 17:07 之后再没有一次 tick（60 秒观测 logBefore=120 / logAfter=120，
  //   而 visibility=visible、cfg.ui.mode=gold、autoCourier=true 全部正常）。人开着页面离开时就没人会发现这件事。
  //   30 秒看门狗：模式开 + 开关开 + 没有 timer 就补启，并留下 warn 便于事后对账。
  var goldWatchdog = null;
  function goldWatchStart() {
    if (goldWatchdog) return;
    goldWatchdog = setInterval(function () {
      try {
        if (goldTimer) return;                       // 定时器在，说明循环活着
        if (goldTickRunning) return;                 // 本轮正在跑，等它自己的 finally 续上
        if (!goldModeOn()) return;                   // 练级模式时不抢
        if (AUTO.running) return;                    // 练级正在跑时不抢
        if (!(cfg.ui && cfg.ui.autoCourier === true)) return;
        goldTimer = setTimeout(goldAutoTick, 800);
        log('warn', '赚金币', '看门狗：自动循环的定时器不在了，已补启（30 秒巡检）');
      } catch (e) { }
    }, 30000);
  }
  async function goldRunOnce() {
    // 2026-12-06 Human：两个模式二选一——练级模式正在跑时，赚金币功能不动手
    if (AUTO.running) {
      log('info', '模式', '练级模式正在跑，赚金币这一轮不动手（两个模式二选一）');
      return { ok: false, code: 'E_LEVEL_MODE_RUNNING', note: '练级模式正在运行' };
    }
    var p = null;    // 2026-12-06 挖金矿从界面移除，这里也不再算它（省掉一次 53 国扫描）
    var c = await courierScan();
    var needTrips = 0;
    (c.rows || []).forEach(function (r) { if (r.worth === true) needTrips++; });
    var firstTk = null;
    (c.rows || []).forEach(function (r) { if (r.worth === true && firstTk == null && r.tkq) firstTk = r.tkq; });
    var bulk = needTrips ? await bulkTicketPlan(needTrips, firstTk) : { ok: false, code: 'E_TICKET_NO_NEED' };
    log('info', '赚金币', '快递：' + (c.ok ? (c.today + '/' + c.limit + ' 单，值得做 ' + needTrips + ' 单' + (needTrips === 0 ? '（每单净值都不够，这轮不接）' : ''))
      : (c.code === 'E_COURIER_DAILY_LIMIT' ? ('今日 ' + c.today + '/' + c.limit + ' 单已达上限，等明天（这一轮不扫票、不接单）') : ('读不到（' + c.code + '）')))
      + (bulk.ok ? ('；要买 ' + bulk.q + ' 档机票 ' + bulk.need + ' 张，最便宜在 ' + bulk.country + '（' + fmtNum(bulk.unitGold) + ' G/张）') : ''));
    // 快递开关开着 + 今日没到上限 → 真做一单（接单 → 飞交货地 → 交货）
    var didOne = null;
    var boughtTk = null;
    // 2026-12-08 用户口径：快递要跑但区间里一张票都没有 → 真去买（全球比价 → 本国买或飞过去买）
    var haveTk = 0;
    try { var hm0 = await ticketInvCount(true); parseTicketQs().forEach(function (q) { haveTk += Number(hm0[q] || 0); }); } catch (e) { haveTk = 0; }
    if (needTrips > 0 && haveTk <= 0 && cfg.p1 && cfg.p1.bread && cfg.p1.bread.autoBuyTicket === true) {
      try { boughtTk = await courierBuyTickets(needTrips, firstTk, { noFly: true }); } catch (e) { boughtTk = { ok: false, code: 'E_TICKET_BUY_ERR', note: String((e && e.message) || e) }; }
    }
    if ((cfg.ui && cfg.ui.autoCourier === true) && c.ok && needTrips > 0) {
      var bestC = null;
      (c.rows || []).forEach(function (r) { if (r.worth === true && (bestC == null || r.net > bestC.net)) bestC = r; });
      var cLimit = Number((c && c.limit) || 20) || 20;
      var cToday = Number((c && c.today) || 0) || 0;
      if (bestC && cToday < cLimit) {
        try { didOne = await courierDoOne(bestC.id); } catch (e) { didOne = { ok: false, code: 'E_COURIER_DO_ERR', note: String((e && e.message) || e) }; }
        log(didOne && didOne.ok ? 'info' : 'warn', '赚金币', '快递 #' + bestC.id + (didOne && didOne.ok
          ? (' 做完了：到手 ' + fmtNum(didOne.gold) + ' G')
          : (' 没做成（' + ((didOne && didOne.code) || '?') + '）')));
        if (didOne && didOne.ok) { try { await courierScan(); } catch (e) { } }
      } else {
        log('info', '赚金币', '快递：今天已经 ' + cToday + '/' + cLimit + ' 单，本轮不接');
      }
    }
    return { ok: true, code: 'E_GOLD_MODE_RAN', mine: p, courier: c, bulk: bulk, boughtTk: boughtTk, didOne: didOne };
  }
  // 进游戏就自动兑换（每个账号一次；没选国家前不领，因为道具要落在账号上才有意义）
  async function promoAutoOnce() {
    if (cfg.ui && cfg.ui.promoAuto === false) return { ok: false, code: 'E_PROMO_AUTO_OFF' };
    var hasC = false;
    try { hasC = hasCountry(); } catch (e) { }
    if (!hasC) return { ok: false, code: 'E_PROMO_NO_COUNTRY' };
    var key = 'ecl:v1:promoTry:' + (promoKey().replace('ecl:v1:promo:', ''));
    var last = Number(localStorage.getItem(key) || 0);
    if (last && (Date.now() - last) < 20 * 3600 * 1000) return { ok: false, code: 'E_PROMO_TRIED' };
    var codes = promoParse(cfg.p1 && cfg.p1.bread && cfg.p1.bread.promo);
    if (!codes.length) {
      try { cfg.p1.bread.promo = PROMO_AUTO_CODES.join(','); saveCfg(); } catch (e) { }
      codes = PROMO_AUTO_CODES.slice();
    }
    localStorage.setItem(key, String(Date.now()));
    var r = null;
    try { r = await promoRedeem(); } catch (e) { return { ok: false, code: 'E_PROMO_ERR', note: String(e && e.message || e) }; }
    log('info', '兑换码', '进游戏自动兑换：领到 ' + ((r && r.got) || 0) + ' 个码，跳过 ' + ((r && r.skip) || 0) + ' 个');
    return r || { ok: false, code: 'E_PROMO_NONE' };
  }

  async function promoRedeem() {
    var codes = promoParse(cfg.p1 && cfg.p1.bread && cfg.p1.bread.promo);
    if (!codes.length) { log('warn', '兑换码', '还没填码（形如 PE8E-0L79-XNYH，多个用逗号或空格分开）'); return { ok: false, code: 'E_PROMO_NO_CODE' }; }
    var led = promoLedger(), st = [], got = 0, skip = 0;
    for (var i = 0; i < codes.length; i++) {
      var c = codes[i];
      if (led[c] && led[c].ok === true) { skip++; st.push({ code: c, state: 'SKIP', note: '之前已经领过' }); continue; }
      try {
        var r = await apiWrite('/account/promo/use', { method: 'POST', form: { code: c } });
        var rc = Number((r && r.code != null) ? r.code : (r && r.json && r.json.code));
        if (rc === 200) {
          var items = (r && r.json && r.json.data && r.json.data.items) || (r && r.data && r.data.items) || [];
          var names = (items || []).map(function (x) { return (x.name || ('item ' + x.id)) + '×' + (x.amount || x.quantity || '?'); }).join('、');
          led[c] = { ok: true, at: Date.now(), items: names };
          got++; st.push({ code: c, state: 'OK', note: names });
          log('ok', '兑换码', c + ' 领取成功' + (names ? ('：' + names) : ''));
        } else {
          var msg = (r && r.json && (r.json.description || r.json.message)) || ('HTTP ' + (rc || '?'));
          led[c] = { ok: false, at: Date.now(), note: String(msg) };
          st.push({ code: c, state: 'FAIL', note: String(msg) });
          log('warn', '兑换码', c + ' 没领成：' + msg);
        }
      } catch (e) {
        st.push({ code: c, state: 'ERR', note: (e && e.message) || '' });
        log('warn', '兑换码', c + ' 请求出错：' + ((e && e.message) || ''));
      }
    }
    promoSave(led);
    state.promo = { at: Date.now(), rows: st, got: got, skip: skip };
    renderSafe();
    return { ok: got > 0 || (st.length && st[0].state === 'SKIP'), code: got > 0 ? 'E_PROMO_OK' : 'E_PROMO_NONE', got: got, skip: skip, rows: st };
  }

  function promoHtml() {
    var st = state.promo;
    var led = promoLedger(), done = 0, total = 0;
    for (var k in led) { if (!Object.prototype.hasOwnProperty.call(led, k)) continue; total++; if (led[k] && led[k].ok === true) done++; }
    var lines = '';
    if (st && st.rows && st.rows.length) {
      for (var i = 0; i < st.rows.length; i++) {
        lines += '<div class="ecl-row"><span class="v ecl-sub">' + esc(st.rows[i].code) + ' · '
          + ({ OK: '已领', SKIP: '领过跳过', FAIL: '没领成', ERR: '请求出错' }[st.rows[i].state] || st.rows[i].state)
          + (st.rows[i].note ? (' ' + esc(st.rows[i].note)) : '') + '</span></div>';
      }
    }
    if (!st && total) lines = '<div class="ecl-row"><span class="v ecl-sub">已领过 ' + done + ' 个码（记在本地，不会重复请求）</span></div>';
    return '<div class="ecl-row"><span class="v"><button data-act="promoRedeem" class="ecl-btn sm">领兑换码</button></span></div>' + lines;
  }

  function questHtml() {
    var q = state.quests;
    var ui = cfg.ui || {};
    // 2026-12-06 教训：关闭开关时把明细清空了，如果这里不带开关，用户就永远打不开了
    var qAutoOff = (cfg.ui && cfg.ui.questAuto === false);
    if (!q) return '<div class="ecl-row"><span class="v"><span class="ecl-sub">▸ </span>战役<span class="ecl-sub">（'
      + (qAutoOff ? '开关关着，不做任务' : '还没扫，开开关后会自动扫') + '）</span></span>'
      + '<label title="关掉就不扫任务、不领奖励、不做任务"><input type="checkbox" data-qauto="1"' + (qAutoOff ? '' : ' checked') + '></label></div>';
    if (!q.ok) return '<div class="ecl-row"><span class="v">▸ 战役<span class="ecl-sub">扫失败：' + esc('扫失败：' + (q.err || '')) + '</span>'
      + '<label title="关掉就不扫任务、不领奖励、不做任务"><input type="checkbox" data-qauto="1"' + ((cfg.ui && cfg.ui.questAuto === false) ? '' : ' checked') + '></label></div>';
    // 2026-12-06 Human：战役默认收起，点标题才展开
    var open = ui.openQuest === true;
    var mode = q.mode === 'all' ? 'all' : 'calc';
    var out = [];
    // 2026-12-06 Human：折叠箭头搬到左边（与上面两块一致），右侧放任务总开关
    var qAuto = !(cfg.ui && cfg.ui.questAuto === false);
    var headTxt = '共 ' + q.rows.length + ' 条 · 待领 ' + q.claimable + (q.skippedPolitical ? ' · 政治跳过 ' + q.skippedPolitical : '');
    out.push('<div class="ecl-row" data-act="foldQuest" style="cursor:pointer"><span class="v">'
      + (open ? '▾ ' : '▸ ') + '战役'
      + (open ? '<span class="ecl-sub"> · ' + esc(headTxt) + '</span>' : '<span class="ecl-sub">（' + esc(headTxt) + '）</span>')
      + '</span><label title="关掉就不扫任务、不领奖励、不做任务"><input type="checkbox" data-qauto="1"' + (qAuto ? ' checked' : '') + '></label></div>');
    if (!open) return out.join('');
    out.push('<div class="ecl-row"><span class="k">战役走法</span><span class="v">'
      + '<select data-qmode="questMode">'
      + '<option value="calc"' + (mode === 'calc' ? ' selected' : '') + '>按脚本计算（挑性价比高的）</option>'
      + '<option value="all"' + (mode === 'all' ? ' selected' : '') + '>全走战役（按顺序都做）</option>'
      + '</select></span></div>');
    if (q.worth && q.worth.length) {
      out.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('待领：' + q.worth.slice(0, 3).map(function (w) { return '#' + w.id + ' ' + (w.note || w.name); }).join(' | ')) + '</span></div>');
    }
    if (mode === 'all') {
      var nxAll = (q.nextAll || q.next || []).map(function (p) { return stepText(p, false); }).join(' ｜ ');
      out.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('按顺序，下一步：' + (nxAll || '（各线都做完了）')) + '</span></div>');
    } else {
      var picked = (q.next || []).map(function (p) { return stepText(p, true); }).join(' ｜ ');
      out.push('<div class="ecl-row"><span class="v">' + esc('按性价比，优先做：' + (picked || '（没有净值为正的，这轮不做任务）')) + '</span></div>');
      // 2026-12-06 Human：「这段文字没有显示的必要」——「先不做：…#（算不出净值）」整行不再上屏
      //   数据仍留在 state.quests.skipped 里，排查时看 debug 就够
      void q.skipped;
    }
    if ((q.nextAll || q.next || []).some(function (p) { return p.next.abroad; })) {
      out.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('要出国做：一趟 ≈ ' + (q.travelGold == null ? '?' : fmtNum(q.travelGold)) + ' G（机票 + 能量折金），已从奖励里扣掉再比') + '</span></div>');
    }
    return out.join('');
  }
  // 2026-12-06：工作（经济线第一步就是「Start your daily work shift」，10 Gold 奖励）
  // 站点调用形状：GET /jobs/status → GET /market/jobs/offers?country_id&filter=qualified&page → POST /jobs/accept {offerid} → POST /jobs/work（空 body）
  var workState = { at: 0, status: null, offers: null, last: null };
  async function workStatus() {
    var resp = await rawFetch(API + '/jobs/status', {
      method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
    });
    var j = await resp.json();
    var d = (j && j.data) || {};
    workState.at = Date.now();
    workState.status = d;
    return d;
  }
  // 自己的国家 id：显式参数 > 快照 > state.region > 现场读 getuser（绝不猜 18）
  async function workCountryId(explicit) {
    if (explicit != null && Number(explicit) > 0) return Number(explicit);
    var sn = state.snapshot || {};
    if (sn.countryId != null && Number(sn.countryId) > 0) return Number(sn.countryId);
    if (sn.country && sn.country.id != null && Number(sn.country.id) > 0) return Number(sn.country.id);
    if (state.region && state.region.country && state.region.country.id != null) return Number(state.region.country.id);
    try {
      var d = await apiGetUser();
      if (d && d.region && d.region.country && d.region.country.id != null) {
        state.region = d.region;
        return Number(d.region.country.id);
      }
      if (d && d.nationality && d.nationality.id != null) return Number(d.nationality.id);
    } catch (e) { }
    return 0;
  }
  async function workOffers(countryId) {
    var cid = await workCountryId(countryId);
    if (!cid) {
      log('warn', '工作', '读不到自己的国家（不猜 18：猜错会被服务端以「与招聘的公司不在同一国家」拒绝）');
      workState.offers = [];
      return [];
    }
    var resp = await rawFetch(API + '/market/jobs/offers?country_id=' + encodeURIComponent(String(cid)) + '&filter=qualified&page=1', {
      method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
    });
    var j = await resp.json();
    var dd = (j && j.data) || {};
    var list = Array.isArray(dd) ? dd : (dd.offers || []);
    // 只看能接的（blocking_reasons 为空）且还缺人的；按净工资排，同工资按质高优先
    // 服务端虽然按 country_id 过滤，但实测不能全信（2 号第一次就是拿到别国岗位才被拒）；有 country 字段就再卡一遍
    var ok = list.filter(function (o) {
      if (o.blocking_reasons && o.blocking_reasons.length) return false;
      if (o.is_mine) return false;
      if (o.country && o.country.id != null && Number(o.country.id) !== Number(cid)) return false;
      return true;
    });
    ok.sort(function (a, b) {
      var na = Number(a.net_value) || 0, nb = Number(b.net_value) || 0;
      if (nb !== na) return nb - na;
      return (Number(b.company && b.company.quality) || 0) - (Number(a.company && a.company.quality) || 0);
    });
    workState.offers = ok;
    return ok;
  }
  async function workAcceptOnce(pick) {
    var ar = await rawFetch(API + '/jobs/accept', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'offerid=' + encodeURIComponent(String(pick && pick.id))
    });
    return await ar.json();
  }
  async function workShift(opts) {
    opts = opts || {};
    try {
      var st = await workStatus();
      if (st.has_worked_today === true) {
        log('info', '工作', '今天已经上过班了（下次 ' + (st.next_work_time ? new Date(Number(st.next_work_time) * 1000).toLocaleString('zh-CN') : '?') + '）');
        return { ok: true, code: 'E_WORK_ALREADY_DONE', status: st };
      }
      var cost = Number((st.energy_cost == null ? 10 : st.energy_cost)) || 10;
      if (st.energy != null && Number(st.energy) < cost) {
        log('warn', '工作', '能量不够上班（' + st.energy + ' < ' + cost + '）');
        return { ok: false, code: 'E_WORK_NO_ENERGY', status: st };
      }
      if (st.has_job !== true) {
        var cands = await workOffers(opts.countryId);
        if (!cands.length) { log('warn', '工作', '本国没有可接的岗位'); return { ok: false, code: 'E_WORK_NO_OFFER' }; }
        var pick = cands[0];
        await ensureActivity();
        var aj = await workAcceptOnce(pick);
        // 2026-12-09：国家口径不对时服务端会拒「不在同一国家」——刷新位置、按正确国家重挑一次（只重试一次）
        if (Number(aj && aj.code) !== 200 && /(不在同一国家|same country|country)/i.test(String((aj && aj.description) || ''))) {
          var cidFix = await workCountryId(0);
          if (cidFix) {
            log('warn', '工作', '接受岗位被拒（国家口径不符），按国 ' + cidFix + ' 重新挑岗');
            var c2 = await workOffers(cidFix);
            if (c2.length) { pick = c2[0]; aj = await workAcceptOnce(pick); }
          }
        }
        if (Number(aj && aj.code) !== 200) {
          log('warn', '工作', '接受岗位被拒：' + (aj && aj.description));
          return { ok: false, code: 'E_WORK_ACCEPT_FAILED', resp: aj };
        }
        log('ok', '工作', '入职：' + ((pick.company && pick.company.name) || pick.id) + '（净工资 ' + pick.net_value + ' ' + ((pick.currency && pick.currency.name) || '') + '）');
        st = await workStatus();
      }
      await ensureActivity();
      var wr = await rawFetch(API + '/jobs/work', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
      });
      var wj = await wr.json();
      var wd = (wj && wj.data) || {};
      if (Number(wj && wj.code) !== 200) {
        log('warn', '工作', '上班被拒：' + (wj && wj.description));
        return { ok: false, code: 'E_WORK_FAILED', resp: wj };
      }
      var lite = { energy: wd.energy, level: wd.level, foodlimit: wd.foodlimit, nextWorkTime: wd.nextWorkTime };
      workState.last = lite;
      log('ok', '工作', '上班完成：+2 经验 · 能量剩 ' + (wd.energy == null ? '?' : wd.energy) + (wd.level ? (' · Lv' + wd.level.level + ' ' + wd.level.exp + '/' + wd.level.expRequired) : ''));
      scheduleRender();
      return { ok: true, code: 'E_WORK_OK', data: lite, wage: (st && st.wage) || null };
    } catch (e) {
      log('warn', '工作', '上班异常：' + ((e && e.message) || e));
      return { ok: false, code: 'E_WORK_EXCEPTION', err: (e && e.message) || String(e) };
    }
  }
  // 2026-12-08 Human 第 3 条：练级模式「每天自动工作一次」
  //   用户原文：「如果账号没有工作，则自动寻找一个可以进入并且工资最高的工作，然后工作一次。
  //             如果已有工作，则保持现有工作不变，每天工作一次。」
  //   ⇒ 本函数只做三件事：① 服务端说今天已经上过班 → 立刻退出，不再发写请求；
  //     ② 有工作 → 原样按 workShift 上班（不换岗、不投简历）；③ 没工作 → workOffers 取「能进 + 净工资最高」那家入职再上班。
  async function autoWorkTick(gu) {
    if (!(cfg.p1 && cfg.p1.autoWork === true)) return { ok: false, code: 'E_WORK_OFF', note: '「每天自动工作一次」没勾' };
    try {
      var st = await workStatus();
      if (st && st.has_worked_today === true) {
        return { ok: true, code: 'E_WORK_ALREADY_DONE', note: '今天已经上过班（下次 ' + (st.next_work_time ? new Date(Number(st.next_work_time) * 1000).toLocaleString('zh-CN') : '?') + '）', status: st };
      }
      var cost = Number(st && st.energy_cost != null ? st.energy_cost : 10) || 10;
      var en = (st && st.energy != null) ? Number(st.energy) : (gu && autoBars(gu) ? autoBars(gu).energy : null);
      if (en != null && en < cost) {
        // 能量不够上班：先补能（面包/医疗包），补不上就等下一次心跳（不擅自跳过一整天）
        try { await autoRefill(gu); } catch (e) { }
        var st2 = await workStatus();
        if (st2 && st2.energy != null && Number(st2.energy) < cost) return { ok: false, code: 'E_WORK_NO_ENERGY', note: '能量不够上班（' + st2.energy + ' < ' + cost + '）', status: st2 };
        st = st2 || st;
      }
      var loc = locInfo() || {};
      var hasJob = !!(st && st.has_job === true);
      var r = await workShift({ countryId: loc.countryId });
      if (r && r.code === 'E_WORK_OK') r.note = (hasJob ? '保持现有工作，上班完成' : '新入职并上班完成');
      return r;
    } catch (e) {
      log('warn', '工作', '自动工作异常：' + ((e && e.message) || e));
      return { ok: false, code: 'E_WORK_EXCEPTION', note: (e && e.message) || String(e) };
    }
  }
  // ───── 跨国旅行（2026-12-06 Human）─────
  //   站点原文（index--wByYm-w.js @659919）：POST /account/travel，form { region_id, ticket }
  //   ticket = 用的票档（0 或负数 = 不用票，按站点 usedTicket = ticket>0 判）
  async function travelRegions(countryId) {
    var resp = await rawFetch(API + '/country/regions?country_id=' + encodeURIComponent(String(countryId)), {
      method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
    });
    var j = await resp.json();
    var regs = (j && Array.isArray(j.data)) ? j.data : [];
    return regs;
  }
  // 试算：飞到这个国家值不值（不写任何东西）
  async function travelPlanTo(countryId) {
    var cid = Number(countryId);
    var cs = await xmCountries();
    var c = (cs || []).filter(function (x) { return Number(x.id) === cid; })[0];
    if (!c) return { ok: false, code: 'E_TRAVEL_NO_COUNTRY', countryId: cid };
    var regs = await travelRegions(cid);
    if (!regs.length) return { ok: false, code: 'E_TRAVEL_NO_REGION', countryId: cid };
    var dest = regs.slice().sort(function (a, b) { return (Number(b.population) || 0) - (Number(a.population) || 0); })[0];
    var curId = (c.curId != null) ? Number(c.curId) : null; // xmCountries() 只有 {id,name,curId,curName}
    // 机票只能在「当前所在国」的市场买，所以票价/耗能按出发国算；目的国只用来定落脚区域
    var fromCid = Number((state.snapshot && state.snapshot.countryId) || 18);
    var fromCur = Number((state.snapshot && state.snapshot.currencyId) || 17);
    var tp = await tripPlanFor(fromCid, fromCur);
    var cur = (state.snapshot && state.snapshot.region && state.snapshot.region.country) ? state.snapshot.region.country.id : 18;
    return {
      ok: !!tp.ok, code: tp.ok ? 'E_TRAVEL_PLAN_OK' : (tp.code || 'E_TRAVEL_PLAN_FAIL'),
      country: { id: cid, name: c.name, currencyId: curId, currency: (c.curName || '') },
      region: { id: dest.id, name: dest.name, population: dest.population },
      fromCountryId: fromCid, fromCurrencyId: fromCur, ticket: tp, note: tp.ok ? ('飞 ' + c.name + '/' + dest.name + '：票 ' + (tp.q ? 'Q' + tp.q : '无') + ' + 耗能 ≈ ' + fmtNum(tp.totalGold) + ' G') : (tp.note || '')
    };
  }
  // 真飞：region_id + ticket（票档 0 = 不用票）。写请求，走活动信号与 406 全停。
  async function travelTo(regionId, ticketQ) {
    var rid = Number(regionId);
    if (!rid) return { ok: false, code: 'E_TRAVEL_BAD_REGION' };
    var q = Number(ticketQ) || 0;
    try { await ensureActivity(); } catch (e) { }
    var resp = await rawFetch(API + '/account/travel', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'region_id=' + encodeURIComponent(String(rid)) + '&ticket=' + encodeURIComponent(String(q))
    });
    var j = await resp.json().catch(function () { return null; });
    var okCode = Number(j && j.code) === 200;
    var d = (j && j.data) || {};
    // 2026-12-09 真机实测（账号 #65303）：体力只剩 19 时 POST /account/travel 回 400「你没有足够的能量。」，
    //   以前一律折成 E_TRAVEL_REFUSED，面板上看着像「目的地不可去」，实际只是没体力 —— 必须分家。
    var desc0 = String((j && j.description) || '');
    var noEnergy = /能量|energy/i.test(desc0);
    var noTicket = !noEnergy && /票|ticket/i.test(desc0);
    log(okCode ? 'ok' : 'warn', 'TRAVEL', (okCode ? '已飞往 region ' + rid + '（票 ' + (q > 0 ? 'Q' + q + '（指定档）' : '自动挑库存里最好的一张') + '）' : '飞行被拒：' + (desc0 || resp.status)));
    if (okCode) {
      // 2026-12-06：到岸后必须先刷新「我在哪、当地用什么币」——换汇/买货都靠它，
      //   否则会拿出发国的币种去付目的地的账（Human 说的「到岸换汇」就是这个坑）。
      try { state.snapshot = null; state.p2Offers = null; state.xm = null; } catch (e) { }
      try { await refreshLoc(); } catch (e) { }
      try { log('info', 'TRAVEL', '到岸位置：' + (locInfo().regionName || '?') + '（国 ' + (locInfo().countryId == null ? '?' : locInfo().countryId) + '，币种 ' + locInfo().currencyId + '）'); } catch (e) { }
      scheduleRender();
    }
    return { ok: okCode, code: okCode ? 'E_TRAVEL_OK' : (noEnergy ? 'E_TRAVEL_NO_ENERGY' : (noTicket ? 'E_TRAVEL_NO_TICKET' : 'E_TRAVEL_REFUSED')),
      note: okCode ? '' : desc0, regionId: rid, ticket: q, energy: d.energy == null ? null : Number(d.energy), region: d.region || null, raw: j };
  }

  function xmHtml() {
    var r = state.xm;
    var openM = !!(cfg.ui && cfg.ui.openMarket);
    var mHead = '<div class="ecl-row" data-act="foldMarket" style="cursor:pointer"><span class="v">'
      + (openM ? '▾ ' : '▸ ') + '读取市场并且判断如下：'
      + (openM ? '' : '<span class="ecl-sub">（点开看报价与折金）</span>') + '</span></div>';
    if (!r) return mHead + '<div class="ecl-row"><span class="v ecl-sub">正在拉各国报价…</span></div>';
    if (!r.ok) return mHead + '<div class="ecl-row"><span class="v ecl-sub">' + esc('没比成：' + (r.code || '')) + '</span></div>';
    if (!openM) return mHead;
    var line = '';
    if (r.best && r.local) {
      var tag = r.savePct != null ? (r.savePct > 0 ? '省 ' + Math.round(r.savePct * 100) + '%' : '本地更便宜') : '';
      line = r.best.name + ' ' + fmtNum(r.best.unitGold) + ' G/个（供 ' + r.best.supply + '）· 本地 ' + fmtNum(r.local.unitGold) + ' G/个 · ' + tag;
    }
    var deep = (r.bestDeep && r.best && r.bestDeep.id !== r.best.id) ? ('　｜够 ' + r.need + ' 个的：' + r.bestDeep.name + ' 供 ' + r.bestDeep.supply) : '';
    return mHead
      + '<div class="ecl-row"><span class="v ecl-sub">' + esc('Q' + r.q + ' 面包 · 按 ' + r.need + ' 个估') + '</span></div>'
      + '<div class="ecl-row"><span class="v ecl-sub">' + esc(line + deep) + '</span></div>'
      + '<div class="ecl-row"><span class="v ecl-sub">' + esc('折金：本地 ' + fmtNum(r.goldLocal) + ' G / 最优 ' + fmtNum(r.goldAtBest) + ' G'
        + (r.trip && r.trip.totalGold != null ? (' · 机票 Q' + r.trip.q + ' + 能量 共 ' + fmtNum(r.trip.totalGold) + ' G') : '')
        + (r.trip && r.trip.lowQ ? (' · 本国只有 Q' + r.trip.lowQ.q + ' 可买（不建议）') : '')) + '</span></div>'
      + '<div class="ecl-row"><span class="v ecl-sub">' + esc('最近比价 ' + new Date(r.verifiedAt || r.at || Date.now()).toLocaleTimeString('zh-CN') + '（每 5 分钟自动重拉）') + '</span></div>'
      + xmTripHtml(r);
  }

  var fxCache = { at: 0, rates: {}, info: {}, hist: {} };
  // 2026-12-08 Human：有人会故意挂「1 金币兑 1 单位本币」这种假汇率来骗脚本（挂单量往往只有 0.01–1），
  // 飞过去才发现真实汇率差几十上百倍，货的实际价格直接翻倍。
  // 所以汇率不能只取「最低挂牌价」：按挂单量做加权中位数 + 跟 30 天历史汇率对一遍，偏离过大就判可疑。
  var FX_SUSPECT_RATIO = 3;      // 现价与历史中位数差 3 倍以上 ⇒ 可疑（不拿它算钱）
  var FX_SPREAD_SUSPECT = 50;    // 没有历史时，盘口最高/最低差 50 倍以上 ⇒ 先判可疑，宁可不做
  function fxMedianOf(nums) {
    var a = (nums || []).filter(function (x) { return isFinite(Number(x)) && Number(x) > 0; }).map(Number).sort(function (p, q) { return p - q; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  async function fxHistRate(curId) {
    var key = String(curId);
    if (fxCache.hist[key] !== undefined) return fxCache.hist[key];
    var doc = null;
    try { doc = await mhGet('fx', 'cur:' + key); } catch (e) { doc = null; }
    var rows = (doc && Array.isArray(doc.d)) ? doc.d : [];
    var vals = [];
    for (var i = 0; i < rows.length; i++) { var r = Number(rows[i] && rows[i][1]); if (isFinite(r) && r > 0) vals.push(r); }
    var med = fxMedianOf(vals);
    fxCache.hist[key] = med;
    return med;
  }
  // 纯函数：盘口 → 稳健汇率。rows = [{rate, amount}]（/market/coin/get?transaction=SELL）
  function fxRobustPick(rows, hist) {
    var list = [];
    for (var i = 0; i < (rows || []).length; i++) {
      var rt = Number(rows[i] && rows[i].rate), am = Number(rows[i] && rows[i].amount);
      if (!isFinite(rt) || rt <= 0) continue;
      if (!isFinite(am) || am <= 0) am = 0;
      list.push({ rate: rt, amount: am });
    }
    if (!list.length) return { ok: false, code: 'E_FX_NO_OFFER', why: '这个币种没有 SELL 挂单' };
    list.sort(function (p, q) { return p.rate - q.rate; });
    var total = 0, minR = list[0].rate, maxR = list[list.length - 1].rate;
    for (var j = 0; j < list.length; j++) total += list[j].amount;
    // 加权中位数：挂单量大的价位才算「市场汇率」，1 张 0.01 的假单改不了它
    var acc = 0, medR = list[0].rate, medShare = 1;
    if (total > 0) {
      for (var k = 0; k < list.length; k++) { acc += list[k].amount; if (acc >= total / 2) { medR = list[k].rate; medShare = total ? (list[k].amount / total) : 0; break; } }
    } else {
      medR = fxMedianOf(list.map(function (x) { return x.rate; }) || []) || list[0].rate;   // 全都没量：退回普通中位数
      medShare = 0;
    }
    var out = { ok: true, rate: medR, method: 'weighted-median', offersN: list.length, min: minR, max: maxR, depth: total, medShare: medShare, hist: (isFinite(Number(hist)) && Number(hist) > 0) ? Number(hist) : null, suspect: false, why: null };
    var h = out.hist;
    if (h != null) {
      var ratio = medR > h ? (medR / h) : (h / medR);
      if (ratio >= FX_SUSPECT_RATIO) {
        // 现价和历史差太多：宁可拿历史中位数算钱，也不信这个盘口
        out.suspect = true;
        out.why = '盘口汇率 ' + medR + ' 与 30 天历史 ' + h + ' 差 ' + (Math.round(ratio * 100) / 100) + ' 倍';
        out.rate = h; out.method = 'hist-median';
      }
    } else if (minR > 0 && (maxR / minR) >= FX_SPREAD_SUSPECT) {
      out.suspect = true;
      out.why = '盘口从 ' + minR + ' 到 ' + maxR + ' 差 ' + Math.round(maxR / minR) + ' 倍，又没有历史可对照（先不用它算钱）';
      out.rate = null; out.method = 'refuse';
    }
    if (out.rate != null && total > 0 && medShare > 0 && medShare < 0.03 && out.method === 'weighted-median') {
      // 中位数只由一个薄单撑着（<3% 的量）：也标可疑，但仍给出数值供人看
      out.suspect = true;
      out.why = '撑住中位数的挂单只占 ' + (Math.round(medShare * 1000) / 10) + '% 的量';
    }
    return out;
  }
  async function fxRateInfo(curId, opts) {
    var key = String(curId);
    var ttl = (opts && opts.ttlMs != null) ? Number(opts.ttlMs) : 600000;
    if (fxCache.info[key] && (Date.now() - (fxCache.info[key].at || 0)) < ttl) return fxCache.info[key];
    var info = { ok: false, cur: Number(key), at: Date.now(), code: 'E_FX_UNKNOWN' };
    try {
      var resp = await rawFetch(API + '/market/coin/get', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'currency_id=' + encodeURIComponent(key) + '&transaction=SELL'
      });
      var j = await resp.json();
      var arr = (j && Array.isArray(j.data)) ? j.data : [];
      var hist = await fxHistRate(key);
      var pick = fxRobustPick(arr, hist);
      if (pick.ok) {
        info = { ok: pick.rate != null, cur: Number(key), at: Date.now(), rate: pick.rate, method: pick.method, suspect: !!pick.suspect, why: pick.why, offersN: pick.offersN, min: pick.min, max: pick.max, depth: pick.depth, medShare: pick.medShare, hist: pick.hist, code: pick.rate == null ? 'E_FX_SUSPECT_REFUSED' : 'OK' };
        if (info.ok) {
          fxCache.rates[key] = pick.rate;
          fxCache.at = Date.now();
          try { mhRecordFx(key, pick.rate); } catch (e) { }
        } else {
          fxCache.rates[key] = null;
        }
        if (pick.suspect) {
          // 每个币种只报一次，免得把日志淹了
          var sk = 'suspectLog:' + key;
          if (!fxCache[sk]) { fxCache[sk] = true; log('warn', 'FX', '汇率可疑 currency=' + key + '：' + pick.why + (pick.method === 'hist-median' ? '（改用 30 天历史 ' + pick.rate + ' G 算钱）' : '（这一国先不算钱）')); }
        }
      } else {
        info = Object.assign(info, { code: pick.code, why: pick.why });
      }
      // 2026-12-06：比对 53 国时每个币种都会走到这里，全打印会把日志淹掉 —— 只留本国币那行
      if (String(key) === String((state.snapshot && state.snapshot.currencyId) || 17)) {
        log('info', 'FX', '汇率 currency=' + key + '：1 本币 = ' + (info.rate == null ? '?' : info.rate) + ' G（' + (info.method || '-') + ' · SELL 盘口 ' + arr.length + ' 条 · 中位量占比 ' + (info.medShare == null ? '-' : (Math.round(info.medShare * 1000) / 10) + '%') + '）');
      }
    } catch (e) {
      log('warn', 'FX', '汇率读失败 currency=' + key + '：' + (e && e.message ? e.message : e));
      info = { ok: false, cur: Number(key), at: Date.now(), code: 'E_FX_FETCH_FAIL', why: String((e && e.message) || e) };
    }
    fxCache.info[key] = info;
    return info;
  }
  async function fxRateFor(curId) {
    var key = String(curId);
    if (fxCache.rates[key] !== undefined && (Date.now() - fxCache.at) < 600000) return fxCache.rates[key];
    var info = await fxRateInfo(key);
    return info && info.ok ? info.rate : null;
  }
  // 本币不够时用金币吃最便宜的 SELL 挂单（这是换汇，不是游戏写动作；不走写预算，但要活动信号）
    // ===== 2026-12-06 Human：P0 —— 换汇不是「先换一笔钱」，而是「先算清要买的东西值多少」 =====
  //   Human 原话：「到岸换汇这一步不是纯换汇，而是要看需要买的东西的价值，然后对应金额换汇，
  //                正好战役买武器可以用到这一步」
  //   所以顺序固定成四步：定品（买什么/几件）→ 定价（单价×件数=当地币总价）
  //                      → 只补差额（余额不够才换，且只换差额）→ 下单。
  //   与「余额不够才换」的区别：这里换汇金额是「这次要买的东西的价」，不是拍一个 needLocal。
  function locInfo() {
    var sn = state.snapshot || {};
    if (!sn.region && state.region) sn = Object.assign({}, sn, { region: state.region });
    var reg = sn.region || state.region || null;
    var cc = (reg && reg.country) ? reg.country : (sn.country || {});
    var cur = (cc && cc.currency && cc.currency.id != null) ? Number(cc.currency.id) : null;
    var mc = sn.market_country || null;
    if (cur == null && mc && mc.currency && mc.currency.id != null) cur = Number(mc.currency.id);
    return {
      regionId: reg && reg.id != null ? Number(reg.id) : null,
      regionName: (reg && reg.name) || null,
      countryId: cc && cc.id != null ? Number(cc.id) : (mc && mc.id != null ? Number(mc.id) : null),
      countryName: (cc && cc.name) || null,
      currencyId: cur == null ? 17 : cur,
      currencyName: (cc && cc.currency && cc.currency.name) || null
    };
  }
  async function refreshLoc() {
    try {
      var d = await apiGetUser();   // 该函数直接返回 getuser 的 data 对象
      if (d && d.region) { state.region = d.region; state.snapshot = null; }
      return { ok: true, loc: locInfo(), user: d ? { id: d.id, level: d.level } : null };
    } catch (e) {
      return { ok: false, code: 'E_LOC_REFRESH_FAILED', msg: String((e && e.message) || e) };
    }
  }
  async function readWalletNow() {
    var map = {};
    try {
      var r = await rawFetch(API + '/account/getuser', {
        method: 'POST', credentials: 'omit', cache: 'no-store', body: '',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
      });
      var j = await r.json();
      var w = (j && j.data && j.data.wallet);
      if (Array.isArray(w)) {
        for (var i = 0; i < w.length; i++) {
          var it = w[i] || {};
          var id = it.id != null ? Number(it.id) : (it.currency && Number(it.currency.id));
          var v = Number(it.value != null ? it.value : it.amount);
          if (id != null && isFinite(v)) map[String(id)] = v;
        }
      } else if (w && typeof w === 'object') {
        // 真机形状：{"1":33,"17":5.938} —— 键是币种 id，值是数量
        for (var k in w) {
          if (!Object.prototype.hasOwnProperty.call(w, k)) continue;
          var vv = Number(w[k]);
          if (isFinite(vv)) map[String(k)] = vv;
        }
      }
    } catch (e) { }
    return map;
  }
  // 只补差额：costLocal 是「这次要买的东西」的当地币总价，余额够就一分不换
  async function fundForLocalCost(costLocal, why) {
    var cost = Number(costLocal);
    if (!isFinite(cost) || cost <= 0) return { ok: true, code: 'E_FUND_NO_COST', short: 0 };
    var loc = locInfo();
    var curId = String(loc.currencyId);
    var wal = await readWalletNow();
    var bal = Number(wal[curId] || 0);
    var short = cost - bal;
    var out = { ok: true, code: 'E_FUND_OK', curId: curId, cost: cost, bal: bal, short: short > 0 ? short : 0, gold: 0, exchanged: 0 };
    if (short <= 1e-9) { log('info', 'FUND', '余额够：要花 ' + fmtNum(cost) + '，账上有 ' + fmtNum(bal) + '（' + (why || '') + '），不换汇'); return out; }
    var gold = Number(wal['1'] || 0);
    if (gold <= 0) { out.ok = false; out.code = 'E_FUND_NO_GOLD'; log('warn', 'FUND', '差额 ' + fmtNum(short) + ' 但金币是 0，换不了（' + (why || '') + '）'); return out; }
    var fxo = null;
    try { fxo = await fxEnsureLocal(curId, short); } catch (e) { fxo = null; }
    if (!fxo || !fxo.ok) {
      out.ok = false;
      out.code = (fxo && fxo.code) || 'E_FUND_FX_FAILED';
      log('warn', 'FUND', '换汇没成（' + out.code + '）：要买的东西 ' + fmtNum(cost) + ' 本币，差 ' + fmtNum(short) + '（' + (why || '') + '）');
      return out;
    }
    out.exchanged = Number(fxo.local) || short;
    out.gold = Number(fxo.goldCost) || 0;
    log('ok', 'FUND', '按件换汇：要买的这批值 ' + fmtNum(cost) + ' 本币，差额 ' + fmtNum(short) + ' → 花 ' + fmtNum(out.gold) + ' G 换到 ' + fmtNum(out.exchanged) + '（' + (why || '') + '）');
    return out;
  }
  // 在指定国家的市场里，按「单价从低到高」凑够 qty 件，返回每张挂单各买几件 + 当地币总价
  async function purchaseCheapest(itemIds, qty, opts) {
    opts = opts || {};
    var ids = (itemIds || []).map(Number).filter(function (x) { return isFinite(x) && x > 0; });
    var need0 = Number(qty);
    if (!ids.length || !isFinite(need0) || need0 <= 0) return { ok: false, code: 'E_PICK_BAD_ARGS' };
    var loc = locInfo();
    var cid = opts.countryId != null ? Number(opts.countryId) : loc.countryId;
    if (!cid) {
      try { await refreshLoc(); } catch (e) { }
      loc = locInfo();
      cid = opts.countryId != null ? Number(opts.countryId) : loc.countryId;
    }
    var resp = await rawFetch(API + '/market/get', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'countryid=' + encodeURIComponent(String(cid)) + '&limit=500'
    });
    var j = await resp.json();
    var offers = (j && j.data && j.data.offers) || [];
    var cand = [];
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i] || {};
      if (ids.indexOf(Number(o.item_id)) < 0) continue;
      var v = Number(o.value), sp = Number(o.supply);
      if (!isFinite(v) || v <= 0 || !isFinite(sp) || sp <= 0) continue;
      cand.push({ id: String(o.id), itemId: Number(o.item_id), q: Number(o.quality), v: v, sp: sp, curId: (o.currency && Number(o.currency.id)) || null });
    }
    cand.sort(function (a, b) { return a.v - b.v; });
    var picks = [], need = need0, cost = 0;
    for (var k = 0; k < cand.length && need > 1e-9; k++) {
      var c = cand[k];
      var amt = Math.min(c.sp, need);
      if (amt <= 0) continue;
      picks.push({ offerId: c.id, itemId: c.itemId, q: c.q, value: c.v, amount: amt });
      cost += c.v * amt;
      need -= amt;
    }
    var curId = cand.length && cand[0].curId ? String(cand[0].curId) : String(loc.currencyId);
    var res = {
      ok: need <= 1e-9, code: need <= 1e-9 ? 'E_PICK_OK' : 'E_PICK_SHORT_SUPPLY',
      countryId: cid, curId: curId, qty: need0, picks: picks,
      costLocal: Math.round(cost * 10000) / 10000, missing: Math.round(need * 10000) / 10000,
      unitAvg: picks.length ? Math.round((cost / (need0 - need)) * 10000) / 10000 : null
    };
    log(res.ok ? 'info' : 'warn', 'PICK', '凑单：item ' + ids.join('/') + ' 要 ' + need0 + ' 件 → ' + picks.length + ' 张挂单，均价 ' + fmtNum(res.unitAvg) + ' ' + (res.curId === '17' ? 'PLN' : '币种' + res.curId) + '，合计 ' + fmtNum(res.costLocal) + (res.ok ? '' : '（还差 ' + res.missing + ' 件，货不够）'));
    return res;
  }
  // 战役动作链第一格：BUY_WEAPON（Military #2「Buy 10 ground weapons」）
  //   地面武器 = item 8(Q1)/9(Q2)/10(Q3)/11(Q4)/12(Q5)；空中武器另算（20-24），按任务 data2 判
  var QUEST_WEAPON_IDS = { weapons: [8, 9, 10, 11, 12], 'ground weapons': [8, 9, 10, 11, 12], aircraft: [20, 21, 22, 23, 24] };
  async function questBuyByType(onlyType) {
    var resp = await rawFetch(API + '/quests/paths', {
      method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' }
    });
    var j = await resp.json();
    var paths = (j && j.data && j.data.paths) || [];
    var q = null, pathName = '';
    for (var i = 0; i < paths.length && !q; i++) {
      var p = paths[i] || {};
      if (String(p.category) === 'POLITICAL') continue;      // Human 口径：政治战役不做
      var list = p.quests || [];
      for (var k = 0; k < list.length; k++) {
        var x = list[k] || {};
        if (!x.is_unlocked) continue;
        // 2026-12-06：战役是线性推进，已完成的格子仍挂着 is_unlocked，不跳过就会一直重复做同一格
        var xpr = x.progress || {};
        if (x.is_completed === true) continue;
        if (Number(xpr.required) > 0 && Number(xpr.current) >= Number(xpr.required)) continue;
        if (onlyType && String(x.type) !== String(onlyType)) continue;
        q = x; pathName = p.name || p.category; break;
      }
    }
    if (!q) return { ok: false, code: 'E_QUEST_NONE' };
    var pr = q.progress || {};
    var need = Number(q.value) - Number(pr.current || 0);
    var tag = String(q.data2 || 'weapons').toLowerCase();
    var ids = QUEST_WEAPON_IDS[tag] || QUEST_WEAPON_IDS.weapons;
    var out = { ok: true, quest: { id: q.id, name: q.name, type: q.type, value: q.value, data2: q.data2, path: pathName }, need: need, itemIds: ids };
    if (!(need > 0)) { out.code = 'E_QUEST_ALREADY_DONE'; return out; }
    var pick = await purchaseCheapest(ids, need, {});
    out.pick = pick;
    if (!pick.ok) { out.ok = false; out.code = pick.code; return out; }
    var fund = await fundForLocalCost(pick.costLocal, '战役#' + q.id + ' 买 ' + need + ' 件');
    out.fund = fund;
    if (!fund.ok) { out.ok = false; out.code = fund.code; return out; }
    if (!(cfg.p1 && cfg.p1.liveWrites === true)) {
      out.code = 'E_QUEST_DRYRUN';
      log('info', 'QUEST', '（dry-run）战役#' + q.id + ' 会买 ' + need + ' 件，合计 ' + fmtNum(pick.costLocal) + ' 本币；写开关没开，不下单');
      return out;
    }
    var wasLive = !!(cfg.p2x && cfg.p2x.live);
    if (cfg.p2x) cfg.p2x.live = true;
    var bought = 0, spent = 0, fails = [];
    try {
      for (var b = 0; b < pick.picks.length; b++) {
        var pk = pick.picks[b];
        var r = await p2xBuy({ type: pk.itemId, quality: pk.q, rate: pk.value, amount: pk.amount, offerId: pk.offerId, preBalance: null });
        if (r && r.ok) { bought += pk.amount; spent += pk.value * pk.amount; }
        else { fails.push({ offerId: pk.offerId, code: (r && (r.code || r.reason)) || 'unknown' }); if (r && r.code === 'PAUSED_406') break; }
      }
    } finally { if (cfg.p2x) cfg.p2x.live = wasLive; }
    out.bought = bought; out.spent = Math.round(spent * 10000) / 10000; out.fails = fails;
    log(bought > 0 ? 'ok' : 'warn', 'QUEST', '战役#' + q.id + '：买到 ' + bought + '/' + need + ' 件，花 ' + fmtNum(out.spent) + ' 本币');
    try {
      var resp2 = await rawFetch(API + '/quests/paths', { method: 'GET', credentials: 'omit', cache: 'no-store', headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com' } });
      var j2 = await resp2.json();
      var p2 = (j2 && j2.data && j2.data.paths) || [];
      for (var m = 0; m < p2.length; m++) {
        var ls = (p2[m] && p2[m].quests) || [];
        for (var n = 0; n < ls.length; n++) { if (Number(ls[n].id) === Number(q.id)) { out.progress = { current: (ls[n].progress || {}).current, required: (ls[n].progress || {}).required }; } }
      }
    } catch (e) { }
    out.code = 'E_QUEST_BUY_OK';
    return out;
  }
  async function questBuyWeapon() { return questBuyByType('BUY_WEAPON'); }

  async function fxEnsureLocal(curId, needLocal) {
    var need = Number(needLocal);
    if (!isFinite(need) || need <= 0) return { ok: true, code: 'E_FX_NO_NEED' };
    var resp = await rawFetch(API + '/market/coin/get', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'currency_id=' + encodeURIComponent(String(curId)) + '&transaction=SELL'
    });
    var j = await resp.json();
    var arr = (j && Array.isArray(j.data)) ? j.data : [];
    var best = null;
    for (var i = 0; i < arr.length; i++) {
      var o = arr[i], rate = Number(o.rate), amt = Number(o.amount);
      if (!isFinite(rate) || rate <= 0) continue;
      if (!isFinite(amt) || amt <= 0) continue;
      if (best == null || rate < best.rate) best = { id: o.id, rate: rate, amount: amt };
    }
    if (!best) return { ok: false, code: 'E_FX_NO_OFFER' };
    var take = Math.min(need, best.amount);
    var goldCost = take * best.rate;
    try { await ensureActivity(); } catch (e) {}
    var r = await rawFetch(API + '/market/coin/buy', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'offerid=' + encodeURIComponent(String(best.id)) + '&amount=' + encodeURIComponent(String(take)) + '&scope=self'
    });
    var rj = await r.json();
    if (r.status !== 200 || rj.code !== 200) {
      log('err', 'FX', '换汇失败 offer=' + best.id + ' amount=' + take + '：' + (rj && rj.description));
      // 2026-12-06：按当前金币余额算一次能换多少，够买一点就重试（避免「钱一次不够」让整轮补货放弃）
      var wretry = null;
      try { var wl = await apiGetUser(); wretry = wl && wl.wallet; } catch (e) { wretry = null; }
      var goldBal = 0;
      if (wretry) {
        if (Array.isArray(wretry)) {
          for (var wi = 0; wi < wretry.length; wi++) { if (String(wretry[wi] && wretry[wi].id) === '1') goldBal = Number(wretry[wi].value) || 0; }
        } else if (typeof wretry === 'object') {
          goldBal = Number(wretry['1'] != null ? wretry['1'] : (wretry[1] != null ? wretry[1] : 0)) || 0;
        }
      }
      var take2 = Math.floor(Math.min(take, (goldBal * 0.9) / best.rate) * 1000) / 1000;
      if (take2 > 0 && take2 < take) {
        log('info', 'FX', '按其金币余额重试：' + fmtNum(goldBal) + ' G 最多能换 ' + fmtNum(take2) + ' 本币');
        try { await ensureActivity(); } catch (e) {}
        var r2 = await rawFetch(API + '/market/coin/buy', {
          method: 'POST', credentials: 'omit', cache: 'no-store',
          headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'offerid=' + encodeURIComponent(String(best.id)) + '&amount=' + encodeURIComponent(String(take2)) + '&scope=self'
        });
        var rj2 = await r2.json();
        if (r2.status === 200 && rj2 && rj2.code === 200) {
          take = take2; rj = rj2;
          log('ok', 'FX', '换汇成功（余额版）：换到 ' + fmtNum(Number(rj2.data && rj2.data.currencyReceived)) + ' 本币');
        } else {
          log('err', 'FX', '余额版也失败：' + (rj2 && rj2.description));
          return { ok: false, code: 'E_FX_BUY_FAILED', offer: best, resp: rj2 };
        }
      } else {
        return { ok: false, code: 'E_FX_BUY_FAILED', offer: best, resp: rj };
      }
    }
    log('ok', 'FX', '换汇成功：花 ' + Math.round(goldCost * 10000) / 10000 + ' G 换到 ' + take + ' 本币（rate ' + best.rate + '）');
    return { ok: true, code: 'E_FX_OK', goldCost: goldCost, local: take, resp: rj.data };
  }
  // 面板节流重绘：打 API 时界面也在动（Human 2026-12-06「我看面板一直不动」）
  var renderTimer = null;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = null; try { render(); } catch (e) {} }, 400);
  }
  // 机票 Q 档位的体力消耗（Human 2026-12-06 给的规则，用于「值不值得飞」的估算）
  var TICKET_ENERGY_PCT = { 1: 0.40, 2: 0.30, 3: 0.20, 4: 0.10, 5: 0 };

  // 市场报价：同 item/quality 取最低 value；返回 { price, cur } 或 null
  function marketMinPrice(offers, itemId, q) {
    var list = offers || [], best = null, cur = null, curId = null;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (Number(o.item_id) !== Number(itemId)) continue;
      if (q != null && Number(o.quality) !== Number(q)) continue;
      var v = Number(o.value);
      if (!isFinite(v) || v < 0) continue;
      if (best == null || v < best) { best = v; cur = (o.currency && o.currency.name) || null; curId = (o.currency && o.currency.id) != null ? Number(o.currency.id) : null; }
    }
    return best == null ? null : { price: best, cur: cur, curId: curId }; // curId 是钱包用的键（17=PLN / 1=Gold），cur 只是显示名
  }
  // ===== 市场历史库（IndexedDB）=====
  // 2026-12-06 Human：后期要做「自动买卖货赚差价」，只留一份最低价不够，改为分级落库：
  //   raw  最近 12 次全量挂单（含供量 / 进口税 / 币种）——判断「这一档现在还有多少货」
  //   h    每个 (国家, 货物, 品质) 每小时 min/max/均价/供量/条数（留 10 天）
  //   d    同上，按天（留 30 天）
  //   fx   每个币种每小时/每天 折金汇率（SELL 盘口最低价）；meta 存国家→币种映射
  // localStorage 只放小索引（旧 ecl:v1:ph 继续给现有比价用），大表放 IndexedDB（站点配额远大于 5MB）。
  var MH_DB = 'ecl-market-db';
  var MH_RAW_KEEP = 12, MH_H_KEEP = 240, MH_D_KEEP = 30, MH_THROTTLE_MS = 600000;
  var mhDb = null, mhErr = '', mhLast = {};
  function mhOpen() {
    if (mhDb) return Promise.resolve(mhDb);
    return new Promise(function (res, rej) {
      try {
        var rq = indexedDB.open(MH_DB, 1);
        rq.onupgradeneeded = function () {
          var db = rq.result;
          if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'k' });
          if (!db.objectStoreNames.contains('raw')) db.createObjectStore('raw', { keyPath: 'k' });
          if (!db.objectStoreNames.contains('fx')) db.createObjectStore('fx', { keyPath: 'k' });
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
        };
        rq.onsuccess = function () { mhDb = rq.result; res(mhDb); };
        rq.onerror = function () { mhErr = String(rq.error); rej(rq.error); };
      } catch (e) { mhErr = String(e); rej(e); }
    });
  }
  function mhPut(store, docs) {
    if (!docs || !docs.length) return Promise.resolve(0);
    return mhOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readwrite');
        var st = tx.objectStore(store);
        for (var i = 0; i < docs.length; i++) st.put(docs[i]);
        tx.oncomplete = function () { res(docs.length); };
        tx.onerror = function () { rej(tx.error); };
      });
    });
  }
  function mhGet(store, key) {
    return mhOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readonly');
        var rq = tx.objectStore(store).get(key);
        rq.onsuccess = function () { res(rq.result || null); };
        rq.onerror = function () { rej(rq.error); };
      });
    });
  }
  function mhAll(store) {
    return mhOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readonly');
        var rq = tx.objectStore(store).getAll();
        rq.onsuccess = function () { res(rq.result || []); };
        rq.onerror = function () { rej(rq.error); };
      });
    });
  }
  function mhDel(store, keys) {
    if (!keys || !keys.length) return Promise.resolve(0);
    return mhOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readwrite');
        var st = tx.objectStore(store);
        for (var i = 0; i < keys.length; i++) st.delete(keys[i]);
        tx.oncomplete = function () { res(keys.length); };
        tx.onerror = function () { rej(tx.error); };
      });
    });
  }
  // 挂单 → 按 (item,quality) 聚合：min/max/加权均价/供量合计/条数 + 币种 + 最大进口税
  function mhAggregate(offers) {
    var map = {};
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i] || {};
      var id = Number(o.item_id), q = Number(o.quality);
      var v = Number(o.value), sup = Number(o.supply || 0);
      if (!isFinite(id) || id <= 0 || !isFinite(v) || v <= 0) continue;
      var k = id + '|' + (isFinite(q) ? q : (id - 1));
      var b = map[k];
      if (!b) {
        b = map[k] = { item: id, q: (isFinite(q) ? q : (id - 1)), min: v, max: v, sup: 0, wsum: 0, w: 0, n: 0, cur: 0, tax: 0, name: String(o.name || '') };
      }
      if (v < b.min) b.min = v;
      if (v > b.max) b.max = v;
      var wt = (isFinite(sup) && sup > 0) ? sup : 1;
      b.sup += (isFinite(sup) && sup > 0) ? sup : 0;
      b.wsum += v * wt;
      b.w += wt;
      b.n += 1;
      if (o.currency && o.currency.id) b.cur = Number(o.currency.id);
      var tr = (o.import_tax && isFinite(Number(o.import_tax.rate)) && !o.import_tax.relief) ? Number(o.import_tax.rate) : 0;
      if (tr > b.tax) b.tax = tr;
    }
    var out = [];
    for (var kk in map) {
      if (!Object.prototype.hasOwnProperty.call(map, kk)) continue;
      var r = map[kk];
      var denom = r.w ? r.w : 1;
      out.push({ item: r.item, q: r.q, min: r.min, max: r.max, avg: r.wsum / denom, sup: r.sup, n: r.n, cur: r.cur, tax: r.tax, name: r.name });
    }
    return out;
  }
  function mhUpsertBucket(arr, idx, rec) {
    arr = (arr && Array.isArray(arr)) ? arr : [];
    var hit = -1;
    for (var i = arr.length - 1; i >= 0; i--) { if (arr[i] && Number(arr[i][0]) === idx) { hit = i; break; } }
    if (hit >= 0) {
      var old = arr[hit];
      arr[hit] = [idx, Math.min(Number(old[1]), rec.min), Math.max(Number(old[2]), rec.max),
        (Number(old[3]) * Number(old[5]) + rec.avg * rec.n) / Math.max(1, Number(old[5]) + rec.n),
        Number(old[4]) + rec.sup, Number(old[5]) + rec.n];
    } else {
      arr.push([idx, rec.min, rec.max, rec.avg, rec.sup, rec.n]);
    }
    return arr;
  }
  // 记录某国一次扫描（throttle：同国 10 分钟内只落一次，force 可绕过）
  async function mhRecordScan(countryId, offers, force) {
    try {
      var c = Number(countryId) || 0;
      if (!c || !offers || !offers.length) return { ok: false, code: 'E_MH_ARGS' };
      var now = Date.now();
      var tk = 'c:' + c;
      if (!force && mhLast[tk] && (now - mhLast[tk]) < MH_THROTTLE_MS) return { ok: false, code: 'E_MH_THROTTLED', c: c };
      var rows = mhAggregate(offers);
      if (!rows.length) return { ok: false, code: 'E_MH_EMPTY', c: c };
      var hb = Math.floor(now / 3600000), dbulk = Math.floor(now / 86400000);
      var docs = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var k = c + '|' + r.item + '|' + r.q;
        var old = null;
        try { old = await mhGet('books', k); } catch (e) { old = null; }
        var h = mhUpsertBucket(old ? old.h : [], hb, r);
        if (h.length > MH_H_KEEP) h = h.slice(h.length - MH_H_KEEP);
        var ds = mhUpsertBucket(old ? old.d : [], dbulk, r);
        if (ds.length > MH_D_KEEP) ds = ds.slice(ds.length - MH_D_KEEP);
        docs.push({
          k: k, c: c, item: r.item, q: r.q, name: r.name, cur: r.cur, tax: r.tax,
          last: { t: now, min: r.min, max: r.max, avg: Math.round(r.avg * 1e6) / 1e6, sup: r.sup, n: r.n },
          h: h, d: ds
        });
      }
      await mhPut('books', docs);
      // raw：最近 MH_RAW_KEEP 次全量（同一国按时间裁掉最旧的）
      var rk = 'r:' + c + '|' + now;
      var compact = offers.map(function (o) {
        return [Number(o.item_id) || 0, Number(o.quality) || 0, Number(o.value) || 0, Number(o.supply) || 0,
          (o.import_tax && isFinite(Number(o.import_tax.rate)) && !o.import_tax.relief) ? Number(o.import_tax.rate) : 0,
          (o.import_tax && isFinite(Number(o.import_tax.origin_country_id))) ? Number(o.import_tax.origin_country_id) : 0];
      });
      await mhPut('raw', [{ k: rk, c: c, t: now, n: compact.length, rows: compact }]);
      var allRaw = [];
      try { allRaw = await mhAll('raw'); } catch (e) { allRaw = []; }
      var mine = allRaw.filter(function (x) { return Number(x.c) === c; }).sort(function (a, b) { return Number(a.t) - Number(b.t); });
      if (mine.length > MH_RAW_KEEP) await mhDel('raw', mine.slice(0, mine.length - MH_RAW_KEEP).map(function (x) { return x.k; }));
      mhLast[tk] = now;
      // 2026-12-06 用户口径：每个国家的汇率也要存进历史，扫一国就顺手取一次它的币种汇率
      try {
        var seenCur = {};
        for (var qi = 0; qi < rows.length; qi++) { var cc0 = Number(rows[qi].cur) || 0; if (cc0) seenCur[cc0] = 1; }
        for (var ck in seenCur) {
          if (!Object.prototype.hasOwnProperty.call(seenCur, ck)) continue;
          (function (cid) {
            Promise.resolve(fxRateFor(cid)).then(function (rt) {
              if (rt != null && isFinite(Number(rt))) return mhRecordFx(cid, Number(rt));
            }).catch(function () { });
          })(ck);
        }
      } catch (e) { }
      try { mhProgressTick(); } catch (e) { }   // 只按 10% 档打进度，不逐国刷屏
      return { ok: true, c: c, groups: rows.length, offers: offers.length };
    } catch (e) {
      mhErr = String((e && e.message) || e);
      log('warn', 'MH', '历史入库失败：' + mhErr);
      return { ok: false, code: 'E_MH_FAIL', note: mhErr };
    }
  }
  // 2026-12-07 Human：扫描过程不上屏 —— 只按覆盖率每跨一档 10% 打一行「市场价格已记录 N%」
  var MH_PCT_KEY = 'ecl:v1:mh:pct';
  var mhPctBusy = false;
  function mhProgressTick() {
    if (mhPctBusy) return;
    mhPctBusy = true;
    Promise.resolve(mhAll('books')).then(function (docs) {
      var now = Date.now(), hit = {};
      for (var i = 0; i < (docs || []).length; i++) {
        var d0 = docs[i];
        if (!d0 || d0.c == null) continue;
        var t0 = (d0.last && Number(d0.last.t)) || 0;
        if (t0 && (now - t0) < 24 * 3600 * 1000) hit[Number(d0.c)] = 1;
      }
      return Promise.resolve(xmCountries()).then(function (cs) {
        var list = (cs || []).filter(function (c) { return c && Number(c.id) > 0 && Number(c.id) < 1000; });
        var total = list.length || 53, got = Object.keys(hit).length;
        var bucket = Math.min(100, Math.floor((got * 100 / total) / 10) * 10);
        var st = {};
        try { st = JSON.parse(localStorage.getItem(MH_PCT_KEY) || '{}') || {}; } catch (e) { st = {}; }
        if (bucket >= 10 && bucket > Number(st.bucket || 0)) {
          st.bucket = bucket;
          try { localStorage.setItem(MH_PCT_KEY, JSON.stringify(st)); } catch (e) { }
          log('info', 'MH', '市场价格已记录 ' + bucket + '%（' + got + '/' + total + ' 国）');
        }
      });
    }).catch(function () { }).then(function () { mhPctBusy = false; }, function () { mhPctBusy = false; });
  }
  // 汇率：每币种一条 doc，小时内取最近一次、按天保留 30 天
  // 2026-12-06 用户口径：要「每个国家 / 每种品质 / 每种货物」全量，光靠比价时带 type/quality 过滤的请求只够记一档。
  // 这里做一个轮转全量扫描：每 MH_SWEEP_GAP 毫秒取一国、不带过滤地拉全量挂单（每国 24 档全入库到 raw + books）。
  var MH_SWEEP_GAP = 120000;
  var MH_SWEEP_FRESH_MS = 45 * 60 * 1000;      // 45 分钟内扫过的国家不重复扫（够撑起小时线，又不做无用请求）
  var mhSweepTimer = null;
  function mhSweepStateKey() {
    var id = (state && (state.accId || state.accountId)) || (state.snapshot && (state.snapshot.accountId || state.snapshot.id)) || null;
    if (!id) { try { var a0 = JSON.parse(sessionStorage.getItem('eclesiar_auth') || '{}'); id = a0.id || a0.accountId || null; } catch (e) { } }
    return 'ecl:v1:mhsweep:' + String(id || 'anon');
  }
  function mhSweepStateRead() { try { return JSON.parse(localStorage.getItem(mhSweepStateKey()) || '{}') || {}; } catch (e) { return {}; } }
  function mhSweepStateWrite(o) { try { localStorage.setItem(mhSweepStateKey(), JSON.stringify(o || {})); } catch (e) { } }
  // 每国「最新一次入库时间」+「已覆盖多少档」：用来挑下一个该扫的国家
  async function mhCountryFresh() {
    var docs = [];
    try { docs = await mhAll('books'); } catch (e) { docs = []; }
    var last = {}, cnt = {};
    for (var i = 0; i < docs.length; i++) {
      var d0 = docs[i];
      if (!d0 || d0.c == null) continue;
      var c0 = Number(d0.c), t0 = (d0.last && Number(d0.last.t)) || 0;
      if (!last[c0] || t0 > last[c0]) last[c0] = t0;
      cnt[c0] = (cnt[c0] || 0) + 1;
    }
    return { last: last, count: cnt };
  }
  // 挑选顺序：① 档数不足 20 的（还没全量扫过）先补 → ② 其中/其余里最久没扫的
  //    排除伪国家（xmCountries 里有 id=10000 的 World）与「扫过但 0 条挂单」的国家（12 小时冷却）
  async function mhSweepPick() {
    var cs = await xmCountries();
    if (!cs || !cs.length) return null;
    var fr = await mhCountryFresh();
    var stt = mhSweepStateRead();
    var skip = (stt && stt.skip) || {};
    var now = Date.now();
    var best = null;
    for (var i = 0; i < cs.length; i++) {
      var c = cs[i], id = Number(c.id);
      if (!id || id >= 1000) continue;
      var sk = Number(skip[id] || 0);
      if (sk && (now - sk) < 12 * 3600 * 1000) continue;
      var t = Number(fr.last[id] || 0), n = Number(fr.count[id] || 0);
      var miss = n < 20;
      var rank = (miss ? 0 : 1) * 1e15 + t;
      if (best == null || rank < best.rank) best = { rank: rank, id: id, name: String(c.name || '') || String(id), t: t, n: n, miss: miss };
    }
    return best;
  }
  async function mhSweepOnce(force) {
    try {
      var pk = await mhSweepPick();
      if (!pk) return { ok: false, code: 'E_MH_SWEEP_NO_PICK' };
      var agoMs = pk.t ? (Date.now() - pk.t) : Infinity;
      if (!force && agoMs < MH_SWEEP_FRESH_MS) return { ok: false, code: 'E_MH_SWEEP_FRESH', country: pk.id, agoMin: Math.round(agoMs / 60000), docs: pk.n };
      var c = { id: pk.id, name: pk.name };
      var resp = await rawFetch(API + '/market/get', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'countryid=' + encodeURIComponent(String(c.id)) + '&limit=500'
      });
      var j = await resp.json();
      var of = (j && j.data && Array.isArray(j.data.offers)) ? j.data.offers : [];
      if (!of.length) {
        try { var stz = mhSweepStateRead(); stz.skip = stz.skip || {}; stz.skip[c.id] = Date.now(); mhSweepStateWrite(stz); } catch (e) { }
        // 2026-12-07 Human：这类过程日志不再上屏（只留 12 小时冷却的记录）
        return { ok: false, code: 'E_MH_SWEEP_EMPTY', country: c.id, name: c.name };
      }
      var rc = await mhRecordScan(Number(c.id), of, true);   // 2026-12-07 Human：逐国日志去掉，进度改由 mhProgressTick 按 10% 打
      try { var st0 = mhSweepStateRead(); st0.lastCountry = c.id; st0.lastT = Date.now(); st0.n = (Number(st0.n) || 0) + 1; mhSweepStateWrite(st0); } catch (e) { }
      return { ok: true, country: c.id, name: c.name, offers: of.length, groups: (rc && rc.groups) || 0, wasMissing: pk.miss, agoMin: isFinite(agoMs) ? Math.round(agoMs / 60000) : null };
    } catch (e) {
      return { ok: false, code: 'E_MH_SWEEP_FAIL', note: String((e && e.message) || e) };
    }
  }
  function mhSweepStart(gapMs) {
    try {
      if (mhSweepTimer) return { ok: true, already: true };
      var gap = Number(gapMs);
      if (!isFinite(gap) || gap < 30000) gap = MH_SWEEP_GAP;
      var tick = function () {
        mhSweepTimer = null;
        mhSweepOnce().catch(function () { }).then(function () {
          mhSweepTimer = setTimeout(tick, gap);
        });
      };
      mhSweepTimer = setTimeout(tick, 8000);
      return { ok: true, gap: gap };
    } catch (e) { return { ok: false, note: String((e && e.message) || e) }; }
  }
  function mhSweepStop() {
    try { if (mhSweepTimer) { clearTimeout(mhSweepTimer); mhSweepTimer = null; } return { ok: true }; } catch (e) { return { ok: false }; }
  }
  async function mhRecordFx(curId, rate, force) {
    try {
      var cur = Number(curId) || 0, rt = Number(rate);
      if (!cur || !isFinite(rt) || rt <= 0) return { ok: false, code: 'E_MHFX_ARGS' };
      var now = Date.now();
      var tk = 'fx:' + cur;
      if (!force && mhLast[tk] && (now - mhLast[tk]) < MH_THROTTLE_MS) return { ok: false, code: 'E_MHFX_THROTTLED', cur: cur };
      var hb = Math.floor(now / 3600000), db = Math.floor(now / 86400000);
      var old = null;
      try { old = await mhGet('fx', 'cur:' + cur); } catch (e) { old = null; }
      var h = (old && Array.isArray(old.h)) ? old.h.filter(function (x) { return Number(x[0]) !== hb; }) : [];
      h.push([hb, rt]);
      if (h.length > MH_H_KEEP) h = h.slice(h.length - MH_H_KEEP);
      var d = (old && Array.isArray(old.d)) ? old.d.filter(function (x) { return Number(x[0]) !== db; }) : [];
      d.push([db, rt]);
      if (d.length > MH_D_KEEP) d = d.slice(d.length - MH_D_KEEP);
      await mhPut('fx', [{ k: 'cur:' + cur, cur: cur, last: { t: now, rate: rt }, h: h, d: d }]);
      mhLast[tk] = now;
      return { ok: true, cur: cur, rate: rt };
    } catch (e) { mhErr = String((e && e.message) || e); return { ok: false, code: 'E_MHFX_FAIL', note: mhErr }; }
  }
  async function mhRecordMeta(countryId, name, curId, curName) {
    try {
      var c = Number(countryId) || 0;
      if (!c) return { ok: false };
      await mhPut('meta', [{ k: 'ctry:' + c, c: c, name: String(name || ''), cur: Number(curId) || 0, curName: String(curName || ''), t: Date.now() }]);
      return { ok: true };
    } catch (e) { return { ok: false, note: String((e && e.message) || e) }; }
  }
  async function mhSeries(countryId, item, q) {
    var k = (Number(countryId) || 0) + '|' + (Number(item) || 0) + '|' + (q == null ? 0 : Number(q));
    try { return await mhGet('books', k); } catch (e) { return null; }
  }
  async function mhReset() {
    try {
      if (mhDb) { try { mhDb.close(); } catch (e) { } mhDb = null; }
      await new Promise(function (res) {
        var rq = indexedDB.deleteDatabase(MH_DB);
        rq.onsuccess = function () { res(true); };
        rq.onerror = function () { res(false); };
        rq.onblocked = function () { res(false); };
      });
      mhLast = {}; mhErr = '';
      log('info', 'MH', '历史库已清空（下次扫描会自动重建）');
      return { ok: true };
    } catch (e) { return { ok: false, note: String((e && e.message) || e) }; }
  }
  async function mhStats() {
    try {
      var books = await mhAll('books'), raw = await mhAll('raw'), fx = await mhAll('fx'), meta = await mhAll('meta');
      var chars = 0;
      try { chars = JSON.stringify(books).length + JSON.stringify(raw).length + JSON.stringify(fx).length + JSON.stringify(meta).length; } catch (e) { chars = 0; }
      var newest = 0, oldest = 0;
      books.forEach(function (b) { var t = b.last && Number(b.last.t); if (t && (!newest || t > newest)) newest = t; if (t && (!oldest || t < oldest)) oldest = t; });
      return {
        ok: true, books: books.length, raw: raw.length, fx: fx.length, meta: meta.length,
        chars: chars, kb: Math.round(chars / 102.4) / 10,
        countries: Array.from(new Set(books.map(function (b) { return b.c; }))).length,
        newestMinAgo: newest ? Math.round((Date.now() - newest) / 60000) : null,
        oldestDays: oldest ? Math.round((Date.now() - oldest) / 8640000) / 10 : null,
        err: mhErr || null
      };
    } catch (e) { return { ok: false, note: String((e && e.message) || e), err: mhErr || null }; }
  }
  // 探针：随便抓一国市场并强制入库（绕过 10 分钟 throttle）
  async function mhScanOne(countryId) {
    var c = Number(countryId) || Number((state.snapshot && state.snapshot.countryId) || 18);
    var resp = await rawFetch(API + '/market/get', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'countryid=' + encodeURIComponent(String(c)) + '&limit=500'
    });
    var j = await resp.json();
    var of = (j && j.data && Array.isArray(j.data.offers)) ? j.data.offers : [];
    return await mhRecordScan(c, of, true);
  }

  // ═══════════════════════ 导购（倒卖）═══════════════════════
  // 2026-12-08 Human：导购是"他自己要的额外功能"，对外仍是「待开发」：
  //   · 入口 = 赚金币模式里「导购」那颗按钮**连点 5 次**（2 秒窗口），进专属子页 guide；
  //   · 进入动作**不写任何日志**（主日志只服务练级/赚金币，导购日志单独一套 keyFor('glog')）；
  //   · 总开关一开，练级/赚金币模式自动关（两者互斥，同时在跑会互相抢体力）。
  //   · 三条线各自独立：① 监控市场并自动买卖货 ② 倒货专用"仓库没票自动买机票"+机票品质
  //     ③ 倒货路上吃面包（品质用户填）。两条补给线只服务导购飞行，与练级那套设置完全分开。
  var guideTapAt = 0, guideTapN = 0;
  var GUIDE_TAP_NEED = 5, GUIDE_TAP_WINDOW_MS = 2000;

  function guideCfg() { cfg.guide = cfg.guide || {}; return cfg.guide; }
  function guideModeOn() { return !!(cfg.guide && cfg.guide.master === true); }
  function guideEnter() {
    // 进来就把视图切到子页；不写日志、不改任何开关
    cfg.ui = cfg.ui || {};
    cfg.ui.view = 'guide';
    // 2026-12-09：设置层与导购子页互斥（并存会导致整块面板空白）
    cfg.ui.settingsOpen = false;
    try { saveCfg(); } catch (e) { }
    try { render(); } catch (e) { }
    try { renderGuideSec(); } catch (e) { }
  }
  function guideTap() {
    // 连点计数：同一颗按钮 2 秒内点满 5 次才进；中间停手就重新算
    var now = Date.now();
    if (!guideTapAt || (now - guideTapAt) > GUIDE_TAP_WINDOW_MS) guideTapN = 0;
    guideTapAt = now;
    guideTapN += 1;
    if (guideTapN >= GUIDE_TAP_NEED) { guideTapN = 0; guideTapAt = 0; guideEnter(); }
  }
  // 导购日志：独立存储键 + 只显示在导购子页（不进 state.logs，也不进 renderLog 的 12 条）
  function glogArr() { try { var a = rawGet(keyFor('glog')); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function glogPush(lv, mod, msg) {
    try {
      var a = glogArr();
      a.push({ t: new Date().toTimeString().slice(0, 8), lv: lv || 'info', mod: mod || 'GUIDE', msg: String(msg == null ? '' : msg) });
      var max = Number(guideCfg().logMax) || 200;
      if (a.length > max) a = a.slice(a.length - max);
      rawSet(keyFor('glog'), a);
    } catch (e) { }
    try { renderGuideSec(); } catch (e) { }
  }
  function glogClear() {
    try { rawDel(keyFor('glog')); } catch (e) { }
    glogPush('info', 'GUIDE', '导购日志已清空（只清这一套，主日志不动）');
  }
  // 预算：用户手填的可用金币；0 或留空 = 这一轮一分不花
  function guideBudget() {
    var b = Number(guideCfg().budget);
    return (isFinite(b) && b > 0) ? b : 0;
  }
  function guideSetMaster(on) {
    var g = guideCfg();
    g.master = !!on;
    if (g.master) {
      // 互斥：导购一开，赚金币模式关掉；练级循环如果在跑，先停（它跟导购抢体力/食物次数）
      try { if (goldModeOn()) { setGoldMode(false); } } catch (e) { }
      try { if (AUTO.running) { autoStop('E_GUIDE_MODE_ON', '导购总开关接管'); } } catch (e) { }
      glogPush('info', 'GUIDE', '导购总开关已开：练级/赚金币模式已自动关闭');
      if (g.monitor === true) { guideScanTick(true).catch(function () { }); }
    } else {
      glogPush('info', 'GUIDE', '导购总开关已关：脚本不再做任何倒卖动作');
    }
    try { saveCfg(); } catch (e) { }
    try { render(); } catch (e) { }
    try { renderGuideSec(); } catch (e) { }
  }
  // 导购子页的开关/输入
  function guideCfgChange(t) {
    var gk = t.getAttribute('data-gd');
    var ik = t.getAttribute('data-gdi');
    if (!gk && !ik) return false;
    var g = guideCfg();
    if (gk === 'master') { guideSetMaster(t.checked === true); return true; }
    if (gk) {
      g[gk] = (t.checked === true);
      try { saveCfg(); } catch (e) { }
      glogPush('info', 'GUIDE', '开关 ' + gk + ' → ' + (g[gk] ? '开' : '关'));
      try { renderGuideSec(); } catch (e) { }
      return true;
    }
    // 输入类：数字/区间
    var v = String(t.value || '').replace(/[^0-9.]/g, '').slice(0, 6);
    if (ik === 'ticketQMin' || ik === 'ticketQMax' || ik === 'breadQMin' || ik === 'breadQMax') {
      var q = Number(v);
      if (!isFinite(q) || q < 1 || q > 5) { try { renderGuideSec(); } catch (e) { } return true; }  // 越域不落盘，直接回显旧值
      g[ik] = Math.floor(q);
    } else if (ik === 'budget' || ik === 'minMarginPct' || ik === 'minSupply' || ik === 'scanEverySec'
      || ik === 'buyBelowPct' || ik === 'minDays') {
      g[ik] = Number(v);
    }
    try { saveCfg(); } catch (e) { }
    glogPush('info', 'GUIDE', '设置 ' + ik + ' → ' + String(g[ik]));
    try { renderGuideSec(); } catch (e) { }
    return true;
  }
  // 纯函数：从市场历史库（mhAll('books')）里算出「同一件货，哪国便宜买、哪国贵着卖」的机会
  //   fxOf(curId) 返回「1 本币 = ? G」；算不出汇率的国家直接跳过（不猜）
  //   利润率 = (卖价 - 买价 - 进口税估算) / 买价；流动性 = 两边挂单量取小
  //   排序：利润率 → 流动性 → 新鲜度；流动性低于门槛的排后面（不是丢掉，用户要"万物皆可倒"）
  function guideSpread(books, fxOf, opts) {
    opts = opts || {};
    var marginPct = isFinite(Number(opts.minMarginPct)) ? Number(opts.minMarginPct) : 8;
    var minSupply = isFinite(Number(opts.minSupply)) ? Number(opts.minSupply) : 3;
    var now = Date.now();
    var byKey = {};
    (books || []).forEach(function (b) {
      if (!b || !b.last || !isFinite(Number(b.last.min))) return;
      var k = String(b.item) + '|' + String(b.q);
      var c = String(b.c);
      var fx = null;
      try { fx = fxOf(Number(b.cur)); } catch (e) { fx = null; }
      if (fx == null || !isFinite(Number(fx)) || Number(fx) <= 0) return;
      var gold = Number(b.last.min) * Number(fx);
      var sup = Number(b.last.sup || 0);
      var at = Number(b.last.t || 0);
      var e = byKey[k];
      if (!e) e = byKey[k] = { item: b.item, q: b.q, name: b.name || '', mkts: [] };
      e.mkts.push({ c: c, cur: Number(b.cur), fx: Number(fx), gold: gold, sup: sup, at: at, tax: Number(b.tax || 0) || 0, local: Number(b.last.min) });
    });
    var out = [];
    Object.keys(byKey).forEach(function (k) {
      var e = byKey[k];
      var mk = e.mkts.slice(0).sort(function (a, b) { return a.gold - b.gold; });
      if (mk.length < 2) return;
      for (var i = 0; i < mk.length; i++) {
        for (var j = 0; j < mk.length; j++) {
          if (i === j) continue;
          var buy = mk[i], sell = mk[j];
          if (!(sell.gold > buy.gold)) continue;
          // 进口税按"买入价 × 卖出国税率"估（历史库里 tax 是那次扫描看到的 import_tax.rate）
          var taxEst = buy.gold * (sell.tax || 0);
          var marginGold = sell.gold - buy.gold - taxEst;
          if (marginGold <= 0) continue;
          var pct = marginGold / buy.gold * 100;
          var liq = Math.min(buy.sup, sell.sup);
          out.push({
            item: e.item, q: e.q, name: e.name,
            buyC: Number(buy.c), sellC: Number(sell.c),
            buyGold: buy.gold, sellGold: sell.gold, taxEst: taxEst,
            marginGold: marginGold, marginPct: pct, liq: liq,
            at: Math.max(buy.at, sell.at),
            staleMin: Math.round((now - Math.max(buy.at, sell.at)) / 60000),
            ok: (pct >= marginPct && liq >= minSupply)
          });
        }
      }
    });
    out.sort(function (a, b) {
      if ((b.pct >= 0 ? 1 : 0) !== (a.pct >= 0 ? 1 : 0)) return 0;
      var ap = a.marginPct >= marginPct ? 0 : 1, bp = b.marginPct >= marginPct ? 0 : 1;
      if (ap !== bp) return ap - bp;                  // 达标的排前面
      if (ap === 1) {                                  // 都没达标：利润高的在前
        if (Math.abs(b.marginPct - a.marginPct) > 0.001) return b.marginPct - a.marginPct;
      }
      if (a.liq !== b.liq) return b.liq - a.liq;       // 流动性差的往后
      if (Math.abs(b.marginPct - a.marginPct) > 0.001) return b.marginPct - a.marginPct;
      return a.staleMin - b.staleMin;                  // 数据新的在前
    });
    return out;
  }
  // ══════════════ 倒货引擎（2026-12-08 按用户六条口径重写）══════════════
  // 改之前先读这段，别再走回"跨国套利"那条错路：
  //   1) 用 30 天历史（books 文档的 d 段）判"这货现在便宜还是贵"，便宜才买；
  //   2) 玩家市场是实时的：总开关开着时每 scanEverySec 扫一次所在国盘口并入库；
  //   3) **不做**"A 国买、飞 B 国卖"：别的玩家也会飞去买，且很多货在别国根本流动不起来
  //      ⇒ 跨国价差只在子页面里作**参考展示**（guideSpread），不作交易依据；
  //   4) 税算全：卖出实得 = 单价×数量 − VAT − 进口税（VAT 取 /countries 的 laws.vat；
  //      国内货 import_tax = 0，但"没有 import_tax 键"≠"税率 0"——用 taxPair 显式传 0）；
  //   5) 买完不划算 ⇒ 进"仓库待定"（cfg.guide.stash），不硬卖，等涨价或用户裁定；
  //   6) 日志答得出"多少钱买的、预计赚多少"，每轮结束再给一条累计总结。
  async function guideVatOf(cid) {
    try {
      var cs = await xmCountries();
      var c = (cs || []).filter(function (x) { return Number(x.id) === Number(cid); })[0];
      // xmCountries() 现在把 laws.vat 一起留下来了（以前只留币种 ⇒ 这里恒 null，判定全被"VAT 读不到"挡死）
      var vat = c && (c.vat != null ? c.vat : (c.laws && c.laws.vat));
      vat = Number(vat);
      return isFinite(vat) ? vat : null;
    } catch (e) { return null; }
  }
  // 30 天历史统计（2026-12-08 用户口径：均价会被虚高单拉高，只作参考 —— 以中位数为基准，并算分位）
  // 只用 books 的 d 段（每日聚合：[[dayIdx, min, max, avg, sup, n]…]），按 n 加权
  function guideHistOf(books, cid, item, q) {
    var key = String(cid) + '|' + String(item) + '|' + String(q);
    var b = null;
    for (var i = 0; i < (books || []).length; i++) {
      var x = books[i];
      if (!x) continue;
      if (String(x.c) === String(cid) && String(x.item) === String(item) && String(x.q) === String(q)) { b = x; break; }
    }
    if (!b || !Array.isArray(b.d) || !b.d.length) return null;
    var sw = 0, w = 0, mn = null, n = 0, days = 0, supSum = 0;
    var dayRows = [];
    for (var j = 0; j < b.d.length; j++) {
      var d = b.d[j];
      if (!d || !isFinite(Number(d[3]))) continue;
      var cnt = Number(d[5]) || 0;
      var wt = cnt > 0 ? cnt : 1;
      sw += Number(d[3]) * wt; w += wt;
      if (mn == null || Number(d[1]) < mn) mn = Number(d[1]);
      n += cnt; days += 1;
      supSum += Number(d[4]) || 0;
      dayRows.push({ v: Number(d[3]), wk: wt, t: Number(d[0]) || 0, lo: Number(d[1]) });
    }
    if (!w || !days) return null;
    // 加权分位（近似）：按日均价排序后按权重累加
    dayRows.sort(function (p, p2) { return p.v - p2.v; });
    var total = 0;
    for (var q2 = 0; q2 < dayRows.length; q2++) total += dayRows[q2].wk;
    function pctile(p) {
      var target = total * p, acc = 0;
      for (var z = 0; z < dayRows.length; z++) { acc += dayRows[z].wk; if (acc >= target) return dayRows[z].v; }
      return dayRows[dayRows.length - 1].v;
    }
    var p25 = pctile(0.25), p50 = pctile(0.50), p75 = pctile(0.75);
    return {
      item: Number(item), q: Number(q), c: Number(cid),
      avg: sw / w, p25: p25, p50: p50, p75: p75,
      min: mn, samples: n, days: days, supAvg: supSum / days,
      last: b.last || null
    };
  }
  // 现读某国盘口（实时价，玩家市场每几分钟就变）
  async function guideOffers(cid) {
    var d = await apiRead('/market/get', { method: 'POST', form: { countryid: String(cid), limit: '500' } });
    return ((d && d.data && d.data.offers) || []);
  }
  function guideSellerTax(vatPct) {
    // 国内交易：只有 VAT；import_tax 显式 0（"键不存在"不等于"税率 0"）
    return taxPair(vatPct == null ? null : vatPct, 0);
  }
  // 一笔买入值不值：基准用 30 天**中位数**（均价会被虚高单拉高，只作参考）；命中「超低价投放」直接算机会
  function guideBuyJudge(hist, curMin, sup, vatPct, g) {
    if (!hist || !isFinite(Number(curMin)) || Number(curMin) <= 0) return { ok: false, why: '没有历史价' };
    var below = isFinite(Number(g.buyBelowPct)) ? Number(g.buyBelowPct) : 25;
    var ref = hist.p50 != null && isFinite(hist.p50) ? hist.p50 : hist.avg;
    var dropPct = (ref - Number(curMin)) / ref * 100;
    var bargain = (hist.p25 != null && isFinite(hist.p25) && Number(curMin) <= hist.p25);
    var tax = guideSellerTax(vatPct);
    var target = ref;                            // 目标价＝30 天中位数（回到常态就卖）
    var netPer = tax.ok ? sellerNet(target, 1, tax) : null;
    if (netPer == null) return { ok: false, why: 'VAT 读不到，算不出净收益（不猜）' };
    var expProfit = netPer - Number(curMin);
    var minMargin = isFinite(Number(g.minMarginPct)) ? Number(g.minMarginPct) : 8;
    var needMargin = Number(curMin) * minMargin / 100;
    if (sup < (isFinite(Number(g.minSupply)) ? Number(g.minSupply) : 3)) return { ok: false, why: '挂单只有 ' + sup + '，流动性不够', dropPct: dropPct, bargain: bargain };
    if (hist.days < (isFinite(Number(g.minDays)) ? Number(g.minDays) : 3)) return { ok: false, why: '历史只有 ' + hist.days + ' 天，样本不足', dropPct: dropPct, bargain: bargain };
    if (!bargain && dropPct < below) return { ok: false, why: '比 30 天中位数只便宜 ' + (Math.round(dropPct * 10) / 10) + '%，不到 ' + below + '%', dropPct: dropPct, ref: ref, bargain: false };
    if (expProfit < needMargin) return { ok: false, why: '预计净赚 ' + fmtNum(expProfit) + ' G，不到成本的 ' + minMargin + '%', dropPct: dropPct, expProfit: expProfit, ref: ref };
    return { ok: true, dropPct: dropPct, bargain: bargain, ref: ref, avgRef: hist.avg, target: target, netPer: netPer, expProfit: expProfit, vatPct: vatPct };
  }
  // 一笔卖出值不值：现价能不能让我回本并赚到门槛（现价落在历史 p25 以下说明市场被砸价，此时不卖）
  function guideSellJudge(hist, curMin, vatPct, buyPrice, g) {
    var tax = guideSellerTax(vatPct);
    if (!tax.ok) return { ok: false, why: 'VAT 读不到，算不出净收益' };
    var minMargin = isFinite(Number(g.minMarginPct)) ? Number(g.minMarginPct) : 8;
    var want = Number(buyPrice) * (1 + minMargin / 100);
    if (hist && isFinite(Number(hist.p25)) && Number(curMin) <= Number(hist.p25)) {
      return { ok: false, why: '现价 ' + fmtNum(curMin) + ' G 落在 30 天低位（p25 ' + fmtNum(hist.p25) + ' G），这时候挂出去是砸自己' };
    }
    // 挂单价：略低于当前最低价（玩家市场里"最便宜的那张"才有人点）；但不得低于买价
    var under = curMin > 2 ? 0.01 : 0.001;
    var price = Math.max(Number(curMin) - under, Number(buyPrice));
    var netPer = sellerNet(price, 1, tax);
    if (netPer == null) return { ok: false, why: '税率异常' };
    if (netPer < want) {
      return { ok: false, why: '现价 ' + fmtNum(curMin) + ' G，扣税到手 ' + fmtNum(netPer) + ' G，低于目标 ' + fmtNum(want) + ' G', price: price, netPer: netPer };
    }
    return { ok: true, price: price, netPer: netPer, profitPer: netPer - Number(buyPrice) };
  }
  // 2026-12-08 用户口径：机票买哪档**不设默认**，只在用户填的区间里挑，且区间内按性价比（票价折金 + 这趟耗能折金）
  // 选最低 —— Q5 若不划算（票价贵/没必要）自然让位给 Q4/Q3，而不是无脑 Q5。
  function guideTicketLadder() {
    var g = guideCfg();
    var a = Number(g.ticketQMin), b = Number(g.ticketQMax);
    if (!isFinite(a) || a < 1 || a > 5) a = 5;
    if (!isFinite(b) || b < 1 || b > 5) b = 3;
    var out = [], step = a >= b ? -1 : 1, q = a;
    for (var i = 0; i < 5; i++) { out.push(q); if (q === b) break; q += step; }
    return out;
  }
  async function guidePickTicket(destCountryId) {
    var ladder = guideTicketLadder();
    var tp = null;
    try { tp = await travelPlanTo(Number(destCountryId)); } catch (e) { tp = null; }
    var opts = (tp && (tp.options || (tp.ticket && tp.ticket.options))) || [];
    if (!opts.length) return { ok: false, code: 'E_TICKET_NO_PLAN', ladder: ladder, why: '拿不到这趟的机票选项（travelPlanTo 空）' };
    var best = null;
    for (var i = 0; i < ladder.length; i++) {
      var q = ladder[i], row = null;
      for (var j = 0; j < opts.length; j++) { if (Number(opts[j].q) === Number(q)) { row = opts[j]; break; } }
      if (!row || row.totalGold == null) continue;         // 这一档没货或算不出钱，继续往下找
      var score = Number(row.totalGold);                   // totalGold = 票价折金 + 耗能折金
      if (best == null || score < best.score) best = { ok: true, q: q, score: score, ticketGold: Number(row.ticketGold || 0), energyGold: Number(row.energyGold || 0), ladder: ladder };
    }
    if (!best) return { ok: false, code: 'E_TICKET_NO_STOCK', ladder: ladder, why: '区间里这几档都没货' };
    return best;
  }
  async function guideBuyTicket(destCountryId) {
    var g = guideCfg();
    if (g.autoBuyTicket !== true) return { ok: false, code: 'E_TICKET_BUY_OFF', why: '导购里的「自动买机票」没勾，机票不动' };
    var pick = await guidePickTicket(destCountryId);
    if (!pick.ok) { glogPush('warn', 'GUIDE', '买不到机票：' + (pick.why || pick.code)); return pick; }
    var cid = Number((state.snapshot && state.snapshot.countryId) || 18);
    var offers = await guideOffers(cid).catch(function () { return []; });
    var off = null;
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i];
      if (!o) continue;
      if (Number(o.item || o.type) !== 13 + Number(pick.q)) continue;
      if (Number(o.quality) !== Number(pick.q)) continue;
      if (o.value == null || !o.id) continue;
      if (off == null || Number(o.value) < Number(off.value)) off = o;
    }
    if (!off) { glogPush('warn', 'GUIDE', '本地市场 Q' + pick.q + ' 机票没货，先不飞'); return { ok: false, code: 'E_TICKET_NO_OFFER', pick: pick }; }
    var res = await p2xBuy({ type: 13 + Number(pick.q), quality: Number(pick.q), rate: Number(off.value), amount: 1, offerId: String(off.id) });
    if (res && res.ok) {
      g.sum = g.sum || { buyN: 0, buyGold: 0, sellN: 0, sellGold: 0, profitGold: 0 };
      glogPush('info', 'GUIDE', '买了 1 张 Q' + pick.q + ' 机票：' + fmtNum(off.value) + ' 本币（区间 [' + pick.ladder.join('→') + '] 里性价比最高；票价折 ' + fmtNum(pick.ticketGold) + ' G + 耗能折 ' + fmtNum(pick.energyGold) + ' G）');
    } else glogPush('warn', 'GUIDE', '机票下单失败：' + String((res && (res.code || res.note)) || ''));
    return { ok: !!(res && res.ok), code: res && res.code, pick: pick, offer: { id: off.id, value: off.value } };
  }
  // 2026-12-08 Human 第 1 条：导购扫的是**全球**市场 —— 既然是倒货，就不可能只盯本国。
  //   53 国分几轮扫（每轮 GUIDE_SCAN_PER_TICK 国，本国优先、其余轮转），同一国 10 分钟内不重复拉。
  //   每国的「便宜」按该国自己的 30 天历史判（本币口径）；换算成金币只用来排名、看预算、看路费。
  //   汇率可疑的国家（有人挂假汇率）直接跳过，不拿它的盘口算钱。
  var guideRot = { idx: 0, seen: {} };
  var GUIDE_SCAN_PER_TICK = 10;
  var GUIDE_BOOK_FRESH_MS = 10 * 60 * 1000;
  async function guideScanTick(force) {
    var g = guideCfg();
    if (!guideModeOn()) return { ok: false, code: 'E_GUIDE_OFF' };
    try {
      var ownCid = Number((state.snapshot && state.snapshot.countryId) || 18);
      var books = await mhAll('books');
      var cs = await xmCountries();
      var all = (cs || []).filter(function (c) { return c && c.id != null; });
      if (!all.length) {
        g.last = { ok: false, code: 'E_GUIDE_NO_COUNTRIES', at: Date.now(), rows: [] };
        glogPush('warn', 'GUIDE', '国家表读不到（E_GUIDE_NO_COUNTRIES），这一轮不算');
        return g.last;
      }
      var order = all.filter(function (c) { return Number(c.id) === ownCid; }).concat(all.filter(function (c) { return Number(c.id) !== ownCid; }));
      var perTick = force ? Math.min(order.length, GUIDE_SCAN_PER_TICK * 2) : GUIDE_SCAN_PER_TICK;
      var aggByCid = {}, fxByCid = {}, scanned = [], skippedFx = [], offersTotal = 0, buyRows = [], sellRows = [];
      var stat = { rows: 0, hist: 0, judged: 0 };
      var nScan = 0, guard = 0;
      while (nScan < perTick && guard < order.length * 3) {
        guard++;
        var c = order[guideRot.idx % order.length];
        guideRot.idx = (guideRot.idx + 1) % order.length;
        var cid = Number(c.id);
        if (!force && (Date.now() - (guideRot.seen[cid] || 0)) < GUIDE_BOOK_FRESH_MS) continue;
        nScan++;
        guideRot.seen[cid] = Date.now();
        var offers = null;
        try { offers = await guideOffers(cid); } catch (e) { offers = []; }
        if (!offers || !offers.length) continue;
        offersTotal += offers.length;
        scanned.push({ cid: cid, name: c.name, n: offers.length });
        try { await mhRecordScan(cid, offers); } catch (e) { }
        var agg = mhAggregate(offers);
        aggByCid[cid] = agg;
        var curId = (c.curId != null) ? Number(c.curId) : null; // xmCountries() 的形状是 {id,name,curId,curName}，没有 currency 嵌套
        var fx = null;
        try { fx = curId == null ? { ok: false, why: '这一国没有币种' } : await fxRateInfo(curId); } catch (e) { fx = { ok: false, why: String((e && e.message) || e) }; }
        fxByCid[cid] = fx;
        if (!fx || !fx.ok) { skippedFx.push({ cid: cid, name: c.name, why: (fx && (fx.why || fx.code)) || '汇率算不出' }); continue; }
        var vat = await guideVatOf(cid);
        for (var i = 0; i < agg.length; i++) {
          var a = agg[i];
          if (!a) continue;
          stat.rows++;
          var hist = guideHistOf(books, cid, a.item, a.q);
          if (!hist) continue;
          stat.hist++;
          var jd = guideBuyJudge(hist, a.min, a.sup, vat, g);
          if (!jd.ok) {
            // 归纳"为什么没通过"：数字抹成 # 再计数，避免每个价位一条
            var wk = String(jd.why || '不通过').replace(/[0-9]+(\.[0-9]+)?/g, '#');
            stat.reasons = stat.reasons || {};
            stat.reasons[wk] = (stat.reasons[wk] || 0) + 1;
            continue;
          }
          stat.judged++;
          buyRows.push({
            cid: cid, cname: c.name, curId: curId, fx: Number(fx.rate), fxSuspect: !!fx.suspect,
            item: a.item, q: a.q, name: a.name, sup: a.sup,
            priceLocal: Number(a.min), priceGold: Number(a.min) * Number(fx.rate),
            refLocal: jd.ref, targetLocal: jd.target, expProfitLocal: jd.expProfit, expProfitGold: Number(jd.expProfit) * Number(fx.rate),
            judge: jd, own: cid === ownCid
          });
        }
      }
      // 排名：先按每件预计净赚（金币）；再给前几名补上「飞过去的路费」
      buyRows.sort(function (x, y) { return (y.expProfitGold - x.expProfitGold) || (x.own ? -1 : 1); });
      var top = buyRows.slice(0, 6);
      for (var t2 = 0; t2 < top.length; t2++) {
        var tr = top[t2];
        if (tr.own) { tr.travelGold = 0; continue; }
        try {
          var tp = await travelPlanTo(tr.cid);
          tr.travelGold = (tp && tp.ok && tp.ticket && tp.ticket.totalGold != null) ? Number(tp.ticket.totalGold) : null;
          tr.travelWhy = (tp && tp.ok) ? null : ((tp && (tp.note || tp.code)) || '路费算不出');
        } catch (e) { tr.travelGold = null; tr.travelWhy = String((e && e.message) || e); }
      }
      // 仓库待定：只看这一轮真扫到的国家（没扫到就等下一轮，不拿旧价猜）
      var stash = Array.isArray(g.stash) ? g.stash : [];
      for (var s2 = 0; s2 < stash.length; s2++) {
        var it = stash[s2];
        if (!it || it.n <= 0) continue;
        var agg2 = aggByCid[Number(it.cid)];
        if (!agg2 || !agg2.length) continue;
        var cur = null;
        for (var k = 0; k < agg2.length; k++) { if (Number(agg2[k].item) === Number(it.item) && Number(agg2[k].q) === Number(it.q)) { cur = agg2[k]; break; } }
        if (!cur) continue;
        var sj = guideSellJudge(guideHistOf(books, it.cid, it.item, it.q), cur.min, await guideVatOf(it.cid), it.buyPrice, g);
        sellRows.push({ it: it, cur: cur, judge: sj, cid: Number(it.cid) });
      }
      // ── 报告
      glogPush('info', 'GUIDE', '全球扫了 ' + scanned.length + ' 国 / ' + offersTotal + ' 条挂单' + (skippedFx.length ? ('，汇率可疑跳过 ' + skippedFx.length + ' 国') : '') + (scanned.length ? '（' + scanned.slice(0, 6).map(function (x) { return x.name; }).join('、') + (scanned.length > 6 ? '…' : '') + '）' : ''));
      for (var f = 0; f < skippedFx.length && f < 3; f++) glogPush('warn', 'GUIDE', '汇率可疑跳过 ' + skippedFx[f].name + '：' + skippedFx[f].why);
      for (var b2 = 0; b2 < top.length; b2++) {
        var r2 = top[b2];
        glogPush('info', 'GUIDE', (r2.judge.bargain ? '【超低价投放】' : '') + '候选：' + r2.cname + ' · Q' + r2.q + ' ' + (r2.name || ('#' + r2.item))
          + ' 现价 ' + fmtNum(r2.priceGold) + ' G（本币 ' + fmtNum(r2.priceLocal) + '）· 30 天中位数 ' + fmtNum(r2.refLocal * r2.fx) + ' G（均价 ' + fmtNum(r2.judge.avgRef * r2.fx) + ' 仅参考，低 ' + (Math.round(r2.judge.dropPct * 10) / 10) + '%）'
          + ' · 目标 ' + fmtNum(r2.targetLocal * r2.fx) + ' G · 每件预计净赚 ' + fmtNum(r2.expProfitGold) + ' G'
          + (r2.own ? '（本国，不用飞）' : (r2.travelGold == null ? '（路费算不出：' + (r2.travelWhy || '') + '）' : '（要飞过去，路费约 ' + fmtNum(r2.travelGold) + ' G）')));
      }
      if (!top.length) {
        var whyTop = [];
        try {
          var rk = Object.keys(stat.reasons || {}).sort(function (x, y) { return (stat.reasons[y] || 0) - (stat.reasons[x] || 0); }).slice(0, 2);
          for (var ri = 0; ri < rk.length; ri++) whyTop.push(rk[ri].replace(/#/g, 'n') + '×' + stat.reasons[rk[ri]]);
        } catch (e) { }
        glogPush('info', 'GUIDE', '全球这一轮没有便宜到值得买的货（要低于 30 天中位数 ' + fmtNum(g.buyBelowPct || 25) + '% 或跌破 p25 才算）'
          + '｜这一轮 ' + stat.rows + ' 条货：有历史记录 ' + stat.hist + ' 条、判定通过 ' + stat.judged + ' 条'
          + (whyTop.length ? '；没过的主因：' + whyTop.join('、') : '')
          + (stat.hist < stat.rows ? '（历史库要 ≥' + (g.minDays || 3) + ' 天、且这国这货在库里出现过，攒够之前大部分会被跳过）' : ''));
      }
      // ── 真动作（买卖开关 + tradeVerified 都开才下手；跨国自动下单链路还没验证过就只记候选）
      if (top.length && g.trade === true && g.monitor === true) {
        if (g.tradeVerified !== true) glogPush('warn', 'GUIDE', '买卖开关开着，但跨国自动下单链路还没验证过（tradeVerified=false），只记候选不下单');
        else {
          var first = top[0];
          if (first.priceGold > guideBudget()) glogPush('warn', 'GUIDE', '预算 ' + fmtNum(guideBudget()) + ' G 买不起最便宜的候选（' + fmtNum(first.priceGold) + ' G/件）');
          else await guideBuyOnce(first, await guideVatOf(first.cid), g).catch(function (e) { glogPush('err', 'GUIDE', '买入异常：' + String((e && e.message) || e)); });
        }
      }
      for (var z = 0; z < sellRows.length; z++) {
        var sr = sellRows[z];
        if (sr.judge.ok) {
          glogPush('info', 'GUIDE', '可卖：Q' + sr.it.q + ' 现价 ' + fmtNum(sr.cur.min) + ' · 我买在 ' + fmtNum(sr.it.buyPrice) + ' · 扣税到手 ' + fmtNum(sr.judge.netPer) + '（每件赚 ' + fmtNum(sr.judge.profitPer) + '）');
          if (g.trade === true && g.tradeVerified === true) await guideSellOnce(sr).catch(function (e) { glogPush('err', 'GUIDE', '挂卖异常：' + String((e && e.message) || e)); });
        } else {
          glogPush('info', 'GUIDE', '先不卖：Q' + sr.it.q + ' 现价 ' + fmtNum(sr.cur.min) + ' —— ' + sr.judge.why + '；留在仓库等你定夺');
        }
      }
      g.last = {
        ok: true, at: Date.now(), ownCid: ownCid, countries: order.length, scannedN: scanned.length,
        scanned: scanned.slice(0, 20), skippedFx: skippedFx.slice(0, 10), offersN: offersTotal,
        stat: stat,
        buy: top.map(function (x) {
          return { cid: x.cid, cname: x.cname, item: x.item, q: x.q, name: x.name, sup: x.sup,
                   price: x.priceLocal, priceGold: x.priceGold, ref: x.refLocal, refGold: x.refLocal * x.fx,
                   target: x.targetLocal, targetGold: x.targetLocal * x.fx,
                   expProfit: x.expProfitLocal, expProfitGold: x.expProfitGold, dropPct: x.judge.dropPct, bargain: x.judge.bargain,
                   own: x.own, travelGold: (x.travelGold == null ? null : x.travelGold), fx: x.fx, fxSuspect: x.fxSuspect };
        }),
        sell: sellRows.map(function (r3) { return { item: r3.it.item, q: r3.it.q, cid: r3.cid, cur: r3.cur.min, ok: r3.judge.ok, why: r3.judge.why, price: r3.judge.price, netPer: r3.judge.netPer }; }),
        budget: guideBudget()
      };
      glogPush('info', 'GUIDE', guideRoundSummary(g));
      try { saveCfg(); } catch (e) { }
      try { renderGuideSec(); } catch (e) { }
      return g.last;
    } catch (e) {
      g.last = { ok: false, code: 'E_GUIDE_SCAN_FAIL', note: String((e && e.message) || e), at: Date.now(), rows: [] };
      glogPush('err', 'GUIDE', '这一轮出错：' + String((e && e.message) || e));
      return g.last;
    }
  }
  function guideRoundSummary(g) {
    var s = g.sum || { buyN: 0, buyGold: 0, sellN: 0, sellGold: 0, profitGold: 0 };
    var stash = Array.isArray(g.stash) ? g.stash : [];
    var out = '本轮结束 · 累计：买 ' + s.buyN + ' 件 / 花 ' + fmtNum(s.buyGold) + ' G · 卖 ' + s.sellN + ' 件 / 收 ' + fmtNum(s.sellGold) + ' G · 差价 ' + (s.profitGold >= 0 ? '+' : '') + fmtNum(s.profitGold) + ' G'
      + ' · 仓库待定 ' + stash.length + ' 项';
    // 2026-12-08 用户口径：没卖掉的要说清「多少钱买了几件 Q 几的什么货」
    if (stash.length) {
      var lines = [];
      for (var i = 0; i < stash.length && i < 6; i++) {
        var it = stash[i] || {};
        lines.push('Q' + it.q + ' ' + (it.name || ('#' + it.item)) + ' ×' + (it.n || 0)
          + '（买 ' + fmtNum(it.buyPrice) + ' G/件，共 ' + fmtNum(it.buyGold) + ' G）');
      }
      out += '｜仓库里还没卖：' + lines.join('；') + (stash.length > 6 ? '；…还有 ' + (stash.length - 6) + ' 项' : '');
    }
    return out;
  }
  function guideSumAdd(g, patch) {
    g.sum = g.sum || { buyN: 0, buyGold: 0, sellN: 0, sellGold: 0, profitGold: 0 };
    ['buyN', 'buyGold', 'sellN', 'sellGold', 'profitGold'].forEach(function (k) {
      if (patch[k] != null && isFinite(Number(patch[k]))) g.sum[k] = Number(g.sum[k] || 0) + Number(patch[k]);
    });
  }
  async function guideBuyOnce(row, vatPct, g) {
    var budget = guideBudget();
    var priceGold = Number(row.priceGold != null ? row.priceGold : row.price);
    if (!isFinite(priceGold) || priceGold <= 0) return { ok: false, code: 'E_GUIDE_PRICE_UNKNOWN' };
    var maxN = Math.floor(budget / priceGold);
    if (maxN < 1) { glogPush('warn', 'GUIDE', '预算不足：' + fmtNum(budget) + ' G 买不起 ' + fmtNum(priceGold) + ' G/件'); return { ok: false, code: 'E_GUIDE_BUDGET_SMALL' }; }
    var n = Math.min(maxN, Math.max(1, Math.min(Number(row.sup) || 1, 10)));
    var priceLocal = Number(row.priceLocal != null ? row.priceLocal : row.price);
    // 不在本国就得先飞过去（倒货本来就是跑腿生意）；机票档位用导购自己那一行（与练级的机票设置无关）
    if (row.own !== true && Number(row.cid) !== Number((state.snapshot && state.snapshot.countryId) || 18)) {
      var tp = null;
      try { tp = await travelPlanTo(row.cid); } catch (e) { tp = null; }
      if (!tp || !tp.ok || !tp.region || !tp.region.id) { glogPush('warn', 'GUIDE', '飞不过去：' + ((tp && (tp.note || tp.code)) || '旅费算不出')); return { ok: false, code: 'E_GUIDE_TRAVEL_FAIL' }; }
      var pick = null;
      try { pick = await guidePickTicket(row.cid); } catch (e) { pick = null; }
      if (!pick || !pick.ok) { glogPush('warn', 'GUIDE', '机票选不出：' + ((pick && (pick.why || pick.code)) || '')); return { ok: false, code: 'E_GUIDE_TICKET_FAIL' }; }
      var btk = null;
      try { btk = await guideBuyTicket(row.cid); } catch (e) { btk = null; }
      if (!btk || !btk.ok) { glogPush('warn', 'GUIDE', '机票没买到，先不飞'); return { ok: false, code: 'E_GUIDE_TICKET_FAIL' }; }
      var fly = null;
      try { fly = await travelTo(tp.region.id, pick.q); } catch (e) { fly = { ok: false, note: String((e && e.message) || e) }; }
      if (!fly || !fly.ok) { glogPush('warn', 'GUIDE', '飞行被拒：' + ((fly && (fly.code || fly.note)) || '')); return { ok: false, code: 'E_GUIDE_TRAVEL_REJECTED' }; }
      glogPush('info', 'GUIDE', '已飞到 ' + (row.cname || ('国' + row.cid)) + '（Q' + pick.q + ' 机票，路费约 ' + fmtNum(pick.score) + ' G）');
      try { await refreshLoc(); } catch (e) { }
    }
    // 本币不够就先换汇（只换这一单要花的）
    try {
      var wallet = await readWalletNow();
      var curKey = String(row.curId != null ? row.curId : 17);
      var needLocal = priceLocal * n;
      var haveLocal = Number((wallet && wallet[curKey]) || 0);
      if (haveLocal < needLocal) {
        var fxr = await fxEnsureLocal(Number(curKey), needLocal - haveLocal).catch(function () { return { ok: false }; });
        if (fxr && fxr.ok === false) glogPush('warn', 'GUIDE', '换汇没成：' + ((fxr.code || fxr.note) || ''));
      }
    } catch (e) { }
    // 买单要带 offerid（不带服务端回 400 BAD_BODY）；从这轮盘口里认那张最便宜的
    var off = null;
    try {
      var ofs = await guideOffers(row.cid);
      for (var i = 0; i < ofs.length; i++) {
        var o = ofs[i];
        if (Number(o.item_id) === Number(row.item) && Number(o.quality) === Number(row.q) && Number(o.value) <= priceLocal + 1e-9 && String(o.seller && o.seller.id) !== String(state.accId)) { off = o; break; }
      }
    } catch (e) { }
    if (!off) { glogPush('warn', 'GUIDE', '盘口变了：那张 ' + fmtNum(priceLocal) + ' 的单没了，这轮不买'); return { ok: false, code: 'E_GUIDE_OFFER_GONE' }; }
    glogPush('info', 'GUIDE', '买入：' + (row.cname || ('国' + row.cid)) + ' · Q' + row.q + ' ' + (row.name || ('#' + row.item)) + ' × ' + n + ' @ ' + fmtNum(off.value) + ' 本币（≈ ' + fmtNum(priceGold * n) + ' G；目标卖价 ' + fmtNum(Number(row.targetLocal != null ? row.targetLocal : row.judge.target)) + '，每件预计净赚 ' + fmtNum(row.expProfitGold != null ? row.expProfitGold : row.judge.expProfit) + ' G）');
    // 导购是人按了才走：这一段临时放开 p2x.live（同 autoSupplyBuy 的写法，必须 try/finally 兜住）
    var wasLive = !!(cfg.p2x && cfg.p2x.live);
    if (cfg.p2x) cfg.p2x.live = true;
    var r = null;
    try {
      r = await p2xBuy({ type: row.item, quality: row.q, rate: Number(off.value), amount: n, offerId: String(off.id), preBalance: null });
    } finally { if (cfg.p2x) cfg.p2x.live = wasLive; }
    if (r && r.ok) {
      guideSumAdd(g, { buyN: n, buyGold: priceGold * n });
      g.stash = Array.isArray(g.stash) ? g.stash : [];
      g.stash.push({ item: row.item, q: row.q, cid: row.cid, n: n, name: row.name, buyPrice: Number(off.value), buyGold: priceGold * n, at: Date.now() });
      glogPush('ok', 'GUIDE', '买到了：' + (row.cname || '') + ' Q' + row.q + ' × ' + n + '，成本 ' + fmtNum(priceGold * n) + ' G（' + fmtNum(Number(off.value) * n) + ' 本币）');
    } else {
      glogPush('warn', 'GUIDE', '买入没成：' + ((r && (r.code || r.reason)) || '未知原因'));
    }
    try { saveCfg(); } catch (e) { }
    try { renderGuideSec(); } catch (e) { }
    return r;
  }
  async function guideSellOnce(sr) {
    var g = guideCfg();
    var it = sr.it;
    glogPush('info', 'GUIDE', '挂卖：Q' + it.q + ' × ' + it.n + ' @ ' + fmtNum(sr.judge.price) + ' G（扣税到手 ' + fmtNum(sr.judge.netPer) + ' G/件）');
    var r = await p2xCreate({ type: it.item, quality: it.q, rate: sr.judge.price, amount: it.n });
    if (r && r.ok) {
      glogPush('ok', 'GUIDE', '卖单已挂：Q' + it.q + ' × ' + it.n + ' @ ' + fmtNum(sr.judge.price) + ' G');
      // 挂出去就算"已处置"，从待定里移出（真正成交由玩家点单，账在成交时进余额）
      var stash = Array.isArray(g.stash) ? g.stash : [];
      g.stash = stash.filter(function (x) { return !(x.item === it.item && x.q === it.q && x.at === it.at); });
      guideSumAdd(g, { sellN: it.n, sellGold: sr.judge.price * it.n, profitGold: (Number(sr.judge.price) - it.buyPrice) * it.n });
      try { saveCfg(); } catch (e) { }
    } else {
      glogPush('warn', 'GUIDE', '挂卖没成：' + ((r && (r.code || r.reason)) || '未知原因'));
    }
    try { renderGuideSec(); } catch (e) { }
    return r;
  }
  function guideRowText(r) {
    return 'Q' + r.q + ' ' + (r.name || ('#' + r.item)) + ' · 买 国' + r.buyC + ' ' + fmtNum(r.buyGold) + ' G → 卖 国' + r.sellC + ' ' + fmtNum(r.sellGold) + ' G'
      + ' · 毛利 ' + fmtNum(r.marginGold) + ' G (' + (r.marginPct >= 0 ? '+' : '') + (Math.round(r.marginPct * 10) / 10) + '%)'
      + (r.taxEst ? ' · 税≈' + fmtNum(r.taxEst) : '') + ' · 挂单 ' + r.liq
      + (r.ok ? ' · 可做' : ' · 不够门槛') + ' · ' + (r.staleMin <= 0 ? '刚采' : r.staleMin + ' 分钟前');
  }
  function renderGuideSec() {
    try {
      var box = el.root && el.root.querySelector('.ecl-goldsec');
      if (!box) return;
      if (getView() !== 'guide') { if (box.getAttribute('data-gview') === '1') { box.innerHTML = ''; box.removeAttribute('data-gview'); } return; }
      box.setAttribute('data-gview', '1');
      var g = guideCfg();
      function sw(on, key, tip) {
        return '<label class="ecl-sw" title="' + esc(tip || '') + '"><input type="checkbox" data-gd="' + key + '"' + (on ? ' checked' : '') + '><span></span></label>';
      }
      function num(key, val, w, tip) {
        return '<input type="text" data-gdi="' + key + '" value="' + esc(String(val == null ? '' : val)) + '" style="width:' + w + 'em;text-align:center;background:#0d1013;color:#e3b341;border:1px solid #46505c;border-radius:6px;padding:2px 3px;font-size:12px" title="' + esc(tip || '') + '">';
      }
      var rows = [];
      rows.push('<div class="ecl-row"><button data-act="guideScan" class="ecl-btn" style="flex:0 0 auto;width:auto;padding:3px 8px">算一次机会</button>'
        + '<span class="v ecl-sub" style="margin-left:auto">预算 ' + num('budget', g.budget, 3.2, '这一轮最多花多少金币；0/留空＝一分不花') + ' G</span></div>');
      // ① 监控市场并自动买卖货
      rows.push('<div class="ecl-row"><span class="v">监控市场并自动买卖货</span><span class="v" style="margin-left:auto;display:flex;align-items:center;gap:6px">'
        + '<span class="ecl-sub">算</span>' + sw(g.monitor === true, 'monitor', '开＝定时重算机会；关＝只手动算')
        + '<span class="ecl-sub">买卖</span>' + sw(g.trade === true, 'trade', '开＝真下单（还要求 tradeVerified 已验证 + 预算够）')
        + '</span></div>');
      rows.push('<div class="ecl-row"><span class="v ecl-sub">利润率≥' + num('minMarginPct', g.minMarginPct, 2.2, '扣完税之后的最低利润率（%）')
        + '% · 挂单≥' + num('minSupply', g.minSupply, 2.2, '挂单量门槛（流动性；不够就排后面）')
        + ' · 低于中位数' + num('buyBelowPct', g.buyBelowPct, 2.8, '现价比 30 天中位数低多少 % 才算便宜（均价会被虚高单拉高，只作参考）')
        + '% 才买 · 历史≥' + num('minDays', g.minDays, 2.0, '历史至少攒够几天才敢判')
        + ' 天 · 每' + num('scanEverySec', g.scanEverySec, 3.2, '多久扫一轮全球盘口（秒）；0=只手动扫') + ' 秒扫一轮全球（每轮 ' + GUIDE_SCAN_PER_TICK + ' 国，本国优先）</span></div>');
      // ② 倒货专用：仓库没票自动买
      rows.push('<div class="ecl-row"><span class="v">仓库没机票自动买</span><span class="v" style="margin-left:auto;display:flex;align-items:center;gap:6px">'
        + sw(g.autoBuyTicket === true, 'autoBuyTicket', '只服务倒货飞行；练级那套机票开关在设置里，互不影响')
        + '<span class="ecl-sub">Q</span>' + num('ticketQMin', g.ticketQMin, 2.0, '优先档 1-5') + '<span class="ecl-sub">→</span>' + num('ticketQMax', g.ticketQMax, 2.0, '最低可接受档 1-5')
        + '</span></div>');
      // ③ 倒货路上吃面包
      rows.push('<div class="ecl-row"><span class="v">倒货路上吃面包</span><span class="v" style="margin-left:auto;display:flex;align-items:center;gap:6px">'
        + sw(g.eatBread === true, 'eatBread', '只服务倒货；Q1 只捐训练不食用')
        + '<span class="ecl-sub">Q</span>' + num('breadQMin', g.breadQMin, 2.0, '优先档 1-5') + '<span class="ecl-sub">→</span>' + num('breadQMax', g.breadQMax, 2.0, '最低可接受档 1-5')
        + '</span></div>');
      // 总开关（放最后一行，避免误开）
      rows.push('<div class="ecl-row"><span class="v" style="color:' + (g.master ? '#8ab4f8' : '#ffcf3d') + '">导购总开关</span>'
        + '<span class="v" style="margin-left:auto;display:flex;align-items:center;gap:6px"><span class="ecl-sub">开了就关练级/赚金币</span>'
        + sw(g.master === true, 'master', '导购与练级/赚金币互斥') + '</span></div>');
      // 本轮结果（2026-12-08 用户口径：导购扫**全球**；买卖各自在自己国家里成交，路费单独算）
      var last = g.last;
      if (!last) rows.push('<div class="ecl-row"><span class="v ecl-sub">还没算过。点上面「算一次机会」——它会轮着扫全球各国的实时盘口 + 各国自己的 30 天历史价，自己判便宜还是贵。</span></div>');
      else if (last.ok !== true) rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('算不出：' + (last.code || '') + ' ' + (last.note || '')) + '</span></div>');
      else {
        rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('全球 ' + (last.countries || 0) + ' 国 · 这轮扫了 ' + (last.scannedN || 0) + ' 国 / ' + (last.offersN || 0) + ' 条挂单' + ((last.skippedFx && last.skippedFx.length) ? (' · 汇率可疑跳过 ' + last.skippedFx.length + ' 国') : '') + ' · ' + (last.at ? new Date(last.at).toTimeString().slice(0, 8) : '')) + '</span></div>');
        (last.buy || []).slice(0, 5).forEach(function (r) {
          rows.push('<div class="ecl-row"><span class="v ecl-sub" style="color:#8ab4f8">' + esc((r.bargain ? '【超低价】' : '便宜：') + r.cname + ' · Q' + r.q + ' ' + (r.name || ('#' + r.item)) + ' 现价 ' + fmtNum(r.priceGold) + ' G（本币 ' + fmtNum(r.price) + '）· 中位数 ' + fmtNum(r.refGold) + ' G（低 ' + (Math.round((r.dropPct || 0) * 10) / 10) + '%）· 目标 ' + fmtNum(r.targetGold) + ' G · 每件预计净赚 ' + fmtNum(r.expProfitGold) + ' G' + (r.own ? ' · 本国' : (r.travelGold == null ? ' · 路费算不出' : ' · 路费约 ' + fmtNum(r.travelGold) + ' G'))) + '</span></div>');
        });
        if (!(last.buy || []).length) {
          var st2 = last.stat || {};
          var whyUi = '';
          try {
            var rk2 = Object.keys(st2.reasons || {}).sort(function (x, y) { return (st2.reasons[y] || 0) - (st2.reasons[x] || 0); }).slice(0, 2);
            whyUi = rk2.map(function (k2) { return k2.replace(/#/g, 'n').trim() + '×' + st2.reasons[k2]; }).join('、');
          } catch (e) { }
          rows.push('<div class="ecl-row"><span class="v ecl-sub">全球这一轮没有便宜到值得买的货（要低于该国 30 天中位数 ' + esc(String(g.buyBelowPct || 25)) + '%，或跌破 p25）'
            + (st2.rows ? ('｜' + st2.rows + ' 条货：有历史 ' + (st2.hist || 0) + ' 条、通过 ' + (st2.judged || 0) + ' 条' + (whyUi ? '（' + whyUi + '）' : '')) : '')
            + '</span></div>');
        }
        (last.sell || []).slice(0, 3).forEach(function (r) {
          rows.push('<div class="ecl-row"><span class="v ecl-sub" style="' + (r.ok ? 'color:#8ab4f8' : '') + '">' + esc('待卖：Q' + r.q + ' 现价 ' + fmtNum(r.cur) + ' G · ' + (r.ok ? ('挂 ' + fmtNum(r.price) + ' G，到手 ' + fmtNum(r.netPer) + ' G') : r.why)) + '</span></div>');
        });
      }
      // 仓库待定 + 累计账（用户要的「多少钱买的、预计赚多少、合计赚了多少」）
      var stash = Array.isArray(g.stash) ? g.stash : [];
      if (stash.length) {
        rows.push('<div class="ecl-row"><span class="v ecl-sub">仓库待定 ' + stash.length + ' 项（不划算就不卖，等涨价或你定夺）</span></div>');
        stash.slice(-4).forEach(function (x) {
          rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('Q' + x.q + ' ' + (x.name || ('#' + x.item)) + ' × ' + x.n + ' · 买在 ' + fmtNum(x.buyPrice) + ' G/件（共 ' + fmtNum(x.buyGold) + ' G）') + '</span></div>');
        });
      }
      var sum = g.sum;
      if (sum) {
        rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('累计：买 ' + (sum.buyN || 0) + ' 件 / ' + fmtNum(sum.buyGold || 0) + ' G · 卖 ' + (sum.sellN || 0) + ' 件 / ' + fmtNum(sum.sellGold || 0) + ' G · 差价 ' + ((sum.profitGold || 0) >= 0 ? '+' : '') + fmtNum(sum.profitGold || 0) + ' G') + '</span></div>');
      }
      // 独立日志（只在这里显示）
      var logs = glogArr();
      rows.push('<div class="ecl-row"><button data-act="guideLogPage" class="ecl-btn" style="flex:0 0 auto;width:auto;padding:3px 8px">' + (g.logOpen === true ? '收起日志' : '导购日志') + '</button>'
        + '<button data-act="guideLogClear" class="ecl-btn" style="flex:0 0 auto;width:auto;padding:3px 8px">清空</button>'
        + '<span class="v ecl-sub" style="margin-left:auto">' + logs.length + ' 条（只服务导购）</span></div>');
      if (g.logOpen === true) {
        var tail = logs.slice(-30).reverse();
        rows.push('<div class="ecl-row" style="display:block"><div style="max-height:9em;overflow:auto;font-size:11.5px;line-height:1.5;color:#8b96a3">'
          + (tail.length ? tail.map(function (l) { return '<div><span>' + esc(l.t) + '</span> <em>' + esc(l.mod) + '</em> ' + esc(l.msg) + '</div>'; }).join('') : '（暂无）')
          + '</div></div>');
      }
      box.innerHTML = rows.join('');
    } catch (e) { }
  }
  // 定时器：只有 master+monitor 都开才转
  function guideTick() {
    try {
      var g = guideCfg();
      if (!guideModeOn() || g.monitor !== true) return;
      var every = Number(g.scanEverySec);
      if (!isFinite(every) || every < 0) every = 600;
      if (every > 0) setTimeout(function () { guideScanTick(false).catch(function () { }); guideTick(); }, every * 1000);
    } catch (e) { }
  }

  // 2026-12-06 用户口径：不是「贵也照买」，而是拿「一个 Qx 的钱能买几个 Q1」来算值不值；
  // 再跟历史价（脚本每次扫市场都记一笔，存在本地，保留 30 天）比，判断现在贵还是便宜。
  // 服务端没有公开的历史价接口（/market/stock、/market/history 都 404），所以历史由脚本自己攒。
  var PH_KEY = 'ecl:v1:ph';
  var PH_MAX = 600;
  function phLoad() {
    try {
      var raw = localStorage.getItem(PH_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function phSave(arr) {
    try {
      var keep = arr.filter(function (x) { return x && isFinite(Number(x.t)); });
      var cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      keep = keep.filter(function (x) { return Number(x.t) >= cutoff; });
      if (keep.length > PH_MAX) keep = keep.slice(keep.length - PH_MAX);
      localStorage.setItem(PH_KEY, JSON.stringify(keep));
    } catch (e) { }
  }
  function phRecord(offers, countryId) {
    try {
      var best = {};
      var arr = offers || [];
      for (var i = 0; i < arr.length; i++) {
        var o = arr[i] || {};
        var id = Number(o.item_id);
        if (id < 2 || id > 6) continue;
        var v = Number(o.value);
        if (!isFinite(v) || v <= 0) continue;
        var q = Number(o.quality) || (id - 1);
        if (!best[q] || v < best[q]) best[q] = v;
      }
      var qs = Object.keys(best);
      if (!qs.length) return null;
      var rec = { t: Date.now(), c: Number(countryId) || 0 };
      for (var k = 0; k < qs.length; k++) rec['q' + qs[k]] = best[qs[k]];
      var all = phLoad();
      var last = all[all.length - 1];
      // 同一国家、10 分钟内不重复记；否则每 5 分钟一次扫描会把历史挤满
      if (last && Number(last.c) === rec.c && (rec.t - Number(last.t)) < 10 * 60 * 1000) return null;
      all.push(rec); phSave(all);
      return rec;
    } catch (e) { return null; }
  }
  function phMedian(q, days, countryId) {
    var arr = phLoad();
    var from = Date.now() - (Number(days) || 3) * 24 * 3600 * 1000;
    var vals = [];
    for (var i = 0; i < arr.length; i++) {
      var r = arr[i] || {};
      if (Number(r.t) < from) continue;
      if (countryId && Number(r.c) && Number(r.c) !== Number(countryId)) continue;
      var v = Number(r['q' + q]);
      if (isFinite(v) && v > 0) vals.push(v);
    }
    if (!vals.length) return null;
    vals.sort(function (a, b) { return a - b; });
    var mid = Math.floor(vals.length / 2);
    return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  }
  // 口数上限相关的内部判据（2026-12-06 用户口径）：一口的能量 = 10 × 质量，
  // 每天能吃的口数是硬上限；口数不够把体力补满时，买高档等于把有限口数换成更多体力，不算冤大头。
  function priceSlotInfo() {
    try {
      var sn0 = state.snapshot || {};
      var bars0 = autoBars(sn0) || {};
      function pickPos2() { for (var ai2 = 0; ai2 < arguments.length; ai2++) { var vv2 = Number(arguments[ai2]); if (isFinite(vv2) && vv2 > 0) return vv2; } return 0; }
      var slots = pickPos2(bars0.food_limit, sn0.maxFood, sn0.food, bars0.max_food_limit);
      var maxE = pickPos2(bars0.max_energy, sn0.maxEnergy, bars0.maxEnergy);
      var en = Math.max(0, Number(bars0.energy != null && Number(bars0.energy) > 0 ? bars0.energy : (sn0.energy || 0)));
      var demand = (maxE > 0 && en >= 0) ? Math.max(0, maxE - en) : 0;
      return { slots: slots, demand: demand, maxEnergy: maxE, energy: en, slotBound: (slots > 0 && demand > slots * 10) };
    } catch (e) { return { slots: 0, demand: 0, slotBound: false }; }
  }
  function priceAdvice() {
    var offers = state.p2Offers || [];
    var out0 = priceSlotInfo();
    var offersX = offers;
    var out = { ok: false, rows: [], note: '' };
    out.slots = out0.slots; out.demand = out0.demand; out.slotBound = out0.slotBound;
    if (!offers.length) { out.note = '还没扫过市场'; return out; }
    var best = {};
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i] || {};
      var id = Number(o.item_id);
      if (id < 2 || id > 6) continue;
      var v = Number(o.value);
      if (!isFinite(v) || v <= 0) continue;
      var q = Number(o.quality) || (id - 1);
      if (!best[q] || v < best[q]) best[q] = v;
    }
    var base = best[1];
    if (!base) { out.note = '本国没有 Q1 报价，比不了'; return out; }
    for (var q2 = 1; q2 <= 5; q2++) {
      var px = best[q2];
      if (px == null) { out.rows.push({ q: q2, cur: null, verdict: 'NO_STOCK' }); continue; }
      var fund = fundUnits(px, base);            // 一个 Qx 的钱能买几个 Q1
      var trainsEq = (fund || 0) * 1;            // 这些 Q1 当面包吃 = 多少次训练（Q1 一口 = 10 体力 = 1 次）
      var curTrains = q2;                        // 一个 Qx 当面包吃 = q2 次训练（10*q2 体力）
      var ratio = curTrains > 0 && trainsEq > 0 ? (curTrains / trainsEq) : null;
      var med = phMedian(q2, 3, 0);
      var vsHist = (med != null && med > 0) ? (px / med - 1) : null;
      var verdict = 'NORMAL';
      if (vsHist != null) verdict = vsHist > 0.15 ? 'EXPENSIVE' : (vsHist < -0.15 ? 'CHEAP' : 'NORMAL');
      out.rows.push({
        q: q2, cur: px, unitQ1: base, fund: fund,
        trainsIfThis: curTrains, trainsIfQ1: trainsEq, ratio: ratio,
        median3d: med, vsHist: vsHist, verdict: verdict,
        perTrain: px / q2
      });
    }
    // 2026-12-06 用户口径修正：体力潜力的上限受「每天能吃的口数」约束。
    // 一口的能量 = 10 × 质量（Q1=10、Q5=50）。口数不够把体力补满时，买高档等于把有限口数换成更多体力，
    // 这种情形下「每练成本比 Q1 贵」就不是冤大头，判据要让位给 slotBound。
    try {
      var bars0 = autoBars(state.snapshot) || {};
      var sn0 = state.snapshot || {};
      // 快照是扁平的（energy/maxEnergy/food/maxFood 直接在顶层），autoBars 的字段名不一样，两个都试
      // 取第一个「有意义」的值：autoBars 可能给 0，这时要退回快照顶层的 maxFood/maxEnergy/energy
      function pickPos() { for (var ai = 0; ai < arguments.length; ai++) { var vv = Number(arguments[ai]); if (isFinite(vv) && vv > 0) return vv; } return 0; }
      var slots0 = pickPos(bars0.food_limit, sn0.maxFood, sn0.food, bars0.max_food_limit);
      var maxE0 = pickPos(bars0.max_energy, sn0.maxEnergy, bars0.maxEnergy);
      var en0 = Math.max(0, Number(bars0.energy != null && Number(bars0.energy) > 0 ? bars0.energy : (sn0.energy || 0)));
      var demand0 = (isFinite(maxE0) && isFinite(en0)) ? Math.max(0, maxE0 - en0) : 0;
      var slotBound = isFinite(slots0) && slots0 > 0 && demand0 > slots0 * 10;
      out.slotBound = slotBound;
      out.slots = slots0 || 0;
      out.demand = demand0;
      for (var ri = 0; ri < out.rows.length; ri++) {
        var rr = out.rows[ri];
        rr.perSlot = 10 * rr.q;                       // 这一档吃一口给多少体力
        rr.slotEnergyTotal = (isFinite(slots0) && slots0 > 0) ? (10 * rr.q * slots0) : null;
        if (slotBound) rr.verdict = 'SLOT_BOUND';      // 口数受限 ⇒ 高档合理
      }
    } catch (e) { }
    try { state.priceAudit = out; } catch (e) { }
    out.ok = true;
    return out;
  }
  function fundUnits(px, basePx) {
    if (!isFinite(px) || !isFinite(basePx) || basePx <= 0) return null;
    return Math.floor((px / basePx) * 10) / 10;
  }
  function priceAdviceHtml() {
    var a = priceAdvice();
    if (!a.ok) return '';
    var bc = breadCfg();
    var order = eatOrderQs();
    var lines = [];
    for (var i = 0; i < a.rows.length; i++) {
      var r = a.rows[i];
      if (r.verdict === 'NO_STOCK') continue;
      var tag = r.verdict === 'EXPENSIVE' ? '偏贵' : (r.verdict === 'CHEAP' ? '偏便宜' : '正常');
      var hist = r.median3d != null ? ('近 3 天中位 ' + fmtNum(r.median3d) + '，现在 ' + (r.vsHist > 0 ? '+' : '') + Math.round(r.vsHist * 100) + '%') : '还没有历史价';
      lines.push('Q' + r.q + ' ' + fmtNum(r.cur) + '（' + tag + '；' + hist + '）· 这笔钱能买 ' + fmtNum(r.fund) + ' 个 Q1'
        + '（Q1 当饭吃 ' + fmtNum(r.trainsIfQ1) + ' 次训练 vs 这个 Q' + r.q + ' 吃 ' + r.trainsIfThis + ' 次）');
    }
    if (!lines.length) return '';
    var head = '<div class="ecl-row"><span class="k">价格判断</span><span class="v ecl-sub">' + esc('当前最便宜挂单 vs 近 3 天中位（历史由脚本每次扫市场记录）') + '</span></div>';
    var body = lines.map(function (t) { return '<div class="ecl-row"><span class="v ecl-sub">' + esc(t) + '</span></div>'; }).join('');
    var pick = (order && order.length) ? ('你填的吃面包顺序：' + order.map(function (q) { return 'Q' + q; }).join(' → ')) : '';
    return head + body + (pick ? '<div class="ecl-row"><span class="v ecl-sub">' + esc(pick + '（按这个顺序吃，脚本不会自己换档）') + '</span></div>' : '');
  }

  function eatOrderQs() {
    var bc = breadCfg();
    var a = Number(bc.breadQMin) || 5, b = Number(bc.breadQMax) || 3;
    var out = [], step = a > b ? -1 : 1;
    for (var q = a; ; q += step) { out.push(q); if (q === b) break; if (out.length > 5) break; }
    return out;
  }
  async function supplyBudgetCompute() {
    var plan = { ok: false, at: Date.now(), rows: [], unknown: [], total: null, gold: null, affordable: null };
    var offers = state.p2Offers || [];
    // 报价兜底：缓存为空或超过 2 分钟就当场扫一轮 /market/get。
    // 没有这一步，面包一律显示「无报价」→ 补给计划算不出成本 → 永远不会买。
    if (!offers.length || !state.p2At || (Date.now() - state.p2At) > 120000) {
      try {
        var mk = await apiMarket();
        if (mk && Array.isArray(mk.offers) && mk.offers.length) {
          state.p2Offers = mk.offers;
          state.p2At = Date.now();
    try { phRecord(state.p2Offers, (state.snapshot && state.snapshot.region && state.snapshot.region.country && state.snapshot.region.country.id) || 0); } catch (e) { }
          offers = mk.offers;
        }
      } catch (e) { /* 扫不到就照旧走「无报价」分支，不阻断补给计划 */ }
    }
    var inv = null;
    try { inv = await apiInventory(); } catch (e) { plan.unknown.push('仓库 inventory 读取失败'); }
    var sn = state.snapshot || {};
    // state.snapshot 是扁平的（energy / maxEnergy 在顶层，没有 bars 子对象）；两种形状都认，别按一种写死。
    var bars = sn.bars || {};
    var wallet = sn.wallet || [];
    // 2026-12-06 真机坑：换汇后立刻买，快照里的余额还是老的 → 全判「余额不够」。买前现读一次 getuser。
    try {
      var lr = await rawFetch(API + '/account/getuser', {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: ''
      });
      var lj = await lr.json();
      if (lj && lj.data && Array.isArray(lj.data.wallet)) wallet = lj.data.wallet;
    } catch (e) { log('warn', 'SUPPLY', '买前刷新余额失败（用快照）：' + (e && e.message ? e.message : e)); }
    var maxE = isFinite(sn.maxEnergy) ? Number(sn.maxEnergy) : (isFinite(bars.maxEnergy) ? Number(bars.maxEnergy) : null);
    var energy = isFinite(sn.energy) ? Number(sn.energy) : (isFinite(bars.energy) ? Number(bars.energy) : null);
    var gold = null, local = null, localName = null;
    for (var i = 0; i < wallet.length; i++) {
      var w = wallet[i];
      var wid = String(w.id != null ? w.id : (w.currency_id != null ? w.currency_id : (w.currency && w.currency.id)));
      var wv = Number(w.value != null ? w.value : w.amount);
      if (wid === '1' && isFinite(wv)) gold = wv;
      else if (local == null && isFinite(wv)) { local = wv; localName = w.name || (w.currency && w.currency.name) || null; }
    }
    plan.gold = gold; plan.local = local; plan.localName = localName;

    // 1) 库存
    var stock = {}, stockUnknown = [];
    for (var q = 1; q <= 5; q++) {
      var c = autoSupplyCount(inv, breadItemId(q));
      if (c == null) { stockUnknown.push('Q' + q); c = null; }
      stock[q] = c;
    }
    var tickets = autoSupplyCount(inv, TICKET_ITEMID);
    if (tickets == null) stockUnknown.push('机票');

    // 2) 现有能撑多少
    if (maxE == null && energy == null) {
      // 快照还没读到：不许把「读不到」算成「不用买」，也不许缓存（等下一版快照到了再算）
      plan.ok = false;
      plan.code = 'E_SUPPLY_NO_SNAPSHOT';
      plan.rows.push('补给预算：等待快照（体力还没读出来）');
      return plan;
    }
    var trainsAtCap = maxE == null ? null : Math.floor(maxE / TRAIN_ENERGY_REF);
    var q1DonateTimes = stock[1] == null ? null : Math.floor(stock[1] / DONATE_Q1_PER_TRAIN);
    // 吃：按顺序把缺口补到上限
    var gap = (maxE == null || energy == null) ? null : Math.max(0, maxE - energy);
    var eatsNeed = {}, eatsHave = {}, gapLeft = gap;
    if (gapLeft != null) {
      var order = eatOrderQs();
      for (var k = 0; k < order.length && gapLeft > 0; k++) {
        var qq = order[k], en = breadEnergyOf(qq);
        if (en == null) { plan.unknown.push('Q' + qq + ' 回能未知'); continue; }
        var want = Math.ceil(gapLeft / en);
        var have = stock[qq];
        var use = (have == null) ? want : Math.min(want, have);
        eatsNeed[qq] = want; eatsHave[qq] = use;
        gapLeft -= use * en;
      }
    }

    // 3) 缺口 → 报价 → 成本（黄金口径，与 Human「黄金用于买面包/机票」一致）
    // 2026-12-06 Human：补货不是一个总开关，而是设置里三个细分开关：
    //   breadBuyWhenEmpty = 买「吃」的面包；buyQ1AfterTrain = 捐完补买 Q1；autoBuyTicket = 买机票。
    //   这里按开关裁剪 items —— 否则设置里取消勾选，自动补货照样下单，就成了两处打架的口径。
    var bc3 = breadCfg();
    var buyEat = bc3.breadBuyWhenEmpty === true;
    var buyQ1 = bc3.buyQ1AfterTrain === true;
    var items = [];
    var q1Short = (q1DonateTimes == null || trainsAtCap == null) ? null
      : Math.max(0, trainsAtCap * DONATE_Q1_PER_TRAIN - (stock[1] === null ? 0 : stock[1]));
    var cost = 0, costUnknown = false;
    if (q1Short != null && q1Short > 0 && buyQ1) {
      var p1 = marketMinPrice(offers, 2, 1);
      if (p1) { items.push({ label: '捐面包 Q1×' + q1Short, price: p1.price, cur: p1.cur, sub: p1.price * q1Short, itemId: 2, q: 1, need: q1Short, curId: p1.curId }); cost += p1.price * q1Short; }
      else { costUnknown = true; items.push({ label: '捐面包 Q1×' + q1Short + '（无报价）', sub: null }); }
    }
    if (gap != null) {
      for (var q2 = 1; q2 <= 5; q2++) {
        var needN = eatsNeed[q2], haveN = eatsHave[q2];
        if (!needN) continue;
        if (!buyEat) continue;   // 2026-12-06：面包自动购买关着 ⇒ 吃的这批不进预算、也不会下单
        var miss = (haveN === null || haveN === undefined) ? null : (needN - haveN);
        if (miss != null && miss <= 0) continue;
        var pm = marketMinPrice(offers, breadItemId(q2), q2);
        if (pm && miss != null && miss > 0) { items.push({ label: '吃 Q' + q2 + '×' + miss, price: pm.price, cur: pm.cur, sub: pm.price * miss, itemId: breadItemId(q2), q: q2, need: miss, curId: pm.curId }); cost += pm.price * miss; }
        else if (miss == null) { costUnknown = true; items.push({ label: '吃 Q' + q2 + '（库存未知）', sub: null }); }
      }
    }
    // 2026-12-06 Human：机票不再有「保留张数」，改成「飞不飞 + 用什么 Q」；不自动买就不进预算。
    var tq = Number(breadCfg().ticketQMin);
    if (!isFinite(tq) || tq < 1 || tq > 5) tq = 5;
    var autoTicket = breadCfg().autoBuyTicket === true;
    var tShort = (autoTicket && tickets == null) ? null : 0;
    if (autoTicket && tickets != null) tShort = Math.max(0, 1 - tickets); // 手上 1 张都没有才补 1 张（张数最终由目的地算，见 travel 计划）
    if (tShort != null && tShort > 0) {
      var pt = marketMinPrice(offers, TICKET_ITEMID, tq) || marketMinPrice(offers, TICKET_ITEMID, null);
      if (pt) { items.push({ label: '机票 Q' + tq + '×' + tShort, price: pt.price, cur: pt.cur, sub: pt.price * tShort, itemId: TICKET_ITEMID, q: null, need: tShort, curId: pt.curId }); cost += pt.price * tShort; }
      else { costUnknown = true; items.push({ label: '机票 Q' + tq + '×' + tShort + '（无报价）', sub: null }); }
    }

    plan.trainsAtCap = trainsAtCap;
    plan.q1DonateTimes = q1DonateTimes;
    plan.tickets = tickets;
    plan.ticketQ = tq; plan.autoBuyTicket = autoTicket; // 2026-12-06：保留张数语义已删（Human 口径）
    plan.items = items;
    plan.needs = items.filter(function (it) { return it.itemId != null && it.need != null; });
    plan.total = costUnknown ? null : cost;
    // 币种必须分开算：市场挂单是 PLN（currency 17），黄金（wallet 1）是另一个口袋。
    // 2026-12-05 真机样本：PLN 7.5、Gold 9.4、Q1 单价 0.085 PLN ⇒ 拿 9.4 去比 30.618 PLN 是错的。
    var costCur = {}, balCur = {};
    for (var ci = 0; ci < items.length; ci++) {
      var ic = items[ci];
      if (ic.sub != null && ic.cur != null) { var ck = String(ic.curId != null ? ic.curId : ic.cur); costCur[ck] = (costCur[ck] || 0) + Number(ic.sub); }
    }
    for (var wi = 0; wi < wallet.length; wi++) {
      var ww = wallet[wi];
      var wkey = String(ww.id != null ? ww.id : (ww.currency_id != null ? ww.currency_id : (ww.currency && ww.currency.id)));
      var wval = Number(ww.value != null ? ww.value : ww.amount);
      if (isFinite(wval)) balCur[wkey] = wval;
    }
    plan.costByCur = costCur;
    plan.balByCur = balCur;
    plan.shortByCur = {};
    // 2026-12-06 Human：价格按「金币价值」衡量，本币不够就用金币到货币市场换（rate = 1 本币值多少金币）。
    var goldBal = balCur['1'] == null ? null : Number(balCur['1']);
    var goldNeed = 0, fxUnknown = false;
    for (var sk in costCur) {
      if (!Object.prototype.hasOwnProperty.call(costCur, sk)) continue;
      var short1 = Number(costCur[sk]) - (balCur[sk] == null ? 0 : Number(balCur[sk]));
      plan.shortByCur[sk] = short1 > 0 ? Math.round(short1 * 1000) / 1000 : 0;
      if (short1 <= 0) continue;
      if (sk === '1') { goldNeed += short1; continue; }
      var rate1 = await fxRateFor(Number(sk));
      if (!isFinite(rate1) || rate1 <= 0) { fxUnknown = true; log('warn', 'FX', '要买本币但没有汇率（currency=' + sk + '），预算按未知处理'); }
      else goldNeed += short1 * rate1;
    }
    plan.goldBal = goldBal;
    plan.goldNeed = fxUnknown ? null : Math.round(goldNeed * 10000) / 10000;
    plan.affordable = (plan.goldNeed == null || goldBal == null) ? null : (goldBal >= plan.goldNeed);
    if (plan.goldNeed != null && goldBal != null) {
      plan.rows = plan.rows || [];
      plan.goldRow = '按金币价值：要花 ' + plan.goldNeed + ' G / 有 ' + goldBal + ' G' + (plan.affordable ? '（够）' : '（不够，先换汇）');
    }
    plan.stockUnknown = stockUnknown;
    plan.ok = true;

    // 4) 面板行
    plan.rows.push('体力 ' + (energy == null ? '?' : energy) + '/' + (maxE == null ? '?' : maxE)
      + ' · 上限能练 ' + (trainsAtCap == null ? '?' : trainsAtCap) + ' 次（每次 ' + TRAIN_ENERGY_REF + ' 体力）'
      + ' · 默认训练到 ' + (Number(cfg.p1 && cfg.p1.eatBelowEnergy) || 10) + ' 体力以下才吃面包');
    plan.rows.push('库存：Q1 ' + (stock[1] == null ? '?' : stock[1]) + '（够捐 ' + (q1DonateTimes == null ? '?' : q1DonateTimes) + ' 次）'
      + ' · 面包 Q2/Q3/Q4/Q5 ' + [2, 3, 4, 5].map(function (x) { return stock[x] == null ? '?' : stock[x]; }).join('/')
      + ' · 机票 ' + (tickets == null ? '?' : tickets) + ' 张');
    plan.rows.push('购买开关：吃面包' + (buyEat ? '开' : '关') + ' · 捐完补Q1' + (buyQ1 ? '开' : '关') + ' · 机票' + (autoTicket ? '开' : '关'));
    if (items.length) {
      plan.rows.push('要买：' + items.map(function (it) {
        return it.label + (it.sub == null ? '' : ' ≈ ' + fmtNum(it.sub) + ' ' + (it.cur || ''));
      }).join(' + '));
    } else if (gap != null) {
      plan.rows.push((!buyEat && !buyQ1)
        ? '要买：无（两个面包购买开关都关着，脚本不会自动下单）'
        : '要买：无（现有库存已够把体力补到上限并配捐）');
    }
    var curTxt = [];
    for (var ck2 in costCur) {
      if (!Object.prototype.hasOwnProperty.call(costCur, ck2)) continue;
      curTxt.push((ck2 === '17' ? 'PLN' : (ck2 === '1' ? 'Gold' : '币种' + ck2)) + ' ' + fmtNum(costCur[ck2]) + ' / 有 ' + (balCur[ck2] == null ? '?' : fmtNum(balCur[ck2])));

    }
    plan.rows.push('预算：合计 ' + (plan.total == null ? '?' : fmtNum(plan.total)) + (curTxt.length ? '（' + curTxt.join(' · ') + '）' : '')
      + (plan.affordable == null ? '（读数不足，判不了）'
        : (plan.affordable ? ' → 够，按填写顺序买' : ' → 不够：先买 Q1（捐面包比买吃的面包性价比高）')));
    if (!state.supply) { try { xmCompare(2, 1, 300).then(function (r) { state.xm = r; scheduleRender(); }).catch(function (e) { log('warn','XM','比价失败：' + ((e && e.message) || e)); }); } catch (e) {} }
    state.supply = plan;
    return plan;
  }
  // ── 451 补给执行：按预算真的去买（Q1 优先）──
  // 口径来自 Human：先把「仓库能撑多少体力 / 能捐几次 / 能吃几份」算出来，再判黄金够不够；
  // 不够时 Q1 优先（单位经验最便宜：0.085 PLN 买 5 个 Q1 = 一次训练 +4 经验）。
  // 这里只做「买」，不做「吃」：吃由 autoRefill 在同一轮里按顺序执行。
  // 2026-12-06 Human「仓库货物不足就自动计算性价比补货，先扫描市场价格看哪个国家最便宜最优」：
  // 这个函数只做决策，真正的下单仍在 autoSupplyBuy（本国市场落地，立刻能买到）。
  // 跨国只能作为「提示 + 记账」：飞过去要票 + 体力 + 回程票，本函数不改人物位置。
  // debug 用：只看盘口与结论，不发任何写请求
  async function restockCrossCountryProbe() {
    var plan = await supplyBudgetCompute();
    var q1 = 0;
    (plan.needs || []).forEach(function (n) { if (Number(n.itemId) === 2) q1 += Number(n.need) || 0; });
    if (!q1) q1 = 300;
    var cmp = await xmCompare(2, 1, q1, true);
    var best = (cmp && (cmp.bestDeep || cmp.best)) || null;
    if (!best) return { ok: false, code: 'E_NO_BEST', localGold: plan.goldNeed };
    var tp = await travelPlanTo(best.id);
    var goods = best.unitGold != null ? best.unitGold * q1 : null;
    var flyGold = (tp && tp.ok) ? Number(tp.ticket && tp.ticket.totalGold) : null;
    var total = (goods != null && flyGold != null) ? goods + flyGold : null;
    return {
      ok: true, q1: q1, localGold: plan.goldNeed, dest: { id: best.id, name: best.name, unitGold: best.unitGold, supply: best.supply },
      goods: goods, flyGold: flyGold, total: total, saveG: (total != null) ? plan.goldNeed - total : null,
      worth: (total != null && tp && tp.ok && Number(tp.ticket && tp.ticket.q) >= 3 && (plan.goldNeed - total) > (0.2 + 0.05 * plan.goldNeed)),
      ticket: tp && tp.ticket ? { q: tp.ticket.q, total: tp.ticket.totalGold } : null, region: tp && tp.region || null
    };
  }
  // 2026-12-06 用户口径：捐 Q1 断货时，先把「吃 Q5/Q4 面包 + 医疗包」能回的体力算出来，
  // 再算需要多少 Q1，然后全网比价挑最便宜的 Q1，值得飞就飞过去买；没机票只能本地买。
  // 真机 inventory 描述原文：item 48 = "Fully recovers your energy"（医疗包 = 回满一次上限）
  //                       item 49 = "Resets daily limit of food that the player can eat"（+10 次吃面包额度）
  var EnergyPlanConst = { Q1: 2, MEDIC: 48, FOOD_RESET: 49, FOOD_RESET_ADREN: 49, PER_Q: 10, DONATE_PER_TRAIN: 5 };
  function invFoodByQuality(inv) {
    var m = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    var arr = (inv && inv.food) || [];
    for (var i = 0; i < arr.length; i++) {
      var f = arr[i] || {};
      var q = Number(f.quality);
      var n = Number(f.amount != null ? f.amount : f.quantity) || 0;
      if (q >= 1 && q <= 5 && n > 0) m[q] += n;
    }
    return m;
  }
  function invCountAny(inv, itemId) {
    var lists = [(inv && inv.food), (inv && inv.weapons), (inv && inv.consumables), (inv && inv.tickets), (inv && inv.items), (inv && inv.etc)];
    var n = 0;
    for (var i = 0; i < lists.length; i++) {
      var a = lists[i] || [];
      for (var j = 0; j < a.length; j++) {
        var it = a[j] || {};
        if (String(it.item_id != null ? it.item_id : it.id) === String(itemId)) {
          n += Number(it.amount != null ? it.amount : it.quantity) || 0;
        }
      }
    }
    return n;
  }
  function invTicketBestQ(inv) {
    var arr = (inv && inv.tickets) || [];
    var best = 0, bestN = 0;
    for (var i = 0; i < arr.length; i++) {
      var t = arr[i] || {};
      var q = Number(t.quality) || 0;
      var n = Number(t.amount != null ? t.amount : t.quantity) || 0;
      if (n > 0 && q > best) { best = q; bestN = n; }
    }
    return { q: best, n: bestN };
  }
  async function energyPotential() {
    var gu = await apiGetUser();
    var bars = autoBars(gu);
    var inv = await apiInventory();
    var E = Number(bars && bars.energy) || 0;
    var maxE = Number(bars && (bars.max_energy != null ? bars.max_energy : bars.maxEnergy)) || 0;
    var slotsRaw = bars && (bars.food_limit != null ? bars.food_limit : bars.foodLimit);
    var slots = isFinite(Number(slotsRaw)) ? Number(slotsRaw) : 0;
    var foods = invFoodByQuality(inv);
    var resets = invCountAny(inv, EnergyPlanConst.FOOD_RESET);
    var medic = medicUseOn() ? invCountAny(inv, EnergyPlanConst.MEDIC) : 0;   // 2026-12-07 Human：关掉就不算它的能量   // 2026-12-07 Human：关掉就不用，潜力里也不许算
    // 吃面包：严格按用户填的品质顺序（不是脚本自选「性价比最高档」），受食物次数上限约束
    // 2026-12-07 Human：肾上腺素也算「能多吃几口」——一个重置 = 又 10 口
    var adrenN = adrenUseOn() ? invCountAny(inv, EnergyPlanConst.FOOD_RESET_ADREN) : 0;
    var cap = slots + resets * 10 + adrenN * 10;
    var eatEnergy = 0, eatUsed = 0, perQ = {};
    var order = [];
    try { order = eatOrderQs(); } catch (e) { order = [5, 4, 3, 2, 1]; }
    for (var oi = 0; oi < order.length; oi++) {
      var q = Number(order[oi]);
      if (!(q >= 1 && q <= 5)) continue;
      var take = Math.min(foods[q], cap - eatUsed);
      if (take > 0) { eatUsed += take; perQ[q] = take; eatEnergy += take * q * EnergyPlanConst.PER_Q; }
      if (eatUsed >= cap) break;
    }
    // 食物次数是「每 food_regen_period 秒回 1 次」（真机 2700 秒 = 45 分钟），不是每天固定 10 次
    var regenPeriod = Number(bars && bars.food_regen_period) || 2700;
    var nextIn = Number(bars && bars.food_next_regen_in);
    if (!isFinite(nextIn) || nextIn < 0) nextIn = regenPeriod;
    function slotsAfter(hours) {
      var hSec = Math.max(0, Number(hours) || 0) * 3600;
      if (hSec <= nextIn) return 0;
      return 1 + Math.floor((hSec - nextIn) / regenPeriod);
    }
    // 医疗包 = 每次回满上限（真机描述原文），吃到只剩一点时用最划算，这里按满额算上界
    var medicEnergy = maxE > 0 ? medic * maxE : 0;
    var totalEnergy = E + eatEnergy + medicEnergy;
    var trains = Math.floor(totalEnergy / 10);
    var q1Need = trains * EnergyPlanConst.DONATE_PER_TRAIN;
    var q1Have = foods[1] || 0;
    var q1Short = Math.max(0, q1Need - q1Have);
    var tk = invTicketBestQ(inv);
    return {
      ok: true, energy: E, maxEnergy: maxE, foodSlots: slots, resets: resets,
      foods: foods, eatUsed: eatUsed, perQ: perQ, eatEnergy: eatEnergy,
      medic: medic, medicEnergy: medicEnergy, totalEnergy: totalEnergy, trains: trains,
      q1Need: q1Need, q1Have: q1Have, q1Short: q1Short, ticketQ: tk.q, ticketN: tk.n,
      eatOrder: order, regenPeriodSec: regenPeriod, nextRegenInSec: nextIn,
      slotsAfter: slotsAfter,
      slotsIn6h: slotsAfter(6), slotsIn12h: slotsAfter(12), slotsIn24h: slotsAfter(24)
    };
  }

  // 2026-12-06 用户口径：新手战场只在 10 级及以前、本地随时能打；10 级之后的真实战场要飞过去，含机票成本
  var WAR_NEWBIE_MAX_LEVEL = 10;
  async function warSummary() {
    try {
      var r = await apiRead('/war/summary', { method: 'GET' });
      return { ok: true, data: r && r.data };
    } catch (e) { return { ok: false, code: 'E_WAR_SUMMARY', err: (e && e.message) || String(e) }; }
  }
  async function warList(scopeAll) {
    try {
      var p = scopeAll ? '/war/declarations?scope=all' : '/war/declarations';
      var r = await apiRead(p, { method: 'GET' });
      var arr = (r && Array.isArray(r.data)) ? r.data : [];
      return { ok: true, rows: arr };
    } catch (e) { return { ok: false, code: 'E_WAR_LIST', err: (e && e.message) || String(e) }; }
  }
  function warGate() {
    var lv = Number((state.snapshot && state.snapshot.level) || 0);
    var local = lv > 0 && lv <= WAR_NEWBIE_MAX_LEVEL;
    return {
      ok: true, level: lv, newbieLocal: local,
      code: local ? 'E_WAR_NEWBIE_LOCAL' : 'E_WAR_REAL_NEEDS_TRAVEL',
      note: local
        ? '等级 ' + lv + ' ≤ ' + WAR_NEWBIE_MAX_LEVEL + '：新手战场本地就能打，不用机票'
        : '等级 ' + lv + ' > ' + WAR_NEWBIE_MAX_LEVEL + '：真实战场要飞过去（机票 + 耗能都要算进成本）'
    };
  }
  // 2026-12-08 真机实测（64919 在 Kraków 沙漠战场打 DEFEND，200 / damage 403 / 体力 660→640）：
  //  ① round_id 必须是该场的 **currentRoundId**（238103），传 war id（26456）一律 400 Bad Request；
  //  ② side 只认大写 **'ATTACK' / 'DEFEND'**（站点自己的调用是同形常量），小写 attacker/defender 也 400；
  //  ③ weapon_id 可选（带武器时传道具 item_id），不带就是赤手。
  // 旧实现两处都错，所以「战役没真机跑通」的第一层原因是读白名单，第二层就是这里的参数。
  function warSideNorm(side) {
    var s = String(side == null ? '' : side).trim();
    if (!s) return null;
    if (/^(a|att|attack)/i.test(s)) return 'ATTACK';
    if (/^(d|def|defend|defence|defense)/i.test(s)) return 'DEFEND';
    return null;
  }
  // 2026-12-08 真机实测的武器系数（数据来自 /account/inventory 每件道具自带的 damage_multiplier 字段）：
  //   赤手（不带 weapon_id）：20 体力/拳 → damage 403（Kraków 沙漠、Lv20、Poland 防守）
  //   地面武器 Weapon：Q1 = 2.5 / Q3 = 3.7 / Q4 = 4.9 / Q5 = 6.1（×基础伤害）
  //   空中武器 Aircraft：Q3 = 4.7 / Q5 = 6.3
  //   实测一拳：Q5 地面武器 → damage 2213、Q5 空中武器 → damage 2520（同一场、desert 20 体力）
  // 注意：游戏文本描述有时和数值字段不一致（Aircraft Q5 的 desc 写 "x7.3"，但 damage_multiplier 是 6.3），
  // 脚本**只认 damage_multiplier 数值**，不解析描述文字。每打一拳消耗 1 件该道具（响应里的 ammo 会减 1）。
  var WAR_WEAPON_DM = { weapon: { 1: 2.5, 3: 3.7, 4: 4.9, 5: 6.1 }, air: { 1: 2.0, 3: 4.7, 5: 6.3 } };
  // 读仓库里的武器（不进背包界面、不发写请求）：/account/inventory 里 weapons = 地面武器、airweapons = 空中武器
  async function warWeapons() {
    try {
      var r = await apiRead('/account/inventory', { method: 'GET' });
      var d = (r && r.data) || {};
      var uniq = [];
      var seen = {};
      var push = function (arr, kindHint) {
        (arr || []).forEach(function (x) {
          if (!x) return;
          var id = x.item_id != null ? Number(x.item_id) : null;
          if (id == null) return;
          // 真机实测：/account/inventory 把地面武器和空中武器**都**放在 weapons 数组里，
          // 只能靠 type 字段区分（type='weapons' 地面 / type='airweapons' 空中），数组名叫 weapons 不代表只有地面武器
          var kind = (x.type === 'airweapons') ? 'air' : ((x.type === 'weapons') ? 'weapon' : (kindHint || 'weapon'));
          if (seen[kind + ':' + id]) return;
          seen[kind + ':' + id] = true;
          var n = Number(x.amount != null ? x.amount : x.permanent_amount || 0);
          if (!(n > 0)) return;
          uniq.push({
            itemId: id, kind: kind, q: Number(x.quality) || 0,
            dm: x.damage_multiplier == null ? (WAR_WEAPON_DM[kind] && WAR_WEAPON_DM[kind][Number(x.quality)]) || 0 : Number(x.damage_multiplier),
            n: n, name: x.name || '', desc: x.description || ''
          });
        });
      };
      push(d.weapons, 'weapon');
      push(d.airweapons, 'air');
      uniq.sort(function (a, b) { return (b.dm - a.dm) || (b.q - a.q) || (b.n - a.n); });
      return { ok: true, list: uniq };
    } catch (e) { return { ok: false, code: 'E_WAR_WEAPONS', err: (e && e.message) || String(e) }; }
  }
  // 按偏好挑一件：pref = 'best'（默认，按系数最高）/ 'weapon'（只用地面）/ 'air'（只用空中）/ 数字 itemId（指定）
  async function warPickWeapon(opt) {
    var o = opt || {};
    var pref = o.pref != null ? o.pref : ((cfg.p1 && cfg.p1.warWeaponPref) || 'best');
    var minQ = Number(o.minQ != null ? o.minQ : ((cfg.p1 && cfg.p1.warWeaponMinQ) || 1)) || 1;
    var ws = await warWeapons();
    if (!ws.ok) return ws;
    var list = (ws.list || []).filter(function (x) { return x.q >= minQ; });
    if (typeof pref === 'number' || /^\d+$/.test(String(pref))) {
      var want = Number(pref);
      for (var i = 0; i < list.length; i++) if (list[i].itemId === want) return { ok: true, pick: list[i], list: ws.list };
      return { ok: false, code: 'E_WAR_WEAPON_NOT_OWNED', want: want, list: ws.list };
    }
    if (pref === 'weapon' || pref === 'air') list = list.filter(function (x) { return x.kind === pref; });
    if (!list.length) return { ok: false, code: 'E_WAR_NO_WEAPON', pref: pref, minQ: minQ, list: ws.list };
    return { ok: true, pick: list[0], list: ws.list };
  }
  // 2026-12-08 用户口径（原话要点）：战役「只为了练级、做任务，而不是为了打架而打架」，
  //   所以脚本里**没有**「一直打」的自动战役循环；打一拳之前先用本函数问一句「这一拳服务哪个任务」。
  //   任务来源 = /account/getquestsprogress（只读，POST 空体）：每条形如 {id, description, progress, target}。
  //   真机样本：id 3「攻击10次 (8)」(8/10)、id 16「使用空中武器」(1/1 待领)、id 2「消耗100能量」…
  async function warQuestPlan() {
    var list = [];
    try { list = await apiQuests(); } catch (e) { return { ok: false, code: 'E_WAR_QUEST_READ', err: (e && e.message) || String(e) }; }
    var warRe = /攻击|战斗|战役|武器|伤害/;
    var airRe = /空中武器|飞机|空军/;
    var rows = [], need = 0, claimable = [], pref = 'best';
    (list || []).forEach(function (q) {
      if (!q) return;
      var desc = String(q.description || '');
      var target = Number(q.target) || 0;
      var p = Number(q.progress) || 0;
      var done = target > 0 && p >= target;
      if (done && q.id != null && q.claimed !== true) claimable.push({ id: q.id, desc: desc, exp: q.exp, gold: q.gold });
      if (!warRe.test(desc)) return;
      rows.push({ id: q.id, desc: desc, progress: p, target: target, done: done, exp: q.exp, gold: q.gold });
      if (done) return;
      var rem = target > 0 ? Math.max(0, target - p) : 0;
      // 只有「贡献缺口的那条任务」才决定武器偏好：要求空中武器就上空中武器，否则按系数挑
      if (rem > need) { need = rem; pref = airRe.test(desc) ? 'air' : 'best'; }
    });
    return {
      ok: true, needPunches: need, weaponPref: pref, quests: rows, claimable: claimable,
      note: need > 0
        ? ('有任务需要出手：还差 ' + need + ' 次' + (pref === 'air' ? '（其中要求空中武器）' : ''))
        : '没有任务要求出手（脚本目标是练级/做任务，不为了打架而打架）'
    };
  }
  // 2026-12-08：把「任务」变成所有自动化的触发条件（用户口径：脚本只为练级/做任务）。
  //   分类按描述文字，顺序即优先级（先匹配到的算数）：战役 / 配送 / 训练 / 恢复能量 / 消耗能量。
  //   真机样本：id 3 攻击10次、id 16 使用空中武器、id 17 完成一次配送、id 18 完成3次配送、
  //             id 1 训练、id 2 消耗100能量、id 9 消耗500能量、id 14 恢复100能量。
  var QUEST_KINDS = [
    { key: 'war', re: /攻击|战斗|战役|武器|伤害/, label: '战役' },
    { key: 'courier', re: /配送|快递/, label: '快递' },
    { key: 'train', re: /训练/, label: '训练' },
    { key: 'recover', re: /恢复[^)]*能量|恢复能量/, label: '恢复能量' },
    { key: 'energy', re: /消耗[^)]*能量|消耗能量/, label: '消耗能量' }
  ];
  function questKindOf(desc) {
    var s = String(desc || '');
    for (var i = 0; i < QUEST_KINDS.length; i++) if (QUEST_KINDS[i].re.test(s)) return QUEST_KINDS[i].key;
    return null;
  }
  // 通用任务盘点：每种能力还差多少（need = 缺口最大值），以及可领奖励
  async function questGoal() {
    var list = [];
    try { list = await apiQuests(); } catch (e) { return { ok: false, code: 'E_QUEST_READ', err: (e && e.message) || String(e) }; }
    var kinds = {}, rows = [], claimable = [];
    QUEST_KINDS.forEach(function (k) { kinds[k.key] = { label: k.label, need: 0, quests: [] }; });
    (list || []).forEach(function (q) {
      if (!q) return;
      var desc = String(q.description || '');
      var target = Number(q.target) || 0;
      var p = Number(q.progress) || 0;
      var done = target > 0 && p >= target;
      if (done && q.id != null && q.claimed !== true) claimable.push({ id: q.id, desc: desc, exp: q.exp, gold: q.gold });
      var kind = questKindOf(desc);
      if (!kind) return;
      var row = { id: q.id, desc: desc, kind: kind, progress: p, target: target, done: done };
      rows.push(row);
      if (done) return;
      var rem = target > 0 ? Math.max(0, target - p) : 0;
      if (rem > kinds[kind].need) kinds[kind].need = rem;
      kinds[kind].quests.push(row);
    });
    return { ok: true, kinds: kinds, quests: rows, claimable: claimable };
  }
  // 这一项能力现在是否被任务需要（questDriven 关着时一律 false，保持「默认全关」）
  async function questWants(kind, opt) {
    if (!(cfg.p1 && cfg.p1.questDriven === true)) return { ok: true, want: false, why: 'questDriven 未开启' };
    var g = await questGoal();
    if (!g.ok) return { ok: false, code: g.code, want: false };
    var k = g.kinds[kind] || { need: 0, quests: [] };
    var want = k.need > 0;
    return {
      ok: true, want: want, need: k.need, kinds: g.kinds,
      why: want ? ('任务需要：' + (k.quests.map(function (q) { return q.desc; }).join(' / '))) : '任务不需要（这一项已做完）'
    };
  }
  async function warFight(roundId, side, weaponId) {
    if (!roundId) return { ok: false, code: 'E_WAR_NO_ROUND' };
    if (cfg.p1 && cfg.p1.liveWrites !== true) return { ok: false, code: 'E_WAR_DRYRUN' };
    var sd = warSideNorm(side);
    if (!sd) return { ok: false, code: 'E_WAR_SIDE_UNKNOWN', hint: 'side 只能是 ATTACK / DEFEND' };
    // 没指定武器且开关打开时，自动挑仓库里系数最高的一件（warUseWeapon 默认 false，用户勾了才动）
    var wpick = null, plan = null;
    try { plan = await warQuestPlan(); } catch (e) { plan = null; }
    if (weaponId == null && cfg.p1 && cfg.p1.warUseWeapon === true) {
      var wsel = await warPickWeapon({ pref: (plan && plan.ok) ? plan.weaponPref : undefined });
      if (!wsel.ok) return { ok: false, code: wsel.code, hint: wsel.err || ('仓库里没有可用的武器（pref=' + (wsel.pref || '') + '）'), weapons: wsel.list };
      weaponId = wsel.pick.itemId;
      wpick = wsel.pick;
    }
    try { await ensureActivity(); } catch (e) { }
    // 传进来的是 war id 就换成 currentRoundId（避免 400）
    var curId = String(roundId);
    try {
      var sm = await warSummary();
      var rows = (sm && sm.ok && Array.isArray(sm.data)) ? sm.data : [];
      for (var wi = 0; wi < rows.length; wi++) {
        if (String(rows[wi] && rows[wi].id) === curId || String(rows[wi] && rows[wi].currentRoundId) === curId) {
          if (rows[wi].currentRoundId) curId = String(rows[wi].currentRoundId);
          break;
        }
      }
    } catch (e) { }
    var form = { round_id: curId, side: sd };
    if (weaponId != null) form.weapon_id = String(weaponId);
    var r = await apiWrite('/war/fight', { method: 'POST', form: form });
    var d = (r && r.data) || {};
    var ok = !!(r && r.code === 200);
    return {
      ok: ok, code: ok ? 'E_WAR_FIGHT_OK' : 'E_WAR_FIGHT_FAIL',
      roundId: curId, side: sd,
      damage: d.damage == null ? null : d.damage, crit: d.is_critical === true,
      energy: d.energy == null ? null : d.energy,
      attackerScore: d.attackerScore == null ? null : d.attackerScore,
      defenderScore: d.defenderScore == null ? null : d.defenderScore,
      weaponId: d.weaponId == null ? (weaponId == null ? null : Number(weaponId)) : d.weaponId, weapon: wpick,
      goal: plan,
      ammo: d.ammo == null ? null : d.ammo, dropChance: (d.drop && d.drop.chance) == null ? null : d.drop.chance,
      resp: r
    };
  }
  async function warNew(regionId) {
    if (!regionId) return { ok: false, code: 'E_WAR_NO_REGION' };
    if (cfg.p1 && cfg.p1.liveWrites !== true) return { ok: false, code: 'E_WAR_DRYRUN' };
    try { await ensureActivity(); } catch (e) { }
    var r = await apiWrite('/war/new', { method: 'POST', form: { region_id: String(regionId) } });
    return { ok: !!(r && r.code === 200), code: (r && r.code === 200) ? 'E_WAR_NEW_OK' : 'E_WAR_NEW_FAIL', resp: r };
  }

  async function autoRestockGuard(why) {
    var plan = null;
    try { plan = await supplyBudgetCompute(); } catch (e) { return { ok: false, code: 'E_RESTOCK_PLAN_ERR', msg: (e && e.message) || '' }; }
    if (!plan || !plan.ok) return { ok: false, code: 'E_RESTOCK_NO_PLAN', msg: (plan && plan.code) || '' };
    var needs = plan.needs || [];
    // 2026-12-06 用户口径：捐面包吃的是 Q1（每次 5 个），就算「吃」已经够，也要按体力潜力单独算 Q1 缺口。
    // 所以这里不能因为 needs 为空就直接返回（原先就是这一行让「吃的够但捐的没了」永远不补货）。
    // ① 这一轮要补的面包（捐 Q1 优先，没有就按第一条的量估）—— 用它来比价
    var q1 = 0;
    for (var ni = 0; ni < needs.length; ni++) if (Number(needs[ni].itemId) === 2) q1 += Number(needs[ni].need) || 0;
    // 捐面包断货：按「吃面包 + 医疗包能回多少体力」算出真正要买多少 Q1（用户口径 2026-12-06）
    var ep = null;
    try { ep = await energyPotential(); } catch (e) { ep = null; }
    if (ep && ep.ok) {
      log('info', 'SUPPLY', '体力潜力：现在 ' + fmtNum(ep.energy) + '/' + fmtNum(ep.maxEnergy)
        + ' · 吃面包 ' + ep.eatUsed + ' 口（Q5×' + (ep.perQ[5] || 0) + ' Q4×' + (ep.perQ[4] || 0) + ' …）= +' + fmtNum(ep.eatEnergy)
        + ' · 医疗包 ' + ep.medic + ' 个 = +' + fmtNum(ep.medicEnergy)
        + ' ⇒ 能练 ' + ep.trains + ' 次，需 Q1×' + ep.q1Need + '（现有 ' + ep.q1Have + '，缺 ' + ep.q1Short + '）');
      log('info', 'SUPPLY', '食物次数：现在 ' + ep.foodSlots + ' 次，每 ' + Math.round(ep.regenPeriodSec / 60) + ' 分钟回 1 次'
        + '（等 6 小时 +' + ep.slotsIn6h + ' 次、12 小时 +' + ep.slotsIn12h + ' 次、24 小时 +' + ep.slotsIn24h + ' 次）');
      if (ep.q1Short > 0) q1 = ep.q1Short;
    }
    var donateShort = (ep && ep.ok && Number(ep.q1Short) > 0) ? Number(ep.q1Short) : 0;
    if (!needs.length && donateShort <= 0) return { ok: true, code: 'E_RESTOCK_NO_NEED', bought: [] };
    if (!needs.length && donateShort > 0) {
      log('info', 'SUPPLY', '吃的已经够，但捐面包还缺 ' + donateShort + ' 个 Q1：单独补一轮');
    }
    if (!q1) q1 = donateShort || Number(needs[0] && needs[0].need) || 300;
    // 没机票就只能本地买（用户口径：如果没机票则只能本地购买）
    var noTicket = !!(ep && ep.ok && !ep.ticketQ);
    if (noTicket) log('info', 'SUPPLY', '仓库里没有机票：这一轮只能在本国市场买 Q1');
    // ② 全网实时比价（fresh=true 清汇率与报价缓存，玩家市场随时变）
    var cmp = null;
    try { cmp = await xmCompare(2, 1, q1, true); } catch (e) { cmp = null; }
    // 2026-12-06 修：localGold 必须与 q1 同口径（本地单价 × q1），且必须算在 cmp 之后
    // （原先写在 cmp 声明之前，cmp 还是 undefined ⇒ 永远回落 plan.goldNeed，算出「省 -24.8 G」的假负）
    var localUnitG = (cmp && cmp.local && cmp.local.unitGold != null) ? Number(cmp.local.unitGold) : null;
    var localGold = (localUnitG != null && isFinite(localUnitG)) ? (localUnitG * Number(q1)) : Number(plan.goldNeed);
    if (cmp && cmp.ok && (cmp.bestDeep || cmp.best)) {
      var best = cmp.bestDeep || cmp.best;                 // 优先「库存够这一批」的国家
      var tp = null;
      try { tp = await travelPlanTo(best.id); } catch (e) { tp = null; }
      var localRef0 = (isFinite(localGold) && localGold > 0) ? localGold : 0;
      var goods = best.unitGold != null ? best.unitGold * q1 : null;
      var flyGold = (tp && tp.ok) ? Number(tp.ticket && tp.ticket.totalGold) : null;
      var total = (goods != null && flyGold != null) ? (goods + flyGold) : null;
      var saveG = (total != null && isFinite(localGold)) ? (localGold - total) : null;
    // 2026-12-06：钱包只够买一部分时，按钱缩量再比（否则 1470 个的价永远“买不起”，决策就失真）
    var goldHave = Number(plan.goldBal);
    var unitRef = (best && best.unitGold != null) ? Number(best.unitGold) : (localUnitG != null ? localUnitG : null);
    if (isFinite(goldHave) && goldHave > 0 && unitRef != null && unitRef > 0) {
      var maxByMoney = Math.floor((goldHave * 0.9) / unitRef);
      if (maxByMoney > 0 && maxByMoney < Number(q1)) {
        log('info', 'RESTOCK', '钱包只够买 ' + maxByMoney + ' 个（需求 ' + q1 + ' 个）：先按钱缩量，剩下的等下一轮');
        q1 = maxByMoney;
        goods = (best && best.unitGold != null) ? best.unitGold * q1 : null;
        localGold = (localUnitG != null && isFinite(localUnitG)) ? localUnitG * q1 : localGold;
        total = (goods != null) ? (goods + flyGold) : null;
        saveG = (total != null && isFinite(localGold)) ? (localGold - total) : null;
      }
    }
      log('info', 'RESTOCK', '盘口：本地全买 ' + fmtNum(localGold) + ' G'
        + ' · 飞 ' + (best.name || '?') + ' 买 ' + q1 + ' 个 ' + fmtNum(goods) + ' G'
        + (flyGold != null ? ' + 机票耗能 ' + fmtNum(flyGold) + ' G = ' + fmtNum(total) + ' G' : '')
        + (saveG != null ? ('（省 ' + fmtNum(saveG) + ' G' + (localRef0 > 0 ? ('，比本地便宜 ' + Math.round((saveG / localRef0) * 100) + '%') : '') + '）') : ''))
      var flyOn = (cfg.p1 && cfg.p1.bread && cfg.p1.bread.autoFly !== false);
      var needQ = Number(tp && tp.ticket && tp.ticket.q) || 0;
      // 值得飞的门槛：省下 > 0.2 G + 5%，且票档 ≥ Q3（用户口径：Q1/Q2 耗能太多不划算）
      // 2026-12-07 Human：本地报价经常虚高 —— 除了「省下 > 0.2 G + 5%」这条绝对门槛，
      //   再加一条相对门槛：省 ≥ 12% 且这批 ≥ 30 个（一次买一批，省的是乘数）就飞。
      var localRef2 = (isFinite(localGold) && localGold > 0) ? localGold : 0;
      var relSave = (saveG != null && localRef2 > 0) ? (saveG / localRef2) : 0;
      var worthAbs = saveG != null && saveG > (0.2 + 0.05 * localRef2);
      var worthRel = saveG != null && saveG > 0.05 && relSave >= 0.12 && Number(q1) >= 30;
      var worth = !noTicket && (worthAbs || worthRel) && tp && tp.ok && tp.region && needQ >= 3;
      if (flyOn && worth && !AUTO.flew) {
        AUTO.flew = true;
        log('info', 'RESTOCK', '值得飞：' + (best.name || '?') + '（票 Q' + needQ + '）→ ' + (tp.region.name || '?'));
        var tr = await travelTo(tp.region.id, needQ);
        if (tr.ok) {
          log('info', 'RESTOCK', '已到 ' + (tp.region.name || '?') + '：按当地价重扫市场再买');
          try { await p2Scan('到岸重扫'); } catch (e) { }
          try { state.supply = null; } catch (e) { }
        } else {
          log('warn', 'RESTOCK', '飞失败（' + ((tr && tr.code) || '?') + '）：改在本国买');
        }
      } else if (!worth && saveG != null) {
        log('info', 'RESTOCK', '不值得飞（要省 0.2 G + 5%，或省 ≥ 12% 且这批 ≥ 30 个；票档还需 ≥ Q3）：本国买');
      } else if (!flyOn) {
        log('info', 'RESTOCK', '自动飞开关关着：本国买');
      }
    } else {
      log('warn', 'RESTOCK', '全网比价没成（' + ((cmp && cmp.code) || '?') + '）：只在本国买');
    }
    // 2026-12-06：needs 按「每练一次花多少钱」排序，钱不够时先买性价比高的
    // 吃面包 Qq：一口 = 10q 体力 = q 次训练 ⇒ 每次成本 = 单价 / q；捐 Q1：5 个/次 ⇒ 5 × 单价
    try {
      var qs2 = [];
      for (var nj = 0; nj < (plan.needs || []).length; nj++) {
        var nd = plan.needs[nj];
        var px2 = Number(nd.price);
        var perTrain = null;
        if (isFinite(px2) && px2 > 0) {
          if (Number(nd.itemId) === 2) perTrain = px2 * 5;
          else { var qq = Number(nd.q); perTrain = (qq >= 1 && qq <= 5) ? (px2 / qq) : px2; }
        }
        qs2.push({ n: nd, perTrain: perTrain });
      }
      qs2.sort(function (a, b) { var av = a.perTrain == null ? 1e9 : a.perTrain, bv = b.perTrain == null ? 1e9 : b.perTrain; return av - bv; });
      plan.needs = qs2.map(function (x) { return x.n; });
      if (qs2.length) {
        var parts = [];
        for (var nk = 0; nk < qs2.length; nk++) parts.push(qs2[nk].n.label + "（每练 " + (qs2[nk].perTrain == null ? "?" : fmtNum(qs2[nk].perTrain)) + " 当地币）");
        log("info", "SUPPLY", "花钱优先级（每练一次成本，小的先买）：" + parts.join(" → "));
      }
    } catch (e) { }
    var r = await autoSupplyBuy(why || (AUTO.flew ? '到岸补货' : '自动补货'));
    // 捐面包单独补：needs 里通常只有「吃」的项，捐的 Q1 得自己买一轮（用户口径 2026-12-06）
    if (donateShort > 0 && !(plan.needs || []).some(function (x) { return Number(x.itemId) === 2; })) {
      try {
        var pk = await purchaseCheapest([2], donateShort, {});
        // 钱不够就按余额缩量（换汇能换多少取决于金币，别下超额的买单）
        try {
          var walD = await readWalletNow();
          var curD = Number((locInfo() || {}).currencyId) || 0;
          var balD = Number(walD && walD[String(curD)]) || 0;
          var unitD = pk && pk.ok && donateShort > 0 ? (Number(pk.costLocal) / donateShort) : 0;
          if (unitD > 0) {
            var allowD = Math.floor((balD * 0.98) / unitD);
            if (allowD > 0 && allowD < donateShort) {
              log('info', 'SUPPLY', '捐面包：当地余额只够买 ' + allowD + ' 个（要 ' + donateShort + ' 个），先买这些');
              pk = await purchaseCheapest([2], allowD, {});
            } else if (allowD <= 0) {
              log('info', 'SUPPLY', '捐面包：当地余额为 0，先换汇再买');
            }
          }
        } catch (e) { }
        if (pk && pk.ok && pk.picks && pk.picks.length) {
          var fu = await fundForLocalCost(pk.costLocal, '捐面包补 Q1');
          var gotQ1 = 0, failQ1 = [];
          for (var pi = 0; pi < pk.picks.length; pi++) {
            var bt = await p2xBuy({ type: 2, itemId: 2, quality: 1, rate: pk.picks[pi].value, amount: pk.picks[pi].amount, offerId: pk.picks[pi].offerId, preBalance: null });
            if (bt && bt.ok) gotQ1 += Number(pk.picks[pi].amount) || 0;
            else failQ1.push((bt && bt.code) || '?');
          }
          if (gotQ1) {
            log('ok', 'SUPPLY', '捐面包补货：买入 Q1×' + gotQ1 + '（花 ' + fmtNum(pk.costLocal) + ' 当地币）');
            try { state.supply = null; } catch (e) { }
            if (r && r.bought) r.bought.push({ label: '捐面包 Q1×' + gotQ1, done: gotQ1, spend: pk.costLocal });
          } else {
            log('warn', 'SUPPLY', '捐面包补货没成：' + (failQ1.join(',') || 'E_Q1_BUY_FAILED'));
          }
        } else {
          log('warn', 'SUPPLY', '捐面包补货没成：' + ((pk && pk.code) || 'E_Q1_NO_STOCK'));
        }
      } catch (e) {
        log('warn', 'SUPPLY', '捐面包补货异常：' + ((e && e.message) || ''));
      }
    }
    return r || { ok: false, code: 'E_RESTOCK_NO_RESULT' };
  }

  async function autoSupplyBuy(why) {
    var plan = await supplyBudgetCompute();
    if (!plan || !plan.ok) return { ok: false, code: 'E_SUPPLY_NO_PLAN' };
    var needs = plan.needs || [];
    if (!needs.length) {
      log('info', 'SUPPLY', '按预算买一轮：库存已够把体力补到上限并配捐，不用买（' + (why || '') + '）');
      return { ok: true, code: 'E_SUPPLY_NO_NEED', bought: [] };
    }
    // 预算按币种：每件商品用它自己的报价币种对余额（PLN 挂单就用 PLN 余额），不再拿黄金硬比
    // 2026-12-06 Human：采购预算（金币）语义 —— 留空＝有多少用多少；填 0＝一分金币都不用；填数字＝这一轮上限
    var capRaw = breadCfg().goldSpendCap;
    var capNum = (capRaw == null || String(capRaw).trim() === '') ? Infinity : Number(capRaw);
    if (!isFinite(capNum) || capNum < 0) capNum = Infinity;
    if (capNum === 0) log('info', 'SUPPLY', '采购预算填 0：这一轮不用金币，只用账上已有的当地币');
    var wasLive = !!(cfg.p2x && cfg.p2x.live);
    if (cfg.p2x) cfg.p2x.live = true; // 本函数只在「人按了买了」或自动补给路径被调用
    // 2026-12-07：这一段必须 try/finally 兜住 —— 循环里有同步抛点（state.p2Offers 结构异常 / log 抛 / 取值抛），
    //            原来只在正常路径恢复，异常会把 p2x.live 留在 true 直到页面重载。
    //            同战役买武器那段的写法（L4669–L4679 `try { … } finally { cfg.p2x.live = wasLive; }`）。
    try {
    var bought = [], spent = 0, spentByCur = {};
    for (var i = 0; i < needs.length; i++) {
      var it = needs[i];
      var px = Number(it.price);
      if (!isFinite(px) || px <= 0) { bought.push({ label: it.label, skip: '无报价' }); continue; }
      var curKey = String(it.curId != null ? it.curId : (it.cur || 17)); // 对齐钱包键（17=PLN），别拿名字去查
      var bal = Number(plan.balByCur && plan.balByCur[curKey] != null ? plan.balByCur[curKey] : 0) - (spentByCur[curKey] || 0);
      var afford = Math.floor(bal / px + 1e-9);
      // 2026-12-06 Human：余额不够不是「跳过」，是「该换汇」——自动补货第二轮 0/4 项成功就是死在这一步
      if (afford <= 0 && curKey !== '1') {
        var stuff = bought.filter(function (b) { return b.done; }).length;
        var needLocal = px * Number(it.need);
        var goldLeft = Number(plan.goldBal != null ? plan.goldBal : 0) - (spentByCur['1'] || 0);
        if (capNum !== Infinity) goldLeft = Math.min(goldLeft, capNum - (spentByCur['1'] || 0));
        if (goldLeft > 0 && needLocal > 0) {
          var fxo = null;
          try { fxo = await fxEnsureLocal(curKey, needLocal); } catch (e) { fxo = null; }
          if (fxo && fxo.ok) {
            var gotLocal = Number(fxo.local) || Number(fxo.amount) || 0;
            if (gotLocal > 0) {
              log('info', 'FX', '余额不够：用 ' + fmtNum(fxo.goldCost) + ' G 换了 ' + fmtNum(gotLocal) + ' 当地币（币种' + curKey + '），继续买');
              plan.balByCur = plan.balByCur || {};
              plan.balByCur[curKey] = (Number(plan.balByCur[curKey]) || 0) + gotLocal;
              plan.balByCur['1'] = (Number(plan.balByCur['1']) || 0) - (Number(fxo.goldCost) || 0);
              bal = Number(plan.balByCur[curKey]) - (spentByCur[curKey] || 0);
            }
          } else {
            log('warn', 'FX', '换汇没成（' + ((fxo && fxo.code) || 'unknown') + '）：' + it.label + ' 先跳过');
          }
        }
        afford = Math.floor(bal / px + 1e-9);
      }
      if (afford <= 0) { bought.push({ label: it.label, skip: '余额不够（单价 ' + fmtNum(px) + '，余 ' + fmtNum(bal) + '）' }); continue; }
      var nn = Math.min(Number(it.need), afford);
      // /market/buy 必须带 offerid（真机 400 BAD_BODY「buy 缺少 offerid」）⇒ 同 item/quality、单价 ≤ 预算的那张单里取最便宜的
      var offs = state.p2Offers || [], pick = null;
      for (var oi = 0; oi < offs.length; oi++) {
        var oo = offs[oi];
        if (!oo) continue;
        if (String(oo.item_id) !== String(it.itemId)) continue;
        if (it.q != null && String(oo.quality) !== String(it.q)) continue;
        var ov = Number(oo.value), os = Number(oo.supply) || 0;
        if (!isFinite(ov) || ov > px + 1e-9 || os < nn) continue;
        if (!pick || ov < Number(pick.value)) pick = oo;
      }
      if (!pick) { bought.push({ label: it.label, skip: '没有单价 ≤ ' + fmtNum(px) + ' 且够 ' + nn + ' 件的挂单' }); continue; }
      var rate = Number(pick.value);
      var r = await p2xBuy({ type: it.itemId, quality: it.q, rate: rate, amount: nn, offerId: String(pick.id), preBalance: bal });
      if (r && r.ok) { spent += rate * nn; spentByCur[curKey] = (spentByCur[curKey] || 0) + rate * nn; bought.push({ label: it.label, done: nn, px: rate, offerId: String(pick.id), spend: Math.round(rate * nn * 1000) / 1000 }); }
      else {
        bought.push({ label: it.label, fail: (r && (r.code || r.reason)) || 'unknown' });
        if (r && r.code === 'PAUSED_406') break;
      }
    }
    } finally { if (cfg.p2x) cfg.p2x.live = wasLive; }
    var okN = bought.filter(function (b) { return b.done; }).length;
    var spentTxt = Object.keys(spentByCur).map(function (k) {
      return (k === '17' ? 'PLN' : (k === '1' ? 'Gold' : '币种' + k)) + ' ' + fmtNum(spentByCur[k]);
    }).join(' + ') || '0';
    log(okN ? 'ok' : 'warn', 'SUPPLY', '按预算买一轮：' + okN + '/' + needs.length + ' 项成功，花费 ' + spentTxt + '（' + (why || '手动') + '）');
    return { ok: true, bought: bought, spent: spent, spentByCur: spentByCur, balBefore: plan.balByCur };
  }

  function supplyBudgetHtml() {
    var p = state.supply;
    var openS = !!(cfg.ui && cfg.ui.openSupply);
    if (!p) return '<div class="ecl-row" data-act="foldSupply" style="cursor:pointer"><span class="v">'
      + (openS ? '▾ ' : '▸ ') + '经计算得出内容如下：<span class="ecl-sub">（第一次读仓库后自动算）</span></span></div>' + xmHtml();
    var detailN = Math.max(0, p.rows.length - 1);
    var html = ['<div class="ecl-row" data-act="foldSupply" style="cursor:pointer"><span class="v">'
      + (openS ? '▾ ' : '▸ ') + '经计算得出内容如下：'
      + (openS ? '' : '<span class="ecl-sub">（' + detailN + ' 行明细，点开看）</span>') + '</span></div>'];
    if (openS) {
      for (var i = 0; i < p.rows.length; i++) {
        if (/^预算/.test(p.rows[i])) continue;
        html.push('<div class="ecl-row"><span class="v ecl-sub">' + esc(deReal(p.rows[i])) + '</span></div>');
      }
      if (p.unknown && p.unknown.length) html.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('未取到：' + p.unknown.join(' / ')) + '</span></div>');
    }
    html.push(xmHtml());
    // 2026-12-06 用户口径：价格判断不显示在面板上，只在内部运算/核对（d.price.advice() 可取，state.priceAudit 留档）
    // try { html.push(priceAdviceHtml()); } catch (e) { }

    html.push(dailyHtml());          // 每日 8 条：进度 + 默认打钩的开关
    // 2026-12-06 Human：默认自动补货已经开着，手动「补货」按钮藏起来（逻辑仍保留，debug 里还能调 supply.buy）
    html.push(questHtml());
    // 2026-12-06 Human：赚金币内容只在「赚金币模式」二级页（ecl-goldsec）显示，练级模式里不再出现
    return html.join('');
  }

  function xmTripHtml(r) {
    if (r && r.trip && r.trip.code === 'E_TICKET_ONLY_LOWQ' && r.trip.lowQ) {
      var lq2 = r.trip.lowQ;
      return '<div class="ecl-row"><span class="v muted warn">' + esc(
        // 2026-12-06 Human：这段必须写明「本国」——别的国家肯定有 Q5/Q4/Q3，写成「全无货」会误导。
        '机票（本国）：' + parseTicketQs().map(function (x) { return 'Q' + x; }).join('/') + ' 全无货，本国市场只剩 Q' + lq2.q + ' 共 ' + lq2.stock + ' 张（别国可能还有高质票）。用它飞一趟 ≈ '
        + fmtNum(lq2.totalGold) + ' G（耗 ' + Math.round((lq2.pct || 0) * 100) + '% 能量 = ' + fmtNum(lq2.energy)
        + ' ≈ ' + Math.round(lq2.energy / 10) + ' 次训练）—— 不建议，除非要去买的东西省下的 G 明显高于这一趟'
      ) + '</span></div>';
    }
    return xmTripHtmlOld(r);
  }
  function xmTripHtmlOld(r) {
    var trip = (r && r.trip) ? r.trip : null;
    if (!trip || trip.totalGold == null) return '<div class="ecl-row"><span class="v ecl-sub">走一趟的价钱还没算出来（缺 Q5 报价或汇率）</span></div>';
    var delta = null;
    if (r.best && r.local && r.savePct != null && r.savePct > 0) delta = r.goldLocal - r.goldAtBest;
    if (delta == null || !isFinite(delta) || delta <= 0) {
      return '<div class="ecl-row"><span class="v ecl-sub">' + esc('飞不飞：本地已是最便宜，不用飞（飞一趟 ' + fmtNum(trip.totalGold) + ' G）') + '</span></div>';
    }
    var unitGap = (r.local.unitGold - r.best.unitGold);
    var be = unitGap > 0 ? (trip.totalGold / unitGap) : null;
    var worth = be != null ? (r.need >= be) : null;
    var pctP = (trip.pct != null ? trip.pct : trip.energyPct) || 0;
    var trains = trip.energy > 0 ? (trip.energy / 10) : 0;
    var txt = '飞不飞：机票 Q' + (trip.q != null ? trip.q : trip.ticketQ) + '（耗 ' + Math.round(pctP * 100) + '% 能量 = ' + fmtNum(trip.energy) + ' ≈ ' + Math.round(trains) + ' 次训练）'
      + '，机票+能量 ≈ ' + fmtNum(trip.totalGold) + ' G（能量按 Q' + (trip.energyQ || 5) + ' 面包折' + '）'
      + '；省 ' + fmtNum(delta) + ' G @' + r.need + ' 个 → 保本 ' + (be == null ? '?' : fmtNum(be, 0)) + ' 个，'
      + (worth == true ? '这批值得飞' : (worth === false ? '这批不值，别飞' : '数量不足没法判'));
    return '<div class="ecl-row"><span class="v" style="color:' + (worth === true ? '#7ddc7d' : '#d88') + '">' + esc(txt) + '</span></div>';
  }
  // ── 在线更新（发布后随时更新）──────────────────────────────────────────
  //   只在启动后查一次（6 小时内不重复）。清单格式：
  //   { "version":"0.3.1", "url":"...user.js", "notes":"改了什么" }
  //   发现新版只在面板提示 + 日志，不自动覆盖（脚本不自己改自己）。
  // 2026-12-06 Human：仓库确定为 SmallJimi/eclesiar-auto1（main 分支）
  var UPDATE_URL = 'https://raw.githubusercontent.com/SmallJimi/eclesiar-auto1/main/eclesiar-auto.user.js';
  // 版本号只在文件顶部声明一次（2026-12-06：这里原来还有一份，改版本得改两处，容易漏）
    // 2026-12-06：页面里的 fetch 被本站/插件包装过，读 body 时可能已被别人 consume（await r.text() 回空串），
  // 表现为「检查更新永远说已是最新」。改用 XHR 直接拿 responseText，绕开 Response body 的归属问题。
  // 2026-12-07：GitHub Contents API 走的是 api.github.com（不经过 raw 的 CDN），回来是 JSON 里带 base64
  function b64ToText(b64) {
    try {
      var bin = atob(String(b64).replace(/[\r\n]/g, ''));
      var u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(u8);
    } catch (e) { return ''; }
  }
  function b64IfApi(u, txt) {
    if (!/api\.github\.com/.test(String(u || ''))) return String(txt || '');
    try {
      var o = JSON.parse(txt);
      if (o && o.content) return b64ToText(o.content);
    } catch (e) { }
    return String(txt || '');
  }
  function httpGetText(url) {
    return new Promise(function (res, rej) {
      try {
        var X = W.XMLHttpRequest || XMLHttpRequest;
        var x = new X();
        // 2026-12-07 用户实测：点「检查更新」仍说「已是最新」，而 raw 上已经是新版。
        // 原因：raw.githubusercontent.com 的 CDN 会缓存旧内容，XHR 拿到的是旧版。
        // 修法：对 raw 的地址加时间戳（+ no-cache 头）绕开缓存。
        var u2 = String(url || '');
        if (/raw\.githubusercontent\.com/.test(u2)) u2 += (u2.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();
        x.open('GET', u2, true);
        // 2026-12-07 教训：不能加 Cache-Control/Pragma 请求头 —— 会触发 CORS 预检，raw 拒绝，三个源全失败
        x.timeout = 20000;
        x.onload = function () {
          if (x.status >= 200 && x.status < 300) res(b64IfApi(String(u2), String(x.responseText || '')));
          else rej(new Error('HTTP ' + x.status));
        };
        x.onerror = function () { rej(new Error('网络错误')); };
        x.ontimeout = function () { rej(new Error('超时')); };
        x.send();
      } catch (e) { rej(e); }
    });
  }

  // 版本比较（只比点分数字）：>0 表示 a 更新
  function cmpVer(a, b) {
    var pa = String(a == null ? '' : a).split('.').map(function (x) { return Number(String(x).replace(/[^0-9]/g, '')) || 0; });
    var pb = String(b == null ? '' : b).split('.').map(function (x) { return Number(String(x).replace(/[^0-9]/g, '')) || 0; });
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = pa[i] || 0, y = pb[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }
  // 同源镜像：raw 的 CDN 有几分钟滞后，github.com/raw 与 jsDelivr 走不同缓存
  function updateMirrors(base) {
    var out = [base];
    var m = /raw\.githubusercontent\.com\/([^\/]+)\/([^\/]+)\/([^\/]+)\/(.+)$/.exec(base);
    if (m) {
      out.push('https://github.com/' + m[1] + '/' + m[2] + '/raw/' + m[3] + '/' + m[4]);
      out.push('https://cdn.jsdelivr.net/gh/' + m[1] + '/' + m[2] + '@' + m[3] + '/' + m[4]);
      // 2026-12-07：raw/jsDelivr 都可能被 CDN 钉在旧版本（用户另一台电脑上就停在 0.5.53），
      // GitHub Contents API 不经过那层缓存，作为最后的兜底源。
      out.push('https://api.github.com/repos/' + m[1] + '/' + m[2] + '/contents/' + m[4] + '?ref=' + m[3]);
    }
    return out;
  }
  async function checkUpdateNow(force) {
    var now = Date.now();
    if (!force && state.updateAt && (now - state.updateAt) < 21600000) return state.update || null;
    state.updateAt = now;
    state.updBusy = 'check'; state.updDone = '';
    try { renderBreadSafe(); } catch (e0) { }
    var u = String((cfg && cfg.updateUrl) || UPDATE_URL);
    try {
      var urls = updateMirrors(u);
      var origU = u;
      var txtRaw = '', picked = u, curBest = '';
      for (var ui = 0; ui < urls.length; ui++) {
        try {
          var t1 = await httpGetText(urls[ui]);
          var v1 = (String(t1 || '').replace(/^\uFEFF/, '').trim().match(/^\/\/\s*@version\s+([0-9A-Za-z_.-]+)/m) || [])[1] || '';
          if (!v1) { if (!txtRaw) { txtRaw = t1; picked = urls[ui]; } continue; }
          if (!curBest || cmpVer(v1, curBest) > 0) { curBest = v1; txtRaw = t1; picked = urls[ui]; }
          // 不能一见「比本地新」就收工：raw 的滞后恰好会给出一个「新但不够新」的版本（实测 0.4.2 已推、raw 仍回 0.4.1），
          // 所以三个源都问一遍，最后取版本最高的那个。
        } catch (e0) { }
      }
      u = picked;
      // 2026-12-06 教训：清单用记事本另存会带 UTF-8 BOM，JSON.parse 会直接炸，先剥掉
      var txt = (txtRaw || '').replace(/^\uFEFF/, '').trim();
      if (!txt) throw new Error('清单内容为空');
      var j = null;
      try { j = JSON.parse(txt); } catch (e) { j = null; }
      // 2026-12-06：没维护清单也能更新 —— raw 里的就是 .user.js 本体，版本号直接读头部 @version
      if (!j || (!j.version && !j.ver)) {
        var mv = txt.match(/^\/\/\s*@version\s+([0-9A-Za-z_.-]+)/m);
        var mu = txt.match(/^\/\/\s*@downloadURL\s+(https?:\/\/[^\s]+)/m);
        if (mv) j = { version: mv[1], url: (mu && !/YOUR-ORG|YOUR-USER/.test(mu[1])) ? mu[1] : u, notes: '（从脚本头部读到的版本）' };
      }
      var latest = String((j && (j.version || j.ver)) || '');
      // 2026-12-06：下载地址一律用「刚才真的取到内容的那一条」，避免脚本头里的占位 URL 把人拉到 404
      if (j && latest && (!j.url || /YOUR-ORG|YOUR-USER/.test(j.url))) j.url = u;
      // 2026-12-06：正文是从镜像那取到的（raw 还在给旧版）时，下载也必须走同一个镜像，否则「查到新版、下到旧版」
      if (j && latest && picked && picked !== origU) j.url = picked;
      state.update = { ok: true, latest: latest, url: (j && j.url) || '', notes: (j && j.notes) || '', at: now, manual: !!force };
      var dvLog = latest ? cmpVer(latest, VERSION) : 0;
      // 2026-12-07 Human：检查/更新过程不要刷日志，状态一律显示在版本号下面那一行
      state.updResult = (dvLog > 0 ? 'found' : (dvLog === 0 ? 'same' : 'behind'));
    } catch (e) {
      state.update = { ok: false, err: (e && e.message) || String(e), at: now, manual: !!force };
      state.updDone = '检查失败（网络/代理拦了 raw），可再点一次';
    }
    state.updBusy = null;
    renderBreadSafe();
    return state.update;
  }
  // 2026-12-06 Human：点了「更新」就把新版源码下下来，存进 localStorage，刷新后由启动钩子顶替
  async function applyUpdate() {
    try {
      state.updBusy = 'apply'; state.updDone = '';
      try { renderBreadSafe(); } catch (e0b) { }
      var info = await checkUpdateNow(true);
      var latest = String((info && info.latest) || '');
      state.updBusy = 'apply';
      if (!info || info.ok !== true) return { ok: false, code: 'E_UPDATE_CHECK_FAILED', err: (info && info.err) || '' };
      if (!latest || latest === VERSION) {
        state.updBusy = null; state.updDone = '已经是最新版 v' + VERSION + '，不用更新';
        try { renderBreadSafe(); } catch (e1) { }
        return { ok: false, code: 'E_UPDATE_SAME' };
      }
      // 2026-12-07：远端最高版本比本地还旧时绝不降级。
      // 背景：raw/jsDelivr/CDN 滞后时四源取到的最高值可能是旧版，点一次更新就把 0.6.20 顶替成 0.6.13
      //      （真机已发生，见 HANDOFF P0-3：ecl:v1:patch 里躺着 v=0.6.13 的整份源码）。
      if (cmpVer(latest, VERSION) < 0) {
        state.updBusy = null;
        state.updDone = '远端最高 v' + latest + ' 比本地 v' + VERSION + ' 还旧（镜像滞后），已拒绝降级';
        try { renderBreadSafe(); } catch (e1c) { }
        return { ok: false, code: 'E_UPDATE_OLDER_REMOTE', latest: latest };
      }
      if (!info.url) {
        state.updBusy = null; state.updDone = '清单里没有下载地址，没法更新';
        try { renderBreadSafe(); } catch (e1b) { }
        return { ok: false, code: 'E_UPDATE_NO_URL' };
      }
      // 2026-12-06：源码若带 BOM，==UserScript== 头就在第 1 行前面，头校验会失败
      // 2026-12-07：这里原来先用 rawFetch 抓一次、再用 httpGetText 抓同一个 URL（r 从未被使用），
      //            同一份源码下两遍；已删前者，只走 httpGetText 这一条。
      var txt = ((await httpGetText(String(info.url)))) .replace(/^\uFEFF/, '');
      if (!txt || txt.length < 20000) throw new Error('下载到的内容太小（' + txt.length + ' 字节），不像完整脚本');
      if (!/==UserScript==/.test(txt)) throw new Error('下载到的不是用户脚本（没有 UserScript 头）');
      localStorage.setItem(PATCH_KEY, JSON.stringify({ v: latest, src: txt, at: Date.now() }));
      state.updBusy = null;
      state.updDone = '已下载新版本 v' + latest + '，刷新页面就生效';
      try { renderBreadSafe(); } catch (e2) { }
      return { ok: true, version: latest, bytes: txt.length };
    } catch (e) {
      state.updBusy = null;
      state.updDone = '更新失败：' + ((e && e.message) || e);
      try { renderBreadSafe(); } catch (e3) { }
      return { ok: false, code: 'E_UPDATE_FAILED', err: (e && e.message) || String(e) };
    }
  }
  function updateHtml() {
    var u = state.update;
    // 2026-12-06 Human：要「检查更新」和「更新」两枚按钮 —— 更新 = 把新版源码下下来存本地，刷新即生效
    // 2026-12-06 Human 二次：「还没点检查更新它就显示了两个版本号」「箭头看着版本越来越小」
    //   ⇒ 平时只显示本地版本；只有手动点过检查（u.manual）才把远端版本摆出来，
    //     并按「远端比本地新 / 一样 / 反而旧（CDN 滞后）」三种情况分开写。
    var shown = VERSION;
    var vsub = '';
    // 2026-12-07 Human：动作状态就写在这里（检测更新中 / 检测到新版本正在更新 / 已是最新 …），不再往日志里灌
    if (state.updBusy === 'check') vsub = '检测更新中…';
    else if (state.updBusy === 'apply') vsub = '检测到新版本，正在更新中…';
    else if (state.updDone) vsub = String(state.updDone);
    if (!vsub && u && u.manual) {
      if (u.ok === false) vsub = '检查失败（网络/代理拦了 raw），可再点一次';
      else if (u.ok && u.latest) {
        var dv = cmpVer(u.latest, VERSION);
        if (dv > 0) vsub = '有新版本 ' + u.latest + '（点「更新」就下下来）';
        else if (dv === 0) vsub = '已是最新';
        else vsub = '远端还停在 ' + u.latest + '（raw 的 CDN 没跟上，本地这版更新）';
      }
    }
    return '<div class="ecl-row"><span class="k">版本</span><span class="v ecl-vernum">' + esc('v' + shown) + '</span>'
      + '<button data-act="updateCheck" class="ecl-btn sm">检查更新</button>'
      + '<button data-act="updateApply" class="ecl-btn sm">更新</button></div>'
      + (vsub ? ('<div class="ecl-row"><span class="v ecl-sub">' + esc(vsub) + '</span></div>') : '');
    var txt = 'v' + VERSION;
    if (u && u.ok && u.latest && u.latest !== VERSION) txt += ' · 有新版 ' + u.latest;
    else if (u && u.ok) txt += ' · 已是最新';
    else if (u && !u.ok) txt += ' · 检查失败';
    else txt += ' · 未检查';
    // Human 2026-12-06「版本号那行删掉」：面板不再显示版本；更新检查仍在 radioMap 里显示「脚本版本」
    return '';
  }
  function renderBreadSafe() { try { renderBread(); } catch (e) {} }
  function renderBread() {
    if (!el.root) return;
    var box = el.root.querySelector('.ecl-bread');
    if (!box) return;
    var bc = breadCfg();
    if (!state.supply && !state._supplyBusy && state.snapshot && state.snapshot.at) {
      state._supplyBusy = true;
      supplyBudgetCompute().then(function () { state._supplyBusy = false; renderBreadSafe(); })
        .catch(function () { state._supplyBusy = false; });
    }
    if (!state._xmFreshBusy && (!state.xm || Date.now() - (state.xm.verifiedAt || 0) > 300000)) {
      state._xmFreshBusy = true;
      xmCompareFresh(2, 1, 300).then(function (r) { state.xm = r; state._xmFreshBusy = false; renderBreadSafe(); })
        .catch(function () { state._xmFreshBusy = false; });
    }
    if (!state.update && !state._updBusy) {
      state._updBusy = true;
      checkUpdateNow(false).then(function () { state._updBusy = false; }).catch(function () { state._updBusy = false; });
    }
    var uiOpen = !!(cfg.ui && cfg.ui.settingsOpen);
    // 版本行已挪到最上面（.ecl-ver）：这里不再重复渲染，改由 el.ver 输出
    var verBox = el.root.querySelector('.ecl-ver');
    if (verBox) verBox.innerHTML = updateHtml();
    var html = [];
    // 2026-12-06 Human：设置内容改成第二层页面（按钮在底部动作条），这里只留一个「← 返回」
    if (uiOpen) {
      html.push('<div class="ecl-row ecl-setrow"><button data-act="settingsToggle" class="ecl-btn">← 返回</button>'
        + '<span class="ecl-sub" style="margin-left:6px">设置（改完立刻生效，会存到本地）</span></div>');
    }
    for (var i = 0; i < BREAD_PANEL_ROWS.length; i++) {
      var r = BREAD_PANEL_ROWS[i];
      var rowCls = (r.s === 1) ? 'ecl-row ecl-setrow' : 'ecl-row ecl-mainrow';
      var v = bc[r.k];
      var ctrl;
      if (r.t === 'qdir') {
        // 2026-12-05 Human：改成手填两个数字，箭头表示优先级（5→3 / 3→5 都行），边上给说明
        // 2026-12-06 Human：箭头不要放在可输入框里（怕用户按键把箭头删了）→ 两个格子 + 固定箭头文字
        var qlo = Number(bc.breadQMin) || 5, qhi = Number(bc.breadQMax) || 3;
        ctrl = '<input type="text" data-bread="breadQMin" value="' + esc(String(qlo)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="先吃哪档">'
          + '<span style="margin:0 4px;color:#9aa4b2">→</span>'
          + '<input type="text" data-bread="breadQMax" value="' + esc(String(qhi)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="最后吃哪档">';
      } else if (r.t === 'tqdir') {
        var tlo = Number(cfg.p1.ticketQMin) || 5, thi = Number(cfg.p1.ticketQMax) || 3;
        ctrl = '<input type="text" data-bread="ticketQMin" value="' + esc(String(tlo)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="机票优先哪档">'
          + '<span style="margin:0 4px;color:#9aa4b2">→</span>'
          + '<input type="text" data-bread="ticketQMax" value="' + esc(String(thi)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="机票最后哪档">';
      } else if (r.t === 'qdirbuy') {
        var bqs = String((bc.buyQList != null && bc.buyQList !== '') ? bc.buyQList : String(bc.buyQ == null ? 5 : bc.buyQ)).split(/[,\s]+/).filter(function (x) { return /[1-5]/.test(x); });
        var blo = Number(bqs[0]) || 5, bhi = Number(bqs[bqs.length - 1]) || 4;
        ctrl = '<input type="text" data-bread="buyQMin" value="' + esc(String(blo)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="先买哪档">'
          + '<span style="margin:0 4px;color:#9aa4b2">→</span>'
          + '<input type="text" data-bread="buyQMax" value="' + esc(String(bhi)) + '" style="width:2.6em" maxlength="1" inputmode="numeric" aria-label="最低买到哪档">';
      } else if (r.t === 'qtext') {
        ctrl = '<input type="text" data-bread="' + r.k + '" value="' + esc(String((bc.buyQList != null && bc.buyQList !== '') ? bc.buyQList : (bc.buyQ == null ? '' : bc.buyQ))) + '" style="width:6.5em" placeholder="5,4">';
      } else if (r.t === 'bool' && r.k === 'useMedic') {
        // 2026-12-07：开关存在 cfg.p1.useMedic（不在 bread 子对象里），通用 bool 分支读 bc[r.k] 会恒 undefined ⇒ 勾选态永远显示「勾上」
        ctrl = '<input type="checkbox" data-bread="useMedic"' + (medicUseOn() ? ' checked' : '') + '>';
      } else if (r.t === 'bool' && r.k === 'useAdren') {
        ctrl = '<input type="checkbox" data-bread="useAdren"' + (adrenUseOn() ? ' checked' : '') + '>';
      } else if (r.t === 'bool' && r.k === 'questActions') {
        // 2026-12-07 Human：这个开关存在 cfg.ui.questActions，通用 bool 分支读 bc[r.k] ⇒ 永远渲染成没勾，点了也「勾不上去」
        var qaOnNow = !!(cfg.ui && cfg.ui.questActions === true);
        ctrl = '<input type="checkbox" data-bread="questActions"' + (qaOnNow ? ' checked' : '') + '>';
      } else if (r.t === 'bool' && r.k === 'autoResume') {
        // 2026-12-08：这个开关存在 cfg.p1.autoResume（autoResumeMaybe L6970 读的也是它），
        // 通用 bool 分支读 bc.autoResume ⇒ 永远按 DEFAULTS 的 true 渲染，点「关」看起来又被打开
        ctrl = '<input type="checkbox" data-bread="autoResume"' + ((cfg.p1 && cfg.p1.autoResume !== false) ? ' checked' : '') + '>';
      } else if (r.t === 'bool' && r.k === 'autoWork') {
        // 2026-12-08 Human 第 3 条：存在 cfg.p1.autoWork（不在 bread 段），必须单独渲染，否则永远显示未勾
        ctrl = '<input type="checkbox" data-bread="autoWork"' + ((cfg.p1 && cfg.p1.autoWork === true) ? ' checked' : '') + '>';
      } else if (r.k === 'homeCountryText') {
        // 2026-12-08：手填国家存在 cfg.p1.homeCountryText，通用 text 分支读 bc.homeCountryText ⇒ 填完回显成空
        ctrl = '<input type="text" data-bread="homeCountryText" value="' + esc(String((cfg.p1 && cfg.p1.homeCountryText) || '')) + '" style="width:7em" placeholder="中国 / China / 43">';
      } else if (r.t === 'bool' && r.k === 'breadDonate') {
        ctrl = '<input type="checkbox" data-bread="' + r.k + '"' + ((cfg.p1 && cfg.p1.donationItemId) ? ' checked' : '') + '>';
      } else if (r.t === 'bool') {
        ctrl = '<input type="checkbox" data-bread="' + r.k + '"' + (v === true ? ' checked' : '') + '>';
      } else if (r.t === 'dynenum') {
        ctrl = '<select data-bread="' + r.k + '">' + countryOptHtml() + '</select>';
        if (!hasCountry()) {
          ctrl += '<button data-act="setCountry" class="ecl-btn sm" style="margin-left:6px">入住</button>';
        } else {
          var lc = locInfo();
          ctrl += '<span class="ecl-sub" style="margin-left:6px">当前 ' + esc((lc && lc.countryName) || '-') + ' / ' + esc((lc && lc.currencyName) || '') + '</span>';
        }
      } else if (r.t === 'tut') {
        var ti = tutInfo();
        if (ti.on) {
          ctrl = '<span class="ecl-sub">第 ' + (ti.step == null ? '?' : ti.step) + '/' + ti.total + ' 步</span>'
            + '<button data-act="tutAuto" class="ecl-btn sm" style="margin-left:6px" title="脚本自己把教程走完（会真实打点、投属性点、接一次快递单）">自动做完</button>'
            + '<button data-act="tutNext" class="ecl-btn sm" style="margin-left:4px">推进</button>'
            + (ti.canSkip ? '<button data-act="tutSkip" class="ecl-btn sm" style="margin-left:4px">跳过</button>' : '');
        } else {
          ctrl = '<span class="ecl-sub">没在教程里（已完成或已跳过）</span>';
        }
      } else if (r.t === 'enum') {
        ctrl = '<select data-bread="' + r.k + '">' + r.opts.map(function (o) {
          return '<option value="' + o + '"' + (String(v) === o ? ' selected' : '') + '>' + esc((r.labs && r.labs[o]) || o) + '</option>';
        }).join('') + '</select>';
      } else {
        ctrl = '<input type="text" data-bread="' + r.k + '" value="' + esc(String(v == null ? '' : v)) + '" style="width:7em">';
      }
      var goldTxt = '';
      if (r.gold) { var gw = goldNow(); goldTxt = '<span class="ecl-gold" title="钱包 wallet[1] 现量（黄金，现读 getuser，不写常量）">（现有 ' + (gw == null ? '—' : gw) + '）</span>'; }
      var hintTxt = r.hint ? '<span class="ecl-hintline">' + esc(deReal(r.hint)) + '</span>' : '';
      html.push('<div class="' + rowCls + '"><span class="k">' + esc(r.label) + '</span><span class="v">' + ctrl + goldTxt + hintTxt + '</span></div>');
    }
    html.push('<div class="ecl-mainrow">' + supplyBudgetHtml() + '</div>');
    box.innerHTML = html.join('');
  }

  // ───── 面板拖动（2026-12-06 Human：面板会挡住游戏按钮，得能挪，还要记住位置）─────
  // 交互约定：按住头部空白处拖；点开关/折叠键/按钮不拖（它们是控件）。
  // 位置存 cfg.ui.panelPos = {left,top}；拖动时用 fixed 的 left/top 覆盖 CSS 的 right/top。
  function clampPanelPos(left, top) {
    var w = (el.root && el.root.offsetWidth) || 330;
    var h = (el.root && el.root.offsetHeight) || 300;
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = document.documentElement.clientHeight || window.innerHeight;
    var maxL = Math.max(0, vw - w - 4), maxT = Math.max(0, vh - 24);
    var L = Math.min(Math.max(0, Math.round(left)), maxL);
    var T = Math.min(Math.max(0, Math.round(top)), Math.max(0, vh - 40));
    return { left: L, top: T };
  }
  function applyPanelPos() {
    if (!el.root) return;
    var p = cfg.ui && cfg.ui.panelPos;
    if (!p || !isFinite(Number(p.left)) || !isFinite(Number(p.top))) return;
    var c = clampPanelPos(Number(p.left), Number(p.top));
    el.root.style.left = c.left + 'px';
    el.root.style.top = c.top + 'px';
    el.root.style.right = 'auto';
  }
  function savePanelPos(left, top) {
    if (!cfg.ui) cfg.ui = {};
    cfg.ui.panelPos = clampPanelPos(left, top);
    saveCfg();
  }
  function bindPanelDrag() {
    if (!el.root || el.root.__eclDragBound) return;
    el.root.__eclDragBound = true;
    var head = el.root.querySelector('.ecl-head');
    if (!head) return;
    var drag = null;
    function onDown(ev) {
      var t = ev.target;
      // 控件不拖：开关、折叠键、按钮、输入框
      if (t && t.closest && t.closest('button,input,label,select,textarea,.ecl-sw')) return;
      var r = el.root.getBoundingClientRect();
      drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top, moved: false };
      try { head.setPointerCapture && head.setPointerCapture(ev.pointerId); } catch (e) { }
      if (ev.cancelable) ev.preventDefault();
    }
    function onMove(ev) {
      if (!drag) return;
      drag.moved = true;
      var c = clampPanelPos(ev.clientX - drag.dx, ev.clientY - drag.dy);
      el.root.style.left = c.left + 'px';
      el.root.style.top = c.top + 'px';
      el.root.style.right = 'auto';
    }
    function onUp(ev) {
      if (!drag) return;
      var wasMoved = drag.moved;
      drag = null;
      try { head.releasePointerCapture && head.releasePointerCapture(ev.pointerId); } catch (e) { }
      if (wasMoved) {
        var r = el.root.getBoundingClientRect();
        savePanelPos(r.left, r.top);
        if (!cfg.panelCollapsed) return;      // 拖动不该触发折叠
      }
    }
    head.addEventListener('pointerdown', onDown, true);
    head.addEventListener('pointermove', onMove, true);
    head.addEventListener('pointerup', onUp, true);
    head.addEventListener('pointercancel', onUp, true);
    // 窗口尺寸变了要收回到可视区
    window.addEventListener('resize', function () { applyPanelPos(); });
  }

  function renderSafe() { try { render(); } catch (e) {} }

  function renderLog() {
    if (!el.root) return;
    var box = el.root.querySelector('.ecl-log');
    if (!box) return;
    var last = state.logs.slice(-12);
    box.innerHTML = last.map(function (l) {
      return '<div class="ecl-li ' + esc(l.lv) + '"><span>' + esc(l.t) + '</span> <em>' + esc(l.mod) + '</em> ' + esc(l.msg) + '</div>';
    }).join('') || '<div class="ecl-li">（暂无日志）</div>';
    box.scrollTop = box.scrollHeight;
    if (cfg.ui && cfg.ui.logView) renderLogPage();
  }

  function renderP1Safe() { renderP1SafeRaw(); hideDiagRows(); }

  // 2026-12-06 Human：诊断行是 render() 后半段写进去的，剔除必须放在整个 render 之后
  // 有些诊断行是异步渲染器在 render 之后再塞进 DOM 的（endProbe/心跳），所以再挂一个观察器兜底
  function ensureDiagObserver() {
    try {
      if (window.__ECL_DIAG_OBS__ || !el.root || !window.MutationObserver) return;
      var t = null;
      var obs = new MutationObserver(function () {
        if (t) return;
        t = setTimeout(function () { t = null; hideDiagRows(); }, 80);
      });
      obs.observe(el.root, { childList: true, subtree: true });
      window.__ECL_DIAG_OBS__ = obs;
    } catch (e) {}
  }
  // 2026-12-06 Human：「点了看不出当前状态」——按钮文字与配色跟着 AUTO.running 走
  // 2026-12-06 Human：三层视图。main=壳（IP/账号/经验/金币/能量/食物 + 两个模式入口）
  //   level=练级模式（原来「未分配点」以下的所有内容）；gold=赚金币模式（挖金矿/快递任务/导购，各自右侧开关）
  function getView() {
    var v = (cfg.ui && cfg.ui.view) || 'main';
    // 2026-12-08 Human：导购子页（guide）只有连点 5 次才进得来
    return (v === 'level' || v === 'gold' || v === 'guide') ? v : 'main';
  }
  function setView(v) {
    cfg.ui = cfg.ui || {};
    cfg.ui.view = (v === 'level' || v === 'gold' || v === 'guide') ? v : 'main';
    try { saveCfg(); } catch (e) { }
    render();
  }
  function applyView() {
    // 2026-12-09 Human：「展开后看不到任何东西」的根因——
    //   设置层（ecl-setmode）只显示 .ecl-bread 一段，而 data-view=gold/guide 的隔离规则刚好把 .ecl-bread 也藏了；
    //   两个开关同时成立 ⇒ 屏幕上一条都不剩。设置页只属于 main/level 这两层，进赚钱/导购子页时一律先退设置。
    try {
      var vv = getView();
      if (vv !== 'level' && cfg.ui && cfg.ui.settingsOpen) {
        // 设置页只存在于练级层（data-view=main/gold/guide 的隔离规则都会藏 .ecl-bread）
        cfg.ui.settingsOpen = false;
        try { saveCfg(); } catch (eSv) { }
      }
    } catch (eV) { }
    try { if (el.root) el.root.setAttribute('data-view', getView()); } catch (e) { }
    try { renderViewSw(); } catch (e) { }
    try { renderGoldSec(); } catch (e) { }
    // 2026-12-08 Human：导购是独立子页，内容单独渲染（不塞进赚金币模式的块里）
    try { renderGuideSec(); } catch (e) { }
  }
  // 2026-12-06 Human：赚金币模式里两个功能的先后＝「先打开的开关」排第一
  // 2026-12-06 Human：顺序＝打开开关的先后，先打开的在最前面；关掉就从队列里移出
  function goldOrderList() {
    cfg.ui = cfg.ui || {};
    var list = cfg.ui.goldOrder;
    return (list && list.length) ? list.slice(0) : [];
  }
  function goldOrderOn() {
    // 挖金矿已从界面移除，优先级里不再算它（老存档里的 mine 直接忽略）
    try { if (Array.isArray(cfg.ui.goldOrder)) cfg.ui.goldOrder = cfg.ui.goldOrder.filter(function (x) { return x !== 'mine'; }); } catch (e) { }
    var list = goldOrderList();
    var has = { mine: !!(cfg.ui && cfg.ui.autoMine === true), courier: !!(cfg.ui && cfg.ui.autoCourier === true) };
    var on = list.filter(function (x) { return has[x] === true; });
    ['mine', 'courier'].forEach(function (x) { if (has[x] && on.indexOf(x) < 0) on.push(x); });
    return on;
  }
  function goldOrderText() {
    try { if (Array.isArray(cfg.ui.goldOrder)) cfg.ui.goldOrder = cfg.ui.goldOrder.filter(function (x) { return x !== 'mine'; }); } catch (e) { }
    var lab = { mine: '挖金矿', courier: '快递任务' };
    var on = goldOrderOn();
    if (!on.length) return '优先级：都关着';
    return '优先级：' + on.map(function (x) { return lab[x]; }).join(' → ');
  }
  function goldEnsureOrder(key) {
    cfg.ui = cfg.ui || {};
    var list = goldOrderList();
    if (list.indexOf(key) < 0) list.push(key);   // 后打开排后面
    cfg.ui.goldOrder = list;
  }
  function goldForgetOrder(key) {
    cfg.ui = cfg.ui || {};
    var list = goldOrderList();
    var i = list.indexOf(key);
    if (i >= 0) { list.splice(i, 1); cfg.ui.goldOrder = list; }
  }
  function renderViewSw() {
    var box = el.root.querySelector('.ecl-viewsw');
    if (!box) return;
    var v = getView();
    if (v === 'main') {
      box.innerHTML = '<div class="ecl-viewrow">'
        + '<button data-act="viewLevel" class="ecl-btn ecl-modebtn' + (goldModeOn() ? '' : ' primary') + '">练级模式</button>'
        + '<button data-act="viewGold" class="ecl-btn ecl-modebtn' + (goldModeOn() ? ' primary' : '') + '">赚金币模式</button>'
        + '<div class="ecl-sub" style="flex-basis:100%;margin-top:2px">两个模式二选一，开关互斥</div>'
        + '</div>';
    } else {
      box.innerHTML = '<div class="ecl-viewrow"><button data-act="viewBack" class="ecl-btn" style="flex:0 0 auto;width:auto;padding:3px 8px">← 返回</button>'
        + '<span class="v">' + esc(v === 'gold' ? '赚金币模式' : (v === 'guide' ? '导购' : '练级模式')) + '</span>'
        + (v === 'gold' ? '<span class="ecl-sub ecl-prio" title="先打开开关的那个排第一：脚本按这个顺序干活">' + esc(goldOrderText()) + '</span>' : '')
        + (v === 'guide' ? '<span class="ecl-sub ecl-prio" title="导购只算利润：用了 30 天市场历史价 + 汇率">买卖货 · 倒卖</span>' : '')
        + '</div>';
    }
  }
  function renderGoldSec() {
    var box = el.root.querySelector('.ecl-goldsec');
    if (!box) return;
    if (getView() !== 'gold') { box.innerHTML = ''; return; }
    // 2026-12-06 Human：两个开关默认关闭，等用户自己开
    var am = !!(cfg.ui && cfg.ui.autoMine === true);
    var ac = !!(cfg.ui && cfg.ui.autoCourier === true);
    var hours = String((cfg.ui && cfg.ui.mineHours) || '');
    var tm = ticketMode();
    var tlo = Number(cfg.p1 && cfg.p1.ticketQMin) || 5;
    var thi = Number(cfg.p1 && cfg.p1.ticketQMax) || 3;
    function sw(on, key, tip) {
      return '<label class="ecl-sw" title="' + esc(tip || '开＝自动做；关＝只算不写') + '"><input type="checkbox" data-gsw="' + key + '"' + (on ? ' checked' : '') + '><span></span></label>';
    }
    function head(btn, act, right) {
      return '<div class="ecl-row"><button data-act="' + act + '" class="ecl-btn ecl-goldbtn">' + btn + '</button>'
        + '<span class="v" style="margin-left:auto;display:flex;align-items:center;gap:6px">' + right + '</span></div>';
    }
    var cc = state.courier || null;
    var cur = locInfo();
    var rows = [];
    // 2026-12-06 Human：「挖金矿的功能做不出来的话，就把它从脚本界面移除吧」
    //   站点开工走 socket（MiningRegionUpdate / miningResult），没有 REST 写接口，脚本点不了 ⇒ 整块从界面移除
    // 快递任务
    var cMax = Number((cfg.p1 && cfg.p1.bread && cfg.p1.bread.courierMax) || 20);
    if (!isFinite(cMax) || cMax <= 0) cMax = 20;
    var cMaxV = Math.min(20, Math.floor(cMax));
    var cMaxHtml = '<input type="text" data-gcmax="1" value="' + esc(String(cMaxV)) + '" style="width:2.6em;text-align:center" maxlength="2" inputmode="numeric" aria-label="每天上限" title="每天最多接几单（服务端上限 20）">'
      + '<span class="ecl-sub">单/天</span>';
    rows.push(head('快递任务', 'courierRun',
      '<span class="ecl-sub">' + (ac ? '自动' : '只算') + '</span>'
      + sw(ac, 'courier')
      + cMaxHtml
    ));
    rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc(cc ? (cc.err ? ('读不到：' + cc.err) : (cc.today + '/' + cc.limit + ' 单 · 清单 ' + cc.rows.length + ' 条 · 值得做 ' + (cc.worthCount || 0) + ' 单' + (cc.at ? (' · 上次检查 ' + new Date(cc.at).toTimeString().slice(0, 8)) : ''))) : '还没扫（进模式后自动扫）')
      + (ac ? (goldModeOn() ? '' : '（现在是练级模式：这个开关不生效）') : '') + '</span></div>');
    if (cc && cc.rows && cc.rows.length) {
      for (var gi = 0; gi < cc.rows.length && gi < 3; gi++) {
        var gr = cc.rows[gi];
        rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc(courierLine(gr, gi)) + '</span></div>');
      }
    }
    // 机票：功能键（算一次票钱）+ 模式下拉 + 「优先 → 范围」两个一格
    rows.push(head('机票', 'ticketRun',
      '<select data-gtmode="1" class="ecl-gsel" aria-label="机票采购方式" title="脚本自动买 = 按品质算着买；库存优先 = 先啃仓库里的票">'
      + '<option value="auto"' + (tm === 'auto' ? ' selected' : '') + '>自动买</option>'
      + '<option value="stock"' + (tm === 'stock' ? ' selected' : '') + '>库存优先</option></select>'
      + '<input type="text" data-gtq="min" value="' + esc(String(tlo)) + '" style="width:2.6em;text-align:center" maxlength="1" inputmode="numeric" aria-label="优先档" title="优先用哪一档（优先度）：1-5">'
      + '<span class="ecl-sub" title="箭头＝优先级与范围：先看左边这档，没有再看右边那档">→</span>'
      + '<input type="text" data-gtq="max" value="' + esc(String(thi)) + '" style="width:2.6em;text-align:center" maxlength="1" inputmode="numeric" aria-label="最低档" title="最低可接受到哪一档（范围）：1-5">'
    ));
    rows.push('<div class="ecl-row"><span class="v ecl-sub">' + esc('用票：' + (tm === 'auto' ? '脚本算着买' : '先啃库存里的票，不够再买')
      + ' · Q' + tlo + ' → Q' + thi + '（左＝优先档，右＝最低可接受档；两格填一样就是只用这一档）') + '</span></div>');
    // 导购：批注黄色（鲜艳），对外仍然显示「待开发」——入口只靠这颗按钮连点 5 次（见 guideTap）
    // 注意：不能挂 disabled —— 浏览器不会给 disabled 按钮派发 click，连点就收不到；外观靠 ecl-guide 保持"看着没开放"
    rows.push('<div class="ecl-row"><button data-act="guideRun" class="ecl-btn ecl-goldbtn">导购</button><span class="v ecl-guide" style="margin-left:8px" title="还没开放">待开发</span></div>');
    box.innerHTML = rows.join('');
  }
  function syncRunBtn() {
    try {
      if (!el.root) return;
      var b = el.root.querySelector('[data-act="autoRun"]');
      if (!b) return;
      var on = !!AUTO.running;
      // 2026-12-08 Human：「等待中也必须看得出脚本还在跑」——等待时按钮上直接写恢复时刻，
      //   不再是一句冷冰冰的 step 名（waiting），用户一眼能读成「它在等体力/次数，没死」。
      var stepTxt = (AUTO.step && AUTO.step !== 'stopped' && AUTO.step !== 'done') ? AUTO.step : '';
      if (on && AUTO.waiting) {
        stepTxt = '等待中（' + (AUTO.waiting.why || '补给恢复') + '，' + autoClockText(AUTO.waiting.until - autoNow()) + ' 自动继续）';
      }
      var want = on ? ('■ 停止（运行中' + (stepTxt ? ' · ' + stepTxt : '') + '）') : '▶ 开始';
      if (b.textContent !== want) b.textContent = want;
      if (on) { if (!b.classList.contains('ecl-runon')) b.classList.add('ecl-runon'); }
      else if (b.classList.contains('ecl-runon')) b.classList.remove('ecl-runon');
    } catch (e) { }
  }
  // 2026-12-06 Human：整页日志——进页面时滚到底，之后每条日志实时追加
  // 2026-12-06 Human：「清空」这个按钮要真管用——清掉内存里的日志，之后的日志重新累积
  function clearLog() {
    try {
      state.logs = [];
      if (el.root) {
        var a = el.root.querySelector('.ecl-logbig');
        if (a) a.innerHTML = '<div class="ecl-li">（已清空）</div>';
        var b2 = el.root.querySelector('.ecl-log');
        if (b2) b2.innerHTML = '';
      }
      log('info', '面板', '日志已清空（之后的日志重新累积）');
    } catch (e) { }
  }
  function renderLogPage() {
    try {
      if (!el.root) return;
      var box = el.root.querySelector('.ecl-logbig');
      if (!box) return;
      var last = state.logs.slice(-200);
      // 2026-12-07 Human：用户往上翻滚看旧日志时，不要再把它拽回底部
      var nearBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) <= 28;
      var prevTop = nearBottom ? null : box.scrollTop;
      box.innerHTML = last.map(function (l) {
        return '<div class="ecl-li ' + esc(l.lv) + '"><span>' + esc(l.t) + '</span> <em>' + esc(l.mod) + '</em> ' + esc(l.msg) + '</div>';
      }).join('') || '<div class="ecl-li">（暂无日志）</div>';
      if (nearBottom) { box.scrollTop = box.scrollHeight; state.logUnread = 0; }
      else { box.scrollTop = prevTop; state.logUnread = (state.logUnread || 0) + 1; }
      try { ensureLogScrollBind(box); syncLogNewBadge(); } catch (eBind) { }
    } catch (e) { }
  }
  // 2026-12-07：滚动条一旦拖到底就算「已读完」，隐藏「↓ 新消息」
  function ensureLogScrollBind(box) {
    if (!box || box.__eclScrollBound) return;
    box.__eclScrollBound = true;
    box.addEventListener('scroll', function () {
      try {
        var nearBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) <= 28;
        if (nearBottom) { state.logUnread = 0; syncLogNewBadge(); }
      } catch (e) { }
    });
  }
  function syncLogNewBadge() {
    try {
      if (!el.root) return;
      var page = el.root.querySelector('.ecl-logpage');
      if (!page) return;
      var btn = page.querySelector('.ecl-lognew');
      if (!btn) {
        btn = document.createElement('button');
        btn.className = 'ecl-btn sm ecl-lognew';
        btn.setAttribute('data-act', 'logJump');
        btn.textContent = '↓ 新消息';
        page.appendChild(btn);
      }
      var n = state.logUnread || 0;
      if (n > 0) { btn.textContent = '↓ 新 ' + n + ' 条'; btn.classList.add('on'); }
      else btn.classList.remove('on');
    } catch (e) { }
  }
  function applyLogFold() {
    try {
      if (!el.root) return;
      var box = el.root.querySelector('.ecl-log');
      if (!box) return;
      if (cfg.ui && cfg.ui.openLog) box.classList.add('ecl-lg');
      else box.classList.remove('ecl-lg');
    } catch (e) { }
  }
  function render() {
    // 2026-12-07：暂停解除后要把 406 的红框/标题提醒自动收掉（不然用户过了码还以为没生效）
    try { if (state.need406 && !state.paused && !(state.net && state.net.locked && Date.now() < (state.net.lockUntil || 0))) eclAlert406Clear(); } catch (eAc) { }
    renderRaw(); hideDiagRows(); ensureDiagObserver(); syncRunBtn(); applyLogFold();
    try { applyView(); } catch (e) { }
    try { applyView(); } catch (e) { }
    try {
      if (el.root) {
        if (cfg.ui && cfg.ui.logView) el.root.classList.add('ecl-logmode');
        else el.root.classList.remove('ecl-logmode');
        // 2026-12-09 Human：设置层只在「练级层」有效——main/gold/guide 的隔离规则都会把 .ecl-bread 一起隐藏，
        //   两开关并存时整块面板空白（用户实测「展开后看不到任何东西」）。
        var vNow = getView();
        if (cfg.ui && cfg.ui.settingsOpen && vNow === 'level') el.root.classList.add('ecl-setmode');
        else el.root.classList.remove('ecl-setmode');
      }
      if (cfg.ui && cfg.ui.logView) renderLogPage();
    } catch (e) { }
  }

  function renderRaw() {
    if (!el.root) return;
    // 2026-12-06 Human：面板只留"账号 → 计算结果 → 市场 → 按钮"，诊断块一律不上屏
    renderP1Safe();
    renderBreadSafe();
    // 诊断行的剔除在 render() 包装层做（这里调用没用：下面还会写回 DOM）
    if (el.master) el.master.checked = !!cfg.master;
    applyCollapse();
    if (el.master) {
      el.root.classList.toggle('off', !cfg.master);
    }

    // 出口 IP
    var ipBox = el.root.querySelector('.ecl-ip');
    var ipHtml = '';
    if (!cfg.ipCheckUrl) {
      ipHtml = '<div class="ecl-row"><span class="k">出口 IP</span><span class="v ecl-sub">未配置自检接口（跳过）</span></div>';
    } else if (state.ip) {
      ipHtml = '<div class="ecl-row"><span class="k">出口 IP</span><span class="v mono">' + esc(state.ip) + '</span></div>';
    } else {
      ipHtml = '<div class="ecl-row"><span class="k">出口 IP</span><span class="v warn">' + esc(state.ipError || '检查中…') + '</span></div>';
    }
    if (state.ipConflict) {
      ipHtml += '<div class="ecl-alert">⚠ 该出口 IP 已被其它账号使用：' +
        state.ipConflict.others.map(function (o) { return '#' + esc(o.acc) + (o.user ? '(' + esc(o.user) + ')' : ''); }).join('、') +
        '。已暂停巡检。' +
        '<button data-act="confirmIp" class="ecl-btn danger sm">我已确认，继续</button></div>';
    } else if (state.paused) {
      ipHtml += '<div class="ecl-alert">⚠ 已暂停：' + esc(state.pauseReason) + '</div>';
      ipHtml += '<div class="ecl-row" style="justify-content:flex-end"><button data-act="alertAck" class="ecl-btn danger sm">我知道了（停闪）</button></div>';
      if (/406|hcaptcha|验证码|反爬/i.test(String(state.pauseReason || ''))) {
        state.antibotNeeded = true;
        ipHtml += '<div class="ecl-row" style="justify-content:flex-end;gap:6px"><button data-act="antibotOpen" class="ecl-btn">过验证（勾一下）</button><button data-act="resumeAfterCaptcha" class="ecl-btn">我已过验证 · 继续</button><button data-act="alertAck" class="ecl-btn danger sm">我知道了</button></div>';
        ipHtml += '<div id="ecl-antibot" style="margin:6px 0 2px"></div>';
      }
    }
    ipBox.innerHTML = ipHtml;

    var s = state.snapshot;

    // 账号
    var acctBox = el.root.querySelector('.ecl-acct');
    if (!s) {
      acctBox.innerHTML = '<div class="ecl-row"><span class="k">账号</span><span class="v ecl-sub">' +
        (state.token ? '已捕获登录态，等待巡检' : '等待登录态（在页面里点一下任意功能）') + '</span></div>';
    } else {
      var lvTxt = s.level != null ? ('Lv' + s.level) : 'Lv?';
      var expTxt = (s.exp != null && s.nextExp != null) ? (s.exp + ' / ' + s.nextExp) : (s.exp != null ? String(s.exp) : '-');
      var pct = (s.exp != null && s.nextExp) ? Math.max(0, Math.min(100, Math.round(s.exp / s.nextExp * 100))) : 0;
      // 2026-12-06 Human：金币行只显示 Gold 与金额，国家货币不上屏（要换算看预算行）
      var wlGold = null;
      for (var wi0 = 0; wi0 < (s.wallet || []).length; wi0++) {
        var w0 = s.wallet[wi0];
        if (Number(w0.id) === 1 || String(w0.name || '').toLowerCase() === 'gold') { wlGold = w0; break; }
      }
      var walletTxt = wlGold ? ('Gold ' + fmtNum(wlGold.value)) : '-';
      acctBox.innerHTML = [
        '<div class="ecl-row"><span class="k">账号</span><span class="v" title="' + esc(s.sources.level || '') + '">' + esc(s.username || ('#' + (s.accId || '?'))) + ' <b class="lv">' + lvTxt + '</b></span></div>',
        '<div class="ecl-row"><span class="k">经验</span><span class="v" title="' + esc(s.sources.exp || '') + '"><span class="mono">' + expTxt + '</span><span class="ecl-pbar"><i style="width:' + pct + '%"></i></span></span></div>',
        '<div class="ecl-row"><span class="k">金币</span><span class="v" title="' + esc(s.sources.wallet || '') + '">' + walletTxt + '</span></div>',
        s.domMode ? '<div class="ecl-row"><span class="k">来源</span><span class="v warn">DOM 兜底（接口不可用）</span></div>' : ''
      ].join('');
    }

    // 能量 / 食物 / 属性
    var barsBox = el.root.querySelector('.ecl-bars');
    if (s) {
      barsBox.innerHTML = [
        '<div class="ecl-row"><span class="k">能量</span><span class="v" title="' + esc(s.sources.bars || '') + '">' + fmtPair(s.energy, s.maxEnergy) + '</span></div>',
        '<div class="ecl-row"><span class="k">食物次数</span><span class="v" title="' + esc(s.sources.bars || '') + '">' + fmtPair(s.food, s.maxFood) + '</span></div>',
        '<div class="ecl-row"><span class="k">未分配点</span><span class="v" style="flex:0 0 auto;min-width:0" title="' + esc(s.sources.unspent || '') + '">' + (s.unspent == null ? '-' : s.unspent) + '</span>'
          + '<select data-pointskill="1" class="ecl-gsel" style="margin-left:6px;margin-right:auto" aria-label="属性点加哪一项" title="升级后自动把点数加到这里（默认耐力）">' + pointSkillOpts() + '</select></div>'
      ].join('');
    } else { barsBox.innerHTML = ''; }

    // 步骤：2026-12-05 Human「礼包码那些大多已领取过，你读不出来还在上面晃眼，不如去掉」→ 整块不渲染。
    // 数据仍在 s.steps（只读巡检内部用），只是不上屏；要看可走 __ECL_DEBUG__.snapshot()。
    var stepBox = el.root.querySelector('.ecl-steps');
    if (false && s && s.steps && s.steps.length) {
      var pr = s.progress || stepProgress(s.steps);
      var chips = s.steps.map(function (st) {
        var cls = st.status === 'done' ? 'done' : (st.status === 'todo' ? 'todo' : 'unk');
        var mark = st.status === 'done' ? '✓' : (st.status === 'todo' ? '○' : '?');
        return '<span class="ecl-chip ' + cls + '" title="' + esc(st.why) + '">' + mark + ' ' + esc(st.name) + '</span>';
      }).join('');
      stepBox.innerHTML =
        '<div class="ecl-row"><span class="k">进度</span><span class="v" title="' + esc('接口 /account/getuser 的 onboarding_completed / nationality / beginner_role / level 等字段逐项推断（每步 chip 悬停看单步依据），配合 /account/inventory 与 /account/getquestsprogress 补证；推断而非服务端返回的进度值') + '">第 ' + (pr.done + 1) + ' / ' + pr.total + ' 步' +
        (pr.current ? '：<b>' + esc(pr.current.name) + '</b>' : '：已全部完成') + '</span></div>' +
        '<div class="ecl-chips">' + chips + '</div>';
    } else { stepBox.innerHTML = ''; }

    // 市场
    var mBox = el.root.querySelector('.ecl-market');
    if (s && s.market) {
      var mk = s.market;
      var rows = mk.groups.map(function (g) {
        return '<tr><td>' + esc(g.name) + ' Q' + esc(g.quality) + '</td><td class="r">' + g.count + '</td><td class="r mono">' + fmtNum(g.min) + '</td><td class="r mono muted">' + fmtNum(g.max) + '</td></tr>';
      }).join('');
      mBox.innerHTML =
        '<div class="ecl-row"><span class="k">市场在售</span><span class="v" title="' + esc(s.sources.market || '') + '">' +
        mk.total + ' 条挂单 · ' + mk.allGroups + ' 个物品' +
        (mk.cheapest ? ' · 最低 ' + esc(mk.cheapest.name) + ' Q' + mk.cheapest.quality + ' ' + fmtNum(mk.cheapest.value) + ' ' + esc(mk.cheapest.currency) : '') +
        '</span></div>' +
        '<table class="ecl-tbl"><thead><tr><th>物品</th><th class="r">挂单</th><th class="r">最低</th><th class="r">最高</th></tr></thead><tbody>' + rows + '</tbody></table>';
    } else if (s) { mBox.innerHTML = '<div class="ecl-row"><span class="k">市场</span><span class="v ecl-sub">未取到</span></div>'; }
    else { mBox.innerHTML = ''; }

    // 最近流水
    var txBox = el.root.querySelector('.ecl-tx');
    if (s && s.tx && s.tx.length) {
      var txRows = s.tx.map(function (t) {
        var sign = t.dir === 'out' ? '−' : '+';
        return '<div class="ecl-txrow"><span class="t">' + esc(String(t.at).slice(5, 16)) + '</span>' +
          '<span class="d">' + esc(t.desc) + '</span>' +
          '<span class="a ' + (t.dir === 'out' ? 'out' : 'in') + '">' + sign + fmtNum(t.value) + ' ' + esc(t.cur) + '</span></div>';
      }).join('');
      txBox.innerHTML = '<div class="ecl-row"><span class="k">最近流水</span><span class="v ecl-sub" title="' + esc(s.sources.tx || '') + '">' + s.tx.length + ' 条（本账号）</span></div>' + txRows;
    } else if (s) { txBox.innerHTML = '<div class="ecl-row"><span class="k">最近流水</span><span class="v ecl-sub">无记录</span></div>'; }
    else { txBox.innerHTML = ''; }

    // （#161）模块开关 chip 已从界面移除：四个模块由「开始」内部按需开启，不再让用户逐个点。
    // 「上次退出」这条状态保留（它不是交互，是排查线索）。
    var modBox = el.root.querySelector('.ecl-mods');
    modBox.innerHTML = '<div class="ecl-row"><span class="k">上次退出</span><span class="v ' + (state.prevExit === 'unclean' ? 'warn' : '') + '" title="' +
      esc('落盘标记：ecl:v1:<账号ID>:state 的 exit 字段（clean/unclean）。启动写 unclean，正常关闭或显式停止才翻 clean，因此 unclean = 上次崩溃或断电') +
      '">' + esc(exitLabel()) + '</span></div>';

    // 状态栏补充：退避/风控
    var footNote = el.root.querySelector('.ecl-foot');
    if (footNote) {
      var extra = '来源图例：接口=服务端真值 · DOM=页面兜底 · 推断=字段推导';
      if (state.net.locked) extra = '⛔ 风控锁至 ' + new Date(state.net.lockUntil).toTimeString().slice(0, 5) + '（406 自锁：到页面里自己过一次验证，脚本不代做）';
      else if (state.net.nextAt > Date.now()) extra = '⏳ 退避中 ' + Math.ceil((state.net.nextAt - Date.now()) / 1000) + 's';
      footNote.textContent = extra;
    }
  }

  function fmtNum(v) {
    if (v == null || v === '' || isNaN(v)) return '-';
    var n = Number(v);
    if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return String(Math.round(n * 1000) / 1000);
  }
  function fmtPair(a, b) { return (a == null ? '-' : a) + (b == null ? '' : ' / ' + b); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  // copyLog / fallbackCopy / downloadLogFile 已在上面「排查包导出」段定义
  // #161：dumpSnapshot() 已删除。它导出的 payload（version/exportedAt/account/egress/snapshot/logs）
  // 现在由 buildLogBundle() 一并打包（snapshot 先过 maskText 脱敏），面板上也不再「导出快照」按钮。
  // 留这段说明是给后来人看的：不是漏删，是有意合并。

  // ───────────────────── 排查包导出（一键复制 / 下载） ─────────────────────
  // 口径：先把内容拼好，再整体扫一遍替换，最后复查；不是「生成时小心」。
  var MASK = '[已隐藏]';
  var EXPORT_LOG_N = 50;
  var EXPORT_MAX_CHARS = 20000;
  var SENS_PATTERNS = [
    [/Bearer\s+[A-Za-z0-9._\-]{4,}/g, function () { return 'Bearer ' + MASK; }],
    [/(^|[^A-Za-z0-9._-])eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g, function (m, p) { return p + 'eyJ' + MASK; }],
    [new RegExp('\\bh-' + 'captcha-response\\b', 'gi'), function () { return 'h-' + 'captcha-' + MASK; }],
    [/(\bpassword\b\s*[:=]\s*)([^\s,;"']+)/gi, function (m, a) { return a + MASK; }],
    [/([?&](?:token|auth|bearer|access_token|pw|password)=)[^\s&#]+/gi, function (m, a) { return a + MASK; }],
    [/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g, function () { return MASK; }],
    [/\b[A-Za-z0-9_-]{32,}\b/g, function () { return MASK; }]
  ];
  var LEAK_PATTERNS = [
    ['token', /Bearer\s+(?!\[已隐藏\])/],
    ['jwt', /(^|[^A-Za-z0-9._-])eyJ[A-Za-z0-9_-]{6,}\./],
    ['pwd', /(\bpassword\b\s*[:=]\s*)(?!\[已隐藏\])[^\s,;"']+/i],
    ['captcha', new RegExp('h-' + 'captcha-response', 'i')],
    ['params', /[?&](?:token|auth|bearer|access_token)=(?!\[已隐藏\])/i],
    ['longtoken', /\b[A-Za-z0-9_-]{32,}\b/]
  ];
  function redactText(s) {
    var out = String(s == null ? '' : s);
    for (var i = 0; i < SENS_PATTERNS.length; i++) out = out.replace(SENS_PATTERNS[i][0], SENS_PATTERNS[i][1]);
    return out;
  }
  function leakScan(t) {
    var s = String(t == null ? '' : t), hits = [];
    for (var i = 0; i < LEAK_PATTERNS.length; i++) if (LEAK_PATTERNS[i][1].test(s)) hits.push(LEAK_PATTERNS[i][0]);
    return hits;
  }
  function logEnvSnapshot() {
    var now = new Date();
    var snap = state.snapshot || {};
    var loc = (typeof location !== 'undefined' && location) ? location : {};
    var wallet = (snap.wallet || []).slice(0, 2).map(function (w) { return w.name + ' ' + w.value; }).join('；') || '-';
    var lastErr = null;
    for (var i = state.logs.length - 1; i >= 0; i--) { if (state.logs[i].lv === 'err') { lastErr = state.logs[i]; break; } }
    return [
      ['脚本版本', VERSION],
      ['页面地址', String(loc.origin || '') + String(loc.pathname || '')],
      ['本地时间', now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds())],
      ['ISO 时间', now.toISOString()],
      ['浏览器', (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '-'],
      ['账号', state.username || snap.username || state.accId || '-'],
      ['等级', snap.level == null ? '-' : snap.level],
      ['经验', (snap.exp == null ? '-' : snap.exp) + ' / ' + (snap.nextExp == null ? '-' : snap.nextExp)],
      ['金币', wallet],
      ['体力', (snap.energy == null ? '-' : snap.energy) + ' / ' + (snap.maxEnergy == null ? '-' : snap.maxEnergy)],
      ['出口 IP', state.ip || '未自检'],
      ['最后错误', lastErr ? ('[' + lastErr.mod + '] ' + lastErr.msg) : '无']
    ];
  }
  function buildLogBundle() {
    var all = state.logs || [];
    var recent = all.slice(-EXPORT_LOG_N);
    var lines = [];
    if (all.length > EXPORT_LOG_N) lines.push('已截断，原 ' + all.length + ' 条（这里只放最近 ' + EXPORT_LOG_N + ' 条）');
    lines.push('=== 环境快照 ===');
    var env = logEnvSnapshot();
    for (var i = 0; i < env.length; i++) lines.push(env[i][0] + '：' + env[i][1]);
    lines.push('=== 账号状态快照（JSON，已脱敏） ===');   /* #161 把原「导出快照」按钮的内容并进日志包，按钮才能删 */
    try { lines.push(redactText(JSON.stringify(state.snapshot || null))); } catch (e) { lines.push('（快照序列化失败：' + (e && e.message || e) + '）'); }
    lines.push('=== 最近事件（' + recent.length + ' 条） ===');
    for (var j = 0; j < recent.length; j++) lines.push('[' + recent[j].t + '] [' + recent[j].mod + '] [' + recent[j].lv + '] ' + recent[j].msg);
    var text = lines.join('\n');
    var cut = false;
    if (text.length > EXPORT_MAX_CHARS) { text = text.slice(0, EXPORT_MAX_CHARS); cut = true; }
    var masked = redactText(text);
    return {
      text: masked, leaks: leakScan(masked),
      total: all.length, sent: recent.length,
      truncated: all.length > EXPORT_LOG_N, cut: cut,
      envKeys: env.map(function (e) { return e[0]; })
    };
  }
  function exportLogText() {
    var b = buildLogBundle();
    if (b.leaks.length) { log('err', '面板', '排查包含敏感串（' + b.leaks.join('、') + '），已拦住不导出'); return null; }
    return b;
  }
  function fallbackCopy(txt) {
    try {
      var ta = (document.getElementById ? document.getElementById('ecl-copy-fallback') : null);
      if (!ta) {
        ta = document.createElement('textarea');
        ta.id = 'ecl-copy-fallback';
        ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
        document.body.appendChild(ta);
      }
      ta.value = txt; ta.focus(); ta.select();
      try { document.execCommand('copy'); } catch (e1) {}
      log('warn', '面板', '浏览器没让直接复制：文本框已弹出，按 Ctrl+A 全选、Ctrl+C 复制，然后点别处关掉');
    } catch (e2) { log('err', '面板', '复制失败：' + e2.message); }
  }
  function copyLog() {
    var b = buildLogBundle();
    if (b.leaks.length) { log('err', '面板', '排查包含敏感串（' + b.leaks.join('、') + '），已拦住不导出'); return; }
    var done = function () { log('ok', '面板', '排查包已复制（' + b.sent + ' 条）'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(b.text).then(done, function () { fallbackCopy(b.text); });
        return;
      }
    } catch (e) {}
    fallbackCopy(b.text);
  }
  function downloadLogFile() {
    var b = exportLogText();
    if (!b) return;
    var name = 'eclesiar-log-' + (state.accId || state.username || 'anon') + '-' + Date.now() + '.txt';
    // 2026-12-06 Human「导出后文件打不开」：原来 a 没挂进 DOM 就 click()，有浏览器会直接吞掉；
    //   另外退回脚本管理器自带下载器（blob 被拦时它能拿到），最后一条路是弹文本框手动复制。
    try {
      // 2026-12-06 Human「导出后文件打不开」：原来是纯 LF + 无 BOM，Windows 记事本/手机打开会挤成一行或糊编码
      var txt2 = '\uFEFF' + String(b.text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
      var blob = new Blob([txt2], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      var url = URL.createObjectURL(blob);
      a.href = url;
      a.download = name;
      a.style.position = 'fixed'; a.style.left = '-9999px'; a.style.top = '0';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e1) { }
        try { URL.revokeObjectURL(url); } catch (e2) { }
      }, 5000);
      try {
        if (typeof GM_download === 'function') {
          GM_download({ url: url, name: name, saveAs: true, onerror: function () { fallbackCopy(b.text); } });
        }
      } catch (e3) { }
      log('ok', '面板', '排查包已导出（' + b.sent + ' 条 / ' + Math.round(txt2.length / 1024) + ' KB，已存到浏览器下载目录）→ ' + name
        + '；没收到文件就再点一次，或看下面弹出的文本框');
    } catch (e) {
      log('err', '面板', '导出失败（' + ((e && e.message) || e) + '）：改成弹文本框复制');
      fallbackCopy(b.text);
    }
  }

  /* ─────────────── #126 一键全流程：Human 只点一次「开始」 ─────────────── */
  // 边界（卡面 + Thread seq1/seq3）：
  //   · 脚本不做任何登录动作，只读页面上「已经登录好」的会话凭证；读不到就一句提示并停。
  //   · 凭证只在内存：不写 storage / GM / 日志 / 文件；日志只写「已捕获会话凭证（已打码）」。
  //   · 补能顺序固定 Q5 面包 → Q4 面包 → 医疗包 → 停；Q1 面包只做训练捐赠，不当补能。
  //   · 医疗包触发线 energy < 10；参数名 itemid（无下划线），与 recoverhealth 的 item_id 是两回事。
  var AUTO = {
    TRAIN_MIN_ENERGY: 10,      // 一次训练 -10 体力，低于此不训练
    MEDIC_ENERGY_THRESHOLD: 10,    // 医疗包触发线：体力剩余 10 以下
    HEARTBEAT_MS: 20 * 60000,  // 心跳续期间隔（bundle RC = 1.2e6 ms = 20 分钟）
    PROBE_MIN_GAP_MS: 5000,    // #161 巡检去抖：距上次取数不足 5s 不再打 /account/getuser（心跳与定时巡检同相）
    STEP_MS: 600,              // 步间最小间隔，防连发
    MEDIC_ITEMID: 48,          // 医疗包：POST /account/items/use form itemid（档案 :99）
    DONATE_ITEMID: 2,          // Q1 面包：仅训练捐赠（档案 :102、:115）
    DONATE_REQUIRED_DEFAULT: 5, // overview 取不到 required 时的兜底（真样本 required=5；available/required 是两个字段，别对调）
    // 补能面包：item 6 = q5 +50 能量、item 5 = q4 +40（档案 :98）。Q1(item 2) 只做捐赠，不进这里。
    // #41：下面这张表只留作「读数/图例」，真正的吃单由 cfg.p1.bread 的区间与顺序决定（不再写死 Q5→Q4）。
    FOODS: [{ itemid: 6, label: 'Q5 面包（+50 能量）' }, { itemid: 5, label: 'Q4 面包（+40 能量）' }],
    // itemid 推导链（#41）：itemid = 品质 + 1。
    //   Q1→2（下面 DONATE_ITEMID，CODE_READABLE）、Q4→5 与 Q5→6（FOODS 两条，CODE_READABLE）
    //   三个已知点同构 ⇒ 同一规则给出 Q2→3、Q3→4（规则可读；Q2/Q3 的 itemid 只有推导、没有单独样本）。
    BREAD_ITEMID_BASE: 1,
    // 吃一个回多少体力：Q5=50 / Q4=40 有真回包 description 原文（SERVER_FIELD）；Q3=30 / Q2=20 是规格 DECLARED；
    //   Q1 = UNKNOWN（Human 没给过，breadspec 不许外推成 10）⇒ 本表故意不写 1 这一档，取到就是 null。
    BREAD_ENERGY_DECLARED: { 5: 50, 4: 40, 3: 30, 2: 20 },
    // #147 首版补能来源表：Q3 数值已判死但**没获准进链**（要进链得先过 Human），Q1 只做训练捐赠。
    ENERGY_SOURCES: { q5: 6, q4: 5, q3: 'UNKNOWN', q1: 'NOT_FOR_ENERGY' },
    SUPPLY_LOG: '今日补给耗尽：Q5 0、Q4 0，Q1 只用于训练不解体力（医疗包仅升级掉落，不可购买）——等明天重置或去市场买面包',
    MAX_ROUNDS: 200,           // 单轮循环上限，防死循环
    running: false, step: 'idle', code: '', note: '', startedAt: 0,
    tutRunning: false,         // 新手教程自动做：同一时间只跑一条循环（面板按钮可能被连点）
    trained: 0, donated: 0, foods: 0, medics: 0, claims: 0, beats: 0, lastBeatAt: 0,
    writes: 0,        // 本轮已发写请求数（406 量化用）
    donateRefillTried: false,  // 本轮捐面包补货只试一次
    breadBuyFails: 0, breadBuys: 0,
    allocs: 0, levelUps: 0, lastLevel: null,
    lastEnergy: null, lastMaxEnergy: null, timer: null,
    hooks: { now: null, timer: null },
    // 2026-12-08 Human：补给见底不再「停机等人点开始」，而是保持 running 静默等待。
    //   waiting = { code, why, until, ms }；面板/按钮据此显示「运行中 · 等待中（恢复 12:34）」
    waiting: null
  };

  function autoNow() { return AUTO.hooks.now ? AUTO.hooks.now() : Date.now(); }
  function autoSleep(ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms | 0)); }); }
  function autoMark(step, note) { AUTO.step = step; if (note) AUTO.note = note; renderSafe(); }

  // 2026-12-08 Human：「至少让我知道脚本一直在运行，只是目前在等体力/食物次数恢复」。
  //   做法：补给见底时不走 autoStop（那会把 running 置 false 并写三行停止日志，
  //   用户看到的像是「脚本自己停了」），而是在循环里进入等待态：
  //   running 保持 true、AUTO.step='waiting'、面板显示「等待中（恢复 hh:mm）」，
  //   到点后自己醒来继续，全程不需要人点「开始」。
  function autoClockText(ms) {
    try {
      var d = new Date(autoNow() + Math.max(0, ms | 0));
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) { return ''; }
  }
  // 等待时长：优先用服务端给的「下一次食物次数恢复还剩多少秒」，没有就按 45 分钟周期保守估。
  //   夹在 60 秒~1 小时之间：太短会连着撞 400 超过限制，太长会错过真正恢复的时刻。
  function autoSupplyWaitMs(gu) {
    var eb = (gu && gu.energy_bars) || {};
    var s = Number(eb.food_next_regen_in);
    if (!isFinite(s) || s <= 0) s = Number(eb.food_regen_period) || 2700;
    s = Math.min(3600, Math.max(60, s + 30));
    return s * 1000;
  }
  function autoWaitBegin(code, why, ms) {
    AUTO.waiting = { code: code, why: why, ms: ms | 0, until: autoNow() + (ms | 0) };
    AUTO.step = 'waiting';
    AUTO.note = why;
    renderSafe();
  }
  function autoWaitEnd() {
    AUTO.waiting = null;
    if (AUTO.step === 'waiting') AUTO.step = 'train';
    AUTO.note = '';
    renderSafe();
  }
  // 2026-12-09 Human 实测反馈：「等待期间面板数字不动，看着像死了」。
  //   原因：原实现是 autoSleep(45 分钟) 一口气睡到点，中间不读数、不重渲染，面板停在进入等待那一刻。
  //   做法：把「一口气睡」拆成 60s 分片，每片只读一次 /account/getuser 就地刷新数字。
  //   三条硬约束（不许为了「动」而越界）：
  //     ① 只读：等待态里任何写动作（吃面包/捐 Q1/训练）都不做 —— 那正是等不到东西的原因；
  //     ② 间隔 ≥60s：/account/getuser 有限流，历史上曾把「超过限制」误判成吃面包失败；
  //     ③ 心跳失败（限流/断网/406）不打断等待：退避后把剩下的一次睡完，绝不把「读不到」当成「等不到」。
  var AUTO_WAIT_BEAT_MS = 60000;   // 等待心跳最小间隔（下限，不许更小：限流），见 autoWaitSleep
  async function autoWaitBeat() {
    var t0 = autoNow();
    var gu = null;
    try { gu = await apiGetUser(); } catch (e) {
      return { ok: false, msg: (e && e.message) || autoErrorCode(e) || '读取失败' };
    }
    if (!gu) return { ok: false, msg: '空回包' };
    var bars = gu.energy_bars || {};
    var en = num(bars.energy, null), mx = num(bars.max_energy, null);
    var fl = num(bars.food_limit, null), fm = num(bars.max_food_limit, null);
    var regen = num(bars.food_next_regen_in, null);
    if (en !== null) AUTO.lastEnergy = en;
    if (mx !== null) AUTO.lastMaxEnergy = mx;
    // 面板数字直接就地改快照（不重跑全量 probe：那会多打 4 个接口，还会在日志里写一堆「跳过」）
    try {
      if (state.snapshot) {
        if (en !== null) state.snapshot.energy = en;
        if (mx !== null) state.snapshot.maxEnergy = mx;
        if (fl !== null) state.snapshot.food = fl;
        if (fm !== null) state.snapshot.maxFood = fm;
        state.snapshot.at = t0;   // 「更新于」跟着走，人才看得出来还活着
      }
    } catch (e2) { }
    if (AUTO.waiting) {
      AUTO.waiting.beatAt = t0;
      AUTO.waiting.beats = (AUTO.waiting.beats || 0) + 1;
      AUTO.waiting.energy = en; AUTO.waiting.food = fl;
      AUTO.waiting.regenIn = regen;
    }
    renderSafe();
    return { ok: true, energy: en, food: fl, regenIn: regen };
  }
  // 返回 { ok:true, beats } 或 { ok:false, code:'E_USER_STOP' }（用户中途点停止必须立刻退出等待）
  async function autoWaitSleep(totalMs) {
    var left = Math.max(0, totalMs | 0);
    var beats = 0;
    // 实测口子：AUTO.waitBeatMs 只在调试里改小（默认就是 60000 下限，产品路径不碰它）
    var beatMs = Math.max(200, num(AUTO.waitBeatMs, AUTO_WAIT_BEAT_MS));
    while (left > 0) {
      if (!AUTO.running) return { ok: false, code: 'E_USER_STOP' };
      var slice = Math.min(beatMs, left);
      await autoSleep(slice);
      left -= slice;
      if (left <= 0) break;
      var b = await autoWaitBeat();
      beats++;
      if (!b.ok) {
        log('warn', 'AUTO', '等待心跳失败（' + b.msg + '）：不再重复读，剩余 ' + Math.round(left / 1000) + 's 一次等完');
        await autoSleep(left);
        left = 0;
        break;
      }
      // 日志不必每分钟一条（45 分钟 45 行会刷屏）：面板每片都重渲染，日志每 3 片（约 3 分钟）报一次还可吃次数
      if (beats % 3 === 0) {
        log('info', 'AUTO', '等待中：体力 ' + (b.energy === null ? '?' : b.energy) + '、可吃次数 ' + (b.food === null ? '?' : b.food)
          + '、剩余 ' + Math.round(left / 1000) + 's' + (b.regenIn !== null && b.regenIn > 0 ? '（下次恢复 ' + b.regenIn + 's 后）' : ''));
      }
    }
    return { ok: true, beats: beats };
  }
  // 仓库里还有没有能吃（Q2~Q5）的面包：医疗包耗尽时，只要还有面包，等食物次数回来就能继续练，
  //   所以那种情况也该「等待」而不是「停机」。读不到库存就返回 null（宁可不许等，也不要空等 45 分钟）。
  async function autoBreadCountNow() {
    try {
      var r = await apiRead('/account/inventory', { method: 'GET' });
      var d = (r && r.data) || {};
      var arr = d.food || [];
      var n = 0;
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i] || {};
        var q = Number(it.quality);
        if (q >= 2 && q <= 5) n += Number(it.amount) || 0;
      }
      return n;
    } catch (e) { return null; }
  }

  // 2026-12-06：食物次数/医疗包见底时不要就地躺平；按服务端给的恢复时刻排一次自动续跑。
  async function autoResumeMaybe(code) {
    if (!(cfg.p1 && cfg.p1.autoResume !== false)) return null;
    // 2026-12-08 用户口径：食物次数用完（E_FOOD_SLOTS_ZERO）也是「补给见底」的一种，
    //   而且它是最常见的一种——每 45 分钟才回 1 次（food_regen_period 2700）。
    //   原来这张码表不含它，结果一到「次数用光」就停在那里等人点「开始」；
    //   补上之后按服务端 food_next_regen_in 的 eta 自动续跑，和别的补给见底同一套逻辑。
    if (!/E_(MEDIC_EXHAUSTED|BREAD_EXHAUSTED|SUPPLY_EXHAUSTED|BREAD_EAT_OFF|FOOD_SLOTS_ZERO)/.test(String(code || ''))) return null;
    var waitS = 900;
    try {
      var u = await apiGetUser();
      var fb = (u && u.energy_bars) || {};
      var fr = Number(fb.food_next_regen_in);
      if (isFinite(fr) && fr > 0) waitS = Math.min(3600, Math.max(90, fr + 30));
    } catch (e) { }
    if (!isFinite(waitS) || waitS < 90) waitS = 90;
    log('info', 'AUTO', '补给见底：约 ' + Math.round(waitS / 60) + ' 分钟后自动再跑一轮（等食物次数恢复；不想自动续跑就在设置里关掉）');
    if (AUTO.resumeTimer) clearTimeout(AUTO.resumeTimer);
    AUTO.resumeTimer = setTimeout(function () {
      AUTO.resumeTimer = null;
      if (AUTO.running) return;
      try { log('info', 'AUTO', '自动续跑：到点了，再试一轮'); autoToggle(); } catch (e) { }
    }, waitS * 1000);
    return waitS;
  }

  // 停止：唯一收口。code 空表示正常跑完。
  // 2026-12-07 Human：「406 时脚本能否提醒我」——能：面板红框闪 + 标题前缀 + 提示音，过码后自动消掉
  function eclBeep() {
    try {
      var AC = W.AudioContext || W.webkitAudioContext;
      if (!AC) return;
      if (!eclBeep.ctx) eclBeep.ctx = new AC();
      var ctx = eclBeep.ctx;
      var t0 = ctx.currentTime;
      [880, 660, 880].forEach(function (f, i) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = f; o.type = 'sine';
        g.gain.setValueAtTime(0.0001, t0 + i * 0.18);
        g.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.18 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.18 + 0.16);
        o.connect(g); g.connect(ctx.destination);
        o.start(t0 + i * 0.18); o.stop(t0 + i * 0.18 + 0.18);
      });
    } catch (e) { }
  }
  // 2026-12-07 Human：报警要闪（能看见），但用户点「我知道了」就停闪，原因继续留在面板上。
  function alertAckStop() {
    try {
      if (el.root) el.root.classList.remove('ecl-alerting');
      if (state._titleBase) { document.title = state._titleBase; state._titleBase = ''; }
      log('info', '面板', '报警已确认：闪烁停止（问题还在：' + (state.pauseReason || '需要你手动处理一次人机验证') + '）');
      renderSafe();
    } catch (e) { }
  }
  function eclAlert406(msg) {
    try { state.need406 = true; state.need406at = Date.now(); } catch (e) { }
    try { if (el.root) el.root.classList.add('ecl-alerting'); } catch (e) { }
    try { if (!state._titleBase) state._titleBase = String(document.title || ''); document.title = '⚠ 要过人机验证 · ' + state._titleBase; } catch (e) { }
    try { eclBeep(); } catch (e) { }
    log('warn', 'AUTO', '需要你手动过一次人机验证（406）：' + (msg || '') + ' —— 面板已亮红，点「过验证（勾一下）」或「我已过验证 · 继续」');
  }
  function eclAlert406Clear() {
    try {
      if (!state.need406) return;
      state.need406 = false;
      if (el.root) el.root.classList.remove('ecl-alerting');
      if (state._titleBase) { document.title = state._titleBase; state._titleBase = ''; }
    } catch (e) { }
  }
  // 2026-12-07 Human：停下来的原因要让人看得懂、能自己处理完再点「开始」。
  // 表里每条 = [因为什么停, 怎么解决]；命中不了的按 note 关键词兜底，最后才是通用提示。
  var STOP_WHY = {
    E_ANTIBOT_406: ['账号触发人机验证（406），服务端拒绝一切写请求', '点面板红条上的「过验证（勾一下）」，或在游戏页面手动过一次 hCaptcha，然后点「开始」继续'],
    E_PAUSED: ['遇到需要人工介入的风控状态，已自动暂停', '按面板红条提示处理（多半是验证码或 IP 被拦），然后点「开始」'],
    E_TOKEN_EXPIRED_401: ['登录凭证过期了（401）', '刷新这个网页、重新登录游戏，再点「开始」'],
    E_FORBIDDEN_403: ['服务端拒绝访问（403），通常是这个出口 IP 被游戏拉黑了', '换个节点再刷新页面；脚本也会自己尝试换节点'],
    E_RATE_LIMITED_429: ['请求太密被限流（429）', '等 1–2 分钟再点「开始」，脚本本身有退避'],
    E_GOLD_MODE_ON: ['切到了赚金币模式，练级模式按「二选一」自动让位', '把赚金币页的开关关掉，再点「开始」练级'],
    E_GOLD_MODE_ONLY: ['当前是赚金币模式：只算快递/机票，不训练', '切回练级模式再点「开始」'],
    E_LOGIN_REQUIRED: ['这个网页没有登录态（脚本不代登录）', '先在这个网页登录游戏，再点「开始」'],
    E_NO_ENERGY_BARS: ['服务端回包缺 energy_bars，判不出体力上限', '刷新页面重进再点「开始」；连着出现就「日志 → 导出」发我'],
    E_ALLOC_MANUAL: ['设置里选了「自己加点（点数留着）」，脚本不投点', '这不是故障：你自己加点，或把属性点下拉改回某一项让脚本投'],
    E_ALLOC_UNVERIFIED: ['属性点投下去后回读不到结果', '刷新页面重进再点「开始」；或在设置里改成「自己加点」'],
    E_ALLOC_POINTS_UNKNOWN: ['回包没给未分配点数，判不出要不要投', '刷新页面重进再点「开始」'],
    E_ALLOC_CAP_UNKNOWN: ['投点前读不到体力上限，没敢投', '刷新页面重进再点「开始」'],
    E_LIVE_NOT_IMPLEMENTED: ['当前构建没开真实写入（只读模式）', '设置里打开「真实写入」，再点「开始」'],
    E_WRITE_SOFT_CAP: ['本轮写次数到了软上限（防止过早撞 406）', '等一会儿或过完验证再点「开始」'],
    E_WRITE_BUDGET_REACHED: ['本轮写预算用完', '点「开始」再来一轮（脚本也会自己排续跑）'],
    E_WRITE_FAILURE_LIMIT: ['连续写失败太多，主动停手', '看前面的 err 日志定位；修好再点「开始」'],
    E_MEDIC_EXHAUSTED: ['补给用完：面包吃完，医疗包也没有（医疗包市场买不到，只能掉落/兑换码）', '等食物次数自然恢复（每 45 分钟 +1），或把「吃面包顺序」放宽到有货的档位；勾上「使用肾上腺素」可以立刻重置次数'],
    E_BREAD_EXHAUSTED: ['补给耗尽：设置里选的那几档面包吃完了，医疗包也没有', '打开「面包自动购买」、或把「买面包档位」放宽；也可勾「使用肾上腺素」重置次数'],
    E_SUPPLY_EXHAUSTED: ['补给耗尽：面包和医疗包都没了', '同上：买面包 / 放宽档位 / 用肾上腺素重置次数 / 等自然恢复'],
    E_REFILL_FAILED: ['补能没成功（吃了也没把体力顶上去）', '看日志里「补能」那几行，多半是档位或开关问题，改完再点「开始」'],
    E_BREAD_EAT_OFF: ['吃面包这条链是关着的，体力见底也不会吃', '设置里打开「体力不足就吃」'],
    E_MEDIC_OFF: ['设置里取消了「使用医疗包」', '想用就勾上「使用医疗包」；不想用就保持关闭，脚本只靠面包与自然恢复'],
    E_FOOD_SLOTS_ZERO: ['今天能吃的次数用完了（每 45 分钟才回 1 次）', '勾上「使用肾上腺素」可立刻重置次数；或者不用管——开着「自动续跑」时脚本会照服务端的下一次恢复时刻自己再来一轮'],
    E_BREAD_NO_EDIBLE_IN_RANGE: ['设置里那几档面包库存都是 0', '放宽「吃面包顺序」的档位，或在「购买用来吃的面包」里换档'],
    E_BREAD_GAP_TOO_SMALL: ['体力缺口太小，按规则不值得吃一口', '正常现象：等体力掉下去自然会吃；想更积极就把「吃面包顺序」往下放'],
    E_MAX_LEVEL: ['到等级上限了，服务端不再给经验', '不是故障，可以停在这里；等上限放开或换号'],
    E_COURIER_NO_ENERGY: ['体力不够走完这单快递，接单之前就停了', '先攒体力或吃面包（Q1 每段要 40% 上限体力）；也可以把机票档位换成更高档（更省体力，费钱）'],
    E_NO_ENERGY_SERVER: ['服务端说「您没有足够的能量来执行此操作」：这一轮补给没跟上（面包吃完/没买到/次数用完），不是断网', '看上面「补给/补货」那几行：买面包被拒的原因是什么（币不够、P2 闸门、市场没货）；改好再点「开始」，或等食物次数自然恢复'],
    E_NET_ERROR: ['网络/代理断了，请求没到服务器', '检查 VPN/代理通不通，刷新页面再点「开始」'],
    E_MASTER_OFF: ['总开关还没打开：脚本自己把关，一个请求都不发（跟 VPN/网络没关系）', '先把面板顶上的「全自动」总开关拨开，再点「开始」'],
    E_FETCH_BLOCKED: ['这一条接口被浏览器拦下了：服务端报错（5xx）时没带跨域头，浏览器一律只显示 Failed to fetch（跟 VPN 通不通无关）', '看「日志」里前一条 warn 是哪个路径；同一条路径连续失败就先别点开始、刷新页面等几分钟；出口 IP 自检是通的就不用动节点'],
    E_UI_NO_REQUEST: ['点页面按钮没发出请求，退回接口也没成功', '刷新页面重进再点「开始」；反复出现就导出日志发我'],
    E_UI_NO_BUTTON: ['页面上找不到对应按钮（页面结构可能变了）', '刷新页面重进；仍不行就导出日志发我'],
    E_STOPPED_BY_USER: ['你自己点的停止', '点「开始」就继续'],
    E_RESTOCK_ERR: ['自动补货这一步报错了', '看「补货」相关日志；钱/币不够就先换汇或攒金币，再点「开始」'],
    E_Q1_BUY_FAILED: ['补捐面包的 Q1 没买到（币不够或市场没货）', '攒点金币/当地币，或等市场有挂单再点「开始」'],
    E_FX_BUY_FAILED: ['金币换当地币失败（余额或盘口不够）', '攒金币或稍后重试；脚本会按余额缩量重试一次'],
    E_SUPPLY_QTY_UNKNOWN: ['库存形状判不出，没敢发写请求', '刷新页面重进；仍不行就导出日志发我'],
    E_API_418: ['服务端返回 418（被识别成机器人）', '换节点、过验证后再点「开始」'],
    E_TRAVEL_REFUSED: ['飞行被拒（多半是票不够或目的地不可去）', '在赚金币/练级页先算一次机票，或换目的地'],
    E_EXPORT_OFF: ['自动导出排查包已关闭（这是正常提示，不是故障）', '要文件就点「日志 → 导出」']
  };
  // 没有专门条目时的关键词兜底：返回 null 表示交给通用提示。
  function stopWhyGuess(code, note) {
    var t = String(code || '') + ' ' + String(note || '');
    if (/406|anti-?bot|antib|hcaptcha|验证|validation required|captcha/i.test(t)) return STOP_WHY.E_ANTIBOT_406;
    if (/401|unauthor|登录|凭证/i.test(t)) return STOP_WHY.E_TOKEN_EXPIRED_401;
    if (/403|IP is blocked|forbidden/i.test(t)) return STOP_WHY.E_FORBIDDEN_403;
    if (/429|too many|限流/i.test(t)) return STOP_WHY.E_RATE_LIMITED_429;
    if (/能量用完|体力用完|food_limit|没有医疗包|医疗包 0/i.test(t)) return STOP_WHY.E_MEDIC_EXHAUSTED;
    if (/面包|补给|supply|bread/i.test(t)) return STOP_WHY.E_BREAD_EXHAUSTED;
    if (/network|fetch|ECONN|Failed to fetch|timeout|超时/i.test(t)) return STOP_WHY.E_NET_ERROR;
    if (/金币|当地币|换汇|currency/i.test(t)) return STOP_WHY.E_FX_BUY_FAILED;
    if (/max.?level|等级上限/i.test(t)) return STOP_WHY.E_MAX_LEVEL;
    return null;
  }
  // 返回 { why, fix }：why = 因为什么停，fix = 用户能自己做的那一步。
  function stopHumanWhy(code, note) {
    var c = String(code || '');
    var hit = STOP_WHY[c] || stopWhyGuess(c, note);
    if (hit) return { why: hit[0], fix: hit[1] };
    var n = String(note || '').trim();
    if (n && !/^E_/.test(n)) return { why: n, fix: '按上面这句去处理（多半是补给或设置有冲突），改完点「开始」再来一轮' };
    return { why: '服务端返回了脚本没识别的错误' + (c ? '（' + c + '）' : ''), fix: '「日志 → 导出」把这轮的 txt 发我，我按代码定位' };
  }
  // 2026-12-09 真机实测（账号 #65303）：练到第 37 次触发 406，脚本当时只能停下来等人点。
  // 站点自己的 hCaptcha 就是 invisible 模式（登录页也是靠 hcaptcha.execute() 拿 token），
  // 所以无人值守时没必要等人：先试一次自动过，成功就把这一轮的 406 抹掉继续跑到没有体力为止。
  // 每轮最多 2 次（AUTO.heal406），仍然失败才退回「人工点红条」的老路径；要彻底关掉把 cfg.p1.antibotAuto 设 false。
  async function autoAntibotHeal(tag) {
    if (cfg.p1 && cfg.p1.antibotAuto === false) return { ok: false, code: 'E_ANTIBOT_AUTO_OFF' };
    if ((AUTO.heal406 || 0) >= 2) return { ok: false, code: 'E_ANTIBOT_AUTO_CAP' };
    AUTO.heal406 = (AUTO.heal406 || 0) + 1;
    log('warn', 'AUTO', '触发 406（' + (tag || '') + '）：先试自动过验证（第 ' + AUTO.heal406 + '/2 次）…');
    var ab = null;
    try { ab = await antibotOpen(); } catch (e) { ab = { ok: false, code: 'E_ANTIBOT_ERR', note: (e && e.message) || '' }; }
    if (ab && ab.ok) {
      log('ok', 'AUTO', '自动过验证成功（' + (ab.code || 'E_HC_AUTO') + '）：继续跑，不用人点');
      try { eclAlert406Clear(); } catch (e2) { }
      return { ok: true, code: ab.code || 'E_HC_AUTO' };
    }
    log('warn', 'AUTO', '自动过验证没成功（' + ((ab && (ab.code || ab.note)) || 'unknown') + '）：退回人工点红条');
    return ab || { ok: false, code: 'E_ANTIBOT_FAIL' };
  }

  function autoStop(code, note) {
    AUTO.running = false;
    // 2026-12-06：跑完必须把快照置空再巡检一次，否则面板会一直显示开跑前的等级/体力/金币
    try {
      state.snapshot = null;
      setTimeout(function () { try { probe('auto-stop-refresh').catch(function () { }); } catch (e) { } }, 1200);
      scheduleRender();
    } catch (e) { }
    AUTO.code = code || '';
    AUTO.step = code ? 'stopped' : 'done';
    if (note) AUTO.note = note;
    if (AUTO.timer) { clearTimeout(AUTO.timer); AUTO.timer = null; }
    if (code) {
      var sr = stopHumanWhy(code, note);
      log('err', 'AUTO', '已停止：' + sr.why);
      log('warn', 'AUTO', '怎么办：' + sr.fix);
      log('info', 'AUTO', '停止代码 ' + code + (note ? '　' + note : ''));
    }
    else {
      var sr2 = AUTO.lastSoftStop ? (STOP_WHY[AUTO.lastSoftStop] || null) : null;
      log('ok', 'AUTO', '全流程跑完' + (note ? '：' + note : ''));
      if (sr2) { log('warn', 'AUTO', '本轮是补给见底收的尾：' + sr2[0]); log('info', 'AUTO', '怎么办：' + sr2[1]); }
    }
    try {
      var is406 = /E_ANTIBOT_406|Anti-?bot|406|验证码|hcaptcha/i.test(String(code || '') + ' ' + String(note || ''));
      if (is406) eclAlert406(String(note || code || ''));
      else eclAlert406Clear();
    } catch (e406) { }
    try {
      var effCode = String(code || (AUTO.lastSoftStop || ''));
      if (!effCode && /能量用完|没有医疗包|食物次数|food_limit/.test(String(note || ''))) effCode = 'E_MEDIC_EXHAUSTED';
      autoResumeMaybe(effCode).catch(function () { });
    } catch (e) { }
    // 收尾刷新快照：让面板数字跟真值同步（本轮 Lv8→Lv10 就因为没刷新一直显示旧值）
    try { probe('auto-end').catch(function () {}); } catch (e) { log('warn', 'AUTO', '收尾刷新快照失败：' + (e && e.message ? e.message : e)); }
    renderSafe();
    return { ok: !code, code: code || '', note: note || '' };
  }

  // 只读「已经登录好的页面」里的会话凭证：sessionStorage 优先，其次 localStorage。不发任何请求。
  // 凭证键是 eclesiar_auth（bundle 写点 index-TaM4Fto2.js@836741）；
  // eclesiar_auth_storage 的值是字符串 "session"，只是「本标签用不用自己那份 sessionStorage 副本」
  // 的标记位，解析它永远拿不到 bearer —— 兜底必须读 eclesiar_auth。
  /* #145 凭证键 */
  function autoSessionBearer() {
    var raw = null, from = '';
    try {
      raw = W.sessionStorage ? W.sessionStorage.getItem('eclesiar_auth') : null;
      if (raw) from = 'session';
    } catch (e) {}
    if (!raw) {
      try {
        raw = W.localStorage ? W.localStorage.getItem('eclesiar_auth') : null;
        if (raw) from = 'local';
      } catch (e) {}
    }
    if (!raw) return { ok: false, from: '', bearer: '' };
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    // 标记位形如 "session"：JSON.parse 出来是字符串，不是对象，一律当没凭证（不当 token 用）
    if (obj && typeof obj !== 'object') obj = null;
    var b = obj && typeof obj.bearer === 'string' ? obj.bearer.trim() : '';
    if (!b) return { ok: false, from: from, bearer: '' };
    return { ok: true, from: from, bearer: b };
  }

  // getuser 的 energy_bars 是三个上限的唯一来源，一律现读，代码里不写死。
  // 兼容两处写法：energy_bars.remaining_daily_item_usage / daily_item_usage_limit（真回包实测有），
  // 以及顶层 dailyItemUsage{remaining,limit}（交接档案 :101 记的就是这个形状）。两处都有时优先顶层。
  function autoBars(data) {
    var b = (data && data.energy_bars) || null;
    if (!b) return null;
    var e = Number(b.energy); if (!isFinite(e)) return null;
    var du = (data && data.dailyItemUsage) || null;
    var left = du && du.remaining != null ? Number(du.remaining) : Number(b.remaining_daily_item_usage);
    var lim = du && du.limit != null ? Number(du.limit) : Number(b.daily_item_usage_limit);
    return {
      energy: e,
      maxEnergy: Number(b.max_energy),
      foodLimit: Number(b.food_limit),
      foodLimitMax: Number(b.max_food_limit),
      itemLeft: left,
      itemMax: lim,
      itemSrc: du && du.remaining != null ? 'dailyItemUsage' : 'energy_bars'
    };
  }

  // 库存数量：形状未知时返回 null（判不出来），绝不当成 0 —— 当 0 会误停。
  // 数量字段三种都认：available（唯一见过的真样本字段在 overview.donation_options）、amount、quantity、count。
  function autoCountItem(inv, itemid) {
    if (!inv) return null;
    var keys = ['id', 'itemid', 'item_id'];
    function num(o) {
      var src = null;
      if (o && o.available != null) src = o.available;
      else if (o && o.amount != null) src = o.amount;
      else if (o && o.quantity != null) src = o.quantity;
      else if (o && o.count != null) src = o.count;
      var n = Number(src);
      return isFinite(n) ? n : null;
    }
    if (Array.isArray(inv)) {
      var seen = false;
      for (var i = 0; i < inv.length; i++) {
        var o = inv[i]; if (!o) continue;
        for (var k = 0; k < keys.length; k++) {
          if (Number(o[keys[k]]) === Number(itemid)) {
            seen = true;
            var n = num(o);
            if (n != null) return n;
          }
        }
      }
      return seen ? null : 0;
    }
    if (typeof inv === 'object') {
      if (inv[itemid] != null && !isNaN(Number(inv[itemid]))) return Number(inv[itemid]);
      if (Array.isArray(inv.items)) return autoCountItem(inv.items, itemid);
      return null;
    }
    return null;
  }

  // #147 补给真源：GET /account/inventory 回包的 food[] 与 consumables[]（另兼容 items[]）按 item_id 合并。
  // 数量字段是 amount（真网 16:50 实测 data.food = [{item_id 6, amount 2}, {item_id 5, amount 20}]）；
  // consumables 里出现裸 id（49/54/55/56/57/58）时按「出现一次 = 1 个」计。
  // 「不在表里」= 数量 0 —— 这是服务端在说没有，不是「判不出」；据此试发写请求是纯损失（真网 15:46 复现过）。
  // 三个数组一个都不在 ⇒ known=false（整张表判不出），调用方必须停手，不许把它当 0。
  function autoSupplyTable(inv) {
    var lists = [];
    var known = false;
    if (Array.isArray(inv)) { lists.push(inv); known = true; }
    else if (inv && typeof inv === 'object') {
      if (Array.isArray(inv.food)) { lists.push(inv.food); known = true; }
      if (Array.isArray(inv.consumables)) { lists.push(inv.consumables); known = true; }
      if (Array.isArray(inv.items)) { lists.push(inv.items); known = true; }
      // 2026-12-05：机票在 data.tickets 下（item_id 14 / amount 3 真样本），不进这张表就算「0 张」——假零
      if (Array.isArray(inv.tickets)) { lists.push(inv.tickets); known = true; }
    }
    var qty = {};
    function idOf(o) {
      if (o == null) return null;
      if (typeof o === 'number' || typeof o === 'string') { var n0 = Number(o); return isFinite(n0) ? n0 : null; }
      var ks = ['item_id', 'itemid', 'id'];
      for (var i = 0; i < ks.length; i++) {
        if (o[ks[i]] != null && isFinite(Number(o[ks[i]]))) return Number(o[ks[i]]);
      }
      return null;
    }
    function qOf(o) {
      if (o == null || typeof o !== 'object') return 1; // 裸 id 出现一次 = 1 个
      var ks = ['amount', 'available', 'quantity', 'count', 'qty'];
      for (var i = 0; i < ks.length; i++) {
        if (o[ks[i]] != null && isFinite(Number(o[ks[i]]))) return Number(o[ks[i]]);
      }
      return null;
    }
    for (var i = 0; i < lists.length; i++) {
      var arr = lists[i];
      for (var j = 0; j < arr.length; j++) {
        var o = arr[j];
        var id = idOf(o);
        if (id == null) continue;
        var q = qOf(o);
        if (q == null) { known = false; continue; } // 有 id 读不出量 ⇒ 这张表不可信
        qty[String(id)] = (qty[String(id)] || 0) + q;
      }
    }
    return { known: known, qty: qty };
  }
  // 数量；「不在表里」= 0；整张表判不出 = null（调用方必须停手，不许当 0）。
  function autoSupplyCount(inv, itemid) {
    var t = autoSupplyTable(inv);
    if (!t || !t.known) return null;
    var v = t.qty[String(Number(itemid))];
    return (v == null) ? 0 : Number(v);
  }

  // ───────────── #41 面包开关：档位推导 / 区间 / 顺序 / 吃不吃 / 买不买 ─────────────
  // 事实分级（产物里逐条并列，不合并）：
  //   CODE_READABLE —— 代码里能读出来的：itemid = 品质 + 1（Q1→2 / Q4→5 / Q5→6 三个已知点同构）、
  //                   Q5=+50 与 Q4=+40（真回包 description 原文）、区间与顺序的取值域、买请求形状。
  //   HUMAN_STATED  —— Human 2026-12-04 口述：波兰体力上限 600 / 其他 400 会随攻城变动、
  //                   「Q1 面包只做训练捐赠，不当补能」、面包没了先不自动买。
  // 读配置：老账号没存过 bread 键时 loadCfg 的 deepAssign 会补上默认值，这里再兜一层空对象。
  // 2026-12-07 Human：医疗包开关放在 cfg.p1.useMedic（不是 bread 子对象），统一从这里读
  function medicUseOn() { return !(cfg && cfg.p1 && cfg.p1.useMedic === false); }
  // 2026-12-07 Human：肾上腺素＝重置每日「食物使用次数」（item 49），独立开关；默认勾上
  function adrenUseOn() { return !(cfg && cfg.p1 && cfg.p1.useAdren === false); }
  function breadCfg() {
    var b = (cfg && cfg.p1 && cfg.p1.bread) || {};
    return b && typeof b === 'object' ? b : {};
  }
  // itemid = 品质 + 1：只接受 Q1..Q5 的整数，越域返回 null（不夹边界）
  function breadItemId(q) {
    var n = Number(q);
    if (!isFinite(n) || Math.floor(n) !== n || n < 1 || n > 5) return null;
    var id = n + (AUTO.BREAD_ITEMID_BASE || 1);
    return (id >= 2 && id <= 6) ? id : null;
  }
  // 吃一个回多少体力；Q1 在表里故意缺席 ⇒ null（UNKNOWN，不许外推成 10）
  function breadEnergyOf(q) {
    var v = AUTO.BREAD_ENERGY_DECLARED[Number(q)];
    return (v == null) ? null : Number(v);
  }
  // 区间校验：越域 / 非整数 一律报码，不夹边界。
  // 13:04 起「反向区间」是合法配置：方向即吃法优先级（5→3 先吃 Q5；3→5 先吃 Q3；5→5 只吃 Q5）
  //   ⇒ 不再报 E_BREAD_RANGE_REVERSED（该码已于本版删除，删除理由见 REPORT.md「本轮删除的判据清单」）
  function breadRange(bc) {
    var a = Number(bc.breadQMin), b = Number(bc.breadQMax);
    if (!isFinite(a) || !isFinite(b)) return { ok: false, code: 'E_BREAD_Q_DOMAIN', note: '区间不是数字（breadQMin=' + bc.breadQMin + ', breadQMax=' + bc.breadQMax + '）' };
    if (a < 1 || a > 5 || b < 1 || b > 5) return { ok: false, code: 'E_BREAD_Q_DOMAIN', note: '区间越出 Q1–Q5（[' + a + ',' + b + ']）' };
    if (Math.floor(a) !== a || Math.floor(b) !== b) return { ok: false, code: 'E_BREAD_Q_DOMAIN', note: '区间不是整数（[' + a + ',' + b + ']）' };
    return { ok: true, lo: a, hi: b, desc: a > b, single: a === b };
  }
  // 区间内有货的档位，**按区间方向排出的优先级顺序**（不再有独立顺序开关）：
  //   5→3 先 Q5、再 Q4、最后 Q3；3→5 先 Q3、再 Q4、最后 Q5；5→5 只 Q5
  //   Q1 只有在 allowQ1AsEnergy 显式放行后才进链（Human 11:57「Q1 只做训练捐献、不当补能」）
  function breadCandidates(inv, bc) {
    var r = breadRange(bc);
    if (!r.ok) return { ok: false, code: r.code, note: r.note };
    var qs = [];
    var step = r.desc ? -1 : 1;
    var q = r.lo;
    for (;;) {
      if (q !== 1 || bc.allowQ1AsEnergy === true) {
        var id = breadItemId(q);
        if (id != null) {
          var n = autoSupplyCount(inv, id);
          if (n == null) return { ok: false, code: 'E_BREAD_STOCK_UNKNOWN', note: '库存形状判不出（food / consumables / items 三张表都不在回包里）' };
          if (n > 0) qs.push({ q: q, itemid: id, n: n, energy: breadEnergyOf(q) });
        }
      }
      if (q === r.hi) break;
      q += step;
    }
    return { ok: true, lo: r.lo, hi: r.hi, desc: r.desc, priority: r.desc ? 'low-to-high-by-range' : 'high-to-low-by-range', qs: qs, rangeTotal: qs.reduce(function (x, y) { return x + y.n; }, 0) };
  }
  // 吃不吃：① 开关 ② 上限口径必须是当次读数 ③ 缺口规则。三关任一不过就给具名码。
  function breadEatPlan(bars, bc, inv) {
    if (bc && bc.enabled === false) return { ok: false, eat: false, code: 'E_BREAD_EAT_OFF', silent: true, note: '总开关 enabled=false：吃面包整链关闭，与 eatWhenNoEnergy 分开关（关总开关时其余档位表一律不读）' };
    if (!bc || bc.eatWhenNoEnergy !== true) return { ok: false, eat: false, code: 'E_BREAD_EAT_OFF', silent: true, note: '吃面包开关关闭：整条吃链短路，不发 recoverhealth、不读面包档位、不写日志' };
    if (String(bc.energyCapSource) !== 'READING') return { ok: false, eat: false, code: 'E_BREAD_ENERGY_CAP_CONSTANT', note: '体力上限口径不是 READING（当前 ' + bc.energyCapSource + '）：上限只许对当次读数的 max_energy 判' };
    var maxE = (bars && isFinite(bars.maxEnergy)) ? bars.maxEnergy : null;
    var energy = (bars && isFinite(bars.energy)) ? bars.energy : null;
    if (maxE == null || energy == null) return { ok: false, eat: false, code: 'E_BREAD_ENERGY_CAP_UNKNOWN', note: '当次读数缺 energy 或 max_energy，缺口判不出' };
    var gap = maxE - energy;
    if (gap <= 0) return { ok: true, eat: false, code: 'E_BREAD_NO_GAP', gap: gap, maxEnergy: maxE, energy: energy, note: '体力已在上限（' + energy + '/' + maxE + '）' };
    // Human 2026-12-05：「缺口规则」不该让用户选 —— 默认就是练到体力 <10（做不了下一次训练）才吃。
    // 阈值来源：单次训练耗能 energy_cost（实测 10，见 HANDOFF §2.1）；配置可改，界面不给。
    var eatBelow = Number(bc.eatBelowEnergy);
    if (!isFinite(eatBelow) || eatBelow <= 0) eatBelow = 10;
    if (energy >= eatBelow) {
      return { ok: true, eat: false, code: 'E_BREAD_ENERGY_ABOVE_THRESHOLD', gap: gap, energy: energy, threshold: eatBelow, maxEnergy: maxE, note: '体力 ' + energy + ' ≥ ' + eatBelow + '：还能继续练，先不吃' };
    }
    var cand = breadCandidates(inv, bc);
    if (!cand.ok) return { ok: false, eat: false, code: cand.code, note: cand.note };
    // 2026-12-08 用户口径（原文：「具体吃Q几的面包、用Q几的机票，这些全是以用户在设置内手填为准，
    //   你不能擅自决定用户吃的和用的」）：只按区间方向取第一档有货的（5→3 就是先 Q5），
    //   不再按缺口大小自动降档。这一档回能比缺口大时会溢出上限——日志里说清楚，档位仍然照用户填的走。
    var rule = 'BELOW_THRESHOLD';
    if (cand.rangeTotal === 0) {
      return { ok: true, eat: false, code: 'E_BREAD_NO_EDIBLE_IN_RANGE', gap: gap, qs: cand.qs, range: [cand.lo, cand.hi], rangeTotal: 0, rule: rule, note: '区间 [' + cand.lo + ',' + cand.hi + '] 内一份可吃的都没有（吃哪档由你在设置里填的区间决定，脚本不会自己换档去买）' };
    }
    var pick = cand.qs.length ? cand.qs[0] : null;
    if (!pick) {
      return { ok: true, eat: false, code: 'E_BREAD_NO_EDIBLE_IN_RANGE', gap: gap, qs: cand.qs, range: [cand.lo, cand.hi], rangeTotal: cand.rangeTotal, rule: rule, note: '区间 [' + cand.lo + ',' + cand.hi + '] 内当下没有库存' };
    }
    var overflow = (pick.energy != null) ? Math.max(0, Number(pick.energy) - gap) : 0;
    return { ok: true, eat: true, pick: pick, qs: cand.qs, gap: gap, overflow: overflow, maxEnergy: maxE, energy: energy, range: [cand.lo, cand.hi], rangeTotal: cand.rangeTotal, rule: rule, priority: cand.priority, note: overflow > 0 ? ('按你填的顺序吃 Q' + pick.q + '：回 ' + pick.energy + '，缺口只有 ' + gap + '，多出的 ' + overflow + ' 会溢出上限（想省就改设置里的区间）') : '' };
  }
  // 买不买：只在「区间内可吃份数 = 0」时被调用。三停手：市场无货 / 货币不足 / 面包耗尽（面包耗尽由调用方判）。
  // ctx = { buyQStock(null=未读), offerPrice(null=未读), walletKeys:{gold,local}, failStreak }
  // 买哪几档：buyQList 优先（'5,4,3' → [5,4,3]），空则回落 buyQ 单档。越域/非数字整条丢弃。
  function breadBuyQs(bc) {
    var out = [];
    var raw = String((bc && bc.buyQList) || '');
    var parts = raw.split(/[,\s→]+/);
    for (var i = 0; i < parts.length; i++) {
      var v = Number(parts[i]);
      if (isFinite(v) && Math.floor(v) === v && v >= 1 && v <= 5 && out.indexOf(v) < 0) out.push(v);
    }
    if (out.length === 0) {
      var s = Number(bc && bc.buyQ);
      if (isFinite(s) && Math.floor(s) === s && s >= 1 && s <= 5) out.push(s);
    }
    return out;
  }
  function breadBuyPlan(bc, ctx) {
    ctx = ctx || {};
    if (!bc || bc.breadBuyWhenEmpty !== true) return { ok: true, buy: false, code: 'E_BREAD_BUY_OFF', note: '面包没了也不自动买（breadBuyWhenEmpty=false），按钮留给人' };
    var qlist = breadBuyQs(bc);
    var q = qlist[0];
    if (!isFinite(q) || Math.floor(q) !== q || q < 1 || q > 5) return { ok: false, buy: false, code: 'E_BREAD_BUY_Q_INVALID', note: 'buyQ 越出 Q1–Q5 或不是整数（' + bc.buyQ + '）' };
    if (q === 1 && bc.buyQ1AfterTrain !== true) return { ok: false, buy: false, code: 'E_BREAD_BUY_Q1_NEEDS_SWITCH', note: '要买 Q1 必须先把 buyQ1AfterTrain 打开' };
    var src = String(bc.buySource);
    if (src !== 'LOCAL' && src !== 'TRAVEL') return { ok: false, buy: false, code: 'E_BREAD_SCOPE_CREEP', note: 'buySource 只有 LOCAL / TRAVEL（当前 ' + src + '）；朋友插件只能看价，没有插件购买分支' };
    var cap = Number(bc.maxBuyFeedbackFailures);
    if (!isFinite(cap) || Math.floor(cap) !== cap || cap < 1 || cap > 10) return { ok: false, buy: false, code: 'E_BREAD_BUY_FEEDBACK_CAP_INVALID', note: 'maxBuyFeedbackFailures 只许 1..10（当前 ' + bc.maxBuyFeedbackFailures + '）' };
    var streak = Number(ctx.failStreak);
    if (isFinite(streak) && streak >= cap) return { ok: false, buy: false, code: 'E_BREAD_BUY_GIVE_UP', note: '连续买失败已到上限 ' + cap + '，停手等人工' };
    if (ctx.buyQStock === 0) return { ok: true, buy: false, code: 'E_BREAD_MARKET_NO_STOCK', note: '市场 Q' + q + ' 当前无货，停手不重试', nextProbe: '过一轮再读 POST /market/get（countryid=本国, type=food, quality=' + q + '），有货了再判' };
    if (ctx.buyQStock == null) return { ok: true, buy: false, code: 'E_BREAD_MARKET_STOCK_UNKNOWN', note: '还没读到市场挂单，判不出有没有货', nextProbe: '读口是 POST /market/get（form countryid/type=food/quality/limit），不是 /market/get/sell' };
    var price = (ctx.offerPrice == null) ? null : Number(ctx.offerPrice);
    if (price == null || !isFinite(price)) return { ok: true, buy: false, code: 'E_BREAD_BUY_PRICE_UNKNOWN', note: '挂单单价没读到，不算总价', nextProbe: '读 offers[0].value 与 currency.id（黄金 wallet[1]、国家币 wallet[17]，分开判不折算）' };
    var w = ctx.walletKeys || {};
    // 币种选择（两项新控件在这里生效）：
    //   allowUseExistingNationalCurrency=true  ⇒ 账号里已有当地货币且够付这一单，就先用它（只换差额 ⇒ 省黄金）
    //   =false                                ⇒ 一律走黄金（= 全额兑换，多花黄金的一侧）
    var useLocalFirst = (bc.allowUseExistingNationalCurrency === true);
    var localHave = Number(w.local);
    var unit = price * 1;
    var useLocal = useLocalFirst && isFinite(localHave) && localHave >= unit;
    var curKey = useLocal ? 'local' : 'gold';
    var have = Number(w[curKey]);
    if (!isFinite(have)) return { ok: true, buy: false, code: 'E_BREAD_CURRENCY_UNKNOWN', note: '钱包键位没读到（gold=wallet[1]、local=wallet[17]，键位映射属 ASSUMED_UNVERIFIED）', nextProbe: '确认 /account/getuser 的 wallet 数组 id 与 name 后再判余额' };
    // 2026-12-06 Human：预留额度语义改了 —— 留空＝有多少用多少（不再当「没授权」）；只有明确填 0 才是「不用金币」。
    var capRaw2 = bc.goldSpendCap;
    var capEmpty2 = (capRaw2 == null || String(capRaw2).trim() === '');
    if (curKey === 'gold' && !capEmpty2 && Number(capRaw2) === 0) {
      return {
        ok: false, buy: false, code: 'E_BREAD_GOLD_CAP_NOT_AUTHORIZED',
        need: unit, currency: 'gold',
        note: '采购预算填 0＝这一轮不用金币（留空才是「有多少用多少」）',
        defaultBehaviorRef: '#45 budget-limits.json',
        nextProbe: '#45 给出 goldSpendCap 授权值后再放开这一单'
      };
    }
    if (curKey === 'gold' && !capEmpty2 && isFinite(Number(capRaw2)) && Number(capRaw2) > 0 && unit > Number(capRaw2)) {
      return { ok: false, buy: false, code: 'E_BREAD_GOLD_CAP_EXCEEDED', need: unit, cap: Number(bc.goldSpendCap), note: '这一单要 ' + unit + ' 黄金，超过已授权额度 ' + bc.goldSpendCap };
    }
    var need = unit;
    if (have < need) return { ok: false, buy: false, code: 'E_BREAD_CURRENCY_SHORT', note: (curKey === 'local' ? '当地货币 ' : '黄金 ') + have + ' < 单价 ' + price + '，货币不足，停手不重试' };
    // 走到这里说明「该买、有货、够钱」——计划体交回调用方，真下单在 breadRestockOnce（2026-12-09 起已接通）
    return {
      ok: true, buy: true, wouldBuy: true,
      itemId: breadItemId(q), q: q, source: src, amount: 1,
      requestShape: { method: 'POST', path: '/market/buy', form: ['offerid', 'amount', 'scope'], idempotent: false },
      note: '该买、有货、够钱：交给 breadRestockOnce 真下单（scope=self，真机已验）'
    };
  }
  // 2026-12-09 真机取证（新号 #65303，Poland）：这条「面包没了自动买」原来**只有判据没有执行者**——
  //   autoRefill 里把 ctx 的 buyQStock / offerPrice / walletKeys 全写死成 null，breadBuyPlan 因此恒回
  //   E_BREAD_MARKET_STOCK_UNKNOWN；nextProbe 里指的 /market/get/sell 实测对本国 food 返回 total:0，
  //   真正的读口是本文件里到处在用的 /market/get（POST，form countryid=…&type=food&quality=…&limit=…）。
  //   现在补成真链路：读本国实时挂单 → breadBuyPlan 判（仍然完全听用户设置）→ /market/buy 下单。
  function breadNeedCount(bars, bc) {
    var q = breadBuyQs(bc)[0];
    var per = breadEnergyOf(q);
    var e = Number(bars && bars.energy), mx = Number(bars && bars.maxEnergy);
    if (!isFinite(per) || per <= 0 || !isFinite(e) || !isFinite(mx) || mx <= e) return 1;
    return Math.max(1, Math.ceil((mx - e) / per));
  }
  async function breadMarketRead(q) {
    var cid = Number((state.snapshot && state.snapshot.countryId) || 18);
    var itemId = breadItemId(q);
    var d = await apiRead('/market/get', { method: 'POST', form: { countryid: String(cid), type: 'food', quality: String(q), limit: '200' } });
    var offers = (d && d.data && Array.isArray(d.data.offers)) ? d.data.offers : [];
    var stock = 0, best = null;
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i] || {};
      if (itemId != null && Number(o.item_id) !== Number(itemId)) continue;
      if (String(o.quality) !== String(q)) continue;
      var sup = Number(o.supply) || 0, val = Number(o.value);
      if (sup <= 0 || !isFinite(val) || val <= 0) continue;
      stock += sup;
      if (!best || val < Number(best.value)) best = o;
    }
    return {
      ok: true, countryId: cid, q: Number(q), itemId: itemId, stock: stock,
      price: best ? Number(best.value) : null,
      curId: (best && best.currency && best.currency.id != null) ? Number(best.currency.id) : 17,
      offer: best, offerCount: offers.length
    };
  }
  async function breadRestockOnce(bc, opt) {
    opt = opt || {};
    var q = breadBuyQs(bc)[0];
    if (!isFinite(q) || Math.floor(q) !== q) return { ok: false, done: 0, code: 'E_BREAD_BUY_Q_INVALID' };
    var mkt = null;
    try { mkt = await breadMarketRead(q); } catch (eM) { return { ok: false, done: 0, code: 'E_BREAD_MARKET_READ_FAIL', note: String((eM && eM.message) || eM) }; }
    var wallet = null;
    try { wallet = await readWalletNow(); } catch (eW) { wallet = null; }
    var wk = {
      gold: wallet && isFinite(Number(wallet['1'])) ? Number(wallet['1']) : NaN,
      local: wallet && isFinite(Number(wallet[String(mkt.curId)])) ? Number(wallet[String(mkt.curId)]) : NaN
    };
    var plan = breadBuyPlan(bc, { buyQStock: mkt.stock, offerPrice: mkt.price, walletKeys: wk, failStreak: AUTO.breadBuyFails || 0 });
    if (!plan || !plan.wouldBuy) {
      if (plan && plan.code && plan.code !== 'E_BREAD_BUY_SCOPE_UNKNOWN') {
        log('warn', 'AUTO', '面包补货判据：' + plan.code + (plan.note ? '（' + plan.note + '）' : ''));
      }
      return { ok: false, done: 0, code: (plan && plan.code) || 'E_BREAD_BUY_NOT_NEEDED', plan: plan, mkt: mkt, wallet: wk };
    }
    // 买多少：补到体力上限所需份数（breadNeedCount），但**不能超过最便宜那张挂单自己的 supply**
    //   ——/market/buy 是按 offerid 成交的，真机踩过：拿总 supply(7716) 当上限去买 10 份，
    //   服务端回 DEPTH_INSUFFICIENT「≤0.243 的可成交件数 6 < 需要的 10」。
    var capSupply = Number(mkt.offer && mkt.offer.supply) || 0;
    if (capSupply <= 0) {
      return { ok: false, done: 0, code: 'E_BREAD_MARKET_NO_OFFER_SUPPLY', plan: plan, mkt: mkt, note: '最便宜那张挂单 supply 为 0，没法照它下单' };
    }
    var n = Math.max(1, Math.min(Number(opt.need) || 1, capSupply, 10));
    var costLocal = mkt.price * n;
    var haveLocal = Number(wk.local);
    if (!isFinite(haveLocal) || haveLocal < costLocal) {
      var shortLocal = costLocal - (isFinite(haveLocal) ? haveLocal : 0);
      try { await fxEnsureLocal(String(mkt.curId), shortLocal); } catch (eFx) {
        log('warn', 'AUTO', '面包补货换汇没成：' + String((eFx && eFx.message) || eFx));
      }
    }
    var r = null;
    if (AUTO.running && !(cfg.p1 && cfg.p1.supplyBuyOff === true)) {
      try {
        var sj = await autoSupplyWrite('/market/buy', { offerid: String(mkt.offer.id), amount: String(n), scope: (cfg.p2x && cfg.p2x.scope) || 'self' });
        r = { ok: true, code: 'E_AUTO_SUPPLY_OK', resp: sj };
        log('info', 'AUTO', '补给下单走 AUTO 专用写口（不受 P2 模块 / p2x live 闸门约束）');
      } catch (eAS) {
        r = { ok: false, code: autoErrorCode(eAS) || 'E_SUPPLY_WRITE_FAIL', reason: String((eAS && eAS.message) || eAS) };
        AUTO.supplyFailures = (Number(AUTO.supplyFailures) || 0) + 1;
      }
    } else {
      r = await p2xBuy({ type: mkt.itemId, itemId: mkt.itemId, quality: q, rate: mkt.price, amount: n, offerId: String(mkt.offer.id), preBalance: null });
    }
    if (r && r.ok) {
      AUTO.breadBuyFails = 0;
      log('ok', 'AUTO', '面包补货：买了 Q' + q + ' ×' + n + '（单价 ' + fmtNum(mkt.price) + ' '
        + (mkt.curId === 17 ? 'PLN' : '币种' + mkt.curId) + '，合计 ' + fmtNum(costLocal) + '；市场在售 ' + mkt.stock + ' 份）');
      return { ok: true, done: n, code: 'E_BREAD_BUY_OK', plan: plan, mkt: mkt, buy: r };
    }
    AUTO.breadBuyFails = (Number(AUTO.breadBuyFails) || 0) + 1;
    log('warn', 'AUTO', '面包补货没成：' + ((r && (r.code || r.reason)) || 'unknown')
      + '（连续失败 ' + AUTO.breadBuyFails + '/' + (bc.maxBuyFeedbackFailures || 2) + '）');
    return { ok: false, done: 0, code: 'E_BREAD_BUY_FAIL', plan: plan, mkt: mkt, buy: r };
  }
  // 捐后买 Q1：触发只许写成 breadQ1Count < breadDonateMinBread（Human「数量不一定是 0，也可能是 4」）
  function breadQ1Plan(bc, q1Count) {
    if (bc.buyQ1AfterTrain !== true) return { ok: true, buy: false, code: 'E_BREAD_Q1_PLAN_OFF', note: '捐后买 Q1 未打开' };
    var min = Number(bc.breadDonateMinBread);
    if (!isFinite(min) || Math.floor(min) !== min || min < 1 || min > 5) return { ok: false, buy: false, code: 'E_BREAD_Q1_CFG_INVALID', note: 'breadDonateMinBread 越出 Q1–Q5 或不是整数（' + bc.breadDonateMinBread + '）' };
    var target = Number(bc.buyQ1Target);
    if (!isFinite(target) || Math.floor(target) !== target || target < 1 || target > 99) return { ok: false, buy: false, code: 'E_BREAD_Q1_CFG_INVALID', note: 'buyQ1Target 越出 1..99 或不是整数（' + bc.buyQ1Target + '）' };
    if (q1Count == null) return { ok: true, buy: false, code: 'E_BREAD_Q1_STOCK_UNKNOWN', note: 'Q1 库存没读到，判不出要不要补' };
    var have = Number(q1Count);
    var short = have < min;
    return { ok: true, buy: short, have: have, min: min, target: target, want: short ? (target - have) : 0, note: short ? ('Q1 只剩 ' + have + ' 份 < 门槛 ' + min + '，补到 ' + target) : ('Q1 有 ' + have + ' 份，够门槛 ' + min) };
  }

  // 把「网络/接口错误」翻成具名码：不重试，一律停。
  // 训练捐赠的库存判据：overview 的 donation_options 里 available >= required 才带捐赠。
  // available 与 required 是两个字段（真样本 {"item_id":2,"required":5,"available":0}），别对调；
  // 形态未定 —— 运行时 donation_options 可能在 data 下、也可能在 data.sum 下，两种都认；
  // 读不到就按「不可用」处理（保守：不带捐赠照打 base，绝不让整轮因缺货停掉）。
  function autoDonationPlan(ov) {
    // apiRead 返回整个回包（{code,data}），apiGetUser 才解包；这里两种形态都吃，免得调用点漏解包就静默降级
    var d = (ov && ov.data && typeof ov.data === 'object') ? ov.data : (ov || {});
    var opts = d.donation_options || (d.sum && d.sum.donation_options) || [];
    if (!Array.isArray(opts)) opts = [];
    var hit = null;
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      if (o && Number(o.item_id) === Number(AUTO.DONATE_ITEMID)) { hit = o; break; }
    }
    // #41：门槛由 cfg.p1.bread.breadDonateMinBread 供给（替掉写死的 AUTO.DONATE_REQUIRED_DEFAULT）；
    // 服务端给了 required 时以服务端为准（那是接口硬要求），配置只在其缺席时兜底。
    var bcD = breadCfg();
    var cfgMin = Number(bcD.breadDonateMinBread);
    var cfgMinOk = isFinite(cfgMin) && Math.floor(cfgMin) === cfgMin && cfgMin >= 1 && cfgMin <= 5;
    var need = (hit && isFinite(Number(hit.required)) && Number(hit.required) > 0)
      ? Number(hit.required)
      : (cfgMinOk ? cfgMin : AUTO.DONATE_REQUIRED_DEFAULT);
    var known = !!(hit && hit.available != null && isFinite(Number(hit.available)));
    var have = known ? Number(hit.available) : 0;
    // INV-2：触发只许写成 have < need（不许 have === 0 这类写法）
    var short = known && have < need;
    return { itemId: AUTO.DONATE_ITEMID, need: need, have: have, known: known, short: short, ok: known && !short, needSource: (hit && isFinite(Number(hit.required)) && Number(hit.required) > 0) ? 'server_required' : (cfgMinOk ? 'cfg_breadDonateMinBread' : 'AUTO_DONATE_REQUIRED_DEFAULT') };
  }

  // 2026-12-06 用户口径：IP 被游戏拒绝时自动换节点，绝不能直连（会连累大号）。
  // 本机 VPN 内核是 mihomo（127.0.0.1:39797，mode=global），换 GLOBAL 就是换出口。
  var VPN_API = 'http://127.0.0.1:39797';
  var vpnState = { at: 0, tries: 0, node: null };
  async function vpnList() {
    var r = await fetch(VPN_API + '/proxies', { cache: 'no-store' });
    if (!r.ok) throw new Error('E_VPN_API_' + r.status);
    var j = await r.json();
    var p = (j && j.proxies) || {};
    var g = p['GLOBAL'] || null;
    var all = (g && g.all) || [];
    var ok = [];
    for (var i = 0; i < all.length; i++) {
      var n = all[i];
      if (/自动|自動|GLOBAL|REJECT|DIRECT|PASS|COMPATIBLE/.test(n)) continue;
      var cur = Number((p[n] || {}).port) >= 0;
      ok.push({ name: n, port: (p[n] || {}).port, now: n === g.now, usable: cur });
    }
    return { now: g ? g.now : null, nodes: ok };
  }
  async function vpnRotate(reason) {
    // 5 分钟内只在真的被拒时换一次，避免抖动
    if (Date.now() - vpnState.at < 120000) { log('info', 'VPN', '刚换过节点，先不重复换'); return { ok: false, code: 'E_VPN_COOLDOWN' }; }
    try {
      var l = await vpnList();
      var pool = l.nodes.filter(function (x) { return x.usable && !x.now; });
      if (!pool.length) return { ok: false, code: 'E_VPN_NO_POOL' };
      var pick = pool[Math.floor(Math.random() * pool.length)];
      var body = JSON.stringify({ name: pick.name });
      var r2 = await fetch(VPN_API + '/proxies/GLOBAL', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: body });
      vpnState.at = Date.now();
      vpnState.tries++;
      vpnState.node = pick.name;
      log(r2.ok ? 'warn' : 'err', 'VPN', 'IP 被拒（' + (reason || '') + '）：已切到 ' + pick.name + (r2.ok ? '，刷新页面后重试' : '（切换失败 ' + r2.status + '）'));
      return { ok: r2.ok, node: pick.name, status: r2.status };
    } catch (e) {
      log('warn', 'VPN', '换节点失败（本机没有 mihomo 控制口？）：' + ((e && e.message) || ''));
      return { ok: false, code: 'E_VPN_API_DOWN', note: (e && e.message) || '' };
    }
  }

  function autoErrorCode(e) {
    try {
      var msg1 = String((e && (e.apiMsg || e.message)) || '');
      if (/总开关已关闭/.test(msg1)) return 'E_MASTER_OFF';   // 闸门自己拦的，不是断网（sc=0 会被误判成 E_NET_ERROR）
    } catch (eM) { }
    try {
      var msgF = String((e && (e.apiMsg || e.message)) || '');
      // 2026-12-09 2 号实测：/market/get 在没入籍时服务端 500 且不带 CORS 头 → 浏览器只报 Failed to fetch，
      // 而同一时刻出口 IP 自检是通的。判据只认「30s 内还有别的接口 200」：真断网时一个都不会成功。
      // 注意：这里不能用 `net` —— 它只是 apiRead 内部的局部变量；只有 state.net 是全局可读的引用。
      var nk = state.net && state.net.lastOkAt;
      if (/网络失败/.test(msgF) && nk && (Date.now() - nk) < 30000) return 'E_FETCH_BLOCKED';
    } catch (eF) { }
    try {
      var msg0 = String((e && (e.apiMsg || e.message)) || '');
      if (/IP\s*is\s*blocked|IP.*blocked/i.test(msg0)) {
        vpnRotate('游戏说 IP 被拦').catch(function () { });
      }
    } catch (eV) { }
    var sc = Number(e && (e.apiCode != null ? e.apiCode : e.statusCode)) || 0;
    if (sc === 406) return 'E_ANTIBOT_406';
    if (sc === 401) return 'E_TOKEN_EXPIRED_401';
    if (sc === 403) return 'E_FORBIDDEN_403';
    if (sc === 429) return 'E_RATE_LIMITED_429';
    try {
      var msgE = String((e && (e.apiMsg || e.message)) || '');
      if (/(没有足够的能量|not enough energy)/i.test(msgE)) return 'E_NO_ENERGY_SERVER';
    } catch (eNE) { }
    if (sc === 400 || sc === 422) return 'E_VALIDATION';
    if (sc === 0) return 'E_NET_ERROR';
    return 'E_API_' + sc;
  }

  // 心跳续期：回包 data.bearer 若变了就只换内存里的值（不落盘）。
  async function autoBeat() {
    var d = await apiGetUser();
    var nb = d && typeof d.bearer === 'string' ? d.bearer.trim() : '';
    if (nb && ('Bearer ' + nb) !== state.token) {
      state.token = 'Bearer ' + nb;
      log('info', 'AUTO', '心跳续期成功：会话凭证已更新（已打码，仅内存）');
    } else {
      log('info', 'AUTO', '心跳续期：凭证未变（第 ' + (AUTO.beats + 1) + ' 次）');
    }
    AUTO.beats++;
    AUTO.lastBeatAt = autoNow();
    return d;
  }

  // 补能四级：Q5 → Q4 → 医疗包 → 停。返回 {ok, kind, code, note}
/* #138 属性点：投哪一项由用户下拉决定（默认耐力） */
  // 2026-12-06 Human：升级后自动加点，加哪项由「未分配点」右边的下拉决定
  var POINT_SKILLS = [
    ['strength', '力量'], ['accuracy', '命中'], ['luck', '幸运'],
    ['endurance', '耐力'], ['leadership', '领导力'],
    ['economic_aptitude', '经济天赋'], ['construction_efficiency', '建造效率']
  ];
  function pointSkillKey() {
    var k = String((cfg.ui && cfg.ui.pointSkill) || '');
    if (k === 'none') return 'none';   // 2026-12-07 Human：选「自己加点」= 脚本不投，点数留着
    for (var i = 0; i < POINT_SKILLS.length; i++) { if (POINT_SKILLS[i][0] === k) return k; }
    return 'endurance';
  }
  function pointSkillLabel(key) {
    var k = key || pointSkillKey();
    if (k === 'none') return '自己加点';
    for (var i = 0; i < POINT_SKILLS.length; i++) { if (POINT_SKILLS[i][0] === k) return POINT_SKILLS[i][1]; }
    return '耐力';
  }
  function pointSkillOpts() {
    var cur = pointSkillKey();
    var out = '<option value="none"' + (cur === 'none' ? ' selected' : '') + '>自己加点（点数留着）</option>';
    for (var i = 0; i < POINT_SKILLS.length; i++) {
      var v = POINT_SKILLS[i][0];
      out += '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + POINT_SKILLS[i][1] + '</option>';
    }
    return out;
  }

  // 一次只读快照：只取三个数，别的地方要别的字段另开函数，避免这里越张越大。
  // max 这个数只能来自 getuser 回读（不是常量），调用方断言里会核它的来源。
  function autoAllocSnapshot(gu) {
    var d = gu || {};
    var a = d.attributes || {};
    // 实网 2026-12-05 实测：endurance 在 data.attributes.stats 里（不是 data.stats），
    //   顶层键实测为 [id,username,...,attributes,energy_bars,...]，没有 stats 键；
    //   按 data.stats 读会让 gain 恒为 null，导致「写成功了却报 E_ALLOC_UNVERIFIED」。
    var st = (a.stats && typeof a.stats === 'object') ? a.stats : (d.stats || {});
    var bars = autoBars(d) || {};
    var pk = pointSkillKey();
    return { unspent: num(a.unspent_points, null), endurance: num(st.endurance, null), stat: num(st[pk], null), statKey: pk, max: num(bars.maxEnergy, null) };
  }

  // 等级：真网回包里 data.level 是标量（lead 15:42 实测 level=11），但别处形态没定，两种都认。
  function autoLevelOf(gu) {
    var lv = (gu && gu.level);
    if (lv && typeof lv === 'object') lv = lv.level;
    return num(lv, null);
  }

  // 属性点全投耐力。返回 {ok, code, note, amount, gain, maxBefore, maxAfter, maxSource, capChanged, capCode, capNextProbe}
  // 非幂等写：任何校验不过都只报码停手，绝不重试。
  async function autoAllocateEndurance(gu) {
    var up = num((gu && gu.attributes) ? gu.attributes.unspent_points : null, null);
    if (up == null || !isFinite(up)) {
      // 「读不到」与「读到 0」是两种坏法，给两个码：否则一件事失守会被另一条的红掩盖。
      return { ok: false, code: 'E_ALLOC_POINTS_UNKNOWN', note: 'unspent_points=缺字段或非数字（回读没给这个字段），不发加点请求' };
    }
    if (up <= 0) {
      return { ok: false, code: 'E_ALLOC_NO_POINTS', note: 'unspent_points=' + up + '，没有可投的点，不发加点请求' };
    }
    var amount = up; // 只来自回读，不硬编码、不做本地累加
    var before = autoAllocSnapshot(gu);
    if (before.max == null) {
      // 投点前读不到上限就没法做「上限有没有涨」的判断，别拿常量顶上。
      return { ok: false, code: 'E_ALLOC_CAP_UNKNOWN', note: '投点前回读取不到 max_energy，不发加点请求' };
    }
    var sk = pointSkillKey();
    var lb = pointSkillLabel(sk);
    if (sk === 'none') {
      log('info', 'AUTO', '属性点：设置里选了「自己加点」，' + amount + ' 点留着不动（脚本不投、也不消耗）');
      return { ok: false, code: 'E_ALLOC_MANUAL', note: '用户自己加点，脚本不投，点数保留' };
    }
    log('info', 'AUTO', '属性点：回读 unspent_points=' + amount + '，全部投' + lb + '（' + sk + '）（先加点，再补能；投点前能量上限 '
      + before.max + ' 来自 getuser 回读）');
    try {
      await apiWrite('/account/stats/allocate', { method: 'POST', form: { stat: sk, amount: amount } });
    } catch (e) {
      return { ok: false, code: autoErrorCode(e), note: (e && e.message) || '' };
    }
    AUTO.allocs++;
    var after = null;
    try { after = autoAllocSnapshot(await apiGetUser()); } catch (e) { after = null; }
    if (!after) {
      log('err', 'AUTO', '属性点：分配后回读失败，无法校验，按失败处理（不重试）');
      return { ok: false, code: 'E_ALLOC_UNVERIFIED', note: '分配后 getuser 失败' };
    }
    var gain = (after.stat != null && before.stat != null) ? (after.stat - before.stat) : null;
    var left = after.unspent;
    if (gain !== amount || left !== 0) {
      log('err', 'AUTO', '属性点校验不过：' + sk + ' ' + before.stat + ' → ' + after.stat
        + '（增量 ' + gain + '，应为 ' + amount + '），剩余点数 ' + left + '（应为 0）；不重试');
      return { ok: false, code: 'E_ALLOC_UNVERIFIED', note: 'gain=' + gain + ' left=' + left + ' amount=' + amount };
    }
    // 上限到底跟不跟涨，由读数说话：没涨就落具名码，不许写「已生效」冒充。
    var capChanged = (after.max != null && after.max !== before.max);
    var capCode = capChanged ? '' : 'E_ALLOC_CAP_UNCHANGED';
    var capNextProbe = capChanged ? '' : '连投 5 点后复读一次 max_energy，看它是否跟涨';
    if (capChanged) {
      log('ok', 'AUTO', '属性点已投' + lb + '：' + sk + ' ' + before.stat + ' → ' + after.stat + '（+' + gain
        + '），剩余点数 0；能量上限 ' + before.max + ' → ' + after.max);
    } else {
      log('warn', 'AUTO', '属性点已投' + lb + '：' + sk + ' ' + before.stat + ' → ' + after.stat + '（+' + gain
        + '），剩余点数 0；能量上限 没变（' + before.max + '），记 ' + capCode + '：nextProbe=' + capNextProbe);
    }
    return {
      ok: true, code: '', amount: amount, gain: gain,
      maxBefore: before.max, maxAfter: after.max, maxSource: 'getuser',
      capChanged: capChanged, capCode: capCode, capNextProbe: capNextProbe
    };
  }

  async function autoRefill(gu) {
    var bars = autoBars(gu);
    if (!bars) return { ok: false, code: 'E_NO_ENERGY_BARS', note: 'getuser 回包缺 energy_bars，无法判断上限' };
    var inv = null;
    try { inv = await apiInventory(); } catch (e) { inv = null; }

    // #147：先定量，再决定动不动手。这一段必须早于任何 apiWrite —— 原缺陷正是在这里
    // 「形状判不出就试一次」，换来一次注定 400 的非幂等写请求。
    var q5n = autoSupplyCount(inv, AUTO.ENERGY_SOURCES.q5);
    var q4n = autoSupplyCount(inv, AUTO.ENERGY_SOURCES.q4);
    // 2026-12-07 Human：设置里可以关掉「使用医疗包」——关掉时当它不存在：不计数、不用、也不因它停手
    var mcOff = !medicUseOn();
    var medicN = mcOff ? 0 : autoSupplyCount(inv, AUTO.MEDIC_ITEMID);
    if (q5n == null || q4n == null || (medicN == null && !mcOff)) {
      log('warn', 'AUTO', '库存形状判不出补给数量（food / consumables / items 三个数组都不在回包里），按耗尽停手：不试发、不猜数');
      return { ok: false, code: 'E_SUPPLY_QTY_UNKNOWN', itemsUseCalls: 0, note: '库存形状判不出，未发任何写请求' };
    }
    // #41：区间内可吃的份数（只算，不发请求）。开关关着时不读面包档位（连 autoSupplyCount 都不调）。
    var bc = breadCfg();
    var eatOn = (bc.eatWhenNoEnergy === true);
    var candAll = eatOn ? breadCandidates(inv, bc) : { ok: false, code: 'E_BREAD_EAT_OFF' };
    var rangeTotal = candAll.ok ? candAll.rangeTotal : null;
    // 2026-12-07 Human：面包 / 医疗包 / 肾上腺素 任何一样用完都不该直接停 —— 面包侧的真实原因留下来，
    //   交给主循环「先扫市场」的分支处理；医疗包关掉时更不能拿 E_MEDIC_OFF 当停手理由。
    var eatFailCode = candAll.ok ? (rangeTotal === 0 ? 'E_BREAD_EXHAUSTED' : null) : (candAll.code || 'E_BREAD_NO_EDIBLE_IN_RANGE');

    // 面包耗尽（卡面⑤ 的三种停手之一）：区间内一份可吃的都没有、医疗包也没有 ⇒ 先按用户设置去买，买到了就接着吃；
    //   只有「买不了 / 买了也没到货」才停手。2026-12-09：原来这里把 ctx 写死成 null，判据恒 UNKNOWN、从不真买，
    //   用户「明明有钱为什么不出去买」的根因就在这段（现在走 breadRestockOnce 的真链路）。
    if (eatOn && candAll.ok && rangeTotal === 0 && medicN <= 0) {
      var buyR = null;
      if (bc.breadBuyWhenEmpty === true && bc.autoRestock !== false) {
        try { buyR = await breadRestockOnce(bc, { need: breadNeedCount(bars, bc) }); }
        catch (eB) { buyR = { ok: false, done: 0, code: 'E_BREAD_BUY_FAIL', note: String((eB && eB.message) || eB) }; }
        if (buyR && buyR.done > 0) {
          try { inv = await apiInventory(); } catch (eIv2) { }
          candAll = breadCandidates(inv, bc);
          rangeTotal = candAll.ok ? candAll.rangeTotal : 0;
          log('info', 'AUTO', '面包补货后重读仓库：区间 [' + candAll.lo + ',' + candAll.hi + '] 内 ' + rangeTotal + ' 份可吃');
        }
      } else {
        var buyP = breadBuyPlan(bc, { buyQStock: null, offerPrice: null, walletKeys: null, failStreak: AUTO.breadBuyFails || 0 });
        buyR = { ok: false, done: 0, code: buyP.code, plan: buyP };
      }
      if (rangeTotal === 0) {
        log('warn', 'AUTO', '面包耗尽：区间 [' + candAll.lo + ',' + candAll.hi + '] 内 0 份可吃、医疗包 0（food_limit ' + bars.foodLimit + '/' + bars.foodLimitMax
          + '、每日道具 ' + (isFinite(bars.itemLeft) ? bars.itemLeft : '?') + '/' + (isFinite(bars.itemMax) ? bars.itemMax : '?')
          + '）→ ' + ((buyR && buyR.code) || 'E_BREAD_BUY_UNKNOWN')
          + ((buyR && buyR.plan && buyR.plan.note) ? '（' + buyR.plan.note + '）' : ((buyR && buyR.note) ? '（' + buyR.note + '）' : ''))
          + (buyR && buyR.mkt && buyR.mkt.stock === 0 ? '（市场在售 0 份）' : '')
          + (buyR && buyR.done > 0 ? '（已买到 ' + buyR.done + ' 份但仍判不进食）' : ''));
        return { ok: false, code: 'E_BREAD_EXHAUSTED', itemsUseCalls: 0, buy: buyR, note: '面包耗尽：区间内 0 份、医疗包 0，已按设置尝试补货并留下结论' };
      }
    }
    if ((q5n + q4n) <= 0 && medicN <= 0) {
      log('warn', 'AUTO', AUTO.SUPPLY_LOG + '（判据：food_limit ' + bars.foodLimit + '/' + bars.foodLimitMax
        + '、每日道具 ' + (isFinite(bars.itemLeft) ? bars.itemLeft : '?') + '/' + (isFinite(bars.itemMax) ? bars.itemMax : '?')
        + '、Q5 ' + q5n + '、Q4 ' + q4n + '、医疗包 ' + medicN + '；本次未发任何写请求）');
      return { ok: false, code: 'E_SUPPLY_EXHAUSTED', itemsUseCalls: 0, note: '补给耗尽：Q5 0、Q4 0、医疗包 0' };
    }

    // 2026-12-07 Human：食物次数用光时，先磕肾上腺素（item 49 重置每日食物次数），再回到正常吃面包流程
    if (eatOn && bars && Number(bars.foodLimit) <= 0 && adrenUseOn()) {
      var adN = autoSupplyCount(inv, 49);
      if (adN != null && adN > 0) {
        try {
          log('info', 'AUTO', '食物次数用光（food_limit 0/' + bars.foodLimitMax + '）：自动用肾上腺素重置（库存 ' + adN + ' 个，设置里可关）');
          await apiWrite('/account/items/use', { method: 'POST', form: { itemid: '49' } });
          AUTO.adrenUsed = (AUTO.adrenUsed || 0) + 1;
          var gu2 = await apiGetUser();
          bars = autoBars(gu2) || bars;
          try { inv = await apiInventory(); } catch (eIv) { }
          log('info', 'AUTO', '肾上腺素已用：食物次数 ' + bars.foodLimit + '/' + bars.foodLimitMax);
        } catch (eAd) {
          log('warn', 'AUTO', '肾上腺素没用成：' + ((eAd && eAd.message) || eAd));
        }
      } else if (adN === 0) {
        log('info', 'AUTO', '食物次数用光，但仓库没有肾上腺素（item 49）；设置里若关掉也走这条');
      }
    }
    // 1) 面包：档位 / 区间 / 顺序一律取 cfg.p1.bread（#41），不再写死 Q5→Q4
    if (eatOn) {
      var eatPlan = breadEatPlan(bars, bc, inv);
      var slotOk = (bars.foodLimit > 0) && !(isFinite(bars.itemLeft) && bars.itemLeft <= 0);
      if (eatPlan.ok && eatPlan.eat && slotOk) {
        var f = eatPlan.pick;
        log('info', 'AUTO', '补能：Q' + f.q + ' 面包（item_id=' + f.itemid + '，回 ' + (f.energy == null ? '?' : f.energy)
          + ' 体力，缺口 ' + eatPlan.gap + '，food_limit ' + bars.foodLimit + '/' + bars.foodLimitMax
          + '，优先级 ' + (eatPlan.priority || 'range-direction') + '，规则 ' + eatPlan.rule + '）');
        await apiWrite('/account/recoverhealth', { method: 'POST', form: { item_id: f.itemid, amount: 1 } });
        AUTO.foods++;
        return { ok: true, kind: 'food', itemid: f.itemid, q: f.q, label: 'Q' + f.q + ' 面包', gap: eatPlan.gap, rule: eatPlan.rule };
      }
      // 开关关着（E_BREAD_EAT_OFF）按规格「不写日志」；其余原因都留一行，说明为什么这一档没吃
      if (!(eatPlan.code === 'E_BREAD_EAT_OFF')) {
        // 措辞（2026-12-09 Human 反馈「面板说还有 1 次却不吃」）：不要两个原因合成一句，
        //   直接报实测值 —— 可吃次数 0 与每日道具用完是两件事，混写会让人以为脚本算错了。
        var eatWhy = (eatPlan.ok && eatPlan.eat)
          ? ('可吃次数 ' + bars.foodLimit + '/' + bars.foodLimitMax
            + (isFinite(bars.itemLeft) ? ('、每日道具 ' + bars.itemLeft + '/' + (isFinite(bars.itemMax) ? bars.itemMax : '?')) : '')
            + ' 不足')
          : (eatPlan.code + (eatPlan.note ? '（' + eatPlan.note + '）' : ''));
        log('info', 'AUTO', '面包这一档没吃：' + eatWhy + '；降到医疗包');
      }
    }

    // 2) 医疗包：触发线 energy < 10
    if (!(bars.energy < AUTO.MEDIC_ENERGY_THRESHOLD)) {
      return { ok: false, code: 'E_MEDIC_NOT_DUE', note: 'energy=' + bars.energy + ' 不低于 ' + AUTO.MEDIC_ENERGY_THRESHOLD + '，按规则不动医疗包' };
    }
    if (isFinite(bars.itemLeft) && bars.itemLeft <= 0) {
      return { ok: false, code: 'E_MEDIC_EXHAUSTED', note: '每日道具次数已用完（' + bars.itemLeft + '/' + bars.itemMax + '）' };
    }
    if (mcOff) {
      if (Number(bars.foodLimit) <= 0) {
        return { ok: false, code: 'E_FOOD_SLOTS_ZERO', itemsUseCalls: 0, note: '食物次数用完了（' + bars.foodLimit + '/' + bars.foodLimitMax + '）：等每 45 分钟回 1 次，或在设置里勾上「使用肾上腺素」立刻重置' };
      }
      return { ok: false, code: (eatFailCode || 'E_MEDIC_OFF'), needRestock: true, itemsUseCalls: 0, note: '设置里取消了「使用医疗包」：不吃药，只靠面包 + 自然恢复' };
    }
    var cn = medicN;
    if (cn === 0) return { ok: false, code: 'E_MEDIC_EXHAUSTED', note: '仓库里没有医疗包（itemid ' + AUTO.MEDIC_ITEMID + '；不在表内 = 0，不再试发）' };

    var before = { energy: bars.energy, max: bars.maxEnergy };
    await apiWrite('/account/items/use', { method: 'POST', form: { itemid: AUTO.MEDIC_ITEMID } });
    AUTO.medics++;
    var after = autoBars(await apiGetUser()) || { energy: null, maxEnergy: before.max };
    AUTO.lastEnergy = after.energy; AUTO.lastMaxEnergy = after.maxEnergy;
    log('ok', 'AUTO', '医疗包 itemid=' + AUTO.MEDIC_ITEMID + '：' + before.energy + ' → ' + after.energy + '（上限 ' + after.maxEnergy + '）');
    // 「回满」是断言不是打印：上限随升级涨，不能写死数字，只能拿前后两次 getuser 的上限比当前值。
    if (after.energy !== after.maxEnergy) log('warn', 'AUTO', '医疗包后未回满（' + after.energy + ' ≠ 上限 ' + after.maxEnergy + '），按盘面继续，不假装回满');
    return { ok: true, kind: 'medic', from: before.energy, to: after.energy, max: after.maxEnergy, full: after.energy === after.maxEnergy };
  }

  // 给 P1 core 的 refill 接同一个决策函数，避免两处补能规则不一致。
  async function autoRefillOnce() {
    var gu = await apiGetUser();
    return await autoRefill(gu);
  }

  // 战役奖励：判据只用完成态，不看 reward_claimed（接口层恒 false）。
  async function autoClaimQuests() {
    var list = await apiQuests();
    var ready = (list || []).filter(function (q) {
      return q && (q.completed === true || q.is_completed === true || (Number(q.target) > 0 && Number(q.progress) >= Number(q.target)));
    });
    var claimed = 0, failed = [];
    for (var i = 0; i < ready.length; i++) {
      var q = ready[i];
      if (q.id == null) continue;
      try {
        await apiWrite('/quests/claim-reward', { method: 'POST', form: { quest_id: q.id } });
        claimed++;
        log('ok', 'AUTO', '战役奖励已领：quest ' + q.id);
      } catch (e) {
        var msg = (e && e.message) ? e.message : String(e);
        failed.push('quest ' + q.id + '：' + msg);
        log('warn', 'AUTO', '领奖失败（原样记服务端文案）：quest ' + q.id + '：' + msg);
      }
    }
    AUTO.claims += claimed;
    return { ok: true, ready: ready.length, claimed: claimed, failed: failed };
  }

  // 结束：导出脱敏排查包（默认不自动跑；只有 cfg.ui.autoExport === true 才会下载）。
  function autoFinish() {
    var bundle = null;
    try { bundle = buildLogBundle(); } catch (e) { bundle = null; }
    if (!bundle) { log('warn', 'AUTO', '排查包生成失败，日志未导出'); return { ok: false, code: 'E_EXPORT_BUILD' }; }
    if (bundle.leaks > 0) {
      log('err', 'AUTO', '排查包被拒：脱敏后仍检出 ' + bundle.leaks + ' 处疑似敏感串，不导出');
      return { ok: false, code: 'E_EXPORT_UNMASKED' };
    }
    try { downloadLogFile(); } catch (e) { log('warn', 'AUTO', '下载排查包失败：' + e.message); }
    return { ok: true, bytes: bundle.text.length, logs: bundle.sent };
  }

  // 主循环：判登录态 → 取凭证 → 心跳 → 能量驱动训练 → 补能 → 领奖 → 导出
  async function autoRunOnce() {
    AUTO.running = true; AUTO.startedAt = autoNow(); AUTO.code = ''; AUTO.note = '';
    AUTO.trained = 0; AUTO.donated = 0; AUTO.foods = 0; AUTO.medics = 0; AUTO.claims = 0; AUTO.beats = 0;
    // 2026-12-06 Human：练级模式与赚金币模式二选一，赚金币模式下不发任何训练写请求
    if (goldModeOn()) {
      AUTO.running = false;
      try { var gr = await goldRunOnce(); } catch (e) { }
      return autoStop('E_GOLD_MODE_ONLY', '当前是赚金币模式（练级模式已停用）：只算挖矿/快递的收益与机票成本，不训练');
    }
    AUTO.restockTries = 0;   // 2026-12-06 自动补货：每轮最多补 3 次（0.6.0 起改成先扫市场）
    AUTO.autoOffTried = false;  // 2026-12-07：医疗包/肾上腺素用完自动关开关，每轮只判一次
    AUTO.lastSoftStop = '';  // 2026-12-06 每轮开头清掉上一次的软停原因
          AUTO.flew = false;       // 2026-12-06 自动飞：每轮最多飞一趟
    AUTO.writes = 0;         // 写请求计数每轮清零
    AUTO.supplyWrites = 0;   // 2026-12-09：AUTO 专用补给写口每轮清零（预算 cfg.p1.supplyBuyBudget，默认 3）
    AUTO.supplyFailures = 0;
    AUTO.donateRefillTried = false;
    AUTO.fetchBlockRetries = 0;   // 2026-12-09：单接口被拦的重试计数每轮清零
    // 2026-12-09：自动过验证的计数每轮不清零（只在人点「开始」/autoToggle 时清零），
    // 否则 406 → 自动过 → 再 406 会变成无限重试。
    if (typeof AUTO.heal406 !== 'number') AUTO.heal406 = 0;
          AUTO.questActed = false; // 2026-12-06 战役动作：每轮最多做一次
    try {
      autoMark('login');
      var sess = autoSessionBearer();
      if (!sess.ok) return autoStop('E_LOGIN_REQUIRED', '请先登录游戏网页（脚本不做登录动作）');
      state.token = 'Bearer ' + sess.bearer;
      log('ok', 'AUTO', '已捕获会话凭证（已打码），来源：' + (sess.from === 'session' ? '会话存储' : '本地存储'));

      if (cfg.persistToken) { cfg.persistToken = false; saveCfg(); }

      // 点「开始」= 人授权本次写操作。P1 模块开关默认关闭，这里临时打开，结束时原样恢复，
      // 避免「点了开始却因为模块没开而一条都不写」。退出时恢复原值，不留副作用。
      var prevP1 = cfg.modules.p1;
      if (!prevP1) { cfg.modules.p1 = true; saveCfg(); }
      AUTO._restoreP1 = prevP1;
      // 一键流程直接走 apiWrite，不受 P1 那个 dry-run 开关约束：点「开始」本身就是「本次真跑」的授权。
      log('warn', 'AUTO', '本次为实写：会消耗体力和道具。想只看不练，请别点「开始」。');

      autoMark('heartbeat');
      var gu = await autoBeat();
      var bars0 = autoBars(gu);
      if (!bars0) return autoStop('E_NO_ENERGY_BARS', 'getuser 回包缺 energy_bars');
      log('info', 'AUTO', '账号 #' + (gu.id || state.accId || '?') + '　体力 ' + bars0.energy + '/' + bars0.maxEnergy);

      // 属性点：每轮开头读一次；有点就全投耐力，位置必须在补给之前（医疗包按 max_energy 回满）。
      var alloc = null;
      try { alloc = await autoAllocateEndurance(gu); } catch (e) { return autoStop(autoErrorCode(e), (e && e.message) || ''); }
      // 2026-12-08 Human 第 3 条：练级模式「每天自动工作一次」（勾了才动；每轮只试一次，服务端说上过了就不动）
      if (cfg.p1 && cfg.p1.autoWork === true) {
        try { var wk0 = await autoWorkTick(gu); if (wk0 && wk0.code) log('info', '工作', '自动工作：' + (wk0.note || wk0.code)); }
        catch (e) { log('warn', '工作', '自动工作异常：' + ((e && e.message) || e)); }
      }
      // 2026-12-08：新手教程自动做（设置里勾了 tutAuto 才跑；没勾就只留面板上的「自动做完」按钮）
      if (cfg.p1 && cfg.p1.tutAuto === true) {
        try {
          var ti0 = tutInfo();
          if (ti0 && ti0.on) {
            var ta0 = await tutAuto();
            if (ta0 && ta0.code) log('info', '教程', '自动做教程：' + (ta0.code + (ta0.steps ? ('（点了 ' + ta0.steps + ' 次）') : '')));
          }
        } catch (e) { log('warn', '教程', '自动做教程异常：' + ((e && e.message) || e)); }
      }
      if (alloc && (alloc.code === 'E_ALLOC_UNVERIFIED' || alloc.code === 'E_ANTIBOT_406'
        || alloc.code === 'E_TOKEN_EXPIRED_401' || alloc.code === 'E_FORBIDDEN_403')) {
        return autoStop(alloc.code, alloc.note || '');
      }
      if (alloc && alloc.code) log('warn', 'AUTO', '属性点这轮没投成：' + alloc.code + ' ' + (alloc.note || '') + '（继续训练）');
      if (alloc && alloc.ok) gu = await apiGetUser();
      AUTO.lastLevel = autoLevelOf(gu);
      scheduleProbe('每轮开始', 0);   /* #161 每轮开始时自动巡检一次（无需用户点按钮） */
      autoMark('train');
      // 训练捐赠先判库存：只有 overview 说够 5 个 Q1 才带 donation_item_id=2。
      // 不带捐赠的空 body 训练是合法的（服务端 200，-10 体力 +2 经验），所以缺货只需降级、不必停。
      var donation = null;
      if (AUTO.DONATE_ITEMID) {
        var ov = null;
        try { ov = await apiRead('/training/overview', { method: 'GET' }); } catch (e) { ov = null; }
        donation = autoDonationPlan(ov);        if (!donation.ok) {
          log('warn', 'AUTO', '捐赠不可用：需要 ' + donation.need + ' 个 Q1，现有 ' + donation.have + ' 个，本批改 base 训练'
            + (donation.known ? '' : '（overview 未取到库存，按不可用处理）'));
        }
      }
      var stopped = null;
      // 2026-12-06 Human：运行优先级（cfg.ui.priority）。
      // train（默认）= 训练绝对优先：先把体力练光，任务/战役在收尾做；
      // quest        = 任务优先：开跑前先把「领奖 + 每日任务 + 战役买武器」这类动作做掉，再练；
      // auto         = 按性价比：只做算得出正收益的战役格，其余时间全留给训练。
      var prioRaw = (cfg.p1 && cfg.p1.bread && cfg.p1.bread.priority) || '';
      var prioMode = /任务/.test(prioRaw) ? 'quest' : (/性价比/.test(prioRaw) ? 'auto' : (/训练/.test(prioRaw) ? 'train' : ((cfg.ui && cfg.ui.priority) || 'train')));
      AUTO.questPrefetched = false;
      if (prioMode !== 'train' && !(cfg.ui && cfg.ui.questAuto === false)) {
        try {
          if (!(cfg.ui && cfg.ui.dailyAuto === false)) await dailyScan(true);
        } catch (e) { }
        try {
          if (cfg.ui && cfg.ui.questActions === true && !AUTO.questActed) {
            var allowPrio = true;
            if (prioMode === 'auto') {
              allowPrio = false;
              var qw0 = (state.quests && state.quests.worth) || [];
              for (var qw1 = 0; qw1 < qw0.length; qw1++) { if (Number(qw0[qw1].net) > 0) { allowPrio = true; break; } }
            }
            if (allowPrio) {
              var qbP = await questBuyByType('BUY_WEAPON');
              AUTO.questActed = true;
              if (qbP && qbP.ok && qbP.bought > 0) log('ok', 'QUEST', '先做任务：战役#' + qbP.quest.id + ' 买到 ' + qbP.bought + ' 件（花 ' + fmtNum(qbP.spent) + ' 本币）');
              else log('info', 'QUEST', '先做任务：战役这轮没动作（' + ((qbP && qbP.code) || '?') + '）');
            } else {
              log('info', 'QUEST', '按性价比：没有正收益的战役格，这轮全留给训练');
            }
          }
        } catch (e) { }
        AUTO.questPrefetched = true;
        log('info', 'AUTO', '优先级：' + (prioMode === 'quest' ? '任务优先（先把任务做掉再练）' : '按性价比（只做正收益的格子，其余全练级）'));
      }
      for (var round = 0; round < AUTO.MAX_ROUNDS; round++) {
        var bars = autoBars(gu);
        if (!bars) return autoStop('E_NO_ENERGY_BARS', 'getuser 回包缺 energy_bars');
        if (bars.energy >= AUTO.TRAIN_MIN_ENERGY) {
          var form = {};
          var useDonate = !!(donation && donation.ok && donation.have >= donation.need);
          // 2026-12-06 用户口径：没吃的面包也能靠捐 Q1 升级，只要有体力就行。
          // 捐 Q1 不占 food_limit（那是吃面包的额度），所以断货就地补货，别降级成 +2 白练。
          if (!useDonate && !AUTO.donateRefillTried && AUTO.DONATE_ITEMID
              && cfg.p1 && cfg.p1.bread && cfg.p1.bread.autoRestock === true
              && bars.energy >= AUTO.TRAIN_MIN_ENERGY) {
            AUTO.donateRefillTried = true;
            try {
              log('info', 'AUTO', '捐面包断货（现有 ' + (donation ? donation.have : 0) + ' 个）：先补 Q1 再练');
              var rf = await autoRestockGuard('捐面包断货：补 Q1');
              if (rf && rf.bought && rf.bought.length) {
                donation = autoDonationPlan(await apiRead('/training/overview', { method: 'GET' }).catch(function () { return null; }));
              }
            } catch (eRF) {
              log('warn', 'AUTO', '捐面包补货失败（继续 base 训练）：' + ((eRF && eRF.message) || ''));
            }
          }
          if (useDonate) form.donation_item_id = donation.itemId;
          // 2026-12-07 Human：55 次停顿去掉 —— 用户可能就在旁边看着、随时能手动过 406，脚本别自作主张停手。
          // 只在到量时提一句（每轮一次），然后照常继续写。
          if (AUTO.writes === 55 && !AUTO.writeWarned) {
            AUTO.writeWarned = true;
            log('warn', 'AUTO', '已经连着写了 55 次（实测 70 次上下容易撞 406）：脚本继续跑，但若弹出人机验证，面板会亮红提示你过一次');
          }
          if (false) {
            // 2026-12-06 用户：20 分钟等太久 ⇒ 改成递减退避：第 1 次只等 3 分钟，之后 8 分钟，再之后 20 分钟
            var stopKey = 'ecl:v1:wstop:' + new Date().toISOString().slice(0, 10);
            var stopN = 0;
            try { stopN = Number(localStorage.getItem(stopKey) || 0) || 0; } catch (e) { stopN = 0; }
            var waitMin = stopN <= 0 ? 3 : (stopN === 1 ? 8 : 20);
            try { localStorage.setItem(stopKey, String(stopN + 1)); } catch (e) { }
            log('warn', 'AUTO', '写预算见底（已写 ' + AUTO.writes + ' 次，软上限 ' + softW + '）：先停 ' + waitMin + ' 分钟再续（今天第 ' + (stopN + 1) + ' 次停手）');
            if (AUTO.resumeTimer) { clearTimeout(AUTO.resumeTimer); AUTO.resumeTimer = null; }
            AUTO.resumeTimer = setTimeout(function () {
              AUTO.resumeTimer = null;
              if (!AUTO.running) { try { autoToggle(); } catch (eT) { } }
            }, waitMin * 60 * 1000);
            return autoStop('E_WRITE_SOFT_CAP', '写预算见底（' + AUTO.writes + ' 次），已排 ' + waitMin + ' 分钟后继续');
          }
          AUTO.writes = (AUTO.writes || 0) + 1;
          try {
            var r = await trainWrite(form);
            AUTO.trained++;
            if (useDonate) { donation.have -= donation.need; AUTO.donated++; }
            var rr = autoTrainSummary(r);
            log('ok', 'AUTO', '训练第 ' + AUTO.trained + ' 次：' + rr
              + (useDonate ? '（含捐赠 Q1×' + donation.need + '，余 ' + Math.max(0, donation.have) + '）' : ''));
            var lvNow = autoLevelOf((r && r.data) || null);
            if (lvNow != null) {
              if (AUTO.lastLevel != null && lvNow > AUTO.lastLevel) {
                AUTO.levelUps++;
                log('info', 'AUTO', '升到 Lv' + lvNow + '，立刻把属性点投耐力（仍先于补能）');
                var al2 = null;
                try { al2 = await autoAllocateEndurance(await apiGetUser()); } catch (e2) { al2 = null; }
                if (al2 && al2.code === 'E_ALLOC_UNVERIFIED') return autoStop(al2.code, al2.note || '');
                if (al2 && al2.ok) gu = await apiGetUser();
              }
              AUTO.lastLevel = lvNow;
            }
          } catch (e) {
            var code = autoErrorCode(e);
            // 捐赠缺货降级：只在「本次确实带了捐赠」+「服务端明确拒绝且没扣任何东西（400 且回包无 data）」时生效。
            // 满足就本轮改 base 继续（下一发不带捐赠），绝不重发同一个失败请求 —— 那会踩非幂等端点红线。
            if (useDonate && code === 'E_VALIDATION' && Number(e && e.statusCode) === 400 && !(e && e.data)) {
              log('warn', 'AUTO', '捐赠缺货：需要 ' + donation.need + ' 个 Q1，现有 ' + donation.have + ' 个，本批改 base 训练');
              donation.ok = false;
              donation.have = 0;
              await autoSleep(AUTO.STEP_MS);
              continue;
            }
            // 2026-12-09：训练写请求撞 406 时先自动过验证，过了就接着练（不打断本轮）。
            if (code === 'E_ANTIBOT_406') {
              var hb0 = await autoAntibotHeal('训练写入');
              if (hb0 && hb0.ok) {
                await autoSleep(AUTO.STEP_MS);
                try { gu = await apiGetUser(); } catch (eHb0) { }
                continue;
              }
            }
            return autoStop(code, (e && e.message) || '');
          }
          await autoSleep(AUTO.STEP_MS);
          gu = await apiGetUser();
          continue;
        }
        // 能量不足：补能一次，补不上就收尾
        var ref = null;
        try { ref = await autoRefill(gu); } catch (e) { return autoStop(autoErrorCode(e), (e && e.message) || ''); }
        if (!ref || !ref.ok) {
          // 「没面包了 / 道具次数用完 / 医疗包不该动」不是故障，是这一轮自然跑完：
          // 用户点一次「开始」，脚本把能练的都练完，然后正常结束并报告。只有真异常才算错误码。
          var refCode = (ref && ref.code) || 'E_REFILL_FAILED';
          // 2026-12-06 Human：自动补货 —— 练级中断是因为「没货」，不是「练完了」。
          // 开关打开时先按性价比买一轮，买到了就继续练（同一轮最多试 2 次，避免刷单）。
          var restockable = (refCode === 'E_BREAD_EXHAUSTED' || refCode === 'E_MEDIC_EXHAUSTED'
            || refCode === 'E_SUPPLY_EXHAUSTED' || refCode === 'E_BREAD_EAT_OFF' || refCode === 'E_BREAD_GAP_TOO_SMALL'
            || refCode === 'E_MEDIC_OFF' || refCode === 'E_BREAD_NO_EDIBLE_IN_RANGE');
          // 2026-12-06 Human：autoRestock 只是「缺货时要不要自动跑补货流程」的总闸，
          //   真正买什么由设置里三个细分开关决定；三个都关着就别再空转两轮了。
          var buyAny = !!(cfg.p1 && cfg.p1.bread && (cfg.p1.bread.breadBuyWhenEmpty === true
            || cfg.p1.bread.buyQ1AfterTrain === true || cfg.p1.bread.autoBuyTicket === true));
          // 2026-12-07 Human：面包/医疗包/肾上腺素用完不该直接停 —— 先进扫市场购买流程。
          if (restockable && cfg.p1 && cfg.p1.bread && cfg.p1.bread.autoRestock === true && (AUTO.restockTries || 0) < 3) {
            AUTO.restockTries = (AUTO.restockTries || 0) + 1;
            log('info', 'AUTO', '补给见底（' + refCode + '）→ 先扫市场看能不能买到（第 ' + AUTO.restockTries + '/3 次）');
            if (!buyAny) log('info', 'AUTO', '三个购买开关都关着：这轮只扫价不下单（要我买就把「面包自动购买 / 捐完补买Q1 / 自动买机票」打开一个）');
            var rk = null;
            try { rk = await autoRestockGuard('缺货自动补货'); } catch (e4) { rk = { ok: false, code: 'E_RESTOCK_ERR', msg: (e4 && e4.message) || '' }; }
            var gotN = (rk && rk.bought) ? rk.bought.filter(function (b) { return b && b.done > 0; }).length : 0;
            if (rk && rk.ok && gotN > 0) {
              log('ok', 'AUTO', '自动补货买到 ' + gotN + ' 项，继续练');
              state.supply = null;
              try { donation = autoDonationPlan(await apiRead('/training/overview', { method: 'GET' }).catch(function () { return null; })); } catch (e5) { }
              await autoSleep(AUTO.STEP_MS);
              try { gu = await apiGetUser(); } catch (e6) { }
              continue;
            }
            var whyNo = (rk && (rk.code || rk.msg)) || 'E_RESTOCK_UNKNOWN';
            var shortTxt = '';
            try {
              var pl2 = state.supply || null;
              if (pl2 && pl2.shortByCur) {
                var sParts = [];
                for (var sk in pl2.shortByCur) { if (pl2.shortByCur[sk] > 0) sParts.push(sk + ' 差 ' + fmtNum(pl2.shortByCur[sk])); }
                if (sParts.length) shortTxt = '（币不够：' + sParts.join('、') + '；Gold ' + fmtNum(pl2.goldBal) + ' 可换汇）';
              }
            } catch (e7) { }
            log('warn', 'AUTO', '扫市场没买到：' + whyNo + shortTxt);
          }
          // 2026-12-07 Human：医疗包 / 肾上腺素在市场上买不到（只有掉落和兑换码），
          //   所以别把它当停机理由 —— 用完就自动改成「不使用」，继续用面包 + 自然恢复。
          if ((refCode === 'E_MEDIC_EXHAUSTED' || refCode === 'E_SUPPLY_EXHAUSTED' || refCode === 'E_REFILL_FAILED') && !AUTO.autoOffTried) {
            try {
              var inv2 = await apiRead('/account/inventory', { method: 'GET' }).catch(function () { return null; });
              var mv2 = inv2 ? invCountAny(inv2, EnergyPlanConst.MEDIC) : 0;
              var av2 = inv2 ? invCountAny(inv2, EnergyPlanConst.FOOD_RESET_ADREN) : 0;
              var turned = [];
              if (medicUseOn() && !(mv2 > 0)) { cfg.p1.useMedic = false; turned.push('医疗包'); }
              if (adrenUseOn() && !(av2 > 0)) { cfg.p1.useAdren = false; turned.push('肾上腺素'); }
              if (turned.length) {
                AUTO.autoOffTried = true; saveCfg();
                log('warn', 'AUTO', '仓库里没有' + turned.join('、') + '（市场买不到）：本轮自动改成「不使用」，继续用面包 + 自然恢复');
                state.supply = null;
                await autoSleep(AUTO.STEP_MS);
                continue;
              }
            } catch (e8) { }
          }
          // 2026-12-08 Human：「食物次数用光」照旧不当停机理由 —— 但也不该「停机 + 定时重启」，
          //   而是保持 running 静默等到服务端给的下一次恢复时刻（面板一直显示运行中）。
          //   与 autoResumeMaybe 的区别：那条是先停、再定时重启（日志里会出现三行「已停止」）；
          //   这条根本不停止，日志只有一行「进入等待」，按钮一直是「■ 停止（运行中 · 等待中）」。
          if (!(cfg.p1 && cfg.p1.waitForSupply === false)) {
            var waitWhy = '';
            var canWait = false;
            if (refCode === 'E_FOOD_SLOTS_ZERO') { canWait = true; waitWhy = '等食物次数恢复'; }
            else if (refCode === 'E_MEDIC_EXHAUSTED') {
              // 医疗包没了但仓库里还有面包：等食物次数回来就能继续吃 → 也属于「等待」而不是「停机」
              var breadLeft = await autoBreadCountNow();
              if (breadLeft === null) { log('warn', 'AUTO', '库存读不到，不敢空等 45 分钟：按旧规则停机'); }
              else if (breadLeft > 0) { canWait = true; waitWhy = '等食物次数恢复（面包还有 ' + breadLeft + ' 份）'; }
              else { log('info', 'AUTO', '医疗包和面包都没了：等次数也没用，按旧规则停机'); }
            }
            if (canWait) {
              var waitMs2 = autoSupplyWaitMs(gu);
              autoWaitBegin(refCode, waitWhy, waitMs2);
              log('info', 'AUTO', '进入等待：' + ((ref && ref.note) || refCode) + '；' + waitWhy + '，预计 ' + autoClockText(waitMs2) + ' 自动继续（脚本仍在运行，不用点「开始」）');
              // 2026-12-09：等待不再是「黑箱睡 45 分钟」—— 分片心跳让面板数字与倒计时一直动（见 autoWaitSleep）
              var waitRes = await autoWaitSleep(waitMs2);
              autoWaitEnd();
              if (waitRes && waitRes.code === 'E_USER_STOP') {
                log('warn', 'AUTO', '等待期间用户点了停止：本轮立即结束（不占着循环）');
                return autoStop('', '用户停止（等待食物次数期间）');
              }
              log('ok', 'AUTO', '等待结束（应该已经回了一次次数）：继续练级');
              AUTO.restockTries = 0;
              try { gu = await apiGetUser(); } catch (eWait2) { }
              continue;
            }
          }
          // #41：面包耗尽也是「这一轮自然跑完」，不是故障码（买前判的结论已写进 ref.buy）
          if (refCode === 'E_MEDIC_EXHAUSTED' || refCode === 'E_MEDIC_NOT_DUE' || refCode === 'E_SUPPLY_EXHAUSTED' || refCode === 'E_SUPPLY_QTY_UNKNOWN' || refCode === 'E_BREAD_EXHAUSTED' || refCode === 'E_BREAD_EAT_OFF') {
            log('info', 'AUTO', '能量用完，本轮到此为止：' + ((ref && ref.note) || refCode));
            AUTO.lastSoftStop = refCode;   // 2026-12-06：软停原因留下来，自动续跑要靠它
            stopped = null;
            break;
          }
          stopped = ref || { code: 'E_REFILL_FAILED', note: '' };
          break;
        }
        await autoSleep(AUTO.STEP_MS);
        gu = await apiGetUser();
      }

      autoMark('quests');
      var qr = null;
      if (cfg.ui && cfg.ui.questAuto === false) {
        log('info', '战役', '任务开关关着：本轮不扫不领');
      } else {
        // 2026-12-06 Human：开关打开就默认扫一遍并领掉已完成的，不再需要点按钮
        try { qr = await questScan(true); if (qr && qr.claimed) AUTO.claims += qr.claimed; } catch (e) { log('warn', '战役', '扫/领失败（继续跑）：' + ((e && e.message) || e)); }
        try { if (!(cfg.ui && cfg.ui.dailyAuto === false)) await dailyScan(true); } catch (e) { }
        // 2026-12-06 Human：战役动作链（第一格 BUY_WEAPON）。一轮最多做一次，失败不打断练级。
        try {
          if (cfg.ui && cfg.ui.questActions === true && !AUTO.questActed) {
            var qb = await questBuyByType('BUY_WEAPON');
            AUTO.questActed = true;
            if (qb && qb.ok && qb.bought > 0) {
              log('ok', 'QUEST', '战役#' + qb.quest.id + '：买到 ' + qb.bought + ' 件（花 ' + fmtNum(qb.spent) + ' 本币），进度 ' + ((qb.progress && qb.progress.current) || '?') + '/' + qb.quest.value);
            } else if (qb && qb.quest) {
              log('info', 'QUEST', '战役#' + qb.quest.id + ' 这轮没买成：' + (qb.code || 'unknown'));
            } else if (qb) {
              log('info', 'QUEST', '战役这轮没有可自动做的格子：' + (qb.code || 'unknown') + (qb.note ? '（' + qb.note + '）' : ''));
            }
          }
        } catch (e) { }
      }

      var note = '训练 ' + AUTO.trained + ' 次／面包 ' + AUTO.foods + ' 个／医疗包 ' + AUTO.medics + ' 个／领奖 ' + AUTO.claims + ' 个';
      if (stopped) {
        autoStop(stopped.code, stopped.note || note);
      } else {
        autoStop('', note);
      }
      autoMark('export');
      // 2026-12-07 Human：跑完不要自己下载排查包（他没点导出，Downloads 里却一直堆 txt）。
      // 只把包拼好留在内存；要文件就点面板「日志 → 导出」。
      var ex = (cfg.ui && cfg.ui.autoExport === true) ? autoFinish() : { ok: false, code: 'E_EXPORT_OFF', note: '自动导出已关：要文件请点「日志 → 导出」' };
      return { ok: !stopped, code: stopped ? stopped.code : '', note: note, export: ex, quests: qr };
    } catch (e) {
      // 2026-12-09：主循环里别的位置撞 406（属性点回读、心跳、补货下单等）也先试自动过验证，过了重跑一轮。
      var codeAll = autoErrorCode(e);
      if (codeAll === 'E_ANTIBOT_406') {
        var hb1 = await autoAntibotHeal('练级主循环');
        if (hb1 && hb1.ok) {
          await autoSleep(1600);
          try { return await autoRunOnce(); } catch (eHb1) { }
        }
      }
      // 2026-12-09 2 号实测：某一条接口被浏览器拦下，不该等于「整批练级结束」。整轮里只有这一条挂了，
      // 就等 5 秒重来，最多 3 次；3 次都栽在同一条上才收尾（还是这个码，不再说 VPN 断）。
      if (codeAll === 'E_FETCH_BLOCKED' && (AUTO.fetchBlockRetries || 0) < 3) {
        AUTO.fetchBlockRetries = (AUTO.fetchBlockRetries || 0) + 1;
        log('warn', 'AUTO', '这条接口被浏览器拦下了（第 ' + AUTO.fetchBlockRetries + '/3 次重试）：' + ((e && e.message) || ''));
        await autoSleep(5000);
        try { return await autoRunOnce(); } catch (eFb) { }
      }
      return autoStop(codeAll, (e && e.message) || String(e));
    } finally {
      AUTO.running = false;
      if (AUTO._restoreP1 === false) { cfg.modules.p1 = false; saveCfg(); }
      AUTO._restoreP1 = null;
    }
  }

  // ── 训练写：先点页面按钮，再退回接口 ───────────────────────────────────
  //   真机抓包实测：按钮点下去是本站客户端发 POST /account/train（带它自己的请求头），与直调同一端点；
  //   直调也确实会把 trainings_today 加上去。两条都算数，按钮顺带把页面刷新、动画走完，更像人在玩。
  //   带 donation_item_id 的不能走按钮 —— 按钮只认页面当前选中的捐赠项。
  var uiTrainProbe = { ok: 0, fail: 0, last: null };
  async function uiTrainClick() {
    try {
      var btn = document.querySelector('button.training-session-submit');
      if (!btn) return { ok: false, code: 'E_UI_NO_BUTTON' };
      var seen = false;
      var of = window.fetch;
      window.fetch = function (u, o) {
        try { var q = String((u && u.url) || u); if (q.indexOf('/account/train') >= 0) seen = true; } catch (e) { }
        return of.apply(this, arguments);
      };
      var t0 = Date.now();
      try { btn.click(); } catch (e) { }
      while (!seen && (Date.now() - t0) < 3000) await new Promise(function (r) { setTimeout(r, 150); });
      window.fetch = of;
      if (seen) { uiTrainProbe.ok++; uiTrainProbe.last = 'ok'; return { ok: true }; }
      uiTrainProbe.fail++; uiTrainProbe.last = 'E_UI_NO_REQUEST';
      return { ok: false, code: 'E_UI_NO_REQUEST' };
    } catch (e) { return { ok: false, code: 'E_UI_ERR', err: (e && e.message) || String(e) }; }
  }
  async function trainWrite(form) {
    var pc = (cfg && cfg.p1) || {};
    var donate = !!(form && form.donation_item_id);
    // 2026-12-06：只有真在训练页（或页面上有训练按钮）才点按钮；在别处它必然失败，
    // 打 E_UI_NO_REQUEST 会让人误以为“没体力了”。其余页面静默走接口直调。
    if (!donate && pc.uiTrain === true) {
      var onTrainPage = /\/training/i.test(String((window.location && window.location.pathname) || ''));
      var btnNow = document.querySelector('button.training-session-submit');
      if (!btnNow && !onTrainPage) return await apiWrite('/account/train', { method: 'POST', form: form || {} });
    }
    if (pc.uiTrain === true && !donate) {
      var r0 = await uiTrainClick();
      if (r0.ok) {
        await new Promise(function (x) { setTimeout(x, 1200); });
        var data = {};
        try { var ov = await apiRead('/training/overview', { method: 'GET' }); if (ov && ov.data) data.trainings_today = ov.data.trainings_today; } catch (e) { }
        try {
          var gu = await apiGetUser();
          if (gu && gu.data) {
            data.energy = gu.data.energy;
            data.level = { level: gu.data.level, exp: gu.data.exp, expRequired: gu.data.next_level_exp };
          }
        } catch (e) { }
        return { code: 200, json: { code: 200, data: data, uiTrain: true } };
      }
      // 不在训练页时没有那个按钮：只说一次，之后安静走接口，免得每轮一行 warn 刷屏
      if (r0.code === 'E_UI_NO_BUTTON') {
        if (!state._uiNoBtnWarned) { state._uiNoBtnWarned = true; log('info', 'P1', '当前页没有训练按钮（不在训练页），训练改走接口直调'); }
      } else {
        log('warn', 'P1', '页面训练按钮没发出请求（' + (r0.code || '') + '），退回接口直调');
      }
    }
    return await apiWrite('/account/train', { method: 'POST', form: form || {} });
  }
  function autoTrainSummary(r) {
    var d = (r && r.data) || {};
    var lv = d.level || {};
    var bits = [];
    if (d.xp_gained != null) bits.push('+' + d.xp_gained + ' 经验');
    if (d.energy != null) bits.push('体力 ' + d.energy);
    if (lv.level != null) bits.push('Lv' + lv.level + ' ' + (lv.exp != null ? lv.exp : '?') + '/' + (lv.expRequired != null ? lv.expRequired : '?'));
    if (d.trainings_today != null) bits.push('今日第 ' + d.trainings_today + ' 次');
    return bits.length ? bits.join('　') : '服务端未回训练读数';
  }

  // 面板按钮：一个动作两态（开始 / 停止）
  function autoToggle() {
    if (AUTO.running) {
      autoStop('E_STOPPED_BY_USER', '人工停止');
      return { ok: true, code: 'E_STOPPED_BY_USER' };
    }
    // 2026-12-09：总开关没开时启动，所有请求都会被 apiRead 自己的闸门挡掉（sc=0 → 旧逻辑误报「网络断了」）。
    // 这里先兜一层：直接把话说清，别启动，也不要给出假的断网结论。
    if (!cfg.master) {
      log('err', 'AUTO', '已停止：总开关还没打开，脚本一个请求都不发（跟 VPN/网络无关）');
      log('warn', 'AUTO', '怎么办：先把面板顶上的「全自动」总开关拨开，再点「开始」');
      return { ok: false, code: 'E_MASTER_OFF' };
    }
    // 2026-12-09：人点「开始」= 重新发牌，自动过验证的计数从 0 起（自动续跑不清零，避免风控反复弹时无限试）
    AUTO.heal406 = 0;
    // 2026-12-06 Human：练级模式一启动，赚金币模式的开关自动关闭（两个模式二选一）
    try {
      if (!goldModeOn()) {
        var hadGold = !!(cfg.ui && (cfg.ui.autoMine === true || cfg.ui.autoCourier === true));
        if (hadGold) {
          cfg.ui.autoMine = false;
          cfg.ui.autoCourier = false;
          saveCfg();
          log('info', '模式', '练级模式启动 → 赚金币开关已自动关闭（两个模式二选一）');
          try { renderGoldSec(); } catch (e) { }
          try { renderViewSw(); } catch (e) { }
        }
      }
    } catch (e) { }
    autoRunOnce();
    return { ok: true, started: true };
  }

  function injectStyle() {
    var css = [
      '#ecl-auto-panel{position:fixed;right:12px;top:12px;width:min(330px,calc(100vw - 16px));max-height:calc(100vh - 16px);display:flex;flex-direction:column;z-index:2147483400;',
      'background:transparent;color:#d7dde5;border:none;border-radius:10px;',
      'font:12px/1.55 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif;box-shadow:none;overflow:visible}',
      '#ecl-auto-panel *{box-sizing:border-box}',
      '#ecl-auto-panel .ecl-head{display:flex;align-items:center;justify-content:flex-start;gap:6px;padding:7px 10px;width:fit-content;box-sizing:border-box;background:rgba(27,31,38,.97);border:1px solid #2b3038;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.38);cursor:move;user-select:none;touch-action:none}',
      '#ecl-auto-panel .ecl-title{font-size:14px;font-weight:600;letter-spacing:0;line-height:1.3;white-space:nowrap}',
      '#ecl-auto-panel .ecl-title b{font-weight:400;color:#8b949e;margin-left:4px}',
      '#ecl-auto-panel .ecl-title i{font-style:normal;font-size:10px;line-height:1.7;color:#3fb950;border:1px solid #2a4a33;border-radius:3px;padding:0 4px;margin-left:6px}',
      '#ecl-auto-panel .ecl-headright{display:flex;align-items:center;gap:6px}',
      '#ecl-auto-panel .ecl-collapse{width:20px;height:20px;line-height:16px;font-size:12px;text-align:center;background:#252a33;color:#c9d1d9;border:1px solid #333a45;border-radius:5px;cursor:pointer;padding:0}',
      '#ecl-auto-panel .ecl-sw{position:relative;display:inline-block;width:34px;height:18px;cursor:pointer}',
      '#ecl-auto-panel .ecl-sw input{opacity:0;width:0;height:0;position:absolute}',
      '#ecl-auto-panel .ecl-sw span{position:absolute;inset:0;background:#3a4150;border-radius:999px;transition:.15s}',
      '#ecl-auto-panel .ecl-sw span:before{content:"";position:absolute;width:14px;height:14px;left:2px;top:2px;background:#c9d1d9;border-radius:50%;transition:.15s}',
      '#ecl-auto-panel .ecl-sw input:checked+span{background:#2f7d43}',
      '#ecl-auto-panel .ecl-sw input:checked+span:before{transform:translateX(16px);background:#fff}',
      '#ecl-auto-panel .ecl-body{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 10px 10px;margin-top:4px;background:rgba(16,18,22,.96);border:1px solid #2b3038;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.38)}',
      '#ecl-auto-panel.collapsed .ecl-body{display:none}',
      '#ecl-auto-panel.off .ecl-body{opacity:.55}',
      '#ecl-auto-panel .ecl-sec{margin-bottom:6px}',
      '#ecl-auto-panel .ecl-row{display:flex;gap:8px;align-items:baseline;padding:1px 0}',
      '#ecl-auto-panel .ecl-row .k{flex:0 0 auto;min-width:64px;max-width:44%;color:#8b949e;white-space:normal;word-break:normal;line-height:1.45}',
      '#ecl-auto-panel .ecl-row .v{flex:1 1 auto;min-width:0;word-break:normal;overflow-wrap:anywhere;line-height:1.45}',
      '#ecl-auto-panel .mono{font-family:ui-monospace,Consolas,monospace}',
      '#ecl-auto-panel .muted{color:#7d8490}',
      '#ecl-auto-panel .warn{color:#d29922}',
      '#ecl-auto-panel .lv{color:#58a6ff;font-weight:600}',
      '#ecl-auto-panel .ecl-pbar{display:inline-block;width:70px;height:5px;background:#2b3038;border-radius:3px;margin-left:6px;vertical-align:middle;overflow:hidden}',
      '#ecl-auto-panel .ecl-pbar i{display:block;height:100%;background:#3fb950}',
      '#ecl-auto-panel .ecl-alert{margin-top:4px;padding:6px 8px;border:1px solid #6b2b2b;background:#2a1616;color:#ffb3b3;border-radius:6px;line-height:1.5}',
      '#ecl-auto-panel.ecl-alerting{box-shadow:0 0 0 2px #e0533a,0 8px 30px rgba(0,0,0,.5);animation:eclAlertPulse 1.6s ease-in-out infinite}',
      '@keyframes eclAlertPulse{0%,100%{box-shadow:0 0 0 2px rgba(224,83,58,.85),0 8px 30px rgba(0,0,0,.5)}50%{box-shadow:0 0 0 5px rgba(224,83,58,.35),0 8px 30px rgba(0,0,0,.5)}}',
      '#ecl-auto-panel .ecl-lognew{position:sticky;bottom:6px;margin-left:auto;display:none}',
      '#ecl-auto-panel .ecl-lognew.on{display:block}',
      '#ecl-auto-panel .ecl-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}',
      '#ecl-auto-panel .ecl-chip{font-size:11px;padding:1px 6px;border-radius:999px;border:1px solid #2f3540;background:#1d222a;color:#a9b2bd}',
      '#ecl-auto-panel .ecl-chip.done{border-color:#2a4a33;background:#16241b;color:#56d364}',
      '#ecl-auto-panel .ecl-chip.todo{border-color:#2f3540;color:#8b949e}',
      '#ecl-auto-panel .ecl-tbl{width:100%;border-collapse:collapse;margin-top:3px;font-size:11px}',
      '#ecl-auto-panel .ecl-tbl th{font-weight:400;color:#8b949e;text-align:left;border-bottom:1px solid #262c34;padding:2px 0}',
      '#ecl-auto-panel .ecl-tbl td{padding:2px 0;border-bottom:1px dashed #1f242b}',
      '#ecl-auto-panel .ecl-tbl .r{text-align:right}',
      '#ecl-auto-panel .ecl-txrow{display:flex;gap:6px;font-size:11px;padding:1px 0;border-bottom:1px dashed #1f242b}',
      '#ecl-auto-panel .ecl-txrow .t{flex:0 0 70px;color:#7d8490;font-family:ui-monospace,Consolas,monospace}',
      '#ecl-auto-panel .ecl-txrow .d{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#ecl-auto-panel .ecl-txrow .a{flex:0 0 auto;font-family:ui-monospace,Consolas,monospace}',
      '#ecl-auto-panel .ecl-txrow .a.in{color:#56d364}',
      '#ecl-auto-panel .ecl-txrow .a.out{color:#f85149}',
      '#ecl-auto-panel .ecl-mod{font-size:11px;padding:1px 6px;border-radius:5px;margin-right:4px;border:1px solid #2f3540;color:#8b949e}',
      '#ecl-auto-panel .ecl-mod.on{border-color:#2a4a33;color:#56d364}',
      '#ecl-auto-panel .ecl-mod.lock{opacity:.55}',
      '#ecl-auto-panel .ecl-acts{display:flex;gap:6px;margin:6px 0 2px;flex-wrap:nowrap}',
      '#ecl-auto-panel .ecl-act{display:flex;flex-direction:column;gap:2px;flex:1 1 auto}',
      '#ecl-auto-panel .ecl-hint{font-size:11px;line-height:1.3;color:#8b95a5;text-align:center}',
      '#ecl-auto-panel .ecl-btn{flex:1 1 auto;padding:4px 8px;border-radius:6px;border:1px solid #333a45;background:#232830;color:#c9d1d9;cursor:pointer;font-size:11px}',
      '#ecl-auto-panel .ecl-btn:hover{background:#2b313b}',
      '#ecl-auto-panel .ecl-btn.primary{border-color:#2f6f3f;background:#1d3323;color:#7ee787}',
      '#ecl-auto-panel .ecl-btn.danger{border-color:#6b2b2b;background:#2a1616;color:#ffb3b3}',
      '#ecl-auto-panel .ecl-btn.sm{margin-left:6px;padding:1px 6px;flex:0 0 auto}',
      // 2026-12-06 Human：日志是第二层——主界面不占地方，点「日志」才整页显示
      '#ecl-auto-panel .ecl-logpage{display:none}',
      '#ecl-auto-panel .ecl-logpage .ecl-logbig{max-height:min(56vh,420px);overflow:auto;background:#12151a;border:1px solid #232830;border-radius:6px;padding:5px 7px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.6}',
      '#ecl-auto-panel.ecl-logmode .ecl-logpage{display:block}',
      '#ecl-auto-panel.ecl-logmode .ecl-body > *:not(.ecl-logpage){display:none}',
      '#ecl-auto-panel.ecl-logmode .ecl-acts{display:none}',
      '#ecl-auto-panel.ecl-logmode .ecl-logpage .ecl-acts{display:flex}',
      '#ecl-auto-panel .ecl-btn.ecl-btn-lg{padding:6px 14px;font-size:12.5px;border-radius:8px}',
      // 2026-12-06 Human：设置是第二层页面，不再是展开折叠
      '#ecl-auto-panel .ecl-setrow{display:none}',
      '#ecl-auto-panel.ecl-setmode .ecl-setrow{display:flex}',
      '#ecl-auto-panel.ecl-setmode .ecl-mainrow{display:none}',
      '#ecl-auto-panel.ecl-setmode .ecl-body > .ecl-sec:not(.ecl-bread){display:none}',
      '#ecl-auto-panel.ecl-setmode .ecl-acts{display:none}',
      '#ecl-auto-panel .ecl-btn.ecl-runon{border-color:#8b2f2f;background:#3a1d1d;color:#ff9b9b}',
      '#ecl-auto-panel .ecl-li{color:#9aa4b0;white-space:pre-wrap;word-break:break-all}',
      '#ecl-auto-panel .ecl-li span{color:#5d6672}',
      '#ecl-auto-panel .ecl-li em{color:#6e7681;font-style:normal}',
      '#ecl-auto-panel .ecl-li.ok{color:#7ee787}',
      '#ecl-auto-panel .ecl-li.warn{color:#e3b341}',
      '#ecl-auto-panel .ecl-li.err{color:#ff7b72}',
      '#ecl-auto-panel .ecl-foot{margin-top:6px;color:#5d6672;font-size:10.5px}',
      '#ecl-auto-panel .ecl-gold{color:#e3b341;font-weight:600;margin-left:6px;white-space:nowrap}',
      '#ecl-auto-panel .ecl-hintline{display:block;margin-top:1px;font-size:10.5px;line-height:1.35;color:#6f7a89}',
      '#ecl-auto-panel .ecl-sub{color:#6f7a89;font-size:12px}',
      /* 2026-12-06 Human：主界面只留 出口IP/账号/经验/金币/能量/食物 + 两个模式入口；其余进二级页 */
      '#ecl-auto-panel[data-view="main"] .ecl-bread,#ecl-auto-panel[data-view="main"] .ecl-procure,#ecl-auto-panel[data-view="main"] .ecl-steps,#ecl-auto-panel[data-view="main"] .ecl-p1,#ecl-auto-panel[data-view="main"] .ecl-p2,#ecl-auto-panel[data-view="main"] .ecl-p2x,#ecl-auto-panel[data-view="main"] .ecl-p3,#ecl-auto-panel[data-view="main"] .ecl-mods,#ecl-auto-panel[data-view="main"] .ecl-goldsec,#ecl-auto-panel[data-view="main"] .ecl-acts,#ecl-auto-panel[data-view="main"] .ecl-foot{display:none}',
      '#ecl-auto-panel[data-view="level"] .ecl-goldsec{display:none}',
      '#ecl-auto-panel[data-view="gold"] .ecl-ip,#ecl-auto-panel[data-view="gold"] .ecl-acct,#ecl-auto-panel[data-view="gold"] .ecl-bars,#ecl-auto-panel[data-view="gold"] .ecl-bread,#ecl-auto-panel[data-view="gold"] .ecl-procure,#ecl-auto-panel[data-view="gold"] .ecl-steps,#ecl-auto-panel[data-view="gold"] .ecl-p1,#ecl-auto-panel[data-view="gold"] .ecl-p2,#ecl-auto-panel[data-view="gold"] .ecl-p2x,#ecl-auto-panel[data-view="gold"] .ecl-p3,#ecl-auto-panel[data-view="gold"] .ecl-mods,#ecl-auto-panel[data-view="gold"] .ecl-acts,#ecl-auto-panel[data-view="gold"] .ecl-foot{display:none}',
      // 2026-12-08 Human：导购页只放导购自己的东西 —— 练级/赚金币的区块（含设置表里的新手教程行）一律不显示
      '#ecl-auto-panel[data-view="guide"] .ecl-ip,#ecl-auto-panel[data-view="guide"] .ecl-acct,#ecl-auto-panel[data-view="guide"] .ecl-bars,#ecl-auto-panel[data-view="guide"] .ecl-bread,#ecl-auto-panel[data-view="guide"] .ecl-procure,#ecl-auto-panel[data-view="guide"] .ecl-steps,#ecl-auto-panel[data-view="guide"] .ecl-p1,#ecl-auto-panel[data-view="guide"] .ecl-p2,#ecl-auto-panel[data-view="guide"] .ecl-p2x,#ecl-auto-panel[data-view="guide"] .ecl-p3,#ecl-auto-panel[data-view="guide"] .ecl-mods,#ecl-auto-panel[data-view="guide"] .ecl-acts,#ecl-auto-panel[data-view="guide"] .ecl-foot{display:none}',
      '#ecl-auto-panel .ecl-modebtn{padding:7px 12px;font-size:13px;border-radius:8px;color:#8ab4f8;border-color:#2f4d70;background:#16202c}',
      '#ecl-auto-panel .ecl-modebtn:hover{background:#1d2b3b}',
      '#ecl-auto-panel .ecl-modebtn.primary{border-color:#3c6ea5;background:#1b3350}',
      '#ecl-auto-panel .ecl-goldbtn{color:#8ab4f8;border-color:#2f4d70}',
      '#ecl-auto-panel .ecl-viewrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '#ecl-auto-panel .ecl-prio{flex:0 0 auto;margin-left:auto;text-align:right;font-size:12px;font-weight:600;color:#5aa9ff}',
      /* 2026-12-06 Human：导购批注要黄色、鲜艳一点 */
      '#ecl-auto-panel .ecl-goldbtn{flex:0 0 88px;width:88px;box-sizing:border-box;text-align:center;padding-left:0;padding-right:0}',
      '#ecl-auto-panel .ecl-guide{color:#ffcf3d;font-weight:600;font-size:12px}',
      '#ecl-auto-panel .ecl-gsel{background:#12151a;color:#d7dde5;border:1px solid #2b3038;border-radius:6px;padding:2px 4px;font-size:12px}',
      '#ecl-auto-panel .ecl-goldsec input[data-gmineh],#ecl-auto-panel .ecl-goldsec input[data-gtq]{background:#0d1013;color:#e3b341;border:1px solid #46505c;border-radius:6px;padding:2px 3px;font-size:12px;text-align:center}',
      '#ecl-auto-panel .ecl-vernum{color:#e3b341;font-weight:700;font-size:13px;letter-spacing:.2px}',
      '#ecl-auto-panel .ecl-vernum:hover{color:#ffd479}',
  '#ecl-auto-panel .ecl-row{font-size:13px}',
  '#ecl-auto-panel .ecl-row .k{font-size:12.5px}',
      '#ecl-auto-panel input[type=text],#ecl-auto-panel input[type=number]{background:#12151a;color:#d7dde5;border:1px solid #333a45;border-radius:5px;padding:1px 5px;font:inherit;width:6.5em;max-width:100%}',
      '#ecl-auto-panel select{background:#12151a;color:#d7dde5;border:1px solid #333a45;border-radius:5px;padding:1px 3px;font:inherit;max-width:100%}',
      '#ecl-auto-panel input[type=checkbox]{accent-color:#2f7d43;width:15px;height:15px;vertical-align:-2px}',
      '#ecl-auto-panel .ecl-row .v select{max-width:100%}',
      '@media (max-width:640px){#ecl-auto-panel{width:calc(100vw - 16px);right:8px;top:8px;max-height:calc(100vh - 16px)}#ecl-auto-panel .ecl-row .k{min-width:56px;font-size:11.5px}}',
      '@media (max-height:560px){#ecl-auto-panel{max-height:calc(100vh - 8px)}}'
    ].join('');
    try {
      if (typeof GM_addStyle === 'function') { GM_addStyle(css); return; }
    } catch (e) {}
    var st = document.createElement('style');
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  // ───────────────────────── 启动 ─────────────────────────

  function boot() {
    installHooks();
    injectStyle();
    mountPanel();
    log('info', '启动', 'v' + VERSION + ' 已加载（全自动，单实例 ' + myLockId + '）');

    // 旧日志回填，便于跨刷新排查
    var old = rawGet(keyFor('log'));
    if (Array.isArray(old) && old.length && !state.logs.length) {
      state.logs = old.slice(-40);
      renderLogSafe();
    }

    // 恢复人工确认过的出口记录
    var conf = rawGet(keyFor('ipConfirm'));
    if (conf && conf.ip) state.ipConfirmed = conf;

    scanStorageForToken();
    if (cfg.master && cfg.modules.p0) {
      if (state.token) scheduleProbe('首次加载', 800);
      else {
        log('info', '启动', '等待登录态：在游戏里点一下任意功能后自动巡检');
        // token 迟迟不来时做一次最多 20 次的轻量轮询（只读 localStorage，不发请求）
        var tries = 0;
        var probedOnToken = false;   /* #161 登录态一出现就巡检一次，不必等用户点按钮 */
        var iv = setInterval(function () {
          tries++;
          scanStorageForToken();
          if (state.token && cfg.master && !probedOnToken) { probedOnToken = true; scheduleProbe('发现登录态', 500); }
          if (state.token || tries > 20 || !cfg.master) clearInterval(iv);
        }, 1500);
      }
    } else {
      // 2026-12-08：新注入用户默认 master=false（FIRST_RUN_OFF），这句就是给他的第一行提示
      log('warn', '启动', cfgFirstRun
        ? '首次注入：总开关与所有自动化开关默认关闭，不发起任何请求；要跑请在面板勾上「总开关」，再到设置里逐项勾选'
        : '总开关或 P0 模块关闭，不发起任何请求');
    }

    // 自动巡检（#161 起默认开，20 分钟一次；复用这一个 setInterval，不新开定时器）
    if (cfg.autoRefreshSec > 0) {
      setInterval(function () { if (!pauseIfNeeded()) probe('定时').catch(function () {}); }, cfg.autoRefreshSec * 1000);
    }

    // 2026-12-09：教程自动做到一半被页面切换打断时，新文档起来后自己接着做（见 tutAutoKick）
    try { tutAutoKick(); } catch (e) { log('warn', '教程', '续跑钩子失败：' + String((e && e.message) || e)); }

    // 页面路由变化（SPA）后补一次巡检
    try {
      var lastHref = location.href;
      setInterval(function () {
        if (location.href !== lastHref) { lastHref = location.href; if (!pauseIfNeeded()) scheduleProbe('路由变化', 1200); }
      }, 2000);
    } catch (e) {}
  }

  function whenReady(fn) {
    if (document.body) { fn(); return; }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { setTimeout(fn, 0); }, { once: true });
    } else setTimeout(fn, 0);
  }
  whenReady(function () { try { boot(); } catch (e) { try { console.error('[Eclesiar] boot 失败', e); } catch (e2) {} } });

  // ───────────────────────── P3 值班循环（默认关） ─────────────────────────
  // 依据：watch/p3-watchdog-spec.md §1.1（八状态）、§2（H1–H10 判据）、§4（键名与心跳）、§5（边界）。
  // 原则：
  //   1) 状态名只沿用规格八态，不另造平行状态；卡面说的「sleeping」是 idle 的实现方式（无动作 → 零业务请求、零定时器），
  //      不是第九个状态名（P3_STATES 里查不到 sleeping，只有 p3State.mode === 'sleeping'）。
  //   2) 动作来自 P3_TABLE 数据表，不在循环里写 if 森林；加动作 = 往表里加一行。
  //   3) 通知只走注入接口 p3Hooks.notify（默认 null），不 import alert/ 任何文件。

  // #93：`pauseState` 保持 8 态枚举——`p3-watchdog-spec.md` §1.1 钉的是 8 个状态名，加第九个会破既有断言；
  // 出口 IP 冲突的具体原因由 `state.pauseReason` 文本承载，面板照原样显示，不另立状态名。
  var P3_STATES = ['idle', 'training', 'waiting_energy', 'paused_406', 'paused_auth', 'paused_forbidden', 'retry_backoff', 'stopped_by_user'];

  // classify() 输出 → 规格状态（classify 见 src/eclesiar-auto.user.js 的 makeP1Core，返回 ok/stop_all_antibot/stop_auth/stop_forbidden/retry/stop_train/fatal）。
  // fatal 没有对应状态：不发明第九态，保持当前态并停写（null 是显式契约，不是漏写）。
  var P3_CLASSIFY_MAP = {
    ok: 'idle',
    stop_train: 'waiting_energy',
    stop_all_antibot: 'paused_406',
    stop_auth: 'paused_auth',
    stop_forbidden: 'paused_forbidden',
    retry: 'retry_backoff',
    fatal: null
  };

  // 每日动作表：一行一个动作，前置条件 / 跳过原因 / 每日上限全在数据里。
  // pre(c) 返回 {ok:true} 或 {ok:false, reason:'<枚举值>'}；reason 只允许下列枚举，便于面板与断言共用。
  var P3_SKIP_REASONS = ['module_off', 'master_off', 'paused', 'energy_low', 'trained_today', 'daily_cap',
    'write_path_closed', 'no_offers', 'no_data',
    // 三态字段专用原因（jobs/jobs-spec.md，#32）：三种「不知道」必须分开记，不能合并成 no_data
    'blocked', 'blocked_unknown', 'field_missing', 'field_bad_type'];

  // 三态读法：服务端 Pj() 只返回 true / null，**永不返回 false**。
  //   raw === true      → 'yes'     （确定满足/被占用）
  //   raw === null      → 'unknown' （本页没有，但可能有下一页：未知，不许当「没有」）
  //   raw === undefined → 'missing' （字段被改名/没下发：要报警，不许当「没有」）
  //   其它（false/0/''） → 'bad_type'（不该出现的值：同样按未知处理）
  // 禁 `if (!raw)` / `!!raw` / `raw ? :` —— 那会把 null 与 false 一起吞成「没有」。
  // 出处：jobs/jobs-spec.md（#32，由 agent-1 转达）
  function p3Tri(raw) {
    if (raw === true) return 'yes';
    if (raw === false) return 'no';        // 服务端 Pj() 从不返回 false；显式 false 只可能来自本地夹具，按「确定没有」处理
    if (raw === null) return 'unknown';
    if (raw === undefined) return 'missing';
    return 'bad_type';
  }
  var P3_TABLE = [
    {
      id: 'train', label: '训练', module: 'p1', dailyCap: null,
      pre: function (c) {
        if (!c.modules.p1) return { ok: false, reason: 'module_off' };
        var energy = Number(c.ov.energy != null ? c.ov.energy : (c.gu && c.gu.energy != null ? c.gu.energy : NaN));
        var cost = Number(c.ov.energy_cost || 10);
        if (!isFinite(energy)) return { ok: false, reason: 'no_data' };
        if (c.ov.has_trained_today === true && !(c.ov.repeatable_training === true || Number(c.ov.repeatable_training) === 1)) return { ok: false, reason: 'trained_today' };
        if (!(energy >= Math.max(cost, 10))) return { ok: false, reason: 'energy_low' };
        if (c.dailyCap && c.counts.train >= c.dailyCap) return { ok: false, reason: 'daily_cap' };
        return { ok: true };
      }
    },
    {
      id: 'quests', label: '任务领取', module: 'p0', dailyCap: 8,
      pre: function (c) {
        if (!c.modules.p0) return { ok: false, reason: 'module_off' };
        // 领取是写路径，READ_SPEC/WRITE_SPEC 都还没登记该端点 → 只读登记可领条数，不假装能领
        if (!c.quests.writePath) return { ok: false, reason: 'write_path_closed' };
        if (!(c.quests.claimable > 0)) return { ok: false, reason: 'no_data' };
        if (c.counts.quests >= this.dailyCap) return { ok: false, reason: 'daily_cap' };
        return { ok: true };
      }
    },
    {
      id: 'jobs', label: '打工', module: 'p0', dailyCap: 1,
      // 每日上限不可静态判定：#32 查过 /jobs/* 与 /company/*，只有 wam.hasUsedFreeWam（免税额，不是次数），
      // 没有 shifts_today / maxShifts。故按 fail-closed 默认「每公司每日 1 班」，第 2 班必须由人显式开。
      limitSource: 'unknown-fail-closed',
      pre: function (c) {
        if (!c.modules.p0) return { ok: false, reason: 'module_off' };
        if (c.jobs.writePath !== true) return { ok: false, reason: 'write_path_closed' };
        // 三态必须先分流：缺键（字段改名）与 null（本页没有/未知）都不是「没阻塞」
        var blocked = p3Tri(c.jobs.blocked);
        if (blocked === 'missing') return { ok: false, reason: 'field_missing' };
        if (blocked === 'bad_type') return { ok: false, reason: 'field_bad_type' };
        if (blocked === 'unknown') return { ok: false, reason: 'blocked_unknown' };
        if (blocked === 'yes') return { ok: false, reason: 'blocked' };
        // blocking_reasons 白名单外的码会被客户端静默丢弃，故「原始数组非空」即视为有阻塞（fail-closed）
        if (p3Tri(c.jobs.hasBlockingReasons) === 'yes' || (c.jobs.rawReasonCount > 0)) {
          return { ok: false, reason: 'blocked' };
        }
        if (!(c.jobs.available > 0)) return { ok: false, reason: 'no_offers' };
        if (c.counts.jobs >= this.dailyCap) return { ok: false, reason: 'daily_cap' };
        return { ok: true };
      }
    },
    {
      id: 'market', label: '市场扫描', module: 'p2', dailyCap: 1,
      pre: function (c) {
        if (!c.modules.p2) return { ok: false, reason: 'module_off' };
        if (c.counts.market >= this.dailyCap) return { ok: false, reason: 'daily_cap' };
        return { ok: true };
      }
    }
  ];

  var p3Hooks = { notify: null, overview: null, user: null, train: null, quests: null, jobs: null, market: null, clock: null };

  var p3Round = { rounds: 0, writes: 0, requests: 0, timers: 0, stopped: false, stopReason: '',
    lastJobRawReasons: [], lastJobReasons: [] };
  var p3State = {
    state: 'idle', mode: 'awake', reason: '', skips: [], lastAt: 0,
    trained: 0, skipped: 0, daily: null, running: false, wakeAt: 0,
    beats: 0, beatTimer: null, beatMs: 0
  };

  function p3Now() { return typeof p3Hooks.clock === 'function' ? Number(p3Hooks.clock()) : Date.now(); }

  function p3ResetRound() {
    p3Round.rounds = 0; p3Round.writes = 0; p3Round.requests = 0; p3Round.timers = 0;
    p3Round.stopped = false; p3Round.stopReason = '';
  }

  // 通知解耦：默认 null 实现（什么都不做），由外部注入；循环绝不直接碰 alert/ 或任何 UI 弹窗
  function p3Notify(evt) {
    try { if (typeof p3Hooks.notify === 'function') p3Hooks.notify(evt); } catch (e) { }
  }

  function p3Day() {
    var d = new Date(p3Now());
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function p3Counts() {
    var day = p3Day();
    if (!p3State.daily || p3State.daily.date !== day) p3State.daily = { date: day, counts: {} };
    return p3State.daily.counts;
  }

  // 能量 ETA（毫秒）：够本就不给 ETA；依据 getuser.data.energy_bars 的 regen_period / next_regen_in
  function p3EnergyEtaMs(c) {
    var eb = (c.gu && c.gu.energy_bars) || {};
    var cost = Number(c.ov.energy_cost || 10);
    var cur = Number(eb.energy != null ? eb.energy : (c.ov.energy || 0));
    if (!isFinite(cur) || cur >= cost) return null;
    var period = Number(eb.energy_regen_period || 0);
    var nextIn = Number(eb.energy_next_regen_in || 0);
    if (!(period > 0)) return null;
    return Math.max(0, nextIn + Math.max(0, cost - cur - 1) * period) * 1000;
  }

  function p3NextWakeMs(c) {
    var out = [];
    var eta = p3EnergyEtaMs(c);
    if (eta != null) out.push(eta);
    var nt = Number(c.ov.next_train_time || 0);
    if (nt > 0) {
      var ntMs = nt > 1e12 ? nt : nt * 1000;
      if (ntMs > c.now) out.push(ntMs - c.now);
    }
    var lock = Number(c.lockUntil || 0);
    if (lock > c.now) out.push(lock - c.now);
    if (state.net && state.net.nextAt > c.now) out.push(state.net.nextAt - c.now);
    if (!out.length) return null;
    return Math.min.apply(null, out);
  }

  // #93：pauseState 之前写成 `locked ? 'paused_406' : 'paused_406'`，两侧同一字面量，等于恒等。
  // 现在按「谁写的 paused」分类：net.locked=true → 账号级 406 风控；否则 → 登录态/人工复核（paused_auth）。
  // 已知限制：出口 IP 冲突（state.paused 在 :397 写入）也落在 paused_auth 这一格，面板另用 pauseReason 文本区分；
  // 若要把 IP 冲突单列一态，需在 P3_STATES 增值，并同步 diag/panel-states.json（不在本卡写域）。
  // 分类依据是「谁写的 state.paused」（#93 判据：7 个写入点、2 类原因，auth 不走这条路）：
  //   net.locked=true → paused_406（6 个 406 写入点）
  //   其余            → paused_auth（含出口 IP 冲突，见下）
  // 已知限制：出口 IP 冲突（:397 写 state.paused）也落 paused_auth 这一格。它既不锁网络也不缺 token，
  // 按「面板每句话要对应一个用户动作」应当单列一态；但 P3_STATES 是 p3-watchdog-spec.md §1.1 钉死的 8 态，
  // 加第九态会破既有断言。折中：状态名给「需要人看一眼」，真正原因由 state.pauseReason 文本透出
  //（「同出口 IP 已被其它账号使用」），面板原样显示该文本，不加值。
  function p3PauseState(s) {
    if (!(s && s.paused)) return '';
    return (s.net && s.net.locked) ? 'paused_406' : 'paused_auth';
  }

  function p3Context(ov, gu, extra) {
    var counts = p3Counts();
    extra = extra || {};
    // 三态原样透传：undefined=缺键、null=未知、true=确定。任何一处都不许在上下文层「折叠成布尔」，
    // 否则下游只剩 true/false 两态，等于把「未知」和「没有」合并（jobs-spec.md #32）。
    var rawReasons = Array.isArray(extra.blockingReasons) ? extra.blockingReasons.slice()
      : (Array.isArray(p3Round.lastJobRawReasons) ? p3Round.lastJobRawReasons.slice() : []);
    return {
      now: p3Now(), master: cfg.master, modules: cfg.modules,
      paused: state.paused, pauseState: p3PauseState(state),
      lockUntil: (state.net && state.net.lockUntil) || 0,
      ov: ov || {}, gu: gu || {}, counts: counts,
      dailyCap: null,
      quests: { claimable: Number((ov && ov.claimable_quests) || 0), writePath: false },
      jobs: {
        available: Number((ov && ov.available_jobs) || 0),
        // writePath 只能由「写路径是否登记」决定；当前 /jobs/* 写路径未接入，故默认 false（fail-closed）
        writePath: extra.writePath === true,
        blocked: ('blocked' in extra) ? extra.blocked : undefined,
        hasBlockingReasons: ('hasBlockingReasons' in extra) ? extra.hasBlockingReasons : undefined,
        rawReasonCount: rawReasons.length,
        rawReasons: rawReasons
      }
    };
  }

  // 纯决策：给定上下文返回 {state, action, reason, skips, wakeAt}。不读全局、不发请求。
  function p3Decide(c) {
    var skips = [];
    if (!c.master) return { state: 'stopped_by_user', action: { id: 'none' }, reason: 'master_off', skips: skips, wakeAt: null };
    if (!c.modules.p3) return { state: 'stopped_by_user', action: { id: 'none' }, reason: 'module_off', skips: skips, wakeAt: null };
    if (c.paused) return { state: c.pauseState || 'paused_406', action: { id: 'none' }, reason: 'paused', skips: skips, wakeAt: (c.lockUntil > c.now ? c.lockUntil : null) };
    for (var i = 0; i < P3_TABLE.length; i++) {
      var a = P3_TABLE[i];
      var ctx = {}; for (var k in c) ctx[k] = c[k]; ctx.dailyCap = a.dailyCap;
      var p = a.pre(ctx);
      if (p.ok) return { state: a.id === 'train' ? 'training' : 'idle', action: { id: a.id, label: a.label }, reason: '', skips: skips, wakeAt: null };
      if (P3_SKIP_REASONS.indexOf(p.reason) < 0) p = { ok: false, reason: 'no_data' };
      skips.push({ id: a.id, reason: p.reason });
    }
    var ms = p3NextWakeMs(c);
    return { state: 'idle', action: { id: 'none' }, reason: 'sleeping', skips: skips, wakeAt: ms == null ? null : c.now + ms };
  }

  // ── 生产侧操作（全部经既有白名单；此处不新增任何端点） ──
  var p3Ops = {
    overview: async function () {
      if (typeof p3Hooks.overview === 'function') return await p3Hooks.overview();
      var d = await apiRead('/training/overview', { method: 'GET' });
      return (d && d.data) || {};
    },
    user: async function () {
      if (typeof p3Hooks.user === 'function') return await p3Hooks.user();
      var d = await apiGetUser();
      return (d && d.data) || {};
    },
    train: async function () {
      if (typeof p3Hooks.train === 'function') return await p3Hooks.train();
      return await P1.step({ targetLevel: cfg.targetLevel, donationItemId: (cfg.p1 && cfg.p1.donationItemId) || null });
    },
    quests: async function () {
      if (typeof p3Hooks.quests === 'function') return await p3Hooks.quests();
      var d = await apiRead('/account/getquestsprogress', { method: 'POST', form: {} });
      var list = ((d && d.data) || []).filter(function (q) {
        if (!q) return false;
        var done = q.is_completed === true || (Number(q.target) > 0 && Number(q.progress) >= Number(q.target)) || (q.progress && Number(q.progress.current) >= Number(q.progress.required || 1));
        return done === true;
      });
      var w = await p3WriteFor('quests', { quests: { claimableIds: list.map(function (q) { return q.id; }), claimable: list.length } });
      return { ok: !!w.ok, wrote: !!w.ok && !w.dryRun, dryRun: !!w.dryRun, write: w, claimable: list.length };
    },
    jobs: async function () {
      if (typeof p3Hooks.jobs === 'function') {
        var r = await p3Hooks.jobs();
        if (r && Array.isArray(r.blocking_reasons)) {
          // 双存储（jobs/jobs-spec.md #32）：客户端只认 6 个白名单码，非白名单值被**静默丢弃**。
          // 若只留过滤结果，服务端加第 7 个码时脚本会把「有阻塞」读成「无阻塞」——所以原始数组原样落台账。
          p3Round.lastJobRawReasons = r.blocking_reasons.slice();
          var allow = (cfg.p3 && Array.isArray(cfg.p3.jobReasonCodes)) ? cfg.p3.jobReasonCodes : null;
          p3Round.lastJobReasons = allow
            ? r.blocking_reasons.filter(function (x) { return allow.indexOf(x) >= 0; })
            : r.blocking_reasons.slice();
          if (p3Round.lastJobReasons.length !== p3Round.lastJobRawReasons.length) {
            log('warn', 'p3', '打工阻塞码含白名单外的值（' + p3Round.lastJobRawReasons.join(',') +
              '），已原样留档，按有阻塞处理');
            p3Notify({ kind: 'warn', code: 0, state: p3State.state, code_name: 'JOB_REASON_OUTSIDE_WHITELIST' });
          }
        }
        return r;
      }
      return { ok: false, statusCode: 0, reason: '打工状态只读端点未登记（需 jobs/ 的只读状态接口；本版只接写路径）' };
    },
    market: async function () {
      if (typeof p3Hooks.market === 'function') return await p3Hooks.market();
      var d = await apiRead('/market/get', { method: 'POST', form: {} });
      var offers = ((d && d.data && d.data.offers) || []);
      var w = await p3WriteFor('market', { market: { offers: offers } });
      // 市场行本版只读 + dry-run：真下单仍由 P2X 的 live 开关控制（写侧依赖 depth/ 与 race/）
      return { ok: true, wrote: false, dryRun: !!w.dryRun, write: w, offers: offers.length };
    }
  };

  // 把一次动作结果折算成状态；致命码一律「停写」，400 只跳该动作（方向相反，各有计数）
  function p3ApplyResult(r) {
    var sc = Number(r && r.statusCode) || 0;
    var ac = Number(r && r.apiCode) || 0;
    var cls = P1.classify(sc, ac);
    if (cls === 'ok') return { cls: cls, state: null };
    if (cls === 'stop_train') {
      p3State.state = 'waiting_energy'; p3State.skipped++;
      p3State.reason = '400（' + String((r && r.reason) || '') + '）只跳该动作，值班继续';
      return { cls: cls, state: 'waiting_energy' };
    }
    if (cls === 'stop_all_antibot') {
      p3Round.stopped = true; p3Round.stopReason = '406 风控锁';
      state.paused = true;
      state.pauseReason = '406 反爬锁：人工过码后点「我已过验证」';
      state.net.lockUntil = nextLockUntil(state.net.lockUntil, p3Now(), cfg.lockMs || 1800000);
      state.net.lock406Count = (state.net.lock406Count || 0) + 1;
      p1Persist();
      p3Notify({ kind: 'alert', code: 406, state: 'paused_406' });
      return { cls: cls, state: 'paused_406' };
    }
    if (cls === 'stop_auth' || cls === 'stop_forbidden') {
      p3Round.stopped = true; p3Round.stopReason = cls;
      p3Notify({ kind: 'alert', code: sc || (cls === 'stop_auth' ? 401 : 403), state: P3_CLASSIFY_MAP[cls] });
      return { cls: cls, state: P3_CLASSIFY_MAP[cls] };
    }
    if (cls === 'retry') {
      var bp = backoffPlan(0, state.net.streak || 0, Number((r && r.retryAfterSec) || 0), p3Now());
      state.net.streak = bp.streak; state.net.nextAt = p3Now() + bp.waitMs;
      p3State.reason = '退避 ' + bp.waitMs + 'ms';
      return { cls: cls, state: 'retry_backoff' };
    }
    p3Round.stopped = true; p3Round.stopReason = 'fatal';
    return { cls: 'fatal', state: null };
  }

  async function p3RunOnce(opt) {
    opt = opt || {};
    // 真睡闸门：上一轮判定「无事可做」且没到唤醒点，本次调用立刻返回，**连只读也不发**。
    // 没有这道闸门，外层 1 秒轮询会让脚本每秒各打一次 overview/getuser —— 那就是空转，不是休眠。
    if (!opt.force && p3State.mode === 'sleeping' && p3State.wakeAt && p3Now() < p3State.wakeAt) {
      return {
        stop: false, action: 'none', state: p3State.state, reason: 'sleeping（未到唤醒点，本轮零请求）',
        wakeAt: p3State.wakeAt, writes: p3Round.writes, requests: p3Round.requests, timers: p3Round.timers, slept: true
      };
    }
    p3Round.rounds++;
    var ov = {}, gu = {};
    try { ov = await p3Ops.overview(); p3Round.requests++; } catch (e) { ov = {}; }
    try { gu = await p3Ops.user(); p3Round.requests++; } catch (e) { gu = {}; }
    var c = p3Context(ov, gu);
    var d = p3Decide(c);
    p3State.state = d.state; p3State.skips = d.skips; p3State.reason = d.reason; p3State.lastAt = p3Now();
    p3Beat();
    if (d.action.id === 'none') {
      // 真睡：不排任何定时器（wakeAt 由上层决定是否 schedule，本轮本身零业务请求、零定时器）
      p3State.mode = 'sleeping';
      var idleMs = Number((cfg.p3 && cfg.p3.idleSleepMs) || 60000);
      p3State.wakeAt = d.wakeAt || (p3Now() + idleMs);
      log('info', 'P3', '无可执行动作 → sleeping（本轮零业务请求、零定时器）' + (d.wakeAt ? '；已知唤醒点 ' + new Date(d.wakeAt).toTimeString().slice(0, 8) : '；无已知唤醒点'));
      p3Persist(); renderSafe();
      return { stop: true, action: 'none', state: d.state, reason: d.reason, wakeAt: d.wakeAt || null, writes: p3Round.writes, requests: p3Round.requests, timers: p3Round.timers };
    }
    p3State.mode = 'awake';
    var isWrite = d.action.id === 'train';
    if (isWrite) p3Round.writes++;
    var r = await p3Ops[d.action.id]();
    if (r && r.ok) {
      p3Counts()[d.action.id] = (p3Counts()[d.action.id] || 0) + 1;
      if (d.action.id === 'train') { p3State.trained++; p3State.state = 'idle'; p3State.reason = '训练完成，排下一拍'; }
      else { p3State.state = 'idle'; p3State.reason = d.action.label + '完成'; }
    } else {
      var got = p3ApplyResult(r);
      if (got.state) p3State.state = got.state;
    }
    p3Persist(); renderSafe();
    return { stop: p3Round.stopped, action: d.action.id, state: p3State.state, reason: p3State.reason, writes: p3Round.writes, requests: p3Round.requests, timers: p3Round.timers };
  }

  // 一轮值班：循环 p3RunOnce；无动作时按 wakeAt 决定「睡多久」还是「不排定时器」
  async function p3Run(opt) {
    opt = opt || {};
    var max = Number(opt.maxRounds || (cfg.p3 && cfg.p3.maxRounds) || 5);
    var sleepCap = Number(opt.sleepCapMs || (cfg.p3 && cfg.p3.sleepCapMs) || 600000);
    var out = { rounds: 0, writes: 0, requests: 0, timers: 0, stopReason: '', state: p3State.state, last: null };
    for (var i = 0; i < max; i++) {
      if (!cfg.modules.p3) { out.stopReason = 'module_off'; break; }
      var d = await p3RunOnce();
      out.last = d; out.rounds = p3Round.rounds; out.writes = p3Round.writes; out.requests = p3Round.requests; out.timers = p3Round.timers;
      out.state = p3State.state;
      if (d.stop) { out.stopReason = d.action === 'none' ? 'sleeping' : p3Round.stopReason; break; }
      var wait = Number((cfg.p3 && cfg.p3.stepDelayMs) || 2500);
      if (d.action === 'none') break;
      if (wait > 0) { p3Round.timers++; out.timers = p3Round.timers; await new Promise(function (res) { setTimeout(res, Math.min(wait, sleepCap)); }); }
    }
    if (!out.stopReason && out.rounds >= max) out.stopReason = 'max_rounds';
    return out;
  }

  async function p3Start() {
    if (p3State.running) return;
    if (!cfg.modules.p3) { cfg.modules.p3 = true; saveCfg(); }
    p3State.running = true; writeExitMark('unclean');
    p3BeatStart();
    log('warn', 'P3', '值班循环启动（默认关 → 本次由人工开启）：step=' + (cfg.p3 && cfg.p3.stepDelayMs) + 'ms 单轮≤' + (cfg.p3 && cfg.p3.maxRounds));
    try {
      while (cfg.modules.p3 && cfg.master) {
        var r = await p3Run({ maxRounds: (cfg.p3 && cfg.p3.maxRounds) || 5 });
        log(r.stopReason === 'sleeping' ? 'info' : 'warn', 'P3', '本轮结束：' + r.stopReason + '（训练 ' + r.writes + ' 笔写 / 请求 ' + r.requests + ' / 定时器 ' + r.timers + '）');
        renderSafe();
        if (r.stopReason !== 'max_rounds') break;
        await new Promise(function (res) { setTimeout(res, (cfg.p3 && cfg.p3.cooldownMs) || 600000); });
      }
    } catch (e) {
      log('err', 'P3', '值班异常：' + (e && e.message || e));
    } finally {
      p3State.running = false; p3BeatStop(); renderSafe();
    }
  }

  function p3Stop() {
    cfg.modules.p3 = false; saveCfg(); p3State.running = false; p3State.mode = 'awake'; p3BeatStop();
    writeExitMark('clean');
    log('warn', 'P3', '值班循环已停止（exit=clean）');
    renderSafe();
  }

  // 心跳落盘：state 键沿用 p1Persist 的字段，新增 state / lockUntil / lock406Count（规格 §4.1）
  function p3Persist() {
    var prev = celliReadState();
    rawSet(keyFor('state'), {
      accId: state.accId, username: state.username, lastProbeAt: state.lastProbeAt, steps: state.steps,
      paused: state.paused, pauseReason: state.pauseReason,
      exit: state.exit || (prev && prev.exit) || null, exitAt: state.exitAt || null,
      state: p3State.state, mode: p3State.mode,
      lockUntil: (state.net && state.net.lockUntil) || 0, lock406Count: (state.net && state.net.lock406Count) || 0,
      p3At: p3State.lastAt
    });
    rawSet(keyFor('watch'), { lastBeatAt: p3State.lastBeatAt || 0, heartState: p3State.state, lastAlertAt: p3State.lastAlertAt || 0, alertCounts: p3State.alertCounts || {} });
  }

  function celliReadState() { try { return safeJSON(rawGet(keyFor('state'))) || null; } catch (e) { return null; } }

  function p3Beat() {
    var nowT = p3Now();
    // 心跳有两个来源（主循环每轮一次 + 30s 定时器），去重避免活跃轮次里 30s 内写两次：
    // 距上次心跳不足 beatMs/2 就跳过，两个来源都受益，时间戳也不再抖动（#36 按心跳年龄判活）。
    var half = Math.floor(Number((cfg.p3 && cfg.p3.beatMs) || 30000) / 2);
    if (p3State.lastBeatAt && (nowT - p3State.lastBeatAt) < half) return p3State.lastBeatAt;
    p3State.lastBeatAt = nowT;
    p3State.beats = (p3State.beats || 0) + 1;
    if (!cfg.modules.p3) return;
    rawSet(keyFor('watch'), { lastBeatAt: p3State.lastBeatAt, heartState: p3State.state, lastAlertAt: p3State.lastAlertAt || 0, alertCounts: p3State.alertCounts || {} });
  }

  // 心跳与主循环解耦：真睡期间主循环不发任何请求，但心跳是**本地 GM 写**、零网络。
  // 若把心跳挂在主循环上，sleeping→wakeAt 整段时间都不会写心跳，watch/ 判活与 #36 的崩溃接管会把安睡的进程当成僵尸。
  function p3BeatTick() {
    p3Beat();
    // 顺手看唤醒点：到点只落一条日志，真正的唤醒由主循环/上层调度决定（本函数绝不碰网络）
    if (p3State.mode === 'sleeping' && p3State.wakeAt && p3Now() >= p3State.wakeAt) {
      log('info', 'P3', '睡眠到点（心跳侧观察）：主循环可自然醒来');
    }
    return p3State.lastBeatAt;
  }

  function p3BeatStart() {
    if (p3State.beatTimer) return;
    var ms = Number((cfg.p3 && cfg.p3.beatMs) || 30000);
    p3State.beatMs = ms;
    p3State.beatTimer = setInterval(function () { try { p3BeatTick(); } catch (e) { } }, ms);
    if (p3State.beatTimer && typeof p3State.beatTimer.unref === 'function') p3State.beatTimer.unref();
  }

  function p3BeatStop() {
    if (p3State.beatTimer) { try { clearInterval(p3State.beatTimer); } catch (e) { } p3State.beatTimer = null; }
  }

  function renderP3Safe() { try { renderP3(); } catch (e) { } }
  function renderP3() {
    if (!el || !el.root) return;
    var box = el.root.querySelector('.ecl-p3');
    if (!box) return;
    var on = !!cfg.modules.p3;
    var sk = (p3State.skips || []).map(function (s) { return s.id + ':' + s.reason; }).join(' · ');
    box.innerHTML = [
      '<div class="ecl-sub">P3 值班循环 <span class="' + (on ? 'ecl-ok' : 'ecl-off') + '">' + (on ? '开' : '关') + '</span>' + (p3State.running ? ' <b class="ecl-warn">运行中</b>' : '') + '</div>',
      '<div class="ecl-row" title="规格 8 态之一；mode=sleeping 表示无动作且不排定时器"><span>状态</span><b>' + esc(p3State.state) + ' / ' + esc(p3State.mode) + '</b></div>',
      '<div class="ecl-row" title="本轮写请求数 / 业务请求数 / 定时器次数；sleeping 时三者都不涨"><span>本轮</span><b>' + p3Round.writes + ' 写 · ' + p3Round.requests + ' 请求 · ' + p3Round.timers + ' 定时器</b></div>',
      '<div class="ecl-row" title="每日动作表逐行的跳过原因（表驱动：加动作只加行，不改循环）"><span>动作表</span><b>' + esc(sk || '全部可执行') + '</b></div>',
      '<div class="ecl-row" title="最近一次心跳落盘时刻与 406 计数"><span>心跳</span><b>' + (p3State.lastBeatAt ? new Date(p3State.lastBeatAt).toTimeString().slice(0, 8) : '-') + ' · 406×' + (state.net.lock406Count || 0) + '</b></div>',
      '<div class="ecl-row"><span>最近</span><b>' + esc(p3State.reason || '-') + '</b></div>'
    ].join('');
  }

  // ─────────────────── P3 写路径接线（#57） ───────────────────

  // 错误判据表：复制自 errors/codes.json（#56 rev3，as-of 2026-12-02），不 import、不读文件。
  // 复制理由：篡改猴沙箱里读不到仓库文件；复制可以，隐瞒复制不行（README 有登记）。
  var P3_ERR_TABLE = [
    { id: 'E01', http: [200], scope: 'read', action: 'CONTINUE' },
    { id: 'E02', http: [400], scope: '/account/train', action: 'SKIP' },
    { id: 'E03', http: [400], scope: '/account/recoverhealth', action: 'BACKOFF' },
    { id: 'E04', http: [400], scope: '/market/create|/market/buy', action: 'STOP' },
    { id: 'E05', http: [401], scope: 'auth', action: 'STOP_ALERT' },
    { id: 'E06', http: [401], scope: '/server/info', action: 'CONTINUE' },
    { id: 'E07', http: [403], scope: 'auth', action: 'STOP_ALERT' },
    { id: 'E08', http: [403], scope: 'page', action: 'STOP' },
    { id: 'E09', http: [406], scope: 'write', action: 'STOP_ALERT' },
    { id: 'E10', http: [429], scope: 'all', action: 'BACKOFF' },
    { id: 'E11', http: [500, 502, 503, 504], scope: 'idempotent', action: 'BACKOFF' },
    { id: 'E12', http: [500, 502, 503, 504], scope: 'nonidempotent', action: 'STOP' },
    { id: 'E13', http: [0], scope: 'all', action: 'BACKOFF' },
    { id: 'E14', http: [], scope: 'all', action: 'UNKNOWN_ALERT' }
  ];

  // 非幂等写：5xx 不许重试。
  // 依据 jscache/bundle/index-TaM4Fto2.js @39236 function ln(e,t)（函数起点；「429 恒重试」的判据表达式在 ~39306）：
  // 429 恒重试；非幂等写（t=false）不重试；5xx 只在 ln(e,true) 才重试。
  // 另 @40748 if(!o.ok||!i||i.code>=400)：HTTP 200 但 body.code>=400 也算失败（判据表达式起点，非函数起点）。
  var P3_NONIDEMPOTENT = ['/account/train', '/war/fight', '/jobs/work', '/jobs/accept', '/quests/claim-reward', '/market/create', '/market/buy', '/market/cancel'];

  // 这是 P3 接线层自己的判定，**不改 classify()**（它被全脚本共用，改它等于动所有既有断言）。
  // 与 classify() 的三处已知差异被 harness 钉住：recoverhealth 400→BACKOFF、market 400→STOP、train 502→STOP。
  function p3ResolveAction(pathname, statusCode, apiCode) {
    var base = String(pathname || '').split('?')[0];
    var s = Number(statusCode || 0);
    var c = Number(apiCode || 0);
    var code = s || c;
    var nonIdem = P3_NONIDEMPOTENT.indexOf(base) >= 0;
    var write = nonIdem || !!WRITE_SPEC_P3[base] || !!WRITE_SPEC_P1[base] || !!WRITE_SPEC_P2[base];
    if (code === 200) return { action: 'CONTINUE', id: 'E01' };
    if (code === 0) return { action: 'BACKOFF', id: 'E13' };
    if (code === 401) return base === '/server/info' ? { action: 'CONTINUE', id: 'E06' } : { action: 'STOP_ALERT', id: 'E05' };
    if (code === 403) return { action: 'STOP_ALERT', id: 'E07' };
    if (code === 406) return { action: 'STOP_ALERT', id: 'E09' };
    if (code === 429) return { action: 'BACKOFF', id: 'E10' };
    if (code === 400) {
      if (base === '/account/train') return { action: 'SKIP', id: 'E02' };
      if (base === '/account/recoverhealth') return { action: 'BACKOFF', id: 'E03' };
      if (base === '/market/create' || base === '/market/buy') return { action: 'STOP', id: 'E04' };
      return { action: 'UNKNOWN_ALERT', id: 'E14' };
    }
    if (code >= 500) {
      if (!write) return { action: 'BACKOFF', id: 'E11' };
      return { action: 'STOP', id: 'E12' };
    }
    return { action: 'UNKNOWN_ALERT', id: 'E14' };
  }

  // 三行写路径的登记状态与上限，全部落成数据表（散落的 if 不合格）
  var P3_WRITE_PLAN = [
    {
      id: 'train', label: '训练', writePath: 'P1.train', status: 'wired', spec: 'spec/p1-training-spec.md',
      dailyCap: null, perRoundCap: 1, limitSource: 'energy-gate', dryRunOnly: false, dependsOn: [],
      stopOn: ['406', '401', '403', '500', 'blocked_unknown']
    },
    {
      id: 'quests', label: '任务领取', writePath: 'p3WriteQuests', status: 'wired', spec: 'quests/quest-graph.md:58 (POST /quests/claim-reward)',
      dailyCap: 8, perRoundCap: 1, limitSource: 'server-quest-gating', dryRunOnly: false, dependsOn: [],
      stopOn: ['406', '401', '403', '500', 'blocked_unknown'],
      note: '已完成未领取在接口层不可区分（reward_claimed 恒 false），靠本地台账幂等；400 requirements-not-met 只跳该条'
    },
    {
      id: 'jobs', label: '打工', writePath: 'p3WriteJobs', status: 'wired', spec: 'jobs/jobs-spec.md (POST /jobs/work · /jobs/accept)',
      dailyCap: 1, perRoundCap: 1, limitSource: 'unknown-fail-closed', dryRunOnly: false,
      dependsOn: [], stopOn: ['406', '401', '403', '500', 'blocked_unknown'],
      note: '每公司每日 1 班，第 2 班须人显式开（cfg.p3.jobsDailyCap>1）；间隔须 ≥ next_work_time 或 24h；blocking_reasons 原始数组与过滤结果双落'
    },
    {
      id: 'market', label: '市场（读 + dry-run）', writePath: 'p3WriteMarket', status: 'wired-readonly',
      spec: 'market/market-scope-spec.md · #28（写侧上限 5 为拍的，服务端真上限未知）',
      dailyCap: 5, perRoundCap: 1, limitSource: 'unknown-fail-closed', dryRunOnly: true,
      dependsOn: ['depth/', 'race/'],
      stopOn: ['406', '401', '403', '500', 'blocked_unknown'],
      note: '写侧依赖 depth/（可成交件数）与 race/（offerRemainingAmount 语义）结论；本版只读扫描 + dry-run 预览，真下单仍由 P2X 的 live 开关控制'
    }
  ];

  function p3Plan(id) {
    for (var i = 0; i < P3_WRITE_PLAN.length; i++) if (P3_WRITE_PLAN[i].id === id) return P3_WRITE_PLAN[i];
    return null;
  }

  // 逐行登记状态（面板与 README 用同一份数据，避免两处口径）
  function p3PlanRows() {
    return P3_WRITE_PLAN.map(function (p) {
      return {
        id: p.id, label: p.label, status: p.status, writePath: p.writePath, spec: p.spec,
        dailyCap: p.dailyCap, perRoundCap: p.perRoundCap, limitSource: p.limitSource,
        dryRunOnly: !!p.dryRunOnly, dependsOn: p.dependsOn.slice(), stopOn: p.stopOn.slice()
      };
    });
  }

  function p3DayKey() {
    var sd = state.serverDay;
    if (sd != null) return 'd' + String(sd);
    return 'd' + new Date(p3Now()).toISOString().slice(0, 10);
  }

  // 台账复用既有键（keyFor('ledger')），不新造第二套存储
  function p3LedgerArr() { return p2xLedger(); }

  function p3WasDone(rowId, sub) {
    var day = p3DayKey();
    return p3LedgerArr().some(function (e) {
      return e && e.kind === ('p3:' + rowId) && e.day === day && String(e.sub) === String(sub);
    });
  }

  function p3CountToday(rowId) {
    var day = p3DayKey();
    return p3LedgerArr().filter(function (e) { return e && e.kind === ('p3:' + rowId) && e.day === day; }).length;
  }

  function p3LedgerRecord(rowId, sub, status, detail) {
    return p2xRecord({ kind: 'p3:' + rowId, day: p3DayKey(), sub: String(sub == null ? '' : sub), status: status, at: p3Now(), detail: detail || '' });
  }

  function p3WriteGate(rowId) {
    var plan = p3Plan(rowId);
    if (!plan) return { ok: false, code: 'write_path_closed', detail: '未登记写路径' };
    if (plan.status === 'not_wired') return { ok: false, code: 'write_path_closed', detail: plan.dependsOn.join(',') };
    if (!cfg.master) return { ok: false, code: 'module_off', detail: '总开关关闭' };
    if (state.paused) return { ok: false, code: 'blocked_unknown', detail: '已暂停：' + (state.pauseReason || '') };
    if (p3Round.stopped) return { ok: false, code: 'blocked_unknown', detail: '本轮已停：' + (p3Round.stopReason || '') };
    var cap = plan.dailyCap;
    if (cap != null && p3CountToday(rowId) >= cap) return { ok: false, code: 'daily_cap', detail: '当日已 ' + cap + ' 次' };
    var dry = plan.dryRunOnly === true || !(cfg.p3 && cfg.p3.liveWrites === true);
    return { ok: true, plan: plan, dryRun: dry };
  }

  function p3IsWritePath(pathname) {
    var base = String(pathname || '').split('?')[0];
    return !!WRITE_SPEC_P3[base] || !!WRITE_SPEC_P1[base] || !!WRITE_SPEC_P2[base];
  }

  function p3Err(e) {
    return {
      statusCode: Number((e && (e.statusCode || e.status)) || 0),
      apiCode: Number((e && e.apiCode) || 0),
      data: (e && e.data) || null,
      message: String((e && e.message) || e || '')
    };
  }

  // 写失败统一按判据表分流：STOP 停本轮、STOP_ALERT 停本轮 + 告警、SKIP 只跳该条、BACKOFF 记退避
  function p3HandleWriteError(rowId, sub, path, e) {
    var info = p3Err(e);
    var dec = p3ResolveAction(path, info.statusCode, info.apiCode);
    p3LedgerRecord(rowId, sub, info.statusCode || 'err', dec.id + ' ' + info.message.slice(0, 80));
    if (dec.action === 'STOP_ALERT' || dec.action === 'STOP' || dec.action === 'UNKNOWN_ALERT') {
      p3Round.stopped = true; p3Round.stopReason = dec.id + ' ' + info.statusCode;
    }
    if (dec.action === 'STOP_ALERT' || dec.action === 'UNKNOWN_ALERT') {
      p3Notify({ kind: 'alert', code: info.statusCode || 0, row: rowId, entry: dec.id, action: dec.action });
    }
    if (info.statusCode === 406) {
      state.paused = true;
      state.pauseReason = '406 反爬锁：人工过码后点「我已过验证」';
      state.net.lockUntil = nextLockUntil(state.net.lockUntil, p3Now(), cfg.lockMs || 1800000);
      state.net.lock406Count = (state.net.lock406Count || 0) + 1;
      p1Persist();
    }
    log(dec.action === 'BACKOFF' ? 'warn' : 'error', 'P3', rowId + ' 写失败 ' + info.statusCode + ' → ' + dec.id + '/' + dec.action);
    return { ok: false, code: dec.id.toLowerCase(), action: dec.action, status: info.statusCode };
  }

  function assertP3Write(pathname, method) {
    var base = String(pathname || '').split('?')[0];
    var spec = WRITE_SPEC_P3[base];
    if (!spec) throw new Error('P3 未开放该写接口：' + base);
    if (method && method !== spec) throw new Error('方法不符：' + base + ' 只允许 ' + spec);
    return spec;
  }

  async function apiP3Write(pathname, form) {
    var base = String(pathname || '').split('?')[0];
    assertP3Write(base, 'POST');
    if (!cfg.p3 || cfg.p3.liveWrites !== true) throw new Error('dry-run：liveWrites 未打开，拒绝写请求：' + base);
    var headers = { 'Authorization': state.token || '', 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' };
    var f = form || {};
    var body = Object.keys(f).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(f[k]); }).join('&');
    state.net.calls++;
    var resp = await rawFetch(API + base, { method: 'POST', headers: headers, body: body, credentials: 'omit', cache: 'no-store' });
    var text = await resp.text();
    var json = null;
    try { json = JSON.parse(text); } catch (e) { }
    if (resp.status !== 200 || (json && json.code && Number(json.code) !== 200)) {
      var err = new Error('HTTP ' + resp.status + (json && json.description ? '：' + json.description : ''));
      err.statusCode = resp.status;
      err.apiCode = json && json.code;
      err.data = json && json.data;
      throw err;
    }
    return json;
  }

  async function p3WriteQuests(ctx) {
    var g = p3WriteGate('quests');
    if (!g.ok) return g;
    var ids = (ctx && ctx.quests && ctx.quests.claimableIds) || [];
    var todo = ids.filter(function (id) { return !p3WasDone('quests', id); }).slice(0, g.plan.perRoundCap || 1);
    if (!todo.length) return { ok: false, code: 'no_data', detail: '无可领任务（或全部已在台账）' };
    var qid = todo[0];
    if (g.dryRun) {
      p3LedgerRecord('quests', qid, 'dry', 'dry-run 预览');
      log('info', 'P3', '任务领取 dry-run：将 POST /quests/claim-reward quest_id=' + qid);
      return { ok: true, dryRun: true, preview: { path: '/quests/claim-reward', form: { quest_id: qid } } };
    }
    var w = p3WriteStat('quests');
    try {
      await apiP3Write('/quests/claim-reward', { quest_id: qid });
      p3LedgerRecord('quests', qid, 200, 'claimed');
      w.writes++; p3Round.writes++;
      return { ok: true, code: 'ok', detail: 'quest ' + qid };
    } catch (e) { return p3HandleWriteError('quests', qid, '/quests/claim-reward', e); }
  }

  async function p3WriteJobs(ctx) {
    var g = p3WriteGate('jobs');
    if (!g.ok) return g;
    var j = (ctx && ctx.jobs) || {};
    // 三态与原始阻塞码：任何一项不确定都不写（fail-closed）
    if (p3Tri(j.blocked) !== 'no') return { ok: false, code: 'blocked_unknown', detail: '三态=' + p3Tri(j.blocked) };
    if (j.rawReasonCount > 0) return { ok: false, code: 'blocked', detail: 'blocking_reasons 原始数组非空' };
    var path = j.hasJob === true ? '/jobs/work' : '/jobs/accept';
    var sub = p3DayKey() + '|' + String(j.companyId == null ? '' : j.companyId) + '|' + path;
    if (p3WasDone('jobs', sub)) return { ok: false, code: 'daily_cap', detail: '当日已做过同一动作' };
    var nextAt = Number(j.nextWorkAt || 0);
    if (nextAt && p3Now() < nextAt) return { ok: false, code: 'daily_cap', detail: '冷却中，next_work_time 未到' };
    if (g.dryRun) {
      p3LedgerRecord('jobs', sub, 'dry', 'dry-run 预览');
      log('info', 'P3', '打工 dry-run：将 POST ' + path);
      return { ok: true, dryRun: true, preview: { path: path, form: {} } };
    }
    var w = p3WriteStat('jobs');
    try {
      await apiP3Write(path, {});
      p3LedgerRecord('jobs', sub, 200, 'ok');
      w.writes++; p3Round.writes++;
      return { ok: true, code: 'ok', detail: path };
    } catch (e) { return p3HandleWriteError('jobs', sub, path, e); }
  }

  async function p3WriteMarket(ctx) {
    var g = p3WriteGate('market');
    if (!g.ok) return g;
    // 本版只读 + dry-run：真下单仍走 P2X（自带 live 开关、写上限与 406 全停）
    var snap = (ctx && ctx.market) || (state.marketSnap || null);
    p3LedgerRecord('market', p3DayKey(), 'dry', 'readonly scan');
    log('info', 'P3', '市场行：只读扫描 + dry-run（写侧依赖 depth/ 与 race/，本版不接真单）');
    return {
      ok: true, dryRun: true, preview: {
        path: '/market/get', readonly: true,
        offers: snap && snap.offers ? snap.offers.length : null,
        dependsOn: g.plan.dependsOn.slice(), reason: '写侧未接：depth/ 与 race/ 结论未到'
      }
    };
  }

  function p3WriteStat(rowId) {
    if (!p3Round.rowWrites) p3Round.rowWrites = { train: 0, quests: 0, jobs: 0, market: 0 };
    if (typeof p3Round.rowWrites[rowId] !== 'number') p3Round.rowWrites[rowId] = 0;
    return p3Round.rowWrites;
  }

  async function p3WriteFor(rowId, ctx) {
    if (rowId === 'quests') return await p3WriteQuests(ctx);
    if (rowId === 'jobs') return await p3WriteJobs(ctx);
    if (rowId === 'market') return await p3WriteMarket(ctx);
    return { ok: false, code: 'write_path_closed', detail: '非 P3 写路径：' + rowId };
  }
  // ───────────────────────── 自检与调试出口 ─────────────────────────
  // 供离线测试（node + 假 DOM）和线上排查使用；不参与业务流程。


// 依据：spec/p1-training-spec.md §2.1 四门禁、§2.3 400≠406、§5 停止条件 S1–S13、§7 伪代码。

function makeP1Core(deps) {
  var now = deps.now || function () { return Date.now(); };
  var log = deps.log || function () {};

  // ── 错误分类：只看状态码/业务码，绝不匹配文案（spec §2.3.1 第 1 条） ──
  function classify(statusCode, apiCode) {
    var s = Number(statusCode || 0);
    var c = Number(apiCode || 0);
    if (s === 200 || c === 200) return 'ok';
    if (s === 406 || c === 406) return 'stop_all_antibot';   // S8 硬停
    if (s === 401 || c === 401) return 'stop_auth';           // S9
    if (s === 403 || c === 403) return 'stop_forbidden';      // S10
    if (s === 429 || c === 429) return 'retry';               // S11
    if (s === 400 || c === 400) return 'stop_train';          // S1/L1：停训练，不停只读
    if (s >= 500) return 'retry';                             // S12
    return 'fatal';
  }

  // 406 附加信号：sitekey 优先取服务端下发，兜底用 bundle 里的常量
  var FALLBACK_SITEKEY = '3ca80c72-710a-45a2-99b8-3e30899e00c8';
  function antibotInfo(statusCode, json) {
    var d = (json && json.data) || {};
    var isAb = Number(statusCode) === 406 || Number(json && json.code) === 406;
    return {
      isAntibot: isAb,
      captchaRequired: d.captchaRequired === true,
      sitekey: (typeof d.captcha_sitekey === 'string' && d.captcha_sitekey) || FALLBACK_SITEKEY
    };
  }

  // ── 四门禁（spec §2.1 canTrain 布尔式） ──
  function gates(ov, gu, opt) {
    opt = opt || {};
    var eb = (gu && gu.energy_bars) || {};
    var r = { ok: false, reason: '', detail: {} };
    if (!ov) return { ok: false, reason: 'no_overview', detail: r.detail };

    var energy = num(ov.energy, eb.energy);
    var cost = num(ov.energy_cost, 10);
    var hasTrained = ov.has_trained_today === true;
    var repeatable = ov.repeatable_training === true || Number(ov.repeatable_training) === 1;
    var dItem = opt.donationItemId;
    var chosen = dItem == null ? null : (ov.donation_options || []).filter(function (o) { return Number(o.item_id) === Number(dItem); })[0] || null;

    r.detail = {
      energy: energy, cost: cost, hasTrained: hasTrained, repeatable: repeatable,
      donationItemId: dItem == null ? null : dItem,
      donationAvailable: chosen ? Number(chosen.available) : null,
      donationRequired: chosen ? Number(chosen.required) : null
    };

    if (hasTrained && !repeatable) { r.reason = 'trained_today'; return r; }          // S2
    if (energy < cost) { r.reason = 'energy_low'; return r; }                          // S1
    if (dItem != null && !chosen) { r.reason = 'donation_missing'; return r; }          // 选中项不在列表
    if (dItem != null && chosen && Number(chosen.available) < Number(chosen.required)) {
      r.reason = 'donation_short';                                                     // S3
      return r;
    }
    r.ok = true;
    return r;
  }

  // ── 补能门禁：食物点数 / 每日道具次数（S4/S5/S6） ──
  function canRefill(ov, gu) {
    var eb = (gu && gu.energy_bars) || {};
    var energy = num(ov && ov.energy, eb.energy);
    // #41：上限只认当次读数的 max_energy —— 原来这里有个 `num(eb.max_energy, 100)` 常量兜底，
    // 读数缺失时会拿 100 当上限判「满了/没满」，等于把上限写死。现在缺读数就停手报码，不猜。
    var max = num(eb.max_energy, null);
    var daily = num(eb.remaining_daily_item_usage, 0);
    var food = num(eb.food_limit, 0);
    if (max == null) return { ok: false, reason: 'energy_cap_unknown' };    // 上限读数缺失
    if (energy >= max) return { ok: false, reason: 'energy_full' };       // S6
    if (daily <= 0) return { ok: false, reason: 'daily_items_used' };     // S4
    if (food < 1) return { ok: false, reason: 'food_empty' };             // S5
    return { ok: true, reason: '' };
  }

  // ── 能量外推与等待 ETA（spec §1.3） ──
  function energyEtaSec(gu, need) {
    var eb = (gu && gu.energy_bars) || {};
    var amount = num(eb.energy_regen_amount, 0);
    var period = num(eb.energy_regen_period, 0);
    var cur = num(eb.energy, 0);
    var max = num(eb.max_energy, 100);
    if (cur >= need) return 0;
    if (amount <= 0 || period <= 0) return null;            // 无速率：只能靠补能
    if (need > max) return null;                            // 目标超过上限：永不可达
    var ticks = Math.ceil((need - cur) / amount);
    var nextIn = num(eb.energy_next_regen_in, period);
    return Math.max(0, nextIn + (ticks - 1) * period);
  }

  function fullInSec(eb) {
    var cur = num(eb.energy, 0), max = num(eb.max_energy, 0), period = num(eb.energy_regen_period, 0), nextIn = num(eb.energy_next_regen_in, 0);
    if (max <= cur || period <= 0) return 0;
    return nextIn + (max - cur - 1) * period;
  }

  // ── 捐赠降级：库不足则退回不捐赠（S3） ──
  function pickDonation(ov, pref) {
    var opts = (ov && ov.donation_options) || [];
    var want = pref == null ? null : Number(pref);
    var chosen = null;
    if (want != null) chosen = opts.filter(function (o) { return Number(o.item_id) === want; })[0] || null;
    if (!chosen && opts.length) {
      // 未指定偏好：挑可用库存最充裕的一个
      chosen = opts.slice().sort(function (a, b) { return Number(b.available) - Number(a.available); })[0];
    }
    if (!chosen) return { itemId: null, degraded: false, reason: 'no_options' };
    if (Number(chosen.available) < Number(chosen.required)) {
      return { itemId: null, degraded: true, reason: 'donation_short', shortfall: Number(chosen.required) - Number(chosen.available) };
    }
    return { itemId: Number(chosen.item_id), degraded: false, reason: '' };
  }

  // ── 单步：一次训练尝试 ──
  // 返回 { action, reason, status, retryable, paused, ... }，不抛异常（便于循环统一处置）
  async function step(opts) {
    opts = opts || {};
    var out = { action: 'none', reason: '', status: 0 };
    var ov, gu;
    try {
      ov = await deps.readOverview();
    } catch (e) {
      return Object.assign(out, { reason: 'overview_error', error: String(e && e.message || e) });
    }
    try {
      gu = await deps.readUser();
    } catch (e) {
      return Object.assign(out, { reason: 'getuser_error', error: String(e && e.message || e) });
    }

    var target = num(opts.targetLevel, 0);   // #152 0 = 不设上限；下面 target > 0 守卫生效即不做等级判定
    if (target > 0 && num(gu.level, 0) >= target) return Object.assign(out, { action: 'done', reason: 'target_level' });  // S7

    var g = gates(ov, gu, { donationItemId: opts.donationItemId });
    var degraded = false;
    if (!g.ok && (g.reason === 'donation_short' || g.reason === 'donation_missing')) {
      // S3 恢复路径：捐赠不可用则退回不捐赠再判一次，不停训练
      g = gates(ov, gu, { donationItemId: null });
      degraded = true;
      log('warn', 'P1', '捐赠项不可用（' + g.reason + '），降级为不捐赠训练');
    }
    if (!g.ok) {
      if (g.reason === 'energy_low') {
        var rf = canRefill(ov, gu);
        if (rf.ok && deps.refill) {
          try {
            var r = await deps.refill();
            return Object.assign(out, { action: 'refill', reason: 'energy_low', refillStatus: r && r.status });
          } catch (e) {
            return Object.assign(out, { action: 'refill', reason: 'refill_error', error: String(e && e.message || e) });
          }
        }
        return Object.assign(out, { action: 'wait', reason: 'energy_low', refill: rf.reason, etaSec: energyEtaSec(gu, num(ov.energy_cost, 10)) });
      }
      return Object.assign(out, { action: 'stop', reason: g.reason, detail: g.detail });
    }

    var dn = degraded ? { itemId: null, degraded: true } : pickDonation(ov, opts.donationItemId);
    var body = {};
    if (dn.itemId != null) body.donation_item_id = dn.itemId;

    var res;
    try {
      res = await deps.train(body);
    } catch (e) {
      var st = Number(e && (e.statusCode || e.status) || 0);
      var cls = classify(st, e && e.apiCode);
      var ab = antibotInfo(st, { code: e && e.apiCode, data: e && e.data });
      if (cls === 'stop_all_antibot') {
        deps.onAntibot && deps.onAntibot(ab);
        return Object.assign(out, { action: 'stop_all', reason: 'antibot_406', status: 406, sitekey: ab.sitekey, captchaRequired: ab.captchaRequired });
      }
      if (cls === 'stop_auth') return Object.assign(out, { action: 'stop_all', reason: 'auth_401', status: st });
      if (cls === 'stop_forbidden') return Object.assign(out, { action: 'stop_all', reason: 'forbidden_403', status: st });
      if (cls === 'stop_train') return Object.assign(out, { action: 'stop_train', reason: 'train_400', status: 400, description: String(e && e.message || '') });
      if (cls === 'retry') return Object.assign(out, { action: 'retry', reason: st === 429 ? 'rate_429' : 'server_5xx', status: st, retryAfterMs: e && e.retryAfterMs || 0 });
      return Object.assign(out, { action: 'stop', reason: 'unknown_error', status: st, description: String(e && e.message || e) });
    }

    var data = (res && res.data) || {};
    return Object.assign(out, {
      action: 'trained', reason: '', status: 200,
      xpGained: num(data.xp_gained, 0), level: data.level || null,
      trainingPath: data.training_path || '', donationItemId: dn.itemId,
      donationDegraded: dn.degraded
    });
  }

  // ── 主循环：可暂停、可单步、可限轮 ──
  async function run(opts) {
    opts = opts || {};
    var maxRounds = num(opts.maxRounds, 150);
    var intervalMs = num(opts.intervalMs, 2500);
    var jitterMs = num(opts.jitterMs, 700);
    var rounds = 0, trained = 0, refills = 0, retries = 0;
    var stopReason = '';
    var history = [];

    function isPaused() { return deps.isPaused ? deps.isPaused() : false; }

    while (rounds < maxRounds) {
      if (isPaused()) { stopReason = 'paused'; break; }
      rounds++;
      var r = await step(opts);
      history.push(r);

      if (r.action === 'trained') {
        trained++;
        deps.onTrained && deps.onTrained(r);
      } else if (r.action === 'refill') {
        refills++;
        if (r.reason === 'refill_error') { stopReason = 'refill_error'; break; }
      } else if (r.action === 'retry') {
        retries++;
        if (retries > 3) { stopReason = 'retry_exhausted'; break; }
        await deps.sleep(jitterMs + Math.min(5000, retries * 1000));
        continue;
      } else if (r.action === 'done') {
        stopReason = 'no_action'; break;   // #152 等级不再是停止原因（targetLevel=0 时 done 分支只是防御）
      } else if (r.action === 'wait') {
        stopReason = 'wait_' + (r.refill || r.reason);
        if (opts.waitWhenBlocked === true && r.etaSec != null) {
          await deps.sleep(Math.min(r.etaSec * 1000, num(opts.maxWaitMs, 600000)));
          continue;
        }
        break;
      } else if (r.action === 'stop_all' || r.action === 'stop_train' || r.action === 'stop') {
        stopReason = r.reason; break;
      } else {
        stopReason = r.reason || 'unknown'; break;
      }

      var wait = intervalMs + Math.floor(Math.random() * jitterMs);
      await deps.sleep(wait);
    }

    if (!stopReason && rounds >= maxRounds) stopReason = 'max_rounds';
    return { rounds: rounds, trained: trained, refills: refills, retries: retries, stopReason: stopReason, history: history };
  }

  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  }

  return {
    classify: classify, antibotInfo: antibotInfo, gates: gates, canRefill: canRefill,
    energyEtaSec: energyEtaSec, fullInSec: fullInSec, pickDonation: pickDonation,
    step: step, run: run, FALLBACK_SITEKEY: FALLBACK_SITEKEY
  };
}



  // ───────────────────────── P1 接线 ─────────────────────────

  function p1Persist() {
    rawSet(keyFor('state'), { accId: state.accId, username: state.username, lastProbeAt: state.lastProbeAt, steps: state.steps, paused: state.paused, pauseReason: state.pauseReason, exit: state.exit || null, exitAt: state.exitAt || null });
  }

  // #138 P0b：本地拒绝一律挂码。apiCode=418 是**本地哨兵**，不是服务端状态码——
  // 目的是让 autoErrorCode 落到 E_API_418，而不是因为取到 0 被误报成 E_NET_ERROR（看起来像断网）。
  function p1LocalErr(msg) {
    var e = new Error(msg);
    e.apiCode = 418;
    e.p1Local = true;
    return e;
  }

  function assertP1Write(pathname, method) {
    var base = String(pathname).split('?')[0];
    var spec = WRITE_SPEC_P1[base];
    if (!spec) throw p1LocalErr('P1 未开放该写接口：' + base);
    if (method && method !== spec) throw p1LocalErr('方法不符：' + base + ' 只允许 ' + spec + '，收到 ' + method);
    if (!cfg.modules.p1) throw p1LocalErr('P1 模块未开启，拒绝写请求：' + base);
    return spec;
  }

  // ── 自动活动信号（实网实测 2026-12-05）：站点在写前会 POST /landing/performance/activity
  //    （form entry=1），回 data.tracked=true 后才放行写；缺这条信号时 /account/train 直接 406
  //    {"description":"Anti-bot validation required.","data":{"captchaRequired":true}}。
  //    实测：先发一次 activity（tracked=true）后，紧接着 4 次 /account/train 全部 200。
  //    这条不是"游戏写动作"（不加经验、不花资源），所以不走写预算、不进白名单、不占 406 全停判据。
  // 2026-12-05 真机：一次 activity 放行约 3 次写没问题；连写 ~69 次后服务端直接判 406（补发 activity 也救不回，
// 属账号级 flag，只能人工过验证码）。所以 ttl 收紧到 30s（≈每 10 次写补一次信号），别让信号窗过期。
// 边界值（到底多少次写后必须重发 activity）还没有干净样本，等下一轮不被打 flag 的窗口再测。
var autoActivity = { tracked:false, at:0, ttlMs:30000, last:null, pings:0 };
  async function ensureActivity(force) {
    if (!force && autoActivity.tracked && (Date.now() - autoActivity.at) < autoActivity.ttlMs) return true;
    if (!state.token) scanStorageForToken();
    if (!state.token) { autoActivity.last = { err: 'NO_TOKEN', at: new Date().toISOString() }; return false; }
    var ac = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, cfg.httpTimeoutMs || 15000);
    try {
      var resp = await rawFetch(API + '/landing/performance/activity', {
        method: 'POST', credentials: 'omit', cache: 'no-store', signal: ac.signal,
        headers: {
          'Authorization': state.token, 'Accept': 'application/json',
          'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: 'entry=1'
      });
      var text = await resp.text();
      var j = null;
      try { j = JSON.parse(text); } catch (e) { j = null; }
      var tr = !!(j && j.data && (j.data.tracked === true || j.data.tracked === 1 || j.data.tracked === '1'));
      autoActivity.tracked = tr;
      autoActivity.at = Date.now();
      autoActivity.pings++;
      autoActivity.last = { status: resp.status, code: j && j.code, tracked: tr, forced: !!force, at: new Date().toISOString() };
      log(tr ? 'ok' : 'err', 'AUTO', '活动信号 tracked=' + tr + (force ? '（406 后强制补发）' : ''));
      return tr;
    } catch (e) {
      autoActivity.last = { err: (e && e.message) || String(e), at: new Date().toISOString() };
      return false;
    } finally { clearTimeout(timer); }
  }

  async function apiWrite(pathname, opt) {
    opt = opt || {};
    var base = String(pathname).split('?')[0];
    var method = assertP1Write(base, opt.method || 'POST');
    if (!cfg.master) throw new Error('总开关已关闭，不发请求');
    // confirmUnlock：人工释放锁后的一次性验证请求，是 paused 期间唯一允许通过的写请求
    if (state.paused && !opt.confirmUnlock) throw new Error('已暂停：' + (state.pauseReason || '待人工确认'));
    if (!opt.confirmUnlock && state.net.locked && Date.now() < state.net.lockUntil) throw new Error('风控锁生效中，拒绝写请求');
    if (!state.token) scanStorageForToken();
    if (!state.token) throw new Error('未捕获到登录态');

    var headers = { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' };
    // 写前补活动信号（缺它会被判 406 Anti-bot validation required）
    if (!opt.noActivity) { try { await ensureActivity(); } catch (e) { } }
    var f = opt.form || {};
    var body = Object.keys(f).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(f[k]); }).join('&');
    var ac = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, cfg.httpTimeoutMs || 15000);
    state.net.calls++;
    var resp, text;
    try {
      resp = await rawFetch(API + base, { method: method, headers: headers, body: body, credentials: 'omit', signal: ac.signal, cache: 'no-store' });
      text = await resp.text();
    } catch (e) {
      clearTimeout(timer);
      var ep = backoffPlan('net', state.net.streak, 0);
      state.net.streak = ep.streak; state.net.nextAt = Date.now() + ep.waitMs;
      var ne = new Error('网络失败：' + (e && e.message ? e.message : e));
      ne.statusCode = 0; throw ne;
    }
    clearTimeout(timer);
    var status = resp.status;
    var json = null;
    try { json = JSON.parse(text); } catch (e) { json = { code: status, description: String(text).slice(0, 200) }; }
    var code = (json && json.code != null) ? json.code : status;
    state.net.lastCode = code; state.net.lastAt = Date.now();

    if (Number(code) === 200) {
      state.net.streak = 0; state.net.nextAt = 0;
      // 解锁判据的唯一来源：/account/antibot 之后的首个写请求返回 200
      if (p1Unlock.pending && !p1Unlock.confirming) { /* 其它写请求不算解锁证据 */ }
      if (p1Unlock.confirming) {
        p1Unlock.confirming = false; p1Unlock.pending = false; p1Unlock.unlocked = true;
        p1Unlock.unlockedAt = Date.now();
        state.paused = false; state.pauseReason = '';
        state.net.locked = false; state.net.lockUntil = 0; state.net.lockReason = '';
        log('ok', 'P1', '解锁确认成功：首个写请求返回 200，恢复运行');
        p1Persist();
      }
      return json;
    }
    if (Number(code) === 406) {
      // 先补一次活动信号再重发同一条请求（实网：补发后 200）；仍 406 才落回"全停等人过码"的老判据
      if (!opt.noActivityRetry) {
        try { await ensureActivity(true); } catch (e) { }
        return await apiWrite(pathname, Object.assign({}, opt, { noActivityRetry: true }));
      }
      var nowT = Date.now();
      // 关键：重复 406 不叠加锁定（不把锁变久），锁定期内沿用原到期时间
      state.net.lockUntil = nextLockUntil(state.net.lockUntil, nowT, cfg.lockMs || 1800000);
      state.net.locked = true;
      state.net.lock406Count = (state.net.lock406Count || 0) + 1;
      state.net.lockReason = '406 反机器人校验';
      state.paused = true;
      state.pauseReason = '406 风控：请在页面手动完成 hCaptcha（页面自动调 POST /account/antibot），完成后点「我已过验证」再「单步」确认';
      p1Unlock.pending = true; p1Unlock.confirming = false; p1Unlock.attempts++;
      log('err', 'P1', '406 反机器人校验：已全停，第 ' + state.net.lock406Count + ' 次；锁到期 ' + new Date(state.net.lockUntil).toTimeString().slice(0, 8) + '（重复 406 不延长）');
      p1Persist();
    }
    if (Number(code) === 429) {
      var ra = parseRetryAfter(resp);
      var p4 = backoffPlan(429, state.net.streak, ra);
      state.net.streak = p4.streak; state.net.nextAt = Date.now() + p4.waitMs;
    }
    if (Number(code) === 401 || Number(code) === 403) { state.token = ""; p1Persist(); }
    var err = new Error((json && json.description) || ('请求失败 ' + code));
    err.statusCode = status; err.apiCode = code; err.data = (json && json.data) || null;
    err.retryAfterMs = parseRetryAfter(resp) * 1000;
    throw err;
  }

  var p1Running = false;
  var p1State = { rounds: 0, trained: 0, refills: 0, retries: 0, stopReason: '', lastAt: 0, lastMsg: '' };
  // 406 解锁状态：唯一判据是「/account/antibot 之后首个写请求返回 200」，不看时间、不看面板
  var p1Unlock = { pending: false, confirming: false, unlocked: false, unlockedAt: 0, attempts: 0, lastNote: '' };

  // ───────────────────── P2 下单执行器（create / cancel / buy）─────────────────────
  // 铁律：
  //  1) 默认 dry-run：cfg.p2x.live === false 时，三条写路径一个请求都不发（返回预览）。
  //  2) 406 全停：命中即 paused_406，本轮剩余写请求归零，不重试、不自动解锁。
  //  3) 400 单条：余额/库存/参数类 400 只跳过该条，继续下一条，不升级为全停。
  //  4) 写前重取：余额 / 库存 / 那张 offer 的 supply 全部现取，拒绝用扫描时的旧快照。
  //  5) 深度闸门 fail-closed：未接真实深度数据前一律拒绝下单，不给「暂时放行」。
  //  6) 不做自动搬人：跨市场搬运是另一个量级的动作，本执行器不实现，也不引用该端点。
  var WRITE_SPEC_P2 = {
    '/market/create': 'POST',
    '/market/cancel': 'POST',
    '/market/buy': 'POST'
  };

  var p2xRound = { writes: 0, stopped: false, stopReason: '', startedAt: 0, lastAt: 0 };
  var p2xInflight = {};
  var p2xMemLedger = null;

  function p2xLimit() {
    var n = Number(cfg.p2x && cfg.p2x.maxWritesPerRound);
    return (isFinite(n) && n > 0) ? Math.floor(n) : 5;
  }

  function p2xResetRound(why) {
    p2xRound = { writes: 0, stopped: false, stopReason: '', startedAt: Date.now(), lastAt: 0 };
    log('info', 'P2X', '本轮写计数已重置（' + (why || '手动') + '），上限 ' + p2xLimit() + ' 笔');
    return p2xRound;
  }

  function p2xLedger() {
    if (p2xMemLedger) return p2xMemLedger;
    var arr = rawGet(keyFor('ledger'));
    p2xMemLedger = Array.isArray(arr) ? arr : [];
    return p2xMemLedger;
  }

  function p2xKey(kind, intent) {
    return [kind, intent.offerId || '', intent.amount || '', intent.rate || '', intent.itemId || '', intent.quality || ''].join('|');
  }

  function p2xWasDone(key) {
    if (p2xInflight[key]) return true;
    return p2xLedger().some(function (e) { return e && e.key === key && (e.status === 200 || e.status === 'dry'); });
  }

  function p2xRecord(entry) {
    var arr = p2xLedger();
    arr.push(entry);
    p2xMemLedger = arr.slice(-200);
    rawSet(keyFor('ledger'), p2xMemLedger);
    return entry;
  }

  // 2026-12-09 2 号实测：一键流程「捐面包断货 → 先补 Q1」被 P2 模块 / p2x.live 两层闸门挡住，补货一直失败，
  //   最后一轮以「您没有足够的能量来执行此操作」收尾 —— 看起来像用户配置错，其实是自动补给被自己的 UI 闸门挡死。
  //   P2 那两层是「人手动在面板上买/卖」的授权层；AUTO 自己跑（人点了「开始」= 本轮授权）需要一条只给 AUTO 用的写口。
  //   仍然受：总开关、暂停、风控锁、登录态、单轮补给写预算（cfg.p1.supplyBuyBudget，默认 3 笔）。
  var AUTO_SUPPLY_BUDGET_DEFAULT = 3;
  function autoSupplyWritesLeft() {
    var cap = num(cfg.p1 && cfg.p1.supplyBuyBudget, AUTO_SUPPLY_BUDGET_DEFAULT);
    if (!(cap > 0)) cap = AUTO_SUPPLY_BUDGET_DEFAULT;
    return cap - (Number(AUTO.supplyWrites) || 0);
  }
  async function autoSupplyWrite(pathname, formObj) {
    var base = String(pathname).split('?')[0];
    var spec = WRITE_SPEC_P2[base];
    if (!spec) throw new Error('AUTO 补给未开放该写接口：' + base);
    if (!cfg.master) throw new Error('总开关已关闭，不发请求');
    if (state.paused) throw new Error('已暂停：' + (state.pauseReason || '待人工确认'));
    if (state.net.locked && Date.now() < state.net.lockUntil) throw new Error('风控锁生效中，拒绝写请求');
    if (autoSupplyWritesLeft() <= 0) throw new Error('本轮补给写预算用完（' + num(cfg.p1 && cfg.p1.supplyBuyBudget, AUTO_SUPPLY_BUDGET_DEFAULT) + ' 笔）');
    if (!state.token) scanStorageForToken();
    if (!state.token) throw new Error('未捕获到登录态');
    var parts = [];
    Object.keys(formObj || {}).forEach(function (k) { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(formObj[k] == null ? '' : formObj[k]))); });
    var resp = await rawFetch(API + base, {
      method: 'POST', credentials: 'omit', cache: 'no-store', body: parts.join('&'),
      headers: { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    var j = await resp.json();
    if (Number(j && j.code) !== 200) throw new Error('补给写被拒：' + ((j && j.description) || ('code ' + (j && j.code))));
    AUTO.supplyWrites = (Number(AUTO.supplyWrites) || 0) + 1;
    return j;
  }
  function assertMarketWrite(pathname, method) {
    var base = String(pathname).split('?')[0];
    var spec = WRITE_SPEC_P2[base];
    if (!spec) throw new Error('P2 未开放该写接口：' + base);
    if (method && method !== spec) throw new Error('方法不符：' + base + ' 只允许 ' + spec + '，收到 ' + method);
    if (!cfg.modules.p2) throw new Error('P2 模块未开启，拒绝写请求：' + base);
    if (!cfg.p2x || !cfg.p2x.live) throw new Error('dry-run：live 开关未打开，拒绝写请求：' + base);
    return spec;
  }

  async function apiMarketWrite(pathname, form) {
    var base = String(pathname).split('?')[0];
    assertMarketWrite(base, 'POST');
    if (!cfg.master) throw new Error('总开关已关闭，不发请求');
    if (state.paused) throw new Error('已暂停：' + (state.pauseReason || '待人工确认'));
    if (state.net.locked && Date.now() < state.net.lockUntil) throw new Error('风控锁生效中，拒绝写请求');
    if (!state.token) scanStorageForToken();
    if (!state.token) throw new Error('未捕获到登录态');

    var headers = { 'Authorization': state.token, 'Accept': 'application/json', 'Origin': 'https://app.eclesiar.com', 'Content-Type': 'application/x-www-form-urlencoded' };
    var f = form || {};
    var body = Object.keys(f).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(f[k]); }).join('&');
    var ac = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, cfg.httpTimeoutMs || 15000);
    state.net.calls++;
    var resp, text;
    try {
      resp = await rawFetch(API + base, { method: 'POST', headers: headers, body: body, credentials: 'omit', signal: ac.signal, cache: 'no-store' });
      text = await resp.text();
    } catch (e) {
      clearTimeout(timer);
      var ep0 = backoffPlan('net', state.net.streak, 0);
      state.net.streak = ep0.streak; state.net.nextAt = Date.now() + ep0.waitMs;
      var ne = new Error('网络失败：' + (e && e.message ? e.message : e));
      ne.statusCode = 0; throw ne;
    }
    clearTimeout(timer);
    var status = resp.status;
    var json = null;
    try { json = JSON.parse(text); } catch (e2) { json = { code: status, description: String(text).slice(0, 200) }; }
    var code = (json && json.code != null) ? json.code : status;
    state.net.lastCode = code; state.net.lastAt = Date.now();

    if (Number(code) === 200) {
      state.net.streak = 0; state.net.nextAt = 0;
      return json;
    }
    if (Number(code) === 406) {
      // 账号级反爬锁：全停、不重试、不自动解锁；重复 406 不叠加锁定时间
      state.net.lockUntil = nextLockUntil(state.net.lockUntil, Date.now(), cfg.lockMs || 1800000);
      state.net.locked = true;
      state.net.lock406Count = (state.net.lock406Count || 0) + 1;
      state.paused = true;
      state.pauseReason = '406 风控：P2 下单已全停（本轮剩余写请求归零），请在页面手动完成 hCaptcha 后再人工放行';
      p2xRound.stopped = true;
      p2xRound.stopReason = '406 风控锁，本轮已全停';
      log('err', 'P2X', '406 反机器人校验：立即全停，第 ' + state.net.lock406Count + ' 次；不重试、不自动解锁');
      p1Persist();
    }
    if (Number(code) === 429) {
      var ra = parseRetryAfter(resp);
      var p4 = backoffPlan(429, state.net.streak, ra);
      state.net.streak = p4.streak; state.net.nextAt = Date.now() + p4.waitMs;
    }
    if (Number(code) === 401 || Number(code) === 403) { state.token = ''; p1Persist(); }
    var err = new Error((json && json.description) || ('请求失败 ' + code));
    err.statusCode = status; err.apiCode = code; err.data = (json && json.data) || null;
    err.retryAfterMs = parseRetryAfter(resp) * 1000;
    throw err;
  }

  // 三条写路径的最小合法 body（与 #12 实测一致；少字段在这里就抛，不发请求）
  function p2xBody(kind, intent) {
    intent = intent || {};
    var scope = intent.scope || (cfg.p2x && cfg.p2x.scope) || 'self';
    if (kind === 'create') {
      if (!intent.type) throw new Error('create 缺少 type（物品类目）');
      if (intent.quality == null || intent.quality === '') throw new Error('create 缺少 quality');
      if (!(Number(intent.amount) > 0)) throw new Error('create 的 amount 必须 > 0');
      if (!(Number(intent.rate) > 0)) throw new Error('create 的 rate 必须 > 0');
      return { type: intent.type, quality: String(intent.quality), amount: String(intent.amount), rate: String(intent.rate), scope: scope };
    }
    if (kind === 'cancel') {
      if (intent.offerId == null || intent.offerId === '') throw new Error('cancel 缺少 offerid');
      return { offerid: String(intent.offerId) };
    }
    if (kind === 'buy') {
      if (intent.offerId == null || intent.offerId === '') throw new Error('buy 缺少 offerid');
      if (!(Number(intent.amount) > 0)) throw new Error('buy 的 amount 必须 > 0');
      return { offerid: String(intent.offerId), amount: String(intent.amount), scope: scope };
    }
    throw new Error('未知写路径：' + kind);
  }

  // 可注入依赖：测试用 __ECL_DEBUG__.p2x.hooks 覆盖，生产默认走只读接口
  var p2xHooks = { depth: null, offer: null, balance: null, stock: null, listOffers: null };

  async function p2xDepthCheck(intent) {
    if (typeof p2xHooks.depth === 'function') {
      var r = await p2xHooks.depth(intent);
      if (!r || typeof r !== 'object') return { ok: false, fills: 0, reason: 'depth 返回非法，fail-closed' };
      var want = Number(intent.amount) || 0;
      var fills = Number(r.fills) || 0;
      if (r.ok === true && fills >= want) return { ok: true, fills: fills };
      return { ok: false, fills: fills, reason: r.reason || ('可成交件数不足：' + fills + ' < ' + want) };
    }
    // #27 未交付时这里是 fail-closed 桩；2026-12-05 接上真实深度：买盘 supply 就是深度（/market/get 的 offers[]
    // 每条带 supply，按「单价 ≤ 我的出价」累计可成交件数）。读数拿不到就仍然拒绝，不给「暂时放行」的默认值。
    try {
      var offers = (state.p2Offers && state.p2Offers.length) ? state.p2Offers : ((await apiRead('/market/get', { method: 'POST', form: {} })).data.offers || []);
      var wantN = Number(intent.amount) || 0;
      var rate = Number(intent.rate);
      var fills = 0, sellers = {};
      for (var i = 0; i < offers.length; i++) {
        var o = offers[i];
        if (!o) continue;
        var tid = String(o.item_id);
        var tWant = String(intent.type);
        if (tid !== tWant && tid !== String(intent.itemId)) continue;   // 2026-12-06 修：type 可能是 "food" 也可能是 item_id

        if (String(o.quality) !== String(intent.quality)) continue;
        if (isFinite(rate) && Number(o.value) > rate + 1e-9) continue;
        fills += Number(o.supply) || 0;
        sellers[p2xSellerId(o)] = true;
      }
      if (fills >= wantN && wantN > 0) return { ok: true, fills: fills, sellers: Object.keys(sellers).length };
      return { ok: false, fills: fills, reason: '盘口深度不足：≤ ' + rate + ' 的可成交件数 ' + fills + ' < 需要的 ' + wantN };
    } catch (e) {
      return { ok: false, fills: 0, reason: '深度读数失败，fail-closed：' + String((e && e.message) || e) };
    }
  }

  async function p2xFreshOffer(offerId) {
    if (typeof p2xHooks.offer === 'function') return await p2xHooks.offer(offerId);
    var d = await apiRead('/market/get', { method: 'POST', form: {} });
    var offers = (d && d.data && d.data.offers) || [];
    for (var i = 0; i < offers.length; i++) if (String(offers[i].id) === String(offerId)) return offers[i];
    return null;
  }

  async function p2xFreshBalance(currencyId) {
    if (typeof p2xHooks.balance === 'function') return Number(await p2xHooks.balance(currencyId));
    var gu = await apiGetUser();
    var w = (gu && gu.wallet) || {};
    var v = w[String(currencyId)];
    return Number(v == null ? 0 : v);
  }

  async function p2xFreshStock(itemId, quality) {
    if (typeof p2xHooks.stock === 'function') return Number(await p2xHooks.stock(itemId, quality));
    var d = await apiRead('/account/inventory', { method: 'GET' });
    var items = (d && d.data && (d.data.items || d.data.inventory)) || [];
    var n = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (String(it.item_id) === String(itemId) && String(it.quality) === String(quality)) n += Number(it.amount || it.count || 0);
    }
    return n;
  }

  // 写前重取：拒绝陈旧快照（扫描价 / 扫描时的 supply）
  async function p2xFresh(kind, intent) {
    if (kind === 'buy') {
      var o = await p2xFreshOffer(intent.offerId);
      if (!o) return { ok: false, reason: '该 offer 已不在当前卖盘（扫描快照陈旧）' };
      var supply = Number(o.supply) || 0;
      if (supply < Number(intent.amount)) return { ok: false, reason: 'supply 已变：现 ' + supply + ' < 需要的 ' + intent.amount };
      var unit = Number(o.value) || 0;
      var need = unit * Number(intent.amount);
      var have = await p2xFreshBalance((o.currency && o.currency.id) || 17);
      if (have < need) return { ok: false, reason: '余额不足：现 ' + have + ' < 需要 ' + need.toFixed(3) };
      return { ok: true, offer: o, need: need, have: have };
    }
    if (kind === 'create') {
      var n = await p2xFreshStock(intent.itemId, intent.quality);
      if (n < Number(intent.amount)) return { ok: false, reason: '库存已变：现 ' + n + ' < 要挂 ' + intent.amount };
      return { ok: true, stock: n };
    }
    if (kind === 'cancel') {
      var own = await p2xFreshOffer(intent.offerId);
      if (!own) return { ok: false, reason: '该 offer 已不存在（可能已成交或已撤）' };
      return { ok: true, offer: own };
    }
    return { ok: false, reason: '未知写路径：' + kind };
  }

  function p2xGate(kind, intent) {
    if (!cfg.master) return { ok: false, code: 'MASTER_OFF', reason: '总开关已关闭' };
    if (!cfg.modules.p2) return { ok: false, code: 'P2_OFF', reason: 'P2 模块未开启' };
    if (p2xRound.stopped) return { ok: false, code: 'ROUND_STOPPED', reason: p2xRound.stopReason || '本轮已停' };
    if (state.paused) return { ok: false, code: 'PAUSED', reason: '已暂停：' + (state.pauseReason || '') };
    if (p2xRound.writes >= p2xLimit()) return { ok: false, code: 'CAP_REACHED', reason: '单轮写次数上限 ' + p2xLimit() + ' 笔' };
    var key = p2xKey(kind, intent || {});
    // 孤儿冷却必须先于幂等判重：ORPHAN_OFFER 的记录状态也是 200，先查 DUP 会把它变成「同一意图已处理」，
    // 冷却原因就被 DUP 掩盖了（且「不许重试孤儿组合」这条语义也要求它优先阻断）。
    if (kind === 'create' && p2xIsOrphanCooldown(intent)) return { ok: false, code: 'ORPHAN_COOLDOWN', reason: '该 (item,quality,rate) 上次下单后认领不到 offerid，冷却中' };
    if (p2xWasDone(key)) return { ok: false, code: 'DUP', reason: '同一意图已处理过（幂等）：' + key };
    return { ok: true, key: key };
  }

  async function p2xPlace(kind, intent) {
    intent = intent || {};
    // Human 2026-12-05：「数据不足（先扫市场）」不该出现在界面上 —— 改成执行前自己补扫。
    // 只在快照缺失或超过 5 分钟时才真扫，不刷请求；扫失败不拦写（交给下面的闸门按既有口径判）。
    try {
      if (!state.p2Offers || !state.p2At || (Date.now() - state.p2At) > 300000) await p2Scan('执行 ' + kind + ' 前自动补扫');
    } catch (e) { log('warn', 'P2X', '写前自动扫市场失败（继续走闸门）：' + (e && e.message || e)); }
    var g = p2xGate(kind, intent);
    if (!g.ok) {
      log('warn', 'P2X', kind + ' 拒绝：' + g.reason);
      return { ok: false, code: g.code, reason: g.reason, wrote: false };
    }
    var body;
    try { body = p2xBody(kind, intent); }
    catch (e) { log('err', 'P2X', '参数不合法：' + e.message); return { ok: false, code: 'BAD_BODY', reason: e.message, wrote: false }; }

    if (!cfg.p2x.live) {
      log('info', 'P2X', 'dry-run：' + kind + ' 未发出（live 关闭）；预览 ' + JSON.stringify(body));
      return { ok: true, dryRun: true, kind: kind, body: body, key: g.key, wrote: false };
    }
    if (kind === 'buy') {
      var dep = await p2xDepthCheck(intent);
      if (!dep.ok) {
        log('warn', 'P2X', '深度闸门拒绝：' + dep.reason);
        return { ok: false, code: 'DEPTH_INSUFFICIENT', reason: dep.reason, wrote: false };
      }
    }
    var fresh = await p2xFresh(kind, intent);
    if (!fresh.ok) {
      log('warn', 'P2X', '写前重取拒绝（陈旧快照）：' + fresh.reason);
      return { ok: false, code: 'STALE', reason: fresh.reason, wrote: false };
    }

    p2xInflight[g.key] = true;
    p2xRound.writes++;
    p2xRound.lastAt = Date.now();
    var at = Date.now();
    try {
      var receipt = await apiMarketWrite('/market/' + kind, body);
      var offerId = (receipt && receipt.data && (receipt.data.offerid || receipt.data.offer_id || receipt.data.id)) || intent.offerId || null;
      var claimNote = null;
      if (kind === 'create' && (offerId == null || offerId === '')) {
        // 回执里没有 offerid：只读盘口认领；认领不成功不许发 cancel（那条必然因缺 offerid 抛错）
        offerId = await p2xClaimOffer(intent);
        if (offerId == null) { claimNote = 'ORPHAN_OFFER'; p2xMarkOrphan(intent); }
      }
      // currencyUsed 是「交易后余额」，不是花费（#31：create 回执 7.388 不变；buy 回执 6.632 = 7.388 - 0.756）
      var balAfter = receipt && receipt.data && receipt.data.currencyUsed != null ? Number(receipt.data.currencyUsed) : null;
      var spend = (intent.preBalance != null && balAfter != null) ? Math.round((Number(intent.preBalance) - balAfter) * 1000) / 1000 : null;
      p2xRecord({ at: at, key: g.key, kind: kind, path: '/market/' + kind, form: body, status: 200, offerId: offerId, claim: claimNote, balanceAfter: balAfter, spend: spend, receipt: receipt && receipt.data ? receipt.data : null });
      if (claimNote === 'ORPHAN_OFFER') {
        log('err', 'P2X', 'create 成功但认领不到 offerid → ORPHAN_OFFER（冷却 ' + p2xOrphanKey(intent) + '，不发 cancel）');
        return { ok: false, code: 'ORPHAN_OFFER', offerId: null, claim: claimNote, balanceAfter: balAfter, spend: spend, receipt: receipt, wrote: true };
      }
      log('ok', 'P2X', kind + ' 成功' + (offerId ? '（offer ' + offerId + '）' : '') + '：本轮第 ' + p2xRound.writes + '/' + p2xLimit() + ' 笔');
      return { ok: true, kind: kind, body: body, receipt: receipt, offerId: offerId, claim: claimNote, balanceAfter: balAfter, spend: spend, wrote: true };
    } catch (e) {
      var sc = Number(e && e.statusCode) || 0;
      p2xRecord({ at: at, key: g.key, kind: kind, path: '/market/' + kind, form: body, status: sc, apiCode: Number(e && e.apiCode) || 0, reason: String(e && e.message || e), offerId: intent.offerId || null });
      if (sc === 406) {
        // 全停已由 apiMarketWrite 置位；这里只保证「本轮剩余写请求归零」
        p2xRound.stopped = true;
        p2xRound.stopReason = '406 风控锁，本轮已全停';
        return { ok: false, code: 'PAUSED_406', reason: String(e.message), wrote: true };
      }
      // 400 类（余额不足/超出限制/参数无效）只跳过该条，不升级为全停
      log('warn', 'P2X', kind + ' 单条失败（' + sc + '）：' + String(e.message) + '；继续下一条');
      return { ok: false, code: 'ITEM_FAILED', status: sc, reason: String(e.message), wrote: true };
    } finally {
      delete p2xInflight[g.key];
    }
  }

  // ── create 回执没有 offerid（#31 协议确认：data 只有 gold/localCurrency/localCurrencyId/currencyUsedId/currencyUsed） ──
  // 下单成功后按 (type, quality, rate[, amount]) 从只读盘口认领自己那张单；认领不到就标 ORPHAN_OFFER 并冷却该组合，
  // 绝不就此发 cancel —— 否则必然抛「cancel 缺少 offerid」，钱压在孤儿单上，这个窗口永远不会关闭。
  var p2xOrphans = {};

  async function p2xListOffers() {
    if (typeof p2xHooks.listOffers === 'function') return await p2xHooks.listOffers();
    var d = await apiRead('/market/get', { method: 'POST', form: {} });
    return ((d && d.data && d.data.offers) || []);
  }

  function p2xSellerId(o) {
    if (!o || !o.seller) return null;
    return o.seller.id != null ? String(o.seller.id) : null;
  }

  // 只认自己的单：seller.id === 本账号；同 type/quality/rate（金额够则再核 supply）
  function p2xMatchOffer(offers, intent) {
    var me = state.accId == null ? null : String(state.accId);
    if (me == null) return null;
    for (var i = 0; i < (offers || []).length; i++) {
      var o = offers[i];
      if (!o) continue;
      if (p2xSellerId(o) !== me) continue;
      if (String(o.item_id) !== String(intent.type)) continue;
      if (String(o.quality) !== String(intent.quality)) continue;
      if (Math.abs(Number(o.value) - Number(intent.rate)) > 1e-9) continue;
      if (intent.amount != null && Number(o.supply) < Number(intent.amount)) continue;
      return String(o.id);
    }
    return null;
  }

  async function p2xClaimOffer(intent) {
    try { return p2xMatchOffer(await p2xListOffers(), intent); } catch (e) { return null; }
  }

  function p2xOrphanKey(intent) { return String(intent && intent.type) + ':' + String(intent && intent.quality) + ':' + String(intent && intent.rate); }
  function p2xMarkOrphan(intent) { p2xOrphans[p2xOrphanKey(intent)] = { at: Date.now(), type: intent.type, quality: intent.quality, rate: intent.rate }; }
  function p2xIsOrphanCooldown(intent) {
    var o = p2xOrphans[p2xOrphanKey(intent || {})];
    return !!(o && (Date.now() - o.at) < 3600000);
  }

  function p2xCreate(intent) { return p2xPlace('create', intent); }
  function p2xCancel(intent) { return p2xPlace('cancel', intent); }
  function p2xBuy(intent) { return p2xPlace('buy', intent); }

  function renderP2x() {
    if (!el || !el.root) return;
    var box = el.root.querySelector('.ecl-p2x');
    if (!box) return;
    var live = !!(cfg.p2x && cfg.p2x.live);
    var led = p2xLedger();
    var last = led.length ? led[led.length - 1] : null;
    box.innerHTML = [
      '<div class="ecl-sub">P2 下单执行器</div>',
      '<div class="ecl-row" title="live=真实写请求；dry-run=只预览不发请求"><span>写模式</span><b class="' + (live ? 'ecl-bad' : 'ecl-ok') + '">' + (live ? 'live（真实下单）' : 'dry-run（默认，不发写请求）') + '</b></div>',
      '<div class="ecl-row" title="本轮已发出的写请求数 / 上限；命中 406 后立即归零停止"><span>本轮写</span><b>' + p2xRound.writes + '/' + p2xLimit() + (p2xRound.stopped ? ' · 已全停' : '') + '</b></div>',
      '<div class="ecl-row" title="最近一笔写操作：时间 / 路径 / 状态码 / offerid"><span>最近一笔</span><b>' + (last ? (new Date(last.at).toTimeString().slice(0, 8) + ' ' + last.kind + ' ' + last.status + (last.offerId ? ' #' + last.offerId : '')) : '无') + '</b></div>',
      '<div class="ecl-row" title="深度闸门来自 #27，未接入前 fail-closed，一律拒绝买入"><span>深度闸门</span><b>' + (typeof p2xHooks.depth === 'function' ? '已注入' : '未接入（拒绝买入）') + '</b></div>'
    ].join('');
  }

  function renderP2xSafe() { try { renderP2x(); } catch (e) { } }

  var P2X = {
    writeSpec: WRITE_SPEC_P2, assertWrite: assertMarketWrite, apiWrite: apiMarketWrite,
    body: p2xBody, place: p2xPlace, buy: p2xBuy, create: p2xCreate, cancel: p2xCancel,
    gate: p2xGate, fresh: p2xFresh, depthCheck: p2xDepthCheck,
    resetRound: p2xResetRound, round: function () { return p2xRound; },
    ledger: p2xLedger, record: p2xRecord, key: p2xKey,
    hooks: p2xHooks,
    setLive: function (v) { cfg.p2x.live = !!v; saveCfg(); log(v ? 'warn' : 'info', 'P2X', '写模式 → ' + (v ? 'live（真实下单）' : 'dry-run')); },
    claimOffer: p2xClaimOffer, matchOffer: p2xMatchOffer, listOffers: p2xListOffers,
    orphans: function () { return p2xOrphans; }, isOrphanCooldown: p2xIsOrphanCooldown
  };


  var P1 = makeP1Core({
    readOverview: function () { return apiRead('/training/overview', { method: 'GET' }).then(function (d) { return (d && d.data) || {}; }); },
    readUser: function () { return apiGetUser(); },
    train: function (form) { return trainWrite(form); },
    refill: function () { return autoRefillOnce(); }, // #126 一键全流程：补能交给四级决策，面包走 recoverhealth、医疗包走 items/use
    log: function (level, mod, msg) { log(level, mod || 'P1', msg); },
    now: function () { return Date.now(); },
    sleep: function (ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); }); },
    isPaused: function () { return !cfg.modules.p1 || !cfg.master || state.paused; },
    onAntibot: function (info) {
      state.paused = true;
      state.pauseReason = '406 风控：sitekey ' + info.sitekey + '，人工过验证码后点「我已过验证」';
      log('err', 'P1', '406 反机器人校验（captchaRequired=' + info.captchaRequired + '），已全停，不自动解验证码');
      p1Persist(); renderSafe();
    },
    onTrained: function (r) {
      p1State.trained++;
      p1State.lastMsg = '训练成功 +' + r.xpGained + 'xp' + (r.donationDegraded ? '（捐赠不足已降级）' : '') + ' @' + new Date().toTimeString().slice(0, 8);
    }
  });

  /* ── P1 节奏（#81）：三档只换参数不换公式；期望值全部现算，代码里不出现结论数字 ── */
  // 规范配置：src/p1-pace.json；运行时可用 cfg.p1.pace 覆盖（面板/调试口）
  var PACE_DEFAULTS = {
    energyRegenPerDay: 720,      // 86400s / 120s × 1 点
    energyRegenPeriodSec: 120,
    trainEnergy: 10,
    foodSlotEnergy: 50,          // 10 × 品质 Q5
    foodSlots: 3,
    dailyItemCap: 15,
    trainXp: 2,
    donationXp: 2,
    donationFirstDays: 3
  };
  var PACE_EVIDENCE = {
    regen: { file: 'spec/p1-training-spec.md', line: 319 },
    trainCost: { file: 'spec/p1-training-spec.md', line: 319 },
    foodEnergy: { file: 'jscache/bundle/assets/War-vd8vTLhJ.js', line: 197336 },
    itemCap: { file: 'spec/p1-training-spec.md', line: 244 },
    tier: { file: 'leveling/energy-budget.md', line: 126 }
  };
  var paceWrites = 0;

  function p1PaceParams() {
    var over = (cfg.p1 && cfg.p1.pace) || {};
    var out = {};
    for (var k in PACE_DEFAULTS) out[k] = (over[k] == null ? PACE_DEFAULTS[k] : over[k]);
    return out;
  }
  function xpRequiredPace(level) { return Math.min(Math.pow(2, level) + 3, 200); }
  function totalXpToPace(level) { var s = 0; for (var L = 1; L < level; L++) s += xpRequiredPace(L); return s; }
  function paceSchedule(p) {
    var regenEnergy = p.energyRegenPerDay;
    var foodEnergy = p.foodSlotEnergy * p.foodSlots;
    var trainsByEnergy = Math.floor((regenEnergy + foodEnergy) / p.trainEnergy);
    var trainsOnly = Math.floor(regenEnergy / p.trainEnergy);
    var donationSlots = Math.max(0, p.dailyItemCap - p.foodSlots);
    var donationClamped = p.foodSlots > p.dailyItemCap;   // 只报事实：配置超上限时夹到 0，但不静默
    if (donationClamped) log('warn', 'P1', 'E_FOOD_SLOTS_OVER_CAP：foodSlots=' + p.foodSlots + ' > dailyItemCap=' + p.dailyItemCap + '，捐赠格数已夹到 0');
    var donationUsed = Math.min(donationSlots, trainsByEnergy);
    var xpPerDay = trainsByEnergy * p.trainXp + donationUsed * p.donationXp;
    var totalXp = (Number(cfg.targetLevel) > 0) ? totalXpToPace(Number(cfg.targetLevel)) : null;   // #152 不设上限时没有「到目标总经验」，如实给 null，不拿 0 或旧默认 20 顶上
    return {
      trainsByEnergy: trainsByEnergy, trainsOnly: trainsOnly,
      donationSlots: donationSlots, donationUsed: donationUsed,
      donationClamped: donationClamped,
      xpPerDay: xpPerDay, totalXp: totalXp,
      daysToTarget: (totalXp != null && xpPerDay > 0) ? Math.round((totalXp / xpPerDay) * 100) / 100 : null
    };
  }
  function paceEvidenceOf(key) {
    var e = PACE_EVIDENCE[key];
    if (!e || !e.file || !e.line) throw new Error('E_NO_EVIDENCE：' + key + ' 缺依据指针');
    return { file: e.file, line: e.line };
  }
  function buildPacePlan(p) {
    p = p || p1PaceParams();
    var s = paceSchedule(p);
    var steps = [];
    var donationsLeft = s.donationUsed;
    for (var i = 0; i < s.trainsByEnergy; i++) {
      var withDonation = donationsLeft > 0 && i >= (s.trainsByEnergy - s.donationUsed);
      if (withDonation) donationsLeft--;
      steps.push({
        i: i, action: 'train', donation: withDonation, energy: p.trainEnergy,
        evidence: [paceEvidenceOf('trainCost'), paceEvidenceOf('foodEnergy'), paceEvidenceOf('tier')]
      });
    }
    for (var k = 0; k < steps.length; k++) {
      if (!steps[k].evidence || !steps[k].evidence.length) throw new Error('E_NO_EVIDENCE：step ' + k);
    }
    return {
      params: p, schedule: s, steps: steps,
      evidence: { tier: paceEvidenceOf('tier'), regen: paceEvidenceOf('regen'), itemCap: paceEvidenceOf('itemCap') }
    };
  }
  // 唯一写出口：dry-run 分支在它上游（p1PaceApply 里 live 判定先于本函数调用）
  function paceWriteOnce(pathname, opt) { paceWrites++; return apiWrite(pathname, opt || {}); }
  // 训练写入口：调用点收敛到这一处，写计数只在 paceWriteOnce 里加（#84）
  function p1TrainWrite(evidence) { return paceWriteOnce(P1_TRAIN_PATH, { method: 'POST', form: {}, evidence: evidence }); }
  async function p1PaceApply(opt) {
    opt = opt || {};
    var plan = opt.plan || buildPacePlan(p1PaceParams());
    var liveGate = opt.live === true && cfg.p1 && cfg.p1.liveWrites === true && !state.ipBlocked;
    if (!liveGate) return { dryRun: true, writes: 0, steps: plan.steps.length, plan: plan, blockedByIp: !!state.ipBlocked };
    var done = 0;
    for (var i = 0; i < plan.steps.length; i++) {
      await p1TrainWrite(plan.steps[i].evidence);
      done++;
    }
    return { dryRun: false, writes: done, steps: plan.steps.length, plan: plan };
  }
  function p1PaceLive() {
    var e = new Error('E_LIVE_NOT_IMPLEMENTED');
    e.code = 'E_LIVE_NOT_IMPLEMENTED';
    throw e;
  }
  // 406 与 400 方向相反：406 全停并置 paused_406；400 只跳过这一条
  function paceHandleStatus(statusCode) {
    if (Number(statusCode) === 406) {
      state.paused = true;
      state.net = state.net || {}; state.net.locked = true;
      state.net.lockReason = 'ANTIBOT';
      return { action: 'STOP_ALL', paused: true, code: 'paused_406' };
    }
    if (Number(statusCode) === 400) return { action: 'SKIP_ONE', paused: false, code: 'E_SINGLE_SKIP' };
    if (Number(statusCode) === 429) return { action: 'RETRY_BACKOFF', paused: false, code: 'E_BACKOFF' };
    return { action: 'FAIL_STOP', paused: false, code: 'E_FAIL_STOP' };
  }

  // ─────────────────── P1 真实训练循环（#84）───────────────────
  // 默认关：cfg.p1.liveWrites !== true 时只数尝试、不发请求（不是「函数没接线」，正控能证明同一出口可写）。
  // 五个状态名与面板一一对应，多一个少一个都会被断言判红。
  var P1_TRAIN_PATH = '/account/train';
  var P1_LIVE_STATES = ['idle', 'training', 'waiting_energy', 'paused_406', 'paused_auth'];
  var P1_LIVE_LABELS = { idle: '空闲', training: '训练中', waiting_energy: '等能量', paused_406: '风控暂停', paused_auth: '登录失效' };
  var p1Live = {
    state: 'idle', attempts: 0, writes: 0, skipped: 0,
    consecutiveFailures: 0, inFlight: 0, lastDispatchAt: 0,
    trainedToday: 0, lastEnergy: null, lastCode: null, stopReason: null,
    lastSnapshot: { energy: null, exp: null, trainings_today: null, at: null },
    lastResult: null,
    hooks: { write: null }
  };
  function p1LiveParams() {
    var p = cfg.p1 || {};
    return {
      liveWrites: p.liveWrites === true,
      budget: Number(p.liveWriteBudget),
      minSpacingMs: Number(p.throttleMinSpacingMs),
      maxInFlight: Number(p.throttleMaxInFlight),
      maxFailures: Number(p.maxConsecutiveFailures)
    };
  }
  function p1LiveSetState(s) {
    if (P1_LIVE_STATES.indexOf(s) < 0) throw new Error('E_UNKNOWN_STATE：' + s);
    p1Live.state = s;
    return s;
  }
  function p1LiveReset() {
    p1Live.attempts = 0; p1Live.writes = 0; p1Live.skipped = 0;
    p1Live.consecutiveFailures = 0; p1Live.inFlight = 0; p1Live.lastDispatchAt = 0;
    p1Live.trainedToday = 0; p1Live.lastCode = null; p1Live.stopReason = null;
    p1Live.state = 'idle';
    return p1Live;
  }
  // next_train_time 三态：null / 未来 / 过去。三者一律不阻塞——它是日界标记，不是冷却（#80 实网事实：
  // 一次训练都没发生的情况下它从 1796256000 变成 null）。
  function p1NextTrainVerdict(nextTrainTime, nowSec) {
    var note = '日界标记，不是冷却（#80 实网：无训练也从时间戳变 null）';
    if (nextTrainTime === null || nextTrainTime === undefined) return { kind: 'null', blocks: false, note: note };
    var t = Number(nextTrainTime);
    if (!isFinite(t)) return { kind: 'invalid', blocks: false, note: '非法值按不阻塞处理' };
    var future = t > Number(nowSec);
    // blocks 恒 false（#80 实网：它是日界标记，不是冷却）；wouldBlock 只回答「若把它当冷却读会怎样」，
    // 供 #86 的两方向断言留证——不改变任何调度行为。
    return { kind: future ? 'future' : 'past', blocks: false, wouldBlock: future, note: note };
  }
  // 出口自检两行都写：原判据（取 IP）与改用判据（401 视为通到业务层），换判据要留原判
  function p1ExitGate() {
    return {
      exit_gate_original: 'GET api.ipify.org → 取出口 IP（原判据）',
      exit_gate_used: 'GET api.eclesiar.com/server/info → 401 视为通到业务层（换判据，原判保留）'
    };
  }
  // 200 回包 → 写后三字段。三条口径（都写进 README，别让猜测变成事实）：
  //  1) 回包字段名全部 ASSUMED_UNVERIFIED：#80 实网只拿到 406，200 的回包从未出现过；
  //     候选三种形态——给绝对值 energy/exp、给增量 xp_gained/exp_gained、什么都不给。
  //  2) receipt_fields_seen 记录回包里实际出现的键，空数组也是结果（证明「没拿到就是没拿到」）。
  //  3) energyServerVsLocal 记录服务端值与本地推算值的差：服务端只会因回能而不低于本地，
  //     diff < 0 说明本地算错或漏扣了别的成本；diff 上界由回能速率给出。
  //  next_train_time 缺省落 null——#80 实网事实是日界标记、不是冷却，不做「假装给个未来时间」的兜底。
  function p1ApplyTrainReceipt(before, receipt, opts) {
    var don = !!(opts && opts.donation);
    var r = (receipt && receipt.data) ? receipt.data : (receipt || {});
    var b = before || {};
    var bEnergy = (typeof b.energy === 'number') ? b.energy : null;
    var bExp = (typeof b.exp === 'number') ? b.exp : null;
    var bTr = (typeof b.trainings_today === 'number') ? b.trainings_today : null;
    var seen = (r && typeof r === 'object') ? Object.keys(r) : [];
    var localEnergy = (bEnergy === null) ? null : (bEnergy - 10);   // 训练固定扣 10（捐赠加 XP，不抵能量）
    var serverEnergy = (typeof r.energy === 'number') ? r.energy : null;
    var xpGain = (typeof r.xp_gained === 'number') ? r.xp_gained
      : (typeof r.exp_gained === 'number') ? r.exp_gained
      : (don ? 4 : 2);
    var expAbs = (typeof r.exp === 'number') ? r.exp : null;
    var energy = (serverEnergy === null) ? localEnergy : serverEnergy;
    var beforeAt = (typeof b.at === 'number') ? b.at : null;
    var nowMs = (opts && typeof opts.nowMs === 'number') ? opts.nowMs : null;
    var elapsedMs = (beforeAt === null || nowMs === null) ? null : Math.max(0, nowMs - beforeAt);
    return {
      energy: energy,
      energyDelta: (bEnergy === null || energy === null) ? null : energy - bEnergy,
      exp: (expAbs !== null) ? expAbs : ((bExp === null) ? null : bExp + xpGain),
      expDelta: (expAbs !== null) ? ((bExp === null) ? null : expAbs - bExp) : xpGain,
      trainings_today: (bTr === null) ? null : bTr + 1,
      next_train_time: (r.next_train_time === undefined ? null : r.next_train_time),
      receipt_fields_seen: seen,
      energyServerVsLocal: (serverEnergy === null || localEnergy === null) ? null
        : { server: serverEnergy, local: localEnergy, diff: serverEnergy - localEnergy, elapsedMs: elapsedMs }
    };
  }

  async function p1TrainOnce(opt) {
    opt = opt || {};
    var p = p1LiveParams();
    var nowMs = Number(opt.nowMs || Date.now());
    var nowSec = Math.floor(nowMs / 1000);
    var plan = opt.plan || buildPacePlan(p1PaceParams());
    var verdict = p1NextTrainVerdict(opt.nextTrainTime, nowSec);
    if (opt.overview && opt.overview.energy !== undefined && opt.overview.energy !== null) p1Live.lastEnergy = Number(opt.overview.energy);
    // 数「尝试」而不是「成功」：被预算拦掉的那次也必须看得见
    p1Live.attempts++;
    if (!p.liveWrites) {
      p1Live.stopReason = 'DRY_RUN';
      return { dryRun: true, writes: 0, attempts: p1Live.attempts, state: p1Live.state, verdict: verdict };
    }
    if (p1Live.state === 'paused_406' || p1Live.state === 'paused_auth') {
      return { stopped: true, writes: 0, attempts: p1Live.attempts, state: p1Live.state, code: 'E_PAUSED' };
    }
    if (!(p.budget > p1Live.writes)) {
      var eb = new Error('E_WRITE_BUDGET_REACHED：已写 ' + p1Live.writes + ' 次 / 预算 ' + p.budget + '，第 ' + (p1Live.writes + 1) + ' 次尝试被拦（未发请求）');
      eb.code = 'E_WRITE_BUDGET_REACHED';
      throw eb;
    }
    if (p1Live.inFlight >= p.maxInFlight) {
      return { deferred: 'INFLIGHT_LIMIT', writes: 0, attempts: p1Live.attempts, inFlight: p1Live.inFlight };
    }
    if (p1Live.lastDispatchAt && (nowMs - p1Live.lastDispatchAt) < p.minSpacingMs) {
      return { deferred: 'THROTTLE', writes: 0, attempts: p1Live.attempts, waitMs: p.minSpacingMs - (nowMs - p1Live.lastDispatchAt) };
    }
    p1Live.inFlight++;
    p1Live.lastDispatchAt = nowMs;
    p1LiveSetState('training');
    var write = p1Live.hooks.write || function (o) { return p1TrainWrite(o && o.evidence); };
    try {
      var receipt = await write({ method: 'POST', form: {}, evidence: plan.steps[0] && plan.steps[0].evidence });
      p1Live.lastResult = p1ApplyTrainReceipt(p1Live.lastSnapshot, receipt,
        { donation: !!(opt && opt.donation), nowMs: nowMs });
      p1Live.writes++;
      p1Live.trainedToday++;
      p1Live.consecutiveFailures = 0;
      p1LiveSetState('idle');
      return { ok: true, writes: p1Live.writes, attempts: p1Live.attempts, state: p1Live.state, result: p1Live.lastResult };
    } catch (err) {
      var sc = Number((err && (err.statusCode || err.apiCode)) || 0);
      p1Live.lastCode = sc || null;
      var h = paceHandleStatus(sc);   // 406 → STOP_ALL（置 paused）；400 → SKIP_ONE；两者方向相反，不合并
      if (h.action === 'STOP_ALL') {
        p1LiveSetState('paused_406');
        p1Live.stopReason = 'E_ANTIBOT_406';
        return { stopped: true, writes: p1Live.writes, attempts: p1Live.attempts, state: p1Live.state, code: h.code };
      }
      if (h.action === 'SKIP_ONE') {
        p1Live.skipped++;
        p1LiveSetState('waiting_energy');
        return { skipped: true, writes: p1Live.writes, attempts: p1Live.attempts, state: p1Live.state, code: h.code };
      }
      // 其它失败：自限，不照抄应用调度器的 4 次重试
      p1Live.consecutiveFailures++;
      if (p1Live.consecutiveFailures >= p.maxFailures) {
        p1Live.stopReason = 'E_WRITE_FAILURE_LIMIT';
        p1LiveSetState('paused_auth');
        return { stopped: true, writes: p1Live.writes, attempts: p1Live.attempts, state: p1Live.state, code: 'E_WRITE_FAILURE_LIMIT' };
      }
      return { failed: true, writes: p1Live.writes, attempts: p1Live.attempts, code: sc || 'E_UNKNOWN', failures: p1Live.consecutiveFailures };
    } finally {
      p1Live.inFlight = Math.max(0, p1Live.inFlight - 1);
    }
  }

  async function p1RunOnce() {
    // paused + 有待确认的解锁：只发一次原请求，不发别的（不发 /account/antibot，那是页面的事）
    if (state.paused && p1Unlock.pending) {
      p1Unlock.confirming = true;
      try {
        await apiWrite('/account/train', { method: 'POST', form: {}, confirmUnlock: true });
        p1State.lastMsg = '单步：解锁确认成功';
      } catch (e) {
        p1Unlock.confirming = false;
        if (Number(e && (e.apiCode || e.statusCode)) === 406) {
          p1State.lastMsg = '单步：仍 406，保持暂停（锁未延长）';
        } else {
          p1State.lastMsg = '单步：解锁确认失败 ' + (e && e.message || e);
        }
      }
      p1State.lastAt = Date.now();
      renderSafe();
      return { action: 'confirm_unlock', message: p1State.lastMsg };
    }
    var r = await P1.step({ targetLevel: cfg.targetLevel, donationItemId: (cfg.p1 && cfg.p1.donationItemId) || null });
    p1State.lastAt = Date.now();
    if (r.action === 'trained') p1State.lastMsg = '单步：训练成功 +' + (r.xpGained || 0) + 'xp';
    else if (r.action === 'wait') p1State.lastMsg = '单步：等待（' + (r.refill || r.reason) + (r.etaSec != null ? '，约 ' + r.etaSec + 's' : '') + '）';
    else p1State.lastMsg = '单步：' + r.action + (r.reason ? ' / ' + r.reason : '');
    renderSafe();
    return r;
  }

  async function p1Start() {
    if (p1Running) return;
    p1Running = true; p1State.stopReason = '';
    log('info', 'P1', '训练循环启动：target=' + (Number(cfg.targetLevel) > 0 ? 'Lv' + cfg.targetLevel : '不设上限') + ' interval=' + cfg.p1.intervalMs + 'ms maxRounds=' + cfg.p1.maxRounds);
    try {
      while (cfg.modules.p1 && cfg.master) {
        var res = await P1.run({
          targetLevel: cfg.targetLevel, donationItemId: cfg.p1.donationItemId,
          maxRounds: cfg.p1.maxRounds, intervalMs: cfg.p1.intervalMs, jitterMs: cfg.p1.jitterMs,
          waitWhenBlocked: cfg.p1.waitWhenBlocked
        });
        p1State.rounds += res.rounds; p1State.trained = res.trained; p1State.refills = res.refills; p1State.retries = res.retries;
        p1State.stopReason = res.stopReason; p1State.lastAt = Date.now();
        log(res.stopReason === 'max_rounds' ? 'info' : 'warn', 'P1', '本轮结束：' + stopReasonText(res.stopReason) + '（训练 ' + res.trained + ' 次）');
        renderSafe();
        if (res.stopReason !== 'max_rounds') break;
        await new Promise(function (r) { setTimeout(r, cfg.p1.cooldownMs); });
      }
    } catch (e) {
      log('err', 'P1', '循环异常：' + (e && e.message || e));
      p1State.stopReason = 'exception';
    } finally {
      p1Running = false; renderSafe();
    }
  }

  function p1Stop() { cfg.modules.p1 = false; saveCfg(); p1Running = false; writeExitMark('clean'); log('warn', 'P1', '训练循环已停止'); renderSafe(); }

  /* #161 停止原因中文映射：面板与日志都不再直接印内部枚举值 */
  function stopReasonText(v) {
    var map = {
      max_rounds: '单轮跑满（200 次熔断，防止死循环）',
      no_action: '本轮无事可做',
      paused: '已暂停',
      paused_406: '人机验证（406）：去页面里自己过一次验证',
      paused_auth: '登录失效：刷新页面重新登录',
      exception: '异常中断（导出日志看详情）',
      running: '运行中',
      idle: '待机'
    };
    if (v == null || v === '') return '待机';
    return map[String(v)] || String(v);
  }

  // 2026-12-06 Human：诊断行（采购判断/状态/统计/风控/上次退出…）不上屏。剔除挂在 renderP1Safe 上，
  // 而不是只挂在 render() 上——因为它会被别处直接调用，直接调用时 render() 里那段剔除就不会执行。
  function hideDiagRows() {
    try {
      if (!el.root) return;
      var re = /P1\s*自动练级|^状态|^实写|^今日已训|^剩余能量|^当前状态|^统计|^最近|^目标|^风控|脚本版本|市场在售|最近流水|状态待机|实写已开启|今日已训|剩余能量|当前状态|统计 ?训练|目标不设|风控|上次退出|深度闸门|套利未扫描|写模式|本轮写|心跳|动作表|最近一笔|采购判断|市场未扫|^最近-/;
      var rows = el.root.querySelectorAll('.ecl-row');
      var kill = [];
      for (var i = 0; i < rows.length; i++) { if (re.test(rows[i].textContent || '')) kill.push(rows[i]); }
      for (var j = 0; j < kill.length; j++) { if (kill[j].parentNode) kill[j].parentNode.removeChild(kill[j]); }
    } catch (e) {}
  }
  function renderP1SafeRaw() { try { renderP1(); } catch (e) {} }
  function renderP1() {
    if (!el.root) return;
    var box = el.root.querySelector('.ecl-p1');
    if (!box) return;
    var on = cfg.modules.p1;
    box.innerHTML = [
      // 2026-12-06 Human：这个标题连同一堆诊断行已经不上屏了，直接不渲染，别再靠事后剔除（时序永远抢不过渲染器）
      '<div class="ecl-row"><span class="k">状态</span><span class="v">' + esc(stopReasonText(p1State.stopReason || (p1Running ? 'running' : 'idle'))) + '</span></div>',
      '<div class="ecl-row"><span class="k">实写</span><span class="v">' + (cfg.p1.liveWrites === true ? '<b class="warn">已开启（预算 ' + cfg.p1.liveWriteBudget + '）</b>' : 'dry-run（写 0）') + '</span></div>',
      '<div class="ecl-row" title="今日已训 = p1Live.trainedToday；剩余能量 = 最近一次 overview.energy；当前状态 = p1Live.state（五态之一）"><span class="k">今日已训</span><span class="v">' + p1Live.trainedToday + ' 次 / 预算 ' + cfg.p1.liveWriteBudget + '</span></div>',
      '<div class="ecl-row"><span class="k">剩余能量</span><span class="v">' + (p1Live.lastEnergy === null ? '—' : p1Live.lastEnergy) + '</span></div>',
      '<div class="ecl-row"><span class="k">当前状态</span><span class="v">' + esc(P1_LIVE_LABELS[p1Live.state] || p1Live.state) + '（' + p1Live.state + '）</span></div>',
      '<div class="ecl-row"><span class="k">统计</span><span class="v">训练 ' + p1State.trained + ' 次 · 补能 ' + p1State.refills + ' · 重试 ' + p1State.retries + ' · 尝试 ' + p1Live.attempts + ' / 写 ' + p1Live.writes + '</span></div>',
      '<div class="ecl-row"><span class="k">最近</span><span class="v">' + esc(p1State.lastMsg || '-') + '</span></div>',
      '<div class="ecl-row"><span class="k">目标</span><span class="v">' + (Number(cfg.targetLevel) > 0 ? 'Lv' + cfg.targetLevel : '不设上限') + ' · 间隔 ' + cfg.p1.intervalMs + 'ms · 单轮 ≤' + cfg.p1.maxRounds + '</span></div>',
      '<div class="ecl-row"><span class="k">风控</span><span class="v">' + (p1Unlock.pending ? '待解锁确认（人工过码后点单步）' : (p1Unlock.unlocked ? '已解锁 ' + new Date(p1Unlock.unlockedAt).toTimeString().slice(0, 8) : '正常')) + (state.net.lock406Count ? ' · 406×' + state.net.lock406Count : '') + '</span></div>'
    ].join('');
  }
  function selftest() {
    var items = [];
    function check(name, fn) {
      try {
        var r = fn();
        items.push({ name: name, pass: r === true, detail: r === true ? 'ok' : String(r) });
      } catch (e) { items.push({ name: name, pass: false, detail: 'throw: ' + e.message }); }
    }

    check('键名带账号前缀', function () {
      var old = state.accId; state.accId = '64490';
      var k = keyFor('cfg'); state.accId = old;
      return k === NS + ':64490:cfg' || k;
    });

    check('白名单放行读接口', function () {
      return assertReadOnly('/market/get', 'POST') === 'POST' || '未放行';
    });

    check('白名单拒绝写接口', function () {
      try { assertReadOnly('/account/train', 'POST'); return '未拦截'; }
      catch (e) { return /拒绝/.test(e.message) || e.message; }
    });

    check('白名单拒绝未知路径', function () {
      try { assertReadOnly('/account/delete', 'POST'); return '未拦截'; }
      catch (e) { return /拒绝/.test(e.message) || e.message; }
    });

    check('方法不符会被拒绝', function () {
      try { assertReadOnly('/account/getuser', 'GET'); return '未拦截'; }
      catch (e) { return /方法不符/.test(e.message) || e.message; }
    });

    check('市场聚合 min/max/count/supply', function () {
      var g = aggMarket([
        { item_id: 8, name: 'Weapon', quality: 1, value: 0.03, supply: 10, currency: { name: 'PLN' } },
        { item_id: 8, name: 'Weapon', quality: 1, value: 0.02, supply: 5 },
        { item_id: 8, name: 'Weapon', quality: 2, value: 0.5, supply: 1 }
      ]);
      if (g.length !== 2) return '分组数 ' + g.length;
      var a = g[0];
      if (a.count !== 2 || a.min !== 0.02 || a.max !== 0.03 || a.supply !== 15) return JSON.stringify(a);
      return true;
    });

    check('步骤推断：正常号', function () {
      var s = inferSteps({ level: 11, nationality: { id: 18, name: 'Poland' }, onboarding_completed: true, beginner_role: 'entrepreneur', attributes: { unspent_points: 0 } }, {});
      var done = s.filter(function (x) { return x.status === 'done'; }).length;
      // 该 fixture 没有注入 token，所以 done 应为 4（国家/教程/职业/加点）
      return done >= 4 || JSON.stringify(s);
    });

    check('步骤推断：新号', function () {
      var s = inferSteps({ level: 1, nationality: null, attributes: { unspent_points: 0 } }, {});
      var country = s.filter(function (x) { return x.id === 'country'; })[0];
      var tut = s.filter(function (x) { return x.id === 'tutorial'; })[0];
      return (country.status === 'todo' && tut.status === 'todo') || JSON.stringify([country, tut]);
    });

    check('退避：429 指数增长', function () {
      var a = backoffPlan(429, 0, 0, 1000);
      var b = backoffPlan(429, 3, 0, 1000);
      return (a.waitMs === (cfg.backoffBaseMs || 1500) && b.waitMs > a.waitMs && !a.lock) || JSON.stringify([a, b]);
    });

    check('退避：Retry-After 优先', function () {
      var r = backoffPlan(429, 0, 5, 1000);
      return r.waitMs === 5000 || JSON.stringify(r);
    });

    check('退避：406 触发自锁', function () {
      var r = backoffPlan(406, 0, 0, 1000);
      return (r.lock === true && r.lockUntil > 1000) || JSON.stringify(r);
    });

    check('IP 解析：JSON / 纯文本', function () {
      return (extractIp('{"ip":"1.2.3.4"}') === '1.2.3.4' &&
        extractIp('1.2.3.4\n') === '1.2.3.4' &&
        extractIp('{"origin":"5.6.7.8, 9.9.9.9"}') === '5.6.7.8') || '解析错';
    });

    check('IP 冲突判定', function () {
      var old = state.accId; state.accId = '111';
      rawSet(sharedKey('ipmap'), { '222': { ip: '1.2.3.4', at: Date.now(), user: 'other' } });
      var c = findIpConflict('111', '1.2.3.4');
      var none = findIpConflict('111', '8.8.8.8');
      noteIp('111', '1.2.3.4');
      var self = findIpConflict('111', '1.2.3.4');
      var map = readIpMap();
      rawDel(sharedKey('ipmap'));
      state.accId = old;
      // self 仍应命中 222；自己的记录不能与自己冲突
      var selfOnlyOther = self && self.others.length === 1 && self.others[0].acc === '222';
      var ownRecorded = map['111'] && map['111'].ip === '1.2.3.4';
      return (c && c.others.length === 1 && none === null && selfOnlyOther && ownRecorded) ||
        JSON.stringify({ c: c, none: none, self: self, map: map });
    });

    check('DOM 文本兜底解析', function () {
      var d = domParseText('Level 11\nEnergy 168 / 624\nFood 9 / 10\n116 / 200 EXP');
      return (d.level === 11 && d.energy === 168 && d.maxEnergy === 624 && d.food === 9 && d.exp === 116) || JSON.stringify(d);
    });

    check('html 转义', function () {
      return esc('<img src=x onerror=1>') === '&lt;img src=x onerror=1&gt;' || esc('<img src=x onerror=1>');
    });

    var pass = items.filter(function (x) { return x.pass; }).length;
    return { pass: pass, fail: items.length - pass, total: items.length, items: items };
  }

  // 本轮是 P0：即使有人从控制台调 API，也只可能走白名单
  W.__ECL_DEBUG__ = {
    version: VERSION,
    // 2026-12-08 用户口径落点：吃面包/用机票的档位一律以设置里手填的区间为准。
    //   这里把判定函数直接暴露出来，方便在控制台看「按你填的顺序会吃哪档、飞哪档」。
    qtokens: { ticketOrder: parseTicketQs, ticketText: function () { return '[' + parseTicketQs().map(function (x) { return 'Q' + x; }).join(' → ') + ']'; }, bread: { plan: breadEatPlan, cands: breadCandidates, range: breadRange } },
    cfg: cfg,
    state: state,
    // 2026-12-09：三层视图（main/level/gold/guide）的读写口——面板空屏类问题用它现场复现与复验
    view: { get: getView, set: setView, apply: applyView, render: function () { render(); return getView(); } },
    keyFor: keyFor,
    sharedKey: sharedKey,
    readSpec: READ_SPEC,
    selftest: selftest,
    probe: probe,
    apiRead: apiRead,
    checkEgressIp: checkEgressIp,
    extractIp: extractIp,
    aggMarket: aggMarket,
    inferSteps: inferSteps,
    domParseText: domParseText,
    findIpConflict: findIpConflict,
    noteIp: noteIp,
    readIpMap: readIpMap,
    backoffPlan: backoffPlan,
    setToken: function (t) { absorbAuth(/^Bearer\s/i.test(t) ? t : 'Bearer ' + t); return state.token ? 'ok' : 'fail'; },
    setAcc: function (id) { state.accId = String(id); migratePending(); try { cfgApplyFromStore(); } catch (e) { } return state.accId; },
    releaseRiskLock: releaseRiskLock,
    confirmIp: confirmIp,
    mount: mountPanel,
    vpn: { rotate: vpnRotate, list: vpnList, state: vpnState },
    energy: { potential: energyPotential, plan: energyPotential },
    p0: { buyWeapon: questBuyWeapon, buyByType: questBuyByType, purchase: purchaseCheapest, fund: fundForLocalCost, loc: locInfo, refreshLoc: refreshLoc, wallet: readWalletNow },
      market: { stats: mhStats, series: mhSeries, scanOne: mhScanOne, record: mhRecordScan, fx: mhRecordFx, all: mhAll, del: mhDel, reset: mhReset, sweepOnce: mhSweepOnce, sweepStart: mhSweepStart, sweepStop: mhSweepStop, sweepPick: mhSweepPick, sweepState: mhSweepStateRead, countryFresh: mhCountryFresh },
      daily: { scan: dailyScan },
      promo: { redeem: promoRedeem, ledger: promoLedger },
    country: { home: homeCountryId, set: setCountryById, has: hasCountry, opts: countryOptHtml, resolve: resolveCountry },
    mode: { gold: goldModeOn, set: setGoldMode, run: goldRunOnce, mine: minePlan, courier: courierScan, bulk: bulkTicketPlan, buyTickets: courierBuyTickets, promoAuto: promoAutoOnce, courierAccept: courierAccept, courierDeliver: courierDeliver, courierAbandon: courierAbandon, courierDoOne: courierDoOne, q3Low: q3MarketLow },
    // 2026-12-10：自动循环看门狗的可验证面（killTimer 用来做「定时器静默消失」的负控）
    goldWatch: {
      on: function () { return !!goldWatchdog; },
      timerAlive: function () { return !!goldTimer; },
      killTimer: function () { if (goldTimer) { clearTimeout(goldTimer); goldTimer = null; return 'killed'; } return 'none'; },
      start: function () { goldWatchStart(); return !!goldWatchdog; }
    },
      antibot: { open: antibotOpen, post: antibotPost, heal: autoAntibotHeal },
    alert: { ack: alertAckStop, on: eclAlert406, off: eclAlert406Clear },
    price: { advice: priceAdvice, record: phRecord, median: phMedian, history: phLoad },
    war: { summary: warSummary, list: warList, gate: warGate, fight: warFight, create: warNew, weapons: warWeapons, pick: warPickWeapon, dm: WAR_WEAPON_DM, questPlan: warQuestPlan },
    // 2026-12-08 导购（倒卖）：入口、扫价、判买/判卖、机票选择与下单、日志
    guide: { enter: guideEnter, scan: guideScanTick, hist: guideHistOf, buyJudge: guideBuyJudge, sellJudge: guideSellJudge, sum: function () { return guideCfg().sum; }, stash: function () { return (guideCfg().stash || []); }, log: glogArr, logText: function () { return glogArr().map(function (x) { return x.msg; }).join('\n'); }, ladder: guideTicketLadder, pickTicket: guidePickTicket, buyTicket: guideBuyTicket, offers: guideOffers, vat: guideVatOf, spread: guideSpread },
    tut: {
      info: tutInfo, next: tutAdvance, skip: tutSkip, target: tutPulseTarget, auto: tutAuto, step: tutAutoStep,
      // 2026-12-09：卡住排查用——last() 是上一次 auto 的结论，trace() 是逐步动作（含卡住时的浮层快照）
      last: function () { return AUTO.tutLast || null; },
      trace: function () { return TUT_TRACE.slice(); },
      overlays: tutOverlays,
      flag: tutAutoFlagGet,
      kick: tutAutoKick,
      confirmBtn: function () { var b = tutConfirmBtn(); return b ? String(b.innerText || b.getAttribute('aria-label') || '').trim() : null; }
    },  // 2026-12-08：auto/step 真机实测后加的（教程两段 8+11 步）
      restock: { fly: restockCrossCountryProbe, guard: autoRestockGuard },
    // 2026-12-06：训练走「点页面按钮」的入口，调试与面板都能单独调用并看计数
    trainWrite: trainWrite,
    uiTrainClick: uiTrainClick,
    uiTrainProbe: function () { return uiTrainProbe; },
    render: render,
    panelHtml: panelHtml,
    authgate: { /* #134：给门禁读闸门状态；不进日志、不进导出包 */
      fp: function () { return authGate.fp; },
      until: function () { return authGate.until; },
      closed: function (t) { return authGateClosed(t || state.token); },
      windowMs: function () { return cfg.authGateMs || 900000; }
    },
    auto: { state: AUTO, run: autoRunOnce, toggle: autoToggle, refill: autoRefill, refillOnce: autoRefillOnce, breadRestock: breadRestockOnce, breadMarket: breadMarketRead, breadNeed: breadNeedCount, supplyWrite: autoSupplyWrite, supplyLeft: autoSupplyWritesLeft, beat: autoBeat, claim: autoClaimQuests, bars: autoBars, sess: autoSessionBearer, count: autoCountItem, finish: autoFinish, errorCode: autoErrorCode, trainSummary: autoTrainSummary, donation: autoDonationPlan, allocate: autoAllocateEndurance, allocSnapshot: autoAllocSnapshot, supply: { table: autoSupplyTable, count: autoSupplyCount, sources: AUTO.ENERGY_SOURCES },
      // 2026-12-09 等待态心跳：等待期间面板要一直动（每 60s 只读刷新数字）。这里挂出来专供实测
      //（真跑要等食物次数用光，用 wait.beat 直接验读数与渲染，wait.sleep 验分片与停止响应）
      wait: { begin: autoWaitBegin, end: autoWaitEnd, beat: autoWaitBeat, sleep: autoWaitSleep, waitMs: autoSupplyWaitMs, defaultBeatMs: AUTO_WAIT_BEAT_MS } },
    procure: { rows: buildPurchaseRows, sources: buildSourceRows, execRows: buildExecRows, exec: planExecutor, input: procureInput, gates: EXEC_GATES },
    supply: { compute: supplyBudgetCompute, plan: function () { return state.supply || null; }, eatOrder: eatOrderQs, price: marketMinPrice, buy: autoSupplyBuy },
    fx: { rateFor: fxRateFor, ensureLocal: fxEnsureLocal, cache: fxCache, ticketPct: TICKET_ENERGY_PCT },
    // 2026-12-10 缺货全球采购（Human 定稿口径）：逐档换汇、连续可信段、需求推算、比价、一条龙
    buy: {
      scan: buyGlobalScan, fly: buyGlobalFly, report: buyGlobalReport, need: donationNeedNow, choose: buyGlobalChoose,
      book: fxBookRows, cost: fxBookCostOf, seg: fxTrustedSeg, acquire: fxAcquireLocalTiers,
      offers: xmOffersOf, itemCost: itemCostOf, marketBuy: marketBuyOffers,
      cache: function () { return buyGlobalCache; }, reset: function () { buyGlobalCache = { at: 0, key: '', res: null }; fxBookCache = { at: {}, rows: {}, last: null }; },
      limits: BUY_GLOBAL
    },
    xm: { compare: xmCompare, fresh: xmCompareFresh, min: xmMinOffer, countries: xmCountries, verify: xmVerifyBeforeBuy, cache: xmCache },
    ticket: { plan: tripPlanFor, qs: parseTicketQs, energyPerGold: energyPerGoldUnit },
    quests: { scan: questScan, goal: questGoal, wants: questWants },
    travel: { plan: travelPlanTo, to: travelTo, regions: travelRegions },
    work: { status: workStatus, offers: workOffers, shift: workShift, auto: autoWorkTick, state: workState },  // 2026-12-06：经济线第一格（上班）；2026-12-08 加 auto（每天自动工作一次） // 2026-12-06：汇率/换汇可观测可调用
    // 2026-12-07：把 406 提醒的开关也挂到 debug 上，好让探针能验「红框 + 标题」真的会亮、也能验消掉
    alert406: { on: eclAlert406, off: eclAlert406Clear },
    stopWhy: stopHumanWhy,
    updateCheck: checkUpdateNow, updateApply: applyUpdate, readPatch: readPatch, patchKey: PATCH_KEY, version: VERSION, updateUrl: UPDATE_URL,
    // 2026-12-08：把存储层挂出来，纯粹为了「模拟新用户」这类验证能清/写 GM 存储
    //（GM 存储不在页面 localStorage 里，光清 localStorage 是空操作——踩过一次）
    store: {
      get: rawGet, set: rawSet, del: rawDel,
      keys: function () {
        var out = [];
        try {
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k && k.indexOf('ecl:') === 0) out.push(k);
          }
        } catch (e) { }
        return out;
      },
      gm: function () { return !!GM_AVAILABLE; }
    },
    // 2026-12-08：首次运行判定的现场快照（验「新注入默认全关」时用）
    fresh: function () {
      var anyEcl = false, ls = [];
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i) || '';
          ls.push(k);
          if (k.indexOf(NS + ':') === 0 && k !== PATCH_KEY) anyEcl = true;
        }
      } catch (e) { }
      return { flag: cfgFirstRun, candidate: cfgFirstRunCandidate, anyEcl: anyEcl, cfgKey: keyFor('cfg'), rawCfgSaved: rawGet(keyFor('cfg')) !== undefined, atLoad: loadDiag, ls: ls };
    },
    // 排查包导出（门禁用它取数，不额外暴露任何内部状态）
    diag: {
      build: buildLogBundle, redact: redactText, leak: leakScan, env: logEnvSnapshot,
      copy: copyLog, download: downloadLogFile, mask: MASK,
      logN: EXPORT_LOG_N, maxChars: EXPORT_MAX_CHARS, logMax: LOG_MAX
    },
    el: function () { return el; },
    snapshot: function () { return state.snapshot; },
    p1: {
      core: P1, makeCore: makeP1Core, step: p1RunOnce, start: p1Start, stop: p1Stop,
      state: function () { return p1State; },
      unlock: function () { return p1Unlock; },
      releaseRiskLock: releaseRiskLock,
      nextLockUntil: nextLockUntil,
      writeSpec: WRITE_SPEC_P1, assertP1Write: assertP1Write, apiWrite: apiWrite,
      pace: {
        defaults: PACE_DEFAULTS, evidence: PACE_EVIDENCE, params: p1PaceParams,
        schedule: paceSchedule, buildPlan: buildPacePlan, apply: p1PaceApply,
        live: p1PaceLive, handleStatus: paceHandleStatus,
        writes: function () { return paceWrites; },
        resetWrites: function () { paceWrites = 0; }
      },
      run: {
        states: P1_LIVE_STATES, labels: P1_LIVE_LABELS,
        params: p1LiveParams, state: function () { return p1Live; },
        setState: p1LiveSetState, reset: p1LiveReset,
        trainOnce: p1TrainOnce, nextTrainVerdict: p1NextTrainVerdict, applyReceipt: p1ApplyTrainReceipt,
        exitGate: p1ExitGate,
        hooks: function () { return p1Live.hooks; }
      }
    },
    p2: {
      sellerNet: sellerNet, buyerPays: buyerPays, taxPair: taxPair, taxKeep: taxKeep,
      priceForNet: priceForNet, resolveTax: resolveTax, rankMarket: rankMarket,
      groupOffers: groupOffers, pickCountry: pickCountry, pickEntity: pickEntity,
      scan: p2Scan, setProfile: p2SetProfile, profiles: P2_PROFILES,
      state: function () { return state.p2; }
    },
    p2x: P2X,
    p3: {
      states: P3_STATES, classifyMap: P3_CLASSIFY_MAP, table: P3_TABLE, skipReasons: P3_SKIP_REASONS, pauseStateOf: p3PauseState,
      decide: p3Decide, runOnce: p3RunOnce, run: p3Run, start: p3Start, stop: p3Stop,
      state: function () { return p3State; }, round: function () { return p3Round; }, resetRound: p3ResetRound,
      hooks: p3Hooks, persist: p3Persist, beat: p3Beat, beatTick: p3BeatTick, beatStart: p3BeatStart, beatStop: p3BeatStop,
      beats: function () { return p3State.beats || 0; }, energyEtaMs: p3EnergyEtaMs, nextWakeMs: p3NextWakeMs,
      context: p3Context, applyResult: p3ApplyResult, notify: p3Notify,
      // #57 写路径接线：三行状态表、错误判据表、dry-run 写入口（默认不发请求）
      writes: {
        plan: P3_WRITE_PLAN, planRows: p3PlanRows, planOf: p3Plan,
        errTable: P3_ERR_TABLE, resolveAction: p3ResolveAction,
        gate: p3WriteGate, ledger: { wasDone: p3WasDone, countToday: p3CountToday, record: p3LedgerRecord, dayKey: p3DayKey },
        quests: p3WriteQuests, jobs: p3WriteJobs, market: p3WriteMarket, run: p3WriteFor,
        assertWrite: assertP3Write, apiWrite: apiP3Write
      }
    },
    exit: { read: readExitMark, write: writeExitMark, label: exitLabel, prev: function () { return state.prevExit; } }
  };
})();
