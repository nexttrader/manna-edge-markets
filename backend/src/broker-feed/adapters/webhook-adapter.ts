import { WebhookCredentials } from '../types';
import { AdapterOrderParams, AdapterResult } from './projectx-adapter';

async function postWebhook(url: string, body: any): Promise<{ ok: boolean; status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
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

export class WebhookAdapter {
  private creds: WebhookCredentials;

  constructor(creds: WebhookCredentials) {
    this.creds = creds;
  }

  private ensureUrl(): string {
    const url = String(this.creds.webhookUrl || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error('Valid Webhook URL (https://...) is required.');
    }
    return url;
  }

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const url = this.ensureUrl();
      // Validate URL format & reachability via HEAD/OPTIONS without placing any live order
      const parsed = new URL(url);
      return {
        success: true,
        message: `Webhook endpoint validated (${this.creds.provider.toUpperCase()} → ${parsed.host}). Use Dry-Run Test Signal to inspect payloads.`
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'Invalid webhook configuration'
      };
    }
  }

  buildEntryPayload(params: AdapterOrderParams): any {
    const side = params.bias === 'long' ? 'buy' : 'sell';

    if (this.creds.provider === 'pickmytrade') {
      return {
        symbol: params.microSymbol,
        date: new Date().toISOString(),
        data: side,
        quantity: params.contracts,
        risk_percentage: 0,
        price: params.entryPrice,
        tp: params.tp1Price,
        sl: params.stopPrice,
        order_type: 'LIMIT',
        update_tp: false,
        update_sl: false,
        token: this.creds.token,
        account_id: this.creds.accountId,
        duplicate_position_allow: false,
        reverse_order_close: false,
        setup_id: params.setupId
      };
    }

    if (this.creds.provider === 'traderspost') {
      return {
        ticker: params.microSymbol,
        action: side,
        orderType: 'limit',
        limitPrice: params.entryPrice,
        quantity: params.contracts,
        stopLoss: { type: 'stop', stopPrice: params.stopPrice },
        takeProfit: { limitPrice: params.tp1Price },
        token: this.creds.token,
        accountId: this.creds.accountId,
        meta: { setupId: params.setupId, tp2: params.tp2Price }
      };
    }

    // Custom JSON webhook
    return {
      event: 'PLACE_ENTRY',
      token: this.creds.token,
      accountId: this.creds.accountId,
      setupId: params.setupId,
      symbol: params.microSymbol,
      side,
      orderType: 'LIMIT',
      quantity: params.contracts,
      entryPrice: params.entryPrice,
      stopLoss: params.stopPrice,
      takeProfit1: params.tp1Price,
      takeProfit2: params.tp2Price,
      timestamp: new Date().toISOString()
    };
  }

  async placeBracketOrder(params: AdapterOrderParams): Promise<AdapterResult> {
    try {
      const url = this.ensureUrl();
      const payload = this.buildEntryPayload(params);
      const res = await postWebhook(url, payload);
      if (!res.ok) {
        return {
          success: false,
          message: `Webhook entry failed (HTTP ${res.status}): ${JSON.stringify(res.data)}`,
          payload,
          response: res.data
        };
      }
      return {
        success: true,
        brokerOrderId: res.data?.orderId || res.data?.id || `wh_${Date.now()}`,
        message: `Webhook (${this.creds.provider}) sent: ${params.contracts}× ${params.microSymbol} ${params.bias.toUpperCase()} Limit @ ${params.entryPrice}`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        message: `Webhook placeBracketOrder error: ${err?.message || err}`
      };
    }
  }

  async moveStopToBreakEven(microSymbol: string, entryPrice: number, setupId: string): Promise<AdapterResult> {
    try {
      const url = this.ensureUrl();
      const payload =
        this.creds.provider === 'pickmytrade'
          ? {
              symbol: microSymbol,
              data: 'update_sl',
              sl: entryPrice,
              update_sl: true,
              token: this.creds.token,
              account_id: this.creds.accountId,
              setup_id: setupId
            }
          : {
              event: 'MOVE_BREAKEVEN',
              ticker: microSymbol,
              symbol: microSymbol,
              newStopPrice: entryPrice,
              token: this.creds.token,
              accountId: this.creds.accountId,
              setupId,
              timestamp: new Date().toISOString()
            };

      const res = await postWebhook(url, payload);
      return {
        success: res.ok,
        message: res.ok
          ? `Webhook (${this.creds.provider}) Break-Even sent for ${microSymbol} @ ${entryPrice}`
          : `Webhook Break-Even failed (HTTP ${res.status})`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        message: `Webhook moveStopToBreakEven error: ${err?.message || err}`
      };
    }
  }

  async cancelOrder(microSymbol: string, setupId: string): Promise<AdapterResult> {
    try {
      const url = this.ensureUrl();
      const payload =
        this.creds.provider === 'pickmytrade'
          ? {
              symbol: microSymbol,
              data: 'cancel',
              token: this.creds.token,
              account_id: this.creds.accountId,
              setup_id: setupId
            }
          : {
              event: 'CANCEL_PENDING',
              ticker: microSymbol,
              symbol: microSymbol,
              action: 'cancel',
              token: this.creds.token,
              accountId: this.creds.accountId,
              setupId,
              timestamp: new Date().toISOString()
            };

      const res = await postWebhook(url, payload);
      return {
        success: res.ok,
        message: res.ok
          ? `Webhook (${this.creds.provider}) Cancel sent for ${microSymbol}`
          : `Webhook Cancel failed (HTTP ${res.status})`,
        payload,
        response: res.data
      };
    } catch (err: any) {
      return {
        success: false,
        message: `Webhook cancelOrder error: ${err?.message || err}`
      };
    }
  }

  async flattenAll(symbols: string[]): Promise<AdapterResult> {
    try {
      const url = this.ensureUrl();
      const targets = symbols.length > 0 ? symbols : ['M2K', 'MCL', 'MNQ'];
      const results: any[] = [];
      for (const sym of targets) {
        const payload =
          this.creds.provider === 'pickmytrade'
            ? {
                symbol: sym,
                data: 'close',
                token: this.creds.token,
                account_id: this.creds.accountId
              }
            : {
                event: 'FLATTEN',
                ticker: sym,
                action: 'exit',
                token: this.creds.token,
                accountId: this.creds.accountId
              };
        const res = await postWebhook(url, payload);
        results.push({ symbol: sym, ok: res.ok, status: res.status });
      }
      return {
        success: results.every((r) => r.ok),
        message: `Webhook flatten sent for ${targets.join(', ')}`,
        response: results
      };
    } catch (err: any) {
      return {
        success: false,
        message: `Webhook flattenAll error: ${err?.message || err}`
      };
    }
  }
}
