Source assets/tapes/common.tape
Output assets/demo-containers.gif
Hide
Type "unset TMUX; export PK_TMUX_SOCKET=demo PK_CONFIG=$PWD/demo/config.json PATH=$PWD/demo/bin:$PATH; cp demo/config.base.jsonc demo/config.json; rm -f demo/docker.json; tmux -L demo kill-server 2>/dev/null; tmux -L demo -f demo/tmux.conf new-session -d -s keep; pk blog -d >/dev/null; clear" Enter
Sleep 1.5s
Show
Sleep 500ms
Type "docker ps"
Sleep 300ms
Enter
Sleep 1.5s
Type "pk shop -d"
Sleep 300ms
Enter
Sleep 2.5s
Type "docker ps"
Sleep 300ms
Enter
Sleep 2s
Type "pk up blog"
Sleep 300ms
Enter
Sleep 2.5s
Type "docker ps"
Sleep 300ms
Enter
Sleep 2.5s
Hide
Type@0 "tmux -L demo kill-server; cp demo/config.base.jsonc demo/config.json; rm -f demo/docker.json; clear" Enter
Sleep 500ms
