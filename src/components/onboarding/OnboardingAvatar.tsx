import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { SFSymbol } from '../icons/SFSymbol';
import { Button } from '@pikoloo/darwin-ui';

const log = createLogger('OnboardingAvatar');

export const OnboardingAvatar: React.FC = () => {
  const { user, updateProfile, setOnboardingStep } = useUser();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          log.debug('Avatar set via upload', { name: file.name, size: file.size });
          updateProfile({ avatar: event.target.result as string });
        }
      };
      reader.onerror = () => {
        log.warn('Avatar upload failed to read file', { name: file.name, size: file.size });
      };
      reader.readAsDataURL(file);
    }
    // Reset so the same file can be picked twice.
    e.target.value = '';
  };

  const stopCamera = () => {
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch { /* ignore */ }
    streamRef.current = null;
    setCameraReady(false);
  };

  const closeCameraModal = () => {
    stopCamera();
    setIsCameraModalOpen(false);
    setCameraError(null);
  };

  const openCameraModal = async () => {
    setCameraError(null);
    setCameraReady(false);
    setIsCameraModalOpen(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera is not available on this device.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      streamRef.current = stream;
      // Wait a tick for the <video> to mount inside the portal.
      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.play().catch(() => undefined);
        }
      });
    } catch (err) {
      log.warn('Camera access denied/unavailable', err);
      setCameraError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera access was denied. Allow access in your browser, or use Upload instead.'
          : 'Camera is not available on this device. Use Upload instead.'
      );
      stopCamera();
    }
  };

  useEffect(() => {
    if (isCameraModalOpen && streamRef.current && videoRef.current && !videoRef.current.srcObject) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => undefined);
    }
  }, [isCameraModalOpen]);

  useEffect(() => () => stopCamera(), []);

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      setCameraError('No camera frame yet — wait a moment and try again.');
      return;
    }
    const canvas = document.createElement('canvas');
    const size = Math.min(video.videoWidth, video.videoHeight);
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCameraError('Could not capture a photo. Try Upload instead.');
      return;
    }
    const sx = (video.videoWidth - size) / 2;
    const sy = (video.videoHeight - size) / 2;
    ctx.drawImage(video, sx, sy, size, size, 0, 0, size, size);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    log.debug('Avatar set via camera capture');
    updateProfile({ avatar: dataUrl });
    closeCameraModal();
  };

  return (
    <div className="w-full max-w-md flex flex-col gap-8 text-center animate-step-blur">
      <div className="space-y-2">
        <p className="eyebrow">Step 1 of 3</p>
        <h1 className="text-3xl font-special">Add a profile picture</h1>
        <p className="text-sm text-ink-muted">Helps friends recognize you across Sadda.</p>
      </div>

      <div className="card-surface auth-card">
        <div className="flex justify-center">
          <div className="relative group cursor-pointer" onClick={() => fileInputRef.current?.click()}>
            <div className="avatar placeholder">
              <div className="w-32 h-32 rounded-full flex items-center justify-center overflow-hidden transition duration-300 group-hover:shadow-lg border border-line bg-surface-hover">
                {user.avatar ? (
                  <img src={user.avatar} alt="Profile" className="w-full h-full object-cover transition-transform duration-500" />
                ) : (
                  <SFSymbol name="plus" className="w-8 h-8 transition-transform duration-300 text-ink-faint" />
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}
              className="w-8 h-8 rounded-full border-0 absolute bottom-0 right-0 flex items-center justify-center cursor-pointer shadow-md transition-transform duration-200 bg-ink text-canvas"
            >
              <SFSymbol name="pencil" className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
          </div>
        </div>

        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileUpload}
          accept="image/*"
          className="hidden"
        />
        {/* Native camera capture fallback (mobile): opens the device camera directly. */}
        <input
          type="file"
          ref={cameraInputRef}
          onChange={handleFileUpload}
          accept="image/*"
          capture="user"
          className="hidden"
        />

        {/* Username / Display Name Input */}
        <div className="space-y-1.5 text-start max-w-xs mx-auto">
          <label className="eyebrow">Your Username</label>
          <div className="relative flex items-center">
            <span className="absolute left-3 text-sm opacity-50 text-ink">@</span>
            <input
              type="text"
              value={user.username || ''}
              onChange={(e) => updateProfile({
                username: e.target.value.toLowerCase().replace(/\s+/g, '_'),
                displayName: e.target.value
              })}
              placeholder="enter_username"
              className="input w-full ps-7 pe-3 py-2 text-sm rounded-xl outline-none border font-medium bg-surface-hover border-line text-ink"
            />
          </div>
        </div>

        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => openCameraModal()}
            leftIcon={<SFSymbol name="camera" className="w-4 h-4" strokeWidth={2} />}
          >
            Take photo
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            leftIcon={<SFSymbol name="arrow.down.circle" className="w-4 h-4" strokeWidth={2} />}
          >
            Upload
          </Button>
        </div>
      </div>

      <div className="flex gap-3">
        <Button
          variant="ghost"
          size="lg"
          onClick={() => setOnboardingStep('welcome')}
        >
          Back
        </Button>
        <Button
          variant="primary"
          size="lg"
          onClick={() => setOnboardingStep('bio')}
          className="flex-1"
        >
          Continue
        </Button>
      </div>
      <button
        onClick={() => setOnboardingStep('bio')}
        className="text-sm underline block mx-auto cursor-pointer text-ink-muted"
      >
        Skip this step
      </button>

      {/* Real camera capture modal: live preview, no stock images. */}
      {isCameraModalOpen && createPortal(
        <div className="fixed inset-0 z-modal flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-fade-in">
          <div className="card-surface w-full max-w-sm rounded p-6 space-y-5 text-start animate-center-expand shadow-2xl border border-line bg-surface">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full flex items-center justify-center bg-surface-hover text-ink">
                <SFSymbol name="camera" className="w-5 h-5" strokeWidth={2} />
              </div>
              <div>
                <h3 className="text-lg font-medium text-ink">Take a profile photo</h3>
                <p className="text-xs text-ink-muted">Live camera preview — nothing is set until you capture.</p>
              </div>
            </div>

            <div className="rounded border overflow-hidden flex items-center justify-center bg-canvas border-line min-h-[192px]">
              {cameraError ? (
                <div className="p-4 text-center space-y-3">
                  <p className="text-xs text-ink-muted">{cameraError}</p>
                  <Button variant="secondary" size="sm" onClick={() => cameraInputRef.current?.click()}>
                    Use device camera / upload instead
                  </Button>
                </div>
              ) : (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  onCanPlay={() => setCameraReady(true)}
                  className="w-full h-48 object-cover"
                />
              )}
            </div>

            <div className="flex gap-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={closeCameraModal}
                className="flex-1"
              >
                Cancel
              </Button>
              {!cameraError && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleCapture}
                  disabled={!cameraReady && !videoRef.current}
                  className="flex-1"
                >
                  Capture
                </Button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
