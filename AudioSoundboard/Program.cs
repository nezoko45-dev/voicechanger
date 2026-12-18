using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Windows.Forms;
using NAudio.Wave;

internal static class Program {
 static readonly string LogPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AudioSoundboard","startup.log");
 static void Log(string message){try{Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);File.AppendAllText(LogPath,$"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] {message}{Environment.NewLine}");}catch{}}
 [STAThread] static void Main(){
  Log("Audio Soundboard process started.");
  try{
   Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
   Application.ThreadException+=(_,e)=>{Log("UI exception: "+e.Exception);MessageBox.Show("Audio Soundboard encountered an error:\n\n"+e.Exception.Message+"\n\nDetails: "+LogPath,"Audio Soundboard error",MessageBoxButtons.OK,MessageBoxIcon.Error);};
   AppDomain.CurrentDomain.UnhandledException+=(_,e)=>Log("Unhandled exception: "+e.ExceptionObject);
   ApplicationConfiguration.Initialize();
   Log("WinForms initialized; opening soundboard window.");
   Application.Run(new SoundboardForm());
   Log("Soundboard window closed normally.");
  }catch(Exception ex){
   Log("FATAL startup error: "+ex);
   try{MessageBox.Show("Audio Soundboard could not start.\n\n"+ex.Message+"\n\nFull details: "+LogPath,"Audio Soundboard startup error",MessageBoxButtons.OK,MessageBoxIcon.Error);}catch{}
  }
 }
}

public sealed class SoundboardForm : Form {
 readonly AudioChannel footsteps=new(true);
 readonly AudioChannel[] players=Enumerable.Range(0,5).Select(_=>new AudioChannel(false)).ToArray();
 readonly string[] files=new string[6]; readonly Label[] labels=new Label[6]; readonly ComboBox output=new();
 readonly Label status=new(); readonly LowLevelKeyboardHook hook; bool wDown,closing,changing;
 readonly HashSet<int> keysDown=new();
 int outputDevice=-1;
 public SoundboardForm(){
  Text="Audio Soundboard"; Width=610; Height=445; StartPosition=FormStartPosition.CenterScreen; FormBorderStyle=FormBorderStyle.FixedDialog; MaximizeBox=false;
  Controls.Add(new Label{Text="Global hotkeys — works while another app (such as VRChat) is focused.",Left=18,Top=12,Width=560,Height=30});
  Controls.Add(new Label{Text="Audio output:",Left=18,Top=48,Width=95});
  output.Left=112; output.Top=44; output.Width=365; output.DropDownStyle=ComboBoxStyle.DropDownList; output.SelectedIndexChanged+=(_,_)=>ApplyOutput(); Controls.Add(output);
  var refresh=new Button{Text="Refresh",Left=485,Top=43,Width=85,Height=28}; refresh.Click+=(_,_)=>RefreshDevices(); Controls.Add(refresh);
  AddRow(0,"W — Footsteps (loops while held)",88); for(int i=1;i<=5;i++) AddRow(i,$"F{i} — Sound {i}",135+(i-1)*42);
  status.Text="Native Windows audio playback. WAV and MP3 files supported."; status.SetBounds(18,395,555,25); Controls.Add(status);
  RefreshDevices(); hook=new LowLevelKeyboardHook(OnKey); hook.Install(); FormClosing+=(_,_)=>Cleanup();
 }
 void AddRow(int i,string title,int top){
  Controls.Add(new Label{Text=title,Left=18,Top=top+7,Width=255});
  var label=new Label{Text="No file selected",Left=275,Top=top+7,Width=195,AutoEllipsis=true}; labels[i]=label; Controls.Add(label);
  var b=new Button{Text="Choose…",Left=485,Top=top,Width=85,Height=29}; b.Click+=(_,_)=>Choose(i); Controls.Add(b);
 }
 void Choose(int i){
  using var d=new OpenFileDialog{Title="Choose audio file",Filter="Supported audio|*.wav;*.mp3|WAV files|*.wav|MP3 files|*.mp3|All files|*.*",CheckFileExists=true};
  if(d.ShowDialog(this)!=DialogResult.OK)return; files[i]=d.FileName; labels[i].Text=Path.GetFileName(d.FileName); labels[i].ForeColor=System.Drawing.Color.DarkGreen;
 }
 void RefreshDevices(){
  changing=true;
  try{
   string? prev=(output.SelectedItem as Choice)?.Id; output.Items.Clear(); output.Items.Add(new Choice(-1,"System default"));
   for(int i=0;i<WaveOut.DeviceCount;i++){var caps=WaveOut.GetCapabilities(i);output.Items.Add(new Choice(i,caps.ProductName));}
   int selected=0;for(int i=1;i<output.Items.Count;i++)if(((Choice)output.Items[i]!).Id.ToString()==prev){selected=i;break;}
   output.SelectedIndex=selected;status.Text=$"{WaveOut.DeviceCount} Windows audio output device(s) found.";
  }catch(Exception ex){output.Items.Clear();output.Items.Add(new Choice(-1,"System default"));output.SelectedIndex=0;status.Text="Device enumeration issue: "+ex.Message;}
  finally{changing=false;}
 }
 void ApplyOutput(){
  if(changing||output.SelectedItem is not Choice c)return;
  outputDevice=c.Id;
  footsteps.SetDevice(outputDevice);foreach(var p in players)p.SetDevice(outputDevice);
  status.Text=c.Id<0?"Using system default output.":"Output: "+c.Name;
 }
 void OnKey(int vk,bool down){
  if(closing||IsDisposed||!IsHandleCreated)return;
  try{BeginInvoke(new Action(()=>HandleKey(vk,down)));}catch(InvalidOperationException){}
 }
 void HandleKey(int vk,bool down){
  if(closing)return;
  if(vk==0x57){if(down&&!wDown){wDown=true;PlayFootsteps();}else if(!down&&wDown){wDown=false;footsteps.Stop();}return;}
  if(vk>=0x70&&vk<=0x74){if(down){if(keysDown.Add(vk))PlaySound(vk-0x70);}else keysDown.Remove(vk);}
 }
 void PlayFootsteps(){if(!string.IsNullOrWhiteSpace(files[0])&&File.Exists(files[0]))footsteps.Play(files[0],outputDevice);}
 void PlaySound(int i){string f=files[i+1];if(!string.IsNullOrWhiteSpace(f)&&File.Exists(f))players[i].Play(f,outputDevice);}
 void Cleanup(){closing=true;hook.Dispose();footsteps.Dispose();foreach(var p in players)p.Dispose();}
 sealed class Choice{public int Id{get;}public string Name{get;}public Choice(int id,string name){Id=id;Name=name;}public override string ToString()=>Name;}
}

