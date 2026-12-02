import React, { useEffect, useState } from 'react';
import { Button } from '@pikoloo/darwin-ui';
import { FrameModal as Modal } from './FrameModal';
import { SFSymbol, type SFSymbolName } from '../icons/SFSymbol';
import { usePlayerStatic } from '../../context/PlayerContext';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Icon override (defaults to trash / info by `danger`). */
  icon?: SFSymbolName;
  /**
   * Turns the confirm into a one-field prompt (e.g. naming a folder before it is
   * created). Confirm stays disabled until the trimmed value is non-empty, and
   * `onValue` receives it right before the request resolves `true`.
   */
  input?: {
    placeholder?: string;
    defaultValue?: string;
    maxLength?: number;
    onValue: (value: string) => void;
  };
}

export const ConfirmDialog: React.FC = () => {
  // Rendered inside PlayerProvider; static (no 1Hz clock) so confirms never re-render on ticks.
  const { language, confirmRequest } = usePlayerStatic() as unknown as {
    language: string;
    confirmRequest: (ConfirmRequest & { resolve: (ok: boolean) => void }) | null;
  };
  const req = confirmRequest;
  const isAr = language === 'ar';
  const [value, setValue] = useState('');
  useEffect(() => {
    setValue(req?.input?.defaultValue ?? '');
  }, [req]);

  const canConfirm = !req?.input || value.trim().length > 0;
  const confirm = () => {
    if (!req || !canConfirm) return;
    req.input?.onValue(value.trim());
    req.resolve(true);
  };
  const icon: SFSymbolName = req?.icon || (req?.danger !== false ? 'trash.fill' : 'info.circle');

  return (
    <Modal
      isOpen={Boolean(req)}
      onClose={() => req?.resolve(false)}
      title={req?.title || (isAr ? 'تأكيد' : 'Confirm')}
      size="sm"
      glass
    >
      <div className="space-y-4 pt-1 text-center">
        <div
          className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto ${
            req?.danger !== false ? 'bg-red-500/10 text-red-500' : 'bg-link/10 text-link'
          }`}
        >
          <SFSymbol name={icon} className="w-6 h-6" />
        </div>
        {req?.message && (
          <p className="text-sm leading-relaxed text-ink-muted">
            {req.message}
          </p>
        )}
        {req?.input && (
          <input
            type="text"
            autoFocus
            value={value}
            maxLength={req.input.maxLength ?? 100}
            placeholder={req.input.placeholder}
            aria-label={req.title}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                confirm();
              }
            }}
            className="w-full rounded-control border border-line bg-tint px-3 py-2 text-sm text-ink placeholder:text-ink-faint outline-none focus-visible:ring-2 focus-visible:ring-link/50 select-text"
          />
        )}
        <div className="flex items-center gap-2 w-full pt-1">
          <Button
            type="button"
            variant="ghost"
            size="lg"
            onClick={() => req?.resolve(false)}
            className="flex-1 font-semibold"
          >
            {req?.cancelLabel || (isAr ? 'إلغاء' : 'Cancel')}
          </Button>
          <Button
            type="button"
            variant={req?.danger !== false ? 'destructive' : 'primary'}
            size="lg"
            onClick={confirm}
            disabled={!canConfirm}
            className="flex-1 font-semibold"
          >
            {req?.confirmLabel || (isAr ? 'تأكيد' : 'Confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default ConfirmDialog;
