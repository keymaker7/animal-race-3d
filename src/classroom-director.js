/**
 * 동물 달리기 3D PRO — 교실 중계 디렉터 (window.AnimalRaceCore.director)
 *
 * 화면(DOM/CSS/WebGL)을 전혀 만지지 않는 순수 로직 모듈이다.
 *  1) analyzeFrame(snapshot)  : 경주 스냅샷 → 추천 3D 카메라 큐 + 한국어 중계 멘트
 *  2) createPresenterTimer()  : 발표 진행 타이머 + 미발표 팀 필터링 상태머신
 *  3) createReplayRecorder()  : 경주 다시보기 기록 + 임의 시각 보간 재생
 *
 * 시간은 벽시계가 아니라 snapshot.elapsedMs(경주)와 주입 가능한 now()(타이머)만
 * 쓰므로 같은 입력에는 항상 같은 결과가 나온다. 난수도 쓰지 않는다.
 */
(function (root) {
  'use strict';
  const core = root.AnimalRaceCore = root.AnimalRaceCore || {};

  const CAMERA_CUES = ['start_sweep', 'wide_pack', 'duel_focus', 'leader_chase', 'photo_finish', 'podium'];

  // 판정 기준값. progress 는 트랙 길이를 1로 본 비율이다.
  const TUNING = {
    startMs: 1300,          // 출발 직후 출발선 훑기 구간
    startProgress: 0.08,    // 엔진이 역전 판정을 시작하는 지점과 같다
    duelGap: 0.035,         // 1·2위 간격이 이보다 좁으면 접전
    duelExitGap: 0.05,      // 접전에서 빠져나오는 간격 (경계에서 깜빡이지 않게 더 넓게)
    runawayGap: 0.09,       // 이보다 벌어지면 독주
    runawayExitGap: 0.07,
    leadChangeFocusMs: 1500, // 역전 직후 두 주자를 잡아 두는 시간
    cueHoldMs: 900,         // 일반 카메라 큐 최소 유지 시간
    lineHoldMs: 1400,       // 중계 멘트 최소 유지 시간
    idleEveryMs: 2600       // 사건이 없을 때 상황 멘트 간격
  };

  // 3D 장면의 수동 카메라 모드('wide'|'chase'|'finish')로 옮길 때 쓰는 대응표
  const SCENE_MODE = {
    start_sweep: 'wide', wide_pack: 'wide', duel_focus: 'chase',
    leader_chase: 'chase', photo_finish: 'finish', podium: 'finish'
  };

  /* ---------- 한국어 조사 ---------- */

  const DIGIT_BATCHIM = { 0: true, 1: true, 3: true, 6: true, 7: true, 8: true }; // 영 일 삼 육 칠 팔
  // 받침 여부: true=받침 있음, false=없음, 'rieul'=ㄹ 받침 (으로/로 구분용)
  function batchim(word) {
    const text = String(word == null ? '' : word).replace(/[\s"'”’)\]!?.~…]+$/u, '');
    if (!text) return false;
    const ch = text[text.length - 1];
    const code = ch.charCodeAt(0);
    if (code >= 0xAC00 && code <= 0xD7A3) {
      const jong = (code - 0xAC00) % 28;
      return jong === 0 ? false : (jong === 8 ? 'rieul' : true);
    }
    if (ch >= '0' && ch <= '9') return ch === '1' || ch === '7' || ch === '8' ? 'rieul' : Boolean(DIGIT_BATCHIM[ch]);
    if (/[lL]/.test(ch)) return 'rieul';
    return /[mnMN]/.test(ch);
  }
  // josa('1모둠', '이/가') → '1모둠이', josa('토끼', '을/를') → '토끼를'
  function josa(word, pair) {
    const [withBatchim, without] = String(pair).split('/');
    const b = batchim(word);
    if (withBatchim === '으로') return word + (b === true ? '으로' : '로');
    return word + (b ? withBatchim : without);
  }

  /* ---------- 중계 멘트 ---------- */

  // 교실 TV 의 한 줄 전광판에 들어가야 하므로 모든 문장은 이 글자 수를 넘지 않는다.
  const MAX_LINE = 30;
  const MAX_NAME = 8;   // 문장이 넘칠 때 모둠 이름을 줄이는 길이 (말줄임표 포함)

  // {N}=주인공, {R}=상대, {N이}처럼 조사를 붙여 쓰면 받침에 맞게 바뀐다.
  // 이름을 뺀 글자 수를 짧게 유지해서 보통 길이의 이름 두 개가 들어가도 한 줄에 들어온다.
  const LINES = {
    start: ['출발! {count}팀이 뛰쳐나갑니다!', '경기 시작! 누가 앞설까요?'],
    leadChange: [
      '역전! {N이} {R을} 제쳤습니다!',
      '{N}, 단숨에 1위 탈환!',
      '뒤집혔다! {N이} 선두!',
      '{N이} {R을} 추월합니다!'
    ],
    duel: ['{N과} {R}, 불꽃 접전!', '{N}, {R} 숨 막히는 접전!', '{R이} {N} 턱밑 추격!'],
    runaway: ['{N}, 독주 체제!', '{N이} 멀찌감치 달아납니다!'],
    finalLap: ['막판 스퍼트! 선두는 {N}!', '결승선이 보입니다! {N} 선두!'],
    photo: ['포토 피니시! {N과} {R}!', '초접전! {N}, {R} 누구냐!'],
    firstFinish: ['골인! {N이} 1등입니다!', '{N}, 1등으로 골인!'],
    done: ['전원 완주! 오늘의 1등은 {N}!'],
    boost: ['{N}, 부스터 발동!', '{N이} 번개처럼 질주!'],
    slip: ['앗! {N이} 미끄러졌어요!', '{N}, 아이쿠 꽈당!'],
    sleep: ['{N}, 쿨쿨 낮잠 중!', '{N이} 꾸벅꾸벅 졸아요!'],
    rest: ['{N}, 잠깐 숨 고르기!', '{N이} 물 한 모금!'],
    spurt: ['응원의 힘! 모두 힘내라!', '응원 폭발! 더 빨리!'],
    idle: ['선두 {N}! {R이} 바짝 추격!', '{N이} 앞서 달립니다!', '선두 {N}, 뒤에는 {R}!']
  };
  // 이름이 길어 위 문장이 한 줄을 넘을 때 쓰는, 이름 하나짜리 최단 문장
  const SHORT_LINES = {
    start: '출발!', leadChange: '역전! {N} 선두!', duel: '{N} 선두 접전!', runaway: '{N} 독주!',
    finalLap: '막판! 선두 {N}!', photo: '포토 피니시! {N}!', firstFinish: '골인! {N} 1등!',
    done: '전원 완주! 1등 {N}!', boost: '{N} 부스터!', slip: '{N} 미끄덩!', sleep: '{N} 낮잠 중!',
    rest: '{N} 휴식 중!', spurt: '응원의 힘!', idle: '선두 {N}!'
  };
  // 숫자가 클수록 먼저 말한다. 같은 급이면 유지 시간이 지난 뒤에만 바꾼다.
  // 엔진은 전원 완주 프레임을 딱 한 번만 보내므로 done 은 무엇이든 밀어내야 한다.
  const PRIORITY = { done: 7, firstFinish: 6, photo: 5, start: 4, leadChange: 4, finalLap: 3,
    boost: 2, slip: 2, sleep: 2, rest: 2, spurt: 2, duel: 2, runaway: 1, idle: 0 };
  const HIGH_SPEECH = { done: true, firstFinish: true, photo: true, start: true };
  // 같은 종류 멘트를 다시 하기까지 기다리는 시간
  const COOLDOWN = { duel: 3200, runaway: 4200, idle: TUNING.idleEveryMs, spurt: 2500, leadChange: 500 };

  const JOSA_SUFFIX = { '이': '이/가', '을': '을/를', '과': '과/와', '은': '은/는' };
  function fill(template, vars) {
    return template.replace(/\{(N|R|count)([이을과은])?\}/g, function (_, key, suffix) {
      const value = vars[key] == null ? '' : String(vars[key]);
      return suffix && key !== 'count' ? josa(value, JOSA_SUFFIX[suffix]) : value;
    });
  }
  const lineLength = text => Array.from(text).length;   // 한글·이모지를 한 글자로 센다
  function clipName(name) {
    const chars = Array.from(String(name == null ? '' : name));
    return chars.length > MAX_NAME ? chars.slice(0, MAX_NAME - 1).join('') + '…' : chars.join('');
  }
  // 후보 문장을 차례로 채워 보고 한 줄에 들어가는 첫 문장을 고른다.
  // 이름을 그대로 넣어 보고, 그래도 넘치면 이름을 줄여서 다시 고른다. 마지막 후보는 항상 들어간다.
  function fitLine(templates, vars) {
    const clipped = Object.assign({}, vars, { N: clipName(vars.N), R: clipName(vars.R) });
    for (const v of [vars, clipped]) {
      for (const template of templates) {
        const text = fill(template, v);
        if (lineLength(text) <= MAX_LINE) return text;
      }
    }
    return fill(templates[templates.length - 1], clipped);
  }
  // 음성 합성용: 이모지와 과한 문장부호를 덜어낸다.
  function toSpeech(text) {
    return String(text).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
      .replace(/\?!/g, '?').replace(/!+/g, '!').replace(/\s+/g, ' ').trim();
  }

  /* ---------- 스냅샷 읽기 ---------- */

  function clamp01(v) { return v > 1 ? 1 : (v > 0 ? v : 0); }
  // 엔진이 주는 liveRank 를 믿되, 값이 없거나 깨져 있으면 progress 로 직접 줄을 세운다.
  function rankRacers(snapshot) {
    const racers = Array.isArray(snapshot && snapshot.racers) ? snapshot.racers.filter(Boolean) : [];
    return racers.map(function (r, i) {
      return {
        idx: Number.isInteger(r.idx) ? r.idx : i,
        name: String(r.name == null ? (i + 1) + '모둠' : r.name),
        emoji: r.emoji || '', animal: r.animal || '',
        progress: clamp01(Number(r.progress) || 0),
        done: Boolean(r.done),
        finishRank: Number.isFinite(r.finishRank) ? r.finishRank : null,
        activeEffect: r.activeEffect || null
      };
    }).sort(function (a, b) {
      // 완주자는 확정 순위대로 맨 앞, 나머지는 앞선 순서
      if (a.done !== b.done) return a.done ? -1 : 1;
      if (a.done && b.done) return (a.finishRank || 99) - (b.finishRank || 99) || a.idx - b.idx;
      return b.progress - a.progress || a.idx - b.idx;
    });
  }

  /* ---------- 디렉터 ---------- */

  function createDirector(options) {
    const tune = Object.assign({}, TUNING, options && options.tuning);
    let s;
    function reset() {
      s = {
        lastMs: -1, leaderIdx: null, leadChangedAt: -Infinity, leadChanges: 0,
        cue: 'start_sweep', cueAt: -Infinity, duel: false, runaway: false,
        line: '', lineKind: null, lineAt: -Infinity, lineId: 0, lastKindAt: {}, pick: {},
        effects: {}, finalLapSaid: false, photoSaid: false, firstFinishSaid: false, doneSaid: false, startSaid: false
      };
    }
    reset();

    function nextLine(kind, vars) {
      const list = LINES[kind];
      const i = (s.pick[kind] || 0) % list.length; // 난수 대신 순서대로 돌려 쓴다
      s.pick[kind] = i + 1;
      return fitLine(list.slice(i).concat(list.slice(0, i), SHORT_LINES[kind]), vars);
    }

    function analyzeFrame(snapshot) {
      const ms = Number(snapshot && snapshot.elapsedMs) || 0;
      if (ms < s.lastMs) reset(); // 시간이 되돌아갔으면 새 경주다
      s.lastMs = ms;

      const ranked = rankRacers(snapshot);
      const count = ranked.length;
      if (!count) {
        return { recommendedCamera: 'wide_pack', sceneCameraMode: 'wide', commentary: '', speech: null,
          speechPriority: 'normal', isNewCommentary: false, commentaryId: s.lineId, commentaryKind: null,
          phase: 'idle', leader: null, rival: null, gap: 0, isDuel: false, isRunaway: false,
          leadChanged: false, leadChanges: 0, photoFinish: false, finishedCount: 0, focusIdx: [], standings: [] };
      }

      const leader = ranked[0];
      const rival = ranked[1] || null;
      const finishedCount = ranked.filter(function (r) { return r.done; }).length;
      const allDone = finishedCount === count;
      // 아직 달리는 주자들 중 맨 앞 둘 (첫 주자 골인 뒤에는 남은 순위 싸움을 본다)
      const running = ranked.filter(function (r) { return !r.done; });
      const front = running[0] || leader;
      const chaser = running[1] || null;
      const gap = rival ? Math.max(0, (finishedCount ? front.progress - (chaser ? chaser.progress : front.progress)
        : leader.progress - rival.progress)) : 1;
      const lead = finishedCount ? leader.progress : (Number(snapshot.overallProgress) || leader.progress);
      const photoFinish = Boolean(snapshot.photoFinishActive);
      const finalLap = Boolean(snapshot.finalLapActive) || lead >= 0.78;
      const started = ms >= tune.startMs || lead >= tune.startProgress;

      // 역전: 출발 구간이 지난 뒤, 아무도 골인하지 않았을 때 선두가 바뀐 경우만 센다
      let leadChanged = false;
      let overtaken = null;
      if (!finishedCount && lead >= tune.startProgress) {
        if (s.leaderIdx !== null && s.leaderIdx !== leader.idx) {
          leadChanged = true;
          s.leadChangedAt = ms;
          s.leadChanges++;
          overtaken = ranked.find(function (r) { return r.idx === s.leaderIdx; }) || rival;
        }
        s.leaderIdx = leader.idx;
      }

      // 접전·독주는 들어갈 때와 나올 때 기준을 달리해서 경계에서 떨리지 않게 한다
      const contest = Boolean(chaser || (!finishedCount && rival));
      s.duel = contest && gap < (s.duel ? tune.duelExitGap : tune.duelGap);
      s.runaway = contest && !s.duel && gap > (s.runaway ? tune.runawayExitGap : tune.runawayGap);

      /* --- 카메라 큐 --- */
      let want;
      let urgent = false; // 유지 시간을 무시하고 즉시 전환할 큐
      if (allDone) { want = 'podium'; urgent = true; }
      else if (photoFinish || finishedCount) { want = 'photo_finish'; urgent = true; }
      else if (!started) { want = 'start_sweep'; }
      else if (leadChanged || ms - s.leadChangedAt < tune.leadChangeFocusMs) { want = 'duel_focus'; urgent = leadChanged; }
      else if (s.duel) { want = 'duel_focus'; }
      else if (s.runaway || finalLap) { want = 'leader_chase'; }
      else { want = 'wide_pack'; }
      if (want !== s.cue && (urgent || s.cue === 'start_sweep' || ms - s.cueAt >= tune.cueHoldMs)) {
        s.cue = want;
        s.cueAt = ms;
      }

      /* --- 중계 멘트 후보 고르기 --- */
      // 새로 시작된 돌발 이벤트: 순위가 높은 주자의 것을 우선한다
      let effectKind = null, effectRacer = null, spurtCount = 0;
      const seen = {};
      for (const r of ranked) {
        seen[r.idx] = r.activeEffect;
        if (r.activeEffect && s.effects[r.idx] !== r.activeEffect) {
          if (r.activeEffect === 'spurt') spurtCount++;
          else if (!effectKind && LINES[r.activeEffect]) { effectKind = r.activeEffect; effectRacer = r; }
        }
      }
      s.effects = seen;
      if (!effectKind && spurtCount) effectKind = 'spurt';

      const vars = { N: leader.name, R: rival ? rival.name : '', count: count };
      const candidates = [];
      if (allDone && !s.doneSaid) candidates.push(['done', vars]);
      if (finishedCount && !s.firstFinishSaid) candidates.push(['firstFinish', vars]);
      if (photoFinish && !s.photoSaid && rival) candidates.push(['photo', vars]);
      if (!s.startSaid && !finishedCount) candidates.push(['start', vars]);
      if (leadChanged) candidates.push(['leadChange', { N: leader.name, R: overtaken ? overtaken.name : vars.R }]);
      if (finalLap && !s.finalLapSaid && !finishedCount) candidates.push(['finalLap', vars]);
      if (effectKind && !finishedCount) candidates.push([effectKind, { N: effectRacer ? effectRacer.name : vars.N, R: vars.R }]);
      if (started && !finishedCount && !photoFinish && rival) {
        if (s.duel) candidates.push(['duel', vars]);
        else if (s.runaway) candidates.push(['runaway', vars]);
        candidates.push(['idle', vars]);
      }

      let isNew = false;
      const held = ms - s.lineAt < tune.lineHoldMs;
      for (const [kind, v] of candidates) {
        const cooling = COOLDOWN[kind] != null && ms - (s.lastKindAt[kind] == null ? -Infinity : s.lastKindAt[kind]) < COOLDOWN[kind];
        const outranks = PRIORITY[kind] > (s.lineKind == null ? -1 : PRIORITY[s.lineKind]);
        if (cooling || (held && !outranks)) continue;
        s.line = nextLine(kind, v);
        s.lineKind = kind;
        s.lineAt = ms;
        s.lastKindAt[kind] = ms;
        s.lineId++;
        isNew = true;
        if (kind === 'done') s.doneSaid = s.firstFinishSaid = true;
        else if (kind === 'firstFinish') s.firstFinishSaid = true;
        else if (kind === 'photo') s.photoSaid = true;
        else if (kind === 'start') s.startSaid = true;
        else if (kind === 'finalLap') s.finalLapSaid = true;
        break;
      }
      // 한 번 지나간 단계의 멘트가 나중에 뒤늦게 튀어나오지 않게 닫아 둔다
      if (started) s.startSaid = true;
      if (finishedCount) s.photoSaid = s.finalLapSaid = true;

      const phase = allDone ? 'done' : finishedCount ? 'finish' : photoFinish ? 'photo'
        : !started ? 'start' : finalLap ? 'final' : lead < 0.4 ? 'early' : 'mid';
      const focusA = finishedCount && !allDone ? front : leader;
      const focusB = finishedCount && !allDone ? chaser : rival;

      return {
        recommendedCamera: s.cue,
        sceneCameraMode: SCENE_MODE[s.cue],
        commentary: s.line,
        commentaryKind: s.lineKind,
        commentaryId: s.lineId,          // 멘트가 바뀔 때마다 1씩 늘어난다
        isNewCommentary: isNew,          // 이번 프레임에 새 멘트가 나왔는가
        speech: isNew ? toSpeech(s.line) : null, // audio.say() 에 그대로 넘기면 된다
        speechPriority: isNew && HIGH_SPEECH[s.lineKind] ? 'high' : 'normal',
        phase: phase,
        leader: leader,
        rival: rival,
        gap: gap,
        isDuel: s.duel,
        isRunaway: s.runaway,
        leadChanged: leadChanged,
        leadChanges: s.leadChanges,
        photoFinish: photoFinish,
        finalLap: finalLap,
        finishedCount: finishedCount,
        focusIdx: [focusA.idx].concat(focusB && (s.cue === 'duel_focus' || s.cue === 'photo_finish') ? [focusB.idx] : []),
        standings: ranked.map(function (r) { return r.idx; })
      };
    }

    return { analyzeFrame: analyzeFrame, reset: reset };
  }

  // 시상대 화면용 한 줄 요약. order 는 순위순 [{ rank?, name, animal? }]
  // 화면 문장(commentary)은 한 줄에 맞추고, 음성(speech)은 2·3등까지 풀어서 말한다.
  function describeResult(order) {
    const list = (Array.isArray(order) ? order : []).filter(Boolean);
    if (!list.length) return { commentary: '', speech: '' };
    const names = list.slice(0, 3).map(function (r) { return String(r.name); });
    const line = fitLine(['🏆 1등 {N}! 첫 발표 주인공!', '🏆 1등 {N}!'], { N: names[0], R: '' });
    let speech = '오늘의 1등은 ' + names[0] + '!';
    if (names[1]) speech += ' 2등 ' + names[1] + (names[2] ? ', 3등 ' + names[2] : '') + '!';
    speech += ' ' + josa(names[0], '이/가') + ' 첫 번째로 발표합니다!';
    return { commentary: line, speech: toSpeech(speech) };
  }

  /* ---------- 발표 진행 타이머 ---------- */

  // 결과 배열을 발표 순서 목록으로 정리한다 (순위순 정렬, 원본은 건드리지 않는다)
  function normalizeTeams(order) {
    return (Array.isArray(order) ? order : []).filter(Boolean).map(function (t, i) {
      const rank = Number.isFinite(t.rank) ? t.rank : Number.isFinite(t.finishRank) ? t.finishRank : i + 1;
      return Object.assign({}, t, { rank: rank, name: String(t.name == null ? (i + 1) + '모둠' : t.name), done: Boolean(t.done) });
    }).sort(function (a, b) { return a.rank - b.rank; });
  }

  /**
   * 완료한 팀과(기본값) 1등 팀을 뺀 "아직 발표하지 않은 팀" 목록.
   * 재경주에 바로 넣을 수 있게 { name, ani } 가 그대로 남는다.
   */
  function filterRemainingTeams(order, opts) {
    const excludeFirst = !opts || opts.excludeFirst !== false;
    return normalizeTeams(order).filter(function (t) {
      return !t.done && !(excludeFirst && t.rank === 1);
    });
  }

  function createPresenterTimer(options) {
    const opt = options || {};
    const now = typeof opt.now === 'function' ? opt.now : function () { return Date.now(); };
    const setTimer = opt.setInterval || root.setInterval || (typeof setInterval === 'function' ? setInterval : null);
    const clearTimer = opt.clearInterval || root.clearInterval || (typeof clearInterval === 'function' ? clearInterval : null);
    const tickMs = opt.tickMs > 0 ? opt.tickMs : 200;
    const warnMs = (opt.warnSec >= 0 ? opt.warnSec : 10) * 1000;

    let status = 'idle';       // 'idle' | 'running' | 'paused' | 'finished'
    let totalMs = 0;           // 이번 발표에 주어진 전체 시간 (+30초 하면 함께 늘어난다)
    let leftMs = 0;            // 멈춰 있을 때의 남은 시간
    let endAt = 0;             // 달리는 중일 때의 종료 시각
    let presetMs = Math.max(0, Number(opt.defaultSec) || 120) * 1000; // 마지막으로 고른 발표 시간
    let handle = null;
    let teams = normalizeTeams(opt.teams);
    let current = teams.findIndex(function (t) { return !t.done; });

    function remaining() {
      return status === 'running' ? Math.max(0, endAt - now()) : leftMs;
    }
    function getState() {
      const ms = remaining();
      const speaker = current >= 0 && teams[current] ? Object.assign({}, teams[current]) : null;
      return {
        status: status,
        remainingMs: ms,
        remainingSec: Math.ceil(ms / 1000 - 1e-9), // 화면 표시용 (0.1초 남아도 1로 보인다)
        totalMs: totalMs,
        presetSec: presetMs / 1000,
        progress: totalMs > 0 ? 1 - ms / totalMs : 0, // 0(시작) → 1(종료)
        warning: status === 'running' && ms > 0 && ms <= warnMs,
        speaker: speaker,
        speakerIndex: current,
        doneCount: teams.filter(function (t) { return t.done; }).length,
        teamCount: teams.length,
        allDone: teams.length > 0 && teams.every(function (t) { return t.done; })
      };
    }
    function emit() {
      const state = getState();
      if (typeof opt.onTick === 'function') opt.onTick(state);
      return state;
    }
    function halt() {
      if (handle !== null && clearTimer) clearTimer(handle);
      handle = null;
    }
    function run() {
      halt();
      if (setTimer) handle = setTimer(tick, tickMs);
    }
    // 주기 호출 또는 수동 호출(테스트·자체 루프). 종료는 단 한 번만 알린다.
    function tick() {
      if (status !== 'running') return getState();
      if (endAt - now() <= 0) {
        status = 'finished';
        leftMs = 0;
        halt();
        const state = emit();
        if (typeof opt.onFinish === 'function') opt.onFinish(state);
        return state;
      }
      return emit();
    }

    function start(sec) {
      const ms = sec == null ? presetMs : Math.max(0, Number(sec) || 0) * 1000;
      if (ms <= 0) return getState();
      presetMs = totalMs = leftMs = ms;
      endAt = now() + ms;
      status = 'running';
      run();
      return emit();
    }
    function pause() {
      if (status !== 'running') return getState();
      leftMs = remaining();
      status = 'paused';
      halt();
      return emit();
    }
    function resume() {
      // 준비 상태에서 부르면 고른 시간으로 시작한다. (ui-app 의 "시작" 버튼이 이렇게 호출한다)
      if (status === 'idle') return start();
      if (status !== 'paused' || leftMs <= 0) return getState();
      endAt = now() + leftMs;
      status = 'running';
      run();
      return emit();
    }
    // 달리는 중·멈춤·준비 상태에서는 시간만 더하고, 끝난 뒤에 누르면 연장전으로 바로 이어 달린다.
    function addSeconds(sec) {
      const delta = (Number(sec) || 0) * 1000;
      if (!delta) return getState();
      if (status === 'running') {
        endAt = Math.max(now(), endAt + delta);
        totalMs = Math.max(totalMs + delta, endAt - now());
      } else if (status === 'finished') {
        if (delta <= 0) return getState();
        totalMs = leftMs = delta;
        endAt = now() + delta;
        status = 'running';
        run();
      } else {
        const base = status === 'idle' && totalMs === 0 ? presetMs : leftMs;
        leftMs = Math.max(0, base + delta);
        totalMs = Math.max(totalMs + delta, leftMs);
        if (status === 'idle') status = 'paused'; // resume() 으로 바로 시작할 수 있게
      }
      return emit();
    }
    function reset() {
      halt();
      status = 'idle';
      totalMs = leftMs = presetMs;
      endAt = 0;
      return emit();
    }

    function setTeams(order) {
      teams = normalizeTeams(order);
      current = teams.findIndex(function (t) { return !t.done; });
      return reset();
    }
    function findTeam(ref) {
      if (typeof ref === 'number') return ref >= 0 && ref < teams.length ? ref : -1;
      return teams.findIndex(function (t) { return t.name === String(ref); });
    }
    function setSpeaker(ref) {
      const i = findTeam(ref);
      if (i < 0) return getState();
      current = i;
      return reset();
    }
    function markDone(ref, done) {
      const i = findTeam(ref);
      if (i < 0) return getState();
      teams[i].done = done !== false;
      if (i === current && teams[i].done) advance();
      else if (current < 0) current = teams.findIndex(function (t) { return !t.done; });
      return emit();
    }
    // 현재 팀 다음부터 찾고, 없으면 앞쪽에 남은 팀으로 돌아간다
    function advance() {
      const n = teams.length;
      for (let step = 1; step <= n; step++) {
        const i = (Math.max(current, -1) + step) % n;
        if (!teams[i].done) { current = i; return; }
      }
      current = -1;
    }
    // 현재 팀을 발표 완료로 표시하고 다음 팀으로 넘어간다. 타이머는 같은 시간으로 되돌려 대기한다.
    function nextSpeaker() {
      if (current >= 0 && teams[current]) teams[current].done = true;
      if (teams.length) advance();
      reset();
      return getState().speaker;
    }
    function getRemainingTeams(o) { return filterRemainingTeams(teams, o); }
    function getTeams() { return teams.map(function (t) { return Object.assign({}, t); }); }
    function destroy() { halt(); status = 'idle'; }

    totalMs = leftMs = presetMs;
    return {
      start: start, pause: pause, resume: resume, addSeconds: addSeconds, reset: reset,
      nextSpeaker: nextSpeaker, getRemainingTeams: getRemainingTeams,
      setTeams: setTeams, getTeams: getTeams, setSpeaker: setSpeaker, markDone: markDone,
      getState: getState, tick: tick, destroy: destroy
    };
  }

  /* ---------- 경주 다시보기(리플레이) 기록기 ---------- */

  /**
   * 경주 중 recordTick(snapshot) · recordEvent(ev) 로 기록하고, 끝나면 finalize() 로 다시보기 자료를 얻는다.
   *   const rec = director.createReplayRecorder();
   *   onTick: s => rec.recordTick(s),  onEvent: e => rec.recordEvent(e)
   *   const replay = rec.finalize();
   *   scene.update(replay.sampleAt(timeMs));   // 엔진 스냅샷과 같은 모양이라 그대로 그릴 수 있다
   *
   * sampleAt 은 앞뒤 두 키프레임 사이의 위치를 선형 보간하므로, 0.5배속 슬로모션을 120fps 로
   * 그려도 주자가 계단처럼 끊기지 않는다. 화면 주사율과 기록 간격이 달라도 상관없다.
   *
   * @param {{ minIntervalMs?: number, maxFrames?: number }} options
   *   minIntervalMs: 키프레임 최소 간격(기본 30ms). 골인·포토피니시처럼 상태가 바뀌는 프레임은 간격과 무관하게 남긴다.
   */
  function createReplayRecorder(options) {
    const opt = options || {};
    const minInterval = opt.minIntervalMs >= 0 ? opt.minIntervalMs : 30;
    const maxFrames = opt.maxFrames > 0 ? opt.maxFrames : 6000;
    let teams, frames, events, leadChanges, pending, leaderIdx, finalized, result;

    function reset() {
      teams = [];          // 바뀌지 않는 정보(이름·동물)는 한 번만 저장한다
      frames = [];         // 키프레임: { t, photo, finalLap, p[], done[], rank[], fx[] } (레인 순서)
      events = [];
      leadChanges = [];    // 틱에서 직접 찾아낸 역전 기록 (하이라이트 계산용)
      pending = null;      // 간격 때문에 건너뛴 가장 최근 프레임 (마지막 순간을 잃지 않게 보관)
      leaderIdx = null;
      finalized = false;
      result = null;
    }
    reset();

    function toFrame(snapshot) {
      const racers = snapshot.racers;
      const frame = { t: Number(snapshot.elapsedMs) || 0, photo: Boolean(snapshot.photoFinishActive),
        finalLap: Boolean(snapshot.finalLapActive), p: [], done: [], rank: [], fx: [] };
      for (let i = 0; i < teams.length; i++) {
        const r = racers[i] || {};
        frame.p.push(clamp01(Number(r.progress) || 0));
        frame.done.push(Boolean(r.done));
        frame.rank.push(r.done && Number.isFinite(r.finishRank) ? r.finishRank : 0);
        frame.fx.push(r.activeEffect || null);
      }
      return frame;
    }
    // 간격과 상관없이 꼭 남겨야 하는 프레임인가: 누가 골인했거나 포토피니시·막판 구간이 바뀐 순간
    function isKey(frame, prev) {
      if (frame.photo !== prev.photo || frame.finalLap !== prev.finalLap) return true;
      for (let i = 0; i < frame.done.length; i++) if (frame.done[i] !== prev.done[i]) return true;
      return false;
    }

    function recordTick(snapshot) {
      if (finalized || !snapshot || !Array.isArray(snapshot.racers) || !snapshot.racers.length) return false;
      if (!teams.length) {
        teams = snapshot.racers.map(function (r, i) {
          return { idx: i, name: String(r && r.name != null ? r.name : (i + 1) + '모둠'),
            ani: r && Number.isInteger(r.ani) ? r.ani : i, emoji: (r && r.emoji) || '', animal: (r && r.animal) || '' };
        });
      }
      const frame = toFrame(snapshot);
      const last = frames[frames.length - 1];
      if (last && frame.t <= last.t) return false;           // 시간이 거꾸로 가거나 겹치는 틱은 버린다

      // 역전 찾기: 엔진과 같은 조건(출발 구간 이후, 첫 골인 전)에서 선두 레인이 바뀐 순간
      let lead = 0;
      for (let i = 1; i < frame.p.length; i++) if (frame.p[i] > frame.p[lead]) lead = i;
      const anyDone = frame.done.indexOf(true) >= 0;
      if (!anyDone && frame.p[lead] >= TUNING.startProgress) {
        if (leaderIdx !== null && leaderIdx !== lead) {
          leadChanges.push({ timeMs: frame.t, idx: lead, fromIdx: leaderIdx, progress: frame.p[lead] });
        }
        leaderIdx = lead;
      }

      if (!last || frame.t - last.t >= minInterval || isKey(frame, pending || last)) {
        // 건너뛴 프레임이 상태가 바뀌기 직전 모습이면 함께 남겨야 보간이 정확하다
        if (pending && last && isKey(frame, pending)) frames.push(pending);
        frames.push(frame);
        pending = null;
        if (frames.length > maxFrames) thin();
      } else {
        pending = frame;
      }
      return true;
    }
    // 프레임이 너무 많아지면 상태 변화가 없는 프레임을 하나 걸러 덜어낸다 (아주 긴 경주 대비)
    function thin() {
      frames = frames.filter(function (f, i) {
        return i === 0 || i === frames.length - 1 || i % 2 === 0 || isKey(f, frames[i - 1]) ||
          (frames[i + 1] && isKey(frames[i + 1], f));
      });
    }

    /**
     * 돌발 이벤트·역전·골인 등 다시보기 타임라인에 표시할 사건을 남긴다.
     * 엔진 onEvent 의 인자를 그대로 넘겨도 되고, { type: 'leadChange', idx, timeMs } 처럼 직접 만들어도 된다.
     * 시각이 없으면 가장 최근 틱의 시각을 쓴다.
     */
    function recordEvent(ev, type) {
      if (finalized || !ev) return false;
      const lastTick = pending || frames[frames.length - 1];
      const time = [ev.elapsedMs, ev.timeMs, ev.finishMs].find(Number.isFinite);
      const racer = ev.racer || ev;
      const idx = Number.isInteger(ev.idx) ? ev.idx : Number.isInteger(racer.idx) ? racer.idx : null;
      events.push({
        timeMs: time == null ? (lastTick ? lastTick.t : 0) : time,
        type: String(type || ev.type || ev.kind || 'event'),
        idx: idx,
        name: racer.name != null ? String(racer.name) : (idx !== null && teams[idx] ? teams[idx].name : ''),
        emoji: ev.emoji || '', msg: ev.msg || ''
      });
      return true;
    }

    /* 주어진 프레임 상태를 엔진 스냅샷 모양으로 만든다. p 는 보간된 위치 배열. */
    function buildSnapshot(timeMs, base, p) {
      const racers = teams.map(function (team, i) {
        return { idx: i, name: team.name, ani: team.ani, emoji: team.emoji, animal: team.animal,
          progress: p[i], liveRank: 0, done: base.done[i], finishRank: base.done[i] ? base.rank[i] : null,
          activeEffect: base.done[i] ? null : base.fx[i] };
      });
      // 실시간 순위는 보간된 위치로 다시 매긴다 (골인한 주자는 확정 순위대로 맨 앞)
      const sorted = racers.slice().sort(function (a, b) {
        if (a.done !== b.done) return a.done ? -1 : 1;
        if (a.done) return (a.finishRank || 99) - (b.finishRank || 99) || a.idx - b.idx;
        return b.progress - a.progress || a.idx - b.idx;
      });
      sorted.forEach(function (r, i) { r.liveRank = i + 1; });
      const front = racers.reduce(function (a, b) { return b.progress > a.progress ? b : a; });
      return { elapsedMs: timeMs, overallProgress: front.progress, photoFinishActive: base.photo,
        finalLapActive: base.finalLap, leader: Object.assign({}, sorted[0]), racers: racers,
        timeScale: 1, replay: true };
    }

    function finalize() {
      if (finalized) return result;
      if (pending) { frames.push(pending); pending = null; }
      finalized = true;
      const list = frames;
      const durationMs = list.length ? list[list.length - 1].t : 0;
      const sortedEvents = events.slice().sort(function (a, b) { return a.timeMs - b.timeMs; });

      // 하이라이트: 가장 늦게(=가장 결승선 가까이서) 일어난 역전. 중반 이후의 역전이 없으면
      // 선두가 82% 지점을 지나는 막판 승부처를 고른다.
      let highlight = null;
      for (const change of leadChanges) {
        if (change.progress >= 0.45 && (!highlight || change.progress >= highlight.progress)) {
          highlight = { kind: 'leadChange', timeMs: change.timeMs, idx: change.idx, fromIdx: change.fromIdx, progress: change.progress };
        }
      }
      if (!highlight) {
        let timeMs = durationMs * 0.82, idx = null;
        for (let k = 0; k < list.length; k++) {
          const top = Math.max.apply(null, list[k].p);
          if (top >= 0.82) {
            idx = list[k].p.indexOf(top);
            timeMs = list[k].t;
            // 82% 를 넘는 정확한 순간을 앞 프레임과의 사이에서 찾는다
            if (k > 0) {
              const before = Math.max.apply(null, list[k - 1].p);
              if (top > before && before < 0.82) timeMs = list[k - 1].t + (list[k].t - list[k - 1].t) * (0.82 - before) / (top - before);
            }
            break;
          }
        }
        highlight = { kind: 'finalSprint', timeMs: list.length ? timeMs : 0, idx: idx, fromIdx: null, progress: 0.82 };
      }

      function sampleAt(timeMs) {
        if (!list.length) return null;
        const t = Math.min(durationMs, Math.max(0, Number(timeMs) || 0));
        if (t <= list[0].t) return buildSnapshot(t, list[0], list[0].p.slice());
        // 이분 탐색으로 t 바로 앞 키프레임을 찾는다
        let lo = 0, hi = list.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (list[mid].t <= t) lo = mid; else hi = mid;
        }
        const a = list[lo], b = list[hi];
        if (t >= b.t) return buildSnapshot(t, b, b.p.slice());
        const k = (t - a.t) / (b.t - a.t);
        const p = a.p.map(function (value, i) { return value + (b.p[i] - value) * k; });
        return buildSnapshot(t, a, p);      // 골인·이펙트 같은 상태는 앞 키프레임 것을 유지한다
      }

      result = {
        durationMs: durationMs,
        frames: list.map(function (f) {
          return { timeMs: f.t, photoFinishActive: f.photo, finalLapActive: f.finalLap,
            progress: f.p.slice(), done: f.done.slice(), finishRank: f.rank.slice(), activeEffect: f.fx.slice() };
        }),
        events: sortedEvents,
        leadChanges: leadChanges.slice(),
        racers: teams.map(function (team) { return Object.assign({}, team); }),
        highlightMs: highlight.timeMs,
        // 하이라이트 직전부터 틀 수 있게 1.2초 앞선 시작점도 준다
        highlightStartMs: Math.max(0, highlight.timeMs - 1200),
        highlight: highlight,
        sampleAt: sampleAt
      };
      return result;
    }

    return {
      recordTick: recordTick, recordEvent: recordEvent, finalize: finalize, reset: reset,
      getFrameCount: function () { return frames.length + (pending ? 1 : 0); }
    };
  }

  const shared = createDirector();
  core.director = {
    CAMERA_CUES: CAMERA_CUES.slice(),
    TUNING: Object.assign({}, TUNING),
    MAX_COMMENTARY_LENGTH: MAX_LINE,     // commentary 는 항상 이 글자 수 이하
    analyzeFrame: shared.analyzeFrame,   // 한 번에 한 경주만 볼 때는 이것만 쓰면 된다
    reset: shared.reset,                 // 새 경주 시작 전에 호출 (시간이 되돌아가면 자동으로도 초기화)
    createDirector: createDirector,      // 독립된 디렉터가 필요할 때
    toSceneCameraMode: function (cue) { return SCENE_MODE[cue] || 'wide'; },
    describeResult: describeResult,
    createPresenterTimer: createPresenterTimer,
    createReplayRecorder: createReplayRecorder,
    filterRemainingTeams: filterRemainingTeams,
    josa: josa
  };
})(typeof window === 'undefined' ? globalThis : window);
