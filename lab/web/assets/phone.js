const get = id => document.getElementById(id);
const dial = get('dial'), hangup = get('hangup'), interrupt = get('interrupt');
const state = get('state'), timing = get('timing');
const duration = get('duration'), durationLabel = get('duration-label');
const countdown = get('countdown'), day = 86400000, moscowShift = 10800000;
const pluralDay = new Intl.PluralRules('ru');

function updateCountdown() {
  const now = new Date(Date.now() + moscowShift);
  const next = Date.UTC(now.getUTCFullYear()+1,0,1);
  const days = Math.ceil((next-now.getTime())/day);
  const form = {one:'день',few:'дня',many:'дней',other:'дня'}[pluralDay.select(days)];
  countdown.textContent = 'До Нового года ' + days + ' ' + form;
}
updateCountdown();
setInterval(updateCountdown, 60000);

function showTiming(session) {
  const values = session.timings;
  if (!values) return;
  const seconds = value => value == null ? '—' : value.toFixed(1).replace('.', ',') + ' с';
  const elapsed = (performance.now() - values.since) / 1000;
  timing.textContent = 'Текст ' + seconds(values.stage === 'text' ? elapsed : values.text)
    + ' · Голос ' + (values.source === 'recording' ? 'готовая реплика' : seconds(values.stage === 'voice' ? elapsed : values.voice))
    + (values.browserTotal == null ? ' · До звука на сервере ' : ' · До звука ≈ ')
    + seconds(values.browserTotal ?? (values.stage === 'audio' ? values.total : null));
}
function updateTiming(session, message) {
  if (message.stage === 'cue') {
    session.nextIsCue = true;
    session.replyPacket = false;
    return;
  }
  if (message.stage === 'text') session.timings = {};
  session.timings = {...session.timings,...message,since:performance.now()};
  if (message.stage === 'audio') {
    session.firstReplyPacket = true;
    session.replyPacket = false;
  }
  showTiming(session);
}

function reportTiming(session, stage, ms) {
  const ws = session.ws;
  if (session.timings?.turn && ws?.readyState === WebSocket.OPEN && ms >= 0 && ms <= 120000) {
    ws.send(JSON.stringify({turn: session.timings.turn, stage, ms: Math.round(ms)}));
  }
}

let call;

function show(text) {
  state.textContent = text;
  document.body.classList.toggle('dialling', text === 'Дозваниваемся…');
}

function sound(session, frequency, start, duration, volume) {
  const osc = session.audio.createOscillator(), gain = session.audio.createGain();
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + .015);
  gain.gain.exponentialRampToValueAtTime(.0001, start + duration);
  osc.connect(gain).connect(session.master);
  osc.start(start);
  osc.stop(start + duration);
}

function ring(session) {
  if (session.received) return;
  const start = session.audio.currentTime + .02;
  sound(session, 425, start, .32, .045);
  sound(session, 425, start + .42, .32, .045);
}

function pickup(session) {
  const ctx = session.audio, start = ctx.currentTime + .025;
  const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * .31), ctx.sampleRate);
  const channel = noise.getChannelData(0);
  let sample = 0;
  for (let i=0; i<channel.length; i++) {
    const t=i/ctx.sampleRate;
    sample = .86 * sample + (Math.random() * 2 - 1) * .14;
    const knock = Math.exp(-t*85) + (t>.075 ? .6*Math.exp(-(t-.075)*75) : 0);
    const breath = t>.14 ? Math.sin(Math.PI * (t-.14)/.17)**2 *.12 : 0;
    channel[i]=sample*(knock+breath)*.26;
  }
  const node=ctx.createBufferSource();
  node.buffer=noise;
  node.connect(session.master);
  node.start(start);
  session.next = start + .40;
}

function stopAudio(session) {
  const now=session.audio.currentTime;
  for (const [source, gain] of session.sources) {
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(1,now);
    gain.gain.linearRampToValueAtTime(0,now+.017);
    try { source.stop(now+.018); } catch {}
  }
  session.sources.clear();
  session.next=now+.025;
  session.firstReplyPacket=false;
  session.replyPacket=false;
  session.nextIsCue=false;
  session.afterCue=false;
}

