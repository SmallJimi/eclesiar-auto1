// ==UserScript==
// @name         Eclesiar 事件助手（本地·自动）
// @namespace    https://dsh.local/userscript/eclesiar-helper-local
// @version      1.1.21
// @description  私有本地版：在提示版基础上多了「自动打」按钮，节奏与选点带随机。自己用，不要外发。
// @author       KK
// @match        https://app.eclesiar.com/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://gist.githubusercontent.com/SmallJimi/19af3915c73e6f074e1fc71abd7e2265/raw/vault-solver.local.user.js
// @downloadURL  https://gist.githubusercontent.com/SmallJimi/19af3915c73e6f074e1fc71abd7e2265/raw/vault-solver.local.user.js
// ==/UserScript==

/*
 * 本地私有版说明
 *
 * 和公开发布的版本是两份独立的脚本：
 *   - @name / @namespace 都不一样，篡改猴会把它们当两个脚本，互不覆盖
 *   - 更新地址走自己的 Gist（config.local.json 里的 gistId/updateURL），
 *     公开版那个 Gist 里只有提示版，两边互不串（公开版用户永远不会拿到自动打）
 *   - 没配更新地址时，build.js 会把上面两行整行去掉，文件就退回"自己编译自己装"
 *   - 只比公开版多了「自动打」：按面板上的按钮，脚本自己点棋盘
 *
 * 公开版永远不会包含这个文件里的代码（build.js 只有加 --local 才会把它拼进去）。
 *
 * 关于"不被识别"：随机化能打散节奏上的模式感（间隔、选点、停顿、点击位置），
 * 但没有办法保证一定不被判定。风险自担，别拿主号试。
 */

(function () {
"use strict";

/* 构建信息：面板会显示版本和更新通道状态 */
const BUILD = {"version":"1.1.21","updateURL":"https://gist.githubusercontent.com/SmallJimi/19af3915c73e6f074e1fc71abd7e2265/raw/vault-solver.local.user.js"};

/*
 * match3.js —— 三消求解内核（纯逻辑，不碰 DOM）
 *
 * 设计要点：
 *  - 棋盘用二维数组表示，board[r][c] = 整数类型；-1 表示空格。
 *  - 消除、下落、连击都按真实规则模拟，因此"这一手能清多少"是可计算的，不用猜。
 *  - 补牌位置默认填不可匹配的哨兵值（模拟"补上来的不会自己连成三"），
 *    这样评估偏保守，不会高估连击收益。
 *
 * 浏览器里直接用：<script src="match3.js"></script> → window.Match3
 * Node 里：const M = require('./match3.js')
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.Match3 = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EMPTY = -1;
  var MIN_MATCH = 3;

  function dims(board) {
    return { rows: board.length, cols: board[0] ? board[0].length : 0 };
  }

  function cloneBoard(b) {
    var out = new Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b[i].slice();
    return out;
  }

  function makeCells(r0, c0, len, dir) {
    var cells = new Array(len);
    for (var i = 0; i < len; i++) cells[i] = dir === 'h' ? [r0, c0 + i] : [r0 + i, c0];
    return cells;
  }

  /*
   * 找出棋盘上所有 ≥3 的连续段。返回 [{type, dir, len, cells}]
   * locked 存在时，锁住的格子是"障碍"：既不算匹配，也会截断连续段。
   */
  /*
   * 找出棋盘上所有 ≥3 的连续段。返回 [{type, dir, len, cells}]
   *
   * 注意：锁定格**仍然参与三消**（它就是同一个道具，只是套了铁栏杆），
   * 所以这里不把锁当作障碍。能不能换、消了之后留不留，是在 resolve 里处理的。
   * locked 参数保留只是为了接口兼容，这里不再使用。
   */
  function findMatches(board, locked) {
    var d = dims(board);
    var rows = d.rows, cols = d.cols;
    var out = [];

    for (var r = 0; r < rows; r++) {
      var start = 0, prev = EMPTY, len = 0;
      for (var c = 0; c <= cols; c++) {
        var v = c < cols ? board[r][c] : EMPTY;
        if (v >= 0 && v === prev) { len++; continue; }
        if (len >= MIN_MATCH) out.push({ type: prev, dir: 'h', len: len, cells: makeCells(r, start, len, 'h') });
        start = c;
        prev = v >= 0 ? v : EMPTY;
        len = v >= 0 ? 1 : 0;
      }
    }

    for (var cc = 0; cc < cols; cc++) {
      var start2 = 0, prev2 = EMPTY, len2 = 0;
      for (var rr = 0; rr <= rows; rr++) {
        var w = rr < rows ? board[rr][cc] : EMPTY;
        if (w >= 0 && w === prev2) { len2++; continue; }
        if (len2 >= MIN_MATCH) out.push({ type: prev2, dir: 'v', len: len2, cells: makeCells(start2, cc, len2, 'v') });
        start2 = rr;
        prev2 = w >= 0 ? w : EMPTY;
        len2 = w >= 0 ? 1 : 0;
      }
    }

    return out;
  }

  /* 是否有任何一个可消的段 */
  function hasMatch(board) {
    var d = dims(board);
    var rows = d.rows, cols = d.cols, r, c;

    for (r = 0; r < rows; r++) {
      for (c = 0; c + 2 < cols; c++) {
        var a = board[r][c];
        if (a >= 0 && a === board[r][c + 1] && a === board[r][c + 2]) return true;
      }
    }
    for (c = 0; c < cols; c++) {
      for (r = 0; r + 2 < rows; r++) {
        var b = board[r][c];
        if (b >= 0 && b === board[r + 1][c] && b === board[r + 2][c]) return true;
      }
    }
    return false;
  }

  function swapInPlace(board, a, b) {
    var t = board[a[0]][a[1]];
    board[a[0]][a[1]] = board[b[0]][b[1]];
    board[b[0]][b[1]] = t;
    return board;
  }

  function swap(board, a, b) {
    return swapInPlace(cloneBoard(board), a, b);
  }

  /*
   * 下落：每列的非空格子沉到底部，顶部留空。
   * 同时带着特效层（decor）一起落，保证"带特效的棋子"移动后特效还在它身上。
   * locked 为真的格子是**锚点**：它自己不动，上面的棋子也不能穿过它。
   */
  function applyGravityPair(board, decor, locked) {
    var d = dims(board);
    var rows = d.rows, cols = d.cols;
    var nt = cloneBoard(board);
    var nd = decor ? decor.map(function (row) { return row.slice(); }) : null;

    for (var c = 0; c < cols; c++) {
      var write = rows - 1;

      for (var r = rows - 1; r >= 0; r--) {
        if (locked && locked[r][c]) { write = r - 1; continue; }

        if (nt[r][c] < 0) continue;

        if (write !== r) {
          nt[write][c] = nt[r][c];
          if (nd) nd[write][c] = nd[r][c];
          nt[r][c] = EMPTY;
          if (nd) nd[r][c] = null;
        }
        write--;
      }
    }
    return { board: nt, decor: nd };
  }

  function applyGravity(board) {
    return applyGravityPair(board, null, null).board;
  }

  /* 补牌：默认填入唯一哨兵值，保证补上来的不会自己连成三 */
  function refillEmpty(board, fill) {
    var d = dims(board);
    var nb = cloneBoard(board);
    var seq = 100000;
    for (var r = 0; r < d.rows; r++) {
      for (var c = 0; c < d.cols; c++) {
        if (nb[r][c] !== EMPTY) continue;
        nb[r][c] = typeof fill === 'function' ? fill(r, c, nb) : seq++;
      }
    }
    return nb;
  }

  /*
   * 补上来的这一格会不会立刻凑成三连（只看已经填好的左上邻格）。
   * 补牌是逐行逐列填的，所以左两格和上两格都已经是最终值，够判断了。
   */
  function makesMatch(b, r, c, v) {
    if (!b || !b.length) return false;
    if (c >= 2 && b[r][c - 1] === v && b[r][c - 2] === v) return true;
    if (r >= 2 && b[r - 1][c] === v && b[r - 2][c] === v) return true;
    return false;
  }

  /*
   * 特殊块连锁触发（特效挂在「格子」上，不挂在「类型」上）。
   *
   * decor[r][c] = 特效编号，null 表示普通棋子；
   * specials = { 特效编号: 'row' | 'col' | 'cross' | 'area3' | 'all' | 'whole' }
   *
   * 这样同一个道具图标 + 不同特效可以共存：它仍然按道具类型参与三消，
   * 被消掉时再按特效范围扩大清除，扩出来的格子里若有带特效的棋子，继续引爆。
   */
  function expandByDecor(cellsMap, board, decor, specials) {
    if (!decor || !specials) return 0;

    var d = dims(board);
    var rows = d.rows, cols = d.cols;
    var queue = [];
    var seen = {};
    var triggers = 0;

    for (var k in cellsMap) queue.push(+k);

    while (queue.length) {
      var idx = queue.shift();
      if (seen[idx]) continue;
      seen[idx] = 1;

      var r = Math.floor(idx / cols);
      var c = idx % cols;
      var variant = decor[r][c];
      var kind = variant == null ? null : specials[variant];
      if (!kind) continue;

      triggers++;

      var type = board[r][c];
      var affected = [];
      var x, y;

      if (kind === 'row') {
        for (x = 0; x < cols; x++) affected.push([r, x]);
      } else if (kind === 'col') {
        for (y = 0; y < rows; y++) affected.push([y, c]);
      } else if (kind === 'cross') {
        for (x = 0; x < cols; x++) affected.push([r, x]);
        for (y = 0; y < rows; y++) affected.push([y, c]);
      } else if (kind === 'area3') {
        for (y = r - 1; y <= r + 1; y++) {
          for (x = c - 1; x <= c + 1; x++) {
            if (y >= 0 && y < rows && x >= 0 && x < cols) affected.push([y, x]);
          }
        }
      } else if (kind === 'all') {
        for (y = 0; y < rows; y++) {
          for (x = 0; x < cols; x++) {
            if (board[y][x] === type) affected.push([y, x]);
          }
        }
      } else if (kind === 'whole') {
        for (y = 0; y < rows; y++) {
          for (x = 0; x < cols; x++) affected.push([y, x]);
        }
      }

      for (var i = 0; i < affected.length; i++) {
        var rr = affected[i][0], cc = affected[i][1];
        if (board[rr][cc] < 0) continue;
        var k2 = rr * cols + cc;
        if (cellsMap[k2] == null) cellsMap[k2] = board[rr][cc];
        if (!seen[k2]) queue.push(k2);
      }
    }

    return triggers;
  }

  /*
   * 完整结算：反复「找三连 → 消除 → 下落 → 补牌」直到棋盘静止。
   * opts.fill       自定义补牌函数 (r,c) => type
   * opts.refill     'none' 表示不下落不补牌（某些关卡）
   * opts.maxDepth   连击上限，默认 64
   * opts.decor      特效层，与 board 同形；元素为特效编号或 null
   * opts.specials   { 特效编号: 'row'|'col'|'cross'|'area3'|'all'|'whole' }
   * 返回 {board, decor, cleared, cascades, clearedByType, steps}
   */
  function resolve(board, opts) {
    opts = opts || {};
    var cols = dims(board).cols;
    var maxDepth = opts.maxDepth || 64;
    var cur = cloneBoard(board);
    var decor = opts.decor ? opts.decor.map(function (row) { return row.slice(); }) : null;
    var locked = opts.locked ? opts.locked.map(function (row) { return row.slice(); }) : null;
    var cleared = 0;
    var depth = 0;
    var byType = {};
    var steps = [];
    var unlocked = 0;
    var triggered = 0;
    var spawned = 0;

    while (depth < maxDepth) {
      var groups = findMatches(cur, locked);
      if (!groups.length) break;

      /* 这一层的消除可能"生出"特效块，先把期望收益记下来 */
      var stepSpawn = spawnValue(groups, opts);
      spawned += stepSpawn;

      var cellMap = {};
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        for (var j = 0; j < g.cells.length; j++) {
          var rr = g.cells[j][0], cc = g.cells[j][1];
          cellMap[rr * cols + cc] = cur[rr][cc];
        }
      }

      /* 特效连锁：把横扫 / 爆炸 / 全消的格子并进来 */
      triggered += expandByDecor(cellMap, cur, decor, opts.specials);

      var stepTypes = {};
      var stepCleared = 0;
      var stepUnlocked = 0;
      for (var key in cellMap) {
        var idx = +key;
        var r = Math.floor(idx / cols), c = idx % cols;

        /*
         * 锁定格被消到：铁栏杆吃掉这一下，棋子**留在原地**，之后就能正常移动。
         * 所以它不算被消除，也不计入清格数。
         */
        if (locked && locked[r][c]) {
          locked[r][c] = false;
          unlocked++;
          stepUnlocked++;
          continue;
        }

        cur[r][c] = EMPTY;
        if (decor) decor[r][c] = null;
        cleared++;
        stepCleared++;
        byType[cellMap[key]] = (byType[cellMap[key]] || 0) + 1;
        stepTypes[cellMap[key]] = (stepTypes[cellMap[key]] || 0) + 1;
      }

      steps.push({ depth: depth + 1, cleared: stepCleared, unlocked: stepUnlocked, byType: stepTypes, spawn: stepSpawn });

      var fallen = applyGravityPair(cur, decor, locked);
      cur = fallen.board;
      decor = fallen.decor;

      if (opts.refill !== 'none') cur = refillEmpty(cur, opts.fill);
      depth++;
    }

    return {
      board: cur,
      decor: decor,
      locked: locked,
      cleared: cleared,
      unlocked: unlocked,
      triggered: triggered,
      spawned: spawned,
      cascades: depth,
      clearedByType: byType,
      steps: steps
    };
  }

  /* 执行一手并结算；这一步消不掉东西则返回 null */
  function applyMove(board, a, b, opts) {
    var o = opts || {};

    /* 锁住的格子不能换 */
    if (o.locked && (o.locked[a[0]][a[1]] || o.locked[b[0]][b[1]])) return null;

    var nb = swap(board, a, b);
    if (!findMatches(nb, o.locked).length) return null;

    var next = {};
    for (var kk in o) next[kk] = o[kk];

    /* 交换时特效也要跟着棋子走 */
    if (o.decor) {
      next.decor = o.decor.map(function (row) { return row.slice(); });
      var t = next.decor[a[0]][a[1]];
      next.decor[a[0]][a[1]] = next.decor[b[0]][b[1]];
      next.decor[b[0]][b[1]] = t;
    }
    if (o.locked) next.locked = o.locked.map(function (row) { return row.slice(); });

    var res = resolve(nb, next);
    res.move = { a: a, b: b };
    return res;
  }

  /* ---------------- 计分模型 ---------------- */

  /*
   * 计分规则（可在 opts 里覆盖）：
   *   第 1 层 ×1，第 2 层 ×1.5，第 3 层 ×2 … 每深一层倍率 +combo
   *   引爆一个特效块额外 +specialTrigger
   *   打掉一格锁定块（解锁）额外 +lockBonus
   *
   * lockBonus 的存在让"先解锁定块"变成显式优先级：解锁本身值分，
   * 所以排序会自然把解锁定动作排在纯刷分清屏前面。
   */
  var SCORE = {
    combo: 0.5,
    specialTrigger: 25,
    specialCreate: 0,
    specialChance: 0.5,      /* 4 连 / 5 连 / L 形生成特效的概率（游戏没公布，先按一半估） */
    lockBonus: 30
  };

  /*
   * 特效的"面值"：按它能一次扫掉多少格子估。
   * 同类全消最贵，3×3 次之，行 / 列最便宜。
   */
  var SPECIAL_VALUE = { area3: 60, all: 100, row: 45, col: 45 };

  function typeWeight(type, weight) {
    if (typeof weight === 'function') return weight(type);
    if (weight && weight[type] != null) return weight[type];
    return 1;
  }

  function stepMultiplier(depth, combo) {
    return 1 + combo * (Math.max(1, depth) - 1);
  }

  /*
   * 这一层的消除会"生出"哪几种特效：
   *   4 连横 / 竖 → 行扫 / 列扫
   *   5 连直线    → 同类全消
   *   同色横竖共用一格（L / T 形）→ 3×3 炸弹
   * 返回 [{ shape:'four'|'five'|'cross', kind:'row'|'col'|'all'|'area3' }]
   * shape 用来对齐"实测生成概率"（脚本会自己统计每种形状的出特效率）。
   */
  function spawnDrops(groups) {
    var drops = [];
    var i, j, k, m;
    for (i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.len >= 5) drops.push({ shape: 'five', kind: 'all' });
      else if (g.len === 4) drops.push({ shape: 'four', kind: g.dir === 'h' ? 'row' : 'col' });
    }
    for (i = 0; i < groups.length; i++) {
      for (j = i + 1; j < groups.length; j++) {
        var A = groups[i], B = groups[j];
        if (A.type !== B.type || A.dir === B.dir) continue;
        var hit = false;
        for (k = 0; k < A.cells.length && !hit; k++) {
          for (m = 0; m < B.cells.length; m++) {
            if (A.cells[k][0] === B.cells[m][0] && A.cells[k][1] === B.cells[m][1]) { hit = true; break; }
          }
        }
        if (hit) drops.push({ shape: 'cross', kind: 'area3' });
      }
    }
    return drops;
  }

  function spawnKinds(groups) {
    return spawnDrops(groups || []).map(function (d) { return d.kind; });
  }

  /*
   * 生成特效的期望收益 = 概率 × 面值。
   * 概率默认 0.5；opts.spawnChance 可按形状覆盖（{four:0.62, five:1, cross:0.4}），
   * 脚本运行时会拿实测值填进来。
   */
  function spawnValue(groups, opts) {
    var o = opts || {};
    var base = o.specialChance == null ? SCORE.specialChance : o.specialChance;
    var table = o.spawnChance || null;
    var mult = o.specialCreate == null ? 1 : o.specialCreate;
    var drops = spawnDrops(groups || []);
    var v = 0;
    for (var i = 0; i < drops.length; i++) {
      var d = drops[i];
      var c = table && table[d.shape] != null ? table[d.shape] : base;
      v += (SPECIAL_VALUE[d.kind] || 0) * c;
    }
    return v * mult;
  }

  /* 按层加权计分：连消层数越深，同样多的格子越值钱；解锁单独加分 */
  function scoreResult(res, opts) {
    opts = opts || {};
    var weight = opts.weight;
    var combo = opts.comboStep == null ? SCORE.combo : opts.comboStep;
    var specialBonus = opts.specialBonus == null ? SCORE.specialTrigger : opts.specialBonus;
    var lockBonus = opts.lockBonus == null ? SCORE.lockBonus : opts.lockBonus;

    var score = 0;
    var steps = res.steps || [];
    var i, t;

    if (steps.length) {
      for (i = 0; i < steps.length; i++) {
        var st = steps[i];
        var base = 0;
        for (t in st.byType) base += st.byType[t] * typeWeight(+t, weight);
        score += base * stepMultiplier(st.depth, combo);
        score += (st.unlocked || 0) * lockBonus;
        score += st.spawn || 0;
      }
    } else {
      /* 兼容没有 steps 的调用 */
      if (res.clearedByType) {
        for (t in res.clearedByType) score += res.clearedByType[t] * typeWeight(+t, weight);
      }
      score += (res.unlocked || 0) * lockBonus;
      score += res.spawned || 0;
    }

    score += (res.triggered || 0) * specialBonus;
    return score;
  }

  /* 棋盘上出现过的道具类型（用来随机补牌） */
  function collectTypes(board) {
    var seen = {};
    var out = [];
    for (var r = 0; r < board.length; r++) {
      for (var c = 0; c < board[r].length; c++) {
        var v = board[r][c];
        if (v < 0 || seen[v]) continue;
        seen[v] = 1;
        out.push(v);
      }
    }
    return out;
  }

  /*
   * 随机补牌：保持"均匀随机"（真机补牌就是随机的，会自然产生连消）。
   * 曾经想改成"不补出能消的牌"，结果模拟里的连消掉到 1.08 层，反而不像真机。
   * 真正要防的是期望分被特殊块误判吹大——那由 upperBound() 与界面侧护栏负责。
   */
  function randomFiller(colors, rng) {
    var n = colors.length || 1;
    var rand = rng || Math.random;
    return function () {
      return colors[Math.min(n - 1, Math.floor(rand() * n))];
    };
  }

  /*
   * 一手棋的"期望收益"：补上来的牌是随机的，所以连消只能按概率估。
   * 跑 sims 次随机补牌，取计分的平均值。
   */
  function expectedResult(board, a, b, opts) {
    opts = opts || {};
    var sims = opts.sims || 12;
    var colors = opts.colors || collectTypes(board);
    var rng = opts.rng || Math.random;
    var depthCap = opts.simDepth || 12;

    var total = 0, casc = 0, cleared = 0, unlocked = 0, done = 0, spawned = 0;

    for (var i = 0; i < sims; i++) {
      var o = {};
      for (var k in opts) o[k] = opts[k];
      o.fill = randomFiller(colors, rng);
      o.maxDepth = depthCap;

      var res = applyMove(board, a, b, o);
      if (!res) continue;

      total += scoreResult(res, opts);
      casc += res.cascades;
      cleared += res.cleared;
      unlocked += res.unlocked || 0;
      spawned += res.spawned || 0;
      done++;
    }

    if (!done) return null;
    return {
      score: total / done,
      cascades: casc / done,
      cleared: cleared / done,
      unlocked: unlocked / done,
      spawned: spawned / done,
      samples: done
    };
  }

  /*
   * 把"解锁手 / 引爆特效手"各保底塞进候选池：
   * 粗筛只看本手清格数，容易把真正该先做的那一手筛掉。
   */
  function ensureIn(pool, all, rankFn) {
    var best = null;
    var bestRank = 0;
    for (var i = 0; i < all.length; i++) {
      var mv = all[i];
      if (pool.indexOf(mv) >= 0) continue;
      var v = rankFn(mv);
      if (v >= 0) continue;                 /* 没有这项收益就不强塞 */
      if (best === null || v < bestRank) { best = mv; bestRank = v; }
    }
    if (best) pool.push(best);
  }

  /*
   * 按期望分排序：先用确定性结算粗筛出前 candidates 手，
   * 再对这几手做蒙特卡洛（随机补牌），按平均分重排。
   * opts.sims 越小越快，用于"先给一个答案"的快速通道。
   */
  function rankMoves(board, opts) {
    opts = opts || {};
    var all = listMoves(board, opts);
    if (!all.length || opts.expected === false) return all;

    /*
     * 护栏：期望分不可能远超"这一手确定能拿到"的上限。
     * 真机出现过模型说 2752 分、实际只拿到 30 分——那是特殊块/连消模拟被吹大了。
     * 确定性上限 = 所有候选手里，refill:'none' 下的最高分；期望分超过它 4 倍就截断并标记。
     */
    /*
     * 封顶改成"按每一手自己的确定性分"算（循环里的 capSelf，见下）。
     * 原来用全场最高分 detMax*2.2：任何一手都能被抬到同一个天价上限，
     * 朋友手机日志里就出现了「预 2727 分 → 实 75 分」这种对照，护栏等于没护栏。
     */
    var d0 = dims(board);
    var areaCells = (d0.rows || 0) * (d0.cols || 0);

    var want = Math.max(1, opts.candidates || 16);
    var sims = opts.sims || 12;
    var rng = opts.rng || Math.random;
    var colors = opts.colors || collectTypes(board);
    var scale = (isFinite(opts.scale) && opts.scale > 0) ? opts.scale : 1;

    /*
     * 候选池去偏：all 是按确定性分降序的，同分时保留枚举顺序（第一行在前），
     * 于是"最上面那一排三连"会垄断候选池 —— 朋友手机实测"总觉得建议在棋盘上半部分"。
     * 先给每手一个固定随机键，同分时按随机键排，顶部就不再天然占位。
     */
    for (var z0 = 0; z0 < all.length; z0++) if (all[z0].tie == null) all[z0].tie = rng();
    var byScore = all.slice().sort(function (x, y) {
      return (y.score || 0) - (x.score || 0) || ((y.tie || 0) - (x.tie || 0));
    });
    var pool = byScore.slice(0, want);

    if (opts.keepPriorities !== false) {
      ensureIn(pool, all, function (mv) { return -(mv.unlocked || 0); });
      ensureIn(pool, all, function (mv) { return -(mv.triggered || 0); });
      if (pool.length > want + 2) pool.length = want + 2;
    }

    for (var i = 0; i < pool.length; i++) {
      var mv = pool[i];
      var e = expectedResult(board, mv.move.a, mv.move.b, {
        specials: opts.specials,
        decor: opts.decor,
        locked: opts.locked,
        weight: opts.weight,
        comboStep: opts.comboStep,
        specialBonus: opts.specialBonus,
        lockBonus: opts.lockBonus,
        sims: sims,
        rng: rng,
        colors: colors,
        simDepth: opts.simDepth
      });

      if (e) {
        /* scale：界面侧用真实得分反解出的虚高倍数，把期望分拉回真实量级 */
        mv.expected = e.score * scale;
        var capSelf = (mv.score || 0) * 2.2 + 80;
        if (mv.expected > capSelf) { mv.expected = capSelf; mv.capped = true; }
        mv.avgCascades = e.cascades;
        mv.avgCleared = e.cleared;
        mv.avgUnlocked = e.unlocked;
        mv.avgSpawned = e.spawned || 0;
      } else {
        mv.expected = mv.score;
        var capSelf2 = (mv.score || 0) * 2.2 + 80;
        if (mv.expected > capSelf2) { mv.expected = capSelf2; mv.capped = true; }
        mv.avgCascades = mv.cascades;
        mv.avgCleared = mv.cleared;
        mv.avgUnlocked = mv.unlocked || 0;
        mv.avgSpawned = mv.spawned || 0;
      }
      /*
       * 第一层清格数：和实测"这一步变了几格"同口径。
       * 原来的 avgCleared 是三层累计（含引爆横扫），动辄 100+ 格，
       * 拿去和实测的十几格对照永远像"模型高估 8 倍"。
       */
      mv.firstCleared = (mv.steps && mv.steps.length) ? mv.steps[0].cleared : (mv.cleared || 0);
      finalizeMove(mv, opts, areaCells);
      mv.tie = rng();
    }

    return sortPool(pool);
  }

  /*
   * 一手从"模拟结果"变成"可排序候选"的最后一步：首消钳制 → 实测上限 → 打分。
   * 抽出来是为了能被独立验证（探针拿真机日志里那几手重放一遍，
   * 看它们到底排在哪；线上路径 rankMoves 每次都会调它）。
   */
  function finalizeMove(mv, opts, area) {
    opts = opts || {};
    if (!isFinite(mv.firstCleared) || mv.firstCleared < 0) mv.firstCleared = 0;
    /* 算这一手时的盘面格数：样本里要靠它判"首消比盘面还大"到底是读错了还是算错了 */
    mv.area = isFinite(area) && area > 0 ? area : null;
    /*
     * 首消格数的物理上限就是整盘格数。2026-12-06 朋友正式版日志里出现过「首消 117 格」，
     * 而那盘只报了 12x8=96 格 —— 要么列数读少了，要么那一手把「全消」特效当真了。
     * 两种情况下这手的期望都是假的，所以：钳到面积，并打 impossible 标记（排序时排到最后）。
     */
    var rawFirst = mv.firstCleared;
    if (area && rawFirst > area) {
      mv.firstCleared = area;
      mv.impossible = true;
      mv.impossibleBy = rawFirst - area;
    }
    var oneLayerPct = area ? mv.firstCleared / area : 0;
    mv.doubt = oneLayerPct > 0.6 || !!mv.impossible;
    if (mv.doubt) mv.expected = (mv.expected || 0) * 0.25;
    var detCap = (mv.score || 0) * 1.6 + 60;
    /*
     * 实测上限：真机采样已经能算出「每格几分」（朋友 2026-12-06 第三关：12.6 分/格、
     * 造特效 2.48 倍、解锁一手 1450 分）。期望分不该超过「首消格数 × 每格实测分 × 特效溢价」，
     * 否则就是模拟把连锁吹成了全消 —— 那天的对照就是「预 2641 分 → 实 50 分」。
     */
    if (isFinite(opts.capPerCell) && opts.capPerCell > 0) {
      var prem = (mv.avgSpawned > 0) ? (isFinite(opts.capPremium) ? opts.capPremium : 2.5) : 1;
      var capMeasured = mv.firstCleared * opts.capPerCell * prem + (mv.avgUnlocked || 0) * (isFinite(opts.capLock) ? opts.capLock : 0);
      if (mv.expected > capMeasured) { mv.expected = capMeasured; mv.capped = true; }
    }
    /*
     * certainOnly：实测对照判定「排序方向是反的」之后，排序退到以确定性分为主。
     * 只给期望留 10% 的倾斜（解锁/特效方向），不再让模拟连锁主导。
     */
    mv.rank = opts.certainOnly
      ? (mv.score || 0) + 0.10 * Math.min(mv.expected || 0, detCap)
      : 0.70 * (mv.score || 0) + 0.30 * Math.min(mv.expected || 0, detCap);
    return mv;
  }

  /*
   * 排序：impossible → 疑问手 → rank → 期望 → 连消层数 → 特效 → 解锁 → 本手清格 → 平手随机键。
   * 只比期望分的话，盘面上一堆同分手会按枚举顺序排，于是永远推荐最上面一行。
   * impossible 排在最前一级：模拟说"一手清掉比整盘还多"的手一定算错了，
   * 那天真机上它们全排在首位，实际每手只拿 50~75 分。
   */
  function sortPool(pool) {
    pool.sort(function (x, y) {
      return (x.impossible ? 1 : 0) - (y.impossible ? 1 : 0) ||
        (x.doubt ? 1 : 0) - (y.doubt ? 1 : 0) ||
        (y.rank || 0) - (x.rank || 0) ||
        (y.expected || 0) - (x.expected || 0) ||
        (y.avgCascades || 0) - (x.avgCascades || 0) ||
        (y.avgSpawned || 0) - (x.avgSpawned || 0) ||
        (y.avgUnlocked || 0) - (x.avgUnlocked || 0) ||
        (y.firstCleared || 0) - (x.firstCleared || 0) ||
        (y.tie || 0) - (x.tie || 0);
    });
    return pool;
  }

  function isAdjacent(a, b) {
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1;
  }

  /*
   * 枚举所有能产生消除的相邻交换，返回按分数降序排列的候选。
   * opts 同 scoreResult / resolve，另有 opts.topN 限制返回条数。
   */
  function listMoves(board, opts) {
    opts = opts || {};
    var d = dims(board);
    var moves = [];
    var pairs = [[0, 1], [1, 0]]; // 只往右、往下枚举，避免重复

    for (var r = 0; r < d.rows; r++) {
      for (var c = 0; c < d.cols; c++) {
        if (board[r][c] === EMPTY) continue;
        if (opts.locked && opts.locked[r][c]) continue;      // 锁住的不能换
        for (var p = 0; p < pairs.length; p++) {
          var nr = r + pairs[p][0], nc = c + pairs[p][1];
          if (nr >= d.rows || nc >= d.cols) continue;
          if (board[nr][nc] === EMPTY) continue;
          if (opts.locked && opts.locked[nr][nc]) continue;

          var res = applyMove(board, [r, c], [nr, nc], opts);
          if (!res) continue;
          res.score = scoreResult(res, opts);
          moves.push(res);
        }
      }
    }

    moves.sort(function (x, y) { return y.score - x.score; });
    if (opts.topN) return moves.slice(0, opts.topN);
    return moves;
  }

  function bestMove(board, opts) {
    var moves = listMoves(board, opts);
    return moves.length ? moves[0] : null;
  }

  /* 棋盘是否已经没有任何可走的手（需要洗牌） */
  function hasAnyMove(board, opts) {
    return listMoves(board, Object.assign({}, opts, { topN: 1 })).length > 0;
  }

  /* 文字棋盘 → 二维数组。'RGB' 每行一个字符串，'.' 或 ' ' 表示空格 */
  function fromStrings(lines, mapping) {
    var table = mapping || {};
    var next = Object.keys(table).length;
    return lines.map(function (line) {
      return line.split('').map(function (ch) {
        if (ch === '.' || ch === ' ') return EMPTY;
        if (table[ch] == null) table[ch] = next++;
        return table[ch];
      });
    });
  }

  function toString(board) {
    var chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return board.map(function (row) {
      return row.map(function (v) {
        if (v === EMPTY) return '.';
        return chars[v] || '?';
      }).join('');
    }).join('\n');
  }

  return {
    EMPTY: EMPTY,
    SCORE: SCORE,
    dims: dims,
    cloneBoard: cloneBoard,
    findMatches: findMatches,
    hasMatch: hasMatch,
    swap: swap,
    applyGravity: applyGravity,
    applyGravityPair: applyGravityPair,
    refillEmpty: refillEmpty,
    resolve: resolve,
    applyMove: applyMove,
    scoreResult: scoreResult,
    SPECIAL_VALUE: SPECIAL_VALUE,
    spawnDrops: spawnDrops,
    spawnKinds: spawnKinds,
    spawnValue: spawnValue,
    collectTypes: collectTypes,
    randomFiller: randomFiller,
    expectedResult: expectedResult,
    rankMoves: rankMoves,
    /* 抽出来只为了让探针能把真机日志里的那几手原样重放一遍 */
    finalizeMove: finalizeMove,
    sortPool: sortPool,
    isAdjacent: isAdjacent,
    listMoves: listMoves,
    bestMove: bestMove,
    hasAnyMove: hasAnyMove,
    fromStrings: fromStrings,
    toString: toString
  };
});

/* 取用内核后清掉全局，避免污染游戏页面 */
const Match3 = globalThis.Match3;
try { delete globalThis.Match3; } catch (e) { /* 忽略 */ }

/* 读游戏内部状态（React / Vue 挂在 DOM 上的数据），失败就退回看样式 */
/* ---------------------------------------------------------------------------
 * 读游戏内部状态
 *
 * 游戏的方块"用途"（锁定、行/列/炸弹、彩虹）在画面上只是样式差异，
 * 但页面里的真实数据在框架里。这里就是去捞那些数据：
 *
 *   React  ：节点上的 __reactProps$xxx / __reactFiber$xxx（memoizedProps、memoizedState 里的 hooks）
 *   Vue 3  ：__vueParentComponent（props / ctx）、_vnode.props
 *   Vue 2  ：__vue__（$props / _data）
 *
 * 两条路：
 *   ① 格子自己身上挂着数据 → 直接按格子读
 *   ② 数据在棋盘的组件状态里（hook 里一个 rows×cols 的数组）→ 按数组读
 *
 * 只读、不写、不碰原型。所有入口都包了 try/catch——页面结构一变，
 * 这里失败只是退回"看样式"，不影响提示。
 * ------------------------------------------------------------------------- */

/* 把对象摊平成 "a.b.c" → 原始值，深度和条数都设上限，避免碰到巨型 state */
function flattenState(obj, prefix, out, depth, seen, limit) {
  if (!obj || typeof obj !== 'object') return;
  if (seen.has(obj)) return;
  seen.add(obj);

  let keys;
  try { keys = Object.keys(obj); } catch (e) { return; }

  for (let i = 0; i < keys.length; i++) {
    if (out.count >= limit) return;
    const k = keys[i];
    let v;
    try { v = obj[k]; } catch (e) { continue; }

    if (v == null) continue;
    const t = typeof v;
    if (t === 'function' || t === 'symbol' || t === 'bigint') continue;

    if (t === 'object') {
      if (depth <= 0) continue;
      flattenState(v, prefix + k + '.', out, depth - 1, seen, limit);
    } else {
      out.map[prefix + k] = v;
      out.count++;
    }
  }
}

function flatOf(obj, depth) {
  const out = { map: {}, count: 0 };
  try { flattenState(obj, '', out, depth == null ? 3 : depth, new Set(), 80); } catch (e) { /* 忽略 */ }
  return out.map;
}

/* 一个值的"长相"：够看清结构，又不至于把整棵 state 打印出来 */
function shapeOf(v, depth) {
  if (v == null) return 'null';
  const t = typeof v;
  if (t !== 'object') {
    if (t === 'string') return JSON.stringify(v.length > 24 ? v.slice(0, 24) + '…' : v);
    if (t === 'function') return 'fn';
    return String(v);
  }
  if (depth >= 3) return Array.isArray(v) ? '[…]' : '{…}';

  if (Array.isArray(v)) {
    const first = v.length ? shapeOf(v[0], depth + 1) : '空';
    return '[' + v.length + '] of ' + first;
  }

  let keys = [];
  try { keys = Object.keys(v); } catch (e) { keys = []; }
  const head = keys.slice(0, 12).map((k) => {
    let x;
    try { x = v[k]; } catch (e) { return k + '=?'; }
    if (x == null || typeof x === 'object') return k;
    const s = typeof x === 'string' ? x : String(x);
    return k + ':' + (s.length > 12 ? s.slice(0, 12) + '…' : s);
  });
  return '{' + head.join(',') + (keys.length > 12 ? ',…' : '') + '}';
}

/* 把自己和最近几层祖先上挂着的框架对象都收出来（level 0 = 这个格子自己） */
function framedObjects(el) {
  const found = [];
  const nodes = [];
  let node = el;
  for (let i = 0; i < 5 && node && node.nodeType === 1; i++) {
    nodes.push(node);
    node = node.parentElement;
  }

  for (let lv = 0; lv < nodes.length; lv++) {
    const n = nodes[lv];
    let keys = [];
    try { keys = Object.keys(n); } catch (e) { keys = []; }

    for (const k of keys) {
      let v;
      try { v = n[k]; } catch (e) { continue; }
      if (!v || typeof v !== 'object') continue;

      if (k.indexOf('__reactProps$') === 0) {
        found.push({ src: 'react.props', obj: v, level: lv });
      } else if (k.indexOf('__reactFiber$') === 0) {
        if (v.memoizedProps) found.push({ src: 'react.fiber', obj: v.memoizedProps, level: lv, fiber: v });
        if (v.return && v.return.memoizedProps) found.push({ src: 'react.fiber.parent', obj: v.return.memoizedProps, level: lv, fiber: v.return });
        if (v.memoizedState && v.memoizedState.memoizedState) {
          found.push({ src: 'react.state', obj: v.memoizedState.memoizedState, level: lv });
        }
      } else if (k === '__vueParentComponent' || k === '__vue__') {
        if (v.props) found.push({ src: 'vue.props', obj: v.props, level: lv });
        if (v.ctx) found.push({ src: 'vue.ctx', obj: v.ctx, level: lv });
        if (v.$props) found.push({ src: 'vue2.props', obj: v.$props, level: lv });
        if (v._data) found.push({ src: 'vue2.data', obj: v._data, level: lv });
      } else if (k === '_vnode' || k === '__vnode') {
        if (v.props) found.push({ src: 'vue.vnode', obj: v.props, level: lv });
      }
    }
  }

  return found;
}

const ITEM_LEAF = /^(t|tid|ty|type|typeid|tiletype|item|itemid|itemtype|kindid|color|colorid|shape|shapeid|suit|icon|char|element|value|code)$/i;
const KIND_LEAF = /^(sp|special|specialtype|kind|power|powertype|effect|boost|bonustype|modifier|variant|elementtype|feature|ability)$/i;
const LOCK_LEAF = /^(locked|islocked|lock|lockcount|locks|blocked|frozen|pinned|immovable|fixed|stuck)$/i;
const FREE_LEAF = /^(canmove|movable|draggable|swappable|movableflag|canSwap)$/i;

/* 锁定字段可能是 true/false，也可能是 0/1 或 '1'，都当布尔看 */
function asBool(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return null;
}

/*
 * sp 字段的取值含义（用户口述的顺序）：
 *   1 = 消掉自己为中心的 3×3
 *   2 = 消掉同类
 *   3 = 消掉同行
 *   4 = 消掉同列
 *   5 = 锁定块
 * 这是推断出来的对应关系：真值只能靠"这一盘有特效时再取一次报告"确认。
 */
const KIND_BY_NUM = { 1: 'area3', 2: 'all', 3: 'row', 4: 'col', 5: 'lock' };

const KIND_SYNONYM = [
  [/lock|chain|bar|frozen|jail/i, 'lock'],
  [/3x3|3×3|area|bomb|blast|radius|explode/i, 'area3'],
  [/same|color|colour|all|type|kind/i, 'all'],
  [/row|line|hori/i, 'row'],
  [/col|column|vert/i, 'col']
];

/* 把 sp 的各种取值归一成内核认的几种用途 */
function normalizeKind(v) {
  if (v == null) return null;
  if (typeof v === 'number') return KIND_BY_NUM[v] || null;
  const s = String(v).trim();
  if (!s || s === '0' || s === 'null' || s === 'none' || s === 'false') return null;
  for (let i = 0; i < KIND_SYNONYM.length; i++) {
    if (KIND_SYNONYM[i][0].test(s)) return KIND_SYNONYM[i][1];
  }
  return null;
}

/* 用途字段可能是字符串、也可能是 {kind:'row'} 这种小对象 */
function asKind(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v.length && v.length <= 16 ? v : null;
  if (typeof v === 'number') return null;
  if (typeof v === 'object') {
    const f = flatOf(v, 2);
    for (const k in f) {
      const x = f[k];
      if (typeof x === 'string' && x.length && x.length <= 16) return x;
      if (typeof x === 'number' && x > 0 && x < 100) return 'kind' + x;
    }
  }
  return null;
}

function leafOf(path) {
  const i = path.lastIndexOf('.');
  return i >= 0 ? path.slice(i + 1) : path;
}

/* 从摊平的数据里猜出：这格是什么道具、什么用途、锁没锁 */
function deriveTile(flat) {
  const out = { item: null, itemKey: '', kind: null, kindKey: '', locked: null };

  for (const path in flat) {
    const leaf = leafOf(path);
    const v = flat[path];

    if (out.item == null && ITEM_LEAF.test(leaf)) {
      if (typeof v === 'number' && isFinite(v)) { out.item = v; out.itemKey = path; }
      else if (typeof v === 'string' && v.length <= 12 && v.length > 0) { out.item = v; out.itemKey = path; }
    }

    if (out.kind == null && KIND_LEAF.test(leaf)) {
      const k = normalizeKind(v) || asKind(v);
      if (k) { out.kind = k; out.kindKey = path; }
    }

    if (out.locked == null && (LOCK_LEAF.test(leaf) || FREE_LEAF.test(leaf))) {
      const b = asBool(v);
      if (b != null) out.locked = FREE_LEAF.test(leaf) ? !b : b;
    }
  }

  return out;
}

/* 单格：只认"挂在这个格子自己身上"的数据；祖先身上的只留作参考 */
let FRAME_CACHE = new WeakMap();

function readFramedState(el) {
  if (!el) return null;
  const hit = FRAME_CACHE.get(el);
  if (hit) return hit;

  const rec = { found: false, sources: [], flat: {}, ctx: {}, item: null, kind: null, locked: null };
  try {
    const objs = framedObjects(el);
    const own = objs.filter((o) => o.level === 0);
    const up = objs.filter((o) => o.level > 0);

    rec.sources = own.map((o) => o.src);
    rec.ctxSources = up.map((o) => o.src);

    for (const o of own) {
      const flat = flatOf(o.obj, 3);
      for (const k in flat) if (!(k in rec.flat)) rec.flat[k] = flat[k];
    }
    for (const o of up) {
      const flat = flatOf(o.obj, 2);
      for (const k in flat) if (!(k in rec.ctx)) rec.ctx[k] = flat[k];
    }

    if (own.length) {
      rec.found = true;
      const d = deriveTile(rec.flat);
      rec.item = d.item;
      rec.kind = d.kind;
      rec.locked = d.locked;
      rec.itemKey = d.itemKey;
      rec.kindKey = d.kindKey;
    }
  } catch (e) { /* 忽略 */ }

  FRAME_CACHE.set(el, rec);
  return rec;
}

/* 把状态里的"用途"字归一成内核认识的四种 */
function normalizeKind(kind) {
  if (!kind) return null;
  const s = String(kind).toLowerCase();
  if (/lock|chain|jail|frozen|prison/.test(s)) return 'lock';
  if (/^(row|line|horiz|h_line|heal|横)/.test(s) || /horizontal/.test(s)) return 'row';
  if (/^(col|colu|vert|v_line|竖)/.test(s) || /vertical/.test(s)) return 'col';
  if (/bomb|area|blast|explode|cross|3x3|square/.test(s)) return 'area3';
  if (/rainbow|all|whole|color_bomb|universal/.test(s)) return 'all';
  return null;
}

/* ---------- 棋盘组件那一层：hooks 里往往就是整盘数据 ---------- */

function fiberOf(el) {
  let node = el;
  for (let i = 0; i < 4 && node && node.nodeType === 1; i++) {
    let keys = [];
    try { keys = Object.keys(node); } catch (e) { keys = []; }
    for (const k of keys) {
      if (k.indexOf('__reactFiber$') === 0) {
        try { return node[k]; } catch (e) { return null; }
      }
    }
    node = node.parentElement;
  }
  return null;
}

function componentName(fiber) {
  try {
    const t = fiber && fiber.type;
    if (!t) return '?';
    return t.displayName || t.name || (typeof t === 'string' ? t : '?');
  } catch (e) { return '?'; }
}

/* 把组件里的 hooks 走一遍，挑出"长得像棋盘"的（数组、或有棋盘相关字段的对象） */
function hookDump(fiber, limit) {
  const out = [];
  let h = null;
  try { h = fiber && fiber.memoizedState; } catch (e) { h = null; }

  const seen = new Set();
  let i = 0;
  while (h && typeof h === 'object' && i < (limit || 40)) {
    if (seen.has(h)) break;
    seen.add(h);

    let v;
    try { v = h.memoizedState; } catch (e) { v = null; }
    if (v != null && typeof v === 'object') {
      const s = shapeOf(v, 0);
      const big = Array.isArray(v) && v.length >= 4;
      if (big || /board|grid|cell|tile|item|row|col|vault|lock|special/i.test(s)) {
        out.push({ i: i, shape: s, value: v });
      }
    }

    try { h = h.next; } catch (e) { h = null; }
    i++;
  }

  return out;
}

/* 在组件的 props / hooks 里找"长度正好等于 rows×cols 的数组"——那就是整盘 */
function findGridArray(g) {
  const want = g.rows * g.cols;
  const f = fiberOf(g.el);
  if (!f) return null;

  const cands = [];
  let engineObj = null;
  let engineWhere = '';

  const push = (where, arr) => {
    if (!arr || !Array.isArray(arr) || arr.length !== want) return;
    cands.push({ where: where, arr: arr });
  };

  /* props 里的数组 */
  for (let lv = 0, fib = f; fib && lv < 4; fib = fib.return, lv++) {
    const props = fib.memoizedProps;
    if (props && typeof props === 'object') {
      for (const k in props) {
        let v;
        try { v = props[k]; } catch (e) { continue; }
        if (k === 'engine' && v && typeof v === 'object') {
          engineObj = v;
          engineWhere = componentName(fib) + '.props.engine';
        }
        push(componentName(fib) + '.props.' + k, v);
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const k2 in v) {
            let v2;
            try { v2 = v[k2]; } catch (e) { continue; }
            push(componentName(fib) + '.props.' + k + '.' + k2, v2);
          }
        }
      }
    }
  }

  /* hooks 里的数组（可能嵌一层对象里） */
  const dumps = hookDump(f, 40);
  for (const d of dumps) {
    push(componentName(f) + '.hook[' + d.i + ']', d.value);
    if (d.value && !Array.isArray(d.value)) {
      for (const k in d.value) {
        let v;
        try { v = d.value[k]; } catch (e) { continue; }
        push(componentName(f) + '.hook[' + d.i + '].' + k, v);
      }
    }
  }

  /* 优先选"每项都是对象"的那个 */
  cands.sort((a, b) => scoreArr(b.arr) - scoreArr(a.arr));
  if (!cands.length) return null;

  const best = cands[0];
  best.engine = engineObj;
  best.engineWhere = engineWhere;
  return best;
}

/* 棋盘真实尺寸（引擎自报），给几何识别当锚点用 */
var STATE_DIMS = null;
/* 最近一次读状态是否真的读到了（>=60% 格子有数据） */
var STATE_OK = false;

/*
 * 引擎对象：真实站点把棋盘数据挂在 props.engine 上
 *   { nid, score, moves[], w, h, n, cfg, cells[], rng }
 * score 就是游戏自己的真实得分 —— 采样它才能反解计分公式。
 */
var STATE_ENGINE = null;

/*
 * 关卡目标和限时到底存在哪，我还没见过。这里每关自动 dump 一次 cfg，
 * 顺手把界面上带"目标/剩余/房间"字样的文字抓下来——不用用户点任何按钮，
 * 进关那一刻就写进日志，打完把日志发来就能定。
 */
function dumpCfg(engine) {
  const src = engine && engine.raw ? engine.raw : engine;
  if (!src) return '引擎 cfg：（没有引擎对象）';
  let cfg = null;
  try { cfg = src.cfg || src.config || null; } catch (e) { cfg = null; }
  if (cfg === null) return '引擎 cfg：（没有 cfg 字段）';
  let txt;
  try { txt = JSON.stringify(cfg); } catch (e) { txt = String(cfg); }
  if (!txt || txt === '{}') return '引擎 cfg：（空）';
  if (txt.length > 400) txt = txt.slice(0, 400) + '…';
  return '引擎 cfg：' + txt;
}

function hudTexts() {
  const hits = [];
  try {
    const all = document.querySelectorAll('div,span,b,strong,em,time,p,label');
    for (let i = 0; i < all.length && hits.length < 8; i++) {
      const el = all[i];
      if (el.children && el.children.length > 2) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 40) continue;
      if (/(目标|剩余|倒计时|房间|关卡|level|score|goal|time)/i.test(t)) {
        const k = (el.className ? String(el.className).slice(0, 24) + ' :: ' : '') + t;
        if (hits.indexOf(k) < 0) hits.push(k);
      }
    }
  } catch (e) { /* 抓不到就算了 */ }
  return hits.length ? '界面文字：' + hits.join(' | ') : '界面文字：（没抓到目标/倒计时）';
}

function pickEngine(objs) {
  for (const o of objs) {
    const p = o && o.obj;
    if (!p || typeof p !== 'object') continue;

    const e = p.engine || p.game || p.gameState || p.vaultEngine;
    if (e && typeof e === 'object') {
      if (Array.isArray(e.cells) || typeof e.score === 'number') {
        return {
          score: numOf(e.score),
          moves: Array.isArray(e.moves) ? e.moves.length : numOf(e.moves),
          nid: numOf(e.nid),
          w: numOf(e.w || e.cols || e.width),
          h: numOf(e.h || e.rows || e.height),
          raw: e
        };
      }
    }

    /* 有的实现直接把引擎的键摊在 props 上 */
    if (Array.isArray(p.cells) && typeof p.score === 'number') {
      return {
        score: numOf(p.score),
        moves: Array.isArray(p.moves) ? p.moves.length : numOf(p.moves),
        nid: numOf(p.nid),
        w: numOf(p.w || p.cols || p.width),
        h: numOf(p.h || p.rows || p.height),
        raw: p
      };
    }
  }
  return null;
}

/* 可能挂着引擎对象的宿主元素：先看这次识别到的容器，再看页面上所有棋盘类容器 */
function engineHosts(g) {
  const out = [];
  const push = (el) => { if (el && el.nodeType === 1 && out.indexOf(el) < 0) out.push(el); };
  push(g && g.el);
  try {
    const list = document.querySelectorAll('[class*="vault-op-board"]');
    for (let i = 0; i < list.length && i < 6; i++) push(list[i]);
  } catch (e) { /* 忽略 */ }
  return out;
}

function readEngine(g) {
  if (!g) return null;
  const hosts = engineHosts(g);
  for (const host of hosts) {
    let objs = [];
    try { objs = framedObjects(host); } catch (e) { objs = []; }
    const eng = pickEngine(objs);
    if (eng) return eng;
  }
  return null;
}

/* 引擎报的宽高（w=列、h=行）与格子数 */
function engineWH() {
  const eng = STATE_ENGINE;
  if (!eng) return null;
  const w = numOf(eng.w != null ? eng.w : (eng.cols != null ? eng.cols : eng.width));
  const h = numOf(eng.h != null ? eng.h : (eng.rows != null ? eng.rows : eng.height));
  if (!(w > 0) || !(h > 0)) return null;
  const n = numOf(eng.n != null ? eng.n : eng.cells && eng.cells.length);
  return { w: w, h: h, n: n };
}

/*
 * 引擎的方向和画面对不对得上。
 * 竖屏手机上游戏会把棋盘转 90° 画（画面 12 行 × 8 列，引擎仍是 w=12 h=8），
 * 这时引擎的 cells 顺序和我们画面的行列是转置关系，直接按行优先取值会整盘错位 ——
 * 所以只承认"方向一致"，转置的情况一律不用引擎盘面。
 */
function engineOrientation(g) {
  const wh = engineWH();
  if (!wh || !g || !(g.rows > 0) || !(g.cols > 0)) return null;
  if (wh.n > 0 && wh.n !== g.rows * g.cols) return null;
  if (wh.w === g.cols && wh.h === g.rows) return 'same';
  if (wh.w === g.rows && wh.h === g.cols) return 'transposed';
  return null;
}

/* 整数或数字字符串都接受 */
function numOf(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function scoreArr(arr) {
  let n = 0;
  for (let i = 0; i < Math.min(arr.length, 12); i++) {
    if (arr[i] && typeof arr[i] === 'object') n++;
  }
  return n;
}

/* 整盘：先看格子自己身上的数据，再看棋盘组件里的数组 */
function tryStateBoard(g) {
  if (!g || !g.cells) return null;

  FRAME_CACHE = new WeakMap();

  const rows = g.rows;
  const cols = g.cols;
  const kinds = [];
  const locked = [];
  let hit = 0;
  let lockHits = 0;
  let kindHits = 0;
  const sources = new Set();

  for (let r = 0; r < rows; r++) {
    kinds.push([]);
    locked.push([]);
    for (let c = 0; c < cols; c++) {
      const el = g.cells[r] && g.cells[r][c];
      const st = el ? readFramedState(el) : null;

      kinds[r].push(st && st.kind ? normalizeKind(st.kind) : null);
      locked[r].push(!!(st && st.locked));

      if (st && st.found) { hit++; sources.add(st.sources[0] || '?'); }
      if (st && st.locked) lockHits++;
      if (st && st.kind) kindHits++;
    }
  }

  const total = rows * cols || 1;
  let fromArray = null;

  /* 格子自己身上没有数据 → 试着从棋盘组件的数组里取 */
  if (hit / total < 0.6) {
    const found = findGridArray(g);
    if (found) {
      /* 引擎自报的行列数如果和面板识别出来的不一致，宁可不采用，免得整盘错位 */
      let mismatch = false;
      const eng = found.engine || {};
      const ec = numOf(eng.w || eng.cols || eng.width);
      const er = numOf(eng.h || eng.rows || eng.height);
      const engOk = ec > 0 && er > 0 && ec * er === total;
      if ((ec > 0 && ec !== cols) || (er > 0 && er !== rows)) {
        mismatch = true;
        sources.add('尺寸不一致(引擎' + (er || '?') + '×' + (ec || '?') + ')');
      }

      /* 引擎自报的尺寸和格子总数对得上，就当成几何识别的锚点（防 8×14 抖动） */
      if (engOk && (ec !== cols || er !== rows)) STATE_DIMS = { rows: er, cols: ec };
      else if (engOk) STATE_DIMS = null;

      const arr = found.arr;
      let hits = 0;
      const k2 = [];
      const l2 = [];
      let kh = 0;
      let lh = 0;

      for (let i = 0; i < total; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        if (!k2[r]) { k2[r] = []; l2[r] = []; }

        const cell = arr[i];
        let d = { item: null, kind: null, locked: null };
        if (cell != null && typeof cell === 'object') d = deriveTile(flatOf(cell, 2));
        else if (typeof cell === 'number' || (typeof cell === 'string' && cell.length <= 12)) {
          d = { item: cell, kind: null, locked: null };
        }

        if (d.item != null) hits++;
        if (d.kind) kh++;
        if (d.locked) lh++;
        k2[r][c] = d.kind ? normalizeKind(d.kind) : null;
        l2[r][c] = !!d.locked;
      }

      if (hits / total >= 0.6 && !mismatch) {
        hit = hits;
        kindHits = kh;
        lockHits = lh;
        fromArray = found.where;
        sources.add(found.where);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            kinds[r][c] = (k2[r] && k2[r][c]) || null;
            locked[r][c] = !!(l2[r] && l2[r][c]);
          }
        }
      }
    }
  }

  /* 顺手把引擎对象（含真实得分）读出来，给得分采样用 */
  STATE_ENGINE = readEngine(g);

  /*
   * 引擎自己的 t 网格。
   * 采样靠它判断"这一帧棋盘到底动没动"——比拿 DOM 比可靠得多：
   * DOM 有下落动画、有缓存，引擎的 cells 是每一帧的确定值。
   * 之前漏了这个字段，导致 sampleFrame 永远提前 return（0 次消除事件）。
   */
  let board = null;
  const orient = engineOrientation(g);
  const engRaw = STATE_ENGINE && STATE_ENGINE.raw;
  const ecells = engRaw && Array.isArray(engRaw.cells) ? engRaw.cells : null;
  if (ecells && ecells.length === total && orient === 'same') {
    board = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const cell = ecells[r * cols + c] || {};
        row.push(cell.t != null ? cell.t : -1);
      }
      board.push(row);
    }
  }

  if (orient === 'transposed') sources.add('方向是竖版(引擎' + g.rows + '×' + g.cols + ' 转置)');

  return {
    coverage: hit / total,
    sources: Array.from(sources),
    kinds: kinds,
    locked: locked,
    lockHits: lockHits,
    kindHits: kindHits,
    fromArray: fromArray,
    engine: STATE_ENGINE,
    orient: orient,
    board: board
  };
}

/* 给界面用：最近一次读盘结果是否够可靠 */
function stateUsable() {
  return STATE_OK;
}

/*
 * 引擎自己报的行列数（w=列、h=行），只在"格子数刚好对上"时才给，
 * 免得把 96 个格子的盘错套到别的尺寸上。几何识别拿它当锚点，
 * 这样即使上一帧把 12 列切成了 13 列，也能立刻纠回来。
 */
function engineDims(tileCount) {
  const eng = STATE_ENGINE;
  if (!eng) return null;
  const cols = numOf(eng.w != null ? eng.w : (eng.cols != null ? eng.cols : eng.width));
  const rows = numOf(eng.h != null ? eng.h : (eng.rows != null ? eng.rows : eng.height));
  if (!(cols > 0) || !(rows > 0)) return null;
  const n = numOf(eng.n != null ? eng.n : eng.cells && eng.cells.length);
  if (n > 0 && n !== rows * cols) return null;
  if (tileCount > 0 && rows * cols !== tileCount) return null;
  return { rows: rows, cols: cols };
}

/*
 * 把状态推导出来的东西变成内核能吃的形状：
 *   - locked 网格直接并进锁定判断
 *   - 每种"用途"给一个 decor 编号，靠 specials 告诉内核它是行/列/炸弹
 */
function stateSolveInput(g) {
  const st = g && g.stateBoard;
  if (!st || st.coverage < 0.6) return null;

  const codes = new Map();
  const specials = {};
  let anyKind = false;
  let anyLock = false;

  const decor = g.board.map((row, r) => row.map((t, c) => {
    const k = st.kinds[r] && st.kinds[r][c];
    if (!k || k === 'lock') return 0;
    anyKind = true;
    if (!codes.has(k)) {
      const code = 1001 + codes.size;
      codes.set(k, code);
      specials[code] = k;
    }
    return codes.get(k);
  }));

  /* sp=5（锁定）本身也是"不能换"，一并算进锁定层 */
  const locked = st.locked.map((row, r) => row.map((v, c) => {
    if (v) return true;
    const k = st.kinds[r] && st.kinds[r][c];
    return k === 'lock';
  }));
  for (const row of locked) for (const v of row) if (v) anyLock = true;

  return {
    decor: anyKind ? decor : null,
    specials: specials,
    locked: anyLock ? locked : null
  };
}

/* ---------------- 特效生成采样：自己数，不靠猜 ---------------- */

/*
 * 思路：引擎每帧都给出 cells（t=道具、sp=用途），所以"哪个消除出了特效"
 * 可以自己统计：
 *   上一帧还有可消组 → 下一帧 sp 变多 → 这次消除生成了特效。
 * 按"上一帧最长那组的形状"归因（4 连 / 5 连 / L-T 形 / 三连），
 * 累计出各形状的出特效概率，再拿去替换内核里 0.5 的默认估值。
 * 全程只读 cells，不派发任何输入，所以不影响游戏操作与得分。
 */
const SPAWN = {
  on: true,
  prev: null,
  events: 0,
  byShape: {},        /* shape -> { total, spawn, kinds:{row:n,...} } */
  lastAt: 0
};

const SPAWN_LABEL = { three: '三连', four: '4 连', five: '5 连', cross: 'L/T 形', unknown: '没抓到消除帧' };

function sameCells(a, b) {
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let r = 0; r < a.length; r++) {
    const ra = a[r], rb = b[r];
    if (!ra || !rb || ra.length !== rb.length) return false;
    for (let c = 0; c < ra.length; c++) if (ra[c] !== rb[c]) return false;
  }
  return true;
}

function kindHist(kinds) {
  const h = {};
  if (!kinds) return h;
  for (const row of kinds) {
    for (const k of row) {
      if (!k) continue;
      h[k] = (h[k] || 0) + 1;
    }
  }
  return h;
}

function kindTotal(kinds) {
  const h = kindHist(kinds);
  let n = 0;
  for (const k in h) n += h[k];
  return n;
}

/* 上一帧的消除组属于哪种形状（按最强的那一组归因） */
function shapeOfGroups(groups) {
  let best = 'three';
  for (const g of groups) if (g.len >= 5) return 'five';
  for (const g of groups) if (g.len === 4) best = 'four';
  if (best === 'four') return best;

  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const A = groups[i], B = groups[j];
      if (A.type !== B.type || A.dir === B.dir) continue;
      for (const ca of A.cells) {
        for (const cb of B.cells) {
          if (ca[0] === cb[0] && ca[1] === cb[1]) return 'cross';
        }
      }
    }
  }
  return best;
}

function spawnRec(shape) {
  if (!SPAWN.byShape[shape]) SPAWN.byShape[shape] = { total: 0, spawn: 0, kinds: {} };
  return SPAWN.byShape[shape];
}

/* 每读一次盘面调一次：自己数"哪种消除出了特效" */
function sampleFrame(g) {
  if (!SPAWN.on) return null;
  const st = g && g.stateBoard;
  if (!st || st.coverage < 0.6 || !st.board) return null;

  const now = Date.now();
  const cur = { board: st.board, kinds: st.kinds, n: kindTotal(st.kinds), at: now };
  const prev = SPAWN.prev;

  if (!prev) { SPAWN.prev = cur; return null; }
  /* 同一帧重复调用、或棋盘还在动，都跳过，免得把动画中间态当成一次消除 */
  if (now - prev.at < 120) return null;
  if (sameCells(prev.board, cur.board)) { SPAWN.prev = cur; return null; }

  /*
   * 轮询在 200ms 这一档，几乎看不到"还没消完"的那一帧：真机上 findMatches(prev.board)
   * 基本都是空，所以不能拿"抓到了消除帧"当记账门槛，否则永远 0 次事件（实测就是这样）。
   * 改成：棋盘一变就算一手，形状抓到才算归因，抓不到进 unknown 桶。
   */
  const groups = Match3.findMatches(prev.board);
  const shape = groups.length ? shapeOfGroups(groups) : 'unknown';
  const rec = spawnRec(shape);
  rec.total++;
  SPAWN.events++;

  /* 帧间新增的特效：种类直方图差值最大的那个就是这次生出来的 */
  const hp = kindHist(prev.kinds);
  const hc = kindHist(cur.kinds);
  let gained = null, best = 0;
  for (const k in hc) {
    const d = hc[k] - (hp[k] || 0);
    if (d > best) { best = d; gained = k; }
  }
  if (gained) {
    rec.spawn++;
    rec.kinds[gained] = (rec.kinds[gained] || 0) + 1;
  }

  SPAWN.prev = cur;
  return null;
}

/* 采到的概率（样本够了才认） */
/* 轮询永远看不到"正在三消"的那一帧：看到的总是消完、补完的盘面。
 * 所以形状归因基本采不到（日志里 long 期是 0 次消除事件），真正可测的是"每手有没有生出特效"。
 * 用得分采样里的 spNet 统计这个总生成率，形状仍按规则给先验。 */
function spawnRate() {
  const rows = SCORE_SAMPLE.rows;
  let hands = 0, made = 0;
  for (const ev of rows) { hands++; if (ev.spNet > 0) made++; }
  return { hands: hands, made: made, rate: hands ? made / hands : 0 };
}

function spawnChanceTable(minSamples) {
  const need = minSamples || 15;
  const out = {};
  let any = false;
  for (const shape of ['four', 'five', 'cross']) {
    const r = SPAWN.byShape[shape];
    if (!r || r.total < need) continue;
    out[shape] = r.spawn / r.total;
    any = true;
  }
  if (!any) {
    const rt = spawnRate();
    if (rt.hands >= 10) {
      for (const shape of ['four', 'five', 'cross']) out[shape] = rt.rate;
      any = true;
    }
  }
  return any ? out : null;
}

function spawnReport() {
  const lines = [];
  lines.push('特效生成采样（自动统计，不影响操作）：共 ' + SPAWN.events + ' 次消除事件');
  if (SPAWN.diag) {
    lines.push('  状态覆盖 ' + SPAWN.diag.cov + '%，棋盘 ' + SPAWN.diag.rows + 'x' + SPAWN.diag.cols +
      (SPAWN.diag.cov < 60 ? '（覆盖不到 60%，采样不会启动：多半是行列切错了）' : ''));
  }
  for (const shape of ['three', 'four', 'five', 'cross', 'unknown']) {
    const r = SPAWN.byShape[shape];
    const label = SPAWN_LABEL[shape];
    if (!r) { lines.push('  ' + label + '：还没样本'); continue; }
    const pct = r.total ? Math.round((r.spawn / r.total) * 100) : 0;
    const kinds = Object.keys(r.kinds).map((k) => k + '×' + r.kinds[k]).join(' ') || '—';
    lines.push('  ' + label + '：出特效 ' + r.spawn + '/' + r.total + ' = ' + pct + '%　种类：' + kinds);
  }
  const rt = spawnRate();
  if (rt.hands) {
    lines.push('  实测生成率：' + Math.round(rt.rate * 100) + '%（' + rt.hands + ' 手里 ' + rt.made + ' 手出了特效）');
  }
  const tbl = spawnChanceTable();
  if (tbl) {
    const txt = Object.keys(tbl).map((k) => SPAWN_LABEL[k] + ' ' + Math.round(tbl[k] * 100) + '%').join('，');
    lines.push('  已采用实测概率：' + txt);
  } else {
    lines.push('  样本还不够，暂用默认 50% 估');
  }
  if (!SPAWN.events || (SPAWN.byShape.unknown && SPAWN.byShape.unknown.total)) {
    lines.push('  说明：轮询看到的是消完、补完的盘面，抓不到"正在三消"那一帧，所以形状归因要靠生成率兜底（"没抓到消除帧"那一行就是抓不到的次数）。');
  }
  return lines.join('\n');
}

function resetSpawn() {
  SPAWN.prev = null;
  SPAWN.events = 0;
  SPAWN.byShape = {};
  return true;
}

/* ================= 真实得分采样：反解游戏自己的计分公式 ================= */

/*
 * 引擎对象里有 score（真实得分）和 moves（走了几步）。
 * 每帧对一次：分数涨了，就把"这一波涨了多少分"和"盘面变了多少格、
 * 新生成几个特效、解锁几格"记成一条样本。
 * 攒够几十条，就能反推出 每格几分 / 特效值几分 / 连锁怎么乘。
 */
var SCORE_SAMPLE = { on: true, prev: null, events: 0, rows: [], levels: [], lastAt: 0 };
/* 上一关的收尾数据，换关时补进 LEVELS 用 */
var LEVEL_PENDING = null;

function changedCount(a, b) {
  if (!a || !b) return 0;
  let n = 0;
  for (let r = 0; r < a.length; r++) {
    const ra = a[r] || [];
    const rb = b[r] || [];
    for (let c = 0; c < ra.length; c++) if (ra[c] !== rb[c]) n++;
  }
  return n;
}

function specialCount(kinds) {
  let n = 0;
  if (!kinds) return 0;
  for (let r = 0; r < kinds.length; r++) {
    const row = kinds[r] || [];
    for (let c = 0; c < row.length; c++) if (row[c]) n++;
  }
  return n;
}

function lockedCount(grid) {
  let n = 0;
  if (!grid) return 0;
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) if (row[c]) n++;
  }
  return n;
}

/*
 * 每帧调一次。分母不再用"变了几格"——那里面混着下落动画，没法和得分对上。
 * 真正可靠的步进量是引擎的 moves（走了几步），所以：
 *   - 分数涨了就记一条，带上当时的 moves 值
 *   - 换关（分数回落 / nid 变了）就把这一关的 总分、总步数、每手平均 记进 LEVELS
 */
function sampleScore(g) {
  if (SCORE_SAMPLE.on === false) return null;
  const eng = STATE_ENGINE;
  if (!eng || !isFinite(eng.score)) return null;

  const board = g && g.board;
  if (!board) return null;

  const st = g.stateBoard || null;
  /*
   * "变了几格"要用引擎的 t 网格算，不能用 DOM 的 board：
   * DOM 有图标缓存和下落动画，刚消完那几帧读到的还是旧图，差值会被抹平（实测日志里出现过 +300分/变0格）。
   * 引擎 cells 是这一帧的真值，且必须存副本，否则下一帧被就地重写也会算成 0。
   */
  const truth = (st && st.board && st.board.length) ? st.board : board;
  const snap = truth.map(function (row) { return row.slice(); });
  const rec = {
    board: snap,
    sp: specialCount(st && st.kinds),
    lk: lockedCount(st && st.locked),
    score: eng.score,
    moves: eng.moves || 0,
    nid: eng.nid || 0,
    /* 这一帧之前画在屏幕上的那手建议：用来对照"预期分 vs 实际得分" */
    sg: (g && g.suggestPrev) ? g.suggestPrev : null,
    /* 这一帧的盘面尺寸：以后判"首消比盘面还大"必须用它，不能拿事后的读数 */
    dims: { rows: snap.length, cols: snap[0] ? snap[0].length : 0 },
    at: Date.now()
  };

  const prev = SCORE_SAMPLE.prev;
  if (!prev) { SCORE_SAMPLE.prev = rec; return null; }

  /* 换关 / 重开：先把上一关的账结掉，再换基线 */
  if (rec.score < prev.score) {
    closeLevel(prev);
    SCORE_SAMPLE.prev = rec;
    return null;
  }

  /* 还没加分：不动基线，等这一波连锁结束再一起算 */
  if (rec.score === prev.score) { prev.at = rec.at; return null; }

  if (rec.at - prev.at < 150) return null;

  const ev = {
    // 预期清几格：模型自己给的平均清格数，量级和真实得分才对得上
    cells: (prev.sg && isFinite(prev.sg.cells)) ? prev.sg.cells : null,
    dScore: rec.score - prev.score,
    changed: changedCount(prev.board, truth),
    spNet: rec.sp - prev.sp,
    lockNet: prev.lk - rec.lk,
    fromMoves: prev.moves,
    toMoves: rec.moves,
    /* 建议手对照：模型当时说这手值多少分、落在哪两个格子 */
    model: (prev.sg && isFinite(prev.sg.expected)) ? Math.round(prev.sg.expected) : null,
    mv: (prev.sg && prev.sg.label) ? prev.sg.label : '',
    /* 盘面尺寸：area = 这一帧的格数；sgArea = 模型算这手时的格数（两者不等就说明切分抖过） */
    rows: prev.dims ? prev.dims.rows : null,
    cols: prev.dims ? prev.dims.cols : null,
    area: prev.dims ? prev.dims.rows * prev.dims.cols : null,
    sgArea: (prev.sg && isFinite(prev.sg.area)) ? prev.sg.area : null,
    at: rec.at
  };

  SCORE_SAMPLE.events++;
  SCORE_SAMPLE.rows.push(ev);
  if (SCORE_SAMPLE.rows.length > 400) SCORE_SAMPLE.rows.shift();
  SCORE_SAMPLE.lastAt = ev.at;
  SCORE_SAMPLE.prev = rec;
  saveScoreSamples();
  return ev;
}

/* 一关结束：记下这一关的总分与总步数（这两个数才是真材实料） */
function closeLevel(rec) {
  if (!rec || !isFinite(rec.score)) return;
  const last = SCORE_SAMPLE.levels[SCORE_SAMPLE.levels.length - 1];
  if (last && last.nid === rec.nid && last.score === rec.score) return;
  if (!rec.score && !rec.moves) return;
  SCORE_SAMPLE.levels.push({
    nid: rec.nid || 0,
    score: rec.score,
    moves: rec.moves || 0,
    at: Date.now()
  });
  if (SCORE_SAMPLE.levels.length > 40) SCORE_SAMPLE.levels.shift();
  LEVEL_PENDING = rec;
  saveScoreSamples();
}

/* 报告：给日志用，直接回答"每手多少分、带特效值多少" */
/*
 * 建议手对照：模型说这手值 114 分，实际得了 640 分 —— 这类样本能检验排序本身。
 * 做法是按"模型预期"把样本劈成高低两半，比较两半的真实得分：
 * 高的一半真实得分明显更高 → 排序可信；反过来 → 估值模型有系统性偏差。
 */
function modelCorr() {
  const rows = SCORE_SAMPLE.rows.filter(function (ev) {
    return ev && isFinite(ev.model);
  });
  const out = { n: rows.length, avgModel: 0, hiN: 0, hiScore: 0, hiModel: 0, loN: 0, loScore: 0, loModel: 0, ratio: 0, k: 0 };
  if (rows.length < 4) return out;

  /*
   * 模型倍率 k = Σ实测 / Σ预期：和排序里用来校正期望分的系数同一口径，
   * 也是"模型到底虚高几倍"唯一不靠猜的数。太小的预期没有区分度，剔掉。
   */
  let sumA = 0, sumM = 0, nn = 0;
  for (const ev of rows) {
    if (!isFinite(ev.model) || ev.model < 40) continue;
    sumA += Math.max(0, ev.dScore);
    sumM += ev.model;
    nn++;
  }
  out.k = (nn >= 4 && sumM > 0) ? +(sumA / sumM).toFixed(3) : 0;

  const sorted = rows.slice().sort(function (a, b) { return a.model - b.model; });
  const half = Math.floor(sorted.length / 2);
  const lo = sorted.slice(0, half);
  const hi = sorted.slice(sorted.length - half);

  out.avgModel = Math.round(sorted.reduce(function (s, ev) { return s + ev.model; }, 0) / sorted.length);
  out.loN = lo.length;
  out.hiN = hi.length;
  out.loModel = Math.round(lo.reduce(function (s, ev) { return s + ev.model; }, 0) / lo.length);
  out.hiModel = Math.round(hi.reduce(function (s, ev) { return s + ev.model; }, 0) / hi.length);
  out.loScore = Math.round(lo.reduce(function (s, ev) { return s + ev.dScore; }, 0) / lo.length);
  out.hiScore = Math.round(hi.reduce(function (s, ev) { return s + ev.dScore; }, 0) / hi.length);
  out.ratio = out.loScore ? +(out.hiScore / out.loScore).toFixed(2) : 0;
  return out;
}

function scoreReport() {
  const rows = SCORE_SAMPLE.rows;
  const eng = STATE_ENGINE;

  if (!rows.length) {
    if (eng && isFinite(eng.score)) {
      return '真实得分采样：已读到引擎分数 ' + eng.score + '（第 ' + (eng.moves || 0) + ' 步），走一步就出样本。';
    }
    return '真实得分采样：没读到引擎分数（找不到 engine.score），这条先记下。';
  }

  let dTotal = 0;
  let chTotal = 0;
  let spHands = 0;
  let spScore = 0;
  let plainHands = 0;
  let plainScore = 0;
  let lockHands = 0;
  let lockScore = 0;

  for (const ev of rows) {
    dTotal += ev.dScore;
    chTotal += ev.changed || 0;
    if (ev.spNet > 0) { spHands++; spScore += ev.dScore; }
    else { plainHands++; plainScore += ev.dScore; }
    if (ev.lockNet > 0) { lockHands++; lockScore += ev.dScore; }
  }

  const lines = [];
  lines.push('真实得分采样：' + rows.length + ' 条加分事件，累计 +' + Math.round(dTotal) + ' 分');

  /* 每关一行：总分 ÷ 步数 = 每手平均，这是最能横向比较的数 */
  const lv = SCORE_SAMPLE.levels;
  if (lv.length) {
    lines.push('  每关合计：');
    const tailLv = lv.slice(-4);
    let ln = lv.length - tailLv.length;
    for (const L of tailLv) {
      ln += 1;
      const per = L.moves ? Math.round(L.score / L.moves) : 0;
      lines.push('    第 ' + ln + ' 次结算：' + L.score + ' 分 / ' + L.moves + ' 步 = 每手 ' + per + ' 分');
    }
  }

  if (spHands) lines.push('  带新特效的一手：' + spHands + ' 条，平均 ' + Math.round(spScore / spHands) + ' 分');
  if (plainHands) lines.push('  没新特效的一手：' + plainHands + ' 条，平均 ' + Math.round(plainScore / plainHands) + ' 分');
  if (lockHands) lines.push('  解锁的一手：' + lockHands + ' 条，平均 ' + Math.round(lockScore / lockHands) + ' 分');

  /* 粗估：每变一格值多少分（含下落与补牌，所以是上限口径，但足够做量级比较） */
  if (chTotal) lines.push('  每格粗估：' + (dTotal / chTotal).toFixed(1) + ' 分/格（累计变了 ' + chTotal + ' 格）');
  if (spHands && plainHands && plainScore > 0) {
    const a = spScore / spHands;
    const b = plainScore / plainHands;
    lines.push('  特效溢价：造特效的一手 ' + Math.round(a) + ' 分 vs 不造的 ' + Math.round(b)
      + ' 分 = ' + (a / b).toFixed(2) + ' 倍（样本 ' + rows.length + ' 条）');
  }

  /* 建议手对照：这是唯一能检验"排序准不准"的量，攒到 4 条以上才说话 */
  const co = modelCorr();
  if (co.n >= 4) {
    lines.push('  建议手对照：' + co.n + ' 条（模型预期均值 ' + co.avgModel + ' 分）');
    lines.push('    预期高的那批：平均 ' + co.hiScore + ' 分（' + co.hiN + ' 条，预期均值 ' + co.hiModel + '）');
    lines.push('    预期低的那批：平均 ' + co.loScore + ' 分（' + co.loN + ' 条，预期均值 ' + co.loModel + '）');
    lines.push('    相关性：' + (co.hiScore >= co.loScore ? '正（排序可信）' : '反（排序有问题）')
      + '，比值 ' + co.ratio + ' 倍');
    lines.push('  模型倍率：实测 / 预期 = ' + (co.k || '?') + '（已用来校正期望分，越接近 1 越准）');
  }

  /* 盘面读数：判"首消比盘面还大"（列数读少的信号）只能靠这一行，必须写进日志 */
  const lastEv = rows[rows.length - 1];
  if (lastEv && lastEv.area) {
    lines.push('  盘面读数：' + lastEv.rows + '×' + lastEv.cols + ' = ' + lastEv.area + ' 格'
      + (lastEv.sgArea && lastEv.sgArea !== lastEv.area
        ? '（这一手当初按 ' + lastEv.sgArea + ' 格算的，尺寸中途变过）' : ''));
  }
  const over = rows.filter(function (ev) {
    return ev && isFinite(ev.cells) && isFinite(ev.area) && ev.cells > ev.area;
  });
  if (over.length) {
    const shown = over[over.length - 1];
    lines.push('  首消超过现在盘面的手：' + over.length + ' 条（最后一手首消 ' + shown.cells
      + ' 格，当时按 ' + (shown.sgArea || '?') + ' 格算，现在是 ' + shown.area
      + ' = ' + shown.rows + '×' + shown.cols + '）——尺寸变了，多半列数读错过');
  }

  /* 原始样本：CSV 形态，方便我离线拟合（步数,加分,变格,首消格,预期→实际） */
  const tail = rows.slice(-6).map((ev) =>
    ev.toMoves + ':' + Math.round(ev.dScore) + '+' + ev.changed + 'g' + (ev.spNet ? '/' + (ev.spNet > 0 ? 'sp+' : 'sp') + ev.spNet : '') + (ev.lockNet > 0 ? '/lock' + ev.lockNet : '')
      + (isFinite(ev.cells) ? '/首消' + ev.cells + '格(面积' + (ev.sgArea || ev.area || '?') + ')/预' + Math.round(ev.model || 0) + '分→实' + Math.round(ev.dScore) + '分'
        : (isFinite(ev.model) ? '/预' + Math.round(ev.model) + '分→实' + Math.round(ev.dScore) + '分' : ''))
  );
  lines.push('  最近样本(步:分+变格)：' + tail.join('；'));
  return lines.join('\n');
}

function resetScore() {
  SCORE_SAMPLE.prev = null;
  SCORE_SAMPLE.events = 0;
  SCORE_SAMPLE.rows = [];
  SCORE_SAMPLE.levels = [];
  LEVEL_PENDING = null;
  try { window.localStorage.removeItem('vault.scoreSamples'); } catch (e) {}
  return true;
}

/* 样本要跨刷新留着：一关一关攒，关掉页面也不丢，攒够了我才能拟合真实计分 */
function saveScoreSamples() {
  try {
    window.localStorage.setItem('vault.scoreSamples', JSON.stringify({
      rows: SCORE_SAMPLE.rows.slice(-200),
      levels: SCORE_SAMPLE.levels.slice(-20)
    }));
  } catch (e) {}
}

function loadScoreSamples() {
  try {
    const raw = window.localStorage.getItem('vault.scoreSamples');
    if (!raw) return false;
    const o = JSON.parse(raw);
    if (o && Array.isArray(o.rows)) SCORE_SAMPLE.rows = o.rows.slice(-400);
    if (o && Array.isArray(o.levels)) SCORE_SAMPLE.levels = o.levels.slice(-40);
    return true;
  } catch (e) { return false; }
}

/* 给面板/控制台用的体检报告 */
function stateReport() {
  const g = S.lastGrid || readBoard();
  if (!g || !g.ok) return '未识别到棋盘：' + ((g && g.reason) || '未知原因');

  const rows = [];
  const st = tryStateBoard(g);
  const total = g.rows * g.cols;
  const pct = Math.round(st.coverage * 100);

  rows.push('格子自身数据覆盖：' + pct + '%（来源：' + (st.sources.join(',') || '无') + '）');

  /* ① 格子自己身上有数据的样子 */
  let probe = null;
  for (let r = 0; r < g.rows && !probe; r++) {
    for (let c = 0; c < g.cols && !probe; c++) {
      const el = g.cells[r] && g.cells[r][c];
      const s = el ? readFramedState(el) : null;
      if (s && s.found) probe = { r: r, c: c, st: s };
    }
  }

  if (probe) {
    rows.push('样本格 (' + (probe.r + 1) + ',' + (probe.c + 1) + ') 来源 ' + probe.st.sources.join('+'));
    const keys = Object.keys(probe.st.flat).slice(0, 16);
    for (const k of keys) {
      const v = probe.st.flat[k];
      rows.push('  ' + k + ' = ' + (typeof v === 'string' ? v : String(v)));
    }
    rows.push('推测：道具=' + (probe.st.item == null ? '?' : probe.st.item) +
      ' 用途=' + (probe.st.kind || '?') + ' 锁定=' + (probe.st.locked == null ? '?' : probe.st.locked));
  } else {
    rows.push('格子自己身上没有数据（上一版的 100% 是把祖先容器的数据算进去了，那是假的）');
  }

  /* ② 棋盘组件那一层 */
  const f = fiberOf(g.el);
  if (!f) {
    rows.push('棋盘容器上也没找到 React/Vue 的挂载点');
    return rows.join('\n');
  }

  let cls = '';
  try { cls = g.el.className || ''; } catch (e) { cls = ''; }
    rows.push('棋盘容器 class：' + String(cls).slice(0, 80));

  const chain = [];
  for (let lv = 0, fib = f; fib && lv < 4; fib = fib.return, lv++) {
    const props = fib.memoizedProps || {};
    let pk = [];
    try { pk = Object.keys(props); } catch (e) { pk = []; }
    chain.push(componentName(fib) + ' props{' + pk.slice(0, 10).join(',') + '}');
  }
  rows.push('组件链：' + chain.join(' ← '));

  const dumps = hookDump(f, 40);
  rows.push('像棋盘的 hook：' + (dumps.length ? '' : '无'));
  for (const d of dumps.slice(0, 8)) rows.push('  hook[' + d.i + '] = ' + d.shape);

  const found = findGridArray(g);
  if (found) {
    rows.push('找到 ' + g.rows + '×' + g.cols + ' 的数组：' + found.where);
    rows.push('  首项 = ' + shapeOf(found.arr[0], 0));
    rows.push('  经数组认出：道具 ' + Math.round(st.coverage * 100) + '% · 用途 ' + st.kindHits + ' · 锁定 ' + st.lockHits);

    /* 引擎对象本身：格子的真实字段名都在这里 */
    if (found.engine) {
      let ek = [];
      try { ek = Object.keys(found.engine); } catch (e) { ek = []; }
      rows.push('引擎键（' + found.engineWhere + '）：' + ek.slice(0, 14).map((k) => {
        const v = found.engine[k];
        return k + (v && typeof v === 'object' ? (Array.isArray(v) ? '[' + v.length + ']' : '{…}') : ':' + v);
      }).join(', '));

      /* 各挑一个有代表性的格子，看真实取值 */
      const pick = (test) => {
        for (const c of found.arr) if (c && typeof c === 'object' && test(c)) return c;
        return null;
      };
      const cLock = pick((c) => asBool(c.lock) === true || asBool(c.locked) === true);
      const cSp = pick((c) => (c.sp != null) || (c.special != null) || (c.kind != null));

      if (cLock) rows.push('  带锁的格子 = ' + JSON.stringify(cLock).slice(0, 200));
      else rows.push('  这一盘没有锁定格（lock 全为 0）');

      if (cSp) rows.push('  带用途的格子 = ' + JSON.stringify(cSp).slice(0, 200));
      else rows.push('  这一盘没有特效格（sp 全为空）');

      /* 把 sp 的所有取值和归一结果列出来，方便确认真实对应关系 */
      const spVals = {};
      for (const c of found.arr) {
        if (!c || typeof c !== 'object') continue;
        const raw = c.sp != null ? c.sp : c.special;
        if (raw == null) continue;
        const key = String(raw);
        spVals[key] = (spVals[key] || 0) + 1;
      }
      const spKeys = Object.keys(spVals);
      if (spKeys.length) {
        rows.push('  sp 取值：' + spKeys.map((k) => k + '×' + spVals[k] + '→' + (normalizeKind(isNaN(+k) ? k : +k) || '未识别')).join(', '));
      }

      /* 同层还有别的道具（pieceArt 之类），特殊块的种类可能在那里 */
      const fib = fiberOf(g.el);
      for (let lv = 0, f2 = fib; f2 && lv < 3; f2 = f2.return, lv++) {
        const props = f2.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        if (props.engine !== found.engine) continue;
        const others = [];
        for (const k in props) {
          if (k === 'engine') continue;
          const v = props[k];
          if (typeof v === 'function') continue;
          others.push(k + '=' + shapeOf(v, 1));
        }
        if (others.length) rows.push('  兄弟 props：' + others.join(' ').slice(0, 400));
        break;
      }
    }
  } else {
    rows.push('没找到长度为 ' + total + ' 的数组（可能在更深的 hook 里，或用了别的结构）');
  }

  return rows.join('\n');
}

/* 启动时把上一次攒下的样本读回来 */
loadScoreSamples();

/* ================= 金库行动 · 最优手提示（读取层 + 提示层 + 可选自动） ================= */
/* 依赖外层注入的 Match3（见 build.js）；这里叫 M */

const M = Match3;

/* build.js 会注入 BUILD；直接改源码调试时可能没有 */
const BUILD_INFO = typeof BUILD !== 'undefined' ? BUILD : { version: 'dev', updateURL: '' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONF = {
  cellMinSize: 8,
  cellTol: 3,
  minSide: 4,
  maxSide: 12,
  watchInterval: 200
};

/* 最近一次交给剪贴板的原文，测试与排查用 */
var LAST_COPY = '';

const S = {
  detected: false,
  gridEl: null,
  lastGrid: null,
  lastMoves: [],
  shownMove: null,          // 上一帧画出去的首选，用于"别来回换框"
  hintKey: '',             // 当前建议属于哪一块棋盘（boardKey）
  hintMove: null,           // 这块棋盘上已经画出去的、不再改的那一手
  curKey: '',
  scanMs: null,             // 一次读盘的耗时（EMA），用于低性能设备降频
  topN: 1,
  targetType: -1,        // -1 = 不限
  showHint: true,
  showVariants: true,
  /* 提示框样式：1=细绿框 2=粗绿框 3=粗框+闪烁 */
  hlStyle: 3,
  collapsed: false,
  panelPos: null,
  pillPos: null,
  manualLocks: new Set(),   // "r,c" —— 手动标记的不可动格子
  markMode: false,
  view: 'hub',              // 'hub' | 'vault'
  vaultEnabled: true,       // 金库行动插件开关
  update: { checked: false, latest: '', newer: false, err: '' },
  guessOn: true,            // 从命名自动推断特殊块用途
  autoLogged: new Set(),
  lastKindSig: '',      // 整盘「自动识别」组合签名，用来把同类日志压成一行
  lastKindAt: 0,        // 上一次写识别/猜锁日志的时刻（时间窗去抖，别把日志淹掉）
  autoLock: true,           // 自动识别锁定格（格子上有红色竖线）
  autoSample: true,         // 自动采样"哪种消除生成特效"，不需要手动点按钮
  simDepth: 3,            // 连消最多模拟 3 层：真机一手通常 1~2 层，模拟太深全是噪声
  comboBoost: 0.35,       // 连消优先时每多一层的加成比例
  prefMode: 'score',        // 排序偏好：score=期望分最高 / combo=连消优先 / count=本手清最多（旧版行为）
  showLocks: false,         // 在棋盘上标出锁定格（默认关：橙框和绿框抢注意力）
  waiting: false,           // 棋盘还在下落/补牌，暂不给新建议
  gateSig: '',              // 稳定闸门：上一帧棋盘指纹
  gateAt: 0,                // 稳定闸门：这个指纹从什么时候开始没变
  panelMore: false,         // 面板「显示更多」：高级项默认收起，只留建议
  refineOff: false,         // 机器太慢时关掉精算，只留快解（免得拖累限时关卡）
  notedSlow: false,         // 慢机器只在日志里说一次
  autoReadLogged: false,    // "自动读到棋盘"这句只说一次，免得刷屏
  autoSelfCheck: true,      // 自动自检：进关卡、换关各跑一次，不用点按钮
  selfCheckDone: false,     // 本次页面加载是否已经自动自检过
  selfCheckAt: 0,           // 上次自动自检时间，换关重跑时隔 60 秒
  selfCheckTimer: null,
  cellIndex: null,          // 元素 → [r,c]
  modelK: 1,                // 模型虚高倍率（实测 / 预期），用于校正期望分
  biasN: 0,                 // 连续几次建议偏棋盘上部
  biasNoted: false,         // 偏上只报一次，免得刷屏
  shape: '',                // 当前棋盘尺寸，换关时清空手动标记
  rafPending: false,
  /* 求解预算：先快后精，精算耗时自动调节采样次数 */
  fastCandidates: 10,       // 快解候选手数
  fastSims: 3,              // 快解每手模拟次数
  candidates: 14,           // 精算候选手数
  sims: 12,                 // 精算每手模拟次数（会自适应 8 ~ 24）
  gen: 0,                   // 求解代际号：棋盘一变，旧精算结果直接丢弃
  refineTimer: null,
  recMs: 0,                 // 识别耗时
  quickMs: 0,               // 快解耗时
  calcMs: null,             // 精算耗时
  lockMs: 0                 // 锁定识别耗时
};

S.specials = loadSpecials();

/* ---------------- 日志 ---------------- */

let logEl = null;
S.logAll = [];

/* 全量日志落盘：刷新页面不该把这一关的记录一起清掉（只在内存里就太脆了） */
let logSavedAt = 0;
function saveLogNow() {
  logSavedAt = Date.now();
  try { localStorage.setItem('vault.logTail', JSON.stringify(S.logAll.slice(-300))); } catch (e) { /* 忽略 */ }
}
function saveLogSoon() {
  if (Date.now() - logSavedAt < 2000) return;
  saveLogNow();
}

function log(msg, isErr) {
  const line = document.createElement('div');
  if (isErr) line.className = 'err';
  line.textContent = '[' + new Date().toTimeString().slice(0, 8) + '] ' + msg;

  /* 全量日志单独存一份：面板只显示最近若干条，复制时要能给全 */
  try {
    S.logAll.push(line.textContent);
    while (S.logAll.length > 600) S.logAll.shift();
    saveLogSoon();
  } catch (e) { /* 忽略 */ }

  if (logEl) {
    logEl.appendChild(line);
    while (logEl.childElementCount > 80) logEl.removeChild(logEl.firstElementChild);
    logEl.scrollTop = logEl.scrollHeight;
  }
}

/* ---------------- 读取层 ---------------- */

function clusterAxis(values, tol) {
  const sorted = values.slice().sort((a, b) => a - b);
  const groups = [];
  for (const v of sorted) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(v - g.sum / g.n) <= tol) { g.sum += v; g.n++; }
    else groups.push({ sum: v, n: 1 });
  }
  return groups.map((g) => g.sum / g.n);
}

function nearestIndex(list, v) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < list.length; i++) {
    const d = Math.abs(list[i] - v);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function normUrl(u) {
  if (!u) return '';
  try { return new URL(u, location.href).pathname; } catch (e) { return String(u); }
}

/* 一个格子代表哪种道具。返回 null 表示空格。 */
function typeKey(el) {
  if (!el) return null;

  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none') return null;
  if (parseFloat(cs.opacity || '1') < 0.05) return null;

  const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
  if (/(^|[\s_-])(empty|blank|null|hole|void|missing)([\s_-]|$)/.test(cls)) return null;
  if (el.getAttribute('data-empty') === 'true') return null;

  const img = el.tagName === 'IMG' ? el : el.querySelector('img');
  if (img) {
    const src = img.currentSrc || img.src || img.getAttribute('src');
    if (src) return 'img:' + normUrl(src);
  }

  for (const node of [el, el.firstElementChild].filter(Boolean)) {
    const bg = getComputedStyle(node);
    if (bg.backgroundImage && bg.backgroundImage !== 'none') {
      const m = bg.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/);
      if (m) return 'bg:' + normUrl(m[1]) + '@' + bg.backgroundPosition;
    }
  }

  const use = el.querySelector('use');
  if (use) {
    const href = use.getAttribute('href') || use.getAttribute('xlink:href');
    if (href) return 'use:' + href;
  }

  const text = (el.textContent || '').trim();
  if (text && text.length <= 4) return 'txt:' + text;

  if (cls) return 'cls:' + cls.trim().split(/\s+/).sort().join('.');

  return null;
}

const TIMERS = [];
function every(fn, ms) { const id = setInterval(fn, ms); TIMERS.push(id); return id; }

/* ---------------- 锁定块识别（普通块上盖了两根竖线） ---------------- */

/* 从任意 CSS 值里把颜色抠出来：rgb()/rgba()/#abc/#aabbcc */
function cssColors(str) {
  const out = [];
  if (!str || str === 'none') return out;

  const re = /rgba?\(([^)]+)\)/gi;
  let m;
  while ((m = re.exec(str))) {
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (p.length >= 3) out.push([p[0], p[1], p[2], p.length > 3 ? p[3] : 1]);
  }

  const hex = /#([0-9a-fA-F]{3,8})\b/g;
  while ((m = hex.exec(str))) {
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length >= 6) {
      out.push([parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]);
    }
  }
  return out;
}

/* 这一串 CSS 值里有没有"看得见的颜色"（半透明以下的不算） */
function anyColor(str) {
  return cssColors(str).some((c) => (c[3] == null ? 1 : c[3]) >= 0.2);
}

function anyRed(str) {
  return cssColors(str).some((c) => {
    const r = c[0], g = c[1], b = c[2], a = c[3] == null ? 1 : c[3];
    if (a < 0.25) return false;
    return r >= 110 && g <= 95 && b <= 95 && r - Math.max(g, b) >= 45;
  });
}

/* 把 CSS 长度换成像素：px 直读，百分比按参考长度折算 */
function pxOf(v, base) {
  if (v == null) return 0;
  const s = String(v).trim();
  const n = parseFloat(s);
  if (!isFinite(n)) return 0;
  if (s.slice(-1) === '%') return (base || 0) * n / 100;
  return n;
}

/*
 * 判断"这一层"是不是一根竖线。**不看颜色**——颜色以后可能换，
 * 形状（细、高、真画了东西）才是稳定特征。
 *
 *   返回 0 = 不是竖线
 *        1 = 一根
 *        2 = 一个元素里画了两道（渐变 / 左右两侧描边）
 */
function barLayer(cs, cellW, cellH) {
  const bgImg = cs.backgroundImage || '';
  const gradient = bgImg.indexOf('gradient') >= 0;
  const hasUrl = bgImg.indexOf('url(') >= 0;

  const w = pxOf(cs.width, cellW);
  const h = pxOf(cs.height, cellH);

  const bdL = cs.borderLeftStyle !== 'none' ? pxOf(cs.borderLeftWidth, cellW) : 0;
  const bdR = cs.borderRightStyle !== 'none' ? pxOf(cs.borderRightWidth, cellW) : 0;
  const bdLc = bdL > 0 && anyColor(cs.borderLeftColor);
  const bdRc = bdR > 0 && anyColor(cs.borderRightColor);
  const shadow = anyColor(cs.boxShadow || '');

  const painted = gradient || hasUrl || anyColor(cs.backgroundColor || '') || shadow || bdLc || bdRc;
  if (!painted) return 0;

  /* 重复渐变 = 一个元素里画了一排竖条，至少两根，量不到尺寸也认 */
  if (gradient && /repeating/i.test(bgImg)) return 2;

  const thin = Math.max(10, cellW * 0.3);
  const tallEnough = h >= cellH * 0.45;

  /* 左右两侧各一条描边 = 两根竖线 */
  if (bdLc && bdRc && bdL <= thin && bdR <= thin && tallEnough) return 2;

  /* 量不到宽高（伪元素很常见）：只按"红"兜底认一根，宁缺勿滥 */
  if (!(w > 0) || !(h > 0)) {
    return anyRed(cs.backgroundColor || '') || anyRed(bgImg) || anyRed(cs.boxShadow || '') ? 1 : 0;
  }

  if (w > thin) return 0;            // 太宽：是光晕/遮罩，不是线
  if (h < cellH * 0.45) return 0;    // 太矮：不是竖线

  return 1;
}

/*
 * 叠加在道具上的那张图（<img>）是不是一根竖条。
 * 两根红竖线很可能是两张图叠上去的，这种用样式查不出来。
 */
function imgBar(node, cellW, cellH) {
  let rct;
  try { rct = node.getBoundingClientRect(); } catch (e) { return 0; }
  if (!rct || !rct.width || !rct.height) return 0;

  const narrow = rct.width <= Math.max(12, cellW * 0.35);
  const tall = rct.height >= cellH * 0.45;
  if (!narrow || !tall) return 0;

  let name = '';
  try {
    name = (node.className || '') + ' ' + (node.getAttribute('src') || '') + ' ' + (node.getAttribute('alt') || '');
  } catch (e) { /* 忽略 */ }

  return /lock|suo|bar|tiao|strip/i.test(name) ? 2 : 1;
}


/*
 * 数一数格子上盖了几根"竖线"。
 *   子元素 / 伪元素各算一层；一个元素里画两道算两根
 *   格子自己的背景色不算（那是道具的主题色，什么颜色都有）
 */
/*
 * 数一数格子上盖了几根"竖线"。
 *   子元素 / 伪元素 / 叠加图各算一层；一个元素里画两道算两根
 *   格子自己的背景色不算（那是道具的主题色，什么颜色都有）
 *
 * 真实站点上"两根红竖线"可能长成很多样子，所以这里同时查四种迹象：
 *   1) 格子自己的 class 里就写着 locked          → 直接 2
 *   2) 格子上叠了两个细高的 <img>                → 每张 1
 *   3) 子元素 / 伪元素是细高的着色条              → 每层 1
 *   4) 格子自身背景图是重复渐变或条纹渐变          → 2
 */
function lockBarScore(el, img, cellW, cellH) {
  let score = 0;
  const seen = [];

  try {
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(^|[-_])(locked?|locks?|suo)([-_]|$)/i.test(cls)) {
      score += 2;
      seen.push('class×2');
    }
  } catch (e) { /* 忽略 */ }

  const scan = (node, pseudo) => {
    let cs;
    try {
      cs = pseudo ? getComputedStyle(node, pseudo) : getComputedStyle(node);
    } catch (e) { return; }
    if (!cs) return;

    const n = barLayer(cs, cellW, cellH);
    if (n) {
      score += n;
      seen.push((pseudo || '') + node.tagName + '×' + n);
    }
  };

  try {
    scan(el, '::before');
    scan(el, '::after');
  } catch (e) { /* 忽略 */ }

  /* 格子自身的背景图里也可能画了竖条（只数图，不数背景色） */
  try {
    const cs = getComputedStyle(el);
    const bg = cs.backgroundImage || '';
    if (bg.indexOf('gradient') >= 0) {
      if (/repeating/i.test(bg)) {
        score += 2;
        seen.push('self-repeating×2');
      } else if (cssColors(bg).length >= 6) {
        score += 2;
        seen.push('self-stripes×2');
      }
    }
  } catch (e) { /* 忽略 */ }

  /* 后代元素全扫（竖线未必是直接子元素），上限 40 个防卡 */
  let deep = [];
  try {
    deep = el.querySelectorAll ? Array.prototype.slice.call(el.querySelectorAll('*'), 0, 40) : [];
  } catch (e) { deep = []; }

  for (let i = 0; i < deep.length; i++) {
    const node = deep[i];
    if (node === img) continue;
    scan(node);
    scan(node, '::before');
    scan(node, '::after');
    if (node.tagName === 'IMG') {
      const b = imgBar(node, cellW, cellH);
      if (b) {
        score += b;
        seen.push('IMG×' + b);
      }
    }
  }

  return { score: score, detail: seen.join(',') };
}



/*
 * 特效签名：同一个道具图标上"多出来的东西"。
 * 只比较样式/结构差异，不重复看图标本身。
 */
function decorSignature(el, img) {
  const parts = [];

  const cls = typeof el.className === 'string' ? el.className.trim() : '';
  if (cls) parts.push('c=' + cls.split(/\s+/).sort().join('.'));

  /* 除图标以外的子元素（特效层常见实现） */
  for (let i = 0; i < el.children.length; i++) {
    const ch = el.children[i];
    if (ch === img) continue;
    const c = typeof ch.className === 'string' ? ch.className.trim().split(/\s+/)[0] : '';
    parts.push('e=' + ch.tagName + (c ? '.' + c : ''));
  }

  const cs = getComputedStyle(el);
  if (cs.backgroundImage && cs.backgroundImage !== 'none') {
    const m = cs.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/);
    parts.push('bg=' + (m ? normUrl(m[1]) : cs.backgroundImage).slice(0, 60));
  }
  /*
   * 只留"稳定的外观特征"：class、子元素、背景图、伪元素。
   *
   * 这里原来还收 filter / boxShadow / animationName 三项，2026-12-04 两位朋友手机实测后删掉：
   * 这三样在消除动画、选中高亮、特效发光时都会临时变，于是同一个普通格子在动画帧里
   * 会拿到一个"别人都没有"的签名，被 buildBoard 当成特效块。后果是模型以为那手能引爆
   * 特效、算出上千分的期望，实际交换过去只是普通格子 —— 就是"绿框跳到无法触发三消的位置"。
   * 宁可在真特效上漏认（当普通格，期望偏低），也不能在普通格上误认（推荐废手）。
   */

  /* 伪元素：很多游戏用 ::before / ::after 画铁栏杆 */
  for (const pseudo of ['::before', '::after']) {
    try {
      const ps = getComputedStyle(el, pseudo);
      if (!ps) continue;
      const content = ps.content;
      if (content && content !== 'none' && content !== 'normal') {
        parts.push(pseudo + '=c:' + String(content).slice(0, 30));
      }
      if (ps.backgroundImage && ps.backgroundImage !== 'none') {
        const m2 = ps.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/);
        parts.push(pseudo + '=b:' + (m2 ? normUrl(m2[1]) : ps.backgroundImage).slice(0, 50));
      }
      if (ps.borderTopStyle && ps.borderTopStyle !== 'none') parts.push(pseudo + '=bd');
    } catch (e) { /* 忽略 */ }
  }

  /* 名字里带锁定/禁用含义的属性（data-locked、aria-disabled 之类） */
  try {
    for (const a of el.attributes) {
      if (!/lock|bar|disabled|frozen|ice|chain|jail|prison/i.test(a.name)) continue;
      parts.push('@' + a.name + '=' + String(a.value).slice(0, 20));
    }
  } catch (e) { /* 忽略 */ }

  return parts.join('|') || 'plain';
}

/* 轻量读取：按 (图标 src | class | 子元素数) 缓存，只有变化时才去算样式 */
const CELL_CACHE = new WeakMap();

function cellInfo(el) {
  const hit = CELL_CACHE.get(el);
  const cls = typeof el.className === 'string' ? el.className : '';

  let img = hit ? hit.img : undefined;
  if (!img || (img !== el && img.parentElement !== el)) {
    img = el.tagName === 'IMG' ? el : el.querySelector('img');
  }

  const src = img ? (img.getAttribute('src') || '') : '';
  /*
   * 缓存键里必须带上"格子里还叠了什么"：锁定竖条、特效层都是后加的子元素，
   * 只比 img.src / class / 子元素个数，同一层数换了内容就认不出来
   * （真机上锁是"两根竖线"这个层数下的具体东西，只看数量会漏）。
   */
  let kids = '';
  try {
    const ch = el.children;
    for (let i = 0; i < ch.length; i++) {
      const n = ch[i];
      const nc = typeof n.className === 'string' ? n.className : '';
      kids += n.tagName + '.' + nc + '.' + (n.getAttribute ? (n.getAttribute('src') || '') : '') + '/';
    }
  } catch (e) { kids = ''; }

  const token = src + '\u0000' + cls + '\u0000' + el.children.length + '\u0000' + kids;

  if (hit && hit.token === token) return hit;

  const item = typeKey(el);
  let lock = 0;
  let lockDetail = '';
  if (item != null) {
    /* 只在缓存失效时算一次：多几个 getComputedStyle，换来锁定格自动认出来 */
    try {
      const rct = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      const cw = (rct && rct.width) || el.offsetWidth || 44;
      const ch = (rct && rct.height) || el.offsetHeight || 44;
      const bars = lockBarScore(el, img, cw, ch);
      lock = bars.score;
      lockDetail = bars.detail;
    } catch (e) { lock = 0; }
  }

  const rec = {
    token: token,
    item: item,
    decor: item == null ? null : decorSignature(el, img),
    lock: lock,
    lockDetail: lockDetail,
    img: img
  };
  CELL_CACHE.set(el, rec);
  return rec;
}

/* 网格几何缓存：只有子元素数量变化或窗口缩放才重新量 */
const GEO = { el: null, count: 0, rows: 0, cols: 0, rowPos: null, colPos: null, rects: null, tiles: null, dirty: true };

/* 给失败原因补充现场数据：子元素多少、有几个有尺寸、主流尺寸是多少 */
function childStats(el) {
  if (!el) return null;
  const kids = Array.from(el.children);
  const bins = new Map();
  let sized = 0;

  for (const k of kids) {
    const r = k.getBoundingClientRect();
    if (r.width < CONF.cellMinSize || r.height < CONF.cellMinSize) continue;
    sized++;
    const key = Math.round(r.width) + 'x' + Math.round(r.height);
    bins.set(key, (bins.get(key) || 0) + 1);
  }

  let top = null, topN = 0;
  for (const entry of bins) if (entry[1] > topN) { topN = entry[1]; top = entry[0]; }

  return { total: kids.length, sized: sized, top: top, topN: topN };
}

/*
 * 量一次网格。
 *
 * 关键：不要求"所有子元素都是格子"。先按尺寸分桶，取出现最多的那桶当格子，
 * 其余元素（开场遮罩、倒计时、装饰）直接忽略。
 * 之前用"行×列 必须正好等于子元素数"，点「开始」后容器多一个开场面板就整盘作废。
 */
/*
 * 棋盘容器上写着 CSS 变量（实测出现过 style.--vault-cols = 12）。
 * 手机端聚类会把 12 列切成 13/14 列，读这个变量最稳。
 */
function cssDims(el, count) {
  try {
    const cs = window.getComputedStyle(el);
    const read = (name) => {
      let v = cs.getPropertyValue(name);
      if (!v && el.style) v = el.style.getPropertyValue(name);
      const n = parseInt(String(v || '').trim(), 10);
      return isFinite(n) && n > 0 ? n : 0;
    };
    let cols = read('--vault-cols');
    let rows = read('--vault-rows');
    if (!cols || (count % cols)) return null;
    if (!rows) rows = Math.round(count / cols);
    if (rows * cols !== count) return null;
    return { rows: rows, cols: cols, fromCss: true };
  } catch (e) { return null; }
}

function measure(el, kids) {
  if (GEO.el === el && GEO.count === kids.length && !GEO.dirty) return GEO;

  const items = [];
  for (const k of kids) {
    const r = k.getBoundingClientRect();
    if (r.width < CONF.cellMinSize || r.height < CONF.cellMinSize) continue;
    items.push({ el: k, r: r });
  }

  const minTiles = CONF.minSide * CONF.minSide;
  if (items.length < minTiles) return null;

  /* 尺寸分桶：2px 一档，取最大的一桶 */
  const bins = new Map();
  for (const it of items) {
    const key = Math.round(it.r.width / 2) + 'x' + Math.round(it.r.height / 2);
    bins.set(key, (bins.get(key) || 0) + 1);
  }
  let bestKey = null, bestN = -1;
  for (const entry of bins) {
    if (entry[1] > bestN) { bestN = entry[1]; bestKey = entry[0]; }
  }
  if (bestN < minTiles) return null;

  const wh = bestKey.split('x').map(Number);
  const tiles = items.filter((it) =>
    Math.abs(it.r.width - wh[0] * 2) <= 3 && Math.abs(it.r.height - wh[1] * 2) <= 3);
  if (tiles.length < minTiles) return null;

  const rects = tiles.map((t) => t.r);

  GEO.el = el;
  GEO.count = kids.length;
  GEO.tiles = tiles.map((t) => t.el);
  GEO.rects = rects;
  GEO.rowPos = clusterAxis(rects.map((r) => r.top), CONF.cellTol);
  GEO.colPos = clusterAxis(rects.map((r) => r.left), CONF.cellTol);
  GEO.rows = GEO.rowPos.length;
  GEO.cols = GEO.colPos.length;
  /* 聚类原始切分：日志里要靠它说明"96 个格子被切成了 10 列" */
  GEO.rowsRaw = GEO.rows;
  GEO.colsRaw = GEO.cols;
  GEO.tileN = rects.length;
  GEO.fixedBy = '';

  /* 引擎报过真实尺寸，且格子数对得上 → 用它把轴位置重切一遍，压掉 8×14 这种抖动 */
  let want = null;
  try {
    if (typeof engineDims === 'function') want = engineDims(rects.length);
  } catch (e) { want = null; }
  if (!want && typeof STATE_DIMS === 'object' && STATE_DIMS) want = STATE_DIMS;
  if (!want) want = cssDims(el, rects.length);   /* 读不到引擎时的第三道保险 */
  /*
   * 兜底几何检查：格子数必须能被 行×列 整除，否则就是聚类切错了
   * （手机实测出现过 96 个格子被切成 14 列 —— 竖屏缩放时同一列的子像素差 > cellTol）。
   *
   * 老办法是"取最接近当前列数的因数"，可是 96 格在 3..12 里有 8×12 和 12×8 两个合法解，
   * 谁对完全取决于当前聚类给了几列 —— 于是同一块盘在小抖动下会在"12×8 / 8×12"之间跳，
   * 面积一样、轴却转置了，盘面内容全错位。这就是"列数读少"真正伤到的地方。
   *
   * 现在按两条硬约束来定：
   *   ① 每颗格子必须落进唯一一格（出现两颗抢同一格 = 这个解根本不成立，直接弃）
   *   ② 棋盘是方格子铺的，容器宽高比就是 列/行 —— 用包围盒宽高比挑最像的那个解
   * 这样 8×12 与 12×8 之间不再靠运气，而是按几何比例定；切多了列也能被①排除掉。
   *
   * 但这套是"从格子数反推"，前提是格子数本身可信。2026-12-07 真机日志说明前提会崩：
   * 12×8 的盘被读成 15×8 / 16×8 / 23×8 / 12×9（105、108、115、97 个格子），
   * 105/115 这类数在 4..12 里根本没有合法的 行×列 分解，于是什么解都选不出来，
   * 读数就一路跳（一关里跳了 75 次），推荐全按错位的盘算 —— 这才是那一关失败的主因。
   *
   * 所以先试更硬的一条：**格子是方的，行×列 = 包围盒 ÷ 格子边长**。
   * 边长取中位数（混进装饰元素也拉不偏），这条不依赖"数了几个格子"，只依赖布局本身。
   */
  if (!want) {
    const sd = sizeDims(rects);
    if (sd) want = { rows: sd.rows, cols: sd.cols, fromSize: true, approx: (sd.rows * sd.cols) !== rects.length };
  }
  if (!want && GEO.rows * GEO.cols !== rects.length) {
    const n = rects.length;
    let bbL = Infinity, bbT = Infinity, bbR = -Infinity, bbB = -Infinity;
    for (const r of rects) {
      const l = r.left != null ? r.left : r.x;
      const t = r.top != null ? r.top : r.y;
      const rt = (r.right != null ? r.right : l + (r.width || 0));
      const bt = (r.bottom != null ? r.bottom : t + (r.height || 0));
      if (l < bbL) bbL = l;
      if (t < bbT) bbT = t;
      if (rt > bbR) bbR = rt;
      if (bt > bbB) bbB = bt;
    }
    const bbW = bbR - bbL;
    const bbH = bbB - bbT;
    const ar = (bbW > 0 && bbH > 0) ? bbW / bbH : 1;

    let pick = null;
    let pickErr = Infinity;
    let rejectedByDup = 0;
    for (let cols2 = CONF.minSide; cols2 <= CONF.maxSide; cols2++) {
      if (n % cols2) continue;
      const rows2 = n / cols2;
      if (rows2 < CONF.minSide || rows2 > CONF.maxSide) continue;
      const rp2 = gridAxis(rects.map((r) => r.top), rows2);
      const cp2 = gridAxis(rects.map((r) => r.left), cols2);
      if (rp2.length !== rows2 || cp2.length !== cols2) continue;
      /* ① 不许两颗格子抢同一个格 */
      const used = new Set();
      let dup = 0;
      for (const r of rects) {
        const k = nearestIndex(rp2, r.top) + ',' + nearestIndex(cp2, r.left);
        if (used.has(k)) dup++; else used.add(k);
      }
      if (dup > n * 0.02) { rejectedByDup++; continue; }
      /* ② 宽高比最像的那个解 */
      const err = Math.abs(ar - cols2 / rows2);
      if (err < pickErr) { pickErr = err; pick = { rows: rows2, cols: cols2, rowPos: rp2, colPos: cp2 }; }
    }
    if (pick && (pick.rows !== GEO.rows || pick.cols !== GEO.cols)) {
      GEO.rowPos = pick.rowPos;
      GEO.colPos = pick.colPos;
      GEO.rows = pick.rows;
      GEO.cols = pick.cols;
      GEO.refit = (GEO.refit || 0) + 1;
      GEO.fixedBy = 'factor';
      GEO.aspect = +ar.toFixed(2);
      GEO.pickErr = +pickErr.toFixed(2);
      GEO.rejDup = rejectedByDup;
    }
  }

  if (want && want.rows > 0 && want.cols > 0 && (want.rows * want.cols === rects.length || !!want.fromSize) &&
      (GEO.rows !== want.rows || GEO.cols !== want.cols)) {
    GEO.rowPos = gridAxis(rects.map((r) => r.top), want.rows);
    GEO.colPos = gridAxis(rects.map((r) => r.left), want.cols);
    GEO.rows = want.rows;
    GEO.cols = want.cols;
    GEO.snapped = (GEO.snapped || 0) + 1;
    GEO.fixedBy = want.fromSize ? 'size' : (want.fromCss ? 'css' : 'dims');
    GEO.approx = !!want.approx;
  }

  GEO.dirty = false;
  return GEO;
}

/* 把一维位置按数量均分成 k 组，返回每组的中心值（用于有真实行列数时的轴切分） */
function splitAxis(vals, k) {
  if (!vals || !vals.length || k <= 0) return [];
  const sorted = vals.slice().sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < k; i++) {
    const from = Math.floor((i * sorted.length) / k);
    const to = Math.max(from + 1, Math.floor(((i + 1) * sorted.length) / k));
    let sum = 0;
    let n = 0;
    for (let j = from; j < to && j < sorted.length; j++) { sum += sorted[j]; n++; }
    out.push(n ? sum / n : sorted[Math.min(from, sorted.length - 1)]);
  }
  return out;
}

/*
 * 已知真实列数/行数时，最稳的切法不是"按坐标聚类"（手机上子像素+缩放会切出 13、14 列），
 * 而是把格子的包围盒按 k 等分，直接取每段的中心：
 *   中心 i = min + (i + 0.5) * (max - min) / k
 * 每个格子吸附到最近的中心。只要包围盒对，切分就恒定，不会随一两个格子的抖动跳变。
 */
function gridAxis(vals, k) {
  if (!vals || !vals.length || k <= 0) return [];
  if (k === 1) return [vals[0]];
  let min = Infinity, max = -Infinity;
  for (const v of vals) { if (v < min) min = v; if (v > max) max = v; }
  const span = max - min;
  if (!(span > 0)) return splitAxis(vals, k);

  const out = [];
  for (let i = 0; i < k; i++) out.push(min + (i + 0.5) * span / k);

  /* 每一段都得有格子，否则说明包围盒里有别的东西（滚动条、边框），退回均分法 */
  const hits = new Array(k).fill(0);
  for (const v of vals) hits[nearestIndex(out, v)]++;
  for (const h of hits) if (!h) return splitAxis(vals, k);

  return out;
}

/*
 * 一次几何读数的"身份证"。日志里凡是怀疑"列数读错"，就看这几个数：
 *   rawRows/rawCols = 纯坐标聚类切出多少行/列（手机端会多切，实测 96 格切成 14 列）
 *   rows/cols       = 修正后真正用的（因子重切 / CSS 变量 / 引擎尺寸）
 *   tileN           = 认出来的格子数
 *   fixedBy         = factor / css / dims，空串表示聚类结果没被修正过
 */
function dimsInfo(geo) {
  const g = geo || GEO;
  return {
    rows: g.rows || 0,
    cols: g.cols || 0,
    area: (g.rows || 0) * (g.cols || 0),
    rawRows: g.rowsRaw || 0,
    rawCols: g.colsRaw || 0,
    tileN: g.tileN || 0,
    fixedBy: g.fixedBy || '',
    aspect: g.aspect || 0,
    approx: !!g.approx,
    refit: g.refit || 0,
    snapped: g.snapped || 0
  };
}

/*
 * 只靠布局量行列：格子边长取中位数，行×列 = 格子包围盒 ÷ 边长。
 *
 * 为什么不数格子：真机日志里同一块盘一会儿数出 96 个格子、一会儿 105、115 个
 * （装饰元素混进尺寸分桶 / 消除动画期间有一格在缩放），数出来的数根本没有合法的
 * 行×列 分解，反推就必然乱跳。而"布局本身"是稳定的：12 行就是 12 个格子高。
 */
function sizeDims(rects) {
  if (!rects || !rects.length) return null;
  const ws = [], hs = [];
  for (const r of rects) {
    const w = r.width || 0;
    const h = r.height || 0;
    if (!(w > 0) || !(h > 0)) continue;
    ws.push(w); hs.push(h);
  }
  if (ws.length < 4) return null;
  ws.sort((a, b) => a - b);
  hs.sort((a, b) => a - b);
  const cw = ws[Math.floor(ws.length / 2)];
  const ch = hs[Math.floor(hs.length / 2)];
  if (!(cw > 0) || !(ch > 0)) return null;
  /*
   * 包围盒只量"真格子"：奖品图、特效层、选中框尺寸跟格子不一样，
   * 2026-12-07 电脑版缩放的日志里 span.vault-op-prize 就压在格子上，
   * 把包围盒往下撑了半格 → 12 行被量成 12.5 行 → 取整成 13 行。
   */
  const tolW = Math.max(1.5, cw * 0.12);
  const tolH = Math.max(1.5, ch * 0.12);
  let core = rects.filter((r) =>
    Math.abs((r.width || 0) - cw) <= tolW && Math.abs((r.height || 0) - ch) <= tolH);
  if (core.length < 4) core = rects;
  let bbL = Infinity, bbT = Infinity, bbR = -Infinity, bbB = -Infinity;
  for (const r of core) {
    const l = r.left != null ? r.left : (r.x || 0);
    const t = r.top != null ? r.top : (r.y || 0);
    const w = r.width || 0;
    const h = r.height || 0;
    if (l < bbL) bbL = l;
    if (t < bbT) bbT = t;
    if (l + w > bbR) bbR = l + w;
    if (t + h > bbB) bbB = t + h;
  }
  const bbW = bbR - bbL;
  const bbH = bbB - bbT;
  if (!(bbW > 0) || !(bbH > 0)) return null;
  const clampSide = (v) => Math.min(CONF.maxSide, Math.max(CONF.minSide, v));
  const rows0 = bbH / ch, cols0 = bbW / cw;
  let rows = clampSide(Math.round(rows0));
  let cols = clampSide(Math.round(cols0));
  /*
   * 与"真格子数"对齐：只在乘积离格子数太远时才 ±1 微调。
   * 别拿"乘积最贴近格子数"当主判据 —— 真机 99 个格子（96 真格 + 3 颗压在半行的奖品图）
   * 会让 11×9=99 显得比 12×8=96 更贴合，反而把一块 12×8 的盘读成 11×9。
   */
  const n = core.length;
  let best = { rows: rows, cols: cols, err: Math.abs(rows * cols - n) };
  if (best.err > Math.max(6, n * 0.15)) {
    for (const dr of [-1, 0, 1]) {
      for (const dc of [-1, 0, 1]) {
        const r2 = rows + dr, c2 = cols + dc;
        if (r2 < CONF.minSide || c2 < CONF.minSide || r2 > CONF.maxSide || c2 > CONF.maxSide) continue;
        const err = Math.abs(r2 * c2 - n);
        if (err < best.err) best = { rows: r2, cols: c2, err: err };
      }
    }
  }
  rows = best.rows;
  cols = best.cols;
  if (Math.abs(rows * cols - n) > Math.max(8, n * 0.25)) return null;
  return { rows: rows, cols: cols };
}

/* 整盘结果缓存：原始签名不变就直接复用 */
const CACHE = { el: null, rawSig: '', result: null };

function findGrid() {
  const nodes = document.querySelectorAll('div,ul,ol,section,table,tbody');
  let best = null;

  /* 已知的棋盘容器（游戏里叫 vault-op-board）：直接认它，比盲扫稳得多 */
  const anchor = document.querySelector('[class*="vault-op-board"]');
  if (anchor) {
    const akids = Array.from(anchor.children);
    if (akids.length >= CONF.minSide * CONF.minSide && akids.length <= 200) {
      const ageo = measure(anchor, akids);
      if (ageo && ageo.rows >= CONF.minSide && ageo.cols >= CONF.minSide) {
        S.gridEl = anchor;
        return { el: anchor, rows: ageo.rows, cols: ageo.cols, types: [], score: 1e9 };
      }
    }
  }

  for (const el of nodes) {
    if (el.id === 'vault-host') continue;

    const kids = Array.from(el.children);
    if (kids.length < CONF.minSide * CONF.minSide || kids.length > 200) continue;

    const geo = measure(el, kids);
    if (!geo) continue;

    const rows = geo.rows, cols = geo.cols;
    if (rows < CONF.minSide || cols < CONF.minSide) continue;
    if (rows > CONF.maxSide || cols > CONF.maxSide) continue;
    if (rows * cols < geo.tiles.length) continue;
    if (geo.tiles.length < rows * cols * 0.85) continue;

    const infos = geo.tiles.map(cellInfo);
    const uniq = new Set(infos.map((i) => i.item).filter((k) => k !== null));
    if (uniq.size < 3 || uniq.size > 30) continue;

    const first = geo.rects[0];
    const cellArea = first ? first.width * first.height : 0;
    const score = rows * cols * 10 + uniq.size * 5 + Math.min(cellArea, 4000) / 40 + (rows === cols ? 40 : 0);

    if (!best || score > best.score) best = { el, rows, cols, types: uniq, score };
  }

  S.gridEl = best ? best.el : null;
  return best;
}

/*
 * 把格子整理成：基础类型（用于配对）+ 特效层（用于引爆）。
 * 同一道具图标下的不同样式 = 普通 + 若干特效变体；
 * 每种道具里出现最多的那个样式视为"普通"。
 */
function buildBoard(geo, infos) {
  const itemIds = new Map();
  const legend = {};
  let nextItem = 0;

  const board = Array.from({ length: geo.rows }, () => new Array(geo.cols).fill(M.EMPTY));
  const decor = Array.from({ length: geo.rows }, () => new Array(geo.cols).fill(null));
  const cells = Array.from({ length: geo.rows }, () => new Array(geo.cols).fill(null));
  const placed = [];

  for (let i = 0; i < geo.tiles.length; i++) {
    const r = nearestIndex(geo.rowPos, geo.rects[i].top);
    const c = nearestIndex(geo.colPos, geo.rects[i].left);
    if (cells[r][c]) continue;

    cells[r][c] = geo.tiles[i];
    const item = infos[i].item;
    if (item == null) continue;

    if (!itemIds.has(item)) {
      itemIds.set(item, nextItem);
      legend[nextItem] = item;
      nextItem++;
    }
    board[r][c] = itemIds.get(item);
    placed.push({ r: r, c: c, item: item, decor: infos[i].decor, lock: infos[i].lock || 0 });
  }

  /* 每种道具里出现最多的样式 = 普通样式 */
  const counts = new Map();
  for (const p of placed) {
    let m = counts.get(p.item);
    if (!m) { m = new Map(); counts.set(p.item, m); }
    m.set(p.decor, (m.get(p.decor) || 0) + 1);
  }
  const plainDecor = new Map();
  for (const entry of counts) {
    let best = null, bestN = -1;
    for (const e2 of entry[1]) {
      if (e2[1] > bestN) { bestN = e2[1]; best = e2[0]; }
    }
    plainDecor.set(entry[0], best);
  }

  /* 非普通样式 → 特效编号 */
  const variants = [];
  const variantIds = new Map();
  for (const p of placed) {
    if (p.decor === plainDecor.get(p.item)) continue;
    const key = p.item + '#' + p.decor;
    let v = variantIds.get(key);
    if (v == null) {
      v = variants.length;
      variantIds.set(key, v);
      variants.push({ id: v, key: key, item: p.item, itemId: itemIds.get(p.item), decor: p.decor });
    }
    decor[p.r][p.c] = v;
  }

  const preview = board.map((row, r) => row.map((t, c) => {
    if (t === M.EMPTY) return '.';
    const v = decor[r][c];
    return v == null
      ? String.fromCharCode(65 + (t % 26))
      : String.fromCharCode(97 + (v % 26));
  }).join('')).join('\n');

  /* 锁定格：格子上盖了两层以上红色竖条 */
  const lockBars = Array.from({ length: geo.rows }, () => new Array(geo.cols).fill(0));
  for (const p of placed) lockBars[p.r][p.c] = p.lock || 0;

  return { board, decor, cells, legend, items: nextItem, variants, preview, lockBars };
}

/* 找棋盘容器：缓存优先，只有缓存失效才全页扫描 */
function gridElement() {
  if (S.gridEl && S.gridEl.isConnected) {
    const n = S.gridEl.children.length;
    if (n >= CONF.minSide * CONF.minSide && n <= 200) {
      const box = S.gridEl.getBoundingClientRect();

      /*
       * 关键：开始前那个预览盘不会被移除，只是被隐藏。
       * 只看"还在页面里"会永远卡在它身上，所以还要确认它真的还有尺寸。
       * 容器自身量不到尺寸时，退一步看格子有没有尺寸（兼容特殊布局）。
       */
      if (box.width > 8 && box.height > 8) return S.gridEl;

      let anySized = false;
      for (const k of S.gridEl.children) {
        const r = k.getBoundingClientRect();
        if (r.width > CONF.cellMinSize && r.height > CONF.cellMinSize) { anySized = true; break; }
      }
      if (anySized) return S.gridEl;

      S.gridEl = null;
      GEO.dirty = true;
    } else {
      S.gridEl = null;
      GEO.dirty = true;
    }
  }

  const cand = findGrid();
  S.gridEl = cand ? cand.el : null;
  return S.gridEl;
}

/*
 * 读一次棋盘。
 * 稳态下只读属性（img.src / class），不调 getComputedStyle、不量布局，
 * 因此不触发样式重算与重排。
 */
function readBoard() {
  const t0 = performance.now();

  const el = gridElement();
  if (!el) {
    const n = document.querySelectorAll('div,ul,ol,section,table,tbody').length;
    return { ok: false, reason: '没有找到棋盘容器（页面上 ' + n + ' 个 div 级别元素）' };
  }

  if (CACHE.el !== el) { CACHE.el = el; CACHE.rawSig = ''; CACHE.result = null; }

  const kids = Array.from(el.children);
  const geo = measure(el, kids);
  if (!geo) {
    const st = childStats(el);
    return {
      ok: false,
      reason: '格子尺寸异常：容器 ' + st.total + ' 个子元素，其中 ' + st.sized +
        ' 个有尺寸' + (st.top ? '（最多的是 ' + st.top + ' ×' + st.topN + '）' : '')
    };
  }

  const slots = geo.rows * geo.cols;
  /*
   * 盘面尺寸抖动：同一个容器、同一关里，切出来的行列却变了（手机端子像素 + 缩放会让聚类
   * 把一列切成两列）。这一行是查"列数读少"的第一手证据：rawCols 才是聚类原始切分。
   */
  try {
    const nowMs = Date.now();
    const shape = geo.rows + '×' + geo.cols;
    if (S.dimLast && S.dimLast.shape !== shape) {
      S.dimFlaps = (S.dimFlaps || 0) + 1;
      /* 读数抖动时（真机一关跳了 75 次）别把日志刷满：前 5 次逐条写，之后 30 秒一条 */
      const loud = S.dimFlaps <= 5 || nowMs - (S.dimLogAt || 0) > 30000;
      if (loud && nowMs - (S.dimLogAt || 0) > 1000) {
        S.dimLogAt = nowMs;
        log('盘面读数变了：' + S.dimLast.shape + ' → ' + shape
          + '（同一关内第 ' + S.dimFlaps + ' 次；' + geo.tiles.length + ' 个格子，聚类原始切出 '
          + (geo.rowsRaw || 0) + '×' + (geo.colsRaw || 0) + '，修正方式 '
          + (geo.fixedBy || '无') + (geo.approx ? '（按包围盒推算）' : '') + '）');
      }
    }
    S.dimLast = { shape: shape, at: nowMs };
  } catch (e) { /* 只记日志，失败不影响读盘 */ }

  /*
   * 量出 0 行列（切了页面、棋盘被隐藏、布局还没铺开）时不能走下面的"复用上次结果"：
   * 那会把旧盘当成现盘交出去，锁和特效的更新永远丢。直接如实报"量不到"。
   */
  if (!slots) {
    return { ok: false, reason: '棋盘不在屏幕上（量不到行列），先切回棋盘页' };
  }
  /*
   * 格子数比"位"多，本来要当切错了直接报死。可 2026-12-07 真机日志说明：
   * 尺寸分桶偶尔会多认进 9~19 个装饰元素（96 格的盘数出 105、115 个格子），
   * 报死反而让整关停摆（读不到盘就一直不动手）。所以允许少量富余（≤15%），多出来的按"抢同一格"丢掉，
   * 只有富余很大时才当几何读错报出来。
   */
  if (slots < geo.tiles.length && geo.tiles.length > slots * 1.15) {
    return { ok: false, reason: '格子数与网格不符：' + geo.tiles.length + ' 格装不进 ' + slots + ' 位（' +
      geo.rows + '×' + geo.cols + '）' };
  }
  if (geo.tiles.length < slots * 0.85) {
    return {
      ok: false,
      reason: '网格缺格：只有 ' + geo.tiles.length + '/' + slots + '（' +
        geo.rows + '×' + geo.cols + '）'
    };
  }

  /* 便宜路径：原始签名（类型 + 特效）没变就直接复用上次结果 */
  let rawSig = '';
  const infos = new Array(geo.tiles.length);
  for (let i = 0; i < geo.tiles.length; i++) {
    infos[i] = cellInfo(geo.tiles[i]);
    rawSig += infos[i].item + '~' + infos[i].decor + '~' + (infos[i].lock || 0) + '|';
  }

  if (CACHE.rawSig === rawSig && CACHE.result) {
    S.scanMs = performance.now() - t0;
    return CACHE.result;
  }

  const built = buildBoard(geo, infos);
  const total = slots;
  const filled = built.board.flat().filter((v) => v !== M.EMPTY).length;
  if (filled < total * 0.6) {
    return { ok: false, reason: '棋盘大半是空格：' + filled + '/' + total + '（动画中或未开始）' };
  }
  if (built.items < 3) {
    return { ok: false, reason: '只认出 ' + built.items + ' 种道具，格子可能不是用图标元素渲染的' };
  }

  const result = {
    ok: true,
    el: el,
    rows: geo.rows,
    cols: geo.cols,
    board: built.board,
    decor: built.decor,
    lockBars: built.lockBars,
    cells: built.cells,
    legend: built.legend,
    types: built.items,
    variants: built.variants,
    preview: built.preview,
    dims: dimsInfo(geo),
    sig: built.board.map((row) => row.join(',')).join('|') + '#' +
      built.decor.map((row) => row.map((v) => (v == null ? '_' : v)).join(',')).join('|') + '#' +
      built.lockBars.map((row) => row.map((v) => v || 0).join(',')).join('|'),
    /*
     * 落稳判据只能用"图案网格"。sig 里含 decor（发光/选中/动画）与 lockBars，
     * 这两样在消除动画期间每帧都在变 —— 拿 sig 判稳就永远等不到稳，
     * 自动点击会整关不动手（朋友 2026-12-05 手机实测：「失灵了一样」）。
     * 交换会不会消除，只取决于图案，不取决于发光。
     */
    itemSig: built.board.map((row) => row.join(',')).join('|')
  };

  CACHE.rawSig = rawSig;
  CACHE.result = result;
  S.scanMs = performance.now() - t0;
  return result;
}

/* ---------------- 提示层 ---------------- */

const RANK_STYLE = [
  { color: '#3fb950', width: 4 },   // 最优
  { color: '#e3b341', width: 3 },   // 次选
  { color: '#4c9aff', width: 3 }    // 第三
];

function clearHint() {
  if (!ovEl) return;
  ovEl.textContent = '';
  /* 一起清掉签名，否则「盘面没变但提示被清空」时不会重画 */
  delete ovEl.dataset.sig;
}

function cellRect(grid, rc) {
  const el = grid.cells[rc[0]] && grid.cells[rc[0]][rc[1]];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  return r;
}

function drawHint(grid, moves) {
  S.lastGrid = grid;
  S.lastMoves = moves;

  if (!ovEl) return;
  ovEl.textContent = '';
  ovEl.dataset.sig = grid.sig;

  /* 没有建议时也要把锁定/特效标记画出来：识别结果先于计算结果呈现 */
  if (S.showHint && moves.length) {
    /* 兜底：万一某条路径漏了过滤，也不能把锁定格画进建议里 */
    const lockedNow = hintLockedGrid(grid);
    const usable = moves.filter((mv) => !touchesLocked(lockedNow, mv.move));
    const top = usable.slice(0, S.topN);
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', String(window.innerWidth));
  svg.setAttribute('height', String(window.innerHeight));
  svg.style.cssText = 'position:absolute;left:0;top:0;overflow:visible';

  for (let i = 0; i < top.length; i++) {
    const mv = top[i];
    const style = RANK_STYLE[i] || RANK_STYLE[2];
    const ra = cellRect(grid, mv.move.a);
    const rb = cellRect(grid, mv.move.b);
    if (!ra || !rb) continue;

    for (const rect of [ra, rb]) {
      const box = document.createElement('div');
      /* 档位：1 细绿框 / 2 粗绿框 / 3 粗框 + 闪烁 */
      const hsm = S.hlStyle || 2;
      const baseW = hsm <= 1 ? 3 : (hsm === 2 ? 4 : 5);
      const bw = Math.max(1, i === 0 ? baseW : baseW - 1);
      const flash = hsm >= 3 && i === 0;
      box.className = 'hbox' + (flash ? ' flash' : '');
      box.style.cssText = [
        'position:absolute',
        'left:' + (rect.left - 1) + 'px',
        'top:' + (rect.top - 1) + 'px',
        'width:' + (rect.width + 2) + 'px',
        'height:' + (rect.height + 2) + 'px',
        'border:' + bw + 'px solid ' + style.color,
        'border-radius:6px',
        /* 深色外圈保证在亮底/金底上也看得清 */
        flash ? '' : 'box-shadow:0 0 0 1px rgba(0,0,0,.75), 0 0 12px ' + style.color + '99',
        i === 0 ? '' : 'opacity:.6'
      ].filter(Boolean).join(';');
      /* 自定义属性要在 cssText 之后设，否则会被整段覆盖掉 */
      if (flash) box.style.setProperty('--hl-c', style.color);
      ovEl.appendChild(box);
    }

    if (i === 0) {
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', String(ra.left + ra.width / 2));
      line.setAttribute('y1', String(ra.top + ra.height / 2));
      line.setAttribute('x2', String(rb.left + rb.width / 2));
      line.setAttribute('y2', String(rb.top + rb.height / 2));
      line.setAttribute('stroke', style.color);
      line.setAttribute('stroke-width', '3');
      line.setAttribute('stroke-dasharray', '5 4');
      line.setAttribute('opacity', '0.9');
      svg.appendChild(line);

      const label = document.createElement('div');
      label.className = 'hlabel';
      const cx = (ra.left + ra.width / 2 + rb.left + rb.width / 2) / 2;
      const cy = (ra.top + ra.height / 2 + rb.top + rb.height / 2) / 2;
      label.style.cssText = 'position:absolute;left:' + cx + 'px;top:' + cy + 'px;transform:translate(-50%,-160%);' +
        'background:#0f1115;border:1px solid ' + style.color + ';color:' + style.color + ';' +
        'padding:2px 7px;border-radius:20px;font:600 11px/1.4 "Segoe UI",system-ui,sans-serif;white-space:nowrap';
      label.textContent = moveStat(mv);
      if (S.hlStyle >= 3) label.classList.add('flash');
      ovEl.appendChild(label);
    }
  }

    ovEl.appendChild(svg);
  }

  /* 把带特效/锁定的格子圈出来并标上字母，方便在面板里对应标注 */
  if (S.showVariants && grid.decor) {
    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.cols; c++) {
        const v = grid.decor[r][c];
        if (v == null) continue;

        const rect = cellRect(grid, [r, c]);
        if (!rect) continue;

        const box = document.createElement('div');
        box.className = 'vbox';
        box.style.cssText = 'position:absolute;pointer-events:none;' +
          'left:' + rect.left + 'px;top:' + rect.top + 'px;' +
          'width:' + rect.width + 'px;height:' + rect.height + 'px;' +
          'border:2px dashed #b98cff;border-radius:6px;opacity:.85';
        ovEl.appendChild(box);

        const tag = document.createElement('div');
        tag.className = 'vtag';
        tag.textContent = String.fromCharCode(97 + (v % 26));
        tag.style.cssText = 'position:absolute;pointer-events:none;' +
          'left:' + (rect.left + 2) + 'px;top:' + (rect.top + 1) + 'px;' +
          'color:#c9a4ff;font:700 11px/1.2 "Segoe UI",system-ui,sans-serif;' +
          'text-shadow:0 0 3px #000,0 0 3px #000';
        ovEl.appendChild(tag);
      }
    }
  }

  /* 手动标记的锁定格（橙色实线框） */
  if (S.manualLocks && S.manualLocks.size) {
    for (const key of S.manualLocks) {
      const parts = String(key).split(',');
      const r = +parts[0], c = +parts[1];
      if (!(r >= 0 && r < grid.rows && c >= 0 && c < grid.cols)) continue;

      const rect = cellRect(grid, [r, c]);
      if (!rect) continue;

      const box = document.createElement('div');
      box.className = 'mbox';
      box.style.cssText = 'position:absolute;pointer-events:none;' +
        'left:' + (rect.left - 2) + 'px;top:' + (rect.top - 2) + 'px;' +
        'width:' + (rect.width + 4) + 'px;height:' + (rect.height + 4) + 'px;' +
        'border:2px solid #ff9f45;border-radius:7px;box-shadow:0 0 8px #ff9f4566';
      ovEl.appendChild(box);
    }
  }

  /* 自动识别出来的锁定格：只画四个角（整框太抢眼，会和绿框抢注意力） */
  if (S.showLocks && S.autoLock && grid.lockBars) {
    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.cols; c++) {
        const bars = (grid.lockBars[r] && grid.lockBars[r][c]) || 0;
        if (bars < 2) continue;

        const rect = cellRect(grid, [r, c]);
        if (!rect) continue;

        const box = document.createElement('div');
        box.className = 'abox';
        box.style.cssText = 'position:absolute;pointer-events:none;' +
          'left:' + (rect.left + 2) + 'px;top:' + (rect.top + 2) + 'px;' +
          'width:' + (rect.width - 4) + 'px;height:' + (rect.height - 4) + 'px;opacity:.95';
        const tickLen = Math.max(7, Math.round(Math.min(rect.width, rect.height) * 0.22));
        const tickW = 2;
        [
          'left:0;top:0;border-left:' + tickW + 'px solid #ffb74d;border-top:' + tickW + 'px solid #ffb74d',
          'right:0;top:0;border-right:' + tickW + 'px solid #ffb74d;border-top:' + tickW + 'px solid #ffb74d',
          'left:0;bottom:0;border-left:' + tickW + 'px solid #ffb74d;border-bottom:' + tickW + 'px solid #ffb74d',
          'right:0;bottom:0;border-right:' + tickW + 'px solid #ffb74d;border-bottom:' + tickW + 'px solid #ffb74d'
        ].forEach(function (css) {
          const d = document.createElement('div');
          d.className = 'atick';
          d.style.cssText = 'position:absolute;pointer-events:none;width:' + tickLen + 'px;height:' + tickLen + 'px;' + css;
          box.appendChild(d);
        });
        ovEl.appendChild(box);
      }
    }
  }
}
function redrawHint() {
  if (S.rafPending) return;
  S.rafPending = true;
  requestAnimationFrame(() => {
    S.rafPending = false;
    if (S.lastGrid && S.lastMoves) drawHint(S.lastGrid, S.lastMoves);
  });
}

/* ---------------- 计算 ---------------- */

/* 特殊块配置：按图标 key 持久化，字母只是显示用的标签 */
const SPECIAL_KEY = 'vault.specials';

const SPECIAL_KINDS = [
  ['', '普通'],
  ['row', '横向整行'],
  ['col', '竖向整列'],
  ['cross', '十字'],
  ['area3', '3×3 范围'],
  ['all', '同色全消'],
  ['whole', '全盘清除'],
  ['lock', '锁定（不能换，同款消一次才解开）']
];

function loadSpecials() {
  try {
    const raw = JSON.parse(localStorage.getItem(SPECIAL_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) { return {}; }
}

/*
 * 从命名里猜特殊块的用途。
 * 线索只可能来自 class / 属性 / 伪元素 content / 图标文件名，
 * 所以猜得到就自动用，猜不到才需要人工标一次。
 */
function guessKind(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return '';

  if (/(rainbow|color.?bomb|all.?clear|same.?color)/.test(s)) return 'all';
  if (/(bomb|explode|blast|boom|area3|radius|3x3)/.test(s)) return 'area3';
  if (/(\brow\b|horizontal|\bh.?clear\b)/.test(s)) return 'row';
  if (/(\bcol(umn)?\b|vertical|\bv.?clear\b)/.test(s)) return 'col';
  return '';
}

/*
 * 名字像"锁"只用来提示，不自动生效：
 * 猜错会把一个本来能动的格子当成死角，反而漏掉好棋。
 * 真锁的格子请用「标记锁定格」点一下。
 */
function looksLocked(text) {
  return /(lock|padlock|jail|prison|handcuff|barrier|chain)/.test(String(text || '').toLowerCase());
}

/* 用户没手动设过时，用自动猜出来的 */
function effectiveKind(variant) {
  if (!variant) return '';
  if (Object.prototype.hasOwnProperty.call(S.specials, variant.key)) {
    return S.specials[variant.key] || '';
  }
  if (S.guessOn) {
    return guessKind(variant.decor + ' ' + variant.item);
  }
  return '';
}

/*
 * 整盘识别结果合并成一行日志。
 * 以前是逐个变体写一行，而变体的样式指纹在动画里会抖，于是一关刷出十几行
 * 「自动识别：a = 3×3 范围」。现在按"认出来的组合"去重：组合不变就不写。
 */
function noteKinds(g, variants) {
  if (typeof stateUsable === 'function' && stateUsable()) return;   // 内部状态已读通就不刷
  const kinds = [];
  const locks = [];
  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    const letter = String.fromCharCode(97 + (v.id % 26));
    const k = effectiveKind(v);
    if (k) {
      const label = (SPECIAL_KINDS.find((x) => x[0] === k) || [k, k])[1];
      kinds.push(letter + '=' + label);
    } else if (looksLocked(v.decor + ' ' + v.item)) {
      locks.push(letter);
    }
  }
  const sig = kinds.join(',') + '#' + locks.join(',');
  if (sig === S.lastKindSig) return;
  /*
   * 变体集合每帧都在增减（样式指纹在动画里抖），只按 sig 去重还是会刷：
   * a,b,c → a,b,d → a,b,c 每次都算"变了"。再加一道时间窗——识别行 3 秒一条、
   * 猜锁行 8 秒一条，够说明"识别在工作"，又不至于把真机日志淹掉。
   */
  const now = Date.now();
  const gapMs = kinds.length ? 3000 : 8000;
  if (now - (S.lastKindAt || 0) < gapMs) return;
  S.lastKindSig = sig;
  S.lastKindAt = now;
  if (kinds.length) log('自动识别：' + kinds.length + ' 个（' + kinds.join('、') + '）');
  if (locks.length) {
    log('疑似锁定块：' + locks.join('、') +
      '，要按锁定算请在下拉里选「锁定」，或直接点「标记锁定格」', true);
  }
}

function isAutoKind(variant) {
  return !!variant && !Object.prototype.hasOwnProperty.call(S.specials, variant.key);
}

/* 用户在下拉里明确选过的类型。猜测出来的不算 —— 见 buildLocked 的说明 */
function explicitKind(variant) {
  if (!variant) return '';
  return Object.prototype.hasOwnProperty.call(S.specials, variant.key)
    ? (S.specials[variant.key] || '')
    : '';
}

function saveSpecials() {
  try { localStorage.setItem(SPECIAL_KEY, JSON.stringify(S.specials)); } catch (e) { /* 忽略 */ }
}

/* 锁定格：只认用户明确设定的「锁定」变体 */
function buildLocked(g) {
  if (!g || !g.variants || !g.variants.length) return null;

  const ids = new Set();
  for (const v of g.variants) {
    /*
     * 只认显式设定（下拉里选过「锁定」）。
     * 之前这里用 effectiveKind，于是"样式猜测成锁定"也会把整个变体的每一格
     * 都锁死，touchesLocked 就把它过滤掉 —— 手机上一个道具样式被误猜一次，
     * 整盘可选的手就被砍掉一大片，自动点击直接不出手。
     * 猜测只用来在面板上提示「疑似锁定」，绝不参与能不能消的判断。
     */
    if (explicitKind(v) === 'lock') ids.add(v.id);
  }
  if (!ids.size) return null;

  let any = false;
  const grid = g.board.map((row, r) => row.map((t, c) => {
    const v = g.decor[r][c];
    const hit = v != null && ids.has(v);
    if (hit) any = true;
    return hit;
  }));

  return any ? grid : null;
}

/* 手动标记的锁定格（不依赖识别，点一下就生效） */
function buildManualLocked(g) {
  if (!g || !S.manualLocks.size) return null;

  let any = false;
  const grid = g.board.map((row, r) => row.map((t, c) => {
    const hit = S.manualLocks.has(r + ',' + c);
    if (hit) any = true;
    return hit;
  }));

  return any ? grid : null;
}

/* 识别到的锁定格（格子上有红色竖线：两根 → 锁定） */
function buildAutoLocked(g) {
  if (!S.autoLock || !g || !g.lockBars) return null;

  let any = false;
  const grid = g.lockBars.map((row) => row.map((n) => {
    const hit = (n || 0) >= 2;
    if (hit) any = true;
    return hit;
  }));

  return any ? grid : null;
}

/* 引擎里每格的 lock 值 → 布尔网格（这一盘一个锁都没有时也要能拿到"全是 false"） */
function engineLockGrid(g) {
  const eng = g && g.stateBoard && g.stateBoard.engine;
  const cells = eng && eng.raw && eng.raw.cells;
  if (!cells || !cells.length || cells.length !== g.rows * g.cols) return null;
  /* 竖屏方向（画面 12 行 × 8 列）时引擎 cells 和我们画面的行列是转置关系，
     按行优先硬套会整盘错位，宁可不自动清标记 */
  if (g.stateBoard && g.stateBoard.orient === 'transposed') return null;

  const grid = [];
  for (let r = 0; r < g.rows; r++) {
    const row = [];
    for (let c = 0; c < g.cols; c++) {
      const cell = cells[r * g.cols + c];
      const v = cell ? cell.lock : 0;
      row.push(!!(v === true || v === 1 || v === '1' || v === 'true'));
    }
    grid.push(row);
  }
  return grid;
}

/* 内部状态说某格已经解锁了，人工标的那格就该自动失效 —— 否则玩家会一直以为它不能动 */
function reconcileManualLocks(g) {
  if (!g || !S.manualLocks || !S.manualLocks.size) return 0;
  const locked = engineLockGrid(g);
  if (!locked) return 0;

  let n = 0;
  for (const key of Array.from(S.manualLocks)) {
    const parts = key.split(',');
    const r = Number(parts[0]);
    const c = Number(parts[1]);
    const row = locked[r];
    const stillLocked = !!(row && row[c]);
    if (!stillLocked) { S.manualLocks.delete(key); n++; }
  }
  if (n) log('锁定块 ' + n + ' 格已经解开（引擎里 lock=0），手动标记自动清掉了');
  return n;
}

function mergeLocked(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a.map((row, r) => row.map((v, c) => !!(v || b[r][c])));
}

/*
 * 当前该按锁定处理（= 会拦掉这一手）的格子：三种显式信号 + 去抖后的红条。
 * 下拉里猜出来的「疑似锁定」不进门禁（猜测会整片砍掉可选的手，自动点击直接不出手）；
 * 红条必须连续两次读盘都判定为锁才进门禁（见 readBoard 里的去抖）。
 */
function hintLockedGrid(grid) {
  if (!grid) return null;
  const base = mergeLocked(mergeLocked(buildLocked(grid), buildAutoLocked(grid)), buildManualLocked(grid));
  const stIn = grid.stateBoard ? stateSolveInput(grid) : null;
  return stIn && stIn.locked ? mergeLocked(base, stIn.locked) : base;
}

/* 这一手是不是碰了锁定格：碰了就不该提示，游戏会拒绝这次交换 */
function touchesLocked(grid, move) {
  if (!grid || !move) return false;
  const a = move.a, b = move.b;
  const hit = (p) => !!(p && grid[p[0]] && grid[p[0]][p[1]]);
  return hit(a) || hit(b);
}

/* 数一张 true/false 网格里有多少个 true */
function countTruthy(grid) {
  if (!grid) return 0;
  let n = 0;
  for (const row of grid) for (const v of row) if (v) n++;
  return n;
}

function solveOpts(g) {
  const specials = {};
  if (g && g.variants) {
    for (const v of g.variants) {
      const kind = effectiveKind(v);
      if (kind && kind !== 'lock') specials[v.id] = kind;
    }
  }

  /* 内部状态认出来的用途最准，优先于看样式 */
  let stateDecor = null;
  const stIn = g && g.stateBoard ? stateSolveInput(g) : null;
  if (stIn && stIn.decor) {
    stateDecor = stIn.decor;
    for (const code in stIn.specials) specials[code] = stIn.specials[code];
  }

  const o = { specials: specials };
  if (stateDecor) o.decor = stateDecor;
  else if (g && g.decor && Object.keys(specials).length) o.decor = g.decor;

  const locked = hintLockedGrid(g);
  if (locked) o.locked = locked;

  /* 用自己采到的实测概率替代 0.5 的默认估值 */
  const chance = typeof spawnChanceTable === 'function' ? spawnChanceTable() : null;
  if (chance) o.spawnChance = chance;

  if (S.targetType >= 0) { o.weight = {}; o.weight[S.targetType] = 5; }
  /* 期望分按真实得分自动校正：模型说 1191 分、实际每手 175 分，不校正排序就没意义 */
  o.scale = expectedScale();
  /*
   * 再套一层"实测上限"：首消格数 × 每格实测分 × 特效溢价 + 解锁定值。
   * 期望分超过它就把期望压下来 —— 模拟连锁吹起来的那部分不该进排序。
   */
  o.capPerCell = measuredPerCell();
  o.capPremium = measuredSpawnPremium();
  o.capLock = measuredLockValue();
  /* 实测对照判定排序反了之后，真的切到以确定分为主（不是只在日志里说一句） */
  if (S.certainOnly) o.certainOnly = true;
  return o;
}

/*
 * 模型虚高倍率：拿已经采到的「模型预期 vs 实测得分」现算 k = Σ实测 / Σ预期。
 * 不写死常量——真机样本自己会收敛；样本不够就返回 1（等于不校正）。
 * 只允许 0.25 ~ 1.20：下限不给到 0.10 —— 缩到 1/10 时「期望分」在 rank 里几乎为 0，
 * 排序就彻底退化成只看本手确定分，连消与特效的价值全被丢掉（那是另一种坏）。
 * 0.25 保底，模拟仍占约 8% 权重，方向对不对由「建议手对照」继续盯。
 */
function expectedScale() {
  if (typeof SCORE_SAMPLE !== 'object' || !SCORE_SAMPLE || !SCORE_SAMPLE.rows) return 1;
  let sumA = 0;
  let sumM = 0;
  let n = 0;
  for (const ev of SCORE_SAMPLE.rows) {
    if (!ev || !isFinite(ev.model) || !isFinite(ev.dScore)) continue;
    if (ev.model < 40) continue;          /* 预期太小的样本没有区分度 */
    sumA += Math.max(0, ev.dScore);
    sumM += ev.model;
    n++;
  }
  if (n < 8 || sumM <= 0) return 1;
  const k = sumA / sumM;
  S.modelK = +k.toFixed(3);
  return Math.max(0.25, Math.min(1.20, S.modelK));
}

/*
 * 实测「每格几分」：Σ加分 / Σ变格。
 * 这是唯一能压住模拟连锁的硬数字 —— 2026-12-06 第三关实测 12.6 分/格，
 * 而模型给那一手报 2641 分（首消报 117 格，盘面只有 96 格）。
 * 样本不够返回 null（等于不校正），别拿两三条样本就改排序。
 */
function measuredPerCell() {
  if (typeof SCORE_SAMPLE !== 'object' || !SCORE_SAMPLE || !SCORE_SAMPLE.rows) return null;
  let sumS = 0;
  let sumC = 0;
  let n = 0;
  for (const ev of SCORE_SAMPLE.rows) {
    if (!ev || !isFinite(ev.dScore) || !isFinite(ev.changed)) continue;
    if (ev.changed < 3) continue;
    sumS += Math.max(0, ev.dScore);
    sumC += ev.changed;
    n++;
  }
  if (n < 10 || sumC <= 0) return null;
  const v = sumS / sumC;
  return Math.max(2, Math.min(40, v));
}

/* 实测「造出特效那一手值几倍」：样本不够就用 2.5（历史实测 2.48） */
function measuredSpawnPremium() {
  if (typeof SCORE_SAMPLE !== 'object' || !SCORE_SAMPLE || !SCORE_SAMPLE.rows) return 2.5;
  let spN = 0;
  let spS = 0;
  let plN = 0;
  let plS = 0;
  for (const ev of SCORE_SAMPLE.rows) {
    if (!ev || !isFinite(ev.dScore)) continue;
    if (ev.spNet > 0) { spN++; spS += ev.dScore; } else { plN++; plS += ev.dScore; }
  }
  if (spN < 3 || plN < 3 || plS <= 0) return 2.5;
  return Math.max(1.2, Math.min(4, (spS / spN) / (plS / plN)));
}

/* 实测「解一手锁值几分」：样本不够就用 800（历史实测一手 1450，含连锁） */
function measuredLockValue() {
  if (typeof SCORE_SAMPLE !== 'object' || !SCORE_SAMPLE || !SCORE_SAMPLE.rows) return 800;
  let n = 0;
  let s = 0;
  for (const ev of SCORE_SAMPLE.rows) {
    if (!ev || !isFinite(ev.dScore) || !(ev.lockNet > 0)) continue;
    n++;
    s += Math.max(0, ev.dScore);
  }
  if (!n) return 800;
  return Math.max(200, Math.min(3000, s / n));
}

/*
 * 实测对照自动校准：模型预期高的那批真实得分反而更低（比值 < 0.9）时，
 * 说明排序方向是反的 —— 光调 k（整体缩放）救不了反相关，必须换成确定分主导。
 * 只在样本 ≥6 条时动手，且切一次就不再回切（来回切会让框乱跳）。
 */
function autoTuneFromSamples() {
  if (typeof modelCorr !== 'function') return null;
  const co = modelCorr();
  S.lastCorr = co;
  if (S.certainOnly || !co || co.n < 6) return co;
  if (co.ratio > 0 && co.ratio < 0.9) {
    S.certainOnly = true;
    log('实测对照：预期高的那批平均 ' + co.hiScore + ' 分 vs 预期低的 ' + co.loScore +
      ' 分（比值 ' + co.ratio + '，' + co.n + ' 条）——排序方向是反的，已切到以确定分为主', true);
  }
  return co;
}

/*
 * 用棋盘内容做种子的随机数：同一局面永远算出同一个建议，
 * 避免每次刷新在分数接近的两手之间来回跳。
 */
function boardRng(board) {
  let h = 2166136261 >>> 0;
  for (const row of board) {
    for (const t of row) {
      h = Math.imul(h ^ ((t | 0) + 2), 16777619) >>> 0;
    }
  }
  return function () {
    h = (h + 0x6d2b79f5) >>> 0;
    let r = Math.imul(h ^ (h >>> 15), 1 | h);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function compute(grid) {
  if (!S.vaultEnabled) {
    clearHint();
    S.detected = false;
    setStatus();
    return null;
  }

  const g = grid || readBoard();
  if (!g.ok) {
    clearHint();
    S.detected = false;
    /* 把失败原因写出来，截图就能定位问题 */
    if (els.hintLine) {
      els.hintLine.textContent = '未识别：' + (g.reason || '未知原因');
      els.hintLine.className = 'hint warn';
    }
    setStatus();
    return null;
  }

  S.detected = true;

  /* 顺手捞一把框架挂在格子上的内部状态：拿不到就算了，成本可忽略 */
  try {
    g.stateBoard = tryStateBoard(g);
    STATE_OK = !!(g.stateBoard && g.stateBoard.coverage >= 0.6);
    if (!STATE_OK) STATE_DIMS = null;
    /* 点了开始、遮罩消失之后盘面就稳定了，这里自动开读，不需要任何按钮 */
    if (STATE_OK && !S.autoReadLogged) {
      S.autoReadLogged = true;
      log('自动读到棋盘 ' + g.rows + 'x' + g.cols + '（第 ' + (g.stateBoard.engine ? g.stateBoard.engine.moves : 0) +
        ' 步），开始采样——不用点任何按钮');
      try {
        if (typeof dumpCfg === 'function') log(dumpCfg(g.stateBoard.engine || STATE_ENGINE));
        if (typeof hudTexts === 'function') log(hudTexts());
      } catch (e) { /* dump 失败不影响打牌 */ }
      scheduleSelfCheck('刚进关卡');
    }
  } catch (e) {
    g.stateBoard = null;
    STATE_OK = false;
    STATE_DIMS = null;
  }
  /* 读到了内部状态就以它为真：玩家手工标的格子如果引擎说已解锁，标记自动作废 */
  if (STATE_OK) reconcileManualLocks(g);

  /*
   * 几何和引擎尺寸不一致（典型：手机上把 12 列切成 13 列）时，必须把几何标记成脏的。
   * 否则 measure() 的缓存会让错误尺寸一直用下去 —— 结果就是网格错位、
   * 状态覆盖率 0%、特效采样永远是 0 次事件。
   */
  try {
    const tiles = GEO && GEO.rects ? GEO.rects.length : 0;
    const ed = (typeof engineDims === 'function') ? engineDims(tiles) : null;
    if (ed && (ed.rows !== g.rows || ed.cols !== g.cols)) {
      STATE_DIMS = { rows: ed.rows, cols: ed.cols };
      GEO.dirty = true;
      if (!S.dimsFixed) {
        S.dimsFixed = true;
        log('按引擎尺寸重切棋盘：' + g.rows + 'x' + g.cols + ' → ' + ed.rows + 'x' + ed.cols);
      }
    }
  } catch (e) { /* 拿不到引擎尺寸就算了 */ }

  /*
   * 换关（尺寸变了）就清掉手动标记，避免标记错位到新棋盘。
   * 但手机端点阵偶尔把 12 列切成 13 列，一抖就清空标记太粗暴：
   * 新尺寸要连续两帧都出现，才认定真的换关了。
   */
  const shape = g.rows + 'x' + g.cols;
  if (S.shape && S.shape !== shape) {
    if (S.shapeNext === shape) S.shapeHits = (S.shapeHits || 1) + 1;
    else { S.shapeNext = shape; S.shapeHits = 1; }
  } else {
    S.shapeNext = shape;
    S.shapeHits = 0;
  }

  if (S.shape && S.shape !== shape && (S.shapeHits || 0) >= 2) {
    S.manualLocks.clear();
    log('棋盘尺寸变化 ' + S.shape + ' → ' + shape + '，已清空手动锁定标记');
    if (typeof SPAWN === 'object' && SPAWN && SPAWN.events) {
      log('换关前统计：\n' + spawnReport());
      S.reportedEvents = SPAWN.events;
      S.lastSpawnLog = Date.now();
    }
    if (typeof SCORE_SAMPLE === 'object' && SCORE_SAMPLE && SCORE_SAMPLE.events) {
      log('这一关的真实得分：\n' + scoreReport());
      S.reportedScore = SCORE_SAMPLE.events;
      S.lastScoreLog = Date.now();
    }
    S.shape = shape;
    /* 换关了：读数抖动的计数按关算，别跨关累加 */
    S.dimFlaps = 0;
    S.shapeHits = 0;
  } else if (!S.shape) {
    S.shape = shape;
  }

  /* 自动采样：只读 cells 数"哪种消除出了特效"，全程不需要点按钮 */
  try {
    if (typeof sampleFrame === 'function' && S.autoSample !== false) sampleFrame(g);
    /*
     * 把"上一帧画出去的建议"挂到 g 上再记账：这样样本里就能写清
     * "模型预测这手 114 分、实际得了 640 分"，才能检验排序本身准不准。
     * 注意此刻 S.lastMoves 还是上一块棋盘的结论（新建议在后面才算）。
     */
    if (S.lastMoves && S.lastMoves.length && S.lastMoves[0].expected != null) {
      g.suggestPrev = {
        expected: S.lastMoves[0].expected,
        /* 第一层清格：和实测"这一步变了几格"同口径（avgCleared 是三层累计，动辄 100+ 格） */
        cells: Math.round(S.lastMoves[0].firstCleared || 0),
        label: rcLabel(S.lastMoves[0].move.a),
        /* 算这一手时的盘面格数：事后盘面可能已经变了，判"首消 > 盘面"必须用这个 */
        area: isFinite(S.lastMoves[0].area) ? S.lastMoves[0].area : (g.rows * g.cols),
        rows: g.rows,
        cols: g.cols,
        impossible: !!S.lastMoves[0].impossible
      };
    }
    /* 真实得分：每帧对一次 engine.score，攒了样本就能反解计分公式 */
    if (typeof sampleScore === 'function' && S.autoSample !== false) sampleScore(g);
    /* 攒够了就自动往日志里写一份，用户一关结束直接「复制日志」即可 */
    if (typeof SPAWN === 'object' && SPAWN && SPAWN.events && SPAWN.events !== S.reportedEvents &&
        Date.now() - (S.lastSpawnLog || 0) > 60000) {
      S.lastSpawnLog = Date.now();
      S.reportedEvents = SPAWN.events;
      log('特效采样（自动统计）：\n' + spawnReport());
      renderSpawnLine();
    }
    /* 真实得分报告：和特效采样同频，另外一关结束（尺寸变化）也会写 */
    if (typeof SCORE_SAMPLE === 'object' && SCORE_SAMPLE && SCORE_SAMPLE.events &&
        SCORE_SAMPLE.events !== S.reportedScore &&
        Date.now() - (S.lastScoreLog || 0) > 60000) {
      S.lastScoreLog = Date.now();
      S.reportedScore = SCORE_SAMPLE.events;
      log('真实得分采样：\n' + scoreReport());
      autoTuneFromSamples();
    }
  } catch (e) { /* 采样失败不影响提示 */ }

  try {
    if (typeof SPAWN === 'object' && SPAWN) {
      SPAWN.diag = {
        cov: g.stateBoard ? Math.round(g.stateBoard.coverage * 100) : 0,
        rows: g.rows, cols: g.cols
      };
    }
  } catch (e) { /* 忽略 */ }

  /*
   * 换关识别：nid 不是关卡号（实测它每消一次就 +1，是"下一颗棋子的编号"），
   * 唯一靠得住的信号是分数回落——新一关从 0 重新计分。
   * 分数回落时才写关末小结，顺便清掉手动标记。
   */
  try {
    const eng = (typeof STATE_ENGINE === 'object' && STATE_ENGINE) ? STATE_ENGINE : null;
    const sc = eng && typeof eng.score === 'number' ? eng.score : null;
    if (sc != null) {
      if (S.engineScore != null && sc < S.engineScore) {
        if (Date.now() - (S.selfCheckAt || 0) > 60000) scheduleSelfCheck('新一关开始');
        log('这一关结束（得分 ' + S.engineScore + ' → ' + sc + '）：\n' +
          (typeof spawnReport === 'function' ? spawnReport() : '') + '\n' +
          (typeof scoreReport === 'function' ? scoreReport() : ''));
        autoTuneFromSamples();
        S.manualLocks.clear();
        if (typeof SPAWN === 'object' && SPAWN) { S.reportedEvents = SPAWN.events; S.lastSpawnLog = Date.now(); }
        if (typeof SCORE_SAMPLE === 'object' && SCORE_SAMPLE) {
          S.reportedScore = SCORE_SAMPLE.events;
          S.lastScoreLog = Date.now();
        }
        S.dimsFixed = false;
      }
      S.engineScore = sc;
    }
  } catch (e) { /* 拿不到分数就算了 */ }

  /* 建立"元素 → 坐标"索引，标记模式点格子时用 */
  S.cellIndex = new Map();
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const el = g.cells[r][c];
      if (el) S.cellIndex.set(el, [r, c]);
    }
  }

  /*
   * 求解分三段，顺序就是需求里的优先级：
   *   1) 识别：类型、特效、锁定格 —— 只有毫秒级，先把标记和面板文字摆出来
   *   2) 快解：少量采样立刻给一手能用的建议，别让人干等
   *   3) 精算：连消期望分重排，算完覆盖（棋盘若已变则丢弃）
   */
  S.gen = (S.gen || 0) + 1;
  const gen = S.gen;
  const opts = Object.assign({ topN: S.wideTop || 5 }, solveOpts(g));

  /* --- 阶段 1：识别 --- */
  const tRec = performance.now();
  drawHint(g, []);           /* 先画锁定 / 特效标记 */
  renderRecognition(g);      /* 面板先说明"认出了什么" */
  S.recMs = performance.now() - tRec;
  setStatus();

  /* --- 阶段 2：快解 --- */
  const t0 = performance.now();
  /*
   * "本手清最多"不需要蒙特卡洛：确定性结算一遍就够，也最快。
   * 手机上感觉慢的时候，切到这一档最省时间。
   */
  const quickOpts = Object.assign({
    candidates: S.fastCandidates,
    sims: S.fastSims,
    simDepth: S.simDepth,
    rng: boardRng(solveBoard(g)),
    keepPriorities: true
  }, opts);
  const quick = (S.prefMode === 'count')
    ? M.listMoves(solveBoard(g), quickOpts)
    : M.rankMoves(solveBoard(g), quickOpts);
  const key = boardKey(g);
  S.curKey = key;
  const moves = steadyMoves(preferSort(quick), key);
  S.quickMs = performance.now() - t0;

  S.lastGrid = g;
  S.lastMoves = moves;
  if (moves.length) S.shownMove = moves[0].move;
  noteTopBias(moves, g.rows);
  noteImpossible(moves, g);
  drawHint(g, moves);
  renderPanel(g, moves);
  setStatus();
  paintPerf();

  /* --- 阶段 3：精算（异步，不卡画面） --- */
  scheduleRefine(g, gen, opts);

  return { grid: g, moves };
}

/* 把"识别到了什么"写出来：尺寸、道具数、锁定数、特效数 */
function noteImpossible(moves, g) {
  if (!moves || !moves.length || !g || !g.rows || !g.cols) return false;
  const area = g.rows * g.cols;
  let n = 0;
  let worst = null;
  for (const mv of moves) {
    if (!mv || !mv.impossible) continue;
    n++;
    if (!worst || (mv.impossibleBy || 0) > (worst.impossibleBy || 0)) worst = mv;
  }
  if (!n) return false;
  if (S.impossibleNotes >= 3) return true;
  S.impossibleNotes = (S.impossibleNotes || 0) + 1;
  log('模拟把一手算成清了 ' + (Math.round(worst.firstCleared || 0) + (worst.impossibleBy || 0)) +
    ' 格，可盘面只有 ' + g.rows + '×' + g.cols + ' = ' + area + ' 格（' + n + ' 手都这样）——' +
    '按 ' + area + ' 格封顶，这些手排到最后。盘面读数：' + g.rows + '×' + g.cols +
    '（认出 ' + (g.dims ? g.dims.tileN : '?') + ' 个格子，聚类原始切出 ' +
    (g.dims ? (g.dims.rawRows + '×' + g.dims.rawCols) : '?') + '，修正 ' +
    (g.dims && g.dims.fixedBy ? g.dims.fixedBy : '无') +
    '）——如果每关都这样，多半是列数读少/读多了', true);
  return true;
}
function noteTopBias(moves, rows) {
  if (!moves || !moves.length || !(rows > 0)) return 0;
  const top = moves.slice(0, 3);
  let sum = 0;
  for (const mv of top) sum += Math.min(mv.move.a[0], mv.move.b[0]);
  const avg = sum / top.length;
  if (avg < rows * 0.35) S.biasN = (S.biasN || 0) + 1;
  else S.biasN = 0;
  if (S.biasN >= 5 && !S.biasNoted) {
    S.biasNoted = true;
    S.certainOnly = true;      /* 真的换排序：往后每手都以确定分为主 */
    log('建议连续 5 次压在棋盘上部（前三手平均在第 ' + (avg + 1).toFixed(1) + ' 行 / 共 ' + rows +
      ' 行），排序被上方的模拟连锁带偏了；已切到以确定分为主（下一步起，排序真的换了）', true);
  }
  return avg;
}

function renderRecognition(g) {
  const kindN = countTruthy(buildLocked(g));
  const autoN = countTruthy(buildAutoLocked(g));
  const manualN = countTruthy(buildManualLocked(g));
  const parts = [];
  if (autoN) parts.push('自动 ' + autoN);
  if (manualN) parts.push('手动 ' + manualN);
  if (kindN) parts.push('标注 ' + kindN);

  const spN = (g.variants || []).length;
  const lockNote = parts.length ? ' · ' + parts.join(' + ') + ' 个锁定' : '';
  const stPct = g.stateBoard ? Math.round(g.stateBoard.coverage * 100) : 0;
  const stNote = stPct >= 60 ? ' · 状态 ' + stPct + '%' : '';
  if (els.statePct) els.statePct.textContent = stPct ? stPct + '%' : '';
  if (els.hintLine) {
    els.hintLine.textContent = g.rows + ' × ' + g.cols + ' · ' + g.types + ' 种道具' + lockNote +
      (spN ? ' · 特效 ' + spN + ' 种' : '') + stNote;
    els.hintLine.className = 'hint';
  }
  renderSpecials(g);
  renderSpawnLine();
}

/* 采样进度：面板上一行就能看出"哪种消除出特效的概率"学到哪了 */
function renderSpawnLine() {
  if (!els.spawnLine) return;
  if (S.autoSample === false) { els.spawnLine.textContent = '采样：已关闭'; return; }
  if (typeof SPAWN === 'undefined' || !SPAWN || !SPAWN.events) {
    els.spawnLine.textContent = '采样：等棋盘稳定后自动开始（不需要点按钮）';
    return;
  }
  const parts = [];
  for (const shape of ['four', 'five', 'cross']) {
    const r = SPAWN.byShape[shape];
    if (!r || !r.total) continue;
    parts.push((SPAWN_LABEL[shape] || shape) + ' ' + r.spawn + '/' + r.total + ' = ' +
      Math.round((r.spawn / r.total) * 100) + '%');
  }
  els.spawnLine.textContent = '采样 ' + SPAWN.events + ' 次消除：' + (parts.join(' · ') || '样本积累中');
}

function paintPerf() {
  if (!els.perf) return;
  els.perf.textContent = '识别 ' + (S.recMs || 0).toFixed(2) + 'ms · 快解 ' + (S.quickMs || 0).toFixed(2) +
    'ms · 精算 ' + (S.calcMs == null ? '—' : S.calcMs.toFixed(2) + 'ms');
}

/*
 * 建议迟滞：新首选和上一帧那手分数几乎一样时，让框保持不动。
 * 手机上每 200ms 换个位置，人根本来不及点（实测反馈"绿框一直在换"）。
 */
function sameMove(a, b) {
  if (!a || !b) return false;
  const f = (x, y) => x[0] === y[0] && x[1] === y[1];
  return (f(a.a, b.a) && f(a.b, b.b)) || (f(a.a, b.b) && f(a.b, b.a));
}

/*
 * 棋盘指纹：优先用引擎的 t 网格（真值、不抖），没有再用 DOM 的 board。
 * 只为了回答一个问题——"屏幕上的建议是不是还属于这块棋盘"。
 */
function boardKey(g) {
  if (!g) return '';
  const sb = g.stateBoard;
  const src = (sb && sb.board && sb.board.length) ? sb.board : g.board;
  if (!src || !src.length) return '';
  return src.map((row) => row.join(',')).join('|');
}

/*
 * 求解用哪块棋盘：有引擎真值就用引擎的——DOM 在下落/补牌动画期间会读到旧图，
 * 那样算出来的"能消"换到真盘上就消不掉（朋友反馈过"推荐不能消的格子"）。
 */
function solveBoard(g) {
  const sb = g && g.stateBoard;
  if (sb && sb.board && sb.board.length && sb.coverage >= 0.6) return sb.board;
  return g ? g.board : null;
}

/*
 * 建议不能来回跳（真机实测：朋友根本点不准，绿框一会一个）。
 * 规则：
 *   - 同一块棋盘上，一旦画出去就不再换（快解先给一手，精算只更新数字，不改位置）；
 *   - 只有棋盘真的变了（玩家走了一手），才允许换新建议；
 *   - 跨棋盘时也做一次 5% 迟滞，免得为一点点分差闪一下。
 */
/*
 * 排序偏好：两种玩法都留着，让玩家自己选。
 *   score —— 按期望总分排（默认，模型认为单位时间得分最高）
 *   combo —— 按连消层数排（有人就认"连得多"这一条，宁可单步少清几格）
 * 同一套候选，只是排序键不同；切换时会清掉提示锁定，立刻重排。
 */
function preferSort(moves) {
  if (!moves || moves.length < 2) return moves;
  if ((S.prefMode || 'score') === 'count') {
    /* 旧版行为：本手清得最多排第一，完全不看连消 */
    const arr0 = moves.slice();
    arr0.sort((a, b) => ((b.cleared || 0) - (a.cleared || 0)) ||
      ((b.triggered || 0) - (a.triggered || 0)) ||
      ((b.unlocked || 0) - (a.unlocked || 0)) ||
      ((b.rank || 0) - (a.rank || 0)));
    return arr0;
  }
  if ((S.prefMode || 'score') !== 'combo') return moves;
  /*
   * 连消优先不能只按层数排：那样会专挑"连得多但清得少"的手，
   * 真机实测（朋友 2026-12-03 的第五关）出现了单步只涨 30 分还连 4 层的情况。
   * 改成"期望分 × 连消奖励"：每多一层加 35%，既偏向连消，又不放弃分数。
   */
  const boost = typeof S.comboBoost === 'number' ? S.comboBoost : 0.35;
  const key = (m) => {
    const e = (m.expected != null && isFinite(m.expected)) ? Math.max(0, m.expected) : 0;
    const c = Math.max(1, m.avgCascades || 1);
    return e * (1 + boost * (c - 1));
  };
  const arr = moves.slice();
  arr.sort((a, b) => (key(b) - key(a)) || ((b.expected || 0) - (a.expected || 0)));
  return arr;
}

function steadyMoves(moves, key) {
  if (!moves || !moves.length) return moves;

  const prev = S.hintMove;
  const sameBoard = !!key && key === S.hintKey;
  let pick = moves[0];

  if (prev) {
    const keep = moves.find((m) => sameMove(m.move, prev));
    if (sameBoard && keep) {
      pick = keep;
    } else if (keep && typeof keep.expected === 'number' && typeof moves[0].expected === 'number' &&
        moves[0].expected > 0 && keep.expected >= moves[0].expected * 0.95) {
      pick = keep;
    }
  }

  S.hintKey = key || '';
  S.hintMove = pick.move;
  return [pick].concat(moves.filter((m) => m !== pick));
}

function scheduleRefine(g, gen, opts) {
  if (S.refineTimer) clearTimeout(S.refineTimer);
  if (S.refineOff) return;
  if (S.prefMode === 'count') return;   /* 旧版模式是确定性的，不用再精算一遍 */
  /*
   * 延后一点再精算：棋盘这一瞬间多半还在下落/补牌，
   * 等它稳下来算一次，比每帧都跑一遍省得多（朋友反馈"比正式版慢"主要来自这里）。
   */
  S.refineTimer = setTimeout(() => {
    S.refineTimer = null;
    refineNow(g, gen, opts);
  }, 180);
}

/* 按上一次精算的耗时自适应采样量：始终把单次压在几十毫秒内；慢机器干脆只跑快解 */
function pickSims() {
  const last = S.calcMs;
  if (last != null) {
    if (last > 90) S.refineOff = true;          /* 太慢就别精算了，快解建议已经够用 */
    else if (last > 45 && S.sims > 8) S.sims = Math.max(8, Math.floor(S.sims / 2));
    else if (last < 12 && S.sims < 24) S.sims = Math.min(24, S.sims + 4);
  }
  return S.sims;
}

function refineNow(g, gen, opts) {
  if (gen !== S.gen || !S.vaultEnabled) return null;

  const t = performance.now();
  const moves = M.rankMoves(solveBoard(g), Object.assign({
    candidates: S.candidates,
    sims: pickSims(),
    simDepth: S.simDepth,
    rng: boardRng(solveBoard(g)),
    keepPriorities: true
  }, opts));
  const ms = performance.now() - t;
  S.calcMs = ms;

  /* 慢机器：精算超过 90ms 就永久降级成"只跑快解"，并在日志里说一声 */
  if (ms > 90 && !S.notedSlow) {
    S.notedSlow = true;
    log('精算一次用了 ' + Math.round(ms) + 'ms，这台机器之后只跑快解（建议照样出，只是不再二次精排）', true);
  }

  if (gen !== S.gen) return null;      /* 精算期间棋盘变了：这份结果已过期 */
  if (!moves.length) return null;

  const steady = steadyMoves(preferSort(moves), S.curKey);
  S.lastMoves = steady;
  S.shownMove = steady[0].move;
  drawHint(g, steady);
  renderPanel(g, steady);
  setStatus();
  paintPerf();
  return steady;
}

function rcLabel(rc) {
  return '第' + (rc[0] + 1) + '行第' + (rc[1] + 1) + '列';
}

function renderSpecials(g) {
  if (!els.specials) return;

  const variants = g.variants || [];
  const sig = variants.map((v) => v.id + ':' + v.key + ':' + effectiveKind(v)).join('|');

  if (els.specials.dataset.sig !== sig) {
    els.specials.innerHTML = variants.length
      ? variants.map((v) => {
        const cur = effectiveKind(v);
        const auto = isAutoKind(v) && cur;
        const label = String.fromCharCode(65 + (v.itemId % 26)) + '·' +
          String.fromCharCode(97 + (v.id % 26)) + (auto ? '*' : '');
        return '<div class="sp-row"><span class="sp-l" title="' + (auto ? '自动识别的，可手动改' : '手动设置') + '">' +
          label + '</span>' +
          '<select data-v="' + v.id + '">' +
          SPECIAL_KINDS.map((k) =>
            '<option value="' + k[0] + '"' + (k[0] === cur ? ' selected' : '') + '>' + k[1] + '</option>'
          ).join('') +
          '</select></div>';
      }).join('')
      : '<div class="hint">没识别到带特效的棋子（同道具不同样式的格子才会出现在这里）</div>';
    els.specials.dataset.sig = sig;
    try { noteKinds(g, variants); } catch (e) { /* 日志不能影响主流程 */ }
  }

  const autoCount = variants.filter((v) => isAutoKind(v) && effectiveKind(v)).length;
  const marked = Object.keys(S.specials).filter((k) => S.specials[k]).length;
  if (els.spBadge) {
    if (autoCount) els.spBadge.textContent = autoCount + ' 个自动识别';
    else if (marked) els.spBadge.textContent = marked + ' 种已标记';
    else els.spBadge.textContent = variants.length ? variants.length + ' 个变体 · 未标注' : '无特效';
  }
}

  /* 一行统计文案：解锁几格 · 清多少 · 连几次 · 期望多少分 */
function moveStat(mv) {
  const chain = mv.avgCascades != null ? mv.avgCascades : mv.cascades;
  const unlock = mv.unlocked != null ? mv.unlocked : mv.avgUnlocked;
  const spawn = mv.avgSpawned != null ? mv.avgSpawned : (mv.spawned || 0);
  const parts = [];
  if (unlock > 0) parts.push('解锁 ' + unlock);
  parts.push('清 ' + mv.cleared);
  if (mv.triggered > 0) parts.push('特效×' + mv.triggered);
  if (spawn >= 5) parts.push('生+' + Math.round(spawn));
  if (chain > 1.05) parts.push('连 ' + (Math.round(chain * 10) / 10));
  if (mv.expected != null) parts.push('≈' + Math.round(mv.expected) + '分');
  return parts.join(' · ');
}

function renderPanel(g, moves) {
  els.preview.textContent = g.preview || '';

  /* 识别信息统一由 renderRecognition 出，保证"先识别后计算"只有一处文案 */
  renderRecognition(g);

  /* 每种道具到底按什么认的：把标识摊开，方便核对有没有把两种并成一种 */
  if (els.typesLine) {
    const parts = [];
    for (const id in g.legend) {
      parts.push(String.fromCharCode(65 + (+id % 26)) + '=' + shortKey(g.legend[id]));
    }
    for (const v of (g.variants || [])) {
      parts.push(String.fromCharCode(97 + (v.id % 26)) + '=' +
        String.fromCharCode(65 + (v.itemId % 26)) + '+样式');
    }
    els.typesLine.textContent = parts.join('  ');
  }

  renderSpecials(g);

  /* 「优先收集」下拉已从面板移除（只提示时代没多大用），代码留着兜底 */
  if (els.target) {
    const want = String(S.targetType);
    const options = ['<option value="-1">不限</option>'];
    for (let i = 0; i < g.types; i++) {
      options.push('<option value="' + i + '">' + String.fromCharCode(65 + i) + '</option>');
    }
    if (els.target.dataset.types !== String(g.types)) {
      els.target.innerHTML = options.join('');
      els.target.dataset.types = String(g.types);
    }
    els.target.value = want;
    if (els.target.value === '') { els.target.value = '-1'; S.targetType = -1; }
  }

  if (!moves.length) {
    els.moves.textContent = '没有可消的手，等游戏自己洗牌';
    els.moves.className = 'moves warn';
    return;
  }

  els.moves.className = 'moves';
  els.moves.innerHTML = moves.slice(0, 3).map((mv, i) => {
    const colors = ['#3fb950', '#e3b341', '#4c9aff'];
    return '<div class="mv"><span class="rk" style="color:' + colors[i] + '">' + (i + 1) + '</span>' +
      rcLabel(mv.move.a) + ' ↔ ' + rcLabel(mv.move.b) +
      '<span class="sc">' + moveStat(mv) + '</span></div>';
  }).join('');
}

function setStatus() {
  els.dot.classList.toggle('busy', false);
  if (S.lastMoves && S.lastMoves.length) els.badge.textContent = '建议就绪';
  else els.badge.textContent = S.detected ? '无可消' : '未识别';
  els.badge.classList.toggle('on', S.detected);
}

/* ---------------- 诊断 ---------------- */

function diagnose() {
  const out = { url: location.href, inIframe: window.top !== window.self, candidates: [] };

  for (const el of document.querySelectorAll('div,ul,ol,section,table,tbody')) {
    const kids = Array.from(el.children);
    if (kids.length < 16 || kids.length > 144) continue;
    const rects = kids.map((k) => k.getBoundingClientRect());
    const keys = kids.map(typeKey);
    out.candidates.push({
      chain: chainOf(el),
      children: kids.length,
      sizes: Array.from(new Set(rects.map((r) => Math.round(r.width) + 'x' + Math.round(r.height)))).slice(0, 4),
      distinctKeys: new Set(keys.filter(Boolean)).size,
      sampleKeys: Array.from(new Set(keys.filter(Boolean))).slice(0, 4),
      firstHTML: kids[0] ? kids[0].outerHTML.replace(/\s+/g, ' ').slice(0, 240) : ''
    });
    if (out.candidates.length >= 12) break;
  }

  out.canvases = Array.from(document.querySelectorAll('canvas')).map((c) => {
    const r = c.getBoundingClientRect();
    return { size: [c.width, c.height], css: [Math.round(r.width), Math.round(r.height)] };
  });

  const json = JSON.stringify(out, null, 1);
  console.log(json);
  if (copyText(json)) log('诊断结果已复制到剪贴板');
  else { log('诊断结果在控制台，也可以点「复制日志」', true); showCopyBox(json, '诊断结果'); }

  return out;
}

/*
 * 锁定格体检：把"每格认到了几根竖线"摊开写出来。
 * 用户截图/贴日志就能看出是识别没命中，还是候选算错了。
 */
function lockReport() {
  const g = S.lastGrid || readBoard();
  if (!g || !g.ok) return '未识别到棋盘：' + ((g && g.reason) || '未知原因');

  const rows = [];
  rows.push('棋盘 ' + g.rows + '×' + g.cols + '，判定阈值 2，自动识别=' + (S.autoLock ? '开' : '关'));

  const hits = [];
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const el = g.cells[r] && g.cells[r][c];
      if (!el) continue;
      const info = cellInfo(el);
      if (info.lock > 0) hits.push({ r: r, c: c, lock: info.lock, detail: info.lockDetail, item: info.item });
    }
  }

  hits.sort((a, b) => b.lock - a.lock);
  rows.push('有竖线信号的格子：' + hits.length + '（其中达到阈值的：' + hits.filter((h) => h.lock >= 2).length + '）');

  for (const h of hits.slice(0, 10)) {
    rows.push('  (' + (h.r + 1) + ',' + (h.c + 1) + ') 分=' + h.lock + ' [' + h.detail + ']');
  }

  if (hits.length) {
    const el = g.cells[hits[0].r][hits[0].c];
    let html = '';
    try { html = String(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 260); } catch (e) { html = '(取不到)'; }
    rows.push('最高分那格的 DOM：' + html);
  } else {
    const anyEl = g.cells[0] && g.cells[0][0];
    let html = '';
    try { html = anyEl ? String(anyEl.outerHTML || '').replace(/\s+/g, ' ').slice(0, 260) : '(无)'; } catch (e) { html = '(取不到)'; }
    rows.push('一格都没认到。随便一格的 DOM：' + html);
  }

  return rows.join('\n');
}

/* 把诊断的关键信息直接写进面板：截图就能说明问题，不用贴长 JSON */
function showDiagSummary(out) {
  if (!els.diagLine) return;

  const list = (out.candidates || []).slice();

  /* 只挑"格子有实际尺寸"的候选，0x0 的多半是隐藏模板，没参考价值 */
  const real = list.filter((c) => c.sizes && c.sizes[0] && !/^0x0$/.test(c.sizes[0]));
  real.sort((a, b) => b.children - a.children);
  const top = real[0];

  const canvasNote = out.canvases.length ? 'canvas ' + out.canvases.length : '无 canvas';
  const frameNote = out.inIframe ? '在 iframe 里' : '顶层页面';

  els.diagLine.textContent = top
    ? ('候选 ' + list.length + ' 个 · 最大的 ' + top.children + ' 格 ' + (top.sizes[0] || '?') +
       ' · 认出 ' + top.distinctKeys + ' 种 · ' + canvasNote + ' · ' + frameNote)
    : ('没有带尺寸的候选容器（' + list.length + ' 个可疑） · ' + canvasNote + ' · ' + frameNote);
  els.diagLine.className = top ? 'hint' : 'hint warn';
}

/* 把识别到的每种道具的"标识"缩短显示，用来判断有没有把两种道具并成一种 */
function shortKey(key) {
  if (!key) return '?';
  const s = String(key).replace(/^img:/, '').replace(/^bg:/, '').replace(/^txt:/, '');
  const seg = s.split('/').pop() || s;
  return seg.replace(/\.[a-z0-9]+$/i, '').slice(0, 20);
}

function chainOf(el, max) {
  const parts = [];
  let n = el, i = 0;
  while (n && n.nodeType === 1 && i++ < (max || 4)) {
    let s = n.tagName.toLowerCase();
    if (n.id) s += '#' + n.id;
    else if (typeof n.className === 'string' && n.className.trim()) s += '.' + n.className.trim().split(/\s+/)[0];
    parts.unshift(s);
    n = n.parentElement;
  }
  return parts.join(' > ');
}

/* ---------------- 界面 ---------------- */

const host = document.createElement('div');
host.id = 'vault-host';
host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';

const shadow = host.attachShadow({ mode: 'open' });

shadow.innerHTML = [
  '<style>',
  '*,*::before,*::after{box-sizing:border-box}',
  '#ov{position:absolute;inset:0;pointer-events:none;overflow:hidden}',
  '#pill{position:absolute;width:34px;height:34px;border-radius:50%;border:1px solid #2b3140;',
  '  background:#16181d;color:#d7dce5;cursor:grab;font-size:15px;line-height:1;',
  '  box-shadow:0 6px 16px rgba(0,0,0,.45);touch-action:none;pointer-events:auto;z-index:10}',
  '#pill[hidden]{display:none}',
  '#pill.dragging{cursor:grabbing}',
  '#pill:hover{border-color:#4c9aff;color:#fff}',
  '.panel{position:absolute;top:16px;right:16px;width:min(304px,calc(100vw - 24px));background:#16181d;color:#d7dce5;',
  '  border:1px solid #2b3140;border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.45);',
  '  font:12px/1.55 "Segoe UI",system-ui,sans-serif;pointer-events:auto;overflow-y:auto;overflow-x:hidden;',
  '  max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);-webkit-overflow-scrolling:touch;',
  '  overscroll-behavior:contain}',
  '.panel[hidden]{display:none}',
  /* 小屏（手机/平板）：铺满宽度、整块可滚动，底部按钮一定点得到 */
  '@media (max-width:640px){',
  '  .panel{top:6px;right:6px;left:6px;width:auto;max-height:calc(100vh - 12px);',
  '    max-height:calc(100dvh - 12px);font-size:13px}',
  '  .panel header{padding:9px 10px}',
  '  .log{height:120px}',
  '  .row>.hint{flex:1;min-width:0}',
  '  button.f{padding:8px 10px;font-size:13px}',
  '}',
  '.adv[hidden]{display:none}',
  'button.f.more{background:transparent;border-color:#2b3140;color:#8b93a5}',
  /* 复制兜底框：浏览器不给写剪贴板时，把文本摆出来让用户自己按 Ctrl+C */
  '.copybox{position:fixed;inset:0;margin:auto;width:min(560px,calc(100vw - 24px));',
  '  height:min(420px,calc(100vh - 60px));height:min(420px,calc(100dvh - 60px));',
  '  background:#16181d;border:1px solid #2b3140;border-radius:10px;padding:10px;',
  '  box-shadow:0 12px 40px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:6px;z-index:60}',
  '.cb-h{display:flex;align-items:center;font-weight:600;color:#e6e9ef}',
  '.cb-x{margin-left:auto;cursor:pointer;color:#8b93a5;padding:0 4px}',
  '.cb-x:hover{color:#fff}',
  '.cb-tip{color:#e3b341;font-size:11px}',
  '.cb-ta{flex:1;width:100%;background:#0f1115;color:#c8cedb;border:1px solid #22262f;border-radius:6px;',
  '  font:11px/1.5 Consolas,monospace;padding:6px;resize:none;white-space:pre;user-select:text}',
  'header{display:flex;align-items:center;gap:6px;padding:7px 9px;background:#1c2029;',
  '  border-bottom:1px solid #2b3140;cursor:move;user-select:none}',
  '.dot{width:7px;height:7px;border-radius:50%;background:#3fb950;flex:none}',
  '.dot.busy{background:#e3b341;animation:vp 1.2s infinite}',
  '@keyframes vp{50%{opacity:.35}}',
  '.title{font-weight:600;flex:1;white-space:nowrap}',
  '.ico{width:20px;height:20px;border:0;background:transparent;color:#8b93a5;border-radius:5px;',
  '  cursor:pointer;font-size:13px;line-height:1}',
  '.ico:hover{background:#2b3140;color:#d7dce5}',
  'section{padding:8px 10px;border-top:1px solid #22262f}',
  'section:first-of-type{border-top:0}',
  '.sec-h{font-weight:600;color:#e6e9ef;margin-bottom:6px;display:flex;align-items:center;gap:6px}',
  '.badge{margin-left:auto;font-weight:400;font-size:11px;color:#8b93a5;border:1px solid #2b3140;',
  '  border-radius:20px;padding:0 7px}',
  '.badge.on{color:#3fb950;border-color:#26492e}',
  '.moves{background:#0f1115;border:1px solid #22262f;border-radius:6px;padding:5px 7px;',
  '  font-size:11px;line-height:1.7;color:#c8cedb}',
  '.moves.warn{color:#e3b341}',
  '.mv{display:flex;align-items:center;gap:5px;white-space:nowrap}',
  '.mv .rk{font-weight:700;width:11px;flex:none}',
  '.mv .sc{margin-left:auto;color:#7d8595}',
  '.row{display:flex;align-items:center;gap:6px;margin:5px 0}',
  '.row>label{flex:none;width:56px;color:#9aa3b5}',
  '.row.chk{gap:4px;flex-wrap:wrap;font-size:11px;color:#9aa3b5}',
  '.row.chk label{flex:none;width:auto;display:flex;align-items:center;gap:3px;cursor:pointer}',
  '.row.chk input{margin:0;accent-color:#1f6feb}',
  'input,select{flex:1;min-width:0;background:#0f1115;border:1px solid #2b3140;color:#d7dce5;',
  '  border-radius:6px;padding:4px 6px;font:12px/1.4 inherit;outline:none}',
  'input:focus,select:focus{border-color:#4c9aff}',
  'button.f{flex:1;padding:5px 8px;border-radius:6px;border:1px solid #2b3140;background:#21262f;',
  '  color:#d7dce5;cursor:pointer;font:12px/1.4 inherit}',
  'button.f:hover{background:#2b3140}',
  'button.f.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}',
  'button.f.danger{background:#b62324;border-color:#b62324;color:#fff}',
  'button.f:disabled{opacity:.45;cursor:not-allowed}',
  '.preview{font:11px/1.35 Consolas,monospace;background:#0f1115;border:1px solid #22262f;',
  '  border-radius:6px;padding:5px 7px;white-space:pre;overflow:auto;max-height:150px;color:#9aa3b5}',
  '.hint{color:#7d8595;font-size:11px;margin-top:4px}',
  '.hint.warn{color:#e3b341}',
  '.plug{display:flex;align-items:center;gap:6px;margin:2px 0 6px}',
  '.plug-name{flex:1;color:#e6e9ef}',
  '.plug-go{max-width:66px}',
  '.sw{width:42px;height:22px;border-radius:20px;border:1px solid #2b3140;background:#0f1115;',
  '  color:#8b93a5;cursor:pointer;font:11px/1 inherit;padding:0;flex:none}',
  '.sw.on{background:#1f6feb;border-color:#1f6feb;color:#fff}',
  '.badge.warn{color:#e3b341;border-color:#4d3d16}',
  '.sp{display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin:2px 0 4px}',
  '.sp-row{display:flex;align-items:center;gap:4px}',
  '.sp-l{width:12px;flex:none;color:#9aa3b5;font-weight:600;text-align:center}',
  '.sp select{flex:1;min-width:0;padding:2px 3px;font-size:11px}',
  '.log{height:92px;max-height:40vh;overflow-y:auto;background:#0f1115;border:1px solid #22262f;border-radius:6px;',
  '  padding:4px 6px;font:11px/1.5 Consolas,monospace;color:#8b93a5;margin-top:6px;',
  '  white-space:pre-wrap;word-break:break-all;',
  '  user-select:text;-webkit-user-select:text;cursor:text;resize:vertical}',
  '.log div{user-select:text;-webkit-user-select:text}',
  '.log::-webkit-resizer{border:0}',
  '.log .err{color:#f85149}',
  /* 提示框闪烁：绿 ↔ 洋红，外发光一起跳 */
  '@keyframes hlPulse{',
  '  0%,100%{border-color:var(--hl-c,#3fb950);',
  '    box-shadow:0 0 0 1px rgba(0,0,0,.8),0 0 10px 2px var(--hl-c,#3fb950)}',
  '  50%{border-color:#ff4dff;',
  '    box-shadow:0 0 0 1px rgba(0,0,0,.8),0 0 22px 9px #ff4dff}',
  '}',
  '.hbox.flash{animation:hlPulse .9s ease-in-out infinite}',
  '@keyframes hlText{0%,100%{opacity:1}50%{opacity:.55}}',
  '.hlabel.flash{animation:hlText 1.1s ease-in-out infinite}',
  '@media (prefers-reduced-motion: reduce){.hbox.flash,.hlabel.flash{animation:none}}',
  '</style>',

  '<div id="ov"></div>',
  '<button id="pill" hidden title="展开面板（可拖动）">⚙</button>',

  '<div class="panel" id="panel">',
  '  <header id="hdr">',
  '    <span class="dot" id="dot"></span>',
  '    <span class="title" id="title">Eclesiar 事件助手</span>',
  '    <button class="ico" id="btnHide" title="收起">–</button>',
  '  </header>',

  '  <div id="viewHub">',
  '    <section>',
  '      <div class="sec-h">小游戏插件</div>',
  '      <div class="plug">',
  '        <span class="plug-name">金库行动</span>',
  '        <button class="sw" id="btnVaultSwitch" title="开关这个插件">开</button>',
  '        <button class="f plug-go" id="btnEnterVault">进入</button>',
  '      </div>',
  '      <div class="hint">关掉后不再扫描棋盘、不显示提示；后续可在这里添加更多小游戏</div>',
  '    </section>',

  '    <section>',
  '      <div class="sec-h">版本 <span class="badge" id="verBadge">未检测</span></div>',
  '      <div class="hint" id="buildInfo"></div>',
  '      <div class="hint" id="updateStatus">还没检查更新</div>',
  '      <div class="row">',
  '        <button class="f" id="btnCheckUpdate">检测更新</button>',
  '        <button class="f primary" id="btnManualUpdate">手动更新</button>',
  '      </div>',
  '    </section>',
  '  </div>',

  '  <div id="viewVault" hidden>',
  '    <section>',
  '      <div class="row"><button class="f" id="btnBack">← 返回插件列表</button></div>',
  '    </section>',

  '  <section>',
  '    <div class="sec-h">建议 <span class="badge" id="badge">未识别</span></div>',
  '    <div class="moves" id="moves">（等待识别棋盘）</div>',
  '    <div class="hint" id="hintLine">把棋盘进到关卡画面</div>',
  '    <div class="hint adv" id="perf" hidden></div>',
  '    <div class="row">',
  '      <button class="f primary" id="btnMain">刷新建议</button>',
  '      <button class="f" id="btnCopyLog2">复制日志</button>',
  '    </div>',
  '    <div class="row">',
  '      <button class="f more" id="btnMore">显示更多</button>',
  '      <button class="f" id="btnReadState">读状态</button>',
  '    </div>',
  '  </section>',

  '  <section class="adv" hidden>',
  '    <div class="sec-h">设置</div>',
  '    <div class="row">',
  '      <label>排序偏好</label>',
  '      <select id="prefMode" title="分数优先=按期望总分；连消优先=先看连得多不多">',
  '        <option value="score">分数优先</option>',
  '        <option value="combo">连消优先</option>',
  '        <option value="count">本手清最多（旧版）</option>',
  '      </select>',
  '    </div>',
  '    <div class="row">',
  '      <label>显示前</label>',
  '      <select id="topN"><option value="1">1 步</option><option value="2">2 步</option><option value="3">3 步</option></select>',
  '      <label style="width:auto">框样式</label>',
  '      <select id="hlStyle" title="提示框的粗细，3 档会闪烁">',
  '        <option value="1">1 档 细</option>',
  '        <option value="2">2 档 粗</option>',
  '        <option value="3">3 档 粗+闪</option>',
  '      </select>',
  '    </div>',
  '    <div class="row">',
  '      <button class="f" id="btnMark">标记锁定格</button>',
  '      <button class="f" id="btnClearLocks" title="把人工标的锁定标记全清掉">清除锁定标记</button>',
  '      <button class="f" id="btnLockDiag">锁定诊断</button>',
  '      <button class="f" id="btnState" title="从游戏内部状态读真实棋盘">读状态</button>',
  '    </div>',
  '    <div class="row chk">',
  '      <label><input type="checkbox" id="autoLock"> 自动识别锁定</label>',
  '      <label><input type="checkbox" id="showLocks"> 在盘上标出锁定格</label>',
  '      <label><input type="checkbox" id="btnVar"> 标注特效格</label>',
  '      <span class="hint" id="statePct"></span>',
  '    </div>',
  '    <div class="row chk">',
  '      <label><input type="checkbox" id="autoSample"> 自动采样特效生成</label>',
  '    </div>',
  '    <div class="hint" id="spawnLine">采样：等棋盘稳定后自动开始（不需要点按钮）</div>',
  '  </section>',

  '  <section class="adv" hidden>',
  '    <div class="sec-h">特殊块 <span class="badge" id="spBadge">未配置</span></div>',
  '    <div class="hint">开局只有锁定块；其余特效是消除后按概率生出来的（3×3 / 同类 / 同行 / 同列 / 锁定）。</div>',
  '    <div class="sp" id="specials"></div>',
  '  </section>',

  '  <section class="adv" hidden>',
  '    <div class="row"><button class="f" id="btnScan">重新识别</button>',
  '      <button class="f" id="btnDiag">诊断</button></div>',
  '    <div class="row"><button class="f" id="btnSelfCheck">自检全部功能</button></div>',
  '    <div class="hint" id="diagLine"></div>',
  '    <div class="sec-h" style="margin-top:8px">棋盘预览</div>',
  '    <div class="preview adv" id="preview" hidden>（等待识别）</div>',
  '    <div class="hint" id="typesLine"></div>',
  '  </section>',

  '  <section class="adv" hidden>',
  '    <div class="sec-h">日志 <span class="hint">（可直接选中文字，或点下面按钮整段复制）</span></div>',
  '    <div class="log" id="log"></div>',
  '    <div class="row">',
  '      <button class="f" id="btnCopyLog">复制日志</button>',
  '      <button class="f" id="btnClearLog">清空</button>',
  '    </div>',
  '  </section>',

  '  <section>',
  '    <div class="row"><button class="f" id="btnKill">彻底关闭（Alt+Shift+X）</button></div>',
  '  </section>',
  '  </div>',
  '</div>'
].join('');

const $ = (id) => shadow.getElementById(id);
const panel = $('panel');
const ovEl = $('ov');

const els = {
  dot: $('dot'),
  badge: $('badge'),
  moves: $('moves'),
  hintLine: $('hintLine'),
  target: $('target'),
  topN: $('topN'),
  hlStyle: $('hlStyle'),
  btnMain: $('btnMain'),
  btnMore: $('btnMore'),
  btnReadState: $('btnReadState'),
  btnCopyLog2: $('btnCopyLog2'),
  btnVar: $('btnVar'),
  btnMark: $('btnMark'),
  btnLockDiag: $('btnLockDiag'),
  btnClearLocks: $('btnClearLocks'),
  btnState: $('btnState'),
  statePct: $('statePct'),
  autoLock: $('autoLock'),
  showLocks: $('showLocks'),
  prefMode: $('prefMode'),
  autoSample: $('autoSample'),
  spawnLine: $('spawnLine'),
  btnScan: $('btnScan'),
  btnDiag: $('btnDiag'),
  btnSelfCheck: $('btnSelfCheck'),
  btnKill: $('btnKill'),
  btnCopyLog: $('btnCopyLog'),
  btnClearLog: $('btnClearLog'),
  diagLine: $('diagLine'),
  typesLine: $('typesLine'),
  perf: $('perf'),
  specials: $('specials'),
  spBadge: $('spBadge'),
  buildInfo: $('buildInfo'),
  btnHide: $('btnHide'),
  pill: $('pill'),
  title: $('title'),
  viewHub: $('viewHub'),
  viewVault: $('viewVault'),
  btnBack: $('btnBack'),
  btnVaultSwitch: $('btnVaultSwitch'),
  btnEnterVault: $('btnEnterVault'),
  verBadge: $('verBadge'),
  updateStatus: $('updateStatus'),
  btnCheckUpdate: $('btnCheckUpdate'),
  btnManualUpdate: $('btnManualUpdate'),
  preview: $('preview')
};
logEl = $('log');

/* 双击日志区 = 全选，三键复制即可（比拖选省事，尤其是要整段发人的时候） */
if (logEl) {
  logEl.addEventListener('dblclick', () => {
    try {
      const range = document.createRange();
      range.selectNodeContents(logEl);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) { /* 忽略 */ }
  });
}

/* ---------------- 事件 ---------------- */

if (els.target) {
  els.target.addEventListener('change', () => {
    S.targetType = parseInt(els.target.value, 10);
    if (isNaN(S.targetType)) S.targetType = -1;
    compute();
  });
}

els.topN.addEventListener('change', () => {
  S.topN = parseInt(els.topN.value, 10) || 1;
  drawHint(S.lastGrid, S.lastMoves);
});

els.btnMain.addEventListener('click', () => {
  const r = compute();
  log(r ? ('已刷新 · ' + r.moves.length + ' 个候选') : '未识别到棋盘', !r);
});

els.btnVar.addEventListener('change', () => {
  S.showVariants = !!els.btnVar.checked;
  saveUi();
  redrawHint();
});

els.hlStyle.addEventListener('change', () => {
  S.hlStyle = parseInt(els.hlStyle.value, 10) || 2;
  saveUi();
  redrawHint();
  log('提示框样式：' + (S.hlStyle === 1 ? '1 档 细绿框' : S.hlStyle === 2 ? '2 档 粗绿框' : '3 档 粗框 + 闪烁'));
});

els.btnMark.addEventListener('click', () => {
  S.markMode = !S.markMode;
  els.btnMark.textContent = S.markMode ? '点棋盘上的格子' : '标记锁定格';
  els.btnMark.classList.toggle('primary', S.markMode);
  log(S.markMode
    ? '标记模式：点棋盘上不能动的格子（再点一次取消标记），标完再点这个按钮结束'
    : '已退出标记模式');
});

els.prefMode.addEventListener('change', () => {
  S.prefMode = els.prefMode.value === 'count' ? 'count'
    : (els.prefMode.value === 'combo' ? 'combo' : 'score');
  S.hintKey = '';
  S.hintMove = null;
  saveUi();
  log(S.prefMode === 'count' ? '排序偏好：本手清最多（不算连消，和旧版一致，速度最快）'
    : (S.prefMode === 'combo' ? '排序偏好：连消优先（连得多加分，但不是只看连）' : '排序偏好：分数优先（按期望总分）'));
  if (S.lastGrid) { try { compute(S.lastGrid); } catch (e) { /* 忽略 */ } }
});

els.showLocks.addEventListener('change', () => {
  S.showLocks = !!els.showLocks.checked;
  saveUi();
  log(S.showLocks ? '锁定格标记：开（只画四角，不挡视线）' : '锁定格标记：关');
  if (S.lastGrid) drawHint(S.lastGrid, S.lastMoves || []);
});

els.autoLock.addEventListener('change', () => {
  S.autoLock = !!els.autoLock.checked;
  saveUi();
  log(S.autoLock ? '自动识别锁定格：开（格子上有两根红色竖线即判定为锁定）' : '自动识别锁定格：关');
  compute();
});

els.autoSample.addEventListener('change', () => {
  S.autoSample = !!els.autoSample.checked;
  saveUi();
  log(S.autoSample ? '自动采样特效生成：开（每关结束会在日志里给一份统计）' : '自动采样特效生成：关');
  renderSpawnLine();
});

/* 标记模式下截获棋盘上的点击，阻止它落到游戏里 */
window.addEventListener('click', (e) => {
  if (!S.markMode || !S.cellIndex) return;

  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  let hit = null;
  for (const node of path) {
    if (node && node.nodeType === 1 && S.cellIndex.has(node)) { hit = S.cellIndex.get(node); break; }
  }
  if (!hit) return;

  e.preventDefault();
  e.stopPropagation();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();

  const key = hit[0] + ',' + hit[1];
  const on = !S.manualLocks.has(key);
  if (on) S.manualLocks.add(key); else S.manualLocks.delete(key);

  log('第' + (hit[0] + 1) + '行第' + (hit[1] + 1) + '列 ' + (on ? '标为锁定' : '取消锁定'));
  compute();
}, true);

els.btnClearLocks.addEventListener('click', () => {
  const n = S.manualLocks.size;
  S.manualLocks.clear();
  log(n ? '已清除 ' + n + ' 个手动锁定标记' : '本来就没有手动锁定标记');
  compute();
});

els.btnLockDiag.addEventListener('click', () => {
  const text = lockReport();
  console.log(text);
  if (copyText(text)) log('锁定诊断已复制到剪贴板（也打在控制台）');
  else log('锁定诊断在控制台，点「复制日志」可整段带走', true);
  /* 面板日志每条一行，这里只写摘要，完整内容走剪贴板/控制台 */
  const lines = text.split('\n');
  for (const line of lines.slice(0, 6)) log(line, line.indexOf('一格都没认到') >= 0);
});

/* ---------------- DOM 与引擎对账：到底是读错了，还是映射错了 ---------------- */

/*
 * 引擎里每格有 t（道具类型），我这边每格有一张图标。
 * 两边逐格对一遍，答案只有三种：
 *   1. 完全一致 → 道具读得对，问题在别处；
 *   2. 引擎一种 t 对应我方好几种图标 → 我方把同一道具认成了多种（或反之）；
 *   3. 种类数一样但逐格错位 → 行列顺序错了（转置/错一格）。
 */
function boardCompare(g) {
  if (!g || !g.ok || !g.cells) return null;
  /* stateBoard 是 compute() 挂上去的；直接传进来的盘可能还没算过，退回上一帧 */
  const st = (g && g.stateBoard) || (S.lastGrid && S.lastGrid.stateBoard) || null;
  const eng = (st && st.engine) || (typeof STATE_ENGINE !== 'undefined' ? STATE_ENGINE : null);   /* 引擎对象挂在读盘结果上，跨文件不共享变量 */
  const raw = eng && eng.raw;
  const cells = raw && raw.cells;
  if (!Array.isArray(cells)) {
    return { text: 'DOM↔引擎 对照：没读到引擎格子（先点「读状态」看覆盖率）' };
  }

  const total = g.rows * g.cols;
  if (cells.length !== total) {
    return {
      text: 'DOM↔引擎 对照：格数不一致（引擎 ' + cells.length + ' / 我方 ' + total +
        '），连格数都没对上，先查行列'
    };
  }

  const maps = new Map();
  const pairs = [];
  for (let i = 0; i < total; i++) {
    const r = Math.floor(i / g.cols);
    const c = i % g.cols;
    const cell = cells[i] || {};
    const t = String(cell.t != null ? cell.t : '?');
    const el = g.cells[r] && g.cells[r][c];
    const item = el ? cellInfo(el).item : null;
    const dom = item == null ? '?' : String(item);

    if (!maps.has(t)) maps.set(t, new Map());
    const m = maps.get(t);
    m.set(dom, (m.get(dom) || 0) + 1);
    pairs.push({ r: r, c: c, t: t, dom: dom });
  }

  /* 每种引擎类型的"主流读法"：出现次数最多的那个图标 */
  const major = new Map();
  for (const entry of maps) {
    let best = null;
    let bestN = -1;
    for (const kv of entry[1]) {
      if (kv[1] > bestN) { best = kv[0]; bestN = kv[1]; }
    }
    major.set(entry[0], best);
  }

  const bad = pairs.filter((p) => p.dom !== major.get(p.t));
  const domKinds = new Set(pairs.map((p) => p.dom));
  const engKinds = maps.size;
  const short = (s) => String(s).replace(/^.*[\\/]/, '').slice(0, 18);

  const lines = [];
  lines.push('DOM↔引擎 对照：' + total + ' 格，对不上 ' + bad.length + ' 格');
  lines.push('  我方认出 ' + domKinds.size + ' 种道具，引擎 ' + engKinds + ' 种类型');
  for (const t of Array.from(maps.keys()).slice(0, 8)) {
    const m = maps.get(t);
    const arr = Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3);
    lines.push('  引擎 t:' + t + ' → ' + m.size + ' 种我方道具（' +
      arr.map((e) => short(e[0]) + '×' + e[1]).join(', ') + '）');
  }
  for (const p of bad.slice(0, 6)) {
    lines.push('  例：第' + (p.r + 1) + '行第' + (p.c + 1) + '列 我方 ' + short(p.dom) + ' / 引擎 t:' + p.t);
  }
  if (!bad.length) {
    lines.push('  两边完全一致——道具读取没问题，问题在别处');
  } else if (domKinds.size === engKinds) {
    lines.push('  种类数一样但逐格错位：多半是行列顺序错了（转置或错一格）');
  }

  return { text: lines.join('\n'), mismatch: bad.length, domKinds: domKinds.size, engKinds: engKinds };
}

/* ---------------- 自检：一次性把整条链路跑一遍 ---------------- */

/*
 * 用户的原话是"免得又出问题"。所以这里不做花活：
 * 每一项都真的去调一次那条链路，把能踩的坑按顺序点名，
 * 任何一项不通过都直接写清楚"哪一步断了"，截图就能定位。
 */
/*
 * 自动自检：不点按钮也能知道这条链路通不通。
 * 只在两处触发——第一次读到棋盘、换关；间隔 60 秒，避免刷屏。
 * 全部通过时只写一行；有问题才把整段打出来（那段就是要发给我的东西）。
 */
function scheduleSelfCheck(reason) {
  if (S.autoSelfCheck === false || S.selfCheckTimer) return;
  S.selfCheckTimer = setTimeout(() => {
    S.selfCheckTimer = null;
    if (!S.vaultEnabled) return;
    try {
      const first = !S.selfCheckDone;
      S.selfCheckDone = true;
      S.selfCheckAt = Date.now();
      const rep = selfCheck();
      const lines = rep.split('\n');
      const fails = lines.filter((l) => l.indexOf('FAIL ') === 0);
      const skips = lines.filter((l) => l.indexOf('SKIP ') === 0).length;
      const passes = lines.filter((l) => l.indexOf('PASS ') === 0).length;
      if (fails.length) {
        log('自检发现问题（' + reason + '，自动跑的）：\n' + rep);
      } else if (first) {
        log('自检 ' + passes + ' 项通过' + (skips ? '、' + skips + ' 项跳过（手机端没有引擎，只做提示）' : '，全通过')
          + '（' + reason + '，自动跑的，不用点按钮）');
      }
    } catch (e) { /* 自检自己炸了不能影响游戏 */ }
  }, 1500);
}

function selfCheck() {
  const rows = [];
  /* skip：这一项在这台机器上根本验不了（比如手机端没有引擎对象），标 SKIP 而不是 FAIL */
  const add = (name, pass, detail, skip) => {
    rows.push((skip ? 'SKIP ' : (pass ? 'PASS ' : 'FAIL ')) + name + (detail ? '：' + detail : ''));
    return !skip && !!pass;
  };

  let g = null;
  try {
    g = readBoard();
  } catch (e) {
    add('读盘不抛错', false, e.message);
  }
  if (!add('找到棋盘容器', g && g.ok, g && g.reason ? String(g.reason).slice(0, 60) : '')) {
    return '自检结果：\n' + rows.join('\n');
  }

  add('行列尺寸', g.rows > 0 && g.cols > 0, g.rows + 'x' + g.cols);
  let kinds = 0;
  try {
    const seen = {};
    for (const row of g.board || []) for (const v of row) seen[v] = 1;
    kinds = Object.keys(seen).length;
  } catch (e) { kinds = 0; }
  add('每格认出道具', !!(g.board && g.board.length === g.rows), kinds + ' 种');

  let r = null;
  try {
    r = compute(g);
  } catch (e) {
    add('算建议不抛错', false, e.message);
  }
  const mv = r && r.moves && r.moves.length ? r.moves[0] : null;
  add('出得了建议', !!mv, mv ? moveStat(mv) : '没有可走的步子');

  /* 建议不能落在锁定格上——这条曾经出过问题，单独点出来 */
  const locked = hintLockedGrid(g);
  add('建议不碰锁定格', !mv || !touchesLocked(locked, mv.move), '锁定 ' + countTruthy(locked) + ' 格');

  const st = g.stateBoard || (S.lastGrid && S.lastGrid.stateBoard) || null;
  const eng = st && st.engine;
  const orient = st && st.orient;
  /*
   * 手机端根本没有引擎对象，这三条永远拿不到真值。
   * 以前照样报 FAIL，用户每次看到三条红都以为脚本坏了；现在没引擎就只标 SKIP 当提示。
   */
  const hasEng = !!(eng && isFinite(eng.score));
  add('读到引擎对象', hasEng, eng ? ('得分 ' + eng.score + ' / ' + (eng.moves || 0) + ' 步' + (orient === 'transposed' ? '（竖版方向）' : ''))
    : '没有 → 手机端靠界面识别（这一条只做提示）', !hasEng);
  add('状态覆盖率 ≥60%', !!(st && st.coverage >= 0.6), st ? Math.round(st.coverage * 100) + '%' : '0%');
  /* 竖版转置时引擎盘面暂时不用（用了会错位），这是有意为之，不该报 FAIL */
  add('引擎 t 网格（采样前提）', !!(st && st.board) || orient === 'transposed', st && st.board ? '有'
    : (orient === 'transposed' ? '竖版转置：暂不混用引擎盘面（有意为之，提示照常）' : '没有 → 特效采样不会启动'), !hasEng);

  let cmp = null;
  try { cmp = boardCompare(g); } catch (e) { /* 对账失败不算致命 */ }
  /*
   * DOM 与引擎对账：动画（下落/补牌）中间读到的 DOM 会比引擎慢半拍，
   * 十几格对不上属于正常；超过四分之一才说明真的读错了盘。
   */
  let cmpOk = false;
  let cmpNote = '没读到引擎格子';
  if (cmp) {
    const total0 = (g.rows || 0) * (g.cols || 0);
    const ratio0 = total0 ? cmp.mismatch / total0 : 1;
    cmpOk = cmp.mismatch === 0 || ratio0 < 0.25;
    cmpNote = cmp.mismatch === 0 ? '逐格一致'
      : (ratio0 < 0.25 ? (cmp.mismatch + ' 格在动画里没追上（不影响出建议）') : (cmp.mismatch + ' 格对不上，可能读错盘了'));
  } else if (orient === 'transposed') {
    cmpOk = true;
    cmpNote = '竖版转置，暂无比对（有意为之）';
  }
  add('DOM 与引擎逐格一致', cmpOk, cmpNote, !hasEng);

  let sp = '';
  let sc = '';
  try { sp = spawnReport(); sc = scoreReport(); } catch (e) { add('采样报告能生成', false, e.message); }
  add('采样报告能生成', !!sp && !!sc, (sp.split('\n')[1] || '').trim());
  add('复制按钮就绪', typeof copyText === 'function' && typeof showCopyBox === 'function', '失败会自动弹文本框');

  const bad = rows.filter((x) => x.indexOf('FAIL ') === 0).length;
  const sk = rows.filter((x) => x.indexOf('SKIP ') === 0).length;
  const tail = [];
  if (bad) tail.push(bad + ' 项不通过');
  if (sk) tail.push(sk + ' 项跳过');
  return '自检结果（' + rows.length + ' 项，' + (tail.length ? tail.join('、') : '全部通过') + '）：\n' + rows.join('\n');
}

function doReadState() {
  let text = stateReport();
  try {
    const g = readBoard();
    const cmp = g && g.ok ? boardCompare(g) : null;
    if (cmp) text += '\n' + cmp.text;
  } catch (e) { /* 对账失败不影响报告 */ }
  console.log(text);
  if (copyText(text)) log('游戏状态报告已复制到剪贴板（也打在控制台）');
  else log('游戏状态报告在控制台，点「复制日志」可整段带走', true);
  /* 整份报告也写进日志，配合「复制日志」可以一次全带走 */
  log(text);
}

els.btnState.addEventListener('click', doReadState);
if (els.btnReadState) els.btnReadState.addEventListener('click', doReadState);

els.btnScan.addEventListener('click', () => {
  const r = compute();
  log(r ? '识别成功' : '未识别到棋盘', !r);
});

if (els.btnSelfCheck) els.btnSelfCheck.addEventListener('click', () => {
  const text = selfCheck();
  log(text);
  if (copyText(text)) log('自检结果已复制，可直接发我');
});

els.btnDiag.addEventListener('click', () => {
  const out = diagnose();
  showDiagSummary(out);
});

els.specials.addEventListener('change', (e) => {
  const sel = e.target.closest('select');
  if (!sel) return;

  const g = S.lastGrid;
  if (!g || !g.variants) return;

  const v = g.variants.find((x) => x.id === parseInt(sel.dataset.v, 10));
  if (!v) return;

  const label = String.fromCharCode(65 + (v.itemId % 26)) + '·' +
    String.fromCharCode(97 + (v.id % 26));

  if (sel.value) {
    S.specials[v.key] = sel.value;
    log(label + ' → ' + sel.options[sel.selectedIndex].text);
  } else {
    delete S.specials[v.key];
    log(label + ' → 普通');
  }

  saveSpecials();
  compute();
});

/* ---------------- 收起 / 展开（⚙ 可拖动，位置会记住） ---------------- */

const UI_KEY = 'vault.ui';

function clampNum(v, min, max) { return Math.min(max, Math.max(min, v)); }

function loadUi() {
  try {
    const raw = JSON.parse(localStorage.getItem(UI_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) { return {}; }
}

function saveUi() {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({
      collapsed: S.collapsed,
      panelPos: S.panelPos,
      pillPos: S.pillPos,
      vaultEnabled: S.vaultEnabled,
      autoLock: S.autoLock,
      showLocks: S.showLocks,
      prefMode: S.prefMode,
      autoSample: S.autoSample,
      panelMore: S.panelMore,
      hlStyle: S.hlStyle,
      showVariants: S.showVariants
    }));
  } catch (e) { /* 忽略 */ }
}

function applyPanelPos() {
  if (!S.panelPos) return;
  panel.style.left = S.panelPos.left + 'px';
  panel.style.top = S.panelPos.top + 'px';
  panel.style.right = 'auto';
}

function applyPillPos() {
  if (!S.pillPos) return;
  els.pill.style.left = S.pillPos.left + 'px';
  els.pill.style.top = S.pillPos.top + 'px';
}

function collapsePanel() {
  S.collapsed = true;

  /* 收起时把 ⚙ 放在面板原来的位置，想挪就拖 */
  const rect = panel.getBoundingClientRect();
  S.panelPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
  if (!S.pillPos) {
    S.pillPos = {
      left: clampNum(Math.round(rect.left), 0, Math.max(0, window.innerWidth - 40)),
      top: clampNum(Math.round(rect.top), 0, Math.max(0, window.innerHeight - 40))
    };
  }

  panel.hidden = true;
  els.pill.hidden = false;
  applyPillPos();
  saveUi();
  log('面板已收起 · ⚙ 可以拖到不挡按钮的位置，位置会记住');
}

function expandPanel() {
  S.collapsed = false;
  els.pill.hidden = true;
  panel.hidden = false;
  applyPanelPos();
  saveUi();
  redrawHint();
}

els.btnHide.addEventListener('click', collapsePanel);

/* ---------------- 主界面 / 插件视图 ---------------- */

function showView(view) {
  S.view = view;
  els.viewHub.hidden = view !== 'hub';
  els.viewVault.hidden = view !== 'vault';
  els.title.textContent = view === 'hub' ? 'Eclesiar 事件助手' : '金库行动';
  redrawHint();
}

function applyVaultEnabled() {
  els.btnVaultSwitch.textContent = S.vaultEnabled ? '开' : '关';
  els.btnVaultSwitch.classList.toggle('on', S.vaultEnabled);
  els.btnEnterVault.disabled = !S.vaultEnabled;

  if (!S.vaultEnabled) {
    S.detected = false;
    clearHint();
    setStatus();
    if (S.view === 'vault') showView('hub');
  } else if (S.view === 'vault') {
    compute();
  }
}

els.btnBack.addEventListener('click', () => showView('hub'));
els.btnEnterVault.addEventListener('click', () => {
  if (!S.vaultEnabled) { log('插件已关闭，先打开开关', true); return; }
  showView('vault');
});

els.btnVaultSwitch.addEventListener('click', () => {
  S.vaultEnabled = !S.vaultEnabled;
  saveUi();
  applyVaultEnabled();
  log('金库行动插件：' + (S.vaultEnabled ? '已开启' : '已关闭'));
});

/* ---------------- 版本与更新 ---------------- */

function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function setUpdateText(text, warn) {
  if (!els.updateStatus) return;
  els.updateStatus.textContent = text;
  els.updateStatus.className = warn ? 'hint warn' : 'hint';
}

async function checkUpdate(manual) {
  const url = BUILD_INFO.updateURL;

  if (!url) {
    setUpdateText('本地版：没有更新地址，无法检测（看 README 配一下）', true);
    if (els.verBadge) els.verBadge.textContent = '本地版';
    return;
  }

  setUpdateText('检测中…');
  try {
    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    const res = await fetch(url + sep + 't=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);

    const text = await res.text();
    const m = text.match(/@version\s+([0-9]+\.[0-9]+\.[0-9]+)/);
    if (!m) throw new Error('远端没有版本号');

    const latest = m[1];
    const newer = cmpVersion(latest, BUILD_INFO.version) > 0;
    S.update = { checked: true, latest: latest, newer: newer, err: '' };

    if (els.verBadge) {
      els.verBadge.textContent = newer ? '有新版本' : '最新';
      els.verBadge.classList.toggle('warn', newer);
    }
    setUpdateText(newer
      ? ('远端 v' + latest + '，当前 v' + BUILD_INFO.version + '，可以更新')
      : ('已是最新 v' + BUILD_INFO.version), false);

    if (manual) log(newer ? ('发现新版本 v' + latest) : '已是最新版本');
  } catch (e) {
    S.update = { checked: false, latest: '', newer: false, err: e.message };
    if (els.verBadge) els.verBadge.textContent = '检测失败';
    setUpdateText('检测失败：' + e.message + '（可点「手动更新」打开安装页）', true);
    if (manual) log('检测更新失败：' + e.message, true);
  }
}

els.btnCheckUpdate.addEventListener('click', () => { checkUpdate(true); });

els.btnManualUpdate.addEventListener('click', () => {
  const url = BUILD_INFO.updateURL;
  if (!url) {
    log('本地版没有更新地址：请重新从 Gist 地址安装一次', true);
    return;
  }
  const win = window.open(url, '_blank', 'noopener');
  if (win) log('已打开安装页：点「安装」即可更新到最新版');
  else log('弹窗被拦截，请手动打开：' + url, true);
});

/* ⚙ 拖动：移动超过 4px 才算拖，否则当成点击展开 */
let pillDrag = null;

els.pill.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const r = els.pill.getBoundingClientRect();
  pillDrag = {
    dx: e.clientX - r.left,
    dy: e.clientY - r.top,
    x0: e.clientX,
    y0: e.clientY,
    moved: 0
  };
  els.pill.classList.add('dragging');
  try { els.pill.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  e.preventDefault();
});

els.pill.addEventListener('pointermove', (e) => {
  if (!pillDrag) return;
  pillDrag.moved = Math.max(pillDrag.moved,
    Math.abs(e.clientX - pillDrag.x0) + Math.abs(e.clientY - pillDrag.y0));

  const left = clampNum(e.clientX - pillDrag.dx, 0, Math.max(0, window.innerWidth - 34));
  const top = clampNum(e.clientY - pillDrag.dy, 0, Math.max(0, window.innerHeight - 34));
  els.pill.style.left = left + 'px';
  els.pill.style.top = top + 'px';
});

els.pill.addEventListener('pointerup', (e) => {
  if (!pillDrag) return;
  const moved = pillDrag.moved;
  pillDrag = null;
  els.pill.classList.remove('dragging');
  try { els.pill.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

  if (moved < 4) { expandPanel(); return; }

  S.pillPos = {
    left: parseInt(els.pill.style.left, 10) || 0,
    top: parseInt(els.pill.style.top, 10) || 0
  };
  saveUi();
});

window.addEventListener('scroll', redrawHint, true);
window.addEventListener('resize', () => { GEO.dirty = true; redrawHint(); });

/* 拖动面板 */
let dragState = null;
$('hdr').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  const rect = panel.getBoundingClientRect();
  dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
  $('hdr').setPointerCapture(e.pointerId);
  e.preventDefault();
});
$('hdr').addEventListener('pointermove', (e) => {
  if (!dragState) return;
  const left = Math.min(Math.max(0, e.clientX - dragState.dx), window.innerWidth - panel.offsetWidth);
  const top = Math.min(Math.max(0, e.clientY - dragState.dy), window.innerHeight - 40);
  panel.style.left = left + 'px';
  panel.style.top = top + 'px';
  panel.style.right = 'auto';
});
$('hdr').addEventListener('pointerup', (e) => {
  if (!dragState) return;
  dragState = null;
  try { $('hdr').releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

  S.panelPos = {
    left: parseInt(panel.style.left, 10) || 0,
    top: parseInt(panel.style.top, 10) || 0
  };
  saveUi();
});

/* ---------------- 监听棋盘变化，自动重算 ---------------- */

let watchSig = '';
let watchStable = 0;
let quickTimer = null;
let missTicks = 0;

/*
 * 盘面"落稳"判定：同一个指纹要连续 stableMs 没变才算稳。
 * 三消之后棋子往下落、上方补新块，这期间每帧读到的 DOM 都是半截的；
 * 按半截盘面算出来的建议下一帧就不成立，表现就是绿框一直跳。
 */
const SETTLE_MS = 170;   // 读不到引擎时的兜底等待：320ms 太迟钝，170ms 已经够盖住一次下落
/*
 * 落稳判定：两条路。
 *
 * ① 引擎盘面（有就用这条）：引擎的 cells 只在"真正落定"后才变，
 *    连续两次读到同一个引擎盘面就说明落定了——通常 100~150ms，
 *    比死等 DOM 的 320ms 快一倍多，而且不会在动画中间误判。
 * ② DOM 兜底（读不到引擎时）：同签名连续稳定 SETTLE_MS 才算稳。
 */
function settleCheck(g, needMs) {
  const now = Date.now();
  const st = g && g.stateBoard;
  const eng = (st && st.board && st.board.length) ? boardKey(g.stateBoard) : '';
  if (eng) {
    if (S.engSig !== eng) {
      S.engSig = eng;
      S.engAt = now;
      S.engHits = 1;          // 这次算第一眼，下一次读到同一盘面就确认
      return false;
    }
    S.engHits = (S.engHits || 0) + 1;
    if (S.engHits >= 2) {
      S.stableSig = g.sig;
      S.stableAt = now;
      return true;
    }
    return false;
  }

  const need = needMs || SETTLE_MS;
  /* 只比图案：decor（发光/选中）在动画里每帧都在变，用它判稳会永远稳不住 */
  const key = g.itemSig || g.sig;
  if (S.stableSig !== key) {
    S.stableSig = key;
    S.stableAt = now;
    return false;
  }
  return (now - (S.stableAt || 0)) >= need;
}

/* 判定依据：engine=引擎盘面（快）/ dom=靠签名等时间（慢） */
function settleBasis(g) {
  const st = g && g.stateBoard;
  return (st && st.board && st.board.length) ? 'engine' : 'dom';
}

/*
 * 棋盘一变，先等一个很短的间隔再看一眼：如果已经静止就立刻重算。
 * 这样从"你走完一步"到"新提示出现"只要几百毫秒，而不是等下一个扫描周期。
 */
function quickRecheck() {
  if (quickTimer) return;
  quickTimer = setTimeout(() => {
    quickTimer = null;
    if (document.hidden) return;

    let g;
    try { g = readBoard(); } catch (e) { return; }
    if (!g.ok) return;
    if ((g.itemSig || g.sig) !== watchSig) return;   // 图案还没变，交给主循环
    if (!settleCheck(g)) {
      quickTimer = null;
      S.settleRetry = (S.settleRetry || 0) + 1;
      if (S.settleRetry < 20) quickRecheck();          // 还在落，再等一会；最多追 20 次
      return;
    }
    S.settleRetry = 0;
    watchStable = 2;
    try { compute(g); } catch (e) { /* 忽略 */ }
  }, (S.lastGrid && settleBasis(S.lastGrid) === 'engine') ? 70 : 100);
  TIMERS.push(quickTimer);
}

/* 面板收起也继续算：高亮层和面板是分开的，收起面板不该让提示停摆 */
let skipTick = false;
every(() => {
  if (!S.vaultEnabled) return;          // 插件关掉就完全不扫描
  if (document.hidden) return;

  /*
   * 手机/低性能设备：一次扫描超过 25ms 就隔一拍才扫，
   * 否则每 200ms 读 96 个格子的布局会持续占用主线程，拖慢游戏本身的动画。
   */
  if ((S.scanMs || 0) > 25) {
    skipTick = !skipTick;
    if (skipTick) return;
  }

  let g;
  const tScan = performance.now();
  try {
    g = readBoard();
  } catch (e) {
    return;                              // 任何异常都不往外抛，绝不影响游戏本身
  }
  const scan = performance.now() - tScan;
  S.scanMs = S.scanMs == null ? scan : S.scanMs * 0.7 + scan * 0.3;

  if (!g.ok) {
    /*
     * 连击动画期间盘面会短暂出现大量空格，读一次失败很正常。
     * 但连续失败就说明结构变了（比如从预览盘换成真盘），强制丢掉缓存重扫一次。
     */
    missTicks++;
    if (missTicks === 3) { S.gridEl = null; GEO.dirty = true; }
    if (missTicks >= 8 && S.detected) { S.detected = false; clearHint(); setStatus(); }
    return;
  }
  missTicks = 0;

  if ((g.itemSig || g.sig) !== watchSig) {   // 图案变了：可能是动画，快速复查一次
    watchSig = (g.itemSig || g.sig);
    watchStable = 1;
    quickRecheck();
    return;
  }

  if (watchStable === 1) {
    if (!settleCheck(g)) return;         // 还在落，下一拍再看
    watchStable = 2;
    try { compute(g); } catch (e) { /* 同上 */ }
    return;
  }

  /*
   * 盘面没变，但提示层被清空了（切换视图、重新开启插件都会），
   * 这时不必重算，直接把上次的结果重画一遍。
   */
  /* 重画只看图案：decor 抖动不该触发重画，否则每帧擦掉重画一次，看着就是刷新慢 */
  if (S.lastMoves && S.lastMoves.length && ovEl && ovEl.dataset.sig !== (g.itemSig || g.sig)) {
    try { drawHint(g, S.lastMoves); } catch (e) { /* 同上 */ }
  }

  /*
   * 变体只跟"样式"有关，图案没变它也会变（新特效出现、锁条淡出、样式切换）。
   * 面板标注必须跟着走，否则"自动识别 / 疑似锁定"会停在上一盘的样子，
   * 用户看到的下拉和实际盘面不是一回事。renderSpecials 自己会比对签名，代价很小。
   */
  try { renderSpecials(g); } catch (e) { /* 忽略 */ }
}, CONF.watchInterval);

/* ---------------- 彻底关闭 ---------------- */

function kill() {
  TIMERS.forEach((id) => clearInterval(id));
  TIMERS.length = 0;
  clearHint();
  try { host.remove(); } catch (e) { /* 忽略 */ }
}

function killWithNotice() {
  kill();
  try {
    const msg = document.createElement('div');
    msg.style.cssText = 'position:fixed;right:16px;top:16px;z-index:2147483647;background:#16181d;' +
      'color:#8b93a5;border:1px solid #2b3140;border-radius:8px;padding:6px 10px;' +
      'font:12px system-ui,sans-serif;pointer-events:none';
    msg.textContent = '金库助手已关闭 · 刷新页面可恢复';
    document.body.appendChild(msg);
    setTimeout(() => msg.remove(), 4000);
  } catch (e) { /* 忽略 */ }
}

els.btnKill.addEventListener('click', killWithNotice);

/*
 * 复制到剪贴板。之前这里调的是并不存在的 copy()，所以"已复制"只是日志好看、粘贴是空的。
 */
function copyText(text) {
  if (!text) return false;
  LAST_COPY = text;      /* 方便测试与排查：最近一次尝试复制的原文 */

  /* 1) execCommand */
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;' +
      'opacity:0;pointer-events:none;z-index:-1';
    (document.body || document.documentElement).appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.parentNode && ta.parentNode.removeChild(ta);
    if (ok) return true;
  } catch (e) { /* 继续往下试 */ }

  /* 2) 异步剪贴板 API：只能尽力而为，成功与否本轮先按失败处理时不误导用户 */
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => log('已复制到剪贴板（clipboard API）'), () => {});
      return true;
    }
  } catch (e) { /* 继续往下试 */ }

  return false;
}

/* 兜底：把文本摆在一个能选中的框里，用户自己 Ctrl+C（手机长按全选） */
function showCopyBox(text, title) {
  try {
    const old = shadow.getElementById('copyBox');
    if (old) old.remove();

    const box = document.createElement('div');
    box.id = 'copyBox';
    box.className = 'copybox';
    box.innerHTML =
      '<div class="cb-h">' + (title || '复制') + ' <span class="cb-x" id="cbClose">✕</span></div>' +
      '<div class="cb-tip">浏览器没让脚本直接写剪贴板：框里已全选，按 Ctrl+C（手机长按 → 全选 → 复制）</div>' +
      '<textarea class="cb-ta" id="cbTa" readonly></textarea>';
    shadow.appendChild(box);

    const ta = box.querySelector('#cbTa');
    ta.value = text;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const close = () => box.remove();
    box.querySelector('#cbClose').addEventListener('click', close);
    return true;
  } catch (e) {
    log('连复制框都开不出来，请打开控制台手动复制', true);
    return false;
  }
}


/* 整段复制日志：连面板没显示的旧日志一起给，复制不成就弹框让用户自己按 Ctrl+C */
function copyAllLog() {
  const text = (S.logAll || []).join('\n') || '（还没有日志）';
  if (copyText(text)) {
    log('已复制 ' + (S.logAll || []).length + ' 行日志到剪贴板');
  } else {
    log('自动复制被浏览器拦下了，已在面板里弹出可复制的文本框', true);
    showCopyBox(text, '运行日志（共 ' + (S.logAll || []).length + ' 行）');
  }
}
els.btnCopyLog.addEventListener('click', copyAllLog);
if (els.btnCopyLog2) els.btnCopyLog2.addEventListener('click', copyAllLog);

/* ---------------- 面板：只显示用户要看的，其余收进「显示更多」 ---------------- */
function setMore(on) {
  S.panelMore = !!on;
  const advs = shadow.querySelectorAll('.adv');
  for (let i = 0; i < advs.length; i++) advs[i].hidden = !S.panelMore;
  if (els.btnMore) els.btnMore.textContent = S.panelMore ? '收起更多' : '显示更多';
  /* 预览占位文字在第一次识别后才填，收起时不占高度 */
  if (els.preview && !S.panelMore) els.preview.hidden = true;
  else if (els.preview) els.preview.hidden = false;
}

if (els.btnMore) {
  els.btnMore.addEventListener('click', () => {
    setMore(!S.panelMore);
    saveUi();
  });
}

els.btnClearLog.addEventListener('click', () => {
  S.logAll = [];
  if (logEl) logEl.textContent = '';
  try { localStorage.removeItem('vault.logTail'); } catch (e) { /* 忽略 */ }
  log('日志已清空');
});

window.addEventListener('keydown', (e) => {
  if (e.altKey && e.shiftKey && (e.code === 'KeyX' || String(e.key).toLowerCase() === 'x')) {
    e.preventDefault();
    killWithNotice();
  }
}, true);

/* ---------------- 启动 ---------------- */

function boot() {
  if (window.__vaultSolverLoaded) return;
  window.__vaultSolverLoaded = true;

  (document.body || document.documentElement).appendChild(host);

  /* 恢复上次的收起状态和位置 */
  const savedUi = loadUi();
  S.collapsed = !!savedUi.collapsed;
  S.panelPos = savedUi.panelPos || null;
  S.pillPos = savedUi.pillPos || null;
  S.vaultEnabled = savedUi.vaultEnabled !== false;
  S.autoLock = savedUi.autoLock !== false;
  S.showLocks = savedUi.showLocks === true;
  S.prefMode = savedUi.prefMode === 'combo' ? 'combo'
    : (savedUi.prefMode === 'count' ? 'count' : 'score');
  S.autoSample = savedUi.autoSample !== false;
  S.hlStyle = parseInt(savedUi.hlStyle, 10) || S.hlStyle;
  if (!(S.hlStyle >= 1 && S.hlStyle <= 3)) S.hlStyle = 3;
  S.showVariants = savedUi.showVariants !== false;
  S.panelMore = savedUi.panelMore === true;

  if (S.panelPos) applyPanelPos();
  setMore(S.panelMore);

  /*
   * 恢复刷新前的日志：手机上打完一关、页面重新加载过，记录不该凭空消失。
   * 只保留最近 300 条，避免 localStorage 越堆越大。
   */
  try {
    const tail = JSON.parse(localStorage.getItem('vault.logTail') || '[]');
    if (Array.isArray(tail) && tail.length && logEl) {
      const head = document.createElement('div');
      head.className = 'err';
      head.textContent = '—— 以下是刷新前留下的日志，共 ' + tail.length + ' 条 ——';
      logEl.appendChild(head);
      const keep = tail.slice(-200);
      for (const t of keep) {
        const d = document.createElement('div');
        d.textContent = t;
        logEl.appendChild(d);
      }
      S.logAll = keep.concat(S.logAll);
      logEl.scrollTop = logEl.scrollHeight;
    }
  } catch (e) { /* 忽略 */ }
  els.autoLock.checked = S.autoLock;
  if (els.showLocks) els.showLocks.checked = S.showLocks;
  if (els.prefMode) els.prefMode.value = S.prefMode;
  if (els.autoSample) els.autoSample.checked = S.autoSample;
  els.btnVar.checked = S.showVariants;
  if (els.hlStyle) els.hlStyle.value = String(S.hlStyle);
  if (S.collapsed) {
    panel.hidden = true;
    els.pill.hidden = false;
    applyPillPos();
  } else {
    panel.hidden = false;
    els.pill.hidden = true;
  }

  showView('hub');
  applyVaultEnabled();

  if (S.vaultEnabled) {
    const r = compute();
    if (r) log('已识别 ' + r.grid.rows + '×' + r.grid.cols + ' · ' + r.grid.types + ' 种道具 · ' + r.moves.length + ' 个候选');
    else log('还没找到棋盘。进关卡后点「重新识别」，或点「诊断」把结果发我。', true);
  }

  setStatus();

  if (els.buildInfo) {
    els.buildInfo.textContent = 'v' + BUILD_INFO.version +
      (BUILD_INFO.updateURL ? ' · 自动更新已开启' : ' · 本地版：不会自动更新');
    els.buildInfo.className = BUILD_INFO.updateURL ? 'hint' : 'hint warn';
  }
  if (els.verBadge) els.verBadge.textContent = BUILD_INFO.updateURL ? '未检测' : '本地版';

  /* 静默检查更新，6 小时内不重复 */
  try {
    const last = parseInt(localStorage.getItem('vault.lastUpdate') || '0', 10);
    if (BUILD_INFO.updateURL && Date.now() - last > 6 * 3600 * 1000) {
      localStorage.setItem('vault.lastUpdate', String(Date.now()));
      checkUpdate(false);
    }
  } catch (e) { /* 忽略 */ }

  every(() => {
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
  }, 2000);

  /* 给调试/自测留的只读入口 */
  window.__vaultSolver = {
    readBoard: readBoard,
    compute: compute,
    drawHint: drawHint,
    preferSort: preferSort,
    settleCheck: settleCheck,
    settleBasis: settleBasis,
    boardCompare: boardCompare,
    selfCheck: selfCheck,
    splitAxis: splitAxis,
    gridAxis: gridAxis,
    steadyMoves: steadyMoves,
    saveLog: () => (typeof saveLogNow === 'function' ? saveLogNow() : false),
    engineDims: (n) => (typeof engineDims === 'function' ? engineDims(n) : null),
    lastCopy: () => LAST_COPY,
    stateUsable: () => (typeof stateUsable === 'function' ? stateUsable() : false),
    board: () => (S.lastGrid ? S.lastGrid.board : null),
    moves: () => S.lastMoves,
    stats: S,
    build: BUILD_INFO,
    guessKind: guessKind,
    rngFor: boardRng,
    barLayer: barLayer,
    lockReport: lockReport,
    stateReport: stateReport,
    spawnReport: () => (typeof spawnReport === 'function' ? spawnReport() : ''),
    spawnStats: () => (typeof SPAWN === 'object' ? SPAWN : null),
    spawnChance: () => (typeof spawnChanceTable === 'function' ? spawnChanceTable() : null),
    spawnRate: () => (typeof spawnRate === 'function' ? spawnRate() : null),
    resetSpawn: () => (typeof resetSpawn === 'function' ? resetSpawn() : false),
    sampleFrame: sampleFrame,
    /* 真实得分：engine.score 的帧间差值，用来反解游戏计分公式 */
    sampleScore: (g) => (typeof sampleScore === 'function' ? sampleScore(g || S.lastGrid) : null),
    solveBoard: (g) => solveBoard(g || S.lastGrid),
    scoreCorr: () => (typeof modelCorr === 'function' ? modelCorr() : null),
    /* 实测校准：每格几分 / 特效溢价 / 解锁定值 / 是否已切到确定分主导 */
    calib: () => ({
      perCell: typeof measuredPerCell === 'function' ? measuredPerCell() : null,
      premium: typeof measuredSpawnPremium === 'function' ? measuredSpawnPremium() : null,
      lock: typeof measuredLockValue === 'function' ? measuredLockValue() : null,
      certainOnly: !!S.certainOnly,
      k: S.modelK || null
    }),
    scoreReport: () => (typeof scoreReport === 'function' ? scoreReport() : ''),
    /* 几何读数：rows/cols/area + 聚类原始切分（rawRows/rawCols）+ 修正方式（fixedBy） */
    dims: () => dimsInfo(),
    dimsFlaps: () => (S.dimFlaps || 0),
    scoreStats: () => (typeof SCORE_SAMPLE === 'object' ? SCORE_SAMPLE : null),
    resetScore: () => (typeof resetScore === 'function' ? resetScore() : false),
    engine: () => (typeof STATE_ENGINE !== 'undefined' ? STATE_ENGINE : null),
    stateCell: readFramedState,
    stateBoard: () => (S.lastGrid ? S.lastGrid.stateBoard : null),
    lockedGrid: () => hintLockedGrid(S.lastGrid || readBoard()),
    /* 看每格认出来的锁定分数，用来核对红线识别得对不对 */
    scanLocks: () => {      const g = readBoard();
      if (!g || !g.ok) return g;
      const out = [];
      for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) {
          const n = (g.lockBars[r] && g.lockBars[r][c]) || 0;
          if (n > 0) out.push({ r: r, c: c, bars: n, locked: n >= 2 });
        }
      }
      return { rows: g.rows, cols: g.cols, cells: out };
    },
    variants: () => (S.lastGrid ? S.lastGrid.variants : []),
    effectiveKind: (i) => {
      const vs = (S.lastGrid && S.lastGrid.variants) || [];
      const v = vs.find((x) => x.id === i);
      return v ? effectiveKind(v) : '';
    },
    kill: kill
  };
}

boot();

/* ================= 本地私有版：自动三消（公开版不包含本文件） ================= */

/*
 * 只有在 `node vault/build.js --local` 时才会被拼进来，输出 vault-solver.local.user.js。
 * 公开版（default build）里没有这段代码，也不会派发任何输入事件。
 *
 * 设计取舍：随机化是用来打散"机器节奏"的——固定间隔、固定最优手、固定落点，
 * 这三样最容易看出是脚本。所以这里间隔、停顿、选点、按压时长、落点全都抖动，
 * 并且有意不完全走最优手。但要说清楚：这只降低模式感，不能保证不被判定。
 */

const AUTO = {
  on: false,
  timer: null,
  busy: false,
  played: 0,
  fails: 0,
  failStreak: 0,
  sinceRest: 0,
  restEvery: 0,
  restUntil: 0,
  lastSig: '',
  sigSince: 0,
  levelSteps: 0,
  levelScore: null,
  movesSig: '',
  pace: 'dash',
  autoPace: true,           // 自动挡：脚本自己按得分速率调快慢，用户不用选
  autoTier: 3,              // 默认从"冲分"起档
  adaptAt: 0,
  rate: 0,
  lvScore: null,
  lvAt: 0,
  autoStart: true,          // 进关卡自动开打（不用先点按钮）
  paused: false,            // 手动停过就先不自动开，免得关了又自己开
  scannedSig: '',
  waitUntil: 0,
  unsettledSince: 0,        // 从什么时候开始等落稳（0 = 已经稳了）
  avoid: null,              // 上一手点了没反应的那一手，下一挑先躲开（对外接口，兼容老用法）
  /*
   * 点空的起点集合：只记一格的话会"轮着点空"——A 空→点 B→B 空→A 又能被选中。
   * 所以按盘面记一整批，只有盘面真变了（badSig 变了）才清。
   */
  badStarts: {},
  /*
   * 换不动的那一手（按对记，不按格记）。
   * 只记起点会 A→B→A 轮着点空；把第二击那格一起记成"起点要躲"又会毒掉整盘——
   * 一格当终点换不动，不代表它当起点也换不动。真机 08:38 一秒四次点同一处、
   * 换不动 26 次一次没成，就是这两条合起来的后果。
   */
  badPairs: {},
  badSig: '',
  lastTapEl: null,          // 最近一次点的是哪个格：点空时用它复检落点
  lastTapP: null,           // 最近一次落点坐标
  hitChecked: false,        // 本关是否已经做过一次落点体检
  readFailNoted: false,     // 本关"读不到盘面"只提示一次
  deselNoted: false,        // 本关"换不动→先清选中"只提示一次
  vTok: 0,                  // 验盘链的代数：只有最新一条链能推进/判死
  deadNoted: false,         // 本盘"剩下的手都点空过"只提示一次
  deadN: 0,                 // 连续"无手可打"的轮数，够三次就把旧账清掉重试
  /* 读不到棋盘的计时：以前这段是静默 return，用户看到的是「开了没反应」 */
  noBoardSince: 0,
  noBoardAt: 0,
  noBoardNotes: 0,
  rescueN: 0,               // 本关挡屏自救点了几下（最多 6 下，别点花了）
  rescueAt: 0,
  rescueHit: false,         // 上一次自救点到了按钮（决定下一次等 0.8s 还是 1.6s）
  scanTries: 0,             // 本关已经自动点过几次「重新识别」（最多 2 次）
  blindSum: 0,              // 累计"读不到盘"的毫秒（跨关不重置，关账按关取差值）
  blindMax: 0,
  rescueSum: 0,
  lvBaseBlind: 0,           // 本关开始时的基线，关账拿差值
  lvBaseRescue: 0,
  /* 每关的关账统计：一关只写一行，贴给作者就能一次定位问题 */
  st: {
    moves: 0, first: 0, noop: 0, paceN: 0, compute: 0, computeN: 0, waitSum: 0, waitMax: 0, startAt: 0, done: false,
    touchWin: 0,            // 本关用 touch 路径救回来的手数
    hitBad: 0,              // 本关落点没命中目标格的手数
    readFail: 0,            // 本关点完读不到盘面的次数
    reactSum: 0,            // 点完到看清盘面变了的总毫秒（验盘轮询实测）
    reactN: 0,              // 量了几手
    reactMax: 0,            // 最慢那一手
    pickDead: 0             // 本关"手都点空过、等盘面变"的次数
  },
  /*
   * 本关的目标分 / 限时 / 剩余秒数。三个来源按可靠性排：
   *   cfg（engine.cfg，最准但内容未证实）→ 界面文字（目标 x / y、倒计时）→ 关卡表（房间号兜底）
   * 目的是把「需要多少分/秒」算出来，而不是猜一个固定 115。
   */
  lv: {
    no: null,        // 第几关（「房间 x/6」或 cfg.room）
    target: null,    // 目标分
    limit: null,     // 限时总秒数
    startAt: 0,      // 本关开始时刻（用限时倒推剩余时要用）
    remain: null,    // 界面直接读到的剩余秒数（只存通过校验的值）
    remainAt: 0,     // 上面那个数是什么时候读到的
    raw: null,       // 界面上一次扫到的原始读数（含假数字，用来判"一直不动"）
    rawAt: 0,        // 原始读数上次变动的时刻
    remainBad: false, // 这关已经报过"读数不可信"，一次关只报一行
    src: '',         // 数据来源：cfg / 界面 / 关卡表
    logged: false,   // 这一关的「关卡目标」日志写过没有
    at: 0            // 上次刷新时刻
  },
  paceLabel() {
    if (this.pace === 'calm') return '稳（慢）';
    if (this.pace === 'fast') return '快';
    if (this.pace === 'turbo') return '极速';
    if (this.pace === 'dash') return '冲分';
    return '正常';
  },
  lastGapAt: 0,
  cfg: {
    gapMin: 900,
    gapMax: 2300,
    restMin: 4000,
    restMax: 11000,
    restEveryMin: 6,
    restEveryMax: 12,
    stableMs: 420,
    thinkMin: 350,
    thinkMax: 900,
    pressMin: 26,
    pressMax: 62,
    jitter: 0.16,
    weights: [0.86, 0.1, 0.04],
    maxPerLevel: 60,
    hesitateP: 0.07,
    scanMin: 180,
    scanMax: 520
  }
};

/*
 * 拟人节奏：真人不是固定节拍，是"快几下、停一下、偶尔发呆"。
 * 所以间隔用偏斜分布（多数落在低段，偶尔拖长尾），而不是均匀随机。
 * 三档给不同手速的人用，默认 normal。
 */
var PACE_ORDER = ['calm', 'normal', 'fast', 'dash', 'turbo'];

var PACE = {
  /*
   * v1.0.17：真机反馈「有的时候反应有些慢」——慢的不是手速，是每手两段固定等待：
   * ① 点完固定等 700–1300ms 才去验盘（盘面通常 200ms 就变了，白等那一截）；
   * ② 落稳后还要再「扫一眼」250–700ms 才挑手。
   * 验盘已经改成轮询（autoVerify），这里只把扫描犹豫砍掉一半：
   * 人扫一眼也就 100–300ms，250–700 是把"反应慢"写进了参数里。
   * hesitateP 与长尾（think/rest）不动——装人的部分留着。
   */
  calm:   { gap: [900, 2000],  think: [600, 1400], rest: [3200, 8000], restEvery: [7, 14], hesitateP: 0.10, scan: [120, 330] },
  normal: { gap: [520, 1200],  think: [380, 900],  rest: [2000, 4800], restEvery: [9, 18], hesitateP: 0.07, scan: [90, 260] },
  fast:   { gap: [320, 760],   think: [250, 520],  rest: [1100, 2400], restEvery: [14, 26], hesitateP: 0.04, scan: [60, 170] },
  /* 冲分档：关卡有硬性分数/时间要求（第 3 关 49 秒 2600 分），慢悠悠过不去 */
  dash:   { gap: [80, 210],    think: [60, 150],   rest: [600, 1300],  restEvery: [28, 44], hesitateP: 0.005, scan: [20, 60] },
  /* 极速档：第 5/6 关这种 96~128 分/秒的硬门槛，留给落稳的时间只够确认一帧 */
  turbo:  { gap: [40, 120],    think: [40, 100],   rest: [450, 1000],  restEvery: [36, 56], hesitateP: 0,     scan: [0, 25]  }
};

/*
 * 关卡表：用户口述的 6 关限时/目标（2026-12-04）。只是第三选择——
 * 读不到 cfg 和界面文字时，靠「房间 x/6」的关卡号兜底。
 */
var LEVEL_TABLE = [
  { no: 1, sec: 60, target: 1800 },
  { no: 2, sec: 54, target: 2160 },
  { no: 3, sec: 49, target: 2600 },
  { no: 4, sec: 44, target: 3110 },
  { no: 5, sec: 39, target: 3740 },
  { no: 6, sec: 35, target: 4490 }
];

/*
 * 每档大约能吃下多少分/秒（按间隔+两击+落稳估的，真机日志到手后按实测再校）。
 * 作用是把「需要速率」翻成「该在哪一档」，而不是让 115 这个常量决定一切。
 */
var PACE_CAP = { calm: 45, normal: 75, fast: 110, dash: 150, turbo: 210 };

function autoRnd(a, b) { return a + Math.random() * (b - a); }

/* 偏斜随机：u^1.7 让多数落在靠前的 40%，少数拖成长尾——像人在"连着点"和"想一想"之间切换 */
function autoHuman(a, b) {
  const u = Math.pow(Math.random(), 1.7);
  return a + (b - a) * u;
}

function autoSetPace(name) {
  const key = PACE[name] ? name : 'normal';
  const t = PACE[key];
  /* 冲分档不用等这么久：盘面 200ms 不动就算落稳了 */
  AUTO.cfg.stableMs = key === 'turbo' ? 60 : (key === 'dash' ? 120 : (key === 'fast' ? 240 : 320));
  /* 极速档放弃 4% 的随机扰动：先保住分，随机化还有间隔和落点抖动 */
  AUTO.cfg.weights = key === 'turbo' ? [0.94, 0.05, 0.01] : [0.86, 0.1, 0.04];
  AUTO.pace = key;
  if (AUTO.st) AUTO.st.paceN++;
  AUTO.cfg.gapMin = t.gap[0];
  AUTO.cfg.gapMax = t.gap[1];
  AUTO.cfg.thinkMin = t.think[0];
  AUTO.cfg.thinkMax = t.think[1];
  AUTO.cfg.restMin = t.rest[0];
  AUTO.cfg.restMax = t.rest[1];
  AUTO.cfg.restEveryMin = t.restEvery[0];
  AUTO.cfg.restEveryMax = t.restEvery[1];
  AUTO.cfg.hesitateP = t.hesitateP;
  AUTO.cfg.scanMin = t.scan[0];
  AUTO.cfg.scanMax = t.scan[1];
  /* 冲分档顺手把求解也调轻：候选 8 手、每手 2 次模拟，算一手 5ms 左右 */
  try {
    if (key === 'turbo') {
      S.fastCandidates = 6;
      S.fastSims = 1;
      S.comboBoost = 0.15;
    } else if (key === 'dash') {
      S.fastCandidates = 8;
      S.fastSims = 2;
      S.comboBoost = 0.2;
    } else {
      S.fastCandidates = 10;
      S.fastSims = 3;
      S.comboBoost = 0.35;
    }
  } catch (e) { /* S 还没起来就算了 */ }
  return key;
}
function autoInt(a, b) { return Math.floor(autoRnd(a, b + 1)); }

function autoLog(msg, err) {
  try { log('[自动] ' + msg, err); } catch (e) { /* 忽略 */ }
}

function autoBadKey(a) { return a ? (a[0] + ',' + a[1]) : ''; }
function autoPairKey(a, b) {
  return (a && b) ? (autoBadKey(a) + '>' + autoBadKey(b)) : '';
}

/* 盘面一换，这批"点空过"的记录就作废：同一块盘上的失败才值得躲 */
function autoBadSync(sig) {
  const s = sig === undefined || sig === null ? '' : String(sig);
  if (AUTO.badSig !== s) {
    AUTO.badSig = s;
    AUTO.badStarts = {};
    AUTO.badPairs = {};
  }
}

/* 在 top3 里按权重挑一手：不全是最优，才不像机器。
   点空过的起点整批避开（只躲一格会 A→B→A 轮着点空），盘面真变了才解除 */
function autoPick(moves, sig) {
  const all = (moves || []).slice(0, 60);
  if (!all.length) return null;
  autoBadSync(sig === undefined ? AUTO.badSig : sig);
  const bad = AUTO.badStarts || {};
  const badPair = AUTO.badPairs || {};
  AUTO.pickDead = false;
  const ok = (mv) => {
    if (!mv || !mv.move) return true;
    const a = mv.move.a, b = mv.move.b;
    if (a && bad[autoBadKey(a)]) return false;
    return !badPair[autoPairKey(a, b)];
  };
  /* 先在 top3 里挑；都点空过就往下看（锁定块常常正好压在最上面几手） */
  let list = all.slice(0, 3).filter(ok);
  if (!list.length) list = all.slice(3, 9).filter(ok);
  if (!list.length) list = all.slice(9, 24).filter(ok);
  if (!list.length) list = all.filter(ok);
  if (!list.length) {
    /*
     * 这块盘上所有候选的起点都点空过。以前这里退回原列表——于是同一手被无限重点，
     * 真机日志 08:38:31 一秒内点了四次同一处、绿框一直卡在那儿。
     * 现在返回 null，让 autoTick 等盘面变；连着三轮都没手可打才把旧账清掉重试。
     */
    AUTO.pickDead = true;
    AUTO.deadN = (AUTO.deadN || 0) + 1;
    if (AUTO.deadN >= 3) {
      AUTO.deadN = 0;
      AUTO.badStarts = {};
      AUTO.badSig = '';
      AUTO.deadNoted = false;
    }
    return null;
  }
  const wmax = Math.max(0, AUTO.cfg.weights.length - 1);
  const w = list.map((_, i) => AUTO.cfg.weights[Math.min(i, wmax)]);
  const sum = w.reduce((a, b) => a + b, 0);
  let x = Math.random() * sum;
  for (let i = 0; i < list.length; i++) {
    x -= w[i];
    if (x <= 0) return list[i];
  }
  return list[0];
}

/* 格子里随机一点，别每次都点正中心 */
function autoPoint(el) {
  const r = el.getBoundingClientRect();
  const j = AUTO.cfg.jitter;
  return {
    x: r.left + r.width * (0.5 + autoRnd(-j, j)),
    y: r.top + r.height * (0.5 + autoRnd(-j, j))
  };
}

function autoSend(el, type, x, y, extra) {
  const base = Object.assign({
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    detail: 1,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: 0
  }, extra || {});
  let ev = null;
  if (type.indexOf('pointer') === 0 && typeof window.PointerEvent === 'function') {
    try { ev = new window.PointerEvent(type, base); } catch (e) { ev = null; }
  }
  if (!ev) {
    const map = { pointerover: 'mouseover', pointerdown: 'mousedown', pointerup: 'mouseup', pointermove: 'mousemove' };
    const t = map[type] || type;
    try { ev = new window.MouseEvent(t, base); } catch (e) { ev = null; }
  }
  if (!ev) return;
  try { el.dispatchEvent(ev); } catch (e) { /* 忽略 */ }
}

/* 一次点击：按下 → 抖动 → 抬起 → click */
function autoTap(el) {
  const p = autoPoint(el);
  const hold = autoInt(AUTO.cfg.pressMin, AUTO.cfg.pressMax);
  AUTO.lastTapEl = el;
  AUTO.lastTapP = { x: p.x, y: p.y };
  autoSend(el, 'pointerover', p.x, p.y);
  autoSend(el, 'pointerdown', p.x, p.y, { buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true });
  autoSend(el, 'mousedown', p.x, p.y, { buttons: 1 });
  setTimeout(() => {
    autoSend(el, 'pointerup', p.x, p.y, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    autoSend(el, 'mouseup', p.x, p.y);
    autoSend(el, 'click', p.x, p.y);
  }, hold);
  return p;
}

/* ---------------- touch 路径：手机上真正被游戏认的是触摸，不是鼠标 ---------------- */

function autoTouchOk() {
  try {
    if (typeof window.TouchEvent !== 'function') return false;
    if (typeof window.Touch !== 'function') return false;
    const t = new window.Touch({ identifier: 7, target: document.body, clientX: 1, clientY: 1 });
    return !!t && typeof t.identifier === 'number';
  } catch (e) { return false; }
}

function autoTouchPoint(el, id) {
  const p = autoPoint(el);
  let touch = null;
  try {
    touch = new window.Touch({
      identifier: id || 7, target: el,
      clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y,
      pageX: p.x, pageY: p.y, radiusX: 6, radiusY: 6, force: 1
    });
  } catch (e) { touch = null; }
  return { x: p.x, y: p.y, touch: touch };
}

function autoTouchSend(el, type, tps) {
  const list = tps || [];
  const live = (type === 'touchend' || type === 'touchcancel') ? [] : list;
  let ev = null;
  try {
    ev = new window.TouchEvent(type, {
      bubbles: true, cancelable: true, composed: true, view: window,
      touches: live, targetTouches: live, changedTouches: list
    });
  } catch (e) { ev = null; }
  if (!ev) {
    /* 有的环境 TouchEvent 构造不接受字典：退化成普通事件，手工挂上 touch 列表 */
    try {
      ev = new window.Event(type, { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(ev, 'touches', { value: live, configurable: true });
      Object.defineProperty(ev, 'targetTouches', { value: live, configurable: true });
      Object.defineProperty(ev, 'changedTouches', { value: list, configurable: true });
    } catch (e2) { ev = null; }
  }
  if (!ev) return false;
  try { el.dispatchEvent(ev); } catch (e3) { /* 忽略 */ }
  return true;
}

/* 一次触摸：touchstart → 停一会儿 → touchend。
   故意不补 click、也不发 touchcancel —— 游戏端只认触摸流时这两样都会让它以为手指还在 */
function autoTouchTap(el) {
  if (!autoTouchOk()) return false;
  const p = autoTouchPoint(el);
  const hold = autoInt(AUTO.cfg.pressMin, AUTO.cfg.pressMax);
  AUTO.lastTapEl = el;
  AUTO.lastTapP = { x: p.x, y: p.y };
  autoTouchSend(el, 'touchstart', [p.touch]);
  setTimeout(() => { autoTouchSend(el, 'touchend', [p.touch]); }, hold);
  return true;
}

/* ---------------- 落点体检：这一下到底点到了哪个元素 ---------------- */

function autoElDesc(el) {
  if (!el) return '量不到';
  try {
    let name = (el.tagName || '?').toLowerCase();
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
    if (cls) name += '.' + cls;
    const par = el.parentElement;
    if (par && par.tagName && par.tagName.toLowerCase() !== 'body') {
      const pc = typeof par.className === 'string' ? par.className.trim().split(/\s+/)[0] : '';
      name += ' < ' + par.tagName.toLowerCase() + (pc ? '.' + pc : '');
    }
    return name;
  } catch (e) { return '读不出元素'; }
}

function autoHitOne(el, p) {
  let hit = null;
  let known = true;
  try {
    if (typeof document.elementFromPoint !== 'function') known = false;
    else hit = document.elementFromPoint(p.x, p.y);
  } catch (e) { known = false; }
  if (!known) return { ok: null, text: '量不到命中（这儿没有 elementFromPoint）' };
  const inside = !!(el && hit && (hit === el || (el.contains && el.contains(hit))));
  if (inside) return { ok: true, text: '命中目标格' };
  if (!hit) return { ok: false, text: '那个坐标上没有元素（被完全遮住或坐标对不上）' };
  return { ok: false, text: '命中 ' + autoElDesc(hit) + '（不在目标格里）' };
}

function autoHitReport(g, mv) {
  const a = autoCellAt(g, mv && mv.move ? mv.move.a : null);
  const b = autoCellAt(g, mv && mv.move ? mv.move.b : null);
  if (!a || !b) return { ok: false, text: '找不到格子（棋盘可能刚重排）' };
  const pa = autoPoint(a);
  const pb = autoPoint(b);
  const ha = autoHitOne(a, pa);
  const hb = autoHitOne(b, pb);
  const rc = mv && mv.move ? (mv.move.a[0] + ',' + mv.move.a[1]) : '?';
  const text = '起点 [' + rc + '] (' + Math.round(pa.x) + ',' + Math.round(pa.y) + ') ' + ha.text
    + '；第二击 (' + Math.round(pb.x) + ',' + Math.round(pb.y) + ') ' + hb.text;
  const ok = (ha.ok === false || hb.ok === false) ? false : ((ha.ok === true && hb.ok === true) ? true : null);
  return { ok: ok, text: text };
}

function autoCellAt(g, rc) {
  const row = g.cells && g.cells[rc[0]];
  const el = row && row[rc[1]];
  return el && el.isConnected !== false ? el : null;
}

/*
 * 这一手的格子上是不是盖着别的东西（奖品图、特效层、选中框）。
 * 2026-12-07 电脑版缩放的日志里，起点 [2,3] 的落点体检命中 span.vault-op-prize，
 * 而游戏对这种格子本来就不认交换 —— 表现出来就是"鼠标路径没反应"→ touch 重打 → 还是不动，
 * 白等 500ms 以上、还多记一次空点。量一次就知道，别把它当输入失败。
 */
function autoCoveredCells(g, mv) {
  const hit = (el) => {
    if (!el) return 'unknown';
    let p = null;
    try { p = autoPoint(el); } catch (e) { return 'unknown'; }
    try {
      if (typeof document.elementFromPoint !== 'function') return 'unknown';
      const h = document.elementFromPoint(p.x, p.y);
      if (!h) return 'none';
      return (h === el || (el.contains && el.contains(h))) ? 'cell' : 'other';
    } catch (e) { return 'unknown'; }
  };
  const a = autoCellAt(g, mv && mv.move ? mv.move.a : null);
  const b = autoCellAt(g, mv && mv.move ? mv.move.b : null);
  return { a: hit(a), b: hit(b) };
}

/* 换关（分数回落）就把每关步数清零，目标/限时也重新读 */
function autoCheckLevel() {
  let sc = null;
  try {
    if (typeof STATE_ENGINE !== 'undefined' && STATE_ENGINE && isFinite(STATE_ENGINE.score)) sc = STATE_ENGINE.score;
  } catch (e) { /* 忽略 */ }
  if (sc === null) return;
  if (AUTO.levelScore !== null && sc < AUTO.levelScore) {
    AUTO.levelSteps = 0;
    try { autoReport('换关'); } catch (e) { /* 关账失败不影响打 */ }
    autoLevelReset(Date.now());
    autoLog('换关了，每关步数清零');
  }
  AUTO.levelScore = sc;
}

/* 落稳/换手只看图案网格：decor（发光、选中、动画）每帧都在变，
   拿整盘 sig 判稳会让自动打永远等不稳（手机实测整关不动手） */
function autoSig(g) { return (g && (g.itemSig || g.sig)) || ''; }

function autoGap() {
  /* 两次点击的间隔：极速档不该还等 220–560ms，那是稳档的手速。
     但也不能低于 100ms —— 手机上一击还没被认下来就点第二下，游戏会当成没点 */
  return (AUTO.pace === 'turbo') ? autoInt(100, 180)
    : ((AUTO.pace === 'dash') ? autoInt(150, 300) : autoInt(220, 560));
}

/*
 * 点完一手之后：等一会儿看盘面有没有变，没变就记一次失败。
 * phase=1 走鼠标路径；没反应且环境支持触摸时，换 touch 把这一手重打一次（phase=2 判死），
 * 这样"手机端只认触摸"就不会被记成点空。
 */
function autoVerify(g, mv, phase) {
  const p = phase === 2 ? 2 : 1;
  const before = autoSig(g);
  /*
   * 一条验盘链只允许一条在跑：真机日志里同一次「鼠标路径没反应」被写了 2–4 遍，
   * 根因是 autoPlayMove 里点完第二击就把 busy 放开了，主循环趁验盘窗口又开了一手，
   * 两条链同时轮询、同时判死、还各发一遍 touch 重打——对手游来说等于连点，绿框就卡住。
   * 现在 busy 由验盘链自己持有，链尾才放开；旧链的定时器发现代数不对就直接退出。
   */
  const tok = ++AUTO.vTok;
  const alive = () => tok === AUTO.vTok;
  AUTO.busy = true;
  /*
   * v1.0.17：原来点完固定等 700–1300ms（冲分/极速 260–520）才读一次盘面。
   * 真机日志里盘面基本 200ms 就变了，剩下那 0.4–1.1 秒全是白等——「反应慢」主要就是这段。
   * 改成每 60–90ms 轮询一帧：看清了就立刻收工；最长窗口不变，没变照样判死。
   * 顺手改善「点完读不到盘面」：窗口里只要有一拍可读就以那一拍为准，
   * 只有整窗一次都没读到才记「读盘失败」（以前是一拍定生死）。
   */
  const max = (AUTO.pace === 'turbo' || AUTO.pace === 'dash')
    ? autoInt(260, 520)
    : autoInt(700, 1300);
  const pollMs = 60 + autoInt(0, 30);
  const t0 = Date.now();
  let readable = 0;
  const releaseBusy = () => { if (alive()) AUTO.busy = false; };

  const step = (el) => {
    if (!alive()) return;
    let now = null;
    try { now = readBoard(); } catch (e) { now = null; }
    if (!now || !now.ok) {
      /* 这一拍读不到盘面：窗口里再试，别一拍就判"读不到" */
      if (el < max) { setTimeout(() => step(Date.now() - t0), pollMs); return; }
      if (readable) { giveUp(el); return; }
      /* 整窗都读不到：判不出对错，记一笔但不算空点（否则会被冤枉成点了没反应） */
      releaseBusy();
      if (AUTO.st) AUTO.st.readFail++;
      if (!AUTO.readFailNoted) {
        AUTO.readFailNoted = true;
        autoLog('点完读不到盘面（识别没输出），这一步算不了对错，继续打', true);
      }
      return;
    }
    readable++;
    if (autoSig(now) !== before) {
      releaseBusy();
      AUTO.failStreak = 0;
      AUTO.avoid = null;
      AUTO.badStarts = {};
      autoBadSync(autoSig(now));
      if (AUTO.st) {
        AUTO.st.reactSum += el;
        AUTO.st.reactN++;
        if (el > AUTO.st.reactMax) AUTO.st.reactMax = el;
      }
      if (p === 2 && AUTO.st) AUTO.st.touchWin++;
      return;
    }
    /* 盘面还没动：窗口内继续看（轮询的关键一步，以前这里是直接判死） */
    if (el < max) { setTimeout(() => step(Date.now() - t0), pollMs); return; }
    releaseBusy();
    giveUp(el);
  };

  /* 判死：记空点、记起点、给一行带落点体检的证据 */
  function giveUp(el) {
    if (!alive()) return;
    const ra = mv && mv.move ? mv.move.a : null;
    const rb = mv && mv.move ? mv.move.b : null;
    /* 鼠标路径没被认：手机上真正吃的是触摸，先换 touch 重打这一手，别急着算空点 */
    if (p === 1 && ra && rb && autoTouchOk()) {
      const ea = autoCellAt(g, ra);
      const eb = autoCellAt(g, rb);
      if (ea && eb) {
        autoLog('鼠标路径没反应（起点 [' + ra.join(',') + ']），改用 touch 路径把这一手重打一次', true);
        AUTO.busy = true;
        autoTouchTap(ea);
        setTimeout(() => {
          autoTouchTap(eb);
          autoVerify(g, mv, 2);
        }, autoGap());
        return;
      }
    }
    AUTO.fails++;
    AUTO.failStreak++;
    if (AUTO.st) AUTO.st.noop++;
    /* 记下这一手的起点，下一挑先躲开；同时作废候选缓存，逼它重新算一份新的 */
    let detail = '';
    try { detail = autoHitReport(g, mv).text; } catch (e) { detail = ''; }
    if (ra) {
      AUTO.avoid = [ra[0], ra[1]];
    } else {
      AUTO.avoid = null;
    }
    /* 只记这一对：同一对换不动就再也不点它。不记格子——一格当终点换不动，
       换个起点再来还是能成，记成"起点要躲"会把整盘可选的手一起毒掉 */
    if (ra && rb) AUTO.badPairs[autoPairKey(ra, rb)] = 1;
    /*
     * 绿框卡住：游戏拒绝一次非法交换时，选中会留在第一格。下一手再点这一格等于"取消选中"，
     * 于是同一对被反复点、一次也换不成，体感就是「绿框卡住 + 自动延迟」。
     * 判死时先补一下就起点，把选中清掉，再从新起点出手。
     */
    if (ra) {
      const ea = autoCellAt(g, ra);
      if (ea) {
        try { (autoTouchOk() ? autoTouchTap : autoTap)(ea); } catch (e) { /* 清选中失败不影响换手 */ }
        if (!AUTO.deselNoted) {
          AUTO.deselNoted = true;
          autoLog('这一手换不动，先把选中清掉——绿框一直卡在同一格就是这么来的', true);
        }
      }
    }
    AUTO.movesSig = '';
    autoLog('这一手点了没反应（' + AUTO.failStreak + ' 次，等了 ' + Math.round(el) + 'ms 盘面没动）' +
      (detail ? '：' + detail : '') + (p === 2 ? ' · touch 也不行' : ''), true);
    if (AUTO.failStreak >= 3) {
      AUTO.failStreak = 0;
      /* 极速档一关只有几十秒，连歇 4–7 秒等于送掉这关 */
      const rest = (AUTO.pace === 'turbo') ? autoRnd(800, 1400)
        : ((AUTO.pace === 'dash') ? autoRnd(1600, 2600) : autoRnd(4200, 6800));
      AUTO.restUntil = Date.now() + rest;
      autoLog('连点三次没反应，歇 ' + Math.round(rest / 100) / 10 + ' 秒再看');
    }
  }

  /* 第一拍不再等整窗：60–90ms 就读一次，盘面一变马上收工 */
  setTimeout(() => step(Date.now() - t0), pollMs);
}

function autoPlayMove(g, mv, useTouch) {
  const a = autoCellAt(g, mv.move.a);
  const b = autoCellAt(g, mv.move.b);
  if (!a || !b) {
    AUTO.fails++;
    return false;
  }
  const touch = !!useTouch && autoTouchOk();
  /*
   * 先量一眼：这两格被奖品图/特效盖着的话，游戏本来就不认交换。
   * 干等着它"没反应"再换 touch 重打，等于每手白扔 1 秒（电脑版缩放实测就是这样）。
   */
  let cov = null;
  try { cov = autoCoveredCells(g, mv); } catch (e) { cov = null; }
  AUTO.lastCov = cov;
  if (cov && (cov.a === 'other' || cov.b === 'other')) {
    const ca = mv && mv.move ? mv.move.a : null;
    const cb = mv && mv.move ? mv.move.b : null;
    if (ca && cb) AUTO.badPairs[autoPairKey(ca, cb)] = 1;
    AUTO.fails++;
    if (!AUTO.coverNoted) {
      AUTO.coverNoted = true;
      autoLog('有格子上盖着奖品图/特效（起点 [' + (ca ? ca.join(',') : '?') +
        ']，落点 ' + (cov.a === 'other' ? '被挡' : '正常') + '/' + (cov.b === 'other' ? '被挡' : '正常') +
        '），那种格子游戏不认交换——已标成避开、直接换一手', true);
    }
    return false;
  }
  AUTO.busy = true;
  const gap = autoGap();
  const tapFn = touch ? autoTouchTap : autoTap;
  /* 每关头一次出手做一次落点体检：命中不在格子里说明被面板/坐标空间挡住了 */
  if (!touch && !AUTO.hitChecked) {
    AUTO.hitChecked = true;
    try {
      const chk = autoHitReport(g, mv);
      if (chk.ok === false && AUTO.st) AUTO.st.hitBad++;
      autoLog('落点体检：' + chk.text, true);
    } catch (e) { /* 体检失败不影响打 */ }
  }
  tapFn(a);
  setTimeout(() => {
    tapFn(b);
    /*
     * 计数不能挂在"非 touch"上：电脑版 Chrome 也有 TouchEvent，
     * 第一手鼠标路径没反应后整关都走 touch 重打，于是 2026-12-07 的关账里
     * 出现了「出手 0 手 / 首手 ?s」而得分确实在涨——手打了，只是没记账。
     */
    AUTO.played++;
    AUTO.sinceRest++;
    AUTO.levelSteps++;
    if (AUTO.st) {
      AUTO.st.moves++;
      if (touch) AUTO.st.touchHands = (AUTO.st.touchHands || 0) + 1;
      if (!AUTO.st.first) AUTO.st.first = Date.now();
    }
    /* busy 交给验盘链自己放：点完立刻放开的话，主循环会在验盘窗口里再开一手 */
    autoVerify(g, mv, 1);
  }, gap);
  return true;
}

/*
 * 开着自动却读不到盘面：以前这一支是静默 return，用户看到的就是「开了半天没动静」。
 * 真机日志 08:10:52 开打 → 08:11:11 才读到关卡目标，中间 19 秒一句日志都没有。
 * 现在 1.2 秒起提示一行，之后每 6 秒最多再提示一次，每关最多 3 行；盘面回来时补一行等了几秒。
 */
function autoNoBoard(now, reason) {
  if (!AUTO.noBoardSince) AUTO.noBoardSince = now;
  const waited = now - AUTO.noBoardSince;
  if (!AUTO.on) { AUTO.noBoardSince = 0; return; }
  if (waited >= 1200 && (AUTO.noBoardNotes || 0) < 3 &&
      (!AUTO.noBoardAt || now - AUTO.noBoardAt >= 6000)) {
    AUTO.noBoardNotes = (AUTO.noBoardNotes || 0) + 1;
    AUTO.noBoardAt = now;
    /* 以前只说「读不到棋盘」，看不出是弹窗挡着还是动画中：把识别给的理由一起写出来 */
    const why = reason ? ('：' + reason) : '';
    autoLog('自动开着，但读不到棋盘（已等 ' + (waited / 1000).toFixed(1) + 's）' + why, true);
  }
}

/* 挡屏自救：读不到盘面 2.5 秒以上、且识别说的是"找不到容器 / 格子对不上"（弹窗盖住的样子），
   就去点一下挡屏上的「继续/确定」之类；每关最多 3 次，两次之间隔 3 秒，别点花了 */
const AUTO_ASSURE_WORDS = ['继续', '继续挑战', '确定', '好的', '好', '关闭', '知道了', '知道了！', '下一关', '开始', '再来一次', '重试'];
function autoFindDismiss() {
  try {
    const all = document.querySelectorAll('button, div, span, a');
    let n = 0;
    let best = null;
    let bestArea = Infinity;
    for (const el of all) {
      if (n > 1200) break;
      n++;
      if (el.closest && el.closest('#vault-host')) continue;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 8) continue;
      if (AUTO_ASSURE_WORDS.indexOf(txt) < 0) continue;
      let r = null;
      try { r = el.getBoundingClientRect(); } catch (e) { r = null; }
      if (!r || r.width < 12 || r.height < 12) continue;
      if (r.width > window.innerWidth * 0.9 && r.height > window.innerHeight * 0.9) continue;
      /* 遮罩容器也带这段文字：按面积取最小的那一个，真正能点的是按钮本身 */
      const area = r.width * r.height;
      if (area < bestArea) { bestArea = area; best = el; }
    }
    if (best) return { el: best, text: (best.textContent || '').trim() };
  } catch (e) { /* 忽略 */ }
  return null;
}

function autoRescue(now, reason) {
  if (!AUTO.on) return;
  if (!AUTO.noBoardSince) return;
  const waited = now - AUTO.noBoardSince;
  /*
   * 关卡开头的「开始」按钮是常事（真机 09:39 日志：等了 9.4 秒才点掉它）。
   * 所以第一次 1.2 秒就想找一次；找到按钮再 0.8 秒复找一次，找不到就退到 1.6 秒。
   * 每关最多 6 下（点错也可能弹回来），两次之间至少 800ms。
   */
  const firstAt = 1200;
  if (waited < firstAt) return;
  if (AUTO.rescueAt && now - AUTO.rescueAt < (AUTO.rescueHit ? 800 : 500)) return;
  const why = String(reason || '');
  /* 动画/空格这类"等一会儿就会有"的，不瞎点 */
  if (why && why.indexOf('空格') >= 0) return;
  const found = autoFindDismiss();
  if (found) {
    if ((AUTO.rescueN || 0) >= 6) return;
    AUTO.rescueN = (AUTO.rescueN || 0) + 1;
    AUTO.rescueSum = (AUTO.rescueSum || 0) + 1;
    AUTO.rescueAt = now;
    AUTO.rescueHit = true;
    autoLog('挡屏上有个「' + found.text + '」，点它一下试试（读不到棋盘 ' +
      (waited / 1000).toFixed(1) + 's）', true);
    try { autoTap(found.el); } catch (e) { /* 点不动就算了 */ }
    AUTO.waitUntil = now + autoInt(300, 600);
    return;
  }
  /* 页面上什么按钮都没有：让面板自己再识别一次（等价于点「重新识别」），每关最多 2 次 */
  if ((AUTO.scanTries || 0) < 2) {
    AUTO.scanTries = (AUTO.scanTries || 0) + 1;
    AUTO.rescueAt = now;
    AUTO.rescueHit = false;
    try {
      const host = document.getElementById('vault-host');
      const btn = host && host.shadowRoot ? host.shadowRoot.getElementById('btnScan') : null;
      if (btn) {
        autoLog('读不到棋盘，自动点一次「重新识别」', true);
        btn.click();
      }
    } catch (e) { /* 忽略 */ }
  }
}

function autoBoardBack() {
  if (!AUTO.noBoardSince) return;
  const waited = Date.now() - AUTO.noBoardSince;
  AUTO.noBoardSince = 0;
  /* 关账要知道这一关到底被"读不到盘"吃掉多少秒（09:18 那次是 12.3 秒，整关就剩 8 秒了） */
  if (waited >= 1200) {
    AUTO.blindSum = (AUTO.blindSum || 0) + waited;
    if (waited > (AUTO.blindMax || 0)) AUTO.blindMax = waited;
  }
  if (AUTO.on && waited >= 1200) {
    autoLog('盘面出来了（等了 ' + (waited / 1000).toFixed(1) + 's），接着打');
  }
}

/* 主循环：不是固定节拍，每次重新掷一个短等待 */
function autoTick() {
  if (!AUTO.on) {
    /* 进关卡、盘面稳住了就自己开打，不用先点按钮（朋友踩过这个坑） */
    if (!AUTO.autoStart || AUTO.paused) return;
    let g0 = null;
    try { g0 = readBoard(); } catch (e) { return; }
    if (!g0 || !g0.ok) return;
    if (autoSig(g0) !== AUTO.lastSig) { AUTO.lastSig = autoSig(g0); AUTO.sigSince = Date.now(); return; }
    if (Date.now() - (AUTO.sigSince || 0) < AUTO.cfg.stableMs) return;
    autoStart('进关自动');
  }
  AUTO.timer = setTimeout(autoTick, (AUTO.pace === 'turbo') ? autoInt(15, 45) : ((AUTO.pace === 'dash') ? autoInt(30, 90) : autoInt(120, 280)));
  if (document.hidden) return;
  /*
   * 验盘链跑着的时候照样读盘、照样把「落稳/扫一眼」的计时往前推，只是不许再出手。
   * 以前这里一上来就 return，验盘那 200–500ms 整段主循环是停的，等它收工再从头
   * 数一遍落稳 + 扫一眼——白捡的延迟，正是「速度还是慢」里可省的一段。
   */
  const verifyBusy = AUTO.busy;

  const now = Date.now();
  if (now < AUTO.restUntil || now < AUTO.waitUntil) return;
  if (AUTO.levelSteps >= AUTO.cfg.maxPerLevel) return;

  if (S.markMode) return;    /* 标记锁定格的时候别抢手 */

  let g = null;
  try { g = readBoard(); } catch (e) { return; }
  if (!g || !g.ok) { autoNoBoard(now, g && g.reason); autoRescue(now, g && g.reason); return; }
  autoBoardBack();

  autoCheckLevel();
  try { autoAdapt(now); } catch (e) { /* 调档失败不影响打 */ }

  /* 达标 / 时间到就把这一关的关账写出来（每关一次） */
  if (AUTO.st && !AUTO.st.done) {
    const lvNow = AUTO.lv;
    if (lvNow.target !== null) {
      let sc2 = null;
      try { sc2 = autoScore(); } catch (e) { sc2 = null; }
      if (sc2 !== null && sc2 >= lvNow.target) autoReport('达标');
    }
    const rem2 = autoRemain(now);
    if (rem2 !== null && rem2 <= 0.5) autoReport('时间到');
  }

  /* 等盘面稳定：连续 stableMs 没变化才动手，别在动画里点 */
  if (autoSig(g) !== AUTO.lastSig) {
    AUTO.lastSig = autoSig(g);
    AUTO.sigSince = now;
    if (!AUTO.unsettledSince) AUTO.unsettledSince = now;
    return;
  }
  if (now - AUTO.sigSince < AUTO.cfg.stableMs) {
    if (!AUTO.unsettledSince) AUTO.unsettledSince = now;
    /* 图案一直变却稳不住：要么真在消，要么识别把格子读花了。记一行，别让人以为"失灵" */
    if (now - AUTO.sigSince > 1500 && !AUTO.stallNoted) {
      AUTO.stallNoted = true;
      autoLog('盘面 1.5 秒还没落稳，先等它安静（识别可能把这盘读花了）', true);
    }
    return;
  }
  AUTO.stallNoted = false;
  if (AUTO.unsettledSince) {
    const waited = now - AUTO.unsettledSince;
    if (AUTO.st) {
      AUTO.st.waitSum += waited;
      if (waited > AUTO.st.waitMax) AUTO.st.waitMax = waited;
    }
    AUTO.unsettledSince = 0;
  }

  /* 落稳之后再看一眼盘面：真人也得扫一下才知道该点哪，这一眼 120–700ms */
  if (!AUTO.scannedSig || AUTO.scannedSig !== autoSig(g)) {
    AUTO.scannedSig = autoSig(g);
    AUTO.waitUntil = now + autoHuman(AUTO.cfg.scanMin || 180, AUTO.cfg.scanMax || 520);
    return;
  }

  /* 同一块盘只算一次：盘面没变就复用上次的候选，别每 200ms 重算 */
  if (!S.lastMoves || !S.lastMoves.length || AUTO.movesSig !== autoSig(g)) {
    const c0 = Date.now();
    try { compute(g); } catch (e) { return; }
    if (AUTO.st) { AUTO.st.compute += Date.now() - c0; AUTO.st.computeN++; }
    AUTO.movesSig = autoSig(g);
  }
  const mv = autoPick(S.lastMoves, autoSig(g));
  if (!mv) {
    if (AUTO.pickDead) {
      /* 手都点空过：别硬点同一处（真机上一秒点了四次同一格，绿框一直卡着） */
      if (AUTO.st) AUTO.st.pickDead++;
      if (!AUTO.deadNoted) {
        AUTO.deadNoted = true;
        autoLog('这块盘的手都点空过，等它变一下再打（不硬点同一处）', true);
      }
      /* 精算只留 5 手，锁定块一压全是不合法的对，光躲躲不掉：放宽候选池重新算一遍 */
      if (!S.wideTop) {
        S.wideTop = 12;
        AUTO.movesSig = '';
        autoLog('现有的手都点空过，放宽候选范围重新算一遍', true);
      }
      AUTO.waitUntil = now + autoInt(700, 1200);
    }
    return;
  }
  AUTO.deadN = 0;
  AUTO.deadNoted = false;
  if (S.wideTop) S.wideTop = 0;   /* 挑到能打的手了，候选池回常规大小，省算力 */
  /* 上一手还没验完：这一轮只做读盘与计时（上面的落稳/扫一眼已经推进），出手等它收工 */
  if (verifyBusy) return;

  /* 偶尔犹豫一拍：像人在盘面上多看一眼 */
  if (Math.random() < AUTO.cfg.hesitateP) {
    AUTO.waitUntil = now + autoRnd(500, 1400);
    return;
  }

  if (autoPlayMove(g, mv)) {
    /* 下一步的等待：正常间隔，偶尔来一次长停 */
    if (AUTO.sinceRest >= AUTO.restEvery) {
      AUTO.sinceRest = 0;
      AUTO.restEvery = autoInt(AUTO.cfg.restEveryMin, AUTO.cfg.restEveryMax);
      AUTO.restUntil = now + autoRnd(AUTO.cfg.restMin, AUTO.cfg.restMax);
    }
    /* 下一手：拟人分布，多落在低段，偶尔拖长尾 */
    AUTO.waitUntil = now + autoHuman(AUTO.cfg.gapMin, AUTO.cfg.gapMax);
  }
}

/*
 * 一关一行关账：目标/来源、得分、用时、首手延迟、出手与空点、档位切换、
 * 落稳等待、建模耗时、实测速率 vs 需要速率、引擎有无。
 * 目的只有一个：用户贴这一行，就能看出这一关卡在哪。
 */
function autoReport(why) {
  const st = AUTO.st;
  if (!st || st.done) return;
  st.done = true;
  const lv = AUTO.lv;
  const now = Date.now();
  const sc = autoScore();
  const used = st.startAt ? (now - st.startAt) / 1000 : null;
  const remain = autoRemain(now);
  const need = autoNeed(now);
  const parts = [];
  parts.push('第 ' + (lv.no === null ? '?' : lv.no) + ' 关');
  if (lv.target !== null) parts.push('目标 ' + lv.target + (lv.limit !== null ? ' / ' + lv.limit + 's' : ''));
  if (sc !== null) {
    parts.push('得分 ' + sc + (lv.target === null ? '' : (sc >= lv.target
      ? '（达标 +' + Math.round(sc - lv.target) + '）'
      : '（还差 ' + Math.round(lv.target - sc) + '）')));
  }
  if (used !== null) parts.push('已打 ' + used.toFixed(1) + 's');
  if (remain !== null) parts.push('剩 ' + remain.toFixed(1) + 's');
  parts.push('首手 ' + (st.first ? ((st.first - st.startAt) / 1000).toFixed(1) : '?') + 's');
  parts.push('出手 ' + st.moves + ' 手' + (st.noop ? '（空点 ' + st.noop + '）' : ''));
  if (st.moves && st.noop) parts.push('空点率 ' + Math.round(st.noop / st.moves * 100) + '%');
  if (st.touchWin) parts.push('触摸救 ' + st.touchWin + ' 手');
  if (st.hitBad) parts.push('落点挡 ' + st.hitBad);
  if (st.readFail) parts.push('读盘失败 ' + st.readFail);
  if (st.pickDead) parts.push('无手可打 ' + st.pickDead + ' 次');
  const blind = (AUTO.blindSum || 0) - (AUTO.lvBaseBlind || 0);
  if (blind >= 1200) parts.push('读不到盘 ' + (blind / 1000).toFixed(1) + 's/最长 ' + ((AUTO.blindMax || 0) / 1000).toFixed(1) + 's');
  const rescued = (AUTO.rescueSum || 0) - (AUTO.lvBaseRescue || 0);
  if (rescued) parts.push('挡屏自救 ' + rescued + ' 次');
  if (st.reactN) {
    parts.push('反应 平均' + Math.round(st.reactSum / st.reactN) + 'ms/最长 ' + st.reactMax + 'ms');
  }
  if (st.moves && used) parts.push('平均每手 ' + (used / st.moves).toFixed(2) + 's');
  if (AUTO.rate) parts.push('实测 ' + Math.round(AUTO.rate) + ' 分/秒');
  if (need !== null) parts.push('需要 ' + Math.round(need) + ' 分/秒');
  parts.push('档 ' + AUTO.paceLabel() + (st.paceN ? '（切 ' + st.paceN + ' 次）' : ''));
  parts.push('落稳等 ' + (st.waitSum / 1000).toFixed(1) + 's/最长 ' + (st.waitMax / 1000).toFixed(1) + 's');
  if (st.computeN) parts.push('建模 ' + st.computeN + ' 次共 ' + st.compute + 'ms');
  parts.push('源 ' + (lv.src || '?'));
  parts.push('引擎 ' + (autoEngine() ? '有' : '无'));
  if (lv.remainBad) parts.push('倒计时判假');
  autoLog('［关账·' + why + '］' + parts.join(' · '), true);
}

/*
 * 自动挡：用户不选节奏，脚本自己看"还差多少分/秒"调快慢。
 * 需要速率 = (目标分 - 当前分) / 剩余秒数，留 10% 余量后查能力表选档；
 * 领先太多就降档装人（一直满速点更像机器），落后才提档。
 */
function autoEngine() {
  try {
    if (typeof STATE_ENGINE === 'object' && STATE_ENGINE) return STATE_ENGINE.raw || STATE_ENGINE;
  } catch (e) { /* 忽略 */ }
  return null;
}

/* 游戏自己的真实得分（引擎报的） */
function autoScore() {
  const en = autoEngine();
  if (en && isFinite(en.score)) return Number(en.score);
  try {
    if (typeof STATE_ENGINE === 'object' && STATE_ENGINE && isFinite(STATE_ENGINE.score)) return Number(STATE_ENGINE.score);
  } catch (e) { /* 忽略 */ }
  return null;
}

/* 每秒得分：引擎分差 / 时间差；分数回落（换关）即重置基线 */
function autoRate(now) {
  const sc = autoScore();
  if (sc === null) return null;
  if (AUTO.lvScore === null || sc < AUTO.lvScore) {
    AUTO.lvScore = sc;
    AUTO.lvAt = now;
    return null;
  }
  const dt = (now - AUTO.lvAt) / 1000;
  if (dt < 1.2) return null;
  AUTO.rate = (sc - AUTO.lvScore) / dt;
  return AUTO.rate;
}

/* ---------------- 关卡目标 / 剩余时间：三个数据源 ---------------- */

function autoNum(v) {
  const n = Number(String(v == null ? '' : v).replace(/,/g, ''));
  return isFinite(n) ? n : null;
}

/* 换关：目标、限时、剩余全部作废，等下一轮重新读 */
function autoLevelReset(now) {
  const lv = AUTO.lv;
  lv.no = null;
  lv.target = null;
  lv.limit = null;
  lv.remain = null;
  lv.remainAt = 0;
  lv.raw = null;
  lv.rawAt = 0;
  lv.remainBad = false;
  lv.src = '';
  lv.logged = false;
  lv.at = 0;
  /* 已经知道关卡刚开始，就从现在起算剩余 */
  lv.startAt = now || Date.now();
  AUTO.adaptAt = 0;      // 立刻重新判档，别等 2.5 秒
  AUTO.lvScore = null;   // 速率基线跟着分数回落重起
  AUTO.unsettledSince = 0;
  AUTO.avoid = null;
  AUTO.badStarts = {};
  AUTO.badSig = '';
  AUTO.hitChecked = false;
  AUTO.readFailNoted = false;
  AUTO.deselNoted = false;
  AUTO.deadNoted = false;
  AUTO.deadN = 0;
  AUTO.noBoardSince = 0;
  AUTO.noBoardAt = 0;
  AUTO.noBoardNotes = 0;
  AUTO.rescueN = 0;
  AUTO.rescueAt = 0;
  AUTO.rescueHit = false;
  AUTO.scanTries = 0;
  AUTO.lvBaseBlind = AUTO.blindSum || 0;
  AUTO.lvBaseRescue = AUTO.rescueSum || 0;
  AUTO.lastTapEl = null;
  AUTO.lastTapP = null;
  AUTO.st = {
    moves: 0, first: 0, noop: 0, paceN: 0, compute: 0, computeN: 0,
    waitSum: 0, waitMax: 0, startAt: lv.startAt, done: false,
    touchWin: 0, hitBad: 0, readFail: 0, reactSum: 0, reactN: 0, reactMax: 0, pickDead: 0
  };
}

/*
 * 源一：engine.cfg 里找目标分/限时/关卡号。
 * 键名不认识就跳过——cfg 的真实结构还没见过，拿日志 dump 再补。
 */
function autoCfgScan(cfg) {
  const out = { target: null, limit: null, no: null };
  const TARGET_KEY = /^(target|targetScore|goal|goalScore|scoreTarget|needScore|quota|scoreToWin)$/i;
  const LIMIT_KEY = /^(seconds?|secs?|time|timeLimit|limitSec|limitSeconds|duration|durationSec|timeSec|totalTime)$/i;
  const NO_KEY = /^(room|level|stage|lv)$/i;
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 3) return;
    let keys = [];
    try { keys = Object.keys(o); } catch (e) { return; }
    for (const k of keys) {
      let v = null;
      try { v = o[k]; } catch (e) { continue; }
      if (v && typeof v === 'object') { walk(v, depth + 1); continue; }
      const n = autoNum(v);
      if (n === null) continue;
      if (out.target === null && TARGET_KEY.test(k) && n >= 100) out.target = n;
      else if (out.limit === null && LIMIT_KEY.test(k) && n > 5 && n <= 600) out.limit = n;
      else if (out.no === null && NO_KEY.test(k) && n >= 1 && n <= 12) out.no = n;
    }
  };
  walk(cfg, 0);
  return out;
}

/*
 * 源二：界面文字。手机上最稳的是「目标 0 / 4,490」和倒计时那个数字。
 * 只看短叶子节点，抓不到就返回空，不瞎猜。
 */
function autoHudScan() {
  const out = { target: null, remain: null, no: null, raw: [] };
  let nodes = [];
  try { nodes = document.querySelectorAll('div,span,b,strong,em,time,p,label,i'); } catch (e) { return out; }
  const seen = {};
  for (let i = 0; i < nodes.length && out.raw.length < 12; i++) {
    const el = nodes[i];
    if (el.children && el.children.length > 2) continue;
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 40) continue;
    const cls = el.className ? String(el.className) : '';
    const label = t + ' ' + cls;
    let hit = null;

    /* 目标分：优先「a / b」这种进度条式写法（b 是目标），其次「目标 4,490」 */
    if (out.target === null && /目标|goal|target|score/i.test(label)) {
      const pair = t.match(/([\d,]{1,9})\s*\/\s*([\d,]{3,9})/);
      if (pair) {
        const b = autoNum(pair[2]);
        if (b !== null && b >= 100) { out.target = b; hit = '目标 ' + b; }
      } else if (/目标|goal/i.test(t)) {
        const one = t.match(/([\d,]{3,9})/);
        if (one) {
          const b = autoNum(one[1]);
          if (b !== null && b >= 100) { out.target = b; hit = '目标 ' + b; }
        }
      }
    }

    /* 倒计时：带单位最稳；不带单位时要求文本或 class 像计时器 */
    if (out.remain === null && !/目标|goal|target/i.test(t)) {
      let sec = null;
      const unit = t.match(/([\d]+(?:\.\d+)?)\s*(?:秒|s|sec)/i);
      if (unit) sec = Number(unit[1]);
      else if (/time|timer|clock|count|remain|倒计时|countdown|剩余/i.test(label)) {
        const bare = t.match(/([\d]+(?:\.\d+)?)/);
        if (bare) sec = Number(bare[1]);
      }
      if (sec !== null && isFinite(sec) && sec >= 0 && sec <= 600) {
        out.remain = Math.round(sec * 10) / 10;
        hit = '倒计时 ' + out.remain;
      }
    }

    /* 关卡号：房间 1/6、第 3 关、level 4 */
    if (out.no === null) {
      const m = t.match(/房间\s*(\d{1,2})\s*\/\s*\d{1,2}/) ||
                t.match(/第\s*(\d{1,2})\s*关/) ||
                t.match(/(?:level|room|stage)\s*(\d{1,2})/i);
      if (m) {
        const n = autoNum(m[1]);
        if (n !== null && n >= 1 && n <= 12) { out.no = n; hit = '房间 ' + n; }
      }
    }

    if (hit && !seen[hit]) { seen[hit] = 1; out.raw.push(hit); }
  }
  return out;
}

/* 剩余秒数：界面读到的优先（它自带真实节奏），否则用限时回推 */
function autoRemain(now, ignoreHud) {
  const lv = AUTO.lv;
  if (!ignoreHud && !lv.remainBad && lv.remain !== null && lv.remainAt && (now - lv.remainAt) < 3000) {
    let v = lv.remain - (now - lv.remainAt) / 1000;
    if (lv.limit !== null) v = Math.min(v, lv.limit);
    return Math.max(0, v);
  }
  if (lv.limit !== null && lv.startAt) {
    return Math.max(0, lv.limit - (now - lv.startAt) / 1000);
  }
  return null;
}

/* 三个源依次补，缺哪个补哪个；补齐了就在日志里写一行（每关一次） */
function autoLevelRefresh(now) {
  const lv = AUTO.lv;
  if (now - (lv.at || 0) < 600) return;
  lv.at = now;

  let cfg = null;
  try {
    const en = autoEngine();
    cfg = en && (en.cfg || en.config) ? (en.cfg || en.config) : null;
  } catch (e) { cfg = null; }
  const c = cfg ? autoCfgScan(cfg) : { target: null, limit: null, no: null };
  if (c.target !== null && lv.target === null) { lv.target = c.target; lv.src = lv.src || 'cfg'; }
  if (c.limit !== null && lv.limit === null) { lv.limit = c.limit; lv.src = lv.src || 'cfg'; }
  if (c.no !== null && lv.no === null) lv.no = c.no;

  const h = autoHudScan();
  if (h.target !== null && lv.target === null) { lv.target = h.target; lv.src = '界面'; }
  if (h.no !== null && lv.no === null) lv.no = h.no;

  /* 先把关卡表补齐再判倒计时：第一次读到界面数字时往往只有关卡号，
     限时还是 null，没有基准就没法判断这个数字到底像不像倒计时 */
  if (lv.no !== null && (lv.target === null || lv.limit === null)) {
    for (let i = 0; i < LEVEL_TABLE.length; i++) {
      if (LEVEL_TABLE[i].no === lv.no) {
        if (lv.target === null) lv.target = LEVEL_TABLE[i].target;
        if (lv.limit === null) lv.limit = LEVEL_TABLE[i].sec;
        lv.src = lv.src || '关卡表';
        break;
      }
    }
  }

  /* 认到目标或限时就算这关开始：手机上没有引擎分，autoCheckLevel 不会触发，
     lv.startAt 一直是 0，关账会算出 1796451816.2s 这种天文数字 */
  if (!lv.startAt) {
    lv.startAt = now;
    if (AUTO.st) AUTO.st.startAt = now;
  }

  if (h.remain !== null) {
    /*
     * 倒计时只会一秒一秒往下掉。真机日志里三次出现过「剩 1.2s」——从进关那一刻就是这个值，
     * 一直不变，把需要速率算成上千分/秒、自动挡直接顶到极速，还会误判"时间到"提前关账。
     * 三条判据：
     *   ① 绝对判据：本关第一次读到倒计时就该接近限时，差 40% 以上说明抓错了数字，立刻不认；
     *   ② 静止判据：同一个值连续 2.5 秒没动，那它是界面里的静态数字，不是倒计时；
     *   ③ 跳变判据：比上一帧推算多出 3 秒以上，或倒退 2 秒以上，不认。
     */
    const firstRead = (lv.remain === null);
    const absBad = firstRead && lv.limit !== null && lv.limit >= 8 &&
      Math.abs(h.remain - lv.limit) > lv.limit * 0.4;
    const changed = lv.raw === null || Math.abs(h.remain - lv.raw) >= 0.2;
    /* rawAt 只在读数真的变了时更新 —— 每拍都更新会让"一直不动"永远判不出来 */
    const still = !changed && (now - (lv.rawAt || 0)) >= 2500;
    const rawWas = lv.raw;
    if (changed) {
      lv.raw = h.remain;
      lv.rawAt = now;
    }
    const prev = (lv.remain !== null && lv.remainAt)
      ? Math.max(0, lv.remain - (now - lv.remainAt) / 1000)
      : null;
    const drop = prev === null ? 0 : prev - h.remain;
    const okJump = prev === null || (drop >= -2 && drop <= 3);
    if (absBad) {
      lv.raw = h.remain;
      lv.rawAt = now;
      if (!lv.remainBad) {
        lv.remainBad = true;
        autoLog('界面读到的「' + h.remain + ' 秒」跟限时 ' + lv.limit +
          ' 秒差太多，像是别的数字，不认——按限时推算', true);
      }
    } else if (still && !lv.remainBad) {
      lv.remainBad = true;
      autoLog('界面倒计时一直停在 ' + (rawWas === null ? '?' : rawWas) +
        ' 秒不动，像是静态数字，这次不认——按限时推算', true);
    } else if (!still && okJump) {
      lv.remain = h.remain;
      lv.remainAt = now;
      lv.remainBad = false;
      if (lv.target === null || lv.limit === null) lv.src = lv.src || '界面';
    } else if (!still && !okJump && !lv.remainBad) {
      lv.remainBad = true;
      autoLog('界面倒计时读数跳变（' + prev.toFixed(1) + ' → ' + h.remain + ' 秒），这次不认，先按上一帧推算', true);
    }
  }

  if (!lv.logged && lv.target !== null && (lv.limit !== null || lv.remain !== null)) {
    lv.logged = true;
    const lim = lv.limit !== null ? (lv.limit + ' 秒') : (lv.remain !== null ? ('剩 ' + lv.remain + ' 秒') : '限时未知');
    const per = lv.limit !== null
      ? ((lv.target / lv.limit).toFixed(1) + ' 分/秒')
      : (lv.remain ? (((lv.target) / lv.remain).toFixed(1) + ' 分/秒') : '');
    autoLog('关卡目标：' + lv.target + ' 分 / ' + lim + '（' + per + (lv.no !== null ? ' · 第 ' + lv.no + ' 关' : '') +
      ' · 来源 ' + (lv.src || '未知') + '）');
  }
}

/* 需要速率：还差多少分 / 还剩多少秒 */
function autoNeed(now) {
  const lv = AUTO.lv;
  const sc = autoScore();
  const remain = autoRemain(now || Date.now());
  if (lv.target === null || sc === null || remain === null || remain <= 0) return null;
  return (lv.target - sc) / remain;
}

/* 需要速率 → 该在哪一档（第一个吃得下的档） */
function autoTierFor(aim) {
  for (let i = 0; i < PACE_ORDER.length; i++) {
    if (PACE_CAP[PACE_ORDER[i]] >= aim) return i;
  }
  return PACE_ORDER.length - 1;
}

/*
 * 纯判断：从当前档推下一档，不碰 DOM、不碰状态，便于单测。
 *   o = { tier, rate, score, target, remain }
 * rate/会自动为 null（还没测到速率）。
 * 规则：需要速率留 10% 余量 → 落后(0.9 倍以下)提一档 / 领先(1.4 倍且还有 35% 富余)降一档装人
 *       / 剩 12 秒还差一截就直接顶极速 / 已过目标分就慢慢打。
 */
function autoNextTier(o) {
  const max = PACE_ORDER.length - 1;
  const cur = Math.min(Math.max(Number(o.tier) | 0, 0), max);

  /* 没目标数据：退回老口径（固定 115 分/秒），保证不比以前差 */
  if (o.target === null || o.remain === null || !(o.remain > 0)) {
    if (o.rate === null) return { tier: cur, why: 'no-data', aim: null };
    if (o.rate < 115 * 0.85) return { tier: Math.min(cur + 1, max), why: 'behind-115', aim: 115 };
    if (o.rate > 115 * 1.45) return { tier: Math.max(cur - 1, 0), why: 'ahead-115', aim: 115 };
    return { tier: cur, why: 'ok-115', aim: 115 };
  }

  const need = Math.max(0, (o.target - o.score) / o.remain);
  /*
   * 剩余时间读错时 need 会爆表：真机日志里出现过「需要 1500 分/秒」（那一关平均只要 30），
   * 于是自动挡被顶到「极速」狂点，反而不出手。按关均速率的 2.5 倍封顶。
   */
  const avg = (o.limit && o.limit > 0) ? o.target / o.limit : null;
  const needCap = avg ? avg * 2.5 : null;
  const need2 = (needCap !== null && need > needCap) ? needCap : need;
  const aim = need2 * 1.10;                // 目标速率留 10% 余量
  const want = autoTierFor(aim);
  if (o.score >= o.target) return { tier: Math.max(cur - 1, 0), why: 'done', aim: aim, need: need2 };
  if (o.rate === null) return { tier: want, why: 'aim', aim: aim, need: need2 };

  const projected = o.score + o.rate * o.remain;
  if (o.remain < 12 && projected < o.target * 1.05 && cur < max) {
    return { tier: max, why: 'clutch', aim: aim, need: need2 };
  }
  if (o.rate < aim * 0.9) return { tier: Math.min(cur + 1, max), why: 'behind', aim: aim, need: need2 };
  if (o.rate > aim * 1.4 && projected > o.target * 1.35) {
    return { tier: Math.max(cur - 1, 0), why: 'ahead', aim: aim, need: need2 };
  }
  /* 没有明显落后/富余，但能力表说该在别的档：一次挪一档，别跳 */
  if (Math.abs(want - cur) > 1) {
    return { tier: cur + (want > cur ? 1 : -1), why: 'drift', aim: aim, need: need2 };
  }
  return { tier: cur, why: 'hold', aim: aim, need: need2 };
}

/* 日志里那句话：为什么这么调，带上数字，便于拿真机日志校准 */
function autoWhyText(next, rate, remain) {
  const parts = [];
  if (next.aim === null) {
    parts.push('没有关卡目标，按 115 分/秒比');
  } else {
    parts.push('还差 ' + Math.round(next.need) + ' 分/秒，按 ' + Math.round(next.aim) + ' 分/秒拉');
  }
  if (rate !== null && isFinite(rate)) parts.push('实际 ' + Math.round(rate));
  if (remain !== null && isFinite(remain)) parts.push('剩 ' + (remain >= 10 ? Math.round(remain) : (Math.round(remain * 10) / 10)) + 's');
  return parts.join(' · ');
}

function autoAdapt(now) {
  /*
   * 手动选档（下拉/接口 pace(name)）时 autoPace=false，原来这一支直接 return，
   * 连带 autoLevelRefresh 也不跑：lv.startAt 一直是 0，关账的「首手」就成了 1796516646.1s
   * 这种天文数字（探针在手动钉稳档时复现）。这里先把关卡读数刷新与调档分开：
   * 读目标/限时/倒计时与起算时刻跟档位无关，永远要做。
   */
  if (now - AUTO.adaptAt < 2000) return;
  AUTO.adaptAt = now;
  autoLevelRefresh(now);
  if (!AUTO.autoPace) { autoRender(); return; }

  const r = autoRate(now);
  const sc = autoScore();
  const remain = autoRemain(now);
  const lv = AUTO.lv;
  const next = autoNextTier({
    tier: AUTO.autoTier,
    rate: r,
    score: sc === null ? 0 : sc,
    target: lv.target,
    limit: lv.limit,
    remain: remain
  });
  /*
   * 手机上量不到真实速率（没有引擎分，autoRate 永远 null），"领先就降档装人"就
   * 没有依据：第一关只要 30 分/秒，aim=33 → 直接掉到稳档（间隔 0.9–2s + 每手验盘），
   * 用户感受到的就是「开了半天才动两手」。量不到速率时把档位下限给正常。
   * 真机日志 08:11:11 → 08:11:34 的慢就是这一段（稳档起步，只能等剩余时间变少才往上爬）。
   */
  if (r === null && next.tier === 0) {
    next.tier = 1;
    next.why = 'no-rate-floor';
  }

  if (next.tier !== AUTO.autoTier) {
    AUTO.autoTier = next.tier;
    autoSetPace(PACE_ORDER[next.tier]);
    autoLog('自动挡→' + AUTO.paceLabel() + '（' + autoWhyText(next, r, remain) +
      (next.why === 'no-rate-floor' ? ' · 量不到实测速率，最低给正常' : '') + '）');
  }
  autoRender();
}

function autoStart() {
  if (AUTO.on) return;
  AUTO.paused = false;
  autoSetPace(AUTO.autoPace ? (PACE_ORDER[AUTO.autoTier] || 'dash') : (AUTO.pace || 'dash'));
  AUTO.on = true;
  AUTO.fails = 0;
  AUTO.failStreak = 0;
  AUTO.levelSteps = 0;
  AUTO.lastSig = '';
  AUTO.sigSince = 0;
  AUTO.restEvery = autoInt(AUTO.cfg.restEveryMin, AUTO.cfg.restEveryMax);
  AUTO.waitUntil = Date.now() + autoRnd(AUTO.cfg.thinkMin, AUTO.cfg.thinkMax);
  AUTO.restUntil = 0;
  /* 手动开的时候可能已经在关里：本关何时开始不知道，让下一轮先读界面倒计时 */
  if (!AUTO.lv.startAt) AUTO.lv.at = 0;
  autoLog('自动打：开（节奏 ' + AUTO.paceLabel() + '，间隔 ' + AUTO.cfg.gapMin + '–' + AUTO.cfg.gapMax + 'ms，选点带随机）');
  autoRender();
  autoTick();
}

function autoStop(reason) {
  if (!AUTO.on) return;
  AUTO.on = false;
  AUTO.paused = true;       // 手动停过就别自动又开
  if (AUTO.timer) { clearTimeout(AUTO.timer); AUTO.timer = null; }
  try { autoReport('手动停'); } catch (e) { /* 关账失败不影响停 */ }
  autoLog('自动打：关' + (reason ? '（' + reason + '）' : ''));
  autoRender();
}

/* ---------------- 面板 ---------------- */

const autoEls = {};

function autoRender() {
  if (!autoEls.btn) return;
  autoEls.btn.textContent = AUTO.on ? '停自动（Alt+Shift+A）' : '开自动（Alt+Shift+A）';
  autoEls.btn.classList.toggle('primary', !AUTO.on);
  autoEls.btn.classList.toggle('danger', AUTO.on);
  const paceEl = shadow.getElementById('autoPaceLine');
  if (paceEl) {
    const lv = AUTO.lv;
    const remain = autoRemain(Date.now());
    let line = '自动挡：' + AUTO.paceLabel();
    const bits = [];
    if (AUTO.rate) bits.push('实际 ' + Math.round(AUTO.rate) + ' 分/秒');
    if (lv.target !== null) bits.push('目标 ' + lv.target);
    if (remain !== null) bits.push('剩 ' + (remain >= 10 ? Math.round(remain) : (Math.round(remain * 10) / 10)) + 's');
    if (bits.length) line += '（' + bits.join(' · ') + '）';
    paceEl.textContent = line + ' · 自己按需要速率调，不用选';
  }

  if (autoEls.line) {
    autoEls.line.textContent = AUTO.on
      ? '自动运行中 · 已打 ' + AUTO.played + ' 手 · 没反应 ' + AUTO.fails + ' · 本关 ' + AUTO.levelSteps + '/' + AUTO.cfg.maxPerLevel
      : '已停 · 共打过 ' + AUTO.played + ' 手';
  }
}

function autoBuildPanel() {
  const host = shadow.getElementById('viewVault');
  if (!host || host.querySelector('#autoBox')) return;

  const box = document.createElement('div');
  box.id = 'autoBox';
  box.className = 'auto-sec';
  box.style.marginTop = '10px';

  const h = document.createElement('div');
  h.className = 'sec-h';
  h.textContent = '自动打（本地版）';
  box.appendChild(h);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'f primary';
  btn.id = 'btnAuto';
  btn.textContent = '开自动（Alt+Shift+A）';
  box.appendChild(btn);

  const line = document.createElement('div');
  line.className = 'hint';
  line.id = 'autoLine';
  line.textContent = '默认关。开着的时候脚本会按提示自己点，间隔和落点都带随机。';
  box.appendChild(line);

  /* 只有一档：自动挡。用户不用选，脚本自己按每秒得分调快慢 */
  const paceLine = document.createElement('div');
  paceLine.className = 'hint';
  paceLine.id = 'autoPaceLine';
  paceLine.textContent = '自动挡：' + AUTO.paceLabel() + '（自己按得分速率调，不用选）';
  box.appendChild(paceLine);

  const autoRow = document.createElement('label');
  autoRow.className = 'row';
  autoRow.innerHTML = '<input type="checkbox" id="autoGo"' + (AUTO.autoStart ? ' checked' : '') + '> 进关卡自动开打';
  box.appendChild(autoRow);
  const autoCb = autoRow.querySelector('#autoGo');
  if (autoCb) {
    autoCb.addEventListener('change', () => {
      AUTO.autoStart = !!autoCb.checked;
      if (AUTO.autoStart) AUTO.paused = false;
      autoLog(AUTO.autoStart ? '进关卡自动开打：开' : '进关卡自动开打：关');
    });
  }

  host.appendChild(box);

  autoEls.btn = btn;
  autoEls.line = line;

  btn.addEventListener('click', () => { if (AUTO.on) autoStop('手动关'); else autoStart(); });

  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && (e.key === 'A' || e.key === 'a' || e.code === 'KeyA')) {
      e.preventDefault();
      if (AUTO.on) autoStop('热键'); else autoStart();
    }
  }, true);

  autoRender();
}

try { autoBuildPanel(); } catch (e) { /* 面板还没起来就算了 */ }

/* 对外接口：测试和手动排查用 */
window.__vaultAuto = {
  start: autoStart,
  stop: autoStop,
  report: autoReport,
  /* 测试钩子：手工指定"上一手点空了"，用来验下一挑会不会躲开它 */
  avoid: (v) => {
    AUTO.avoid = (v && v.length === 2) ? [v[0], v[1]] : null;
    if (AUTO.avoid) {
      AUTO.badSig = '';
      AUTO.badStarts[autoBadKey(AUTO.avoid)] = 1;
    } else {
      AUTO.badStarts = {};
      AUTO.badSig = '';
    }
  },
  state: () => ({
    on: AUTO.on,
    played: AUTO.played,
    fails: AUTO.fails,
    levelSteps: AUTO.levelSteps,
    pace: AUTO.pace,
    autoPace: AUTO.autoPace,
    autoTier: AUTO.autoTier,
    /* 读不到盘的累计与挡屏自救次数：探针要靠它证明这一关确实被挡住了、也确实点了 */
    blindSum: AUTO.blindSum,
    blindMax: AUTO.blindMax,
    rescueSum: AUTO.rescueSum,
    cfg: Object.assign({}, AUTO.cfg)
  }),
  pace: (name) => { AUTO.autoPace = false; autoSetPace(name); },
  autoPace: (on) => { AUTO.autoPace = on !== false; },
  rate: () => AUTO.rate,
  human: (a, b) => autoHuman(a, b),
  cfg: (patch) => Object.assign(AUTO.cfg, patch || {}),
  pick: (moves) => autoPick(moves),
  /* 挑手后是否「整盘都点空过」：真机上一秒点四次同一处就是这里没拦住 */
  pickDead: () => !!AUTO.pickDead,
  badCells: () => Object.keys(AUTO.badStarts || {}),
  badPairs: () => Object.keys(AUTO.badPairs || {}).length,
  tap: (el) => autoTap(el),
  maxPerLevel: (n) => { AUTO.cfg.maxPerLevel = n; },
  /* 精确调速：纯函数与数据源都放出来，便于单测和现场排查 */
  nextTier: (o) => autoNextTier(o || {}),
  tierFor: (aim) => autoTierFor(aim),
  level: () => Object.assign({}, AUTO.lv),
  levelReset: (now) => autoLevelReset(now || Date.now()),
  levelRefresh: (now) => autoLevelRefresh(now || Date.now()),
  need: (now) => autoNeed(now || Date.now()),
  remain: (now) => autoRemain(now || Date.now()),
  hudScan: () => autoHudScan(),
  cfgScan: (cfg) => autoCfgScan(cfg),
  tierTable: () => ({ order: PACE_ORDER.slice(), cap: Object.assign({}, PACE_CAP), levels: LEVEL_TABLE.slice() })
};

})();
