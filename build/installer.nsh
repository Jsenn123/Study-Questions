# electron-builder 的自定义 NSIS 钩子，由 package.json 的 nsis.include 引入。
# 唯一目的：卸载时让用户自己决定要不要连题库 / 错题本 / 收藏一起删掉。
#
# 为什么要手写：electron-builder 自带的 deleteAppDataOnUninstall 是个布尔值，
# 只有「删」和「不删」两种，没有「问一下」。所以改用 customUnInstall 宏自己弹窗。
#
# 三档行为：/S 静默 → 保留；带 --delete-app-data → 删（调用方已决定）；否则 → 弹窗问。

!macro customUnInstall
  # 静默卸载（Uninstall.exe /S，比如自动化脚本或企业批量部署）不能卡在弹窗上。
  # 此时按「保留用户数据」处理——删数据是不可逆的，默认值必须选安全的那个。
  IfSilent keepData

  # 调用方若显式带了 --delete-app-data，删数据就是它的明确意图，不必再问。
  # 而且问了也没用：electron-builder 的内置逻辑（uninstaller.nsh 约 216 行起）跑在本宏
  # 之后，它会照命令行再删一次，这里答「否」拦不住——那等于给出一个做不到的承诺。
  # 所以识别到该参数就直接跳过询问，让参数说了算。
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    Goto keepData
  ${EndIf}

  # 注意用 IDYES 跳到删除分支、而不是 IDNO 跳到保留分支：MB_YESNO 被 ESC 或标题栏
  # 关闭按钮取消时返回的是 IDCANCEL（既不是 YES 也不是 NO），写 IDNO 的话它会一路落到
  # 下面的删除代码——相当于"手滑关掉弹窗就把用户数据删了"。改成"只有明确点了是才删"，
  # 其余一切情况（否 / ESC / 关窗 / 静默）都保留。
  # MB_DEFBUTTON2 把默认焦点放在「否」上：MB_YESNO 默认聚焦第一颗按钮（是），而删除
  # 不可逆，顺手敲回车就把数据删了不合适——和上面 IfSilent 的取舍保持一致，默认值取安全的那个。
  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
    "是否同时删除题库、错题本与收藏等用户数据？$\r$\n$\r$\n选择「否」将保留这些数据，重新安装后可继续使用。" \
    IDYES deleteData
  Goto keepData

  deleteData:

  # 用户数据在 %APPDATA% 下，但目录名可能是包名（study-questions）也可能是产品名
  # （在线刷题）——取决于 Electron 打包后 app.getName() 取到的是哪一个，且后续版本
  # 可能变。所以照抄内置卸载逻辑（uninstaller.nsh）的做法把这些候选目录都删一遍，
  # 而不是硬编码某一个，免得将来改名后卸载残留。
  # electron 的用户数据始终落在「当前用户」下，即便是全机器安装也要先把 shell
  # 上下文切回 current，$APPDATA 才指向正确的路径。
  ${if} $installMode == "all"
    SetShellVarContext current
  ${endif}
  RMDir /r "$APPDATA\${APP_FILENAME}"
  !ifdef APP_PRODUCT_FILENAME
    RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
  !endif
  !ifdef APP_PACKAGE_NAME
    RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
  !endif
  ${if} $installMode == "all"
    SetShellVarContext all
  ${endif}

  keepData:
!macroend
