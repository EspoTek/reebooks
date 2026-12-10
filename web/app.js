/* reebooks: the Ink interface (ported from reemail), for bookkeeping.
 *
 * One task per screen. The screens are a stack (V.stack): the top one is on show, esc goes back one. Each screen is a
 * plain object { name, ... } drawn by views[name] and given its keys by keys[name]. What a screen shows from the server
 * comes through want(key, path): nothing is drawn in that spot until the server has answered.
 */
(function () {
  'use strict';

  var esc = BK.esc;
  function $(id) { return document.getElementById(id); }
  var root = document.documentElement;
  var topEl = $('top'), app = $('app'), legend = $('legend'), side = $('side'), layer = $('layer');
  var pickFiles = $('pick-files'), pickOne = $('pick-one');

  var MAC = /Mac|iP(hone|ad|od)/.test(navigator.platform);
  var MOD = MAC ? 'cmd' : 'ctrl';
  var DEL = MAC ? 'del' : 'bksp';
  var NIGHT_KEY = 'reebooks:night';
  var HOLD_MS = 180;          // the colour hold as a transaction is filed
  var REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
  var CLAIM = new URLSearchParams(location.search).get('claim');
  if (CLAIM !== null) history.replaceState(null, '', location.pathname);

  // ───────── night: the owner's own setting ─────────
  var night = (function () {
    var n = BK.store.get(NIGHT_KEY);
    if (n === null) return window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (n !== '1' && n !== '0') throw new Error('reebooks: the saved night setting is "' + n + '", expected 0 or 1');
    return n === '1';
  })();
  function applyNight() { root.dataset.night = night ? '1' : '0'; }
  applyNight();
  function toggleNight() { night = !night; BK.store.set(NIGHT_KEY, night ? '1' : '0'); applyNight(); render(); }
  function rem() { return parseFloat(getComputedStyle(root).fontSize); }
  function rowPx() { return Math.round(rem() * 2.95); }
  function headPx() { return Math.round(rem() * 2.1); }
  root.style.setProperty('--row', rowPx() + 'px');
  root.style.setProperty('--gh', headPx() + 'px');

  // ───────── small helpers ─────────
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
  function low(s) { return String(s).toLowerCase(); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function keyBtn(label, act, arg) {
    return '<button class="key" data-act="' + act + '"' + (arg !== undefined ? ' data-arg="' + esc(arg) + '"' : '') + '>' + esc(label) + '</button>';
  }
  function optHtml(k, act, label, note, o) {
    o = o || {};
    return '<button class="opt' + (o.off ? ' off' : '') + '" data-act="' + act + '"' + (o.arg !== undefined ? ' data-arg="' + esc(o.arg) + '"' : '') +
      (o.off ? ' disabled' : '') + '><b>' + esc(k) + '</b><span>' + esc(label) + '</span><i>' + esc(note) + '</i></button>';
  }
  function btnHtml(act, label, disabled, arg) {
    return '<button class="bt" data-act="' + act + '"' + (arg !== undefined ? ' data-arg="' + esc(arg) + '"' : '') + (disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';
  }
  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
  }

  // ───────── money: integer cents in, text out. Never arithmetic on text, never a float ─────────
  function cents(c) {
    if (typeof c !== 'number' || !Number.isInteger(c)) throw new Error('reebooks: a money amount is not whole cents: ' + c);
    return c;
  }
  /** $1,234.56 for money in, -$48.50 for money out, $0.00 for nothing. */
  function money(c) {
    cents(c);
    var abs = Math.abs(c), dollars = String(Math.trunc(abs / 100)), cc = String(abs % 100);
    if (cc.length < 2) cc = '0' + cc;
    var withCommas = dollars.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (c < 0 ? '-' : '') + '$' + withCommas + '.' + cc;
  }
  function moneyAbs(c) { return money(Math.abs(cents(c))); }
  /** GST of one eleventh, as the server works it out (books/money.ts gstOf): the amount over 11, to the nearest cent. */
  function gstOf(amount) { return Math.round(Math.abs(cents(amount)) / 11); }
  /**
   * Dollars the owner typed, to cents, by its digits: "184.50", "184.5", "184", "1,234.50", an optional leading $. Anything
   * else is null (the caller says what is wanted).
   */
  function parseDollars(text) {
    var m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
    if (!m) return null;
    var whole = m[1].replace(/,/g, '');
    if (whole.length > 11) return null;
    var frac = m[2] === undefined ? '00' : (m[2] + '0').slice(0, 2);
    return parseInt(whole, 10) * 100 + parseInt(frac, 10);
  }

  // ───────── dates: the server's YYYY-MM-DD, never a time zone ─────────
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function ymdParts(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) throw new Error('reebooks: "' + s + '" is not a YYYY-MM-DD date');
    return { y: +m[1], m: +m[2], d: +m[3] };
  }
  function dateOf(s) { var p = ymdParts(s); return new Date(p.y, p.m - 1, p.d); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymd(new Date()); }
  /** Thu 10 Dec, with the year when it is not this year. */
  function dShort(s) {
    var d = dateOf(s);
    return WD[d.getDay()] + ' ' + d.getDate() + ' ' + MO[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '');
  }
  function dLong(s) { var d = dateOf(s); return WD[d.getDay()] + ' ' + d.getDate() + ' ' + MO[d.getMonth()] + ' ' + d.getFullYear(); }
  function dPlain(s) { var d = dateOf(s); return d.getDate() + ' ' + MO[d.getMonth()] + ' ' + d.getFullYear(); }
  function dRange(from, to) { return dPlain(from) + ' to ' + dPlain(to); }
  function monthOf(s) { var p = ymdParts(s); return MONTHS[p.m - 1] + ' ' + p.y; }
  function whenMs(ms) {
    var d = new Date(ms);
    var h = d.getHours(), m = d.getMinutes();
    return dShort(ymd(d)) + ', ' + (h % 12 || 12) + ':' + pad(m) + (h < 12 ? 'am' : 'pm');
  }

  // ───────── periods: Australian financial years (1 July to 30 June) and their quarters ─────────
  /** The financial year a day is in, by the calendar year it ends in: 2027 is 1 July 2026 to 30 June 2027. */
  function fyOf(s) { var p = ymdParts(s); return p.m >= 7 ? p.y + 1 : p.y; }
  function quarterOf(s) { var p = ymdParts(s); return { y: fyOf(s), q: p.m >= 7 ? (p.m <= 9 ? 1 : 2) : (p.m <= 3 ? 3 : 4) }; }
  function fyLabel(y) { return (y - 1) + '–' + String(y).slice(2); }
  var QMONTHS = { 1: ['07-01', '09-30', 'Jul–Sep'], 2: ['10-01', '12-31', 'Oct–Dec'], 3: ['01-01', '03-31', 'Jan–Mar'], 4: ['04-01', '06-30', 'Apr–Jun'] };
  /** A period: { kind: 'quarter', y, q } | { kind: 'year', y } | { kind: 'all' }. */
  function periodAt(s, kind) {
    if (kind === 'all') return { kind: 'all' };
    var q = quarterOf(s);
    return kind === 'year' ? { kind: 'year', y: q.y } : { kind: 'quarter', y: q.y, q: q.q };
  }
  function periodRange(p) {
    if (p.kind === 'all') return { from: '1900-01-01', to: '2999-12-31' };
    if (p.kind === 'year') return { from: (p.y - 1) + '-07-01', to: p.y + '-06-30' };
    var cy = p.q <= 2 ? p.y - 1 : p.y, qm = QMONTHS[p.q];
    return { from: cy + '-' + qm[0], to: cy + '-' + qm[1] };
  }
  function periodLabel(p) {
    if (p.kind === 'all') return 'All time';
    if (p.kind === 'year') return 'FY ' + fyLabel(p.y);
    var cy = p.q <= 2 ? p.y - 1 : p.y;
    return 'Q' + p.q + ' ' + fyLabel(p.y) + ' · ' + QMONTHS[p.q][2] + ' ' + cy;
  }
  /** The period in a sentence: "Q2 2026–27 (1 Oct 2026 to 31 Dec 2026)". */
  function periodWords(p) {
    if (p.kind === 'all') return 'all time';
    var r = periodRange(p);
    return (p.kind === 'year' ? 'FY ' + fyLabel(p.y) : 'Q' + p.q + ' ' + fyLabel(p.y)) + ' (' + dRange(r.from, r.to) + ')';
  }
  function periodStep(p, d) {
    if (p.kind === 'all') return p;
    if (p.kind === 'year') return { kind: 'year', y: p.y + d };
    var q = p.q + d, y = p.y;
    if (q > 4) { q = 1; y++; }
    if (q < 1) { q = 4; y--; }
    return { kind: 'quarter', y: y, q: q };
  }
  /** p: quarter, then the year it is in, then all time, then the quarter again. */
  function periodWider(p, home) {
    if (p.kind === 'quarter') return { kind: 'year', y: p.y };
    if (p.kind === 'year') return { kind: 'all' };
    return periodAt(home, 'quarter');
  }

  // ───────── a transaction in a few words ─────────
  /** For an undo label: the amount and the start of the bank's text, at most 36 characters. */
  function tagOf(t) {
    var s = money(t.amount) + ' ' + t.description;
    return s.length > 36 ? s.slice(0, 35) + '…' : s;
  }
  function stampHtml(amount) {
    return amount >= 0 ? '<span class="stamp in">MONEY IN</span>' : '<span class="stamp">MONEY OUT</span>';
  }
  function gstCell(t) {
    if (t.gstKind === null) return '';
    if (t.gstKind === 'none') return 'No GST';
    return money(t.gst) + (t.gstKind === 'custom' ? ' custom' : '');
  }
  function gstWords(t) {
    if (t.gstKind === 'gst') return 'GST · ' + money(t.gst) + ' (one eleventh)';
    if (t.gstKind === 'none') return 'No GST · $0.00';
    if (t.gstKind === 'custom') return 'Custom GST · ' + money(t.gst);
    throw new Error('reebooks: line ' + t.id + ' has no GST to describe');
  }
  function amountCell(c) {
    return '<span class="m' + (c > 0 ? ' in' : '') + '"><span>' + esc(money(c)) + '</span></span>';
  }
  function chartName(c) { return (c.code === null ? '—' : c.code) + ' · ' + c.name; }
  function ruleText(r) {
    return 'contains ' + r.terms.map(function (t) { return '"' + t + '"'; }).join(' and ') + ' · ' +
      (r.direction === 'out' ? 'money out' : r.direction === 'in' ? 'money in' : 'money in or out') +
      (r.bankAccountId === null ? '' : ' · ' + accountName(r.bankAccountId));
  }
  function ruleName(r) { return r.terms.join(' + '); }
  function accountName(id) { var a = BK.accountOrNull(id); return a ? a.name : 'a removed bank account'; }
  function defaultGstWord(g) { return g === 'gst' ? 'GST' : 'No GST'; }

  // ───────── chart accounts and their codes ─────────
  /** "230 Sales", or just the name for an account with no code (a bank account). */
  function acctLabel(c) { return c.code === null ? c.name : c.code + ' ' + c.name; }
  /** The same for the top line and the legend, which are lower case: "230 sales". */
  function acctLow(c) { return c.code === null ? low(c.name) : c.code + ' ' + low(c.name); }
  /** What sets the account apart in a quiet grey line: its chart type, or that it is a bank account with no code. */
  function acctKind(c) { return c.code === null ? c.type + ' · no code' : c.type; }
  /** A code as matched: spaces left out and letters in capitals, so "50003 01" is typed 5000301 and "662A" as 662a. */
  function codeKey(s) { return String(s).replace(/\s+/g, '').toUpperCase(); }
  /** The accounts of the chart that have a code, in chart order. */
  function codedAccounts() { return BK.chart().filter(function (c) { return c.code !== null; }); }
  /** The bucket of a chart account, or null when nothing has been filed under it yet. */
  function bucketOfOrNull(accountId) {
    var bs = BK.buckets();
    for (var i = 0; i < bs.length; i++) if (bs[i].chartAccountId === accountId) return bs[i];
    return null;
  }
  /** An account holds lines now: it has a square on home. */
  function inUse(c) { var b = bucketOfOrNull(c.id); return b !== null && b.lines > 0; }
  /** How many "most used" accounts are listed before a code is typed. */
  var MOST_USED = 10;
  /** How many lines are filed under an account: the ones the owner sorted there, and the ledger history coded to it. */
  function usedCount(c) { var b = bucketOfOrNull(c.id); return c.historyLines + (b === null ? 0 : b.lines); }
  /**
   * The accounts with a code that are used most across the books, most used first (the chart's order between equals).
   * The owner asked for this list (2026-12-10). It is the same whatever line is on screen: it is never narrowed,
   * reordered or highlighted for the transaction being sorted, which is what keeps it from being a suggestion.
   */
  function mostUsed() {
    return codedAccounts().filter(function (c) { return usedCount(c) > 0; })
      .sort(function (a, b) { return usedCount(b) - usedCount(a) || a.position - b.position; })
      .slice(0, MOST_USED);
  }
  /**
   * The accounts of list (in its order) whose code starts with what was typed, and the one whose code it is exactly
   * (null when none is). Never ranked: the order is the list's, which is the chart's.
   */
  function codeMatches(list, typed) {
    var k = codeKey(typed), all = [], exact = null;
    list.forEach(function (c) {
      var ck = codeKey(c.code);
      if (ck.indexOf(k) !== 0) return;
      all.push(c);
      if (ck === k) exact = c;
    });
    return { all: all, exact: exact, complete: exact !== null && all.length === 1 };
  }
  /** A code cut where what was typed ends (spaces after it go with it): [typed part, the rest]. */
  function codeSplit(code, typed) {
    var need = codeKey(typed).length, i = 0, seen = 0;
    while (i < code.length && seen < need) { if (!/\s/.test(code[i])) seen++; i++; }
    while (i < code.length && /\s/.test(code[i])) i++;
    return [code.slice(0, i), code.slice(i)];
  }
  /**
   * The chart accounts a search finds, in chart order. A code typed (digits, with spaces or one letter at the end) finds
   * the accounts whose code starts with it. Words find those where every word starts the code or is in the name (any case).
   */
  function searchMatches(q) {
    var whole = codeKey(q), words = low(q).split(/\s+/).filter(Boolean);
    if (!words.length) return BK.chart().slice();
    if (/^\d[\d\s]*[a-z]?$/i.test(q.trim())) return codedAccounts().filter(function (c) { return codeKey(c.code).indexOf(whole) === 0; });
    return BK.chart().filter(function (c) {
      if (c.code !== null && codeKey(c.code).indexOf(whole) === 0) return true;
      var name = low(c.name);
      return words.every(function (w) { return (c.code !== null && codeKey(c.code).indexOf(codeKey(w)) === 0) || name.indexOf(w) !== -1; });
    });
  }

  // ───────── textures ─────────
  // Crisp 1-bit tiles made of whole pixels ([x, y, w, h]), never anti-aliased into grey (reemail's sixteen).
  var TEX = (function () {
    function run(n, fn) { var out = []; for (var i = 0; i < n; i++) out.push(fn(i)); return out; }
    return [
      { w: 12, h: 12, r: run(12, function (i) { return [i, 11 - i, 1, 1]; }) },
      { w: 10, h: 10, r: [[1, 1, 2, 2], [6, 6, 2, 2]] },
      { w: 16, h: 16, r: [[0, 0, 16, 1], [0, 1, 1, 15]] },
      { w: 4, h: 9, r: [[0, 0, 4, 1]] },
      { w: 16, h: 16, r: run(16, function (i) { return [i, i, 1, 1]; }).concat(run(16, function (i) { return [i, 15 - i, 1, 1]; })) },
      { w: 9, h: 4, r: [[0, 0, 1, 4]] },
      { w: 16, h: 10, r: [[0, 1, 8, 1], [8, 6, 8, 1]] },
      { w: 12, h: 12, r: run(12, function (i) { return [i, i, 1, 1]; }) },
      { w: 12, h: 12, r: [[0, 0, 6, 1], [6, 6, 6, 1], [0, 0, 1, 6], [6, 6, 1, 6]] },
      { w: 14, h: 14, r: [[0, 0, 14, 1], [0, 3, 14, 1]] },
      { w: 14, h: 14, r: [[2, 2, 1, 1], [9, 9, 1, 1]] },
      { w: 16, h: 16, r: [[7, 0, 2, 1], [6, 1, 1, 1], [9, 1, 1, 1], [5, 2, 1, 1], [10, 2, 1, 1], [4, 3, 1, 1], [11, 3, 1, 1], [3, 4, 1, 1], [12, 4, 1, 1], [2, 5, 1, 1], [13, 5, 1, 1], [1, 6, 1, 1], [14, 6, 1, 1], [0, 7, 1, 2], [15, 7, 1, 2], [1, 9, 1, 1], [14, 9, 1, 1], [2, 10, 1, 1], [13, 10, 1, 1], [3, 11, 1, 1], [12, 11, 1, 1], [4, 12, 1, 1], [11, 12, 1, 1], [5, 13, 1, 1], [10, 13, 1, 1], [6, 14, 1, 1], [9, 14, 1, 1], [7, 15, 2, 1]] },
      { w: 12, h: 12, r: [[0, 0, 12, 1], [0, 0, 1, 12], [5, 5, 2, 2]] },
      { w: 14, h: 14, r: [[0, 0, 1, 14], [3, 0, 1, 14]] },
      { w: 12, h: 12, r: [[0, 2, 4, 1], [4, 6, 4, 1], [8, 10, 4, 1]] },
      { w: 12, h: 12, r: [[0, 0, 3, 3], [6, 6, 3, 3]] }
    ];
  })();
  (function () {
    var style = document.createElement('style');
    style.textContent = TEX.map(function (t, i) {
      var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + t.w + "' height='" + t.h + "' shape-rendering='crispEdges'>" +
        t.r.map(function (r) { return "<rect x='" + r[0] + "' y='" + r[1] + "' width='" + r[2] + "' height='" + r[3] + "'/>"; }).join('') + '</svg>';
      var url = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")', size = t.w + 'px ' + t.h + 'px';
      return '.x' + i + '{-webkit-mask-image:' + url + ';mask-image:' + url + ';-webkit-mask-size:' + size + ';mask-size:' + size + '}';
    }).join('\n');
    document.head.appendChild(style);
  })();

  // ───────── buckets: hue and texture ─────────
  function hueStyle(b) { return ' style="--h:' + b.hue + ';--print:url(#hue-' + b.hue + ')"'; }
  function texOf(b) { return 'x' + (b.position % TEX.length); }
  function swHtml(b) { return '<span class="sw hued"' + hueStyle(b) + ' aria-hidden="true"><span class="tex ' + texOf(b) + '"></span></span>'; }
  /** A square on home: the account's code over its name, then its texture, all in its colour. */
  function sqHtml(b, o) {
    return '<button class="sq hued"' + hueStyle(b) + ' data-act="' + o.act + '" data-arg="' + esc(b.id) + '"' +
      (o.drag ? ' data-drag="' + esc(b.id) + '"' : '') + '>' +
      '<span class="plate"><span class="cd">' + esc(b.code === null ? '—' : b.code) + '</span><span class="nm">' + esc(b.name) + '</span></span>' +
      '<span class="tex ' + texOf(b) + '"></span></button>';
  }

  // ───────── bucket colours ─────────
  // Each hue in use has a filter, #hue-<hue>, in <svg id="hues">. It greys what it is given and then maps grey levels
  // onto the bucket's colours: the page's ink becomes the bucket's ink, its grey the bucket's grey and its paper stays
  // paper. Made again when the hues in use, or day and night, change. (Ported from reemail.)
  var hueSvg = $('hues'), huesDrawn = '';
  function hexRgb(v) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v.trim());
    if (!m) throw new Error('reebooks: expected a #rrggbb colour, got "' + v + '"');
    return [m[1], m[2], m[3]].map(function (x) { return parseInt(x, 16) / 255; });
  }
  function level(rgb) { return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]; }
  function oklchRgb(L, C, h) {
    var a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
    var l = Math.pow(L + .3963377774 * a + .2158037573 * b, 3), m = Math.pow(L - .1055613458 * a - .0638541728 * b, 3),
      s = Math.pow(L - .0894841775 * a - 1.291485548 * b, 3);
    return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
      -.0041960863 * l - .7034186147 * m + 1.707614701 * s].map(function (v) {
      v = Math.max(0, Math.min(1, v));
      return v <= .0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - .055;
    });
  }
  function drawHueFilters() {
    var cs = getComputedStyle(root);
    var num = function (name) { var v = parseFloat(cs.getPropertyValue(name)); if (isNaN(v)) throw new Error('reebooks: ' + name + ' is not a number'); return v; };
    var paper = hexRgb(cs.getPropertyValue('--paper')), ink = hexRgb(cs.getPropertyValue('--ink')), grey = hexRgb(cs.getPropertyValue('--grey'));
    var L = num('--hue-l'), C = num('--hue-c'), GL = num('--hue-grey-l'), GC = num('--hue-grey-c');
    var hues = BK.ready() ? BK.buckets().map(function (b) { return b.hue; }).filter(function (h, i, all) { return all.indexOf(h) === i; }) : [];
    var key = [paper, ink, grey, L, C, GL, GC, hues].join('|');
    if (key === huesDrawn) return;
    huesDrawn = key;
    var lum = '.2126 .7152 .0722 0 0 ';
    hueSvg.innerHTML = hues.map(function (h) {
      var pts = [[level(paper), paper], [level(grey), oklchRgb(GL, GC, h)], [level(ink), oklchRgb(L, C, h)]]
        .sort(function (p, q) { return p[0] - q[0]; });
      var at = function (x, c) {
        if (x <= pts[0][0]) return pts[0][1][c];
        for (var i = 1; i < pts.length; i++) {
          if (x <= pts[i][0]) { var t = (x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]); return pts[i - 1][1][c] + t * (pts[i][1][c] - pts[i - 1][1][c]); }
        }
        return pts[pts.length - 1][1][c];
      };
      var table = function (c) { var v = []; for (var k = 0; k <= 100; k++) v.push(at(k / 100, c).toFixed(4)); return v.join(' '); };
      return '<filter id="hue-' + h + '" color-interpolation-filters="sRGB">' +
        '<feColorMatrix type="matrix" values="' + lum + lum + lum + '0 0 0 1 0"/>' +
        '<feComponentTransfer><feFuncR type="table" tableValues="' + table(0) + '"/><feFuncG type="table" tableValues="' + table(1) + '"/>' +
        '<feFuncB type="table" tableValues="' + table(2) + '"/></feComponentTransfer></filter>';
    }).join('');
  }

  // ───────── what the server holds for a screen ─────────
  // want(key, load) gives { ok, data, err } for the screen being drawn, starting the request the first time. Any
  // change the server reports makes every entry stale: the screen on show asks again, and keeps what it had until the
  // answer comes (a screen that must not show a stale answer checks .fresh).
  var D = {};
  var GEN = 0;
  function want(key, load) {
    var e = D[key];
    if (!e) e = D[key] = { ok: false, data: null, err: null, gen: -1, asking: -1 };
    if (e.gen < GEN && e.asking < GEN) {
      var gen = GEN;
      e.asking = gen;
      load().then(function (data) {
        if (D[key] !== e || e.gen > gen) return;
        e.ok = true; e.data = data; e.err = null; e.gen = gen;
        render();
      }, function (err) {
        if (D[key] !== e || e.gen > gen) return;
        if (err.status === 0 || err.status === 401) { e.asking = -1; return; }   // reconnecting, or signed out
        e.err = err.message; e.ok = false; e.gen = gen;
        render();
      });
    }
    e.fresh = e.gen === GEN;
    return e;
  }
  function get(path) { return function () { return BK.request('GET', path); }; }
  function stale() { GEN++; }
  function forget(prefix) { Object.keys(D).forEach(function (k) { if (k.indexOf(prefix) === 0) delete D[k]; }); }

  // ───────── screens ─────────
  var V = {
    stack: [{ name: 'boot' }],
    side: false, help: false,
    err: null,            // a request that failed, said in the top line until the next key or click
    notice: null, noticeTimer: null,
    busy: 0,              // steps on their way: keys wait (in order) until they are back
    queued: [],           // keys pressed while busy
    bootLost: false
  };
  function cur() { return V.stack[V.stack.length - 1]; }
  function go(scr) { V.stack.push(scr); V.side = false; render(); }
  function swap(scr) { V.stack[V.stack.length - 1] = scr; render(); }
  function back() { if (V.stack.length > 1) V.stack.pop(); else V.stack = [{ name: 'home' }]; render(); }
  function goHome() { V.stack = [{ name: 'home' }]; V.side = false; render(); }
  /** Back to the screen under this one, or home when there is none. */
  function backOr(name) { for (var i = V.stack.length - 2; i >= 0; i--) if (V.stack[i].name === name) { V.stack.length = i + 1; render(); return; } goHome(); }

  function setNotice(msg) {
    clearTimeout(V.noticeTimer);
    V.notice = msg;
    if (msg) V.noticeTimer = setTimeout(function () { V.notice = null; if (BK.ready()) renderTop(); }, 8000);
  }
  function showErr(err) {
    if (!(err instanceof Error)) throw err;
    if (err.name !== 'ApiError') { V.err = err.message; render(); throw err; }
    V.err = err.message;
    render();
  }
  function dismissErr() {
    var changed = false;
    if (V.err) { V.err = null; changed = true; }
    if (V.notice) { clearTimeout(V.noticeTimer); V.notice = null; changed = true; }
    if (changed && BK.ready()) renderTop();
  }
  /** A step to the server. Keys wait until it is back; its failure is said in the top line. */
  function step(label, place, actions) {
    V.busy++;
    return BK.act(label, place, actions).then(function (res) {
      V.busy--;
      drainKeys();
      return res;
    }, function (err) {
      V.busy--;
      showErr(err);
      drainKeys();
      throw err;
    });
  }
  /** Any other request that changes something (bank accounts, imports, files): the same waiting. */
  function send(method, path, body) {
    V.busy++;
    return BK.send(method, path, body).then(function (res) { V.busy--; drainKeys(); return res; },
      function (err) { V.busy--; drainKeys(); throw err; });
  }
  function quiet(p) { p.then(null, function () {}); }

  // ───────── the keymap for this step (the legend is drawn from it) ─────────
  var KEYS = { enter: ['Enter'], esc: ['Escape'], space: [' '], bksp: ['Backspace', 'Delete'], del: ['Backspace', 'Delete'] };
  var B = { items: [] };
  function keymap() {
    var items = [], gap = false;
    function add(k, label, run, o) {
      var it = { k: k, keys: KEYS[k] || [k], label: label, run: run, pri: 0, extraPri: 9, hide: false, right: false, repeat: false, extra: '', group: false, set: '', note: false };
      if (o) Object.keys(o).forEach(function (p) { it[p] = o[p]; });
      if (gap && !it.hide && !it.right) { it.group = true; gap = false; }
      items.push(it);
    }
    function sep() { gap = true; }
    var api = { add: add, sep: sep };
    if (!BK.ready() || ['boot', 'signin', 'signcode', 'owner'].indexOf(cur().name) !== -1) {
      (keys[cur().name] || function () {})(api, cur());
      return { items: items };
    }
    if (V.help) {
      add('esc', 'close', closeHelp, { keys: ['Escape', '?'] });
      pageKeys(api, HELP, helpTurn);
    } else if (V.side) {
      sideKeys(api);
    } else {
      (keys[cur().name] || function () {})(api, cur());
    }
    common(api);
    return { items: items };
  }
  function common(api) {
    var add = api.add;
    // On home while a code is typed, n is a letter of the code.
    var typing = cur().values && cur().values.code;
    add('n', night ? 'day' : 'night', toggleNight, { right: true, pri: 7, hide: !(V.help || (cur().name === 'home' && !V.side && !typing)) });
    if (BK.undoLabel() !== null) add(MOD + '+z', 'undo', doUndo, { keys: ['mod+z'], right: true, extra: BK.undoLabel(), extraPri: 5 });
    if (BK.redoLabel() !== null) {
      add(MOD + '+shift+z', 'redo', doRedo, { keys: MAC ? ['mod+shift+z'] : ['mod+shift+z', 'mod+y'], right: true, pri: 3, extra: BK.redoLabel(), extraPri: 6 });
    }
    // On a phone the keys page matters least; it steps aside before anything on the left is cut short.
    if (!V.help) add('?', 'keys', openHelp, { right: true, pri: window.innerWidth <= 720 ? 6 : 0 });
  }
  function choose(api, move, o) {
    o = o || {};
    api.add('↓', 'next', function () { move(1); }, Object.assign({ keys: ['ArrowDown', 'j'], set: 'choose', repeat: true, pri: 3 }, o));
    api.add('↑', 'previous', function () { move(-1); }, Object.assign({ keys: ['ArrowUp', 'k'], set: 'choose', repeat: true, pri: 3 }, o));
  }
  function pageKeys(api, pg, turnFn) {
    if (!pg || pg.total <= 1) return;
    api.add('space', 'next page', function () { turnFn(1); }, { keys: [' ', 'ArrowRight', 'PageDown'], repeat: true, hide: pg.page >= pg.total - 1, pri: 2 });
    api.add('←', 'previous page', function () { turnFn(-1); }, { keys: ['ArrowLeft', 'shift+space', 'PageUp'], repeat: true, hide: pg.page === 0, pri: 4 });
  }
  var keys = {};
  var PK = {};               // the code picker's options, per screen that has one (see "the code picker")

  function renderLegend() {
    B = keymap();
    var left = '', right = '';
    var items = B.items, i = 0;
    while (i < items.length) {
      var it = items[i], h;
      if (it.hide) { i++; continue; }
      var sepCls = it.group && left ? ' g' : '';
      if (it.note) {
        h = '<span class="lg nt' + sepCls + '" data-pri="' + it.pri + '">' + esc(it.label) + '</span>';
        i++;
      } else if (it.set) {
        var ks = '', j = i;
        while (j < items.length && items[j].set === it.set && items[j].right === it.right) {
          if (!items[j].hide) ks += '<button class="k" data-i="' + j + '" title="' + esc(items[j].label) + '"><b>' + esc(items[j].k) + '</b></button>';
          j++;
        }
        h = '<span class="lg st' + sepCls + '" data-pri="' + it.pri + '">' + ks + '<span>' + esc(it.set) + '</span></span>';
        i = j;
      } else {
        h = '<button class="lg' + sepCls + '" data-i="' + i + '" data-pri="' + it.pri + '"><b>' + esc(it.k) + '</b><span>' + esc(it.label) + '</span>' +
          (it.extra ? '<i data-pri="' + it.extraPri + '">' + esc(it.extra) + '</i>' : '') + '</button>';
        i++;
      }
      if (it.right) right += h; else left += h;
    }
    legend.innerHTML = '<div class="lgl">' + left + '</div><div class="lgr">' + right + '</div>';
    fitLegend();
  }
  /** One line, always. When it will not fit, the least important entries step aside ("?" lists them all). */
  function fitLegend() {
    var lgl = legend.querySelector('.lgl');
    var all = [].slice.call(legend.querySelectorAll('[data-pri]'));
    all.forEach(function (el) { el.hidden = false; });
    var order = all.map(function (el, i) { return { el: el, pri: +el.dataset.pri, i: i }; })
      .filter(function (x) { return x.pri > 0; })
      .sort(function (x, y) { return y.pri - x.pri || y.i - x.i; });
    var over = function () { return lgl.scrollWidth > lgl.clientWidth + 1 || legend.scrollWidth > legend.clientWidth + 1; };
    // The first entry left on the line starts it: no divider before it. Marked before each measure, so a divider that
    // will not be drawn is not counted.
    var lead = function () {
      var first = [].filter.call(lgl.children, function (el) { return !el.hidden; })[0];
      [].forEach.call(lgl.children, function (el) { el.classList.toggle('lead', el === first); });
    };
    lead();
    for (var i = 0; i < order.length && over(); i++) { order[i].el.hidden = true; lead(); }
  }

  // ───────── render ─────────
  var views = {};
  var acts = {};
  var after = null;          // run once the page is drawn (focus a field, cut a list into pages)
  function then(fn) { var prev = after; after = function () { if (prev) prev(); fn(); }; }

  var rendering = false;      // true while the page is being drawn again (a field it removes is not being left by the owner)
  function render() {
    if (dragging) return;    // redrawing would pull the page out from under a bucket being dragged; every drag ends with one
    rendering = true;
    try { draw(); } finally { rendering = false; }
    // Keys that waited for a line to be filed run once the next line is on show, in the order they were pressed.
    if (V.queued.length && !blocked()) queueMicrotask(drainKeys);
  }
  function draw() {
    drawHueFilters();
    snapFields();
    var scr = cur();
    if (BK.ready() && ['boot', 'signin', 'signcode', 'owner'].indexOf(scr.name) === -1) checkScreen();
    scr = cur();
    var html = views[scr.name](scr);
    app.innerHTML = html;
    renderTop();
    renderSide();
    layer.innerHTML = V.help ? helpHtml() : '';
    if (V.help) pageHelp();
    tint();
    fill();
    renderLegend();
    restoreFields();
    setupSorting();
    var fn = after;
    after = null;
    if (fn) fn();
  }

  /** A screen whose subject has gone (a bucket an undo took away, a bank account removed) goes back home. */
  function checkScreen() {
    var scr = cur();
    var gone = (scr.bucketId && scr.name === 'list' && !BK.bucketOrNull(scr.bucketId)) ||
      (scr.ruleId && ['ruleform', 'delrule'].indexOf(scr.name) !== -1 && !BK.ruleOrNull(scr.ruleId)) ||
      (scr.acctId && !BK.accountOrNull(scr.acctId));
    if (gone) V.stack = [{ name: 'home' }];
  }

  var CONN = { ok: '', lost: 'connection lost', reconnecting: 'reconnecting', back: 'back online' };
  function renderTop() {
    if (!BK.ready()) {
      topEl.innerHTML = V.bootLost ? '<span></span><span class="cnt say-it">reconnecting</span>' : '';
      return;
    }
    var scr = cur();
    var right = (tops[scr.name] || function () { return ''; })(scr);
    var said = V.err || CONN[BK.connection()] || V.notice;
    var a = BK.account();
    topEl.innerHTML = (a ? '<button class="acct" data-act="side" title="Bank accounts (a)">' + esc(low(a.name)) + '</button>' : '<span></span>') +
      '<span class="cnt' + (said ? ' say-it' : '') + '"' + (said ? ' title="' + esc(said) + '"' : '') + '>' + esc(said || right) + '</span>';
  }
  var tops = {};

  /**
   * While a transaction is being filed, the whole page is printed in its account's colour. An account filed under for
   * the first time has no colour until the server has made its bucket: until then the page stays in ink.
   */
  function tint() {
    var scr = cur();
    var b = !V.help && !V.side && scr.name === 'sort' && scr.hold && scr.hold.accountId ? bucketOfOrNull(scr.hold.accountId) : null;
    document.body.classList.toggle('tint', b !== null);
    if (b !== null) document.body.style.setProperty('--print', 'url(#hue-' + b.hue + ')');
    else document.body.style.removeProperty('--print');
  }

  // ───────── fields: typed text lives in the screen object, so a redraw never loses it; here, where the caret is ─────────
  // (scr.caret: the selection in the field with the caret. scr.sel is a list's chosen row, never the caret.)
  function snapFields() {
    var scr = cur(), el = document.activeElement;
    if (!scr.values) return;   // the values themselves are kept as they are typed (the input listener)
    if (scr.forced) { scr.forced = false; return; }   // a field was just asked for: that is where the caret goes
    if (el && el.id && el.id.indexOf('f-') === 0 && app.contains(el)) {
      scr.focus = el.id;
      scr.caret = typeof el.selectionStart === 'number' ? [el.selectionStart, el.selectionEnd] : null;
    }
  }
  function restoreFields() {
    var scr = cur();
    if (!scr.values || V.help || V.side) return;
    var fields = [].slice.call(app.querySelectorAll('[id^="f-"]'));
    fields.forEach(function (el) {
      var v = scr.values[el.id.slice(2)];
      if (v === undefined) throw new Error('reebooks: the screen ' + scr.name + ' has no value for the field ' + el.id);
      if (el.type !== 'file') el.value = v;
    });
    if (scr.focus === 'none') return;
    var f = (scr.focus && $(scr.focus)) || fields[0];
    if (f && !f.disabled) {
      f.focus({ preventScroll: true });
      if (scr.caret && typeof f.selectionStart === 'number' && f.type !== 'date') f.setSelectionRange(scr.caret[0], scr.caret[1]);
      else if (typeof f.selectionStart === 'number' && f.type === 'text') f.setSelectionRange(f.value.length, f.value.length);
    }
  }
  /** Put the caret in a field on the next draw. */
  function focusField(scr, id) { scr.focus = id; scr.caret = null; scr.forced = true; }
  function fieldHtml(name, label, o) {
    o = o || {};
    return '<label><span class="lbl">' + esc(label) + '</span>' +
      '<input class="fld' + (o.sm ? ' sm' : '') + '" id="f-' + name + '" type="' + (o.type || 'text') + '" autocomplete="' + (o.ac || 'off') + '"' +
      (o.mode ? ' inputmode="' + o.mode + '"' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + (o.max ? ' maxlength="' + o.max + '"' : '') +
      (o.nocaps ? ' autocapitalize="off"' : '') + ' spellcheck="false"' + (o.disabled ? ' disabled' : '') + '></label>';
  }

  // ───────── lists: as many rows as fit, one page at a time ─────────
  var fills = {};
  function fill() { var f = fills[cur().name]; if (f && !V.help) f(cur()); }
  /**
   * Cut a list into pages that fit the space now and draw the page holding the chosen row. items: [{ head } | { row }]
   * in order; rows are numbered from 0 in that order. Fixed heights (a row, a heading) make the cut plain arithmetic.
   */
  function fillRows(scr, items, rowFn) {
    var box = $('lrows');
    if (!box) return;
    var R = rowPx(), G = headPx(), H = box.clientHeight;
    var pages = [], curPage = null, used = 0, n = 0, lastHead = null;
    items.forEach(function (it) {
      if (it.head !== undefined) { lastHead = it; if (curPage && used + G + R > H) curPage = null; if (!curPage) { curPage = { start: n, items: [] }; pages.push(curPage); used = 0; } curPage.items.push(it); used += G; return; }
      if (curPage && used + R > H) {
        curPage = { start: n, items: [] }; pages.push(curPage); used = 0;
        if (lastHead) { curPage.items.push(lastHead); used += G; }
      }
      if (!curPage) { curPage = { start: n, items: [] }; pages.push(curPage); used = 0; }
      curPage.items.push({ row: it.row, i: n }); used += R; n++;
    });
    scr.count = n;
    if (!pages.length || n === 0) { scr.pg = { page: 0, total: 1 }; box.innerHTML = ''; $('lfolio').innerHTML = ''; return; }
    scr.sel = clamp(scr.sel || 0, 0, n - 1);
    var p = 0;
    pages.forEach(function (pg, k) { if (pg.start <= scr.sel) p = k; });
    scr.pg = { page: p, total: pages.length, starts: pages.map(function (pg) { return pg.start; }) };
    box.innerHTML = pages[p].items.map(function (it) { return it.head !== undefined ? it.head : rowFn(it.row, it.i, it.i === scr.sel); }).join('');
    $('lfolio').innerHTML = folioHtml(p, pages.length);
  }
  /** Rows of any height (management lists): drawn all at once, measured, then cut into pages. */
  function fillMeasured(scr, rows, rowFn) {
    var box = $('lrows');
    if (!box) return;
    scr.count = rows.length;
    if (!rows.length) { scr.pg = { page: 0, total: 1 }; box.innerHTML = ''; $('lfolio').innerHTML = ''; return; }
    scr.sel = clamp(scr.sel || 0, 0, rows.length - 1);
    box.innerHTML = rows.map(function (r, i) { return rowFn(r, i, i === scr.sel); }).join('');
    var H = box.clientHeight, starts = [0], used = 0;
    [].forEach.call(box.children, function (el, i) {
      var h = el.offsetHeight;
      if (used + h > H && used > 0) { starts.push(i); used = 0; }
      used += h;
    });
    var p = 0;
    starts.forEach(function (s, k) { if (s <= scr.sel) p = k; });
    var end = p + 1 < starts.length ? starts[p + 1] : rows.length;
    scr.pg = { page: p, total: starts.length, starts: starts };
    box.innerHTML = rows.slice(starts[p], end).map(function (r, j) { var i = starts[p] + j; return rowFn(r, i, i === scr.sel); }).join('');
    $('lfolio').innerHTML = folioHtml(p, starts.length);
  }
  function folioHtml(p, total) {
    return total > 1
      ? '<button class="tn" data-act="pg-prev"' + (p === 0 ? ' disabled' : '') + '>back</button>' +
        '<span class="pn">' + (p + 1) + ' / ' + total + '</span>' +
        '<button class="tn" data-act="pg-next"' + (p >= total - 1 ? ' disabled' : '') + '>next</button>'
      : '';
  }
  function selMove(scr, d) {
    if (!scr.count) return;
    scr.sel = clamp((scr.sel || 0) + d, 0, scr.count - 1);
    render();
  }
  function selTurn(scr, d) {
    if (!scr.pg || !scr.pg.starts) return;
    var p = clamp(scr.pg.page + d, 0, scr.pg.total - 1);
    if (p === scr.pg.page) return;
    scr.sel = scr.pg.starts[p];
    render();
  }
  acts['pg-prev'] = function () { selTurn(cur(), -1); };
  acts['pg-next'] = function () { selTurn(cur(), 1); };
  acts.row = function (i) { var scr = cur(); scr.sel = +i; (scr.open || function () { render(); })(scr); };
  function listKeys(api, scr) {
    choose(api, function (d) { selMove(scr, d); });
    pageKeys(api, scr.pg, function (d) { selTurn(scr, d); });
  }

  // ───────── the bank accounts panel ─────────
  function toggleSide(on) { V.side = on === undefined ? !V.side : on; render(); }
  acts.side = function () { toggleSide(); };
  function renderSide() {
    if (!BK.ready() || ['boot', 'signin', 'signcode', 'owner'].indexOf(cur().name) !== -1) { side.innerHTML = ''; side.classList.remove('open'); document.body.classList.remove('side'); return; }
    var list = BK.accounts(), a = BK.account();
    side.innerHTML = '<div class="t lbl">bank accounts</div>' + list.slice(0, 9).map(function (x, i) {
      return '<button class="ac' + (a && x.id === a.id ? ' on' : '') + '" data-act="acct" data-arg="' + esc(x.id) + '"><b>' + (i + 1) + '</b>' +
        '<span class="l">' + esc(x.name) + '</span>' + (x.toSort ? '<span class="n">' + x.toSort + ' to sort</span>' : '') + '</button>';
    }).join('') + '<div class="rule"></div>' +
      (setupDone() && cur().name !== 'txsearch' ? '<button class="ac" data-act="side-search"><b>s</b><span class="l">Search transactions</span></button>' : '') +
      (a && a.feed === null ? '<button class="ac" data-act="side-csv"><b>i</b><span class="l">Import CommBank CSV</span></button>' : '') +
      '<button class="ac" data-act="side-manage"><b>m</b><span class="l">Manage bank accounts</span></button>' +
      '<button class="ac" data-act="side-chart"><b>c</b><span class="l">Chart of accounts</span></button>' +
      '<button class="ac" data-act="side-history"><b>h</b><span class="l">Your accountant\'s history</span></button>' +
      '<button class="ac" data-act="side-settings"><b>,</b><span class="l">Settings</span></button>' +
      '<button class="ac" data-act="signout"><b>q</b><span class="l">Sign out</span></button>';
    side.classList.toggle('open', V.side);
    document.body.classList.toggle('side', V.side);
  }
  function switchAccount(id) {
    BK.setAccount(id);
    V.side = false;
    var scr = cur();
    // The screens that belong to one bank account follow the switch; the rest stay as they are.
    if (scr.name === 'sort') V.stack = [{ name: 'home' }];
    render();
  }
  acts.acct = switchAccount;
  acts['side-search'] = function () { openTxSearch(); };
  acts['side-csv'] = function () { V.side = false; startCsvImport(BK.account().id); };
  acts['side-manage'] = function () { V.side = false; go({ name: 'accounts', sel: 0 }); };
  acts['side-chart'] = function () { V.side = false; go(chartScreen()); };
  acts['side-history'] = function () { V.side = false; go({ name: 'histhub' }); };
  acts.signout = signOut;
  function sideKeys(api) {
    var add = api.add, a = BK.account();
    BK.accounts().slice(0, 9).forEach(function (x, i) { add(String(i + 1), x.name, function () { switchAccount(x.id); }, { set: 'switch to' }); });
    api.sep();
    if (cur().name !== 'txsearch') txsKeys(api, 2);
    if (a && a.feed === null) add('i', 'import csv', acts['side-csv'], { pri: 2 });
    add('m', 'manage accounts', acts['side-manage'], { pri: 2 });
    add('c', 'chart', acts['side-chart'], { pri: 3 });
    add('h', 'history', acts['side-history'], { pri: 3 });
    add(',', 'settings', openSettings, { pri: 4 });
    add('q', 'sign out', signOut, { pri: 4 });
    api.sep();
    add('esc', 'close', function () { toggleSide(false); }, { keys: ['Escape', 'a'] });
  }

  // ───────── keys reference ─────────
  function openHelp() { V.help = true; HELP.page = 0; render(); }
  function closeHelp() { V.help = false; render(); }
  function helpHtml() {
    var redoKey = MAC ? MOD + '+shift+z' : MOD + '+shift+z  ctrl+y';
    var secs = [
      ['anywhere', [['a', 'bank accounts'], ['n', 'night or day (on home)'], [MOD + '+z', 'undo the last thing'], [redoKey, 'redo'], ['esc', 'back'], ['?', 'this page']]],
      ['home', [['enter', 'sort what is new'], ['0–9', 'open an account by code'], ['/', 'search or view all codes'], ['s', 'search transactions'], ['r', 'bank rules'], ['f', 'filed by rules'], ['u', 'not sure'], ['g', 'gst by quarter'], ['e', 'export for your accountant'], ['i', 'import a CommBank CSV (an empty account)'], ['drag', 'move a square to a new place']]],
      ['sorting', [['0–9', 'type an account code'], ['enter', 'file in the code you typed, or the highlighted match'], ['/', 'search or view all codes'], ['s', 'search transactions'], [DEL, 'remove a digit'], ['↓ ↑', 'choose from matching codes'], ['g', 'gst (one eleventh) on this line'], ['n', 'no gst on this line'], ['c', 'custom gst on this line'], ['w', 'write a note'], ['f', 'attach files (or drop them)'], ['u', 'put in not sure, with a question'], ['l', 'leave it for later'], ['esc', 'clear code, or go home']]],
      ['account codes (/)', [['type', 'filter by code or name'], ['↓ ↑', 'choose an account'], ['enter', 'pick highlighted account'], ['pgdn  pgup', 'next page, previous page'], ['esc', 'clear search, or go back']]],
      ['inside a bucket', [['↓ ↑  j k', 'choose'], ['space  ←', 'next page, previous page'], ['enter', 'open it'], ['m', 'move it'], ['u', 'back to unsorted'], ['[  ]', 'earlier, later period'], ['p', 'quarter, year or all time'], ['s', 'search transactions'], ['esc', 'home']]],
      ['one transaction', [['m', 'move it'], ['g  n  c', 'gst, no gst, custom gst'], ['w', 'note'], ['f', 'attach files'], ['q', 'question (in not sure)'], ['u', 'back to unsorted'], ['1 2 …', 'open a file'], ['j  k', 'next, previous'], ['esc', 'back']]],
      ['bank rules', [['r', 'write a rule'], ['e', 'edit'], ['u  d', 'move up, down'], [DEL, 'delete'], ['f', 'filed by rules']]],
      ['filed by rules', [['enter', 'open'], ['u', 'pull it back out'], ['k', 'mark all checked'], ['s', 'search transactions']]],
      ['not sure', [['enter', 'open'], ['m', 'move to an account'], ['q', 'edit the question'], ['u', 'back to unsorted'], ['s', 'search transactions']]],
      ['search transactions (s)', [['tab', 'move between filters'], ['enter  ↓', 'move from a filter to the results'],
        ['↓ ↑  j k', 'choose a transaction'], ['space  ←', 'next page, previous page'], ['enter', 'open the highlighted transaction'],
        ['s  m  r', 'description, amount, or amount range'], ['o  i', 'money out, or money in'], ['d  c  /  n  b', 'date, account, all codes, note, or bank account'],
        ['x', 'clear all filters'], ['esc', 'clear or remove a filter, or go back']]],
      ['export and gst', [['[  ]', 'earlier, later'], ['p', 'custom dates (export)'], ['enter', 'export'], ['1  2', 'download a file'], ['c', 'copy the note for an email']]],
      ['bank accounts panel', [['1 2 …', 'switch account'], ['s', 'search transactions'], ['i', 'import a CommBank CSV'], ['m', 'manage bank accounts'], ['c', 'chart of accounts'], ['h', 'your accountant\'s history'], [',', 'settings'], ['q', 'sign out']]]
    ];
    return '<div class="help"><div class="hw"><div class="htop"><h2>Keys</h2><span>The bottom line always shows what works right now.</span></div>' +
      '<div class="hpg" id="hpg"><div class="hflow" id="hflow">' + secs.map(function (s) {
        return '<section><h3>' + esc(s[0]) + '</h3><dl>' + s[1].map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('') + '</dl></section>';
      }).join('') + '</div></div><div class="folio" id="hfolio"></div></div></div>';
  }
  /** The keys page is columns of sections; those that do not fit are the next pages, turned like everything else. */
  var HELP = { page: 0, total: 1 };
  var HELP_GAP = 48;
  function pageHelp() {
    var box = $('hpg'), flow = $('hflow');
    if (!box) return;
    var W = box.clientWidth, per = clamp(Math.floor((W + HELP_GAP) / (17 * rem() + HELP_GAP)), 1, 3);
    var colW = Math.floor((W - (per - 1) * HELP_GAP) / per), stepW = colW + HELP_GAP;
    flow.style.columnWidth = colW + 'px';
    flow.style.columnGap = HELP_GAP + 'px';
    flow.style.width = W + 'px';
    flow.style.transform = 'none';
    var cols = Math.max(1, Math.round((flow.scrollWidth + HELP_GAP) / stepW));
    HELP.total = Math.ceil(cols / per);
    HELP.page = clamp(HELP.page, 0, HELP.total - 1);
    flow.style.transform = HELP.page ? 'translateX(' + (-HELP.page * per * stepW) + 'px)' : 'none';
    $('hfolio').innerHTML = HELP.total > 1
      ? '<button class="tn" data-act="h-prev"' + (HELP.page === 0 ? ' disabled' : '') + '>back</button><span class="pn">' + (HELP.page + 1) + ' / ' + HELP.total + '</span>' +
        '<button class="tn" data-act="h-next"' + (HELP.page >= HELP.total - 1 ? ' disabled' : '') + '>next</button>' : '';
  }
  function helpTurn(d) { HELP.page = clamp(HELP.page + d, 0, HELP.total - 1); pageHelp(); renderLegend(); }
  acts['h-prev'] = function () { helpTurn(-1); };
  acts['h-next'] = function () { helpTurn(1); };

  // ───────── dragging squares and rules into a new order (SortableJS, as in reemail) ─────────
  var sortables = [];
  var dragging = null;
  var dragEndedAt = -Infinity;
  function setupSorting() {
    sortables.forEach(function (x) { x.destroy(); });
    sortables = [].map.call(app.querySelectorAll('[data-sortable]'), function (list) {
      return Sortable.create(list, {
        draggable: '[data-drag]',
        filter: '.la',
        preventOnFilter: false,
        forceFallback: true,
        fallbackTolerance: 6,
        animation: REDUCED_MOTION.matches ? 0 : 160,
        ghostClass: 'drag-gap',
        dragClass: 'drag-float',
        onStart: function () { dragging = { cancelled: false }; document.body.classList.add('dragging'); },
        onEnd: function (evt) {
          var d = dragging;
          dragging = null;
          document.body.classList.remove('dragging');
          dragEndedAt = performance.now();
          if (d.cancelled) { render(); return; }
          dropped(list.dataset.sortable, evt.item);
        }
      });
    });
  }
  /** Where the dragged item now sits in the whole order (empty buckets, which have no square, included), from its neighbours on screen. */
  function dropped(kind, el) {
    var id = el.dataset.drag;
    var all = kind === 'rules' ? BK.rules().map(function (r) { return r.id; }) : BK.buckets().map(function (b) { return b.id; });
    var mates = [].slice.call(el.parentNode.querySelectorAll('[data-drag]')).filter(function (x) { return !x.classList.contains('drag-float'); });
    var i = mates.indexOf(el), order = all.filter(function (x) { return x !== id; }), to;
    if (i > 0) to = order.indexOf(mates[i - 1].dataset.drag) + 1;
    else if (i < mates.length - 1) to = order.indexOf(mates[i + 1].dataset.drag);
    else to = all.indexOf(id);
    if (to === all.indexOf(id)) { render(); return; }
    if (kind === 'rules') moveRule(id, to); else moveBucket(id, to);
  }
  document.addEventListener('click', function (e) {
    if (performance.now() - dragEndedAt > 300) return;
    dragEndedAt = -Infinity;
    e.stopPropagation();
    e.preventDefault();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || dragging === null) return;
    e.stopPropagation();
    e.preventDefault();
    dragging.cancelled = true;
    document.dispatchEvent(new Event('pointercancel'));
    if (dragging !== null) document.dispatchEvent(new Event('touchcancel'));
  }, true);

  // ───────── clicks ─────────
  function isField(el) { return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'); }
  // A click on a button does not take the caret out of a field, so the screen's keys keep working.
  document.addEventListener('mousedown', function (e) {
    if (e.target.closest && e.target.closest('button')) e.preventDefault();
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    dismissErr();
    var lg = e.target.closest('[data-i]');
    var el = e.target.closest('[data-act]');
    if (lg && legend.contains(lg)) { var it = B.items[+lg.dataset.i]; if (it) it.run(); return; }
    if (el && !el.disabled) {
      if (V.busy && el.dataset.act !== 'side') return;
      var fn = acts[el.dataset.act];
      if (!fn) throw new Error('reebooks: nothing handles the action ' + el.dataset.act);
      fn(el.dataset.arg, el);
    }
  });
  // Hover is the highlight: pointing at a row chooses it, as the arrow keys do.
  var lastPointer = '';
  app.addEventListener('mousemove', function (e) {
    if (dragging || V.side) return;
    var at = e.clientX + ',' + e.clientY;
    if (at === lastPointer) return;
    lastPointer = at;
    var row = e.target.closest && e.target.closest('[data-row]');
    var scr = cur();
    if (row && scr.hover) { scr.hover(+row.dataset.row); return; }
    if (!row || scr.count === undefined || +row.dataset.row === scr.sel) return;
    scr.sel = +row.dataset.row;
    var was = app.querySelectorAll('[data-row].on');
    [].forEach.call(was, function (x) { x.classList.remove('on'); });
    row.classList.add('on');
    renderLegend();
  });
  // The wheel (or a two-finger swipe) turns the page of a list.
  var wheelLast = -1e9;
  document.addEventListener('wheel', function (e) {
    var now = performance.now(), fresh = now - wheelLast > 180;
    var d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) < 4) return;
    wheelLast = now;
    if (!fresh || isField(e.target) || V.side) return;
    var scr = cur();
    if (scr.pg && scr.pg.total > 1) selTurn(scr, d > 0 ? 1 : -1);
    else if (scr.name === 'home' && scr.hp && scr.hp.total > 1) homeTurn(d > 0 ? 1 : -1);
  }, { passive: true });

  // ───────── keys ─────────
  /** Keys pressed while a step is on its way wait for it, then run in order. */
  function blocked() {
    var scr = cur();
    if (V.busy > 0) return true;
    if (scr.name !== 'sort' || V.help || V.side) return false;
    return scr.hold !== null && scr.hold !== undefined || !!sortLine(scr).wait;
  }
  function drainKeys() {
    while (V.queued.length && !blocked()) runKey(V.queued.shift(), { repeat: false });
  }
  function runKey(k, e) {
    var items = keymap().items;
    for (var i = 0; i < items.length; i++) {
      if (items[i].keys.indexOf(k) === -1 || items[i].hide && !items[i].hiddenWorks) continue;
      if (!e.repeat || items[i].repeat) items[i].run();
      return true;
    }
    if (V.help && k !== 'Tab') { closeHelp(); return true; }
    return false;
  }
  function normalise(e) {
    var key = e.key;
    if (key === 'Shift' || key === 'Meta' || key === 'Control' || key === 'Alt' || key === 'CapsLock') return null;
    if (e.metaKey || e.ctrlKey) return 'mod+' + (e.shiftKey ? 'shift+' : '') + key.toLowerCase();
    if (e.altKey) return 'alt+' + key.toLowerCase();
    if (key === ' ' && e.shiftKey) return 'shift+space';
    return key.length === 1 ? key.toLowerCase() : key;
  }
  var fieldKeys = {};
  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || dragging) return;
    var k = normalise(e);
    if (k === null) return;
    var isHistoryKey = k === 'mod+z' || k === 'mod+shift+z' || (!MAC && k === 'mod+y');
    if (/^(mod|alt)\+/.test(k) && !isHistoryKey) return;
    var t = e.target;
    if (isField(t) && t.id && t.id.indexOf('f-') === 0) {
      if (isHistoryKey) return;   // undo inside a field undoes the typing
      var fk = fieldKeys[cur().name];
      if (['Enter', 'Escape', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', '/'].indexOf(k) !== -1 && !e.isComposing) {
        dismissErr();
        if (fk && fk(k, t, cur()) === true) { e.preventDefault(); return; }
        if (k === 'Escape') { e.preventDefault(); t.blur(); back(); }
      }
      return;
    }
    if (t.tagName === 'BUTTON' && (k === 'Enter' || k === ' ')) return;
    dismissErr();
    if (blocked()) {
      var scr = cur();
      // The file picker opens only straight from a key press, so it does not wait; the files go where they are meant to once chosen.
      if (k === 'f' && scr.name === 'sort' && scr.t && !V.side && !V.help) { acts['s-attach'](); e.preventDefault(); return; }
      if (scr.name === 'sort' && scr.hold && !isHistoryKey) cancelHold(scr);
      V.queued.push(k);
      e.preventDefault();
      return;
    }
    if (runKey(k, e)) e.preventDefault();
  });
  document.addEventListener('input', function (e) {
    var scr = cur(), id = e.target.id;
    if (scr.values && id && id.indexOf('f-') === 0) {
      scr.values[id.slice(2)] = e.target.value;
      if (scr.err) { scr.err = null; var tip = app.querySelector('[data-err]'); if (tip) { tip.textContent = ''; tip.classList.remove('ink'); } }
      var fn = typed[scr.name];
      if (fn) fn(scr, id.slice(2));
    }
  });
  var typed = {};
  // The screen remembers which field has the caret, so a redraw puts it back and the legend says what enter does there.
  document.addEventListener('focusin', function (e) {
    var id = e.target.id, scr = cur();
    if (scr.values && id && id.indexOf('f-') === 0 && scr.focus !== id) { scr.focus = id; renderLegend(); }
  });
  // Leaving the code field on a phone puts its keypad away, and a redraw must not bring it back.
  document.addEventListener('focusout', function (e) {
    var scr = cur();
    if (!rendering && e.target.id === 'f-code' && scr.focus === 'f-code') scr.focus = 'none';
    // Leaving a filter of Search transactions: the keys become the results' and the filters' (see txsLeave).
    if (!rendering && scr.name === 'txsearch' && e.target.id && e.target.id === scr.focus) txsLeave(scr, e.target);
  });

  // ───────── files: chosen, or dropped anywhere on a screen that takes them ─────────
  var onFiles = null;        // what the file picker's choice goes to
  function chooseFiles(multiple, accept, fn) {
    var input = multiple ? pickFiles : pickOne;
    input.accept = accept || '';
    onFiles = fn;
    input.value = '';
    input.click();
  }
  [pickFiles, pickOne].forEach(function (input) {
    input.addEventListener('change', function () {
      var files = [].slice.call(input.files || []);
      input.value = '';
      if (files.length && onFiles) onFiles(files);
    });
  });
  var drops = {};            // screen name -> function (files, scr), for the screens that take dropped files
  var dragDepth = 0;
  function dropTarget() { var scr = cur(); return !V.side && !V.help && drops[scr.name] && drops[scr.name](null, scr) !== false ? scr : null; }
  document.addEventListener('dragenter', function (e) {
    if (!e.dataTransfer || [].indexOf.call(e.dataTransfer.types, 'Files') === -1 || !dropTarget()) return;
    e.preventDefault();
    dragDepth++;
    app.classList.add('drop');
  });
  document.addEventListener('dragover', function (e) {
    if (!e.dataTransfer || [].indexOf.call(e.dataTransfer.types, 'Files') === -1 || !dropTarget()) return;
    e.preventDefault();
  });
  document.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) app.classList.remove('drop');
  });
  document.addEventListener('drop', function (e) {
    dragDepth = 0;
    app.classList.remove('drop');
    var scr = dropTarget();
    if (!scr || !e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    drops[scr.name]([].slice.call(e.dataTransfer.files), scr);
  });

  /** A finished, empty or one-sentence page. lines: plain sentences; keyLabel/act: the way on. */
  function endHtml(say, lines, keyLabel, act) {
    return '<section class="end"><p class="say">' + esc(say) + '</p>' +
      (lines || []).map(function (l) { return '<p class="go">' + l + '</p>'; }).join('') +
      (keyLabel ? '<p class="go">Press ' + keyBtn(keyLabel, act || 'home') + (act === 'back' ? ' to go back.' : ' to go home.') + '</p>' : '') + '</section>';
  }
  acts.home = goHome;
  acts.back = back;
  function waitHtml() { return '<section class="end"></section>'; }
  function errHtml(say, err) { return endHtml(say, ['<span class="go ink">' + esc(err) + '</span>'], 'esc', 'back'); }

  // ═════════ signing in ═════════
  views.boot = function () { return '<section class="end"></section>'; };
  function signinScreen(notice) { return { name: 'signin', values: { email: '', password: '' }, notice: notice, err: null, busy: false }; }
  function ownerScreen() { return { name: 'owner', values: { name: '', email: '', password: '' }, err: null, busy: false, expired: false }; }
  views.signin = function (s) {
    return '<section class="form g">' + (s.notice ? '<p class="go" style="margin:0 0 1rem">' + esc(s.notice) + '</p>' : '') +
      '<p class="say">Sign in</p>' +
      fieldHtml('email', 'email', { mode: 'email', ac: 'username' }) +
      fieldHtml('password', 'password', { type: 'password', ac: 'current-password' }) +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('signin', s.busy ? 'Signing in' : 'Sign in', s.busy) + '</div></section>';
  };
  views.owner = function (s) {
    if (CLAIM === null || s.expired) {
      return '<section class="end"><p class="say">' + (s.expired ? 'This setup link has expired.' : 'Set up reebooks') + '</p>' +
        '<p class="go">Restart the reebooks server and open the new link it prints in its log.</p></section>';
    }
    return '<section class="form g"><p class="say">Set up reebooks</p>' +
      '<p class="go">This creates your login for reebooks, before you add any bank accounts.</p>' +
      fieldHtml('name', 'name', { ac: 'name' }) +
      fieldHtml('email', 'email', { mode: 'email', ac: 'username' }) +
      fieldHtml('password', 'password, at least 8 characters', { type: 'password', ac: 'new-password' }) +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('owner', s.busy ? 'Creating' : 'Create login', s.busy) + '</div></section>';
  };
  /** Enter in a form: on to the next field, or from the last one, submit (which says what is missing). */
  function formNext(s, el, order, submit) {
    var at = order.indexOf(el.id.slice(2));
    if (at !== -1 && at < order.length - 1) { focusField(s, 'f-' + order[at + 1]); render(); return true; }
    submit();
    return true;
  }
  fieldKeys.signin = function (k, t, s) {
    if (k !== 'Enter') return k === 'Escape';
    return formNext(s, t, ['email', 'password'], doSignIn);
  };
  fieldKeys.owner = function (k, t, s) {
    if (k !== 'Enter') return k === 'Escape';
    return formNext(s, t, ['name', 'email', 'password'], doOwner);
  };
  keys.signin = function (api, s) {
    var f = (s.focus || '').slice(2);
    api.add('enter', f === 'password' ? 'sign in' : 'next', doSignIn);
  };
  keys.owner = function (api, s) {
    if (CLAIM === null || s.expired) return;
    api.add('enter', (s.focus || '').slice(2) === 'password' ? 'create login' : 'next', doOwner);
  };
  function doSignIn() {
    var s = cur();
    if (s.busy) return;
    if (!s.values.email.trim()) { focusField(s, 'f-email'); render(); return; }
    if (!s.values.password) { focusField(s, 'f-password'); render(); return; }
    s.busy = true; s.err = null; render();
    BK.signIn(s.values.email.trim(), s.values.password).then(function (state) {
      if (state === 'code') { V.stack = [signcodeScreen(s.values.email.trim(), s.values.password)]; render(); return; }
      arrived(state);
    }, function (err) {
      s.busy = false;
      s.err = err.status === 401 ? 'Email or password did not match. Check both and try again.'
        : err.status === 429 ? 'Sign-in is paused for a minute after too many attempts.' : err.message;
      render();
    });
  }
  function doOwner() {
    var s = cur();
    if (s.busy) return;
    var v = s.values;
    if (!v.name.trim()) { focusField(s, 'f-name'); render(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) { s.err = 'That email address does not look right.'; focusField(s, 'f-email'); render(); return; }
    if (v.password.length < 8) { s.err = 'The password needs at least 8 characters.'; focusField(s, 'f-password'); render(); return; }
    s.busy = true; s.err = null; render();
    BK.createOwner(CLAIM, v.name.trim(), v.email.trim(), v.password).then(arrived, function (err) {
      s.busy = false;
      if (err.status === 403) s.expired = true; else s.err = err.message;
      render();
    });
  }
  acts.signin = doSignIn;
  acts.owner = doOwner;
  function arrived(state) {
    if (state === 'signin') { V.stack = [signinScreen(null)]; render(); return; }
    if (state === 'owner') { V.stack = [ownerScreen()]; render(); return; }
    if (state !== 'ready') throw new Error('reebooks: BK.start answered "' + state + '"');
    D = {};
    V.stack = [{ name: 'home' }];
    render();
  }
  function signOut() {
    V.side = false;
    BK.signOut().then(function () { D = {}; V.stack = [signinScreen('You have been signed out.')]; render(); }, showErr);
  }

  // ── signing in with two-step sign-in on: the email and password again, with a code ──
  function signcodeScreen(email, password) {
    return { name: 'signcode', values: { otp: '' }, focus: 'f-otp', err: null, busy: false, recovery: false, email: email, password: password };
  }
  views.signcode = function (s) {
    return '<section class="form g"><p class="say">' + (s.recovery ? 'Use a recovery code' : 'Two-step sign-in') + '</p>' +
      '<p class="go">' + (s.recovery ? 'Enter one of the recovery codes you saved when you turned on two-step sign-in.'
        : 'Enter the 6-digit code from your authenticator app.') + '</p>' +
      codeFieldHtml(s.recovery) + '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('sc-submit', s.busy ? 'Signing in' : 'Sign in', s.busy) + codeSwitchHtml(s) + '</div></section>';
  };
  fieldKeys.signcode = function (k, t, s) {
    if (k === 'Escape') { signcodeEscape(); return true; }
    if (k !== 'Enter') return false;
    doSignCode();
    return true;
  };
  keys.signcode = function (api) {
    api.add('enter', 'sign in', doSignCode);
    api.add('esc', 'back', signcodeEscape);
  };
  function doSignCode() {
    var s = cur();
    if (s.busy) return;
    if (!s.values.otp.trim()) { focusField(s, 'f-otp'); render(); return; }
    s.busy = true; s.err = null; render();
    var typed = s.values.otp, recovery = s.recovery || !/^\d{6}$/.test(typed.replace(/[\s-]/g, ''));
    BK.signIn(s.email, s.password, typed).then(function (state) {
      arrived(state);
      var ts = BK.user().twoStep;
      // A number only when it is time to act on it: after a recovery code, with two or fewer left.
      if (recovery && ts !== null && ts.recoveryCodesLeft <= 2) go({ name: 'tslow' });
    }, function (err) {
      s.busy = false;
      s.err = err.status === 429 ? 'Sign-in is paused for a minute after too many attempts.' : err.message;
      s.values.otp = ''; focusField(s, 'f-otp');
      render();
    });
  }
  function signcodeEscape() {
    var s = cur();
    if (s.busy) return;
    if (s.recovery) { switchCodeKind(); return; }
    var back = signinScreen(null);
    back.values.email = s.email;
    focusField(back, 'f-password');
    V.stack = [back];
    render();
  }
  acts['sc-submit'] = doSignCode;
  /** Between the app's 6-digit code and a recovery code, on sign-in's second step and when turning two-step sign-in off. */
  function switchCodeKind() {
    var s = cur();
    if (s.busy) return;
    s.recovery = !s.recovery; s.values.otp = ''; s.err = null;
    focusField(s, 'f-otp');
    render();
  }
  acts['code-switch'] = switchCodeKind;
  /** A code field for the app's 6-digit code or, switched, a recovery code (a full keyboard on phones). */
  function codeFieldHtml(recovery) {
    return recovery ? fieldHtml('otp', 'recovery code', { nocaps: true })
      : fieldHtml('otp', '6-digit code', { mode: 'numeric', ac: 'one-time-code' });
  }
  function codeSwitchHtml(s) {
    return '<button class="mact" data-act="code-switch">' + (s.recovery ? 'Use authenticator app' : 'Use a recovery code') + '</button>';
  }

  // ═════════ settings: the login itself ═════════
  function openSettings() { V.side = false; go({ name: 'settings' }); }
  acts['side-settings'] = openSettings;
  views.settings = function () {
    var u = BK.user();
    return '<section class="end"><p class="say">Settings</p>' +
      '<p class="go">Signed in as ' + esc(u.name) + ', ' + esc(u.email) + '.</p><div class="opts">' +
      optHtml('p', 'set-password', 'Change password', 'Signs out every other browser and desktop app.') +
      optHtml('e', 'set-profile', 'Name and sign-in email', 'Change the name or email you use to sign in.') +
      optHtml('t', 'set-twostep', 'Two-step sign-in · ' + (u.twoStep ? 'on' : 'off'), twoStepNote(u.twoStep)) + '</div></section>';
  };
  keys.settings = function (api) {
    api.add('p', 'password', openPasswordForm);
    api.add('e', 'name and email', openProfileForm, { pri: 2 });
    api.add('t', 'two-step', openTwoStep);
    api.sep();
    api.add('esc', 'back', back);
  };
  /** A form on the settings screens: its fields' values, where the caret is, and the sentence of a refusal. */
  function loginForm(name, values) { return { name: name, values: values, focus: 'f-' + Object.keys(values)[0], err: null, busy: false }; }
  function openPasswordForm() { go(loginForm('password', { current: '', next: '', again: '' })); }
  function openProfileForm() { var u = BK.user(); go(loginForm('profile', { name: u.name, email: u.email, current: '' })); }
  acts['set-password'] = openPasswordForm;
  acts['set-profile'] = openProfileForm;
  /** The tip under a form: the refusal, in ink, or nothing. */
  function tipHtml(s) { return '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>'; }
  views.password = function (s) {
    return '<section class="form g"><p class="say">Change password</p>' +
      '<p class="go">Other browsers and desktop apps will be signed out and will need the new password, while this one stays signed in.</p>' +
      fieldHtml('current', 'current password', { type: 'password', ac: 'current-password' }) +
      fieldHtml('next', 'new password, at least 8 characters', { type: 'password', ac: 'new-password' }) +
      fieldHtml('again', 'new password again', { type: 'password', ac: 'new-password' }) +
      tipHtml(s) + '<div class="bts">' + btnHtml('pw-submit', s.busy ? 'Changing' : 'Change password', s.busy) + '</div></section>';
  };
  views.profile = function (s) {
    return '<section class="form g"><p class="say">Name and sign-in email</p>' +
      '<p class="go">This is your reebooks login, not the name of your business or of a bank account.</p>' +
      fieldHtml('name', 'name', { ac: 'name' }) +
      fieldHtml('email', 'sign-in email', { mode: 'email', ac: 'username' }) +
      fieldHtml('current', 'current password', { type: 'password', ac: 'current-password' }) +
      tipHtml(s) + '<div class="bts">' + btnHtml('pf-submit', s.busy ? 'Saving' : 'Save', s.busy) + '</div></section>';
  };
  /** Enter moves on to the next field and submits from the last; esc goes back, but not while the form is on its way. */
  function settingsFieldKeys(order, submit) {
    return function (k, t, s) {
      if (k === 'Escape') { if (!s.busy) back(); return true; }
      if (k !== 'Enter') return false;
      if (s.busy) return true;
      return formNext(s, t, order(s), submit);
    };
  }
  /** The legend of a settings form: what enter does in the field with the caret, and esc. */
  function settingsFormKeys(order, last, submit) {
    return function (api, s) {
      var f = (s.focus || '').slice(2), o = order(s);
      api.add('enter', o.indexOf(f) === o.length - 1 ? last : 'next', submit);
      api.add('esc', 'back', function () { if (!s.busy) back(); });
    };
  }
  function pwOrder() { return ['current', 'next', 'again']; }
  function pfOrder() { return ['name', 'email', 'current']; }
  fieldKeys.password = settingsFieldKeys(pwOrder, changePassword);
  fieldKeys.profile = settingsFieldKeys(pfOrder, saveProfile);
  keys.password = settingsFormKeys(pwOrder, 'change password', changePassword);
  keys.profile = settingsFormKeys(pfOrder, 'save', saveProfile);
  /** Every field filled, or the caret goes to the first empty one. */
  function filled(s, order) {
    for (var i = 0; i < order.length; i++) {
      if (!s.values[order[i]].trim()) { focusField(s, 'f-' + order[i]); render(); return false; }
    }
    return true;
  }
  /** A refused change: the wrong current password clears that field; anything else is the server's own sentence. */
  function loginFormFailed(s, err) {
    s.busy = false;
    if (err.status === 403) { s.err = 'That is not your current password.'; s.values.current = ''; focusField(s, 'f-current'); }
    else if (err.status === 400 && s.name === 'profile') { s.err = 'That email address does not look right.'; focusField(s, 'f-email'); }
    else s.err = err.message;
    render();
  }
  function changePassword() {
    var s = cur();
    if (s.busy || !filled(s, pwOrder())) return;
    if (s.values.next.length < 8) {
      s.err = 'The new password needs at least 8 characters.'; focusField(s, 'f-next'); render(); return;
    }
    if (s.values.next !== s.values.again) {
      s.err = 'The two new passwords do not match, so try typing the second one again.'; s.values.again = ''; focusField(s, 'f-again'); render(); return;
    }
    s.busy = true; s.err = null; render();
    BK.changePassword(s.values.current, s.values.next).then(function (r) {
      swap({ name: 'pwchanged', signedOut: r.signedOut });
    }, function (err) { loginFormFailed(s, err); });
  }
  function saveProfile() {
    var s = cur();
    if (s.busy || !filled(s, pfOrder())) return;
    s.busy = true; s.err = null; render();
    BK.changeProfile(s.values.current, s.values.name.trim(), s.values.email.trim()).then(function () {
      swap({ name: 'saved' });
    }, function (err) { loginFormFailed(s, err); });
  }
  acts['pw-submit'] = changePassword;
  acts['pf-submit'] = saveProfile;
  views.pwchanged = function (s) {
    var n = s.signedOut;
    return endHtml('Password changed.', [n === 0 ? 'No other browsers or apps were signed out.'
      : n === 1 ? 'One other browser or app was signed out.' : n + ' other browsers or apps were signed out.'], 'enter');
  };
  views.saved = function () { return endHtml('Saved.', [], 'enter'); };
  function homeKeys(api) { api.add('enter', 'home', goHome, { keys: ['Enter', 'Escape'] }); }
  keys.pwchanged = homeKeys;
  keys.saved = homeKeys;

  // ── settings: two-step sign-in ──
  /** Settings' line under Two-step sign-in: a number only once it is time to get fresh recovery codes. */
  function twoStepNote(ts) {
    if (ts === null) return 'Ask for a code from an authenticator app when you sign in.';
    var n = ts.recoveryCodesLeft;
    return n > 2 ? 'Turn off the code from your authenticator app.'
      : n === 2 ? 'You have two recovery codes left before you need a fresh set.'
      : n === 1 ? 'You have one recovery code left before you need a fresh set.'
      : 'You have no recovery codes left and need a fresh set.';
  }
  /** The QR code an authenticator app scans: dark squares on white with the standard four-square margin, as an SVG. */
  function qrHtml(text) {
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount(), m = 4, size = n + 2 * m, d = '';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
    return '<div class="qr"><svg viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges" role="img" aria-label="QR code for your authenticator app">' +
      '<rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg></div>';
  }
  function openTwoStep() {
    if (BK.user().twoStep !== null) {
      var f = loginForm('tsoff', { current: '', otp: '' });
      f.recovery = false;
      go(f);
      return;
    }
    var s = { name: 'tssetup', secret: null, uri: null, err: null, showKey: false, copied: false, copyErr: null };
    go(s);
    twoStepSecret(s);
  }
  acts['set-twostep'] = openTwoStep;
  function twoStepSecret(s) {
    s.err = null; render();
    BK.twoStepSecret().then(function (r) {
      s.secret = r.secret; s.uri = r.uri;
      if (cur() === s) render();
    }, function (err) {
      s.err = err.message;
      if (cur() === s) render();
    });
  }
  views.tssetup = function (s) {
    if (s.err) return '<section class="end"><p class="say">Could not start setup.</p><p class="go">' + esc(s.err) + '</p></section>';
    if (s.secret === null) {
      return '<section class="end"><p class="say">Set up two-step sign-in</p><p class="go">Preparing a code for your authenticator app.</p></section>';
    }
    var body = s.showKey
      ? '<p class="go">Add this key in your authenticator app as a time-based code.</p>' +
        '<pre class="prompt tskey">' + esc(s.secret.match(/.{1,4}/g).join(' ')) + '</pre><p class="tip ink">' + esc(s.copyErr || '') + '</p>'
      : '<p class="go">Scan this with an authenticator app such as 1Password, Apple Passwords, Authy or Google Authenticator.</p>' + qrHtml(s.uri);
    return '<section class="form g"><p class="say">Set up two-step sign-in</p>' + body + '<div class="bts">' + btnHtml('ts-continue', 'Continue') +
      (s.showKey ? btnHtml('ts-copy', s.copied ? 'Copied' : 'Copy key') + btnHtml('ts-key', 'Show QR code') : btnHtml('ts-key', 'Show setup key')) +
      '</div></section>';
  };
  keys.tssetup = function (api, s) {
    if (s.err) api.add('r', 'try again', function () { twoStepSecret(s); });
    else if (s.secret !== null) {
      api.add('enter', 'continue', openTwoStepConfirm);
      if (s.showKey) api.add('c', s.copied ? 'copied' : 'copy key', copyTwoStepKey, { pri: 3 });
      api.add('k', s.showKey ? 'show qr code' : 'show setup key', toggleTwoStepKey, { pri: 2 });
    }
    api.sep();
    api.add('esc', 'back', back);
  };
  function toggleTwoStepKey() { var s = cur(); s.showKey = !s.showKey; s.copyErr = null; render(); }
  function copyTwoStepKey() {
    var s = cur();
    navigator.clipboard.writeText(s.secret).then(function () {
      s.copied = true; if (cur() === s) render();
    }, function (err) {
      s.copyErr = err.message; if (cur() === s) render();
    });
  }
  /** The setup screen stays under the confirmation, so esc goes back to the same secret. */
  function openTwoStepConfirm() { var f = loginForm('tsconfirm', { otp: '', current: '' }); f.setup = cur(); go(f); }
  acts['ts-continue'] = openTwoStepConfirm;
  acts['ts-key'] = toggleTwoStepKey;
  acts['ts-copy'] = copyTwoStepKey;
  views.tsconfirm = function (s) {
    return '<section class="form g"><p class="say">Confirm two-step sign-in</p>' +
      '<p class="go">Enter the 6-digit code from your authenticator app and your current reebooks password.</p>' +
      fieldHtml('otp', '6-digit code', { mode: 'numeric', ac: 'one-time-code' }) +
      fieldHtml('current', 'current password', { type: 'password', ac: 'current-password' }) +
      tipHtml(s) + '<div class="bts">' + btnHtml('tc-submit', s.busy ? 'Turning on' : 'Turn on two-step sign-in', s.busy) + '</div></section>';
  };
  function tcOrder() { return ['otp', 'current']; }
  fieldKeys.tsconfirm = settingsFieldKeys(tcOrder, turnOnTwoStep);
  keys.tsconfirm = settingsFormKeys(tcOrder, 'turn on two-step', turnOnTwoStep);
  acts['tc-submit'] = function () { turnOnTwoStep(); };
  /** A refused code or password on the two-step forms: the field at fault is cleared and focused. */
  function codeFormFailed(s, err, paused) {
    s.busy = false;
    if (err.status === 422) { s.err = err.message; s.values.otp = ''; focusField(s, 'f-otp'); }
    else if (err.status === 403) { s.err = 'That is not your current password.'; s.values.current = ''; focusField(s, 'f-current'); }
    else if (err.status === 429) s.err = paused;
    else s.err = err.message;
    render();
  }
  function turnOnTwoStep() {
    var s = cur();
    if (s.busy || !filled(s, tcOrder())) return;
    s.busy = true; s.err = null; render();
    BK.twoStepOn(s.values.current, s.setup.secret, s.values.otp).then(function (codes) {
      // The setup and its confirmation are done with: the codes take their place, and settings is under them.
      V.stack.splice(V.stack.length - 2, 2, { name: 'tscodes', codes: codes, copied: false, copyErr: null, downloaded: false, confirmLeave: false });
      render();
    }, function (err) { codeFormFailed(s, err, 'Confirmation is paused for a minute after too many attempts.'); });
  }
  views.tscodes = function (s) {
    var tip = s.confirmLeave ? 'These codes will not be shown again after you leave, so press enter again if you have written them down or saved them.' : (s.copyErr || '');
    var bts = s.confirmLeave ? btnHtml('ts-saved', 'Yes, I have saved them') + btnHtml('ts-stay', 'Stay here')
      : btnHtml('ts-copycodes', s.copied ? 'Copied' : 'Copy codes') + btnHtml('ts-download', s.downloaded ? 'Downloaded' : 'Download') + btnHtml('ts-saved', 'I have saved them');
    return '<section class="form g"><p class="say">Save your recovery codes</p>' +
      '<p class="go">Each of these ten codes lets you sign in once if you lose your authenticator app, and they are only shown now.</p>' +
      '<div class="prompt rcodes">' + s.codes.map(function (c) { return '<span>' + esc(c) + '</span>'; }).join('') + '</div>' +
      '<p class="tip ink">' + esc(tip) + '</p><div class="bts">' + bts + '</div></section>';
  };
  keys.tscodes = function (api, s) {
    // No esc here: these codes are shown once, and a stray Escape must not lose them.
    if (s.confirmLeave) {
      api.add('', 'saved these codes?', function () {}, { note: true, keys: [], pri: 5 });
      api.add('enter', 'yes, continue', codesSaved);
      api.add('esc', 'stay here', codesStay);
    } else {
      api.add('c', s.copied ? 'copied' : 'copy codes', copyCodes, { pri: 2 });
      api.add('d', s.downloaded ? 'downloaded' : 'download', downloadCodes, { pri: 2 });
      api.add('enter', 'i have saved them', codesSaved);
    }
  };
  function copyCodes() {
    var s = cur();
    navigator.clipboard.writeText(s.codes.join('\n')).then(function () {
      s.copied = true; s.copyErr = null; if (cur() === s) render();
    }, function (err) {
      s.copyErr = err.message; if (cur() === s) render();
    });
  }
  function downloadCodes() {
    var s = cur();
    var url = URL.createObjectURL(new Blob(['reebooks recovery codes (each code works once)\n\n' + s.codes.join('\n') + '\n'], { type: 'text/plain' }));
    var a = document.createElement('a');
    a.href = url; a.download = 'reebooks-recovery-codes.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    s.downloaded = true; render();
  }
  /** Leaving the codes: asked once more only when they were neither copied nor downloaded. */
  function codesSaved() {
    var s = cur();
    if (!s.confirmLeave && !s.copied && !s.downloaded) { s.confirmLeave = true; render(); return; }
    swap({ name: 'tson' });
  }
  function codesStay() { cur().confirmLeave = false; render(); }
  acts['ts-copycodes'] = copyCodes;
  acts['ts-download'] = downloadCodes;
  acts['ts-saved'] = codesSaved;
  acts['ts-stay'] = codesStay;
  views.tson = function () {
    return endHtml('Two-step sign-in is on.', ['The next time you sign in, reebooks will ask for a code from your authenticator app.'], 'enter');
  };
  keys.tson = homeKeys;
  views.tsoff = function (s) {
    return '<section class="form g"><p class="say">Turn off two-step sign-in</p>' +
      '<p class="go">After this, signing in will only ask for your email and password, and your saved recovery codes will stop working.</p>' +
      fieldHtml('current', 'current password', { type: 'password', ac: 'current-password' }) + codeFieldHtml(s.recovery) +
      tipHtml(s) + '<div class="bts">' + btnHtml('to-submit', s.busy ? 'Turning off' : 'Turn off two-step sign-in', s.busy) + codeSwitchHtml(s) + '</div></section>';
  };
  function toOrder() { return ['current', 'otp']; }
  fieldKeys.tsoff = settingsFieldKeys(toOrder, turnOffTwoStep);
  keys.tsoff = settingsFormKeys(toOrder, 'turn off two-step', turnOffTwoStep);
  acts['to-submit'] = function () { turnOffTwoStep(); };
  function turnOffTwoStep() {
    var s = cur();
    if (s.busy || !filled(s, toOrder())) return;
    s.busy = true; s.err = null; render();
    BK.twoStepOff(s.values.current, s.values.otp).then(function () {
      swap({ name: 'tsoffdone' });
    }, function (err) { codeFormFailed(s, err, 'Checking codes is paused for a minute after too many attempts.'); });
  }
  views.tsoffdone = function () { return endHtml('Two-step sign-in is off.', ['Signing in will only ask for your email and password.'], 'enter'); };
  keys.tsoffdone = homeKeys;
  views.tslow = function () {
    var n = BK.user().twoStep.recoveryCodesLeft;
    return '<section class="end"><p class="say">' + (n === 2 ? 'Two recovery codes left.' : n === 1 ? 'One recovery code left.' : 'No recovery codes left.') + '</p>' +
      '<p class="go">' + (n === 0 ? 'That was your last recovery code, so turn two-step sign-in off and back on in settings with your authenticator app to get a fresh set of ten.'
        : 'Turn two-step sign-in off and back on in settings when you have a moment to get a fresh set of ten.') + '</p>' +
      '<div class="opts">' + optHtml(',', 'side-settings', 'Open settings', 'Turn two-step sign-in off and back on for new codes.') + '</div>' +
      '<p class="go">Press ' + keyBtn('enter', 'home') + ' to go home.</p></section>';
  };
  keys.tslow = function (api) {
    homeKeys(api);
    api.add(',', 'settings', openSettings);
  };

  // ═════════ home ═════════
  function setupDone() { return BK.accounts().some(function (a) { return a.lines > 0; }); }
  /** Grid layout and pages for n squares on home or when moving a line (reemail's). */
  function gridLayout(n, pageIdx) {
    var r = rem(), room = window.innerWidth - (window.innerWidth <= 720 ? 2 : 4) * r, gap = .8 * r;
    var fits = function (c, min) { return (room - (c - 1) * gap) / c >= min * r; };
    var maxCols = 6;
    if (fits(7, 8.5)) maxCols = 7;
    while (maxCols > 2 && !fits(maxCols, 6.4)) maxCols--;
    var availH = Math.max(8 * r, window.innerHeight - 21.5 * r);
    var maxRows = Math.max(1, Math.floor((availH + gap) / (4.3 * r + gap)));
    var perPage = Math.max(2, maxCols * maxRows);
    var total = Math.max(1, Math.ceil(n / perPage));
    var page = clamp(pageIdx || 0, 0, total - 1);
    var start = page * perPage;
    var count = Math.min(n - start, perPage);
    var cols;
    if (count <= 5 && fits(count, 6.4)) cols = Math.max(1, count);
    else if (count === 6 && fits(6, 10)) cols = 6;
    else {
      var rows = Math.max(2, Math.ceil(count / maxCols));
      cols = Math.min(maxCols, Math.ceil(count / rows));
      while (cols > 2 && !fits(cols, 6.4)) cols--;
    }
    return { style: '--cols:' + cols + ';--rows:' + Math.max(1, Math.ceil(count / cols)), page: page, total: total, start: start, end: start + count };
  }
  function folioBtns(prevAct, nextAct, page, total) {
    return total > 1 ? '<div class="folio"><button class="tn" data-act="' + prevAct + '"' + (page === 0 ? ' disabled' : '') + '>back</button>' +
      '<span class="pn">' + (page + 1) + ' / ' + total + '</span>' +
      '<button class="tn" data-act="' + nextAct + '"' + (page >= total - 1 ? ' disabled' : '') + '>next</button></div>' : '';
  }
  views.home = function (s) {
    if (!setupDone()) return welcomeHtml();
    var a = BK.account(), c = BK.counts(), typed = codeOf(s);
    var say, go;
    if (a.toSort > 0) {
      say = a.toSort + ' still to sort.';
      // While a code is typed, enter opens that account (the key strip says so), so the line about sorting stands down;
      // the space keeps the squares from jumping up.
      go = typed ? '&nbsp;' : 'Press ' + keyBtn('enter', 'sort') + ' to sort ' + (a.toSort === 1 ? 'it' : 'them') + '.';
    } else if (a.lines > 0) {
      say = 'All sorted.';
      go = 'Every transaction in ' + esc(a.name) + ' has a place.';
    } else {
      say = 'Nothing in ' + a.name + ' yet.';
      go = a.feed === null
        ? 'Press ' + keyBtn('i', 'import') + ' to import a CommBank CSV, or open bank accounts to bring in your accountant\'s history.'
        : a.feed.lastError !== null ? 'Could not sync ' + esc(a.name) + '. Open bank accounts to check the connection.'
          : 'Waiting for the first sync from ' + esc(a.name) + '.';
    }
    var used = BK.buckets().filter(function (b) { return b.lines > 0; });
    var html;
    if (!used.length) {
      s.hp = { page: 0, total: 1 };
      var card = BK.chart().length
        ? '<div class="lbl">accounts in use</div><p class="nb-t">No accounts used yet.</p>' +
          '<p class="nb-s">Each account you sort a transaction into appears here as a coloured square, and you can press ' + keyBtn('/', 'pk-all') + ' to look through all of your codes.</p>'
        : '<div class="lbl">chart of accounts</div><p class="nb-t">No chart of accounts yet.</p>' +
          '<p class="nb-s">Import your accountant\'s ChartOfAccounts.csv file before sorting so reebooks has your account codes.</p>' +
          '<div class="bts" style="margin-top:.3rem">' + btnHtml('w-chart', 'c · Import chart of accounts') + '</div>';
      html = '<section class="home"><p class="say">' + esc(say) + '</p><p class="go">' + go + '</p>' +
        '<div class="home-row"><div class="no-bkts">' + card + '</div></div>';
    } else {
      // While a code is typed, the squares are the accounts in use it starts, in chart order; otherwise all of them, in the owner's order.
      var shown = typed ? codeMatches(homeAccounts(), typed).all.map(function (x) { return bucketOfOrNull(x.id); }) : used;
      var lay = gridLayout(Math.max(1, shown.length), s.homePage);
      s.homePage = lay.page;
      s.hp = { page: lay.page, total: lay.total };
      html = '<section class="home" style="' + lay.style + '"><p class="say">' + esc(say) + '</p><p class="go">' + go + '</p>' +
        (typed ? '<p class="hfilter"><span class="lbl">open by code</span><b>' + esc(typed) + '</b>' +
          '<button class="cb-x" data-act="pk-clear" title="Clear (esc)">×</button></p>' : '') +
        (typed && !shown.length
          ? '<p class="go hmiss">No account in use starts with ' + esc(typed) + '. Press ' + keyBtn('/', 'pk-all') + ' to look through the whole chart.</p>'
          : '<div class="sqs' + (typed ? ' typing' : '') + '"' + (typed ? '' : ' data-sortable="buckets"') + '>' + shown.slice(lay.start, lay.end).map(function (b) {
            return sqHtml(b, { act: 'bucket', drag: !typed });
          }).join('') + '</div>' + folioBtns('home-prev', 'home-next', lay.page, lay.total));
    }
    if (c.filedByRulesUnseen > 0) html += '<p class="wline">' + c.filedByRulesUnseen + ' filed by your rules since you last looked. ' + keyBtn('f', 'filed') + '</p>';
    if (c.notSure > 0) html += '<p class="wline">' + c.notSure + ' in Not sure. ' + keyBtn('u', 'notsure') + '</p>';
    return html + '</section>';
  };
  /** The accounts with a square on home that a code can open: in use and coded, in chart order. */
  function homeAccounts() { return codedAccounts().filter(inUse); }
  function homeTurn(d) { var s = cur(); s.homePage = clamp((s.homePage || 0) + d, 0, s.hp.total - 1); render(); }
  acts['home-prev'] = function () { homeTurn(-1); };
  acts['home-next'] = function () { homeTurn(1); };
  acts.sort = function () { startSort(); };
  acts.bucket = function (id) { openBucket(id); };
  acts.filed = function () { go({ name: 'filed', sel: 0 }); };
  acts.notsure = function () { go({ name: 'notsure', sel: 0 }); };
  acts.import = function () { startCsvImport(BK.account().id); };
  PK.home = {
    list: homeAccounts,
    pick: function (c) { var s = cur(); s.values.code = ''; s.csel = null; openBucket(bucketOfOrNull(c.id).id); },
    verb: 'open', mode: 'home'
  };
  keys.home = function (api, s) {
    var add = api.add, phone = window.innerWidth <= 720;
    if (!setupDone()) { welcomeKeys(api); return; }
    if (codeOf(s) !== '') { pkTypingKeys(api, s); return; }
    var a = BK.account(), c = BK.counts(), n = homeAccounts().length;
    if (a.toSort > 0) add('enter', 'sort', startSort);
    if (a.lines === 0 && a.feed === null) add('i', 'import csv', acts.import);
    if (!BK.chart().length) add('c', 'import chart', acts['w-chart']);
    api.sep();
    if (n) { add('0–9', 'open by code', function () {}, { keys: [], pri: 1 }); pkCharKeys(api, s, '0123456789'); }
    if (BK.chart().length) add('/', 'all codes', function () { pkAll(s); }, { pri: phone ? 0 : 1 });
    txsKeys(api, phone ? 0 : 1);
    if (s.hp) pageKeys(api, s.hp, homeTurn);
    api.sep();
    if (c.filedByRulesUnseen > 0) add('f', 'filed by rules', acts.filed, { pri: 1 });
    if (c.notSure > 0) add('u', 'not sure', acts.notsure, { pri: 1 });
    add('r', 'rules', function () { go({ name: 'rules', sel: 0 }); }, { pri: 3 });
    add('g', 'gst', function () { go({ name: 'gst', year: fyOf(today()) }); }, { pri: 4 });
    add('e', 'export', function () { go(exportScreen()); }, { pri: 4 });
    api.sep();
    add('a', 'accounts', function () { toggleSide(true); }, { pri: 4 });
  };
  tops.home = function () { return ''; };

  // ── the first run: three pieces, once, then it is gone for good ──
  function welcomeHtml() {
    var chart = BK.chart(), accts = BK.accounts();
    return '<section class="end"><p class="say">Welcome to reebooks.</p>' +
      '<p class="go">Set up these three pieces once, and you are ready to sort.</p><div class="opts">' +
      optHtml('c', 'w-chart', 'Import your chart of accounts', chart.length ? 'Done · ' + plural(chart.length, 'account', 'accounts') : 'The ChartOfAccounts.csv file from Xero, so reebooks has your account codes.') +
      optHtml('a', 'w-account', 'Add a bank account', accts.length ? 'Done · ' + accts.map(function (x) { return x.name; }).join(', ') : 'CommBank CSV or a practice bank feed.') +
      optHtml('i', 'w-bring', 'Bring in transactions', !accts.length ? 'Available once you add a bank account.' : 'Your accountant\'s history if you have it, then a bank CSV.', { off: !accts.length }) +
      '</div></section>';
  }
  acts['w-chart'] = function () { go(chartScreen()); };
  acts['w-account'] = function () { go({ name: 'addacct' }); };
  acts['w-bring'] = function () { if (BK.accounts().length) go({ name: 'bringin' }); };
  function welcomeKeys(api) {
    var add = api.add;
    add('c', 'chart', acts['w-chart']);
    add('a', 'add bank account', acts['w-account']);
    if (BK.accounts().length) add('i', 'bring in', acts['w-bring']);
  }

  // ═════════ the code picker: typing an account's code (sorting, moving a line, home) ═════════
  // Digits (and, once a code is begun, letters and spaces) go to what was typed. The codes it starts are listed in chart
  // order and nothing is chosen by typing alone: enter confirms the account whose code is exactly what was typed (the
  // owner, 2026-12-10: "Enter to confirm once the last number is typed"), or the row the owner moved to.
  // PK[screen name] = { list() the accounts typing chooses from, pick(account), verb for enter, mode for / search }.
  /** What was typed on a screen, kept in its values (the code field on a phone is the same text). */
  function codeOf(s) {
    if (!s.values) s.values = {};
    if (s.values.code === undefined) s.values.code = '';
    return s.values.code;
  }
  function pkType(s, ch) {
    s.values.code = codeOf(s) + ch;
    s.csel = null;
    render();
  }
  function pkBack(s) { s.values.code = codeOf(s).slice(0, -1); s.csel = null; render(); }
  function pkClear(s) { s.values.code = ''; s.csel = null; render(); }
  /**
   * The accounts listed under the code bar: the ones what was typed fits, in chart order; before anything is typed,
   * the most used accounts where the screen lists them (PK[..].rest), and none elsewhere.
   */
  function pkShown(s) {
    var o = PK[s.name];
    if (codeOf(s) === '') return { all: o.rest ? mostUsed() : [], exact: null, complete: false };
    return codeMatches(o.list(), codeOf(s));
  }
  /**
   * The row lit up in its account's colour, which is the one enter takes: the row moved to, else the account whose
   * code is exactly what was typed (so the colour shows as the last character goes in); null when neither.
   */
  function pkSel(s, m) {
    if (s.csel !== null && s.csel !== undefined && m.all[s.csel]) return s.csel;
    return m.exact ? m.all.indexOf(m.exact) : null;
  }
  function pkMove(s, d) {
    var m = pkShown(s), n = m.all.length, at = pkSel(s, m);
    if (!n) return;
    s.csel = at === null ? (d > 0 ? 0 : n - 1) : clamp(at + d, 0, n - 1);
    render();
  }
  /** What enter picks: the row lit up; null when there is none. */
  function pkTarget(s) {
    var m = pkShown(s), at = pkSel(s, m);
    return at === null ? null : m.all[at];
  }
  function pkEnter(s) { var c = pkTarget(s); if (c) PK[s.name].pick(c); }
  function pkAll(s) { go(searchScreen(PK[s.name].mode, s)); }
  acts['pk-pick'] = function (id) { PK[cur().name].pick(BK.chartAccount(id)); };
  acts['pk-all'] = function () { pkAll(cur()); };
  acts['pk-clear'] = function () { pkClear(cur()); };
  acts['pk-back'] = function () { pkBack(cur()); };
  acts['pk-enter'] = function () { pkEnter(cur()); };
  /** Keys that type into the code, working but not listed (the bar on screen shows what they do). */
  function pkCharKeys(api, s, chars) {
    chars.split('').forEach(function (ch) { api.add(ch, 'type', function () { pkType(s, ch); }, { hide: true, hiddenWorks: true }); });
  }
  /** The picker's keys at rest: digits begin a code, / opens every code. On a phone the key 0–9 puts the caret in the code field. */
  function pkRestKeys(api, s) {
    var phone = window.innerWidth <= 720;
    api.add('0–9', 'type a code', function () { var el = $('f-code'); if (el && el.offsetParent) el.focus(); }, { keys: [], pri: phone ? 6 : 0 });
    pkCharKeys(api, s, '0123456789');
    api.add('/', 'all codes', function () { pkAll(s); }, { pri: phone ? 5 : 0 });
    // The most used accounts, where they are listed: the arrows move to one and enter takes the one moved to.
    var o = PK[s.name], target = pkTarget(s);
    if (pkShown(s).all.length) {
      if (target) api.add('enter', o.verb + ' ' + target.code, function () { pkEnter(s); });
      api.add('↓', 'next', function () { pkMove(s, 1); }, { keys: ['ArrowDown'], set: 'most used', repeat: true, pri: 3 });
      api.add('↑', 'previous', function () { pkMove(s, -1); }, { keys: ['ArrowUp'], set: 'most used', repeat: true, pri: 3 });
    }
  }
  /** The picker's keys while a code is typed: every letter, digit and space goes to the code. */
  function pkTypingKeys(api, s) {
    var o = PK[s.name], m = codeMatches(o.list(), codeOf(s)), target = pkTarget(s);
    if (target) api.add('enter', o.verb + ' ' + target.code, function () { pkEnter(s); });
    if (m.all.length) {
      api.add('↓', 'next', function () { pkMove(s, 1); }, { keys: ['ArrowDown'], set: 'choose', repeat: true, pri: 1 });
      api.add('↑', 'previous', function () { pkMove(s, -1); }, { keys: ['ArrowUp'], set: 'choose', repeat: true, pri: 1 });
    }
    api.add(DEL, 'back', function () { pkBack(s); }, { keys: KEYS.bksp, pri: m.all.length ? 1 : 0 });
    api.add('esc', 'clear', function () { pkClear(s); });
    api.sep();
    api.add('/', 'all codes', function () { pkAll(s); }, { pri: m.all.length ? 2 : 1 });
    pkCharKeys(api, s, 'abcdefghijklmnopqrstuvwxyz0123456789 ');
  }
  /** Keys in the code field on a phone (the field types the code itself). */
  function pkFieldKey(k, el, s) {
    if (k === 'Enter') { pkEnter(s); return true; }
    if (k === 'ArrowDown' || k === 'ArrowUp') { pkMove(s, k === 'ArrowDown' ? 1 : -1); return true; }
    if (k === '/') { el.blur(); s.focus = 'none'; pkAll(s); return true; }
    if (k === 'Escape') {
      if (codeOf(s) !== '') { pkClear(s); return true; }
      s.focus = 'none'; el.blur(); render();
      return true;
    }
    return false;
  }
  /** Typing in the code field on a phone: the same as typing the keys. */
  function pkTyped(s) {
    s.csel = null;
    render();
  }
  /**
   * The code bar under a transaction: what was typed (or a prompt), how many codes it fits, a way to clear it, and the
   * way to every code. On a phone it is a real field that brings up the number keypad when tapped. extra: buttons
   * beside "All codes".
   */
  function codebarHtml(s, m, extra) {
    var typed = codeOf(s), right = '';
    if (typed !== '') {
      // A whole code waits for enter; when another code goes on from it (662 and 662A), typing on is offered too.
      right = m.exact
        ? '<span class="cb-n">' + keyBtn('enter', 'pk-enter') + esc(m.exact.code) + (m.complete ? '' : ' · or keep typing') + '</span>'
        : '<span class="cb-n">' + esc(plural(m.all.length, 'code', 'codes')) + '</span>';
      right += '<button class="cb-x" data-act="pk-clear" title="Clear (esc)">×</button>';
    }
    return '<div class="codebar' + (typed ? ' typing' : '') + '"><span class="cb-l">' +
      (typed ? '<span class="cb-t">' + esc(typed) + '</span><span class="cb-cur"></span>' : '<span class="lbl">code</span><span class="cb-p">Type a code</span>') +
      '</span><input id="f-code" class="cb-in" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="Type a code" aria-label="Account code">' +
      right + (extra || '') + '<button class="cb-all" data-act="pk-all"><b>/</b><span>All codes</span></button></div>';
  }
  /**
   * The accounts what was typed fits, in chart order, as rows to click: the typed part of each code in grey and the
   * rest in bold, so the next digit stands out. o.here: the account the line is in now; o.gst: show each account's
   * default GST.
   */
  function candsHtml(s, m, o) {
    var typed = codeOf(s);
    if (!m.all.length) {
      return '<div class="cands-none"><p>No account code starts with ' + esc(typed) + '.</p>' +
        '<p>Press ' + keyBtn(DEL, 'pk-back') + ' to step back, ' + keyBtn('esc', 'pk-clear') + ' to clear, or ' + keyBtn('/', 'pk-all') + ' to search by name.</p></div>';
    }
    var n = m.all.length, cols = n <= 8 ? 1 : n <= 18 || window.innerWidth < 1100 ? 2 : 3;
    // The codes take the width of the longest, so the names start in one line.
    var cw = m.all.reduce(function (w, c) { return Math.max(w, c.code.length); }, 0), at = pkSel(s, m);
    return (o.lead ? '<p class="lbl cands-rest">' + esc(o.lead) + '</p>' : n > 18 ? '<p class="cands-lead">' + n + ' codes · type another digit to narrow</p>' : '') +
      '<div class="cands k' + cols + (n > 18 ? ' dense' : n > 8 ? ' mid' : '') + '" style="--cw:' + cw + 'ch">' + m.all.map(function (c, i) {
        var b = bucketOfOrNull(c.id), parts = codeSplit(c.code, typed), whole = c === m.exact;
        var right = o.here === c.id ? 'it is here now' : [whole ? 'enter' : '', o.gst ? (c.defaultGst === 'gst' ? 'GST' : 'no GST') : ''].filter(Boolean).join(' · ');
        return '<button class="cand' + (b ? ' u' : '') + (at === i ? ' on' : '') + '"' + (b ? ' style="--h:' + b.hue + '"' : '') + ' data-act="pk-pick" data-arg="' + esc(c.id) + '">' +
          '<span class="cw">' + (b ? swHtml(b) : '') + '</span>' +
          '<span class="cc">' + (whole ? '<b>' + esc(c.code) + '</b>' : '<span class="cp">' + esc(parts[0]) + '</span><b>' + esc(parts[1]) + '</b>') + '</span>' +
          '<span class="cn">' + esc(c.name) + '</span><span class="cg">' + esc(right) + '</span></button>';
      }).join('') + '</div>';
  }
  views.bringin = function () {
    var a = BK.account();
    return '<section class="end"><p class="say">Bring in transactions</p>' +
      '<p class="go">If you are starting part way through a year, bring in your accountant\'s history first, so your own sorting starts the day after it ends.</p><div class="opts">' +
      optHtml('h', 'b-ledger', 'Your accountant\'s history', 'The Account Transactions report from Xero (.xlsx).') +
      (a.feed === null ? optHtml('i', 'b-csv', 'A CommBank CSV', 'For ' + a.name + '.') : optHtml('s', 'b-sync', 'Sync ' + a.name + ' now', 'From its practice bank feed.')) +
      '</div></section>';
  };
  acts['b-ledger'] = function () { go(ledgerScreen()); };
  acts['b-csv'] = function () { startCsvImport(BK.account().id); };
  acts['b-sync'] = function () { syncNow(BK.account().id); };
  keys.bringin = function (api) {
    var a = BK.account();
    api.add('h', 'history', acts['b-ledger']);
    if (a.feed === null) api.add('i', 'commbank csv', acts['b-csv']); else api.add('s', 'sync now', acts['b-sync']);
    api.sep();
    api.add('esc', 'back', back);
  };

  // ═════════ sorting one transaction ═════════
  function startSort(pin) {
    var a = BK.account();
    go({ name: 'sort', acctId: a.id, pin: pin || null, did: 0, curId: null, hold: null });
  }
  /** The line on show: the one undo brought back (while it is still to sort), else the next from the server. */
  function sortLine(s) {
    if (s.pin) {
      var p = want('tx:' + s.pin, get('/api/transactions/' + encodeURIComponent(s.pin)));
      if (!p.ok && !p.err) return { wait: true };
      if (p.ok && p.fresh && p.data.status === 'new' && p.data.bankAccountId === s.acctId) return { t: p.data, left: BK.accountById(s.acctId).toSort };
      if (p.ok && !p.fresh) return { wait: true };
      s.pin = null;
    }
    var n = want('next:' + s.acctId, get('/api/bank-accounts/' + encodeURIComponent(s.acctId) + '/next'));
    if (n.err) return { err: n.err };
    if (!n.ok || !n.fresh) return { wait: true };
    return { t: n.data.transaction, left: n.data.left };
  }
  /**
   * Everything about the line on show that belongs to this one visit: GST chosen, the open step, uploads. A code typed
   * while the line before was being filed belongs to this line, so it carries over (and is acted on once this line is
   * on show); so does the caret in the code field on a phone, so the keypad stays up from one line to the next.
   */
  function freshLine(s, t) {
    var code = s.values ? codeOf(s) : '';
    s.curId = t.id;
    s.gst = null; s.step = 'pick'; s.uploads = []; s.values = { custom: '', note: t.note, question: '', code: code }; s.err = null; s.csel = null;
    s.focus = s.focus === 'f-code' ? 'f-code' : 'none';
  }
  views.sort = function (s) {
    var L = sortLine(s);
    // The colour hold lasts its moment, and until the server has filed the line and sent the next one, so the page
    // never shows the line just filed as if it were still to sort.
    if (s.hold && s.hold.done && s.hold.sent && !L.wait) s.hold = null;
    if (s.hold) L = { t: s.hold.t, left: s.hold.left };
    if (L.err) return errHtml('Could not load the next transaction.', L.err);
    if (L.wait) return waitHtml();
    var a = BK.accountById(s.acctId);
    if (!L.t) {
      s.curId = null; s.values = null; s.t = null;
      return s.did > 0
        ? endHtml('All sorted.', ['Every transaction in ' + esc(a.name) + ' has a place.'], 'enter')
        : endHtml('Nothing to sort.', ['Every transaction in ' + esc(a.name) + ' is already sorted.'], 'enter');
    }
    var t = L.t;
    if (s.curId !== t.id) freshLine(s, t);
    s.left = L.left;
    s.t = t;
    var detail = t.attachmentCount > 0 ? want('tx:' + t.id, get('/api/transactions/' + encodeURIComponent(t.id))) : null;
    return '<section class="sorter"><div class="upper"><div class="card-t">' + cardHtml(s, t, detail) + '</div></div>' +
      '<div class="slot">' + slotHtml(s, t) + '</div></section>';
  };
  function cardHtml(s, t, detail) {
    var h = '<div class="mrow"><span class="l">' + stampHtml(t.amount) + (t.kickedAt !== null ? '<span class="ktag">left for later</span>' : '') + '</span>' +
      '<span class="when">' + esc(dShort(t.date)) + '</span></div>' +
      '<div class="amt">' + esc(money(t.amount)) + '</div>' +
      '<div class="desc">' + esc(t.description) + '</div>';
    h += gstStripHtml(s, t);
    if (s.step === 'note') {
      h += '<div class="fline"><span class="lbl">note</span><input id="f-note" maxlength="5000" placeholder="Add a note for this transaction" autocomplete="off"></div>';
    } else if (t.note) {
      h += '<p class="notep">Note: ' + esc(t.note) + '<button class="mact" data-act="s-note">edit</button></p>';
    }
    h += attChipsHtml(s, detail);
    h += '<div class="phone-acts"><button data-act="s-note">Note</button><button data-act="s-attach">Attach' + (t.attachmentCount ? ' (' + t.attachmentCount + ')' : '') + '</button>' +
      '<button data-act="s-unsure">Not sure</button>' + (s.left > 1 ? '<button data-act="s-later">Later</button>' : '') + '</div>';
    return h;
  }
  function gstStripHtml(s, t) {
    var one = money(gstOf(t.amount));
    if (s.step === 'custom') {
      return '<div class="gstrip"><span class="lbl">custom gst</span><span class="gcustom"><span class="cur">$</span>' +
        '<input id="f-custom" inputmode="decimal" placeholder="0.00" autocomplete="off" aria-label="Custom GST in dollars"></span>' +
        '<span class="ftip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || 'Type the GST dollar amount from the invoice, up to ' + moneyAbs(t.amount) + '.') + '</span></div>';
    }
    if (!codedAccounts().length) return '';   // nothing can be filed without a chart, so there is no GST to choose yet
    var g = s.gst, st;
    if (g === null) st = '<span class="gst-st">GST · from account</span>';
    else if (g.kind === 'gst') st = '<span class="gst-st set">GST · ' + esc(one) + '</span>';
    else if (g.kind === 'none') st = '<span class="gst-st set">No GST · $0.00</span>';
    else st = '<span class="gst-st set">Custom GST · ' + esc(money(g.cents)) + '</span>';
    var b = function (k, act, label) { return '<button class="gbtn" data-act="' + act + '"><b>' + k + '</b>' + esc(label) + '</button>'; };
    return '<div class="gstrip">' + st +
      b('g', 's-gst', g && g.kind === 'gst' ? 'use account default' : 'GST (' + one + ')') +
      b('n', 's-nogst', g && g.kind === 'none' ? 'use account default' : 'No GST') +
      b('c', 's-custom', g && g.kind === 'custom' ? 'edit' : 'Custom') +
      (g && g.kind === 'custom' ? '<button class="gbtn" data-act="s-gstreset">reset</button>' : '') + '</div>';
  }
  /** The files on a line: those it has (from its detail), then the ones going up now. */
  function attChipsHtml(s, detail) {
    var done = detail && detail.ok ? detail.data.attachments : [];
    var chips = done.map(function (f) {
      return '<span class="c-att"><span class="an">' + esc(f.name) + '</span><span class="ast">' + esc(fmtSize(f.size)) + '</span>' +
        '<button class="cx" data-act="att-del" data-arg="' + esc(f.id) + '" title="Remove ' + esc(f.name) + '">×</button></span>';
    }).concat((s.uploads || []).map(function (u, i) {
      return '<span class="c-att' + (u.err ? ' err' : '') + '"><span class="an">' + esc(u.name) + '</span><span class="ast">' +
        esc(u.err ? 'failed' : 'uploading ' + u.pct + '%') + '</span>' + (u.err ? '<button class="cx" data-act="up-drop" data-arg="' + i + '" title="Forget this file">×</button>' : '') + '</span>';
    }));
    var errs = (s.uploads || []).filter(function (u) { return u.err; }).map(function (u) {
      return '<p class="ftip ink">Could not upload ' + esc(u.name) + ': ' + esc(u.err) + '</p>';
    }).join('');
    return chips.length ? '<div class="c-atts">' + chips.join('') + '</div>' + errs : '';
  }
  function slotHtml(s, t) {
    if (s.step === 'unsure') {
      return '<div class="ask"><p class="say">Put in Not sure</p>' +
        '<label><span class="lbl">question for your accountant · optional</span><input class="fld" id="f-question" maxlength="2000" placeholder="For example, is this stock or equipment?" autocomplete="off"></label>' +
        '<p class="tip go">Leave this blank if you just want to come back to it later.</p></div>';
    }
    if (!codedAccounts().length) {
      return '<div class="no-bkts-bar">No chart of accounts yet, so there are no codes to sort into. Press ' + keyBtn('i', 's-chart') +
        ' to import your accountant\'s ChartOfAccounts.csv, or press u to put this line in Not sure.</div>';
    }
    if (s.hold && s.hold.accountId) {
      // The moment of filing: the code bar (already the next line's) and the one account the line is going to.
      var c = BK.chartAccount(s.hold.accountId), b = bucketOfOrNull(c.id);
      return codebarHtml(s, codeMatches(codedAccounts(), codeOf(s))) +
        '<div class="cands k1"><span class="cand filed"><span class="cw">' + (b ? swHtml(b) : '') + '</span><span class="cc"><b>' + esc(c.code) + '</b></span>' +
        '<span class="cn">' + esc(c.name) + '</span><span class="cg"></span></span></div>';
    }
    if (s.hold) return codebarHtml(s, codeMatches(codedAccounts(), codeOf(s)));
    var m = pkShown(s), rest = codeOf(s) === '';
    // Before a code is typed: the most used accounts, when any account has been used. While typing: what it fits.
    if (rest) return codebarHtml(s, m) + (m.all.length ? candsHtml(s, m, { here: null, gst: s.gst === null, lead: 'most used' }) : '');
    return codebarHtml(s, m) + candsHtml(s, m, { here: null, gst: s.gst === null });
  }
  tops.sort = function (s) { return s.t && s.left ? (s.left === 1 ? 'last one' : s.left + ' left') : ''; };
  function sortPlace(s, t) { return { screen: 'sort', acct: s.acctId, tx: t.id }; }
  /** File the line on show under a chart account (the server makes the account's bucket the first time). */
  function fileIt(accountId) {
    var s = cur(), t = s.t, c = BK.chartAccount(accountId);
    if (!t || s.hold) return;
    var hold = { accountId: c.id, t: t, left: s.left, timer: null, done: false, sent: false };
    s.hold = hold;
    s.did++;
    s.pin = null;
    s.values.code = '';
    s.csel = null;
    hold.timer = setTimeout(function () { hold.done = true; render(); drainKeys(); }, REDUCED_MOTION.matches ? 0 : HOLD_MS);
    render();
    step('Filed ' + tagOf(t) + ' in ' + acctLabel(c), sortPlace(s, t), [{ type: 'sort', transactionId: t.id, chartAccountId: c.id, gst: s.gst }]).then(function () {
      hold.sent = true;
      render();
      drainKeys();
    }, function () {
      s.did--;
      clearTimeout(hold.timer);
      if (s.hold === hold) s.hold = null;
      render();
    });
  }
  /** A key pressed during the hold ends its moment at once; the key then runs on the next line. */
  function cancelHold(s) {
    if (!s.hold || s.hold.done) return;
    clearTimeout(s.hold.timer);
    s.hold.done = true;
    render();
  }
  function setGstChoice(kind) {
    var s = cur();
    s.gst = s.gst && s.gst.kind === kind ? null : { kind: kind };
    render();
  }
  acts['s-gst'] = function () { setGstChoice('gst'); };
  acts['s-nogst'] = function () { setGstChoice('none'); };
  acts['s-custom'] = function () {
    var s = cur();
    s.step = 'custom';
    s.values.custom = s.gst && s.gst.kind === 'custom' ? money(s.gst.cents).replace(/^\$/, '') : '';
    s.err = null;
    focusField(s, 'f-custom');
    render();
  };
  acts['s-gstreset'] = function () { cur().gst = null; render(); };
  /** The custom GST typed for a line of amount: cents, or a sentence saying what is wanted. */
  function customGst(text, amount) {
    var c = parseDollars(text);
    if (c === null) return { err: 'Enter an amount like 184.50.' };
    if (c <= 0) return { err: 'Custom GST has to be more than $0.00, or press n for No GST.' };
    if (c > Math.abs(amount)) return { err: 'Custom GST cannot be more than ' + moneyAbs(amount) + '.' };
    return { cents: c };
  }
  acts['s-note'] = function () { var s = cur(); s.step = 'note'; s.values.note = s.t.note; focusField(s, 'f-note'); render(); };
  acts['s-unsure'] = function () { var s = cur(); s.step = 'unsure'; s.values.question = ''; focusField(s, 'f-question'); render(); };
  acts['s-later'] = function () {
    var s = cur(), t = s.t;
    if (!t || s.left <= 1) return;
    s.pin = null;
    keepUntilSent(s, t, step('Left for later: ' + tagOf(t), sortPlace(s, t), [{ type: 'kick', transactionId: t.id }]));
  };
  /** The line stays on show (with no colour) until the server has the step and has sent the next line. */
  function keepUntilSent(s, t, p) {
    var hold = { accountId: null, t: t, left: s.left, timer: null, done: true, sent: false };
    s.hold = hold;
    p.then(function () { hold.sent = true; render(); drainKeys(); }, function () { if (s.hold === hold) s.hold = null; render(); });
  }
  /** Files go to the line on show when they are chosen (a key pressed while the last step was on its way means the next line). */
  acts['s-attach'] = function () {
    chooseFiles(true, '', function (files) {
      var s = cur();
      if (s.name !== 'sort' || !s.t || s.hold) { V.err = 'The files were not attached, because the line they were for has moved on. Press f again.'; render(); return; }
      uploadTo(s, s.t, files);
    });
  };
  /** Importing the chart from here comes straight back to this line once it is in. */
  acts['s-chart'] = function () { var sc = chartScreen(); sc.from = 'sort'; go(sc); };
  typed.sort = function (s, field) { if (field === 'code') pkTyped(s); };
  fieldKeys.sort = function (k, el, s) {
    var t = s.t;
    if (el.id === 'f-code') return pkFieldKey(k, el, s);
    if (k === 'Escape') { s.step = 'pick'; s.err = null; s.focus = 'none'; el.blur(); render(); return true; }
    if (k !== 'Enter') return false;
    if (s.step === 'custom') {
      var text = s.values.custom.trim();
      if (text === '') { s.gst = null; s.step = 'pick'; s.focus = 'none'; render(); return true; }
      var c = customGst(text, t.amount);
      if (c.err) { s.err = c.err; render(); return true; }
      s.gst = { kind: 'custom', cents: c.cents }; s.step = 'pick'; s.focus = 'none'; s.err = null;
      el.blur(); render();
      return true;
    }
    if (s.step === 'note') {
      var note = s.values.note.trim();
      s.step = 'pick'; s.focus = 'none'; el.blur();
      if (note === t.note) { render(); return true; }
      render();
      quiet(step((note ? 'Updated note on ' : 'Cleared note on ') + tagOf(t), sortPlace(s, t), [{ type: 'setNote', transactionId: t.id, note: note }]));
      return true;
    }
    if (s.step === 'unsure') {
      var q = s.values.question.trim();
      s.step = 'pick'; s.focus = 'none'; el.blur();
      s.did++;
      s.pin = null;
      var p = step('Put ' + tagOf(t) + ' in Not sure', sortPlace(s, t), [{ type: 'notSure', transactionId: t.id, question: q }]);
      p.then(null, function () { s.did--; });
      keepUntilSent(s, t, p);
      render();
      return true;
    }
    return false;
  };
  keys.sort = function (api, s) {
    var add = api.add;
    if (s.hold) return;
    if (!s.t) { add('enter', 'home', goHome, { keys: ['Enter', 'Escape'] }); return; }
    if (s.step !== 'pick') return;   // a field is open: its keys are enter and esc
    if (codeOf(s) !== '') { pkTypingKeys(api, s); return; }
    var g = s.gst, chart = codedAccounts().length > 0;
    if (chart) {
      pkRestKeys(api, s);
      txsKeys(api, 4);
      api.sep();
      add('g', g && g.kind === 'gst' ? 'account gst' : 'gst', acts['s-gst'], { pri: 1 });
      add('n', g && g.kind === 'none' ? 'account gst' : 'no gst', acts['s-nogst'], { pri: 1 });
      add('c', 'custom gst', acts['s-custom'], { pri: 2 });
    } else {
      add('i', 'import chart', acts['s-chart']);
      txsKeys(api, 4);
    }
    api.sep();
    add('w', s.t.note ? 'edit note' : 'note', acts['s-note'], { pri: 2 });
    add('f', 'attach', acts['s-attach'], s.t.attachmentCount ? { pri: 2, extra: plural(s.t.attachmentCount, 'file', 'files'), extraPri: 0 } : { pri: 2 });
    add('u', 'not sure', acts['s-unsure'], { pri: 1 });
    add('l', 'later', acts['s-later'], { pri: 2, hide: s.left <= 1 });
    api.sep();
    add('esc', 'home', goHome, { pri: 1 });
  };
  PK.sort = { list: codedAccounts, pick: function (c) { fileIt(c.id); }, verb: 'file in', mode: 'file', rest: true };
  drops.sort = function (files, s) {
    if (!s.t || s.step !== 'pick' || s.hold) return false;
    if (files) uploadTo(s, s.t, files);
  };

  // ── files on a line: uploaded straight away (not an undo step); removing one is ──
  function uploadTo(s, t, files) {
    files.forEach(function (f) {
      var u = { name: f.name, size: f.size, pct: 0, err: null };
      s.uploads.push(u);
      var up = BK.upload('/api/transactions/' + encodeURIComponent(t.id) + '/attachments', 'file', [f], null, function (pct) {
        u.pct = pct;
        if (cur() === s) render();
      });
      up.promise.then(function () {
        var i = s.uploads.indexOf(u);
        if (i !== -1) s.uploads.splice(i, 1);
        setNotice('Attached ' + f.name + ' to ' + tagOf(t));
        stale();
        if (cur() === s) render();
      }, function (err) {
        u.err = err.message;
        if (cur() === s) render();
      });
    });
    render();
  }
  acts['up-drop'] = function (i) { cur().uploads.splice(+i, 1); render(); };
  acts['att-del'] = function (id) {
    var s = cur(), t = s.t;
    var d = D['tx:' + t.id];
    var f = d && d.ok ? d.data.attachments.filter(function (x) { return x.id === id; })[0] : null;
    if (!f) throw new Error('reebooks: no file ' + id + ' on the line on show');
    quiet(step('Removed ' + f.name + ' from ' + tagOf(t), placeOf(s, t), [{ type: 'deleteAttachment', attachmentId: id }]));
  };
  function placeOf(s, t) { return s.name === 'sort' ? sortPlace(s, t) : { screen: s.name, tx: t.id }; }

  // ═════════ inside a bucket: a calm list for one period ═════════
  function listScreen(id) { return { name: 'list', bucketId: id, period: periodAt(today(), 'quarter'), sel: 0 }; }
  function openBucket(id) { go(listScreen(id)); }
  function linesKey(bucketId, p) { var r = periodRange(p); return 'lines:' + bucketId + ':' + r.from + ':' + r.to; }
  function bucketLines(s) {
    var r = periodRange(s.period);
    return want(linesKey(s.bucketId, s.period), get('/api/buckets/' + encodeURIComponent(s.bucketId) + '/lines?from=' + r.from + '&to=' + r.to));
  }
  /** Lines of every bank account still to sort, and in Not sure, in a period: null until the server has said. */
  function leftOutIn(p) {
    if (p.kind === 'all') {
      return { fresh: BK.accounts().reduce(function (n, a) { return n + a.toSort; }, 0), unsure: BK.counts().notSure };
    }
    var g = want('gst:' + p.y, get('/api/gst?year=' + p.y));
    if (!g.ok) return null;
    var qs = g.data.quarters.filter(function (q) { return p.kind === 'year' || q.quarter === p.q; });
    return {
      fresh: qs.reduce(function (n, q) { return n + q.leftOutNew; }, 0),
      unsure: qs.reduce(function (n, q) { return n + q.leftOutNotSure; }, 0)
    };
  }
  function leftOutHtml(lo, what) {
    if (lo === null || (lo.fresh === 0 && lo.unsure === 0)) return '';
    var parts = [];
    if (lo.fresh) parts.push(plural(lo.fresh, 'line', 'lines') + ' still to sort');
    if (lo.unsure) parts.push(lo.unsure + ' in Not sure');
    return '<div class="lo">' + esc(parts.join(' and ') + ' in this period ' + (lo.fresh + lo.unsure === 1 ? 'is' : 'are') + ' not in ' + what + ', because ' +
      (lo.fresh + lo.unsure === 1 ? 'it has' : 'they have') + ' no account yet.') + '</div>';
  }
  function perHtml(p, prevAct, nextAct, label) {
    return '<div class="rt per"><button data-act="' + prevAct + '"' + (p.kind === 'all' ? ' disabled' : '') + ' title="Earlier ([)">‹</button>' +
      '<span class="pl">' + esc(label || periodLabel(p)) + '</span><button data-act="' + nextAct + '"' + (p.kind === 'all' ? ' disabled' : '') + ' title="Later (])">›</button></div>';
  }
  function lineRow(t, i, on, la, o) {
    o = o || {};
    var tags = (t.status === 'history' && o.historyTag ? '<span class="tg">history</span>' : '') +
      (t.note ? '<span class="tg">note</span>' : '') + (t.attachmentCount ? '<span class="tg">' + plural(t.attachmentCount, 'file', 'files') + '</span>' : '');
    return '<div class="lr' + (on ? ' on' : '') + '" data-act="row" data-arg="' + i + '" data-row="' + i + '">' +
      '<span class="d">' + esc(dShort(t.date)) + '</span>' +
      '<span class="s"><span class="st">' + esc(t.description) + '</span>' + tags + (on && la ? '<span class="la">' + la + '</span>' : '') + '</span>' +
      (o.noGst ? '' : '<span class="g">' + esc(gstCell(t)) + '</span>') + amountCell(t.amount) + '</div>';
  }
  function laHtml(list) { return list.map(function (a) { return '<button data-act="' + a[1] + '">' + esc(a[0]) + '</button>'; }).join(''); }
  function colsHtml(noGst) {
    return '<div class="lh lcols"><span class="cl">date</span><span class="cl">description</span>' + (noGst ? '' : '<span class="cl r g">gst</span>') + '<span class="cl r">amount</span></div>';
  }
  views.list = function (s) {
    var b = BK.bucket(s.bucketId), c = BK.chartAccount(b.chartAccountId), name = acctLabel(c);
    var e = bucketLines(s);
    if (e.err) return errHtml('Could not open ' + name + '.', e.err);
    if (!e.ok) return waitHtml();
    s.lines = e.data.lines.slice().reverse();
    s.open = function () { openLine(s, 'bucket'); };
    if (!s.lines.length && b.lines === 0) {
      s.count = 0;
      return endHtml('Nothing in ' + name + ' yet.', ['Transactions you put in ' + esc(name) + ' will appear here.'], 'esc');
    }
    var tot = e.data.totals;
    var head = '<section class="lst hl"' + hueStyle(b) + '><header class="lh"><div class="lt">' +
      '<span class="strip hued"' + hueStyle(b) + ' aria-hidden="true"><span class="tex ' + texOf(b) + '"></span></span>' +
      '<h2>' + esc(name) + '</h2>' +
      '<span class="sub-ac">' + esc(c.code === null ? acctKind(c) : c.type + ' · ' + c.taxCode) + '</span></div>' + perHtml(s.period, 'per-prev', 'per-next') + '</header>';
    if (!s.lines.length) {
      s.count = 0;
      return head + '<p class="lst-msg">' + esc('Nothing in ' + name + ' for ' + periodWords(s.period) + '.') + '<br>Use ' + keyBtn('[', 'per-prev') + ' or ' + keyBtn(']', 'per-next') +
        ' to check another period, or press ' + keyBtn('p', 'per-wide') + ' to show ' + (s.period.kind === 'quarter' ? 'the whole year' : s.period.kind === 'year' ? 'all time' : 'one quarter') + '.</p></section>';
    }
    return head +
      '<div class="sumbar">' + esc(plural(tot.lines, 'transaction', 'transactions') + ' · Total ' + money(tot.amount) + ' · GST ' + money(tot.gst)) +
      leftOutHtml(leftOutIn(s.period), 'this total') + '</div>' +
      colsHtml(false) + '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  /** Rows grouped by month, newest first. */
  function byMonth(lines, rowFn) {
    var items = [], prev = null;
    lines.forEach(function (t) {
      var m = monthOf(t.date);
      if (m !== prev) { items.push({ head: '<div class="gh">' + esc(m) + '</div>' }); prev = m; }
      items.push({ row: t });
    });
    return items;
  }
  fills.list = function (s) {
    if (!s.lines || !s.lines.length) return;
    fillRows(s, byMonth(s.lines), function (t, i, on) {
      return lineRow(t, i, on, laHtml([['open', 'l-open'], ['move', 'l-move'], ['back to unsorted', 'l-unsort']]));
    });
  };
  function selLine(s) { return s.lines && s.lines.length ? s.lines[clamp(s.sel || 0, 0, s.lines.length - 1)] : null; }
  function setPeriod(s, p) { s.period = p; s.sel = 0; render(); }
  acts['per-prev'] = function () { var s = cur(); setPeriod(s, periodStep(s.period, -1)); };
  acts['per-next'] = function () { var s = cur(); setPeriod(s, periodStep(s.period, 1)); };
  acts['per-wide'] = function () { var s = cur(); setPeriod(s, periodWider(s.period, s.name === 'history' ? BK.accountById(s.acctId).historyUntil : today())); };
  acts['l-open'] = function () { openLine(cur(), 'bucket'); };
  acts['l-move'] = function () { var t = selLine(cur()); if (t) go(moveScreen(t.id)); };
  acts['l-unsort'] = function () { var t = selLine(cur()); if (t) quiet(unsortLine(t, cur())); };
  function periodKeys(api, s, home) {
    api.add('[', 'earlier', function () { setPeriod(s, periodStep(s.period, -1)); }, { set: 'period', pri: 1, hide: s.period.kind === 'all' });
    api.add(']', 'later', function () { setPeriod(s, periodStep(s.period, 1)); }, { set: 'period', pri: 1, hide: s.period.kind === 'all' });
    api.add('p', s.period.kind === 'quarter' ? 'show the year' : s.period.kind === 'year' ? 'show all time' : 'show a quarter',
      function () { setPeriod(s, periodWider(s.period, home)); }, { pri: 2 });
  }
  keys.list = function (api, s) {
    var add = api.add;
    if (s.lines && s.lines.length) {
      add('enter', 'open', acts['l-open']);
      api.sep();
      add('m', 'move', acts['l-move'], { pri: 1 });
      add('u', 'back to unsorted', acts['l-unsort'], { pri: 2 });
      api.sep();
    }
    periodKeys(api, s, today());
    if (s.lines && s.lines.length) { api.sep(); listKeys(api, s); }
    api.sep();
    txsKeys(api, 3);
    add('esc', 'home', goHome, { pri: 1 });
  };
  tops.list = function () { return ''; };

  /** Back to the sorting queue: a step, said in the words of how it got there. */
  function unsortLine(t, s) {
    var label = t.ruleId !== null ? 'Pulled back from rule: ' + tagOf(t) : 'Back to unsorted: ' + tagOf(t);
    return step(label, { screen: s.name, tx: t.id }, [{ type: 'unsort', transactionId: t.id }]);
  }

  // ═════════ one transaction ═════════
  /** The lines of the list a transaction was opened from, in the order on show there. */
  function srcLines(src) {
    var e = D[src.key];
    if (!e || !e.ok) return null;
    if (src.kind === 'bucket' || src.kind === 'notsure') return e.data.lines.slice().reverse();
    if (src.kind === 'filed') return [].concat.apply([], e.data.rules.map(function (r) { return r.lines; }));
    if (src.kind === 'history') return [].concat.apply([], e.data.accounts.map(function (a) { return a.lines.slice().reverse(); }));
    if (src.kind === 'txsearch') return e.data.lost ? null : e.data.lines;
    throw new Error('reebooks: a transaction was opened from a list of kind ' + src.kind);
  }
  function openLine(s, kind) {
    var lines = kind === 'bucket' ? s.lines : srcLinesFor(s);
    var t = lines && lines[clamp(s.sel || 0, 0, lines.length - 1)];
    if (!t) return;
    var key = kind === 'bucket' ? linesKey(s.bucketId, s.period) : s.dataKey;
    var c = kind === 'bucket' ? BK.chartAccount(BK.bucket(s.bucketId).chartAccountId) : null;
    var label = c ? acctLow(c) : { notsure: 'not sure', filed: 'filed by rules', history: 'history', txsearch: 'search' }[kind];
    // esc says where it goes back to: a bucket by its code alone, so the legend stays short.
    var backTo = c ? (c.code === null ? low(c.name) : c.code) : label;
    go({ name: 'txn', id: t.id, src: { kind: kind, key: key, label: label, back: backTo }, step: 'act', values: { custom: '', note: '', question: '' }, uploads: [] });
  }
  function srcLinesFor(s) { return srcLines({ kind: s.name === 'history' ? 'history' : s.name, key: s.dataKey }); }
  views.txn = function (s) {
    var e = want('tx:' + s.id, get('/api/transactions/' + encodeURIComponent(s.id)));
    if (e.err) return errHtml('Could not open this transaction.', e.err);
    if (!e.ok) return waitHtml();
    var t = e.data;
    s.t = t;
    var b = t.status === 'bucket' ? BK.bucket(t.bucketId) : null;
    var editable = t.status !== 'history';
    var rows = [];
    // where it is
    if (b) {
      var bc = BK.chartAccount(t.chartAccountId);
      rows.push(['account', swHtml(b) + '<b>' + esc(acctLabel(bc)) + '</b> <span class="q mono">' + esc(acctKind(bc)) + '</span>']);
    } else if (t.status === 'unsure') rows.push(['place', '<b>Not sure</b>']);
    else if (t.status === 'new') rows.push(['place', 'Still to sort']);
    else {
      var hc = BK.chartAccount(t.chartAccountId);
      rows.push(['coded to', esc(chartName(hc))]);
    }
    rows.push(['how it got here', howHtml(t)]);
    if (t.status === 'bucket' || t.status === 'history') {
      rows.push(['gst', s.step === 'custom' ? customFieldHtml(s, t) : esc(gstWords(t))]);
    }
    if (t.status === 'unsure') {
      rows.push(['question', s.step === 'question'
        ? '<div class="fline"><input id="f-question" maxlength="2000" placeholder="For example, is this stock or equipment?" autocomplete="off"></div>'
        : t.question ? esc(t.question) : '<span class="q">No question added.</span>']);
    }
    rows.push(['note', s.step === 'note'
      ? '<div class="fline"><input id="f-note" maxlength="5000" placeholder="Add a note for this transaction" autocomplete="off"></div>'
      : t.note ? esc(t.note) : '<span class="q">None</span>']);
    rows.push(['files', filesHtml(s, t, editable)]);
    rows.push(['bank account', esc(accountName(t.bankAccountId))]);
    if (t.status === 'history' && t.reference) rows.push(['reference', esc(t.reference)]);
    return '<section class="sheet' + (b ? ' hl' : '') + '"' + (b ? hueStyle(b) : '') + '><div class="sheet-in">' +
      '<header class="hd"><div class="mrow"><span class="l">' + stampHtml(t.amount) + '</span><span class="when">' + esc(dLong(t.date)) + '</span></div>' +
      '<div class="amt">' + esc(money(t.amount)) + '</div><div class="desc">' + esc(t.description) + '</div></header>' +
      '<dl class="meta">' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl></div></section>';
  };
  function howHtml(t) {
    var h = t.how;
    if (h.by === 'nobody') return 'Still to sort.';
    if (h.by === 'hand') return 'You put it here.';
    if (h.by === 'rule') {
      return esc('Filed by your rule ' + h.rule.terms.map(function (x) { return '"' + x + '"'; }).join(' and ') + '.') +
        (h.ruleDeleted ? ' <span class="q">That rule has been deleted since.</span>' : ' <button class="mact" data-act="t-rule" data-arg="' + esc(h.rule.id) + '">view rule</button>');
    }
    if (h.by === 'ledger') {
      var imps = want('imports', get('/api/imports'));
      if (!imps.ok) return 'From your accountant\'s history. Read-only.';
      var imp = imps.data.filter(function (i) { return i.id === h.importId; })[0];
      if (!imp) throw new Error('reebooks: history line ' + t.id + ' names import ' + h.importId + ', which the import log does not hold');
      return esc('From your accountant\'s history (' + dRange(imp.from, imp.to) + '). Read-only.');
    }
    throw new Error('reebooks: a line got where it is in a way this app does not know: ' + h.by);
  }
  function customFieldHtml(s, t) {
    return '<div class="gstrip" style="padding:0"><span class="gcustom"><span class="cur">$</span><input id="f-custom" inputmode="decimal" placeholder="0.00" autocomplete="off" aria-label="Custom GST in dollars"></span>' +
      '<span class="ftip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || 'Type the GST dollar amount from the invoice, up to ' + moneyAbs(t.amount) + '.') + '</span></div>';
  }
  function filesHtml(s, t, editable) {
    var atts = t.attachments;
    var ups = (s.uploads || []).map(function (u) {
      return '<div class="att"><span class="an">' + esc(u.name) + '</span><span class="asz">' + esc(u.err ? 'failed: ' + u.err : 'uploading ' + u.pct + '%') + '</span></div>';
    }).join('');
    if (!atts.length && !ups) return '<span class="q">' + (editable ? 'None · drop files here or press f to attach.' : 'None') + '</span>';
    return '<div class="atts">' + atts.map(function (f, i) {
      var url = '/api/attachments/' + encodeURIComponent(f.id);
      return '<div class="att">' + (i < 9 ? '<span class="ak">' + (i + 1) + '</span>' : '') +
        '<a class="an" href="' + url + (f.opens ? '' : '?download=1') + '" target="_blank" rel="noopener" data-file="' + i + '">' + esc(f.name) + '</a>' +
        '<span class="asz">' + esc(fmtSize(f.size)) + '</span>' +
        (f.opens ? '<a class="ad" href="' + url + '?download=1">download</a>' : '') +
        (editable ? '<button class="cx" data-act="att-del" data-arg="' + esc(f.id) + '" title="Remove ' + esc(f.name) + '">×</button>' : '') + '</div>';
    }).join('') + ups + '</div>';
  }
  tops.txn = function (s) {
    var lines = srcLines(s.src);
    if (!lines) return s.src.label;
    var ids = lines.map(function (t) { return t.id; }), at = ids.indexOf(s.id);
    if (at === -1) return s.src.label;
    // A search that found more than it lists says the count is of the lines shown.
    var shown = s.src.kind === 'txsearch' && D[s.src.key].data.hasMore ? ' shown' : '';
    return s.src.label + ' · ' + (lines.length === 1 ? 'the only one' : (at + 1) + ' of ' + lines.length + shown);
  };
  function txnWalk(s, d) {
    var lines = srcLines(s.src);
    if (!lines) return;
    var at = lines.map(function (t) { return t.id; }).indexOf(s.id);
    var next = lines[at + d];
    if (at === -1 || !next) return;
    s.id = next.id; s.step = 'act'; s.err = null; s.uploads = []; s.focus = null;
    var under = V.stack[V.stack.length - 2];
    if (under && under.sel !== undefined) under.sel = at + d;
    render();
  }
  function txnStep(s, name) {
    s.step = name; s.err = null;
    s.values[name] = name === 'note' ? s.t.note : name === 'question' ? (s.t.question || '') : name === 'custom' && s.t.gstKind === 'custom' ? money(s.t.gst).replace(/^\$/, '') : '';
    focusField(s, 'f-' + name);
    render();
  }
  function txnGst(s, kind, cents) {
    var t = s.t;
    if (t.gstKind === kind && kind !== 'custom') return;
    var gst = kind === 'custom' ? { kind: 'custom', cents: cents } : { kind: kind };
    var label = kind === 'gst' ? 'Set GST on ' + tagOf(t) : kind === 'none' ? 'Set No GST on ' + tagOf(t) : 'Set Custom GST ' + money(cents) + ' on ' + tagOf(t);
    quiet(step(label, { screen: 'txn', tx: t.id }, [{ type: 'setGst', transactionId: t.id, gst: gst }]));
  }
  fieldKeys.txn = function (k, el, s) {
    var t = s.t;
    if (k === 'Escape') { s.step = 'act'; s.err = null; s.focus = null; el.blur(); render(); return true; }
    if (k !== 'Enter') return false;
    var name = s.step, v = s.values[name].trim();
    if (name === 'custom') {
      if (v === '') { s.step = 'act'; s.focus = null; el.blur(); render(); return true; }
      var c = customGst(v, t.amount);
      if (c.err) { s.err = c.err; render(); return true; }
      s.step = 'act'; s.focus = null; el.blur(); render();
      txnGst(s, 'custom', c.cents);
      return true;
    }
    s.step = 'act'; s.focus = null; el.blur(); render();
    if (name === 'note' && v !== t.note) {
      quiet(step((v ? 'Updated note on ' : 'Cleared note on ') + tagOf(t), { screen: 'txn', tx: t.id }, [{ type: 'setNote', transactionId: t.id, note: v }]));
    }
    if (name === 'question' && v !== (t.question || '')) {
      quiet(step('Updated question on ' + tagOf(t), { screen: 'txn', tx: t.id }, [{ type: 'notSure', transactionId: t.id, question: v }]));
    }
    return true;
  };
  acts['t-rule'] = function (id) {
    var i = BK.rules().map(function (r) { return r.id; }).indexOf(id);
    go({ name: 'rules', sel: Math.max(0, i) });
  };
  keys.txn = function (api, s) {
    var add = api.add, t = s.t;
    if (!t || s.step !== 'act') return;
    var editable = t.status !== 'history';
    if (editable) {
      add('m', 'move', function () { go(moveScreen(t.id)); });
      if (t.status === 'bucket') {
        api.sep();
        add('g', 'gst', function () { txnGst(s, 'gst'); }, { pri: 1 });
        add('n', 'no gst', function () { txnGst(s, 'none'); }, { pri: 1 });
        add('c', 'custom gst', function () { txnStep(s, 'custom'); }, { pri: 2 });
      }
      api.sep();
      add('w', t.note ? 'edit note' : 'note', function () { txnStep(s, 'note'); }, { pri: 2 });
      add('f', 'attach', function () { chooseFiles(true, '', function (files) { uploadTo(s, t, files); }); }, { pri: 2 });
      if (t.status === 'unsure') add('q', 'question', function () { txnStep(s, 'question'); }, { pri: 1 });
      if (t.status !== 'new') add('u', 'back to unsorted', function () { quiet(unsortLine(t, s).then(function () { if (cur() === s) back(); })); }, { pri: 1 });
    }
    if (t.attachments.length) {
      api.sep();
      t.attachments.slice(0, 9).forEach(function (f, i) { add(String(i + 1), f.name, function () { openFile(i); }, { set: 'open file', pri: 3 }); });
    }
    var lines = srcLines(s.src), at = lines ? lines.map(function (x) { return x.id; }).indexOf(t.id) : -1;
    api.sep();
    add('j', 'next', function () { txnWalk(s, 1); }, { pri: 3, hide: at === -1 || at >= lines.length - 1 });
    add('k', 'previous', function () { txnWalk(s, -1); }, { pri: 3, hide: at <= 0 });
    api.sep();
    add('esc', 'back to ' + s.src.back, back);
    if (!editable) add('', 'read-only history', function () {}, { note: true, keys: [], pri: 5 });
  };
  function openFile(i) { var a = app.querySelector('[data-file="' + i + '"]'); if (a) a.click(); }
  drops.txn = function (files, s) {
    if (!s.t || s.t.status === 'history' || s.step !== 'act') return false;
    if (files) uploadTo(s, s.t, files);
  };

  // ═════════ moving a line to another account, or to Not sure ═════════
  function moveScreen(id) { return { name: 'move', id: id, values: { code: '' }, csel: null, focus: 'none' }; }
  views.move = function (s) {
    var e = want('tx:' + s.id, get('/api/transactions/' + encodeURIComponent(s.id)));
    if (e.err) return errHtml('Could not open this transaction.', e.err);
    if (!e.ok) return waitHtml();
    var t = e.data;
    s.t = t;
    var here = t.status === 'bucket' ? BK.chartAccount(t.chartAccountId) : null;
    var status = (here ? 'Currently in ' + acctLabel(here) + '. ' : t.status === 'unsure' ? 'Currently in Not sure. ' : '') +
      (t.gstKind === 'custom' ? 'It keeps its Custom GST of ' + money(t.gst) + ' in whichever account you pick.' : 'It takes the chart\'s default GST for the account you pick.');
    var m = codeMatches(codedAccounts(), codeOf(s));
    var extra = t.status !== 'unsure' ? '<button class="cb-all" data-act="mv-unsure"><b>u</b><span>Not sure</span></button>' : '';
    return '<section class="sorter mover"><div class="upper"><div class="card-t"><p class="say">Move it where?</p>' +
      '<p class="go one">' + esc(dShort(t.date) + ' · ' + money(t.amount) + ' · ' + t.description) + '</p>' +
      '<p class="go">' + esc(status) + '</p></div></div>' +
      '<div class="slot">' + codebarHtml(s, m, extra) + (codeOf(s) === '' ? '' : candsHtml(s, m, { here: here ? here.id : null, gst: t.gstKind !== 'custom' })) + '</div></section>';
  };
  function moveTo(accountId) {
    var s = cur(), t = s.t, c = BK.chartAccount(accountId);
    if (t.status === 'bucket' && t.chartAccountId === c.id) { back(); return; }
    var gst = t.gstKind === 'custom' ? { kind: 'custom', cents: t.gst } : null;
    back();
    quiet(step('Moved ' + tagOf(t) + ' to ' + acctLabel(c), { screen: 'move', tx: t.id }, [{ type: 'sort', transactionId: t.id, chartAccountId: c.id, gst: gst }]));
  }
  function moveUnsure() {
    var t = cur().t;
    back();
    quiet(step('Put ' + tagOf(t) + ' in Not sure', { screen: 'move', tx: t.id }, [{ type: 'notSure', transactionId: t.id, question: '' }]));
  }
  acts['mv-unsure'] = moveUnsure;
  PK.move = { list: codedAccounts, pick: function (c) { moveTo(c.id); }, verb: 'move to', mode: 'move' };
  typed.move = function (s, field) { if (field === 'code') pkTyped(s); };
  fieldKeys.move = function (k, el, s) { return el.id === 'f-code' ? pkFieldKey(k, el, s) : false; };
  keys.move = function (api, s) {
    if (!s.t) return;
    if (codeOf(s) !== '') { pkTypingKeys(api, s); return; }
    pkRestKeys(api, s);
    if (s.t.status !== 'unsure') api.add('u', 'not sure', moveUnsure, { pri: 1 });
    api.sep();
    api.add('esc', 'back', back, { pri: 1 });
  };

  /** A square dragged to a new place on home. */
  function moveBucket(id, to) {
    var c = BK.chartAccount(BK.bucket(id).chartAccountId);
    quiet(step('Moved ' + acctLabel(c), { screen: 'home' }, [{ type: 'moveBucket', bucketId: id, position: to }]));
  }

  // ═════════ search (/): every account of the chart, by code or name ═════════
  // Opened from sorting (file the line), moving a line, home (open an account), the rule form (its account) and Search
  // transactions (the account to filter by). The
  // whole chart in chart order, the accounts with no code included; nothing is highlighted until the owner moves to it.
  var SEARCH_TITLE = { file: 'Choose an account', move: 'Move to an account', home: 'Chart of accounts', rule: 'Choose an account for this rule',
    txsearch: 'Choose an account to filter by' };
  /** under: the screen it was opened from, which the pick goes back to. */
  function searchScreen(mode, under) {
    if (!SEARCH_TITLE[mode]) throw new Error('reebooks: search has no mode ' + mode);
    return { name: 'search', mode: mode, under: under, values: { q: '' }, hi: null, page: 0, focus: 'f-q' };
  }
  function gstChoiceWords(g) { return g.kind === 'gst' ? 'GST' : g.kind === 'none' ? 'No GST' : 'Custom GST ' + money(g.cents); }
  views.search = function (s) {
    s.rows = searchMatches(s.values.q);
    s.open = function () { s.hi = s.sel; searchPick(s); };
    var q = s.values.q.trim(), t = s.mode === 'file' || s.mode === 'move' ? s.under.t : null;
    return '<section class="lst srch"><h2 class="ttl">' + esc(SEARCH_TITLE[s.mode]) + '</h2>' +
      (t ? '<p class="go one">' + esc(dShort(t.date) + ' · ' + money(t.amount) + ' · ' + t.description + (s.mode === 'file' && s.under.gst ? ' · ' + gstChoiceWords(s.under.gst) : '')) + '</p>' : '') +
      '<div class="sbar"><span class="sl">/</span><input id="f-q" placeholder="Search by code or name" autocomplete="off" spellcheck="false" aria-label="Search by code or name">' +
      '<span class="sc">' + esc(q ? s.rows.length + ' matching' : plural(s.rows.length, 'account', 'accounts')) + '</span></div>' +
      (s.rows.length ? '' : '<p class="lst-msg">' + esc('No accounts match "' + q + '".') + '<br>Press esc to clear the search, or try another word or code.</p>') +
      '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  /** What a row says on the right: where the line is, the chart type, whether the account is in use, its default GST. */
  function searchRight(s, c) {
    var t = s.mode === 'move' ? s.under.t : null;
    if (t && t.status === 'bucket' && t.chartAccountId === c.id) return 'it is here now';
    if (s.mode === 'home') return acctKind(c) + (inUse(c) ? '' : ' · not used yet');
    if (c.code === null) return acctKind(c);
    var hideGst = (s.mode === 'file' && s.under.gst !== null) || (t && t.gstKind === 'custom');
    return c.type + (hideGst ? '' : ' · ' + (c.defaultGst === 'gst' ? 'GST' : 'no GST'));
  }
  fills.search = function (s) {
    var box = $('lrows');
    if (!box) return;
    var n = s.rows.length, per = Math.max(1, Math.floor(box.clientHeight / rowPx())), total = Math.max(1, Math.ceil(n / per));
    // Pointing at a row highlights it, as the arrows do (s.hi, not s.sel, which keeps the caret of the search field).
    s.hover = function (i) {
      if (s.hi === i) return;
      s.hi = i;
      [].forEach.call(box.querySelectorAll('.lr.on'), function (x) { x.classList.remove('on'); });
      var row = box.querySelector('[data-row="' + i + '"]');
      if (row) row.classList.add('on');
      renderLegend();
    };
    if (s.hi !== null) s.hi = n ? clamp(s.hi, 0, n - 1) : null;
    s.page = s.hi !== null ? Math.floor(s.hi / per) : clamp(s.page, 0, total - 1);
    s.pg = { page: s.page, total: total, per: per };
    box.innerHTML = s.rows.slice(s.page * per, (s.page + 1) * per).map(function (c, j) {
      var i = s.page * per + j, b = bucketOfOrNull(c.id);
      return '<div class="lr sr' + (i === s.hi ? ' on' : '') + (b ? ' u' : '') + '"' + (b ? ' style="--h:' + b.hue + '"' : '') + ' data-act="row" data-arg="' + i + '" data-row="' + i + '">' +
        '<span class="cw">' + (b ? swHtml(b) : '') + '</span><span class="d">' + esc(c.code === null ? '—' : c.code) + '</span>' +
        '<span class="st">' + esc(c.name) + '</span><span class="r">' + esc(searchRight(s, c)) + '</span></div>';
    }).join('');
    $('lfolio').innerHTML = total > 1
      ? '<button class="tn" data-act="sr-prev"' + (s.page === 0 ? ' disabled' : '') + '>back</button><span class="pn">' + (s.page + 1) + ' / ' + total + '</span>' +
        '<button class="tn" data-act="sr-next"' + (s.page >= total - 1 ? ' disabled' : '') + '>next</button>'
      : '';
  };
  function searchMove(s, d) {
    var n = s.rows.length;
    if (!n || !s.pg) return;
    if (s.hi === null) s.hi = d > 0 ? s.page * s.pg.per : Math.min(n - 1, (s.page + 1) * s.pg.per - 1);
    else s.hi = clamp(s.hi + d, 0, n - 1);
    render();
  }
  function searchTurn(s, d) {
    if (!s.pg) return;
    var p = clamp(s.page + d, 0, s.pg.total - 1);
    if (p === s.page) return;
    s.page = p; s.hi = null;
    render();
  }
  acts['sr-prev'] = function () { searchTurn(cur(), -1); };
  acts['sr-next'] = function () { searchTurn(cur(), 1); };
  function searchPick(s) {
    var c = s.hi === null ? null : s.rows[s.hi];
    if (!c) return;
    if (s.mode === 'file') { back(); fileIt(c.id); return; }
    if (s.mode === 'move') { back(); moveTo(c.id); return; }
    if (s.mode === 'rule') { back(); ruleAccount(cur(), c.id); render(); return; }
    if (s.mode === 'txsearch') { txsAccount(s.under, c.id); back(); return; }
    s.under.values.code = '';
    s.under.csel = null;
    var b = bucketOfOrNull(c.id);
    swap(b !== null && b.lines > 0 ? listScreen(b.id) : { name: 'account', accountId: c.id });
  }
  function searchVerb(s, c) {
    if (s.mode === 'file') return c.code === null ? 'file here' : 'file in ' + c.code;
    if (s.mode === 'move') return 'move here';
    if (s.mode === 'home') return inUse(c) ? 'open' : 'view';
    return 'choose';
  }
  typed.search = function (s) { s.hi = null; s.page = 0; render(); };
  fieldKeys.search = function (k) { return k !== '/' && runKey(k, { repeat: false }); };
  keys.search = function (api, s) {
    var add = api.add, c = s.hi === null || !s.rows ? null : s.rows[s.hi];
    if (c) add('enter', searchVerb(s, c), function () { searchPick(s); });
    if (s.rows && s.rows.length) {
      add('↓', 'next', function () { searchMove(s, 1); }, { keys: ['ArrowDown'], set: 'choose', repeat: true, pri: 1 });
      add('↑', 'previous', function () { searchMove(s, -1); }, { keys: ['ArrowUp'], set: 'choose', repeat: true, pri: 1 });
    }
    if (s.pg && s.pg.total > 1) {
      add('pgdn', 'next page', function () { searchTurn(s, 1); }, { keys: ['PageDown'], repeat: true, pri: 2, hide: s.page >= s.pg.total - 1 });
      add('pgup', 'previous page', function () { searchTurn(s, -1); }, { keys: ['PageUp'], repeat: true, pri: 3, hide: s.page === 0 });
    }
    add('esc', s.values.q ? 'clear search' : 'back', function () {
      if (s.values.q) { s.values.q = ''; s.hi = null; s.page = 0; focusField(s, 'f-q'); render(); } else back();
    });
    add('/', 'search', function () { focusField(s, 'f-q'); render(); }, { hide: true, hiddenWorks: true });
  };
  tops.search = function () { return ''; };

  // ═════════ search transactions (s): every line the owner holds, narrowed by separate filters ═════════
  // (views.search above is the / screen of account codes.) Description, and Amount with Direction, are always on screen;
  // Date, Account, Note or question and Bank account are added when asked for. Each filter matches only its own field
  // and every one set must match (BKSearch in search-filters.js checks them; the server checks them again). The filters
  // open empty every time and nothing is suggested, completed or remembered; the lines come back newest first, never
  // ranked. Two modes: the caret in a filter (s.focus is its id), or in none (s.focus 'none'), where the keys choose a
  // result and jump to each filter.
  var TXS_PAUSE_MS = 150;    // after the last key typed, before the filters are checked and the server asked
  var TXS_SLOW_MS = 200;     // an answer slower than this says it is searching
  /** The filters that can be added, in the order they are drawn. Bank account only when there is more than one. */
  var TXS_EXTRA = ['date', 'acct', 'note', 'bank'];
  function openTxSearch() {
    var s = {
      name: 'txsearch',
      values: { desc: '', amt: '', amin: '', amax: '', from: '', to: '', acct: '', note: '' },
      range: false, direction: null,
      has: { date: false, acct: false, note: false, bank: false },   // the filters added, on screen
      accountId: null, picking: false, asel: null, amatches: [], acctTried: false,
      bankAccountId: null,
      bad: { from: false, to: false },   // a date box holding something the browser cannot read as a date
      said: [],                          // what the filters refused when last checked: [{ field, say }]
      dateEdit: false,                   // a date box changed with the caret still in it: checked once it is left
      q: '', sel: 0, toList: false, timer: null, askedAt: 0, shown: null, drawn: null, drawnQ: '', btn: null
    };
    focusField(s, 'f-desc');
    go(s);
  }
  /** Search from home, sorting and the lists, and from the bank accounts panel: once a bank account holds lines. */
  function txsKeys(api, pri) { if (setupDone()) api.add('s', 'search', openTxSearch, { pri: pri }); }
  function txsFilters(s) {
    return {
      desc: s.values.desc, range: s.range, amt: s.values.amt, amin: s.values.amin, amax: s.values.amax, direction: s.direction,
      date: s.has.date ? { from: s.values.from, to: s.values.to, fromBad: s.bad.from, toBad: s.bad.to } : null,
      account: s.has.acct ? { id: s.accountId, text: s.values.acct } : null,
      note: s.has.note ? s.values.note : null,
      bank: s.has.bank ? s.bankAccountId : null
    };
  }
  /** Anything set: words or an amount, a date, a direction, an account or bank account, or something refused. */
  function txsAnySet(s) { var c = BKSearch.check(txsFilters(s)); return c.query !== '' || c.refusals.length > 0; }
  function txsAnyOpen(s) { return TXS_EXTRA.some(function (x) { return s.has[x]; }); }
  function txsBanks() { return BK.accounts().length > 1; }
  function txsKey(q) { return 'txsearch:' + q; }
  function txsLoad(q) {
    return function () {
      return BK.request('GET', '/api/search?' + q).then(null, function (err) {
        // A request that never reached the server is this search's answer, said on screen, until enter or the
        // connection coming back (which forgets every answer) asks again.
        if (err.status === 0) return { lost: true };
        throw err;
      });
    };
  }
  /** The server is being asked now: "searching" shows if the answer takes long. */
  function txsAsked(s) {
    s.askedAt = Date.now();
    setTimeout(function () {
      var e = D[txsKey(s.q)];
      if (cur() === s && e && !e.ok && !e.err) render();
    }, TXS_SLOW_MS);
  }
  /** Check the filters as they are now: ask the server when every one can be searched, and keep what each refused. */
  function txsCommit(s) {
    clearTimeout(s.timer);
    s.timer = null;
    s.dateEdit = false;
    var c = BKSearch.check(txsFilters(s));
    s.said = c.refusals;
    if (c.query === s.q) return;
    s.q = c.query;
    s.sel = 0;
    if (c.query) txsAsked(s);
  }
  /** Something changed that is not typing (a direction, an account, a filter added or removed): checked at once. */
  function txsNow(s) { s.toList = false; txsCommit(s); render(); }
  typed.txsearch = function (s, field) {
    s.toList = false;
    if (field === 'acct') { s.asel = null; s.acctTried = false; txsCommit(s); render(); return; }
    if (field === 'from' || field === 'to') {
      // A date box is checked when it is left or enter is pressed, not as it changes: drawing the page again would wipe
      // a date half typed (it reads as '' with badInput), and puts the caret back on the box's first part, so tab would
      // step through day, month and year again. Until then the lines before stay on show and the count goes.
      s.bad[field] = false;
      s.dateEdit = true;
      var sc = app.querySelector('.txh .sc');
      if (sc) sc.textContent = '';
      return;
    }
    // A pause, so each key does not ask the server; the count goes straight away, because it no longer answers what is typed.
    clearTimeout(s.timer);
    s.timer = setTimeout(function () { txsCommit(s); if (cur() === s) render(); }, TXS_PAUSE_MS);
    render();
  };
  /** The caret has left a filter. A date changed is searched now, and a date half typed or words left in the account box are said. */
  function txsLeave(s, el) {
    s.focus = 'none';
    var f = el.id.slice(2);
    var date = f === 'from' || f === 'to';
    if (date && el.validity.badInput) s.bad[f] = true;
    if ((date && (s.dateEdit || s.bad[f])) || (f === 'acct' && s.values.acct.trim() !== '')) {
      // Drawn once the caret has landed wherever it is going, so the redraw does not take it away.
      setTimeout(function () { if (cur() === s) { txsCommit(s); render(); } }, 0);
      return;
    }
    renderLegend();
  }
  /**
   * What the filters have brought back. kind: 'idle' (nothing set), 'pause' (typed, not checked yet), 'refused' (a
   * filter holds what cannot be searched), 'wait' (asked, no answer yet), 'rows', 'none', 'lost' (the server could not
   * be reached), 'err' (it refused). held: the lines of the search before, kept on show while typing or while this one
   * is on its way; slow: asked over TXS_SLOW_MS ago.
   */
  function txsAnswer(s) {
    if (s.timer !== null || s.dateEdit) return { kind: 'pause', held: s.shown };
    if (s.said.length) { s.shown = null; return { kind: 'refused' }; }
    if (s.q === '') { s.shown = null; return { kind: 'idle' }; }
    var e = want(txsKey(s.q), txsLoad(s.q));
    if (e.err) { s.shown = null; return { kind: 'err', err: e.err }; }
    if (!e.ok) return { kind: 'wait', held: s.shown, slow: Date.now() - s.askedAt >= TXS_SLOW_MS };
    if (e.data.lost) { s.shown = null; return { kind: 'lost' }; }
    if (!e.data.lines.length) { s.shown = null; return { kind: 'none' }; }
    s.shown = { q: s.q, data: e.data };
    return { kind: 'rows', data: e.data };
  }
  function txsFailed(a) { return a.kind === 'err' || a.kind === 'lost'; }
  /** The answer's lines that are on show (this search's, or the one before while this one is on its way), else null. */
  function txsShownLines(a) { return a.kind === 'rows' ? a.data : (a.kind === 'pause' || a.kind === 'wait') && a.held ? a.held.data : null; }
  /**
   * The refusals said on screen, one sentence once each, in filter order. Words in the account box are an account being
   * chosen while the caret is there, and only refused once it leaves or enter finds no account.
   */
  function txsSaid(s) {
    var seen = {};
    return s.said.filter(function (r) {
      if (r.field === 'f-acct' && s.focus === 'f-acct' && !s.acctTried) return false;
      if (seen[r.say]) return false;
      seen[r.say] = true;
      return true;
    });
  }
  views.txsearch = function (s) {
    // A filter button reached with tab keeps the caret through the redraw (the page is drawn anew each time).
    var ae = document.activeElement;
    s.btn = ae && ae.tagName === 'BUTTON' && app.contains(ae) && ae.dataset.act ? [ae.dataset.act, ae.dataset.arg || ''] : null;
    var a = txsAnswer(s);
    s.answer = a;
    var data = txsShownLines(a);
    var shownQ = data ? (a.kind === 'rows' ? s.q : a.held.q) : '';
    if (data && s.drawn !== data) {
      // The same search answered again (something changed): the highlight stays on the same line while it still
      // matches, else on the same row. A new search starts at the top.
      if (s.drawn && s.drawnQ === shownQ) {
        var was = s.drawn.lines[s.sel], at = was ? data.lines.map(function (t) { return t.id; }).indexOf(was.id) : -1;
        if (at !== -1) s.sel = at;
      } else s.sel = 0;
      s.drawn = data;
      s.drawnQ = shownQ;
    }
    s.lines = data ? data.lines : null;
    s.dataKey = data ? txsKey(shownQ) : null;
    s.open = function () { s.focus = 'none'; s.toList = false; openLine(s, 'txsearch'); };
    // enter or ↓ in a filter moves to the results once they answer the filters as they are; to nothing, the caret stays.
    if (s.toList && a.kind !== 'pause' && a.kind !== 'wait') {
      s.toList = false;
      if (a.kind === 'rows') { s.focus = 'none'; s.sel = 0; }
    }
    var sc = a.kind === 'rows' ? (a.data.hasMore ? a.data.limit + ' shown · more match' : plural(a.data.lines.length, 'transaction', 'transactions'))
      : a.kind === 'none' ? '0 matching' : a.kind === 'wait' && a.slow ? 'searching' : '';
    var more = a.kind === 'rows' && a.data.hasMore;
    var said = txsSaid(s);
    var h = '<section class="lst txs' + (more ? ' more' : '') + '">' +
      '<div class="txh"><h2 class="ttl">Search transactions</h2><span class="txr"><span class="sc">' + esc(sc) + '</span>' +
      (txsAnySet(s) || txsAnyOpen(s) ? '<button class="mact" data-act="txs-x" title="Clear all filters" aria-label="Clear all filters">clear all</button>' : '') + '</span></div>' +
      txsFiltersHtml(s, said);
    if (said.length) {
      return h + '<p class="lst-msg">' + said.map(function (r) { return '<span class="ink">' + esc(r.say) + '</span>'; }).join('<br>') + '</p></section>';
    }
    if (more) h += '<div class="sumbar">' + esc('Showing the newest ' + a.data.limit + ' matching transactions, and there are more. Tighten one of your filters or add a date, amount, or account filter to narrow the list.') + '</div>';
    if (data) {
      return h + '<div class="lh lcols"><span class="cl">date</span><span class="cl">description</span><span class="cl">place</span><span class="cl r">amount</span></div>' +
        '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
    }
    var msg;
    if (a.kind === 'idle') {
      var accts = BK.accounts();
      msg = esc('Enter words from a bank description, an exact amount or range, or add a filter above to narrow by date, account, or note.') + '<br>' +
        esc(accts.length === 1 ? 'This searches every transaction in ' + accts[0].name + ', including your accountant\'s history.'
          : 'By default this searches across all of your bank accounts, including your accountant\'s history.');
    } else if (a.kind === 'none') {
      msg = esc('No transactions match these filters.') + '<br>Adjust or remove a filter above, or use ' + keyBtn('clear all', 'txs-x') + ' to start over.';
    } else if (a.kind === 'lost') {
      msg = '<span class="ink">Could not reach reebooks to search right now.</span><br>Your filters are still set, so press ' + keyBtn('enter', 'txs-retry') + ' to try again once the connection returns.';
    } else if (a.kind === 'err') {
      msg = '<span class="ink">Could not search right now.</span><br>' + esc(a.err) + '<br>Press ' + keyBtn('enter', 'txs-retry') + ' to try again.';
    } else if (a.kind === 'wait' && a.slow) msg = 'Searching.';
    return h + (msg ? '<p class="lst-msg">' + msg + '</p>' : '') + '</section>';
  };
  /** The filters: description, amount and direction on one line, the added ones under them, then the ones to add. */
  function txsFiltersHtml(s, said) {
    var bad = {};
    said.forEach(function (r) { bad[r.field] = true; });
    var ids = function (list) { return list.some(function (id) { return bad[id]; }) ? ' bad' : ''; };
    function input(name, o) {
      return '<input class="tin" id="f-' + name + '" type="' + (o.type || 'text') + '"' + (o.mode ? ' inputmode="' + o.mode + '"' : '') +
        (o.max ? ' maxlength="' + o.max + '"' : '') + (o.type === 'date' ? '' : ' enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"') +
        (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + ' aria-label="' + esc(o.aria) + '">';
    }
    function clearX(act, arg, words, on) {
      return '<button class="cb-x' + (on ? '' : ' off') + '" data-act="' + act + '" data-arg="' + arg + '" title="' + esc(words) + '" aria-label="' + esc(words) + '">×</button>';
    }
    function head(label, which, words) { return '<div class="tfl"><span class="lbl">' + esc(label) + '</span>' + clearX('txs-rm', which, words, true) + '</div>'; }
    var v = s.values;
    var amt = s.range
      ? input('amin', { mode: 'decimal', max: 24, ph: 'Min', aria: 'Minimum amount in dollars' }) + '<span class="to">to</span>' +
        input('amax', { mode: 'decimal', max: 24, ph: 'Max', aria: 'Maximum amount in dollars' })
      : input('amt', { mode: 'decimal', max: 24, ph: 'Exact, e.g. 131.85', aria: 'Exact amount in dollars' });
    var dir = function (d, label) { return '<button data-act="txs-dir" data-arg="' + (d || '') + '" class="' + (s.direction === d ? 'on' : '') + '">' + esc(label) + '</button>'; };
    var h = '<div class="tf"><div class="tfr">' +
      '<div class="tff tdesc"><div class="tfl"><span class="lbl">description</span></div><div class="tfi' + ids(['f-desc']) + '">' +
      input('desc', { max: 200, ph: 'Words in the bank description', aria: 'Bank description' }) + clearX('txs-clr', 'desc', 'Clear description', v.desc !== '') + '</div></div>' +
      '<div class="tff tamt"><div class="tfl"><span class="lbl">' + (s.range ? 'amount range' : 'amount') + '</span>' +
      '<button class="mact" data-act="txs-range">' + (s.range ? 'exact' : 'range') + '</button></div>' +
      '<div class="tfi' + ids(['f-amt', 'f-amin', 'f-amax']) + '">' + amt + clearX('txs-clr', 'amt', 'Clear amount', (s.range ? v.amin + v.amax : v.amt) !== '') + '</div></div>' +
      '<div class="tff tdir"><div class="tfl"><span class="lbl">direction</span></div><div class="pick">' +
      dir(null, 'Either') + dir('out', 'Money out') + dir('in', 'Money in') + '</div></div></div>';
    var extra = '';
    if (s.has.date) {
      extra += '<div class="tfo tdate">' + head('date', 'date', 'Remove date filter') + '<div class="tdates">' +
        '<label><span class="lbl">from</span><span class="tfi' + ids(['f-from']) + '">' + input('from', { type: 'date', aria: 'From date' }) + '</span></label>' +
        '<label><span class="lbl">to</span><span class="tfi' + ids(['f-to']) + '">' + input('to', { type: 'date', aria: 'To date' }) + '</span></label></div></div>';
    }
    if (s.has.acct) extra += txsAcctHtml(s, head('account', 'acct', 'Remove account filter'), ids(['f-acct']));
    if (s.has.note) {
      extra += '<div class="tfo tnote">' + head('note or question', 'note', 'Remove note or question filter') + '<div class="tfi' + ids(['f-note']) + '">' +
        input('note', { max: 200, ph: 'Words in a note or Not sure question', aria: 'Note or Not sure question' }) + '</div></div>';
    }
    if (s.has.bank) {
      extra += '<div class="tfo tbank">' + head('bank account', 'bank', 'Remove bank account filter') + '<div class="pick">' +
        BK.accounts().map(function (x) { return '<button data-act="txs-bank" data-arg="' + esc(x.id) + '" class="' + (s.bankAccountId === x.id ? 'on' : '') + '"><span>' + esc(x.name) + '</span></button>'; }).join('') +
        '</div></div>';
    }
    if (extra) h += '<div class="tfx">' + extra + '</div>';
    var adds = [['d', 'date', 'Date', '+ Date'], ['c', 'acct', 'Account', '+ Account'], ['n', 'note', 'Note or question', '+ Note'], ['b', 'bank', 'Bank account', '+ Bank account']]
      .filter(function (x) { return !s.has[x[1]] && (x[1] !== 'bank' || txsBanks()); });
    if (adds.length) {
      h += '<div class="tadd">' + adds.map(function (x) {
        return '<button data-act="txs-add" data-arg="' + x[1] + '"><b>' + x[0] + '</b><span class="wd">' + esc(x[2]) + '</span><span class="ph">' + esc(x[3]) + '</span></button>';
      }).join('') + '</div>';
    }
    return h + '</div>';
  }
  /** At most this many accounts are listed under the account box; the rest are a few more letters, or /, away. */
  var TXS_CHOICES = 8;
  /** The Account filter: the account chosen (a button that changes it), or the box to choose one, as in the rule form. */
  function txsAcctHtml(s, head, badCls) {
    var chosen = s.accountId === null ? null : BK.chartAccount(s.accountId), cb = chosen ? bucketOfOrNull(chosen.id) : null;
    var chosenHtml = chosen ? (cb ? swHtml(cb) : '') + '<span>' + esc(acctLabel(chosen)) + '</span>' : '';
    if (chosen && !s.picking) {
      s.amatches = [];
      return '<div class="tfo tacct">' + head + '<button class="tchosen" data-act="txs-acct">' + chosenHtml + '</button></div>';
    }
    var q = s.values.acct.trim(), matches = q ? searchMatches(q) : [];
    s.amatches = matches.slice(0, TXS_CHOICES);
    return '<div class="tfo tacct wide">' + head +
      // While another account is being chosen, the one the search uses until then stays in view.
      (chosen ? '<p class="tchosen now">' + chosenHtml + '</p>' : '') +
      '<div class="acctrow"><span class="tfi' + badCls + '"><input class="tin" id="f-acct" type="text" placeholder="Code or name" autocomplete="off" spellcheck="false" aria-label="Account code or name"></span>' +
      '<button class="cb-all" data-act="txs-all"><b>/</b><span>All codes</span></button></div>' +
      (s.amatches.length ? '<div class="choices">' + s.amatches.map(function (c, i) {
        var b = bucketOfOrNull(c.id);
        return '<button class="choice' + (i === s.asel ? ' on' : '') + '" data-act="txs-pick" data-arg="' + esc(c.id) + '"><span class="cn">' + (b ? swHtml(b) : '') + esc(acctLabel(c)) + '</span>' +
          '<span class="ce">' + esc(acctKind(c) + ' · ' + c.taxCode) + '</span></button>';
      }).join('') + '</div>' + (matches.length > TXS_CHOICES ? '<p class="tip" style="min-height:0">' + esc((matches.length - TXS_CHOICES) + ' more match, so keep typing or press / for every code.') + '</p>' : '')
        : q ? '<p class="tip" style="min-height:0">' + esc('No accounts match "' + q + '".') + '</p>' : '') + '</div>';
  }
  /** One line found: date, the bank's text over its bank account (and question and note), where it is, the amount. */
  function txsRowHtml(t, i, on) {
    var b = t.status === 'bucket' ? BK.bucket(t.bucketId) : null;
    var place;
    if (b) place = swHtml(b) + '<span class="pn">' + esc(acctLabel(BK.chartAccount(t.chartAccountId))) + '</span>';
    else if (t.status === 'new') place = '<span class="pn">To sort</span>';
    else if (t.status === 'unsure') place = '<span class="pn q">Not sure</span>';
    else if (t.status === 'history') place = '<span class="pn q">' + esc('History · ' + acctLabel(BK.chartAccount(t.chartAccountId))) + '</span>';
    else throw new Error('reebooks: a line is in a state this app does not know: ' + t.status);
    var about = [accountName(t.bankAccountId)];
    if (t.question) about.push('Question: ' + t.question);
    if (t.note) about.push('Note: ' + t.note);
    return '<div class="lr tx' + (b ? ' u' : '') + (on ? ' on' : '') + '"' + (b ? hueStyle(b) : '') + ' data-act="row" data-arg="' + i + '" data-row="' + i + '">' +
      '<span class="d">' + esc(dShort(t.date)) + '</span>' +
      '<span class="s2"><span class="st">' + esc(t.description) + '</span><span class="q">' + esc(about.join(' · ')) + '</span></span>' +
      '<span class="pl">' + place + '</span>' + amountCell(t.amount) + '</div>';
  }
  fills.txsearch = function (s) {
    if (s.focus === 'none' && s.btn) {
      var btn = [].filter.call(app.querySelectorAll('button[data-act="' + s.btn[0] + '"]'), function (x) { return (x.dataset.arg || '') === s.btn[1]; })[0];
      if (btn) btn.focus({ preventScroll: true });
    }
    if (!s.lines) return;
    // While the caret is in a filter no row is chosen, and pointing at one does not choose it; a click still opens it.
    var browsing = s.focus === 'none';
    s.hover = browsing ? undefined : function () {};
    fillMeasured(s, s.lines, function (t, i, on) { return txsRowHtml(t, i, on && browsing); });
  };
  /** enter or ↓ in a filter: check every filter now; the caret goes to the first that refuses, else to the results once they are here. */
  function txsEnter(s, el) {
    if (txsFailed(s.answer)) { txsRetry(s); return; }
    if (el && (el.id === 'f-from' || el.id === 'f-to')) s.bad[el.id.slice(2)] = el.validity.badInput;
    txsCommit(s);
    var said = txsSaid(s);
    if (said.length) { focusField(s, said[0].field); render(); return; }
    s.toList = s.q !== '';
    render();
  }
  function txsRetry(s) { delete D[txsKey(s.q)]; txsAsked(s); render(); }
  /** The caret into a filter with what it holds selected, so typing replaces it. */
  function txsFocus(s, id) {
    focusField(s, id);
    var f = id.slice(2);
    if (s.values[f] !== undefined && id !== 'f-from' && id !== 'f-to') s.caret = [0, s.values[f].length];
    render();
  }
  function txsAmountId(s) { return s.range ? 'f-amin' : 'f-amt'; }
  function txsClearAll(s) {
    Object.keys(s.values).forEach(function (k) { s.values[k] = ''; });
    TXS_EXTRA.forEach(function (x) { s.has[x] = false; });
    s.range = false; s.direction = null; s.accountId = null; s.picking = false; s.asel = null; s.acctTried = false;
    s.bankAccountId = null; s.bad.from = false; s.bad.to = false;
    s.toList = false;
    txsCommit(s);
    focusField(s, 'f-desc');
    render();
  }
  /** One filter added (or, when it is there, the caret put in it). */
  function txsAdd(s, which) {
    if (which === 'bank') { txsBank(s); return; }
    s.has[which] = true;
    if (which === 'acct') s.picking = true;
    focusField(s, { date: 'f-from', acct: 'f-acct', note: 'f-note' }[which]);
    txsNow(s);
  }
  /** b: the bank account on show first, then each in turn, then the filter goes. */
  function txsBank(s) {
    if (!txsBanks()) return;
    var ids = BK.accounts().map(function (x) { return x.id; });
    if (!s.has.bank) { s.has.bank = true; s.bankAccountId = BK.account().id; }
    else {
      var at = ids.indexOf(s.bankAccountId);
      if (at === ids.length - 1) { s.has.bank = false; s.bankAccountId = null; } else s.bankAccountId = ids[at + 1];
    }
    txsNow(s);
  }
  /** One added filter taken away: the caret goes to the results when anything is still searched, else to Description. */
  function txsRemove(s, which) {
    s.has[which] = false;
    if (which === 'date') { s.values.from = ''; s.values.to = ''; s.bad.from = false; s.bad.to = false; }
    if (which === 'acct') { s.values.acct = ''; s.accountId = null; s.picking = false; s.asel = null; s.acctTried = false; }
    if (which === 'note') s.values.note = '';
    if (which === 'bank') s.bankAccountId = null;
    txsCommit(s);
    focusField(s, s.q !== '' ? 'none' : 'f-desc');
    render();
  }
  function txsAccount(s, id) {
    s.has.acct = true; s.accountId = id; s.values.acct = ''; s.picking = false; s.asel = null; s.acctTried = false;
    focusField(s, 'none');
    txsCommit(s);
  }
  function txsRange(s) {
    var v = s.values;
    if (!s.range) { v.amin = v.amt; v.amax = ''; v.amt = ''; s.range = true; focusField(s, v.amin === '' ? 'f-amin' : 'f-amax'); }
    else { v.amt = v.amin !== '' ? v.amin : v.amax; v.amin = ''; v.amax = ''; s.range = false; focusField(s, 'f-amt'); }
    txsNow(s);
  }
  function txsDirection(s, d) { s.direction = s.direction === d ? null : d; txsNow(s); }
  acts['txs-x'] = function () { txsClearAll(cur()); };
  acts['txs-retry'] = function () { txsRetry(cur()); };
  acts['txs-clr'] = function (f) {
    var s = cur();
    if (f === 'desc') s.values.desc = '';
    else { s.values.amt = ''; s.values.amin = ''; s.values.amax = ''; }
    focusField(s, f === 'desc' ? 'f-desc' : txsAmountId(s));
    txsNow(s);
  };
  acts['txs-range'] = function () { txsRange(cur()); };
  acts['txs-dir'] = function (d) { var s = cur(); s.direction = d === '' ? null : d; txsNow(s); };
  acts['txs-add'] = function (which) { txsAdd(cur(), which); };
  acts['txs-rm'] = function (which) { txsRemove(cur(), which); };
  acts['txs-bank'] = function (id) { var s = cur(); s.bankAccountId = id; txsNow(s); };
  acts['txs-acct'] = function () { var s = cur(); s.picking = true; focusField(s, 'f-acct'); render(); };
  acts['txs-pick'] = function (id) { var s = cur(); txsAccount(s, id); render(); };
  acts['txs-all'] = function () { go(searchScreen('txsearch', cur())); };
  /** The words a filter's esc says, and what it does: clear the box, take an empty added filter away, leave, or go back. */
  function txsEscape(s, el) {
    var f = el.id.slice(2), date = f === 'from' || f === 'to';
    if (s.values[f] !== '' || (date && (s.bad[f] || el.validity.badInput))) {
      return ['clear field', function () {
        s.values[f] = '';
        if (date) s.bad[f] = false;
        focusField(s, el.id);
        txsNow(s);
      }];
    }
    if ((date && s.values.from === '' && s.values.to === '' && !s.bad.from && !s.bad.to) || f === 'note') {
      return ['remove filter', function () { txsRemove(s, f === 'note' ? 'note' : 'date'); }];
    }
    if (txsAnySet(s)) return ['done typing', function () { s.focus = 'none'; el.blur(); render(); }];
    return ['back', back];
  }
  /** esc in the account box: clear what is typed, else back to the account chosen, else take the filter away. */
  function txsAcctEscape(s) {
    if (s.values.acct !== '') return ['clear', function () { s.values.acct = ''; s.asel = null; s.acctTried = false; focusField(s, 'f-acct'); txsNow(s); }];
    // Changing an account already chosen: esc keeps that one, so the filter is not taken away.
    if (s.accountId !== null) return ['done typing', function () { s.picking = false; focusField(s, 'none'); render(); }];
    return ['remove filter', function () { txsRemove(s, 'acct'); }];
  }
  /** enter in the account box: the account moved to, else the one whose code is exactly what was typed (411 when 4110 is there too). */
  function txsAcctEnter(s) {
    var typedA = s.values.acct.trim();
    if (!typedA) { txsEnter(s, null); return; }
    var pick = s.asel !== null && s.amatches[s.asel] ? s.amatches[s.asel] : codeMatches(codedAccounts(), typedA).exact;
    if (pick) { txsAccount(s, pick.id); render(); return; }
    s.acctTried = true;
    render();
  }
  fieldKeys.txsearch = function (k, el, s) {
    if (el.id === 'f-acct') {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        var list = s.amatches;
        if (list.length) s.asel = s.asel === null ? (k === 'ArrowDown' ? 0 : list.length - 1) : clamp(s.asel + (k === 'ArrowDown' ? 1 : -1), 0, list.length - 1);
        else if (k === 'ArrowDown' && s.values.acct === '' && !txsFailed(s.answer)) { txsEnter(s, null); return true; }
        render();
        return true;
      }
      if (k === '/' && s.values.acct === '') { go(searchScreen('txsearch', s)); return true; }
      if (k === 'Enter') { txsAcctEnter(s); return true; }
      if (k === 'Escape') { txsAcctEscape(s)[1](); return true; }
      return false;
    }
    var date = el.id === 'f-from' || el.id === 'f-to';
    if (k === 'Enter') { txsEnter(s, el); return true; }
    // In a date box the arrows step the day, month or year, as the browser does.
    if (k === 'ArrowDown' && !date) { if (!txsFailed(s.answer)) txsEnter(s, el); return true; }
    if (k === 'Escape') { txsEscape(s, el)[1](); return true; }
    return false;
  };
  /** The filter after the one with the caret, for the legend's tab (the tab key itself is the browser's). */
  function txsNextFilter(s) {
    var boxes = [].slice.call(app.querySelectorAll('.tf input, .tf button')).filter(function (x) { return x.offsetParent !== null && !x.classList.contains('off'); });
    var at = boxes.indexOf($(s.focus));
    var next = boxes[(at + 1) % boxes.length];
    if (next) next.focus();
  }
  keys.txsearch = function (api, s) {
    var add = api.add, a = s.answer, phone = window.innerWidth <= 720;
    var el = s.focus === 'none' ? null : $(s.focus);
    if (el && s.focus === 'f-acct') {
      var typedA = s.values.acct.trim(), ae = txsAcctEscape(s);
      if (typedA) add('enter', 'choose account', function () { txsAcctEnter(s); }, { pri: phone ? 5 : 0 });
      else if (a.kind === 'rows') add('enter', 'choose a result', function () { txsEnter(s, null); }, { pri: phone ? 5 : 0 });
      if (s.amatches.length) add('↓ ↑', 'accounts', function () {}, { keys: [], pri: 1 });
      if (!typedA) add('/', 'all codes', function () { go(searchScreen('txsearch', s)); }, { keys: [], pri: 2 });
      add('esc', ae[0], ae[1]);
      return;
    }
    if (el) {
      // The caret in a filter: these keys are typed there (the legend is for clicks). On a phone the keypad's own
      // search key is enter, so it steps aside before esc does.
      var e2 = txsEscape(s, el);
      if (txsFailed(a)) add('enter', 'try again', function () { txsRetry(s); }, { pri: phone ? 2 : 0 });
      else if (a.kind === 'rows') add('enter', 'choose a result', function () { txsEnter(s, el); }, { pri: phone ? 5 : 0 });
      add('tab', 'next filter', function () { txsNextFilter(s); }, { keys: [], pri: 3, hide: phone });
      add('esc', e2[0], e2[1]);
      return;
    }
    if (txsFailed(a)) add('enter', 'try again', function () { txsRetry(s); }, { pri: phone ? 2 : 0 });
    else if (s.lines && a.kind === 'rows') add('enter', 'open', s.open, { pri: phone ? 5 : 0 });
    if (s.lines && a.kind === 'rows') { api.sep(); listKeys(api, s); }
    api.sep();
    var fp = phone ? 4 : 1;
    add('s', 'description', function () { txsFocus(s, 'f-desc'); }, { set: 'filters', pri: fp });
    add('m', 'amount', function () { txsFocus(s, txsAmountId(s)); }, { set: 'filters', pri: fp });
    add('d', 'date', function () { if (s.has.date) txsFocus(s, 'f-from'); else txsAdd(s, 'date'); }, { set: 'filters', pri: fp });
    add('c', 'account', function () { s.has.acct = true; s.picking = true; txsFocus(s, 'f-acct'); }, { set: 'filters', pri: fp });
    add('n', 'note or question', function () { if (s.has.note) txsFocus(s, 'f-note'); else txsAdd(s, 'note'); }, { set: 'filters', pri: fp });
    if (txsBanks()) add('b', 'bank account', function () { txsBank(s); }, { set: 'filters', pri: fp });
    add('o', 'money out', function () { txsDirection(s, 'out'); }, { set: 'out / in', pri: 4 });
    add('i', 'money in', function () { txsDirection(s, 'in'); }, { set: 'out / in', pri: 4 });
    add('r', s.range ? 'exact' : 'range', function () { txsRange(s); }, { pri: 5 });
    add('/', 'all codes', function () { go(searchScreen('txsearch', s)); }, { pri: 5 });
    if (txsAnySet(s) || txsAnyOpen(s)) add('x', 'clear all', function () { txsClearAll(s); }, { pri: 1 });
    add('esc', 'back', back, { pri: 1 });
  };

  /** An account of the chart with nothing in it, opened from search on home: it gets no square until a line is filed under it. */
  views.account = function (s) {
    var c = BK.chartAccount(s.accountId);
    return endHtml('Nothing in ' + acctLabel(c) + ' yet.', [esc((/^[aeiou]/i.test(c.type) ? 'It is an ' : 'It is a ') + c.type + ' account, and a line you file under it gets ' +
      (c.defaultGst === 'gst' ? 'GST of one eleventh' : 'no GST') + ' unless you choose otherwise.')], 'esc', 'back');
  };
  keys.account = function (api) { api.add('esc', 'back', back); };

  // ═════════ bank rules ═════════
  views.rules = function (s) {
    var rs = BK.rules();
    if (!rs.length) {
      s.count = 0;
      return endHtml('No bank rules yet.', [
        'Write a rule for a bank description you always file under the same account, and reebooks will file matching lines straight away.',
        'Press ' + keyBtn('r', 'r-new') + ' to write your first rule.']);
    }
    s.open = function () { go(ruleForm(rs[s.sel].id)); };
    return '<section class="deck tall"><h2 class="ttl">Bank rules</h2>' +
      '<p class="go">Rules run from top to bottom on new imports, and matching transactions are filed straight away.</p>' +
      '<div class="rows" id="lrows" data-sortable="rules"></div><div class="folio" id="lfolio"></div></section>';
  };
  fills.rules = function (s) {
    var rs = BK.rules();
    if (!rs.length) return;
    fillMeasured(s, rs, function (r, i, on) {
      var c = BK.chartAccount(r.chartAccountId), b = bucketOfOrNull(c.id);
      return '<div class="bkr' + (on ? ' on' : '') + '" data-act="row" data-arg="' + i + '" data-row="' + i + '" data-drag="' + esc(r.id) + '">' +
        '<span class="pos">' + (i + 1) + '</span><span class="bnm rl">' + esc(ruleText(r)) + '</span>' +
        '<span class="bs">' + (b ? swHtml(b) : '') + esc(acctLabel(c) + ' · ' + defaultGstWord(r.gstKind)) +
        (on ? '<span class="la">' + laHtml([['edit', 'r-edit'], ['up', 'r-up'], ['down', 'r-down'], ['delete', 'r-del']]) + '</span>' : '') + '</span></div>';
    });
  };
  function selRule() { var s = cur(), rs = BK.rules(); return rs[clamp(s.sel || 0, 0, rs.length - 1)]; }
  function moveRule(id, to) {
    var r = BK.ruleOrNull(id), s = cur();
    quiet(step('Moved rule: "' + ruleName(r) + '"', { screen: 'rules' }, [{ type: 'moveRule', ruleId: id, position: to }]).then(function () {
      if (s.name === 'rules') { s.sel = to; render(); }
    }));
  }
  function nudgeRule(d) { var r = selRule(), to = r.position + d; if (to < 0 || to >= BK.rules().length) return; moveRule(r.id, to); }
  acts['r-new'] = function () { go(ruleForm(null)); };
  acts['r-edit'] = function () { go(ruleForm(selRule().id)); };
  acts['r-up'] = function () { nudgeRule(-1); };
  acts['r-down'] = function () { nudgeRule(1); };
  acts['r-del'] = function () { go({ name: 'delrule', ruleId: selRule().id }); };
  keys.rules = function (api, s) {
    var add = api.add, n = BK.rules().length;
    add('r', 'new rule', acts['r-new']);
    if (n) {
      add('e', 'edit', acts['r-edit'], { keys: ['e', 'Enter'], pri: 1 });
      add('u', 'move up', acts['r-up'], { pri: 3, hide: (s.sel || 0) === 0 });
      add('d', 'move down', acts['r-down'], { pri: 3, hide: (s.sel || 0) >= n - 1 });
      add(DEL, 'delete', acts['r-del'], { keys: KEYS.del, pri: 2 });
    }
    api.sep();
    if (BK.counts().filedByRulesUnseen > 0) add('f', 'filed by rules', acts.filed, { pri: 2 });
    if (n) listKeys(api, s);
    add('esc', 'back', back, { pri: 1 });
  };

  // ── writing or editing a rule ──
  function ruleForm(id) {
    var r = id === null ? null : BK.ruleOrNull(id);
    return {
      name: 'ruleform', ruleId: id,
      values: { terms: r ? r.terms.join(' ') : '', acct: '' },
      terms: r ? r.terms : null,
      direction: r ? r.direction : null,
      bankAccountId: r ? r.bankAccountId : null,
      accountId: r ? r.chartAccountId : null,
      gst: r ? r.gstKind : null,
      gstFrom: null, err: null, focus: 'f-terms', previewKey: null, asel: null
    };
  }
  /** The rule's account, chosen: its GST follows the account's default from the chart until the owner picks one by hand. */
  function ruleAccount(s, id) {
    var c = BK.chartAccount(id);
    s.accountId = id; s.values.acct = ''; s.asel = null; s.err = null;
    if (s.gst === null || s.gstFrom !== null) { s.gst = c.defaultGst; s.gstFrom = id; }
  }
  /** At most this many accounts are listed under the account field; the rest are a few more letters, or /, away. */
  var RULE_CHOICES = 8;
  /** The texts the rule matches: what was typed, one text. An edited rule that had several keeps them while unchanged. */
  function ruleTerms(s) {
    var text = s.values.terms.trim();
    if (s.terms && text === s.terms.join(' ')) return s.terms;
    return text ? [text] : [];
  }
  function rulePreview(s) {
    var terms = ruleTerms(s);
    if (!terms.length || s.direction === null) return null;
    var body = { terms: terms, direction: s.direction, bankAccountId: s.bankAccountId, ruleId: s.ruleId };
    var key = 'preview:' + JSON.stringify(body);
    return want(key, function () { return BK.request('POST', '/api/rules/preview', body); });
  }
  var previewTimer = null;
  typed.ruleform = function (s, field) {
    if (field === 'acct') {
      // Typing lists the accounts it fits and chooses none of them: enter takes the exact code or the row moved to.
      s.asel = null;
      render();
      return;
    }
    // The count follows the typing after a short pause, so it does not ask on every key.
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () { if (cur() === s) render(); }, 220);
  };
  views.ruleform = function (s) {
    var accts = BK.accounts();
    var pv = rulePreview(s), tip;
    if (!ruleTerms(s).length || s.direction === null) tip = 'Type part of the bank\'s text and choose money out, money in or either, to see how many unsorted transactions match.';
    else if (!pv || !pv.ok) tip = pv && pv.err ? pv.err : '';
    else if (pv.data.count === 0) tip = 'No unsorted transactions match right now, so this rule will apply to future imports.';
    else tip = pv.data.count === 1 ? '1 unsorted transaction matches this rule and will be filed right now.' : pv.data.count + ' unsorted transactions match this rule and will be filed right now.';
    s.count = pv && pv.ok ? pv.data.count : null;
    var dir = function (v, label) { return '<button data-act="rf-dir" data-arg="' + v + '" class="' + (s.direction === v ? 'on' : '') + '">' + label + '</button>'; };
    var chosen = s.accountId ? BK.chartAccount(s.accountId) : null, cb = chosen ? bucketOfOrNull(chosen.id) : null;
    var q = s.values.acct.trim(), matches = q ? searchMatches(q) : [];
    s.amatches = matches.slice(0, RULE_CHOICES);
    var from = s.gstFrom ? BK.chartAccount(s.gstFrom) : null;
    return '<section class="form wide"><p class="say" style="margin-bottom:1.2rem">' + (s.ruleId ? 'Edit bank rule' : 'A new bank rule') + '</p>' +
      '<label><span class="lbl">bank description contains · not case sensitive</span><input class="fld sm" id="f-terms" maxlength="200" placeholder="For example, AUSPOST or MELBOURNE PACKAGING" autocomplete="off"></label>' +
      '<div class="grp"><span class="lbl">direction</span><div class="pick">' + dir('out', 'Money out') + dir('in', 'Money in') + dir('any', 'Either') + '</div></div>' +
      (accts.length > 1 ? '<div class="grp"><span class="lbl">bank account · optional</span><div class="pick">' +
        '<button data-act="rf-acct" data-arg="" class="' + (s.bankAccountId === null ? 'on' : '') + '">Any bank account</button>' +
        accts.map(function (a) { return '<button data-act="rf-acct" data-arg="' + esc(a.id) + '" class="' + (s.bankAccountId === a.id ? 'on' : '') + '"><span>' + esc(a.name) + '</span></button>'; }).join('') + '</div></div>' : '') +
      '<div class="grp"><span class="lbl">account</span>' + (!BK.chart().length ? '<p class="tip">Import your chart of accounts first.</p>'
        : (chosen ? '<p class="chosen">' + (cb ? swHtml(cb) : '') + esc(acctLabel(chosen)) + ' <span class="q mono" style="font-weight:400">' + esc(acctKind(chosen) + ' · ' + chosen.taxCode) + '</span></p>' : '') +
          '<div class="acctrow"><input class="fld sm" id="f-acct" placeholder="Type a code or name" autocomplete="off" spellcheck="false">' +
          '<button class="cb-all" data-act="rf-all"><b>/</b><span>All codes</span></button></div>' +
          (s.amatches.length ? '<div class="choices">' + s.amatches.map(function (c, i) {
            var b = bucketOfOrNull(c.id);
            return '<button class="choice' + (i === s.asel ? ' on' : '') + '" data-act="rf-pick" data-arg="' + esc(c.id) + '"><span class="cn">' + (b ? swHtml(b) : '') + esc(acctLabel(c)) + '</span>' +
              '<span class="ce">' + esc(acctKind(c) + ' · ' + c.taxCode) + '</span></button>';
          }).join('') + '</div>' + (matches.length > RULE_CHOICES ? '<p class="tip" style="min-height:0">' + esc((matches.length - RULE_CHOICES) + ' more match, so keep typing or press / for every code.') + '</p>' : '')
            : q ? '<p class="tip">' + esc('No accounts match "' + q + '".') + '</p>' : '')) + '</div>' +
      '<div class="grp"><span class="lbl">gst</span><div class="pick">' +
      '<button data-act="rf-gst" data-arg="gst" class="' + (s.gst === 'gst' ? 'on' : '') + '">GST (one eleventh)</button>' +
      '<button data-act="rf-gst" data-arg="none" class="' + (s.gst === 'none' ? 'on' : '') + '">No GST</button></div>' +
      (from && s.gst === from.defaultGst ? '<p class="tip" style="margin-top:.4rem;min-height:0">' + esc('From ' + acctLabel(from) + '\'s chart tax rate (' + from.taxCode + ').') + '</p>' : '') + '</div>' +
      '<p class="tip">' + esc(tip) + '</p>' +
      (pv && pv.ok && pv.data.first.length ? '<div class="preview">' + pv.data.first.slice(0, 3).map(function (t) {
        return '<div class="pv"><span class="d">' + esc(dShort(t.date)) + '</span><span>' + esc(t.description) + '</span><span class="m">' + esc(money(t.amount)) + '</span></div>';
      }).join('') + (pv.data.count > 3 ? '<p class="tip" style="min-height:0">and ' + (pv.data.count - 3) + ' more.</p>' : '') + '</div>' : '') +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('rf-save', s.count ? 'Save rule and file ' + s.count : 'Save rule') + btnHtml('back', 'Cancel') + '</div></section>';
  };
  acts['rf-dir'] = function (v) { var s = cur(); s.direction = v; s.err = null; render(); };
  acts['rf-acct'] = function (v) { var s = cur(); s.bankAccountId = v === '' ? null : v; render(); };
  acts['rf-pick'] = function (id) { var s = cur(); ruleAccount(s, id); focusField(s, 'f-acct'); render(); };
  acts['rf-all'] = function () { go(searchScreen('rule', cur())); };
  acts['rf-gst'] = function (g) { var s = cur(); s.gst = g; s.gstFrom = null; s.err = null; render(); };
  function dirWord(d) { return d === 'out' ? 'money out' : d === 'in' ? 'money in' : 'money in or out'; }
  function saveRule() {
    var s = cur(), terms = ruleTerms(s);
    var dup = BK.rules().filter(function (r) {
      return r.id !== s.ruleId && r.direction === s.direction && r.bankAccountId === s.bankAccountId &&
        low(r.terms.join('\n')) === low(terms.join('\n'));
    })[0];
    if (!terms.length) s.err = 'Enter text from the bank description to match.';
    else if (s.direction === null) s.err = 'Choose money out, money in or either.';
    else if (s.accountId === null) s.err = 'Choose an account for matching transactions.';
    else if (s.gst === null) s.err = 'Choose the GST for matching transactions.';
    else if (dup) s.err = 'You already have a rule for "' + ruleName(dup) + '" (' + dirWord(dup.direction) + ').';
    if (s.err) { render(); return; }
    var fields = { terms: terms, direction: s.direction, bankAccountId: s.bankAccountId, chartAccountId: s.accountId, gstKind: s.gst };
    var name = terms.join(' + ');
    var action, label;
    if (s.ruleId === null) {
      action = Object.assign({ type: 'addRule', id: BK.newId() }, fields);
      label = s.count ? 'New rule "' + name + '" (' + s.count + ' filed)' : 'New rule: "' + name + '"';
    } else {
      action = Object.assign({ type: 'editRule', ruleId: s.ruleId }, fields);
      label = 'Edited rule: "' + name + '"';
    }
    quiet(step(label, { screen: 'rules' }, [action]).then(function () { if (cur() === s) back(); }));
  }
  acts['rf-save'] = saveRule;
  fieldKeys.ruleform = function (k, el, s) {
    if (el.id !== 'f-acct') { if (k === 'Enter') { saveRule(); return true; } return false; }
    var list = s.amatches || [], typedAcct = s.values.acct.trim();
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      if (list.length) { s.asel = s.asel === null ? (k === 'ArrowDown' ? 0 : list.length - 1) : clamp(s.asel + (k === 'ArrowDown' ? 1 : -1), 0, list.length - 1); render(); }
      return true;
    }
    if (k === '/' && s.values.acct === '') { go(searchScreen('rule', s)); return true; }
    if (k === 'Escape' && typedAcct) { s.values.acct = ''; s.asel = null; render(); return true; }
    if (k !== 'Enter') return false;
    if (!typedAcct) { saveRule(); return true; }
    // Enter chooses the account moved to, else the one whose code is exactly what was typed (662 when 662A is there too).
    var pick = s.asel !== null && list[s.asel] ? list[s.asel] : codeMatches(codedAccounts(), typedAcct).exact;
    if (pick) { ruleAccount(s, pick.id); render(); }
    return true;
  };
  keys.ruleform = function (api, s) {
    if (s.focus === 'f-acct' && s.values.acct.trim()) {
      api.add('enter', 'choose account', function () {}, { keys: [] });
      if (s.amatches && s.amatches.length) api.add('↓ ↑', 'accounts', function () {}, { keys: [] });
      api.add('esc', 'clear', function () {}, { keys: [] });
      return;
    }
    api.add('enter', 'save rule', saveRule);
    // In the description field / is a character; anywhere else it opens every code.
    if (BK.chart().length) api.add('/', 'all codes', acts['rf-all'], { hide: s.focus === 'f-terms', hiddenWorks: true });
    api.add('esc', 'cancel', back);
  };
  views.delrule = function (s) {
    var r = BK.ruleOrNull(s.ruleId), c = BK.chartAccount(r.chartAccountId);
    return '<section class="end"><p class="say">Delete this bank rule?</p>' +
      '<p class="go">' + esc('Rule: ' + ruleText(r) + ', into ' + acctLabel(c) + '. Transactions it already filed will stay where they are, and you can undo deleting it.') + '</p>' +
      '<div class="opts wk">' + optHtml('enter', 'dr-yes', 'Delete rule', '') + optHtml('esc', 'back', 'Cancel', '') + '</div></section>';
  };
  acts['dr-yes'] = function () {
    var s = cur(), r = BK.ruleOrNull(s.ruleId);
    quiet(step('Deleted rule: "' + ruleName(r) + '"', { screen: 'rules' }, [{ type: 'deleteRule', ruleId: r.id }]).then(function () { if (cur() === s) back(); }));
  };
  keys.delrule = function (api) { api.add('enter', 'delete rule', acts['dr-yes']); api.add('esc', 'cancel', back); };

  // ═════════ filed by rules ═════════
  views.filed = function (s) {
    s.dataKey = 'filed';
    var e = want('filed', get('/api/filed-by-rules'));
    if (e.err) return errHtml('Could not load what your rules filed.', e.err);
    if (!e.ok) return waitHtml();
    s.groups = e.data.rules;
    s.lines = srcLines({ kind: 'filed', key: 'filed' });
    s.open = function () { openLine(s, 'filed'); };
    if (!s.lines.length) {
      s.count = 0;
      return s.worked ? endHtml('All checked.', [], 'esc')
        : endHtml('Nothing new filed by your rules.', ['When one of your rules files a transaction, it will show up here for you to check.'], 'esc');
    }
    return '<section class="lst"><header class="lh"><div class="lt"><h2>Filed by rules</h2><span class="n">' + s.lines.length + '</span></div>' +
      '<div class="rt"><button class="bt" data-act="fr-seen">k · Mark all checked</button></div></header>' +
      colsHtml(false) + '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  fills.filed = function (s) {
    if (!s.lines || !s.lines.length) return;
    var items = [];
    s.groups.forEach(function (g) {
      var c = BK.chartAccount(g.rule.chartAccountId), b = bucketOfOrNull(c.id);
      items.push({ head: '<div class="gh">' + (b ? swHtml(b) : '') + '<span class="ghn">' + esc('Your rule ' + g.rule.terms.map(function (x) { return '"' + x + '"'; }).join(' and ') +
        ' → ' + acctLabel(c) + (g.ruleDeleted ? ' (rule deleted since)' : '')) + '</span></div>' });
      g.lines.forEach(function (t) { items.push({ row: t }); });
    });
    fillRows(s, items, function (t, i, on) { return lineRow(t, i, on, laHtml([['open', 'fr-open'], ['pull back out', 'fr-out']])); });
  };
  acts['fr-open'] = function () { openLine(cur(), 'filed'); };
  acts['fr-out'] = function () {
    var s = cur(), t = s.lines[s.sel];
    if (!t) return;
    s.worked = true;
    quiet(unsortLine(t, s));
  };
  acts['fr-seen'] = function () {
    var s = cur(), ids = s.lines.map(function (t) { return t.id; });
    if (!ids.length) return;
    s.worked = true;
    quiet(step('Checked ' + plural(ids.length, 'rule-filed line', 'rule-filed lines'), { screen: 'filed' }, [{ type: 'seeFilings', transactionIds: ids }]));
  };
  keys.filed = function (api, s) {
    var add = api.add;
    if (s.lines && s.lines.length) {
      add('enter', 'open', acts['fr-open']);
      add('u', 'pull back out', acts['fr-out'], { pri: 1 });
      add('k', 'mark all checked', acts['fr-seen'], { pri: 1 });
      api.sep();
      api.add('↓', 'next', function () { selMove(s, 1); }, { keys: ['ArrowDown', 'j'], set: 'choose', repeat: true, pri: 3 });
      api.add('↑', 'previous', function () { selMove(s, -1); }, { keys: ['ArrowUp'], set: 'choose', repeat: true, pri: 3 });
      pageKeys(api, s.pg, function (d) { selTurn(s, d); });
    }
    add('r', 'rules', function () { go({ name: 'rules', sel: 0 }); }, { pri: 3 });
    txsKeys(api, 3);
    add('esc', 'back', back, { pri: 1 });
  };

  // ═════════ not sure ═════════
  views.notsure = function (s) {
    s.dataKey = 'notsure';
    var e = want('notsure', get('/api/not-sure'));
    if (e.err) return errHtml('Could not load Not sure.', e.err);
    if (!e.ok) return waitHtml();
    s.lines = e.data.lines.slice().reverse();
    s.open = function () { openLine(s, 'notsure'); };
    if (!s.lines.length) {
      s.count = 0;
      return s.worked ? endHtml('Nothing left in Not sure.', ['Every transaction that was here now has a place.'], 'esc')
        : endHtml('Nothing in Not sure.', ['Press u while sorting to park a transaction here with a question for your accountant.'], 'esc');
    }
    return '<section class="lst ns"><header class="lh"><div class="lt"><h2>Not sure</h2><span class="n">' + s.lines.length + '</span></div></header>' +
      '<p class="fldr-note">These lines stay out of your coded Xero file and go into a short separate file for your accountant.</p>' +
      '<div class="lh lcols"><span class="cl">date</span><span class="cl">description and question</span><span class="cl r">amount</span></div>' +
      '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  fills.notsure = function (s) {
    if (!s.lines || !s.lines.length) return;
    fillRows(s, s.lines.map(function (t) { return { row: t }; }), function (t, i, on) {
      return '<div class="lr' + (on ? ' on' : '') + '" data-act="row" data-arg="' + i + '" data-row="' + i + '">' +
        '<span class="d">' + esc(dShort(t.date)) + '</span>' +
        '<span class="s"><span class="s2"><span class="st">' + esc(t.description) + '</span>' +
        '<span class="q">' + esc(t.question ? t.question : 'No question added') + '</span></span>' +
        (on ? '<span class="la">' + laHtml([['open', 'ns-open'], ['move', 'ns-move'], ['question', 'ns-q'], ['back to unsorted', 'ns-out']]) + '</span>' : '') + '</span>' +
        amountCell(t.amount) + '</div>';
    });
  };
  function selNs() { var s = cur(); return s.lines && s.lines[s.sel]; }
  acts['ns-open'] = function () { openLine(cur(), 'notsure'); };
  acts['ns-move'] = function () { var t = selNs(); if (t) { cur().worked = true; go(moveScreen(t.id)); } };
  acts['ns-q'] = function () {
    var s = cur();
    openLine(s, 'notsure');
    var t = cur();
    if (t.name === 'txn') { t.step = 'question'; t.values.question = selNsQuestion(s); focusField(t, 'f-question'); render(); }
  };
  function selNsQuestion(s) { var t = s.lines[s.sel]; return t.question || ''; }
  acts['ns-out'] = function () { var t = selNs(); if (t) { cur().worked = true; quiet(unsortLine(t, cur())); } };
  keys.notsure = function (api, s) {
    var add = api.add;
    if (s.lines && s.lines.length) {
      add('enter', 'open', acts['ns-open']);
      add('m', 'move to account', acts['ns-move'], { pri: 1 });
      add('q', 'edit question', acts['ns-q'], { pri: 2 });
      add('u', 'back to unsorted', acts['ns-out'], { pri: 2 });
      api.sep();
      listKeys(api, s);
    }
    txsKeys(api, 3);
    add('esc', 'back', back, { pri: 1 });
  };

  // ═════════ bank accounts ═════════
  var syncing = {};          // bank account id -> true while a sync asked for here is running
  function lastCsvImport(acctId) {
    var e = want('imports', get('/api/imports'));
    if (!e.ok) return undefined;
    return e.data.filter(function (i) { return i.kind === 'csv' && i.bankAccountId === acctId; })[0] || null;
  }
  function acctStatus(a) {
    if (a.feed === null) {
      var last = lastCsvImport(a.id);
      if (last === undefined) return 'CommBank CSV';
      return 'CommBank CSV · ' + (last ? 'last import ' + dShort(ymd(new Date(last.createdAt))) : 'no imports yet');
    }
    if (syncing[a.id]) return 'Practice bank feed · syncing';
    if (a.feed.lastError !== null) return 'Practice bank feed · sync failed';
    return 'Practice bank feed · ' + (a.feed.lastSyncAt === null ? 'not synced yet' : 'synced ' + whenMs(a.feed.lastSyncAt));
  }
  views.accounts = function (s) {
    var list = BK.accounts();
    if (!list.length) {
      s.count = 0;
      return '<section class="end"><p class="say">No bank accounts yet.</p><div class="opts">' +
        optHtml('h', 'ac-add', 'Add a bank account', 'CommBank CSV or a practice bank feed.') + '</div></section>';
    }
    s.open = function () { acctMain(list[s.sel]); };
    return '<section class="deck tall"><h2 class="ttl">Bank accounts</h2><div class="rows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  fills.accounts = function (s) {
    var list = BK.accounts();
    if (!list.length) return;
    fillMeasured(s, list, function (a, i, on) {
      var la = a.feed === null ? [['import csv', 'ac-main'], ['rename', 'ac-edit'], ['remove', 'ac-rm']] : [['sync now', 'ac-main'], ['rename', 'ac-edit'], ['remove', 'ac-rm']];
      return '<div class="acr' + (on ? ' on' : '') + '" data-act="row" data-arg="' + i + '" data-row="' + i + '"><span class="ae">' + esc(a.name) + '</span>' +
        '<span class="as">' + esc(acctStatus(a)) + (on ? '<span class="la">' + laHtml(la) + '</span>' : '') + '</span>' +
        (a.feed !== null && a.feed.lastError !== null ? '<span class="ar">' + esc(a.feed.lastError) + ' (' + esc(whenMs(a.feed.lastErrorAt)) + ')</span>' : '') + '</div>';
    });
  };
  function selAcct() { var s = cur(), l = BK.accounts(); return l[clamp(s.sel || 0, 0, l.length - 1)]; }
  function acctMain(a) { if (a.feed === null) startCsvImport(a.id); else syncNow(a.id); }
  function syncNow(id) {
    var a = BK.accountById(id);
    syncing[id] = true;
    render();
    send('POST', '/api/bank-accounts/' + encodeURIComponent(id) + '/feed/sync').then(function (r) {
      delete syncing[id];
      var parts = [plural(r.added, 'new line', 'new lines')];
      if (r.filedByRules) parts.push(r.filedByRules + ' filed by your rules');
      if (r.alreadyHeld) parts.push(r.alreadyHeld + ' already held');
      if (r.coveredByHistory) parts.push(r.coveredByHistory + ' covered by history');
      setNotice('Synced ' + a.name + ': ' + parts.join(', '));
      render();
    }, function (err) { delete syncing[id]; showErr(err); });
  }
  acts['ac-add'] = function () { go({ name: 'addacct' }); };
  acts['ac-main'] = function () { acctMain(selAcct()); };
  acts['ac-edit'] = function () { var a = selAcct(); go({ name: 'acctform', acctId: a.id, values: { name: a.name }, err: null, focus: 'f-name' }); };
  acts['ac-rm'] = function () { go({ name: 'rmacct', acctId: selAcct().id }); };
  keys.accounts = function (api, s) {
    var add = api.add, list = BK.accounts();
    if (list.length) {
      var a = selAcct();
      add('enter', a.feed === null ? 'import csv' : 'sync now', acts['ac-main']);
      add('e', 'rename', acts['ac-edit'], { pri: 2 });
      add(DEL, 'remove', acts['ac-rm'], { keys: KEYS.del, pri: 3 });
    }
    api.sep();
    add('h', 'add bank account', acts['ac-add'], { pri: 1 });
    add('c', 'chart of accounts', function () { go(chartScreen()); }, { pri: 3 });
    add('l', 'accountant\'s history', function () { go({ name: 'histhub' }); }, { pri: 3 });
    api.sep();
    if (list.length) listKeys(api, s);
    add('esc', 'back', back, { pri: 1 });
  };
  views.acctform = function (s) {
    return '<section class="form g"><p class="say">Rename ' + esc(BK.accountById(s.acctId).name) + '</p>' +
      fieldHtml('name', 'account name', { max: 80 }) +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('af-save', 'Save') + btnHtml('back', 'Cancel') + '</div></section>';
  };
  acts['af-save'] = function () {
    var s = cur(), name = s.values.name.trim();
    if (!name) { s.err = 'Give the bank account a name.'; render(); return; }
    send('PATCH', '/api/bank-accounts/' + encodeURIComponent(s.acctId), { name: name }).then(function () { if (cur() === s) back(); }, function (err) { s.err = err.message; render(); });
  };
  fieldKeys.acctform = function (k) { if (k === 'Enter') { acts['af-save'](); return true; } return false; };
  keys.acctform = function (api) { api.add('enter', 'save', acts['af-save']); api.add('esc', 'cancel', back); };
  views.rmacct = function (s) {
    var a = BK.accountById(s.acctId);
    if (a.lines > 0) {
      return endHtml(a.name + ' cannot be removed.', [esc('It holds ' + plural(a.lines, 'transaction', 'transactions') + ', and reebooks only removes a bank account that holds none.')], 'esc', 'back');
    }
    return '<section class="end"><p class="say">Remove ' + esc(a.name) + ' from reebooks?</p>' +
      '<p class="go">It holds no transactions, and removing it cannot be undone.</p>' +
      '<div class="opts wk">' + optHtml('enter', 'rm-yes', 'Remove bank account', '') + optHtml('esc', 'back', 'Cancel', '') + '</div></section>';
  };
  acts['rm-yes'] = function () {
    var s = cur();
    send('DELETE', '/api/bank-accounts/' + encodeURIComponent(s.acctId)).then(function () { V.stack.pop(); render(); }, showErr);
  };
  keys.rmacct = function (api, s) {
    if (BK.accountById(s.acctId).lines > 0) { api.add('esc', 'back', back, { keys: ['Escape', 'Enter'] }); return; }
    api.add('enter', 'remove bank account', acts['rm-yes']);
    api.add('esc', 'cancel', back);
  };

  // ── adding one ──
  views.addacct = function () {
    return '<section class="end"><p class="say">Add a bank account</p><p class="go">Choose how transactions arrive for this account.</p><div class="opts">' +
      optHtml('1', 'aa-csv', 'CommBank CSV', 'Import CSV files exported from CommBank.') +
      optHtml('2', 'aa-feed', 'Practice bank feed (Up API)', 'Connect to a practice bank that speaks Up\'s API.') + '</div></section>';
  };
  acts['aa-csv'] = function () { swap({ name: 'addcsv', values: { name: '' }, err: null, focus: 'f-name' }); };
  acts['aa-feed'] = function () { swap({ name: 'addfeed', values: { name: '', url: '', token: '' }, err: null, focus: 'f-name', test: null, feedAccounts: null, feedAccountId: null, busy: false }); };
  keys.addacct = function (api) { api.add('1', 'commbank csv', acts['aa-csv']); api.add('2', 'practice bank feed', acts['aa-feed']); api.sep(); api.add('esc', 'back', back); };
  views.addcsv = function (s) {
    return '<section class="form g"><p class="say">Add a CommBank account</p>' +
      fieldHtml('name', 'account name', { ph: 'For example, CommBank Business', max: 80 }) +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('ad-save', 'Save account') + btnHtml('back', 'Back') + '</div></section>';
  };
  acts['ad-save'] = function () {
    var s = cur(), name = s.values.name.trim();
    if (!name) { s.err = 'Give the bank account a name.'; render(); return; }
    send('POST', '/api/bank-accounts', { name: name }).then(function (a) {
      BK.setAccount(a.id);
      if (cur() === s) back();
    }, function (err) { s.err = err.message; render(); });
  };
  fieldKeys.addcsv = function (k) { if (k === 'Enter') { acts['ad-save'](); return true; } return false; };
  keys.addcsv = function (api) { api.add('enter', 'save account', acts['ad-save']); api.add('esc', 'back', back); };

  views.addfeed = function (s) {
    var t = s.test, rows = '';
    if (t) {
      rows = '<div class="tests"><b>Feed</b><span class="r">' + esc(t.state === 'checking' ? 'Checking' : t.state === 'ok' ? 'Connected · found ' + plural(t.accounts.length, 'account', 'accounts') : 'Could not connect') + '</span>' +
        (t.state === 'err' ? '<span class="r" style="color:var(--ink)">' + esc(t.err) + '</span>' : '') + '</div>';
    }
    var pickHtml = '';
    if (t && t.state === 'ok') {
      pickHtml = '<div class="grp"><span class="lbl">which account on this feed</span><div class="pick">' + t.accounts.map(function (fa) {
        return '<button data-act="fd-pick" data-arg="' + esc(fa.id) + '" class="' + (s.feedAccountId === fa.id ? 'on' : '') + '"><span>' + esc(fa.name + ' · ' + fa.ownership) + '</span></button>';
      }).join('') + '</div></div>';
    }
    return '<section class="form g wide"><p class="say">Connect a practice bank feed</p>' +
      '<p class="go">This speaks Up\'s public API and brings in settled transactions by itself.</p>' +
      fieldHtml('name', 'account name', { ph: 'For example, Practice Up Account', max: 80 }) +
      fieldHtml('url', 'bank server address', { ph: 'http://127.0.0.1:4100/api/v1', sm: true }) +
      fieldHtml('token', 'access token', { type: 'password', ph: 'Paste the personal access token', sm: true }) +
      rows + pickHtml +
      '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
      '<div class="bts">' + btnHtml('fd-test', 'Test connection', s.busy) + btnHtml('fd-save', s.busy ? 'Connecting' : 'Connect account', s.busy || !(t && t.state === 'ok')) + btnHtml('back', 'Back') + '</div></section>';
  };
  function feedBody(s) { return { baseUrl: s.values.url.trim().replace(/\/+$/, ''), token: s.values.token.trim() }; }
  function feedTest() {
    var s = cur(), v = s.values;
    if (!v.url.trim()) { s.err = 'Enter the bank server address.'; focusField(s, 'f-url'); render(); return; }
    if (!v.token.trim()) { s.err = 'Paste the access token.'; focusField(s, 'f-token'); render(); return; }
    s.test = { state: 'checking' }; s.err = null; s.feedAccountId = null; render();
    BK.request('POST', '/api/feed/accounts', feedBody(s)).then(function (list) {
      s.test = { state: 'ok', accounts: list, url: feedBody(s).baseUrl, token: feedBody(s).token };
      // Only one account on the feed: there is nothing to choose between.
      if (list.length === 1) s.feedAccountId = list[0].id;
      if (cur() === s) render();
    }, function (err) {
      s.test = { state: 'err', err: err.message };
      if (cur() === s) render();
    });
  }
  function feedSave() {
    var s = cur(), name = s.values.name.trim(), body = feedBody(s);
    if (!name) { s.err = 'Give the bank account a name.'; focusField(s, 'f-name'); render(); return; }
    if (!s.test || s.test.state !== 'ok' || s.test.url !== body.baseUrl || s.test.token !== body.token) { s.err = 'Test the connection first.'; render(); return; }
    if (s.feedAccountId === null) { s.err = 'Choose which account on this feed to connect.'; render(); return; }
    s.busy = true; s.err = null; render();
    var made = null;
    send('POST', '/api/bank-accounts', { name: name }).then(function (a) {
      made = a;
      return send('POST', '/api/bank-accounts/' + encodeURIComponent(a.id) + '/feed', { baseUrl: body.baseUrl, token: body.token, feedAccountId: s.feedAccountId });
    }).then(function (a) {
      BK.setAccount(a.id);
      swap({ name: 'feeddone', acctId: a.id });
    }, function (err) {
      s.busy = false; s.err = err.message;
      // The account was made for this feed and nothing else: it goes again, so a retry does not meet a name in use.
      if (made !== null) quiet(send('DELETE', '/api/bank-accounts/' + encodeURIComponent(made.id)));
      render();
    });
  }
  acts['fd-test'] = feedTest;
  acts['fd-save'] = feedSave;
  acts['fd-pick'] = function (id) { cur().feedAccountId = id; render(); };
  fieldKeys.addfeed = function (k, el, s) {
    if (k !== 'Enter') return false;
    var order = ['name', 'url', 'token'], at = order.indexOf(el.id.slice(2));
    if (at < order.length - 1) { focusField(s, 'f-' + order[at + 1]); render(); return true; }
    if (s.test && s.test.state === 'ok') feedSave(); else feedTest();
    return true;
  };
  keys.addfeed = function (api, s) {
    api.add('enter', s.test && s.test.state === 'ok' ? 'connect account' : 'next', function () {}, { keys: [] });
    api.add('esc', 'back', back);
  };
  views.feeddone = function (s) {
    var a = BK.accountById(s.acctId);
    var lines = a.feed.lastError !== null
      ? ['The first sync did not work: ' + esc(a.feed.lastError), 'Open bank accounts and choose sync now to try again.']
      : [esc(plural(a.lines, 'transaction', 'transactions') + ' came in with the first sync.')];
    return endHtml(a.name + ' is connected.', lines, 'enter');
  };
  keys.feeddone = function (api) { api.add('enter', 'home', goHome, { keys: ['Enter', 'Escape'] }); };

  // ═════════ importing a CommBank CSV ═════════
  function startCsvImport(acctId) { go({ name: 'importcsv', acctId: acctId, state: 'pick' }); }
  function heldUntil(acctId) {
    var e = want('imports', get('/api/imports'));
    if (!e.ok) return null;
    var tos = e.data.filter(function (i) { return i.kind === 'csv' && i.bankAccountId === acctId; }).map(function (i) { return i.to; }).sort();
    return tos.length ? tos[tos.length - 1] : null;
  }
  views.importcsv = function (s) {
    var a = BK.accountById(s.acctId);
    if (s.state === 'pick') {
      var held = heldUntil(a.id);
      return '<section class="form g"><p class="say">Import a CommBank CSV</p>' +
        '<p class="go" style="margin:-.9rem 0 .8rem">For ' + esc(a.name) + '. Choose a CSV downloaded from CommBank, or drop it anywhere on this page.</p>' +
        (held ? '<p class="go" style="margin:0 0 1rem">reebooks holds lines from CommBank up to ' + esc(dPlain(held)) + '. Overlapping exports are fine.</p>' : '') +
        '<div class="bts">' + btnHtml('ic-pick', 'Choose CSV file') + btnHtml('back', 'Back') + '</div></section>';
    }
    if (s.state === 'reading') return endHtml('Checking ' + s.file + '.', []);
    if (s.state === 'refused') {
      return '<section class="end"><p class="say">' + esc(s.kind === 'gap' ? 'This file leaves a gap.' : s.kind === 'conflict' ? 'This file disagrees with earlier lines.' : 'Could not import this file.') + '</p>' +
        '<p class="go ink">' + esc(s.err) + '</p>' +
        '<p class="go">' + esc(s.kind === 'conflict' ? 'Check that you exported the right CommBank account and that the file has not been edited, then try again. Nothing was imported.' : 'Nothing was imported.') + '</p>' +
        '<p class="go">Press ' + keyBtn('r', 'ic-pick') + ' to choose another file.</p></section>';
    }
    if (s.state === 'unreadable') {
      return '<section class="end"><p class="say">Could not read this file.</p><p class="go ink">' + esc(s.err) + '</p><p class="go">Nothing was imported.</p>' +
        '<p class="go">Press ' + keyBtn('r', 'ic-pick') + ' to choose another file.</p></section>';
    }
    var r = s.result, ready = r.added - r.filedByRules, lines = [];
    if (r.added > 0) lines.push(esc(ready === 1 ? '1 new transaction ready to sort.' : ready + ' new transactions ready to sort.'));
    if (r.filedByRules > 0) lines.push(esc(r.filedByRules + ' filed straight away by your rules.'));
    if (r.alreadyHeld > 0) lines.push(esc(r.alreadyHeld + ' already in reebooks, skipped.'));
    if (r.coveredByHistory > 0) lines.push(esc(r.coveredByHistory + ' covered by your accountant\'s history, skipped.'));
    if (r.balanceCheck) {
      var bc = r.balanceCheck;
      lines.push(esc(bc.agrees
        ? 'Opening balance matches your accountant\'s history (' + money(bc.ledgerClosing) + ' on ' + dPlain(bc.ledgerTo) + ').'
        : 'Balance check did not match your accountant\'s history: history ended at ' + money(bc.ledgerClosing) + ' on ' + dPlain(bc.ledgerTo) +
          ', while this file opens at ' + money(bc.fileOpening) + ' on ' + dPlain(bc.fileFrom) + ' (a difference of ' + money(bc.fileOpening - bc.ledgerClosing) + ').'));
    }
    if (ready > 0) lines.push('Press ' + keyBtn('enter', 'ic-sort') + ' to start sorting' + (r.filedByRules > 0 ? ', or ' + keyBtn('f', 'filed') + ' to check what your rules filed.' : '.'));
    else if (r.filedByRules > 0) lines.push('Press ' + keyBtn('f', 'filed') + ' to check what your rules filed, or ' + keyBtn('enter', 'home') + ' to go home.');
    else lines.push('Press ' + keyBtn('enter', 'home') + ' to go home.');
    return '<section class="end"><p class="say">' + (r.added > 0 ? 'Import finished.' : 'Nothing new in this file.') + '</p>' +
      lines.map(function (l) { return '<p class="go">' + l + '</p>'; }).join('') + '</section>';
  };
  function csvChosen(s, files) {
    var f = files[0];
    s.state = 'reading'; s.file = f.name; render();
    var up = BK.upload('/api/bank-accounts/' + encodeURIComponent(s.acctId) + '/imports/csv', 'file', [f], null, null);
    V.busy++;
    up.promise.then(function (r) {
      V.busy--;
      s.state = 'done'; s.result = r;
      forget('imports');
      render();
    }, function (err) {
      V.busy--;
      if (err.status === 409 || err.status === 422) {
        s.state = err.status === 422 ? 'unreadable' : 'refused';
        s.kind = err.body && err.body.kind ? err.body.kind : null;
        s.err = err.message;
        render();
        return;
      }
      s.state = 'pick';
      showErr(err);
    });
  }
  acts['ic-pick'] = function () { var s = cur(); chooseFiles(false, '.csv,text/csv', function (files) { csvChosen(s, files); }); };
  acts['ic-sort'] = function () { var s = cur(); BK.setAccount(s.acctId); V.stack = [{ name: 'home' }]; startSort(); };
  drops.importcsv = function (files, s) {
    if (s.state === 'reading' || s.state === 'done') return false;
    if (files) csvChosen(s, files);
  };
  keys.importcsv = function (api, s) {
    var add = api.add;
    if (s.state === 'pick') { add('enter', 'choose file', acts['ic-pick']); add('esc', 'back', back); return; }
    if (s.state === 'reading') return;
    if (s.state === 'refused' || s.state === 'unreadable') { add('r', 'choose another file', acts['ic-pick']); add('esc', 'back', back); return; }
    var r = s.result;
    if (r.added - r.filedByRules > 0) add('enter', 'start sorting', acts['ic-sort']); else add('enter', 'home', goHome);
    if (r.filedByRules > 0) add('f', 'filed by rules', acts.filed);
    add('esc', 'home', goHome);
  };
  tops.importcsv = function (s) { var a = BK.account(); return a && a.id !== s.acctId ? 'into ' + low(BK.accountById(s.acctId).name) : ''; };

  // ═════════ the chart of accounts ═════════
  function chartScreen() { return { name: 'chart', state: 'pick' }; }
  views.chart = function (s) {
    var chart = BK.chart();
    if (s.state === 'pick') {
      var last = null, imps = want('imports', get('/api/imports'));
      if (imps.ok) last = imps.data.filter(function (i) { return i.kind === 'chart'; })[0] || null;
      return '<section class="form g"><p class="say">Chart of accounts</p>' +
        '<p class="go" style="margin:-.9rem 0 1rem">' + (chart.length
          ? esc(plural(chart.length, 'account', 'accounts') + ' loaded' + (last ? ' (last updated ' + dPlain(ymd(new Date(last.createdAt))) + ')' : '') + '. Drop a newer ChartOfAccounts.csv file to update it without changing any transactions you have already sorted.')
          : 'Choose the ChartOfAccounts.csv file exported from Xero, or drop it anywhere on this page.') + '</p>' +
        '<div class="bts">' + btnHtml('ch-pick', 'Choose CSV file') + btnHtml('back', 'Back') + '</div></section>';
    }
    if (s.state === 'reading') return endHtml('Checking ' + s.file + '.', []);
    if (s.state === 'error') {
      return '<section class="end"><p class="say">Could not read that chart.</p><p class="go ink">' + esc(s.err) + '</p>' +
        '<p class="go">Press ' + keyBtn('r', 'ch-pick') + ' to choose another file.</p></section>';
    }
    var r = s.result;
    if (s.first) {
      var bank = r.chart.filter(function (c) { return c.code === null; }).length;
      return '<section class="end"><p class="say">Chart imported.</p>' +
        '<p class="go">' + esc(plural(r.chart.length, 'account', 'accounts') + ' loaded from ' + s.file + ' (' + (r.chart.length - bank) + ' coded accounts and ' + plural(bank, 'bank account', 'bank accounts') + ').') + '</p>' +
        '<p class="go">Press ' + keyBtn('enter', 'home') + ' to go home.</p></section>';
    }
    return '<section class="end"><p class="say">Chart updated.</p>' +
      '<p class="go">' + esc(r.added + ' added, ' + r.updated + ' updated and ' + r.removed + ' removed. Transactions you already sorted were kept.') + '</p>' +
      '<p class="go">Press ' + keyBtn('enter', 'home') + ' to go home.</p></section>';
  };
  function chartChosen(s, files) {
    var f = files[0];
    s.first = BK.chart().length === 0;
    s.state = 'reading'; s.file = f.name; render();
    V.busy++;
    BK.upload('/api/imports/chart', 'file', [f], null, null).promise.then(function (r) {
      V.busy--; s.state = 'done'; s.result = r; forget('imports');
      // Opened from a line that could not be sorted for want of a chart: straight back to it, ready for a code.
      if (s.from === 'sort' && cur() === s) { setNotice('Chart imported · ' + plural(r.chart.length, 'account', 'accounts')); back(); return; }
      render();
    }, function (err) {
      V.busy--;
      if (err.status >= 400 && err.status < 500) { s.state = 'error'; s.err = err.message; render(); return; }
      s.state = 'pick'; showErr(err);
    });
  }
  acts['ch-pick'] = function () { var s = cur(); chooseFiles(false, '.csv,text/csv', function (files) { chartChosen(s, files); }); };
  drops.chart = function (files, s) { if (s.state === 'reading') return false; if (files) chartChosen(s, files); };
  keys.chart = function (api, s) {
    var add = api.add;
    if (s.state === 'pick') { add('enter', 'choose file', acts['ch-pick']); add('esc', 'back', back); return; }
    if (s.state === 'reading') return;
    if (s.state === 'error') { add('r', 'choose another file', acts['ch-pick']); add('esc', 'back', back); return; }
    add('enter', 'home', goHome, { keys: ['Enter', 'Escape'] });
  };

  // ═════════ your accountant's history: the ledger ═════════
  function ledgerScreen() { return { name: 'ledger', state: 'pick', mapping: {}, err: null }; }
  views.ledger = function (s) {
    if (s.state === 'pick') {
      return '<section class="form g"><p class="say">Import your accountant\'s history</p>' +
        '<p class="go" style="margin:-.9rem 0 1rem">Choose the Account Transactions (.xlsx) report from Xero, or drop it anywhere on this page. It comes in as read-only history, and your own sorting starts the day after it ends.</p>' +
        '<div class="bts">' + btnHtml('lg-pick', 'Choose Excel file') + btnHtml('back', 'Back') + '</div></section>';
    }
    if (s.state === 'reading') return endHtml('Checking ' + s.file.name + '.', ['This takes a few seconds for a year of history.']);
    if (s.state === 'importing') return endHtml('Bringing in ' + s.file.name + '.', []);
    if (s.state === 'error') {
      return '<section class="end"><p class="say">Could not read that ledger.</p><p class="go ink">' + esc(s.err) + '</p>' +
        '<p class="go">Press ' + keyBtn('r', 'lg-pick') + ' to choose another file.</p></section>';
    }
    if (s.state === 'review') {
      var p = s.preview, total = p.bankAccounts.reduce(function (n, b) { return n + b.lines; }, 0);
      var leaving = p.bankAccounts.filter(function (b) { return s.mapping[b.name] === 'leave'; });
      var probs = [];
      if (p.leftOut.manualJournalLines > 0) probs.push(p.leftOut.manualJournalLines + ' manual journal lines in this report will be left out because they are not bank transactions.');
      if (leaving.length) probs.push('Accounts marked "Leave out" will not be imported: ' + leaving.map(function (b) { return b.name; }).join(', ') + '.');
      return '<section class="form wide" style="margin-top:0"><p class="say" style="margin-bottom:.4rem">Review history before importing</p>' +
        '<p class="go">' + esc(p.organisation + ' · ' + dRange(p.from, p.to) + ' · ' + plural(total, 'bank transaction', 'bank transactions') + ' across ' + plural(p.bankAccounts.length, 'bank account', 'bank accounts') + '.') + '</p>' +
        '<p class="go">Each account\'s history ends on its last line in this report, and bank lines after that day are yours to sort.</p>' +
        '<div style="margin-top:1rem;border-top:1px solid var(--ink)">' + p.bankAccounts.map(function (b, i) {
          var v = s.mapping[b.name] || '';
          return '<div class="maprow"><div><div class="mn">' + esc(b.name) + '</div><div class="ms">' + esc(plural(b.lines, 'line', 'lines') + ' · opening ' + money(b.opening) + ' · closing ' + money(b.closing) + (b.lastLine === null ? '' : ' · last line ' + dPlain(b.lastLine))) +
            (v === 'new' ? '<br>' + esc('Goes into a new bank account called "' + b.name + '".') : '') + '</div></div>' +
            '<select class="fld sm" data-map="' + i + '" aria-label="Where ' + esc(b.name) + ' goes"><option value=""' + (v === '' ? ' selected' : '') + '>Choose…</option>' +
            BK.accounts().map(function (a) { return '<option value="to:' + esc(a.id) + '"' + (v === 'to:' + a.id ? ' selected' : '') + '>Put in ' + esc(a.name) + '</option>'; }).join('') +
            '<option value="new"' + (v === 'new' ? ' selected' : '') + '>New bank account</option>' +
            '<option value="leave"' + (v === 'leave' ? ' selected' : '') + '>Leave out</option></select></div>';
        }).join('') + '</div>' +
        (probs.length ? '<div class="prob">' + probs.map(function (x) { return '<p>' + esc(x) + '</p>'; }).join('') + '</div>' : '') +
        '<p class="tip' + (s.err ? ' ink' : '') + '" data-err>' + esc(s.err || '') + '</p>' +
        '<div class="bts">' + btnHtml('lg-import', 'Import history') + btnHtml('back', 'Cancel') + '</div></section>';
    }
    var r = s.result;
    var lines = [esc(plural(r.imported.reduce(function (n, x) { return n + x.lines; }, 0), 'transaction', 'transactions') + ' brought in as read-only history, from the report for ' + dRange(r.from, r.to) + '.')];
    var left = [];
    if (r.leftOut.manualJournalLines > 0) left.push(r.leftOut.manualJournalLines + ' manual journal lines');
    if (r.leftOutAccounts.length) left.push(r.leftOutAccounts.join(' and '));
    if (left.length) lines.push(esc('Left out: ' + left.join(', and ') + '.'));
    r.imported.forEach(function (x) {
      lines.push(esc('History for ' + accountName(x.bankAccountId) + ' runs to ' + dPlain(x.historyTo) + ', the last line the ledger has for it, and closes at ' + money(x.closing) + '. Bank lines after that day are yours to sort, and reebooks checks that balance against the first CommBank file you bring in.'));
    });
    return endHtml('History imported.', lines, 'enter');
  };
  function ledgerChosen(s, files) {
    var f = files[0];
    s.state = 'reading'; s.file = f; s.mapping = {}; s.err = null; render();
    V.busy++;
    BK.upload('/api/imports/ledger/preview', 'file', [f], null, null).promise.then(function (p) {
      V.busy--; s.state = 'review'; s.preview = p; render();
    }, function (err) {
      V.busy--;
      if (err.status >= 400 && err.status < 500) { s.state = 'error'; s.err = err.message; render(); return; }
      s.state = 'pick'; showErr(err);
    });
  }
  function ledgerImport() {
    var s = cur(), p = s.preview, mapping = {}, targets = {};
    for (var i = 0; i < p.bankAccounts.length; i++) {
      var b = p.bankAccounts[i], v = s.mapping[b.name] || '';
      if (v === '') { s.err = 'Choose what to do with ' + b.name + '.'; render(); return; }
      if (v === 'leave') mapping[b.name] = { to: 'leave' };
      else if (v === 'new') mapping[b.name] = { to: 'new', name: b.name };
      else {
        var id = v.slice(3);
        if (targets[id]) { s.err = 'Two ledger bank accounts cannot go into the same reebooks bank account.'; render(); return; }
        targets[id] = true;
        mapping[b.name] = { to: 'existing', bankAccountId: id };
      }
    }
    if (p.bankAccounts.every(function (b) { return mapping[b.name].to === 'leave'; })) { s.err = 'Choose at least one bank account to import, or press esc to cancel.'; render(); return; }
    s.state = 'importing'; render();
    V.busy++;
    BK.upload('/api/imports/ledger', 'file', [s.file], { mapping: JSON.stringify(mapping) }, null).promise.then(function (r) {
      V.busy--; s.state = 'done'; s.result = r; forget('imports'); stale(); render();
    }, function (err) {
      V.busy--; s.state = 'review'; s.err = err.message; render();
    });
  }
  acts['lg-pick'] = function () { var s = cur(); chooseFiles(false, '.xlsx', function (files) { ledgerChosen(s, files); }); };
  acts['lg-import'] = ledgerImport;
  app.addEventListener('change', function (e) {
    var el = e.target, s = cur();
    if (el.dataset && el.dataset.map !== undefined && s.name === 'ledger') {
      s.mapping[s.preview.bankAccounts[+el.dataset.map].name] = el.value;
      s.err = null;
      render();
    }
  });
  drops.ledger = function (files, s) { if (s.state !== 'pick' && s.state !== 'error') return false; if (files) ledgerChosen(s, files); };
  keys.ledger = function (api, s) {
    var add = api.add;
    if (s.state === 'pick') { add('enter', 'choose file', acts['lg-pick']); add('esc', 'back', back); return; }
    if (s.state === 'reading' || s.state === 'importing') return;
    if (s.state === 'error') { add('r', 'choose another file', acts['lg-pick']); add('esc', 'back', back); return; }
    if (s.state === 'review') { add('enter', 'import history', ledgerImport); add('esc', 'cancel', back); return; }
    add('enter', 'home', goHome, { keys: ['Enter', 'Escape'] });
  };

  // ── the history hub: what is in, bringing a ledger in, taking one out, looking back ──
  views.histhub = function (s) {
    var e = want('imports', get('/api/imports'));
    if (e.err) return errHtml('Could not load your imports.', e.err);
    if (!e.ok) return waitHtml();
    s.ledgers = e.data.filter(function (i) { return i.kind === 'ledger' && i.removedAt === null; });
    var a = BK.account();
    var withHistory = BK.accounts().filter(function (x) { return x.historyUntil !== null; });
    var go1 = withHistory.length
      ? withHistory.map(function (x) { return x.name + ' has history up to ' + dPlain(x.historyUntil) + '.'; }).join(' ')
      : 'None of your bank accounts holds any of your accountant\'s history yet.';
    return '<section class="end"><p class="say">Your accountant\'s history</p><p class="go">' + esc(go1) + '</p><div class="opts">' +
      (a && a.historyUntil !== null ? optHtml('l', 'hh-look', 'Look back through it', 'The history of ' + a.name + ', by period and account.') : '') +
      optHtml('i', 'hh-import', 'Import a ledger', 'The Account Transactions report from Xero (.xlsx).') +
      s.ledgers.slice(0, 9).map(function (l, i) {
        return optHtml(String(i + 1), 'hh-rm', 'Remove this history', l.filename + ': ' + l.ledgerAccount + ' in ' + accountName(l.bankAccountId) + ', ' + dRange(l.from, l.to) + ', ' + plural(l.lines, 'line', 'lines'), { arg: l.id });
      }).join('') + '</div></section>';
  };
  acts['hh-look'] = function () { var a = BK.account(); go({ name: 'history', acctId: a.id, period: periodAt(a.historyUntil, 'quarter'), sel: 0 }); };
  acts['hh-import'] = function () { go(ledgerScreen()); };
  acts['hh-rm'] = function (id) { go({ name: 'rmledger', importId: id }); };
  keys.histhub = function (api, s) {
    var a = BK.account();
    if (a && a.historyUntil !== null) api.add('l', 'look back', acts['hh-look']);
    api.add('i', 'import a ledger', acts['hh-import']);
    (s.ledgers || []).slice(0, 9).forEach(function (l, i) { api.add(String(i + 1), l.filename, function () { acts['hh-rm'](l.id); }, { set: 'remove' }); });
    api.sep();
    api.add('esc', 'back', back);
  };
  views.rmledger = function (s) {
    var e = want('imports', get('/api/imports'));
    if (!e.ok) return waitHtml();
    var l = e.data.filter(function (i) { return i.id === s.importId; })[0];
    if (!l) throw new Error('reebooks: no import ' + s.importId + ' in the import log');
    s.imp = l;
    return '<section class="end"><p class="say">Remove this history?</p>' +
      '<p class="go">' + esc('The ' + plural(l.lines, 'history line', 'history lines') + ' from ' + l.filename + ' (' + dRange(l.from, l.to) + ') come out of ' + accountName(l.bankAccountId) +
        ', so a newer ledger can go in their place. This cannot be undone, but you can import the same file again.') + '</p>' +
      '<div class="opts wk">' + optHtml('enter', 'rl-yes', 'Remove history', '') + optHtml('esc', 'back', 'Cancel', '') + '</div></section>';
  };
  acts['rl-yes'] = function () {
    var s = cur();
    send('DELETE', '/api/imports/' + encodeURIComponent(s.importId)).then(function () { forget('imports'); stale(); setNotice('Removed ' + s.imp.filename); back(); }, showErr);
  };
  keys.rmledger = function (api) { api.add('enter', 'remove history', acts['rl-yes']); api.add('esc', 'cancel', back); };

  // ── looking back through history: one bank account, one period, by the account it was coded to ──
  views.history = function (s) {
    var a = BK.accountById(s.acctId), r = periodRange(s.period);
    s.dataKey = 'history:' + r.from + ':' + r.to + ':' + a.id;
    var e = want(s.dataKey, get('/api/history?from=' + r.from + '&to=' + r.to + '&bankAccountId=' + encodeURIComponent(a.id)));
    if (e.err) return errHtml('Could not load the history.', e.err);
    if (!e.ok) return waitHtml();
    s.accts = e.data.accounts;
    s.lines = srcLines({ kind: 'history', key: s.dataKey });
    s.open = function () { openLine(s, 'history'); };
    var head = '<section class="lst"><header class="lh"><div class="lt"><h2>History</h2><span class="sub-ac">' + esc(a.name + ' · read-only, as your accountant coded it') + '</span></div>' +
      perHtml(s.period, 'per-prev', 'per-next') + '</header>';
    if (!s.lines.length) {
      s.count = 0;
      return head + '<p class="lst-msg">' + esc('No history in ' + a.name + ' for ' + periodWords(s.period) + '. Its history runs to ' + dPlain(a.historyUntil) + '.') + '<br>Use ' +
        keyBtn('[', 'per-prev') + ' or ' + keyBtn(']', 'per-next') + ' to check another period, or press ' + keyBtn('p', 'per-wide') + ' to show more.</p></section>';
    }
    return head + colsHtml(false) + '<div class="lrows" id="lrows"></div><div class="folio" id="lfolio"></div></section>';
  };
  fills.history = function (s) {
    if (!s.lines || !s.lines.length) return;
    var items = [];
    s.accts.forEach(function (x) {
      var c = BK.chartAccount(x.chartAccountId);
      items.push({ head: '<div class="gh"><span class="ghn">' + esc(chartName(c)) + '</span><span class="ght">' + esc(plural(x.totals.lines, 'line', 'lines') + ' · ' + money(x.totals.amount) + ' · GST ' + money(x.totals.gst)) + '</span></div>' });
      x.lines.slice().reverse().forEach(function (t) { items.push({ row: t }); });
    });
    fillRows(s, items, function (t, i, on) { return lineRow(t, i, on, laHtml([['open', 'hs-open']])); });
  };
  acts['hs-open'] = function () { openLine(cur(), 'history'); };
  keys.history = function (api, s) {
    if (s.lines && s.lines.length) { api.add('enter', 'open', acts['hs-open']); api.sep(); }
    periodKeys(api, s, BK.accountById(s.acctId).historyUntil);
    if (s.lines && s.lines.length) { api.sep(); listKeys(api, s); }
    txsKeys(api, 3);
    api.add('esc', 'back', back, { pri: 1 });
    api.add('', 'read-only history', function () {}, { note: true, keys: [], pri: 5 });
  };

  // ═════════ export for your accountant ═════════
  function exportScreen() {
    var a = BK.account();
    return { name: 'export', acctId: a.id, period: periodAt(today(), 'quarter'), custom: false, values: { from: '', to: '' }, state: 'idle', result: null, err: null, copied: false, focus: 'none' };
  }
  function exportRange(s) {
    if (!s.custom) return periodRange(s.period);
    return { from: s.values.from, to: s.values.to };
  }
  function exportWords(s) {
    var r = exportRange(s);
    return s.custom ? dRange(r.from, r.to) : periodWords(s.period);
  }
  views['export'] = function (s) {
    var accts = BK.accounts(), a = BK.accountById(s.acctId);
    var h = '<section class="form wide"><p class="say" style="margin-bottom:1.2rem">Export for your accountant</p>' +
      '<div class="grp" style="margin-top:0"><span class="lbl">bank account</span>' + (accts.length > 1
        ? '<div class="pick">' + accts.map(function (x) { return '<button data-act="ex-acct" data-arg="' + esc(x.id) + '" class="' + (x.id === a.id ? 'on' : '') + '"><span>' + esc(x.name) + '</span></button>'; }).join('') + '</div>'
        : '<p class="mono" style="margin-top:.3rem">' + esc(a.name) + '</p>') + '</div>' +
      '<div class="grp"><span class="lbl">period</span>' + (s.custom
        ? '<div style="display:flex;gap:2ch;flex-wrap:wrap"><label style="margin-top:.2rem"><span class="lbl">from</span><input class="fld sm" id="f-from" type="date"></label>' +
          '<label style="margin-top:.2rem"><span class="lbl">to</span><input class="fld sm" id="f-to" type="date"></label></div>'
        : '<div class="per" style="margin-top:.3rem"><button data-act="ex-prev" title="Earlier ([)">‹</button><span class="pl">' + esc(periodLabel(s.period) + ' · ' + dRange(exportRange(s).from, exportRange(s).to)) + '</span><button data-act="ex-next" title="Later (])">›</button></div>') +
      '<p style="margin-top:.3rem"><button class="mact" data-act="ex-custom">' + (s.custom ? 'p · back to quarters' : 'p · custom dates') + '</button></p></div>';
    if (s.state === 'idle') h += '<div class="bts">' + btnHtml('ex-go', 'Export') + '</div>';
    else if (s.state === 'busy') h += '<p class="tip">Writing the files.</p>';
    else if (s.state === 'blocked') {
      h += '<div class="file"><p class="ink" style="font-size:1.2rem">' + esc(s.err) + '</p>' +
        '<p class="go">Sort every transaction in this period before exporting so nothing is left out of the file for your accountant.</p>' +
        '<p class="go">Not sure lines do not block an export, because they go into a separate short file for your accountant.</p>' +
        btnHtml('ex-sort', 'Sort them now') + '</div>';
    } else if (s.state === 'error') h += '<p class="tip ink">' + esc(s.err) + '</p><div class="bts">' + btnHtml('ex-go', 'Export') + '</div>';
    else h += exportResultHtml(s, a);
    return h + '</section>';
  };
  function codedNote(s, a, r) {
    return 'This CSV is a Xero precoded bank statement for ' + a.name + ' from ' + dRange(r.from, r.to) + ', with the account code and tax rate already filled in for every row.';
  }
  function uncodedNote(s, a, r) {
    return 'This shorter CSV holds the ' + plural(r.uncodedRows, 'line', 'lines') + ' from ' + dRange(r.from, r.to) + ' that still ' + (r.uncodedRows === 1 ? 'needs' : 'need') +
      ' coding in Xero: lines put in Not sure, with the question in the description, and lines in a chart account with no code, such as transfers between bank accounts.';
  }
  function exportResultHtml(s, a) {
    var r = s.result;
    if (r.transactions === 0) {
      return '<div class="file"><p style="font-size:1.2rem">No transactions in ' + esc(exportWords(s)) + '.</p>' +
        '<p class="go">' + esc(r.historyLeftOut > 0 ? 'The ' + plural(r.historyLeftOut, 'history line', 'history lines') + ' in this period are in Xero already, so there is nothing to send. ' : '') +
        'Use [ or ] to pick another period, or import a bank statement for ' + esc(a.name) + '.</p></div>';
    }
    var h = '<p class="go" style="margin-top:1.2rem">' + esc(a.name + ' · ' + dRange(r.from, r.to) + ' · ' + plural(r.transactions, 'transaction', 'transactions') + ' ready to send.') +
      (r.historyLeftOut > 0 ? ' ' + esc(plural(r.historyLeftOut, 'history line is', 'history lines are') + ' left out, because ' + (r.historyLeftOut === 1 ? 'it is' : 'they are') + ' in Xero already.') : '') + '</p>';
    if (r.codedRows > 0) {
      var codedTx = r.codedRows - r.customGstTransactions;
      h += '<div class="file"><span class="lbl">coded statement</span><div class="fn">' + esc(r.codedFilename) + '</div>' +
        '<p>' + esc(r.customGstTransactions > 0
          ? plural(codedTx, 'transaction', 'transactions') + ' (' + r.codedRows + ' rows, because ' + plural(r.customGstTransactions, 'custom GST transaction is', 'custom GST transactions are') + ' split into two rows for Xero)'
          : plural(codedTx, 'transaction', 'transactions')) + '</p>' +
        '<p class="go">' + esc(codedNote(s, a, r)) + '</p>' + btnHtml('ex-dl', '1 · Download coded CSV', false, 'coded') + '</div>';
    }
    if (r.uncodedRows > 0) {
      h += '<div class="file"><span class="lbl">for your accountant to code</span><div class="fn">' + esc(r.uncodedFilename) + '</div>' +
        '<p>' + esc(plural(r.uncodedRows, 'line', 'lines')) + '</p>' +
        '<p class="go">' + esc(uncodedNote(s, a, r)) + '</p>' + btnHtml('ex-dl', '2 · Download uncoded CSV', false, 'uncoded') + '</div>';
    }
    h += '<div class="bts">' + btnHtml('ex-copy', s.copied ? 'Copied' : 'c · Copy note for email') + '</div>';
    return h;
  }
  function exportReset(s) { s.state = 'idle'; s.result = null; s.err = null; s.copied = false; }
  function exportGo() {
    var s = cur(), r = exportRange(s);
    if (s.custom && (!/^\d{4}-\d{2}-\d{2}$/.test(r.from) || !/^\d{4}-\d{2}-\d{2}$/.test(r.to))) { s.state = 'error'; s.err = 'Choose both dates.'; render(); return; }
    if (r.from > r.to) { s.state = 'error'; s.err = 'The first date has to come before the second.'; render(); return; }
    s.state = 'busy'; render();
    send('POST', '/api/exports', { bankAccountId: s.acctId, from: r.from, to: r.to }).then(function (res) {
      s.state = 'done'; s.result = res; render();
    }, function (err) {
      s.err = err.message; s.state = err.status === 409 ? 'blocked' : 'error'; render();
    });
  }
  function download(name, text) {
    var url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  acts['ex-go'] = exportGo;
  acts['ex-acct'] = function (id) { var s = cur(); s.acctId = id; exportReset(s); render(); };
  acts['ex-prev'] = function () { var s = cur(); s.period = periodStep(s.period, -1); exportReset(s); render(); };
  acts['ex-next'] = function () { var s = cur(); s.period = periodStep(s.period, 1); exportReset(s); render(); };
  acts['ex-custom'] = function () {
    var s = cur();
    s.custom = !s.custom;
    if (s.custom) { var r = periodRange(s.period); s.values.from = r.from; s.values.to = r.to; focusField(s, 'f-from'); } else s.focus = 'none';
    exportReset(s); render();
  };
  acts['ex-sort'] = function () { var s = cur(); BK.setAccount(s.acctId); V.stack = [{ name: 'home' }]; startSort(); };
  acts['ex-dl'] = function (which) {
    var r = cur().result;
    if (which === 'coded') download(r.codedFilename, r.codedCsv); else download(r.uncodedFilename, r.uncodedCsv);
  };
  acts['ex-copy'] = function () {
    var s = cur(), a = BK.accountById(s.acctId), r = s.result, text = [];
    if (r.codedRows > 0) text.push(r.codedFilename + ': ' + codedNote(s, a, r));
    if (r.uncodedRows > 0) text.push(r.uncodedFilename + ': ' + uncodedNote(s, a, r));
    navigator.clipboard.writeText(text.join('\n\n')).then(function () { s.copied = true; render(); }, function (err) { V.err = 'Could not copy the note: ' + err.message; render(); });
  };
  typed['export'] = function (s) { exportReset(s); render(); };
  fieldKeys['export'] = function (k, el, s) {
    if (k === 'Enter') { el.blur(); s.focus = 'none'; exportGo(); return true; }
    if (k === 'Escape') { el.blur(); s.focus = 'none'; render(); return true; }
    return false;
  };
  keys['export'] = function (api, s) {
    var add = api.add, r = s.result;
    if (s.state === 'blocked') add('enter', 'sort now', acts['ex-sort']);
    else if (s.state === 'idle' || s.state === 'error') add('enter', 'export', exportGo);
    if (s.state === 'done' && r.transactions > 0) {
      if (r.codedRows > 0) add('1', 'download coded csv', function () { acts['ex-dl']('coded'); });
      if (r.uncodedRows > 0) add('2', 'download uncoded csv', function () { acts['ex-dl']('uncoded'); });
      add('c', 'copy note', acts['ex-copy'], { pri: 2 });
    }
    api.sep();
    if (!s.custom) {
      add('[', 'earlier', acts['ex-prev'], { set: 'period', pri: 1 });
      add(']', 'later', acts['ex-next'], { set: 'period', pri: 1 });
    }
    add('p', s.custom ? 'quarters' : 'custom dates', acts['ex-custom'], { pri: 3 });
    add('esc', 'back', back, { pri: 1 });
  };

  // ═════════ GST by quarter ═════════
  views.gst = function (s) {
    var e = want('gst:' + s.year, get('/api/gst?year=' + s.year));
    if (e.err) return errHtml('Could not work out GST for FY ' + fyLabel(s.year) + '.', e.err);
    if (!e.ok) return waitHtml();
    var qs = e.data.quarters;
    var any = qs.some(function (q) { return q.counted + q.leftOutNew + q.leftOutNotSure > 0; });
    var head = '<header class="lh" style="--lcols:minmax(0,1fr) auto"><div class="lt"><h2>GST by quarter</h2><span class="sub-ac">all bank accounts</span></div>' +
      perHtml({ kind: 'year', y: s.year }, 'gst-prev', 'gst-next', 'FY ' + fyLabel(s.year)) + '</header>';
    if (!any) {
      return '<section class="lst">' + head + '<p class="lst-msg">No transactions in FY ' + esc(fyLabel(s.year)) + ' yet. Use [ or ] to check another financial year.</p></section>';
    }
    var diff = function (net) { return net > 0 ? money(net) + ' to pay' : net < 0 ? moneyAbs(net) + ' refund' : '$0.00'; };
    var loLine = function (fresh, unsure) {
      if (!fresh && !unsure) return '';
      var t = fresh && unsure ? fresh + ' unsorted and ' + unsure + ' in Not sure are left out of these totals.'
        : fresh ? (fresh === 1 ? '1 unsorted transaction is left out of these totals.' : fresh + ' unsorted transactions are left out of these totals.')
          : (unsure === 1 ? '1 in Not sure is left out of these totals.' : unsure + ' in Not sure are left out of these totals.');
      return '<span class="lo">' + esc(t) + '</span>';
    };
    // The ledger's bank accounts that were left out when its history was brought in: their GST is not in these totals.
    // Said once for the year, under its total, so the same sentence is not repeated on every quarter.
    var ledgerLine = function (names) {
      if (!names.length) return '';
      return '<span class="lo" style="font-weight:400">' + esc('This year leaves out ' + names.join(' and ') + ' from your accountant\'s ledger, which you left out when you brought it in.') + '</span>';
    };
    var rows = qs.map(function (q) {
      var cy = q.quarter <= 2 ? s.year - 1 : s.year, name = 'Q' + q.quarter + ' · ' + QMONTHS[q.quarter][2] + ' ' + cy;
      if (q.counted + q.leftOutNew + q.leftOutNotSure === 0) return '<div class="gq"><span>' + esc(name) + '</span><span>—</span><span>—</span><span class="none">No transactions imported</span></div>';
      if (q.counted === 0) return '<div class="gq"><span>' + esc(name) + '</span><span>—</span><span>—</span><span>—</span>' + loLine(q.leftOutNew, q.leftOutNotSure) + '</div>';
      return '<div class="gq"><span>' + esc(name) + '</span><span data-l="gst collected">' + esc(money(q.collected)) + '</span><span data-l="gst paid">' + esc(money(q.paid)) + '</span><span data-l="difference">' + esc(diff(q.net)) + '</span>' +
        loLine(q.leftOutNew, q.leftOutNotSure) + '</div>';
    }).join('');
    var sum = function (f) { return qs.reduce(function (n, q) { return n + q[f]; }, 0); };
    var left = sum('leftOutNew') + sum('leftOutNotSure');
    var total = '<div class="gq tot"><span>FY ' + esc(fyLabel(s.year)) + ' total</span><span data-l="gst collected">' + esc(money(sum('collected'))) + '</span><span data-l="gst paid">' + esc(money(sum('paid'))) + '</span><span data-l="difference">' + esc(diff(sum('net'))) + '</span>' +
      (left ? '<span class="lo" style="font-weight:400">' + esc(plural(left, 'transaction', 'transactions') + ' across this year ' + (left === 1 ? 'is' : 'are') + ' left out of these totals.') + '</span>' : '') +
      ledgerLine(qs.reduce(function (all, q) { q.ledgerAccountsLeftOut.forEach(function (n) { if (all.indexOf(n) < 0) all.push(n); }); return all; }, []).sort()) + '</div>';
    return '<section class="lst">' + head +
      '<div class="gq h"><span>quarter</span><span>gst collected</span><span>gst paid</span><span>difference</span></div>' + rows + total + '</section>';
  };
  acts['gst-prev'] = function () { cur().year--; render(); };
  acts['gst-next'] = function () { cur().year++; render(); };
  keys.gst = function (api) {
    api.add('[', 'earlier year', acts['gst-prev'], { set: 'year' });
    api.add(']', 'later year', acts['gst-next'], { set: 'year' });
    api.sep();
    api.add('e', 'export', function () { go(exportScreen()); }, { pri: 2 });
    api.add('esc', 'back', back, { pri: 1 });
  };

  // ═════════ undo and redo ═════════
  function doUndo() { undoRedo(BK.undo, 'undid', 'undone'); }
  function doRedo() { undoRedo(BK.redo, 'redid', 'redone'); }
  function undoRedo(fn, verb, field) {
    V.busy++;
    fn().then(function (res) {
      V.busy--;
      setNotice(verb + ' · ' + res[field]);
      goToPlace(res.place);
      drainKeys();
    }, function (err) { V.busy--; showErr(err); drainKeys(); });
  }
  /** After undo or redo: a filing taken back brings that line back on the sorting screen; anywhere else stays put. */
  function goToPlace(place) {
    var s = cur();
    if (place.screen === 'sort' && typeof place.tx === 'string' && typeof place.acct === 'string' && BK.accountOrNull(place.acct)) {
      if (s.name === 'sort' && s.acctId === place.acct) {
        s.pin = place.tx;
        if (s.hold) { clearTimeout(s.hold.timer); s.hold = null; }
        s.curId = null;
        render();
        return;
      }
      if (s.name === 'home') {
        BK.setAccount(place.acct);
        startSort(place.tx);
        return;
      }
    }
    render();
  }

  // ═════════ live updates ═════════
  BK.on(function (evt) {
    if (evt.type === 'session') { D = {}; V.stack = [signinScreen('Your session ended. Sign in again to continue.')]; V.side = false; render(); return; }
    if (!BK.ready()) return;
    if (evt.type === 'error') { V.err = evt.message; render(); return; }
    if (evt.type === 'change' || evt.type === 'transactions') {
      stale();
      if (evt.resync) D = {};
      if (cur().name === 'boot') return;
    }
    render();
  });

  // A new window size or a newly loaded font changes what fits on a page.
  window.addEventListener('resize', function () { root.style.setProperty('--row', rowPx() + 'px'); root.style.setProperty('--gh', headPx() + 'px'); render(); });
  document.fonts.addEventListener('loadingdone', function () { render(); });
  // The panel closes when you click anywhere else.
  document.addEventListener('pointerdown', function (e) {
    if (V.side && !side.contains(e.target) && !legend.contains(e.target) && !topEl.contains(e.target)) toggleSide(false);
  });

  // ═════════ start ═════════
  function boot() {
    BK.start().then(arrived, function (err) {
      if (err.status === 0) { V.bootLost = true; render(); setTimeout(boot, 3000); return; }
      app.innerHTML = '<section class="end"><p class="say">Something went wrong.</p><p class="go">' + esc(err.message) + '</p></section>';
      throw err;
    });
  }
  // A failure nobody caught is said in the top line (and on the console), never swallowed.
  window.addEventListener('error', function (e) { V.err = 'Something went wrong: ' + e.message + '. Reload the page to try again.'; if (BK.ready()) renderTop(); });
  window.addEventListener('unhandledrejection', function (e) {
    var m = e.reason && e.reason.message ? e.reason.message : String(e.reason);
    V.err = m;
    if (BK.ready()) renderTop();
  });
  render();
  boot();
})();
