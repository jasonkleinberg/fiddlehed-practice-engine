/* ============================================================================
 * FiddleHed Practice Engine — 3-layer play-along prototype (Tone.js)
 * ----------------------------------------------------------------------------
 * Three synced layers on ONE Tone.Transport (one clock = sample-accurate sync):
 *   1. Melody  — Tone.Sampler, real violin samples (tonejs-instruments).
 *   2. Organ   — stacked-sine PolySynth, chords read from MusicXML <harmony>.
 *   3. Kick    — MetroDrone's Tone.MembraneSynth, one hit per beat.
 * Each layer routes through its own Tone.Gain for an independent volume slider.
 * Tempo is the Transport BPM, so all three scale together for free.
 *
 * This is a standalone prototype (playalong.html). The old AlphaTab app
 * (index.html / js/player.js) is untouched.
 * ==========================================================================*/

(() => {
  "use strict";

  // ---- Config -------------------------------------------------------------
  // Version: bump on EVERY user-visible change and tell Jason the number in
  // chat — it's how he verifies a hard-refresh actually took.
  const APP_VERSION = "1.48"; // v1.48: Full loop no longer clips a final bar that is already short by the pickup (Hanukkah, O Christmas Tree); per-tune "noPickup" index flag for tunes that open with rests but have no pickup (Sugar Plum). v1.47: Sugar Plum Fairy gets chords (from the Ethan Hein guitar chart). v1.46: Merry FiddleMas holiday tunes — dropdown groups by a record's optional "group" name (else "Module N"); labels skip the lesson number when a tune has none. v1.45: spacebar play/pause works after using the tune dropdown or any slider (was ignored while they held focus). v1.44: "Send Jason feedback" mailto in the app (subject "Practice Engine"; body pre-filled with tune, version, device). v1.43: v1.43: "Demo" toggle opens Jason's Vimeo demo in place (lazy-loaded; pauses playback). v1.42: v1.42: count-in is TWO bars (Jason: one bar "sneaks up on you", esp. waltzes, jigs, pickups), accent on each bar's 1. v1.41: count-in (one bar of clicks, pickup-aware; 4 in 4/4, 3 in waltzes, 2 in jigs) + removed "three layers" footer text. Prev 1.40: // single-tune mode for lesson pages (?solo=1&tune=<slug>, optional &full=<fiddlehed.com URL>) + iPhone/iPad "turn off Silent Mode" banner (as in MetroDrone)
  // CACHE-BUSTER (v1.9): tune XMLs and index.json load via fetch(), which
  // Safari caches independently of the page — a hard-refresh renews the app
  // but can keep serving STALE TUNE FILES (bit Jason on 7/15: fixed
  // Ballydesmond XML on disk, browser showed the old one). Version-stamping
  // the URLs makes every app version fetch fresh copies.
  const bust = (url) => url + "?v=" + APP_VERSION;

  // ---- Analytics (GA4 custom events) --------------------------------------
  // Added v1.17. The GA4 tag lives in playalong.html; this fires the events.
  // The beta's three bars (opened it / came back on a 2nd day / used tempo or
  // loop) are all EVENT questions -- pageviews answer none of them.
  //
  // Context is captured ONCE, right here at load, and deliberately BEFORE
  // anything can rewrite the URL:
  //   t       tester id from the beta invite link (?t=deb). The 2nd-day
  //           metric resolves per named tester, so it does not depend on
  //           localStorage -- which is unreliable for us anyway, since the
  //           app runs in a THIRD-PARTY iframe (jkleinberg.com inside
  //           fiddlehed.com) where Safari/iOS caps script-writable storage.
  //   member  '1'/'0' from the WP embed shortcode. Never a name or email.
  //   solo    the single-tune lesson-page embed (?solo=1) vs the full library.
  //   surface 'embed' inside an iframe, 'direct' standalone.
  const PE_PARAMS = new URLSearchParams(location.search);
  const SNAG_OLD = PE_PARAMS.get("snag") === "old";   // v1.37 A/B switch
  // v1.38: iPhone/iPad play Web Audio through the ringer channel, so Silent
  // Mode mutes the app while it looks like it's playing (Jason hit this on
  // the iPad in the beta). Same banner and detection as MetroDrone; iPadOS
  // reports itself as a Mac, hence the touch-points check.
  try {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (isIOS) {
      const w = document.getElementById("ios-warning");
      if (w) w.hidden = false;
    }
  } catch (_) {}
  const SOLO = !!PE_PARAMS.get("solo") && PE_PARAMS.get("solo") !== "0";   // v1.38
  function applySoloMode() {
    const picker = document.querySelector(".picker");
    if (picker) picker.hidden = true;
    if (els.tuneResults) els.tuneResults.hidden = true;
    document.body.classList.add("pe-solo");
    // Link to the full library (opens in the parent page, not the iframe).
    // Only fiddlehed.com addresses are accepted, so the param can't be used
    // to send students somewhere else.
    const full = PE_PARAMS.get("full");
    const box = document.getElementById("solo-more");
    const a = document.getElementById("solo-more-link");
    if (full && box && a) {
      try {
        const u = new URL(full);
        if (u.protocol === "https:" && /(^|\.)fiddlehed\.com$/.test(u.hostname)) {
          a.href = u.href;
          box.hidden = false;
          a.addEventListener("click", () => track("pe_solo_full_click", {}));
        }
      } catch (_) { /* bad URL — no link */ }
    }
  }
  const peBucket = () => ({ hl: peS(), late: peS(), head: peS(), tick: peS(), raf: peS(), lag: peS() });
  function peS() { return { n: 0, sum: 0, max: -Infinity }; }
  function peStat(a, v) { if (typeof v !== "number" || !isFinite(v)) return; a.n++; a.sum += v; if (v > a.max) a.max = v; }
  window.__peDbg = { show: false, hidden: peBucket(), shown: peBucket(), trig: [], miss: 0, pitchMiss: 0, lastRaf: 0, lastTick: 0, lastPaint: 0, el: null };
  const PE_CONTEXT = {
    t: PE_PARAMS.get("t") || "none",
    member: PE_PARAMS.get("member") || "unknown",
    solo: PE_PARAMS.get("solo") ? "1" : "0",
    surface: (window.self !== window.top) ? "embed" : "direct",
    app_version: APP_VERSION,
  };
  const PE_LOADED_AT = Date.now();
  let pePlayStartedAt = null;   // set on first Play, for true listening time
  let pePlayed = false;

  function track(name, params) {
    try {
      if (typeof gtag !== "function") return;
      gtag("event", name, Object.assign(
        {}, PE_CONTEXT, { tune: (engine && engine.current && engine.current.slug) || "none" }, params || {}
      ));
      console.log("[track]", name, params || {});
    } catch (err) {
      // Analytics must never break the instrument.
      console.warn("[track] failed", err);
    }
  }

  // Sliders fire on every pixel of travel. Debounce so GA4 records the value
  // the student landed on, not the sixty they dragged through.
  function trackDebounced(name, params, key, delay) {
    trackDebounced.timers = trackDebounced.timers || {};
    clearTimeout(trackDebounced.timers[key]);
    trackDebounced.timers[key] = setTimeout(() => track(name, params), delay || 1200);
  }
  // -------------------------------------------------------------------------
  const INDEX_FILE = "music/index.json";
  const DEFAULT_BPM = 90;   // used when a tune's index.json tempo is null
  // v1.20: SELF-HOSTED, TRIMMED samples. The CDN mp3s carried 20-40ms of
  // leading silence plus a slow bow swell — the source of the melody-vs-kick
  // lag that compensation never fully cured (worst >100 BPM / eighth notes).
  // Each wav is the CDN sample with silence + sub-15%-of-sustain ramp cut
  // (8ms fade-in), capped at 4.5s. Residual onsets measured offline (50% of
  // early-sustain level) live in VIOLIN_ONSET below — remeasure if these
  // files ever change.
  // v1.21: TWO sample sets, A/B-switchable via URL param — append
  // &samples=v1 to compare. v1 = trimmed only (natural bow swell kept);
  // v2 (default) = trimmed + attack-normalized (every sample rises to
  // sustain level over a uniform 25ms ramp, so per-note timing jitter
  // collapses: measured onsets 11-13ms across all 15, was 9-78ms).
  const SAMPLE_SETS = {
    v1: {
      base: "samples/violin/",
      leadBias: 0.01, leadTempo: 0.02,
      onset: {
        G3: 0.015, A3: 0.009, C4: 0.035, E4: 0.017, G4: 0.078,
        A4: 0.020, C5: 0.038, E5: 0.020, G5: 0.026, A5: 0.029,
        C6: 0.055, E6: 0.046, G6: 0.015, A6: 0.009, C7: 0.023,
      },
    },
    v2: {
      base: "samples/violin-v2/",
      leadBias: 0.005, leadTempo: 0.01,
      onset: {
        G3: 0.011, A3: 0.011, C4: 0.012, E4: 0.011, G4: 0.013,
        A4: 0.012, C5: 0.013, E5: 0.012, G5: 0.012, A5: 0.012,
        C6: 0.013, E6: 0.011, G6: 0.011, A6: 0.012, C7: 0.012,
      },
    },
  };
  const SAMPLE_SET =
    new URLSearchParams(location.search).get("samples") === "v1" ? "v1" : "v2";
  const VIOLIN_BASE = SAMPLE_SETS[SAMPLE_SET].base;
  const VIOLIN_URLS = {
    A3: "A3.wav", C4: "C4.wav", E4: "E4.wav", G4: "G4.wav",
    A4: "A4.wav", C5: "C5.wav", E5: "E5.wav", G5: "G5.wav",
    A5: "A5.wav", C6: "C6.wav", E6: "E6.wav", G6: "G6.wav",
    A6: "A6.wav", C7: "C7.wav", G3: "G3.wav",
  };

  // ---- DOM ----------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const els = {
    title: $("tune-title"),
    lessonLink: $("lesson-link"),
    sections: $("sections"),
    tuneSearch: $("tune-search"),
    tuneResults: $("tune-results"),
    tuneSelect: $("tune-select"),
    status: $("status"),
    play: $("play"),
    pause: $("pause"),
    stop: $("stop"),
    tempo: $("tempo"),
    tempoOut: $("tempo-readout"),
    melVol: $("melody-volume"),
    melOut: $("melody-volume-readout"),
    orgVol: $("organ-volume"),
    orgOut: $("organ-volume-readout"),
    backOrgan: $("backing-organ"),
    backGuitar: $("backing-guitar"),
    kickVol: $("kick-volume"),
    kickOut: $("kick-volume-readout"),
    countIn: $("countin"),
    demoToggle: $("demo-toggle"),
    feedbackLink: $("feedback-link"),
    demoPanel: $("demo-panel"),
    demoIframe: $("demo-iframe"),
    scoreWrap: $("score-wrap"),
    scoreToggle: $("score-toggle"),
  };

  function setStatus(msg) { els.status.textContent = msg; }

  // =========================================================================
  // 1. MusicXML PARSER
  //    Walks each measure in document order, tracking a global tick cursor.
  //    Emits melody notes and chord changes with onset times in QUARTER beats.
  // =========================================================================
  const STEP_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  function pitchToMidi(step, alter, octave) {
    return (octave + 1) * 12 + STEP_SEMITONE[step] + (alter || 0);
  }

  // REPEAT / VOLTA EXPANSION (v1.7). MusicXML notates repeats as barline
  // marks; playback must EXPAND them: ‖: A :‖ plays A twice, and volta
  // brackets (1st/2nd endings) pick different bars per pass. Returns the
  // measure indices in playback order. Rules of thumb this implements:
  //   - a backward repeat jumps to the last forward repeat (or the start of
  //     the piece / the bar after the previous finished repeat section);
  //   - an ending bracket whose numbers don't include the current pass is
  //     skipped (jump past its stop barline);
  //   - a played ending with no backward repeat closes the section.
  // Nested repeats and D.C./D.S. are not handled (none in this library).
  function expandRepeats(measures) {
    const info = measures.map((m) => {
      const r = { fwd: false, back: false, times: 2,
                  endingNums: null, endingStops: false };
      for (const bl of m.querySelectorAll(":scope > barline")) {
        const rep = bl.querySelector("repeat");
        if (rep) {
          const dir = rep.getAttribute("direction");
          if (dir === "forward") r.fwd = true;
          if (dir === "backward") {
            r.back = true;
            r.times = parseInt(rep.getAttribute("times") || "2", 10) || 2;
          }
        }
        for (const end of bl.querySelectorAll("ending")) {
          const type = end.getAttribute("type");
          if (type === "start") {
            r.endingNums = (end.getAttribute("number") || "")
              .split(/[,\s]+/).filter(Boolean).map(Number);
          } else {
            r.endingStops = true;          // "stop" or "discontinue"
          }
        }
      }
      return r;
    });

    // Sibelius-export quirk (Fisher's Hornpipe): the "2nd ending" start
    // stamped on the SAME measure whose right barline is the backward
    // repeat — contradictory, since the repeat belongs inside the 1st
    // ending. Trust the repeat: that bar closes ending 1, and the real
    // 2nd ending starts at the following measure.
    for (let i = 0; i + 1 < info.length; i++) {
      const r = info[i];
      if (r.endingNums && !r.endingNums.includes(1) && r.back
          && !info[i + 1].endingNums) {
        info[i + 1].endingNums = r.endingNums;
        r.endingNums = null;
      }
    }

    // Alongside the flat playback order, record SECTION structure (v1.11):
    // each closed repeat region = one musical part (A, B, …), with the
    // playback position where each pass begins and whether it has voltas.
    // buildSections() uses this so loop buttons align with the real parts
    // (halving the played timeline breaks when parts repeat unevenly —
    // Britches: A repeats, B doesn't).
    const order = [];
    const sections = [];
    const cap = measures.length * 8 + 16;  // runaway guard
    let i = 0, repeatStart = 0, pass = 1, inEnding = false;
    let secStart = 0, passStarts = [0], hasVolta = false;
    const closeSection = () => {
      if (order.length > secStart) {
        sections.push({ startOrder: secStart, endOrder: order.length,
                        passStarts, hasVolta });
      }
      secStart = order.length;
      passStarts = [order.length];
      hasVolta = false;
    };
    while (i < measures.length && order.length < cap) {
      const m = info[i];
      if (m.fwd) repeatStart = i;
      if (m.endingNums && !m.endingNums.includes(pass)) {
        // Wrong volta for this pass — skip its bracket. The bracket ends at
        // an explicit stop barline, or (sloppy exports) where the next
        // bracket begins.
        let j = i;
        while (j < measures.length) {
          const stopHere = info[j].endingStops;
          j++;
          if (stopHere) break;
          if (j < measures.length && info[j].endingNums) break;
        }
        i = j;
        continue;
      }
      if (m.endingNums) { inEnding = true; hasVolta = true; }
      order.push(i);
      if (m.back && pass < m.times) {
        pass++;
        inEnding = false;
        i = repeatStart;                    // take the repeat
        passStarts.push(order.length);      // next measure starts a new pass
      } else {
        if (m.back || (m.endingStops && inEnding)) {
          // Passed the final ending / final repeat — section is closed.
          pass = 1;
          repeatStart = i + 1;
          inEnding = false;
          closeSection();
        }
        i++;
      }
    }
    closeSection();                          // trailing unrepeated measures
    return { order, sections };
  }

  function parseMusicXML(xmlText, opts = {}) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Bad MusicXML");

    const part = doc.querySelector("part");
    const measures = [...part.querySelectorAll("measure")];
    const { order: playOrder, sections: playSections } = expandRepeats(measures);

    let divisions = null;       // ticks per quarter note (locked at first read)
    let beatsPerBar = 4, beatType = 4;
    let cursor = 0;             // global position in ticks
    let firstMeasureTicks = null; // duration of measure 1 (pickup detection)
    let lastMeasureTicks = 0;     // duration of the final played bar (v1.48)
    let lastRepeatEndIdx = -1;    // playInstances index of the last :| bar
    let lastRepeatEndTick = 0;
    let lastNoteOnset = 0;      // onset of the previous (non-chord) note
    const rawNotes = [];        // { tick, durTick, midi, tieStart, tieStop }
    const chords = [];          // { tick, rootStep, rootAlter, kind }
    const playInstances = [];   // { measureIdx, startTick } — playback order,
                                // incl. repeats; the sheet-music beat map
                                // needs it to light repeated bars every pass.

    for (const mi of playOrder) {
      const m = measures[mi];
      const measureStart = cursor;
      playInstances.push({ measureIdx: mi, startTick: measureStart });
      if (m.querySelector(':scope > barline > repeat[direction="backward"]'))
        lastRepeatEndIdx = playInstances.length - 1;   // v1.22, see below
      let measureMax = cursor;   // v1.19: furthest tick any voice reaches
      for (const el of [...m.children]) {
        switch (el.tagName) {
          case "attributes": {
            const d = el.querySelector("divisions");
            if (d && divisions === null) divisions = parseInt(d.textContent, 10);
            const b = el.querySelector("time > beats");
            const t = el.querySelector("time > beat-type");
            if (b) beatsPerBar = parseInt(b.textContent, 10);
            if (t) beatType = parseInt(t.textContent, 10);
            break;
          }
          case "harmony": {
            const rootStep = el.querySelector("root > root-step")?.textContent;
            const rootAlter = parseInt(
              el.querySelector("root > root-alter")?.textContent || "0", 10);
            const kind = el.querySelector("kind")?.textContent || "major";
            if (rootStep) chords.push({ tick: cursor, rootStep, rootAlter, kind });
            break;
          }
          case "note": {
            const isChord = !!el.querySelector("chord");
            const isRest = !!el.querySelector("rest");
            const durTick = parseInt(
              el.querySelector("duration")?.textContent || "0", 10);
            let onset;
            if (isChord) {
              onset = lastNoteOnset;       // shares previous note's onset
            } else {
              onset = cursor;
              lastNoteOnset = cursor;
              cursor += durTick;           // advance the clock
            }
            if (!isRest) {
              const step = el.querySelector("pitch > step")?.textContent;
              const alter = parseInt(
                el.querySelector("pitch > alter")?.textContent || "0", 10);
              const octave = parseInt(
                el.querySelector("pitch > octave")?.textContent || "4", 10);
              const ties = [...el.querySelectorAll("tie")].map(
                (t) => t.getAttribute("type"));
              const slurs = [...el.querySelectorAll("notations > slur")].map(
                (sl) => sl.getAttribute("type"));
              rawNotes.push({
                tick: onset,
                durTick,
                midi: pitchToMidi(step, alter, octave),
                tieStart: ties.includes("start"),
                tieStop: ties.includes("stop"),
                slurStarts: slurs.filter((t) => t === "start").length,
                slurStops: slurs.filter((t) => t === "stop").length,
              });
            }
            break;
          }
          case "backup":
            measureMax = Math.max(measureMax, cursor);   // v1.19
            cursor -= parseInt(
              el.querySelector("duration")?.textContent || "0", 10);
            break;
          case "forward":
            cursor += parseInt(
              el.querySelector("duration")?.textContent || "0", 10);
            break;
        }
      }
      // v1.19: if a backup voice ended short, snap to the longest voice —
      // otherwise the next measure starts early (kesh-jig__17.09 bar 11 bug).
      cursor = Math.max(cursor, measureMax);
      if (firstMeasureTicks === null) firstMeasureTicks = cursor - measureStart;
      lastMeasureTicks = cursor - measureStart;
      if (lastRepeatEndIdx === playInstances.length - 1) lastRepeatEndTick = cursor;
    }

    if (!divisions) divisions = 256;

    // Merge tied notes: a note with tieStop folds into the open note of the
    // same pitch, extending its duration (one attack, held longer).
    const notes = [];
    for (const n of rawNotes) {
      if (n.tieStop) {
        const prev = [...notes].reverse().find(
          (p) => p.midi === n.midi && p.tieOpen);
        if (prev) {
          prev.durTick += n.durTick;
          prev.tieOpen = n.tieStart;   // stays open if this segment also starts a tie
          prev.slurStarts += n.slurStarts;   // fold slur marks into the merged note
          prev.slurStops += n.slurStops;
          continue;
        }
      }
      notes.push({ ...n, tieOpen: n.tieStart });
    }

    // Slur tracking: a running depth over the merged notes. If depth > 0
    // AFTER a note's own starts/stops are applied, the transition from that
    // note to the next is under a slur → play it legato (no separation).
    let slurDepth = 0;
    for (const n of notes) {
      slurDepth += (n.slurStarts || 0) - (n.slurStops || 0);
      if (slurDepth < 0) slurDepth = 0;   // guard against stray stops
      n.legatoAfter = slurDepth > 0;
    }

    const tpb = divisions;             // ticks per beat (quarter)

    // Pickup (anacrusis) — two engraving conventions in this library:
    //   1. EXPLICIT: measure 1 is shorter than a full bar (a real pickup
    //      measure). Body bars start at pickupBeats.
    //   2. EMBEDDED: measure 1 is full-length but padded with leading rests,
    //      the pickup notes at its end (how some Sibelius exports came out).
    //      Body bars start at the bar-2 downbeat.
    // In both, the final bar is written full-length, so a naive full loop
    // adds pickup-length dead time at the wrap. Fix: loop from the first
    // NOTE to (end − pickup) — the pickup re-enters on the final bar's last
    // beat(s) while the held final note rings over the wrap.
    const totalBeats = cursor / tpb;
    const barTicks = beatsPerBar * tpb * (4 / beatType);
    const barBeats = barTicks / tpb;
    const firstNoteBeat = notes.length ? notes[0].tick / tpb : 0;
    let pickupBeats = 0, loopStartBeats = 0, bodyStartBeats = 0;
    // v1.22: a THIRD convention — the pickup bar sits INSIDE the forward
    // repeat (Peacock Rag, Coleraine, Southwind: `|: pickup | bars… | short
    // closing bar :|`). Every pass already carries its own pickup and the
    // closing bar is short by exactly the pickup, so the timeline is whole
    // bars: loop the FULL length (no overlap trick) and let the A section
    // start on its pickup instead of clipping it to the first downbeat.
    let pickupInRepeat = false;
    // v1.48: index.json "noPickup": true — the tune opens with written rests
    // that are NOT a pickup (Sugar Plum). Play it exactly as written.
    if (opts.noPickup) {
      // no pickup: loop the whole written timeline, rests included
    } else if (firstMeasureTicks && firstMeasureTicks < barTicks) {
      pickupBeats = firstMeasureTicks / tpb;            // explicit
      bodyStartBeats = pickupBeats;
      const m0 = measures[playOrder[0]];
      pickupInRepeat = !![...m0.querySelectorAll(":scope > barline > repeat")]
        .find((r) => r.getAttribute("direction") === "forward");
    } else if (firstNoteBeat > 0 && firstNoteBeat < barBeats) {
      pickupBeats = barBeats - firstNoteBeat;           // embedded
      loopStartBeats = firstNoteBeat;                   // skip the silent rests
      bodyStartBeats = barBeats;
    }

    // v1.19: collapse consecutive identical chords so the organ sustains
    // instead of re-attacking every bar (chords are notated per-bar in many
    // exports). Keep any chord that lands on a section pass start so A/B
    // looping still opens with its chord sounding.
    const passStartTicks = new Set();
    for (const sec of playSections)
      for (const o of sec.passStarts)
        passStartTicks.add(
          o < playInstances.length ? playInstances[o].startTick : cursor);
    for (let i = chords.length - 1; i > 0; i--) {
      const c = chords[i], p = chords[i - 1];
      if (passStartTicks.has(c.tick)) continue;
      if (p.rootStep === c.rootStep && p.rootAlter === c.rootAlter &&
          p.kind === c.kind) chords.splice(i, 1);
    }

    return {
      divisions,
      beatsPerBar,
      beatType,
      pickupBeats,
      pickupInRepeat,
      loopStartBeats,
      bodyStartBeats,
      totalBeats,
      // loop END (start = loopStartBeats): overlap trick unless the pickup
      // already lives inside the repeat (then the timeline is whole bars).
      // A written-out final bar AFTER the last :| (Peacock Rag's closing
      // D) is an ending, not part of the form — the loop stops at the :|.
      // v1.48: if the final bar is already short (the engraver gave the
      // pickup's time back there — Hanukkah, O Christmas Tree), the
      // timeline is whole bars: loop the full length, or the overlap trick
      // clips the last note/rest a second time.
      loopBeats: pickupInRepeat
        ? (lastRepeatEndTick > 0 ? lastRepeatEndTick / tpb : totalBeats)
        : (pickupBeats > 0 && lastMeasureTicks > 0 && lastMeasureTicks < barTicks - 1e-6)
          ? totalBeats
          : totalBeats - pickupBeats,
      playInstances: playInstances.map((p) => ({
        measureIdx: p.measureIdx,
        startBeat: p.startTick / tpb,
      })),
      // Musical parts (closed repeat regions) in PLAYED beats.
      parts: playSections.map((sec) => {
        const beatAt = (o) => o < playInstances.length
          ? playInstances[o].startTick / tpb : cursor / tpb;
        return {
          start: beatAt(sec.startOrder),
          end: beatAt(sec.endOrder),
          passStartBeats: sec.passStarts.map(beatAt),
          hasVolta: sec.hasVolta,
        };
      }),
      notes: notes.map((n) => ({
        beat: n.tick / tpb,
        durBeats: n.durTick / tpb,
        midi: n.midi,
        legatoAfter: n.legatoAfter,
      })),
      chords: chords.map((c) => ({
        beat: c.tick / tpb,
        rootStep: c.rootStep, rootAlter: c.rootAlter, kind: c.kind,   // v1.26: guitar bass needs the real root
        midis: chordMidis(c.rootStep, c.rootAlter, c.kind),
        label: c.rootStep + (c.rootAlter > 0 ? "#" : c.rootAlter < 0 ? "b" : "")
          + kindShort(c.kind),
      })),
    };
  }

  // v1.24 ORGAN REGISTER. Beta feedback (and Jason's ear): the organ was
  // muddy. Cause: root-position triads built from octave 3 put close thirds
  // as low as C3-E3, below where a third sounds clear. Fix: voice every chord
  // inside ONE fixed 12-semitone window starting at ORGAN_LOW. Each chord tone
  // lands exactly once in the window, so chords come out as inversions
  // (D = A3 D4 F#4) -- about a fourth to a fifth higher on average, and the
  // top voice barely moves between chords (smoother, less pumping).
  // Raise/lower ORGAN_LOW by a semitone or two to taste. G3 = the fiddle's
  // open G string: the organ sits just under most melodies, not on top of them.
  // A/B check: add ?organ=old to the URL to hear the pre-1.24 voicing.
  const ORGAN_LOW = 55; // MIDI G3
  const ORGAN_OLD = PE_PARAMS.get("organ") === "old";
  function voiceInWindow(midis) {
    const v = midis
      .map((m) => ORGAN_LOW + ((((m - ORGAN_LOW) % 12) + 12) % 12))
      .sort((a, b) => a - b);
    // Seventh chords can land with a whole step at the very bottom (A7 ->
    // G3 A3 ...), which is its own kind of mud. Lift that bottom note an octave.
    if (v.length > 3 && v[1] - v[0] <= 2) {
      v.push(v.shift() + 12);
    }
    return v;
  }

  // Build a triad (+7th for seventh chords).
  function chordMidis(rootStep, rootAlter, kind) {
    const root = pitchToMidi(rootStep, rootAlter, 3); // pitch class only matters now
    const k = (kind || "").toLowerCase();
    let iv;
    if (k.includes("dim")) iv = [0, 3, 6];
    else if (k.includes("aug")) iv = [0, 4, 8];
    else if (k.includes("min")) iv = [0, 3, 7];
    else iv = [0, 4, 7];                  // major / dominant / default
    if (k.includes("seventh") || k.includes("dominant") || k.includes("-7")) {
      iv = iv.concat(k.includes("major-seventh") ? 11 : 10);
    }
    const rootPosition = iv.map((i) => root + i);
    return ORGAN_OLD ? rootPosition : voiceInWindow(rootPosition);
  }

  function kindShort(kind) {
    const k = (kind || "").toLowerCase();
    if (k.includes("min")) return "m";
    if (k.includes("dim")) return "dim";
    if (k.includes("aug")) return "aug";
    return "";
  }

  // Convert a beat position (in quarter notes) to Tone's bars:beats:sixteenths.
  // Tempo-relative, so Tone.Part reschedules correctly when BPM changes.
  function beatToBBS(beat) {
    const sixteenths = beat * 4;
    const bars = Math.floor(sixteenths / 16);
    let rem = sixteenths - bars * 16;
    const beats = Math.floor(rem / 4);
    const six = rem - beats * 4;
    return `${bars}:${beats}:${six}`;
  }

  // =========================================================================
  // 2. AUDIO ENGINE
  // =========================================================================
  const engine = {
    ready: false,
    built: false,
    tunes: [],        // index.json records, sorted in course order
    current: null,    // the loaded tune's index.json record
    section: null,    // active loop section { label, start, end } in beats
    sectionsList: [], // all sections for the loaded tune ([0] = Full)
    score: null,
    sampler: null,
    organ: null,
    guitar: null,        // v1.26: sampled acoustic guitar (lazy-loaded)
    guitarReady: false,
    backing: "organ",    // which chord sound plays: "organ" | "guitar"
    guitarPart: null,
    kick: null,
    melodyGain: null,
    organGain: null,
    kickGain: null,
    melodyPart: null,
    organPart: null,
    kickEventId: null,
    countSynth: null,   // v1.41: count-in clicks (own gain, so a muted kick still counts you in)
    countGain: null,
    counting: false,
    // Sheet music (OSMD)
    osmd: null,       // OpenSheetMusicDisplay instance (null if CDN failed)
    scoreXml: null,   // raw MusicXML of the loaded tune (for resize re-render)
    noteMap: [],      // [{ beat, durBeats, el }] sorted by beat — beat→SVG map
    activeEls: [],    // SVG <g> elements currently painted red
    scoreHidden: false, // v1.12 memorization toggle: sheet music hidden
    scoreDirty: false,  // tune changed (or resized) while hidden → re-render on show
  };

  // =========================================================================
  // v1.26 GUITAR BACKING. Beta testers kept comparing the app to Strum
  // Machine and said the organ "didn't feel right for fiddle tunes". Jason's
  // call: KEEP the organ, ADD a rhythm guitar, let the student switch.
  //   Sound : real acoustic-guitar samples (tonejs-instruments, CC-BY 3.0 --
  //           same source as the violin), trimmed so every note starts 4 ms
  //           in. Self-hosted in samples/guitar/.
  //   Rhythm: boom-chuck. Bass note on the beat, short chord strum off it.
  //           4/4, 2/4, 2/2 : boom chuck boom chuck (bass alternates root / fifth)
  //           3/4           : boom chuck chuck
  //           6/8, 9/8, 12/8: boom . chuck per dotted-quarter pulse (jig backup)
  //   Loads lazily: nobody downloads 2.5 MB of guitar unless they pick guitar.
  //   Both parts are always scheduled; the callbacks check engine.backing, so
  //   the switch is instant even mid-tune.
  // =========================================================================
  const GUITAR_BASE = "samples/guitar/";
  const GUITAR_URLS = {
    E2: "E2.wav", G2: "G2.wav", A2: "A2.wav", C3: "C3.wav", D3: "D3.wav",
    F3: "F3.wav", G3: "G3.wav", A3: "A3.wav", B3: "B3.wav", D4: "D4.wav",
    E4: "E4.wav", G4: "G4.wav", A4: "A4.wav", C5: "C5.wav",
  };
  const GUITAR_BASS_LOW = 40;      // MIDI E2, the guitar's low E string
  const GUITAR_STRUM_GAP = 0.012;  // seconds between strings in a strum
  // v1.35 feel pass. ?guitar=old plays the v1.26 guitar for A/B. Live-tunable
  // from the console: window.__gtr.up (0–1, how often the light up-strum
  // plays), .loose (0–2, how much timing/loudness varies), .late (seconds the
  // strum sits behind the beat).
  const GUITAR_OLD = PE_PARAMS.get("guitar") === "old";
  // .fill (0–1) = share of bars strummed in steady eighths (v1.36).
  window.__gtr = window.__gtr || { up: 0.7, loose: 1, late: 0.006, fill: 0.4 };
  const GUITAR_CHUCK_LOW = 54;     // MIDI F#3 — strums live on the upper strings
  const midiNote = (m) => Tone.Frequency(m, "midi").toNote();

  function ensureGuitar() {
    if (engine.guitar || typeof Tone === "undefined" || !engine.organGain) return;
    setStatus("Loading guitar…");
    engine.guitar = new Tone.Sampler({
      urls: GUITAR_URLS,
      baseUrl: GUITAR_BASE,
      release: 0.25,
      onload: () => {
        engine.guitarReady = true;
        if (engine.ready) {
          setStatus(Tone.Transport.state === "started" ? "Playing." : "Ready. Press Play.");
        }
      },
    }).connect(engine.organGain);   // shares the "Chords" volume slider
    engine.guitar.volume.value = -3;
  }

  // Turn a tune's chord list into boom-chuck events (beats = quarter notes).
  function guitarEvents(s) {
    if (!s.chords.length) return [];
    const barBeats = s.beatsPerBar * (4 / s.beatType);
    const compound = s.beatType === 8 && s.beatsPerBar % 3 === 0;
    const waltz = !compound && s.beatsPerBar === 3;
    const chordAt = (beat) => {
      let hit = null;
      for (const c of s.chords) { if (c.beat <= beat + 1e-6) hit = c; else break; }
      return hit;
    };
    const fifthOf = (kind) => {
      const k = (kind || "").toLowerCase();
      return k.includes("dim") ? 6 : k.includes("aug") ? 8 : 7;
    };
    const events = [];
    let lastChord = null, boomCount = 0;
    const boom = (beat) => {
      const c = chordAt(beat);
      if (!c) return;
      if (c !== lastChord) { lastChord = c; boomCount = 0; }   // new chord starts on its root
      // Root pitch class comes from the chord record, not the voiced organ notes.
      const rootPc = ((pitchToMidi(c.rootStep, c.rootAlter, 3) % 12) + 12) % 12;
      const root = GUITAR_BASS_LOW + ((rootPc - (GUITAR_BASS_LOW % 12) + 12) % 12);
      let note = root;
      if (boomCount % 2 === 1) {
        const up = root + fifthOf(c.kind);
        note = up <= GUITAR_BASS_LOW + 12 ? up : up - 12;   // keep the bass on the low strings
      }
      boomCount++;
      events.push({ beat, type: "boom", notes: [note], strong: Math.abs(beat - curBar) < 1e-6, bar: curBar });
      // v1.36: quiet strum on the "and" after the bass note. Only sounds in
      // bars the callback has chosen to fill, so those bars run in steady
      // eighths: BOOM-a-CHUCK-a with the "a"s soft.
      if (!compound && !waltz) {
        events.push({ beat: beat + 0.5, type: "fill", strings: upperStrings(c).slice(-3).reverse(), bar: curBar });
      }
    };
    const upperStrings = (c) => {
      const pcs = [...new Set(c.midis.map((m) => ((m % 12) + 12) % 12))];
      const out = [];
      for (let m = GUITAR_CHUCK_LOW; m < GUITAR_CHUCK_LOW + 30 && out.length < 4; m++) {
        if (pcs.includes(m % 12)) out.push(m);
      }
      return out;
    };
    const chuck = (beat) => {
      const c = chordAt(beat);
      if (!c) return;
      const notes = c.midis.slice();
      notes.push(notes[0] + 12);          // one more string on top for a fuller strum
      // v1.35 voicing: four chord tones climbing from F#3, like the upper
      // strings of an open chord (7th chords no longer stack five notes).
      const strings = upperStrings(c);
      events.push({ beat, type: "chuck", notes, strings, bar: curBar });
      // Light up-strum on the "and" after the chuck (simple meters only; the
      // callback decides each time whether to play it).
      if (!compound && !waltz) events.push({ beat: beat + 0.5, type: "up", strings: strings.slice(-3).reverse(), bar: curBar });
    };
    let curBar = 0;
    for (let bar = s.bodyStartBeats; bar < s.totalBeats - 1e-6; bar += barBeats) {
      curBar = bar;
      if (compound) {
        for (let p = 0; p < barBeats - 1e-6; p += 1.5) { boom(bar + p); chuck(bar + p + 1); }
      } else if (waltz) {
        boom(bar); chuck(bar + 1); chuck(bar + 2);
      } else {
        const slots = Math.round(barBeats);
        for (let q = 0; q < slots; q++) (q % 2 === 0 ? boom : chuck)(bar + q);
      }
    }
    const out = events.filter((e) => e.beat < s.totalBeats - 1e-6).sort((a, b) => a.beat - b.beat);
    // Each bass note rings until the next one (v1.35), instead of a fixed stub.
    const booms = out.filter((e) => e.type === "boom");
    booms.forEach((b, i) => {
      b.ringBeats = Math.min(4, (i + 1 < booms.length ? booms[i + 1].beat : s.totalBeats) - b.beat);
    });
    return out;
  }

  function setBacking(which, fromUser) {
    engine.backing = which === "guitar" ? "guitar" : "organ";
    PE_CONTEXT.backing = engine.backing;
    if (els.backOrgan && els.backGuitar) {
      const g = engine.backing === "guitar";
      els.backGuitar.classList.toggle("active", g);
      els.backOrgan.classList.toggle("active", !g);
      els.backGuitar.setAttribute("aria-pressed", String(g));
      els.backOrgan.setAttribute("aria-pressed", String(!g));
    }
    if (engine.backing === "guitar") {
      ensureGuitar();
      if (engine.organ && engine.organ.releaseAll) engine.organ.releaseAll();   // cut the held organ chord
    } else if (engine.guitar && engine.guitar.releaseAll) {
      engine.guitar.releaseAll();
    }
    if (fromUser) {
      try { localStorage.setItem("pe_backing", engine.backing); } catch (_) {}
      track("pe_backing_set", { backing: engine.backing });
    }
  }

  function buildInstruments() {
    // Extra scheduling headroom: melody notes trigger up to ~180ms EARLY to
    // compensate sample onsets; the default 100ms lookahead would clamp the
    // bigger leads (G4, E6). 250ms of UI latency is fine for a practice tool.
    if (Tone.context && "lookAhead" in Tone.context) Tone.context.lookAhead = 0.35;
    try {   // readout: how regularly Tone's scheduling clock fires
      if (!window.__peDbg.tickHooked) {
        window.__peDbg.tickHooked = true;
        Tone.context.on("tick", () => {
          const d = window.__peDbg, t = performance.now();
          if (d.lastTick && Tone.Transport.state === "started") peStat((d.show ? d.shown : d.hidden).tick, t - d.lastTick);
          d.lastTick = t;
        });
      }
    } catch (_) {}
    // Per-layer gain → independent volume sliders (MetroDrone Tone.Gain pattern).
    engine.melodyGain = new Tone.Gain(els.melVol.value / 100).toDestination();
    engine.organGain = new Tone.Gain(els.orgVol.value / 100).toDestination();
    engine.kickGain = new Tone.Gain(els.kickVol.value / 100).toDestination();

    // Layer 1 — violin Sampler
    engine.sampler = new Tone.Sampler({
      urls: VIOLIN_URLS,
      baseUrl: VIOLIN_BASE,
      release: 0.4,   // restored — 0.2 made every note ending abrupt/robotic
      onload: () => {
        engine.ready = true;
        enableTransport();
        setStatus("Ready. Press Play.");
      },
    }).connect(engine.melodyGain);

    // Layer 2 — drawbar organ: stacked-sine partials, soft sustain.
    engine.organ = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sine", partials: [1, 0.6, 0.4, 0.25, 0.15, 0.1] },
      envelope: { attack: 0.04, decay: 0.1, sustain: 0.9, release: 0.4 },
    }).connect(engine.organGain);
    engine.organ.volume.value = -8;   // organ sits under the melody

    // Layer 3 — MetroDrone kick (exact MembraneSynth config from that project).
    engine.kick = new Tone.MembraneSynth({
      pitchDecay: 0.008,
      octaves: 2,
      envelope: { attack: 0.0006, decay: 0.1, sustain: 0 },
    }).connect(engine.kickGain);
    // The MetroDrone patch is a short 50ms thud at C2 — fine solo, but buried
    // under violin samples + organ at unity gain. Boost the synth hard so the
    // kick can sit ON TOP of the mix at max slider (Jason: +10 wasn't enough;
    // decay also lengthened 0.05→0.1 for more body/audibility).
    engine.kick.volume.value = 16;

    // v1.41 count-in: same thud as the kick, on its own fixed gain so the
    // count still sounds when a student has turned the kick down to 0.
    engine.countGain = new Tone.Gain(0.4).toDestination();
    engine.countSynth = new Tone.MembraneSynth({
      pitchDecay: 0.008,
      octaves: 2,
      envelope: { attack: 0.0006, decay: 0.1, sustain: 0 },
    }).connect(engine.countGain);
    engine.countSynth.volume.value = 16;

    engine.built = true;
  }

  // Schedule all three layers onto the Transport from the parsed score.
  function scheduleScore() {
    const s = engine.score;

    // Melody — one Part of note events.
    // MELODY LEAD: real violin samples have a soft bow-attack onset, so the
    // pitch "speaks" ~40ms after trigger. Against the instant-attack kick that
    // reads as the melody dragging, worst at fast tempos. Compensate by
    // triggering melody notes early by a fixed wall-clock lead. Clamped so the
    // first note can't be scheduled in the past. Live-tunable in the console:
    // window.__melodyLead = 0.06 (seconds).
    // MEASURED SAMPLE ONSETS (2026-07-07): seconds for each violin sample's
    // amplitude envelope to reach 30% of its peak (ffmpeg/RMS analysis of the
    // actual CDN mp3s). A bowed sample "speaks" this long after triggering —
    // the source of the melody dragging. Varies 3x across samples (A3 29ms,
    // G4 110ms), so a single global lead can't be right for every note.
    // v1.21: per-set measured onsets (t50 of early-sustain, from file start).
    const VIOLIN_ONSET = SAMPLE_SETS[SAMPLE_SET].onset;
    const NAME_MIDI = {};   // "G4" → 67, etc.
    for (const name of Object.keys(VIOLIN_ONSET)) {
      NAME_MIDI[name] =
        pitchToMidi(name[0], 0, parseInt(name.slice(1), 10));
    }
    // Per-note lead: nearest sample's onset, scaled by the repitch rate
    // (Sampler plays a shifted sample faster/slower, which scales its attack
    // too), plus a small global bias. Live-tunable: window.__leadBias (secs,
    // default 0.02; raise if the melody still drags, 0 to trust the table).
    // 7/7 Jason ear-test: still dragging at bias 0.02 → raised to 0.05.
    // (The 30%-of-peak onset measure likely underestimates PERCEIVED attack
    // on bowed samples; perceived onset sits nearer 50% of peak.)
    window.__leadBias = window.__leadBias ?? SAMPLE_SETS[SAMPLE_SET].leadBias;  // per-set; console-tunable
    // TEMPO-AWARE LEAD (7/7, Jason's key observation): timing sounds perfect
    // at 60 BPM but lags as tempo rises, with NO drift. Constant residual
    // error + shrinking beat = the slow bow attack occupies a growing
    // fraction of each (shorter) note, so its perceived landing point slides
    // later relative to the kick. Fix: an extra lead that is 0 at 60 BPM
    // (already right there) and grows with tempo. __leadTempo = seconds of
    // extra lead per doubling-ish of tempo (default 0.05 → +50ms at 120 BPM).
    window.__leadTempo = window.__leadTempo ?? SAMPLE_SETS[SAMPLE_SET].leadTempo;  // per-set; console-tunable
    function melodyLeadFor(midi) {
      let bestName = "A4", bestD = Infinity;
      for (const name in NAME_MIDI) {
        const d = Math.abs(midi - NAME_MIDI[name]);
        if (d < bestD) { bestD = d; bestName = name; }
      }
      const rate = Math.pow(2, (midi - NAME_MIDI[bestName]) / 12);
      const tempoTerm =
        window.__leadTempo * Math.max(0, Tone.Transport.bpm.value / 60 - 1);
      return Math.min(0.32,   // v1.19: cap was clamping big leads at fast tempos (must stay < lookAhead 0.35)
        VIOLIN_ONSET[bestName] / rate + window.__leadBias + tempoTerm);
    }

    // ARTICULATION: how each note ends depends on what follows it.
    //   "slur" — next transition is under a notated slur → full legato, no gap.
    //   "same" — next note is the SAME pitch, back-to-back → clear separation
    //            (otherwise repeated notes blur into one pulse).
    //   "diff" — different pitch → UNCHANGED (gap 0). Jason's 7/6 verdict:
    //            any global gap + shortened release made everything robotic;
    //            different-pitch transitions were fine as they were.
    // Gaps are wall-clock, capped as a fraction of the note so fast passages
    // never choke. Live-tunable: window.__gapSame / window.__gapDiff (secs).
    // 7/7 A/B experiment (Jason): spacing zeroed to test timing feel without
    // any articulation gaps. Restore live: window.__gapSame = 0.05
    window.__gapSame = window.__gapSame ?? 0;
    window.__gapDiff = window.__gapDiff ?? 0;
    const melodyEvents = s.notes.map((n, i) => {
      const next = s.notes[i + 1];
      let artic = "diff";
      if (n.legatoAfter) artic = "slur";
      else if (next && next.midi === n.midi
               && next.beat - (n.beat + n.durBeats) < 0.05) artic = "same";
      return [beatToBBS(n.beat), { ...n, artic }];
    });
    engine.melodyPart = new Tone.Part((time, ev) => {
      const full = ev.durBeats * (60 / Tone.Transport.bpm.value);
      let gap = 0;
      if (ev.artic === "same") gap = Math.min(window.__gapSame, full * 0.35);
      else if (ev.artic === "diff") gap = Math.min(window.__gapDiff, full * 0.2);
      const dur = Math.max(0.05, full - gap);
      // v1.37 "snag" fix. The old clamp was Tone.now(), which already
      // includes the 0.35 s lookAhead — and Part callbacks always fire with
      // time <= now(), so the clamp won on EVERY note: each note was pushed to
      // "whenever the scheduler happened to wake up", 12-50 ms late and
      // different every time (Caren: notes "snag, then burst out"). Now the
      // clamp is the real audio clock, so notes land at time - lead as the
      // onset compensation always intended. ?snag=old = previous timing.
      const when = SNAG_OLD
        ? Math.max(time - melodyLeadFor(ev.midi), Tone.now())
        : Math.max(time - melodyLeadFor(ev.midi), Tone.immediate() + 0.005);
      {                                           // timing readout stats (always on, cheap)
        const d = window.__peDbg, B = d.show ? d.shown : d.hidden;
        peStat(B.late, when - time);                     // how late the note was pushed
        peStat(B.head, time - Tone.immediate());         // how far ahead of the clock it was found
        d.trig.push({ beat: ev.beat, midi: ev.midi, when }); if (d.trig.length > 96) d.trig.shift();
      }
      engine.sampler.triggerAttackRelease(
        Tone.Frequency(ev.midi, "midi").toNote(), dur, when);
    }, melodyEvents);
    engine.melodyPart.start(0);

    // Organ — each chord sustains until the next chord change (or tune end).
    const chordEvents = s.chords.map((c, i) => {
      const endBeat = i + 1 < s.chords.length ? s.chords[i + 1].beat : s.totalBeats;
      return { ...c, durBeats: Math.max(0.1, endBeat - c.beat) };
    });
    engine.organPart = new Tone.Part((time, ev) => {
      if (engine.backing !== "organ") return;
      const dur = ev.durBeats * (60 / Tone.Transport.bpm.value);
      const names = ev.midis.map((m) => Tone.Frequency(m, "midi").toNote());
      engine.organ.triggerAttackRelease(names, dur, time);
    }, chordEvents.map((c) => [beatToBBS(c.beat), c]));
    engine.organPart.start(0);

    // Guitar — boom-chuck from the same chords (v1.26). Silent unless the
    // student has switched the chord sound to guitar and the samples are in.
    engine.guitarPart = new Tone.Part((time, ev) => {
      if (engine.backing !== "guitar" || !engine.guitarReady) return;
      if (!GUITAR_OLD) {
        // v1.35 feel pass — nothing here is random enough to sound drunk:
        // a few ms and a few % each way, like a steady human hand.
        const G = window.__gtr, L = Math.max(0, G.loose);
        const r = () => (Math.random() - 0.5) * 2 * L;       // −L … +L
        const bpm = Tone.Transport.bpm.value, spb = 60 / bpm;
        const clampV = (v) => Math.max(0.05, Math.min(1, v));
        // Each bar start rolls once: is this a filled (steady-eighths) bar?
        if (ev.type === "boom" && ev.strong) {
          engine.gtrBar = { bar: ev.bar, full: bpm <= 140 && Math.random() < G.fill };
        }
        const fullBar = !!engine.gtrBar && engine.gtrBar.bar === ev.bar && engine.gtrBar.full;
        if (ev.type === "boom") {
          const dur = Math.min(1.8, Math.max(0.3, (ev.ringBeats || 2) * spb * 0.95));
          engine.guitar.triggerAttackRelease(midiNote(ev.notes[0]), dur,
            time + Math.max(0, 0.002 + r() * 0.003), clampV((ev.strong ? 0.92 : 0.8) + r() * 0.05));
        } else if (ev.type === "chuck") {
          const gap = Math.min(0.016, (0.009 + Math.random() * 0.006 * L) * Math.min(1, 110 / bpm) + 0.003);
          const t0 = time + Math.max(0, G.late + r() * 0.004);
          const v0 = 0.56 + r() * 0.06, dur = 0.18 + Math.random() * 0.06;
          (ev.strings || ev.notes).forEach((m, i) =>
            engine.guitar.triggerAttackRelease(midiNote(m), dur, t0 + i * gap, clampV(v0 * (1 - 0.07 * i))));
        } else if (ev.type === "up" || ev.type === "fill") {
          // In a filled bar every "and" is played; the one after the bass
          // note is the softest, so the accents stay boom > chuck > a.
          if (bpm > 140) return;
          if (ev.type === "fill" ? !fullBar : (!fullBar && Math.random() >= G.up)) return;
          const t0 = time + Math.max(0, 0.003 + r() * 0.004);
          const v0 = (ev.type === "fill" ? 0.15 : 0.2) + r() * 0.04;
          ev.strings.forEach((m, i) =>
            engine.guitar.triggerAttackRelease(midiNote(m), 0.1, t0 + i * 0.007, clampV(v0 * (1 - 0.1 * i))));
        }
        return;
      }
      if (ev.type === "up" || ev.type === "fill") return;
      if (ev.type === "boom") {
        engine.guitar.triggerAttackRelease(midiNote(ev.notes[0]), 0.5, time, 0.9);
      } else {
        ev.notes.forEach((m, i) =>
          engine.guitar.triggerAttackRelease(
            midiNote(m), 0.22, time + i * GUITAR_STRUM_GAP, 0.55));
      }
    }, guitarEvents(s).map((e) => [beatToBBS(e.beat), e]));
    engine.guitarPart.start(0);

    // Kick — one hit per PULSE, loops with the Transport. In simple meters
    // (4/4, 3/4, 2/4) the pulse is the quarter note. In compound meters
    // (6/8 jigs, 9/8 slip jigs) the felt pulse is the dotted quarter — a
    // quarter-note kick against a jig is rhythmically wrong.
    const compound = s.beatType === 8 && s.beatsPerBar % 3 === 0;
    engine.kickEventId = Tone.Transport.scheduleRepeat((time) => {
      engine.kick.triggerAttackRelease("C2", "8n", time);
    }, compound ? "4n." : "4n", beatToBBS(s.bodyStartBeats));   // v1.19: first
    // kick on the first real downbeat — silent through any pickup, and every
    // hit after lands on the barline grid instead of a pickup-length off it.

    // Loop the tune (Full defaults; setSection overrides for A/B parts).
    // Start = first note (skips rest-padded lead-ins); end = total − pickup,
    // so the wrap lands the pickup on the final bar's last beat(s) — no dead
    // time. Notes already sounding keep ringing through the wrap because
    // triggerAttackRelease durations are wall-clock, not truncated.
    Tone.Transport.loop = true;
    Tone.Transport.loopStart = beatToBBS(s.loopStartBeats);
    Tone.Transport.loopEnd = beatToBBS(s.loopBeats);
  }

  // Tear down the previous tune's schedule so tunes never overlap.
  function clearSchedule() {
    if (engine.melodyPart) { engine.melodyPart.dispose(); engine.melodyPart = null; }
    if (engine.organPart) { engine.organPart.dispose(); engine.organPart = null; }
    if (engine.guitarPart) { engine.guitarPart.dispose(); engine.guitarPart = null; }
    if (engine.kickEventId !== null) {
      Tone.Transport.clear(engine.kickEventId);
      engine.kickEventId = null;
    }
    // Kill anything still sounding (held organ chord, ringing melody note).
    if (engine.sampler && engine.sampler.releaseAll) engine.sampler.releaseAll();
    if (engine.organ && engine.organ.releaseAll) engine.organ.releaseAll();
    if (engine.guitar && engine.guitar.releaseAll) engine.guitar.releaseAll();
  }

  // =========================================================================
  // 2a. SECTION LOOPS — Full / A / B / A1 / A2 / B1 / B2
  //     Fiddle tunes are mostly AABB. A = first half of the body bars,
  //     B = second half; A1/A2/B1/B2 quarter it. Buttons only appear when
  //     the bar count divides evenly. Sections exclude the pickup (the
  //     pickup plays only in Full, via the loop-overlap trick).
  // =========================================================================
  function buildSections() {
    const s = engine.score;
    const barBeats = s.beatsPerBar * (4 / s.beatType);
    const bodyStart = s.bodyStartBeats;
    const secs = [{ label: "Full", start: s.loopStartBeats, end: s.loopBeats }];

    // Subdivide one part span into quarters (or halves) of ~2-bar chunks.
    const subdivide = (label, start, end) => {
      const nBars = Math.round((end - start) / barBeats);
      const div = nBars % 4 === 0 ? 4 : nBars % 2 === 0 ? 2 : 0;
      if (!div || nBars < 4) return;
      const q = nBars / div;
      for (let i = 0; i < div; i++) {
        secs.push({
          label: label + (i + 1),
          start: start + i * q * barBeats,
          end: start + (i + 1) * q * barBeats,
        });
      }
    };

    // v1.11: parts come from the tune's REPEAT STRUCTURE (each closed repeat
    // region = one part), not from halving the played timeline — halving
    // breaks when parts repeat unevenly (Britches: A repeats, B doesn't →
    // "A" used to grab a part-and-a-half and quarters came out 3 bars).
    // Span choice per part:
    //   - no voltas: passes are identical, so use ONE pass (looping A once
    //     sounds the same as looping A-A, and chunks stay 2 bars);
    //   - with voltas: use the FULL span so 1st AND 2nd endings are covered
    //     (this is what makes e.g. Cripple Creek A4 = bar 3 + 2nd ending).
    const parts = (s.parts || []).filter((p) => p.end - p.start > 1e-6);
    if (parts.length >= 2 && parts.length <= 6) {
      const names = ["A", "B", "C", "D", "E", "F"];
      let n = 0;
      for (const p of parts) {
        // pickup only in Full — unless it's notated inside the repeat, in
        // which case every pass owns it and the part loops on it (v1.22).
        const start = s.pickupInRepeat ? p.start : Math.max(p.start, bodyStart);
        const end = (!p.hasVolta && p.passStartBeats.length > 1)
          ? p.passStartBeats[1] : p.end;
        // Skip stub "parts" (< 2 bars — usually a written-out ending bar
        // trailing a repeat); they'd steal letters and make useless loops.
        if (end - start < 2 * barBeats - 1e-6 || n >= names.length) continue;
        secs.push({ label: names[n], start, end });
        subdivide(names[n], start, end);
        n++;
      }
    } else {
      // Fallback (no/one repeat region): halve the body as before.
      const nBars = Math.round((s.totalBeats - bodyStart) / barBeats);
      if (nBars >= 4 && nBars % 2 === 0) {
        const partBars = nBars / 2;
        for (const [name, off] of [["A", 0], ["B", partBars]]) {
          const start = bodyStart + off * barBeats;
          const end = start + partBars * barBeats;
          secs.push({ label: name, start, end });
          subdivide(name, start, end);
        }
      }
    }
    // Order: parts first, then their subdivisions (A B A1..A4 B1..B4 reads
    // better than interleaved when parts differ in length).
    const rank = (l) => l === "Full" ? 0 : l.length === 1 ? 1 : 2;
    secs.sort((a, b) => rank(a.label) - rank(b.label)
      || a.label.localeCompare(b.label));
    return secs;
  }

  function setSection(sec) {
    engine.section = sec;
    Tone.Transport.loopStart = beatToBBS(sec.start);
    Tone.Transport.loopEnd = beatToBBS(sec.end);
    Tone.Transport.position = beatToBBS(sec.start);
    for (const b of els.sections.querySelectorAll("button"))
      b.classList.toggle("active", b.textContent === sec.label);
    updateSectionShade();   // mark the looping bars on the sheet music
  }

  function renderSections() {
    const secs = buildSections();
    engine.sectionsList = secs;
    els.sections.innerHTML = "";
    if (secs.length > 1) {
      const lab = document.createElement("span");
      lab.className = "sections-label";
      lab.textContent = "Loop:";
      els.sections.appendChild(lab);
      for (const sec of secs) {
        const btn = document.createElement("button");
        btn.textContent = sec.label;
        btn.addEventListener("click", () => {
          // "Used tempo OR loop" is a beta success bar -- is the loop the draw?
          track("pe_loop_use", { section: sec.label });
          setSection(sec);
          btn.blur();   // keep spacebar on play/pause, not this button
        });
        els.sections.appendChild(btn);
      }
    }
    setSection(secs[0]);   // default = Full (also sets Transport loop points)
  }

  // =========================================================================
  // 2c. SHEET MUSIC (OpenSheetMusicDisplay)
  //     Renders the SAME MusicXML the audio engine plays, then highlights the
  //     sounding note in FiddleHed red. Sync source = Tone.Transport ticks
  //     (the musical beat), NOT the audio triggers — melody notes fire up to
  //     ~200ms early (the sample-onset lead system), and following those
  //     would make the highlight look rushed.
  //     The score is an ENHANCEMENT: any failure here (CDN down, render bug)
  //     must never break audio, so everything is wrapped defensively.
  // =========================================================================

  function buildOsmd() {
    if (typeof opensheetmusicdisplay === "undefined") return;   // CDN failed
    try {
      engine.osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(
        $("score"), {
          autoResize: false,          // we re-render + rebuild the map ourselves
          backend: "svg",
          drawTitle: false,           // the app header already shows the title
          drawSubtitle: false,
          drawComposer: false,
          drawLyricist: false,
          drawPartNames: false,
          drawFingerings: false,   // v1.8: clean score — no fingerings/tab
          drawingParameters: "compacttight",
        });
    } catch (err) {
      console.error("[sheet] OSMD init failed:", err);
      engine.osmd = null;
    }
  }

  // DISPLAY PREPROCESS (v1.8). Some Sibelius exports wrote fiddle-tab
  // fingerings ("2", "A0", "G1"…) as free-floating <words> DIRECTIONS;
  // OSMD stacks each one higher to dodge the previous → the fingering
  // staircase climbing off the page. v1.7 converted them to per-note
  // fingerings; v1.8 (Jason's call) REMOVES them entirely — the play-along
  // doubles as sheet-music reading practice, and fingering/tab views live
  // on the lesson pages instead. Also drops the "Arranged for awesome
  // fiddle students by FiddleHed" blurb those exports left floating
  // mid-score. Display-only — the source XMLs keep their fingerings for
  // lesson-page use, and the audio parser never read <words>.
  // One fingering token: optional string letter, optional Low/High mark,
  // finger number — covers "2", "A0", "G1", "L2", "H3", "AL1". Some exports
  // cram several tokens in one words element separated by tab runs
  // ("A0\t…\tD0\tL2") — treat all-token text as fingerings too.
  const FINGERING_TOKEN = /^[GDAE]?[LH]?[0-4]$/;
  const isFingeringText = (text) => {
    const toks = text.split(/\s+/).filter(Boolean);
    return toks.length > 0 && toks.every((t) => FINGERING_TOKEN.test(t));
  };
  const CREDIT_BLURB = /arranged for|fiddle students|by fiddlehed/i;
  function preprocessForDisplay(xmlText) {
    try {
      const doc = new DOMParser().parseFromString(xmlText, "application/xml");
      if (doc.querySelector("parsererror")) return xmlText;
      let changed = false;
      for (const dir of [...doc.querySelectorAll("part direction")]) {
        const words = [...dir.querySelectorAll("direction-type > words")];
        if (!words.length) continue;
        const text = words.map((w) => w.textContent || "").join(" ").trim();
        if (isFingeringText(text) || CREDIT_BLURB.test(text)) {
          dir.remove();
          changed = true;
        }
      }
      // Native per-note fingerings too, if any export has them.
      for (const f of [...doc.querySelectorAll("technical > fingering")]) {
        f.remove();
        changed = true;
      }
      // v1.19: metronome marks are player chrome, not sheet music — remove.
      for (const dir of [...doc.querySelectorAll("part direction")]) {
        if (dir.querySelector("direction-type > metronome")) {
          dir.remove();
          changed = true;
        }
      }
      // v1.19: chord symbols only where the chord CHANGES. Walk measures in
      // document order; a repeat of the previous harmony is dropped. Reset at
      // forward-repeat barlines so each repeated section reprints its chord.
      const chordSig = (h) =>
        (h.querySelector("root > root-step")?.textContent || "") + "|" +
        (h.querySelector("root > root-alter")?.textContent || "0") + "|" +
        (h.querySelector("kind")?.textContent || "major");
      for (const partEl of [...doc.querySelectorAll("part")]) {
        let last = null;
        for (const m of [...partEl.querySelectorAll(":scope > measure")]) {
          if (m.querySelector('barline > repeat[direction="forward"]')) last = null;
          for (const h of [...m.querySelectorAll(":scope > harmony")]) {
            const sig = chordSig(h);
            if (sig === last) {
              h.remove();
              changed = true;
            } else {
              last = sig;
            }
          }
        }
      }
      if (!changed) return xmlText;
      // XMLSerializer omits the XML declaration; OSMD's load() requires it.
      let out = new XMLSerializer().serializeToString(doc);
      if (!out.startsWith("<?xml"))
        out = '<?xml version="1.0" encoding="UTF-8"?>\n' + out;
      return out;
    } catch (err) {
      console.error("[sheet] display preprocess failed:", err);
      return xmlText;
    }
  }

  // Render the loaded tune's MusicXML and rebuild the beat→SVG note map.
  async function renderScore(xmlText) {
    if (!engine.osmd) return;
    engine.noteMap = [];
    engine.activeEls = [];
    // Sheet music hidden (memorization mode): OSMD can't measure a
    // display:none container, so stash the XML and render on reveal.
    if (engine.scoreHidden) {
      engine.scoreXml = preprocessForDisplay(xmlText);
      engine.scoreDirty = true;
      return;
    }
    try {
      xmlText = preprocessForDisplay(xmlText);
      engine.scoreXml = xmlText;
      await engine.osmd.load(xmlText);
      // 8 library files kept a second staff (duet/viola part) from the
      // Sibelius export. The audio engine plays only the FIRST <part>, so
      // showing the extra staff would be a silent, confusing twin. Hide all
      // but part 1 before rendering (v1.6).
      const instruments = engine.osmd.Sheet ? engine.osmd.Sheet.Instruments : [];
      for (let i = 1; i < instruments.length; i++) instruments[i].Visible = false;
      engine.osmd.render();
      if (engine.osmd.cursor) engine.osmd.cursor.hide();  // we paint notes instead
      buildNoteMap();
      updateSectionShade();   // re-apply after every render (fresh SVG)
    } catch (err) {
      // Score failure is non-fatal — audio keeps working.
      console.error("[sheet] render failed:", err);
      engine.noteMap = [];
    }
  }

  // Map every drawn note to its onset beat(s) and its SVG <g> element.
  // v1.7: walks the GRAPHIC sheet measure-by-measure (not the playback
  // iterator, whose timestamps regress at repeat back-jumps). The audio
  // timeline now EXPANDS repeats, so a note inside a repeated section is
  // entered once per pass — the same SVG element lights up on every pass.
  // playInstances (from the parser) supplies each measure's played start
  // beat(s); a note's played beat = instance start + offset in the measure.
  // Also wires click-to-seek on each note (first pass inside the active
  // section, else the note's first pass).
  function buildNoteMap() {
    const osmd = engine.osmd;
    const map = [];
    if (!osmd.GraphicSheet || !engine.score) return;
    // Group played start-beats by notated measure index.
    const starts = {};
    for (const p of engine.score.playInstances || []) {
      (starts[p.measureIdx] = starts[p.measureIdx] || []).push(p.startBeat);
    }
    const src = osmd.Sheet ? osmd.Sheet.SourceMeasures : [];
    const gms = osmd.GraphicSheet.MeasureList || [];
    for (let mi = 0; mi < gms.length; mi++) {
      const passes = starts[mi];
      if (!passes || !passes.length) continue;
      // Beat offset within the measure comes from the source timestamps.
      const measTs = src[mi] ? src[mi].AbsoluteTimestamp.RealValue * 4 : 0;
      for (const gm of gms[mi] || []) {
        if (!gm) continue;
        const inst = gm.ParentStaff && gm.ParentStaff.ParentInstrument;
        if (inst && inst.Visible === false) continue;   // hidden duet staff
        for (const se of gm.staffEntries || []) {
          const abs = se.getAbsoluteTimestamp
            ? se.getAbsoluteTimestamp().RealValue * 4
            : measTs + (se.relInMeasureTimestamp
                ? se.relInMeasureTimestamp.RealValue * 4 : 0);
          const off = abs - measTs;
          for (const gve of se.graphicalVoiceEntries || []) {
            for (const gn of gve.notes || []) {
              const sn = gn && gn.sourceNote;
              if (!sn || (sn.isRest && sn.isRest())) continue;
              let el = null;
              try {
                el = gn.getSVGGElement ? gn.getSVGGElement() : null;
              } catch (_) { /* note without graphics — skip */ }
              if (!el) continue;
              const durBeats = sn.Length ? sn.Length.RealValue * 4 : 0.25;
              const beats = passes.map((s) => s + off);
              const midi = typeof sn.halfTone === "number" ? sn.halfTone + 12 : null;
              for (const b of beats) map.push({ beat: b, durBeats, el, midi });
              el.classList.add("pe-note-click");
              el.addEventListener("click", () => {
                const sec = engine.section;
                const target = sec
                  && beats.find((b) => b >= sec.start - 1e-6 && b < sec.end - 1e-6);
                seekToBeat(target !== undefined && target !== false
                  ? target : beats[0]);
              });
            }
          }
        }
      }
    }
    if (osmd.cursor) { osmd.cursor.reset(); osmd.cursor.hide(); }
    map.sort((a, b) => a.beat - b.beat);
    engine.noteMap = map;
    console.log(`[sheet] note map: ${map.length} entries`);
  }

  // SECTION SHADE (v1.5): a light gray band behind the bars of the active
  // loop section (A, B1, …) so you can see at a glance what's looping.
  // Notes stay full black — it's a region marker, not a dimmer. "Full" gets
  // no shade (shading the whole tune is just noise).
  // Geometry: OSMD graphical measures expose AbsolutePosition/Size in staff
  // units; 1 unit = 10px × zoom (same convention OSMD's own cursor uses).
  // Rects go in as the SVG's first children, so they paint UNDER the music.
  function updateSectionShade() {
    const osmd = engine.osmd;
    const svg = document.querySelector("#score svg");
    if (!osmd || !svg || !osmd.GraphicSheet || !osmd.Sheet) return;
    for (const r of svg.querySelectorAll(".pe-section-shade")) r.remove();
    const sec = engine.section;
    if (!sec || sec.label === "Full" || !engine.score) return;
    try {
      const u = 10 * (osmd.zoom || 1);
      const gms = osmd.GraphicSheet.MeasureList;
      // v1.7: the audio timeline expands repeats, so section start/end are
      // PLAYED beats. A notated measure is inside the section if ANY of its
      // play passes falls in the window.
      const inSection = new Set();
      for (const p of engine.score.playInstances || []) {
        if (p.startBeat >= sec.start - 1e-3 && p.startBeat < sec.end - 1e-3)
          inSection.add(p.measureIdx);
      }
      const frag = document.createDocumentFragment();
      for (let i = 0; i < gms.length; i++) {
        if (!inSection.has(i)) continue;
        for (const gm of gms[i] || []) {     // one entry per staff (we have 1)
          if (!gm || !gm.PositionAndShape) continue;
          // Hidden instruments (v1.6 duet-staff fix) still appear in the
          // graphical measure list — don't draw bands for them.
          const inst = gm.ParentStaff && gm.ParentStaff.ParentInstrument;
          if (inst && inst.Visible === false) continue;
          const bb = gm.PositionAndShape;
          const rect = document.createElementNS(
            "http://www.w3.org/2000/svg", "rect");
          rect.setAttribute("class", "pe-section-shade");
          rect.setAttribute("x", bb.AbsolutePosition.x * u);
          // Staff = 4 units tall; extend 1.5 above / 1.5 below for a band
          // that covers ledger lines without swallowing chord symbols.
          rect.setAttribute("y", (bb.AbsolutePosition.y - 1.5) * u);
          rect.setAttribute("width", bb.Size.width * u);
          rect.setAttribute("height", 7 * u);
          frag.appendChild(rect);
        }
      }
      svg.insertBefore(frag, svg.firstChild);
    } catch (err) {
      console.error("[sheet] section shade failed:", err);
    }
  }

  // CURRENT-BAR BAND (v1.27): a very light gray band behind the bar that is
  // playing right now, so the eye has a bar-sized target to follow instead of
  // chasing single red notes (beta: "difficulty following the notes"). One
  // rect, moved from bar to bar. Sits above the section shade, under the music.
  let barNowRect = null, barNowIdx = -1;
  function updateBarNow(pos) {
    const osmd = engine.osmd;
    const svg = document.querySelector("#score svg");
    if (!osmd || !svg || !osmd.GraphicSheet || !engine.score) return;
    const plays = engine.score.playInstances || [];
    let idx = -1;
    for (const p of plays) {
      if (p.startBeat <= pos + 1e-6) idx = p.measureIdx; else break;
    }
    // A re-render replaces the SVG, which orphans our rect: rebuild it.
    const orphaned = !barNowRect || barNowRect.ownerSVGElement !== svg;
    if (idx === barNowIdx && !orphaned) return;
    barNowIdx = idx;
    if (orphaned) {
      if (barNowRect) barNowRect.remove();
      barNowRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      barNowRect.setAttribute("class", "pe-bar-now");
      const shades = svg.querySelectorAll(".pe-section-shade");
      const after = shades.length ? shades[shades.length - 1].nextSibling : svg.firstChild;
      svg.insertBefore(barNowRect, after);
    }
    let bb = null;
    for (const gm of (osmd.GraphicSheet.MeasureList[idx] || [])) {
      if (!gm || !gm.PositionAndShape) continue;
      const inst = gm.ParentStaff && gm.ParentStaff.ParentInstrument;
      if (inst && inst.Visible === false) continue;
      bb = gm.PositionAndShape; break;
    }
    if (!bb) { barNowRect.setAttribute("width", 0); return; }
    const u = 10 * (osmd.zoom || 1);
    barNowRect.setAttribute("x", bb.AbsolutePosition.x * u);
    barNowRect.setAttribute("y", (bb.AbsolutePosition.y - 1.5) * u);
    barNowRect.setAttribute("width", bb.Size.width * u);
    barNowRect.setAttribute("height", 7 * u);
  }

  // Click-to-seek. If the target beat is outside the active loop section,
  // fall back to the section that contains it (preferring the current one,
  // else the tightest match, else Full) so the Transport doesn't sail past
  // its loop window.
  function seekToBeat(beat) {
    if (!engine.score) return;
    const sec = engine.section;
    if (sec && (beat < sec.start - 1e-6 || beat >= sec.end - 1e-6)) {
      const candidates = engine.sectionsList.filter(
        (s) => beat >= s.start - 1e-6 && beat < s.end - 1e-6);
      // Tightest containing section = most useful loop around the clicked spot;
      // sectionsList[0] (Full) contains everything as the fallback.
      const best = candidates.sort(
        (a, b) => (a.end - a.start) - (b.end - b.start))[0]
        || engine.sectionsList[0];
      if (best) setSection(best);
    }
    Tone.Transport.position = beatToBBS(beat);
    updateHighlight(true);   // instant feedback even while stopped
  }

  // Highlight the note(s) sounding at the current Transport position.
  // Runs from a rAF loop; cheap enough to call every frame (<200 notes).
  let lastPaintedTicks = -1;
  let hlLag = null;   // smoothed "clock ahead of speaker" gap, seconds (v1.32)
  function updateHighlight(force) {
    {
      const d = window.__peDbg, t = performance.now();
      if (d.lastRaf && Tone.Transport.state === "started") peStat((d.show ? d.shown : d.hidden).raf, t - d.lastRaf);
      d.lastRaf = t;
    }
    if (!engine.noteMap.length) return;
    // v1.28 FIX — the highlight was ~0.25 s EARLY (a full note at brisk tempos).
    // Cause: Tone.Transport.ticks reports the position at "now + lookAhead",
    // i.e. where the SCHEDULER is, not what the ear is hearing. That was
    // harmless at Tone's default lookAhead (0.1 s, and v1.4's 0.12 s visual
    // delay was tuned against it). v1.19 raised lookAhead to 0.35 s so the
    // melody could be triggered early enough -- and silently pushed the
    // highlight a quarter-second ahead of the sound. Nobody saw it until the
    // v1.27 bar band made "which bar are we in" obvious.
    // Now: while playing, ask the Transport where it was at the moment that
    // is AUDIBLE right now = the audio clock without lookAhead, minus the
    // device's output latency. Independent of lookAhead from here on.
    // window.__hlDelay (seconds) is now only a fine trim: raise it if the
    // highlight still leads (Bluetooth headphones ~0.2), lower toward 0 if
    // it trails. Stopped / seeking still uses the instant position.
    const playing = Tone.Transport.state === "started";
    // v1.29: the remaining gap is the DEVICE's audio delay, which Safari does
    // not report (and Bluetooth adds 0.15-0.3 s). So the trim can be set from
    // the URL -- ?hl=0.25 means "show the highlight 0.25 s later" -- and is
    // remembered on that device. Negative values move it earlier.
    if (window.__hlDelay === undefined) {
      let saved = null;
      const fromUrl = parseFloat(PE_PARAMS.get("hl"));
      if (!isNaN(fromUrl)) {
        saved = Math.max(-0.2, Math.min(0.6, fromUrl));
        try { localStorage.setItem("pe_hl", String(saved)); } catch (_) {}
      } else {
        try {
          const v = parseFloat(localStorage.getItem("pe_hl"));
          if (!isNaN(v)) saved = v;
        } catch (_) {}
      }
      window.__hlDelay = saved !== null ? saved : 0.03;
      console.log("[playalong] highlight trim", window.__hlDelay, "s");
    }
    let ticks;
    if (playing) {
      const raw = Tone.context.rawContext || {};
      const outLat = raw.outputLatency || raw.baseLatency || 0;
      // v1.32: Safari can run its sound well behind its own audio clock (seen
      // as the highlight running a quarter/half note EARLY, by a different
      // amount each session) — WebKit puts a buffer between the page and the
      // speaker when the audio device or its sample rate changes after load.
      // getOutputTimestamp() is the browser's own report of what is leaving
      // the speaker now. Only trusted when the gap is clearly abnormal
      // (> 80 ms) and sane (< 3 s), so Chrome and healthy Safari sessions are
      // untouched. Smoothed so the highlight never jitters.
      let lag = 0;
      try {
        const n = raw._nativeAudioContext || raw._nativeContext || raw;
        const src = n.getOutputTimestamp ? n : raw;
        const o = src.getOutputTimestamp();
        if (o && o.contextTime > 0 && o.performanceTime > 0) {
          const heard = o.contextTime + (performance.now() - o.performanceTime) / 1000;
          const gap = Tone.immediate() - heard;
          if (gap > -0.05 && gap < 3) {
            hlLag = hlLag === null ? gap : hlLag + (gap - hlLag) * 0.05;
            if (hlLag > 0.08) lag = hlLag;
          }
        }
      } catch (_) { /* older browsers: no report, keep the plain clock */ }
      window.__hlLag = lag;
      if (hlLag !== null) peStat((window.__peDbg.show ? window.__peDbg.shown : window.__peDbg.hidden).lag, hlLag);
      // v1.33: measured and shown in the readout, but NOT applied until it is
      // proven honest in Safari (its report has a history of bugs).
      const audibleAt = Tone.immediate() - outLat - window.__hlDelay;
      ticks = Tone.Transport.getTicksAtTime(Math.max(0, audibleAt));
    } else {
      ticks = Tone.Transport.ticks;
    }
    if (!force && ticks === lastPaintedTicks) return;   // nothing moved
    lastPaintedTicks = ticks;
    const pos = ticks / Tone.Transport.PPQ;             // quarter-note beats

    try { updateBarNow(pos); } catch (_) { /* a band must never break playback */ }
    if (window.__peDbg.show) { try { paintHlDebug(pos); } catch (_) {} }

    const active = [];
    for (const e of engine.noteMap) {
      if (e.beat > pos + 1e-6) break;                   // sorted — done
      if (pos < e.beat + Math.max(e.durBeats, 0.15)) active.push(e);
    }
    // Keep only the latest onset among overlaps (a long held note shouldn't
    // stay lit through the notes after it — but chords sharing an onset all light).
    const latest = active.length
      ? Math.max(...active.map((e) => e.beat)) : null;
    const els2 = active.filter((e) => e.beat === latest).map((e) => e.el);

    if (sameEls(els2, engine.activeEls)) return;
    if (playing && latest !== null) {
      // Direct check: when this note lit up vs when its sound was scheduled.
      const d = window.__peDbg, B = d.show ? d.shown : d.hidden;
      const me = active.find((e) => e.beat === latest);
      let hit = null;
      for (const t of d.trig) if (Math.abs(t.beat - latest) < 0.02) hit = t;
      if (hit) {
        peStat(B.hl, Tone.immediate() - hit.when);
        if (me && me.midi !== null && me.midi !== hit.midi) d.pitchMiss++;
      } else d.miss++;
    }
    for (const el of engine.activeEls) el.classList.remove("pe-active");
    for (const el of els2) el.classList.add("pe-active");
    engine.activeEls = els2;

    autoScroll(els2[0]);
  }

  // Timing readout. Diagnostic only; changes nothing about playback.
  // v1.34: stats are collected all the time (a few numbers per note/frame)
  // and kept in two buckets — while the box is hidden and while it is shown —
  // because in Safari the highlight has only ever been right with the box on.
  function setHlDebug(on) {
    const d = window.__peDbg;
    d.show = !!on;
    if (!on && d.el) { d.el.remove(); d.el = null; }
    if (on) {
      d.lastPaint = 0;
      try { paintHlDebug(Tone.Transport.ticks / Tone.Transport.PPQ); } catch (_) {}
    }
  }
  // Shift+D also toggles it (ignored while typing in the search box).
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (e.shiftKey && (e.key === "D" || e.key === "d") && !/INPUT|TEXTAREA|SELECT/.test(tag)) {
      setHlDebug(!window.__peDbg.show);
    }
  });
  if (PE_PARAMS.get("hldebug")) setHlDebug(true);
  // Tap the version badge 3 times (within 1.5 s) to switch the readout on/off
  // without reloading — so the same page can be compared with and without it.
  (function () {
    let taps = [];
    document.addEventListener("click", (e) => {
      if (!e.target || e.target.id !== "version") return;
      const t = performance.now();
      taps = taps.filter((x) => t - x < 1500); taps.push(t);
      if (taps.length >= 3) { taps = []; setHlDebug(!window.__peDbg.show); }
    });
  })();
  function paintHlDebug(pos) {
    const d = window.__peDbg, t = performance.now();
    if (t - d.lastPaint < 250) return;
    d.lastPaint = t;
    if (!d.el) {
      d.el = document.createElement("pre");
      d.el.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:99999;margin:0;" +
        "padding:8px 10px;background:#111;color:#0f0;font:12px/1.35 Menlo,monospace;" +
        "border-radius:6px;opacity:.92;pointer-events:none;white-space:pre";
      document.body.appendChild(d.el);
    }
    const raw = Tone.context.rawContext || {};
    const f = (x) => (typeof x === "number" && isFinite(x)) ? x.toFixed(3) : "-";
    const row = (name, key, k) => {
      const c = (b) => { const a = b[key]; return a.n
        ? (f(a.sum / a.n * k) + " / " + f(a.max * k)).padEnd(16) : "-".padEnd(16); };
      return name.padEnd(20) + c(d.hidden) + c(d.shown);
    };
    d.el.textContent = [
      "PE v" + APP_VERSION + "  " + (/Chrome/.test(navigator.userAgent) ? "Chrome" :
        /Safari/.test(navigator.userAgent) ? "Safari" : "other") + (window.top !== window ? "  embedded" : ""),
      "bpm " + f(Tone.Transport.bpm.value) + "  beat " + f(pos) + "  rate " + raw.sampleRate + " " + raw.state,
      "lookAhead " + f(Tone.context.lookAhead) + "  baseLat " + f(raw.baseLatency) + "  trim " + f(window.__hlDelay),
      "",
      "avg / max".padStart(29) + "".padEnd(7) + "avg / max",
      "".padEnd(20) + "BOX HIDDEN".padEnd(16) + "BOX SHOWN",
      row("HL minus NOTE s", "hl", 1),
      row("note pushed late s", "late", 1),
      row("note headroom s", "head", 1),
      row("clock tick gap ms", "tick", 1),
      row("frame gap ms", "raf", 1),
      row("reported lag s", "lag", 1),
      "notes: hidden " + d.hidden.hl.n + "  shown " + d.shown.hl.n +
        "  unmatched " + d.miss + "  wrong pitch " + d.pitchMiss,
    ].join("\n");
  }

  function sameEls(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // Keep the sounding note in a comfortable vertical band while playing.
  // v1.19: but NEVER fight the user (the QA note "I have to pause the player
  // in order to scroll down"). Two rules:
  //   1. A manual scroll in the last 1.5s wins — skip.
  //   2. If the note is fully off-screen AND the user has scrolled since our
  //      last programmatic scroll, they went somewhere on purpose — stay put.
  //      (A loop-wrap teleport with no manual scroll still follows.)
  // Follow resumes automatically once the note is back in view.
  let manualScrollAt = -1, autoScrollAt = 0;
  for (const evt of ["wheel", "touchmove"])
    window.addEventListener(evt, () => { manualScrollAt = performance.now(); },
      { passive: true });
  function autoScroll(el) {
    if (!el || Tone.Transport.state !== "started") return;
    const now = performance.now();
    if (now - manualScrollAt < 1500) return;                      // rule 1
    const r = el.getBoundingClientRect();
    const offscreen = r.bottom < 0 || r.top > window.innerHeight;
    if (offscreen && manualScrollAt > autoScrollAt) return;       // rule 2
    const pad = 90;
    if (r.top < pad || r.bottom > window.innerHeight - pad) {
      autoScrollAt = now;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // The paint loop — one rAF, runs for the page's life. Highlight updates
  // whenever the Transport position changes (playing, seeking, or section
  // jumps), so a stopped app still shows where Play will start.
  function startPaintLoop() {
    (function frame() {
      try { updateHighlight(false); } catch (_) { /* never kill the loop */ }
      requestAnimationFrame(frame);
    })();
  }

  // Window resize: OSMD must re-render (new line breaks), which rebuilds the
  // SVG — so the note map and its click handlers are rebuilt too.
  let resizeTimer = null;
  function wireScoreResize() {
    window.addEventListener("resize", () => {
      if (!engine.osmd || !engine.scoreXml) return;
      if (engine.scoreHidden) { engine.scoreDirty = true; return; }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        try {
          engine.osmd.render();
          buildNoteMap();
          updateSectionShade();
          updateHighlight(true);
        } catch (err) { console.error("[sheet] resize re-render failed:", err); }
      }, 300);
    });
  }

  // v1.12: hide/show sheet music — memorization practice. Hiding is pure CSS;
  // if the tune changed (or window resized) while hidden, re-render on reveal.
  function wireScoreToggle() {
    if (!els.scoreToggle || !els.scoreWrap) return;
    els.scoreToggle.addEventListener("click", async () => {
      engine.scoreHidden = !engine.scoreHidden;
      // Is the v1.12 memorization toggle getting used at all?
      track("pe_sheet_toggle", { hidden: engine.scoreHidden ? "1" : "0" });
      els.scoreWrap.classList.toggle("score-hidden", engine.scoreHidden);
      els.scoreToggle.classList.toggle("active", engine.scoreHidden);
      els.scoreToggle.textContent =
        engine.scoreHidden ? "Show sheet music" : "Hide sheet music";
      els.scoreToggle.setAttribute("aria-pressed", String(engine.scoreHidden));
      if (!engine.scoreHidden && engine.scoreDirty) {
        engine.scoreDirty = false;
        if (engine.scoreXml) await renderScore(engine.scoreXml);
      }
    });
  }

  // =========================================================================
  // 2b. TUNE LIBRARY (index.json) + loadTune
  // =========================================================================

  // Natural sort for lesson ids like "1.13", "10.02", "4b08": digit runs are
  // zero-padded so string compare orders them numerically.
  function lessonSortKey(id) {
    return String(id)
      .split(/(\d+)/)
      .map((s) => (/^\d+$/.test(s) ? s.padStart(6, "0") : s))
      .join("");
  }
  const byCourseOrder = (a, b) =>
    a.module - b.module ||
    lessonSortKey(a.lesson_id).localeCompare(lessonSortKey(b.lesson_id));

  const tuneLabel = (r) =>
    r.lesson_id ? `${r.lesson_id} · ${r.title} (${r.key})` : `${r.title} (${r.key})`;

  // v1.25 SEARCH FIX. Until now the search box FILTERED the dropdown. When the
  // loaded tune was filtered out, the dropdown silently showed the first match
  // as if it were selected -- but nothing loaded, and picking that same match
  // fired no "change" event, so it never loaded either. Two beta testers hit
  // this ("search doesn't work if you're already on another tune").
  // Now: the dropdown ALWAYS holds the full library (for browsing), and the
  // search box shows its own list of matches right under it. Tap a match (or
  // press Enter for the top one) and it loads.
  function buildSelector() {
    els.tuneSelect.innerHTML = "";
    let group = null, groupModule = null;
    for (const r of engine.tunes) {
      if (r.module !== groupModule) {
        group = document.createElement("optgroup");
        group.label = r.group || `Module ${r.module}`;
        els.tuneSelect.appendChild(group);
        groupModule = r.module;
      }
      const opt = document.createElement("option");
      opt.value = r.slug;
      opt.textContent = tuneLabel(r);
      group.appendChild(opt);
    }
    const cur = engine.current && engine.current.slug;
    if (cur) els.tuneSelect.value = cur;
  }

  // Forgiving match: case and punctuation don't matter ("bile em" finds
  // "Bile 'em Cabbage Down"). Every word typed must START a word in the
  // title or key. A lesson number ("1.13", "13.") matches lesson numbers only,
  // so "1.13" doesn't also drag in 13.02.
  const searchNorm = (str) =>
    String(str).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function searchTunes(query) {
    const raw = String(query).trim();
    if (/^\d+\.\d*$/.test(raw)) {
      return engine.tunes.filter((r) => String(r.lesson_id).startsWith(raw));
    }
    const words = searchNorm(raw).split(" ").filter(Boolean);
    if (!words.length) return [];
    return engine.tunes.filter((r) => {
      const hay = searchNorm(`${r.title} ${r.key} ${r.lesson_id}`).split(" ");
      return words.every((w) => hay.some((h) => h.startsWith(w)));
    });
  }

  const SEARCH_MAX_SHOWN = 8;
  let searchMatches = [];
  function renderSearchResults() {
    const box = els.tuneResults;
    const q = els.tuneSearch.value;
    box.innerHTML = "";
    searchMatches = searchTunes(q);
    if (!searchNorm(q)) { box.hidden = true; return; }
    box.hidden = false;
    if (!searchMatches.length) {
      const none = document.createElement("p");
      none.className = "tune-results-note";
      none.textContent = "No tunes match. Try fewer letters.";
      box.appendChild(none);
      return;
    }
    searchMatches.slice(0, SEARCH_MAX_SHOWN).forEach((r) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tune-result";
      const isCurrent = engine.current && engine.current.slug === r.slug;
      b.textContent = tuneLabel(r) + (isCurrent ? "  (loaded now)" : "");
      b.addEventListener("click", () => pickSearchResult(r));
      box.appendChild(b);
    });
    if (searchMatches.length > SEARCH_MAX_SHOWN) {
      const more = document.createElement("p");
      more.className = "tune-results-note";
      more.textContent =
        `+${searchMatches.length - SEARCH_MAX_SHOWN} more. Keep typing to narrow it down.`;
      box.appendChild(more);
    }
  }

  function pickSearchResult(rec) {
    els.tuneSearch.value = "";
    renderSearchResults();
    els.tuneSearch.blur();          // drops the iPad keyboard
    track("pe_search_pick", { tune: rec.slug });
    if (rec !== engine.current) loadTune(rec);
  }

  // Load a tune record: fetch + parse its XML, reset tempo, reschedule.
  // If a tune was playing, the new one starts playing from the top (no
  // extra Play click needed — audio context is already unlocked).
  let loadToken = 0;   // guards against rapid tune-switch races
  async function loadTune(rec) {
    const token = ++loadToken;
    const wasPlaying =
      typeof Tone !== "undefined" && Tone.Transport.state === "started";
    Tone.Transport.stop();
    Tone.Transport.position = 0;
    clearSchedule();
    engine.noteMap = [];      // stale SVG refs die with the old render
    engine.activeEls = [];
    setStatus("Loading tune…");
    try {
      const xml = await (await fetch(bust("music/" + rec.file))).text();
      if (token !== loadToken) return;   // a newer load superseded this one
      engine.score = parseMusicXML(xml, { noPickup: !!rec.noPickup });
      engine.current = rec;

      // Display title: just tune + key. Lesson IDs stay in the dropdown;
      // note/chord counts were debug info, retired in v1.14.
      // Key stays visible because transposition is a likely future feature.
      els.title.textContent = `${rec.title} (${rec.key})`;
      if (rec.videoLessonUrl) {
        els.lessonLink.href = rec.videoLessonUrl;
        els.lessonLink.style.display = "";
      } else {
        els.lessonLink.style.display = "none";
      }

      // Tempo: per-tune value from index.json, else a practice-friendly default.
      const bpm = rec.tempo || DEFAULT_BPM;
      els.tempo.value = bpm;
      els.tempoOut.textContent = `${bpm} BPM`;
      Tone.Transport.bpm.value = bpm;

      scheduleScore();
      renderSections();   // rebuild loop buttons for this tune; resets to Full

      // Sheet music — after audio is fully set up, never blocking it.
      await renderScore(xml);
      updateHighlight(true);

      if (els.tuneSelect.value !== rec.slug) els.tuneSelect.value = rec.slug;
      try {
        // v1.17 FIX: this used to be `"?tune=" + rec.slug`, which replaced the
        // ENTIRE query string -- silently destroying ?t=<tester>, ?member= and
        // ?solo= the first time anyone changed tunes. A tester who then
        // bookmarked the rewritten URL became anonymous for the rest of the
        // beta, which would have quietly broken the one metric the beta
        // exists to measure (return on a 2nd separate day). Merge, don't clobber.
        const qs = new URLSearchParams(location.search);
        qs.set("tune", rec.slug);
        history.replaceState(null, "", "?" + qs.toString());
      } catch (_) { /* file:// or exotic embed contexts — harmless */ }

      if (wasPlaying) {
        Tone.Transport.start();
        setStatus("Playing.");
      } else {
        setStatus(engine.ready ? "Ready. Press Play." : "Loading violin samples…");
        els.play.disabled = !engine.ready;
        els.pause.disabled = true;
        els.stop.disabled = true;
      }
      console.log(`[playalong] loaded ${rec.slug}:`, engine.score);
      // Which tunes actually carry the thing.
      track("pe_tune_load", { tune: rec.slug, bpm: Math.round(Tone.Transport.bpm.value) });
    } catch (err) {
      console.error(err);
      setStatus("Error loading tune: " + err.message);
    }
  }

  // ---- Count-in (v1.41) ---------------------------------------------------
  // Two bars of clicks before the tune (v1.42), one per kick pulse: 8 in 4/4,
  // 6 in a waltz, 4 in a 6/8 jig. Pickup-aware: the Transport starts DURING the
  // count so a pickup lands on the last beat(s) of the count-in bar, and the
  // first downbeat lands exactly where the next bar would. Clicks the
  // Transport's own kick will play are skipped, so nothing doubles.
  let countInOn = true;
  try { if (localStorage.getItem("pe_countin") === "0") countInOn = false; } catch (_) {}
  function renderCountIn() {
    if (!els.countIn) return;
    els.countIn.classList.toggle("active", countInOn);
    els.countIn.setAttribute("aria-pressed", countInOn ? "true" : "false");
    els.countIn.textContent = countInOn ? "Count-in: On" : "Count-in: Off";
  }
  function startWithCountIn() {
    const s = engine.score;
    const barBeats = s.beatsPerBar * (4 / s.beatType);
    const compound = s.beatType === 8 && s.beatsPerBar % 3 === 0;
    const pulse = compound ? 1.5 : 1;                       // matches the kick
    const perBar = Math.max(1, Math.round(barBeats / pulse));
    const n = perBar * 2;                                  // v1.42: two bars
    let start = Tone.Transport.ticks / Tone.Transport.PPQ;
    const floor = engine.section ? engine.section.start : s.loopStartBeats;
    if (start < floor - 1e-6) start = floor;               // skip rest padding
    let off = ((start - s.bodyStartBeats) % barBeats + barBeats) % barBeats;
    if (off < 1e-6 || barBeats - off < 1e-6) off = 0;
    const lead = off ? barBeats - off : 0;                 // pickup length
    const downbeat = start + lead;
    const spb = 60 / Tone.Transport.bpm.value;
    const t0 = Tone.now() + 0.15;
    const tDown = t0 + n * pulse * spb;
    for (let i = 0; i < n; i++) {
      const v = downbeat - (n - i) * pulse;                // where this click "is"
      if (v >= start - 1e-6 && v >= s.bodyStartBeats - 1e-6) continue;
      const one = i % perBar === 0;                        // accent each bar's 1
      engine.countSynth.triggerAttackRelease(one ? "G2" : "C2", "8n",
        t0 + i * pulse * spb, one ? 1 : 0.8);
    }
    Tone.Transport.position = beatToBBS(start);
    Tone.Transport.start(tDown - lead * spb);
    engine.counting = true;
    setStatus("Count-in\u2026");
    els.play.disabled = true;
    els.pause.disabled = true;
    els.stop.disabled = true;
    setTimeout(() => {
      engine.counting = false;
      if (Tone.Transport.state === "started") {
        els.pause.disabled = false;
        els.stop.disabled = false;
        setStatus("Playing.");
      } else {
        els.play.disabled = false;
      }
    // Tone.now() runs lookAhead (0.35 s) ahead of the audio clock, so time
    // the UI to the AUDIBLE downbeat (context.currentTime) — otherwise the
    // check races the Transport start and the status sticks on "Count-in".
    }, Math.max(0, (tDown - Tone.context.currentTime) * 1000 + 50));
    return n;
  }

  // ---- Transport controls -------------------------------------------------
  async function onPlay() {
    if (!engine.ready || !engine.melodyPart || engine.counting) return;
    await Tone.start();                       // unlock audio on user gesture
    let counted = 0;
    if (countInOn && engine.countSynth && engine.score
        && Tone.Transport.state === "stopped") {
      counted = startWithCountIn();
    } else {
      Tone.Transport.start();
    }
    // Play pressed is the real "used it" signal. Page views mean nothing.
    if (!pePlayStartedAt) pePlayStartedAt = Date.now();
    pePlayed = true;
    track("pe_start", {
      bpm: parseInt(els.tempo.value, 10) || 0,
      section: (engine.section && engine.section.label) || "Full",
      countin: counted ? 1 : 0,
    });
    if (counted) return;                      // count-in timer enables buttons
    setStatus("Playing.");
    els.play.disabled = true;
    els.pause.disabled = false;
    els.stop.disabled = false;
  }

  function onPause() {
    Tone.Transport.pause();
    setStatus("Paused.");
    els.play.disabled = false;
    els.pause.disabled = true;
  }

  function onStop() {
    track("pe_stop", {
      seconds: pePlayStartedAt ? Math.round((Date.now() - pePlayStartedAt) / 1000) : 0,
    });
    pePlayStartedAt = null;
    Tone.Transport.stop();
    Tone.Transport.position =
      engine.section ? beatToBBS(engine.section.start) : 0;
    setStatus("Stopped.");
    els.play.disabled = false;
    els.pause.disabled = true;
    els.stop.disabled = true;
  }

  function enableTransport() {
    els.play.disabled = false;
  }

  // ---- Slider wiring ------------------------------------------------------
  function wireSliders() {
    els.tempo.addEventListener("input", () => {
      const bpm = parseInt(els.tempo.value, 10);
      els.tempoOut.textContent = `${bpm} BPM`;
      Tone.Transport.bpm.value = bpm;
      trackDebounced("pe_tempo_set", { bpm }, "tempo");
    });

    const vol = (slider, out, getGain, layer) => {
      slider.addEventListener("input", () => {
        const v = parseInt(slider.value, 10);
        out.textContent = `${v}%`;
        const g = getGain();
        if (g) g.gain.rampTo(v / 100, 0.03);
        // Worth its own event: a student who drops MELODY to 0 and leaves the
        // organ up is practising BACKUP, not the tune. That is a different
        // product being used, and we would otherwise never see it.
        trackDebounced("pe_volume_set", { layer, value: v }, "vol_" + layer);
      });
    };
    vol(els.melVol, els.melOut, () => engine.melodyGain, "melody");
    vol(els.orgVol, els.orgOut, () => engine.organGain, "organ");
    vol(els.kickVol, els.kickOut, () => engine.kickGain, "kick");

    // Chord sound: organ or guitar (v1.26).
    if (els.backOrgan && els.backGuitar) {
      els.backOrgan.addEventListener("click", () => setBacking("organ", true));
      els.backGuitar.addEventListener("click", () => setBacking("guitar", true));
    }

    // Demo video (v1.43). The iframe only gets its src when opened, so
    // lesson pages don't load Vimeo on every view; closing clears it, which
    // stops the video. Opening pauses the tune so the two don't play at once.
    if (els.demoToggle && els.demoPanel && els.demoIframe) {
      const DEMO_SRC = "https://player.vimeo.com/video/1242557313?h=ebbf19efd8&autoplay=1&title=0&byline=0&portrait=0&dnt=1";
      els.demoToggle.addEventListener("click", () => {
        const open = els.demoPanel.hidden;
        if (open) {
          if (Tone.Transport.state === "started" && !els.pause.disabled) onPause();
          els.demoIframe.src = DEMO_SRC;
          els.demoPanel.hidden = false;
          els.demoToggle.innerHTML = "&#10005; Close demo";
          track("pe_demo_open", {});
        } else {
          els.demoPanel.hidden = true;
          els.demoIframe.removeAttribute("src");
          els.demoToggle.innerHTML = "&#9654; Demo";
        }
        els.demoToggle.classList.toggle("active", open);
        els.demoToggle.setAttribute("aria-pressed", open ? "true" : "false");
      });
    }

    // Feedback (v1.44). Lives in the app so it travels to every lesson-page
    // embed. Subject is always "Practice Engine" (Jason filters on it); the
    // body carries tune / version / device so a vague report is still fixable.
    // href is rebuilt on click so it names the tune open right now.
    if (els.feedbackLink) {
      els.feedbackLink.addEventListener("click", () => {
        const ua = navigator.userAgent;
        const device = /iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ? "iPad"
          : /iPhone|iPod/.test(ua) ? "iPhone"
          : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet")
          : /Mac/.test(ua) ? "Mac" : /Win/.test(ua) ? "Windows" : "Other";
        const tune = (engine.current && (engine.current.title || engine.current.slug)) || "none";
        const body = "Hi Jason,\n\n\n\n---\nTune: " + tune
          + "\nVersion: " + APP_VERSION + "\nDevice: " + device
          + "\nTempo: " + (parseInt(els.tempo.value, 10) || "") + " BPM";
        els.feedbackLink.href = "mailto:jason@fiddlehed.com?subject="
          + encodeURIComponent("Practice Engine") + "&body=" + encodeURIComponent(body);
        track("pe_feedback_click", { tune: (engine.current && engine.current.slug) || "" });
      });
    }

    // Count-in on/off (v1.41) — remembered per browser.
    if (els.countIn) {
      renderCountIn();
      els.countIn.addEventListener("click", () => {
        countInOn = !countInOn;
        try { localStorage.setItem("pe_countin", countInOn ? "1" : "0"); } catch (_) {}
        renderCountIn();
        track("pe_countin", { on: countInOn ? 1 : 0 });
      });
    }
  }

  // =========================================================================
  // 3. INIT
  // =========================================================================
  async function init() {
    $("version").textContent = "v" + APP_VERSION;
    console.log("[playalong] version", APP_VERSION);
    wireSliders();
    els.play.addEventListener("click", onPlay);
    els.pause.addEventListener("click", onPause);
    els.stop.addEventListener("click", onStop);

    // Tune picker: dropdown browses the full library; search box lists matches.
    els.tuneSelect.addEventListener("change", () => {
      const rec = engine.tunes.find((t) => t.slug === els.tuneSelect.value);
      if (rec && rec !== engine.current) loadTune(rec);
      els.tuneSelect.blur();   // v1.45: hand the spacebar back to play/pause
    });
    els.tuneSearch.addEventListener("input", renderSearchResults);
    els.tuneSearch.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && searchMatches.length) {
        e.preventDefault();
        pickSearchResult(searchMatches[0]);
      } else if (e.key === "Escape") {
        els.tuneSearch.value = "";
        renderSearchResults();
      }
    });

    // Spacebar = play/pause. v1.45 fix: only skip it while TYPING (search
    // box). Before, it also bailed whenever a slider or the tune dropdown
    // had focus -- and both keep focus after you use them, so after picking
    // a tune from the dropdown or nudging tempo, space silently did nothing
    // (student report, Win11/Chrome, Nov 2026).
    const isTyping = (el) => {
      if (!el) return false;
      if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
      if (el.tagName !== "INPUT") return false;
      return !["range", "button", "checkbox", "radio", "submit"].includes(
        (el.type || "").toLowerCase());
    };
    document.addEventListener("keydown", (e) => {
      if (e.code !== "Space" || isTyping(document.activeElement)) return;
      e.preventDefault();          // no page scroll, no dropdown pop-open
      if (e.repeat) return;        // holding space shouldn't machine-gun it
      (Tone.Transport.state === "started" ? els.pause : els.play).click();
    });
    // A focused button fires its own click on space KEYUP; swallow it so
    // space never toggles count-in/organ/demo instead of play/pause.
    document.addEventListener("keyup", (e) => {
      if (e.code === "Space" && !isTyping(document.activeElement)) e.preventDefault();
    });

    Tone.Transport.bpm.value = parseInt(els.tempo.value, 10);

    buildOsmd();          // sheet-music renderer (no-op if the CDN failed)
    wireScoreResize();
    wireScoreToggle();
    startPaintLoop();

    try {
      setStatus("Loading tune library…");
      const idx = await (await fetch(bust(INDEX_FILE))).json();
      engine.tunes = idx.slice().sort(byCourseOrder);
      buildSelector();

      buildInstruments();

      // Opening chord sound: ?backing=guitar in the URL wins, then whatever
      // this student picked last time, then organ.
      let startBacking = PE_PARAMS.get("backing");
      if (!startBacking) {
        try { startBacking = localStorage.getItem("pe_backing"); } catch (_) {}
      }
      setBacking(startBacking === "guitar" ? "guitar" : "organ", false);

      // ?tune=<slug> (the WP-embed pattern) picks the opening tune;
      // otherwise the first tune in course order.
      const slug = new URLSearchParams(location.search).get("tune");
      const rec =
        engine.tunes.find((t) => t.slug === slug) || engine.tunes[0];
      if (!rec) throw new Error("empty tune index");
      // v1.38 single-tune mode (lesson pages): hide the picker so students
      // stay on this lesson's tune. Only when the tune actually exists — a
      // typo'd slug falls back to the full picker rather than locking the
      // student onto the wrong tune.
      if (SOLO && rec.slug === slug) applySoloMode();
      await loadTune(rec);
    } catch (err) {
      console.error(err);
      setStatus("Error: " + err.message);
    }
  }

  // Most people close the tab rather than pressing Stop, so this is the more
  // reliable session-length signal. GA4 sends event beacons on pagehide.
  window.addEventListener("pagehide", () => {
    track("pe_session_end", {
      seconds: Math.round((Date.now() - PE_LOADED_AT) / 1000),
      played: pePlayed ? "1" : "0",
    });
  });

  window.addEventListener("DOMContentLoaded", init);
  window.__engine = engine;   // for in-browser debugging
})();
