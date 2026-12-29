/** Startup scripts that make PowerShell and bash user shells emit OSC 133 command marks and OSC 7 directories. */
import { shellKind } from './shells.ts'
import type { TerminalShell } from './types.ts'

/** Launch changes for an integrated shell: replacement arguments and added environment variables. */
export interface ShellIntegrationLaunch {
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/** Arguments of the default PowerShell profile; only this exact list is integrated. */
const PWSH_ARGS = ['-NoLogo']
/** Arguments of the default bash profile; only this exact list is integrated. */
const BASH_ARGS = ['-i']

/**
 * PowerShell 5.1 and 7 script run by `-EncodedCommand` after the profile. It wraps the prompt and PSReadLine's
 * read-line hook, and installs nothing in Constrained Language Mode or without PSReadLine. The first statement of
 * `prompt` reads `$?` and calls the original prompt in one assignment so that prompt still sees the command's status.
 */
export const PWSH_SCRIPT = `if ($global:__dsh_si -or $ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { return }
if (-not $function:prompt -or -not $function:PSConsoleHostReadLine) { return }
$global:__dsh_si = @{ Prompt = $function:prompt; ReadLine = $function:PSConsoleHostReadLine; Ran = $false }
& {
  $e = [string][char]27
  $b = [string][char]7
  $a = $e + ']133;A' + $b
  $ok = $e + ']133;D;0' + $b + $a
  $global:__dsh_si.Output = $e + ']133;C' + $b
  $global:__dsh_si.Input = $e + ']133;B' + $b
  $global:__dsh_si.Directory = $e + ']7;{0}' + $b
  $global:__dsh_si.Ended = @{
    $false = @{ $true = @{ $true = $a; $false = $a }; $false = @{ $true = $a; $false = $a } }
    $true = @{
      $true = @{ $true = $ok; $false = $ok }
      $false = @{ $true = $e + ']133;D;{0}' + $b + $a; $false = $e + ']133;D;1' + $b + $a }
    }
  }
}
function global:prompt {
  $__dsh_ok, $null, $__dsh_text = $?, [Console]::Write($global:__dsh_si.Ended[$global:__dsh_si.Ran][$?][[bool]$global:LASTEXITCODE] -f $global:LASTEXITCODE), (& $global:__dsh_si.Prompt)
  $global:__dsh_si.Ran = $false
  $__dsh_text = [string]@($__dsh_text)[0]
  if ($__dsh_text -eq '') { $__dsh_text = 'PS>' }
  $__dsh_at = $ExecutionContext.SessionState.Path.CurrentLocation
  if ($__dsh_at.Provider.Name -eq 'FileSystem') { $__dsh_text = ($global:__dsh_si.Directory -f ([Uri]$__dsh_at.ProviderPath).AbsoluteUri) + $__dsh_text }
  $__dsh_text + $global:__dsh_si.Input
}
function global:PSConsoleHostReadLine {
  $__dsh_line = & $global:__dsh_si.ReadLine
  if (-not [string]::IsNullOrWhiteSpace($__dsh_line)) {
    $global:__dsh_si.Ran = $true
    [Console]::Write($global:__dsh_si.Output)
  }
  $__dsh_line
}
`

/**
 * bash 4.4+ script evaluated once from the inherited `PROMPT_COMMAND`, after the rc files ran. It replaces its own
 * `PROMPT_COMMAND` entry with a hook, stops exporting `PROMPT_COMMAND`, and adds marks to `PS1` and `PS0`. Its own
 * variable then holds the hook's name, unexported, so a copy of the entry that an rc file saved elsewhere before
 * replacing `PROMPT_COMMAND` still runs the hook. Older bash turns the entry into the no-op `:`, because an empty
 * replacement leaves a syntax error in values such as `entry; other`. Every variable the rc files may leave unset is
 * read with a default, because they may also set `nounset`. Non-ASCII path characters are encoded by their
 * first byte only.
 */
export const BASH_SCRIPT = `if [[ -z \${__dsh_si-} && $- == *i* ]] && (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  __dsh_si=1
  __dsh_si_ran=0
  __dsh_si_dir=
  __dsh_si_uri=
  __dsh_si_precmd() {
    local __dsh_si_status=$?
    if [[ $__dsh_si_ran == 1 ]]; then
      __dsh_si_ran=0
      builtin printf '\\e]133;D;%s\\a' "$__dsh_si_status"
    fi
    if [[ $PWD != "$__dsh_si_dir" ]]; then
      __dsh_si_dir=$PWD
      local __dsh_si_path=$PWD __dsh_si_char __dsh_si_index LC_ALL=C
      [[ -z \${MSYSTEM-} ]] || __dsh_si_path=/$(builtin pwd -W 2>/dev/null)
      __dsh_si_uri=
      for (( __dsh_si_index = 0; __dsh_si_index < \${#__dsh_si_path}; __dsh_si_index++ )); do
        __dsh_si_char=\${__dsh_si_path:__dsh_si_index:1}
        case $__dsh_si_char in
          [a-zA-Z0-9/._~:-]) __dsh_si_uri+=$__dsh_si_char ;;
          *) builtin printf -v __dsh_si_char '%%%02X' "'$__dsh_si_char"; __dsh_si_uri+=$__dsh_si_char ;;
        esac
      done
    fi
    builtin printf '\\e]7;file://%s%s\\a\\e]133;A\\a' "\${HOSTNAME-}" "$__dsh_si_uri"
    [[ \${PS1-} == *'133;B'* ]] || PS1+='\\[\\e]133;B\\a\\]'
    return "$__dsh_si_status"
  }
  if [[ $(builtin declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a'* ]]; then
    for __dsh_si_index in "\${!PROMPT_COMMAND[@]}"; do
      [[ \${PROMPT_COMMAND[__dsh_si_index]} != 'eval "$DSH_SHELL_INTEGRATION"' ]] || PROMPT_COMMAND[__dsh_si_index]=__dsh_si_precmd
    done
    builtin unset __dsh_si_index
  elif [[ -n \${PROMPT_COMMAND-} ]]; then
    PROMPT_COMMAND=\${PROMPT_COMMAND/'eval "$DSH_SHELL_INTEGRATION"'/__dsh_si_precmd}
  fi
  builtin export -n PROMPT_COMMAND
  [[ \${PS0-} == *'133;C'* ]] || PS0+='\${__dsh_si_none[__dsh_si_ran=1]-}\\e]133;C\\a'
  builtin export -n DSH_SHELL_INTEGRATION
  DSH_SHELL_INTEGRATION=__dsh_si_precmd
  __dsh_si_precmd
else
  [[ -z \${PROMPT_COMMAND-} ]] || PROMPT_COMMAND=\${PROMPT_COMMAND/'eval "$DSH_SHELL_INTEGRATION"'/:}
  builtin export -n DSH_SHELL_INTEGRATION
  DSH_SHELL_INTEGRATION=:
fi
`

/**
 * Describe how to launch a shell so it emits OSC 133 and OSC 7 marks.
 * @param shell - verified shell profile.
 * @returns replacement arguments and added variables for PowerShell with exactly `-NoLogo` and bash with exactly
 *   `-i`; undefined for any other shell or argument list, which then launches unchanged.
 */
export function shellIntegration(shell: TerminalShell): ShellIntegrationLaunch | undefined {
  const kind = shellKind(shell.path)
  if ((kind === 'pwsh' || kind === 'powershell') && sameArgs(shell.args, PWSH_ARGS)) {
    return { args: [...PWSH_ARGS, '-NoExit', '-EncodedCommand', Buffer.from(PWSH_SCRIPT, 'utf16le').toString('base64')], env: {} }
  }
  if (kind === 'bash' && sameArgs(shell.args, BASH_ARGS)) {
    return { args: BASH_ARGS, env: { DSH_SHELL_INTEGRATION: BASH_SCRIPT, PROMPT_COMMAND: 'eval "$DSH_SHELL_INTEGRATION"' } }
  }
  return undefined
}

function sameArgs(args: readonly string[], expected: readonly string[]): boolean {
  return args.length === expected.length && args.every((arg, index) => arg === expected[index])
}
