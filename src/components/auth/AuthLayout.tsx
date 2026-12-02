import React from 'react';
import { WindowControls } from '../WindowControls';

interface AuthLayoutProps {
  children: React.ReactNode;
}

export const AuthLayout: React.FC<AuthLayoutProps> = ({ children }) => {
  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden select-none bg-canvas text-ink">
      {/* Top Drag Region & Window Control Bar */}
      <div
        data-tauri-drag-region
        className="w-full flex items-center justify-end px-6 py-3 shrink-0"
      >
        <WindowControls showBell={false} />
      </div>

      {/* Main Auth Content */}
      <div className="flex-1 flex items-center justify-center p-6 overflow-y-auto">
        <div className="w-full max-w-md space-y-8">
          {children}
        </div>
      </div>
    </div>
  );
};
