import type { ComponentProps } from 'react';
import { Modal } from '@pikoloo/darwin-ui';

export function FrameModal({ className, ...props }: ComponentProps<typeof Modal>) {
  return <Modal {...props} className={['frame-modal', className].filter(Boolean).join(' ')} />;
}
