# Windows PowerShell 5.1. This script is embedded; it is never read from disk at runtime.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$groups = @{
    WeChat='wechat'; Weixin='wechat'; QQ='qq'; TIM='qq'
    WXWork='office'; Feishu='office'; DingTalk='office'
    WINWORD='office'; EXCEL='office'; POWERPNT='office'
    wps='office'; et='office'; wpp='office'; notepad='editor'
}
$blocked = '密码|验证(码|身份)|密钥|口令|付款|支付|转账|收款|登录|安全中心|授权码|password|passcode|security code|sign in|login|two.factor|banking|payment'
$navigation = '^(上一页|下一页|下一条|上一条|查看详情|展开|展开全文|全部展开|收起|上一张|下一张|更多|返回|加载更多|刷新|搜索|查找|next|previous|more|search|expand|back|refresh)$'
$sendName = '^(发送|发送\s*[(（]&?S[)）]|Send)$'
$script:message = '读取窗口失败。请将应用恢复到桌面，或改用粘贴文字。'

function Get-SupportedWindow($process) {
    try {
        $pname = $process.ProcessName
        if (-not $groups.ContainsKey($pname)) { return }
        $handle = $process.MainWindowHandle
        $title = $process.MainWindowTitle
        if ($handle -eq 0 -or [string]::IsNullOrWhiteSpace($title) -or $title -match $blocked -or $title.Length -gt 512) { return }
        return [pscustomobject]@{ id=([string]$process.Id + '-' + [string]$handle.ToInt64()); process=$pname; title=$title; group=$groups[$pname] }
    } catch { return }
}

function Get-CurrentWindow($item) {
    $script:message = '目标窗口已改变，请重新选择。'
    if ($item.id -notmatch '^([0-9]+)-([0-9]+)$') { throw 'stale' }
    $process = Get-Process -Id ([int]$Matches[1])
    $current = Get-SupportedWindow $process
    if (-not $current -or $current.id -cne $item.id -or $current.process -ine $item.process -or $current.title -cne $item.title) { throw 'stale' }
    return $process.MainWindowHandle
}

function Use-Focus($handle) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WindowActivation {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd,int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
'@
    if ([WindowActivation]::IsIconic($handle)) {
        [void][WindowActivation]::ShowWindowAsync($handle,9)
    }
    [void][WindowActivation]::SetForegroundWindow($handle)
}

