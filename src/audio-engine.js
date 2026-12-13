(function (root) {
  'use strict';
  const core = root.AnimalRaceCore ||= {};
  const config = { bgmOn: true, sfxOn: true, ttsOn: true, bgmMode: 'song' };
  let context, noise, effectsBus, musicBus, timer = null;
  let playing = false, finalLap = false, nextTime = 0, step = 0;
  const midi = note => 440 * 2 ** ((note - 69) / 12);

  function bus(volume) {
    const node = context.createGain();
    node.gain.value = volume;
    node.connect(context.destination);
    return node;
  }

  let priming = false, silentLoop = null, pulsed = false, recoveryTimer = null;

  function playbackSession() {
    try {
      const session = root.navigator?.audioSession;
      if (session && session.type !== 'playback') session.type = 'playback';
    } catch { /* 오디오 세션 변경을 지원하지 않는 브라우저 */ }
  }

  const interrupted = () => context?.state === 'interrupted' || context?.state === 'suspended';
  function clearRecovery() {
    if (recoveryTimer !== null) root.clearTimeout(recoveryTimer);
    recoveryTimer = null;
  }
  function recover() {
    if (!interrupted()) { clearRecovery(); return; }
    if (root.document?.hidden) return;
    try { context.resume()?.catch(() => {}); } catch { /* 다음 탭에서도 재시도한다. */ }
    // 음성 중계 뒤 복구 요청이 계속 대기 중이면 미리 준비한 오디오 요소로 넘긴다.
    if (songSource && interrupted() && recoveryTimer === null && root.setTimeout) {
      const token = session;
      recoveryTimer = root.setTimeout(() => {
        recoveryTimer = null;
        if (token !== session || !songSource || !interrupted() || root.document?.hidden) return;
        stopSource();
        playElement(token);
      }, 650);
    }
  }

  function ensureContext() {
    const Audio = root.AudioContext || root.webkitAudioContext;
    if (!Audio) return false;
    try {
      if (!context || context.state === 'closed') {
        context = new Audio();
        effectsBus = bus(config.sfxOn ? .7 : 0);
        noise = null;
        pulsed = false;
        context.onstatechange = () => {
          if (playing || priming) recover();
        };
      }
      recover();
      return true;
    } catch {
      return false;
    }
  }

  // 탭 처리 중에 장치를 깨운다. 효과음 재생 때마다 예열을 반복하지 않는다.
  function unlock() {
    playbackSession();
    const retry = interrupted();
    const ready = ensureContext();
    if (ready && (!pulsed || retry) && context.createBuffer) {
      try {
        const pulse = context.createBufferSource();
        pulse.buffer = context.createBuffer(1, 1, context.sampleRate);
        pulse.connect(context.destination);
        pulse.start(0);
        pulsed = true;
      } catch { /* 일부 구형 기기에서는 오디오 요소만 사용할 수 있다. */ }
    }
    if (config.bgmOn && config.bgmMode === 'song') {
      if (ready) prepareSong();
      if (!playing) warmElement();
      else if (retryOnTap) {
        // 대체 재생까지 거절됐다면 다음 탭 안에서 같은 요소를 바로 재생한다.
        halt();
        playElement(session);
      }
    }
    return ready;
  }

  function endPrime() {
    priming = false;
    if (!silentLoop) return;
    silentLoop.source.stop();
    silentLoop.source.disconnect();
    silentLoop.gain.disconnect();
    silentLoop = null;
  }
  function primeBgm() {
    endPrime();
    priming = true;
    if (!unlock() || !config.bgmOn || config.bgmMode === 'off') return;
    // 카운트다운 동안 장치는 유지하되 테마송은 출발 신호에서 처음부터 재생한다.
    try {
      const loop = context.createBufferSource();
      loop.buffer = context.createBuffer(1, 128, context.sampleRate);
      loop.loop = true;
      const gain = bus(.0001);
      loop.connect(gain);
      loop.start(0);
      silentLoop = { source: loop, gain };
    } catch { /* 무음 루프가 없어도 출발 시 복구를 시도한다. */ }
  }

  // 모든 악기의 음량을 짧게 올렸다 내리며 음의 시작과 끝에서 잡음을 줄인다.
  function envelope(source, output, at, length, level, filter) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(.0001, at);
    gain.gain.linearRampToValueAtTime(level, at + .006);
    gain.gain.exponentialRampToValueAtTime(.0001, at + length);
    if (filter) {
      source.connect(filter);
      filter.connect(gain);
    } else source.connect(gain);
    gain.connect(output);
    source.start(at);
    source.stop(at + length + .01);
  }
  function tone(output, at, wave, hz, length, level, endHz) {
    const osc = context.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(hz, at);
    if (endHz) osc.frequency.exponentialRampToValueAtTime(endHz, at + length);
    envelope(osc, output, at, length, level);
  }

  function drum(at, snare) {
    if (!noise) {
      noise = context.createBuffer(1, Math.ceil(context.sampleRate * .2), context.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const source = context.createBufferSource();
    source.buffer = noise;
    const filter = context.createBiquadFilter();
    filter.type = snare ? 'bandpass' : 'highpass';
    filter.frequency.value = snare ? 1700 : 7000;
    envelope(source, musicBus, at, snare ? .16 : .055, snare ? .24 : .08, filter);
  }

  // 다장조의 네 마디를 16분음표 단위로 연주한다. 0은 쉼표다.
  const melody = [
    76, 0, 79, 81, 84, 0, 79, 0, 76, 79, 0, 76, 72, 0, 74, 0,
    76, 0, 81, 0, 84, 83, 81, 0, 76, 0, 72, 76, 81, 0, 79, 0,
    77, 0, 81, 84, 89, 0, 84, 0, 81, 79, 0, 77, 76, 0, 77, 0,
    79, 0, 83, 0, 86, 0, 83, 79, 74, 0, 79, 0, 83, 84, 86, 0
  ];
  function playStep(i, at, beat) {
    const note = melody[i];
    const bass = [36, 33, 29, 31][Math.floor(i / 16)];
    if (note) {
      tone(musicBus, at, 'square', midi(note), beat * 1.9, .063);
      tone(musicBus, at + .018, 'triangle', midi(note + 12), beat * 1.4, .045);
    }
    if (i % 2 === 0) {
      const offset = [0, 12, 7, 12][(i / 2) % 4];
      tone(musicBus, at, 'triangle', midi(bass + offset), beat * 2.5, .25);
    }
    if (i % 4 === 0) tone(musicBus, at, 'sine', 150, .19, .32, 42);
    if (i % 8 === 4) drum(at, true);
    if (i % 4 === 2 || (finalLap && i % 2)) drum(at, false);
  }
  function schedule() {
    const now = context.currentTime;
    const beat = 60 / (144 * (finalLap ? 1.22 : 1)) / 4;
    // 백그라운드 탭에서 밀린 음표는 한꺼번에 재생하지 않는다.
    nextTime = Math.max(nextTime, now);
    while (nextTime < now + .125) {
      playStep(step, nextTime, beat);
      nextTime += beat;
      step = (step + 1) % melody.length;
    }
  }
  function synth() {
    if (timer !== null || !ensureContext()) return;
    musicBus = bus(.52);
    nextTime = context.currentTime + .01;
    step = 0;
    schedule();
    timer = root.setInterval(schedule, 25);
  }

  let songSource = null, songPlayer = null, decodedSong = null;
  let warmed = false, warming = false, usingPlayer = false, retryOnTap = false;
  const songRate = () => finalLap ? 1.14 : 1;
  const songUri = () => core.BGM_TRACK_DATA_URI || 'src/assets/animal-race-theme.mp3';

  function decode(ctx, bytes) {
    // 구형 사파리의 콜백 방식과 최신 브라우저의 Promise 방식을 한 번의 호출로 처리한다.
    return new Promise((resolve, reject) => {
      ctx.decodeAudioData(bytes, resolve, reject)?.then(resolve, reject);
    });
  }
  async function loadSong(ctx) {
    const uri = songUri();
    if (/^data:audio\/[^,]*;base64,/i.test(uri)) {
      const binary = root.atob(uri.slice(uri.indexOf(',') + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return decode(ctx, bytes.buffer);
    }
    const response = await root.fetch(uri);
    if (!response.ok) throw new Error('테마송을 읽을 수 없습니다.');
    return decode(ctx, await response.arrayBuffer());
  }
  function prepareSong() {
    if (!context?.decodeAudioData) return null;
    // 미리 읽기가 실패해도 탭 이벤트에서 처리되지 않은 예외를 남기지 않는다.
    decodedSong ||= loadSong(context).catch(() => null);
    return decodedSong;
  }
  function getPlayer() {
    if (!songPlayer) {
      const el = new root.Audio(songUri());
      el.playsInline = true;
      el.preload = 'auto';
      el.loop = true;
      songPlayer = el;
    }
    return songPlayer;
  }
  async function warmElement() {
    if (!root.Audio || warmed || warming || usingPlayer) return;
    warming = true;
    try {
      const el = getPlayer();
      el.muted = true;
      await el.play();
      warmed = true;
      // 늦게 끝난 예열이 이미 시작된 실제 재생을 멈추지 않게 한다.
      if (!usingPlayer) {
        el.pause();
        el.currentTime = 0;
      }
    } catch { /* 첫 제스처가 거절되면 다음 탭에서 다시 준비한다. */ }
    finally { warming = false; }
  }
  function stopSource() {
    clearRecovery();
    if (!songSource) return;
    songSource.stop();
    songSource.disconnect();
    songSource = null;
    musicBus?.disconnect();
    musicBus = null;
  }
  function stopSong() {
    stopSource();
    if (usingPlayer) {
      usingPlayer = false;
      songPlayer.onerror = null;
      songPlayer.pause();
    }
  }

  async function playElement(token) {
    function fallback() {
      if (token !== session) return;
      halt();
      synth();
    }
    if (!root.Audio) return fallback();
    try {
      const el = getPlayer();
      usingPlayer = true;
      el.onerror = fallback;
      el.currentTime = 0;
      el.muted = false;
      el.volume = .52;
      el.playbackRate = songRate();
      await el.play();
    } catch (error) {
      if (token !== session) return;
      fallback();
      retryOnTap = error?.name === 'NotAllowedError';
    }
  }

  // 로딩 중 경주가 중단되거나 음악이 바뀌면 이전 요청은 재생하지 않는다.
  async function song() {
    const token = session;
    if (ensureContext()) {
      const buffer = await prepareSong();
      if (token !== session) return;
      if (buffer) {
        try {
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.loop = true;
          const meta = core.BGM_TRACK_META;
          if (meta?.loopEndSec) {
            // 인코더의 앞쪽 무음이 이미 제거된 경우에는 다시 자르지 않는다.
            const delay = meta.encoderDelaySamples / meta.sampleRate;
            source.loopStart = buffer.duration - meta.loopEndSec >= delay - .0001 ? delay : 0;
            source.loopEnd = Math.min(buffer.duration, source.loopStart + meta.loopEndSec);
          }
          source.playbackRate.value = songRate();
          musicBus = bus(.52);
          source.connect(musicBus);
          source.start(0, source.loopStart);
          songSource = source;
          recover();
          return;
        } catch {
          musicBus?.disconnect();
          musicBus = null;
        }
      } else decodedSong = null;
    }
    playElement(token);
  }

  // 유튜브를 직접 선택한 경우에만 외부 플레이어를 불러온다.
  const videoId = 'T8YAqSdV4II';
  let api, player, holder, timeout, session = 0;
  function youtubeApi() {
    if (root.YT?.Player) return Promise.resolve(root.YT);
    if (api) return api;
    api = new Promise((resolve, reject) => {
      const previous = root.onYouTubeIframeAPIReady;
      root.onYouTubeIframeAPIReady = () => {
        resolve(root.YT);
        previous?.();
      };
      const script = root.document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = reject;
      root.document.head.appendChild(script);
    });
    return api;
  }
  function halt() {
    session++;
    retryOnTap = false;
    endPrime();
    stopSong();
    if (timer !== null) root.clearInterval(timer);
    timer = null;
    musicBus?.disconnect();
    musicBus = null;
    if (timeout != null) root.clearTimeout(timeout);
    timeout = null;
    try { player?.destroy(); } catch { /* 로딩 중에는 플레이어가 준비되지 않을 수 있다. */ }
    player = null;
    holder?.remove();
    holder = null;
  }
  async function youtube() {
    const token = session;
    function fallback() {
      if (token !== session) return;
      halt();
      synth();
    }
    if (!root.document) return fallback();
    timeout = root.setTimeout(fallback, 3500);
    try {
      const yt = await youtubeApi();
      if (token !== session) return;
      holder = root.document.createElement('div');
      holder.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:20;max-width:100vw';
      const target = root.document.createElement('div');
      holder.appendChild(target);
      root.document.body.appendChild(holder);
      player = new yt.Player(target, {
        width: 260, height: 200, videoId,
        playerVars: { playsinline: 1, loop: 1, playlist: videoId },
        events: {
          onReady({ target }) {
            if (token !== session) return;
            target.setVolume(35);
            target.playVideo();
          },
          onStateChange({ data }) {
            if (token === session && data === 1) root.clearTimeout(timeout);
          },
          onError: fallback, onAutoplayBlocked: fallback
        }
      });
    } catch {
      api = null;
      fallback();
    }
  }
  function playMode() {
    halt();
    if (!playing || !config.bgmOn || config.bgmMode === 'off') return;
    if (config.bgmMode === 'song') song();
    else if (config.bgmMode === 'youtube') youtube();
    else synth();
  }
  function startBgm() {
    playbackSession();
    playing = true;
    playMode();
  }
  function stopBgm() {
    playing = false;
    finalLap = false;
    halt();
  }
  function setFinalLap(value) {
    if(finalLap===Boolean(value))return;
    finalLap=Boolean(value);
    if(songSource)songSource.playbackRate.value=songRate();
    if(usingPlayer)songPlayer.playbackRate=songRate();
  }

  // 파형, 음높이, 음 간격, 지속 시간, 마지막 주파수 비율을 지정한다.
  const effects = {
    countdown: ['sine', [660], 0, .24],
    start: ['triangle', [523, 659, 784, 1047], .068, .32],
    boost: ['sawtooth', [392, 523, 784, 1047], .05, .14, 1.6],
    slip: ['square', [740, 440, 587], .085, .17, .45],
    sleep: ['sine', [494, 392, 330, 247], .15, .32, .9],
    rest: ['sine', [523, 392], .15, .28],
    overtake: ['triangle', [587, 880], .065, .22, 1.2],
    photofinish: ['sine', [196, 392, 784], .11, .55, .65],
    cheer: ['triangle', [523, 659, 784, 1047, 1319], .06, .23, 1.08],
    finish: ['triangle', [1047, 1319], .09, .26],
    fanfare: ['square', [523, 523, 523, 659, 784, 1047, 784, 1047], .125, .32],
    timerEnd: ['sine', [880, 1175, 880, 1175], .18, .4],
    click: ['triangle', [880], 0, .065, .62]
  };
  function playSfx(type) {
    const sound = effects[type === 'spurt' ? 'boost' : type];
    if (!config.sfxOn || !Array.isArray(sound) || !ensureContext()) return;
    const [wave, notes, gap, length, slide] = sound;
    const now = context.currentTime;
    notes.forEach((hz, i) => {
      tone(effectsBus, now + i * gap, wave, hz, length, wave === 'square' ? .11 : .22, slide && hz * slide);
    });
    if (type === 'fanfare') {
      for (const note of [60, 64, 67, 72]) tone(effectsBus, now + .875, 'triangle', midi(note), 1.25, .16);
    }
  }

  let speaking = null, queued = null;
  function stopSpeech() {
    queued = null;
    speaking = null;
    try { root.speechSynthesis?.cancel(); } catch { /* 음성 지원이 없는 환경 */ }
  }
  function say(text, { priority = 'normal' } = {}) {
    const speech = root.speechSynthesis;
    if (!config.ttsOn || !text || !speech || !root.SpeechSynthesisUtterance) return;
    if (priority === 'high') stopSpeech();
    else if (speaking) {
      // 오래된 중계는 버리고 가장 최근 소식 한 건만 남긴다.
      queued = text;
      return;
    }
    try {
      const line = new root.SpeechSynthesisUtterance(String(text));
      line.lang = 'ko-KR';
      line.rate = 1.09;
      line.pitch = 1.12;
      const voices = (speech.getVoices?.() || []).filter(v => /^ko([-_]|$)/i.test(v.lang));
      const voice = voices.find(v => v.localService) || voices[0];
      if (voice) line.voice = voice;
      line.onend = line.onerror = () => {
        if (speaking !== line) return;
        speaking = null;
        if (playing || priming) recover();
        const next = queued;
        queued = null;
        if (next) say(next);
      };
      speaking = line;
      speech.speak(line);
    } catch {
      speaking = null;
    }
  }
  function setConfig(input) {
    const { bgmOn, bgmMode } = config;
    for (const key of ['sfxOn', 'bgmOn', 'ttsOn']) {
      if (typeof input[key] === 'boolean') config[key] = input[key];
    }
    if (['song', 'synth', 'youtube', 'off'].includes(input.bgmMode)) config.bgmMode = input.bgmMode;
    if (!config.ttsOn) stopSpeech();
    if (effectsBus) effectsBus.gain.value = config.sfxOn ? .7 : 0;
    if (priming && (!config.bgmOn || config.bgmMode === 'off')) endPrime();
    if (playing && (bgmOn !== config.bgmOn || bgmMode !== config.bgmMode)) playMode();
  }
  core.audio = { unlock, primeBgm, setConfig, getConfig: () => ({ ...config }),
    startBgm, stopBgm, setFinalLap, playSfx, say, stopSpeech };
})(typeof window === 'undefined' ? globalThis : window);
