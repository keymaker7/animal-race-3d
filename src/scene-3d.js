(function (core) {
  'use strict';
  const T = window.THREE;
  const TAU = Math.PI * 2, length = 46, spacing = 2.6;
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const palettes = {
    meadow: ['#47bafa','#fffcd5','#87ce53','#ed865e','#ff523b','#51ac46'],
    beach: ['#35bbfa','#fff5d7','#ffda86','#febd65','#ed4857','#16bfd8'],
    space: ['#0c113b','#723fbe','#241f52','#464685','#45faff','#d558ff'],
    snow: ['#72bafa','#f6fcff','#f5fdff','#a1d8fa','#3485ec','#8cbfea']
  };
  const fur = ['#fff7f4','#9ee549','#ffb144','#c67d44','#ff7028','#ff971d','#fffcef','#fffdf4',
    '#fffafa','#55d99a','#ffda30','#76dc45','#21365a','#ffbc79','#ffc036','#98562e',
    '#965433','#bd8045','#6ccb61','#ffc344','#a1adba','#fff4de','#773f27','#48b5ed'];

  function createScene3D(container) {
    let canvas = document.createElement('canvas');
    let renderer;
    container.append(canvas);

    let theme = 'meadow', phase = 'lobby', mode = 'auto', groups = [], snapshot, order = [];
    let width, height, side, top, bottom, yaw = 0, pitch = 0, zoom = 1;
    let last = performance.now(), time = 0, stride = 0, labels = [], bursts = [];
    let render, buildWorld, buildTeam, cue, focusIds, cut = true, resultAt = 0;
    let replaying=false, motionMs=0, clearBursts=false;
    const raceTime=()=>phase==='race'?(snapshot?.elapsedMs??0)/1000:time;
    const laneZ = i => (i - (groups.length - 1) / 2) * spacing;
    const halfTrack = () => groups.length * spacing / 2;
    const touches = new Map();
    const distance = () => {
      const [a,b] = touches.values();
      return b ? Math.hypot(a.x-b.x, a.y-b.y) : 0;
    };
    container.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, {x:e.clientX,y:e.clientY});
    });
    container.addEventListener('lostpointercapture', e => touches.delete(e.pointerId));
    container.addEventListener('pointermove', e => {
      const old = touches.get(e.pointerId);
      if (!old || phase==='podium') return;
      const prev = distance();
      touches.set(e.pointerId, {x:e.clientX,y:e.clientY});
      if (prev) zoom = clamp(zoom * prev / Math.max(1,distance()), .55, 2);
      else {
        yaw -= (e.clientX-old.x)*.008;
        pitch = clamp(pitch+(e.clientY-old.y)*.005,-.85,1.1);
      }
    });
    container.addEventListener('wheel', e => {
      if(phase==='podium')return;
      e.preventDefault();
      zoom = clamp(zoom * Math.exp(e.deltaY*.001), .55, 2);
    }, {passive:false});
    function reset() { yaw = pitch = 0; zoom = 1; }
    container.addEventListener('dblclick', reset);

    let closeUp=false, layout;
    const podiumColor=i=>['#ffaf13','#8faacd','#d8753a'][i]||'#286ad5';
    const stepHeight=i=>[1.46,1.22,1.08][i]||.98;
    const headHeight=id=>id===0?3.19:[21,8,9,14].includes(id)?2.81:2.49;

    // 화면에서 패널, 헤더, 보기 전환 막대를 빼고 남은 영역을 두 렌더러가 공유한다.
    function arrange(){
      const tools=document.getElementById('podiumTools')?.getBoundingClientRect();
      const header=document.querySelector('header')?.getBoundingClientRect();
      const visibleRect={
        left:side+8, right:width-8, top:(header?.bottom||top)+5,
        bottom:Math.min(height-bottom,tools?.height?tools.top-6:height)
      };
      const w=Math.max(1,visibleRect.right-visibleRect.left);
      const h=Math.max(1,visibleRect.bottom-visibleRect.top);
      const count=closeUp?Math.min(order.length,3):order.length;
      // 세로로 긴 휴대폰에서는 한 줄에 세 팀씩 넓게 보여 준다.
      const portrait=h>w*1.18 && count>3;
      const rows=portrait?Math.ceil(count/3):count>6?2:1,cols=Math.ceil(count/rows);
      const cell=w/cols, band=h/rows;
      const gap=clamp(cell*.052,4,14), maxWidth=Math.max(1,cell-gap);
      const stacked=cell<Math.min(Math.max(94,width*.155),260) && band>cell*1.12;
      const font=Math.min(Math.max(26,width*.031)+(count<=5?4:0),64,cell/(stacked?3.65:5.1),band/(stacked?7.4:6));
      const cx=visibleRect.left+w/2;
      labels.forEach(el=>{el.hidden=true;});
      container.style.setProperty('--tag-max',maxWidth+'px');
      container.style.setProperty('--tag-font',font+'px');
      container.classList.toggle('stacked-tags',stacked);
      const slots=order.slice(0,count).map((racer,i)=>{
        const row=Math.floor(i/cols),columns=Math.min(cols,count-row*cols);
        const x=cx+(i%cols-(columns-1)/2)*cell;
        const el=labels[racer.idx];
        el.hidden=false;el.className='runner-tag'+(i===0?' first':'');
        el.firstChild.textContent=(i+1)+'위';
        el.dataset.rank=i+1;el.dataset.effect='';
        el.lastChild.style.removeProperty('--name-size');
        return {row,x,racer,el};
      });
      // 실제 한글 글꼴의 너비로 긴 이름만 줄인다. 순위는 모든 칸에서 같은 크기를 유지한다.
      const scales=slots.map(({el})=>{
        const name=el.lastChild;
        return name.scrollWidth>name.clientWidth?(name.clientWidth-1)/name.scrollWidth:1;
      });
      slots.forEach(({el},i)=>{
        const ratio=scales[i];
        if(ratio>=1)return;
        // 긴 모둠명은 두세 줄로 나누어 작은 글자와 말줄임을 줄인다.
        if(ratio<.72){
          el.classList.add('wrap-name');
          const lines=ratio<.32?3:2;
          el.lastChild.style.setProperty('--name-size',clamp(ratio*lines*.88,.38,.8)+'em');
        }else el.lastChild.style.setProperty('--name-size',ratio+'em');
      });
      const tagH=Math.max(...slots.map(({el})=>el.offsetHeight));
      const arrow=clamp(font*.24,3,10);
      const unit=Math.max(1,Math.min(cell/3.25,(band-tagH-arrow-4)/5.2));
      const rowH=Math.min(band,unit*5.2+tagH+arrow+gap);
      const cy=visibleRect.top+(h+rows*rowH)/2-unit*.25;
      slots.forEach((slot,i)=>{
        slot.base=cy-slot.row*rowH;
        slot.foot=slot.base-stepHeight(i)*unit;
        const tag=slot.foot-(headHeight(slot.racer.ani)+.22)*unit-arrow;
        slot.el.style.transform='translate3d('+slot.x+'px,'+tag+'px,0) translate(-50%,-100%)';
      });
      layout={slots,unit,cx,cy,cell,rows,rowH,visibleRect};
    }

    // 두 렌더러에 같은 숫자를 쓴다. 획의 끝을 둥글게 하고 밝은 단상에도 남색 외곽선을 남긴다.
    const numerals=new Map();
    function numeral(rank){
      if(numerals.has(rank))return numerals.get(rank);
      const plate=document.createElement('canvas');
      plate.width=512;plate.height=256;
      const ctx=plate.getContext('2d'),text=String(rank);
      ctx.font='900 270px "Arial Rounded MT Bold", "Arial Black", "Trebuchet MS", Arial, sans-serif';
      const m=ctx.measureText(text);
      ctx.translate(256,128);
      const scale=Math.min(460/(m.actualBoundingBoxLeft+m.actualBoundingBoxRight),
        205/(m.actualBoundingBoxAscent+m.actualBoundingBoxDescent));
      ctx.scale(scale,scale);
      const x=(m.actualBoundingBoxLeft-m.actualBoundingBoxRight)/2;
      const y=(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2;
      ctx.lineJoin='round';ctx.strokeStyle='#102654';ctx.lineWidth=27;
      ctx.strokeText(text,x,y);
      ctx.strokeStyle=ctx.fillStyle='#fff';ctx.lineWidth=8;
      ctx.strokeText(text,x,y);ctx.fillText(text,x,y);
      numerals.set(rank,plate);
      return plate;
    }

    // 시상식 전용 조명과 관중석 배경은 크기가 변할 때만 그린다.
    function awardsBackdrop(ctx,w,h) {
      const bg=ctx.createLinearGradient(0,0,0,h);
      bg.addColorStop(0,'#10275f');bg.addColorStop(.56,'#2e7fc9');
      bg.addColorStop(.8,'#17489a');bg.addColorStop(1,'#102564');
      ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
      const glow=ctx.createRadialGradient(w*.6,h*.52,0,w*.6,h*.52,w*.52);
      glow.addColorStop(0,'#70eeff83');glow.addColorStop(1,'#327df400');
      ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
      for(let i=0;i<140;i++){
        const x=w*((i*67)%143)/143, y=h*(.04+.62*((i*31)%137)/137);
        ctx.fillStyle=i%4?'#ceeaff66':'#ffe784';
        ctx.fillRect(x,y,i%3+1,i%3+1);
      }
      for(const s of [-1,1]){
        ctx.save();
        ctx.translate(w*(s===1?.91:.09),h*.055);ctx.rotate(s*.44);
        const beam=ctx.createLinearGradient(0,0,0,h*.83);
        beam.addColorStop(0,'#d7f7ff50');beam.addColorStop(1,'#cdfaff00');
        ctx.fillStyle=beam;ctx.beginPath();ctx.moveTo(-w*.045,0);ctx.lineTo(w*.045,0);
        ctx.lineTo(w*.19,h*.87);ctx.lineTo(-w*.19,h*.87);ctx.fill();
        ctx.shadowColor='#dcfbff';ctx.shadowBlur=17;ctx.fillStyle='#e7fdff';
        for(let j=0;j<16;j++)ctx.fillRect((j%8-4)*w*.012,Math.floor(j/8)*h*.015,w*.009,h*.01);
        ctx.restore();
      }
      for(let i=0;i<6;i++){
        ctx.strokeStyle=i===0?'#54ceff':'#aadfff27';
        ctx.lineWidth=i===0?4:2;
        ctx.beginPath();ctx.ellipse(w*.5,h*1.32,w*(.9-i*.065),h*(.63-i*.043),0,0,TAU);ctx.stroke();
      }
    }

    function placeLabels(project) {
      const occupied = [];
      labels.forEach((el,i) => {
        const r = snapshot?.racers[i];
        const point = project(i);
        const rank = r?.liveRank;
        const show = point && point.x > side+5 && point.x < width-5 && point.y > top-22 && point.y < height-bottom+15;
        el.hidden = !show;
        if (!show) return;
        const badge = el.firstChild;
        const text = rank ? rank+'위' : '';
        if (badge.textContent !== text) badge.textContent = text;
        el.classList.toggle('first', rank === 1);
        const wide=phase==='race' && mode==='wide' && (width-side)/height>=.86 && !yaw;
        el.classList.toggle('small', wide || groups.length > 7 || width < 660);
        el.classList.toggle('beside',wide);
        const w = el.offsetWidth, h = el.offsetHeight;
        const x = clamp(point.x-(wide?w/2+24:0), side+w/2+3, width-w/2-3);
        // 전체 조망에서는 레인 순서대로 아래쪽으로 밀고, 다른 각도에서는 머리 위로 올린다.
        let y = clamp(point.y+(wide?h*.52:0),top+h,height-bottom-2);
        let hit;
        while ((hit=occupied.find(p=>Math.abs(p.x-x)<(p.w+w)/2+3 && y>p.y-p.h-3 && y-h<p.y+3))){
          y=wide?hit.y+h+4:hit.y-hit.h-4;
        }
        if(y<top+h-1||y>height-bottom){el.hidden=true;return;}
        occupied.push({x,y,w,h});
        el.style.transform = 'translate3d('+Math.round(x-w/2)+'px,'+Math.round(y-h)+'px,0)';
        el.dataset.effect = ['rest','sleep'].includes(r?.activeEffect) ? 'Zzz' : '';
      });
    }

    function measure() {
      width = container.clientWidth; height = container.clientHeight;
      const racing = phase==='race'||phase==='countdown';
      const rect = document.querySelector(racing?'.board':'[data-view="'+phase+'"]:not([hidden])')?.getBoundingClientRect();
      const mobile = matchMedia('(max-width: 760px) and (orientation: portrait)').matches;
      side = !mobile && rect ? rect.right + 12 : 0;
      top = mobile ? (racing ? 174 : 58) : 76;
      bottom = mobile && racing ? 126 : mobile && rect ? height-rect.top+(phase==='lobby'?62:0) : phase === 'lobby' ? 112 : 86;
      if(racing){
        const bar=document.getElementById('transport')?.getBoundingClientRect();
        const ticker=document.getElementById('ticker')?.getBoundingClientRect();
        if(replaying&&bar?.height)bottom=height-bar.top+8;
        top=Math.max(top,(ticker?.bottom??0)+6,mobile?(rect?.bottom??0)+4:0);
      }
      if(phase==='podium'){
        bottom=mobile && rect?.height ? height-rect.top : 0;
        if(!rect?.width)side=0;
        arrange();
      }
      cut = true;
    }

    // 모든 동물은 공통 골격을 쓰고 종마다 얼굴과 부속 기관을 별도로 조립한다.
    function initThree(gl) {
      renderer = new T.WebGLRenderer({canvas, context:gl, antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio, 1.65));
      renderer.outputColorSpace = T.SRGBColorSpace;
      const scene = new T.Scene(), camera = new T.PerspectiveCamera(38,1,.1,220);
      const hemi = new T.HemisphereLight(0xfffaff,0xffdfbf,1.82);
      const sun = new T.DirectionalLight(0xfff3db,2.15);
      sun.position.set(6,10,-5);
      scene.add(hemi,sun);
      const rounded = new T.BoxGeometry(1,1,1,4,4,4);
      const pos = rounded.attributes.position;
      const v = new T.Vector3(), k = new T.Vector3();
      for (let i=0;i<pos.count;i++) {
        v.fromBufferAttribute(pos,i);
        k.copy(v).clampScalar(-.29,.29);
        v.sub(k).setLength(.21).add(k);
        pos.setXYZ(i,v.x,v.y,v.z);
      }
      rounded.computeVertexNormals();
      const land = new T.SphereGeometry(.5,10,7), ball = new T.SphereGeometry(.5,16,12), cube = new T.BoxGeometry(),
        cone = new T.ConeGeometry(.5,1,9), tube = new T.CylinderGeometry(.5,.5,1,18),
        jewel = new T.IcosahedronGeometry(.5,0), ring = new T.TorusGeometry(.45,.055,8,32);
      const paint = new T.MeshLambertMaterial();
      const shade=new T.MeshBasicMaterial({transparent:true,opacity:.27,depthWrite:false});
      const flat = new T.MeshBasicMaterial();
      const part = (parent,geo,color,x,y,z,w,h=w,d=w,lit=true) => {
        const mesh = new T.Object3D();
        mesh.userData = {geo,color:new T.Color(color),lit};
        mesh.position.set(x,y,z); mesh.scale.set(w,h,d);
        parent.add(mesh);
        return mesh;
      };
      const group = (parent,x=0,y=0,z=0) => {
        const node = new T.Group();
        node.position.set(x,y,z); parent.add(node); return node;
      };
      // 동일한 기하를 묶어 관중과 캐릭터의 부품 수가 늘어도 그리기 호출 수를 제한한다.
      function batch(root,dynamic=false) {
        const bins = new Map();
        root.traverse(obj => {
          const {geo,lit} = obj.userData;
          if (!geo) return;
          const key = geo.uuid+lit+!!obj.userData.shadow;
          if (!bins.has(key)) bins.set(key,[]);
          bins.get(key).push(obj);
        });
        const meshes = [...bins.values()].map(items => {
          const {geo,lit} = items[0].userData;
          const mesh = new T.InstancedMesh(geo,items[0].userData.shadow?shade:lit?paint:flat,items.length);
          mesh.frustumCulled = false;
          if (dynamic) mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
          items.forEach((item,i)=>mesh.setColorAt(i,item.userData.color));
          scene.add(mesh);
          return {mesh,items};
        });
        function update() {
          root.updateMatrixWorld();
          for (const {mesh,items} of meshes) {
            items.forEach((item,i)=>mesh.setMatrixAt(i,item.matrixWorld));
            mesh.instanceMatrix.needsUpdate = true;
          }
        }
        update();
        return {update, moveTo(target){for(const {mesh} of meshes)target.add(mesh);},
          dispose(){for(const {mesh} of meshes){mesh.removeFromParent();mesh.dispose();}}};
      }
      const dark = '#302036', cream = '#fff8df', pink = '#ff96aa';
      function animal(parent,id) {
        const root = group(parent), body = group(root), skull = group(body,.49,1.27,0);
        const c = fur[id], is = (...ids)=>ids.includes(id);
        const eyeColor = '#221527', legs=[], wings=[];
        const muzzle = is(3,4,7,13,14,15,16,17,19,20,21);
        const torso = part(body,ball,c,-.24,.82,0,1.52,1.13,1.23);
        const tail = group(body,-.86,.88,0);
        if (is(1)) {
          part(body,ball,'#356c42',-.24,1.12,0,1.72,1.07,1.51);
          for(let i=0;i<6;i++) part(body,jewel,'#71ae3f',-.26+.51*Math.cos(i*TAU/6),1.45,.42*Math.sin(i*TAU/6),.58,.34,.52);
          part(body,ball,'#ffff99',-.21,.77,0,1.7,.5,1.45);
          skull.position.y = 1.04;
        }
        if(is(12,23)) {torso.scale.y=1.4;part(body,ball,cream,.08,.82,0,1.28,1.23,1.09);}
        if(is(21)) {skull.position.y=1.64;part(body,ball,c,.37,1.23,0,.83,1.4,.83);}
        if(is(14)) for(let i=0;i<12;i++) part(skull,ball,'#ac4b24',-.12,.67*Math.cos(i*TAU/12),.68*Math.sin(i*TAU/12),.8,.64,.64);
        if(is(23)){
          for(const sign of [-1,1])part(body,ball,c,-1.87,1.16,sign*.23,.64,.17,.42).rotation.y=sign*.44;
        }
        if(is(9,18,23)) {
          part(body,cone,c,-1.22,.87,0,.85,1.72,.95).rotation.z=1.25;
          for(let i=0;i<4;i++) part(body,cone,is(23)?c:'#ffaf32',-.98+i*.32,1.35+i*.08,0,.4,.56,.33);
        }
        if(is(4,2,3,5,15,16,19,8,14)) {
          part(tail,ball,is(8)?'#cd8cff':c,-.31,.25,0,1.2,is(4)?.64:.34,is(4)?.64:.34).rotation.z=-.7;
          part(tail,ball,is(14)?'#a74a1f':cream,-.71,.59,0,.45,.41,.37);
        } else part(tail,ball,c,-.17,.12,0,.49);
        const face = part(skull,is(18,17,7,21)?rounded:ball,is(22)?cream:c,0,0,0,1.48,1.4,1.6);
        if (is(1,10,23)) face.scale.multiplyScalar(.9);
        if (is(8,9)) {
          part(skull,cone,'#ffc642',.15,.88,0,.33,.78,.33).rotation.z=-.24;
          for(let i=0;i<4;i++) part(skull,ball,['#ff789f','#f0a1ff','#73caef','#aa86ff'][i],-.22-i*.14,.65-i*.21,0,.55);
        }
        if (is(5)) for(let i=-1;i<=1;i++) part(skull,rounded,dark,.41,.51,i*.21,.33,.3,.104).rotation.z=.3;
        if (is(10)) for(let i=0;i<3;i++)part(skull,ball,'#ff7734',-.2+i*.16,.64,0,.24,.4,.26);
        for (const sign of [-1,1]) {
          const side = sign*.48;
          if (is(0)) {
            const ear=group(skull,-.07,.52,sign*.32);ear.rotation.x=sign*.19;ear.rotation.z=.15;
            part(ear,ball,c,0,.42,0,.41,1.24,.42);
            part(ear,ball,pink,.115,.45,0,.25,.96,.26);
          } else if (is(2,4,8,9,19,21)) {
            part(skull,cone,is(4)?dark:c,0,.65,side,.63,.83,.6).rotation.x=sign*.28;
            part(skull,cone,is(4)?'#ffad71':pink,.14,.64,side,.4,.48,.36).rotation.x=sign*.28;
          } else if (is(3)) {
            part(skull,ball,'#763b27',-.08,.03,sign*.75,.61,1.12,.43).rotation.x=-sign*.28;
          } else if (is(11)) {
            part(skull,ball,c,.21,.46,side,.64,.71,.64);
          } else if (!is(1,10,12,18,22,23)) {
            const ear = is(6,7)?dark:c, size=is(20,15)?.74:is(17)?.33:.51;
            part(skull,ball,ear,-.04,.47,sign*.6,.41,size,size);
            if(!is(6,7,17))part(skull,ball,is(20)?cream:pink,.07,.47,sign*.61,.26,size*.64,size*.64);
          }
          if(is(7,9)) part(skull,cone,'#ffd777',-.04,.76,sign*.41,.3,.51,.28).rotation.x=sign*.34;
          if(is(6,7,12,15)) part(skull,ball,is(6)?dark:cream,.49,.09,sign*.34,.54,.79,.67).rotation.x=sign*.37;
          if(is(19,5,7)) for(let j=0;j<3;j++)part(body,ball,dark,-.65+.33*j,1.04,sign*.51,.15,is(5)?.56:.21,.16);
          if(is(2,5,19))for(let j=0;j<2;j++)part(skull,rounded,'#a45331',.47,-.14+j*.13,sign*.61,.28,.045,.28).rotation.y=-sign*.65;
          if(is(18)){
            part(skull,cone,cream,.82,-.36,sign*.32,.16,.23,.18).rotation.z=Math.PI;
            part(body,cone,'#ffd450',-.74,1.23,sign*.29,.28,.58,.33);
          }
          const eyeY=is(11)?.49:.095, eyeX=is(11)?.51:is(1,10,23)?.60:.69;
          part(skull,ball,eyeColor,eyeX,eyeY,sign*.314,.176,.252,.195);
          part(skull,ball,'#ffffff',eyeX+.071,eyeY+.056,sign*.314-.022,.064,.071,.068,false);
          part(skull,ball,'#ff9389',eyeX-.113,eyeY-.19,sign*.472,.137,.098,.186);
          if(is(8,9,10,12,22,23)) {
            const wing=group(body,-.13,1.06,sign*.49);wings.push(wing);
            part(wing,ball,is(8)?'#a6e4ff':c,-.28,-.06,sign*.24,1.02,.29,.54).rotation.z=-.31;
            if(is(8,22))for(let j=0;j<3;j++)part(wing,ball,cream,-.39,.03,sign*(.36+j*.18),.84-j*.13,.19,.3);
          }
          for(const x of [-.59,.32]){
            const leg=group(body,x,.68,sign*.38);
            legs.push(leg);
            part(leg,rounded,c,0,-.21,0,.38,.62,.37);
            part(leg,ball,is(7,8,6)?dark:is(10,12,22)?'#ffad20':is(1,11,18)?c:cream,.04,-.49,0,.52,.34,.43);
          }
        }
        if(is(10,12,22))part(skull,cone,'#ff9822',.8,-.08,0,.4,.5,.51).rotation.z=-Math.PI/2;
        else if(is(7,17,18,23,8,9,21)) {
          part(skull,ball,is(7,8)?'#ffb1b8':is(17)?'#814a32':is(23)?c:cream,.7,-.19,0,is(23)?.89:.54,.53,.86);
          for(const s of [-1,1])part(skull,ball,dark,.957,-.16,s*.15,.061,.077,.062);
        } else if (!is(1,11)) {
          if(muzzle || is(0,2,5,6))for(const s of [-1,1])part(skull,ball,cream,.682,-.169,s*.125,.31,.31,.35);
          part(skull,ball,is(0,2,13)?'#f27285':dark,.831,is(20)?-.06:-.084,0,.14,is(20)?.42:.137,is(20)?.29:.2);
        }
        const jet = group(body,-.73,.74);
        for(let j=0;j<5;j++) part(jet,cone,j%2?'#fff67a':'#ff6937',-1.1,.08*Math.sin(j),.21*(j-2),.28,1.5+j%3*.5,.28,false).rotation.z=1.57;
        for(const s of [-1,1])part(jet,cube,'#fffdb0',-1,0,s*.76,.028,.035,2.9,false).rotation.y=1.57;
        part(root,ball,'#7a311d',.16,.031,.1,2.86,.01,1.78).userData.shadow=true;
        const shadow = part(root,ball,'#562432',0,.039,0,2.4,.01,1.44);
        shadow.userData.shadow=true;
        return { root,body,skull,tail,legs,wings,jet,shadow,baseY:skull.position.y,head:headHeight(id) };
      }

      let world, team, models, podium, stands, water, weather, signs=[], fireworks=[];
      const awards=new T.Scene(), frontCamera=new T.OrthographicCamera();
      const backdrop=document.createElement('canvas');
      backdrop.width=1600;backdrop.height=900;
      awardsBackdrop(backdrop.getContext('2d'),1600,900);
      awards.background=new T.CanvasTexture(backdrop);
      awards.background.colorSpace=T.SRGBColorSpace;
      awards.add(hemi.clone(),sun.clone());
      const tilt=.14,center=length+3;
      frontCamera.position.set(center+60,60*Math.tan(tilt),0);
      frontCamera.lookAt(center,0,0);
      frontCamera.updateMatrixWorld();
      const plates=[];
      let fitted;
      function fitAwards(){
        if(fitted===layout)return;
        fitted=layout;
        const {cx,cy,unit,slots}=layout;
        Object.assign(frontCamera,{left:-cx/unit,right:(width-cx)/unit,top:cy/unit,bottom:(cy-height)/unit});
        frontCamera.updateProjectionMatrix();
        for(const m of models)m.root.scale.setScalar(0);
        stands.forEach((stand,i)=>{
          const slot=slots[i];
          stand.scale.setScalar(slot?1:0);
          plates[i].visible=!!slot;
          if(!slot)return;
          const dx=-slot.row*3.6;
          const y=(cy-slot.base)/unit/Math.cos(tilt)+dx*Math.tan(tilt);
          stand.position.set(dx,y,(cx-slot.x)/unit);
          plates[i].position.set(center+dx+1.19,y+stepHeight(i)*.5,stand.position.z);
          const m=models[slot.racer.idx];
          m.root.scale.setScalar(1);
          m.root.position.set(center+dx,y+stepHeight(i)+.07,stand.position.z);
        });
      }
      function sign(parent,text,x,y,z,w,h,bg,rot=0) {
        const map=document.createElement('canvas');
        map.width=768;map.height=192;
        const ctx=map.getContext('2d');
        ctx.fillStyle=bg;ctx.fillRect(0,0,768,192);
        ctx.fillStyle='white';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.font='italic 1000 141px Arial';ctx.fillText(text,380,107);
        const tex=new T.CanvasTexture(map);tex.colorSpace=T.SRGBColorSpace;
        const label=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:tex}));
        label.position.set(x,y,z);label.rotation.y=rot;parent.add(label);signs.push(label);
      }
      function removeMesh(mesh) {
        if(!mesh)return;
        mesh.removeFromParent();mesh.geometry.dispose();mesh.material.map?.dispose();mesh.material.dispose();
      }
      function points(count,size,color) {
        const geo=new T.BufferGeometry();
        geo.setAttribute('position',new T.Float32BufferAttribute(new Float32Array(count*3),3));
        const cloud=new T.Points(geo,new T.PointsMaterial({size,color,transparent:true,depthWrite:false}));
        cloud.frustumCulled=false;scene.add(cloud);return cloud;
      }
      const waveTime = { value:0 }, shore = { value:0 };
      buildWorld = () => {
        world?.dispose();removeMesh(water);removeMesh(weather);signs.forEach(removeMesh);
        signs=[];water=weather=null;
        const env=new T.Group(), edge=halfTrack();
        const [sky,haze,ground,track,accent]=palettes[theme];
        const space=theme==='space',beach=theme==='beach',snow=theme==='snow';
        const bg=document.createElement('canvas');bg.width=8;bg.height=512;
        const ctx=bg.getContext('2d'), gradient=ctx.createLinearGradient(0,0,0,380);
        gradient.addColorStop(0,sky);gradient.addColorStop(.78,haze);ctx.fillStyle=gradient;ctx.fillRect(0,0,8,512);
        scene.background?.dispose();scene.background=new T.CanvasTexture(bg);
        scene.background.colorSpace=T.SRGBColorSpace;
        scene.fog=new T.FogExp2(haze,space?.008:.013);
        hemi.intensity=space?1.55:1.8;
        sun.color.set(space?'#c5d6ff':'#fff3df');
        const box=(...args)=>part(env,cube,...args);
        const orb=(...args)=>part(env,land,...args);
        const white=space?'#94e9ff':'#fffbe7';
        const flags=[accent,'#ffcc28','#1fbcac','#4386ff','#ff6894'];
        let seed=741;
        const rand=()=>((seed=seed*16807%2147483647)/2147483647);
        if(!space)box(ground,19,-.33,0,165,.4,148);
        if (beach) {
          // 정점 셰이더에서 물결을 만들고 면의 법선은 평면 음영으로 계산한다.
          shore.value=edge+2.7;
          const ocean=new T.MeshPhongMaterial({color:0x16cde2,flatShading:true,shininess:100});
          ocean.onBeforeCompile=shader=>{
            shader.uniforms.waveTime=waveTime;
            shader.uniforms.shore=shore;
            shader.vertexShader='uniform float waveTime, shore;\n'+shader.vertexShader.replace(
              '#include <begin_vertex>',`
              #include <begin_vertex>
              bool inland = abs(position.y) < shore && position.x > -15.0 && position.x < 50.0;
              transformed.z = inland ? -0.6 :
                sin(position.x * 0.72 + waveTime * 1.7) * 0.24 +
                cos(position.y * 0.96 + waveTime) * 0.18;`);
          };
          water=new T.Mesh(new T.PlaneGeometry(145,100,72,50),ocean);
          water.rotation.x=-Math.PI/2;water.position.set(7,.05,0);scene.add(water);
        }
        box(ground,23,-.35,0,65,.68,edge*2+6);
        box(track,23,-.12,0,63,.24,edge*2);
        for(let i=0;i<=groups.length;i++) {
          const z=spacing*i-edge;
          box(white,23,.005,z,63,.012,.073,!space);
          if(i===groups.length)continue;
          for(let j=0;j<11;j++)box(white,3+j*4,.01,z+.18,.064,.017,.32);
          for(const s of [-1,1])box(white,-.83,.017,z+1.3+s*.33,.142,.012,.89).rotation.y=s*.68;
        }
        for(let j=0;j<groups.length*6;j++)for(let i=0;i<3;i++)
          box((i+j)%2?'#232746':'#ffffff',length+.433*i,.016,-edge+(j+.5)*spacing/6,.435,.019,spacing/6);
        box(white,1.39,.014,0,.18,.02,2*edge);
        for(const side of [-1,1]){
          const z=side*(edge+.3);
          for(let i=0;i<48;i++)box(i%2?white:accent,i*1.3-7.7,.049,z,1.3,.16,.55,!space);
          for(let i=0;i<17;i++){
            const x=-7+i*3.8;
            box(snow?'#b7ebff':white,x,.51,z+side*.84,.16,1.28,.18);
            if(i%2===0 && (side<0 || i===0 || i===16)) {
              box(white,x,1.91,z+side*.84,.066,3.2,.066);
              part(env,cube,flags[i%5],x+.54,3.12,z+side*.84,1.1,.73,.06,false).rotation.z=.07;
            }
          }
          for(const y of [.47,.93])box(space?accent:white,23,y,z+side*.84,62,.125,.12,false);
          for(let row=0;row<4;row++){
            const y=.45+row*.63,sz=z+side*(4+row*1.1);
            box(space?'#32306d':row%2?'#4b87c2':'#2866ad',23,y/2,sz,33,y,1.2);
            for(let j=0;j<43;j++){
              const x=7+j*.76, color=flags[Math.floor(rand()*flags.length)];
              part(env,cube,color,x,y+.32,sz,.57,.68,.6);
              orb(j%2?'#ffce8d':'#ffe4b1',x,y+.81,sz,.5);
              orb(color,x,y+1,sz,.55,.25,.56);
            }
          }
          for(let i=0;i<10;i++){
            const x=-8+i*7.1,tz=z+side*(9+rand()*4);
            if(space) {
              part(env,ring,flags[i%5],x,4,tz,3,3,3,false);
              box(accent,x,1.6,tz,.11,4,.11,false);
            } else if(beach){
              part(env,tube,'#ad6531',x,2.3,tz, .45,5,.45).rotation.z=.12;
              for(let a=0;a<7;a++){
                const leaf=group(env,x-.3,4.65,tz);leaf.rotation.y=a*TAU/7;
                part(leaf,ball,a%2?'#61c339':'#23ad67',1.13,0,0,3,.28,1.06).rotation.z=-.26;
              }
              if(i%2===0){
                part(env,tube,white,x+2,1.45,tz-3*side,.1,3,.1);
                part(env,cone,flags[i%5],x+2,2.85,tz-3*side,4,1.1,4);
              }
            } else {
              tree(x,tz,1+rand()*.65);
              for(let j=0;j<6;j++)orb(flags[j%5],x+j*.71,.18,z+side*(1.36+rand()),.21);
            }
          }
        }
        function tree(x,z,s) {
          part(env,land,'#205532',x,-.115,z,3*s,.016,2*s).userData.shadow=true;
          part(env,tube,'#95552b',x,1.27*s,z,.51*s,2.8*s,.5*s);
          for(let i=0;i<3;i++){
            if(snow)part(env,cone,i===2?white:'#74bebe',x,(2.3+i)*s,z,(3.1-i*.6)*s,2.6*s,(3.1-i*.6)*s);
            else orb(['#48a947','#75c941','#a1da39'][i],x+(.49-i*.49)*s,(2.64+i*.62)*s,z,2.7*s,2.84*s,2.84*s);
          }
        }
        for(let i=0;i<32;i++) {
          const a=TAU*i/32,x=21+Math.cos(a)*55,z=Math.sin(a)*43,h=6+rand()*13;
          if(!space){
            if(snow){
              part(env,cone,'#7eafd7',x,4,z,23,h*1.85,23);
              part(env,cone,white,x,4+h*.63,z,7.6,h*.61,7.6);
            } else orb(beach?'#45b596':i%2?'#82cb50':'#44b583',x,-2,z,20,h*1.54,20);
            if(i%2===0)for(let j=-1;j<=1;j++)orb('#fffefa',x+j*3,11+h*.33-Math.abs(j),z,7,4.4,6,false);
          }
          if(i<14&&!space&&!beach)tree(-9-rand()*8,(i-6.5)*3,.6+rand()*.52);
        }
        if(space||snow){
          weather=points(space?1900:1100,space?.139:.115,0xffffff);
          const p=weather.geometry.attributes.position;
          for(let i=0;i<p.count;i++)p.setXYZ(i,rand()*115-35,rand()*38-(space?9:0),rand()*84-42);
          if(snow)weather.userData.startY=Float32Array.from({length:p.count},(_,i)=>p.getY(i));
          if(space){
            for(const [x,y,z,d] of [[-19,9,-14,10],[57,12,-24,14],[10,10,31,9]]) {
              orb('#ffa265',x,y,z,d);
              const rings=part(env,ring,'#ffe4a3',x,y,z,d*1.73,d*1.73,d*.65,false);
              rings.rotation.set(1.25,.2,-.4);
            }
          }
        }
        if(!space&&!beach)for(let i=0;i<70;i++){
          const x=-6-rand()*5,z=(rand()-.5)*42;
          orb(snow?white:i%2?'#51bb4a':'#96d434',x,.14,z,1.6+rand(),.68+rand(),1.5);
          for(let j=0;j<3;j++)orb(i%2?'#ffdb29':white,x+.8,.61+rand()*.23,z+j*.29,.21);
        }
        // 출발 아치와 결승선은 앞뒤에서 모두 읽을 수 있다.
        for(const finish of [false,true]){
          const x=finish?length+1:-4.6,y=4.45+edge*.058;
          const color=finish?'#213c69':accent;
          for(const s of [-1,1]){
            const z=s*(edge+.57);
            part(env,rounded,color,x,y/2,z,1.08,y+.4,1);
            for(let j=0;j<3;j++)box(white,x,1+j*.54,z,1.12,.21,1.03);
            part(env,ball,'#ffd738',x,y+.82,z,.68);
            sign(scene,finish?'FINISH':'START',x+s*.58,y,0,5.1,1.19,color,s*Math.PI/2);
          }
          part(env,rounded,color,x,y,0,1.1,1.58,edge*2+2.4);
          for(let i=0;i<Math.floor((edge-2.6)/.42);i++)for(const s of [-1,1])for(let j=0;j<3;j++)
            box((i+j)%2?white:'#223054',x,y+.4-j*.4,s*(2.85+i*.42),1.13,.4,.42);
        }
        for(let i=0;i<21;i++){
          const z=(i-10)*(edge+5)/10;
          part(env,cone,flags[i%5],-7,7.63+.008*z*z,z,.81,.99,.26,false).rotation.x=Math.PI;
        }
        world=batch(env);
      };

      buildTeam = () => {
        team?.dispose();
        const actors=new T.Group();
        models=groups.map(g=>animal(actors,g.ani));
        podium=group(actors,length+3,0,0);
        // 같은 순위 좌표에 금·은·동 단상과 두 자리까지 표시하는 번호 발판을 조립한다.
        plates.forEach(removeMesh);
        plates.length=0;
        stands=groups.map((_,i)=>{
          const stand=group(podium),h=stepHeight(i);
          part(stand,rounded,podiumColor(i),0,h/2,0,2.34,h,3.04);
          part(stand,rounded,i<3?'#fff9df':'#d5faff',0,h,0,2.4,.14,3.1);
          part(stand,rounded,'#153475',0,.025,0,2.31,.12,2.94);
          const map=new T.CanvasTexture(numeral(i+1));
          map.colorSpace=T.SRGBColorSpace;
          const face=new T.Mesh(new T.PlaneGeometry(h*1.76,h*.88),
            new T.MeshBasicMaterial({map,transparent:true,depthWrite:false,toneMapped:false}));
          face.rotation.y=Math.PI/2;
          awards.add(face);plates.push(face);
          return stand;
        });
        fitted=null;
        team=batch(actors,true);
      };


      const eye=new T.Vector3(),look=new T.Vector3(),aim=new T.Vector3();
      function frameCamera(dt) {
        const aspect=(width-side)/height, vertical=height/Math.max(120,height-top-bottom);
        const portrait=aspect<.86;
        const lead=snapshot?.leader, p=lead?.progress||0;
        const auto=mode==='auto' && phase==='race';
        const shot=auto ? cue : null;
        const front=snapshot?.racers[focusIds?.[0]] ?? lead;
        const focus=front?.idx ?? 0;
        const winner=phase==='podium'||shot==='podium',lobby=phase==='lobby',count=phase==='countdown';
        const radius=halfTrack(), fit=Math.max(9*vertical,(radius+.35)*3.32/aspect,radius*1.8);
        let x=0,y=1.15,z=0,az=.46,el=.31,dist=fit;
        if(winner){
          x=length+3;y=1.95;az=.09*Math.sin(time*.44);el=.18;dist=Math.max(10*vertical,14/aspect);
        } else if(lobby) {
          az=.42+Math.sin(time*.32)*.084;el=.225;y=1.91;z=radius*.112;dist=fit*1.037;
        } else if(count) {
          az=.6+Math.sin(time*1.25)*.23;el=.4;dist=fit*1.1;
        } else if(mode==='wide') {
          x=length*.5;az=portrait?Math.PI:Math.PI/2;el=portrait?1.27:.91;
          dist=portrait?Math.max(85*vertical,fit+12):Math.max(28+radius*1.6,82/aspect+radius);
        } else if(mode==='finish') {
          x=length-(1-p)*7;az=1.03;el=.45;dist=Math.max(fit, (1-p)*42);
        } else if(mode==='chase') {
          x=length*p+(portrait?.65:2);z=laneZ(focus);az=2.73;el=.33;dist=Math.max(10,7/aspect,8*vertical);
        } else {
          // 디렉터가 없을 때만 진행률로 컷을 선택한다. 수동 카메라는 위에서 우선 처리한다.
          const fallbackShot = snapshot?.photoFinishActive || p>.94 ? 'photo_finish'
            : p<.08 ? 'start_sweep' : p>.28 && p<.78 ? 'leader_chase' : 'wide_pack';
          const progress=front?.progress ?? p;
          switch(shot || fallbackShot){
            case 'start_sweep': {
              const sweep=clamp(p/.08,0,1);
              x=length*p;z=radius*.15*(1-sweep);
              az=.47+.47*sweep;el=.34+.14*sweep;dist=fit*(1.12+.18*sweep);
              break;
            }
            case 'duel_focus': {
              // 선두 두 팀의 순위가 바뀌어도 두 주자의 중점은 흔들리지 않는다.
              const rival=snapshot.racers[focusIds?.[1]] ?? snapshot.racers.find(r=>r.liveRank===2) ?? front;
              const dx=(progress-rival.progress)*length, dz=laneZ(focus)-laneZ(rival.idx);
              x=length*progress-dx/2;z=laneZ(focus)-dz/2;
              az=.78;el=.39;
              const span=Math.abs(dx*Math.sin(az)-dz*Math.cos(az));
              dist=Math.max(9*vertical,(span+3.4)*1.58/aspect+Math.hypot(dx,dz)*.47);
              break;
            }
            case 'leader_chase':
              x=length*progress+1.15;z=laneZ(focus);az=2.46;el=.4;
              dist=Math.max(11*vertical,7/aspect);
              break;
            case 'photo_finish':
              x=length*progress;z=laneZ(focus);az=1.16;el=.39;
              dist=Math.max(10,Math.min(fit*.8,18)/Math.min(1,aspect*1.55));
              break;
            case 'wide_pack':
            default: {
              const back=snapshot?.racers.find(r=>r.liveRank===groups.length);
              const gap=(p-(back?.progress??p))*length;
              x=length*p-gap/2;az=.84;el=.5;dist=fit*1.28+gap*.85;
              break;
            }
          }
        }
        az+=yaw;el=clamp(el+pitch,.055,1.5);dist*=zoom;
        // 세로 화면은 화각을 넓혀 먼 곳까지 카메라를 뒤로 빼지 않아도 전체가 보인다.
        const scale=portrait && (winner || lobby || mode!=='wide') ? Math.max(.55,Math.min(1,19/dist)) : 1;
        camera.fov=2*Math.atan(Math.tan(19*Math.PI/180)/scale)*180/Math.PI;
        dist*=scale;
        const blend=cut?1:1-Math.exp(-dt*(lobby?5:8));
        aim.set(x,y,z);look.lerp(aim,blend);
        eye.set(Math.cos(az)*Math.cos(el),Math.sin(el),Math.sin(az)*Math.cos(el)).multiplyScalar(dist).add(aim);
        camera.position.lerp(eye,blend);camera.lookAt(look);camera.updateMatrixWorld();
        // 세로 화면과 넓은 조망에서 카메라 주변의 산과 나무가 주자를 가리지 않게 한다.
        const depth=camera.position.distanceTo(look);
        const margin=winner?6:mode==='wide'&&!lobby?34:radius*Math.abs(Math.sin(az))+6;
        const floorDist=camera.position.y/Math.max(.1,Math.sin(el)+Math.cos(el)*Math.tan(camera.fov*Math.PI/360)*(1+(top-bottom)/height));
        camera.near=Math.max(.1,Math.min(depth-margin,floorDist*.89));
        camera.far=depth+176;
        scene.fog.density=(theme==='space'?.008:.013)*Math.min(1,19/depth);
        camera.setViewOffset(width,height,-side/2,(bottom-top)/2,width,height);
        cut=false;
      }
      function fire() {
        const cloud=points(82,.165,['#ffeb35','#ff507b','#34ffeb','#fff8df'][Math.floor(Math.random()*4)]);
        if(phase==='podium'){
          awards.add(cloud);
          cloud.material.size=clamp(layout.unit*.066,2,7);
        }
        const origin=new T.Vector3((phase==='podium'?length+3:(snapshot?.overallProgress||0)*length)-2,
          2.3+Math.random()*2,(Math.random()-.5)*Math.min(12,groups.length*3));
        if(phase==='podium'){
          origin.x=center-10;
          origin.y=(layout.cy-layout.visibleRect.top)/layout.unit*(.28+Math.random()*.46);
          origin.z=(Math.random()-.5)*(layout.visibleRect.right-layout.visibleRect.left)/layout.unit;
        }
        const speed=Array.from({length:82},()=>new T.Vector3().randomDirection().multiplyScalar(2+Math.random()*5));
        fireworks.push({cloud,origin,speed,born:raceTime()});
        if(fireworks.length>12)removeMesh(fireworks.shift().cloud);
      }
      // 시상대 양옆에서 튀어 오른 색종이가 회전하면서 떨어진다.
      const confetti=new T.InstancedMesh(cube,flat,144);
      const strip=new T.Object3D();
      confetti.frustumCulled=false;
      awards.add(confetti);
      const pieces=Array.from({length:144},(_,i)=>{
        confetti.setColorAt(i,new T.Color(['#ff4471','#ffd729','#46ffe1','#479aff','#b864ff'][i%5]));
        return {phase:Math.random()*2,dx:Math.random()*4-2,dz:Math.random()*9-4.5,spin:Math.random()*6};
      });
      function celebrate(age){
        confetti.visible=phase==='podium' && age<9;
        if(!confetti.visible)return;
        pieces.forEach(({phase,dx,dz,spin},i)=>{
          const t=(age+phase)%2.4;
          const rect=layout.visibleRect;
          strip.position.set(center-8+dx,(layout.cy-rect.top)/layout.unit*(1-t*.54),
            dz*(rect.right-rect.left)/(9*layout.unit)+Math.cos(t*3+spin)*.35);
          strip.scale.set(.09,.19,.015);
          strip.rotation.set(t*6+spin,spin+t*5,spin+t*3);
          strip.updateMatrix();confetti.setMatrixAt(i,strip.matrix);
        });
        confetti.instanceMatrix.needsUpdate=true;
      }
      let prevBurst=0;
      render=dt=>{
        if(canvas.width!==Math.floor(width*renderer.getPixelRatio()) || canvas.height!==Math.floor(height*renderer.getPixelRatio())) renderer.setSize(width,height,false);
        const animationTime=raceTime();
        if(clearBursts){
          fireworks.forEach(({cloud})=>removeMesh(cloud));fireworks=[];clearBursts=false;
        }
        if(water)waveTime.value=animationTime;
        if(weather && theme==='snow'){
          const pts=weather.geometry.attributes.position;
          for(let i=0;i<pts.count;i++){
            const drop=animationTime*(1.25+i%4*.36);
            pts.setY(i,(weather.userData.startY[i]+38-drop%38)%38-.2);
          }
          pts.needsUpdate=true;weather.position.x=Math.sin(animationTime)*.7;
        }
        const podiumView=phase==='podium';
        const target=podiumView?awards:scene;
        if(podium.userData.target!==target){
          team.moveTo(target);
          podium.userData.target=target;
        }
        podium.scale.setScalar(podiumView?1:0);
        if(podiumView)fitAwards();
        models.forEach((m,i)=>{
          const r=snapshot?.racers[i],fx=r?.activeEffect;
          const run=phase==='race'&&!r?.done;
          const a=stride*17+i, b=animationTime*3+i*1.8;
          const sleep=fx==='sleep'||fx==='rest', spin=fx==='slip';
          if(!podiumView){
            m.root.scale.setScalar(1);
            m.root.position.set((r?.progress||0)*length,.015,laneZ(i));
          }
          m.body.position.y=podiumView?.13*Math.abs(Math.sin(b)):run&&!sleep?.19*Math.abs(Math.sin(a)):
            r?.done?.44*Math.abs(Math.sin(b*1.52)):.03*(1+Math.sin(b));
          m.body.rotation.y=spin?animationTime*11:Math.sin(b)*.063;
          m.body.rotation.z=sleep?-.22:run?.075*Math.cos(a*2):0;
          m.skull.position.y=m.baseY+Math.sin(b)*.042;
          m.skull.rotation.z=sleep?-.34:.047*Math.sin(b);
          m.tail.rotation.y=Math.sin(b*2)*.56;
          m.legs.forEach((leg,j)=>leg.rotation.z=run&&!sleep?Math.sin(a)*([1,-1,-1,1][j])*.88:0);
          m.wings.forEach((wing,j)=>wing.rotation.x=Math.sin(run?a:b)*(j?1:-1)*.6);
          m.jet.scale.setScalar(['boost','spurt'].includes(fx)?1+Math.sin(a*3)*.18:0);
        });
        team.update();
        if(!podiumView)frameCamera(dt);
        celebrate(time-resultAt);
        if(podiumView && time-resultAt<6 && time-prevBurst>.34){fire();prevBurst=time;}
        while(bursts.length){bursts.pop();fire();}
        fireworks=fireworks.filter(({cloud,origin,speed,born})=>{
          const t=animationTime-born;
          if(t>1.36){removeMesh(cloud);return false;}
          const p=cloud.geometry.attributes.position;
          speed.forEach((s,i)=>p.setXYZ(i,origin.x+s.x*t,origin.y+s.y*t+3*t-4.8*t*t,origin.z+s.z*t));
          p.needsUpdate=true;cloud.material.opacity=1-t/1.36;return true;
        });
        if(podiumView){
          renderer.render(awards,frontCamera);
          return;
        }
        renderer.render(scene,camera);
        placeLabels(i=>{
          const m=models[i];if(!m.root.scale.x)return;
          v.copy(m.root.position);
          const wide=phase==='race' && mode==='wide' && (width-side)/height>=.86 && !yaw;
          v.y+=wide?1:m.head;
          v.project(camera);
          if(Math.abs(v.z)>1)return;
          return {x:(v.x+1)*width/2,y:(1-v.y)*height/2};
        });
      };
    }

    // 구형 전자칠판은 같은 경주 좌표를 원근감 있는 캔버스에 투영한다.
    function initCanvas() {
      const ctx=canvas.getContext('2d');
      buildWorld=buildTeam=()=>{};
      render=()=>{
        if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
        if(phase==='podium'){
          awardsBackdrop(ctx,width,height);
          const {slots,unit}=layout;
          ctx.imageSmoothingQuality='high';
          ctx.textAlign='center';
          slots.forEach(({x,foot,base,racer},rank)=>{
            ctx.fillStyle=podiumColor(rank);
            ctx.beginPath();ctx.roundRect(x-unit*1.5,foot,unit*3,base-foot,unit*.15);ctx.fill();
            ctx.fillStyle='white';
            ctx.fillRect(x-unit*1.5,foot,unit*3,unit*.13);
            const size=(base-foot)*.87;
            ctx.drawImage(numeral(rank+1),x-size,foot+(base-foot-size)*.76,2*size,size);
            ctx.font=unit*2.15+'px sans-serif';
            ctx.fillText(racer.emoji,x,foot-unit*(.26+.1*Math.sin(time*3+rank)));
          });
          return;
        }
        const [sky,haze,ground,track,accent]=palettes[theme];
        const grad=ctx.createLinearGradient(0,0,0,height*.6);
        grad.addColorStop(0,sky);grad.addColorStop(1,haze);ctx.fillStyle=grad;ctx.fillRect(0,0,width,height);
        const w=width-side,h=height-top-bottom,base=top+h*.22;
        const lane=h*.74/groups.length,points=[];
        const lobby=phase==='lobby'||phase==='countdown',cx=side+w*.5;
        const dot=(x,y,rx,ry,color)=>{
          ctx.fillStyle=color;ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,TAU);ctx.fill();
        };
        for(let i=0;i<15;i++){
          const x=i*width/14;
          if(theme==='space')dot(x,base*(.5+.41*Math.sin(61*i)),3,3,'#fff');
          else dot(x,base,width*.13,h*(.14+.07*Math.sin(i*21)),i%2?ground:palettes[theme][5]);
        }
        ctx.fillStyle=ground;ctx.fillRect(0,base-10,width,height);
        ctx.fillStyle=track;ctx.beginPath();
        ctx.moveTo(cx-w*.38,base);ctx.lineTo(cx+w*.38,base);ctx.lineTo(width*1.42,height);ctx.lineTo(-width,height);ctx.fill();
        ctx.lineWidth=2;ctx.strokeStyle='#fffd';
        const span=w*.86;
        for(let j=0;j<=groups.length;j++){
          const dx=(j/groups.length-.5)*span;
          ctx.beginPath();
          if(lobby){ctx.moveTo(cx+dx*.82,base);ctx.lineTo(cx+dx*1.65,height);}
          else{ctx.moveTo(0,base+j*lane);ctx.lineTo(width,base+j*lane);}
          ctx.stroke();
        }
        if(!lobby)for(let j=0;j<groups.length*4;j++){
          ctx.fillStyle=j%2?'#222':'white';ctx.fillRect(width-w*.11,base+j*lane/4,12,lane/4);
        }
        groups.forEach((g,i)=>{
          const progress=snapshot?.racers[i]?.progress||0;
          const size=Math.min(104,h*.31,lobby?span/groups.length*.87:lane*.66)/zoom;
          const x=lobby?cx+span*((i+.5)/groups.length-.5):
            side+w*(.12+.76*progress)+Math.sin(yaw)*i;
          const y=lobby?base+h*(.45+.058*Math.cos(i+yaw)):base+(i+.88)*lane;
          dot(x,y,size*.48,size*.114,'#431b314d');
          ctx.fillStyle='#fff';ctx.font=size+'px sans-serif';ctx.textAlign='center';
          ctx.fillText(core.ANIMALS[g.ani].emoji,x,y-3-Math.abs(Math.sin(stride*9+i))*size*.1);
          points[i]={x,y:y-size*1.18};
        });
        const now=raceTime();
        bursts=bursts.filter(t=>now-t<1);
        for(const t of bursts)for(let i=0;i<36;i++){
          ctx.fillStyle=i%2?'gold':'white';ctx.fillRect(side+w/2+Math.cos(i)*(now-t)*250,base+Math.sin(i)*(now-t)*230,7,7);
        }
        placeLabels(i=>points[i]);
      };
    }
    function fallback() {
      // WebGL을 할당한 캔버스는 2D로 재사용할 수 없다. 진행 중인 경주 상태는 유지한다.
      touches.clear();
      const replacement = document.createElement('canvas');
      canvas.replaceWith(replacement);
      canvas = replacement;
      initCanvas();
      container.dataset.renderer = 'canvas';
      renderer?.dispose();
      renderer = null;
    }
    try {
      const options = { antialias:true, alpha:false };
      const gl = T && (canvas.getContext('webgl2',options) || canvas.getContext('webgl',options));
      if (gl) {
        initThree(gl);
        container.dataset.renderer = 'webgl';
        canvas.addEventListener('webglcontextlost', event => {
          event.preventDefault();
          fallback();
        }, { once:true });
      } else {
        initCanvas();
        container.dataset.renderer = 'canvas';
      }
    } catch {
      fallback();
    }
    function setGroups(next) {
      const changed=groups.length!==next.length;
      const rebuild=changed||groups.some((g,i)=>g.ani!==next[i].ani);
      groups=next.map(g=>({...g}));
      if(changed){
        labels.forEach(el=>el.remove());
        labels=groups.map(()=>{
          const el=document.createElement('div');el.className='runner-tag';
          el.append(document.createElement('b'),document.createElement('span'));container.append(el);return el;
        });
        buildWorld();
      }
      labels.forEach((el,i)=>el.lastChild.textContent=groups[i].name||(i+1)+'모둠');
      if(rebuild)buildTeam();
    }
    function setPhase(next,results=[]) {
      replaying=next==='replay';
      phase=replaying?'race':next;order=results;
      bursts=[];clearBursts=true;
      if(phase!=='race'){snapshot=null;cue=null;focusIds=null;}
      if(next==='podium')resultAt=time;
      else {
        labels.forEach(el=>{
          delete el.dataset.rank;
          el.classList.remove('wrap-name');
          el.lastChild.style.removeProperty('--name-size');
        });
        container.classList.remove('stacked-tags');
      }
      reset();measure();
    }
    const observer=new ResizeObserver(measure);
    observer.observe(container);
    for(const el of document.querySelectorAll('[data-view],#podiumTools,header,#transport,#ticker,.board'))observer.observe(el);
    function loop(now){
      const dt=clamp((now-last)/1000,0,.1);last=now;time+=dt;
      stride=phase==='race'?motionMs/1000:stride+dt;
      if(groups.length&&width&&height)render(dt);
      requestAnimationFrame(loop);
    }
    measure();requestAnimationFrame(loop);
    function setPodiumView(view){
      closeUp=view==='top';
      if(phase==='podium')measure();
    }
    return {setGroups,setPhase,setPodiumView,setTheme(id){if(palettes[id]&&id!==theme){theme=id;buildWorld();}},
      setCameraMode(id){mode=id;reset();},
      update(s,cam,indices,motion=s.elapsedMs,jump=false){
        snapshot=s;cue=cam;focusIds=indices;motionMs=motion;
        if(jump){cut=true;bursts=[];clearBursts=true;}
      },
      cheer(){if(bursts.length<5)bursts.push(raceTime());},resetCamera:reset};
  }
  core.createScene3D=createScene3D;
})(window.AnimalRaceCore);