# Capture only the explicitly selected application, never a rectangle of the desktop.
# PrintWindow does not include windows from other applications obscuring this one.
function Read-WindowImage($handle) {
    $script:message = '系统未提供窗口图像或本地 OCR 语言包。请恢复窗口并安装中文语言包，或粘贴文字。'
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    Add-Type -ReferencedAssemblies 'System.Drawing.dll' -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.IO;
public static class WindowImage {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out Rect rectangle);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hWnd,IntPtr hdcBlt,uint flags);
    public static byte[] Capture(IntPtr handle) {
        Rect r;
        if (IsIconic(handle) || !GetWindowRect(handle,out r)) throw new InvalidOperationException();
        int w=r.right-r.left, h=r.bottom-r.top;
        if (w<=25 || h<=25 || w>6000 || h>6000 || (long)w*h>16000000) throw new InvalidOperationException();
        using (var bmp=new Bitmap(w,h)) {
            using (var graphics=Graphics.FromImage(bmp)) {
                IntPtr dc=graphics.GetHdc();
                try { if (!PrintWindow(handle,dc,2)) throw new InvalidOperationException(); }
                finally { graphics.ReleaseHdc(dc); }
            }
            using (var stream=new MemoryStream()) {
                bmp.Save(stream,System.Drawing.Imaging.ImageFormat.Png);
                return stream.ToArray();
            }
        }
    }
}
'@
    [void][Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
    [void][Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
    [void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    [void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    [void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    [void][Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Wait-Result($operation,$resultType) {
        $task = $asTask.MakeGenericMethod($resultType).Invoke($null,@($operation))
        return $task.GetAwaiter().GetResult()
    }
    $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (-not $engine) { throw 'no language' }
    $capture=[WindowImage]::Capture($handle)
    $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $writer=[Windows.Storage.Streams.DataWriter]::new($stream.GetOutputStreamAt(0))
    try {
        $writer.WriteBytes($capture)
        [void](Wait-Result $writer.StoreAsync() ([uint32]))
        $stream.Seek(0)
        $decoder=Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap=Wait-Result $decoder.GetSoftwareBitmapAsync() ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result=Wait-Result $engine.RecognizeAsync($bitmap) ([Windows.Media.Ocr.OcrResult])
        $text=($result.Lines | ForEach-Object { $_.Text }) -join [Environment]::NewLine
        if ([string]::IsNullOrWhiteSpace($text)) { throw 'no text' }
        return $text.Substring(0,[Math]::Min($text.Length,20000))
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        $writer.Dispose()
        $stream.Dispose()
    }
}

function Read-Controls($handle,$request) {
    $script:message='当前应用未开放辅助功能。可以使用本机识字或粘贴文字。'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
    $bounds=$root.Current.BoundingRectangle
    if ($root.Current.IsOffscreen -or $bounds.IsEmpty) { throw 'not visible' }
    $items=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    $lines=New-Object System.Collections.Generic.List[string]
    $fields=@()
    $buttons=@()
    $sends=@()
    $count=0
    $social=$request.window.group -in @('wechat','qq')
    $target=$request.target
    $selected=0
    $headings=0
    $matchedTitle=$social -and $target -and ($request.window.title -ceq $target)
    $max=[Math]::Min($items.Count,2500)
    $partial=($items.Count -gt $max)
    for ($i=0; $i -lt $max; $i++) {
        try {
            $element=$items[$i]
            $props=$element.Current
            if ($props.IsOffscreen -or $props.IsPassword -or $props.BoundingRectangle.IsEmpty) { continue }
            $box=$props.BoundingRectangle
            if (-not $box.IntersectsWith($bounds)) { continue }
            $kind=$props.ControlType.ProgrammaticName
            $label=([string]$props.Name).Trim()
            if ($label -match $blocked) { continue }
            $rid=($element.GetRuntimeId() -join '-')
            if ($kind -in @('ControlType.Text','ControlType.ListItem','ControlType.Document','ControlType.HeaderItem','ControlType.DataItem','ControlType.Edit')) {
                $line=$label
                if ($kind -in @('ControlType.Document','ControlType.Edit') -and -not $social) {
                    $pattern=$null
                    if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) {
                        $line=$pattern.DocumentRange.GetText(12000)
                    }
                }
                if ($line -and $count -lt 20000 -and $line -notmatch $blocked -and ($lines.Count -eq 0 -or $lines[$lines.Count-1] -cne $line)) {
                    $line=$line.Substring(0,[Math]::Min($line.Length,20000-$count))
                    $lines.Add($line)
                    $count+=$line.Length+2
                }
                if ($social -and $target -and $label -ceq $target) {
                    if ($kind -eq 'ControlType.ListItem') {
                        $pattern=$null
                        if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern) -and $pattern.Current.IsSelected) { $selected++ }
                    }
                    if ($kind -in @('ControlType.Text','ControlType.HeaderItem') -and $box.Top -le ($bounds.Top + [Math]::Min(125.0,$bounds.Height*0.20)) -and $box.Left -gt ($bounds.Left + $bounds.Width*0.23)) { $headings++ }
                }
            }
            if (-not $props.IsEnabled -or -not $rid -or $label.Length -gt 100) { continue }
            $pattern=$null
            if ($kind -eq 'ControlType.Button' -and $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {
                $ref=@{ id=$rid; label=$label; pattern=$pattern; element=$element }
                if ($label -match $navigation) { $buttons+=$ref }
                if ($social -and $label -match $sendName) { $sends+=$ref }
            }
            if (($social -or $request.window.group -eq 'editor') -and $kind -in @('ControlType.Edit','ControlType.Document') -and $label -notmatch '查找|搜索|地址|命令|search|address|command') {
                if ($social -and $box.Bottom -lt ($bounds.Top + $bounds.Height*0.62)) { continue }
                if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and -not $pattern.Current.IsReadOnly) {
                    $fields+=@{id=$rid;label=$label;pattern=$pattern;element=$element}
                }
            }
        } catch { continue }
    }
    $controls=@()
    foreach ($b in ($buttons | Select-Object -First 25)) { $controls+=@{id=$b.id;label=$b.label;kind='press'} }
    $editable=($fields.Count -eq 1 -and -not $partial)
    if ($editable) {
        $field=$fields[0]
        $existing=[string]$field.pattern.Current.Value
        if ($existing -ceq '') {
            $name=if ($social) {'填入聊天草稿'} else {'填入空白文档'}
            $controls+=@{id=$field.id;label=$name;kind='fill'}
        } elseif ($social -and $sends.Count -eq 1) {
            $controls+=@{id=$sends[0].id;label=$sends[0].label;kind='send'}
        }
    }
    $view=@{window=$request.window; controls=$controls; text=($lines -join [Environment]::NewLine)}
    if ($request.action -eq 'read') {
        if ($partial -or $count -ge 20000) { $view.notice='当前窗口内容较长，仅显示部分文字。' }
        elseif (-not $lines.Count) { $view.notice='未找到可读文字。可以使用本机识字，或粘贴选中的文字。' }
        return $view
    }
    $script:message='目标已变化或无法唯一识别控件，未执行。请回到应用核对。'
    [void](Get-CurrentWindow $request.window)
    $matchesControl=@($controls | Where-Object { $_.id -ceq $request.control.id -and $_.kind -ceq $request.action -and $_.label -ceq $request.control.label })
    if ($matchesControl.Count -ne 1) { throw 'stale' }
    $notice='已请求操作，请在原应用核对结果。'
    switch ($request.action) {
        'press' {
            $candidate=@($buttons | Where-Object { $_.id -ceq $request.control.id -and $_.label -ceq $request.control.label })
            if ($candidate.Count -ne 1 -or $candidate[0].element.Current.Name.Trim() -cne $request.control.label) { throw 'stale' }
            $candidate[0].pattern.Invoke()
        }
        'fill' {
            if (-not $editable -or $field.element.Current.IsPassword -or $field.element.Current.IsOffscreen -or $field.pattern.Current.Value -cne '') { throw 'stale' }
            $field.pattern.SetValue([string]$request.value)
            $notice='已填入草稿，没有发送。请核对应用内的内容。'
        }
        'send' {
            $script:message='未能同时确认会话名称和草稿全文，未发送。请在原应用手动核对。'
            if (-not $social -or -not $editable -or $sends.Count -ne 1 -or -not $target) { throw 'target' }
            if (-not $matchedTitle -and ($headings -ne 1 -or $selected -ne 1)) { throw 'target' }
            if ($sends[0].element.Current.Name.Trim() -cne $request.control.label -or $sends[0].element.Current.IsOffscreen -or $field.element.Current.IsOffscreen -or $field.element.Current.IsPassword) { throw 'stale' }
            if ($field.pattern.Current.Value -cne [string]$request.value) { throw 'draft' }
            [void](Get-CurrentWindow $request.window)
            $script:message='发送请求的结果不确定。请先检查原应用，避免重复发送。'
            $sends[0].pattern.Invoke()
            $notice='已触发发送，请在原应用确认送达情况。'
        }
        default { throw 'action' }
    }
    return @{notice=$notice;window=$request.window;controls=@();text=''}
}

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($request.action -eq 'list') {
        $windows=@(Get-Process | ForEach-Object { Get-SupportedWindow $_ } | Select-Object -First 80)
        $result=@{windows=$windows;controls=@();text=''}
    } else {
        $handle=Get-CurrentWindow $request.window
        switch ($request.action) {
            'focus' { Use-Focus $handle; $result=@{notice='已请求显示所选窗口。'} }
            'ocr' {
                $text=Read-WindowImage $handle
                [void](Get-CurrentWindow $request.window)
                $result=@{window=$request.window;text=$text;controls=@();notice='由本机 OCR 识别，可能有错字。请检查后再使用。'}
            }
            default { $result=Read-Controls $handle $request }
        }
    }
} catch {
    $result=@{error=$script:message}
}
[Console]::Out.Write((ConvertTo-Json -InputObject $result -Depth 6 -Compress))
