(function (core) {
  'use strict';
  const $=id=>document.getElementById(id);
  const {storage,audio,director,ANIMALS}=core;
  const scene=core.createScene3D($('stage3d'));
  const icons={
    music:'M9 18V5l11-2v13M9 9l11-2M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    volume:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q6 7 0 14',
    mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6',
    down:'m6 9 6 6 6-6',expand:'M3 9V4h6m6 0h6v5M3 15v5h6m6 0h6v-5',
    history:'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
    users:'M14 21v-2a6 5 0 0 0-12 0v2M12 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M16 4a3 3 0 0 1 0 7M17 14q5 1 5 7',
    folder:'M3 19V5q0-1 2-1h5l3 3h7q1 0 1 2v10q0 1-2 1H4zM3 10h18',
    plus:'M5 12h14M12 5v14',x:'m6 6 12 12M6 18 18 6',
    paste:'M9 4H5v17h14V4h-4M9 3h6v4H9zM9 11h6m-6 4h4',
    shuffle:'M3 6h3c6 0 6 12 12 12h3m-3-3 3 3-3 3M3 18h3q2 0 4-3m4-6q2-3 4-3h3m-3-3 3 3-3 3',
    dice:'M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4M8 8h.4M16 16h.4M12 12h.4M8 16h.4M16 8h.4',
    play:'M6 4q0-2 2-1l12 8q2 1 0 2L8 21q-2 1-2-1z',
    clock:'M21 13a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 8v5l3 2M10 1h4',
    bolt:'M14 2 4 14h7l-1 8 10-12h-7z',
    orbit:'M4 9q-6 6 8 7t8-7M5 13l-2-3 3-2M12 4q-6 0-6 8t6 8 6-8-6-8',
    home:'M2 11 12 3l10 8M5 10v11h5v-7h4v7h5V10',
    megaphone:'M3 9h5l12-5v16L8 15H3zM8 15l2 6H6l-2-6',
    trophy:'M6 4h12v5q0 7-6 7T6 9zM6 6H2q0 6 5 6M18 6h4q0 6-5 6M12 16v5M8 21h8',
    copy:'M9 8h11v13H9zM15 4H4v13',reset:'M3 10a9 9 0 1 1 2 9M3 4v6h6',check:'m4 12 5 5L20 6'
  };
  function icon(key) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',icons[key]);svg.append(path);return svg;
  }
  document.querySelectorAll('[data-icon]').forEach(el=>el.prepend(icon(el.dataset.icon)));
  function node(tag,text='',cls='') {
    const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;
  }
  function button(text,fn,cls='',label='') {
    const el=node('button',text,cls);el.onclick=fn;
    if(label){el.title=label;el.setAttribute('aria-label',label);}
    return el;
  }
  function press(el,yes){el.setAttribute('aria-pressed',String(yes));}
  const modal=$('modal'),content=$('content');
  function dialog(title,style='') {
    $('modalTitle').textContent=title;modal.className=style;content.replaceChildren();
    if(!modal.open)modal.showModal();
    modal.scrollTop=0;
  }
  $('close').onclick=()=>modal.close();
  modal.onclick=e=>{
    const r=modal.getBoundingClientRect();
    if(e.target===modal&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))modal.close();
  };
  let timeout;
  function toast(text){
    clearTimeout(timeout);$('toast').textContent=text;$('toast').hidden=false;
    timeout=setTimeout(()=>$('toast').hidden=true,2200);
  }
  let groups,settings,phase='lobby',session,countdown,timer,order=[],activeTeams=[];
  let finished=new Set(),speaker=0,cheers=0;
  const counts=[4,5,6,8];
  const colors=['#e55f4b','#12a478','#de8614','#326ee5','#9254d8','#e0528f','#068bb1','#8c7f51'];
  function normalized(list) {
    return list.map(({name,ani},i)=>({name:name.trim()||(i+1)+'모둠',ani}));
  }
  let pendingSave;
  function save(){
    clearTimeout(pendingSave);
    storage.saveGroups(normalized(groups));scene.setGroups(groups);
  }
  function edit(next){
    groups=next;save();drawRoster();
  }
  function resize(n){
    const next=groups.slice(0,n);
    const available=ANIMALS.filter(a=>!next.some(g=>g.ani===a.id));
    let number=1;
    while(next.length<n){
      while(next.some(g=>g.name.trim()===number+'모둠'))number++;
      next.push({name:number+'모둠',ani:available.shift().id});
    }
    edit(next);
  }
  counts.forEach(n=>$('counts').append(button(n+'모둠',()=>resize(n))));
  function drawRoster() {
    $('count').textContent=groups.length+' / 12';
    [...$('counts').children].forEach((el,i)=>press(el,counts[i]===groups.length));
    $('rows').replaceChildren();
    groups.forEach((g,i)=>{
      const row=node('div','','entry'),color=colors[i%colors.length];
      row.style.setProperty('--lane',color);row.style.setProperty('--soft',color+'19');
      const animal=ANIMALS[g.ani],pick=button(animal.emoji,()=>animals(i),'animal',(i+1)+'번 '+animal.name+' 바꾸기');
      pick.append(icon('down'));
      const name=node('input');name.maxLength=24;name.value=g.name;name.placeholder=(i+1)+'모둠';
      name.setAttribute('aria-label',(i+1)+'번 모둠 이름');
      // 한글 조합 중에는 화면만 갱신하고 연속 입력을 한 번의 서버 저장으로 묶는다.
      name.oninput=()=>{
        storage.markDirty();g.name=name.value;scene.setGroups(groups);
        clearTimeout(pendingSave);pendingSave=setTimeout(save,450);
      };
      name.onchange=save;
      const del=button('',()=>edit(groups.filter((_,j)=>j!==i)),'remove',(i+1)+'번 모둠 삭제');
      del.append(icon('x'));del.disabled=groups.length<=2;
      row.append(node('span',i+1,'num'),pick,name,del);$('rows').append(row);
    });
    $('add').disabled=groups.length===12;
  }
  function animals(i) {
    dialog('달릴 동물 선택','animals');
    ANIMALS.forEach(a=>{
      const btn=button(a.name,()=>{
        const other=groups.findIndex(g=>g.ani===a.id);
        if(other>=0)groups[other].ani=groups[i].ani;
        groups[i].ani=a.id;edit(groups);modal.close();audio.say(a.name);
      },'item');
      btn.prepend(node('span',a.emoji));press(btn,groups[i].ani===a.id);content.append(btn);
    });
  }
  $('add').onclick=()=>{resize(groups.length+1);$('rows').lastChild.querySelector('input').select();};
  $('random').onclick=()=>{const ids=core.pickUniqueAnimals(groups.length);edit(groups.map((g,i)=>({...g,ani:ids[i]})));};
  $('shuffle').onclick=()=>edit(core.shuffleArray(groups));
  $('bulkBtn').onclick=()=>{
    dialog('명단 붙여넣기');
    const input=node('textarea'),preview=node('p');
    input.rows=6;input.placeholder='해님 모둠, 달님 모둠, 별님 모둠';input.setAttribute('aria-label','모둠 명단');
    let parsed=[];
    const apply=button('명단 적용',()=>{edit(parsed);modal.close();},'blue');
    input.oninput=()=>{
      parsed=storage.parseBulkNames(input.value);apply.disabled=parsed.length<2;
      preview.textContent=parsed.length+'개 모둠  '+parsed.map(g=>g.name).join(' · ');
    };
    content.append(node('p','줄바꿈, 쉼표 또는 탭으로 구분하세요. 앞에서부터 최대 12개 모둠까지 적용해요.'),input,preview,apply);
    input.oninput();input.focus();
  };
  $('presetBtn').onclick=function presets(){
    dialog('학급 저장함');
    const list=storage.getPresets(),input=node('input'),row=node('div','','row'),info=node('p','같은 이름으로 저장하면 기존 명단을 갱신해요.');
    input.placeholder='예) 6학년 3반';input.maxLength=24;input.setAttribute('aria-label','학급 이름');
    const saveBtn=button('현재 명단 저장',()=>{
      if(!storage.savePreset(input.value,normalized(groups))){
        info.textContent=input.value.trim()?'저장함이 가득 찼어요. 기존 학급을 지우거나 같은 이름을 입력하세요.':'학급 이름을 입력해 주세요.';input.focus();return;
      }
      presets();
    },'blue');
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)saveBtn.click();};
    row.append(input,saveBtn);content.append(row,info);
    for(let i=0;i<6;i++){
      const slot=list[i],r=node('div','','row');
      if(!slot){content.append(node('p',(i+1)+' · 빈 슬롯','item'));continue;}
      const use=button(slot.name,()=>{edit(slot.groups);modal.close();toast(slot.name+' 명단을 불러왔어요.');},'item');
      use.append(node('span',slot.groups.length+'모둠'));
      const del=button('삭제',()=>{if(del.textContent==='삭제'){del.textContent='삭제 확인';return;}storage.deletePreset(slot.id);presets();},'remove');
      r.append(use,del);content.append(r);
    }
  };
  const options={
    theme:core.THEMES.map(t=>[t.id,t.name,t.emoji]),
    durationMode:[['fast','5초','⚡ 스피드'],['normal','8초','🏇 표준'],['drama','13초','🎬 드라마틱']],
    eventRate:[['low','적게'],['normal','보통'],['high','많이']],
    bgmMode:[['song','🎺 신나는 운동회 테마송'],['synth','🕹️ 레트로 아케이드 신스'],['youtube','▶️ 유튜브 배경음']]
  };
  const controls={music:'bgmOn',sound:'sfxOn',voice:'ttsOn'};
  function configure(patch){
    settings=storage.saveSettings(patch);applySettings();
  }
  function applySettings(){
    audio.setConfig(settings);scene.setTheme(settings.theme);
    for(const [id,key] of Object.entries(controls))press($(id),settings[key]&&(id!=='music'||settings.bgmMode!=='off'));
    for(const [id,key] of [['theme','theme'],['duration','durationMode'],['rate','eventRate']]){
      const [,label,emoji]=options[key].find(a=>a[0]===settings[key]);
      $(id).querySelector('strong').textContent=label;
      if(key==='theme')$(id).querySelector('i').textContent=emoji;
    }
  }
  for(const [id,key] of Object.entries(controls))$(id).onclick=()=>{
    const modeOff=id==='music'&&settings.bgmMode==='off';
    configure(modeOff?{bgmMode:'song',bgmOn:true}:{[key]:!settings[key]});
    if(id==='voice'&&settings.ttsOn)audio.say('음성 중계를 켰어요.');
    if(id==='sound')audio.playSfx('click');
  };
  for(const [id,key,title] of [['theme','theme','경기장 선택'],['duration','durationMode','경주 시간'],['rate','eventRate','돌발 이벤트 빈도'],['audioOptions','bgmMode','배경음 선택']]){
    $(id).onclick=()=>{
      dialog(title);
      for(const [val,label,prefix] of options[key]){
        const btn=button([prefix,label].filter(Boolean).join('  '),()=>{
          configure(key==='bgmMode'?{bgmMode:val,bgmOn:val!=='off'}:{[key]:val});modal.close();
        },'item');
        press(btn,settings[key]===val);content.append(btn);
      }
      if(key==='bgmMode')content.append(node('p','테마송과 신스는 오프라인에서도 재생돼요. 유튜브 연결이 차단되면 신스로 전환해요.'));
    };
  }
  $('recenter').onclick=scene.resetCamera;
  $('full').onclick=async()=>{
    try{
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {toast('이 브라우저에서는 전체화면을 지원하지 않아요.');}
  };
  // 모바일은 제스처마다 중단된 오디오 세션을 다시 깨울 기회를 준다.
  for(const type of ['touchend','click']){
    document.addEventListener(type,()=>audio.unlock(),{passive:true});
  }
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden && (phase==='countdown'||phase==='race'))audio.unlock();
  });
  function podiumView(closeUp) {
    press($('showAll'),!closeUp);
    press($('showTop'),closeUp);
    scene.setPodiumView(closeUp?'top':'all');
  }
  function panel(open) {
    $('result').hidden=!open;
    $('toggleResult').setAttribute('aria-expanded',String(open));
    $('toggleResult').textContent=open?'패널 접기':'패널 펼치기';
    document.body.classList.toggle('panel-closed',!open);
  }
  $('showAll').onclick=()=>podiumView(false);
  $('showTop').onclick=()=>podiumView(true);
  $('toggleResult').onclick=()=>{
    panel($('result').hidden);
    podiumView($('showTop').getAttribute('aria-pressed')==='true');
  };
  // 1줄 자막의 실제 글자 폭을 잰다. 아주 긴 이름은 글자 높이를 유지하며 가로만 더 줄인다.
  const line=$('line'),caption=$('caption');
  function fitCaption(){
    const available=caption.clientWidth-3;
    if(available<=0)return;
    line.style.fontSize='';
    line.style.transform='';
    const full=line.offsetWidth;
    if(full<=available)return;
    line.style.fontSize=Math.max(.74,available/full)+'em';
    const ratio=available/line.offsetWidth;
    if(ratio<1)line.style.transform='scaleX('+ratio+')';
  }
  new ResizeObserver(fitCaption).observe(caption);
  new MutationObserver(fitCaption).observe(line,{childList:true,characterData:true,subtree:true});
  document.fonts?.ready.then(fitCaption);

  function view(next,restore){
    const replaying=next==='replay';
    $('replayBadge').hidden=$('playback').hidden=$('replayActions').hidden=!replaying;
    $('cheer').hidden=$('abort').hidden=replaying;
    phase=next;document.body.dataset.phase=next;
    $('setup').hidden=$('settings').hidden=$('orbit').hidden=next!=='lobby';
    $('ticker').hidden=$('broadcast').hidden=!['race','countdown','replay'].includes(next);
    $('podiumTools').hidden=next!=='podium';
    $('result').hidden=next!=='podium';
    if(next==='podium'){
      // 세로형 작은 화면은 무대를 먼저 보여 주고 발표 패널을 필요할 때 연다.
      panel(restore?.open??!matchMedia('(max-width:760px) and (orientation:portrait), (max-height:490px)').matches);
      podiumView(restore?.top??false);
    } else document.body.classList.remove('panel-closed');
    if(next==='lobby')$('setup').scrollTop=0;
    $('photo').hidden=true;document.body.classList.remove('slow');
    scene.setPhase(next,order);
  }
  function stop(){
    session?.stop();clearInterval(countdown);timer?.destroy();timer=null;
    audio.stopBgm();audio.stopSpeech();$('countdown').textContent='';
    $('countdown').classList.remove('pop');modal.close();
  }
  function home(){
    stop();recording=null;order=[];scene.setGroups(groups);view('lobby');drawRoster();
  }
  $('home').onclick=$('abort').onclick=home;
  const modes=[['auto','🎬 자동'],['wide','🏟️ 전체'],['chase','🏎️ 추격'],['finish','🏁 결승']];
  function camera(mode){
    scene.setCameraMode(mode);
    [...$('cameras').children].forEach((el,i)=>press(el,modes[i][0]===mode));
  }
  modes.forEach(([mode,label])=>$('cameras').append(button(label,()=>camera(mode))));
  function cheer(){
    if(phase!=='race')return;
    recording?.addEvent({elapsedMs:recording.durationMs,type:'cheer'});
    $('cheers').textContent=++cheers;session.triggerCheer();scene.cheer();audio.playSfx('cheer');
  }
  $('cheer').onclick=cheer;
  $('start').onclick=()=>{groups=normalized(groups);save();race(groups);};
  function race(list){
    stop();audio.primeBgm();
    recording=core.createRaceReplay();activeTeams=normalized(list);order=[];cheers=0;
    director?.reset?.();scene.setGroups(activeTeams);view('countdown');camera('auto');
    $('cheer').disabled=true;$('cheers').textContent='0';
    $('line').textContent='출발선에 모였어요!';$('progress').firstChild.style.transform='scaleX(0)';
    const ranking=$('ranking');ranking.replaceChildren();
    ranking.classList.toggle('crowded',activeTeams.length>8);
    activeTeams.forEach((g,i)=>{
      const el=node('div');el.append(node('b',i+1),node('i',ANIMALS[g.ani].emoji),node('span',g.name));
      ranking.append(el);
    });
    let step=0;
    function count(){
      const el=$('countdown');el.classList.remove('pop');void el.offsetWidth;
      if(step===3){
        clearInterval(countdown);view('race');$('cheer').disabled=false;
        audio.startBgm();audio.playSfx('start');if(!director)audio.say('출발!',{priority:'high'});
        el.textContent='GO!';el.classList.add('pop');startRace();return;
      }
      el.textContent=3-step;el.classList.add('pop');
      audio.playSfx('countdown');audio.say(['셋','둘','하나'][step++],{priority:'high'});
    }
    count();countdown=setInterval(count,850);
  }
  let recording,playback;
  function showFrame(frame,jump=false){
    const {snapshot:s,camera,focusIdx,motionMs}=frame;
    if(line.textContent!==frame.caption)line.textContent=frame.caption;
    scene.update(s,camera,focusIdx,motionMs,jump);
    $('progress').firstChild.style.transform='scaleX('+s.overallProgress+')';
    $('photo').hidden=!s.photoFinishActive;
    document.body.classList.toggle('slow',s.photoFinishActive);
    const lines=$('ranking').children;
    for(const r of s.racers){
      const row=lines[r.liveRank-1];
      const key=r.idx+'-'+r.done;
      if(row.dataset.key===key)continue;
      row.dataset.key=key;row.firstChild.textContent=r.done?'✓':r.liveRank;
      row.children[1].textContent=r.emoji;row.lastChild.textContent=r.name;
    }
  }
  function startRace(){
    let lastSpoken=-2000;
    const sounds=[];
    function effect(type){
      sounds.push(type);audio.playSfx(type);
    }
    function report(text,urgent=false){
      $('line').textContent=text;
      if(urgent||performance.now()-lastSpoken>1550){
        audio.say(text,{priority:urgent?'high':'normal'});lastSpoken=performance.now();
      }
    }
    $('line').textContent='출발! 힘차게 달려요!';
    session=core.createRaceSession({
      groups:activeTeams,durationMode:settings.durationMode,eventRate:settings.eventRate,
      onEvent({event,racer,elapsedMs}){
        recording.addEvent({elapsedMs,idx:racer.idx,type:event.type});
        audio.playSfx(event.type);
        if(!director)report(racer.name+' '+event.say+'!');
      },
      onLeadChange(r){effect('overtake');if(!director)report(r.name+' 선두로 역전!');},
      onPhotoFinishStart(){effect('photofinish');if(!director)report('결승선 앞 초접전!');},
      onRacerFinish(r,rank){effect('finish');if(rank===1&&!director)report(r.name+' 1등!',true);},
      onTick(s){
        const info=director?.analyzeFrame?.(s);
        if(info?.isNewCommentary){
          $('line').textContent=info.commentary;
          if(info.speech)audio.say(info.speech,{priority:info.speechPriority});
        }
        for(const type of sounds)recording.addEvent({elapsedMs:s.elapsedMs,type});
        sounds.length=0;
        const frame=recording.record(s,{caption:line.textContent,
          camera:info?.recommendedCamera,focusIdx:info?.focusIdx});
        showFrame(frame);audio.setFinalLap(s.finalLapActive);
      },
      onComplete:results
    });
    session.start();
  }

  // 새 경주를 시작하거나 결과를 저장하지 않고, 방금 본 방송의 시계만 움직인다.
  const seek=$('seek');
  function playAt(ms,jump=false){
    const prev=playback.ms;
    playback.last=performance.now();
    playback.ms=Math.max(0,Math.min(ms,recording.durationMs));
    const frame=recording.sample(playback.ms);
    showFrame(frame,jump);
    if(!jump){
      for(const {type} of recording.eventsBetween(prev,playback.ms)){
        if(type==='cheer')scene.cheer();
        audio.playSfx(type);
      }
    }
    seek.value=playback.ms;
    const elapsed=(playback.ms/1000).toFixed(1),end=(recording.durationMs/1000).toFixed(1);
    $('replayTime').textContent=elapsed+' / '+end+'초';
    seek.setAttribute('aria-valuetext',end+'초 중 '+elapsed+'초');
  }
  function advance(){
    if(!playback||playback.paused||playback.dragging)return;
    playAt(playback.ms+(performance.now()-playback.last)*playback.speed);
    if(playback.ms>=recording.durationMs)return returnToResult();
    playback.raf=requestAnimationFrame(advance);
  }
  function setPlaying(playing){
    cancelAnimationFrame(playback.raf);
    playback.paused=!playing;
    $('playPause').textContent=playing?'Ⅱ 일시정지':'▶ 재생';
    if(playing){
      playback.last=performance.now();
      playback.raf=requestAnimationFrame(advance);
    }
  }
  function setSpeed(speed){
    playback.speed=speed;
    for(const b of $('speeds').children)press(b,Number(b.dataset.speed)===speed);
  }
  function watch(event){
    if(phase!=='podium'||!recording?.durationMs)return;
    const restore={open:!$('result').hidden,top:$('showTop').getAttribute('aria-pressed')==='true',
      scroll:$('result').scrollTop,list:$('finishList').scrollTop,
      running:timer.getState().status==='running',trigger:event.currentTarget};
    if(restore.running)timer.pause();
    audio.stopSpeech();
    playback={restore,ms:0};
    seek.max=recording.durationMs;
    view('replay');camera('auto');setSpeed(1);playAt(0,true);setPlaying(true);
    $('playPause').focus({preventScroll:true});
  }
  function returnToResult(){
    if(!playback)return;
    const {restore,raf}=playback;
    cancelAnimationFrame(raf);
    playback=null;
    view('podium',restore);
    $('result').scrollTop=restore.scroll;
    $('finishList').scrollTop=restore.list;
    if(restore.running)timer.resume();
    restore.trigger.focus({preventScroll:true});
  }
  $('replay').onclick=$('panelReplay').onclick=watch;
  $('backResult').onclick=returnToResult;
  $('playPause').onclick=()=>setPlaying(playback.paused);
  for(const b of $('speeds').children)b.onclick=()=>setSpeed(Number(b.dataset.speed));
  $('highlight').onclick=()=>playAt(recording.highlightMs,true);
  seek.oninput=()=>playAt(Number(seek.value),true);
  seek.onpointerdown=e=>{
    seek.setPointerCapture(e.pointerId);
    playback.dragging=true;cancelAnimationFrame(playback.raf);
  };
  seek.onlostpointercapture=()=>{
    if(!playback?.dragging)return;
    playback.dragging=false;
    if(!playback.paused)setPlaying(true);
  };

  // 디렉터가 빠진 단일 파일에서도 경과 시각으로 발표 시간을 계산한다.
  function localTimer({onTick,onFinish}){
    let status='idle',remaining=120000,preset=120000,end=0,id;
    function getState(){
      return {status,remainingSec:Math.ceil(remaining/1000),warning:remaining<=10000,presetSec:preset/1000};
    }
    function tick(){
      if(status==='running'){
        remaining=Math.max(0,end-performance.now());
        if(!remaining){clearInterval(id);status='finished';onFinish();}
      }
      onTick(getState());
    }
    function resume(){clearInterval(id);status='running';end=performance.now()+remaining;id=setInterval(tick,150);tick();}
    return {getState,resume,start(sec){preset=remaining=sec*1000;resume();},
      pause(){tick();clearInterval(id);if(remaining)status='paused';tick();},
      addSeconds(sec){remaining+=sec*1000;end+=sec*1000;if(status==='finished')resume();else tick();},
      reset(){clearInterval(id);remaining=preset;status='idle';tick();},destroy(){clearInterval(id);}};
  }
  function clock(s){
    const secs=s.remainingSec;
    $('clock').textContent=[Math.floor(secs/60),secs%60].map(n=>('0'+n).slice(-2)).join(':');
    $('clock').classList.toggle('warn',s.warning||s.status==='finished');
    $('toggleTimer').textContent={running:'일시정지',paused:'계속',idle:'시작',finished:'다시 시작'}[s.status];
    [...$('times').children].forEach((b,i)=>press(b,i<3&&(i+1)*60===s.presetSec));
  }
  function results(final){
    stop();order=final;finished=new Set();speaker=0;$('exclude').checked=false;
    storage.addHistory(order,{theme:settings.theme,durationMode:settings.durationMode});
    view('podium');audio.playSfx('fanfare');audio.say(order[0].name+', 1등! 축하합니다!',{priority:'high'});
    const create=director?.createPresenterTimer||localTimer;
    timer=create({defaultSec:120,now:()=>performance.now(),onTick:clock,onFinish(){
      audio.playSfx('timerEnd');audio.say('발표 시간이 끝났어요.',{priority:'high'});toast('발표 시간이 끝났어요!');
    }});
    clock(timer.getState());drawOrder();$('result').scrollTop=0;
  }
  function remaining(){
    return order.filter((_,i)=>!finished.has(i)&&!(i===0&&$('exclude').checked));
  }
  function updateAgain(){
    const n=remaining().length;
    $('again').replaceChildren(icon('play'),n<2?'재경주에는 2팀 이상 필요해요':n+'팀 다시 달리기');
    $('again').disabled=n<2;
  }
  function complete(i,yes){
    if(yes)finished.add(i);else finished.delete(i);
    if(i===speaker||speaker<0){
      speaker=order.findIndex((_,j)=>!finished.has(j)&&j>i);
      if(speaker<0)speaker=order.findIndex((_,j)=>!finished.has(j));
      timer.reset();
    }
    drawOrder();
  }
  function drawOrder(){
    $('finishList').replaceChildren();
    $('finishList').classList.toggle('compact',order.length>5);
    $('finishList').style.setProperty('--rows',Math.ceil(order.length/2));
    order.forEach((r,i)=>{
      const row=node('div','','finish'+(i===speaker?' selected':''));
      const select=button('',()=>{speaker=i;finished.delete(i);timer.reset();drawOrder();});
      select.append(node('b',r.rank+'위'),node('span',r.emoji,'rank-animal'),node('span',r.name,'rank-name'));
      select.title=r.rank+'위 '+r.name;
      const box=node('input');box.type='checkbox';box.checked=finished.has(i);
      box.setAttribute('aria-label',r.name+' 발표 완료');box.onchange=()=>complete(i,box.checked);
      row.append(select,box);$('finishList').append(row);
    });
    const current=$('speaker');
    current.textContent=speaker<0?'모두 발표했어요!':order[speaker].emoji+' '+order[speaker].name;
    current.title=current.textContent;
    $('presenter').querySelectorAll('button').forEach(el=>el.disabled=speaker<0);
    const selected=$('finishList').children[speaker];
    if(selected)$('finishList').scrollTop=selected.offsetTop-$('finishList').firstChild.offsetTop;
    updateAgain();
  }
  $('done').onclick=()=>complete(speaker,true);
  $('exclude').onchange=updateAgain;
  $('again').onclick=()=>{const list=remaining();if(list.length>=2)race(list);};
  [...$('times').children].forEach((el,i)=>el.onclick=()=>i===3?timer.addSeconds(30):timer.start((i+1)*60));
  $('resetTimer').onclick=()=>timer.reset();
  $('toggleTimer').onclick=()=>{
    const state=timer.getState();
    if(state.status==='running')timer.pause();
    else if(state.status==='finished')timer.start(state.presetSec);
    else timer.resume();
  };
  $('copy').onclick=async()=>{
    const text=storage.formatResultText(order);
    try{await navigator.clipboard.writeText(text);toast('발표 순서를 복사했어요.');}
    catch{
      dialog('발표 순서 복사');const box=node('textarea');box.value=text;box.rows=10;box.readOnly=true;content.append(box);box.select();
      if(document.execCommand('copy')){modal.close();toast('발표 순서를 복사했어요.');}
    }
  };
  $('historyBtn').onclick=function history(){
    dialog('경주 기록장');
    const list=storage.getHistory();
    if(!list.length){content.append(node('p','아직 경주 기록이 없어요.'));return;}
    const row=node('div','','row');
    const download=button('CSV 내려받기',()=>{
      const url=URL.createObjectURL(new Blob([storage.exportHistoryCsv()],{type:'text/csv;charset=utf-8'}));
      const a=node('a');a.href=url;a.download='동물달리기_발표순서.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
    },'blue');
    const clear=button('전체 삭제',()=>{
      if(clear.textContent==='전체 삭제'){clear.textContent='삭제 확인';return;}
      storage.clearHistory();history();
    },'remove');
    row.append(download,clear);content.append(row);
    for(const entry of list){
      const el=node('article','','history');
      el.append(node('strong',new Date(entry.ts).toLocaleString('ko-KR')),node('p',entry.order.map(r=>r.emoji+' '+r.name).join(' → ')));content.append(el);
    }
  };
  // 버튼에 포커스가 남아 있어도 스페이스를 놓을 때 기본 클릭이 발생하지 않게 한다.
  let spaceHeld=false;
  document.addEventListener('keyup',e=>{
    if(e.code==='Space' && spaceHeld){
      e.preventDefault();
      spaceHeld=false;
    }
  });
  window.addEventListener('blur',()=>{spaceHeld=false;});
  document.addEventListener('keydown',e=>{
    if(phase==='replay'&&!modal.open){
      if(e.key==='Escape'){returnToResult();return;}
      if(e.code==='Space'&&!e.target.matches('button')){
        e.preventDefault();if(!e.repeat)setPlaying(playback.paused);return;
      }
    }
    if(modal.open||e.target.matches('input, textarea')||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.code==='KeyF'&&!e.repeat)$('full').click();
    if(e.code==='Space'&&phase==='race'){
      e.preventDefault();
      if(!spaceHeld && !e.repeat)cheer();
      spaceHeld=true;
    }
    if(e.key==='Escape'&&['race','countdown'].includes(phase))home();
  });
  function load(state){
    groups=state.groups;settings=state.settings;
    scene.setGroups(groups);drawRoster();applySettings();
  }
  load(storage.init(data=>{if(phase==='lobby')load(data);}));
})(window.AnimalRaceCore);
