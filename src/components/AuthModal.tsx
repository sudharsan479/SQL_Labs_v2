import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Server,
  Upload,
  X,
} from 'lucide-react';
import {
  onPremConfirmPasswordReset,
  onPremRequestPasswordReset,
  onPremSignIn,
  onPremSignUp,
} from '../cloud/onpremClient';
import {
  getIsSupabaseConfigured,
  sendPasswordResetEmail,
  signInWithEmail,
  signInWithGoogleOAuth,
  signUpWithEmail,
  type CloudUser,
} from '../cloud/supabaseClient';
import { SqlLabsLogo } from './SqlLabsLogo';

export type AuthProviderKind = 'onprem' | 'supabase';

interface AuthModalProps {
  isOpen: boolean;
  supabaseReady: boolean;
  onClose: () => void;
  onOnPremAuthenticated: (user: CloudUser) => void;
  onExportWorkspaceBackup: () => void;
  onImportWorkspaceBackup: (file: File) => void;
}

export function AuthModal({
  isOpen,
  supabaseReady,
  onClose,
  onOnPremAuthenticated,
  onExportWorkspaceBackup,
  onImportWorkspaceBackup,
}: AuthModalProps) {
  const isSupabaseAvailable = supabaseReady || getIsSupabaseConfigured();
  const [provider, setProvider] = useState<AuthProviderKind>('onprem');
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'reset_code'>('signin');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMode('signin');
      setPassword('');
      setNewPassword('');
      setResetCode('');
      setError(null);
      setNotice(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const activeProvider: AuthProviderKind =
    provider === 'supabase' && isSupabaseAvailable ? 'supabase' : 'onprem';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setNotice(null);

    try {
      if (mode === 'forgot') {
        if (!email.trim()) throw new Error('Enter your email address.');
        if (activeProvider === 'supabase') {
          await sendPasswordResetEmail(email.trim());
          setNotice('Password reset link sent! Check your email inbox.');
        } else {
          const res = await onPremRequestPasswordReset(email.trim());
          if (res.resetCodePreview) {
            setResetCode(res.resetCodePreview);
          }
          setNotice(
            `${res.message}${res.resetCodePreview ? ` Reset code: ${res.resetCodePreview}` : ''}`,
          );
          setMode('reset_code');
        }
        return;
      }

      if (mode === 'reset_code') {
        await onPremConfirmPasswordReset(email.trim(), resetCode.trim(), newPassword);
        setNotice('Password updated! You can now sign in with your new password.');
        setMode('signin');
        setPassword('');
        setNewPassword('');
        return;
      }

      if (!email.trim() || !password) return;

      if (activeProvider === 'supabase') {
        if (mode === 'signin') {
          await signInWithEmail(email.trim(), password);
          onClose();
        } else {
          const res = await signUpWithEmail(email.trim(), password);
          if (!res.needsEmailConfirmation) {
            onClose();
          } else {
            setNotice('Account created! Check your email inbox to confirm, then sign in.');
          }
        }
      } else {
        const loggedUser =
          mode === 'signin'
            ? await onPremSignIn(email.trim(), password)
            : await onPremSignUp(email.trim(), password, displayName.trim());
        onOnPremAuthenticated(loggedUser);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleClick = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogleOAuth();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Account and Workspace Sync"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-300 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <SqlLabsLogo className="w-5 h-5 shrink-0" />
            <h2
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Sign in &amp; Sync (Optional)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Provider Selector: On-Premise (Unlimited Users) vs Supabase Cloud */}
        <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setProvider('onprem');
              setError(null);
              setNotice(null);
            }}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-xs font-medium transition-colors ${
              activeProvider === 'onprem'
                ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-slate-100 shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Server className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>On-Premise (Unlimited)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (isSupabaseAvailable) {
                setProvider('supabase');
                setError(null);
                setNotice(null);
              }
            }}
            disabled={!isSupabaseAvailable}
            title={
              isSupabaseAvailable
                ? 'Use Supabase Cloud Auth & Sync'
                : 'Supabase env vars not configured in this deployment'
            }
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-xs font-medium transition-colors disabled:opacity-40 ${
              activeProvider === 'supabase'
                ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-slate-100 shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Supabase Cloud</span>
          </button>
        </div>

        {activeProvider === 'supabase' && isSupabaseAvailable && mode === 'signin' && (
          <>
            <button
              type="button"
              onClick={() => void handleGoogleClick()}
              disabled={loading}
              className="w-full h-9 rounded-md text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-700 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Continue with Google</span>
            </button>

            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
              <span>or with email</span>
              <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'forgot' && (
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                <KeyRound className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                Reset your password
              </span>
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                  setNotice(null);
                }}
                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
              >
                <ArrowLeft className="w-3 h-3" />
                Back
              </button>
            </div>
          )}

          {mode === 'signup' && activeProvider === 'onprem' && (
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Display name (e.g. Person A)"
              className="w-full h-9 px-3 rounded-md text-xs border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
            />
          )}

          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            className="w-full h-9 px-3 rounded-md text-xs border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
          />

          {(mode === 'signin' || mode === 'signup') && (
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full h-9 pl-3 pr-9 rounded-md text-xs border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          )}

          {mode === 'reset_code' && (
            <>
              <input
                type="text"
                required
                value={resetCode}
                onChange={(e) => setResetCode(e.target.value)}
                placeholder="6-digit reset code"
                className="w-full h-9 px-3 rounded-md text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
              <div className="relative">
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (min 6 characters)"
                  className="w-full h-9 pl-3 pr-9 rounded-md text-xs border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((s) => !s)}
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  title={showNewPassword ? 'Hide new password' : 'Show new password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </>
          )}

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          {notice && <p className="text-xs text-emerald-700 dark:text-emerald-400">{notice}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full h-9 rounded-md text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-700 disabled:opacity-50"
          >
            {loading
              ? 'Please wait...'
              : mode === 'signin'
                ? 'Sign In'
                : mode === 'signup'
                  ? 'Create Account'
                  : mode === 'forgot'
                    ? 'Send Reset Code / Link'
                    : 'Update Password'}
          </button>
        </form>

        <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
          {mode === 'signin' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setMode('forgot');
                }}
                className="hover:underline text-slate-600 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400"
              >
                Forgot password?
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setMode('signup');
                }}
                className="hover:underline text-blue-700 dark:text-blue-400"
              >
                Need an account? Create one
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
                setMode('signin');
              }}
              className="mx-auto hover:underline text-blue-700 dark:text-blue-400"
            >
              Back to Sign In
            </button>
          )}
        </div>

        {/* Bypass / Guest Workspace + Tab-Wise Portable Backup */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          <button
            type="button"
            onClick={onClose}
            className="w-full h-8 rounded-md text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-[#0B0F17] hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors"
          >
            Continue Without Signing In (Guest Workspace)
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExportWorkspaceBackup}
              className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Tabs</span>
            </button>

            <input
              ref={backupInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onImportWorkspaceBackup(file);
                  e.target.value = '';
                  onClose();
                }
              }}
            />
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Tabs</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
