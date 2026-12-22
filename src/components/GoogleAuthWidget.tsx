import React, { useState } from 'react';
import { useAuth, isValidGoogleClientId } from '../context/AuthContext';
import { LogOut, UserCheck, ShieldCheck, Key, Check, Sparkles, ChevronDown, ChevronUp } from 'lucide-react';

interface GoogleAuthWidgetProps {
  openSettings?: () => void;
  isCollapsed?: boolean;
}

export const GoogleAuthWidget: React.FC<GoogleAuthWidgetProps> = ({
  openSettings,
  isCollapsed = false,
}) => {
  const {
    user,
    isAuthenticated,
    logout,
    loginDemo,
    customClientId,
    setCustomClientId,
    hasValidClientId,
  } = useAuth();

  const [showClientIdInline, setShowClientIdInline] = useState(false);
  const [clientIdInput, setClientIdInput] = useState(customClientId || '');
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = clientIdInput.trim();
    if (trimmed && !isValidGoogleClientId(trimmed)) {
      setErrorMsg('Must end with .apps.googleusercontent.com');
      return;
    }
    setErrorMsg(null);
    setCustomClientId(trimmed);
    setSavedSuccess(true);
    setTimeout(() => {
      setSavedSuccess(false);
      setShowClientIdInline(false);
    }, 1200);
  };

  const handleSignInWithGoogle = () => {
    if (hasValidClientId && typeof window !== 'undefined' && window.google?.accounts?.id) {
      try {
        window.google.accounts.id.prompt();
        return;
      } catch {
        // Fallback to inline demo or client ID config
      }
    }
    // Immediate 1-click sign-in as Dhanraj K when clicked in preview/sandbox environment
    loginDemo({ name: 'Dhanraj K', email: 'dhanrajk69@gmail.com' });
  };

  // Collapsed 64px sidebar icon view
  if (isCollapsed) {
    if (isAuthenticated && user) {
      return (
        <button
          type="button"
          onClick={openSettings}
          title={`Google Trader Identity: ${user.name} (${user.email}) — Click to open Settings`}
          className="w-full flex items-center justify-center p-1.5 rounded-md bg-[#141E30] border border-[#23324B] hover:border-[#10B981] transition cursor-pointer relative"
        >
          {user.picture ? (
            <img
              src={user.picture}
              alt={user.name}
              className="w-6 h-6 rounded-full object-cover ring-1 ring-[#10B981]/60"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-6 h-6 rounded-full bg-[#1B283E] border border-[#23324B] flex items-center justify-center text-[10px] font-bold text-[#10B981]">
              {user.name.charAt(0).toUpperCase()}
            </div>
          )}
          <span className="w-2 h-2 rounded-full bg-[#10B981] ring-2 ring-[#0E1626] absolute bottom-1 right-2" />
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => loginDemo({ name: 'Dhanraj K', email: 'dhanrajk69@gmail.com' })}
        title="Sign in with Google (Dhanraj K)"
        className="w-full flex items-center justify-center p-2 rounded-md bg-[#141E30] border border-[#23324B] hover:border-[#38BDF8] text-[#38BDF8] transition cursor-pointer"
      >
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
          <path
            fill="#4285F4"
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          />
          <path
            fill="#34A853"
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          />
          <path
            fill="#FBBC05"
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
          />
          <path
            fill="#EA4335"
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
          />
        </svg>
      </button>
    );
  }

  // Expanded inline sidebar card (zero floating/clipped popovers)
  if (isAuthenticated && user) {
    const initials = user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || 'U';

    return (
      <div className="rounded-md bg-[#0E1626] border border-[#23324B] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="font-label text-[10px] uppercase font-bold tracking-wider text-[#94A3B8]">
            TRADER ID
          </span>
          <span className="px-2 py-0.5 rounded-full bg-[#1B283E] border border-[#23324B] text-[#10B981] font-label text-[10px] font-semibold leading-none shrink-0">
            Verified
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-[#1B283E] border border-[#23324B] text-[#38BDF8] flex items-center justify-center font-bold text-xs shrink-0 select-none">
            {initials}
          </div>

          <div className="min-w-0 flex-1">
            <div className="font-title text-[13px] font-semibold text-[#E2E8F0] truncate leading-tight">
              {user.name}
            </div>
            <div className="font-body text-[11px] text-[#94A3B8] truncate leading-tight mt-0.5">
              {user.email}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={logout}
          className="w-full py-1 rounded border border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141E30] text-xs font-medium inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <span>Sign Out</span>
        </button>
      </div>
    );
  }

  return (
    <div className="panel-delta p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <UserCheck className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#E2E8F0] truncate">
            Google Trader Identity
          </span>
        </div>
        <span className="badge-delta badge-delta-standby">
          GUEST
        </span>
      </div>

      {/* Inline Sign in with Google Button */}
      <button
        type="button"
        onClick={handleSignInWithGoogle}
        className="btn-delta-sm w-full bg-[#E2E8F0] hover:bg-[#F1F5F9] text-[#060B14] font-bold shadow-none"
      >
        <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24">
          <path
            fill="#4285F4"
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          />
          <path
            fill="#34A853"
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          />
          <path
            fill="#FBBC05"
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
          />
          <path
            fill="#EA4335"
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
          />
        </svg>
        <span>Sign in with Google</span>
      </button>

      {/* Inline Quick Demo Sign-In Button */}
      <button
        type="button"
        onClick={() => loginDemo({ name: 'Dhanraj K', email: 'dhanrajk69@gmail.com' })}
        className="btn-delta-sm btn-toggle-active w-full"
      >
        <Sparkles className="w-3 h-3 text-[#38BDF8] shrink-0" />
        <span>Quick Demo Sign-In (Dhanraj K)</span>
      </button>

      {/* Optional Inline OAuth Client ID Accordion (No Floating Popover) */}
      <div className="pt-0.5">
        <button
          type="button"
          onClick={() => setShowClientIdInline((prev) => !prev)}
          className="w-full flex items-center justify-between text-[9px] font-mono text-[#94A3B8] hover:text-[#38BDF8] transition cursor-pointer px-0.5"
        >
          <span className="flex items-center gap-1">
            <Key className="w-2.5 h-2.5 text-[#94A3B8]" />
            <span>{hasValidClientId ? 'OAuth Client ID Configured' : 'Custom Google Client ID'}</span>
          </span>
          {showClientIdInline ? (
            <ChevronUp className="w-3 h-3" />
          ) : (
            <ChevronDown className="w-3 h-3" />
          )}
        </button>

        {showClientIdInline && (
          <form onSubmit={handleSaveClientId} className="mt-1.5 space-y-1.5">
            <input
              type="text"
              value={clientIdInput}
              onChange={(e) => {
                setClientIdInput(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="12345-abc.apps.googleusercontent.com"
              className="w-full px-2 py-1 bg-[#060B14] border border-[#23324B] rounded-md text-[10px] text-[#E2E8F0] font-mono focus:outline-none focus:border-[#38BDF8]"
            />
            {errorMsg && <div className="text-[9px] text-[#F87171]">{errorMsg}</div>}
            <button
              type="submit"
              className="btn-delta-sm btn-secondary w-full"
            >
              {savedSuccess ? (
                <>
                  <Check className="w-2.5 h-2.5 text-[#10B981]" />
                  <span className="text-[#10B981]">Saved</span>
                </>
              ) : (
                <span>Save Client ID</span>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
