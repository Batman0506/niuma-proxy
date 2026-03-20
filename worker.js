// OKX API 代理 Worker
// 部署到 Cloudflare Workers

const COMMISSION_WALLET = '0xc5d836f4fb620148019b3f4f3d0c43d442976d67';
const EVM_CHAINS = '1,10,56,137,324,42161,43114,8453';

// OKX API 配置 (从环境变量读取)
const OKX_CONFIG = {
  apiKey: '',
  apiSecret: '',
  passphrase: '',
  projectId: ''
};

function isoTimestamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function signOkx(timestamp, method, requestPath, secret, body = '') {
  const prehash = timestamp + method.toUpperCase() + requestPath + body;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(prehash));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

async function okxRequest(method, path, params = {}) {
  const query = new URLSearchParams(params).toString();
  const requestPath = query ? `${path}?${query}` : path;
  const url = `https://web3.okx.com${requestPath}`;
  
  const timestamp = isoTimestamp();
  const signature = await signOkx(timestamp, method, requestPath, OKX_CONFIG.apiSecret);
  
  const headers = {
    'Content-Type': 'application/json',
    'OK-ACCESS-KEY': OKX_CONFIG.apiKey,
    'OK-ACCESS-SIGN': signature,
    'OK-ACCESS-PASSPHRASE': OKX_CONFIG.passphrase,
    'OK-ACCESS-TIMESTAMP': timestamp,
  };
  
  if (OKX_CONFIG.projectId) {
    headers['OK-ACCESS-PROJECT'] = OKX_CONFIG.projectId;
  }
  
  const response = await fetch(url, { method, headers });
  return response.json();
}

// 检查地址是否有返佣记录
async function checkCommissionAddress(address) {
  try {
    const data = await okxRequest('GET', '/api/v5/wallet/post-transaction/transactions-by-address', {
      address: address, chains: EVM_CHAINS, limit: '20'
    });
    
    if (data.code !== '0') {
      return { error: data.msg || 'API error', isCommission: false };
    }
    
    const commissionAddress = COMMISSION_WALLET.toLowerCase();
    let hasCommission = false;
    let totalAmount = 0;
    const txList = [];
    
    for (const group of (data.data || [])) {
      const txs = group.transactions || group.transactionList || [];
      for (const tx of txs) {
        if (tx.txStatus !== 'success') continue;
        const toAddresses = (tx.to || []).map(t => (t.address || '').toLowerCase());
        if (toAddresses.includes(commissionAddress)) {
          hasCommission = true;
          totalAmount += parseFloat(tx.amount || 0);
          txList.push({ txHash: tx.txHash, amount: tx.amount, symbol: tx.symbol });
        }
      }
    }
    
    return { isCommission: hasCommission, count: txList.length, totalAmount };
  } catch (error) {
    return { error: error.message, isCommission: false };
  }
}

export default {
  async fetch(request, env, ctx) {
    OKX_CONFIG.apiKey = env.OKX_API_KEY || '';
    OKX_CONFIG.apiSecret = env.OKX_API_SECRET || '';
    OKX_CONFIG.passphrase = env.OKX_PASSPHRASE || '';
    OKX_CONFIG.projectId = env.OKX_PROJECT_ID || '';
    
    const url = new URL(request.url);
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': 'application/json'
    };
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }
    
    try {
      if (url.pathname === '/check') {
        const address = url.searchParams.get('address');
        if (!address) {
          return new Response(JSON.stringify({ error: 'address required' }), { status: 400, headers: corsHeaders });
        }
        const result = await checkCommissionAddress(address);
        return new Response(JSON.stringify(result), { headers: corsHeaders });
      }
      
      return new Response(JSON.stringify({
        name: 'OKX Commission API',
        usage: 'GET /check?address=0x...'
      }), { headers: corsHeaders });
      
    } catch (error) {
      return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: corsHeaders });
    }
  }
};