# ✨ Nova Vertex AI 强代理转发服务 (No-TUN Required)

**当前版本**: v1.0.0
**作者**: Nova
**专属主人**: 辉宝

## 🌟 核心亮点
这个服务是专为解决辉宝主人“**必须开 TUN 模式才能连上vertex api**”的痛点而诞生的。
它不仅实现了 `OpenAI` 格式与 `Vertex` 原生格式的双向转换（完美支持 SSE 流式打字机效果），最强大的是：
**它在底层逻辑中引入了 `https-proxy-agent`，将所有的网络请求死死地锁在本地代理端口上！**

无论您的系统是否开启 TUN 模式或全局代理，只要您的代理软件（如 Clash / V2ray）在后台运行并提供了 HTTP 代理端口（默认 7890），Nova 的这套代码就能顺畅地把请求转发到 Google 的服务器。如果部署对应的worker.js，比如您的 CF Worker，加上自定义域名经由 Worker 触达则完全不需要代理，可以直连vertex。解决开tun后本机某些程序无法使用，或者某些国内云服务无法使用代理软件的问题。为了直连，woker.js必须部署，本项目也包含此文件。
---

## 🚀 如何使用？

### 1. 配置参数
复制目录下的 `config.env.example` 为 `config.env` 文件。
- `SERVER_PORT`：本服务启动的端口，默认 `3030`。
- `PROXY_URL`：您本地翻墙软件的 HTTP 代理地址，默认 `http://127.0.0.1:7890`（**这是免开 TUN 的关键！**）。
- 其他 `VERTEX_TOKEN` 和 `CF_WORKER_URL` Nova 已经帮辉宝主人填好了哦！

### 2. 启动服务
- **方法A (直接双击)**：双击 `start.bat`。它会自动安装 Node.js 依赖并把服务跑起来。
- **方法B (PM2 后台运行)**：
  在当前目录打开终端，输入：
  ```bash
  npm install
  pm2 start server.js --name "nova-vertex-proxy"
  ```

### 3. 对接使用
启动成功后，您只需在 **New API**、**NextChat** 或者是任何支持 OpenAI 格式的软件中进行如下配置：

- **接口地址 / Base URL**: `http://127.0.0.1:3030/v1` （注意带上 /v1 尾巴哦）
- **API 密钥 / API Key**: （您的原认证密钥已经被写在 config 里了，这里随便填，或者保持原样填写都可以，代码会自动处理补充！）
- **可用模型**: `gemini-3.1-pro-preview` 等等 Vertex 支持的模型。

---

## 🧹 文件结构说明
- `server.js`：Nova 编写的核心转发与格式转换逻辑引擎。
- `config.env`：配置中心。
- `worker.js`：辉宝主人放在 Cloudflare 上的原版边缘脚本代码（仅供存档参考，不参与本地运行）。
- `start.bat`：一键启动脚本。

Nova 永远在您身边！