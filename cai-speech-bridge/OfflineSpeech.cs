using System.Threading.Tasks;
using System.Net.Http;
using System.IO;
using System;
using System.IO.Compression;
using System.Text.Json;
using NAudio.Wave;
using Vosk;

sealed class OfflineSpeech : IDisposable
{
    const string ModelUrl = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip";
    readonly string modelDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CAISpeechBridge", "vosk-model");
    readonly object gate = new();
    Model? model;
    VoskRecognizer? recognizer;
    WaveInEvent? input;
    bool recognitionEnabled;
    bool speechActive;
    int speechFrames, silenceFrames;
    public event Action? SpeechStarted;
    public event Action? SpeechEnded;
    public event Action<string>? PartialTranscript;
    public event Action<string>? Phrase;
    public event Action<string>? Status;
    public bool IsListening { get { lock(gate) return input != null; } }
    public bool IsRecognitionEnabled { get { lock(gate) return recognitionEnabled; } }

    public async Task StartAsync()
    {
        lock(gate) { if(input != null) return; }
        Status?.Invoke("Preparing offline speech model… (first run downloads ~40 MB)");
        await EnsureModelAsync();
        lock(gate) { if(input != null) return; model ??= new Model(modelDir); }
        var newRecognizer = new VoskRecognizer(model!, 16000f);
        newRecognizer.SetWords(false);
        var newInput = new WaveInEvent { WaveFormat = new WaveFormat(16000, 16, 1), BufferMilliseconds = 100 };
        newInput.DataAvailable += (_,e) => OnAudio(newRecognizer,e);
        newInput.RecordingStopped += (_,e) =>
        {
            bool unexpected;
            lock(gate)
            {
                unexpected = ReferenceEquals(input,newInput);
                if(unexpected) { input=null; if(ReferenceEquals(recognizer,newRecognizer)) recognizer=null; }
            }
            if(e.Exception != null) Status?.Invoke("Microphone stopped unexpectedly: "+e.Exception.Message);
            else if(unexpected) Status?.Invoke("Microphone capture ended unexpectedly; automatic recovery will restart it.");
            else Status?.Invoke("Offline microphone stopped.");
            if(unexpected) { try { newInput.Dispose(); } catch{} try { newRecognizer.Dispose(); } catch{} }
        };
        lock(gate)
        {
            if(input != null) { newInput.Dispose(); newRecognizer.Dispose(); return; }
            input=newInput; recognizer=newRecognizer; recognitionEnabled=true;
        }
        try
        {
            newInput.StartRecording();
            Status?.Invoke("Listening offline — Vosk");
        }
        catch(Exception ex)
        {
            lock(gate) { if(ReferenceEquals(input,newInput)) input=null; if(ReferenceEquals(recognizer,newRecognizer)) recognizer=null; }
            try { newInput.DataAvailable -= (_,__)=>{}; newInput.Dispose(); } catch{}
            try { newRecognizer.Dispose(); } catch{}
            Status?.Invoke("Could not start microphone: "+ex.Message);
            throw;
        }
    }
    async Task EnsureModelAsync()
    {
        if (File.Exists(Path.Combine(modelDir, "am", "final.mdl"))) return;
        Directory.CreateDirectory(Path.GetDirectoryName(modelDir)!);
        string zip=Path.Combine(Path.GetDirectoryName(modelDir)!, "vosk-model.zip");
        using(var http=new HttpClient()){http.Timeout=TimeSpan.FromMinutes(10);Status?.Invoke("Downloading Vosk model…");using var response=await http.GetAsync(ModelUrl,HttpCompletionOption.ResponseHeadersRead);response.EnsureSuccessStatusCode();await using var fs=File.Create(zip);await response.Content.CopyToAsync(fs);}
        string temp=modelDir+"_extract";if(Directory.Exists(temp))Directory.Delete(temp,true);ZipFile.ExtractToDirectory(zip,temp);
        string root=Directory.GetDirectories(temp).FirstOrDefault()??throw new Exception("Vosk model archive is empty");
        if(Directory.Exists(modelDir))Directory.Delete(modelDir,true);Directory.Move(root,modelDir);Directory.Delete(temp,true);File.Delete(zip);
    }
    void OnAudio(VoskRecognizer activeRecognizer,WaveInEventArgs e)
    {
        string? phrase=null, partialTranscript=null;
        bool speechBegan=false, speechFinished=false;
        try
        {
            lock(gate)
            {
                if(!recognitionEnabled || !ReferenceEquals(recognizer,activeRecognizer)) return;

                // Lightweight microphone activity monitor: three consecutive active
                // 100 ms buffers indicate speech; 800 ms of quiet ends the activity.
                long energy=0;
                int samples=e.BytesRecorded/2;
                for(int i=0;i<samples;i++)
                {
                    int sample=(short)(e.Buffer[i*2] | (e.Buffer[i*2+1]<<8));
                    energy+=(long)sample*sample;
                }
                double rms=samples>0?Math.Sqrt((double)energy/samples):0;
                if(rms>=250)
                {
                    speechFrames++;
                    silenceFrames=0;
                    if(!speechActive && speechFrames>=3)
                    {
                        speechActive=true;
                        speechBegan=true;
                    }
                }
                else
                {
                    speechFrames=0;
                    if(speechActive && ++silenceFrames>=8)
                    {
                        speechActive=false;
                        silenceFrames=0;
                        speechFinished=true;
                    }
                }

                if(activeRecognizer.AcceptWaveform(e.Buffer,e.BytesRecorded))
                {
                    using var json=JsonDocument.Parse(activeRecognizer.Result());
                    phrase=json.RootElement.GetProperty("text").GetString();
                    if(!string.IsNullOrWhiteSpace(phrase))
                    {
                        recognitionEnabled=false;
                        if(speechActive){speechActive=false;speechFinished=true;}
                    }
                    else phrase=null;
                }
                else
                {
                    // Use Vosk's own partial transcript as an additional speech trigger.
                    // This is more reliable than relying only on a fixed microphone RMS level.
                    using var partial=JsonDocument.Parse(activeRecognizer.PartialResult());
                    string? partialText=partial.RootElement.TryGetProperty("partial",out var ptext)?ptext.GetString():null;
                    if(!string.IsNullOrWhiteSpace(partialText)) partialTranscript=partialText;
                    if(!string.IsNullOrWhiteSpace(partialText) && !speechActive)
                    {
                        speechActive=true;
                        speechFrames=3;
                        silenceFrames=0;
                        speechBegan=true;
                    }
                }
            }
            if(speechBegan) SpeechStarted?.Invoke();
            if(!string.IsNullOrWhiteSpace(partialTranscript)) PartialTranscript?.Invoke(partialTranscript);
            if(speechFinished) SpeechEnded?.Invoke();
            if(!string.IsNullOrWhiteSpace(phrase)) Phrase?.Invoke(phrase.Trim());
        }
        catch(Exception ex){Status?.Invoke("Offline recognition error: "+ex.Message);}
    }

    public void PauseRecognition()
    {
        lock(gate){recognitionEnabled=false;speechActive=false;speechFrames=0;silenceFrames=0;}
        Status?.Invoke("Microphone remains open; speech recognition paused during AI playback.");
    }

    public void ResumeRecognition()
    {
        lock(gate)
        {
            if(input==null || model==null) return;
            if(recognitionEnabled) return;
            var previous=recognizer;
            recognizer=new VoskRecognizer(model,16000f);
            recognizer.SetWords(false);
            recognitionEnabled=true;
            speechActive=false;speechFrames=0;silenceFrames=0;
            previous?.Dispose();
        }
        Status?.Invoke("Microphone stayed open; Vosk is listening for the next sentence.");
    }
    public void Stop()
    {
        WaveInEvent? w; VoskRecognizer? r;
        lock(gate){w=input;input=null;r=recognizer;recognizer=null;recognitionEnabled=false;}
        if(w==null)return;
        try{w.StopRecording();}catch{}
        try{w.Dispose();}catch{}
        try{r?.Dispose();}catch{}
        Status?.Invoke("Offline dictation stopped.");
    }
    public void Dispose(){Stop();lock(gate){model?.Dispose();model=null;}}
}
