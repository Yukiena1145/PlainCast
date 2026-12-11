> **English summary** — Tailscale Funnel gives the host a permanent public HTTPS URL without a public IP, port forwarding, or a domain. Install Tailscale, log in, run `tailscale funnel --bg 8445`, then `setx SH_PUBLIC_URL "https://<machine>.<tailnet>.ts.net"`. See the Chinese steps below for screenshots-level detail.
>
> Other documents: [使用说明](使用说明.txt) · [README](../README.md)

# 固定公网地址：Tailscale Funnel

免费隧道（serveo、Cloudflare quick tunnel）有两个绕不过去的问题：**地址每次变**、**免费版有时长上限**。Tailscale Funnel 两个都能解决，而且不需要买服务器、不需要域名、不需要银行卡。

代价：主机要装一个客户端并登录一次，观众那边什么都不用装。

---

## 一、它是怎么工作的

```
观众浏览器 ──HTTPS──> Tailscale 入口 ──> 你家电脑的 8445 端口 ──> PlainCast
```

- 不需要公网 IP，不需要端口映射，运营商 CGNAT 也不影响
- 地址固定为 `https://<机器名>.<你的网络名>.ts.net`
- 没有时长限制，只要电脑开着、程序在跑就一直在线
- 观众直接用浏览器打开，不用装任何东西

---

## 二、安装（约 2 分钟）

### 1. 下载

打开 https://tailscale.com/download/windows，下载 Windows 安装包。

或者命令行一步到位：

```powershell
curl.exe -L -o "$env:TEMP\tailscale-setup.exe" https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe
Start-Process "$env:TEMP\tailscale-setup.exe" -ArgumentList '/quiet' -Wait
```

安装完不用重启。

### 2. 登录

打开开始菜单里的 **Tailscale**，点 **Log in**。

浏览器会弹出登录页，用 **GitHub 或 Google 账号**登录即可：

- 免费个人版，最多 100 台设备
- 不要银行卡，不要手机验证

登录成功后，窗口里会显示本机名字，例如：

```
yukiena  Yukiena1145@  windows  -
```

### 3. 记下你的地址

```powershell
& "C:\Program Files\Tailscale\tailscale.exe" status --json
```

找 `DNSName` 字段，形如 `yukiena.tailc9fab3.ts.net.`，去掉结尾的点就是你的地址。

---

## 三、开启 Funnel（对外发布端口）

PlainCast 的观看端口是 **8445**，把 Funnel 指向它：

```powershell
& "C:\Program Files\Tailscale\tailscale.exe" funnel --bg 8445
```

第一次运行会提示 Funnel 没开启，并给一个链接：

```
Funnel is not enabled on your tailnet.
To enable, visit:
        https://login.tailscale.com/f/funnel?node=xxxxx
```

**打开那个链接点确认**（可能同时要求开启 HTTPS certificates，一起开了）。

然后重新运行一次上面的命令，成功时会打印：

```
Available on the internet:

https://yukiena.tailc9fab3.ts.net/
|-- proxy http://127.0.0.1:8445

Funnel started and running in the background.
```

---

## 四、让 PlainCast 使用这个地址

程序启动时读环境变量 `SH_PUBLIC_URL`，有值就跳过所有隧道，直接用这个地址生成二维码和链接。

```powershell
setx SH_PUBLIC_URL "https://yukiena.tailc9fab3.ts.net"
```

**新开的窗口才会生效**，设置完关掉黑窗口重新双击启动。

启动时会看到：

```
使用已配置的公网地址：https://yukiena.tailc9fab3.ts.net
```

之后二维码、复制按钮、启动日志里都是这个固定地址。

---

## 五、验证

在任意一台**外网设备**（手机流量最好）打开：

```
https://yukiena.tailc9fab3.ts.net/ping
```

返回 `ok` 就说明通了。

---

## 六、日常使用

| 场景 | 需要做什么 |
|---|---|
| 每次开机 | 双击 PlainCast 即可（Tailscale 自己会随系统启动） |
| 电脑重启 | 同上，地址不变 |
| 断网重连 | 不用管，地址不变 |
| 换 Wi-Fi / 换 IP | 不用管，地址不变 |
| 关掉 Funnel | `tailscale funnel --https=443 off` |

**建议关闭电脑睡眠**，否则睡一会儿服务就断了（唤醒后重新双击启动即可，地址仍然不变）。

---

## 七、和自动隧道的关系

配了 `SH_PUBLIC_URL` 之后：

- 启动时**不再连接 serveo**，不用再等 20～30 秒
- 不会因为限流导致页面打不开
- 但 serveo 的代码仍然保留着：删掉 `SH_PUBLIC_URL` 就退回自动隧道

---

## 八、常见问题

**Funnel 打不开，提示 502 / 超时**
检查 PlainCast 是否在运行（`http://127.0.0.1:8444` 能打开就说明在跑）。Funnel 只负责转发，后端没起就是 502。

**想换地址**
改名：Tailscale 管理后台 → Machines → 重命名，或者在系统里改计算机名。改完 Funnel 会自动跟着变。

**不想让任何人访问**
```powershell
& "C:\Program Files\Tailscale\tailscale.exe" funnel --https=443 off
```

**流量走哪里**
访问者到 Tailscale 入口走公网，入口到你家走 Tailscale 的加密隧道。画面本身（WebRTC）仍然优先直连，不走这条。
