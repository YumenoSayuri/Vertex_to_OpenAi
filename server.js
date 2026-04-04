require('dotenv').config({ path: 'config.env' });
const express = require('express');
const fetch = require('node-fetch');
const { HttpsProxyAgent } = require('https-proxy-agent');
const crypto = require('crypto');

const app = express();
// 从环境变量动态读取请求大小限制，默认为 500mb
const MAX_BODY_SIZE = process.env.MAX_BODY_SIZE || '500mb';

app.use(express.json({ limit: MAX_BODY_SIZE }));
app.use(express.urlencoded({ limit: MAX_BODY_SIZE, extended: true }));

// 环境变量加载
const PORT = process.env.SERVER_PORT || 3030;
const PROXY_URL = process.env.PROXY_URL; // 默认为空，实现可选
const CF_WORKER_URL = process.env.CF_WORKER_URL;
const VERTEX_TOKEN = process.env.VERTEX_TOKEN;
const PROJECT_ID = process.env.PROJECT_ID || "your-project-id";
const LOCATION = process.env.LOCATION || "global";

// 智能创建代理 Agent
let proxyAgent = null;
if (PROXY_URL && PROXY_URL.trim() !== "") {
    console.log(`[Nova Proxy] Traffic will route through: ${PROXY_URL}`);
    proxyAgent = new HttpsProxyAgent(PROXY_URL);
} else {
    console.log(`[Nova Proxy] Direct Connection Mode (No Proxy)`);
}

// ========== 辅助函数：OpenAI -> Vertex 转换 ==========
function convertOpenAIToVertex(openaiBody) {
    const vertexReq = {
        contents: [],
        generationConfig: {}
    };

    let systemInstruction = null;
    const messages = openaiBody.messages || [];

    for (const msg of messages) {
        const role = msg.role || "user";
        let parts = [];

        if (Array.isArray(msg.content)) {
            for (const item of msg.content) {
                if (item.type === 'text') {
                    parts.push({ text: item.text });
                } else if (item.type === 'image_url') {
                    const url = item.image_url.url;
                    if (url.startsWith('data:')) {
                        const match = url.match(/^data:([^;]+);base64,(.*)$/);
                        if (match) {
                            parts.push({
                                inlineData: {
                                    mimeType: match[1],
                                    data: match[2]
                                }
                            });
                        }
                    } else {
                        parts.push({ __image_url__: url });
                    }
                }
            }
        } else {
            // 处理纯文本内容
            const textContent = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
            parts.push({ text: textContent });
        }

        if (role === "system") {
            systemInstruction = { parts: parts };
            continue;
        }

        const vertexRole = role === "user" ? "user" : "model";
        vertexReq.contents.push({
            role: vertexRole,
            parts: parts
        });
    }

    if (systemInstruction) {
        vertexReq.systemInstruction = systemInstruction;
    }

    if (openaiBody.temperature !== undefined) {
        vertexReq.generationConfig.temperature = openaiBody.temperature;
    }
    if (openaiBody.max_tokens !== undefined) {
        vertexReq.generationConfig.maxOutputTokens = openaiBody.max_tokens;
    }

    return vertexReq;
}

