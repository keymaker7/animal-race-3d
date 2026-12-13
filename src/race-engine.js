(function (root) {
  'use strict';
  const core = root.AnimalRaceCore ||= {};
  const ANIMALS = [
    ['🐰', '토끼', '깡충깡충'], ['🐢', '거북이', '꾸준한 걸음'],
    ['🐱', '고양이', '사뿐사뿐'], ['🐶', '강아지', '꼬리 프로펠러'],
    ['🦊', '여우', '날쌘 발'], ['🐯', '호랑이', '힘찬 도약'],
    ['🐼', '판다', '데굴데굴'], ['🐮', '소', '뚜벅뚜벅'],
    ['🦄', '유니콘', '무지개 질주'], ['🐲', '용', '구름 타기'],
    ['🐥', '병아리', '종종걸음'], ['🐸', '개구리', '폴짝폴짝'],
    ['🐧', '펭귄', '얼음 미끄럼'], ['🐹', '햄스터', '바퀴 달인'],
    ['🦁', '사자', '초원의 왕'], ['🐵', '원숭이', '재주넘기'],
    ['🦦', '수달', '물살 가르기'], ['🦫', '카피바라', '여유 만점'],
    ['🦖', '공룡', '쿵쿵 발걸음'], ['🐆', '치타', '바람의 발'],
    ['🐨', '코알라', '나무 타기'], ['🦙', '알파카', '폭신폭신'],
    ['🦅', '독수리', '높이 날기'], ['🐬', '돌고래', '파도 타기']
  ].map(([emoji, name, tag], id) => ({ id, emoji, name, tag }));

  const THEMES = [
    { id: 'meadow', name: '초원 운동장', emoji: '🌿' },
    { id: 'beach', name: '여름 해변', emoji: '🏖️' },
    { id: 'space', name: '우주 스타디움', emoji: '🌌' },
    { id: 'snow', name: '눈꽃 트랙', emoji: '❄️' }
  ];
  const DURATION_MODES = {
    fast: { id: 'fast', label: '⚡ 스피드 (5초)', ms: 5000 },
    normal: { id: 'normal', label: '🏇 표준 (8초)', ms: 8000 },
    drama: { id: 'drama', label: '🎬 드라마틱 (13초)', ms: 13000 }
  };
  const EVENTS = [
    ['boost', '🚀', '부스터!', '부스터 가동', .063],
    ['boost', '⚡', '번개 스피드!', '번개 속도', .052],
    ['sleep', '💤', '낮잠 자요…', '깜빡 잠들었어요', -.054],
    ['rest', '😮‍💨', '잠깐 쉴게요', '잠깐 쉬어 갑니다', -.038],
    ['slip', '🍌', '미끄덩!', '바나나에 미끄덩', -.065],
    ['spurt', '🔥', '폭풍 질주!', '힘차게 달립니다', .07],
    ['slip', '🫧', '비눗방울에 휘청!', '휘청휘청', -.045],
    ['spurt', '🌈', '무지개 점프!', '무지개를 타고 점프', .057]
  ].map(([type, emoji, msg, say, deltaProgress]) => ({ type, emoji, msg, say, deltaProgress }));

  // 나머지 연산으로 특정 번호가 한 번 더 뽑히는 구간은 버리고 다시 뽑는다.
  function randomInt(n) {
    const limit = 2 ** 32 - (2 ** 32 % n);
    const word = new Uint32Array(1);
    do { (root.crypto || globalThis.crypto).getRandomValues(word); } while (word[0] >= limit);
    return word[0] % n;
  }

  function shuffleArray(arr) {
    const copy = Array.from(arr);
    for (let i = copy.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function pickUniqueAnimals(count) {
    return shuffleArray(ANIMALS.map(a => a.id)).slice(0, Math.max(0, count));
  }

  function smooth(start, end, x) {
    const t = Math.max(0, Math.min(1, (x - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }

  function createRaceSession(options) {
    const { groups, durationMs, durationMode, eventRate } = options;
    if (!Array.isArray(groups) || groups.length < 2 || groups.length > 12) {
      throw new RangeError('경주에는 2~12개 모둠이 필요합니다.');
    }
    const duration = Number.isFinite(durationMs) && durationMs > 0
      ? durationMs : DURATION_MODES[durationMode]?.ms ?? DURATION_MODES.normal.ms;

    // 순위와 연출을 미리 정해 두면 프레임 수와 응원 횟수가 추첨에 영향을 주지 않는다.
    const lanes = groups.map((g, idx) => {
      const { id: ani, emoji, name: animal } = ANIMALS[g.ani] || ANIMALS[idx];
      const name = String(g.name ?? '').trim() || (idx + 1) + '모둠';
      return { info: { idx, name, ani, emoji, animal }, effects: [] };
    });
    const order = shuffleArray(lanes);
    let endMs = duration;
    const phase = randomInt(6284) / 1000;
    order.forEach((lane, i) => {
      if (i) endMs += 180 + randomInt(181);
      lane.targetRank = i + 1;
      lane.finishMs = endMs;
      lane.phase = phase + i * 2.4;
      lane.cycles = 2.6 + randomInt(110) / 100;
    });

    // 선두 둘의 예상 간격이 트랙의 5% 이내일 때만 감속한다.
    // 감속으로 잃을 거리를 앞 구간에 부드럽게 분산하여 실제 골인 시각을 유지한다.
    const close = .88 * (1 - duration / order[1].finishMs) <= .05;
    const slowMs = close ? Math.min(850, duration * .1) : 0;
    const timeScale = .55;
    const advance = (1 - timeScale) * slowMs;
    const photoAt = .88 * duration - advance;
    const photoEnd = photoAt + slowMs;
    function trackTime(ms) {
      const slowed = Math.min(slowMs, Math.max(0, ms - photoAt));
      return ms + advance * smooth(0, .65 * duration, ms) - (1 - timeScale) * slowed;
    }

    const events = [];
    const interval = ({ low: 1700, normal: 980, high: 560 })[eventRate] || 980;
    let previous = -1;
    for (let at = duration * .14; at < duration * .77; at += interval * (.8 + randomInt(41) / 100)) {
      let idx = randomInt(lanes.length - (previous < 0 ? 0 : 1));
      if (previous >= 0 && idx >= previous) idx++;
      previous = idx;
      const event = EVENTS[randomInt(EVENTS.length)];
      lanes[idx].effects.push({ at, event });
      events.push({ at, idx, event });
    }

    let elapsed = 0, nextEvent = 0, finished = 0, lastLeader = null;
    let running = false, stopped = false, photoShown = false, finalLap = false;
    let frameId = null, startedAt, lastSnapshot, cheerAt = -Infinity;

    // 동일한 시간 축에 경로를 한 번만 그린다. 감속 구간에서는 제자리에 머물 수
    // 있지만 워블이나 부스터가 사라지며 뒤로 달리지는 않도록 한다.
    const segments = 384;
    const convergeAt = .87 * duration - advance;
    for (const lane of lanes) {
      const path = lane.path = new Float64Array(segments + 1);
      const limit = .87 * duration / lane.finishMs;
      for (let i = 1; i < segments; i++) {
        const ms = convergeAt * i / segments;
        const clock = trackTime(ms);
        const u = clock / duration;
        const base = clock / lane.finishMs;
        const envelope = smooth(0, .1, u) * (1 - smooth(.69, .87, u));
        const wobble = Math.sin(2 * Math.PI * lane.cycles * u + lane.phase) * .049;
        let vfxOffset = 0;
        for (const { at, event } of lane.effects) {
          const age = ms - at;
          if (age < 0) break;
          vfxOffset += event.deltaProgress * smooth(0, 150, age) * Math.exp(-age / 550);
        }
        // 전반에는 후발 주자도 선두를 다툴 수 있도록 간격을 좁힌다.
        const pack = (u - base) * .4 * (1 - smooth(.4, .86, u));
        const value = base + pack + envelope * (wobble + vfxOffset);
        path[i] = Math.min(limit, Math.max(path[i - 1], value));
      }
      path[segments] = limit;
    }

    function position(lane, ms, clock) {
      const { info, finishMs, targetRank, path } = lane;
      const done = ms >= finishMs;
      let progress = done ? 1 : clock / finishMs;
      if (ms < convergeAt) {
        const x = ms / convergeAt * segments;
        const i = Math.min(segments - 1, Math.floor(x));
        progress = path[i] + (path[i + 1] - path[i]) * (x - i);
      }
      let activeEffect = ms >= cheerAt && ms - cheerAt < 420 ? 'spurt' : null;
      for (const { at, event } of lane.effects) {
        if (at > ms) break;
        if (ms - at < 750) activeEffect = event.type;
      }
      return { ...info, progress, done, finishRank: done ? targetRank : null,
        activeEffect: done ? null : activeEffect, liveRank: 0 };
    }

    function standings(ms) {
      const clock = trackTime(ms);
      const racers = lanes.map(lane => position(lane, ms, clock));
      const leaders = racers.slice().sort((a, b) => b.progress - a.progress ||
        a.finishRank - b.finishRank || a.idx - b.idx);
      leaders.forEach((r, i) => { r.liveRank = i + 1; });
      return { racers, leaders };
    }

    function stepManual(dtMs) {
      if (!Number.isFinite(dtMs) || dtMs < 0) throw new RangeError('경과 시간은 0 이상의 유한한 수여야 합니다.');
      if (stopped) return lastSnapshot;
      running = true;
      elapsed = Math.min(endMs, elapsed + dtMs);
      // 소수 밀리초 누적 오차 때문에 경계가 한 프레임 늦어지는 것을 막는다.
      if (Math.abs(elapsed - Math.round(elapsed)) < 1e-8) elapsed = Math.round(elapsed);
      while (nextEvent < events.length && events[nextEvent].at <= elapsed) {
        const { at, idx, event } = events[nextEvent++];
        const racer = standings(at).racers[idx];
        options.onEvent?.({ ...event, idx, racer, event: { ...event }, elapsedMs: at });
        if (stopped) return lastSnapshot;
      }
      const { racers, leaders } = standings(elapsed);
      const leader = leaders[0];
      const overallProgress = leader.progress;
      finalLap ||= overallProgress >= .78;
      const photoFinishActive = close && elapsed >= photoAt && elapsed < photoEnd;
      lastSnapshot = { elapsedMs: elapsed, overallProgress, photoFinishActive,
        finalLapActive: finalLap, leader, racers, timeScale: photoFinishActive ? timeScale : 1 };

      if (overallProgress >= .08 && !finished && elapsed < duration) {
        if (lastLeader !== null && lastLeader !== leader.idx) options.onLeadChange?.({ ...leader });
        lastLeader = leader.idx;
      }
      if (!stopped && close && !photoShown && elapsed >= photoAt) {
        photoShown = true;
        options.onPhotoFinishStart?.(standings(photoAt).leaders.slice(0, 2));
      }
      // 배경 탭에서 복귀해 여러 결승선을 한꺼번에 넘더라도 순서대로 한 번씩 통지한다.
      while (!stopped && finished < order.length && elapsed >= order[finished].finishMs) {
        const lane = order[finished++];
        options.onRacerFinish?.({ ...racers[lane.info.idx], rank: finished, finishMs: lane.finishMs }, finished);
      }
      if (!stopped) options.onTick?.(lastSnapshot);
      if (!stopped && finished === order.length) {
        stop();
        options.onComplete?.(order.map(lane => ({ ...racers[lane.info.idx],
          rank: lane.targetRank, finishMs: lane.finishMs })));
      }
      return lastSnapshot;
    }

    function frame() {
      if (!running) return;
      stepManual(Math.max(0, root.performance.now() - startedAt - elapsed));
      if (running) frameId = root.requestAnimationFrame(frame);
    }
    function start() {
      if (running || stopped) return;
      running = true;
      if (root.requestAnimationFrame) {
        startedAt = root.performance.now();
        frameId = root.requestAnimationFrame(frame);
      }
    }
    function stop() {
      running = false;
      stopped = true;
      if (frameId !== null) root.cancelAnimationFrame?.(frameId);
      frameId = null;
    }
    function triggerCheer() {
      if (running) cheerAt = elapsed;
    }
    return { start, stop, triggerCheer, isRunning: () => running, stepManual };
  }

  // 경주마다 새로 만들어, 엔진이 매 틱 새로 만든 스냅샷과 해당 시점의 방송 정보를 보관한다.
  function createRaceReplay() {
    const frames = [], events = [];
    let highlightMs;
    function record(snapshot, broadcast) {
      const {elapsedMs, overallProgress} = snapshot;
      if (!frames.length && elapsedMs > 0) {
        const racers = snapshot.racers.map((r, i) => ({
          ...r, progress: 0, liveRank: i + 1, done: false, finishRank: null, activeEffect: null
        }));
        frames.push({snapshot: {elapsedMs: 0, overallProgress: 0, racers, leader: racers[0],
          photoFinishActive: false, finalLapActive: false, timeScale: 1},
          caption: '출발! 힘차게 달려요!', camera: 'start_sweep', motionMs: 0});
      }
      const prev = frames.at(-1);
      const dt = prev ? elapsedMs - prev.snapshot.elapsedMs : 0;
      if (highlightMs === undefined && overallProgress >= .78) {
        const start = prev?.snapshot.overallProgress ?? 0;
        highlightMs = elapsedMs - dt * (overallProgress - .78) / (overallProgress - start);
      }
      const motionMs = (prev?.motionMs ?? 0) + dt * (prev?.snapshot.timeScale ?? 1);
      const frame = {...broadcast, snapshot, motionMs};
      frames.push(frame);
      return frame;
    }

    function sample(ms) {
      if (!frames.length) return null;
      // 탐색 방향과 무관하게 현재 시각 직전의 프레임을 찾는다.
      let lo = 0, hi = frames.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (frames[mid].snapshot.elapsedMs <= ms) lo = mid;
        else hi = mid;
      }
      const a = frames[lo], b = frames[hi];
      const from = a.snapshot;
      if (!b || ms <= from.elapsedMs) return a;
      const to = b.snapshot;
      const t = (ms - from.elapsedMs) / (to.elapsedMs - from.elapsedMs);
      const mix = (x, y) => x + (y - x) * t;
      // 순위·효과·중계는 기록된 순간에만 바꾸고 위치와 달리기 동작만 연속으로 보간한다.
      const racers = from.racers.map((r, i) => ({...r, progress: mix(r.progress, to.racers[i].progress)}));
      return {...a, motionMs: mix(a.motionMs, b.motionMs),
        snapshot: {...from, racers, elapsedMs: ms, leader: racers[from.leader.idx],
          overallProgress: mix(from.overallProgress, to.overallProgress)}};
    }
    return {record, sample,
      addEvent(event) { events.push(event); },
      eventsBetween(start, end) { return events.filter(e => e.elapsedMs > start && e.elapsedMs <= end); },
      get durationMs() { return frames.at(-1)?.snapshot.elapsedMs ?? 0; },
      get highlightMs() { return highlightMs ?? 0; }
    };
  }

  Object.assign(core, { createRaceReplay, ANIMALS, THEMES, DURATION_MODES, EVENTS, shuffleArray,
    pickUniqueAnimals, createRaceSession });
})(typeof window === 'undefined' ? globalThis : window);
