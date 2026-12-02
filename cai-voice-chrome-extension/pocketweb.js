(() => {
  if (window.__pocketWebVoiceLoopInstalled) return;
  window.__pocketWebVoiceLoopInstalled = true;

  let recognition = null, listening = false, busy = false, phrasePending = false, restartTimer = 0, flushTimer = 0, restartAttempts = 0;
  let finalBuffer = "", interimBuffer = "", lastFinal = "", lastFinalAt = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const panel = document.createElement("div");
  Object.assign(panel.style, {position:"fixed",right:"12px",bottom:"12px",zIndex:"2147483647",padding:"10px 12px",borderRadius:"9px",background:"#17243b",color:"#fff",font:"13px system-ui",boxShadow:"0 2px 12px #0008",maxWidth:"360px"});
  panel.innerHTML = '<b>PocketWebTools Voice Loop</b><div id="pww-status" style="margin:6px 0">Ready</div><button id="pww-start">🎙 Start dictation</button> <button id="pww-stop">Stop</button>';
  (document.documentElement || document).appendChild(panel);
  const status = panel.querySelector("#pww-status"), startButton = panel.querySelector("#pww-start"), stopButton = panel.querySelector("#pww-stop");
  const say = message => { status.textContent = message; };
  // Search the page's main document, open shadow roots, and same-origin
  // frames. Some versions of the app mount controls below nested components.
  function pageRoots() {
    const roots=[document], seen=new Set();
    for(let i=0;i<roots.length;i++) {
      const root=roots[i];
      if(!root || seen.has(root)) continue;
      seen.add(root);
      let elements=[];
      try { elements=[...root.querySelectorAll("*")]; } catch {}
      for(const el of elements) {
        if(el.shadowRoot && !seen.has(el.shadowRoot)) roots.push(el.shadowRoot);
        if(el.tagName==="IFRAME") {
          try {
            const doc=el.contentDocument;
            if(doc && !seen.has(doc)) roots.push(doc);
          } catch {}
        }
      }
    }
    return roots;
  }
  function allPage(selector) {
    const out=[];
    for(const root of pageRoots()) {
      try { out.push(...root.querySelectorAll(selector)); } catch {}
    }
    return [...new Set(out)];
  }
  // Keep a live inventory as the single-page app mounts, replaces, or
  // re-renders its controls. Detection itself is repeated before every phrase.
  let lastScanAt=0, lastField=null, lastGenerate=null;
  function scanControls() {
    const field=findField();
    const button=findGenerate(field);
    lastField=field;
    lastGenerate=button;
    lastScanAt=Date.now();
    return {field,button};
  }
  const observer=new MutationObserver(()=> {
    if(Date.now()-lastScanAt<150) return;
    scanControls();
  });
  observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["placeholder","aria-label","disabled","class","style"]});
  setInterval(()=>scanControls(),1500);
  const visible = e => {
    if (!e || e.disabled || e.getAttribute("aria-disabled") === "true") return false;
    const view=e.ownerDocument?.defaultView||window;
    const r=e.getBoundingClientRect(), c=view.getComputedStyle(e);
    return r.width>0 && r.height>0 && c.display!=="none" && c.visibility!=="hidden" && Number(c.opacity)!==0;
  };
  const textOf = e => (e.innerText || e.textContent || e.getAttribute("aria-label") || e.getAttribute("title") || e.value || "").trim();
  function findField() {
    const candidates=allPage('textarea,input,[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"]')
      .filter(visible);
    const ranked=candidates.map(e=>{
      const meta=[e.placeholder,e.getAttribute("aria-label"),e.getAttribute("data-placeholder"),e.getAttribute("name"),e.id,e.getAttribute("data-testid"),[...(e.labels||[])].map(x=>x.innerText||x.textContent||"").join(" ")].filter(Boolean).join(" ").toLowerCase();
      let score=-100;
      if(meta.includes("type or paste the text you want spoken")) score=2000;
      else if(/type or paste.*text.*spoken/.test(meta)) score=1800;
      else if(/text you want spoken|text to speak|speech text|tts text/.test(meta)) score=1200;
      if(e.tagName==="TEXTAREA") score+=200;
      else if(e.isContentEditable || e.getAttribute("role")==="textbox") score+=100;
      const r=e.getBoundingClientRect(); score+=Math.min(r.width,1000)/1000;
      return {e,score,meta};
    }).sort((a,b)=>b.score-a.score);
    return ranked[0]?.score>0?ranked[0].e:null;
  }
  function findGenerate(field) {
    const buttons=allPage('button,[role="button"],input[type="submit"]')
      .filter(visible);
    const ranked=buttons.map(e=>{
      const label=textOf(e).toLowerCase().replace(/\s+/g," ").trim();
      let score=0;
      if(/^generate\s*speech$/.test(label)) score=2000;
      else if(/generate\s*speech/.test(label)) score=1600;
      else if(/^generate$/.test(label)) score=1000;
      if(/download|upload|record|cancel|stop/.test(label)) score=-100;
      if(field?.ownerDocument===e.ownerDocument) score+=100;
      if(field?.closest("form")&&e.closest("form")===field.closest("form")) score+=50;
      return {e,score,label};
    }).sort((a,b)=>b.score-a.score);
    return ranked[0]?.score>=1000?ranked[0].e:null;
  }
  function fill(field, value) {
    const view=field.ownerDocument?.defaultView||window;
    field.focus();
    if(field.isContentEditable || field.getAttribute("contenteditable")==="true") {
      field.textContent=value;
      field.dispatchEvent(new view.InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));
    } else {
      const proto=field.tagName==="TEXTAREA"?view.HTMLTextAreaElement.prototype:view.HTMLInputElement.prototype;
      const setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;
      if(setter) setter.call(field,value); else field.value=value;
      field.dispatchEvent(new view.InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));
      field.dispatchEvent(new view.Event("change",{bubbles:true}));
    }
    return (field.value??field.textContent??"").trim()===value.trim();
  }
  async function waitForGeneratedAudio(previous) {
    const deadline=Date.now()+180000;
    while(Date.now()<deadline) {
      await wait(300);
      const all=allPage("audio,video");
      const changed=all.find(a=>{
        const src=a.currentSrc||a.src||a.querySelector("source")?.src||"";
        const old=previous.find(p=>p.el===a);
        return (src && (!old||old.src!==src)) || (!old&&a.readyState>=2);
      });
      if(changed && changed.readyState>=2) return changed;
      const playButtons=allPage('button,[role="button"]').filter(visible).filter(b=>{
        const label=(textOf(b)+" "+(b.getAttribute("aria-label")||"")+" "+(b.getAttribute("title")||"")).toLowerCase();
        return /play/.test(label)&&(/audio|speech|result|generated|voice/.test(label)||b.closest("section,[class*=result],[class*=output]"));
      });
      if(playButtons.length) return {playButton:playButtons[playButtons.length-1]};
    }
    throw new Error("Generation finished or timed out, but no generated audio player appeared. Check that the reference voice is loaded and the model is ready.");
  }
  async function processPhrase(phrase) {
    busy=true;
    try {
      say("Preparing Generate Speech…");
      // Re-scan at phrase time; never reuse a stale React node from page load.
      const {field}=scanControls();
      if(!field) throw new Error("Voice text box not found. Scanned "+pageRoots().length+" page/frame/shadow roots. Visible text fields: "+allPage('textarea,input,[contenteditable="true"],[role="textbox"]').filter(visible).map(e=>(e.tagName+" placeholder='"+(e.placeholder||"")+"' aria='"+(e.getAttribute("aria-label")||"")+"'")).slice(0,12).join(" ; "));
      const consent=allPage('input[type="checkbox"]').find(c=>{
        const label=c.closest("label")||document.querySelector('label[for="'+c.id+'"]');
        return /own this voice|permission to clone|consent|authorized to use/i.test(label?.innerText||label?.textContent||c.parentElement?.innerText||"");
      });
      if(consent&&!consent.checked) throw new Error("The voice permission checkbox needs to be checked first.");
      const filled=fill(field,phrase);
      await wait(250);
      const fieldValue=(field.value??field.textContent??"").trim();
      if(!filled && fieldValue!==phrase.trim()) throw new Error("Could not write dictated text into the Voice Cloning text box.");
      if(fieldValue!==phrase.trim()) throw new Error("Text box did not retain the dictated phrase; refusing to click Generate.");
      say("Text entered — locating Generate speech…");
      // The app may replace the Generate button after updating its state.
      const button=findGenerate(field);
      if(!button) {
        const labels=allPage('button,[role="button"],input[type="submit"]').filter(visible).map(textOf).filter(Boolean);
        throw new Error("Generate Speech button not found. Scanned "+pageRoots().length+" roots. Visible buttons: "+labels.slice(0,30).join(" | "));
      }
      const old=allPage("audio,video").map(el=>({el,src:el.currentSrc||el.src||el.querySelector("source")?.src||""}));
      say("Clicking Generate speech…");
      button.scrollIntoView({block:"center",behavior:"instant"});
      button.click();
      say("Generate speech clicked — waiting for result…");
      const result=await waitForGeneratedAudio(old);
      if(result.playButton) {
        say("Generated result found — clicking Play…");
        result.playButton.click();
        await wait(250);
      }
      const audio=result.playButton
        ? allPage("audio,video").filter(a=>a.readyState>=1).sort((a,b)=>b.currentTime-a.currentTime)[0]
        : result;
      if(!audio) throw new Error("The result Play button was clicked, but no audio element was found.");
      if(audio.paused) {
        try { await audio.play(); }
        catch(e) { throw new Error("Could not start generated audio playback: "+e.message); }
      }
      fill(field,"");
      say("Playing generated speech…");
      await new Promise((resolve,reject)=>{
        const done=()=>resolve();
        audio.addEventListener("ended",done,{once:true});
        audio.addEventListener("error",()=>reject(new Error("Generated audio playback failed.")),{once:true});
        if(audio.ended) resolve();
      });
      say("Playback finished — restarting microphone…");
    } catch(e) {
      say("ERROR: "+e.message);
    } finally {
      busy=false;
      phrasePending=false;
      finalBuffer="";
      interimBuffer="";
      if(listening) scheduleRecognitionRestart(400);
    }
  }
  function scheduleRecognitionRestart(delay) {
    if(!listening || busy || phrasePending) return;
    clearTimeout(restartTimer);
    const backoff = delay ?? Math.min(5000, 500 * Math.pow(1.7, restartAttempts++));
    restartTimer = setTimeout(() => {
      if(listening && !busy && !phrasePending && !recognition) startRecognition();
    }, backoff);
  }

  function startRecognition() {
    if(!listening || busy || phrasePending || recognition) return;
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR) { say("SpeechRecognition is unavailable in this Chrome."); return; }
    let session;
    try {
      session=new SR();
      recognition=session;
      session.lang="en-US";
      // One browser session per completed utterance; restart after generated audio ends.
      session.continuous=false;
      session.interimResults=true;
      session.maxAlternatives=1;
      session.onstart=()=>{ restartAttempts=0; say("Listening — speak when ready"); };
      session.onerror=e=>{
        if(e.error!=="no-speech" && e.error!=="aborted") say("Microphone: "+e.error+" — reconnecting…");
      };
      session.onresult=e=>{
        if(session!==recognition || !listening || busy || phrasePending) return;
        let interim="";
        for(let i=e.resultIndex;i<e.results.length;i++){
          const result=e.results[i], t=result[0].transcript.trim();
          if(result.isFinal && t) {
            finalBuffer+=(finalBuffer?" ":"")+t;
            interimBuffer="";
          } else if(!result.isFinal && t) {
            interim=t;
            interimBuffer=t;
          }
        }
        if(interim) say("Hearing: "+interim);
        if(finalBuffer || interimBuffer) {
          clearTimeout(flushTimer);
          flushTimer=setTimeout(()=>{
            if(session!==recognition || !listening || busy || phrasePending) return;
            // Prefer Chrome's final transcript, but fall back to the last
            // interim transcript if Chrome never emits isFinal.
            const phrase=(finalBuffer || interimBuffer).trim();
            finalBuffer="";
            interimBuffer="";
            if(!phrase) { scheduleRecognitionRestart(250); return; }
            const now=Date.now();
            if(phrase===lastFinal && now-lastFinalAt<1800) { scheduleRecognitionRestart(250); return; }
            lastFinal=phrase; lastFinalAt=now;
            phrasePending=true;
            clearTimeout(restartTimer);
            if(recognition===session) recognition=null;
            try { session.stop(); } catch {}
            processPhrase(phrase);
          },1000);
        }
      };
      session.onend=()=>{
        if(recognition===session) recognition=null;
        // Never overlap recognition with speech generation or playback.
        if(listening && !busy && !phrasePending && !finalBuffer.trim()) {
          scheduleRecognitionRestart();
        }
      };
      session.start();
    } catch(e) {
      if(recognition===session) recognition=null;
      if(e.name!=="InvalidStateError") say("Could not start microphone: "+e.message+" — retrying…");
      scheduleRecognitionRestart();
    }
  }
  startButton.addEventListener("click",()=>{
    listening=true; startButton.disabled=true; stopButton.disabled=false;
    // Start SpeechRecognition directly from the user's click.
    startRecognition();
  });
  stopButton.addEventListener("click",()=>{
    listening=false; busy=false; phrasePending=false; finalBuffer=""; interimBuffer=""; clearTimeout(flushTimer); clearTimeout(restartTimer);
    const oldSession=recognition; recognition=null;
    try { oldSession?.stop(); } catch {}
    startButton.disabled=false; stopButton.disabled=true; say("Stopped");
  });
  say("Ready — click Start dictation once and allow microphone access.");
})();