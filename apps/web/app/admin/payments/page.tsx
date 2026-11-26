'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';

const PROVIDER_LABELS: Record<string, string> = {
  ALIPAY: '支付宝',
  WECHAT_PAY: '微信支付',
  OFFLINE_TRANSFER: '线下转账',
};
const KNOWN_PROVIDERS = Object.keys(PROVIDER_LABELS);

interface ConfigRow {
  id: string;
  key: string;
  category: string;
  value: Record<string, any>;
  version?: number;
  updatedAt?: string;
}

type ProviderForm = {
  enabled: boolean;
  sandbox: boolean;
  merchantId: string;
  callbackUrl: string;
  offlineQrKey: string;
  offlineNote: string;
};

const emptyForm: ProviderForm = {
  enabled: false,
  sandbox: false,
  merchantId: '',
  callbackUrl: '',
  offlineQrKey: '',
  offlineNote: '',
};

function toForm(value: Record<string, any> | undefined): ProviderForm {
  const source = value ?? {};
  return {
    enabled: source.enabled === true,
    sandbox: source.sandbox === true,
    merchantId: typeof source.merchantId === 'string' ? source.merchantId : '',
    callbackUrl: typeof source.callbackUrl === 'string' ? source.callbackUrl : '',
    offlineQrKey: typeof source.offlineQrKey === 'string' ? source.offlineQrKey : '',
    offlineNote: typeof source.offlineNote === 'string' ? source.offlineNote : '',
  };
}

function isMasked(value: string) {
  return value.includes('****');
}

export default function AdminPaymentsPage() {
  const [rows, setRows] = useState<ConfigRow[]>([]);
  const [forms, setForms] = useState<Record<string, ProviderForm>>({});
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyProvider, setBusyProvider] = useState('');

  const load = useCallback(() => {
    setState('loading');
    setError('');
    setNotice('');
    apiRequest<ConfigRow[]>('/admin/payment-configs')
      .then((list) => {
        const items = Array.isArray(list) ? list : [];
        setRows(items);
        const next: Record<string, ProviderForm> = {};
        for (const provider of KNOWN_PROVIDERS) {
          next[provider] = emptyForm;
        }
        for (const item of items) {
          const provider = item.key.startsWith('payment.') ? item.key.slice('payment.'.length) : item.key;
          next[provider] = toForm(item.value);
        }
        setForms(next);
        setState('ok');
      })
      .catch((err: Error) => {
        setError(err.message);
        setState('error');
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  function update(provider: string, patch: Partial<ProviderForm>) {
    setForms((current) => ({
      ...current,
      [provider]: { ...(current[provider] ?? emptyForm), ...patch },
    }));
  }

  async function saveProvider(e: FormEvent, provider: string) {
    e.preventDefault();
    const form = forms[provider] ?? emptyForm;
    setBusyProvider(provider);
    setError('');
    setNotice('');
    try {
      const body: Record<string, unknown> = {
        enabled: form.enabled,
        sandbox: form.sandbox,
        merchantId: form.merchantId.trim(),
        callbackUrl: form.callbackUrl.trim(),
        offlineNote: form.offlineNote.trim(),
      };
      // 已脱敏的字段原样忽略，后端会保留原有密钥，避免把掩码写回配置。
      if (form.offlineQrKey.trim() && !isMasked(form.offlineQrKey.trim())) {
        body.offlineQrKey = form.offlineQrKey.trim();
      }
      await apiRequest(`/admin/payment-configs/${encodeURIComponent(provider)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      setNotice(`${PROVIDER_LABELS[provider] ?? provider} 配置已保存`);
      load();
    } catch (err) {
      setError(`${PROVIDER_LABELS[provider] ?? provider} 保存失败：${(err as Error).message}`);
    } finally {
      setBusyProvider('');
    }
  }

  const providers = Array.from(new Set([...KNOWN_PROVIDERS, ...rows.map((row) => row.key.replace(/^payment\./, ''))]));

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>支付配置</h1>
          <p>配置各支付渠道的启用状态、商户号、回调地址与线下转账信息。密钥类字段在列表中以掩码显示。</p>
        </div>
        <button className="btn" type="button" onClick={load}>刷新</button>
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载支付配置…</div>}
      {state === 'error' && (
        <div className="state-box">
          配置加载失败：{error}
          <div style={{ marginTop: 14 }}><button className="btn" type="button" onClick={load}>重试</button></div>
        </div>
      )}
      {state === 'ok' && providers.length === 0 && <div className="state-box">暂无支付配置</div>}

      {error && state === 'ok' && <div className="error-box">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      {state === 'ok' && providers.map((provider) => {
        const form = forms[provider] ?? emptyForm;
        const saved = rows.find((row) => row.key === `payment.${provider}`);
        return (
          <section className="section" key={provider}>
            <form className="panel" onSubmit={(e) => saveProvider(e, provider)}>
              <div className="row-between" style={{ marginBottom: 16 }}>
                <div>
                  <h3>{PROVIDER_LABELS[provider] ?? provider}</h3>
                  <p className="small muted">
                    配置键：payment.{provider}
                    {saved?.version ? ` · 版本 v${saved.version}` : ' · 尚未配置'}
                    {saved?.updatedAt ? ` · 更新于 ${new Date(saved.updatedAt).toLocaleString('zh-CN', { hour12: false })}` : ''}
                  </p>
                </div>
                <span className={`badge ${form.enabled ? 'ok' : 'gray'}`}>{form.enabled ? '已启用' : '未启用'}</span>
              </div>

              <div className="row" style={{ flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: '1 1 200px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', marginBottom: 0 }}>
                    <input type="checkbox" checked={form.enabled} onChange={(e) => update(provider, { enabled: e.target.checked })} />
                    {' '}启用该渠道
                  </label>
                </div>
                <div className="field" style={{ flex: '1 1 200px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', marginBottom: 0 }}>
                    <input type="checkbox" checked={form.sandbox} onChange={(e) => update(provider, { sandbox: e.target.checked })} />
                    {' '}沙箱 / 测试模式
                  </label>
                </div>
              </div>

              <div className="row" style={{ flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: '1 1 260px' }}>
                  <label>商户号</label>
                  <input className="input" value={form.merchantId} onChange={(e) => update(provider, { merchantId: e.target.value })} placeholder="选填" />
                </div>
                <div className="field" style={{ flex: '1 1 320px' }}>
                  <label>支付回调地址</label>
                  <input className="input" value={form.callbackUrl} onChange={(e) => update(provider, { callbackUrl: e.target.value })} placeholder="https://example.com/api/pay/callback" />
                </div>
              </div>

              <div className="field">
                <label>线下收款二维码对象键（敏感字段）</label>
                <input className="input" value={form.offlineQrKey} onChange={(e) => update(provider, { offlineQrKey: e.target.value })} placeholder={isMasked(form.offlineQrKey) ? '已脱敏，留空表示不修改' : '选填'} />
                <div className="hint">显示为 **** 时代表已保存的密钥，留空或保持原样不会覆盖。</div>
              </div>

              <div className="field">
                <label>线下转账说明</label>
                <textarea className="textarea" style={{ minHeight: 90 }} value={form.offlineNote} onChange={(e) => update(provider, { offlineNote: e.target.value })} placeholder="例如：请在备注中填写订单号" />
              </div>

              <div className="row-between">
                <span className="small muted">保存操作会写入版本与审计记录。</span>
                <button className="btn primary" type="submit" disabled={busyProvider === provider}>
                  {busyProvider === provider ? '保存中…' : '保存配置'}
                </button>
              </div>
            </form>
          </section>
        );
      })}
    </>
  );
}
