/* Whisper Lyric Fetcher — core logic (no DOM). Shared by the page and the tests. */
(function (root) {
  'use strict';

  /* ---------- decoding ---------- */
  function decodeBytes(buf) {
    var b = new Uint8Array(buf);
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
    catch (e) { return new TextDecoder('windows-1252').decode(b); }
  }

  /* ---------- parsing ---------- */
  var TIME_RE = /(\d+:)?(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?/;
  var ARROW_RE = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[,.]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[,.]\d{1,3})?)/;

  function parseTime(s) {
    var m = TIME_RE.exec(s);
    if (!m) return NaN;
    var h = m[1] ? parseInt(m[1], 10) : 0;
    var frac = m[4] ? parseInt((m[4] + '00').slice(0, 3), 10) / 1000 : 0;
    return h * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + frac;
  }

  function cleanText(t) {
    return t
      .replace(/<[^>]*>/g, '')          // <i>, <font>, <c.color>, VTT <00:00:01.000>
      .replace(/\{\\[^}]*\}/g, '')      // ASS overrides like {\an8}
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/\\N/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  var LRC_LINE = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]\s?(.*)$/;
  var WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g;
  function lrcSeconds(mm, ss) { return +mm * 60 + parseFloat(String(ss).replace(':', '.')); }

  /**
   * LRC lyrics ("[00:27.31] line") and enhanced LRC with word times
   * ("[00:27.31] <00:27.31>You're <00:27.823>too …") as cues. Word-timed files give one cue per word,
   * marked with lineStart so the file's own line breaks are kept.
   */
  function parseLrc(raw) {
    var rows = [];
    String(raw).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').forEach(function (ln) {
      var m = LRC_LINE.exec(ln);
      if (!m) return;
      var start = lrcSeconds(m[1], m[2]), body = m[3].replace(/^(\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/, '');
      if (!body.trim()) { rows.push({ start: start, gap: true }); return; }
      var words = [], re = new RegExp(WORD_TAG.source, 'g'), mm, last = null;
      var lead = body.split('<')[0].trim();
      while ((mm = re.exec(body))) {
        if (last) last.text = body.slice(last.from, mm.index).trim();
        last = { start: lrcSeconds(mm[1], mm[2]), from: re.lastIndex };
        words.push(last);
      }
      if (last) last.text = body.slice(last.from).trim();
      words = words.filter(function (w) { return w.text; });
      if (lead && words.length) words[0].text = lead + ' ' + words[0].text;
      rows.push({ start: start, text: cleanText(body.replace(re, '')), words: words.length ? words : null });
    });
    var cues = [];
    rows.forEach(function (r, i) {
      if (r.gap) return;
      var next = rows[i + 1], lineEnd = next ? next.start : r.start + 4;
      if (r.words) {
        r.words.forEach(function (w, k) {
          var nx = k + 1 < r.words.length ? r.words[k + 1].start : Math.min(lineEnd, w.start + 1.2);
          cues.push({ start: w.start, end: Math.max(w.start, nx), text: cleanText(w.text), lineStart: k === 0, n: cues.length });
        });
      } else if (r.text) {
        cues.push({ start: r.start, end: Math.max(r.start, lineEnd), text: r.text, lineStart: true, n: cues.length });
      }
    });
    cues = cues.filter(function (c) { return c.text; });
    cues.sort(function (a, b) { return a.start - b.start || a.n - b.n; });
    return cues;
  }

  /** Parse SRT, WebVTT or LRC text into [{start, end, text}] sorted by start time. */
  function parseSubtitles(raw) {
    var lines = String(raw).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
    var cues = [];
    var timingIdx = [];
    for (var i = 0; i < lines.length; i++) if (ARROW_RE.test(lines[i])) timingIdx.push(i);
    if (!timingIdx.length) return parseLrc(raw);
    for (var k = 0; k < timingIdx.length; k++) {
      var ti = timingIdx[k];
      var m = ARROW_RE.exec(lines[ti]);
      var endLine = k + 1 < timingIdx.length ? timingIdx[k + 1] : lines.length;
      var body = lines.slice(ti + 1, endLine);
      // Drop the next cue's index number (and any VTT cue id) sitting right before the next timing line.
      if (k + 1 < timingIdx.length) {
        while (body.length && body[body.length - 1].trim() === '') body.pop();
        if (body.length && /^\s*\d+\s*$/.test(body[body.length - 1])) body.pop();
      }
      // A blank line ends the cue text; anything after it (VTT NOTE/STYLE blocks) is ignored.
      var text = [];
      for (var j = 0; j < body.length; j++) {
        if (body[j].trim() === '') { if (text.length) break; else continue; }
        text.push(body[j]);
      }
      var start = parseTime(m[1]), end = parseTime(m[2]);
      if (isNaN(start)) continue;
      if (isNaN(end) || end < start) end = start;
      var t = cleanText(text.join(' '));
      if (t) cues.push({ start: start, end: end, text: t, n: cues.length });
    }
    cues.sort(function (a, b) { return a.start - b.start || a.n - b.n; });
    return cues;
  }

  /* ---------- tokens ---------- */
  function wordsPerCue(cues) {
    if (!cues.length) return 0;
    var w = 0;
    cues.forEach(function (c) { w += c.text.split(' ').length; });
    return w / cues.length;
  }

  /** 'word' when the file holds one word per cue (karaoke / word-level transcription), else 'cue'. */
  function detectKind(cues) {
    if (cues.length && cues[0].lineStart !== undefined) return 'cue';   // LRC: keep the file's own lines
    return wordsPerCue(cues) <= 1.6 ? 'word' : 'cue';
  }

  function attachesToPrevious(w) {
    return /^[-‐'’][\p{L}\p{N}]/u.test(w) || /^[,.;:!?…)\]"”]+$/u.test(w);
  }

  /**
   * Turn cues into word tokens {text, start, end, hard}.
   * kind 'cue': every cue starts a new line (hard break); word times are interpolated.
   * kind 'word': fragments like "-trick" or "," are glued onto the previous word.
   */
  function buildTokens(cues, kind) {
    var tokens = [];
    cues.forEach(function (c) {
      var words = c.text.split(' ').filter(Boolean);
      var total = 0;
      words.forEach(function (w) { total += w.length + 1; });
      var dur = Math.max(0, c.end - c.start), acc = 0;
      words.forEach(function (w, j) {
        var ws = c.start + (total ? dur * acc / total : 0);
        acc += w.length + 1;
        var we = c.start + (total ? dur * acc / total : 0);
        var prev = tokens[tokens.length - 1];
        if (kind === 'word' && prev && attachesToPrevious(w) && ws - prev.end < 0.6) {
          prev.text += w; prev.end = Math.max(prev.end, we); return;
        }
        if (kind === 'word' && prev && /[-‐]$/.test(prev.text) && /^[\p{L}\p{N}]/u.test(w) && ws - prev.end < 0.6) {
          prev.text += w; prev.end = Math.max(prev.end, we); return;
        }
        var hard = c.lineStart !== undefined ? (c.lineStart && j === 0) : (kind === 'cue' && j === 0);
        tokens.push({ text: w, start: ws, end: we, hard: hard });
      });
    });
    tokens.forEach(function (t, i) { t.i = i; });
    return tokens;
  }

  /* ---------- line grouping ---------- */
  var DEFAULTS = { wordTimes: true, censor: false, censorStyle: 'partial', gap: 0.5, capitalBreak: true, maxChars: 60, capitalize: true, trimPunct: true, precision: 2 };

  function isCapStart(w) {
    var m = /[\p{L}]/u.exec(w);
    if (!m || m.index > 1) return false;                // must start (almost) with a letter
    if (!/\p{Lu}/u.test(m[0])) return false;
    if (/^["“(]?I(?:$|['’]|[,.!?])/.test(w)) return false; // "I", "I'm", "I've" sit mid-line all the time
    return true;
  }

  function endsSentence(w) { return /[.?!…]["”')\]]*$/.test(w); }

  function textLen(tokens, a, b) {
    var n = 0;
    for (var i = a; i < b; i++) n += tokens[i].text.length + (i > a ? 1 : 0);
    return n;
  }

  function splitLong(tokens, a, b, maxChars, out) {
    if (b - a < 2 || textLen(tokens, a, b) <= maxChars) return;
    var total = textLen(tokens, a, b), best = -1, bestScore = -Infinity;
    for (var k = a + 1; k < b; k++) {
      var L = textLen(tokens, a, k), R = textLen(tokens, k, b);
      var gap = Math.max(0, tokens[k].start - tokens[k - 1].end);
      var score = Math.min(gap, 1.5) * 3
        - Math.abs(L - R) / total * 2
        + (/[,;:]$/.test(tokens[k - 1].text) ? 0.8 : 0)
        + (isCapStart(tokens[k].text) ? 0.5 : /^\p{Lu}/u.test(tokens[k].text) ? 0.6 : 0)
        + (L <= maxChars && R <= maxChars ? 0.5 : 0)   // one clean cut beats two
        - (L < 8 || R < 8 ? 2 : 0);
      if (score > bestScore) { bestScore = score; best = k; }
    }
    out[best] = true;
    splitLong(tokens, a, best, maxChars, out);
    splitLong(tokens, best, b, maxChars, out);
  }

  /** Automatic line-start flags for each token. */
  function autoBreaks(tokens, kind, s) {
    s = Object.assign({}, DEFAULTS, s);
    var n = tokens.length, br = new Array(n).fill(false), why = new Array(n).fill('');
    if (!n) return br;
    br[0] = true;
    for (var i = 1; i < n; i++) {
      var t = tokens[i], p = tokens[i - 1];
      if (t.hard) { br[i] = true; continue; }
      if (kind === 'cue') continue;
      if (endsSentence(p.text)) { br[i] = true; why[i] = 'sentence'; }
      else if (s.capitalBreak && isCapStart(t.text)) { br[i] = true; why[i] = 'capital'; }
      else if (t.start - p.end >= s.gap) { br[i] = true; why[i] = 'gap'; }
    }
    // A pause right after the first word of a line ("so … let the tide roll in")
    // should not leave that word stranded on its own line.
    if (kind === 'word') {
      for (var o = 0; o + 1 < n; o++) {
        if (br[o] && why[o + 1] === 'gap' && !endsSentence(tokens[o].text) && !/[,;:]$/.test(tokens[o].text)) {
          br[o + 1] = false; why[o + 1] = '';
        }
      }
    }
    if (kind === 'word' && s.maxChars > 0) {
      var starts = [];
      for (var j = 0; j < n; j++) if (br[j]) starts.push(j);
      starts.push(n);
      for (var q = 0; q + 1 < starts.length; q++) splitLong(tokens, starts[q], starts[q + 1], s.maxChars, br);
    }
    return br;
  }

  /* ---------- output ---------- */
  function formatStamp(sec, precision) {
    var p = precision === 3 ? 3 : 2, unit = p === 3 ? 1000 : 100;
    var v = Math.round(Math.max(0, sec) * unit);
    var mm = Math.floor(v / (60 * unit)), ss = Math.floor(v / unit) % 60, fr = v % unit;
    return '[' + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0') + '.' + String(fr).padStart(p, '0') + ']';
  }

  function polish(text, s) {
    var t = text.replace(/\s+/g, ' ').replace(/\s+([,.;:!?…])/g, '$1').trim();
    if (s.trimPunct) t = t.replace(/[\s,;:–—-]+$/u, '');
    if (s.capitalize) t = t.replace(/^(["“'(¿¡]*)(\p{Ll})/u, function (_, a, c) { return a + c.toUpperCase(); });
    return t;
  }

  /* ---------- censoring ---------- */
  // Whole words only (after dropping apostrophes), so "class", "assassin" or "Scunthorpe" never match.
  var CURSES = [
    /^(mother|mutha|motha)?f+u+c+k+(a|ah|as|ed|er|ers|in|ing|ings|s|y|face|faces|head|heads|wit|wits|off|boy|boys|tard)?$/,
    /^(motherfuckin|motherfucking)$/,
    /^(bull|horse|dip|chicken|dog|holy|ape)?sh+i+t+(e|s|ty|tier|ter|ters|head|heads|hole|holes|ting|ted|load|show|faced|bag|bags|storm)?$/,
    /^bi+t+c+h+(es|y|in|ing|ass|ez)?$/,
    /^(dumb|jack|smart|bad|kick|hard|lard|fat|wise|kiss|half)?ass(es|hole|holes|hat|hats|wipe|wipes|clown)?$/,
    /^cunts?$/, /^bastards?$/, /^dick(s|head|heads|hole)?$/, /^cock(s|sucker|suckers|sucking)?$/,
    /^puss(y|ies)$/, /^whores?$/, /^sluts?$/, /^slutty$/, /^piss(ed|ing|es|er)?$/,
    /^(god)?damn(ed|it|n)?$/, /^goddam$/, /^dammit$/, /^twats?$/, /^wank(er|ers|ing|s)?$/, /^pricks?$/,
    /^nigg(a|as|az|ah|er|ers)$/, /^fag(s|got|gots|gy)?$/, /^retard(s|ed)?$/, /^tits?$/, /^titties$/
  ];
  function isCurse(w) {
    var n = String(w).toLowerCase().replace(/['’]/g, '');
    for (var i = 0; i < CURSES.length; i++) if (CURSES[i].test(n)) return true;
    return false;
  }
  /** Mask curse words inside a word or phrase: "shit," → "s**t," (partial) or "****," (full). */
  function censorWord(text, style) {
    return String(text).replace(/[\p{L}'’]+/gu, function (core) {
      if (!isCurse(core)) return core;
      var letters = core.replace(/['’]/g, '').length, seen = 0;
      return core.replace(/\p{L}/gu, function (ch) {
        seen++;
        if (style === 'full') return '*';
        if (seen === 1 || (letters >= 4 && seen === letters)) return ch;
        return '*';
      });
    });
  }

  /**
   * The same clean-up as polish(), word by word, keeping each word's time:
   * stray punctuation joins the word before it, the first word is capitalised,
   * a dangling comma at the end goes. Times never run backwards.
   */
  function polishWords(words, s) {
    var out = [];
    words.forEach(function (w) {
      var t = String(w.text).trim();
      if (!t) return;
      if (out.length && /^[,.;:!?…)\]"”]+$/u.test(t)) { out[out.length - 1].text += t; return; }
      out.push({ text: t, start: w.start });
    });
    if (s.trimPunct && out.length) {
      var last = out[out.length - 1];
      last.text = last.text.replace(/[\s,;:–—-]+$/u, '');
      if (!last.text) out.pop();
    }
    if (s.capitalize && out.length) out[0].text = out[0].text.replace(/^(["“'(¿¡]*)(\p{Ll})/u, function (_, a, c) { return a + c.toUpperCase(); });
    if (s.censor) out.forEach(function (w) { w.text = censorWord(w.text, s.censorStyle); });
    for (var i = 1; i < out.length; i++) if (out[i].start < out[i - 1].start) out[i].start = out[i - 1].start;
    return out;
  }

  /** Split a (possibly hand-edited, multi-word) token into words spread across its time. */
  function tokenWords(text, start, end) {
    var parts = String(text).trim().split(/\s+/).filter(Boolean), dur = Math.max(0, end - start);
    return parts.map(function (p, k) { return { text: p, start: start + dur * k / parts.length }; });
  }

  /**
   * Build the final lines.
   * doc: {tokens, kind, overrides: {index: bool}, edits: {index: string}, offset}
   * returns [{start, text, first, tokens:[index...]}]
   */
  function buildLines(doc, s) {
    s = Object.assign({}, DEFAULTS, s);
    var tokens = doc.tokens, br = autoBreaks(tokens, doc.kind, s);
    var ov = doc.overrides || {}, ed = doc.edits || {};
    Object.keys(ov).forEach(function (k) { var i = +k; if (i > 0 && i < br.length) br[i] = !!ov[k]; });
    var lines = [], cur = null;
    for (var i = 0; i < tokens.length; i++) {
      if (br[i] || !cur) { cur = { idx: [] }; lines.push(cur); }
      cur.idx.push(i);
    }
    var out = [];
    lines.forEach(function (L) {
      var vis = L.idx.filter(function (i) { return (ed[i] !== undefined ? ed[i] : tokens[i].text).trim() !== ''; });
      if (!vis.length) { out.push({ start: tokens[L.idx[0]].start + (doc.offset || 0), end: tokens[L.idx[0]].start + (doc.offset || 0), text: '', first: L.idx[0], tokens: L.idx, empty: true }); return; }
      var off = doc.offset || 0, raw = [];
      vis.forEach(function (i) {
        raw = raw.concat(tokenWords(ed[i] !== undefined ? ed[i] : tokens[i].text, tokens[i].start + off, tokens[i].end + off));
      });
      var words = polishWords(raw, s);
      if (!words.length) { out.push({ start: tokens[vis[0]].start + off, end: tokens[vis[0]].start + off, text: '', first: L.idx[0], tokens: L.idx, empty: true }); return; }
      out.push({ start: words[0].start, end: tokens[vis[vis.length - 1]].end + off,
        text: words.map(function (w) { return w.text; }).join(' '), words: words, first: L.idx[0], tokens: L.idx });
    });
    return out;
  }

  /** "<00:27.823>" style word stamp: always milliseconds. */
  function wordStamp(sec) { return formatStamp(sec, 3).replace(/^\[/, '<').replace(/\]$/, '>'); }

  /**
   * The lyric sheet as text. With s.wordTimes (the default) every word carries its own time,
   * enhanced-LRC style:  [00:05.38] <00:05.38>The <00:05.560>harbour <00:05.940>lights
   * (the first word repeats the line's stamp). Without it: [00:05.38] The harbour lights
   */
  function toText(lines, s) {
    s = Object.assign({}, DEFAULTS, s);
    return lines.filter(function (l) { return !l.empty && l.text; })
      .map(function (l) {
        var stamp = formatStamp(l.start, s.precision);
        if (!s.wordTimes || !l.words || !l.words.length) return stamp + ' ' + l.text;
        var prev = l.start;
        return stamp + ' ' + l.words.map(function (w, k) {
          if (k === 0) return '<' + stamp.slice(1, -1) + '>' + w.text;
          var t = Math.max(prev, w.start); prev = t;
          return wordStamp(t) + w.text;
        }).join(' ');
      }).join('\n') + '\n';
  }

  function srtTime(sec) {
    var ms = Math.round(Math.max(0, sec) * 1000);
    return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map(function (v) { return String(v).padStart(2, '0'); }).join(':') + ',' + String(ms % 1000).padStart(3, '0');
  }

  /**
   * Standard .srt text from [{start, end, text}].
   * An entry ends at its own end time, never after the next one starts, and lasts at least 0.1 s.
   */
  function toSrt(entries, opts) {
    var hold = (opts && opts.hold) || 0;
    var list = entries.filter(function (e) { return e && !e.empty && String(e.text).trim(); })
      .map(function (e) { return { start: Math.max(0, e.start), end: e.end, text: String(e.text).trim() }; });
    // Starts must strictly increase (players dislike ties), and no cue may run into the next one.
    var prevStart = -1;
    list.forEach(function (e) { if (e.start <= prevStart + 0.0005) e.start = prevStart + 0.01; prevStart = e.start; });
    return list.map(function (e, i) {
      var next = list[i + 1], end = (e.end != null && e.end > e.start ? e.end : e.start + 2) + hold;
      end = Math.max(end, e.start + 0.1);
      if (next && end > next.start) end = next.start;
      return (i + 1) + '\n' + srtTime(e.start) + ' --> ' + srtTime(end) + '\n' + e.text + '\n';
    }).join('\n');
  }

  /** Word-level cues as .srt text, from [{text, start, end}] (Whisper output). */
  function wordsToSrt(words) { return toSrt(words.map(function (w) { return { start: w.start, end: w.end, text: w.text }; })); }

  /** One-shot conversion, handy for tests and scripts. */
  function convert(raw, s) {
    var cues = parseSubtitles(raw), kind = (s && s.kind && s.kind !== 'auto') ? s.kind : detectKind(cues);
    var doc = { tokens: buildTokens(cues, kind), kind: kind, overrides: {}, edits: {}, offset: (s && s.offset) || 0 };
    return toText(buildLines(doc, s), s);
  }

  /* ---------- matching against real lyrics ---------- */
  var SECTION_RE = /^[\[(]\s*(?:intro|verse|pre-?chorus|chorus|post-?chorus|hook|refrain|bridge|break|interlude|instrumental|outro|breakdown|drop|part|segment|skit|spoken|solo)\b[^\])]*[\])]$/i;

  /** Clean pasted or downloaded lyrics into an array of lyric lines. */
  function parseLyrics(text) {
    var out = [];
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach(function (raw, idx, all) {
      var t = raw.replace(/^(\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/, '')             // LRC timestamps
        .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();  // word timestamps
      if (!t) return;
      if (/^\[[^\]]*\]$/.test(t) || SECTION_RE.test(t)) return;                    // [Chorus], (Verse 2)
      if (/^\d+\s+Contributors?/i.test(t) || /^Translations?$/i.test(t)) return;  // Genius page furniture
      if (/^You might also like/i.test(t) || /^\d*\s*Embed$/i.test(t) || /^See .+ Live$/i.test(t)) return;
      if (/Lyrics$/.test(t) && /Contributors?/i.test(t)) return;
      t = t.replace(/\d*\s*Embed$/, '').replace(/\s*[\[(]?\s*[x×]\s*\d+\s*[\])]?$/i, '').trim();
      if (t) out.push(t);
    });
    return out;
  }

  /** Time-synced lyrics ("[01:23.45] line") → {lines, times}; returns null when the text has no timestamps. */
  function parseSynced(text) {
    var lines = [], times = [], any = false;
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach(function (raw) {
      var m = /^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)\s*(.*)$/.exec(raw);
      if (!m) return;
      any = true;
      var t = m[2].replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();
      if (!t || /^\[[^\]]*\]$/.test(t) || SECTION_RE.test(t) || /^♪+$/.test(t)) return;
      // A line may carry several stamps when it repeats: "[00:12.00][01:40.00] text"
      m[1].match(/\[[^\]]+\]/g).forEach(function (st) {
        var p = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/.exec(st);
        times.push(+p[1] * 60 + +p[2] + (p[3] ? +('0.' + p[3]) : 0)); lines.push(t);
      });
    });
    if (!any || !lines.length) return null;
    var order = times.map(function (t, i) { return i; }).sort(function (a, b) { return times[a] - times[b]; });
    return { lines: order.map(function (i) { return lines[i]; }), times: order.map(function (i) { return times[i]; }) };
  }

  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s.length ? s[Math.floor(s.length / 2)] : 0; }

  function normWord(w) {
    return String(w).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function lev(a, b) {
    if (a === b) return 0;
    var prev = new Array(b.length + 1), curr = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (j = 1; j <= b.length; j++) {
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      var tmp = prev; prev = curr; curr = tmp;
    }
    return prev[b.length];
  }

  // A mismatch (-0.9) costs slightly less than skipping one word on each side (-0.7 + -0.25),
  // so a misheard word lines up with the lyric word it replaced.
  function wordScore(a, b, fuzzy) {
    if (a === b) return 2;
    if (!fuzzy || Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 3) return -0.9;
    var r = 1 - lev(a, b) / Math.max(a.length, b.length);
    return r >= 0.6 ? 1 : -0.9;
  }

  /**
   * Line up transcription words with real lyric lines.
   * words: [{text, start, end}] (the transcription, in order)
   * lyricLines: [string]
   * Returns {lines:[{text, start, end, conf, estimated}], score, found, total}
   */
  function alignLyrics(words, lyricLines, syncedTimes) {
    var T = [], R = [];
    words.forEach(function (w, wi) {
      String(w.text).split(/\s+/).forEach(function (part) { var n = normWord(part); if (n) T.push({ n: n, w: part, src: wi, start: w.start, end: w.end }); });
    });
    var lineWords = lyricLines.map(function () { return 0; });
    lyricLines.forEach(function (line, li) {
      // Parts with no letters ("&", "—") ride along with a neighbouring word so the text stays whole.
      var lead = '', mine = [];
      line.split(/\s+/).filter(Boolean).forEach(function (part) {
        var n = normWord(part);
        if (!n) { if (mine.length) mine[mine.length - 1].w += ' ' + part; else lead += (lead ? ' ' : '') + part; return; }
        var r = { n: n, w: lead ? lead + ' ' + part : part, li: li, k: lineWords[li] };
        lead = ''; mine.push(r); R.push(r); lineWords[li]++;
      });
    });
    var n = T.length, m = R.length;
    if (!m) return { lines: [], score: 0, found: 0, total: 0, heard: n };
    if (!n) {
      var hasT = syncedTimes && syncedTimes.length === lyricLines.length;
      return { lines: lyricLines.map(function (text, li) {
        var st = hasT ? syncedTimes[li] : li * 3, nx = hasT && li + 1 < lyricLines.length ? syncedTimes[li + 1] : st + 3;
        var en = Math.min(nx, st + 0.45 * Math.max(1, lineWords[li]) + 0.4), parts = text.split(/\s+/).filter(Boolean);
        return { text: text, start: st, end: en, conf: 0, estimated: !hasT, source: hasT ? 'lrclib' : 'guess', words: lineWords[li],
          wordTimes: parts.map(function (p, k) { return { text: p, start: st + (en - st) * k / parts.length, end: st + (en - st) * (k + 1) / parts.length }; }) };
      }), score: 0, found: 0, total: m, heard: 0 };
    }
    // Skipping a heard word (an extra or invented word) costs more than skipping a lyric word:
    // whole verses often go unheard under loud music, but heard words are usually real.
    var fuzzy = n * m <= 4e6, W = m + 1, GAP = -0.7, GAP_R = -0.25;
    var H = new Float32Array((n + 1) * W), D = new Uint8Array((n + 1) * W);
    var i, j;
    for (i = 1; i <= n; i++) D[i * W] = 2;
    for (j = 1; j <= m; j++) D[j] = 3;
    for (i = 1; i <= n; i++) {
      var ti = T[i - 1].n, row = i * W, up = (i - 1) * W;
      for (j = 1; j <= m; j++) {
        var d = H[up + j - 1] + wordScore(ti, R[j - 1].n, fuzzy);
        var u = H[up + j] + GAP, l = H[row + j - 1] + GAP_R;
        if (d >= u && d >= l) { H[row + j] = d; D[row + j] = 1; }
        else if (u >= l) { H[row + j] = u; D[row + j] = 2; }
        else { H[row + j] = l; D[row + j] = 3; }
      }
    }
    // Free end gaps: finish anywhere on the last row or column.
    var bi = n, bj = m, best = H[n * W + m];
    for (j = 0; j <= m; j++) if (H[n * W + j] > best) { best = H[n * W + j]; bi = n; bj = j; }
    for (i = 0; i <= n; i++) if (H[i * W + m] > best) { best = H[i * W + m]; bi = i; bj = m; }
    var match = new Int32Array(m).fill(-1), found = 0, path = [];
    i = bi; j = bj;
    while (i > 0 && j > 0) {
      var dir = D[i * W + j];
      if (dir === 1) {
        var good = wordScore(T[i - 1].n, R[j - 1].n, fuzzy) > 0;
        if (good) { match[j - 1] = i - 1; found++; }
        path.push({ op: good ? 'match' : 'sub', t: i - 1, r: j - 1 });
        i--; j--;
      } else if (dir === 2) { path.push({ op: 'extra', t: i - 1 }); i--; }
      else { path.push({ op: 'missing', r: j - 1 }); j--; }
    }
    path.reverse();

    // A line's first (or last) word sometimes latches onto a stray sound seconds away from the rest
    // of the line ("I" … 2.5 s … "can hear the bombs"). Drop such outliers so they get re-timed
    // from their neighbours.
    var lineJs = lyricLines.map(function () { return []; });
    for (j = 0; j < m; j++) if (match[j] >= 0) lineJs[R[j].li].push(j);
    lineJs.forEach(function (js) {
      if (js.length < 3) return;
      var g = [];
      for (var q = 0; q + 1 < js.length; q++) g.push(T[match[js[q + 1]]].start - T[match[js[q]]].start);
      if (g[0] > 1.2 && g[0] > 3 * Math.max(median(g.slice(1)), 0.2)) { match[js[0]] = -1; found--; js.shift(); g.shift(); }
      if (js.length >= 3 && g[g.length - 1] > 1.2 && g[g.length - 1] > 3 * Math.max(median(g.slice(0, -1)), 0.2)) { match[js[js.length - 1]] = -1; found--; js.pop(); }
    });

    // Build timed lines.
    var lines = lyricLines.map(function (text, li) { return { text: text, start: null, end: null, conf: 0, estimated: true, words: lineWords[li] }; });
    var hits = lyricLines.map(function () { return 0; });
    for (j = 0; j < m; j++) {
      if (match[j] < 0) continue;
      var L = lines[R[j].li], tw = T[match[j]];
      hits[R[j].li]++;
      if (L.start === null) { L.start = Math.max(0, tw.start - R[j].k * 0.25); L.firstHit = tw.start; }
      L.end = tw.end;
    }
    lines.forEach(function (L, li) {
      if (L.start !== null) { L.conf = L.words ? hits[li] / L.words : 0; L.estimated = false; L.source = 'heard'; }
    });
    // Human-timed lyrics (LRCLIB) fill the lines Whisper couldn't hear. Their clock is shifted to this
    // recording using the lines that were heard clearly.
    if (syncedTimes && syncedTimes.length === lines.length) {
      var diffs = [];
      lines.forEach(function (L, li) { if (L.start !== null && L.conf >= 0.6) diffs.push(L.firstHit - syncedTimes[li]); });
      if (diffs.length >= 2) {
        var off = median(diffs);
        var near = diffs.filter(function (d) { return Math.abs(d - off) < 2.5; }).length;
        if (near >= Math.max(2, diffs.length * 0.5)) {
          lines.forEach(function (L, li) {
            var guess = syncedTimes[li] + off;
            var next = li + 1 < lines.length ? syncedTimes[li + 1] + off : guess + 4;
            if (L.start === null) {
              L.start = guess; L.firstHit = guess; L.end = Math.min(next, guess + 0.45 * Math.max(1, L.words) + 0.4);
              L.estimated = false; L.source = 'lrclib';
            } else if ((L.conf < 0.5 && Math.abs(L.start - guess) > 2) || Math.abs(L.start - guess) > 6) {
              // Few words heard and far from the synced time, or wildly off: trust the synced time.
              L.start = guess; L.firstHit = guess; L.end = Math.max(guess + 0.5, Math.min(next, L.end)); L.source = 'lrclib';
            } else if (lineJs[li].length >= 2 && L.firstHit < guess - 1.2) {
              // First word heard well before the synced time while the rest of the line fits it:
              // that first match was a stray sound.
              var js2 = lineJs[li], t2 = T[match[js2[1]]].start;
              if (t2 >= guess - 0.6) {
                match[js2[0]] = -1; found--; js2.shift();
                L.firstHit = t2; L.start = Math.max(guess - 0.3, t2 - R[js2[0]].k * 0.25);
              }
            }
          });
          lines.offsetToSynced = off;
        }
      }
    }
    // Keep times in order and never earlier than the end of the previous line's sung words.
    var lastEnd = 0;
    lines.forEach(function (L) {
      if (L.start === null) return;
      if (L.start < lastEnd) L.start = Math.min(L.firstHit, Math.max(lastEnd, L.start));
      lastEnd = Math.max(lastEnd, L.end);
    });
    // Lines with no sung match get times spread between their neighbours.
    for (var a = 0; a < lines.length; a++) {
      if (lines[a].start !== null) continue;
      var b = a; while (b < lines.length && lines[b].start === null) b++;
      var from = a > 0 ? (lines[a - 1].end || lines[a - 1].start) : 0;
      var to = b < lines.length ? lines[b].start : from + (b - a) * 3;
      if (to < from) to = from;
      // Share the gap by how many words each line has (long lines take longer to sing).
      var weights = [], wsum = 0;
      for (var c = a; c <= b && c <= lines.length; c++) { var wgt = c < b ? Math.max(1, lines[c].words) : 0; weights.push(wgt); wsum += wgt; }
      var acc = 0, span = to - from, lead = Math.min(1, span * 0.1);
      for (c = a; c < b; c++) {
        lines[c].start = from + lead + (span - lead) * (acc / Math.max(1, wsum));
        acc += weights[c - a];
        lines[c].end = from + lead + (span - lead) * (acc / Math.max(1, wsum));
        lines[c].source = 'guess';
      }
      a = b - 1;
    }
    // Per-word times for each lyric line: heard words keep Whisper's time, the rest are spread
    // evenly between their neighbours (or across the line when nothing in it was heard).
    var perLine = lines.map(function () { return []; });
    for (j = 0; j < m; j++) perLine[R[j].li].push({ text: R[j].w, t: match[j] >= 0 && lines[R[j].li].source === 'heard' ? T[match[j]] : null });
    lines.forEach(function (L, li) {
      var ws = perLine[li], k2, nextStart = li + 1 < lines.length ? lines[li + 1].start : L.start + 4;
      var lineEnd = Math.max(L.start + 0.3 * ws.length, Math.min(nextStart, L.end > L.start ? L.end : L.start + 0.45 * ws.length));
      if (lineEnd > nextStart && nextStart > L.start) lineEnd = nextStart;
      var times = ws.map(function (x) { return x.t ? { start: x.t.start, end: x.t.end } : null; });
      for (k2 = 0; k2 < ws.length; k2++) {
        if (times[k2]) continue;
        var a2 = k2 - 1, b2 = k2; while (b2 < ws.length && !times[b2]) b2++;
        var from2 = a2 >= 0 ? times[a2].end : L.start, to2 = b2 < ws.length ? times[b2].start : lineEnd;
        if (to2 < from2) to2 = from2;
        var gapN = b2 - k2, stp = (to2 - from2) / gapN;
        for (var q2 = k2; q2 < b2; q2++) times[q2] = { start: from2 + stp * (q2 - k2), end: from2 + stp * (q2 - k2 + 1) };
        k2 = b2 - 1;
      }
      L.wordTimes = ws.map(function (x, i2) { return { text: x.text, start: times[i2].start, end: Math.max(times[i2].start + 0.05, times[i2].end), heard: !!x.t }; });
    });
    lines.forEach(function (L) { delete L.firstHit; });
    return { lines: lines, score: (2 * found) / (n + m), found: found, total: m, heard: n, offsetToSynced: lines.offsetToSynced, _T: T, _R: R, _path: path };
  }

  /**
   * Word fixes that make the transcription read like the real lyrics while keeping its timing.
   * Returns {texts: {wordIndex: newText}, changed: n} where wordIndex indexes `words`.
   * - misheard words are replaced by the lyric word (with the lyric's punctuation)
   * - up to 4 lyric words the transcription skipped are added after the word before them
   * - up to 3 stray extra words between matched words are removed
   * Long unmatched stretches (lyrics that weren't sung, repeats the lyrics don't list) are left alone.
   */
  function lyricFixes(words, lyricLines) {
    var a = alignLyrics(words, lyricLines), T = a._T || [], R = a._R || [], path = a._path || [];
    var rep = T.map(function (t) { return t.w; }), drop = T.map(function () { return false; }), after = T.map(function () { return []; });
    var q, k;
    // Word-level only, never whole lines. Correctly heard words take the lyric's spelling and
    // punctuation. Anything else is a "slip": a stretch between two correctly heard words.
    //  - a misheard word is replaced when it sounds like the lyric word ("grin" → "grand");
    //  - a short slip (up to 3 words, inside one lyric line) is fixed in full: misheard words
    //    swapped, skipped words added, stray extra words removed ("of gum" → "that I've grown");
    //  - longer garbled stretches are left exactly as heard for you to check.
    for (q = 0; q < path.length; q++) if (path[q].op === 'match') rep[path[q].t] = R[path[q].r].w;
    function soundsLike(a, b) { return 1 - lev(a, b) / Math.max(a.length, b.length) >= 0.5; }
    for (q = 0; q < path.length; q = k) {
      if (path[q].op === 'match') { k = q + 1; continue; }
      k = q; while (k < path.length && path[k].op !== 'match') k++;
      var run = path.slice(q, k), prev = path[q - 1], next = path[k];
      var bounded = !!(prev && next);                                     // correctly heard words on both sides
      var subs = run.filter(function (s) { return s.op === 'sub'; });
      var miss = run.filter(function (s) { return s.op === 'missing'; });
      var extra = run.filter(function (s) { return s.op === 'extra'; });
      var lyricLinesInRun = {};
      run.forEach(function (s) { if (s.r != null) lyricLinesInRun[R[s.r].li] = 1; });
      var small = bounded && run.length <= 3 && Object.keys(lyricLinesInRun).length <= 1;
      if (small) {
        var anchor = prev.t;                                   // skipped words follow the last heard word
        run.forEach(function (s) {
          if (s.op === 'sub') { rep[s.t] = R[s.r].w; anchor = s.t; }
          else if (s.op === 'extra') { drop[s.t] = true; }
          else after[anchor].push(R[s.r].w);
        });
      } else {
        subs.forEach(function (s) { if (soundsLike(T[s.t].n, R[s.r].n)) rep[s.t] = R[s.r].w; });
      }
    }
    var byWord = {};
    T.forEach(function (t, ti) {
      var txt = drop[ti] ? '' : rep[ti];
      if (after[ti].length) txt = (txt ? txt + ' ' : '') + after[ti].join(' ');
      (byWord[t.src] = byWord[t.src] || []).push(txt);
    });
    var texts = {}, changed = 0;
    Object.keys(byWord).forEach(function (wi) {
      var nt = byWord[wi].filter(Boolean).join(' ');
      if (nt !== String(words[wi].text).trim()) { texts[wi] = nt; changed++; }
    });
    return { texts: texts, changed: changed };
  }

  root.SRTCore = {
    censorWord: censorWord, isCurse: isCurse,
    toSrt: toSrt, wordsToSrt: wordsToSrt, srtTime: srtTime, polishWords: polishWords, parseLrc: parseLrc, wordStamp: wordStamp,
    parseSynced: parseSynced, parseLyrics: parseLyrics, alignLyrics: alignLyrics, lyricFixes: lyricFixes, normWord: normWord,
    wordsPerCue: wordsPerCue,
    wordsPerCueLabel: function (cues) { return wordsPerCue(cues).toFixed(1) + ' words per subtitle'; },
    decodeBytes: decodeBytes, parseTime: parseTime, parseSubtitles: parseSubtitles, detectKind: detectKind,
    buildTokens: buildTokens, autoBreaks: autoBreaks, buildLines: buildLines, toText: toText,
    formatStamp: formatStamp, polish: polish, convert: convert, isCapStart: isCapStart, DEFAULTS: DEFAULTS
  };
})(typeof window !== 'undefined' ? window : globalThis);
