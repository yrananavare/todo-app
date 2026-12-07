import { spawn } from "node:child_process";
import { once } from "node:events";

export async function nativeWindowCommand(pid, script) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("A positive native process ID is required");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public class CueAcceptanceWindow {
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
      public delegate bool ChildCallback(IntPtr h,IntPtr p);
      [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h,ChildCallback c,IntPtr p);
      [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
      [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
      [DllImport("user32.dll",EntryPoint="SendMessageW")] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
      public static void TypeText(IntPtr h,string s) {
        SendMessage(h,0x00B1,IntPtr.Zero,new IntPtr(-1));
        SendMessage(h,0x0102,new IntPtr(8),new IntPtr(1));
        foreach(char c in s) SendMessage(h,0x0102,new IntPtr(c),new IntPtr(1));
      }
    }'
    $p=Get-Process -Id ${pid}; ${script}
  `], { env: process.env, timeout: 20000 });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", value => { stdout += value; });
  child.stderr.on("data", value => { stderr += value; });
  const [code, signal] = await once(child, "close");
  if (code !== 0) throw new Error(`Native automation failed (${signal || code}): ${stderr}`);
  return stdout.trim();
}

export function completeNativeFileDialog(pid, path, cancel = false) {
  const literal = path.replace(/'/g, "''");
  return nativeWindowCommand(pid, `
    $root=[System.Windows.Automation.AutomationElement]::RootElement
    $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,${pid})
    $edit=$null; $dialog=$null
    for($i=0;$i -lt 100;$i++){
      $windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
      foreach($w in $windows){
        if($w.Current.ClassName -ne '#32770'){continue}
        foreach($id in @('FileNameControlHost','1148','1001')){
          $candidate=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)))
          if($candidate -ne $null){$edit=$candidate;$dialog=$w;break}
        }
        if($dialog -ne $null){break}
      }
      if($dialog -ne $null){break};Start-Sleep -Milliseconds 100
    }
    if($dialog -eq $null){
      $inventory=@()
      foreach($w in $windows){
        $controls=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        foreach($c in $controls){if($c.Current.AutomationId){$inventory+=($c.Current.ControlType.ProgrammaticName+':'+$c.Current.AutomationId)}}
      }
      throw ('Native file dialog not found; control IDs: '+($inventory -join ','))
    }
    $dialogHandle=[IntPtr]$dialog.Current.NativeWindowHandle
    $owner=0
    [void][CueAcceptanceWindow]::GetWindowThreadProcessId($dialogHandle,[ref]$owner)
    if($owner -ne ${pid}){throw 'File dialog ownership changed'}
    ${cancel ? "" : `
    $script:fileEdit=[IntPtr]::Zero
    $script:fileEditCount=0
    $findEdit=[CueAcceptanceWindow+ChildCallback]{param($h,$unused)
      $class=New-Object System.Text.StringBuilder 256
      [void][CueAcceptanceWindow]::GetClassName($h,$class,256)
      if($class.ToString() -eq 'Edit' -and [CueAcceptanceWindow]::GetDlgCtrlID($h) -in @(1001,1148)){$script:fileEdit=$h;$script:fileEditCount++}
      return $true
    }
    [void][CueAcceptanceWindow]::EnumChildWindows($dialogHandle,$findEdit,[IntPtr]::Zero)
    if($script:fileEditCount -ne 1){throw 'A unique native file-name edit was not found within the owned dialog'}
    [CueAcceptanceWindow]::TypeText($script:fileEdit,'${literal}')
    `}
    $script:action=[IntPtr]::Zero
    $findAction=[CueAcceptanceWindow+ChildCallback]{param($h,$unused)
      $class=New-Object System.Text.StringBuilder 256
      [void][CueAcceptanceWindow]::GetClassName($h,$class,256)
      if($class.ToString() -eq 'Button' -and [CueAcceptanceWindow]::GetDlgCtrlID($h) -eq ${cancel ? "2" : "1"}){$script:action=$h}
      return $true
    }
    [void][CueAcceptanceWindow]::EnumChildWindows($dialogHandle,$findAction,[IntPtr]::Zero)
    if($script:action -eq [IntPtr]::Zero){throw 'Native file dialog action not found'}
    [void][CueAcceptanceWindow]::SendMessage($script:action,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
  `);
}
