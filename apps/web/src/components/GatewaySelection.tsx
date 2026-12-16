import { useCallback, useRef, useState } from 'react';
import { CreditCard, ShieldCheck } from 'lucide-react';
import { Button, Modal } from './ui';

export interface PaymentGatewayOption {
  code: string;
  label: string;
  sandbox?: boolean;
}

/** Ask only when server policy explicitly requests a choice; server still validates availability. */
export function useGatewaySelection() {
  const [options, setOptions] = useState<PaymentGatewayOption[]>([]);
  const resolver = useRef<((code: string | null) => void) | null>(null);

  const chooseGateway = useCallback((next: PaymentGatewayOption[]) => new Promise<string | null>((resolve) => {
    resolver.current = resolve;
    setOptions(next);
  }), []);

  const finish = (code: string | null) => {
    resolver.current?.(code);
    resolver.current = null;
    setOptions([]);
  };

  const dialog = (
    <Modal open={options.length > 0} onClose={() => finish(null)} title="انتخاب درگاه پرداخت">
      <div className="space-y-2">
        <p className="mb-3 text-sm leading-6 text-navy-600">یکی از درگاه‌های فعال را برای ادامه انتخاب کنید.</p>
        {options.map((provider) => (
          <button key={provider.code} type="button" onClick={() => finish(provider.code)}
            className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface-1 p-4 text-right transition hover:border-brand-300 hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-brand-700"><CreditCard className="size-5" /></span>
            <span className="min-w-0 flex-1"><span className="block font-bold text-navy-900">{provider.label}</span>
              {provider.sandbox && <span className="mt-0.5 block text-xs text-amber-700">محیط آزمایشی؛ پول واقعی جابه‌جا نمی‌شود</span>}
            </span>
            <ShieldCheck className="size-4 text-emerald-600" />
          </button>
        ))}
      </div>
      <div className="mt-4 flex justify-end"><Button variant="ghost" onClick={() => finish(null)}>انصراف</Button></div>
    </Modal>
  );

  return { chooseGateway, dialog };
}
