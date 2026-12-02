import { ProjectXCredentials } from '../types';

export interface AdapterOrderParams {
  setupId: string;
  microSymbol: string;
  projectXSearchText: string;
  bias: 'long' | 'short';
  contracts: number;
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price: number | null;
  tickSize: number;
  scaleOutAtTp1Pct: number;
}

export interface AdapterResult {
  success: boolean;
  brokerOrderId?: string | null;
  stopOrderId?: string | null;
  contractId?: string | null;
  message: string;
  payload?: any;
  response?: any;
}

interface TokenCache {
  key: string;
  token: string;
  expiresAt: number;
}

let cachedToken: TokenCache | null = null;
const contractIdCache = new Map<string, { contractId: string; expiresAt: number }>();

function cleanBaseUrl(url: string): string {
  return String(url || 'https://api.topstepx.com').trim().replace(/\/+$/, '');
}

async function postJson(url: string, body: any, token?: string): Promise<{ ok: boolean; status: number; data: any }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export class ProjectXAdapter {
  private creds: ProjectXCredentials;

  constructor(creds: ProjectXCredentials) {
    this.creds = creds;
  }

  private async authenticate(forceRefresh = false): Promise<string> {
    const baseUrl = cleanBaseUrl(this.creds.baseUrl);
    const cacheKey = `${baseUrl}|${this.creds.username}|${this.creds.apiKey.slice(-6)}`;
    if (!forceRefresh && cachedToken && cachedToken.key === cacheKey && Date.now() < cachedToken.expiresAt) {
      return cachedToken.token;
    }

    if (!this.creds.username || !this.creds.apiKey) {
      throw new Error('ProjectX username and API key are required.');
    }

    const res = await postJson(`${baseUrl}/api/Auth/loginKey`, {
      userName: this.creds.username,
      apiKey: this.creds.apiKey
    });

    if (!res.ok || !res.data?.token) {
      throw new Error(
        `ProjectX auth failed (HTTP ${res.status}): ${res.data?.errorMessage || JSON.stringify(res.data)}`
      );
    }

    cachedToken = {
      key: cacheKey,
      token: res.data.token,
      expiresAt: Date.now() + 20 * 3600 * 1000 // 20h TTL
    };
    return cachedToken.token;
  }

  private async authedPost(path: string, body: any): Promise<{ ok: boolean; status: number; data: any }> {
    const baseUrl = cleanBaseUrl(this.creds.baseUrl);
    let token = await this.authenticate(false);
    let res = await postJson(`${baseUrl}${path}`, body, token);
    if (res.status === 401) {
      token = await this.authenticate(true);
      res = await postJson(`${baseUrl}${path}`, body, token);
    }
    return res;
  }

  async testConnection(): Promise<{
    success: boolean;
    message: string;
    accounts?: Array<{ id: string; name: string; balance?: number; canTrade?: boolean }>;
  }> {
    try {
      const res = await this.authedPost('/api/Account/search', { onlyActiveAccounts: true });
      if (!res.ok || res.data?.success === false) {
        return {
          success: false,
          message: `Account lookup failed (HTTP ${res.status}): ${res.data?.errorMessage || JSON.stringify(res.data)}`
        };
      }
      const accounts = (res.data?.accounts || []).map((a: any) => ({
        id: String(a.id),
        name: String(a.name || a.id),
        balance: a.balance,
        canTrade: a.canTrade
      }));
      return {
        success: true,
        message: `Connected to ProjectX (${accounts.length} active account${accounts.length === 1 ? '' : 's'} found).`,
        accounts
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'ProjectX connection failed'
      };
    }
  }

  async resolveContractId(searchText: string): Promise<string> {
    const key = `${cleanBaseUrl(this.creds.baseUrl)}|${searchText}`;
    const cached = contractIdCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.contractId;
    }

    const res = await this.authedPost('/api/Contract/search', {
      searchText,
      live: false
    });

    const contracts: any[] = res.data?.contracts || [];
    const match =
      contracts.find((c) => c.activeContract === true && String(c.name || c.id).toUpperCase().includes(searchText.toUpperCase())) ||
      contracts.find((c) => c.activeContract === true) ||
      contracts[0];

    if (!match?.id) {
      throw new Error(`Could not resolve active ProjectX contract for "${searchText}".`);
    }

    contractIdCache.set(key, {
      contractId: String(match.id),
      expiresAt: Date.now() + 6 * 3600 * 1000
    });
    return String(match.id);
  }

  async placeBracketOrder(params: AdapterOrderParams): Promise<AdapterResult> {
    try {
      const accountIdNum = Number(this.creds.accountId);
      if (!accountIdNum || !Number.isFinite(accountIdNum)) {
        return {
          success: false,
          message: 'ProjectX accountId must be a valid numeric account ID (run Test Connection to list accounts).'
        };
      }

      const contractId = await this.resolveContractId(params.projectXSearchText);
      const side = params.bias === 'long' ? 0 : 1; // 0 = Bid (Buy), 1 = Ask (Sell)
      const stopTicks = Math.max(1, Math.round(Math.abs(params.entryPrice - params.stopPrice) / params.tickSize));
      const tp1Ticks = Math.max(1, Math.round(Math.abs(params.tp1Price - params.entryPrice) / params.tickSize));

      const payload = {
        accountId: accountIdNum,
        contractId,
        type: 1, // Limit Order
        side,
        size: params.contracts,
        limitPrice: params.entryPrice,
        stopLossBracket: {
          ticks: -stopTicks,
          type: 4 // Stop order
        },
        takeProfitBracket: {
          ticks: tp1Ticks,
          type: 1 // Limit order
        },
        customTag: `manna_${params.setupId.slice(0, 20)}`
      };

      const res = await this.authedPost('/api/Order/place', payload);
      if (!res.ok || res.data?.success === false) {
        return {
          success: false,
          contractId,
          message: `ProjectX placeOrder failed (HTTP ${res.status}): ${res.data?.errorMessage || JSON.stringify(res.data)}`,
          payload,
          response: res.data
        };
      }

      const orderId = res.data?.orderId != null ? String(res.data.orderId) : null;
      return {
        success: true,
        brokerOrderId: orderId,
        contractId,
        message: `Placed ${params.contracts}× ${params.microSymbol} (${contractId}) ${params.bias.toUpperCase()} Limit @ ${params.entryPrice} | SL ${params.stopPrice} | TP1 ${params.tp1Price}`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        message: `ProjectX placeBracketOrder error: ${err?.message || err}`
      };
    }
  }

  async cancelOrder(brokerOrderId: string): Promise<AdapterResult> {
    try {
      const accountIdNum = Number(this.creds.accountId);
      const payload = {
        accountId: accountIdNum,
        orderId: Number(brokerOrderId)
      };
      const res = await this.authedPost('/api/Order/cancel', payload);
      if (!res.ok || res.data?.success === false) {
        return {
          success: false,
          brokerOrderId,
          message: `ProjectX cancelOrder failed: ${res.data?.errorMessage || JSON.stringify(res.data)}`,
          payload,
          response: res.data
        };
      }
      return {
        success: true,
        brokerOrderId,
        message: `Cancelled pending ProjectX order #${brokerOrderId}`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        brokerOrderId,
        message: `ProjectX cancelOrder error: ${err?.message || err}`
      };
    }
  }

  async moveStopToBreakEven(contractId: string, newStopPrice: number, knownStopOrderId?: string | null): Promise<AdapterResult> {
    try {
      const accountIdNum = Number(this.creds.accountId);
      let stopOrderId = knownStopOrderId ? Number(knownStopOrderId) : null;

      // If we don't have the child stop order ID cached, query open orders for this contract
      if (!stopOrderId) {
        const openRes = await this.authedPost('/api/Order/searchOpen', { accountId: accountIdNum });
        const orders: any[] = openRes.data?.orders || [];
        const stopOrder = orders.find(
          (o) => String(o.contractId) === String(contractId) && (o.type === 4 || o.stopPrice != null)
        );
        if (stopOrder?.id) {
          stopOrderId = Number(stopOrder.id);
        }
      }

      if (!stopOrderId) {
        return {
          success: false,
          contractId,
          message: `No open stop order found on ProjectX for ${contractId} to move to Break-Even.`
        };
      }

      const payload = {
        accountId: accountIdNum,
        orderId: stopOrderId,
        stopPrice: newStopPrice
      };
      const res = await this.authedPost('/api/Order/modify', payload);
      if (!res.ok || res.data?.success === false) {
        return {
          success: false,
          stopOrderId: String(stopOrderId),
          contractId,
          message: `ProjectX modifyOrder (BE) failed: ${res.data?.errorMessage || JSON.stringify(res.data)}`,
          payload,
          response: res.data
        };
      }

      return {
        success: true,
        stopOrderId: String(stopOrderId),
        contractId,
        message: `Moved ProjectX stop order #${stopOrderId} to Break-Even @ ${newStopPrice}`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        contractId,
        message: `ProjectX moveStopToBreakEven error: ${err?.message || err}`
      };
    }
  }

  async flattenContract(contractId: string): Promise<AdapterResult> {
    try {
      const accountIdNum = Number(this.creds.accountId);
      const payload = { accountId: accountIdNum, contractId };
      const res = await this.authedPost('/api/Position/closeContract', payload);
      if (!res.ok || res.data?.success === false) {
        return {
          success: false,
          contractId,
          message: `ProjectX closeContract failed: ${res.data?.errorMessage || JSON.stringify(res.data)}`,
          payload,
          response: res.data
        };
      }
      return {
        success: true,
        contractId,
        message: `Flattened ProjectX position on ${contractId}`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        contractId,
        message: `ProjectX flattenContract error: ${err?.message || err}`
      };
    }
  }

  async flattenAll(): Promise<AdapterResult> {
    try {
      const accountIdNum = Number(this.creds.accountId);
      const [posRes, ordRes] = await Promise.all([
        this.authedPost('/api/Position/searchOpen', { accountId: accountIdNum }),
        this.authedPost('/api/Order/searchOpen', { accountId: accountIdNum })
      ]);

      const positions: any[] = posRes.data?.positions || [];
      const orders: any[] = ordRes.data?.orders || [];

      for (const o of orders) {
        if (o.id) {
          await this.authedPost('/api/Order/cancel', { accountId: accountIdNum, orderId: Number(o.id) });
        }
      }
      for (const p of positions) {
        if (p.contractId) {
          await this.authedPost('/api/Position/closeContract', { accountId: accountIdNum, contractId: p.contractId });
        }
      }

      return {
        success: true,
        message: `Flattened ${positions.length} open position(s) and cancelled ${orders.length} open order(s) on ProjectX.`,
        response: { closedPositions: positions.length, cancelledOrders: orders.length }
      };
    } catch (err: any) {
      return {
        success: false,
        message: `ProjectX flattenAll error: ${err?.message || err}`
      };
    }
  }
}
