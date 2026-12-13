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

  function unlock() {
    const Audio = root.AudioContext || root.webkitAudioContext;
    if (!Audio) return false;
    try {
      if (!context || context.state === 'closed') {
        context = new Audio();
        effectsBus = bus(.7);
        noise = null;
      }
      if (context.state === 'suspended' || context.state === 'interrupted') {
        context.resume()?.catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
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
    if (timer !== null || !unlock()) return;
    musicBus = bus(.52);
    nextTime = context.currentTime + .01;
    step = 0;
    schedule();
    timer = root.setInterval(schedule, 25);
  }

  let songSource=null, songPlayer=null, decodedSong=null;
  const songRate=()=>finalLap?1.14:1;
  function stopSong() {
    if(songSource){
      songSource.stop();
      songSource.disconnect();
      songSource=null;
    }
    if(songPlayer){
      songPlayer.onerror=null;
      songPlayer.pause();
      songPlayer=null;
    }
  }

  // 로딩 중에 경주가 중단되거나 음악이 바뀌면 이전 요청은 재생하지 않는다.
  async function song() {
    const token=session;
    const uri=core.BGM_TRACK_DATA_URI || 'src/assets/animal-race-theme.mp3';
    if(unlock() && context.decodeAudioData && root.fetch){
      try {
        decodedSong ||= root.fetch(uri).then(response=>{
          if(!response.ok)throw new Error('테마송을 읽을 수 없습니다.');
          return response.arrayBuffer();
        }).then(bytes=>context.decodeAudioData(bytes));
        const buffer=await decodedSong;
        if(token!==session)return;
        const source=context.createBufferSource();
        source.buffer=buffer;
        source.loop=true;
        const meta=core.BGM_TRACK_META;
        if(meta?.loopEndSec){
          // 브라우저가 인코더의 앞쪽 무음을 이미 제거한 경우에는 다시 자르지 않는다.
          const delay=meta.encoderDelaySamples/meta.sampleRate;
          source.loopStart=buffer.duration-meta.loopEndSec>=delay-.0001 ? delay : 0;
          source.loopEnd=Math.min(buffer.duration,source.loopStart+meta.loopEndSec);
        }
        source.playbackRate.value=songRate();
        musicBus=bus(.52);
        source.connect(musicBus);
        source.start(0,source.loopStart);
        songSource=source;
        return;
      } catch {
        decodedSong=null;
        if(token!==session)return;
        musicBus?.disconnect();
        musicBus=null;
      }
    }
    function fallback(){
      if(token!==session)return;
      halt();
      synth();
    }
    if(!root.Audio)return fallback();
    try {
      const player=songPlayer=new root.Audio(uri);
      player.loop=true;
      player.volume=.52;
      player.playbackRate=songRate();
      player.onerror=fallback;
      await player.play();
    } catch { fallback(); }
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
    if(songPlayer)songPlayer.playbackRate=songRate();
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
    if (!config.sfxOn || !Array.isArray(sound) || !unlock()) return;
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
    if (playing && (bgmOn !== config.bgmOn || bgmMode !== config.bgmMode)) playMode();
  }
  core.audio = { unlock, setConfig, getConfig: () => ({ ...config }),
    startBgm, stopBgm, setFinalLap, playSfx, say, stopSpeech };
})(typeof window === 'undefined' ? globalThis : window);
