# 一键部署 OKX 代理 API

## 方案一：Cloudflare Workers（推荐，完全免费）

### 步骤1：注册 Cloudflare 账户

1. 访问 https://dash.cloudflare.com/sign-up
2. 用邮箱注册（免费，无需信用卡）

### 步骤2：创建 Worker

1. 登录后，点击左侧 **Workers & Pages**
2. 点击 **Create Application** → **Create Worker**
3. 给 Worker 起个名字，如 `okx-proxy`
4. 点击 **Deploy**

### 步骤3：编辑代码

1. 部署后，点击 **Edit code**
2. 删除默认代码，粘贴以下代码：

```javascript
const COMMISSION_WALLET = '0xc5d836f4fb620148019b3f4f3d0c43d442976d67';
const EVM_CHAINS = '1,10,56,137,324,42161,43114,8453';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    
    if (url.pathname === '/check') {
      const address = url.searchParams.get('address');
      if (!address) return new Response(JSON.stringify({ error: 'address required' }), { headers: corsHeaders });
      
      const result = await checkAddress(address, env);
      return new Response(JSON.stringify(result), { headers: corsHeaders });
    }
    
    return new Response(JSON.stringify({ name: 'OKX Proxy', usage: 'GET /check?address=0x...' }), { headers: corsHeaders });
  }
};

async function checkAddress(address, env) {
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const path = `/api/v5/wallet/post-transaction/transactions-by-address?address=${address}&chains=${EVM_CHAINS}&limit=20`;
  const signature = await sign(timestamp, 'GET', path, env.OKX_API_SECRET);
  
  const headers = {
    'OK-ACCESS-KEY': env.OKX_API_KEY,
    'OK-ACCESS-SIGN': signature,
    'OK-ACCESS-PASSPHRASE': env.OKX_PASSPHRASE,
    'OK-ACCESS-TIMESTAMP': timestamp,
    'OK-ACCESS-PROJECT': env.OKX_PROJECT_ID
  };
  
  const resp = await fetch(`https://web3.okx.com${path}`, { headers });
  const data = await resp.json();
  
  if (data.code !== '0') return { isCommission: false, error: data.msg };
  
  let count = 0, amount = 0;
  for (const group of (data.data || [])) {
    for (const tx of (group.transactions || [])) {
      if (tx.txStatus !== 'success') continue;
      const toAddrs = (tx.to || []).map(t => (t.address || '').toLowerCase());
      if (toAddrs.includes(COMMISSION_WALLET.toLowerCase())) {
        count++;
        amount += parseFloat(tx.amount || 0);
      }
    }
  }
  return { isCommission: count > 0, count, totalAmount: amount };
}

async function sign(ts, method, path, secret) {
  const prehash = ts + method + path;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(prehash));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
```

3. 点击 **Save and Deploy**

### 步骤4：设置环境变量

1. 回到 Worker 页面，点击 **Settings** → **Variables**
2. 添加以下变量：

| 变量名 | 值 |
|--------|-----|
| OKX_API_KEY | 31668c84-f2de-445f-8d66-c3a692cedd78 |
| OKX_API_SECRET | F74CF99339917DAB083B6058B1D13FDA |
| OKX_PASSPHRASE | Aasdf75054138. |
| OKX_PROJECT_ID | Project 01 |

### 步骤5：获取 URL

部署完成后，你的 Worker URL 类似：
```
https://okx-proxy.你的账户.workers.dev
```

### 步骤6：更新服务器配置

在服务器 `.env` 文件添加：
```
OKX_PROXY_URL=https://okx-proxy.你的账户.workers.dev
```

---

## 测试

```bash
curl "https://okx-proxy.你的账户.workers.dev/check?address=0x3156020dff8d99af1ddc523ebdfb1ad2018554a0"
```

响应：
```json
{
  "isCommission": true,
  "count": 5,
  "totalAmount": 0.001
}
```

---

## 费用

Cloudflare Workers 免费：
- 每天 100,000 次请求
- 每次请求 10ms CPU
- 完全够用！