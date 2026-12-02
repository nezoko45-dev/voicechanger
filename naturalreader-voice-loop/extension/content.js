(() => {
  if (window.__naturalReaderDictationLoop) return;
  window.__naturalReaderDictationLoop = true;
  const WAIT = ms => new Promise(resolve => setTimeout(resolve, ms));
  let listening=false,busy=false,recognition=null,retryCount=0,transcript="",restartTimer=0,phraseTimer=0;
  const panel=document.createElement('section');
  panel.id='nr-dictation-panel';
  panel.innerHTML='<strong>NaturalReader Dictation</strong><span id="nr-dictation-status">Ready — press Start</span><button id="nr-dictation-start">🎙 Start</button><button id="nr-dictation-stop" disabled>Stop</button>';
  (document.documentElement||document.body).appendChild(panel);
  const status=panel.querySelector('#nr-dictation-status'),startBtn=panel.querySelector('#nr-dictation-start'),stopBtn=panel.querySelector('#nr-dictation-stop');
  const say=m=>status.textContent=m;
  const visible=el=>!!el&&!!el.getClientRects?.().length&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none';
  const labelOf=el=>[el?.getAttribute?.('aria-label'),el?.getAttribute?.('title'),el?.getAttribute?.('data-testid'),el?.getAttribute?.('data-tooltip-content'),el?.innerText,el?.textContent].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  const enabled=el=>visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true';
  function deepQuery(root,selector,out=[]){try{out.push(...root.querySelectorAll(selector));for(const n of root.querySelectorAll('*'))if(n.shadowRoot)deepQuery(n.shadowRoot,selector,out)}catch{}return out}
  function findEditor(){
    const all=deepQuery(document,'textarea,[contenteditable="true"],[role="textbox"],.ProseMirror,[data-lexical-editor="true"]').filter(enabled);
    const exact=all.find(el=>/type,? paste|type or paste|enter text|start typing|drag and drop/i.test((el.getAttribute('placeholder')||'')+' '+(el.getAttribute('aria-label')||'')+' '+(el.getAttribute('data-placeholder')||'')));
    if(exact)return exact;
    return all.filter(el=>{const r=el.getBoundingClientRect();return r.width>260&&r.height>70&&!/search|chat|comment/i.test(labelOf(el))}).sort((a,b)=>b.getBoundingClientRect().width*b.getBoundingClientRect().height-a.getBoundingClientRect().width*a.getBoundingClientRect().height)[0]||null;
  }
  function setEditorText(el,text){
    if(!el)return false;el.focus({preventScroll:true});
    if(el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement){
      const p=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      const setter=Object.getOwnPropertyDescriptor(p,'value')?.set;setter?setter.call(el,text):el.value=text;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));el.dispatchEvent(new Event('change',{bubbles:true}));
    }else{
      const sel=el.ownerDocument.getSelection(),range=el.ownerDocument.createRange();range.selectNodeContents(el);sel.removeAllRanges();sel.addRange(range);
      try{el.ownerDocument.execCommand('insertText',false,text)}catch{el.textContent=text}
      if((el.innerText||el.textContent||'').trim()!==text.trim())el.textContent=text;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));el.dispatchEvent(new Event('change',{bubbles:true}));
    }return true;
  }
  function findAction(patterns,exclude=[]){
    return deepQuery(document,'button,[role="button"],a,[tabindex],input[type="button"],input[type="submit"]').filter(enabled).find(el=>{
      const l=labelOf(el).toLowerCase();return !exclude.some(rx=>rx.test(l))&&patterns.some(rx=>rx.test(l))
    })||null;
  }
  const findNext=()=>findAction([/(^|\s)next(\s|$)/i,/^continue$/i],[/previous/i,/back/i,/play/i,/pause/i]);
  // NaturalReader's blue circular control is exposed as a Play button. If multiple
  // result cards exist, the last matching Play control is the newest appended result.
  function findPlay(){
    // Match the exact Angular reading-bar SVG supplied by the user.
    // Do not use an xlink CSS selector: SVG namespace selectors can fail
    // querySelectorAll and silently prevent the Play control from being found.
    const svgs=deepQuery(document,'svg').filter(svg=>{
      const aria=(svg.getAttribute('aria-label')||'').toLowerCase();
      const use=svg.querySelector('use');
      const href=(use?.getAttribute('href')||use?.getAttributeNS('http://www.w3.org/1999/xlink','href')||'').toLowerCase();
      return visible(svg)&&(aria.includes('read button play icon')||href==='#pw_play');
    });
    if(svgs.length){
      const svg=svgs[svgs.length-1];
      const clickable=svg.closest('button,[role="button"],a,[tabindex]')||svg.parentElement;
      if(clickable&&visible(clickable)&&!clickable.disabled&&clickable.getAttribute('aria-disabled')!=='true')return clickable;
      return svg;
    }
    const candidates=deepQuery(document,'button,[role="button"],a,[tabindex]').filter(enabled);
    const exact=candidates.filter(el=>{
      const aria=(el.getAttribute('aria-label')||'').trim().toLowerCase();
      const title=(el.getAttribute('title')||'').trim().toLowerCase();
      return aria==='play'||title==='play';
    });
    if(exact.length)return exact[exact.length-1];
    const named=candidates.filter(el=>/^(play|play audio|listen|resume)$/i.test(labelOf(el).trim()));
    if(named.length)return named[named.length-1];
    const fallback=candidates.filter(el=>/\\bplay\\b/i.test(labelOf(el))&&!/playlist|playback speed/i.test(labelOf(el)));
    return fallback.length?fallback[fallback.length-1]:null;
  }
  const findBack=()=>findAction([/^back$/i,/^edit text$/i,/^text editor$/i,/^new text$/i,/^text$/i],[/feedback/i,/playback/i]);
  const findClear=()=>findAction([/^clear text$/i,/^clear$/i,/^delete text$/i],[/clear history/i]);
  function mediaState(){const a=deepQuery(document,'audio,video');return{active:a.some(x=>!x.paused&&!x.ended&&x.readyState>=2),ended:a.some(x=>x.ended)}}
  // NaturalReader's reading bar exposes its state on the SVG itself
  // (for example: "read button play icon [reading bar]") rather than
  // on a button with the text "Pause". Read both aria-label and SVG use href.
  function readingBarState(){
    const svgs=deepQuery(document,'svg').filter(visible);
    let hasPlay=false,hasPause=false;
    for(const svg of svgs){
      const aria=(svg.getAttribute('aria-label')||'').toLowerCase();
      const use=svg.querySelector('use');
      const href=(use?.getAttribute('href')||use?.getAttributeNS('http://www.w3.org/1999/xlink','href')||'').toLowerCase();
      if(aria.includes('read button play icon')||href==='#pw_play')hasPlay=true;
      if(aria.includes('read button pause icon')||href==='#pw_pause')hasPause=true;
    }
    return {play:hasPlay,pause:hasPause};
  }
  function pauseVisible(){
    const bar=readingBarState();
    return bar.pause||deepQuery(document,'button,[role="button"],a').some(el=>enabled(el)&&/^(pause|pause audio|stop reading)$/i.test(labelOf(el)));
  }
  async function waitFor(fn,ms,name){const end=Date.now()+ms;while(Date.now()<end&&listening){const x=fn();if(x)return x;await WAIT(300)}throw Error(name+' not found or timed out')}
  async function returnEditor(){let e=findEditor();if(e)return e;const b=findBack();if(b){b.click();await WAIT(700)}e=findEditor();if(e)return e;return null}
  async function clearText(){
    const c=findClear();if(c){c.click();await WAIT(500);return !!(await returnEditor())}
    const e=await returnEditor();if(!e)return false;
    if(e instanceof HTMLTextAreaElement||e instanceof HTMLInputElement){const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value')?.set?.call(e,'');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContent'}));e.dispatchEvent(new Event('change',{bubbles:true}))}
    else{e.focus();e.textContent='';e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContent'}))}
    return true;
  }
  async function runPhrase(phrase){
    busy=true;
    try{
      say('Finding NaturalReader editor…');const e=await waitFor(findEditor,15000,'NaturalReader text editor');
      if(!setEditorText(e,phrase))throw Error('Could not enter recognized text.');
      await WAIT(450);const actual=(e.value??e.innerText??e.textContent??'').trim();
      if(!actual||!actual.includes(phrase.trim().slice(0,Math.min(12,phrase.trim().length))))throw Error('NaturalReader editor did not accept the text.');
      // This NaturalReader layout does not expose a reliable Next button.
      // The user confirmed Spacebar starts reading on their page, so use that
      // shortcut directly instead of waiting for a control that may not exist.
      say('Text entered • starting NaturalReader with background Spacebar…');
      await WAIT(250);
      // A synthetic DOM KeyboardEvent is untrusted and NaturalReader may ignore it.
      // Ask the extension service worker to dispatch a real browser-level key event
      // to this tab through chrome.debugger, without activating the Chrome window.
      const target=document.activeElement;
      if(target&&(/^(INPUT|TEXTAREA)$/.test(target.tagName)||target.isContentEditable))target.blur();
      const keyResult=await chrome.runtime.sendMessage({type:'NR_BACKGROUND_SPACE'});
      if(!keyResult?.ok)throw Error('Background Spacebar failed: '+(keyResult?.error||'unknown extension error'));
      say('Background Spacebar sent • detecting reading-bar playback…');
      const playbackStarted=Date.now();
      let saw=false,quietSince=0,finished=false;
      // First wait briefly for NaturalReader's SVG to switch from Play to Pause.
      // If the SVG is missed, fall back to HTML media / accessible Pause controls.
      while(listening&&Date.now()-playbackStarted<12000){
        const m=mediaState(),bar=readingBarState(),p=pauseVisible();
        if(m.active||p||bar.pause){saw=true;break}
        await WAIT(200);
      }
      if(!listening)return;
      if(!saw)throw Error('NaturalReader did not enter playback (Play icon never changed to Pause).');
      say('Playing • waiting for the reading bar to return to Play…');
      const playbackWatchStarted=Date.now();
      while(listening&&Date.now()-playbackWatchStarted<180000){
        const m=mediaState(),bar=readingBarState(),p=pauseVisible();
        if(m.active||p||bar.pause){quietSince=0}
        else{
          if(!quietSince)quietSince=Date.now();
          // Reading bar has returned to Play, or media has ended / gone quiet.
          if(bar.play||m.ended||Date.now()-quietSince>2500){finished=true;break}
        }
        await WAIT(250);
      }
      if(!listening)return;
      if(!finished)throw Error('Playback exceeded the 3-minute safety limit; stopping this sentence so listening can resume.');
      say('Playback finished • clearing previous sentence…');
      if(!await clearText())throw Error('Playback finished, but could not return to the text editor. Return to the editor and press Start again.');
      say('Ready for the next sentence.');
    }catch(e){say('Automation: '+(e?.message||String(e))+' • microphone will resume automatically');}
    finally{busy=false;if(listening)schedule(850);else{startBtn.disabled=false;stopBtn.disabled=true}}
  }
  function schedule(ms){clearTimeout(restartTimer);if(listening&&!busy)restartTimer=setTimeout(startRecognition,ms)}
  function startRecognition(){
    if(!listening||busy||recognition)return;
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR){say('Chrome Speech Recognition is unavailable.');listening=false;return}
    transcript='';const s=new SR();recognition=s;s.lang='en-US';s.continuous=true;s.interimResults=true;s.maxAlternatives=1;
    s.onstart=()=>{retryCount=0;say('Listening continuously — speak naturally…')};
    s.onresult=ev=>{
      let interim='';
      for(let i=ev.resultIndex;i<ev.results.length;i++){
        const t=ev.results[i][0].transcript.trim();
        if(ev.results[i].isFinal&&t)transcript+=(transcript?' ':'')+t;
        else if(t)interim=t;
      }
      if(interim)say('Listening continuously • '+interim);
      // Keep Chrome recognition running across natural pauses. Once a final
      // phrase has settled and the speaker pauses, close this recognition
      // session so the phrase can be processed; it restarts after playback.
      if(transcript.trim()){
        clearTimeout(phraseTimer);
        phraseTimer=setTimeout(()=>{if(listening&&recognition===s){say('Sentence captured • processing…');try{s.stop()}catch{}}},1100);
      }
    };
    s.onerror=ev=>{if(!['no-speech','aborted'].includes(ev.error))say('Chrome microphone: '+ev.error+' • restarting recognition…');};
    s.onend=()=>{
      if(recognition===s)recognition=null;
      clearTimeout(phraseTimer);
      const phrase=transcript.trim();transcript='';
      if(!listening||busy)return;
      if(phrase)runPhrase(phrase);
      else {say('Recognition ended • restarting microphone…');schedule(Math.min(1800,350*Math.pow(1.35,retryCount++)));}
    };
    try{s.start()}catch(e){if(recognition===s)recognition=null;say('Could not start microphone: '+e.message);schedule(1500)}
  }
  function stop(){listening=false;busy=false;clearTimeout(restartTimer);clearTimeout(phraseTimer);const s=recognition;recognition=null;try{s?.stop()}catch{}startBtn.disabled=false;stopBtn.disabled=true;say('Stopped.')}
  startBtn.addEventListener('click',()=>{if(listening)return;listening=true;startBtn.disabled=true;stopBtn.disabled=false;say('Starting Chrome microphone…');startRecognition()});
  stopBtn.addEventListener('click',stop);
  say('Ready — open the NaturalReader text editor, then press Start.');
})();