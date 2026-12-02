(() => {
  if (window.__pocketWebVoiceBridgeInstalled) return;
  window.__pocketWebVoiceBridgeInstalled = true;
  let busy = false;
  let pollBusy = false;
  const status = document.createElement("div");
  status.textContent = "PocketWebTools bridge: connected";
  Object.assign(status.style, {
    position:"fixed", right:"12px", bottom:"12px", zIndex:"2147483647",
    padding:"8px 12px", borderRadius:"8px", background:"#17243b",
    color:"#fff", font:"12px system-ui", boxShadow:"0 2px 12px #0008"
  });
  document.documentElement.appendChild(status);
  const setStatus = text => { status.textContent = "PocketWebTools bridge: " + text; };
  const visible = e => {
    if (!e || e.disabled) return false;
    const r=e.getBoundingClientRect(), c=getComputedStyle(e);
    return r.width>0 && r.height>0 && c.display!=="none" && c.visibility!=="hidden";
  };
  const bridgePost = async (path, body={}) => {
    const response = await fetch("http://127.0.0.1:8788"+path, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
    });
    if (!response.ok) throw new Error("Bridge HTTP "+response.status);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function generate(text) {
    const field = [...document.querySelectorAll("textarea")].find(e =>
      visible(e) && /type or paste the text you want spoken in the cloned voice/i.test(e.placeholder||"")
    );
    if (!field) throw new Error("PocketWebTools TTS text box not found. Open Voice Cloning page.");
    const consent = [...document.querySelectorAll('input[type="checkbox"]')].find(c => {
      const label=c.closest("label") || document.querySelector('label[for="'+c.id+'"]');
      return /own this voice|permission to clone/i.test((label?.innerText||label?.textContent||c.parentElement?.innerText||""));
    });
    if (!consent || !consent.checked) throw new Error("Please confirm the voice-cloning permission checkbox in PocketWebTools.");
    const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;
    field.focus();
    if (setter) setter.call(field,text); else field.value=text;
    field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
    const oldAudio=[...document.querySelectorAll("audio,video")].at(-1);
    const oldSrc=oldAudio?.currentSrc||oldAudio?.src||"";
    const button=[...document.querySelectorAll("button,[role=button]")].find(e => visible(e) && /^generate speech$/i.test((e.innerText||e.textContent||"").trim()));
    if (!button) throw new Error("Generate speech button not found.");
    setStatus("generating speech…");
    button.click();
    const deadline=Date.now()+120000;
    let audio=null;
    while(Date.now()<deadline) {
      await wait(350);
      const candidate=[...document.querySelectorAll("audio,video")].at(-1);
      const src=candidate?.currentSrc||candidate?.src||"";
      if(candidate && src && src!==oldSrc && candidate.readyState>=2) { audio=candidate; break; }
    }
    if(!audio) throw new Error("Generated audio did not become ready within 120 seconds; text was kept.");
    audio.addEventListener("ended", async () => {
      setStatus("playback finished — listening again");
      busy=false;
      try { await bridgePost("/tts/complete"); } catch(e) { setStatus("could not resume mic: "+e.message); }
    }, {once:true});
    audio.addEventListener("error", async () => {
      busy=false;
      try { await bridgePost("/tts/error",{error:"Generated audio playback error"}); } catch {}
    }, {once:true});
    try { await audio.play(); }
    catch(e) { throw new Error("Chrome blocked audio playback: "+e.message); }
    if(audio.paused) throw new Error("Generated audio remained paused.");
    const clearSetter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;
    if(clearSetter) clearSetter.call(field,""); else field.value="";
    field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"deleteContent"}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
    setStatus("speaking…");
    // Covers cases where ended fired before the handler was attached or the media is already complete.
    if(audio.ended) {
      busy=false;
      await bridgePost("/tts/complete");
      setStatus("playback finished — listening again");
    }
  }
  async function poll() {
    if(busy || pollBusy) return;
    pollBusy=true;
    try {
      const result=await chrome.runtime.sendMessage({type:"poll-pocket-tts"});
      if(result?.available && result.text) {
        busy=true;
        try { await generate(result.text); }
        catch(e) {
          setStatus("error: "+e.message);
          busy=false;
          await bridgePost("/tts/error",{error:e.message}).catch(()=>{});
        }
      } else if(result?.error) {
        setStatus("local bridge unavailable");
      } else {
        setStatus("connected — waiting for speech");
      }
    } catch(e) {
      setStatus("extension connection error");
    } finally { pollBusy=false; }
  }
  setInterval(poll,650);
  setStatus("connected — waiting for speech");
})();