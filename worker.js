export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    
    // 对于 Global 节点，Google 的端点域名是不带地域前缀的喵
    const targetHost = 'aiplatform.googleapis.com';

    // 构造新的转发 URL
    const actualUrl = new URL(request.url);
    actualUrl.hostname = targetHost;

    // 复制并修正 Headers
    const newHeaders = new Headers(request.headers);
    newHeaders.set('Host', targetHost);

    // 构建转发请求
    const modifiedRequest = new Request(actualUrl, {
      method: request.method,
      headers: newHeaders,
      body: request.body,
      redirect: 'follow'
    });

    try {
      const response = await fetch(modifiedRequest);
      
      // 将结果原封不动传回给辉宝主人
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers
      });
    } catch (e) {
      return new Response("呜呜，糯米这边转发失败了喵: " + e.message, { status: 500 });
    }
  }
};