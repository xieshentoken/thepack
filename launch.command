#!/bin/zsh -f
set -eu
unsetopt BG_NICE
umask 077

project=${0:A:h}
page="$project/index.html"

fail() {
  print -u2 -r -- "$1"
  exit 1
}

case "${1:---start}" in
  --start|--stop) action=${1:---start} ;;
  *) fail '用法：launch.command [--start | --stop]' ;;
esac
(( $# <= 1 )) || fail '用法：launch.command [--start | --stop]'

runtime_root=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
project_hash=$(printf '%s' "$project" | /usr/bin/shasum -a 256)
runtime="${runtime_root%/}/thepack-${project_hash%% *}"
profile="$runtime/browser"
pid_file="$runtime/browser.pid"
log_file="$runtime/browser.log"
relay_script="$project/server/registry-server.mjs"
relay_pid_file="$runtime/registry.pid"
relay_ready="$runtime/registry.url"
relay_log="$runtime/registry.log"

/bin/mkdir -p -- "$runtime"
zmodload zsh/system
lock_file="$runtime/launcher.lock"
: >> "$lock_file"
zsystem flock -t 20 "$lock_file" || fail '另一个启动或终止操作正在进行，请稍后再试。'

is_managed_browser() {
  local browser_pid=$1 command_line
  [[ $browser_pid == <1-> ]] || return 1
  command_line=$(/bin/ps -ww -p "$browser_pid" -o command=) || return 1
  [[ " $command_line " == *" --user-data-dir=$profile "* &&
     ( " $command_line " == *' --app=file://'* || " $command_line " == *' --app=http://127.0.0.1:'* ) &&
     " $command_line " != *' --type='* ]]
}

stop_relay() {
  local relay_pid='' command_line
  if [[ -s $relay_pid_file ]]; then
    IFS= read -r relay_pid < "$relay_pid_file" || relay_pid=''
  fi
  if [[ $relay_pid == <1-> ]] &&
     command_line=$(/bin/ps -ww -p "$relay_pid" -o command=) &&
     [[ " $command_line " == *" $relay_script --ready $relay_ready "*
     ]]; then
    kill -TERM "$relay_pid" 2>/dev/null || true
  fi
  : > "$relay_pid_file"
  : > "$relay_ready"
}

browser_pid=''
if [[ -s $pid_file ]]; then
  IFS= read -r browser_pid < "$pid_file" || browser_pid=''
fi

if [[ $action == --stop ]]; then
  if ! is_managed_browser "$browser_pid"; then
    : > "$pid_file"
    stop_relay
    print 'Thepack 未运行。'
    exit 0
  fi

  if ! kill -TERM "$browser_pid" 2>/dev/null && is_managed_browser "$browser_pid"; then
    fail "无法终止 Thepack（PID $browser_pid）。"
  fi
  for (( attempt = 0; attempt < 100; attempt++ )); do
    if ! is_managed_browser "$browser_pid"; then
      : > "$pid_file"
      stop_relay
      print 'Thepack 已终止。'
      exit 0
    fi
    /bin/sleep 0.1
  done
  fail "Thepack 未在 10 秒内退出（PID $browser_pid）。可关闭该窗口后重试。"
fi

if is_managed_browser "$browser_pid"; then
  print "Thepack 已运行（PID $browser_pid）。"
  exit 0
fi
[[ -r $page ]] || fail "找不到页面：$page"

browser=''
for name in 'Google Chrome' 'Microsoft Edge' 'Chromium' 'Brave Browser'; do
  for apps in /Applications "$HOME/Applications"; do
    candidate="$apps/$name.app/Contents/MacOS/$name"
    if [[ -x $candidate ]]; then
      browser=$candidate
      break 2
    fi
  done
done
[[ -n $browser ]] || fail '启动独立窗口需要 Chrome、Edge、Chromium 或 Brave。也可以直接用浏览器打开 index.html。'

file_url() {
  local LC_ALL=C file_path=$1 char index
  printf 'file://'
  for (( index = 1; index <= ${#file_path}; index++ )); do
    char=${file_path[index]}
    case "$char" in
      [a-zA-Z0-9._~/-]) printf '%s' "$char" ;;
      *) printf '%%%02X' "'$char" ;;
    esac
  done
}

url=$(file_url "$page")
stop_relay
: > "$pid_file"
config="${THEPACK_REGISTRY_CONFIG:-$HOME/.config/thepack/registry.json}"
if [[ -f $config || -n ${THEPACK_REGISTRY_URL:-} || -n ${THEPACK_REGISTRY_TOKEN:-} || -n ${THEPACK_REGISTRY_CONFIG:-} ]]; then
  node_path=''
  for candidate in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.local/bin/node"; do
    if [[ -x $candidate ]] && "$candidate" -e 'if (!AbortSignal.any || !globalThis.fetch) process.exit(1)' 2>/dev/null; then
      node_path=$candidate
      break
    fi
  done
  if [[ -n $node_path ]]; then
    /usr/bin/nohup "$node_path" "$relay_script" --ready "$relay_ready" </dev/null > "$relay_log" 2>&1 &!
    relay_pid=$!
    printf '%s\n' "$relay_pid" > "$relay_pid_file"
    for (( attempt = 0; attempt < 80; attempt++ )); do
      if [[ -s $relay_ready ]]; then
        IFS= read -r relay_url < "$relay_ready" || relay_url=''
        if [[ $relay_url == http://127.0.0.1:<1->/ ]]; then
          url=$relay_url
          break
        fi
      fi
      kill -0 "$relay_pid" 2>/dev/null || break
      /bin/sleep 0.1
    done
    if [[ $url == file://* ]]; then
      stop_relay
      print -u2 -r -- "Registry 连接服务未启动，已使用离线模式。日志：$relay_log"
    fi
  else
    print -u2 -r -- 'Registry 连接需要支持 fetch 和 AbortSignal.any 的 Node.js，已使用离线模式。'
  fi
fi
/usr/bin/env -u THEPACK_REGISTRY_URL -u THEPACK_REGISTRY_TOKEN -u THEPACK_REGISTRY_CONFIG \
  /usr/bin/nohup "$browser" "--user-data-dir=$profile" "--app=$url" \
  --no-first-run --no-default-browser-check --disable-background-mode \
  </dev/null > "$log_file" 2>&1 &!
browser_pid=$!
printf '%s\n' "$browser_pid" > "$pid_file"

for (( attempt = 0; attempt < 50; attempt++ )); do
  if is_managed_browser "$browser_pid"; then
    print "Thepack 已启动（PID $browser_pid）。"
    exit 0
  fi
  kill -0 "$browser_pid" 2>/dev/null || break
  /bin/sleep 0.1
done
stop_relay
fail "未检测到 Thepack 的浏览器进程。日志：$log_file"
