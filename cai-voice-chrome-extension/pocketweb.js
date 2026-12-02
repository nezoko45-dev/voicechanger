(() => {
  if (window.__pocketWebWatchdogInstalled) return;
  window.__pocketWebWatchdogInstalled = true;

  let recognition = null, listening = false, busy = false, phrasePending = false, restartTimer = 0, flushTimer = 0, restartAttempts = 0;
  let finalBuffer = "", lastFinal = "", lastFinalAt = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const panel = document.createElement("div");
  Object.assign(panel.style, {position:"fixed",right:"12px",bottom:"12px",zIndex:"2147483647",padding:"10px 12px",borderRadius:"9px",background:"#17243b",color:"#fff",font:"13px system-ui",boxShadow:"0 2px 12px #0008",maxWidth:"360px"});
  panel.innerHTML = '<b>PocketWebTools Voice Loop</b><div id="pww-status" style="margin:6px 0">Ready</div><button id="pww-start">🎙 Start dictation</button> <button id="pww-stop">Stop</button>';
  (document.documentElement || document).appendChild(panel);
  const status = panel.querySelector("#pww-status"), startButton = panel.querySelector("#pww-start"), stopButton = panel.querySelector("#pww-stop");
  const say = message => { status.textContent = message; };
  const visible = e => {
    if (!e || e.disabled || e.getAttribute("aria-disabled") === "true") return false;
    const r=e.getBoundingClientRect(), c=getComputedStyle(e);
    return r.width>0 && r.height>0 && c.display!=="none" && c.visibility!=="hidden" && Number(c.opacity)!==0;
  };
  const watchdog = async (path, body) => {
    const result = await chrome.runtime.sendMessage({type:"watchdog",path,body:body||{}});
    if (!result?.ok) throw new Error(result?.error || "Watchdog connection failed");
    return result;
  };
  const textOf = e => (e.innerText || e.textContent || e.getAttribute("aria-label") || e.getAttribute("title") || "").trim();
  async function getUiAutomationDump() {
    try {
      const result = await watchdog("/uia/dump");
      return Array.isArray(result.controls) ? result.controls : [];
    } catch (e) {
      say("Watchdog UIA unavailable: " + e.message);
      return [];
    }
  }
  function findField() {
    const candidates = [...document.querySelectorAll("textarea,[contenteditable=true],[contenteditable=plaintext-only],[role=textbox]")].filter(visible);
    const ranked = candidates.map(e => {
      const meta=[e.placeholder,e.getAttribute("aria-label"),e.getAttribute("data-placeholder"),e.getAttribute("name"),e.id,e.getAttribute("data-testid")].filter(Boolean).join(" ").toLowerCase();
      let score=-100;
      if (/type or paste the text you want spoken in the cloned voice/.test(meta)) score=1000;
      else if (/text you want spoken|text to speak|speech text|tts text/.test(meta)) score=800;
      const r=e.getBoundingClientRect();
      return {e,score:score+Math.min(r.width,1000)/1000+Math.min(r.height,400)/400};
    }).sort((a,b)=>b.score-a.score);
    return ranked[0]?.score>0 ? ranked[0].e : null;
  }
  function findGenerate(field, dump) {
    const uiaNames = dump.map(line => String(line).split("|").slice(0,2).join(" ").toLowerCase());
    const buttons=[...document.querySelectorAll("button,[role=button],input[type=submit]")].filter(visible);
    return buttons.map(e => {
      const label=(textOf(e)+" "+(e.getAttribute("aria-label")||"")+" "+(e.getAttribute("title")||"")).toLowerCase();
      let score=0;
      if (/generate/.test(label)) score+=100;
      if (/speech|voice|audio|speak|clone/.test(label)) score+=35;
      if (/cancel|stop|download|upload|record/.test(label)) score-=150;
      if (field?.closest("form") && e.closest("form")===field.closest("form")) score+=80;
      if (uiaNames.some(n => n.includes("button") && n.includes("generate") && label.includes("generate"))) score+=50;
      return {e,score,label};
    }).filter(x=>x.score>=100).sort((a,b)=>b.score-a.score)[0]?.e || null;
  }
  function fill(field, value) {
    field.focus();
    if (field.isContentEditable || field.getAttribute("role")==="textbox" || field.getAttribute("contenteditable")==="true") field.textContent=value;
    else {
      const proto=field.tagName==="TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;
      if (setter) setter.call(field,value); else field.value=value;
    }
    field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }
  async function waitForGeneratedAudio(previous) {
    const deadline=Date.now()+180000;
    while(Date.now()<deadline) {
      await wait(350);
      const all=[...document.querySelectorAll("audio,video")];
      const found=all.find(a => {
        const src=a.currentSrc||a.src||"";
        return (src && (!previous.some(p=>p.el===a && p.src===src) || previous.length===0)) || (!previous.some(p=>p.el===a) && a.readyState>=2);
      });
      if(found && found.readyState>=2) return found;
      // Some versions reuse one audio element and only replace its source.
      const reused=all.find(a=>a.readyState>=2 && !a.paused && !a.ended);
      if(reused) return reused;
    }
    throw new Error("Generate was clicked, but no playable audio appeared within 3 minutes.");
  }
  async function processPhrase(phrase) {
    busy=true;
    try {
      say("Opening Chrome and preparing Generate Speech…");
      await watchdog("/watchdog/show");
      const dump=await getUiAutomationDump();
      const field=findField();
      if(!field) throw new Error("Voice Cloning text box not found. Check that the Voice Cloning page is open.");
      const consent=[...document.querySelectorAll('input[type="checkbox"]')].find(c=>{
        const label=c.closest("label")||document.querySelector('label[for="'+c.id+'"]');
        return /own this voice|permission to clone|consent|authorized to use/i.test(label?.innerText||label?.textContent||c.parentElement?.innerText||"");
      });
      if(consent&&!consent.checked) throw new Error("The voice permission checkbox needs to be checked first.");
      fill(field,phrase);
      await wait(160);
      const button=findGenerate(field,dump);
      if(!button) throw new Error("Generate Speech button not found. UIAutomation controls: "+dump.slice(0,30).join(" / "));
      const old=[...document.querySelectorAll("audio,video")].map(el=>({el,src:el.currentSrc||el.src||""}));
      say("Clicking "+textOf(button)+"…");
      button.click();
      const audio=await waitForGeneratedAudio(old);
      if(audio.paused) {
        try { await audio.play(); }
        catch(e) { if(audio.paused) throw new Error("Chrome blocked audio playback: "+e.message); }
      }
      fill(field,"");
      say("Speaking…");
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
          if(result.isFinal && t) finalBuffer+=(finalBuffer?" ":"")+t;
          else if(!result.isFinal) interim+=t;
        }
        if(finalBuffer) {
          clearTimeout(flushTimer);
          flushTimer=setTimeout(()=>{
            if(session!==recognition || !listening || busy || phrasePending) return;
            const phrase=finalBuffer.trim();
            finalBuffer="";
            if(!phrase) { scheduleRecognitionRestart(250); return; }
            const now=Date.now();
            if(phrase===lastFinal && now-lastFinalAt<1800) { scheduleRecognitionRestart(250); return; }
            lastFinal=phrase; lastFinalAt=now;
            phrasePending=true;
            clearTimeout(restartTimer);
            // Release the ended one-shot session immediately. Chrome can delay
            // the onend event; keeping this reference blocks the next session.
            if(recognition===session) recognition=null;
            try { session.stop(); } catch {}
            processPhrase(phrase);
          },850);
        } else if(interim) say("Hearing: "+interim);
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
  startButton.addEventListener("click",async()=>{
    listening=true; startButton.disabled=true; stopButton.disabled=false;
    try { await watchdog("/watchdog/open"); startRecognition(); }
    catch(e) { listening=false; startButton.disabled=false; say("Watchdog: "+e.message); }
  });
  stopButton.addEventListener("click",()=>{
    listening=false; busy=false; phrasePending=false; finalBuffer=""; clearTimeout(flushTimer); clearTimeout(restartTimer);
    const oldSession=recognition; recognition=null;
    try { oldSession?.stop(); } catch {}
    startButton.disabled=false; stopButton.disabled=true; say("Stopped");
  });
  say("Ready — click Start dictation once and allow microphone access.");
})();