internal sealed class AudioChannel : IDisposable {
 readonly bool loop; readonly object gate=new(); WaveOutEvent? output; AudioFileReader? reader; int device=-1; bool stopping;
 public AudioChannel(bool shouldLoop){loop=shouldLoop;}
 public void SetDevice(int id){lock(gate){device=id;}}
 public void Play(string path,int device){
  Stop();
  lock(gate){
   try{
    stopping=false;device=device;
    reader=new AudioFileReader(path);
    output=new WaveOutEvent{DeviceNumber=device<0?-1:device};
    output.PlaybackStopped+=PlaybackStopped;
    output.Init(reader);output.Play();
   }catch{DisposeCurrent();}
  }
 }
 void PlaybackStopped(object? sender,StoppedEventArgs e){
  lock(gate){
   if(stopping||!loop||reader==null||output==null)return;
   try{reader.Position=0;output.Play();}catch{DisposeCurrent();}
  }
 }
 public void Stop(){lock(gate){stopping=true;DisposeCurrent();}}
 void DisposeCurrent(){
  if(output!=null){output.PlaybackStopped-=PlaybackStopped;try{output.Stop();}catch{}output.Dispose();output=null;}
  reader?.Dispose();reader=null;
 }
 public void Dispose()=>Stop();
}

internal sealed class LowLevelKeyboardHook:IDisposable{
 const int WH_KEYBOARD_LL=13,WM_KEYDOWN=0x100,WM_KEYUP=0x101,WM_SYSKEYDOWN=0x104,WM_SYSKEYUP=0x105;
 delegate IntPtr HookProc(int code,IntPtr wp,IntPtr lp);readonly HookProc proc;readonly Action<int,bool> callback;IntPtr handle;
 public LowLevelKeyboardHook(Action<int,bool> cb){callback=cb;proc=Callback;}
 public void Install()=>handle=SetWindowsHookEx(WH_KEYBOARD_LL,proc,GetModuleHandle(null),0);
 IntPtr Callback(int code,IntPtr wp,IntPtr lp){if(code>=0){int m=wp.ToInt32();bool down=m==WM_KEYDOWN||m==WM_SYSKEYDOWN;bool up=m==WM_KEYUP||m==WM_SYSKEYUP;if(down||up)callback(System.Runtime.InteropServices.Marshal.ReadInt32(lp),down);}return CallNextHookEx(handle,code,wp,lp);}
 public void Dispose(){if(handle!=IntPtr.Zero){UnhookWindowsHookEx(handle);handle=IntPtr.Zero;}}
 [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]static extern IntPtr SetWindowsHookEx(int id,HookProc p,IntPtr mod,uint tid);
 [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]static extern bool UnhookWindowsHookEx(IntPtr h);
 [System.Runtime.InteropServices.DllImport("user32.dll")]static extern IntPtr CallNextHookEx(IntPtr h,int c,IntPtr w,IntPtr l);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Auto)]static extern IntPtr GetModuleHandle(string? n);
}
