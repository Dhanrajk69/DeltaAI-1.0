import React, { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Smartphone, Download, X } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

interface PWAInstallButtonProps {}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Suppress install prompt when already running in standalone PWA mode
  if (isInstalled) {
    return null;
  }

  if (!isInstallable && !isIOS) return null;

  const handleInstallClick = async () => {
    triggerHaptic('medium');
    if (isInstallable) {
      const res = await install();
      if (res) triggerHaptic('success');
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        className="flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 md:h-8 px-2.5 text-xs font-semibold text-[#10B981] bg-[#0E1626] border border-[#23324B] rounded-md hover:bg-[#1B283E] hover:border-[#23324B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        title="Install DeltaAI Web App to Home Screen"
      >
        <Smartphone className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
        <span className="hidden sm:inline">Install App</span>
        <span className="sm:hidden">Install</span>
        <Download className="w-3 h-3 text-[#10B981] hidden sm:inline shrink-0" />
      </button>

      {/* iOS Safari Fallback Guide */}
      {isIOS && showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#060B14]/80 p-4">
          <div className="w-full max-w-sm rounded-md bg-[#141E30] border border-[#23324B] p-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#23324B]">
              <h3 className="font-display text-sm font-semibold text-[#E2E8F0]">Install on iPhone / iPad</h3>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-3 text-xs text-[#E2E8F0] space-y-2 leading-relaxed">
              <p>1. Open Safari and tap the <strong className="text-[#38BDF8]">Share</strong> icon on the bottom toolbar.</p>
              <p>2. Scroll down and select <strong className="text-[#38BDF8]">Add to Home Screen</strong>.</p>
              <p>3. Tap <strong className="text-[#38BDF8]">Add</strong> in the top right to install DeltaAI as a standalone mobile terminal.</p>
            </div>
            <button
              onClick={() => setShowIOSGuide(false)}
              className="mt-4 w-full rounded-md bg-[#1B283E] border border-[#23324B] py-2 text-xs font-medium text-[#E2E8F0] hover:border-[#38BDF8]/60 cursor-pointer"
            >
              Close Guide
            </button>
          </div>
        </div>
      )}
    </>
  );
};
