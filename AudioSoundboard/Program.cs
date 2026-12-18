using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Windows.Forms;
using LibVLCSharp.Shared;

internal static class Program {
 static readonly string LogPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AudioSoundboard","startup.log");
 static void Log(string message){try{Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);File.AppendAllText(LogPath,$"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] {message}{Environment.NewLine}");}catch{}}
 [STAThread] static void Main(){
  Log("Audio Soundboard process started.");
  try{
   Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
   Application.ThreadException+=(_,e)=>{Log("UI exception: "+e.Exception);MessageBox.Show("Audio Soundboard encountered an error:\n\n"+e.Exception.Message+"\n\nDetails: "+LogPath,"Audio Soundboard error",MessageBoxButtons.OK,MessageBoxIcon.Error);};
   AppDomain.CurrentDomain.UnhandledException+=(_,e)=>Log("Unhandled exception: "+e.ExceptionObject);
   Log("Initializing LibVLC.");
   Core.Initialize();
   Log("LibVLC initialized.");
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
 readonly LibVLC vlc; readonly MediaPlayer footsteps; readonly MediaPlayer[] players=new MediaPlayer[5];
 readonly string[] files=new string[6]; readonly Label[] labels=new Label[6]; readonly ComboBox output=new();
 readonly Label status=new(); readonly LowLevelKeyboardHook hook; bool wDown,closing,changing;
 readonly HashSet<int> keysDown=new();
 public SoundboardForm(){
  Text="Audio Soundboard"; Width=610; Height=445; StartPosition=FormStartPosition.CenterScreen; FormBorderStyle=FormBorderStyle.FixedDialog; MaximizeBox=false;
  vlc=new LibVLC("--no-video","--quiet"); footsteps=new MediaPlayer(vlc); for(int i=0;i<5;i++) players[i]=new MediaPlayer(vlc);
  Controls.Add(new Label{Text="Global hotkeys — works while another app (such as VRChat) is focused.",Left=18,Top=12,Width=560,Height=30});
  Controls.Add(new Label{Text="Audio output:",Left=18,Top=48,Width=95});
  output.Left=112; output.Top=44; output.Width=365; output.DropDownStyle=ComboBoxStyle.DropDownList; output.SelectedIndexChanged+=(_,_)=>ApplyOutput(); Controls.Add(output);
  var refresh=new Button{Text="Refresh",Left=485,Top=43,Width=85,Height=28}; refresh.Click+=(_,_)=>RefreshDevices(); Controls.Add(refresh);
  AddRow(0,"W — Footsteps (loops while held)",88); for(int i=1;i<=5;i++) AddRow(i,$"F{i} — Sound {i}",135+(i-1)*42);
  status.Text="Output selection applies to footsteps and F1–F5."; status.SetBounds(18,395,555,25); Controls.Add(status);
  RefreshDevices(); hook=new LowLevelKeyboardHook(OnKey); hook.Install(); FormClosing+=(_,_)=>Cleanup();
 }
 void AddRow(int i,string title,int top){
  Controls.Add(new Label{Text=title,Left=18,Top=top+7,Width=255});
  var label=new Label{Text="No file selected",Left=275,Top=top+7,Width=195,AutoEllipsis=true}; labels[i]=label; Controls.Add(label);
  var b=new Button{Text="Choose…",Left=485,Top=top,Width=85,Height=29}; b.Click+=(_,_)=>Choose(i); Controls.Add(b);
 }
 void Choose(int i){
  using var d=new OpenFileDialog{Title="Choose audio file",Filter="Audio files|*.wav;*.mp3;*.ogg;*.flac;*.m4a;*.aac;*.wma;*.aiff;*.aif;*.opus;*.mp4;*.mkv;*.webm;*.ape;*.ac3;*.dts|All files|*.*",CheckFileExists=true};
  if(d.ShowDialog(this)!=DialogResult.OK)return; files[i]=d.FileName; labels[i].Text=Path.GetFileName(d.FileName); labels[i].ForeColor=System.Drawing.Color.DarkGreen;
 }
 void RefreshDevices(){
  changing=true;
  try{
   string? prev=(output.SelectedItem as Choice)?.Id; output.Items.Clear(); output.Items.Add(new Choice(null,"System default"));
   var devices=footsteps.AudioOutputDeviceEnum;
   if(devices!=null) foreach(var d in devices){string id=d.DeviceIdentifier??""; string name=d.Description??id; if(id!=""&&!output.Items.Cast<Choice>().Any(x=>x.Id==id)) output.Items.Add(new Choice(id,name));}
   int selected=0; for(int i=1;i<output.Items.Count;i++) if(((Choice)output.Items[i]!).Id==prev){selected=i;break;}
   output.SelectedIndex=selected; status.Text=$"{output.Items.Count-1} named output device(s) found.";
  }catch(Exception ex){output.Items.Clear();output.Items.Add(new Choice(null,"System default"));output.SelectedIndex=0;status.Text="Device enumeration issue: "+ex.Message;}
  finally{changing=false;}
 }
 void ApplyOutput(){
  if(changing||output.SelectedItem is not Choice c)return;
  try{SetDevice(footsteps,c.Id);foreach(var p in players)SetDevice(p,c.Id);status.Text=c.Id==null?"Using system default output.":"Output: "+c.Name;}
  catch(Exception ex){status.Text="Could not change output: "+ex.Message;}
 }
 static void SetDevice(MediaPlayer p,string? id){if(!string.IsNullOrWhiteSpace(id))p.SetOutputDevice(id);}
 void OnKey(int vk,bool down){
  if(closing||IsDisposed||!IsHandleCreated)return;
  try{BeginInvoke(new Action(()=>HandleKey(vk,down)));}catch(InvalidOperationException){}
 }
 void HandleKey(int vk,bool down){
  if(closing)return;
  if(vk==0x57){if(down&&!wDown){wDown=true;PlayFootsteps();}else if(!down&&wDown){wDown=false;footsteps.Stop();}return;}
  if(vk>=0x70&&vk<=0x74){if(down){if(keysDown.Add(vk))PlaySound(vk-0x70);}else keysDown.Remove(vk);}
 }
 void PlayFootsteps(){if(string.IsNullOrWhiteSpace(files[0])||!File.Exists(files[0]))return;footsteps.Stop();using var m=new Media(vlc,new Uri(files[0]));m.AddOption(":input-repeat=65535");footsteps.Play(m);}
 void PlaySound(int i){string f=files[i+1];if(string.IsNullOrWhiteSpace(f)||!File.Exists(f))return;players[i].Stop();using var m=new Media(vlc,new Uri(f));players[i].Play(m);}
 void Cleanup(){closing=true;hook.Dispose();footsteps.Stop();footsteps.Dispose();foreach(var p in players){p.Stop();p.Dispose();}vlc.Dispose();}
 sealed class Choice{public string? Id{get;} public string Name{get;} public Choice(string? id,string name){Id=id;Name=name;} public override string ToString()=>Name;}
}
internal sealed class LowLevelKeyboardHook:IDisposable{
 const int WH_KEYBOARD_LL=13,WM_KEYDOWN=0x100,WM_KEYUP=0x101,WM_SYSKEYDOWN=0x104,WM_SYSKEYUP=0x105;
 delegate IntPtr HookProc(int code,IntPtr wp,IntPtr lp); readonly HookProc proc; readonly Action<int,bool> callback; IntPtr handle;
 public LowLevelKeyboardHook(Action<int,bool> cb){callback=cb;proc=Callback;}
 public void Install()=>handle=SetWindowsHookEx(WH_KEYBOARD_LL,proc,GetModuleHandle(null),0);
 IntPtr Callback(int code,IntPtr wp,IntPtr lp){if(code>=0){int m=wp.ToInt32();bool down=m==WM_KEYDOWN||m==WM_SYSKEYDOWN;bool up=m==WM_KEYUP||m==WM_SYSKEYUP;if(down||up)callback(System.Runtime.InteropServices.Marshal.ReadInt32(lp),down);}return CallNextHookEx(handle,code,wp,lp);}
 public void Dispose(){if(handle!=IntPtr.Zero){UnhookWindowsHookEx(handle);handle=IntPtr.Zero;}}
 [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]static extern IntPtr SetWindowsHookEx(int id,HookProc p,IntPtr mod,uint tid);
 [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]static extern bool UnhookWindowsHookEx(IntPtr h);
 [System.Runtime.InteropServices.DllImport("user32.dll")]static extern IntPtr CallNextHookEx(IntPtr h,int c,IntPtr w,IntPtr l);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Auto)]static extern IntPtr GetModuleHandle(string? n);
}
