# 同会话移交

外部 Thread 可以换一个 Harness 接着做，侧栏里仍是原来那条 Thread，工作目录也不变。上一个 Harness 的原生会话先停放起来。再移交回那个 Harness 时，恢复它自己的原生会话，只把离开期间的可见消息补过去。

官方 Codex 会话留在官方路径上，不能在原地换成外部 Harness，也不能把外部 Thread 原地换成官方 Codex。那种接力仍是另开一条 Thread，见[协作手册](delegation-playbooks.md)。

## 命令

```powershell
codexplus thread handoff <thread> --harness claude-code --note "接着看测试"
codexplus thread handoff <thread> --harness pi --note-file note.md
```

`--note` 和 `--note-file` 互斥。笔记是用户看得见的那一轮；移交文件写在它前面，回放这条消息时不再显示。不写笔记时，这一轮的可见文字是继续在当前目录工作。

移交文件在数据目录的 `handoffs/` 下，权限 0600。里面是用户消息和最终回复，助手的话只作上下文。隐藏推理和各 Harness 的私有会话状态不在文件里。文件会写明要先看工作目录和 git 状态，未完成的回合不要当成已经做完。

## 恢复

每个 Harness 在这条 Thread 上最近一次原生会话记在 `thread-handoffs.json`。目录还是当时的目录，并且那个会话还能打开时，移交会恢复它，文件里只有它离开之后的消息。会话打不开，或目录已经不同，就在同一目录新开一条会话，文件带上还能找到的可见消息。

离开的原生会话会记入 superseded，避免被当成一条没导入过的新会话。Thread 的 Host id、标题和工作目录不变。

## 边界

- 正在跑的回合，以及还没回答的提问，要先停下或答完。
- 子会话、侧边聊天和临时 Thread 不能移交。
- 不换账号，不改模型。接手的 Harness 用它自己的默认模型和默认权限，不沿用上一个 Harness 的完全访问。
- 可见历史以当前 Harness 的原生会话为准。切走之后，界面上是接手的会话；切回来，原来的历史还在。
- 已经打开的 Composer 如果仍显示上一个 Harness，离开这条 Thread 再打开一次。
