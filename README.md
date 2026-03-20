# OKX API 代理部署说明

## 部署到 Cloudflare Workers

### 方法1：通过 Cloudflare Dashboard（推荐）

1. 登录 https://dash.cloudflare.com/
2. 进入 **Workers & Pages**
3. 点击 **Create Application** → **Create Worker**
4. 粘贴 `worker.js` 的代码
5. 设置环境变量（Settings → Variables）：
   - `OKX_API_KEY`
   - `OKX_API_SECRET`
   - `OKX_PASSPHRASE`
   - `OKX_PROJECT_ID`
6. 部署后获取 Worker URL

### API 使用

```
GET https://your-worker.workers.dev/check?address=0x...
```

响应：
```json
{
  "isCommission": true,
  "count": 5,
  "totalAmount": 0.001
}
```

## 费用

Cloudflare Workers 免费：
- 每天 100,000 次请求
- 完全够用