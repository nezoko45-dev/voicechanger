(() => {
  if (window.__pocketWebVoiceBridgeInstalled) return;
  window.__pocketWebVoiceBridgeInstalled = true;
  let busy = false, pollBusy = false, lastReport = "";
  const status = document.createElement("div");
  Object.assign(status.style,{position:"fixed",right:"12px",bottom:"12px",zIndex:"2147483647",padding:"9px 13px",borderRadius:"8px",background:"#17243b",color:"#fff",font:"12px system-ui",boxShadow:"0 2px 12px #0008",maxWidth:"420px"});
  status.textContent="PocketWebTools bridge: extension loaded";
  (document.documentElement||document).appendChild(status);
  const setStatus = text => { status.textContent="PocketWebTools bridge: "+text; };
  const visible = e => {
    if(!e || e.disabled || e.getAttribute("aria-disabled")==="true") return false;
    const r=e.getBoundingClientRect(), c=getComputedStyle(e);
    return r.width>0 && r.height>0 && c.display!=="none" && c.visibility!=="hidden" && Number(c.opacity)!==0;
  };
  const bridge = async (path,body={}) => {
    const result=await chrome.runtime.sendMessage({type:"post-pocket-tts",path,body});
    if(!result?.ok) throw new Error(result?.error||"Local bridge request failed");
    return result;
  };
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const textOf=e=>(e.innerText||e.textContent||e.getAttribute("aria-label")||"").trim();
  function findField(){
    // PocketWebTools Voice Cloning's actual TTS script/text input is the target.
    // Do not accidentally fill the voice-name, search, prompt, or other form fields.
    const candidates=[...document.querySelectorAll("textarea,[contenteditable=true],[contenteditable=plaintext-only],[role=textbox]")].filter(visible);
    const scored=candidates.map(e=>{
      const meta=[e.placeholder,e.getAttribute("aria-label"),e.getAttribute("data-placeholder"),e.getAttribute("name"),e.id,e.getAttribute("data-testid")].filter(Boolean).join(" ").toLowerCase();
      let score=-100;
      if(/type or paste the text you want spoken in the cloned voice/.test(meta))score=1000;
      else if(/text you want spoken|text to speak|speech text|tts text|enter text.*speak|paste.*text.*speak/.test(meta))score=800;
      else if(e.tagName==="TEXTAREA" && /text|speech|speak|script|content/.test(meta) && /clone|voice|tts|speech/.test((location.href+" "+document.title).toLowerCase()))score=500;
      if(/voice name|search|filter|email|password|prompt|description|instructions/.test(meta))score=-500;
      const r=e.getBoundingClientRect();
      score+=Math.min(r.width,1000)/1000+Math.min(r.height,300)/300;
      return {e,score,meta};
    }).sort((a,b)=>b.score-a.score);
    const chosen=scored[0]&&scored[0].score>0?scored[0].e:null;
    return {field:chosen,diagnostic:scored.slice(0,8).map(x=>x.e.tagName+" score="+Math.round(x.score)+" "+(x.meta||"(no label)"))};
  }
  function findGenerate(field){
    const buttons=[...document.querySelectorAll("button,[role=button],input[type=submit]")].filter(visible);
    const score=e=>{
      const t=(textOf(e)+" "+(e.getAttribute("aria-label")||"")+" "+(e.getAttribute("title")||"")).toLowerCase();
      let n=0;
      if(/generate/.test(t))n+=100;
      if(/speech|voice|audio|speak|clone/.test(t))n+=30;
      if(/cancel|stop|download|upload|record/.test(t))n-=100;
      if(field && e.closest("form") && e.closest("form")===field.closest("form"))n+=80;
      return n;
    };
    return buttons.map(e=>({e,n:score(e)})).filter(x=>x.n>=100).sort((a,b)=>b.n-a.n)[0]?.e||null;
  }
  function fillField(field,value){
    field.focus();
    if(field.isContentEditable||field.getAttribute("role")==="textbox"||field.getAttribute("contenteditable")==="true"){
      field.textContent=value;
    }else{
      const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      const setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;
      if(setter)setter.call(field,value);else field.value=value;
    }
    field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }
  async function generate(value){
    const {field,diagnostic}=findField();
    if(!field)throw new Error("No visible text field found. Visible fields: "+(diagnostic.join(" | ")||"none"));
    const consent=[...document.querySelectorAll('input[type="checkbox"]')].find(c=>{
      const label=c.closest("label")||document.querySelector('label[for="'+c.id+'"]');
      return /own this voice|permission to clone|consent|authorized to use/i.test((label?.innerText||label?.textContent||c.parentElement?.innerText||""));
    });
    if(consent&&!consent.checked)throw new Error("Please tick the voice-permission checkbox on PocketWebTools first.");
    fillField(field,value);
    await wait(180);
    const button=findGenerate(field);
    if(!button)throw new Error("Text was filled, but no visible Generate button was found. Buttons: "+[...document.querySelectorAll("button,[role=button]")].filter(visible).slice(0,12).map(textOf).join(" | "));
    const oldAudios=[...document.querySelectorAll("audio,video")];
    const oldSrc=oldAudios.map(a=>a.currentSrc||a.src||"").join("|");
    setStatus("text entered — clicking "+textOf(button));
    button.click();
    const deadline=Date.now()+180000;
    let audio=null;
    while(Date.now()<deadline){
      await wait(400);
      const candidates=[...document.querySelectorAll("audio,video")].filter(a=>visible(a)||a.readyState>=2);
      audio=candidates.find(a=>{
        const src=a.currentSrc||a.src||"";
        return src && (src!==oldSrc || a.readyState>=2 && !oldAudios.includes(a));
      })||null;
      if(audio&&audio.readyState>=2)break;
    }
    if(!audio)throw new Error("Clicked Generate, but no playable audio appeared within 180 seconds. The text remains in the field.");
    audio.addEventListener("ended",async()=>{
      setStatus("playback finished — resuming dictation");
      busy=false;
      try{await bridge("/tts/complete");}catch(e){setStatus("resume error: "+e.message);}
    },{once:true});
    audio.addEventListener("error",async()=>{
      busy=false;
      try{await bridge("/tts/error",{error:"Audio playback element reported an error"});}catch{}
    },{once:true});
    try{await audio.play();}catch(e){throw new Error("Audio is ready, but Chrome blocked playback: "+e.message);}
    if(audio.paused)throw new Error("Audio element did not start playing.");
    fillField(field,"");
    setStatus("speaking — listening resumes when playback ends");
    if(audio.ended){busy=false;await bridge("/tts/complete");setStatus("playback finished — resuming dictation");}
  }
  async function poll(){
    if(busy||pollBusy)return;
    pollBusy=true;
    try{
      const result=await chrome.runtime.sendMessage({type:"poll-pocket-tts"});
      if(result?.available&&result.text){
        busy=true;
        try{await generate(result.text);}
        catch(e){
          setStatus("ERROR: "+e.message);
          busy=false;
          await bridge("/tts/error",{error:e.message}).catch(()=>{});
        }
      }else if(result?.error)setStatus("local bridge unavailable: "+result.error);
      else if(lastReport!=="connected"){lastReport="connected";setStatus("connected — waiting for speech");}
    }catch(e){setStatus("extension worker error: "+e.message);}
    finally{pollBusy=false;}
  }
  setStatus("loaded on "+location.hostname+" — checking local bridge");
  setInterval(poll,600);
})();