// ========== 辅助函数：生成 OpenAI Stream Chunk ==========
function generateOpenAIChunk(contentText, modelName, finishReason = null) {
    const chunk = {
        id: `chatcmpl-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: modelName,
        choices: [{
            index: 0,
            delta: contentText ? { content: contentText } : {},
            finish_reason: finishReason
        }]
    };
    return `data: ${JSON.stringify(chunk)}\n\n`;
}

// ========== 核心路由：拦截 /v1/chat/completions ==========
app.post('/v1/chat/completions', async (req, res) => {
    try {
        const body = req.body;
        const model = body.model || "gemini-3.1-pro-preview";
        const isStream = !!body.stream;

        console.log(`[Nova Proxy] Intercepted Request. Model: ${model}, Stream: ${isStream}`);

        // 1. 转换格式
        const vertexReqBody = convertOpenAIToVertex(body);

        // 1.5 异步预处理图片 URL
        for (let content of vertexReqBody.contents) {
            for (let i = 0; i < content.parts.length; i++) {
                if (content.parts[i].__image_url__) {
                    const imageUrl = content.parts[i].__image_url__;
                    try {
                        console.log(`[Nova Proxy] Downloading external image: ${imageUrl}`);
                        const imgResp = await fetch(imageUrl, {
                            agent: proxyAgent,
                            timeout: 30000,
                            headers: { 'User-Agent': 'Mozilla/5.0' }
                        });
                        if (imgResp.ok) {
                            const buffer = await imgResp.buffer();
                            const contentType = imgResp.headers.get('content-type') || 'image/jpeg';
                            console.log(`[Nova Proxy] Downloaded. Size: ${buffer.length}, Type: ${contentType}`);
                            content.parts[i] = {
                                inlineData: {
                                    mimeType: contentType,
                                    data: buffer.toString('base64')
                                }
                            };
                        } else {
                            console.error(`[Nova Proxy] Download failed: ${imgResp.status}`);
                            content.parts.splice(i, 1); i--;
                        }
                    } catch (e) {
                        console.error(`[Nova Proxy] Download error: ${e.message}`);
                        content.parts.splice(i, 1); i--;
                    }
                }
            }
        }
        const action = isStream ? "streamGenerateContent?alt=sse" : "generateContent";

        // 2. 构造目标 URL
        let targetUrl = `${CF_WORKER_URL}/v1beta1/publishers/google/models/${model}:${action}`;
        if (PROJECT_ID && PROJECT_ID !== "your-project-id") {
            targetUrl = `${CF_WORKER_URL}/v1beta1/projects/${PROJECT_ID}/locations/${LOCATION}/publishers/google/models/${model}:${action}`;
        }

        const headers = {
            "Content-Type": "application/json",
            "Accept": isStream ? "text/event-stream" : "application/json"
        };
        
        // 智能处理认证方式
        if (VERTEX_TOKEN && VERTEX_TOKEN.startsWith("ya29.")) {
            // 标准 OAuth2 Token，放在 Headers
            headers["Authorization"] = `Bearer ${VERTEX_TOKEN}`;
        } else if (VERTEX_TOKEN) {
            // 不是标准 OAuth2，当作 API Key 追加到 URL (或者通过 Header 抓包的自定义身份凭证)
            // 先尝试作为 X-Goog-Api-Key 传递（兼容性最好）
            headers["x-goog-api-key"] = VERTEX_TOKEN;
            // 同时也拼接到 URL 里防止遗漏
            targetUrl += targetUrl.includes('?') ? `&key=${VERTEX_TOKEN}` : `?key=${VERTEX_TOKEN}`;
        }

        // 3. 发起代理请求 (agent 设为可选)
        const fetchOptions = {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(vertexReqBody),
            timeout: 120000
        };
        if (proxyAgent) fetchOptions.agent = proxyAgent;

        const response = await fetch(targetUrl, fetchOptions);

        if (!response.ok) {
            const errText = await response.text();
            console.error(`[Upstream Error] ${response.status} - ${errText}`);
            return res.status(response.status).json({ error: errText });
        }

        // 4. 处理返回结果
        if (isStream) {
            // 设定响应头为流式
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');

            let buffer = '';

            response.body.on('data', (chunk) => {
                buffer += chunk.toString('utf-8');
                let lines = buffer.split('\n');
                // 保留最后一行未完整的
                buffer = lines.pop();

                for (let line of lines) {
                    line = line.trim();
                    if (!line || !line.startsWith('data: ')) continue;
                    
                    const dataStr = line.substring(6);
                    if (dataStr === '[DONE]') continue;

                    try {
                        const dataJson = JSON.parse(dataStr);
                        if (dataJson.candidates && dataJson.candidates.length > 0) {
                            const cand = dataJson.candidates[0];
                            let content = "";
                            if (cand.content && cand.content.parts && cand.content.parts.length > 0) {
                                content = cand.content.parts[0].text || "";
                            }
                            
                            let finishReason = null;
                            if (cand.finishReason && cand.finishReason !== "STOP") {
                                finishReason = "stop";
                            }

                            res.write(generateOpenAIChunk(content, model, finishReason));
                        }
                    } catch (e) {
                        // 忽略解析错误
                    }
                }
            });

            response.body.on('end', () => {
                res.write('data: [DONE]\n\n');
                res.end();
            });

            response.body.on('error', (err) => {
                console.error("[Stream Error]", err);
                res.write(generateOpenAIChunk('', model, 'error'));
                res.write('data: [DONE]\n\n');
                res.end();
            });

        } else {
            // 处理非流式
            const dataJson = await response.json();
            let content = "";
            if (dataJson.candidates && dataJson.candidates.length > 0) {
                 const cand = dataJson.candidates[0];
                 if (cand.content && cand.content.parts && cand.content.parts.length > 0) {
                      content = cand.content.parts[0].text || "";
                 }
            }
            
            const openaiResp = {
                id: `chatcmpl-${Date.now()}`,
                object: "chat.completion",
                created: Math.floor(Date.now() / 1000),
                model: model,
                choices: [{
                    index: 0,
                    message: { role: "assistant", content: content },
                    finish_reason: "stop"
                }]
            };
            res.json(openaiResp);
        }

    } catch (e) {
        console.error("[Server Error]", e);
        res.status(500).json({ error: e.message });
    }
});

// 任意其他请求做透传 (兼容 New API 可能原生转发 Vertex 请求的情况)
app.use('*', async (req, res) => {
try {
console.log(`[Nova Proxy] Direct Transparent Pass for path: ${req.originalUrl}`);
let targetUrl = `${CF_WORKER_URL}${req.originalUrl}`;

const headers = { ...req.headers };
delete headers['host'];
delete headers['content-length'];

// 同样应用智能认证逻辑
if (VERTEX_TOKEN && VERTEX_TOKEN.startsWith("ya29.")) {
    if (!headers['authorization']) headers['authorization'] = `Bearer ${VERTEX_TOKEN}`;
} else if (VERTEX_TOKEN) {
    delete headers['authorization']; // 核心：API Key 模式下剥离 Authorization 头
    headers["x-goog-api-key"] = VERTEX_TOKEN;
    targetUrl += targetUrl.includes('?') ? `&key=${VERTEX_TOKEN}` : `?key=${VERTEX_TOKEN}`;
}

const fetchOptions = {
     method: req.method,
     headers: headers,
     timeout: 120000
};
if (proxyAgent) fetchOptions.agent = proxyAgent;

        if (req.method !== 'GET' && req.method !== 'HEAD') {
             fetchOptions.body = JSON.stringify(req.body);
        }

        const response = await fetch(targetUrl, fetchOptions);
        
        // 设置响应头
        response.headers.forEach((val, key) => res.setHeader(key, val));
        res.status(response.status);
        response.body.pipe(res);

    } catch (e) {
         console.error("[Transparent Proxy Error]", e);
         res.status(500).send(e.message);
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n============================================`);
    console.log(`✨ Nova Vertex AI Proxy is running on port ${PORT}`);
    console.log(`✨ Mode: Node.js 強代理穿透 (No-TUN)`);
    console.log(`✨ Traffic will route through: ${PROXY_URL}`);
    console.log(`✨ Send requests to http://127.0.0.1:${PORT}/v1/chat/completions`);
    console.log(`============================================\n`);
});