import { moneyForwardHttpError, retryMoneyForwardRead } from './moneyforward.mjs';

const exchangeUrl = 'https://api.biz.moneyforward.com/auth/exchange';
const accountingUrl = 'https://api-accounting.moneyforward.com';
const routes = {
  offices: { path: '/api/v3/accessible_offices', method: 'api_getAccessibleOffices' },
  journals: { path: '/api/v3/journals', method: 'api_getJournals' },
  transactions: { path: '/api/v3/transactions', method: 'api_getTransactions' },
  connected_accounts: { path: '/api/v3/connected_accounts', method: 'api_getConnectedAccounts' },
  trial_balance_bs: { path: '/api/v3/reports/trial_balance_bs', method: 'api_getTrialBalanceBS' },
  trial_balance_pl: { path: '/api/v3/reports/trial_balance_pl', method: 'api_getTrialBalancePL' }
};

export function moneyForwardAccountingApi(apiKey, fetchImpl = globalThis.fetch) {
  if (!apiKey?.trim()) throw new Error('MoneyForwardのAPIキーを設定してください');
  let token;
  let expiresAt = 0;

  async function requestJson(label, url, method, secret) {
    return retryMoneyForwardRead(label, async () => {
      const response = await fetchImpl(url.toString(), {
        method,
        headers: { Accept: 'application/json', Authorization: `Bearer ${secret}` },
        redirect: 'error',
        signal: AbortSignal.timeout(60_000)
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw moneyForwardHttpError(label, response);
      }
      const bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length>32_000_000)throw new Error('MoneyForwardの応答が大きすぎます');
      let data;try{data=JSON.parse(bytes.toString('utf8'));}catch{throw new Error('MoneyForwardのJSON応答を読み取れません');}
      return {data,bytes};
    });
  }

  async function accessToken() {
    if (token && Date.now() < expiresAt) return token;
    const label = 'MoneyForward APIキー認証';
    const {data:{ access_token, token_type, expires_in }} = await requestJson(label, exchangeUrl, 'POST', apiKey.trim());
    if (typeof access_token !== 'string' || !access_token || token_type !== 'Bearer' ||
        !Number.isSafeInteger(expires_in) || expires_in <= 0) {
      throw new Error(`${label}: トークン応答の形式に未対応です`);
    }
    token = access_token;
    expiresAt = Date.now() + Math.max(expires_in - 60, 0) * 1000;
    return token;
  }

  return {
    async read(kind, args) {
      if (!Object.hasOwn(routes, kind)) throw new Error(`会計APIの再取得対象外です: ${kind}`);
      const { path, method } = routes[kind];
      const url = new URL(path, accountingUrl);
      url.search = new URLSearchParams(args).toString();
      const {data,bytes} = await requestJson(`MoneyForward 会計API (${kind})`, url, 'GET', await accessToken());
      return { method, request: args, payload: data, data, raw_body:bytes };
    }
  };
}
