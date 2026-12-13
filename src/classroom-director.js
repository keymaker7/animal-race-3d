/**
 * 동물 달리기 3D PRO — 교실 중계 디렉터 (window.AnimalRaceCore.director)
 *
 * 화면(DOM/CSS/WebGL)을 전혀 만지지 않는 순수 로직 모듈이다.
 *  1) analyzeFrame(snapshot)  : 경주 스냅샷 → 추천 3D 카메라 큐 + 한국어 중계 멘트
 *  2) createPresenterTimer()  : 발표 진행 타이머 + 미발표 팀 필터링 상태머신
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
    const text = String(word == null ? '' : word).replace(/[\s"'”’)\]!?.~]+$/u, '');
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

  // {N}=주인공, {R}=상대, {N이}처럼 조사를 붙여 쓰면 받침에 맞게 바뀐다.
  const LINES = {
    start: ['출발! {count}팀이 일제히 뛰쳐나갑니다!', '경기 시작! 누가 먼저 치고 나갈까요?'],
    leadChange: [
      '역전! {N이} {R을} 제치고 선두로 올라섭니다!',
      '아니 이게 웬일입니까! {N}, 단숨에 1위 탈환!',
      '순위가 뒤집혔습니다! {N이} 맨 앞으로 나옵니다!',
      '{N이} 치고 나옵니다! {R}, 자리를 내줍니다!'
    ],
    duel: [
      '{N과} {R}, 한 치의 양보도 없는 접전입니다!',
      '어깨를 나란히! {N}, {R} 숨 막히는 선두 다툼!',
      '{R이} {N} 바로 뒤까지 따라붙었습니다!'
    ],
    runaway: ['{N}, 독주 체제! 아무도 따라오지 못합니다!', '{N이} 멀찌감치 달아납니다! 엄청난 속도!'],
    finalLap: ['마지막 스퍼트 구간! 선두는 {N}! 끝까지 알 수 없습니다!', '결승선이 보입니다! {N이} 앞서 있지만 방심은 금물!'],
    photo: ['포토 피니시! {N과} {R}, 누가 먼저 들어올까요?!', '숨을 멈추세요! {N}, {R} 초접전입니다!'],
    firstFinish: ['골인! {N이} 가장 먼저 결승선을 통과합니다!', '{N}, 1등으로 골인! 첫 번째 발표의 주인공입니다!'],
    done: ['모든 팀 완주! 오늘의 1등은 {N}! 발표 순서가 정해졌습니다!'],
    boost: ['{N}, 부스터 발동! 쏜살같이 달립니다!', '{N이} 번개처럼 튀어 나갑니다!'],
    slip: ['앗! {N이} 미끄러졌어요!', '{N}, 아이쿠! 발이 꼬였습니다!'],
    sleep: ['{N}, 지금 잠이 옵니까?! 쿨쿨 낮잠 중!', '{N이} 꾸벅꾸벅 졸고 있어요! 일어나세요!'],
    rest: ['{N}, 잠깐 숨을 고릅니다.', '{N이} 물 한 모금 마시고 갑니다!'],
    spurt: ['응원의 힘! 모두 힘을 냅니다!', '교실 응원이 뜨겁습니다! 더 빨리, 더 빨리!'],
    idle: [
      '현재 선두는 {N}! {R이} 바짝 뒤쫓습니다.',
      '{N이} 앞서 달리고 있습니다. 아직 모릅니다!',
      '선두 {N}, 그 뒤를 {R이} 노리고 있어요!'
    ]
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
      return fill(list[i], vars);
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
  function describeResult(order) {
    const list = (Array.isArray(order) ? order : []).filter(Boolean);
    if (!list.length) return { commentary: '', speech: '' };
    const names = list.slice(0, 3).map(function (r) { return String(r.name); });
    let text = '오늘의 1등은 ' + names[0] + '!';
    if (names[1]) text += ' 2등 ' + names[1] + (names[2] ? ', 3등 ' + names[2] : '') + '!';
    text += ' ' + josa(names[0], '이/가') + ' 첫 번째로 발표합니다!';
    return { commentary: '🏆 ' + text, speech: toSpeech(text) };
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

  const shared = createDirector();
  core.director = {
    CAMERA_CUES: CAMERA_CUES.slice(),
    TUNING: Object.assign({}, TUNING),
    analyzeFrame: shared.analyzeFrame,   // 한 번에 한 경주만 볼 때는 이것만 쓰면 된다
    reset: shared.reset,                 // 새 경주 시작 전에 호출 (시간이 되돌아가면 자동으로도 초기화)
    createDirector: createDirector,      // 독립된 디렉터가 필요할 때
    toSceneCameraMode: function (cue) { return SCENE_MODE[cue] || 'wide'; },
    describeResult: describeResult,
    createPresenterTimer: createPresenterTimer,
    filterRemainingTeams: filterRemainingTeams,
    josa: josa
  };
})(typeof window === 'undefined' ? globalThis : window);
