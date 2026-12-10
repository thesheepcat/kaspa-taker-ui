import { useState, type FormEvent } from 'react';
import { KeyRound, Loader2, Lock, TriangleAlert } from 'lucide-react';
import { Navigate } from 'react-router';
import logo from '@/assets/kaspa-icon-green-white.svg';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { PasswordInput } from '@/components/common/PasswordInput';
import { MIN_PASSWORD_LENGTH } from '@/core/vault/vault';
import { useAtom } from '@/services/atom';
import { createVault, unlockVault, vaultState } from '@/services/vault-service';

function strength(pw: string): { label: string; value: number } {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((r) => r.test(pw)).length;
  const score = pw.length + classes * 3;
  if (pw.length < MIN_PASSWORD_LENGTH) return { label: 'Too short', value: 10 };
  if (score < 16) return { label: 'Weak', value: 35 };
  if (score < 24) return { label: 'Fair', value: 65 };
  return { label: 'Strong', value: 100 };
}

function CreateForm() {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = strength(password);
  const mismatch = repeat.length > 0 && repeat !== password;
  const valid = password.length >= MIN_PASSWORD_LENGTH && repeat === password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await createVault(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Create vault">
      <CardHeader>
        <CardTitle>
          <h1 className="text-lg">Create your vault</h1>
        </CardTitle>
        <CardDescription>Your swaps and their private keys are stored encrypted with this password.</CardDescription>
      </CardHeader>
      <CardContent className="mt-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="new-password">Password</Label>
          <PasswordInput
            id="new-password"
            autoFocus
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {password && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Progress value={s.value} className="h-1.5" aria-label="Password strength" />
              <span className="w-16 shrink-0">{s.label}</span>
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="repeat-password">Repeat password</Label>
          <PasswordInput
            id="repeat-password"
            autoComplete="new-password"
            value={repeat}
            aria-invalid={mismatch}
            onChange={(e) => setRepeat(e.target.value)}
          />
          {mismatch && <p className="text-xs text-destructive">The passwords do not match.</p>}
        </div>
        <Alert>
          <TriangleAlert />
          <AlertTitle>There is no password recovery</AlertTitle>
          <AlertDescription>
            If you forget it, the keys of your open swaps are lost. Export the vault after each swap you start.
          </AlertDescription>
        </Alert>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter className="mt-6">
        <Button type="submit" className="w-full" disabled={!valid || busy}>
          {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}
          Create vault
        </Button>
      </CardFooter>
    </form>
  );
}

function UnlockForm() {
  const [password, setPassword] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    setError(null);
    setProgress(0);
    try {
      const ok = await unlockVault(password, (f) => setProgress(Math.round(f * 100)));
      if (!ok) setError('Wrong password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setProgress(null);
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Unlock vault">
      <CardHeader>
        <CardTitle>
          <h1 className="text-lg">Unlock your vault</h1>
        </CardTitle>
        <CardDescription>Enter the password you chose when the vault was created.</CardDescription>
      </CardHeader>
      <CardContent className="mt-4 space-y-3">
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            autoFocus
            autoComplete="current-password"
            value={password}
            aria-invalid={error !== null}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {progress !== null && <Progress value={progress} aria-label="Unlocking" className="h-1.5" />}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter className="mt-6">
        <Button type="submit" className="w-full" disabled={!password || progress !== null}>
          {progress !== null ? <Loader2 className="animate-spin" /> : <Lock />}
          Unlock
        </Button>
      </CardFooter>
    </form>
  );
}

export function UnlockPage() {
  const { phase } = useAtom(vaultState);
  if (phase === 'unlocked') return <Navigate to="/markets" replace />;
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-center gap-3">
          <img src={logo} alt="" className="size-12" />
          <span className="text-xl font-semibold">KaspaSwap Taker</span>
        </div>
        <Card>
          {phase === 'loading' && (
            <CardContent className="flex justify-center py-10">
              <Loader2 className="animate-spin text-muted-foreground" aria-label="Loading" />
            </CardContent>
          )}
          {phase === 'new' && <CreateForm />}
          {phase === 'locked' && <UnlockForm />}
          {phase === 'corrupt' && (
            <CardContent>
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertTitle>The vault file is damaged</AlertTitle>
                <AlertDescription>
                  Neither the vault nor its backup can be read. Restore a vault export into the app data folder (file
                  vault.json) and restart the app.
                </AlertDescription>
              </Alert>
            </CardContent>
          )}
        </Card>
      </div>
    </main>
  );
}