function play(session, buffer) {
  const received = performance.now();
  if (!session.received) {
    session.received = true;
    clearInterval(session.timer);
    pickup(session);
  }
  const ctx=session.audio, pcm=new Int16Array(buffer);
  const audio=ctx.createBuffer(1,pcm.length,44100);
  const channel=audio.getChannelData(0);
  for(let i=0;i<pcm.length;i++) channel[i]=pcm[i]/32768;
  const source=ctx.createBufferSource(), gain=ctx.createGain();
  source.buffer=audio;
  source.connect(gain).connect(session.master);
  session.sources.set(source,gain);
  source.onended=()=>session.sources.delete(source);
  const now=ctx.currentTime;
  const start=Math.max(now+.035,session.next||0);
  const cue=session.nextIsCue;
  if(session.afterCue && session.next && start-session.next > .04) {
    reportTiming(session,'playback_gap',(start-session.next)*1000);
  }
  if(cue||session.afterCue){
    gain.gain.setValueAtTime(0,start);
    gain.gain.linearRampToValueAtTime(1,start+.022);
    if(cue){
      gain.gain.setValueAtTime(1,start+Math.max(.022,audio.duration-.05));
      gain.gain.linearRampToValueAtTime(0,start+audio.duration);
    }
  }
  session.nextIsCue=false;
  session.afterCue=cue;
  source.start(start);
  if (session.firstReplyPacket) {
    const scheduled = performance.now() + (start-now)*1000;
    reportTiming(session,'pcm_to_schedule',scheduled-received);
    if (session.lastSpeech != null && received-session.lastSpeech < 30000) {
      const estimate = scheduled-session.lastSpeech;
      reportTiming(session,'estimated_end_to_schedule',estimate);
      session.timings.browserTotal=estimate/1000;
      showTiming(session);
    }
    session.lastSpeech=null;
    session.firstReplyPacket=false;
    session.replyPacket=true;
  } else if (session.replyPacket && session.next && start-session.next > .04) {
    reportTiming(session,'playback_gap',(start-session.next)*1000);
  }
  session.next=start+audio.duration;
}

function close(session, message) {
  if (call!==session) return;
  call=null;
  clearInterval(session.timer);
  clearInterval(session.timingTimer);
  stopAudio(session);
  if(session.ws?.readyState===WebSocket.OPEN) session.ws.send('hangup');
  session.ws?.close();
  session.stream?.getTracks().forEach(track=>track.stop());
  setTimeout(()=>session.audio.close().catch(()=>{}),30);
  dial.hidden=false; dial.disabled=false;
  durationLabel.hidden=false;
  hangup.hidden=true; interrupt.hidden=true;
  show(message);
}

dial.onclick=async()=>{
  if(call) return;
  if(!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    show('Откройте страницу в браузере с доступом к микрофону.');
    return;
  }
  const audio=new AudioContext(), master=audio.createGain();
  master.connect(audio.destination);
  const session={audio,master,sources:new Map(),received:false};
  call=session;
  timing.textContent='';
  session.timingTimer=setInterval(()=>showTiming(session),150);
  dial.hidden=true; hangup.hidden=false;
  durationLabel.hidden=true;
  show('Разрешите доступ к микрофону…');
  try {
    await audio.resume();
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
    if(call!==session){stream.getTracks().forEach(track=>track.stop());return;}
    session.stream=stream;
    await audio.audioWorklet.addModule('/assets/phone-mic.js');
    if(call!==session)return;
    const sender=new AudioWorkletNode(audio,'santa-mic');
    const mute=audio.createGain(); mute.gain.value=0;
    audio.createMediaStreamSource(stream).connect(sender).connect(mute).connect(audio.destination);
    const ws=new WebSocket('wss://'+location.host+'/phone/live?minutes='+duration.value);
    session.ws=ws; ws.binaryType='arraybuffer';
    sender.port.onmessage=event=>{
      if(ws.readyState!==WebSocket.OPEN||ws.bufferedAmount>=16000)return;
      if(session.lastState==='Твоя очередь. Говори.'||session.lastState==='Слышу твой голос…'){
        const samples=new Int16Array(event.data);
        let energy=0;
        for(const sample of samples)energy+=sample*sample;
        if(energy/samples.length>300*300)session.lastSpeech=performance.now();
      }
      ws.send(event.data);
    };
    session.lastState='Дозваниваемся…';
    show(session.lastState);
    ring(session); session.timer=setInterval(()=>ring(session),1800);
    ws.onmessage=event=>{
      if(call!==session)return;
      if(typeof event.data!=='string'){play(session,event.data);return;}
      const packet=JSON.parse(event.data);
      if(packet.timings){updateTiming(session,packet.timings);return;}
      const label=packet.state;
      if(label==='cut'){stopAudio(session);return;}
      session.lastState=label; show(label);
      interrupt.hidden=!(label==='Говорит…'||label==='Озвучивает…'||label==='Готовит текст…');
    };
    ws.onclose=()=>{
      const message = session.lastState.includes('недоступна') || session.lastState.includes('Попробуйте')
        ? session.lastState : 'Звонок завершён';
      close(session,message);
    };
    ws.onerror=()=>close(session,'Не удалось дозвониться. Попробуйте снова.');
  } catch(error) {
    close(session,error.name==='NotAllowedError'?'Разрешите микрофон в настройках браузера.':'Звук не запустился. Попробуйте снова.');
  }
};
interrupt.onclick=()=>{
  if(call?.ws?.readyState===WebSocket.OPEN){
    const clicked=performance.now();
    stopAudio(call);
    reportTiming(call,'manual_cut',performance.now()-clicked+18);
    call.ws.send('interrupt');
  }
};
hangup.onclick=()=>{if(call)close(call,'Звонок завершён');};
