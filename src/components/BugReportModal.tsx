import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  DialogClose,
  Textarea,
  Input,
  Button,
} from '@pikoloo/darwin-ui';
import { usePlayerStatic } from '../context/PlayerContext';
import { useUser } from '../context/UserContext';
import { createLogger } from '../utils/logger';
import { submitBugReport } from '../services/securityService';
import { SFSymbol } from './icons/SFSymbol';

const log = createLogger('BugReportModal');

interface BugReportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const BugReportModal: React.FC<BugReportModalProps> = ({ isOpen, onClose }) => {
  const { language } = usePlayerStatic();
  const { user } = useUser();

  const [whatHappened, setWhatHappened] = useState('');
  const [where, setWhere] = useState('');
  const [expected, setExpected] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  const isAr = language === 'ar';

  const resetForm = () => {
    setWhatHappened('');
    setWhere('');
    setExpected('');
    setError(null);
    setIsSubmitted(false);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whatHappened.trim() || !where.trim() || !expected.trim()) {
      setError(isAr ? 'يرجى تعبئة جميع الحقول المطلوبة' : 'Please fill in all required fields.');
      return;
    }

    setSending(true);
    setError(null);

    try {
      log.info('Submitting bug report via Supabase database', { where: where.trim(), user: user.username });
      
      const res = await submitBugReport({
        whatHappened: whatHappened.trim(),
        whereItHappened: where.trim(),
        expectedBehaviour: expected.trim(),
        userId: user?.id,
        username: user?.username,
        email: user?.email,
        language,
      });

      if (res.success) {
        log.info('Bug report successfully saved to database', { reportId: res.reportId });
        setIsSubmitted(true);
      } else {
        setError(res.error || (isAr ? 'تعذّر إرسال التقرير. يرجى التحقق من اتصالك والمحاولة لاحقًا.' : 'Failed to submit report. Please check your connection and try again.'));
      }
    } catch (err) {
      log.warn('Bug report submission error', err);
      setError(
        isAr
          ? 'حدث خطأ غير متوقع أثناء إرسال التقرير.'
          : 'An unexpected error occurred while sending the report.'
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent size="md" glass>
        {isSubmitted ? (
          <div className="py-8 px-4 text-center space-y-4 animate-center-expand">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/20 text-emerald-500 dark:text-emerald-400 flex items-center justify-center shadow-lg">
              <SFSymbol name="checkmark" className="w-7 h-7" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-white tracking-tight">
                {isAr ? 'تم إرسال التقرير' : 'Report sent'}
              </h2>
              <p className="text-xs text-neutral-300 max-w-sm mx-auto leading-relaxed">
                {isAr ? 'شكرًا. سنراجعه قريبًا.' : 'Thanks. We’ll look into it.'}
              </p>
            </div>
            <div className="pt-3">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleClose}
                className="px-6 h-8 text-xs font-semibold"
              >
                {isAr ? 'تم' : 'Done'}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{isAr ? 'الإبلاغ عن خطأ' : 'Report a Bug'}</DialogTitle>
              <DialogDescription>
                {isAr ? 'أخبرنا بما حدث.' : 'Tell us what went wrong.'}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleSubmit}>
              <DialogBody className="space-y-4">
                <div className="space-y-1.5 text-start rtl:text-end">
                  <label className="text-xs font-medium text-ink-muted">
                    {isAr ? 'ماذا حدث؟ *' : 'What happened? *'}
                  </label>
                  <Textarea
                    value={whatHappened}
                    onChange={(e) => setWhatHappened(e.target.value)}
                    placeholder={
                      isAr
                        ? 'مثال: توقف تشغيل الأغنية فجأة عند الضغط على زر التالي…'
                        : "e.g. Playback stopped suddenly when I pressed Next…"
                    }
                    rows={3}
                    resize="vertical"
                    autoResize
                    error={Boolean(error && !whatHappened.trim())}
                  />
                </div>

                <div className="space-y-1.5 text-start rtl:text-end">
                  <label className="text-xs font-medium text-ink-muted">
                    {isAr ? 'أين حدث؟ *' : 'Where did it happen? *'}
                  </label>
                  <Input
                    value={where}
                    onChange={(e) => setWhere(e.target.value)}
                    placeholder={
                      isAr
                        ? 'مثال: صفحة قائمة التشغيل، أثناء إنشاء Jam…'
                        : 'e.g. Playlist page, while hosting a Jam…'
                    }
                    error={Boolean(error && !where.trim())}
                  />
                </div>

                <div className="space-y-1.5 text-start rtl:text-end">
                  <label className="text-xs font-medium text-ink-muted">
                    {isAr ? 'ما السلوك المتوقع؟ *' : 'What was the expected behaviour? *'}
                  </label>
                  <Textarea
                    value={expected}
                    onChange={(e) => setExpected(e.target.value)}
                    placeholder={
                      isAr
                        ? 'مثال: يجب أن تبدأ الأغنية التالية تلقائيًا…'
                        : 'e.g. The next track should start playing automatically…'
                    }
                    rows={3}
                    resize="vertical"
                    autoResize
                    error={Boolean(error && !expected.trim())}
                  />
                </div>

                {error && (
                  <p className="text-xs text-rose-400 font-medium">{error}</p>
                )}
              </DialogBody>

              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost" size="sm" disabled={sending}>
                    {isAr ? 'إلغاء' : 'Cancel'}
                  </Button>
                </DialogClose>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={sending}
                  loadingText={isAr ? 'جارٍ الإرسال…' : 'Sending…'}
                >
                  {isAr ? 'إرسال التقرير' : 'Send Report'}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
