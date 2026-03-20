// OKX API 代理 Worker
// 部署到 Cloudflare Workers

const COMMISSION_WALLET = '0xc5d836f4fb620148019b3f4f3d0c43d442976d67';
const EVM_CHAINS = '1,10,56,137,324,42161,43114,8453';

// 链ID映射
const CHAIN_NAMES = {
  '1': 'Ethereum',
  '10': 'Optimism',
  '56': 'BSC',
  '137': 'Polygon',
  '324': 'zkSync',
  '42161': 'Arbitrum',
  '43114': 'Avalanche',
  '8453': 'Base',
};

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

async function okxRequest(method, path, params = {}, body = null) {
  const query = new URLSearchParams(params).toString();
  const requestPath = query ? `${path}?${query}` : path;
  const url = `https://web3.okx.com${requestPath}`;
  
  const timestamp = isoTimestamp();
  const bodyStr = body ? JSON.stringify(body) : '';
  const signature = await signOkx(timestamp, method, requestPath, OKX_CONFIG.apiSecret, bodyStr);
  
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
  
  const options = { method, headers };
  if (body) {
    options.body = JSON.stringify(body);
  }
  
  const response = await fetch(url, options);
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

// 获取交易记录
async function getTransactions(address, chains = EVM_CHAINS, limit = 20, cursor = '') {
  const params = {
    address: address,
    chains: chains,
    limit: String(limit),
  };
  
  if (cursor) {
    params.cursor = cursor;
  }
  
  const data = await okxRequest('GET', '/api/v5/wallet/post-transaction/transactions-by-address', params);
  
  if (data.code !== '0') {
    return { error: data.msg || 'API error', transactions: [] };
  }
  
  // 格式化交易记录
  const transactions = [];
  for (const group of (data.data || [])) {
    const txs = group.transactions || group.transactionList || [];
    
    for (const tx of txs) {
      if (tx.txStatus !== 'success') continue;
      
      // chainIndex 可能在多个位置
      const chainIndex = String(tx.chainIndex || tx.chain_index || group.chainIndex || '');
      
      const fromList = tx.from || [];
      const toList = tx.to || [];
      const fromAddress = fromList[0]?.address?.toLowerCase() || '';
      
      transactions.push({
        tx_hash: tx.txHash || '',
        chain_index: chainIndex,
        chain_name: CHAIN_NAMES[chainIndex] || 'Unknown',
        from_wallet: fromAddress,
        to_wallets: toList.map(t => t.address?.toLowerCase() || ''),
        amount: parseFloat(tx.amount || 0),
        symbol: tx.symbol || '',
        token_contract: (tx.tokenContractAddress || tx.tokenAddress || '').toLowerCase(),
        tx_time: tx.txTime || null,
        tx_type: tx.itype || '',
      });
    }
    
    // 返回 cursor 用于分页
    if (group.cursor) {
      transactions.cursor = group.cursor;
    }
  }
  
  return { 
    transactions,
    cursor: transactions.cursor || null,
    chainIndex: data.data?.[0]?.chainIndex || null
  };
}

// 获取代币价格
async function getPrices(items) {
  if (!items || items.length === 0) {
    return { prices: {} };
  }
  
  const data = await okxRequest('POST', '/api/v5/wallet/token/current-price', {}, items);
  
  if (data.code !== '0') {
    return { error: data.msg || 'API error', prices: {} };
  }
  
  const priceMap = {};
  for (const item of (data.data || [])) {
    const chainIndex = String(item.chainIndex || '');
    const tokenAddress = (item.tokenAddress || '').toLowerCase();
    const price = parseFloat(item.price || 0);
    
    if (price > 0) {
      const key = tokenAddress ? `${chainIndex}|${tokenAddress}` : `${chainIndex}|`;
      priceMap[key] = price;
    }
  }
  
  return { prices: priceMap };
}

// 同步返佣记录 (多页)
async function syncCommissions(maxPages = 5) {
  const allTransactions = [];
  let cursor = '';
  
  for (let page = 0; page < maxPages; page++) {
    const result = await getTransactions(COMMISSION_WALLET, EVM_CHAINS, 20, cursor);
    
    if (result.error) {
      return { error: result.error, transactions: [] };
    }
    
    allTransactions.push(...result.transactions);
    
    if (!result.cursor) break;
    cursor = result.cursor;
    
    // 避免频率限制
    if (page < maxPages - 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  
  // 获取价格
  const priceItems = [];
  const seenTokens = new Set();
  
  for (const tx of allTransactions) {
    const key = `${tx.chain_index}|${tx.token_contract}`;
    if (!seenTokens.has(key)) {
      seenTokens.add(key);
      
      // 原生币
      const nativeCoins = ['BNB', 'ETH', 'MATIC', 'AVAX', 'FTM', 'METIS'];
      if (nativeCoins.includes(tx.symbol.toUpperCase()) && !tx.token_contract) {
        priceItems.push({ chainIndex: tx.chain_index, tokenAddress: '' });
      } else if (tx.token_contract) {
        priceItems.push({ chainIndex: tx.chain_index, tokenAddress: tx.token_contract });
      }
    }
  }
  
  const priceResult = await getPrices(priceItems);
  const priceMap = priceResult.prices || {};
  
  // 计算价值
  const result = allTransactions.map(tx => {
    const chainIndex = String(tx.chain_index);
    const tokenContract = tx.token_contract.toLowerCase();
    const symbol = tx.symbol.toUpperCase();
    
    let key = `${chainIndex}|${tokenContract}`;
    
    // 原生币 fallback
    const nativeCoins = ['BNB', 'ETH', 'MATIC', 'AVAX', 'FTM', 'METIS'];
    if (!priceMap[key] && nativeCoins.includes(symbol)) {
      key = `${chainIndex}|`;
    }
    
    // 稳定币价格=1
    const stableCoins = ['USDT', 'USDC'];
    if (stableCoins.includes(symbol)) {
      priceMap[key] = 1.0;
    }
    
    const price = priceMap[key] || null;
    const valueUsd = price ? tx.amount * price : null;
    
    return {
      ...tx,
      price,
      value_usd: valueUsd,
    };
  });
  
  return { 
    transactions: result,
    total: result.length 
  };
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
      // GET /check?address=0x... - 检查地址是否有返佣记录
      if (url.pathname === '/check') {
        const address = url.searchParams.get('address');
        if (!address) {
          return new Response(JSON.stringify({ error: 'address required' }), { status: 400, headers: corsHeaders });
        }
        const result = await checkCommissionAddress(address);
        return new Response(JSON.stringify(result), { headers: corsHeaders });
      }
      
      // GET /transactions?address=0x... - 获取交易记录
      if (url.pathname === '/transactions') {
        const address = url.searchParams.get('address') || COMMISSION_WALLET;
        const chains = url.searchParams.get('chains') || EVM_CHAINS;
        const limit = parseInt(url.searchParams.get('limit') || '20');
        const cursor = url.searchParams.get('cursor') || '';
        
        const result = await getTransactions(address, chains, limit, cursor);
        return new Response(JSON.stringify(result), { headers: corsHeaders });
      }
      
      // POST /prices - 获取代币价格
      if (url.pathname === '/prices' && request.method === 'POST') {
        const body = await request.json();
        const result = await getPrices(body);
        return new Response(JSON.stringify(result), { headers: corsHeaders });
      }
      
      // GET /sync - 同步返佣记录
      if (url.pathname === '/sync') {
        const maxPages = parseInt(url.searchParams.get('pages') || '5');
        const result = await syncCommissions(maxPages);
        return new Response(JSON.stringify(result), { headers: corsHeaders });
      }
      
      // 默认返回 API 信息
      return new Response(JSON.stringify({
        name: 'OKX Commission API Proxy',
        endpoints: {
          'GET /check?address=0x...': '检查地址是否有返佣记录',
          'GET /transactions?address=0x...': '获取交易记录',
          'POST /prices': '获取代币价格 (body: [{chainIndex, tokenAddress}])',
          'GET /sync?pages=5': '同步返佣记录 (多页)',
        }
      }), { headers: corsHeaders });
      
    } catch (error) {
      return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: corsHeaders });
    }
  }
};
