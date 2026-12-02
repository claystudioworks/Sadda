import React, { useState, useEffect } from 'react';
import { useJam } from '../context/JamContext';
import { SFSymbol } from './icons/SFSymbol';
import { createLogger } from '../utils/logger';
import { Button, Input } from '@pikoloo/darwin-ui';
import { FrameModal as Modal } from './ui/FrameModal';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/Tabs';

const mlog = createLogger('JamModal');

export const JamModal: React.FC = () => {
  const { isJamModalOpen, closeJamModal, createJam, joinJam, isConnecting, isJamActive } = useJam();
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isJamModalOpen) {
      setError(null);
      setJoinCodeInput('');
    }
  }, [isJamModalOpen]);

  const handleCreate = async () => {
    mlog.info('Start a Jam button clicked', { isConnecting, isJamActive, mode });
    setError(null);
    const startedAt = Date.now();
    try {
      const code = await createJam();
      mlog.info('Jam created successfully', { code, tookMs: Date.now() - startedAt });
      closeJamModal();
    } catch (err) {
      mlog.error('Jam creation failed', { tookMs: Date.now() - startedAt, message: err instanceof Error ? err.message : undefined, error: err });
      setError(err instanceof Error && err.message ? err.message : 'Failed to create Jam session.');
    }
  };

  const handleJoin = async () => {
    setError(null);
    if (!joinCodeInput.trim()) {
      setError('Please enter a join code.');
      return;
    }
    const success = await joinJam(joinCodeInput);
    if (!success) {
      setError('Could not join that session. Check the code and try again.');
    } else {
      closeJamModal();
    }
  };

  // Auto-format join code input with dash
  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let val = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (val.length === 3 && !val.includes('-')) {
      val = val + '-';
    }
    if (val.length > 7) val = val.slice(0, 7);
    setJoinCodeInput(val);
  };

  return (
    <Modal
      isOpen={isJamModalOpen}
      onClose={closeJamModal}
      title="Jam Session"
      size="sm"
      glass
    >
      <div className="flex flex-col gap-4 pt-1">
        {/* Apple-styled Tabs */}
        <Tabs value={mode} onValueChange={(val) => { setMode(val as 'create' | 'join'); setError(null); }}>
          <TabsList className="w-full grid grid-cols-2">
            <TabsTrigger value="create" icon={<SFSymbol name="plus.circle" className="w-3.5 h-3.5" />}>
              Start Jam
            </TabsTrigger>
            <TabsTrigger value="join" icon={<SFSymbol name="person.2.fill" className="w-3.5 h-3.5" />}>
              Join Jam
            </TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="flex flex-col gap-4 pt-3">
            <div className="ak-frame ak-frame-xl/3.5 space-y-2.5 bg-tint ak-frame-border border-tint text-start">
              <div className="flex items-center gap-2">
                <SFSymbol name="person.2.fill" className="w-4 h-4 text-primary" />
                <span className="text-xs font-semibold text-ink">How it works</span>
              </div>
              <ul className="text-xs space-y-1.5 text-ink-muted">
                <li className="flex items-start gap-2">
                  <span className="text-primary font-semibold mt-0.5">1.</span>
                  <span>You become the host — your playback controls the session</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary font-semibold mt-0.5">2.</span>
                  <span>Share your private join code with friends</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary font-semibold mt-0.5">3.</span>
                  <span>Everyone hears the same music in sync</span>
                </li>
              </ul>
            </div>

            <Button
              type="button"
              variant="primary"
              size="lg"
              onClick={handleCreate}
              disabled={isConnecting || isJamActive}
              loading={isConnecting}
              loadingText="Creating Jam..."
              className="w-full font-semibold !bg-primary hover:!bg-primary-hover !text-white !border-0 shadow-md"
            >
              {isJamActive ? 'Already in a Jam' : 'Start a Jam'}
            </Button>
          </TabsContent>

          <TabsContent value="join" className="space-y-4 pt-3">
            <div className="space-y-1.5 text-start">
              <label className="text-xs font-semibold text-ink-muted">
                Enter Join Code
              </label>
              <Input
                size="lg"
                placeholder="ABC-123"
                value={joinCodeInput}
                onChange={handleCodeChange}
                onKeyDown={(e) => { if (e.key === 'Enter') handleJoin(); }}
                maxLength={8}
                autoFocus
              />
            </div>

            <Button
              type="button"
              variant="primary"
              size="lg"
              onClick={handleJoin}
              disabled={isConnecting || !joinCodeInput.trim()}
              loading={isConnecting}
              loadingText="Joining Jam..."
              className="w-full font-semibold !bg-primary hover:!bg-primary-hover !text-white !border-0 shadow-md"
            >
              Join Session
            </Button>
          </TabsContent>
        </Tabs>

        {error && (
          <div className="text-xs text-center font-medium ak-frame ak-frame-xl/3 bg-red-500/10 ak-frame-border border-red-500/20 text-red-400">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
};
