// `tt init <shell>`: the code that puts `tt prompt` in a shell's prompt. It's
// printed for the shell to run at startup, so updating tt updates it too.
//
// Each snippet keeps the prompt that was there before and adds the running
// task to it. Running it twice changes nothing. `tt prompt` runs on every
// redraw, so the time updates whenever the prompt is drawn, not every second.
// Keep these ASCII-only: Windows PowerShell 5.1 may read them in the ANSI
// code page.

import type { Shell } from "./cli";

export const INIT: Record<Shell, string> = {
  // The right prompt, before whatever it showed already. The old prompt runs
  // first, so it still sees the last command's $status.
  fish: `# TinyTime: show the running task in the right prompt.
# Added to config.fish by: tt init fish | source
if not functions -q _tt_original_right_prompt
    if functions -q fish_right_prompt
        functions -c fish_right_prompt _tt_original_right_prompt
    else
        function _tt_original_right_prompt
        end
    end
    function fish_right_prompt
        set -l original (_tt_original_right_prompt)
        set -l segment (command tt prompt 2>/dev/null)
        string join ' ' -- $segment $original
    end
end
`,

  // The start of PS1. bash expands $(...) in PS1 each time it draws the
  // prompt. The function hands back $? unchanged, for prompts that show it.
  bash: `# TinyTime: show the running task at the start of the prompt.
# Added to ~/.bashrc by: eval "$(tt init bash)"
__tt_prompt() {
  local last_status=$? segment
  segment=$(command tt prompt 2>/dev/null)
  [ -n "$segment" ] && printf '%s ' "$segment"
  return $last_status
}
case "$PS1" in
  *__tt_prompt*) ;;
  *) PS1='$(__tt_prompt)'"$PS1" ;;
esac
`,

  // The start of the prompt function's text. $LASTEXITCODE is put back, so
  // scripts and prompts that read it see the user's last command, not tt's.
  powershell: `# TinyTime: show the running task at the start of the prompt.
# Added to $PROFILE by: Invoke-Expression ((& tt init powershell) -join "\`n")
if (-not (Test-Path Function:\\__ttOriginalPrompt)) {
    Set-Item Function:\\global:__ttOriginalPrompt -Value $function:prompt
    function global:prompt {
        $original = __ttOriginalPrompt
        $exitCode = $global:LASTEXITCODE
        try { $segment = (& tt prompt 2>$null) -join '' } catch { $segment = '' }
        $global:LASTEXITCODE = $exitCode
        if ($segment) { "$segment $original" } else { $original }
    }
}
`,
};
