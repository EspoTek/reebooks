/* reebooks: the filters of Search transactions, checked in the page before the server is asked (the server checks every
 * one again and never takes the page's word for it). Pure functions over plain values, with no page and no server, so
 * the server's tests load this file as it is: window.BKSearch.
 *
 *   BKSearch.amountOf(text)  an amount typed in dollars, as whole cents, or why it is not one
 *   BKSearch.textOf(text)    a description or note typed, as the text searched, or why it is not one
 *   BKSearch.check(f)        every filter at once: the sentences refusing what cannot be searched, in filter order,
 *                            and the query string to ask with ('' while anything is refused or nothing is set)
 */
(function () {
  'use strict';

  var MAX_WORDS = 20;
  var MAX_CHARS = 200;
  var MAX_WHOLE_DIGITS = 11;   // $99,999,999,999.99 at most, so the cents stay a safe integer
  /** Whole dollars (plain, or with a comma between every three digits) and optionally exactly two digits of cents. */
  var AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/;

  /**
   * An amount typed in dollars, never negative: { kind: 'empty' }, { kind: 'cents', cents }, { kind: 'signed' } for a
   * leading + or - (the direction is chosen apart from the amount), or { kind: 'bad' } for any other shape. Never
   * rounded and never partial: "131" is $131.00 and "131.8" is not an amount.
   */
  function amountOf(text) {
    var t = text.trim();
    if (t === '') return { kind: 'empty' };
    if (/^[+-]/.test(t)) return { kind: 'signed' };
    var m = AMOUNT.exec(t);
    if (!m) return { kind: 'bad' };
    var whole = m[1].replace(/,/g, '');
    if (whole.length > MAX_WHOLE_DIGITS) return { kind: 'bad' };
    return { kind: 'cents', cents: parseInt(whole, 10) * 100 + (m[2] === undefined ? 0 : parseInt(m[2], 10)) };
  }

  /**
   * Words typed for the description or the note: { kind: 'empty' }, { kind: 'text', text } (trimmed), or why it cannot be
   * searched: { kind: 'short' } under 2 characters, { kind: 'long' } over 200, { kind: 'many' } over 20 words.
   */
  function textOf(text) {
    var t = text.trim();
    if (t === '') return { kind: 'empty' };
    if (t.length < 2) return { kind: 'short' };
    if (t.length > MAX_CHARS) return { kind: 'long' };
    if (t.split(/\s+/).length > MAX_WORDS) return { kind: 'many' };
    return { kind: 'text', text: t };
  }
  function textRefusal(kind, what) {
    if (kind === 'short') return 'Type at least 2 characters for ' + what + '.';
    if (kind === 'long') return 'Keep ' + what + ' to ' + MAX_CHARS + ' characters or fewer.';
    if (kind === 'many') return 'Use at most ' + MAX_WORDS + ' words in ' + what + '.';
    throw new Error('reebooks: no refusal for a text that is ' + kind);
  }

  var SIGNED = 'Leave out + or - in the amount and choose Money out or Money in instead.';

  /**
   * f: { desc, range, amt, amin, amax, direction: null | 'out' | 'in',
   *      date: null | { from, to, fromBad, toBad },   (YYYY-MM-DD or ''; *Bad when the browser holds a date it cannot read)
   *      account: null | { id: string | null, text }, (the account chosen, and what is typed in the account box)
   *      note: null | string, bank: null | string }    (null: that filter is not open)
   * Returns { refusals: [{ field, say }], query }. field is the id of the box the refusal is about.
   */
  function check(f) {
    var refusals = [], params = [];
    function refuse(field, say) { refusals.push({ field: field, say: say }); }
    function param(name, value) { params.push(encodeURIComponent(name) + '=' + encodeURIComponent(value)); }

    var desc = textOf(f.desc);
    if (desc.kind === 'text') param('description', desc.text);
    else if (desc.kind !== 'empty') refuse('f-desc', textRefusal(desc.kind, 'the description'));

    if (!f.range) {
      var exact = amountOf(f.amt);
      if (exact.kind === 'cents') { param('minAmount', String(exact.cents)); param('maxAmount', String(exact.cents)); }
      else if (exact.kind === 'signed') refuse('f-amt', SIGNED);
      else if (exact.kind === 'bad') refuse('f-amt', 'Enter an exact amount like 131.85 or 50, or switch to a range.');
    } else {
      var lo = amountOf(f.amin), hi = amountOf(f.amax);
      [['f-amin', lo], ['f-amax', hi]].forEach(function (p) {
        if (p[1].kind === 'signed') refuse(p[0], SIGNED);
        else if (p[1].kind === 'bad') refuse(p[0], 'Enter an amount like 50 or 131.85.');
      });
      if (lo.kind === 'cents' && hi.kind === 'cents' && lo.cents > hi.cents) refuse('f-amin', 'The minimum amount cannot be more than the maximum.');
      if (lo.kind === 'cents') param('minAmount', String(lo.cents));
      if (hi.kind === 'cents') param('maxAmount', String(hi.cents));
    }
    if (f.direction !== null) param('direction', f.direction);

    if (f.date !== null) {
      if (f.date.fromBad) refuse('f-from', 'Enter a real date.');
      if (f.date.toBad) refuse('f-to', 'Enter a real date.');
      if (f.date.from !== '' && f.date.to !== '' && f.date.from > f.date.to) refuse('f-from', 'The first date has to come before the second.');
      if (f.date.from !== '' && !f.date.fromBad) param('from', f.date.from);
      if (f.date.to !== '' && !f.date.toBad) param('to', f.date.to);
    }

    if (f.account !== null) {
      // Words left in the account box are an account not chosen yet: nothing is searched until one is, or the box is cleared.
      if (f.account.text.trim() !== '') refuse('f-acct', 'Choose an account from the list, or clear the account box.');
      else if (f.account.id !== null) param('accountId', f.account.id);
    }

    if (f.note !== null) {
      var note = textOf(f.note);
      if (note.kind === 'text') param('note', note.text);
      else if (note.kind !== 'empty') refuse('f-note', textRefusal(note.kind, 'the note or question'));
    }

    if (f.bank !== null) param('bankAccountId', f.bank);

    return { refusals: refusals, query: refusals.length ? '' : params.join('&') };
  }

  window.BKSearch = { amountOf: amountOf, textOf: textOf, check: check };
})();
