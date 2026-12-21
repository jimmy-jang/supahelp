import type { AccountSnapshot } from '../../../contracts/accounts';
import type { Reply } from '../../../contracts/chat';
import wordmark from '../../assets/brand/supahelp-dark-grey.svg';
import wordmarkDark from '../../assets/brand/supahelp-white.svg';
import { Button } from '../../components/Button';

export function SignInPage({
  snapshot,
  busy,
  error,
  run,
}: {
  snapshot: AccountSnapshot;
  busy: boolean;
  error?: string;
  run: (operation: () => Promise<Reply<void>>) => Promise<unknown>;
}) {
  const signingIn = snapshot.status === 'signing-in';
  const message = error ?? snapshot.error?.message;

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="drag h-[52px] flex-none" />
      <main className="grid min-h-0 flex-1 place-items-center overflow-y-auto px-6 pb-12">
        <div className="w-full max-w-[360px]">
          <picture>
            <source
              srcSet={wordmarkDark}
              media="(prefers-color-scheme: dark)"
            />
            <img
              src={wordmark}
              alt="Supahelp"
              className="mb-7 block h-5 w-auto"
            />
          </picture>
          <h1 className="mb-2 text-[24px] font-semibold">
            {signingIn ? 'Finish signing in' : 'Sign in to Supahelp'}
          </h1>
          <p className="mb-5 text-ink-2">
            {signingIn
              ? 'Complete sign-in in your browser, then return to Supahelp.'
              : snapshot.pendingInvitation
                ? 'Sign in with the email address that received the invitation.'
                : 'Use an email verification code or Google to continue.'}
          </p>
          {message && (
            <p role="alert" className="mb-4 text-bad">
              {message}
            </p>
          )}
          {signingIn ? (
            <Button
              kind="secondary"
              disabled={busy}
              onClick={() =>
                void run(() => window.supahelp.cancelAccountSignIn())
              }
            >
              Cancel sign-in
            </Button>
          ) : (
            <Button
              disabled={busy || snapshot.error?.code === 'not-configured'}
              onClick={() => void run(() => window.supahelp.signInAccount())}
            >
              Sign in
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
